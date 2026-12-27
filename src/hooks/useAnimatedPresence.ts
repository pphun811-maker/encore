import { useEffect, useState } from "react";
import { prefersReducedMotion } from "../lib/motion";

export interface AnimatedPresence {
  /** Keep the node in the tree while an exit transition plays */
  mounted: boolean;
  /** Drive the enter / exit transform + opacity */
  visible: boolean;
  /** True from the moment a close was requested until unmount */
  closing: boolean;
}

/**
 * Mount / enter / exit state machine with every pending callback tracked.
 *
 * The enter path deliberately waits two animation frames (mount, then flip to the visible state)
 * so the browser paints the starting transform first. The previous implementation nested an
 * untracked inner `requestAnimationFrame`, so a toggle inside one frame could fire after the
 * close branch had already run and leave the panel stuck open.
 *
 * @param open   whether the surface should be on screen
 * @param exitMs how long the exit transition lasts before unmounting
 */
export function useAnimatedPresence(
  open: boolean,
  exitMs: number,
  initiallyVisible = false,
): AnimatedPresence {
  const [mounted, setMounted] = useState(open);
  const [visible, setVisible] = useState(initiallyVisible && open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    let raf1 = 0;
    let raf2 = 0;
    let exitTimer = 0;
    let cancelled = false;

    if (open) {
      setClosing(false);
      setMounted(true);
      if (prefersReducedMotion()) {
        setVisible(true);
      } else {
        raf1 = requestAnimationFrame(() => {
          raf1 = 0;
          raf2 = requestAnimationFrame(() => {
            raf2 = 0;
            if (!cancelled) setVisible(true);
          });
        });
      }
    } else {
      setClosing(true);
      setVisible(false);
      const delay = prefersReducedMotion() ? 0 : exitMs;
      exitTimer = window.setTimeout(() => {
        exitTimer = 0;
        if (cancelled) return;
        setMounted(false);
        setClosing(false);
      }, delay);
    }

    return () => {
      cancelled = true;
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      if (exitTimer) window.clearTimeout(exitTimer);
    };
  }, [open, exitMs]);

  return { mounted, visible, closing };
}
