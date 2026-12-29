import type { PairFragment, PairOffer } from "./hash.js";
import type { DeviceKeyStore } from "./keystore.js";

/** What the page does first, given the link it was opened with and what is stored here. */
export type BootPlan =
  /** No usable offer: carry on with whatever pairing this phone has. */
  | { kind: "resume"; notice: "invalid_link" | null }
  | { kind: "pair"; offer: PairOffer }
  /** A working pairing is stored here: the user decides before anything is sent. */
  | { kind: "confirm_replace"; offer: PairOffer };

/**
 * A `#pair=` link is only a link: anyone can send one. Opening it must never
 * be enough to move a paired phone to another computer, so a stored identity
 * puts a question in front of the pairing instead of being replaced by it.
 */
export async function planBoot(
  fragment: PairFragment,
  keyStore: Pick<DeviceKeyStore, "load">,
): Promise<BootPlan> {
  if (!fragment.present) return { kind: "resume", notice: null };
  if (!fragment.offer) return { kind: "resume", notice: "invalid_link" };
  const stored = await keyStore.load();
  return { kind: stored.status === "ok" ? "confirm_replace" : "pair", offer: fragment.offer };
}
