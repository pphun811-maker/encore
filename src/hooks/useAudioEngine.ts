import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { formatArtists, resizeCover } from "../lib/format";
import { api, isTauriRuntime } from "../lib/tauri";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";

let activeAudioElement: HTMLAudioElement | null = null;

interface AudioAnalyserHandle {
  ctx: AudioContext;
  analyser: AnalyserNode;
  bins: Uint8Array<ArrayBuffer>;
}

const audioAnalyserMap = new WeakMap<HTMLAudioElement, AudioAnalyserHandle>();
let smoothedLowFreq = 0;

function ensureAudioAnalyser(audio: HTMLAudioElement): AudioAnalyserHandle | null {
  const existing = audioAnalyserMap.get(audio);
  if (existing) {
    if (existing.ctx.state === "suspended") {
      void existing.ctx.resume().catch(() => {});
    }
    return existing;
  }
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(audio);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.55;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    const handle: AudioAnalyserHandle = {
      ctx,
      analyser,
      bins: new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount)),
    };
    audioAnalyserMap.set(audio, handle);
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    return handle;
  } catch {
    return null;
  }
}

function resumeExistingAudioContext(audio: HTMLAudioElement | null): void {
  if (!audio) return;
  const existing = audioAnalyserMap.get(audio);
  if (existing && existing.ctx.state === "suspended") {
    void existing.ctx.resume().catch(() => {});
  }
}

/**
 * Sample low-frequency bass energy (0-280Hz, first 3 FFT bins) using SPlayer's
 * AudioEffectManager formula to drive AMLL MeshGradientRenderer beat reactivity.
 */
export function readLowFreqVolume(): number {
  const audio = activeAudioElement;
  if (!audio || !audio.src || audio.paused || audio.readyState < 2) {
    smoothedLowFreq *= 0.82;
    if (smoothedLowFreq < 0.002) smoothedLowFreq = 0;
    return smoothedLowFreq;
  }
  const handle = ensureAudioAnalyser(audio);
  if (!handle) return 0;

  handle.analyser.getByteFrequencyData(handle.bins);
  const avg = (handle.bins[0] + handle.bins[1] + handle.bins[2]) / 3;
  const normalized = Math.max(0, (avg - 180) / (255 - 180));
  const raw = normalized * normalized;
  smoothedLowFreq += 0.28 * (raw - smoothedLowFreq);
  return Math.max(0, Math.min(1, smoothedLowFreq));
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

export function useAudioEngine() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const consecutiveErrorsRef = useRef(0);
  const lastSavedRef = useRef(0);

  useEffect(() => {
    activeAudioElement = audioRef.current;
    return () => {
      if (activeAudioElement === audioRef.current) {
        activeAudioElement = null;
      }
    };
  }, []);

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
        resumeExistingAudioContext(audio);
        void audio.play().catch(() => {});
      }
    }
  }, [trackId, proxyPort, audioLevel]);

  // Play / Pause synchronization
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !audio.src) return;
    if (isPlaying) {
      resumeExistingAudioContext(audio);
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
      resumeExistingAudioContext(audio);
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
