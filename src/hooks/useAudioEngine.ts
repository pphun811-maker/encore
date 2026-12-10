import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { formatArtists, resizeCover } from "../lib/format";
import { isTauriRuntime } from "../lib/tauri";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";

export function useAudioEngine() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const consecutiveErrorsRef = useRef(0);
  const lastSavedRef = useRef(0);

  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const pendingSeekTime = usePlayerStore((s) => s.pendingSeekTime);
  const audioLevel = useUiStore((s) => s.settings.audioLevel);

  const currentTrack = queue[currentIndex] ?? null;
  const trackId = currentTrack?.id ?? null;

  // Bind stream URL when track or quality changes
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (!trackId || !proxyPort) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      return;
    }

    const nextSrc = `http://127.0.0.1:${proxyPort}/stream/${trackId}?level=${audioLevel}`;
    if (audio.src !== nextSrc) {
      usePlayerStore.getState().setIsBuffering(true);
      audio.src = nextSrc;
      audio.load();
      if (usePlayerStore.getState().isPlaying) {
        void audio.play().catch(() => {});
      }
    }
  }, [trackId, proxyPort, audioLevel]);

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

    const now = Date.now();
    if (now - lastSavedRef.current > 5000) {
      lastSavedRef.current = now;
      store.persistNow();
    }
  };

  const handleEnded = () => {
    consecutiveErrorsRef.current = 0;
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
      .showToast(`《${track.name}》暂无可用音源，已自动跳过`);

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
