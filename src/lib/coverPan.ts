/**
 * Shared vertical pan choreography for full-bleed covers
 * (playlist / artist hero + immersive static fullscreen backdrop).
 *
 * The cover image is rendered slightly larger than its viewport (cover-fit box)
 * and panned across the excess height with an ease-in-out sine leg, alternating
 * between the bottom and top crop. Turning the pan off eases the cover back to
 * its centered origin with ease-out cubic over 820ms.
 */
export const COVER_PAN_ORIGIN_PCT = 50;
export const COVER_PAN_SPEED_PX_PER_SEC = 11;
export const COVER_PAN_RESET_MS = 820;
export const COVER_PAN_MIN_LEG_MS = 600;

export function coverPanEaseInOutSine(t: number): number {
  return -(Math.cos(Math.PI * t) - 1) / 2;
}

export function coverPanEaseOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export interface CoverPanHost {
  /** Current vertical overflow (px) of the cover-fit box, or null if unmeasurable. */
  measureExcess: () => number | null;
  /** Apply the pan position (0–100 vertical crop percentage). */
  applyPct: (pct: number) => void;
  /** Resting crop position used on reset/first frame; defaults to 50. */
  getOriginPct?: () => number;
  /** Whether panning is currently allowed (playing / visible / not reduced-motion…). */
  canPan: () => boolean;
}

export interface CoverPanController {
  getPct: () => number;
  getDirection: () => 0 | 100;
  isPanning: () => boolean;
  isResetting: () => boolean;
  /** Begin (or restart) a pan leg from the current position. */
  start: () => void;
  /** Resume after a pause if not already panning. */
  resume: () => void;
  /** Pause panning without changing position. */
  pause: () => void;
  /** Animate (or snap) back to the centered origin. */
  reset: (immediate?: boolean) => void;
  /** Cancel any motion and snap to the centered origin / initial direction. */
  snapToOrigin: () => void;
  /** Cancel all rAFs without moving or resetting position. */
  cancel: () => void;
  dispose: () => void;
}

export function createCoverPanController(
  host: CoverPanHost,
): CoverPanController {
  let pct = COVER_PAN_ORIGIN_PCT;
  let dir: 0 | 100 = 100;
  let panRaf = 0;
  let resetRaf = 0;
  let startPct = COVER_PAN_ORIGIN_PCT;
  let endPct: 0 | 100 = 100;
  let startedAt = 0;
  let legMs = 1000;

  const originPct = () => {
    const raw = host.getOriginPct?.();
    if (raw === undefined || !Number.isFinite(raw)) {
      return COVER_PAN_ORIGIN_PCT;
    }
    return Math.max(0, Math.min(100, raw));
  };

  const cancelPan = () => {
    if (panRaf) {
      window.cancelAnimationFrame(panRaf);
      panRaf = 0;
    }
  };
  const cancelReset = () => {
    if (resetRaf) {
      window.cancelAnimationFrame(resetRaf);
      resetRaf = 0;
    }
  };

  const legDurationMs = (from: number, to: number, excess: number) => {
    const distancePx = (Math.abs(to - from) / 100) * Math.max(1, excess);
    return Math.max(
      COVER_PAN_MIN_LEG_MS,
      (distancePx / COVER_PAN_SPEED_PX_PER_SEC) * 1000,
    );
  };

  const tick = (now: number) => {
    panRaf = 0;
    if (!host.canPan()) return;
    const excess = host.measureExcess();
    if (excess == null || excess < 2) {
      host.applyPct(pct);
      return;
    }
    const t = Math.min(1, (now - startedAt) / legMs);
    pct = startPct + (endPct - startPct) * coverPanEaseInOutSine(t);
    host.applyPct(pct);
    if (t >= 1) {
      startPct = endPct;
      endPct = endPct === 100 ? 0 : 100;
      dir = endPct;
      startedAt = now;
      legMs = legDurationMs(startPct, endPct, excess);
    }
    panRaf = window.requestAnimationFrame(tick);
  };

  const start = () => {
    cancelPan();
    cancelReset();
    const excess = host.measureExcess();
    host.applyPct(pct);
    if (!host.canPan() || excess == null || excess < 2) return;
    startPct = pct;
    endPct = dir;
    if (Math.abs(startPct - endPct) < 0.5) {
      endPct = endPct === 100 ? 0 : 100;
      dir = endPct;
    }
    startedAt = performance.now();
    legMs = legDurationMs(startPct, endPct, excess);
    panRaf = window.requestAnimationFrame(tick);
  };

  const reset = (immediate = false) => {
    cancelPan();
    cancelReset();
    const fromY = pct;
    const targetPct = originPct();
    if (immediate || Math.abs(fromY - targetPct) < 0.05) {
      pct = targetPct;
      dir = 100;
      host.applyPct(pct);
      return;
    }
    const started = performance.now();
    const frame = (now: number) => {
      const t = Math.min(1, (now - started) / COVER_PAN_RESET_MS);
      pct =
        fromY +
        (targetPct - fromY) * coverPanEaseOutCubic(t);
      host.applyPct(pct);
      if (t < 1) {
        resetRaf = window.requestAnimationFrame(frame);
      } else {
        resetRaf = 0;
        pct = targetPct;
        dir = 100;
        host.applyPct(pct);
      }
    };
    resetRaf = window.requestAnimationFrame(frame);
  };

  const snapToOrigin = () => {
    cancelPan();
    cancelReset();
    pct = originPct();
    dir = 100;
    host.applyPct(pct);
  };

  const cancel = () => {
    cancelPan();
    cancelReset();
  };

  return {
    getPct: () => pct,
    getDirection: () => dir,
    isPanning: () => panRaf !== 0,
    isResetting: () => resetRaf !== 0,
    start,
    resume: () => {
      if (!panRaf && !resetRaf) start();
    },
    pause: cancelPan,
    reset,
    snapToOrigin,
    cancel,
    dispose: cancel,
  };
}
