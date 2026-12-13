import { useEffect, useLayoutEffect, useRef } from "react";
import { MOTION_EASE, MOTION_MS, prefersReducedMotion } from "./motion";

/**
 * FLIP animation for a list whose DOM order changes.
 *
 * Rows must carry a stable `data-flip-key` attribute. On a `nonce` change we
 * compare the previous row positions with the new ones and animate only the
 * difference, so songs visibly travel to their new slots when shuffle is
 * toggled. Unrelated renders (playback time, hover, etc.) do not animate.
 *
 * `signature` is an optional "the row set changed" hint (e.g. queue length). It re-measures
 * without animating, so the next reorder never compares against positions from a list that no
 * longer exists.
 */
export function useFlipReorder(
  containerRef: React.RefObject<HTMLElement | null>,
  nonce: number,
  enabled: boolean,
  signature?: string | number,
) {
  const prevRects = useRef<Map<string, number> | null>(null);
  const prevNonce = useRef(nonce);
  const prevSignature = useRef(signature);
  const activeAnims = useRef<Map<Element, Animation>>(new Map());

  useEffect(
    () => () => {
      for (const anim of activeAnims.current.values()) anim.cancel();
      activeAnims.current.clear();
    },
    [],
  );

  // Measuring every row forces a synchronous layout, so this only runs when the order actually
  // changed (or the list became measurable). Without the dependency array it ran on every render
  // — playback time, lyric highlight, hover — re-measuring the whole queue each time.
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) {
      prevRects.current = null;
      prevNonce.current = nonce;
      prevSignature.current = signature;
      return;
    }

    const rows = Array.from(
      container.querySelectorAll<HTMLElement>("[data-flip-key]"),
    );
    const containerTop =
      container.getBoundingClientRect().top - container.scrollTop;
    const nextRects = new Map<string, number>();
    for (const row of rows) {
      const key = row.dataset.flipKey;
      if (!key) continue;
      nextRects.set(key, row.getBoundingClientRect().top - containerTop);
    }

    // Only a nonce bump means "the order was rearranged". Anything else that re-runs this effect
    // (the panel just became measurable, the row set changed) must refresh the baseline silently —
    // otherwise the rows glide to wherever they already are, which reads as a phantom reorder.
    const shouldAnimate =
      prevRects.current !== null &&
      prevNonce.current !== nonce &&
      prevSignature.current === signature;
    if (shouldAnimate && !prefersReducedMotion()) {
      const before = prevRects.current!;
      for (const row of rows) {
        const key = row.dataset.flipKey;
        if (!key) continue;
        const oldTop = before.get(key);
        const newTop = nextRects.get(key);
        if (oldTop === undefined || newTop === undefined) continue;
        const delta = oldTop - newTop;
        if (Math.abs(delta) < 1) continue;
        // A row can still be travelling from the previous shuffle; stacking another translation
        // on top of it is what made rapid shuffle clicks look scrambled.
        activeAnims.current.get(row)?.cancel();
        const animation = row.animate(
          [
            { transform: `translateY(${delta}px)` },
            { transform: "translateY(0px)" },
          ],
          {
            // Mirrors --dur-flip / --ease-standard in index.css.
            duration: MOTION_MS.flip,
            easing: MOTION_EASE.standard,
          },
        );
        activeAnims.current.set(row, animation);
      }
    }

    prevRects.current = nextRects;
    prevNonce.current = nonce;
    prevSignature.current = signature;
  }, [containerRef, nonce, enabled, signature]);
}
