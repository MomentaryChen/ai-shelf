import type { ProfileForest } from "../types";

/** First candidate id that still exists in the forest, otherwise the first group. */
export function preferredVisibleGroupId(
  forest: ProfileForest | null | undefined,
  candidates: readonly (string | null | undefined)[],
): string | null {
  if (!forest) return null;
  for (const id of candidates) {
    if (id && forest.groups.some((group) => group.id === id)) return id;
  }
  return forest.groups[0]?.id ?? null;
}
