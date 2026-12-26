import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { LayoutReason } from "@applemusic-like-lyrics/core";
import type { LyricPlayerRef } from "@applemusic-like-lyrics/react";
import { useLyricAutoAlign } from "../lib/lyricAutoAlign";
import { getLiveAudioTime } from "./useAudioEngine";

// ~60 FPS cap: 15ms threshold ticks every frame on 60Hz, every 2nd on 120Hz,
// and every 3rd on 165Hz (~55 FPS), preventing 165Hz main-thread & GPU oversampling
// without any visual degradation.
const MIN_FRAME_INTERVAL_MS = 15;
// Keep ±6 lines around the current line built; dispose detached lines beyond that
// so WAAPI mask/glow animations do not accumulate 200-300 MB over long songs.
// AMLL's own `show()` lazily rebuilds any pruned line when scrolled or seeked back.
const PRUNE_KEEP_RADIUS = 6;
// Safety margin around each word's active animation window so edge frames are never clipped.
const ANIM_WINDOW_PAD_MS = 24;

interface MaskAnimatorInternal {
  animations?: Animation[];
  totalFadeDuration?: number;
}

interface SplittedWordInternal {
  elementAnimations?: Animation[];
}

interface PrunableLine {
  built?: boolean;
  isEnabled?: boolean;
  lyricLine?: { startTime?: number };
  maskAnimator?: MaskAnimatorInternal;
  splittedWords?: SplittedWordInternal[];
  disposeElements?: () => void;
}

interface SpringInternal {
  getCurrentPosition?: () => number;
  arrived?: () => boolean;
}

interface PrunableGroup {
  element?: HTMLElement;
  mainLine?: PrunableLine;
  bgLine?: PrunableLine;
  posY?: SpringInternal;
  top?: number;
  onLineSizeChange?: (size: [number, number]) => void;
}

interface InternalLyricPlayer {
  currentLyricGroups?: PrunableGroup[];
  size?: [number, number];
  defaultLineHeight?: number;
  lyricGroupSize?: WeakMap<object, [number, number]>;
  layoutCalculator?: {
    updateUnmeasuredHeights?: (height: number) => void;
    setLineHeight?: (index: number, height: number) => void;
  };
  scrollState?: {
    isAutoAlignSuspended?: boolean;
  };
  seekDetector?: {
    reset?: () => void;
  };
  resetScroll?: () => void;
  getElement?: () => HTMLElement;
  onResize?: () => void;
  getCurrentTime?: () => number;
  getLyricLines?: () => Array<{ endTime?: number }>;
  timelineController?: {
    getSnapshot?: () =>
      | { scrollToIndex?: number; isEndOfSong?: boolean }
      | undefined;
  };
}

// Duration after entering/switching to lyrics during which late ResizeObserver
// measurements of newly mounted lines snap immediately instead of springing up
// from AMLL's initial `window.innerHeight * 2` offscreen seed.
const INITIAL_SNAP_GUARD_MS = 260;

interface MaskAnimMeta {
  activeStartMs: number;
  activeEndMs: number;
  durationMs: number;
  lastAppliedMs: number;
}

interface ElementAnimMeta {
  activeStartMs: number;
  activeEndMs: number;
  lastAppliedMs: number;
}

const maskAnimMetaCache = new WeakMap<Animation, MaskAnimMeta>();
const elementAnimMetaCache = new WeakMap<Animation, ElementAnimMeta>();

function getMaskAnimMeta(
  anim: Animation,
  fallbackDurationMs: number,
): MaskAnimMeta {
  const cached = maskAnimMetaCache.get(anim);
  if (cached) return cached;

  const effect = anim.effect as KeyframeEffect | null;
  const timing = effect?.getComputedTiming?.();
  const rawDuration = Number(timing?.duration ?? fallbackDurationMs);
  const durationMs =
    Number.isFinite(rawDuration) && rawDuration > 0
      ? rawDuration
      : Math.max(1, fallbackDurationMs);

  let activeStartMs = 0;
  let activeEndMs = durationMs;

  try {
    const frames = effect?.getKeyframes?.();
    if (Array.isArray(frames) && frames.length >= 2) {
      const positions = frames.map((kf) =>
        String(
          (kf as Record<string, unknown>).maskPosition ??
            (kf as Record<string, unknown>).webkitMaskPosition ??
            "",
        ),
      );
      const firstPos = positions[0];
      const lastPos = positions[positions.length - 1];
      if (firstPos !== "") {
        let firstDiff = -1;
        for (let i = 1; i < positions.length; i += 1) {
          if (positions[i] !== firstPos) {
            firstDiff = i;
            break;
          }
        }
        if (firstDiff === -1) {
          activeStartMs = 0;
          activeEndMs = 0;
        } else {
          let lastDiff = positions.length - 1;
          for (let i = positions.length - 2; i >= 0; i -= 1) {
            if (positions[i] !== lastPos) {
              lastDiff = i;
              break;
            }
          }
          const getOffset = (idx: number) => {
            const kf = frames[idx];
            if (typeof kf.computedOffset === "number") return kf.computedOffset;
            if (typeof kf.offset === "number") return kf.offset;
            return idx / Math.max(1, frames.length - 1);
          };
          const startOff = getOffset(Math.max(0, firstDiff - 1));
          const endOff = getOffset(Math.min(frames.length - 1, lastDiff + 1));
          activeStartMs = Math.max(0, startOff * durationMs - ANIM_WINDOW_PAD_MS);
          activeEndMs = Math.min(
            durationMs,
            endOff * durationMs + ANIM_WINDOW_PAD_MS,
          );
        }
      }
    }
  } catch {
    // Fallback to full line duration if getKeyframes is unavailable.
  }

  const meta: MaskAnimMeta = {
    activeStartMs,
    activeEndMs,
    durationMs,
    lastAppliedMs: Number.NaN,
  };
  maskAnimMetaCache.set(anim, meta);
  return meta;
}

function getElementAnimMeta(anim: Animation): ElementAnimMeta {
  const cached = elementAnimMetaCache.get(anim);
  if (cached) return cached;

  const timing = anim.effect?.getComputedTiming?.();
  const rawDelay = Number(timing?.delay ?? 0);
  const rawDur = Number(timing?.duration ?? 0);
  const delay = Number.isFinite(rawDelay) ? rawDelay : 0;
  const duration = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
  const activeStartMs = Math.max(0, delay - ANIM_WINDOW_PAD_MS);
  const activeEndMs = Math.max(
    activeStartMs,
    delay + duration + ANIM_WINDOW_PAD_MS,
  );

  const meta: ElementAnimMeta = {
    activeStartMs,
    activeEndMs,
    lastAppliedMs: Number.NaN,
  };
  elementAnimMetaCache.set(anim, meta);
  return meta;
}

function drivePausedAnimation(
  anim: Animation,
  targetMs: number,
  activeStartMs: number,
  activeEndMs: number,
  meta: { lastAppliedMs: number },
  force: boolean,
) {
  const wasRunning = anim.playState === "running";
  if (wasRunning) {
    anim.pause();
  }
  if (anim.playbackRate !== 1) {
    anim.playbackRate = 1;
  }

  if (force || wasRunning || Number.isNaN(meta.lastAppliedMs)) {
    anim.currentTime = targetMs;
    meta.lastAppliedMs = targetMs;
    return;
  }

  // Skip writing to animations resting on either plateau (not started yet or already finished).
  if (targetMs < activeStartMs && meta.lastAppliedMs < activeStartMs) return;
  if (targetMs > activeEndMs && meta.lastAppliedMs > activeEndMs) return;
  if (targetMs === meta.lastAppliedMs) return;

  anim.currentTime = targetMs;
  meta.lastAppliedMs = targetMs;
}

/**
 * Take over AMLL's active-line WAAPI animations (maskPosition, char glow textShadow,
 * word float) so they advance at the driver's ~60 FPS cadence instead of running
 * unconstrained at monitor refresh rate (e.g. 165 Hz) across every word on the line.
 * Only the 1-2 words currently inside their active sweep window are updated per frame.
 */
function syncEnabledLineAnimations(
  player: unknown,
  currentMs: number,
  force = false,
) {
  const internal = player as InternalLyricPlayer | undefined;
  const groups = internal?.currentLyricGroups;
  if (!Array.isArray(groups) || groups.length === 0) return;

  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    if (!group) continue;
    const lines = [group.mainLine, group.bgLine];
    for (const line of lines) {
      if (!line || !line.isEnabled) continue;
      const lineStart = Number(line.lyricLine?.startTime ?? 0);
      const relativeMs = Math.max(0, currentMs - lineStart);

      const maskAnims = line.maskAnimator?.animations;
      if (Array.isArray(maskAnims) && maskAnims.length > 0) {
        const fallbackDur = Math.max(
          1,
          Number(line.maskAnimator?.totalFadeDuration) || 1,
        );
        for (let j = 0; j < maskAnims.length; j += 1) {
          const anim = maskAnims[j];
          const meta = getMaskAnimMeta(anim, fallbackDur);
          const clampedMs = Math.min(meta.durationMs, relativeMs);
          drivePausedAnimation(
            anim,
            clampedMs,
            meta.activeStartMs,
            meta.activeEndMs,
            meta,
            force,
          );
        }
      }

      const words = line.splittedWords;
      if (Array.isArray(words) && words.length > 0) {
        for (let w = 0; w < words.length; w += 1) {
          const elemAnims = words[w]?.elementAnimations;
          if (!Array.isArray(elemAnims) || elemAnims.length === 0) continue;
          for (let a = 0; a < elemAnims.length; a += 1) {
            const anim = elemAnims[a];
            const meta = getElementAnimMeta(anim);
            drivePausedAnimation(
              anim,
              relativeMs,
              meta.activeStartMs,
              meta.activeEndMs,
              meta,
              force,
            );
          }
        }
      }
    }
  }
}

function getMaxLyricEndMs(player: unknown): number {
  const internal = player as InternalLyricPlayer | undefined;
  const lines = internal?.getLyricLines?.();
  if (!Array.isArray(lines) || lines.length === 0) return 0;
  let maxEnd = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const end = lines[i]?.endTime;
    if (typeof end === "number" && Number.isFinite(end) && end > maxEnd) {
      maxEnd = end;
    }
  }
  return maxEnd;
}

function getFocalLineIndex(player: unknown): number | null {
  const internal = player as InternalLyricPlayer | undefined;
  const idx = internal?.timelineController?.getSnapshot?.()?.scrollToIndex;
  return typeof idx === "number" && Number.isFinite(idx) ? idx : null;
}

function pruneOffscreenLines(player: unknown, focalIndex: number | null) {
  const internal = player as InternalLyricPlayer | undefined;
  const groups = internal?.currentLyricGroups;
  if (!Array.isArray(groups) || groups.length === 0) return;

  for (let i = 0; i < groups.length; i += 1) {
    if (focalIndex !== null && Math.abs(i - focalIndex) <= PRUNE_KEEP_RADIUS) {
      continue;
    }
    const group = groups[i];
    if (!group || group.element?.isConnected) continue;
    const lines = [group.mainLine, group.bgLine];
    for (const line of lines) {
      if (
        line &&
        line.built &&
        !line.isEnabled &&
        typeof line.disposeElements === "function"
      ) {
        line.disposeElements();
        line.built = false;
      }
    }
  }
}

function snapPlayerLayout(
  player: NonNullable<LyricPlayerRef["lyricPlayer"]>,
  viewportEl: HTMLElement | null,
  targetMs: number,
  isPlaying: boolean,
) {
  const internal = player as unknown as InternalLyricPlayer;
  const hostEl = internal.getElement?.() ?? viewportEl;

  // Prime AMLL's internal viewport size synchronously before its async
  // ResizeObserver fires; otherwise size === [0, 0] keeps lines unmounted
  // until ResizeObserver triggers a spring-animated LayoutReason.Resize.
  if (hostEl && Array.isArray(internal.size)) {
    const w = hostEl.clientWidth;
    const h = hostEl.clientHeight;
    if (w > 0 && h > 0 && (internal.size[0] !== w || internal.size[1] !== h)) {
      internal.size[0] = w;
      internal.size[1] = h;
      internal.onResize?.();
      if (typeof internal.defaultLineHeight === "number") {
        internal.layoutCalculator?.updateUnmeasuredHeights?.(
          internal.defaultLineHeight,
        );
      }
    }
  }

  // Clear any lingering scroll suspension and prime playing state BEFORE
  // snapping so `setCurrentTime` and `calcLayout(ContinuousScroll)` evaluate
  // the real playing layout and stay snapped cleanly.
  internal.resetScroll?.();
  if (isPlaying) {
    player.resume();
  }

  // Align timeline to `targetMs` and snap all springs directly to target Y
  // (LayoutReason.ContinuousScroll sets snapPosY=true without altering scroll
  // suspension state), bypassing AMLL's default `window.innerHeight * 2` seed.
  player.setCurrentTime(targetMs, true);
  internal.seekDetector?.reset?.();
  player.calcLayout(LayoutReason.ContinuousScroll);
  player.update(0);

  // Measure the now-connected visible lines synchronously and snap once more so
  // AMLL's upcoming ResizeObserver callback sees matching heights and skips
  // re-springing multi-line / translated lyrics.
  const groups = internal.currentLyricGroups;
  if (Array.isArray(groups) && groups.length > 0) {
    let anyMeasured = false;
    for (let i = 0; i < groups.length; i += 1) {
      const group = groups[i];
      const el = group?.element;
      if (!el || !el.isConnected) continue;
      const rect = el.getBoundingClientRect();
      const w = rect.width;
      const h = rect.height;
      if (w <= 0 || h <= 0) continue;
      const prevSize = internal.lyricGroupSize?.get(group);
      if (
        !prevSize ||
        Math.abs(prevSize[0] - w) > 0.5 ||
        Math.abs(prevSize[1] - h) > 0.5
      ) {
        internal.lyricGroupSize?.set(group, [w, h]);
        group.onLineSizeChange?.([w, h]);
        internal.layoutCalculator?.setLineHeight?.(i, h);
        anyMeasured = true;
      }
    }
    if (anyMeasured) {
      player.calcLayout(LayoutReason.ContinuousScroll);
      player.update(0);
    }
  }

  syncEnabledLineAnimations(player, targetMs, true);
}

function hasUnsnappedVisibleGroup(player: unknown): boolean {
  const internal = player as InternalLyricPlayer | undefined;
  if (internal?.scrollState?.isAutoAlignSuspended) return false;
  const groups = internal?.currentLyricGroups;
  if (!Array.isArray(groups) || groups.length === 0) return false;
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    if (!group?.posY || typeof group.top !== "number") continue;
    const curY = group.posY.getCurrentPosition?.();
    if (typeof curY !== "number") continue;
    if (Math.abs(curY - group.top) > 1.5) {
      return true;
    }
  }
  return false;
}

export interface UseAmllLyricDriverOptions {
  playerRef: RefObject<LyricPlayerRef | null>;
  viewportRef: RefObject<HTMLElement | null>;
  /** True when the containing lyrics view is mounted, visible, selected, and uncovered. */
  active: boolean;
  windowVisible: boolean;
  isPlaying: boolean;
  hasLyrics: boolean;
  trackId: number | null;
  seekNonce: number;
  scrubPreview?: number | null;
  /** Bumped when the lyrics panel freshly opens so initial snap runs again. */
  entryRevision?: number;
  /** Reference to the current lyricLines array so newly loaded lyrics snap cleanly. */
  lyricsKey?: unknown;
}

/**
 * Single throttled rAF driver for AMLL `<LyricPlayer disabled={true}>`.
 *
 * Replaces AMLL React's unthrottled monitor-Hz loop + Encore's duplicate clock loop
 * with one consolidated 60 FPS loop when focused, completely halts all loops & WAAPI
 * animations when unfocused/hidden/covered/paused, snaps cleanly back to the exact
 * playback position on refocus, and prunes far-offscreen detached lines to cap RAM.
 */
export function useAmllLyricDriver({
  playerRef,
  viewportRef,
  active,
  windowVisible,
  isPlaying,
  hasLyrics,
  trackId,
  seekNonce,
  scrubPreview = null,
  entryRevision = 0,
  lyricsKey,
}: UseAmllLyricDriverOptions) {
  const maintainAutoAlign = useLyricAutoAlign(playerRef, viewportRef);
  const [wakeActive, setWakeActive] = useState(false);

  const wakeTimerRef = useRef<number | null>(null);
  const positionedTrackRef = useRef<number | null>(null);
  const positionedLyricsKeyRef = useRef<unknown>(undefined);
  const snappedPlayerRef = useRef<unknown>(null);
  const lastEntryRevRef = useRef(entryRevision);
  const wasSuspendedRef = useRef(true);
  const lastPushedMsRef = useRef<number>(-1);
  const lastPrunedLineRef = useRef<number | null>(null);
  const maxLyricEndMsRef = useRef<number>(0);
  const snapGuardUntilRef = useRef<number>(0);
  const snapGuardLineRef = useRef<number | null>(null);
  const lastExplicitSeekRef = useRef({ nonce: seekNonce, preview: scrubPreview });
  const scrubPreviewRef = useRef<number | null>(scrubPreview);
  scrubPreviewRef.current = scrubPreview;

  // Keep lyrics animating whenever the view is mounted & the window isn't minimized:
  // losing OS focus to another app must not suspend the lyric animations.
  const isForeground = active && windowVisible;
  const shouldPlayAnimations = isForeground && isPlaying;

  const clearWakeTimer = useCallback(() => {
    if (wakeTimerRef.current !== null) {
      window.clearTimeout(wakeTimerRef.current);
      wakeTimerRef.current = null;
    }
  }, []);

  const wakeLyrics = useCallback(
    (durationMs = 2000) => {
      clearWakeTimer();
      setWakeActive(true);
      wakeTimerRef.current = window.setTimeout(() => {
        wakeTimerRef.current = null;
        setWakeActive(false);
      }, durationMs);
    },
    [clearWakeTimer],
  );

  useEffect(() => () => clearWakeTimer(), [clearWakeTimer]);

  // Reset tracking when the panel freshly opens so it snaps to the live line once.
  useEffect(() => {
    if (lastEntryRevRef.current !== entryRevision) {
      lastEntryRevRef.current = entryRevision;
      positionedTrackRef.current = null;
      positionedLyricsKeyRef.current = undefined;
      snappedPlayerRef.current = null;
      wasSuspendedRef.current = true;
      lastPrunedLineRef.current = null;
      snapGuardUntilRef.current = 0;
      snapGuardLineRef.current = null;
      lastExplicitSeekRef.current = { nonce: seekNonce, preview: scrubPreview };
    }
  }, [entryRevision, seekNonce, scrubPreview]);

  // When leaving foreground (blur, minimize, hidden, covered, switched away), halt wake
  // timers immediately, mark for clean seek-snap on return, and prune detached lines.
  useEffect(() => {
    if (!isForeground) {
      wasSuspendedRef.current = true;
      snappedPlayerRef.current = null;
      clearWakeTimer();
      setWakeActive(false);
      const player = playerRef.current?.lyricPlayer;
      if (player) {
        pruneOffscreenLines(player, getFocalLineIndex(player));
      }
      return;
    }

    if (isPlaying) {
      clearWakeTimer();
      setWakeActive(false);
      return;
    }

    // Paused in foreground (or returning focus while paused / seeking / changing track):
    // briefly drive springs so layout settles cleanly, then stop rAF.
    wakeLyrics(1800);
  }, [
    isForeground,
    isPlaying,
    hasLyrics,
    trackId,
    seekNonce,
    scrubPreview,
    clearWakeTimer,
    wakeLyrics,
    playerRef,
  ]);

  // Wake paused lyrics briefly on window resize so lines re-measure and settle.
  useEffect(() => {
    if (!isForeground || !hasLyrics || isPlaying) return;
    const onResize = () => wakeLyrics(1500);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [isForeground, hasLyrics, isPlaying, wakeLyrics]);

  // Explicit seeks (slider scrub, SMTC seek, keyboard seek) snap immediately.
  useEffect(() => {
    if (!isForeground || !hasLyrics) return;
    if (
      lastExplicitSeekRef.current.nonce === seekNonce &&
      lastExplicitSeekRef.current.preview === scrubPreview
    ) {
      return;
    }
    lastExplicitSeekRef.current = { nonce: seekNonce, preview: scrubPreview };
    const player = playerRef.current?.lyricPlayer;
    if (!player || wasSuspendedRef.current || snappedPlayerRef.current !== player) {
      return;
    }
    const targetSec = scrubPreview ?? getLiveAudioTime();
    const targetMs = Math.max(0, Math.round(targetSec * 1000));
    snapGuardUntilRef.current = 0;
    player.setCurrentTime(targetMs, true);
    player.update(0);
    syncEnabledLineAnimations(player, targetMs, true);
    positionedTrackRef.current = trackId;
    positionedLyricsKeyRef.current = lyricsKey;
    wasSuspendedRef.current = false;
    lastPushedMsRef.current = targetMs;
  }, [isForeground, hasLyrics, seekNonce, scrubPreview, trackId, lyricsKey, playerRef]);

  const syncInitial = useCallback((): boolean => {
    const player = playerRef.current?.lyricPlayer;
    if (!player) return false;
    const targetSec = scrubPreviewRef.current ?? getLiveAudioTime();
    const targetMs = Math.max(0, Math.round(targetSec * 1000));
    const trackChanged = positionedTrackRef.current !== trackId;
    const lyricsChanged =
      lyricsKey !== undefined && positionedLyricsKeyRef.current !== lyricsKey;
    const playerChanged = snappedPlayerRef.current !== player;
    const resumedFromSuspend = wasSuspendedRef.current;
    const largeGap =
      lastPushedMsRef.current >= 0 &&
      Math.abs(targetMs - lastPushedMsRef.current) > 800;
    const shouldSnap =
      trackChanged || lyricsChanged || playerChanged || resumedFromSuspend;

    if (shouldSnap) {
      lastPrunedLineRef.current = null;
      snapPlayerLayout(player, viewportRef.current, targetMs, isPlaying);
      snapGuardUntilRef.current = performance.now() + INITIAL_SNAP_GUARD_MS;
      snapGuardLineRef.current = getFocalLineIndex(player);
    } else {
      player.setCurrentTime(targetMs, largeGap);
      player.update(0);
      if (largeGap && isPlaying) {
        player.resume();
      }
      syncEnabledLineAnimations(player, targetMs, true);
    }

    positionedTrackRef.current = trackId;
    positionedLyricsKeyRef.current = lyricsKey;
    snappedPlayerRef.current = player;
    maxLyricEndMsRef.current = getMaxLyricEndMs(player);
    wasSuspendedRef.current = false;
    lastPushedMsRef.current = targetMs;
    return true;
  }, [isPlaying, lyricsKey, playerRef, trackId, viewportRef]);

  // Snap synchronously before browser paint whenever entering or switching to a
  // lyrics surface that already has a live LyricPlayer instance (e.g. switching
  // Queue -> Lyrics inside LyricsOverlay, or track change with cached lyrics).
  useLayoutEffect(() => {
    if (!isForeground || !hasLyrics) return;
    syncInitial();
  }, [isForeground, hasLyrics, trackId, lyricsKey, syncInitial]);

  // Consolidated 60 FPS driver loop: feeds monotonic clock, maintains auto-align,
  // advances AMLL springs, and prunes far-offscreen detached lines on line change.
  useEffect(() => {
    if (!isForeground || !hasLyrics) return;

    let rafId = 0;
    let lastUpdateMs = 0;
    let synced = syncInitial();

    // If paused and wake settled and initial snap already succeeded, zero rAF needed.
    if (!isPlaying && !wakeActive && synced) {
      return;
    }

    const tick = (now: number) => {
      if (!synced) {
        synced = syncInitial();
        if (!synced) {
          rafId = requestAnimationFrame(tick);
          return;
        }
        if (!isPlaying && !wakeActive) {
          return;
        }
      }

      if (lastUpdateMs > 0 && now - lastUpdateMs < MIN_FRAME_INTERVAL_MS) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      const dt = lastUpdateMs > 0 ? now - lastUpdateMs : 0;
      lastUpdateMs = now;

      const player = playerRef.current?.lyricPlayer;
      if (player) {
        // Catch remounted / StrictMode-replaced LyricPlayer instances immediately
        // so the fresh core instance is always snapped and resumed.
        if (snappedPlayerRef.current !== player) {
          syncInitial();
        }
        const focalBefore = getFocalLineIndex(player);
        if (
          snapGuardUntilRef.current > 0 &&
          now < snapGuardUntilRef.current &&
          focalBefore === snapGuardLineRef.current &&
          hasUnsnappedVisibleGroup(player)
        ) {
          player.calcLayout(LayoutReason.ContinuousScroll);
          player.update(0);
        }

        if (isPlaying) {
          const ms = Math.max(0, Math.round(getLiveAudioTime() * 1000));
          const prevMs = lastPushedMsRef.current;
          const jumpedBack = prevMs >= 0 && ms < prevMs - 500;
          const jumpedFar =
            prevMs >= 0 && Math.abs(ms - prevMs) > 1500;

          // Self-healing invariant: if AMLL ever thinks the song has ended while
          // playback is still well before the final line, or its internal timeline
          // drifted far from live audio (while user isn't scrolling), force a full
          // layout snap so lyrics can never stay stuck at the bottom.
          const internal = player as unknown as InternalLyricPlayer;
          const snapshot = internal.timelineController?.getSnapshot?.();
          const maxEndMs = maxLyricEndMsRef.current;
          const stuckAtEnd =
            Boolean(snapshot?.isEndOfSong) &&
            maxEndMs > 0 &&
            ms < maxEndMs - 1000;
          const playerTimeMs = internal.getCurrentTime?.();
          const internalDrift =
            !internal.scrollState?.isAutoAlignSuspended &&
            typeof playerTimeMs === "number" &&
            Number.isFinite(playerTimeMs) &&
            Math.abs(playerTimeMs - ms) > 2500;

          if (
            (jumpedBack && prevMs - ms > 3000) ||
            stuckAtEnd ||
            internalDrift
          ) {
            snapPlayerLayout(player, viewportRef.current, ms, true);
            snapGuardUntilRef.current = now + INITIAL_SNAP_GUARD_MS;
            snapGuardLineRef.current = getFocalLineIndex(player);
          } else {
            player.setCurrentTime(ms, jumpedBack || jumpedFar);
          }
          lastPushedMsRef.current = ms;
          maintainAutoAlign();
          const focalAfter = getFocalLineIndex(player);
          if (
            snapGuardUntilRef.current > 0 &&
            focalAfter !== snapGuardLineRef.current
          ) {
            // Song naturally advanced to the next line — release snap guard so
            // normal Apple Music spring scrolling takes over immediately.
            snapGuardUntilRef.current = 0;
          }
          player.update(dt);
          syncEnabledLineAnimations(player, ms);
        } else {
          player.update(dt);
        }

        const focalLine = getFocalLineIndex(player);
        if (focalLine !== lastPrunedLineRef.current) {
          lastPrunedLineRef.current = focalLine;
          pruneOffscreenLines(player, focalLine);
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    isForeground,
    hasLyrics,
    isPlaying,
    wakeActive,
    trackId,
    lyricsKey,
    syncInitial,
    maintainAutoAlign,
    playerRef,
  ]);

  return {
    playing: shouldPlayAnimations,
    wakeLyrics,
  };
}
