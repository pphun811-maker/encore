import { useLayoutEffect, useRef } from "react";

/**
 * FLIP animation for a list whose DOM order changes.
 *
 * Rows must carry a stable `data-flip-key` attribute. On a `nonce` change we
 * compare the previous row positions with the new ones and animate only the
 * difference, so songs visibly travel to their new slots when shuffle is
 * toggled. Unrelated renders (playback time, hover, etc.) do not animate.
 */
export function useFlipReorder(
  containerRef: React.RefObject<HTMLElement | null>,
  nonce: number,
  enabled: boolean,
) {
  const prevRects = useRef<Map<string, number> | null>(null);
  const prevNonce = useRef(nonce);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container || !enabled) {
      prevRects.current = null;
      prevNonce.current = nonce;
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

    const shouldAnimate =
      prevRects.current !== null && prevNonce.current !== nonce;
    if (
      shouldAnimate &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const before = prevRects.current!;
      for (const row of rows) {
        const key = row.dataset.flipKey;
        if (!key) continue;
        const oldTop = before.get(key);
        const newTop = nextRects.get(key);
        if (oldTop === undefined || newTop === undefined) continue;
        const delta = oldTop - newTop;
        if (Math.abs(delta) < 1) continue;
        row.animate(
          [
            { transform: `translateY(${delta}px)` },
            { transform: "translateY(0px)" },
          ],
          {
            // Mirrors --dur-flip / --ease-standard in index.css.
            duration: 620,
            easing: "cubic-bezier(0.12, 0.9, 0.12, 1)",
          },
        );
      }
    }

    prevRects.current = nextRects;
    prevNonce.current = nonce;
  });
}
