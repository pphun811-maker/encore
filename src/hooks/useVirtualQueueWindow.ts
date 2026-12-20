import { useLayoutEffect, useRef, useState, type RefObject } from "react";

const QUEUE_OVERSCAN = 16;
const QUEUE_REWINDOW_MARGIN = 4;

export interface UseVirtualQueueWindowOptions {
  scrollerRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLElement | null>;
  totalCount: number;
  rowHeight: number;
  rowStride: number;
  dividerAfterCount: number;
  dividerOffset: number;
  enabled: boolean;
}

export interface VirtualQueueWindow {
  start: number;
  end: number;
  totalHeight: number;
  hasDivider: boolean;
  dividerTop: number;
  slotTop: (index: number) => number;
}

/**
 * Shared row-window virtualizer for fixed-pitch queue lists (QueueDrawer and
 * ImmersiveQueuePanel). Keeps only the visible slice +/- overscan mounted in
 * the DOM so opening or scrolling a 1,000-2,400 track queue stays O(viewport)
 * instead of mounting thousands of React fibers and DOM nodes.
 */
export function useVirtualQueueWindow({
  scrollerRef,
  listRef,
  totalCount,
  rowHeight,
  rowStride,
  dividerAfterCount,
  dividerOffset,
  enabled,
}: UseVirtualQueueWindowOptions): VirtualQueueWindow {
  const hasDivider = dividerAfterCount > 0 && dividerAfterCount < totalCount;
  const rowGap = Math.max(0, rowStride - rowHeight);
  const totalHeight =
    totalCount <= 0
      ? 0
      : totalCount * rowStride - rowGap + (hasDivider ? dividerOffset : 0);

  const [range, setRange] = useState<{ start: number; end: number }>(() => ({
    start: 0,
    end: Math.min(totalCount, QUEUE_OVERSCAN * 2 + 16),
  }));
  const rangeRef = useRef(range);
  rangeRef.current = range;

  const paramsRef = useRef({
    totalCount,
    rowStride,
    hasDivider,
    dividerAfterCount,
    dividerOffset,
  });
  paramsRef.current = {
    totalCount,
    rowStride,
    hasDivider,
    dividerAfterCount,
    dividerOffset,
  };

  useLayoutEffect(() => {
    if (!enabled) return;
    const scroller = scrollerRef.current;
    const list = listRef.current;
    if (!scroller || !list) return;

    let rafId: number | null = null;

    const compute = (force: boolean) => {
      rafId = null;
      const p = paramsRef.current;
      if (p.totalCount <= 0) {
        if (rangeRef.current.start !== 0 || rangeRef.current.end !== 0) {
          const empty = { start: 0, end: 0 };
          rangeRef.current = empty;
          setRange(empty);
        }
        return;
      }

      const scrollerRect = scroller.getBoundingClientRect();
      const listRect = list.getBoundingClientRect();
      const scale =
        scroller.clientHeight > 0 && scrollerRect.height > 0
          ? scrollerRect.height / scroller.clientHeight
          : 1;
      const viewportH = scroller.clientHeight || 600;
      // Distance from the top of the upcoming list to the top of the visible viewport.
      const viewTop =
        scale > 0 ? (scrollerRect.top - listRect.top) / scale : 0;

      const dividerY = p.dividerAfterCount * p.rowStride;
      const toIndex = (y: number) => {
        if (y <= 0) return 0;
        if (p.hasDivider && y > dividerY) {
          return Math.floor(
            Math.max(0, y - p.dividerOffset) / Math.max(1, p.rowStride),
          );
        }
        return Math.floor(y / Math.max(1, p.rowStride));
      };

      const firstVisible = Math.max(0, Math.min(p.totalCount, toIndex(viewTop)));
      const lastVisible = Math.max(
        firstVisible,
        Math.min(p.totalCount, toIndex(viewTop + viewportH) + 1),
      );

      const prev = rangeRef.current;
      if (
        !force &&
        prev.end > prev.start &&
        prev.end <= p.totalCount &&
        (prev.start === 0 || firstVisible >= prev.start + QUEUE_REWINDOW_MARGIN) &&
        (prev.end === p.totalCount ||
          lastVisible <= prev.end - QUEUE_REWINDOW_MARGIN)
      ) {
        return;
      }

      const start = Math.max(0, firstVisible - QUEUE_OVERSCAN);
      const end = Math.min(p.totalCount, lastVisible + QUEUE_OVERSCAN);
      if (prev.start !== start || prev.end !== end) {
        const next = { start, end };
        rangeRef.current = next;
        setRange(next);
      }
    };

    const schedule = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => compute(false));
    };

    compute(true);
    // Re-check after initial scroll-to-anchor / scroll restoration rAF settles.
    const postRaf = window.requestAnimationFrame(() => compute(false));
    scroller.addEventListener("scroll", schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(scroller);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.cancelAnimationFrame(postRaf);
      scroller.removeEventListener("scroll", schedule);
      ro.disconnect();
    };
  }, [enabled, scrollerRef, listRef, totalCount, dividerAfterCount, rowStride]);

  const start = Math.max(0, Math.min(range.start, totalCount));
  const end = Math.max(start, Math.min(range.end, totalCount));
  const slotTop = (index: number) =>
    index * rowStride +
    (hasDivider && index >= dividerAfterCount ? dividerOffset : 0);
  const dividerTop = hasDivider ? dividerAfterCount * rowStride : 0;

  return {
    start,
    end,
    totalHeight,
    hasDivider,
    dividerTop,
    slotTop,
  };
}
