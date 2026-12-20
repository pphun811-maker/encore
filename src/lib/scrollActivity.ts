/**
 * Marks a scroll container `<el data-scrolling="true">` while it is moving and removes it
 * ~150ms after its last scroll event.
 *
 * While a list scrolls under a stationary cursor Chromium re-hit-tests and moves `:hover`
 * from row to row every frame, firing pointerover/out and paint invalidations (and starting
 * every row's hover colour / action-button opacity transitions). The CSS rule in index.css
 * suspends pointer targeting on the scroller's content for the duration of the gesture, so
 * rows stay inert until scrolling settles; hover/click works normally again right after.
 */
export function installScrollActivity(): () => void {
  const timers = new Map<HTMLElement, number>();

  const onScroll = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    if (target.dataset.scrolling !== "true") target.dataset.scrolling = "true";
    const previous = timers.get(target);
    if (previous !== undefined) window.clearTimeout(previous);
    const timer = window.setTimeout(() => {
      timers.delete(target);
      delete target.dataset.scrolling;
    }, 150);
    timers.set(target, timer);
  };

  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  return () => {
    window.removeEventListener("scroll", onScroll, { capture: true });
    for (const [element, timer] of timers) {
      window.clearTimeout(timer);
      delete element.dataset.scrolling;
    }
    timers.clear();
  };
}
