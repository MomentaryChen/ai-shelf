export type DeleteResult = { ok: true } | { ok: false; error: string };

/**
 * Delete a profile or a whole group, then tear down its terminals. Nothing is
 * discarded unless the delete succeeded; `profileIds` is read after it, so a
 * profile added or activated meanwhile is covered too.
 */
export async function deleteThenDiscard(opts: {
  remove: () => Promise<{ success: boolean; error?: string }>;
  profileIds: () => Iterable<string>;
  discard: (profileId: string) => void;
}): Promise<DeleteResult> {
  try {
    const r = await opts.remove();
    if (!r.success) return { ok: false, error: r.error ?? "unknown error" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  for (const id of new Set(opts.profileIds())) opts.discard(id);
  return { ok: true };
}
