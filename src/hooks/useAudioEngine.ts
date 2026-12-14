import { useCallback, useEffect, useRef } from "react";
import { t } from "../i18n";
import { listen } from "@tauri-apps/api/event";
import { getCachedTrackBpm, setCachedTrackBpm } from "../lib/audioTempo";
import { formatArtists, resizeCover } from "../lib/format";
import { KaraokeMixerEngine } from "../lib/karaokeEngine";
import { localAudioUrl } from "../lib/localMedia";
import { api, isTauriRuntime } from "../lib/tauri";
import { isLocalTrack } from "../lib/track";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { KaraokeProgressEvent, Track } from "../types/music";

let activeAudioElement: HTMLAudioElement | null = null;
const karaokeEngine = new KaraokeMixerEngine();
let karaokeActiveGlobal = false;
let reportFailureNotified = false;

const MIN_REPORT_SECONDS = 10;
const PAUSE_REPORT_DELAY_MS = 60_000;

type PlayEndReason = "playend" | "ui" | "interrupt" | "exception";

interface PlaySession {
  track: Track;
  playedSeconds: number;
  lastTime: number;
  source: string;
  sourceId: number;
}

function resolvePlaySource(track: Track): { source: string; sourceId: number } {
  const { fmMode, sourcePlaylistId } = usePlayerStore.getState();
  if (fmMode) return { source: "userfm", sourceId: track.id };
  if (sourcePlaylistId) return { source: "list", sourceId: sourcePlaylistId };
  return { source: "list", sourceId: track.id };
}

/**
 * Read high-precision playback position directly from the `<audio>` element
 * (60fps-capable without React re-renders, used by word-by-word lyrics).
 */
export function getLiveAudioTime(): number {
  if (karaokeActiveGlobal && karaokeEngine.isLoaded()) {
    const t = karaokeEngine.getCurrentTime();
    if (t !== null) return t;
  }
  if (activeAudioElement && activeAudioElement.src && activeAudioElement.readyState >= 1) {
    return activeAudioElement.currentTime;
  }
  return usePlayerStore.getState().currentTime;
}

export function getActiveAudioElement(): HTMLAudioElement | null {
  return activeAudioElement;
}

export function useAudioEngine() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** Which playback round the <audio> element is currently bound to. */
  const boundRef = useRef<{ nonce: number; src: string } | null>(null);
  const consecutiveErrorsRef = useRef(0);
  const lastSavedRef = useRef(0);
  const playSessionRef = useRef<PlaySession | null>(null);
  const pauseReportTimerRef = useRef<number | null>(null);
  const karaokeActiveRef = useRef(false);
  const karaokeGenRef = useRef(0);
  const karaokeJobIdRef = useRef<number | null>(null);
  const karaokeAbortRef = useRef<AbortController | null>(null);
  const handleEndedRef = useRef<() => void>(() => {});

  const ensurePlaySession = useCallback((track: Track): PlaySession => {
    const existing = playSessionRef.current;
    if (existing && existing.track.id === track.id) return existing;
    const { source, sourceId } = resolvePlaySource(track);
    const next: PlaySession = {
      track,
      playedSeconds: 0,
      lastTime: 0,
      source,
      sourceId,
    };
    playSessionRef.current = next;
    return next;
  }, []);

  const flushPlaySession = useCallback(async (reason: PlayEndReason) => {
    const session = playSessionRef.current;
    playSessionRef.current = null;
    if (!session || !useAuthStore.getState().user) return;
    if (isLocalTrack(session.track)) return;

    const totalSeconds = Math.max(1, Math.round(session.track.durationMs / 1000));
    const playedSeconds = Math.max(0, Math.round(session.playedSeconds));
    const minReportSeconds = Math.min(MIN_REPORT_SECONDS, totalSeconds);
    const qualifies = playedSeconds >= minReportSeconds;
    if (!qualifies) return;

    const reportSeconds = Math.min(playedSeconds, totalSeconds);
    const endReason: PlayEndReason =
      reason === "ui" && reportSeconds >= totalSeconds - 10 ? "playend" : reason;

    try {
      const result = await api.ncmReportPlay({
        track: session.track,
        playedSeconds: reportSeconds,
        totalSeconds,
        source: session.source,
        sourceId: session.sourceId,
        endReason,
      });
      if (!result.accepted) {
        if (!reportFailureNotified) {
          reportFailureNotified = true;
          useUiStore
            .getState()
            .showToast(t("playback.reportSyncFailed"));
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
        useUiStore
          .getState()
          .showToast(t("playback.reportSyncNetworkFailed"));
      }
      console.warn("[listen-report] failed", err);
    }
  }, []);

  useEffect(() => {
    activeAudioElement = audioRef.current;
    return () => {
      if (activeAudioElement === audioRef.current) {
        activeAudioElement = null;
      }
    };
  }, []);

  useEffect(() => {
    const handleBeforeUnload = () => {
      void flushPlaySession("interrupt");
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [flushPlaySession]);

  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const pendingSeekTime = usePlayerStore((s) => s.pendingSeekTime);
  const karaokeEnabled = usePlayerStore((s) => s.karaokeEnabled);
  const karaokeVocalLevel = usePlayerStore((s) => s.karaokeVocalLevel);
  const karaokePhase = usePlayerStore((s) => s.karaokePhase);
  const audioLevel = useUiStore((s) => s.settings.audioLevel);
  const karaokeQuality = useUiStore((s) => s.settings.karaokeQuality);
  const dynamicBgBpmSync = useUiStore((s) => s.settings.dynamicBgBpmSync);

  const currentTrack = queue[currentIndex] ?? null;
  const trackId = currentTrack?.id ?? null;
  const trackNonce = usePlayerStore((s) => s.trackNonce);
  const isLocal = isLocalTrack(currentTrack);

  // Prefetch track BPM via Rust Symphonia on track change so opening immersive view is instant (0ms)
  useEffect(() => {
    if (!trackId || !dynamicBgBpmSync || !isTauriRuntime()) return;
    if (getCachedTrackBpm(trackId) !== null) return;
    let cancelled = false;
    void api
      .getTrackBpm(trackId, isLocal, audioLevel)
      .then((bpm) => {
        if (!cancelled && bpm !== null && Number.isFinite(bpm)) {
          setCachedTrackBpm(trackId, bpm);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [trackId, isLocal, audioLevel, dynamicBgBpmSync]);

  // Flush the previous track's real listening time when the queue position changes.
  useEffect(() => {
    return () => {
      void flushPlaySession("ui");
    };
  }, [trackId, flushPlaySession]);

  // A long pause is a natural checkpoint; report the listening time collected
  // before pausing, then start a fresh session if playback resumes.
  useEffect(() => {
    if (pauseReportTimerRef.current !== null) {
      window.clearTimeout(pauseReportTimerRef.current);
      pauseReportTimerRef.current = null;
    }
    if (isPlaying || !trackId) return;

    pauseReportTimerRef.current = window.setTimeout(() => {
      pauseReportTimerRef.current = null;
      void flushPlaySession("interrupt");
    }, PAUSE_REPORT_DELAY_MS);

    return () => {
      if (pauseReportTimerRef.current !== null) {
        window.clearTimeout(pauseReportTimerRef.current);
        pauseReportTimerRef.current = null;
      }
    };
  }, [isPlaying, trackId, flushPlaySession]);

  // Bind stream URL when track or quality changes. The queue may hold the same
  // song more than once ("下一首播放" stacking), so the playback nonce — not the
  // track id — decides whether a new playback starts.
  useEffect(() => {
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

    const nextSrc = isLocal
      ? localAudioUrl(trackId)
      : `http://127.0.0.1:${proxyPort}/stream/${trackId}?level=${audioLevel}`;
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

    // Immediately hand playback back to native <audio> on track switch so the new track
    // starts instantaneously while karaoke separation runs in the background (Option A).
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
      // Same source, new playback round (a stacked duplicate of the song that
      // just finished): restart it from the top.
      audio.currentTime = 0;
    }
    audio.load();
    if (usePlayerStore.getState().isPlaying) {
      void audio.play().catch(() => {});
    }
  }, [trackId, trackNonce, proxyPort, audioLevel, isLocal]);

  // Play / Pause synchronization
  useEffect(() => {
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
  }, [isPlaying, trackId]);

  // Volume synchronization
  useEffect(() => {
    const audio = audioRef.current;
    if (audio) {
      audio.volume = volume;
      audio.muted = muted;
    }
    if (karaokeActiveRef.current || karaokeEngine.isLoaded()) {
      karaokeEngine.setMasterVolume(volume, muted);
    }
  }, [volume, muted]);

  // Karaoke vocal level synchronization
  useEffect(() => {
    karaokeEngine.setVocalLevel(karaokeVocalLevel);
  }, [karaokeVocalLevel]);

  // Explicit seek requests
  useEffect(() => {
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
      // Repeat-one rewinds the media element that just reached its end, and an
      // ended element stays paused — so rewind alone leaves it silent until the
      // user hits play again. Kick playback back off when we are meant to play.
      if (usePlayerStore.getState().isPlaying && audio.paused) {
        void audio.play().catch(() => {});
      }
    }
  }, [seekNonce, pendingSeekTime]);

  // Karaoke dual-stem lifecycle: on-demand separation, seamless handover, and instant cancellation on track change
  useEffect(() => {
    const audio = audioRef.current;
    const store = usePlayerStore.getState();

    const teardownKaraokeToNative = (handBackToAudio: boolean) => {
      karaokeGenRef.current += 1;
      karaokeJobIdRef.current = null;
      if (karaokeAbortRef.current) {
        karaokeAbortRef.current.abort();
        karaokeAbortRef.current = null;
      }
      if (isTauriRuntime()) {
        void api.karaokeCancel().catch(() => {});
      }

      if (karaokeActiveRef.current) {
        const resumeTime = karaokeEngine.getCurrentTime();
        karaokeActiveRef.current = false;
        karaokeActiveGlobal = false;
        karaokeEngine.unload();

        if (handBackToAudio && audio && audio.src) {
          if (
            resumeTime !== null &&
            Number.isFinite(resumeTime) &&
            audio.readyState >= 1
          ) {
            const target = audio.duration
              ? Math.min(resumeTime, Math.max(0, audio.duration - 0.05))
              : resumeTime;
            audio.currentTime = target;
          }
          if (usePlayerStore.getState().isPlaying) {
            void audio.play().catch(() => {});
          }
        }
      } else {
        karaokeActiveGlobal = false;
        karaokeEngine.unload();
      }
    };

    if (!karaokeEnabled) {
      teardownKaraokeToNative(true);
      if (isTauriRuntime()) {
        void api.karaokeReleaseSession().catch(() => {});
      }
      store.setKaraokeStatus({ phase: "idle", progress: 0, message: "" });
      return;
    }

    if (!isTauriRuntime()) {
      useUiStore.getState().showToast(t("karaoke.desktopOnly"));
      store.setKaraokeEnabled(false);
      return;
    }

    if (!trackId || !proxyPort) {
      teardownKaraokeToNative(false);
      return;
    }

    const gen = ++karaokeGenRef.current;
    if (karaokeAbortRef.current) {
      karaokeAbortRef.current.abort();
    }
    const abortCtrl = new AbortController();
    karaokeAbortRef.current = abortCtrl;

    let cancelled = false;
    let unlisten: (() => void) | null = null;

    const activateStems = async (
      stemKey: string,
      provider?: string | null,
      silentDecode = false,
    ) => {
      if (cancelled || gen !== karaokeGenRef.current) return;
      const curStore = usePlayerStore.getState();
      if (!curStore.karaokeEnabled) return;

      if (!silentDecode) {
        curStore.setKaraokeStatus({
          phase: "decoding",
          progress: 0.98,
          message: t("karaoke.preparingMix"),
          provider: provider ?? curStore.karaokeProvider,
        });
      }

      try {
        const base = `http://127.0.0.1:${proxyPort}/karaoke/${encodeURIComponent(stemKey)}`;
        await karaokeEngine.load(
          stemKey,
          `${base}/inst`,
          `${base}/vocal`,
          abortCtrl.signal,
        );
        if (cancelled || gen !== karaokeGenRef.current) {
          karaokeEngine.unload();
          return;
        }
        const latest = usePlayerStore.getState();
        if (!latest.karaokeEnabled) {
          karaokeEngine.unload();
          return;
        }

        const audioEl = audioRef.current;
        const liveKaraokeTime =
          karaokeActiveRef.current && karaokeEngine.isLoaded()
            ? karaokeEngine.getCurrentTime()
            : null;
        const handoverTime =
          liveKaraokeTime !== null && Number.isFinite(liveKaraokeTime)
            ? liveKaraokeTime
            : audioEl &&
                audioEl.readyState >= 1 &&
                Number.isFinite(audioEl.currentTime)
              ? audioEl.currentTime
              : latest.currentTime;

        karaokeEngine.setMasterVolume(latest.volume, latest.muted);
        karaokeEngine.setVocalLevel(latest.karaokeVocalLevel);
        karaokeActiveRef.current = true;
        karaokeActiveGlobal = true;

        if (latest.isPlaying) {
          karaokeEngine.playFrom(handoverTime, 0.025, () =>
            handleEndedRef.current(),
          );
          if (audioEl && !audioEl.paused) {
            audioEl.pause();
          }
        } else {
          karaokeEngine.seek(handoverTime, false, () =>
            handleEndedRef.current(),
          );
        }

        latest.setIsBuffering(false);
        latest.setKaraokeStatus({
          phase: "active",
          progress: 1,
          message: "",
          provider: provider ?? latest.karaokeProvider,
        });
      } catch (err) {
        if (
          cancelled ||
          gen !== karaokeGenRef.current ||
          (err instanceof DOMException && err.name === "AbortError")
        ) {
          return;
        }
        console.warn("[karaoke] stem load failed:", err);
        karaokeActiveRef.current = false;
        karaokeActiveGlobal = false;
        karaokeEngine.unload();
        useUiStore.getState().showToast(t("karaoke.loadFailedFallback"));
        usePlayerStore.getState().setKaraokeEnabled(false);
      }
    };

    const boot = async () => {
      const baseStemKey = isLocal ? `local_${trackId}` : `ncm_${trackId}`;
      const expectedStemKey =
        karaokeQuality === "high" ? `${baseStemKey}_hq` : baseStemKey;

      // Fast path 1: already decoded in the 2-track karaoke memory LRU (<1ms, zero IPC/spinner)
      if (karaokeEngine.hasCached(expectedStemKey)) {
        await activateStems(expectedStemKey, store.karaokeProvider, true);
        return;
      }

      const unsub = await listen<KaraokeProgressEvent>(
        "karaoke:progress",
        (event) => {
          if (cancelled || gen !== karaokeGenRef.current) return;
          const payload = event.payload;
          if (
            karaokeJobIdRef.current !== null &&
            payload.jobId !== karaokeJobIdRef.current
          ) {
            return;
          }
          const curStore = usePlayerStore.getState();
          if (!curStore.karaokeEnabled) return;

          if (payload.phase === "ready") {
            void activateStems(payload.stemKey, payload.provider, false);
          } else if (payload.phase === "cancelled") {
            // Ignored: triggered by our own track switch or toggle-off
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
        );
        if (cancelled || gen !== karaokeGenRef.current) return;
        karaokeJobIdRef.current = res.jobId;
        if (res.ready) {
          // Fast path 2: disk cache hit — decode PCM16 directly in ~40ms without flashing spinner
          void activateStems(res.stemKey, res.provider, true);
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
      if (unlisten) {
        unlisten();
        unlisten = null;
      }
      abortCtrl.abort();
      if (karaokeAbortRef.current === abortCtrl) {
        karaokeAbortRef.current = null;
      }
      if (isTauriRuntime()) {
        void api.karaokeCancel().catch(() => {});
      }
    };
  }, [
    karaokeEnabled,
    karaokeQuality,
    trackId,
    trackNonce,
    isLocal,
    audioLevel,
    proxyPort,
  ]);

  // Keep player store time & NetEase listening session updated while Web Audio karaoke is playing
  useEffect(() => {
    if (karaokePhase !== "active" || !isPlaying) return;
    const timer = window.setInterval(() => {
      if (!karaokeActiveRef.current || !karaokeEngine.isLoaded()) return;
      const t = karaokeEngine.getCurrentTime();
      if (t === null || !Number.isFinite(t)) return;
      const store = usePlayerStore.getState();
      const dur = karaokeEngine.duration || store.duration;
      store.setTime(t, dur);

      const track = store.currentTrack();
      if (track && karaokeEngine.isPlaying()) {
        const session = ensurePlaySession(track);
        const delta = t - session.lastTime;
        if (delta > 0 && delta <= 2) {
          session.playedSeconds += delta;
        }
        session.lastTime = t;
      }

      const now = Date.now();
      if (now - lastSavedRef.current > 5000) {
        lastSavedRef.current = now;
        store.persistNow();
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [karaokePhase, isPlaying, ensurePlaySession]);

  // Unload karaoke buffers on unmount
  useEffect(() => {
    return () => {
      karaokeActiveRef.current = false;
      karaokeActiveGlobal = false;
      karaokeEngine.unload();
    };
  }, []);

  // Windows SMTC integration via standard navigator.mediaSession
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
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
  }, [currentTrack]);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
  }, [isPlaying]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    void api.setTaskbarPlaying(isPlaying).catch(() => {});
  }, [isPlaying]);

  // Listen to Tauri tray right-click playback controls
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const unsubs: Array<() => void> = [];
    let cancelled = false;

    void Promise.all([
      listen("tray:play-pause", () => usePlayerStore.getState().togglePlay()),
      listen("tray:prev", () => usePlayerStore.getState().prevTrack()),
      listen("tray:next", () => void usePlayerStore.getState().nextTrack(false)),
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
    };
  }, []);

  // Audio DOM event handlers
  const handleLoadedMetadata = () => {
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
    if (karaokeActiveRef.current) return;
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
      const session = ensurePlaySession(track);
      const delta = audio.currentTime - session.lastTime;
      if (delta > 0 && delta <= 2) {
        session.playedSeconds += delta;
      }
      session.lastTime = audio.currentTime;
    }

    const now = Date.now();
    if (now - lastSavedRef.current > 5000) {
      lastSavedRef.current = now;
      store.persistNow();
    }
  };

  const handleEnded = () => {
    consecutiveErrorsRef.current = 0;
    void flushPlaySession("playend");
    void usePlayerStore.getState().nextTrack(true);
  };
  handleEndedRef.current = handleEnded;

  const handleError = () => {
    const store = usePlayerStore.getState();
    const track = store.currentTrack();
    if (!track) return;
    store.setIsBuffering(false);
    consecutiveErrorsRef.current += 1;

    useUiStore
      .getState()
      .showToast(
        isLocalTrack(track)
          ? t("playback.localUnplayable", { name: track.name })
          : t("playback.ncmUnplayable", { name: track.name }),
      );

    // Prevent infinite skip loop if offline or all tracks unavailable
    if (consecutiveErrorsRef.current < Math.min(store.queue.length, 5)) {
      window.setTimeout(() => {
        void usePlayerStore.getState().nextTrack(false);
      }, 450);
    } else {
      store.setIsPlaying(false);
      consecutiveErrorsRef.current = 0;
    }
  };

  return {
    audioRef,
    handlers: {
      onLoadedMetadata: handleLoadedMetadata,
      onCanPlay: () => {
        if (!karaokeActiveRef.current) {
          usePlayerStore.getState().setIsBuffering(false);
        }
      },
      onWaiting: () => {
        if (!karaokeActiveRef.current) {
          usePlayerStore.getState().setIsBuffering(true);
        }
      },
      onPlaying: () => {
        consecutiveErrorsRef.current = 0;
        if (!karaokeActiveRef.current) {
          usePlayerStore.getState().setIsBuffering(false);
        }
      },
      onTimeUpdate: handleTimeUpdate,
      onEnded: () => {
        if (!karaokeActiveRef.current) {
          handleEnded();
        }
      },
      onError: handleError,
    },
  };
}
