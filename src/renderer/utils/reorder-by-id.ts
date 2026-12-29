/** Move item at dragId to the index of dropId (splice semantics). */
export function reorderById<T>(
  items: readonly T[],
  dragId: string,
  dropId: string,
  getId: (item: T) => string,
): T[] | null {
  if (dragId === dropId) return null;
  const ids = items.map(getId);
  const from = ids.indexOf(dragId);
  const to = ids.indexOf(dropId);
  if (from < 0 || to < 0) return null;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  return next;
}

/** Move item at dragId directly above / below dropId. Null when the order would not change. */
export function moveBesideId<T>(
  items: readonly T[],
  dragId: string,
  dropId: string,
  zone: "above" | "below",
  getId: (item: T) => string,
): T[] | null {
  const moved = items.find((item) => getId(item) === dragId);
  if (!moved || dragId === dropId) return null;
  const next = items.filter((item) => item !== moved);
  const target = next.findIndex((item) => getId(item) === dropId);
  if (target < 0) return null;
  next.splice(zone === "above" ? target : target + 1, 0, moved);
  return next.every((item, i) => item === items[i]) ? null : next;
}
