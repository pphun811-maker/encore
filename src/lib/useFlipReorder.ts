import { useEffect, useLayoutEffect, useRef } from "react";
import { MOTION_EASE, MOTION_MS, prefersReducedMotion } from "./motion";

function currentTranslateY(element: Element): number {
  const transform = window.getComputedStyle(element).transform;
  if (!transform || transform === "none") return 0;
  try {
    return new DOMMatrixReadOnly(transform).m42;
  } catch {
    return 0;
  }
}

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
 *
 * `ignoredKey` lets direct-manipulation dragging keep the lifted row under the pointer while the
 * remaining rows still FLIP into their preview slots. `durationMs` lets that preview use a snappier
 * duration than a full shuffle, while normal reorder/shuffle calls keep `--dur-flip`.
 */
export function useFlipReorder(
  containerRef: React.RefObject<HTMLElement | null>,
  nonce: number | string,
  enabled: boolean,
  signature?: string | number,
  ignoredKey?: string | null,
  durationMs: number = MOTION_MS.flip,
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

    for (const [element, animation] of activeAnims.current) {
      if (element.isConnected) continue;
      animation.cancel();
      activeAnims.current.delete(element);
    }

    const allRows = Array.from(
      container.querySelectorAll<HTMLElement>("[data-flip-key]"),
    );
    if (ignoredKey) {
      for (const row of allRows) {
        if (row.dataset.flipKey !== ignoredKey) continue;
        activeAnims.current.get(row)?.cancel();
        activeAnims.current.delete(row);
      }
    }
    const rows = allRows.filter(
      (row) => row.dataset.flipKey !== ignoredKey,
    );
    const containerTop =
      container.getBoundingClientRect().top - container.scrollTop;
    const nextRects = new Map<string, number>();
    const activeShifts = new Map<Element, number>();
    for (const row of rows) {
      const key = row.dataset.flipKey;
      if (!key) continue;
      const rawTop = row.getBoundingClientRect().top - containerTop;
      const activeAnimation = activeAnims.current.get(row);
      let shift = 0;
      // Baselines always describe layout slots, never an in-flight WAAPI
      // translation; otherwise a later interruption would add that shift twice.
      if (
        activeAnimation &&
        activeAnimation.playState !== "finished" &&
        activeAnimation.playState !== "idle"
      ) {
        shift = currentTranslateY(row);
        activeShifts.set(row, shift);
      }
      nextRects.set(
        key,
        rawTop - shift,
      );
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
        // A row can still be travelling from the previous reorder. Read its live translation
        // before cancelling so the next animation starts from the exact visible position instead
        // of snapping back to the previous logical slot.
        const previousAnim = activeAnims.current.get(row);
        const fromTop =
          previousAnim && previousAnim.playState !== "finished"
            ? oldTop +
              (activeShifts.get(row) ?? currentTranslateY(row))
            : oldTop;
        const delta = fromTop - newTop;
        if (previousAnim) {
          previousAnim.cancel();
          activeAnims.current.delete(row);
        }
        if (Math.abs(delta) < 0.5) continue;
        const animation = row.animate(
          [
            { transform: `translateY(${delta}px)` },
            { transform: "translateY(0px)" },
          ],
          {
            duration: durationMs,
            easing: MOTION_EASE.standard,
          },
        );
        activeAnims.current.set(row, animation);
        animation.addEventListener(
          "finish",
          () => {
            if (activeAnims.current.get(row) === animation) {
              activeAnims.current.delete(row);
            }
          },
          { once: true },
        );
      }
    }

    prevRects.current = nextRects;
    prevNonce.current = nonce;
    prevSignature.current = signature;
  }, [
    containerRef,
    nonce,
    enabled,
    signature,
    ignoredKey,
    durationMs,
  ]);
}
