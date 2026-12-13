/**
 * Cross-component "re-verify glass geometry now" signal.
 *
 * Some transitions hide a whole subtree without resizing it (the immersive view sets
 * `visibility: hidden` on the workspace, the window can be minimized or closed to the tray) and
 * then change the window size while it is hidden. Every LiquidGlass instance listens for this
 * event and re-measures itself with no size threshold, so a stale displacement map can never
 * survive a hidden round trip.
 */
const GLASS_RESYNC_EVENT = "am:glass-resync";

export function requestGlassResync(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(GLASS_RESYNC_EVENT));
}

export function subscribeGlassResync(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(GLASS_RESYNC_EVENT, listener);
  return () => window.removeEventListener(GLASS_RESYNC_EVENT, listener);
}
