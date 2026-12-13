import { useLayoutEffect, useState } from "react";

export interface ScrollEdges {
  atTop: boolean;
  atBottom: boolean;
}

/**
 * Tracks whether a scroll container is at its top / bottom edge.
 *
 * `revision` lets callers force a re-measure after content changes (queue
 * length, panel visibility), since those don't fire a scroll event. It must
 * also change whenever the observed element unmounts and comes back (e.g. a
 * panel switching between two views): the effect binds to `ref.current` once
 * per run, so a run that happened while the element was absent leaves the
 * returned flags at their "both edges reached" defaults.
 */
export function useScrollEdges(
  ref: React.RefObject<HTMLElement | null>,
  revision: unknown,
): ScrollEdges {
  const [edges, setEdges] = useState<ScrollEdges>({
    atTop: true,
    atBottom: true,
  });

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;

    const measure = () => {
      const max = element.scrollHeight - element.clientHeight;
      const atTop = element.scrollTop <= 1;
      const atBottom = max <= 1 || element.scrollTop >= max - 1;
      setEdges((prev) =>
        prev.atTop === atTop && prev.atBottom === atBottom
          ? prev
          : { atTop, atBottom },
      );
    };

    measure();
    element.addEventListener("scroll", measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) {
      observer.observe(element.firstElementChild);
    }
    return () => {
      element.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [ref, revision]);

  return edges;
}
