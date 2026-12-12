// Where the playing row parks inside an up-next list when it opens or the track
// changes: 80% of the way up from the bottom edge (~20% from the top). Only the
// most recent history entry peeks above it, and the rest of the height is free
// for what comes next. Shared by the immersive queue and the home drawer so the
// two surfaces can never drift apart.
export const QUEUE_ANCHOR_FROM_BOTTOM = 0.8;

/**
 * Scroll offset that puts `row` at `ratioFromBottom` of the visible list height.
 * Clamped at 0 because the first rows cannot scroll past the top.
 */
export function queueAnchorScrollTop(
  container: HTMLElement,
  row: HTMLElement,
  ratioFromBottom: number = QUEUE_ANCHOR_FROM_BOTTOM,
): number {
  const containerRect = container.getBoundingClientRect();
  const rowRect = row.getBoundingClientRect();
  // Rect geometry follows any transform on the panel (the home drawer scales
  // while it is opening) while `clientHeight` is the untransformed layout box,
  // so normalise the visual delta back into layout pixels before doing maths.
  const visibleHeight = container.clientHeight || containerRect.height;
  const scale =
    container.clientHeight > 0 ? containerRect.height / container.clientHeight : 1;
  const rowTop = scale > 0 ? (rowRect.top - containerRect.top) / scale : 0;
  const offsetFromTop = visibleHeight * (1 - ratioFromBottom);
  return Math.max(0, rowTop + container.scrollTop - offsetFromTop);
}
