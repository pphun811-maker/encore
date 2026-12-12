import { useCallback, useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCachedTrackBpm, setCachedTrackBpm } from "../lib/audioTempo";
import { formatArtists, resizeCover } from "../lib/format";
import { localAudioUrl } from "../lib/localMedia";
import { api, isTauriRuntime } from "../lib/tauri";
import { isLocalTrack } from "../lib/track";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { Track } from "../types/music";

let activeAudioElement: HTMLAudioElement | null = null;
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
            .showToast("听歌记录同步失败，请检查网易云登录状态");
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
          .showToast("听歌记录同步失败，请检查网络或登录状态");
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
  const audioLevel = useUiStore((s) => s.settings.audioLevel);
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
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      boundRef.current = null;
      return;
    }
    const bound = boundRef.current;
    const needsRebind = !bound || bound.nonce !== trackNonce || bound.src !== nextSrc;
    if (!needsRebind) return;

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
    if (!audio) return;
    audio.volume = volume;
    audio.muted = muted;
  }, [volume, muted]);

  // Explicit seek requests
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || pendingSeekTime === null) return;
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
          ? `《${track.name}》无法播放，文件可能已移动或受 DRM 保护`
          : `《${track.name}》暂无可用音源，已自动跳过`,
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
      onCanPlay: () => usePlayerStore.getState().setIsBuffering(false),
      onWaiting: () => usePlayerStore.getState().setIsBuffering(true),
      onPlaying: () => {
        consecutiveErrorsRef.current = 0;
        usePlayerStore.getState().setIsBuffering(false);
      },
      onTimeUpdate: handleTimeUpdate,
      onEnded: handleEnded,
      onError: handleError,
    },
  };
}
