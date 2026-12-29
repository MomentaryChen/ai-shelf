# Remote access: end-to-end encryption (protocol v2)

Status: implemented on both sides. The crypto core, the desktop (pairing endpoints, session handshake, record layer, settings UI) and the phone page (pairing, key storage, encrypted sessions) are in place; the design was revised after two independent security reviews. Branch `feat/remote-e2ee` on `develop`.

**Read "Revision 2" and "Revision 3" at the end first: where they differ from the sections above they win, and Revision 3 wins over Revision 2. "Revision 4" adds starting a terminal from the phone.**

## Goal

Everything a terminal shows and every key the phone sends is readable only by the
paired phone and the desktop app. Whatever carries the bytes in between (a
Cloudflare/ngrok tunnel that terminates TLS, plain HTTP on the local network, a future
relay service) sees ciphertext and cannot forge either side.

## Threat model

In scope:

1. **Passive reader on the path**: tunnel operator, LAN sniffer, future relay. Must
   learn nothing but sizes and timing.
2. **Active attacker on the path during a session**: may drop, replay, reorder or
   alter frames. Must not be able to inject keystrokes or output; tampering ends the
   connection.
3. **Active attacker on the path during pairing**: must not be able to pair a device
   of its own or read the session that follows.
4. **Stolen session cookie**: must not be enough to attach to a terminal.
5. **Someone else photographs the QR code**: the desktop user has to confirm each
   pairing and sees which device asked.

Out of scope, stated to the user:

- An active attacker who can alter the **web page itself** (plain HTTP on the LAN, or
  a malicious tunnel operator rewriting JS). The page delivers the crypto code, so
  this cannot be solved inside the page. Over HTTPS to a hostname the user controls
  the page is authentic. This limits the LAN-HTTP and third-party-tunnel cases to
  protection against readers, not against an attacker who rewrites the page.
- Malware on the desktop or the phone.
- Traffic analysis (frame sizes and timing are visible).

## Primitives

One suite, no negotiation: ECDH P-256, HKDF-SHA-256, AES-256-GCM, HMAC-SHA-256.

- Desktop: `node:crypto`.
- Phone, secure context (HTTPS): WebCrypto, private key stored as a **non-extractable**
  `CryptoKey` in IndexedDB.
- Phone, insecure context (LAN HTTP, where `crypto.subtle` does not exist):
  `@noble/curves`, `@noble/hashes`, `@noble/ciphers`; raw private key in IndexedDB.
  Randomness from `crypto.getRandomValues`, which is available in insecure contexts.

P-256 is chosen because all three implementations have it without version caveats.
Public keys travel as 65-byte uncompressed points, base64url. Every received public key
is validated as a point on the curve before use (node and WebCrypto import do this;
noble `fromHex` does this).

## Keys

| Key                                  | Holder                       | Lifetime                            | Stored                                                                                |
| ------------------------------------ | ---------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------- |
| Desktop identity `D` (P-256)         | desktop                      | until the user resets remote access | `remote-access.json`, private part wrapped with Electron `safeStorage` when available |
| Device identity `P` (P-256)          | phone browser                | until unpaired or site data cleared | IndexedDB                                                                             |
| Pairing secret `S` (32 random bytes) | QR code only                 | 2 minutes, single use               | desktop memory only                                                                   |
| Ephemeral `e_c`, `e_s` (P-256)       | one per WebSocket connection | the connection                      | memory                                                                                |

## Pairing

The QR code carries the URL `https://host/#pair=<S>&dk=<fp>` where `fp` is the first
16 bytes of SHA-256 of the desktop public key `D_pub`. The fragment never leaves the
phone. `S` is never sent over the network in any form an observer can replay.

Derived from `S` with HKDF (salt empty, distinct `info` strings):

- `pairId` = 16 bytes, `info = "aishelf-remote/v2 pair id"`. Identifies which pairing offer.
- `authKey` = 32 bytes, `info = "aishelf-remote/v2 pair auth"`.

Steps:

1. Phone generates `P`. `POST /api/pair { v: 2, pairId, devicePub: P_pub, deviceName, tag }`
   with `tag = HMAC(authKey, "c" || pairId || P_pub || fp)`.
2. Desktop looks up the live offer by `pairId` (constant-time compare), recomputes the
   tag over the received `P_pub` and its own `fp`, compares in constant time. A wrong
   tag counts as a failed attempt (existing rate limit) and does not consume the offer.
3. Desktop computes `sas` = 6 decimal digits from
   `HKDF(authKey, info = "aishelf-remote/v2 sas" || P_pub || D_pub)` and shows a
   confirmation dialog: device name, user agent summary, `sas`. The HTTP request stays
   pending (up to the offer's expiry). The offer is now bound to this `P_pub`; further
   requests with a different key are refused while it is pending.
4. Phone shows the same `sas` (it can compute it once it has `D_pub`; see 5) and
   "confirm on your computer".
5. On confirm, desktop stores the device `{ id, name, tokenHash, devicePub: P_pub, ... }`,
   consumes the offer and answers
   `{ desktopPub: D_pub, tag2 = HMAC(authKey, "s" || pairId || P_pub || D_pub), deviceId }`
   plus the session cookie as today. On reject or timeout: 403, offer consumed.
6. Phone checks `SHA-256(D_pub)[0..16] == fp` from the QR code and verifies `tag2`.
   Only then does it store `D_pub`, `deviceId` and `P`. Any mismatch: discard `P`,
   show an error, do not connect.

To show the `sas` before step 5 the phone needs `D_pub` early: the response is sent in
two parts is avoided; instead the phone fetches `GET /api/identity` (returns `D_pub`,
unauthenticated, public value) before step 1 and checks it against `fp` at once. The
`sas` is then shown as soon as the pair request is sent.

Why an attacker on the path cannot pair their own device: they never see `S`, so they
cannot produce `tag` for a key of their own, and cannot produce `tag2` for a
substituted `D_pub`. Why a photographed QR code is caught: the desktop dialog names a
device the user did not just scan with, and the first valid request binds the offer.

## Session handshake (each WebSocket connection)

The cookie stays as the outer gate for the HTTP upgrade (cheap rejection, rate
limits, revocation). It no longer grants anything by itself.

After the upgrade the only cleartext frames are the two handshake messages:

1. Phone → desktop: `{ t: "hs1", v: 2, deviceId, ec: e_c_pub }`
2. Desktop → phone: `{ t: "hs2", es: e_s_pub }`

Both sides compute, with `P`/`D` the static keys:

```
dh1 = ECDH(e_c, e_s)      // forward secrecy
dh2 = ECDH(P,   e_s)      // proves the phone holds P
dh3 = ECDH(e_c, D)        // proves the desktop holds D
th  = SHA-256("aishelf-remote/v2 hs" || deviceId || P_pub || D_pub || e_c_pub || e_s_pub)
okm = HKDF(ikm = dh1 || dh2 || dh3, salt = th, info = "aishelf-remote/v2 keys", 64 bytes)
k_c2s = okm[0..32],  k_s2c = okm[32..64]
```

The desktop takes `P_pub` from its stored device record for `deviceId`, and requires
that record to be the one the cookie authenticated; a mismatch closes the socket.

Then every frame is a binary WebSocket message: `AES-256-GCM(key, nonce, plaintext,
aad = th)`, nonce = 4 zero bytes followed by a 64-bit big-endian counter that starts
at 0 per direction and increments by one per frame. The counter is not transmitted;
the receiver keeps its own. A frame that fails to decrypt closes the connection with
a dedicated close code (no resync inside the session: WebSocket is ordered and
reliable, so a failure means tampering or a bug). Plaintext is the existing JSON
message, UTF-8.

The first encrypted frame in each direction is the existing `hello` / `welcome`.
Receiving a valid one is key confirmation: the desktop sends no terminal data and
accepts no input before the phone's first frame decrypts.

Properties: a stolen cookie without `P` cannot complete `dh2`; a path attacker without
`D` cannot complete `dh3`; recording traffic and later stealing `P` or `D` does not
reveal past sessions (`dh1`); replay, reorder, drop and truncation of frames fail the
counter or the tag.

Limits: handshake messages are size-checked and must arrive within 10 s; a socket
that has not completed the handshake counts against the existing per-device and total
socket caps; counters cannot wrap in practice (2^64 frames).

## What stays outside the encrypted channel

- The static page and its assets.
- `GET /api/identity` (public key), `POST /api/pair` (public keys, device name, tags).
- `GET /api/session`: answers only "paired / not paired / protocol version". The device
  name moves into the encrypted `welcome`.

## Migration

Protocol version goes to 2. The desktop refuses v1 sockets and v1 pair requests.
Devices paired before this change have no `devicePub`; they are dropped on first load
and have to pair again. The phone page and the server ship together, so there is no
mixed-version window beyond a cached page, which already shows "reload".

## Code layout

- `src/shared/remote-e2ee.ts`: wire formats, constants, transcript/derivation logic
  written against a small `E2eeCrypto` interface (generateKeyPair, ecdh, hkdf, hmac,
  sha256, aesGcmSeal, aesGcmOpen, randomBytes). No node or DOM imports.
- `src/electron/remote/e2ee-node.ts`: `E2eeCrypto` over `node:crypto`.
- `src/remote-web/lib/e2ee-webcrypto.ts`, `e2ee-noble.ts`: the two phone providers;
  `lib/keystore.ts`: IndexedDB.
- Tests: known-answer vectors shared by all three providers; every pair of providers
  completes a handshake with each other; tamper, replay, wrong-key and truncated-frame
  cases; pairing MAC and binding cases.

## Revision 2 (normative; overrides the text above)

### R1. Goal wording

The channel protects against anyone who can only read or alter **traffic**. It does not
protect against someone who can alter the page. Devices paired over plain HTTP are
recorded as `insecureContext: true` (decided by the desktop from the request's host,
not from anything the phone says), shown with a warning in the device list, and get a
7-day idle expiry instead of 30.

### R2. QR code carries the desktop key; no identity endpoint

QR fragment: `#pair=<S>&dk=<D_pub compressed, 33 bytes, base64url>`. `GET /api/identity`
and `fp` do not exist. The phone decompresses with `@noble/curves` and uses the
65-byte uncompressed form everywhere after that. All public keys on the wire are
exactly 65 bytes starting with 0x04; anything else is rejected before use.

### R3. Pairing is commit, reveal, typed code, poll

All byte strings in MACs and hashes are length-prefixed (`u16be length || bytes`), written `LP(x)`.

1. Phone generates `P`, a 32-byte nonce `N_p`, `commit = SHA-256(LP(P_pub) || LP(N_p))`.
   `POST /api/pair/start { v: 2, pairId, commit, deviceName, tag }`,
   `tag = HMAC(authKey, "start" || LP(pairId) || LP(commit) || LP(deviceName) || LP(D_pub))`.
   The user agent shown on the desktop is display-only and labelled as unverified.
2. Desktop verifies `tag`, binds the offer to `commit` (a second, different commit is
   refused while bound), generates 32-byte `N_d`, answers `{ nd: N_d }`.
   Repeating the same request returns the same `N_d`.
3. `POST /api/pair/reveal { pairId, devicePub: P_pub, np: N_p }`. Desktop checks the
   commit. Both sides compute
   `sas = 6 decimal digits of HKDF(authKey, info = "aishelf-remote/v2 sas" || LP(P_pub) || LP(D_pub) || LP(N_p) || LP(N_d))`
   (take the first 4 bytes as u32be, modulo 1_000_000, zero-padded).
4. Phone shows `sas` and "type this code on your computer". Desktop shows a dialog
   with the device name and an **input box**, no default button; the user types the
   digits. Three wrong entries or cancel consume the offer.
5. Phone polls `POST /api/pair/poll { pairId, tag: HMAC(authKey, "poll" || LP(pairId) || LP(P_pub)) }`
   every second: `pending`, `rejected`, or
   `{ deviceId, tag2 }` with `tag2 = HMAC(authKey, "done" || LP(pairId) || LP(P_pub) || LP(D_pub) || LP(deviceId))`
   plus the session cookie. The result stays retrievable, idempotently, until the
   offer's original expiry; the device record is created once, when the user confirms.
6. Phone verifies `tag2`, then stores `P`, `D_pub`, `deviceId`.

No request is held open. Wrong `tag` values count against the existing failure rate
limit and do not consume the offer.

### R4. Transcript

`th = SHA-256("aishelf-remote/v2 hs" || u16be(2) || LP(deviceId) || LP(P_pub) || LP(D_pub) || LP(e_c_pub) || LP(e_s_pub))`.

### R5. Freshness of input

- Liveness moves inside the encrypted channel: the desktop sends an encrypted
  `{ t: "beat", n }` every 2 s; the phone answers `{ t: "beat", n }` at once. No answer
  within 10 s closes the socket. The cleartext WebSocket ping/pong no longer counts.
- Every phone → desktop frame that changes state (`input`, `resize`, `attach`,
  sign-out) carries `ack`: how many desktop frames the phone has decrypted so far.
  The desktop remembers when each of its recent frames was sent and drops the message
  (answering an `error` with code `stale`) if the frame numbered `ack` was sent more
  than 5 s ago. With a frame at least every 2 s, a held-back keystroke is refused
  about 5 s later at most.

### R6. The cookie authorises nothing but an upgrade attempt

- Sign-out is an encrypted WebSocket message; `DELETE /api/session` is removed.
- Sockets that have not finished the handshake have their own cap (4 per device, 16
  total) and never evict anything; established sockets keep today's caps.
- `lastSeenAt` is refreshed only after the phone's first frame decrypts.
- `GET /api/session` answers only whether the cookie is known and the protocol version.

### R7. Phone-side ordering and key lifetime

- `binaryType = "arraybuffer"`. Counters are assigned synchronously: on send before
  any await, on receipt in the `message` handler; one serial promise queue per direction.
- The phone deletes its keys only on an encrypted `revoked` message or when the user
  taps "unpair this phone". HTTP 401, close codes and failed handshakes show "cannot
  connect" with a manual "pair again" action and leave the keys alone.
- After storing keys call `navigator.storage.persist()` where available. If the cookie
  works but the key is gone, say so and offer to pair again.

### R8. Desktop key storage

Wrap the private key with `safeStorage` only when `isEncryptionAvailable()` and, on
Linux, the backend is not `basic_text`; otherwise store it unwrapped in
`remote-access.json` (already a user-only file) and say nothing misleading. If
unwrapping fails, generate a new `D` and drop every paired device.

### R9. Decisions on the review's open questions

Triple-DH stays (it is Noise KK without `ss`; no library fits a non-extractable P-256
key). Polling, not a held request. The code is typed on the desktop. Plain HTTP keeps
working with a raw key and the R1 labelling.

## Revision 3 (normative; overrides Revision 2 where they differ)

Changes after the second security review of the implementation.

### R10. Elapsed time comes from a monotonic clock

Frame freshness (R5), the beat deadline, the handshake timeouts and every coalescing
or cache interval are measured on a monotonic clock (`performance.now()`), on the
desktop and on the phone. The wall clock can be set back, and a frame sent before the
step would then look recent for as long as the step. The wall clock is used only where
a date is stored or shown: `createdAt`, `lastSeenAt`, the idle expiry derived from it,
and the pairing offer's `expiresAt`. The two are separate arguments wherever both are
needed; a wall clock is never passed where an interval is measured.

### R11. `insecureContext` is decided from the socket (replaces "from the request's host" in R1)

A request whose socket's remote address is not loopback (`127.0.0.0/8`, `::1`,
`::ffff:127.x.x.x`) reached the desktop over the local network without TLS, whatever its
`Host` and `Origin` say. On such a socket:

- the device is recorded as `insecureContext: true` and the cookie is not `Secure`;
- the only acceptable `Host` is one of this machine's LAN addresses. The public or
  tunnel hostname, and `localhost`, are answered 421;
- the `Origin` must be `http://` with that same LAN address; an `https://` origin is
  refused.

Loopback sockets are the tunnel, `tailscale serve` or a local visit and keep the host
rules of R1. The WebSocket upgrade applies the same checks as the HTTP endpoints.

### R12. Pending sockets (amends R6)

A socket that has not sent `hs1` within 2 s of the upgrade is closed; the 10 s limit
for the whole handshake stays. When a device's pending cap (4) is full, a new upgrade
with that device's cookie closes the device's **oldest** pending socket and is let in,
instead of being refused. The total cap (16) still refuses. Pending sockets still
never evict an established one.

### R13. Who is told the desktop state

The remote access state (device list, pairing in progress) is sent only to windows
whose page passes the same "is one of the app's own pages" check the IPC handlers use.
Other windows that share the preload, such as sign-in popups, receive nothing.

### R14. `detach` carries `ack` (amends R5)

The messages that carry `ack` and are freshness-checked are `input`, `resize`,
`attach`, `detach` and sign-out. A `detach` without `ack` is an invalid frame; a stale
one is dropped with `error: stale` and the session stays attached.

### R15. A pairing link never replaces a pairing by itself (amends R7)

When the phone already holds a usable identity and is opened with a `#pair=` link, it
shows a confirmation ("This phone is already paired with a computer. Pair with a new
one?") before any pairing request is sent. Declining discards the offer and connects
with the stored identity. The stored identity is replaced only when the new pairing
has completed and its `tag2` has verified.

### R16. A finished pairing outlives its offer by 30 s (amends R3 step 5)

A `paired` outcome stays retrievable through `/api/pair/poll`, with the same poll tag,
for 30 s after the offer's expiry, so a code typed in the offer's last second is not
lost between two polls. Nothing else is extended: after the expiry `start`, `reveal`,
typing a code, and the `pending` and `rejected` outcomes answer as for an unknown
offer. A new offer still replaces the old one at once. The phone keeps polling for the
offer's two minutes plus these 30 s.

### R17. Disconnect from the desktop holds a device without unpairing it

- "Disconnect" in the desktop UI closes the device's sockets with 1008 and sends no
  `revoked`: the phone keeps its keys and the desktop keeps the device.
- The phone retries on its own, so the device id is also put on a hold list (saved in
  `remote-access.json`). While it is held, its upgrades are refused with 403;
  `GET /api/session` still answers that the cookie is known, so the phone keeps waiting
  instead of offering to pair again.
- The hold ends when the user allows the device again, revokes it, or it is dropped.

## Revision 4 (normative; adds to Revision 3)

A paired phone can start a new terminal. This lets a remote device start a process on
the desktop, so the phone chooses only among what the desktop offers and never says
what to run.

### R18. The desktop offers, the phone picks

Each app window declares to the main process the profiles it can open a terminal in
and, for each, the launchers the app itself would offer there: the plain shell and
the installed agent CLIs, with the profile's default marked. The main process gives
every profile and every launcher an id of its own (12 random bytes, base64url) and
sends the list, encrypted, right after `welcome` and whenever it changes:

`{ t: "launch", profiles: [{ id, profileKey, name, group, accentColor, launchers: [{ id, tool, label, isDefault }] }] }`

`profileKey`, `tool` and the names are for display and for placing the choice on the
right shelf. An id stays the same for as long as some window offers what it names and
is forgotten, for good, once none does.

### R19. `create`

`{ t: "create", reqId, profileId, launcherId, ack }`

- It is an ordinary v2 frame: encrypted, `ack`-carrying and freshness-checked (R5,
  R14). A `create` without `ack` is an invalid frame. A stale one starts nothing and is
  answered `create_error` with code `stale` under its `reqId`, in place of the generic
  `error: stale`, so the phone knows which request did not happen.
- The parser keeps only those five fields. Each id is 1 to 64 characters of
  `[A-Za-z0-9_-]`; `reqId` is a non-negative safe integer. There is no field for a
  command line, a path, an environment or a shell, and none is read.
- The main process looks both ids up in its **current** list. Either id unknown, or a
  launcher the chosen profile does not offer: `unknown_choice`. What it then forwards
  is the declaring window's own profile key and tool id, never a value from the phone.
  The window looks both up once more in what it offers at that moment.
- The answer is `{ t: "created", reqId, sessionId }` or
  `{ t: "create_error", reqId, code }`. The new terminal reaches the phone through the
  existing `terminals` list; `created` may arrive before the list that contains it.

### R20. Limits, per device

Counted per paired device, across all its sockets, so reconnecting resets nothing:

- one `create` in flight (`busy`);
- 4 requests per 60 s on the monotonic clock (R10), whatever their outcome, so
  guessing ids is limited as much as starting terminals (`rate_limited`);
- 8 terminals started by the device open at once (`too_many`). One stops counting when
  it leaves the terminal list (closed on the desktop).

The profile's own pane limit still applies (`profile_full`). The counts live with the
running server; turning remote access off and on, or restarting the app, clears them.

### R21. Only an app window acts

Panes belong to the renderer, so the main process forwards the resolved choice to the
one window that declared the profile, and only if that window passes the "is one of
the app's own pages" check of R13 at that moment. The declarations and the window's
answer are accepted under the same check, and an answer counts only from the window
that was asked. The window opens the terminal the way its own "new terminal" control
does: it shows the profile, then adds a pane with the chosen tool in the profile's
working directory.

A window closed to the tray is hidden, not destroyed, and background throttling is
off, so it still acts. When no such window exists the answer is `desktop_unavailable`
and the phone says "open AI Shelf on the computer". A window that is restoring or
switching profile answers `desktop_busy`; one that does not answer within 30 s is
reported as `timeout`.

### R22. A create is confirmed just before it starts

The window asks the main process "is request N still wanted?" immediately before
it starts the terminal. The answer is no once the request has timed out or the
connection that asked is closed (revoked, held, or dropped), so a terminal never
starts after the phone was told it failed, and never for a device that is no
longer allowed. When more than one window offers the profile, the request goes
to one that is showing an app page now.

## Revision 5 (normative; adds to Revision 4)

A paired phone can close a terminal, and is told which workspace each terminal belongs
to. Closing ends whatever runs in the pane, so it is held to the same rules as `create`.

### R23. The workspace is part of what the desktop declares

Each terminal a window declares carries `workspaceId` and `workspaceName`: the AI Shelf
workspace (profile group) its profile sits in. Each launch profile carries `workspaceId`
next to `group` (the name). The main process keeps them as text only, capped at 300 and
120 characters; anything else becomes an empty string. They reach the phone inside the
encrypted `terminals` and `launch` messages.

The phone uses them to show one workspace at a time. That is a view filter on the phone:
nothing is sent to the desktop when the user switches, and the choice is kept in the
phone's `localStorage`. They are never an input to `create` or `close`.

### R24. `close`

`{ t: "close", sessionId, ack }`

- An ordinary v2 frame: encrypted, `ack`-carrying and freshness-checked (R5, R14). A
  `close` without `ack` is an invalid frame. A stale one closes nothing and is answered
  `close_error` with code `stale` for its session.
- The parser keeps only those three fields. `sessionId` is 1 to 200 characters. There is
  no field for a signal, a force flag or a group of terminals, and none is read.
- The session must be in the desktop's **current** terminal list (the list a phone is
  shown); otherwise `unknown_session`, and no window is asked.
- The answer is `{ t: "closed", sessionId }` or `{ t: "close_error", sessionId, code }`.
  The terminal leaves the phone's list through the ordinary `terminals` message;
  `closed` may arrive before that list.

### R25. Limits, per device

Counted per paired device, across all its sockets (as in R20):

- one `close` in flight (`busy`);
- 10 requests per 60 s on the monotonic clock, whatever their outcome, an unknown
  session included (`rate_limited`). A stale request is refused before it is counted.

### R26. Only the declaring app window acts, after a last confirmation

The main process forwards the request only to the window that declared the session, and
only if that window passes the "is one of the app's own pages" check of R13 at that
moment; otherwise `desktop_unavailable`. No other window is tried. The window's answer
counts only from the window that was asked.

The window looks the session up again among its own panes, then asks the main process
"is request N still wanted?" immediately before it closes the pane (R22's rule). The
answer is no once the request has timed out (15 s) or the connection that asked is
closed, so a pane is never closed after the phone was told it was not, and never for a
device that is no longer allowed.

The window closes the pane the way its own close control does once the "still busy?"
question has been answered: the pane is recorded for "Reopen closed pane", its PTY is
killed and it leaves the layout. The phone asks that question itself, from the state it
already shows, before it sends `close`. A window that is restoring or switching profile
answers `desktop_busy`.
