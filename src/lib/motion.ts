/**
 * Single source of truth for the JS side of the motion system.
 *
 * Every value here mirrors a CSS custom property in `src/index.css` (see the "Public motion API"
 * block at the top of that file). Change one, change the other — that is the whole point: JS
 * timers used to drift away from the CSS durations they were waiting for.
 */
export const MOTION_MS = {
  /** `--dur-instant` — menus, popovers */
  instant: 150,
  /** `--dur-quick` — small fades: dialogs, toasts, routes */
  quick: 200,
  /** `--dur-base` — press feedback, drawers, cross-fades */
  base: 260,
  /** `--dur-slow` — panel fades, immersive dock */
  slow: 320,
  /** `--dur-slower` — large spatial moves */
  slower: 400,
  /** `--dur-flip` — list reorder FLIP */
  flip: 620,
  /** `--dur-stage` — immersive stage cross-fade */
  stage: 290,
} as const;

export const MOTION_EASE = {
  /** `--ease-standard` */
  standard: "cubic-bezier(0.12, 0.9, 0.12, 1)",
  /** `--ease-emphasized` */
  emphasized: "cubic-bezier(0.22, 1, 0.36, 1)",
  /** `--ease-fade` */
  fade: "cubic-bezier(0.4, 0, 0.2, 1)",
} as const;

/**
 * A state machine that unmounts after an exit transition needs a little slack after the CSS
 * duration so the last frame is actually painted before the node disappears.
 */
export const MOTION_EXIT_BUFFER_MS = 20;

/**
 * The one enter/exit used by every floating liquid-glass capsule — the TitleBar context pill
 * (page / playlist name) and the bottom toast + confirm slot. Mirrors `.am-glass-fade` in
 * `index.css` (`transform` + per-layer `opacity`, `--dur-quick`); pass it to
 * `useAnimatedPresence` so the node outlives the exit transition.
 */
export const GLASS_FADE_MS = MOTION_MS.quick;

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
