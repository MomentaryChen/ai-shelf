import type { E2eeCrypto } from "../../shared/remote-e2ee.js";
import { nobleE2eeCrypto } from "./e2ee-noble.js";
import { createWebCryptoE2ee } from "./e2ee-webcrypto.js";

export type E2eeProviderKind = "webcrypto" | "noble";

export interface PickedE2eeProvider {
  kind: E2eeProviderKind;
  crypto: E2eeCrypto;
}

/**
 * WebCrypto where the page has it (HTTPS, localhost), noble otherwise (plain
 * HTTP on the local network, where `crypto.subtle` is undefined). A device
 * keeps the kind it paired with: its stored private key only works there.
 */
export function pickE2eeProvider(
  scope: { crypto?: { subtle?: unknown } } = globalThis,
): PickedE2eeProvider {
  const subtle = scope.crypto?.subtle;
  if (typeof subtle === "object" && subtle !== null) {
    return { kind: "webcrypto", crypto: createWebCryptoE2ee() };
  }
  return { kind: "noble", crypto: nobleE2eeCrypto };
}
