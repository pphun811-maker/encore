/**
 * Number of consecutive rows after `currentIndex` that belong to the manual
 * "下一首播放" run. Marks are consumed by occurrence rather than by ID set so
 * a manually queued copy of a song never absorbs an identical playlist copy
 * sitting right behind it.
 */
export function manualNextBlockLength(
  tracks: readonly { id: number }[],
  currentIndex: number,
  insertedNextIds: readonly number[],
): number {
  if (
    currentIndex < 0 ||
    currentIndex >= tracks.length ||
    insertedNextIds.length === 0
  ) {
    return 0;
  }
  const remaining = new Map<number, number>();
  for (const id of insertedNextIds) {
    remaining.set(id, (remaining.get(id) ?? 0) + 1);
  }

  let length = 0;
  for (let index = currentIndex + 1; index < tracks.length; index += 1) {
    const id = tracks[index].id;
    const available = remaining.get(id) ?? 0;
    if (available === 0) break;
    if (available === 1) remaining.delete(id);
    else remaining.set(id, available - 1);
    length += 1;
  }
  return length;
}
