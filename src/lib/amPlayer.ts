import { invoke } from "@tauri-apps/api/core";

export interface AmDrmStatusPayload {
  supported: boolean;
  keySystem: string;
  widevine: boolean;
  playready: boolean;
  authorized: boolean;
  storefront: string;
  error?: string | null;
}

export interface AmClockEvent {
  trackNonce: number;
  positionSec: number;
  durationSec: number;
  isPlaying: boolean;
}

export interface AmStateEvent {
  trackNonce: number;
  buffering: boolean;
  error?: string | null;
}

export interface AmEndedEvent {
  trackNonce: number;
  durationSec: number;
}

export interface AmLoadParams {
  trackNonce: number;
  songId: string;
  catalogId?: string | null;
  startSec: number;
  autoPlay: boolean;
}

const CLOCK_HARD_RESYNC_SEC = 0.25;

const MAX_AM_CLOCK_EXTRAPOLATION_SEC = 1.5;
const AM_CLOCK_STORE_DRIFT_GUARD_SEC = 1.8;

interface AmClockAnchor {
  trackNonce: number;
  anchorPosSec: number;
  anchorPerfMs: number;
  durationSec: number;
  rate: number;
  playing: boolean;
  valid: boolean;
}

const GLOBAL_AM_CLOCK_KEY = "__encoreAmClock";
const amClockHost = globalThis as Record<string, unknown>;
const amClock: AmClockAnchor =
  (amClockHost[GLOBAL_AM_CLOCK_KEY] as AmClockAnchor | undefined) ??
  ((amClockHost[GLOBAL_AM_CLOCK_KEY] = {
    trackNonce: 0,
    anchorPosSec: 0,
    anchorPerfMs: 0,
    durationSec: 0,
    rate: 1,
    playing: false,
    valid: false,
  }) as AmClockAnchor);

function clampTime(sec: number, durationSec: number): number {
  if (!Number.isFinite(sec) || sec < 0) return 0;
  if (Number.isFinite(durationSec) && durationSec > 0) {
    return Math.min(sec, durationSec);
  }
  return sec;
}

export function resetAmClock(): void {
  amClock.trackNonce = 0;
  amClock.anchorPosSec = 0;
  amClock.anchorPerfMs = 0;
  amClock.durationSec = 0;
  amClock.rate = 1;
  amClock.playing = false;
  amClock.valid = false;
}

export function snapAmClock(
  trackNonce: number,
  positionSec: number,
  durationSec: number,
  playing: boolean,
): void {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  amClock.trackNonce = trackNonce;
  amClock.anchorPosSec = clampTime(positionSec, safeDur);
  amClock.anchorPerfMs = performance.now();
  amClock.durationSec = safeDur;
  amClock.rate = 1;
  amClock.playing = playing;
  amClock.valid = true;
}

export function syncAmClockFromEvent(snapshot: AmClockEvent): void {
  const now = performance.now();
  const safeDur =
    Number.isFinite(snapshot.durationSec) && snapshot.durationSec > 0
      ? snapshot.durationSec
      : amClock.trackNonce === snapshot.trackNonce
        ? amClock.durationSec
        : 0;
  const targetPos = clampTime(snapshot.positionSec, safeDur);

  if (
    !amClock.valid ||
    amClock.trackNonce !== snapshot.trackNonce ||
    !snapshot.isPlaying ||
    !amClock.playing
  ) {
    amClock.trackNonce = snapshot.trackNonce;
    amClock.anchorPosSec = targetPos;
    amClock.anchorPerfMs = now;
    amClock.durationSec = safeDur;
    amClock.rate = 1;
    amClock.playing = snapshot.isPlaying;
    amClock.valid = true;
    return;
  }

  const elapsed = Math.max(0, (now - amClock.anchorPerfMs) / 1000) * amClock.rate;
  const predicted = clampTime(amClock.anchorPosSec + elapsed, safeDur);
  const errSec = targetPos - predicted;

  if (Math.abs(errSec) >= CLOCK_HARD_RESYNC_SEC) {
    amClock.anchorPosSec = targetPos;
    amClock.rate = 1;
  } else if (errSec >= 0) {
    amClock.anchorPosSec = clampTime(predicted + errSec * 0.35, safeDur);
    amClock.rate = Math.min(1.03, 1 + errSec * 0.4);
  } else {
    // Keep AMLL word-by-word lyrics monotonic; converge smoothly instead of stepping back.
    amClock.anchorPosSec = predicted;
    amClock.rate = Math.max(0.95, 1 + errSec * 0.6);
  }
  amClock.anchorPerfMs = now;
  amClock.durationSec = safeDur;
  amClock.playing = true;
}

export function setAmClockPlaying(playing: boolean, liveTime?: number): void {
  if (!amClock.valid) return;
  if (!playing && typeof liveTime === "number" && Number.isFinite(liveTime)) {
    amClock.anchorPosSec = clampTime(liveTime, amClock.durationSec);
  }
  amClock.anchorPerfMs = performance.now();
  amClock.rate = 1;
  amClock.playing = playing;
}

export function getLiveAmTime(
  trackNonce: number,
  fallbackTime: number,
  isPlaying = true,
  windowVisible = true,
): number {
  if (amClock.valid && amClock.trackNonce === trackNonce) {
    if (!amClock.playing || !isPlaying) {
      return amClock.anchorPosSec;
    }
    const rawElapsed = Math.max(
      0,
      (performance.now() - amClock.anchorPerfMs) / 1000,
    );
    const boundedElapsed =
      Math.min(rawElapsed, MAX_AM_CLOCK_EXTRAPOLATION_SEC) * amClock.rate;
    const extrapolated = clampTime(
      amClock.anchorPosSec + boundedElapsed,
      amClock.durationSec,
    );
    if (
      windowVisible &&
      Number.isFinite(fallbackTime) &&
      Math.abs(extrapolated - fallbackTime) > AM_CLOCK_STORE_DRIFT_GUARD_SEC
    ) {
      snapAmClock(trackNonce, fallbackTime, amClock.durationSec, true);
      return fallbackTime;
    }
    return extrapolated;
  }
  return fallbackTime;
}

export function isAmClockValid(trackNonce: number): boolean {
  return amClock.valid && amClock.trackNonce === trackNonce;
}

export function getAmClockDuration(trackNonce: number): number {
  return amClock.valid && amClock.trackNonce === trackNonce ? amClock.durationSec : 0;
}

export const amPlayer = {
  probeDrm: () => invoke<AmDrmStatusPayload>("am_player_probe_drm"),
  init: () => invoke<AmDrmStatusPayload>("am_player_init"),
  load: (params: AmLoadParams) =>
    invoke<void>("am_player_load", {
      trackNonce: params.trackNonce,
      songId: params.songId,
      catalogId: params.catalogId ?? null,
      startSec: params.startSec,
      autoPlay: params.autoPlay,
    }),
  play: () => invoke<void>("am_player_play"),
  pause: () => invoke<void>("am_player_pause"),
  seek: (positionSec: number) => invoke<void>("am_player_seek", { positionSec }),
  setVolume: (volume: number, muted: boolean) =>
    invoke<void>("am_player_set_volume", { volume, muted }),
  stop: () => invoke<void>("am_player_stop"),
  destroy: () => invoke<void>("am_player_destroy"),
};
