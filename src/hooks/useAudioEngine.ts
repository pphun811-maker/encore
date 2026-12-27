import { useCallback, useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { t } from "../i18n";
import { getWindowActivity, useWindowVisible } from "./useWindowActivity";
import {
  amPlayer,
  getAmClockDuration,
  getLiveAmTime,
  isAmClockValid,
  resetAmClock,
  setAmClockPlaying,
  snapAmClock,
  syncAmClockFromEvent,
  type AmClockEvent,
  type AmEndedEvent,
  type AmStateEvent,
} from "../lib/amPlayer";
import { getCachedTrackBpm, setCachedTrackBpm } from "../lib/audioTempo";
import { formatArtists, resizeCover } from "../lib/format";
import { KaraokeMixerEngine } from "../lib/karaokeEngine";
import { getLocalMediaProxyToken, localAudioUrl } from "../lib/localMedia";
import {
  api,
  isTauriRuntime,
  type AudioClockEvent,
  type AudioStateEvent,
  type AudioTrackTransitionEvent,
  type SmtcControlEvent,
} from "../lib/tauri";
import { getTrackSource, isLocalTrack, isQqTrack } from "../lib/track";
import { useAuthStore } from "../store/useAuthStore";
import {
  peekNextTrackForNonce,
  peekPlaySourceOverride,
  resolveNextTrackSpec,
  usePlayerStore,
} from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { AudioLevel, KaraokeProgressEvent, Track } from "../types/music";

let activeAudioElement: HTMLAudioElement | null = null;
const karaokeEngine = new KaraokeMixerEngine();
let karaokeActiveGlobal = false;
let reportFailureNotified = false;
let playSessionSeq = 0;
let activeFlushHandler: ((reason: PlayEndReason) => Promise<void>) | null = null;
const inflightFlushPromises = new Set<Promise<void>>();

const STARTPLAY_DELAY_SECONDS = 5;
const MIN_COMPLETE_REPORT_SECONDS = 10;
const MIN_PARTIAL_REPORT_SECONDS = 30;
const CLOCK_HARD_RESYNC_SEC = 0.25;
const SEEK_CLOCK_GUARD_MS = 1500;
const MAX_CLOCK_EXTRAPOLATION_SEC = 1.5;
const CLOCK_STORE_DRIFT_GUARD_SEC = 1.8;
const PERIODIC_PERSIST_INTERVAL_MS = 30_000;

interface NativeClockAnchor {
  trackNonce: number;
  anchorPosSec: number;
  anchorPerfMs: number;
  durationSec: number;
  rate: number;
  playing: boolean;
  valid: boolean;
}

// Keep a single clock anchor across Vite HMR reloads so `audio:clock` writers
// and `getLiveAudioTime()` readers can never split onto separate instances.
const GLOBAL_NATIVE_CLOCK_KEY = "__encoreNativeClock";
const nativeClockHost = globalThis as Record<string, unknown>;
const nativeClock: NativeClockAnchor =
  (nativeClockHost[GLOBAL_NATIVE_CLOCK_KEY] as NativeClockAnchor | undefined) ??
  (nativeClockHost[GLOBAL_NATIVE_CLOCK_KEY] = {
    trackNonce: 0,
    anchorPosSec: 0,
    anchorPerfMs: 0,
    durationSec: 0,
    rate: 1,
    playing: false,
    valid: false,
  }) as NativeClockAnchor;

function clampTime(sec: number, durationSec: number): number {
  if (!Number.isFinite(sec) || sec < 0) return 0;
  if (Number.isFinite(durationSec) && durationSec > 0) {
    return Math.min(sec, durationSec);
  }
  return sec;
}

function snapNativeClock(
  trackNonce: number,
  positionSec: number,
  durationSec: number,
  playing: boolean,
) {
  const safeDur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  nativeClock.trackNonce = trackNonce;
  nativeClock.anchorPosSec = clampTime(positionSec, safeDur);
  nativeClock.anchorPerfMs = performance.now();
  nativeClock.durationSec = safeDur;
  nativeClock.rate = 1;
  nativeClock.playing = playing;
  nativeClock.valid = true;
}

function resetNativeClock() {
  nativeClock.trackNonce = 0;
  nativeClock.anchorPosSec = 0;
  nativeClock.anchorPerfMs = 0;
  nativeClock.durationSec = 0;
  nativeClock.rate = 1;
  nativeClock.playing = false;
  nativeClock.valid = false;
}

function syncNativeClockFromEvent(snapshot: AudioClockEvent) {
  const now = performance.now();
  const safeDur =
    Number.isFinite(snapshot.durationSec) && snapshot.durationSec > 0
      ? snapshot.durationSec
      : nativeClock.trackNonce === snapshot.trackNonce
        ? nativeClock.durationSec
        : 0;
  const targetPos = clampTime(snapshot.positionSec, safeDur);

  if (
    !nativeClock.valid ||
    nativeClock.trackNonce !== snapshot.trackNonce ||
    !snapshot.isPlaying ||
    !nativeClock.playing
  ) {
    nativeClock.trackNonce = snapshot.trackNonce;
    nativeClock.anchorPosSec = targetPos;
    nativeClock.anchorPerfMs = now;
    nativeClock.durationSec = safeDur;
    nativeClock.rate = 1;
    nativeClock.playing = snapshot.isPlaying;
    nativeClock.valid = true;
    return;
  }

  const elapsed = Math.max(0, (now - nativeClock.anchorPerfMs) / 1000) * nativeClock.rate;
  const predicted = clampTime(nativeClock.anchorPosSec + elapsed, safeDur);
  const errSec = targetPos - predicted;

  if (Math.abs(errSec) >= CLOCK_HARD_RESYNC_SEC) {
    // Large discontinuity (real seek / buffer recovery): snap immediately.
    nativeClock.anchorPosSec = targetPos;
    nativeClock.rate = 1;
  } else if (errSec >= 0) {
    // Hardware DAC is slightly ahead: blend forward monotonically.
    nativeClock.anchorPosSec = clampTime(predicted + errSec * 0.35, safeDur);
    nativeClock.rate = Math.min(1.03, 1 + errSec * 0.4);
  } else {
    // Hardware DAC is slightly behind: never step backwards (AMLL treats even -1ms
    // as a full Seek and rebuilds springs/animations); gently slow down to converge.
    nativeClock.anchorPosSec = predicted;
    nativeClock.rate = Math.max(0.95, 1 + errSec * 0.6);
  }
  nativeClock.anchorPerfMs = now;
  nativeClock.durationSec = safeDur;
  nativeClock.playing = true;
}

type PlayEndReason = "playend" | "ui" | "interrupt" | "exception";

interface PlaySession {
  sessionId: string;
  userId: number;
  track: Track;
  trackNonce: number;
  audioLevel: AudioLevel;
  playedSeconds: number;
  lastTime: number;
  lastWallMs: number | null;
  source: string;
  sourceId: number;
  startReported: boolean;
  startReporting: boolean;
  startPromise: Promise<boolean> | null;
}

export async function flushActivePlaySession(
  reason: PlayEndReason = "interrupt",
): Promise<void> {
  if (activeFlushHandler) {
    await activeFlushHandler(reason);
  }
  if (inflightFlushPromises.size > 0) {
    await Promise.allSettled([...inflightFlushPromises]);
  }
}

function resolvePlaySource(
  track: Track,
  trackNonce: number,
): { source: string; sourceId: number } {
  const override = peekPlaySourceOverride(trackNonce);
  if (override !== undefined) {
    if (override?.type === "album" && override.id > 0) {
      return { source: "album", sourceId: override.id };
    }
    if (override?.type === "artist" && override.id > 0) {
      return { source: "artist", sourceId: override.id };
    }
    if (override?.type === "list" && override.id > 0) {
      return { source: "list", sourceId: override.id };
    }
    if (track.album?.id && track.album.id > 0) {
      return { source: "album", sourceId: track.album.id };
    }
    return { source: "list", sourceId: 0 };
  }

  const { fmMode, playSource, sourcePlaylistId } = usePlayerStore.getState();
  if (fmMode) return { source: "fm", sourceId: track.id };
  if (playSource) {
    if (playSource.type === "userfm") {
      return { source: "fm", sourceId: track.id };
    }
    if (playSource.type === "dailySongRecommend") {
      return { source: "dailySongRecommend", sourceId: playSource.id || 0 };
    }
    if (playSource.type === "album" && playSource.id > 0) {
      return { source: "album", sourceId: playSource.id };
    }
    if (playSource.type === "artist" && playSource.id > 0) {
      return { source: "artist", sourceId: playSource.id };
    }
    if (playSource.type === "list" && playSource.id > 0) {
      return { source: "list", sourceId: playSource.id };
    }
  }
  if (sourcePlaylistId && sourcePlaylistId > 0) {
    return { source: "list", sourceId: sourcePlaylistId };
  }
  // Never fabricate a bogus playlist ID out of `track.id`: fall back to the track's
  // real NetEase album container, or let Rust resolve `sourceId = track.id`.
  if (track.album?.id && track.album.id > 0) {
    return { source: "album", sourceId: track.album.id };
  }
  return { source: "list", sourceId: 0 };
}

function isDeviceInvalidatedMessage(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    message.includes("设备") ||
    lower.includes("wasapi") ||
    lower.includes("device") ||
    lower.includes("invalidated")
  );
}

/**
 * Read high-precision playback position (60fps-capable without React re-renders
 * or IPC, used by word-by-word lyrics).
 * - Tauri desktop: extrapolates locally from the Rust WASAPI hardware DAC clock anchor.
 * - Browser preview: reads directly from the fallback `<audio>` element / Web Audio mixer.
 */
export function getLiveAudioTime(): number {
  const store = usePlayerStore.getState();
  const pendingSeek = store.pendingSeekTime;
  if (pendingSeek !== null && Number.isFinite(pendingSeek)) {
    return Math.max(0, pendingSeek);
  }
  if (isTauriRuntime()) {
    const curSource = store.currentTrack()?.source;
    const winVisible = getWindowActivity().visible;
    if (curSource === "am") {
      return getLiveAmTime(
        store.trackNonce,
        store.currentTime,
        store.isPlaying,
        winVisible,
      );
    }
    if (nativeClock.valid && nativeClock.trackNonce === store.trackNonce) {
      if (!nativeClock.playing || !store.isPlaying) {
        return nativeClock.anchorPosSec;
      }
      // Rust emits `audio:clock` at 4 Hz (250ms) while playing. Cap open-loop
      // extrapolation so a stalled/detached clock can never sprint to end-of-song.
      const rawElapsed = Math.max(
        0,
        (performance.now() - nativeClock.anchorPerfMs) / 1000,
      );
      const boundedElapsed =
        Math.min(rawElapsed, MAX_CLOCK_EXTRAPOLATION_SEC) * nativeClock.rate;
      const extrapolated = clampTime(
        nativeClock.anchorPosSec + boundedElapsed,
        nativeClock.durationSec,
      );
      // While the window is visible, `store.currentTime` is synced by `audio:clock`
      // every 250ms; if the local anchor ever diverges from it, re-anchor immediately.
      if (
        winVisible &&
        Number.isFinite(store.currentTime) &&
        Math.abs(extrapolated - store.currentTime) > CLOCK_STORE_DRIFT_GUARD_SEC
      ) {
        snapNativeClock(
          store.trackNonce,
          store.currentTime,
          nativeClock.durationSec || store.duration,
          true,
        );
        return store.currentTime;
      }
      return extrapolated;
    }
    return store.currentTime;
  }
  if (karaokeActiveGlobal && karaokeEngine.isLoaded()) {
    const pos = karaokeEngine.getCurrentTime();
    if (pos !== null) return pos;
  }
  if (activeAudioElement && activeAudioElement.src && activeAudioElement.readyState >= 1) {
    return activeAudioElement.currentTime;
  }
  return store.currentTime;
}

export function getActiveAudioElement(): HTMLAudioElement | null {
  return activeAudioElement;
}

export function useAudioEngine() {
  const nativeMode = isTauriRuntime();
  const windowVisible = useWindowVisible();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** Browser-fallback binding state. */
  const boundRef = useRef<{ nonce: number; src: string } | null>(null);

  /** Native-engine anti-reentrancy & generation state. */
  const engineActiveNonceRef = useRef<number>(0);
  const engineLoadedKeyRef = useRef<string>("");
  const enginePlayingRef = useRef<boolean>(false);
  const nativeLoadGenRef = useRef<number>(0);
  const pendingLoadPromiseRef = useRef<Promise<void> | null>(null);
  const lastNextSpecKeyRef = useRef<string>("");
  const nativeKaraokeActiveRef = useRef<boolean>(false);
  const settledNonceRef = useRef<number | null>(null);

  /** Apple Music hidden WebView2 bridge anti-reentrancy & generation state. */
  const amActiveRef = useRef<boolean>(false);
  const amActiveNonceRef = useRef<number>(0);
  const amLoadedKeyRef = useRef<string>("");
  const amPlayingRef = useRef<boolean>(false);
  const amLoadGenRef = useRef<number>(0);
  const amEndedNonceRef = useRef<number | null>(null);

  const consecutiveErrorsRef = useRef(0);
  const errorSkipTimerRef = useRef<number | null>(null);
  const lastSavedRef = useRef(0);
  const playSessionRef = useRef<PlaySession | null>(null);
  const awaitingLoopOneResetRef = useRef<number | null>(null);
  const lastSeekTargetRef = useRef<{
    nonce: number;
    target: number;
    atPerfMs: number;
  } | null>(null);
  const karaokeActiveRef = useRef(false);
  const karaokeGenRef = useRef(0);
  const karaokeJobIdRef = useRef<number | null>(null);
  const karaokeAbortRef = useRef<AbortController | null>(null);
  const karaokeActiveKeyRef = useRef<string | null>(null);
  const karaokePreRenderKeyRef = useRef<string | null>(null);
  const handleEndedRef = useRef<() => void>(() => {});

  const ensurePlaySession = useCallback(
    (track: Track, nonce: number, initialTime = 0): PlaySession => {
      const currentUserId = useAuthStore.getState().user?.userId ?? 0;
      const existing = playSessionRef.current;
      if (
        existing &&
        existing.track.id === track.id &&
        existing.trackNonce === nonce &&
        existing.userId === currentUserId
      ) {
        return existing;
      }
      const { source, sourceId } = resolvePlaySource(track, nonce);
      const next: PlaySession = {
        sessionId: `${track.id}-${nonce}-${++playSessionSeq}`,
        userId: currentUserId,
        track,
        trackNonce: nonce,
        audioLevel: useUiStore.getState().settings.audioLevel,
        playedSeconds: 0,
        lastTime: Math.max(0, initialTime),
        lastWallMs: null,
        source,
        sourceId,
        startReported: false,
        startReporting: false,
        startPromise: null,
      };
      playSessionRef.current = next;
      return next;
    },
    [],
  );

  const maybeReportStartPlay = useCallback((session: PlaySession) => {
    if (session.startReported || session.startReporting) return;
    const user = useAuthStore.getState().user;
    if (!user || (session.userId && user.userId !== session.userId)) return;
    if (
      isLocalTrack(session.track) ||
      isQqTrack(session.track) ||
      session.track.source === "am"
    ) {
      return;
    }
    const rawDurSec =
      session.track.durationMs > 0
        ? session.track.durationMs / 1000
        : nativeClock.trackNonce === session.trackNonce && nativeClock.durationSec > 0
          ? nativeClock.durationSec
          : 0;
    const totalSeconds = Math.max(1, Math.round(rawDurSec || STARTPLAY_DELAY_SECONDS));
    const startThreshold = Math.min(STARTPLAY_DELAY_SECONDS, totalSeconds);
    if (session.playedSeconds < startThreshold) return;

    session.startReporting = true;
    const promise = api
      .ncmReportStartPlay({
        track: session.track,
        source: session.source,
        sourceId: session.sourceId,
        sessionId: session.sessionId,
        audioLevel: session.audioLevel,
      })
      .then((code) => {
        if (code === 200) {
          session.startReported = true;
          return true;
        }
        return false;
      })
      .catch((err) => {
        console.warn("[listen-report] startplay failed", err);
        return false;
      })
      .finally(() => {
        session.startReporting = false;
        if (session.startPromise === promise) {
          session.startPromise = null;
        }
      });
    session.startPromise = promise;
  }, []);

  const advancePlaySession = useCallback(
    (track: Track, nonce: number, positionSec: number) => {
      if (awaitingLoopOneResetRef.current === nonce) {
        if (positionSec <= 2.0) {
          awaitingLoopOneResetRef.current = null;
        } else {
          return;
        }
      }

      const nowMs = performance.now();
      const pendingSeekGuard = lastSeekTargetRef.current;
      if (pendingSeekGuard && pendingSeekGuard.nonce === nonce) {
        if (
          nowMs - pendingSeekGuard.atPerfMs < SEEK_CLOCK_GUARD_MS &&
          Math.abs(positionSec - pendingSeekGuard.target) > 3.0
        ) {
          // Ignore stale pre-seek audio:clock ticks so backward seeks don't stall `lastTime`.
          return;
        }
        lastSeekTargetRef.current = null;
      }

      const session = ensurePlaySession(track, nonce, positionSec);
      const posDelta = positionSec - session.lastTime;
      const wallDelta =
        session.lastWallMs !== null
          ? Math.max(0, (nowMs - session.lastWallMs) / 1000)
          : 0;

      if (posDelta > 0) {
        if (wallDelta > 0 && Math.abs(posDelta - wallDelta) <= 3.0) {
          // Real continuous playback (even if WebView2 was throttled >2.5s while hidden in tray).
          session.playedSeconds += posDelta;
        } else if (posDelta <= 2.5) {
          session.playedSeconds += posDelta;
        } else if (wallDelta > 0) {
          // Explicit forward seek or sleep discontinuity: cap at elapsed wall time.
          session.playedSeconds += Math.min(posDelta, wallDelta, 2.5);
        }
      }
      session.lastTime = positionSec;
      session.lastWallMs = nowMs;
      maybeReportStartPlay(session);
    },
    [ensurePlaySession, maybeReportStartPlay],
  );

  const flushPlaySession = useCallback(
    (
      reason: PlayEndReason,
      options?: { minSecondsOverride?: number; expectedNonce?: number; durationSecOverride?: number },
    ): Promise<void> => {
      const session = playSessionRef.current;
      if (!session) return Promise.resolve();
      if (
        options?.expectedNonce !== undefined &&
        session.trackNonce !== options.expectedNonce
      ) {
        return Promise.resolve();
      }
      playSessionRef.current = null;

      const user = useAuthStore.getState().user;
      if (!user) return Promise.resolve();
      if (session.userId && user.userId !== session.userId) return Promise.resolve();
      if (
        isLocalTrack(session.track) ||
        isQqTrack(session.track) ||
        session.track.source === "am"
      ) {
        return Promise.resolve();
      }

      const rawDurSec =
        options?.durationSecOverride && options.durationSecOverride > 0
          ? options.durationSecOverride
          : session.track.durationMs > 0
            ? session.track.durationMs / 1000
            : nativeClock.trackNonce === session.trackNonce && nativeClock.durationSec > 0
              ? nativeClock.durationSec
              : 0;

      let accumulated = session.playedSeconds;
      if (session.lastWallMs !== null && reason !== "playend") {
        const liveTail = Math.max(0, (performance.now() - session.lastWallMs) / 1000);
        const remaining =
          rawDurSec > 0 ? Math.max(0, rawDurSec - session.lastTime) : liveTail;
        accumulated += Math.min(liveTail, remaining, 2.5);
      }

      const totalSeconds = Math.max(1, Math.round(rawDurSec || accumulated));
      const playedSeconds =
        rawDurSec > 0
          ? Math.min(totalSeconds, Math.max(0, Math.round(accumulated)))
          : Math.max(0, Math.round(accumulated));
      if (playedSeconds <= 0) return Promise.resolve();

      const minReportSeconds =
        options?.minSecondsOverride !== undefined
          ? Math.min(options.minSecondsOverride, totalSeconds)
          : reason === "playend"
            ? Math.min(MIN_COMPLETE_REPORT_SECONDS, totalSeconds)
            : Math.min(
                MIN_PARTIAL_REPORT_SECONDS,
                Math.max(1, Math.ceil(totalSeconds * 0.5)),
              );
      if (playedSeconds < minReportSeconds) return Promise.resolve();

      const task = (async () => {
        if (session.startPromise) {
          await session.startPromise.catch(() => false);
        }
        const latestUser = useAuthStore.getState().user;
        if (!latestUser || (session.userId && latestUser.userId !== session.userId)) {
          return;
        }
        try {
          const result = await api.ncmReportPlay({
            track: session.track,
            playedSeconds,
            totalSeconds,
            source: session.source,
            sourceId: session.sourceId,
            endReason: reason,
            sendStartplay: !session.startReported,
            sessionId: session.sessionId,
            audioLevel: session.audioLevel,
          });
          if (!result.accepted) {
            if (!reportFailureNotified) {
              reportFailureNotified = true;
              useUiStore.getState().showToast(t("playback.reportSyncFailed"));
            }
            console.warn(
              `[listen-report] rejected startplay=${result.startplayCode} play=${result.playCode}`,
            );
          } else {
            reportFailureNotified = false;
          }
        } catch (err) {
          if (!reportFailureNotified) {
            reportFailureNotified = true;
            useUiStore.getState().showToast(t("playback.reportSyncNetworkFailed"));
          }
          console.warn("[listen-report] failed", err);
        }
      })();

      inflightFlushPromises.add(task);
      void task.finally(() => {
        inflightFlushPromises.delete(task);
      });
      return task;
    },
    [],
  );

  const reportUnplayableAndMaybeSkip = useCallback(
    (track: Track, customMessage?: string) => {
      const store = usePlayerStore.getState();
      const activeNonce = store.trackNonce;
      if (playSessionRef.current?.trackNonce === activeNonce) {
        settledNonceRef.current = activeNonce;
        void flushPlaySession("exception", { expectedNonce: activeNonce });
      }
      store.setIsBuffering(false);
      consecutiveErrorsRef.current += 1;

      const fallbackMsg = isLocalTrack(track)
        ? t("playback.localUnplayable", { name: track.name })
        : t("playback.ncmUnplayable", { name: track.name });
      useUiStore
        .getState()
        .showToast(customMessage ? `${track.name}: ${customMessage}` : fallbackMsg);

      if (errorSkipTimerRef.current !== null) {
        window.clearTimeout(errorSkipTimerRef.current);
        errorSkipTimerRef.current = null;
      }
      if (consecutiveErrorsRef.current < Math.min(store.queue.length, 5)) {
        errorSkipTimerRef.current = window.setTimeout(() => {
          errorSkipTimerRef.current = null;
          const latest = usePlayerStore.getState();
          if (latest.trackNonce !== activeNonce) return;
          void latest.nextTrack(false);
        }, 450);
      } else {
        enginePlayingRef.current = false;
        store.setIsPlaying(false);
        consecutiveErrorsRef.current = 0;
      }
    },
    [flushPlaySession],
  );

  useEffect(() => {
    if (nativeMode) {
      activeAudioElement = null;
      return;
    }
    activeAudioElement = audioRef.current;
    return () => {
      if (activeAudioElement === audioRef.current) {
        activeAudioElement = null;
      }
    };
  }, [nativeMode]);

  useEffect(() => {
    activeFlushHandler = flushPlaySession;
    const handleBeforeUnload = () => {
      void flushPlaySession("interrupt");
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      if (activeFlushHandler === flushPlaySession) {
        activeFlushHandler = null;
      }
      if (errorSkipTimerRef.current !== null) {
        window.clearTimeout(errorSkipTimerRef.current);
        errorSkipTimerRef.current = null;
      }
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [flushPlaySession]);

  const hydrated = usePlayerStore((s) => s.hydrated);
  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const fmMode = usePlayerStore((s) => s.fmMode);
  const fmLoading = usePlayerStore((s) => s.fmLoading);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const pendingSeekTime = usePlayerStore((s) => s.pendingSeekTime);
  const karaokeEnabled = usePlayerStore((s) => s.karaokeEnabled);
  const karaokeVocalLevel = usePlayerStore((s) => s.karaokeVocalLevel);
  const karaokePhase = usePlayerStore((s) => s.karaokePhase);
  const audioLevel = useUiStore((s) => s.settings.audioLevel);
  const karaokeQuality = useUiStore((s) => s.settings.karaokeQuality);
  const karaokePreRenderNext = useUiStore(
    (s) => s.settings.karaokePreRenderNext,
  );
  const dynamicBackground = useUiStore((s) => s.settings.dynamicBackground);
  const dynamicBgBpmSync = useUiStore((s) => s.settings.dynamicBgBpmSync);

  const currentTrack = queue[currentIndex] ?? null;
  const trackId = currentTrack?.id ?? null;
  const trackNonce = usePlayerStore((s) => s.trackNonce);
  const isLocal = isLocalTrack(currentTrack);
  const trackSource = getTrackSource(currentTrack);
  const isAm = trackSource === "am";
  const trackSourceId = currentTrack?.sourceId ?? null;
  const trackCatalogId = currentTrack?.catalogId ?? null;
  const trackMediaMid = currentTrack?.mediaMid ?? null;

  // Prefetch track BPM via Rust Symphonia on track change so opening immersive view is instant (0ms)
  useEffect(() => {
    if (!trackId || isAm || !dynamicBackground || !dynamicBgBpmSync || !nativeMode) return;
    if (getCachedTrackBpm(trackId) !== null) return;
    let cancelled = false;
    void api
      .getTrackBpm(
        trackId,
        isLocal,
        audioLevel,
        trackSource,
        trackSourceId,
        trackMediaMid,
      )
      .then((bpm) => {
        if (!cancelled && bpm !== null && Number.isFinite(bpm)) {
          setCachedTrackBpm(trackId, bpm);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    trackId,
    isLocal,
    audioLevel,
    trackSource,
    trackSourceId,
    trackMediaMid,
    dynamicBackground,
    dynamicBgBpmSync,
    nativeMode,
  ]);

  // Flush the previous playback slot's real listening time when switching away manually.
  // Gapless/natural end marks `settledNonceRef.current = fromTrackNonce` before advancing
  // so this cleanup skips duplicate `"ui"` reporting.
  useEffect(() => {
    const activeNonce = trackNonce;
    awaitingLoopOneResetRef.current = null;
    lastSeekTargetRef.current = null;
    return () => {
      if (settledNonceRef.current === activeNonce) {
        return;
      }
      void flushPlaySession("ui", { expectedNonce: activeNonce });
    };
  }, [trackId, trackNonce, flushPlaySession]);

  // NCBL v3 lifecycle: pausing keeps the current session (and `_plv`) alive and simply
  // stops time accumulation so resuming never emits a duplicate `_plv` / fragmented `_pld`.
  useEffect(() => {
    if (isPlaying || !trackId) return;
    if (playSessionRef.current) {
      playSessionRef.current.lastWallMs = null;
    }
  }, [isPlaying, trackId]);

  // Immediately refresh store playback time when returning focus so scrubbers
  // jump straight to the live position without having re-rendered while blurred.
  // Immediately refresh store playback time when returning from minimized/hidden so
  // scrubbers jump straight to the live position.
  useEffect(() => {
    if (!nativeMode || !windowVisible) return;
    if (isAm) {
      if (!isAmClockValid(trackNonce)) return;
      usePlayerStore
        .getState()
        .setTime(getLiveAudioTime(), getAmClockDuration(trackNonce) || undefined);
      return;
    }
    if (!nativeClock.valid) return;
    usePlayerStore
      .getState()
      .setTime(getLiveAudioTime(), nativeClock.durationSec || undefined);
  }, [nativeMode, windowVisible, isAm, trackNonce]);

  // =========================================================================
  // TAURI NATIVE RUST AUDIO ENGINE PATH
  // =========================================================================

  // 1. Subscribe once to native engine events, SMTC controls, and tray controls.
  useEffect(() => {
    if (!nativeMode) return;
    const unsubs: Array<() => void> = [];
    let cancelled = false;

    void Promise.all([
      listen<AudioClockEvent>("audio:clock", (event) => {
        const payload = event.payload;
        const store = usePlayerStore.getState();
        if (store.currentTrack()?.source === "am" || amActiveRef.current) {
          return;
        }
        // Strictly require the clock tick to match the active store trackNonce so
        // trailing ticks from a previous track can never poison the new track's time.
        if (payload.trackNonce !== store.trackNonce) {
          return;
        }

        // Ignore trailing end-of-song ticks while non-gapless loop-one seeks back to 0.
        if (
          awaitingLoopOneResetRef.current === payload.trackNonce &&
          payload.positionSec > 2.0
        ) {
          return;
        }

        // Ignore stale pre-seek ticks emitted before Rust processes `audio_seek`.
        const recentSeek = lastSeekTargetRef.current;
        if (recentSeek && recentSeek.nonce === payload.trackNonce) {
          const ageMs = performance.now() - recentSeek.atPerfMs;
          if (ageMs < SEEK_CLOCK_GUARD_MS) {
            if (Math.abs(payload.positionSec - recentSeek.target) > 2.5) {
              return;
            }
            lastSeekTargetRef.current = null;
          } else {
            lastSeekTargetRef.current = null;
          }
        }

        syncNativeClockFromEvent(payload);
        enginePlayingRef.current = payload.isPlaying;
        const winActivity = getWindowActivity();
        if (winActivity.visible || !payload.isPlaying) {
          store.setTime(payload.positionSec, payload.durationSec);
        }

        const track = store.currentTrack();
        if (track && payload.isPlaying && Number.isFinite(payload.positionSec)) {
          advancePlaySession(track, payload.trackNonce, payload.positionSec);
        } else if (!payload.isPlaying && playSessionRef.current) {
          playSessionRef.current.lastWallMs = null;
        }

        const now = Date.now();
        if (now - lastSavedRef.current > PERIODIC_PERSIST_INTERVAL_MS) {
          lastSavedRef.current = now;
          store.persistNow();
        }
      }),
      listen<AudioTrackTransitionEvent>("audio:track-transition", (event) => {
        const { fromTrackNonce, toTrackNonce, reason, durationSec } = event.payload;
        const store = usePlayerStore.getState();
        if (store.currentTrack()?.source === "am" || amActiveRef.current) {
          return;
        }

        // Settle the finishing track's play session once as `"playend"` before advancing store.
        if (settledNonceRef.current !== fromTrackNonce) {
          const existing = playSessionRef.current;
          if (existing && existing.trackNonce === fromTrackNonce) {
            const totalSec =
              durationSec > 0 ? durationSec : existing.track.durationMs / 1000;
            const tail = totalSec - existing.lastTime;
            const wallTail =
              existing.lastWallMs !== null
                ? Math.max(0, (performance.now() - existing.lastWallMs) / 1000)
                : 0;
            if (tail > 0) {
              if (wallTail > 0 && Math.abs(tail - wallTail) <= 3.0) {
                existing.playedSeconds += tail;
              } else if (tail <= 2.5) {
                existing.playedSeconds += tail;
              }
            }
          }
          settledNonceRef.current = fromTrackNonce;
          void flushPlaySession("playend", {
            expectedNonce: fromTrackNonce,
            durationSecOverride: durationSec > 0 ? durationSec : undefined,
          });
        }

        consecutiveErrorsRef.current = 0;
        nativeKaraokeActiveRef.current = false;

        if (reason === "gapless" && toTrackNonce > 0) {
          const planned = peekNextTrackForNonce(toTrackNonce);
          const level = useUiStore.getState().settings.audioLevel;
          const nextTrack = planned?.track ?? store.currentTrack();

          // Anti-reentrancy guard: mark the incoming trackNonce as already loaded in Rust
          // BEFORE updating Zustand so the load effect skips `audio_load_track`.
          engineActiveNonceRef.current = toTrackNonce;
          enginePlayingRef.current = true;
          if (nextTrack) {
            engineLoadedKeyRef.current = `${toTrackNonce}:${getTrackSource(nextTrack)}:${nextTrack.id}:${level}`;
          }
          snapNativeClock(
            toTrackNonce,
            0,
            durationSec > 0 ? durationSec : (nextTrack?.durationMs ?? 0) / 1000,
            true,
          );

          const committed = store.commitEngineTransition(toTrackNonce, durationSec);
          if (!committed) {
            void store.nextTrack(true);
          }
        } else {
          enginePlayingRef.current = false;
          nativeClock.playing = false;
          // Non-gapless loop-one seeks back to 0 without changing `trackNonce`;
          // guard against stale trailing clock ticks and clear `settledNonceRef`
          // so the next full loop reports cleanly.
          if (store.playMode === "loop-one" && !store.fmMode) {
            awaitingLoopOneResetRef.current = fromTrackNonce;
            settledNonceRef.current = null;
          }
          void store.nextTrack(true);
        }
      }),
      listen<AudioStateEvent>("audio:state", (event) => {
        const payload = event.payload;
        const store = usePlayerStore.getState();
        if (store.currentTrack()?.source === "am" || amActiveRef.current) {
          return;
        }
        if (
          payload.trackNonce !== 0 &&
          payload.trackNonce !== store.trackNonce &&
          payload.trackNonce !== engineActiveNonceRef.current
        ) {
          return;
        }
        store.setIsBuffering(payload.buffering);

        if (payload.error) {
          if (isDeviceInvalidatedMessage(payload.error)) {
            enginePlayingRef.current = false;
            nativeClock.playing = false;
            store.setIsPlaying(false);
            useUiStore.getState().showToast(payload.error);
          } else {
            const track = store.currentTrack();
            if (track) {
              reportUnplayableAndMaybeSkip(track, payload.error);
            } else {
              useUiStore.getState().showToast(payload.error);
            }
          }
        }
      }),
      listen<AmClockEvent>("am:clock", (event) => {
        const payload = event.payload;
        const store = usePlayerStore.getState();
        if (store.currentTrack()?.source !== "am") {
          return;
        }
        if (payload.trackNonce !== store.trackNonce) {
          return;
        }
        syncAmClockFromEvent(payload);
        amPlayingRef.current = payload.isPlaying;
        const winActivity = getWindowActivity();
        if (winActivity.visible || !payload.isPlaying) {
          store.setTime(payload.positionSec, payload.durationSec);
        }
        const now = Date.now();
        if (now - lastSavedRef.current > PERIODIC_PERSIST_INTERVAL_MS) {
          lastSavedRef.current = now;
          store.persistNow();
        }
      }),
      listen<AmStateEvent>("am:state", (event) => {
        const payload = event.payload;
        const store = usePlayerStore.getState();
        if (store.currentTrack()?.source !== "am") {
          return;
        }
        if (
          payload.trackNonce !== 0 &&
          payload.trackNonce !== store.trackNonce &&
          payload.trackNonce !== amActiveNonceRef.current
        ) {
          return;
        }
        store.setIsBuffering(payload.buffering);
        if (payload.error) {
          amPlayingRef.current = false;
          setAmClockPlaying(false);
          const track = store.currentTrack();
          if (track) {
            reportUnplayableAndMaybeSkip(track, payload.error);
          } else {
            useUiStore.getState().showToast(payload.error);
          }
        }
      }),
      listen<AmEndedEvent>("am:ended", (event) => {
        const payload = event.payload;
        const store = usePlayerStore.getState();
        if (store.currentTrack()?.source !== "am") {
          return;
        }
        if (payload.trackNonce !== store.trackNonce) {
          return;
        }
        if (amEndedNonceRef.current === payload.trackNonce) {
          return;
        }
        consecutiveErrorsRef.current = 0;
        amPlayingRef.current = false;
        setAmClockPlaying(false);
        const isLoopOne = store.playMode === "loop-one" && !store.fmMode;
        if (isLoopOne) {
          amEndedNonceRef.current = null;
        } else {
          amEndedNonceRef.current = payload.trackNonce;
        }
        void store.nextTrack(true);
      }),
      listen<SmtcControlEvent>("smtc:control", (event) => {
        const { action, positionSec } = event.payload;
        const store = usePlayerStore.getState();
        switch (action) {
          case "play":
            store.setIsPlaying(true);
            break;
          case "pause":
            store.setIsPlaying(false);
            break;
          case "toggle":
            store.togglePlay();
            break;
          case "next":
            void store.nextTrack(false);
            break;
          case "prev":
            store.prevTrack();
            break;
          case "seek":
            if (typeof positionSec === "number" && Number.isFinite(positionSec)) {
              store.seekTo(positionSec);
            }
            break;
        }
      }),
      listen("tray:play-pause", () => usePlayerStore.getState().togglePlay()),
      listen("tray:prev", () => usePlayerStore.getState().prevTrack()),
      listen("tray:next", () => void usePlayerStore.getState().nextTrack(false)),
      listen("app:before-quit", () => {
        void (async () => {
          try {
            usePlayerStore.getState().persistNow();
            await flushActivePlaySession("interrupt");
          } catch {
            // Best-effort flush before shutdown.
          } finally {
            void api.appReadyToQuit().catch(() => {});
          }
        })();
      }),
    ]).then((fns) => {
      if (cancelled) {
        fns.forEach((u) => u());
      } else {
        unsubs.push(...fns);
      }
    });

    return () => {
      cancelled = true;
      unsubs.forEach((u) => u());
      resetNativeClock();
      resetAmClock();
    };
  }, [nativeMode, advancePlaySession, flushPlaySession, reportUnplayableAndMaybeSkip]);

  // 2. Hybrid track loading (strict mutual exclusion between Rust WASAPI and AM WebView2 bridge).
  useEffect(() => {
    if (!nativeMode || !hydrated) return;

    if (!trackId || !currentTrack) {
      if (engineLoadedKeyRef.current !== "") {
        nativeLoadGenRef.current += 1;
        pendingLoadPromiseRef.current = null;
        engineLoadedKeyRef.current = "";
        engineActiveNonceRef.current = 0;
        enginePlayingRef.current = false;
        nativeKaraokeActiveRef.current = false;
        lastNextSpecKeyRef.current = "";
        resetNativeClock();
        void api.audioStop().catch(() => {});
        void api.audioSetNext(null).catch(() => {});
        void api.smtcSetMetadata(null).catch(() => {});
      }
      if (amLoadedKeyRef.current !== "" || amActiveRef.current) {
        amLoadGenRef.current += 1;
        amActiveRef.current = false;
        amLoadedKeyRef.current = "";
        amActiveNonceRef.current = 0;
        amPlayingRef.current = false;
        amEndedNonceRef.current = null;
        resetAmClock();
        void amPlayer.stop().catch(() => {});
        void api.smtcSetMetadata(null).catch(() => {});
      }
      return;
    }

    if (isAm) {
      // Stop Rust native audio completely before activating AM WebView2 DRM bridge.
      if (engineLoadedKeyRef.current !== "" || engineActiveNonceRef.current !== 0) {
        nativeLoadGenRef.current += 1;
        pendingLoadPromiseRef.current = null;
        engineLoadedKeyRef.current = "";
        engineActiveNonceRef.current = 0;
        enginePlayingRef.current = false;
        nativeKaraokeActiveRef.current = false;
        lastNextSpecKeyRef.current = "";
        resetNativeClock();
        void api.audioStop().catch(() => {});
        void api.audioSetNext(null).catch(() => {});
      }

      const amKey = `${trackNonce}:am:${trackSourceId || trackId}:${trackCatalogId || ""}`;
      if (amLoadedKeyRef.current === amKey) return;

      const store = usePlayerStore.getState();
      if (store.karaokeEnabled) {
        store.setKaraokeEnabled(false);
      }

      let startSec = 0;
      if (
        store.pendingSeekTime !== null &&
        Number.isFinite(store.pendingSeekTime)
      ) {
        startSec = Math.max(0, store.pendingSeekTime);
        store.clearPendingSeek();
      }

      const autoPlay = store.isPlaying;
      const loadGen = ++amLoadGenRef.current;

      amActiveRef.current = true;
      amActiveNonceRef.current = trackNonce;
      amLoadedKeyRef.current = amKey;
      amPlayingRef.current = autoPlay;
      amEndedNonceRef.current = null;
      store.setIsBuffering(true);
      // Anchor as paused until `am:clock` reports live playback so network load
      // time never advances the lyric clock ahead of actual audio.
      snapAmClock(
        trackNonce,
        startSec,
        currentTrack.durationMs > 0 ? currentTrack.durationMs / 1000 : store.duration,
        false,
      );

      void amPlayer
        .load({
          trackNonce,
          songId: trackSourceId || String(trackId),
          catalogId: trackCatalogId,
          startSec,
          autoPlay,
        })
        .then(() => {
          if (loadGen !== amLoadGenRef.current) return;
          consecutiveErrorsRef.current = 0;
        })
        .catch((err) => {
          if (loadGen !== amLoadGenRef.current) return;
          const msg = err instanceof Error ? err.message : String(err);
          amPlayingRef.current = false;
          setAmClockPlaying(false);
          reportUnplayableAndMaybeSkip(currentTrack, msg);
        });
      return;
    }

    // Switching away from AM track: stop AM bridge cleanly before starting WASAPI.
    if (amLoadedKeyRef.current !== "" || amActiveRef.current) {
      amLoadGenRef.current += 1;
      amActiveRef.current = false;
      amLoadedKeyRef.current = "";
      amActiveNonceRef.current = 0;
      amPlayingRef.current = false;
      amEndedNonceRef.current = null;
      resetAmClock();
      void amPlayer.stop().catch(() => {});
    }

    const nextKey = `${trackNonce}:${trackSource}:${trackId}:${audioLevel}`;
    if (engineLoadedKeyRef.current === nextKey) return;

    const store = usePlayerStore.getState();
    const isQualitySwitchOnSameSlot =
      engineActiveNonceRef.current === trackNonce && engineLoadedKeyRef.current !== "";

    let startSec = 0;
    if (isQualitySwitchOnSameSlot) {
      startSec = getLiveAudioTime();
    } else if (
      store.pendingSeekTime !== null &&
      Number.isFinite(store.pendingSeekTime)
    ) {
      startSec = Math.max(0, store.pendingSeekTime);
      store.clearPendingSeek();
    }

    const autoPlay = store.isPlaying;
    const loadGen = ++nativeLoadGenRef.current;

    engineActiveNonceRef.current = trackNonce;
    engineLoadedKeyRef.current = nextKey;
    enginePlayingRef.current = autoPlay;
    nativeKaraokeActiveRef.current = false;
    store.setIsBuffering(true);
    // Anchor as paused until Rust finishes loading and emits live `audio:clock`
    // ticks so buffering/decoding delay never races the lyric clock ahead.
    snapNativeClock(
      trackNonce,
      startSec,
      currentTrack.durationMs > 0 ? currentTrack.durationMs / 1000 : store.duration,
      false,
    );

    const loadPromise = api
      .audioLoadTrack(
        {
          trackId,
          trackNonce,
          isLocal,
          audioLevel,
          durationMs: Math.max(0, Math.round(currentTrack.durationMs || 0)),
          source: trackSource,
          sourceId: trackSourceId,
          mediaMid: trackMediaMid,
        },
        startSec,
        autoPlay,
      )
      .then(() => {
        if (loadGen !== nativeLoadGenRef.current) return;
        consecutiveErrorsRef.current = 0;
        usePlayerStore.getState().setIsBuffering(false);
      })
      .catch((err) => {
        if (loadGen !== nativeLoadGenRef.current) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("操作已取消")) return;
        reportUnplayableAndMaybeSkip(currentTrack, msg);
      })
      .finally(() => {
        if (pendingLoadPromiseRef.current === loadPromise) {
          pendingLoadPromiseRef.current = null;
        }
      });

    pendingLoadPromiseRef.current = loadPromise;
  }, [
    nativeMode,
    hydrated,
    trackId,
    trackNonce,
    audioLevel,
    isLocal,
    isAm,
    trackSource,
    trackSourceId,
    trackCatalogId,
    trackMediaMid,
    currentTrack,
    reportUnplayableAndMaybeSkip,
  ]);

  // 3. Keep Rust `NextSlot` synchronized with queue, playMode, FM, and audioLevel.
  // Skip Rust preloading whenever current or next track is Apple Music.
  useEffect(() => {
    if (!nativeMode || !hydrated) return;

    if (!currentTrack || isAm) {
      if (lastNextSpecKeyRef.current !== "none") {
        lastNextSpecKeyRef.current = "none";
        void api.audioSetNext(null).catch(() => {});
      }
      if (currentTrack && isAm && queue.length > 1) {
        const nextIdx =
          playMode === "loop-one" ? currentIndex : (currentIndex + 1) % queue.length;
        const nextTrack = queue[nextIdx];
        if (nextTrack && nextTrack !== currentTrack) {
          void usePlayerStore.getState().prefetchLyricsForTrack(nextTrack);
        }
      }
      return;
    }

    if (fmMode && currentIndex >= queue.length - 2 && !fmLoading) {
      void usePlayerStore.getState().loadMoreFm();
    }

    const resolved = resolveNextTrackSpec(
      { queue, currentIndex, trackNonce, playMode, fmMode },
      audioLevel,
    );
    if (resolved && resolved.track.source === "am") {
      if (lastNextSpecKeyRef.current !== "none") {
        lastNextSpecKeyRef.current = "none";
        void api.audioSetNext(null).catch(() => {});
      }
      void usePlayerStore.getState().prefetchLyricsForTrack(resolved.track);
      return;
    }
    const key = resolved
      ? `${resolved.spec.trackNonce}:${resolved.spec.trackId}:${
          resolved.spec.isLocal ? 1 : 0
        }:${resolved.spec.audioLevel}`
      : "none";

    if (key === lastNextSpecKeyRef.current) return;
    lastNextSpecKeyRef.current = key;
    void api.audioSetNext(resolved?.spec ?? null).catch(() => {});
    if (resolved?.track) {
      void usePlayerStore.getState().prefetchLyricsForTrack(resolved.track);
    }
  }, [
    nativeMode,
    hydrated,
    queue,
    currentIndex,
    trackNonce,
    playMode,
    fmMode,
    fmLoading,
    audioLevel,
    currentTrack,
    isAm,
  ]);

  // 4. Hybrid Play / Pause synchronization.
  useEffect(() => {
    if (!nativeMode || !hydrated || !trackId) return;

    if (isAm) {
      if (isPlaying === amPlayingRef.current) return;
      amPlayingRef.current = isPlaying;
      setAmClockPlaying(isPlaying, getLiveAudioTime());

      if (isPlaying) {
        void amPlayer.play().catch((err) => {
          amPlayingRef.current = false;
          setAmClockPlaying(false);
          usePlayerStore.getState().setIsPlaying(false);
          const msg = err instanceof Error ? err.message : String(err);
          useUiStore.getState().showToast(msg);
        });
      } else {
        void amPlayer.pause().catch(() => {});
      }
      return;
    }

    if (isPlaying === enginePlayingRef.current) return;
    enginePlayingRef.current = isPlaying;

    if (nativeClock.valid && nativeClock.trackNonce === trackNonce) {
      if (isPlaying) {
        nativeClock.anchorPerfMs = performance.now();
        nativeClock.rate = 1;
        nativeClock.playing = true;
      } else {
        nativeClock.anchorPosSec = getLiveAudioTime();
        nativeClock.anchorPerfMs = performance.now();
        nativeClock.rate = 1;
        nativeClock.playing = false;
      }
    }

    if (isPlaying) {
      void api.audioPlay().catch((err) => {
        enginePlayingRef.current = false;
        nativeClock.playing = false;
        usePlayerStore.getState().setIsPlaying(false);
        const msg = err instanceof Error ? err.message : String(err);
        useUiStore.getState().showToast(msg);
      });
    } else {
      void api.audioPause().catch(() => {});
    }
  }, [nativeMode, hydrated, isPlaying, trackId, trackNonce, isAm]);

  // 5. Volume & Mute synchronization (AM bridge caches volume without lazy-spawning on startup).
  useEffect(() => {
    if (!nativeMode) return;
    void api.audioSetVolume(volume, muted).catch(() => {});
    void amPlayer.setVolume(volume, muted).catch(() => {});
  }, [nativeMode, volume, muted]);

  // 6. Hybrid Explicit Seek requests.
  useEffect(() => {
    if (!nativeMode || !hydrated || pendingSeekTime === null) return;
    const store = usePlayerStore.getState();
    if (!trackId) {
      store.clearPendingSeek();
      return;
    }
    const target = Math.max(0, pendingSeekTime);
    store.clearPendingSeek();

    if (isAm) {
      const amDur = getAmClockDuration(trackNonce);
      snapAmClock(
        trackNonce,
        target,
        amDur > 0 ? amDur : store.duration,
        store.isPlaying,
      );
      amEndedNonceRef.current = null;
      void amPlayer
        .seek(target)
        .then(() => {
          if (usePlayerStore.getState().isPlaying && !amPlayingRef.current) {
            amPlayingRef.current = true;
            setAmClockPlaying(true);
            return amPlayer.play().catch((err) => {
              amPlayingRef.current = false;
              setAmClockPlaying(false);
              usePlayerStore.getState().setIsPlaying(false);
              const msg = err instanceof Error ? err.message : String(err);
              useUiStore.getState().showToast(msg);
            });
          }
        })
        .catch(() => {});
      return;
    }

    snapNativeClock(
      trackNonce,
      target,
      nativeClock.durationSec > 0 ? nativeClock.durationSec : store.duration,
      store.isPlaying,
    );
    awaitingLoopOneResetRef.current = null;
    lastSeekTargetRef.current = {
      nonce: trackNonce,
      target,
      atPerfMs: performance.now(),
    };
    if (playSessionRef.current && playSessionRef.current.trackNonce === trackNonce) {
      playSessionRef.current.lastTime = target;
      playSessionRef.current.lastWallMs = store.isPlaying ? performance.now() : null;
    }
    void api
      .audioSeek(target)
      .then(() => {
        // Non-gapless loop-one fallback pauses the Rust engine on Ended while keeping
        // `store.isPlaying === true`; resume playback cleanly once seek-to-0 finishes.
        if (usePlayerStore.getState().isPlaying && !enginePlayingRef.current) {
          enginePlayingRef.current = true;
          return api.audioPlay().catch((err) => {
            enginePlayingRef.current = false;
            nativeClock.playing = false;
            usePlayerStore.getState().setIsPlaying(false);
            const msg = err instanceof Error ? err.message : String(err);
            useUiStore.getState().showToast(msg);
          });
        }
      })
      .catch(() => {});
  }, [nativeMode, hydrated, seekNonce, pendingSeekTime, trackId, trackNonce, isAm]);

  // 7. Native Karaoke vocal level (15ms smooth ramp in Rust).
  useEffect(() => {
    if (!nativeMode) return;
    void api.audioSetKaraokeVocalLevel(karaokeVocalLevel).catch(() => {});
  }, [nativeMode, karaokeVocalLevel]);

  // 8. Native Karaoke dual-stem lifecycle (zero Web Audio / zero 100MB AudioBuffer).
  useEffect(() => {
    if (!nativeMode || !hydrated) return;
    const store = usePlayerStore.getState();
    const karaokeKey = `${trackNonce}:${trackId ?? 0}:${karaokeQuality}`;
    karaokeActiveKeyRef.current = null;
    karaokePreRenderKeyRef.current = null;

    if (!karaokeEnabled) {
      karaokeGenRef.current += 1;
      karaokeJobIdRef.current = null;
      void api.karaokeCancel().catch(() => {});
      if (nativeKaraokeActiveRef.current) {
        nativeKaraokeActiveRef.current = false;
        void api
          .audioSetKaraoke(null, store.karaokeVocalLevel)
          .catch(() => {});
      }
      void api.karaokeReleaseSession().catch(() => {});
      store.setKaraokeStatus({ phase: "idle", progress: 0, message: "" });
      return;
    }

    if (isAm) {
      karaokeGenRef.current += 1;
      karaokeJobIdRef.current = null;
      nativeKaraokeActiveRef.current = false;
      void api.karaokeCancel().catch(() => {});
      store.setKaraokeStatus({ phase: "idle", progress: 0, message: "" });
      useUiStore.getState().showToast(t("karaoke.amUnsupported"));
      store.setKaraokeEnabled(false);
      return;
    }

    if (!trackId) {
      karaokeGenRef.current += 1;
      karaokeJobIdRef.current = null;
      nativeKaraokeActiveRef.current = false;
      void api.karaokeCancel().catch(() => {});
      return;
    }

    const gen = ++karaokeGenRef.current;
    const expectedStemKey = `${isLocal ? "local" : "ncm"}_${trackId}${
      karaokeQuality === "high" ? "_hq" : ""
    }`;
    // Clear previous track's jobId immediately so early events for the new track are never dropped.
    karaokeJobIdRef.current = null;
    let ownedJobId: number | null = null;
    let cancelled = false;
    let unlisten: (() => void) | null = null;

    const activateNativeStems = async (
      stemKey: string,
      provider?: string | null,
    ) => {
      if (cancelled || gen !== karaokeGenRef.current) return;
      const pendingLoad = pendingLoadPromiseRef.current;
      if (pendingLoad) {
        await pendingLoad.catch(() => {});
      }
      if (cancelled || gen !== karaokeGenRef.current) return;
      const latest = usePlayerStore.getState();
      if (!latest.karaokeEnabled || latest.trackNonce !== trackNonce) return;

      try {
        await api.audioSetKaraoke(stemKey, latest.karaokeVocalLevel);
        if (cancelled || gen !== karaokeGenRef.current) return;
        nativeKaraokeActiveRef.current = true;
        karaokeActiveKeyRef.current = karaokeKey;
        latest.setKaraokeStatus({
          phase: "active",
          progress: 1,
          message: "",
          provider: provider ?? latest.karaokeProvider,
        });
      } catch (err) {
        if (cancelled || gen !== karaokeGenRef.current) return;
        console.warn("[karaoke] native stem attach failed:", err);
        nativeKaraokeActiveRef.current = false;
        karaokeActiveKeyRef.current = null;
        useUiStore.getState().showToast(t("karaoke.loadFailedFallback"));
        usePlayerStore.getState().setKaraokeEnabled(false);
      }
    };

    const boot = async () => {
      const unsub = await listen<KaraokeProgressEvent>(
        "karaoke:progress",
        (event) => {
          if (cancelled || gen !== karaokeGenRef.current) return;
          const payload = event.payload;
          if (karaokeJobIdRef.current !== null) {
            if (payload.jobId !== karaokeJobIdRef.current) return;
          } else if (payload.stemKey !== expectedStemKey) {
            return;
          }
          const curStore = usePlayerStore.getState();
          if (!curStore.karaokeEnabled) return;

          if (payload.phase === "ready") {
            void activateNativeStems(payload.stemKey, payload.provider);
          } else if (payload.phase === "cancelled") {
            // Triggered by track switch or toggle-off
          } else if (payload.phase === "error") {
            useUiStore
              .getState()
              .showToast(payload.message || t("karaoke.separateFailedFallback"));
            curStore.setKaraokeEnabled(false);
          } else {
            curStore.setKaraokeStatus({
              phase: payload.phase,
              progress: payload.progress,
              message: payload.message,
              provider: payload.provider ?? curStore.karaokeProvider,
            });
          }
        },
      );

      if (cancelled || gen !== karaokeGenRef.current) {
        unsub();
        return;
      }
      unlisten = unsub;

      try {
        const res = await api.karaokeStart(
          trackId,
          isLocal,
          audioLevel,
          karaokeQuality,
          trackSource,
          trackSourceId,
          trackMediaMid,
        );
        if (cancelled || gen !== karaokeGenRef.current) {
          // If this effect was already superseded, only cancel the job if it belonged to us
          // (leaving any reused next-track pre-render untouched if stemKey differs).
          return;
        }
        ownedJobId = res.jobId;
        karaokeJobIdRef.current = res.jobId;
        if (res.ready) {
          void activateNativeStems(res.stemKey, res.provider);
        } else {
          store.setKaraokeStatus({
            phase: "loading",
            progress: 0,
            message: t("karaoke.preparingTrack"),
          });
        }
      } catch (err) {
        if (cancelled || gen !== karaokeGenRef.current) return;
        console.warn("[karaoke] start failed:", err);
        useUiStore.getState().showToast(t("karaoke.startFailed"));
        usePlayerStore.getState().setKaraokeEnabled(false);
      }
    };

    void boot();

    return () => {
      cancelled = true;
      karaokeActiveKeyRef.current = null;
      karaokePreRenderKeyRef.current = null;
      if (unlisten) {
        unlisten();
        unlisten = null;
      }
      // Cancel only our own jobId so an active next-track pre-render survives track switch.
      if (ownedJobId !== null) {
        void api.karaokeCancel(ownedJobId).catch(() => {});
      }
    };
  }, [
    nativeMode,
    hydrated,
    karaokeEnabled,
    karaokeQuality,
    trackId,
    trackNonce,
    isLocal,
    isAm,
    audioLevel,
  ]);

  // 8b. Optional next-track karaoke pre-rendering. Only runs after the current track's
  // accompaniment is active, reusing the same cache-only separation pipeline as karaoke_start.
  useEffect(() => {
    if (!nativeMode || !hydrated) return;
    const activeKey = `${trackNonce}:${trackId ?? 0}:${karaokeQuality}`;

    const clearScheduledPrefetch = () => {
      if (karaokePreRenderKeyRef.current === null) return;
      karaokePreRenderKeyRef.current = null;
      if (karaokeActiveKeyRef.current === activeKey) {
        void api.karaokeCancel().catch(() => {});
      }
    };

    if (!karaokeEnabled || !karaokePreRenderNext || !trackId || isAm) {
      clearScheduledPrefetch();
      return;
    }

    if (
      karaokeActiveKeyRef.current !== activeKey ||
      karaokePhase !== "active"
    ) {
      if (karaokeActiveKeyRef.current !== activeKey) {
        karaokePreRenderKeyRef.current = null;
      }
      return;
    }

    const resolved = resolveNextTrackSpec(
      { queue, currentIndex, trackNonce, playMode, fmMode },
      audioLevel,
    );
    if (
      !resolved ||
      resolved.isLoopOne ||
      resolved.track.id === trackId ||
      resolved.track.source === "am"
    ) {
      clearScheduledPrefetch();
      return;
    }

    const nextIsLocal = isLocalTrack(resolved.track);
    const nextSource = getTrackSource(resolved.track);
    const preRenderKey = `${activeKey}:${resolved.nextIndex}:${resolved.spec.trackNonce}:${nextSource}:${resolved.track.id}:${audioLevel}`;
    if (karaokePreRenderKeyRef.current === preRenderKey) return;

    karaokePreRenderKeyRef.current = preRenderKey;
    void api
      .karaokeStart(
        resolved.track.id,
        nextIsLocal,
        audioLevel,
        karaokeQuality,
        nextSource,
        resolved.track.sourceId ?? null,
        resolved.track.mediaMid ?? null,
      )
      .catch(() => {
        if (karaokePreRenderKeyRef.current === preRenderKey) {
          karaokePreRenderKeyRef.current = null;
        }
      });
  }, [
    nativeMode,
    hydrated,
    karaokeEnabled,
    karaokePreRenderNext,
    karaokePhase,
    trackId,
    trackNonce,
    karaokeQuality,
    queue,
    currentIndex,
    playMode,
    fmMode,
    audioLevel,
  ]);

  // 9. Native WinRT SMTC metadata synchronization (never uses navigator.mediaSession in Tauri).
  useEffect(() => {
    if (!nativeMode || !hydrated) return;
    if (!currentTrack) {
      void api.smtcSetMetadata(null).catch(() => {});
      return;
    }
    void api
      .smtcSetMetadata({
        trackId: currentTrack.id,
        title: currentTrack.name,
        artist: formatArtists(currentTrack),
        album: currentTrack.album.name,
        coverUrl: currentTrack.album.picUrl || "",
        isLocal: isLocalTrack(currentTrack),
        durationMs: Math.max(0, Math.round(currentTrack.durationMs || 0)),
      })
      .catch(() => {});
  }, [nativeMode, hydrated, currentTrack, trackNonce]);

  // 10. Sync Windows taskbar thumbnail play/pause button state.
  useEffect(() => {
    if (!nativeMode) return;
    void api.setTaskbarPlaying(isPlaying).catch(() => {});
  }, [nativeMode, isPlaying]);

  // =========================================================================
  // BROWSER PREVIEW FALLBACK PATH (`!isTauriRuntime()` only)
  // =========================================================================

  useEffect(() => {
    if (nativeMode) return;
    const audio = audioRef.current;
    if (!audio) return;

    if (!trackId || !proxyPort) {
      karaokeActiveRef.current = false;
      karaokeActiveGlobal = false;
      karaokeEngine.unload();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      boundRef.current = null;
      return;
    }

    const token = getLocalMediaProxyToken();
    const tokenParam = token ? `&token=${encodeURIComponent(token)}` : "";
    const nextSrc = isAm
      ? ""
      : isLocal
        ? localAudioUrl(trackId)
        : `http://127.0.0.1:${proxyPort}/stream/${trackId}?level=${audioLevel}${tokenParam}`;
    if (!nextSrc) {
      karaokeActiveRef.current = false;
      karaokeActiveGlobal = false;
      karaokeEngine.unload();
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      boundRef.current = null;
      return;
    }
    const bound = boundRef.current;
    const needsRebind = !bound || bound.nonce !== trackNonce || bound.src !== nextSrc;
    if (!needsRebind) return;

    if (karaokeActiveRef.current || karaokeEngine.isLoaded()) {
      karaokeActiveRef.current = false;
      karaokeActiveGlobal = false;
      if (usePlayerStore.getState().karaokeEnabled) {
        karaokeEngine.detachCurrent();
      } else {
        karaokeEngine.unload(true);
      }
    }

    boundRef.current = { nonce: trackNonce, src: nextSrc };
    usePlayerStore.getState().setIsBuffering(true);
    if (audio.src !== nextSrc) {
      audio.src = nextSrc;
    } else {
      audio.currentTime = 0;
    }
    audio.load();
    if (usePlayerStore.getState().isPlaying) {
      void audio.play().catch(() => {});
    }
  }, [nativeMode, trackId, trackNonce, proxyPort, audioLevel, isLocal]);

  useEffect(() => {
    if (nativeMode) return;
    const audio = audioRef.current;
    if (karaokeActiveRef.current && karaokeEngine.isLoaded()) {
      if (audio && !audio.paused) {
        audio.pause();
      }
      if (isPlaying) {
        const cur = karaokeEngine.getCurrentTime() ?? usePlayerStore.getState().currentTime;
        karaokeEngine.playFrom(cur, 0.015, () => handleEndedRef.current());
      } else {
        karaokeEngine.pause(0.015);
      }
      return;
    }
    if (!audio || !audio.src) return;
    if (isPlaying) {
      void audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [nativeMode, isPlaying, trackId]);

  useEffect(() => {
    if (nativeMode) return;
    const audio = audioRef.current;
    if (audio) {
      audio.volume = volume;
      audio.muted = muted;
    }
    if (karaokeActiveRef.current || karaokeEngine.isLoaded()) {
      karaokeEngine.setMasterVolume(volume, muted);
    }
  }, [nativeMode, volume, muted]);

  useEffect(() => {
    if (nativeMode) return;
    karaokeEngine.setVocalLevel(karaokeVocalLevel);
  }, [nativeMode, karaokeVocalLevel]);

  useEffect(() => {
    if (nativeMode) return;
    if (pendingSeekTime === null) return;
    if (karaokeActiveRef.current && karaokeEngine.isLoaded()) {
      const store = usePlayerStore.getState();
      karaokeEngine.seek(pendingSeekTime, store.isPlaying, () =>
        handleEndedRef.current(),
      );
      store.setTime(pendingSeekTime, karaokeEngine.duration || store.duration);
      store.clearPendingSeek();
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.readyState >= 1) {
      audio.currentTime = pendingSeekTime;
      usePlayerStore.getState().clearPendingSeek();
      if (usePlayerStore.getState().isPlaying && audio.paused) {
        void audio.play().catch(() => {});
      }
    }
  }, [nativeMode, seekNonce, pendingSeekTime]);

  useEffect(() => {
    if (nativeMode) return;
    if (!karaokeEnabled) return;
    useUiStore.getState().showToast(t("karaoke.desktopOnly"));
    usePlayerStore.getState().setKaraokeEnabled(false);
  }, [nativeMode, karaokeEnabled]);

  useEffect(() => {
    if (nativeMode) return;
    if (karaokePhase !== "active" || !isPlaying) return;
    const timer = window.setInterval(() => {
      if (!karaokeActiveRef.current || !karaokeEngine.isLoaded()) return;
      const cur = karaokeEngine.getCurrentTime();
      if (cur === null || !Number.isFinite(cur)) return;
      const store = usePlayerStore.getState();
      const dur = karaokeEngine.duration || store.duration;
      store.setTime(cur, dur);
    }, 250);
    return () => window.clearInterval(timer);
  }, [nativeMode, karaokePhase, isPlaying]);

  useEffect(() => {
    if (nativeMode) return;
    return () => {
      karaokeActiveRef.current = false;
      karaokeActiveGlobal = false;
      karaokeEngine.unload();
      if (karaokeAbortRef.current) {
        karaokeAbortRef.current.abort();
        karaokeAbortRef.current = null;
      }
    };
  }, [nativeMode]);

  // Browser-only MediaSession fallback (strictly disabled in Tauri to avoid dual SMTC cards)
  useEffect(() => {
    if (nativeMode || !("mediaSession" in navigator)) return;
    if (!currentTrack) {
      navigator.mediaSession.metadata = null;
      return;
    }

    const cover = resizeCover(currentTrack.album.picUrl, 512);
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.name,
      artist: formatArtists(currentTrack),
      album: currentTrack.album.name,
      artwork: cover
        ? [{ src: cover, sizes: "512x512", type: "image/jpeg" }]
        : [],
    });

    navigator.mediaSession.setActionHandler("play", () => {
      usePlayerStore.getState().setIsPlaying(true);
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      usePlayerStore.getState().setIsPlaying(false);
    });
    navigator.mediaSession.setActionHandler("previoustrack", () => {
      usePlayerStore.getState().prevTrack();
    });
    navigator.mediaSession.setActionHandler("nexttrack", () => {
      void usePlayerStore.getState().nextTrack(false);
    });
    navigator.mediaSession.setActionHandler("seekto", (details) => {
      if (details.seekTime !== undefined) {
        usePlayerStore.getState().seekTo(details.seekTime);
      }
    });
  }, [nativeMode, currentTrack]);

  useEffect(() => {
    if (nativeMode || !("mediaSession" in navigator)) return;
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
  }, [nativeMode, isPlaying]);

  // Browser-only Audio DOM event handlers
  const handleLoadedMetadata = () => {
    if (nativeMode) return;
    const audio = audioRef.current;
    if (!audio) return;
    consecutiveErrorsRef.current = 0;
    const store = usePlayerStore.getState();
    store.setIsBuffering(false);
    if (karaokeActiveRef.current) return;
    if (store.pendingSeekTime !== null && Number.isFinite(store.pendingSeekTime)) {
      audio.currentTime = Math.min(store.pendingSeekTime, audio.duration || store.pendingSeekTime);
      store.clearPendingSeek();
    }
    store.setTime(audio.currentTime, audio.duration);
    if (store.isPlaying) {
      void audio.play().catch(() => {});
    }
  };

  const handleTimeUpdate = () => {
    if (nativeMode || karaokeActiveRef.current) return;
    const audio = audioRef.current;
    if (!audio) return;
    const store = usePlayerStore.getState();
    store.setTime(audio.currentTime, audio.duration);

    const track = store.currentTrack();
    if (
      track &&
      Number.isFinite(audio.currentTime) &&
      !audio.paused &&
      !audio.seeking
    ) {
      advancePlaySession(track, store.trackNonce, audio.currentTime);
    }

    const now = Date.now();
    if (now - lastSavedRef.current > 5000) {
      lastSavedRef.current = now;
      store.persistNow();
    }
  };

  const handleEnded = () => {
    if (nativeMode) return;
    consecutiveErrorsRef.current = 0;
    const state = usePlayerStore.getState();
    const isLoopOne = state.playMode === "loop-one" && !state.fmMode;
    settledNonceRef.current = isLoopOne ? null : state.trackNonce;
    void flushPlaySession("playend", { expectedNonce: state.trackNonce });
    void state.nextTrack(true);
  };
  handleEndedRef.current = handleEnded;

  const handleError = () => {
    if (nativeMode) return;
    const store = usePlayerStore.getState();
    const track = store.currentTrack();
    if (!track) return;
    reportUnplayableAndMaybeSkip(track);
  };

  return {
    audioRef,
    handlers: {
      onLoadedMetadata: handleLoadedMetadata,
      onCanPlay: () => {
        if (!nativeMode && !karaokeActiveRef.current) {
          usePlayerStore.getState().setIsBuffering(false);
        }
      },
      onWaiting: () => {
        if (!nativeMode && !karaokeActiveRef.current) {
          usePlayerStore.getState().setIsBuffering(true);
        }
      },
      onPlaying: () => {
        consecutiveErrorsRef.current = 0;
        if (!nativeMode && !karaokeActiveRef.current) {
          usePlayerStore.getState().setIsBuffering(false);
        }
      },
      onTimeUpdate: handleTimeUpdate,
      onEnded: () => {
        if (!nativeMode && !karaokeActiveRef.current) {
          handleEnded();
        }
      },
      onError: handleError,
    },
  };
}
