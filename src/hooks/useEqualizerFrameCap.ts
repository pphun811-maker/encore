import { useEffect } from "react";

const FRAME_INTERVAL_MS = 1000 / 30;

export function useEqualizerFrameCap(active: boolean) {
  useEffect(() => {
    if (!active) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const animations = new WeakMap<Element, Animation>();
    const startedAt = performance.now();
    // Live browser-indexed collection: O(1) length check when no equalizer bars are mounted,
    // avoiding a full-DOM querySelectorAll scan 30 times per second.
    const eqBars = document.getElementsByClassName("am-eq-bar");

    const tick = () => {
      const count = eqBars.length;
      if (count === 0) return;
      const elapsed = performance.now() - startedAt;

      for (let i = 0; i < count; i += 1) {
        const element = eqBars[i] as HTMLElement;
        let animation = animations.get(element);
        if (!animation || animation.playState === "idle") {
          animation = element.getAnimations()[0];
          if (!animation) continue;
          animation.pause();
          animations.set(element, animation);
        }

        if (
          animation.playState !== "paused" &&
          animation.playState !== "running"
        ) {
          continue;
        }

        if (
          element.checkVisibility({
            checkOpacity: true,
            checkVisibilityCSS: true,
            contentVisibilityAuto: true,
          })
        ) {
          animation.currentTime = elapsed;
        }
      }
    };

    tick();
    const timer = window.setInterval(tick, FRAME_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [active]);
}
