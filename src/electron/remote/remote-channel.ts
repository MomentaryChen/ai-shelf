/**
 * The encrypted channel of one remote-access WebSocket (protocol v2): the
 * handshake, then the record layer in both directions. It sees frames and a
 * transport, never `ws` itself, so it runs against fakes in tests.
 *
 * Order of events on a socket:
 *
 * 1. the phone's `hs1` (text) arrives and is answered with `hs2` (text);
 * 2. the phone's first binary frame decrypts: only now is it known to hold
 *    the device key. `onConfirmed` fires, and nothing was sent before it
 *    except `hs2`;
 * 3. every later frame, either way, is binary ciphertext.
 *
 * Counters are taken synchronously, on `send` and in `handleMessage`, and one
 * promise queue per direction keeps frames in that order whatever the crypto
 * provider's timing.
 */
import {
  E2EE_MAX_HANDSHAKE_CHARS,
  E2eeFreshness,
  parseE2eeHs1,
  respondServerHandshake,
  type E2eeAckVerdict,
  type E2eeCrypto,
  type E2eeKeyPair,
  type E2eeSession,
} from "../../shared/remote-e2ee.js";
import {
  REMOTE_CLOSE_DECRYPT,
  REMOTE_CLOSE_HANDSHAKE,
  REMOTE_CLOSE_POLICY,
} from "../../shared/remote-protocol.js";

export interface RemoteChannelTransport {
  sendText(text: string): void;
  sendBinary(bytes: Uint8Array): void;
  /** Bytes handed to the two methods above that have not reached the network yet. */
  bufferedAmount(): number;
  close(code: number, reason: string): void;
}

export interface RemoteChannelOptions {
  crypto: E2eeCrypto;
  /** The device the upgrade's cookie authenticated, with its stored `P_pub`. */
  device: { id: string; devicePub: Uint8Array };
  /** The desktop identity key `D`, read when `hs1` arrives. */
  identity: () => E2eeKeyPair;
  /** A monotonic clock for frame freshness (R5). */
  now: () => number;
  transport: RemoteChannelTransport;
  /**
   * The phone's first frame decrypted. Return false to refuse the socket (the
   * callee has closed it); the frame is then not delivered.
   */
  onConfirmed: () => boolean;
  /** The plaintext of each frame, the first one included, in order. */
  onFrame: (text: string) => void;
}

type Phase =
  /** Nothing received yet. */
  | "hs1"
  /** `hs1` accepted, `hs2` not sent yet. */
  | "responding"
  /** `hs2` sent; the first frame has not decrypted. */
  | "unconfirmed"
  | "open"
  /** Closing or closed: nothing more is read or sent. */
  | "dead";

function ignore(): void {
  // A rejection is handled where the promise is awaited in its queue.
}

export class RemoteChannel {
  private phase: Phase = "hs1";
  private session: E2eeSession | null = null;
  private readonly freshness: E2eeFreshness;
  private sendTail: Promise<void> = Promise.resolve();
  private receiveTail: Promise<void> = Promise.resolve();
  /** Plaintext accepted by `send` that is not sealed and handed over yet. */
  private sealing = 0;

  constructor(private readonly options: RemoteChannelOptions) {
    this.freshness = new E2eeFreshness({ now: options.now });
  }

  /** The phone's first frame decrypted and the socket was accepted. */
  get confirmed(): boolean {
    return this.phase === "open";
  }

  /** Nothing has arrived yet: the socket has shown a cookie and no more. */
  get awaitingHs1(): boolean {
    return this.phase === "hs1";
  }

  get isDead(): boolean {
    return this.phase === "dead";
  }

  /** One WebSocket message, as it arrived. Call in arrival order, without awaiting. */
  handleMessage(data: Uint8Array, isBinary: boolean): void {
    switch (this.phase) {
      case "hs1":
        this.acceptHs1(data, isBinary);
        return;
      case "responding":
        // The phone cannot have the keys before `hs2`, so this is not a frame.
        this.close(REMOTE_CLOSE_HANDSHAKE, "unexpected frame during handshake");
        return;
      case "unconfirmed":
      case "open":
        this.receive(data, isBinary);
        return;
      case "dead":
        return;
    }
  }

  /** Encrypt and send one message. Dropped unless the channel is confirmed. */
  send(text: string): void {
    const session = this.session;
    if (this.phase !== "open" || !session) return;
    // Both taken before anything is awaited: the frame's number and its send time.
    const counter = session.sealer.count;
    const sealed = session.sealer.sealText(text);
    sealed.catch(ignore);
    this.freshness.noteSent(counter);
    this.sealing += text.length;
    this.sendTail = this.sendTail.then(async () => {
      try {
        const bytes = await sealed;
        this.options.transport.sendBinary(bytes);
      } catch {
        // A counter is spent with no frame behind it: the phone can never catch up.
        this.kill(REMOTE_CLOSE_POLICY, "encryption failed");
      } finally {
        this.sealing -= text.length;
      }
    });
  }

  bufferedAmount(): number {
    return this.options.transport.bufferedAmount() + this.sealing;
  }

  /** R5: was the phone up to date when it sent a message carrying this `ack`? */
  ackVerdict(ack: number): E2eeAckVerdict {
    return this.freshness.check(ack);
  }

  /** Stop reading, let what `send` already took go out, then close the socket. */
  close(code: number, reason: string): void {
    if (this.phase === "dead") return;
    this.phase = "dead";
    void this.sendTail.then(() => {
      this.options.transport.close(code, reason);
    });
  }

  /** The socket is gone: stop reading and sending. */
  dispose(): void {
    this.phase = "dead";
  }

  /** Close now, without flushing: the stream is already broken. */
  private kill(code: number, reason: string): void {
    if (this.phase === "dead") return;
    this.phase = "dead";
    this.options.transport.close(code, reason);
  }

  private acceptHs1(data: Uint8Array, isBinary: boolean): void {
    const { crypto, device, transport } = this.options;
    let hs1;
    try {
      // `hs1` is ASCII, so its size in bytes is its size in characters.
      if (isBinary || data.length > E2EE_MAX_HANDSHAKE_CHARS) throw new Error("not hs1");
      // Anything but exactly one well-formed v2 `hs1` fails here, a v1 `hello` included.
      hs1 = parseE2eeHs1(Buffer.from(data).toString("utf8"));
    } catch {
      this.kill(REMOTE_CLOSE_HANDSHAKE, "bad handshake");
      return;
    }
    // The cookie let this socket in for one device; it may speak for no other.
    if (hs1.deviceId !== device.id) {
      this.kill(REMOTE_CLOSE_HANDSHAKE, "wrong device");
      return;
    }
    this.phase = "responding";
    void (async () => {
      try {
        const identity = this.options.identity();
        const result = await respondServerHandshake(crypto, {
          hs1,
          devicePub: device.devicePub,
          desktopKey: identity.privateKey,
          desktopPub: identity.publicKey,
        });
        if (this.phase !== "responding") return;
        this.session = result.session;
        this.phase = "unconfirmed";
        transport.sendText(result.hs2);
      } catch {
        // An ephemeral key off the curve, or a stored device key that is.
        this.kill(REMOTE_CLOSE_HANDSHAKE, "handshake failed");
      }
    })();
  }

  private receive(data: Uint8Array, isBinary: boolean): void {
    const session = this.session;
    if (!session || !isBinary) {
      this.kill(REMOTE_CLOSE_DECRYPT, "expected an encrypted frame");
      return;
    }
    // The counter is taken here, in arrival order.
    const opened = session.opener.openText(data);
    opened.catch(ignore);
    this.receiveTail = this.receiveTail.then(async () => {
      let text: string;
      try {
        text = await opened;
      } catch {
        // WebSocket is ordered and reliable, so this is tampering or a bug:
        // there is no resync (and before confirmation, no proof of the key).
        this.kill(REMOTE_CLOSE_DECRYPT, "frame did not decrypt");
        return;
      }
      try {
        if (this.phase === "unconfirmed") {
          this.phase = "open";
          if (!this.options.onConfirmed()) return;
        }
        if (this.phase !== "open") return;
        this.options.onFrame(text);
      } catch (err) {
        console.warn("[remote-access]", err instanceof Error ? err.message : err);
        this.kill(REMOTE_CLOSE_POLICY, "internal error");
      }
    });
  }
}
