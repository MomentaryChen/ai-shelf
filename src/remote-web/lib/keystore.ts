/**
 * Where the phone keeps what pairing gave it: its device key `P`, the desktop
 * key `D_pub` and its device id. In a secure context `P` is a non-extractable
 * `CryptoKey`, which IndexedDB stores as it is; over plain HTTP it is the raw
 * scalar of the noble provider.
 *
 * R7: nothing here is deleted except through `clear()`, and only two things
 * call that: an encrypted `revoked` from the desktop, and the user tapping
 * "unpair this phone".
 */
import {
  E2eeError,
  constantTimeEqual,
  hasPublicKeyShape,
  isE2eeDeviceId,
  type E2eeCrypto,
  type E2eePrivateKey,
} from "../../shared/remote-e2ee.js";
import { nobleE2eeCrypto, noblePrivateKeyFromRaw, noblePrivateKeyToRaw } from "./e2ee-noble.js";
import type { E2eeProviderKind } from "./e2ee-provider.js";
import { webCryptoPrivateKeyHandle, webCryptoPrivateKeyOf } from "./e2ee-webcrypto.js";

/** The little of IndexedDB this needs. Values go through structured clone. */
export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

/** Everything a connection needs to prove who this phone is. */
export interface DeviceIdentity {
  /** The provider the key was made with; it works with no other. */
  kind: E2eeProviderKind;
  crypto: E2eeCrypto;
  deviceId: string;
  /** `P` */
  deviceKey: E2eePrivateKey;
  /** `P_pub`, 65 bytes. */
  devicePub: Uint8Array;
  /** `D_pub`, 65 bytes, as verified at pairing. */
  desktopPub: Uint8Array;
}

export type KeyStoreLoad =
  | { status: "ok"; identity: DeviceIdentity }
  /** Nothing is stored (never paired here, unpaired, or site data was cleared). */
  | { status: "missing" }
  /** Something is stored that this page cannot use. It is left where it is. */
  | { status: "unusable" };

interface StoredIdentity {
  v: 1;
  kind: E2eeProviderKind;
  deviceId: string;
  devicePub: Uint8Array;
  desktopPub: Uint8Array;
  /** `CryptoKey` for "webcrypto", the 32-byte scalar for "noble". */
  privateKey: unknown;
}

export interface DeviceKeyStoreOptions {
  /** The WebCrypto provider, or null where `crypto.subtle` does not exist. */
  webcrypto: E2eeCrypto | null;
  /** `navigator.storage.persist()`, where the browser has it. */
  persist?: () => Promise<unknown>;
}

const IDENTITY_KEY = "identity";
const PROBE_KEY = "probe";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isCryptoKey(value: unknown): value is CryptoKey {
  return typeof CryptoKey !== "undefined" && value instanceof CryptoKey;
}

export class DeviceKeyStore {
  constructor(
    private readonly store: KeyValueStore,
    private readonly options: DeviceKeyStoreOptions,
  ) {}

  /** Can this browser store anything at all? Asked before a pairing is started. */
  async probe(): Promise<boolean> {
    try {
      const token = String(Date.now());
      await this.store.set(PROBE_KEY, token);
      const back = await this.store.get(PROBE_KEY);
      await this.store.delete(PROBE_KEY);
      return back === token;
    } catch {
      return false;
    }
  }

  async load(): Promise<KeyStoreLoad> {
    let stored: unknown;
    try {
      stored = await this.store.get(IDENTITY_KEY);
    } catch {
      // Storage that cannot be read holds no key this page can use.
      return { status: "missing" };
    }
    if (stored === undefined || stored === null) return { status: "missing" };
    const identity = this.revive(stored);
    return identity ? { status: "ok", identity } : { status: "unusable" };
  }

  /**
   * Store a freshly paired identity, replacing any earlier one. Throws when
   * the browser refuses; the caller must then treat the pairing as failed.
   */
  async save(identity: Omit<DeviceIdentity, "crypto">): Promise<void> {
    if (!isE2eeDeviceId(identity.deviceId)) throw new E2eeError("bad_length", "bad device id");
    if (!hasPublicKeyShape(identity.devicePub) || !hasPublicKeyShape(identity.desktopPub)) {
      throw new E2eeError("bad_public_key");
    }
    let privateKey: unknown;
    if (identity.kind === "webcrypto") {
      const key = webCryptoPrivateKeyOf(identity.deviceKey);
      // The whole point of this branch: script can use the key but never read it.
      if (key.extractable) throw new E2eeError("bad_state", "device key must not be extractable");
      privateKey = key;
    } else {
      privateKey = noblePrivateKeyToRaw(identity.deviceKey);
    }
    const record: StoredIdentity = {
      v: 1,
      kind: identity.kind,
      deviceId: identity.deviceId,
      devicePub: identity.devicePub.slice(),
      desktopPub: identity.desktopPub.slice(),
      privateKey,
    };
    await this.store.set(IDENTITY_KEY, record);
    // Ask the browser not to evict this origin's data under storage pressure.
    try {
      await this.options.persist?.();
    } catch {
      // A refusal changes nothing about what was stored.
    }
  }

  /** Delete the keys. See the note at the top for the only two callers. */
  async clear(): Promise<void> {
    await this.store.delete(IDENTITY_KEY);
  }

  private revive(stored: unknown): DeviceIdentity | null {
    if (!isRecord(stored) || stored.v !== 1) return null;
    const { kind, deviceId, devicePub, desktopPub, privateKey } = stored;
    if (!isE2eeDeviceId(deviceId)) return null;
    if (!hasPublicKeyShape(devicePub) || !hasPublicKeyShape(desktopPub)) return null;
    const common = { deviceId, devicePub: devicePub.slice(), desktopPub: desktopPub.slice() };
    try {
      if (kind === "webcrypto") {
        const crypto = this.options.webcrypto;
        if (!crypto || !isCryptoKey(privateKey)) return null;
        return { kind, crypto, deviceKey: webCryptoPrivateKeyHandle(privateKey), ...common };
      }
      if (kind === "noble") {
        if (!(privateKey instanceof Uint8Array)) return null;
        const pair = noblePrivateKeyFromRaw(privateKey);
        // A scalar that is not the stored public key's would only fail later, at the handshake.
        if (!constantTimeEqual(pair.publicKey, devicePub)) return null;
        return { kind, crypto: nobleE2eeCrypto, deviceKey: pair.privateKey, ...common };
      }
    } catch {
      return null;
    }
    return null;
  }
}

/** In-memory stand-in for IndexedDB, for tests. */
export function createMemoryStore(): KeyValueStore & { readonly size: number } {
  const values = new Map<string, unknown>();
  return {
    get size() {
      return values.size;
    },
    get: (key) => Promise.resolve(values.get(key)),
    set: (key, value) => {
      values.set(key, value);
      return Promise.resolve();
    },
    delete: (key) => {
      values.delete(key);
      return Promise.resolve();
    },
  };
}

const DB_NAME = "aishelf-remote";
const DB_STORE = "keys";

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

/** One object store in one database. Rejects (from every method) where IndexedDB is unavailable. */
export function openIndexedDbStore(factory: IDBFactory | undefined): KeyValueStore {
  let opening: Promise<IDBDatabase> | null = null;

  function database(): Promise<IDBDatabase> {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (!factory) {
        reject(new Error("IndexedDB is not available"));
        return;
      }
      const request = factory.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(DB_STORE)) {
          request.result.createObjectStore(DB_STORE);
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // Another tab wants to upgrade or delete: let go and reopen on the next call.
        db.onversionchange = () => {
          db.close();
          opening = null;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
      request.onblocked = () => reject(new Error("IndexedDB open blocked"));
    });
    // A failed open is not remembered: the next call tries again.
    opening.catch(() => {
      opening = null;
    });
    return opening;
  }

  async function run<T>(
    mode: IDBTransactionMode,
    work: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await database();
    const tx = db.transaction(DB_STORE, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
    });
    // Awaited below; this only keeps an early abort from being reported as unhandled.
    done.catch(() => {});
    const result = await settle(work(tx.objectStore(DB_STORE)));
    // A write counts only once its transaction has committed.
    await done;
    return result;
  }

  return {
    get: (key) => run("readonly", (store) => store.get(key) as IDBRequest<unknown>),
    set: async (key, value) => {
      await run("readwrite", (store) => store.put(value, key));
    },
    delete: async (key) => {
      await run("readwrite", (store) => store.delete(key));
    },
  };
}
