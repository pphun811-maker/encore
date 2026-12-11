import { create } from "zustand";
import { parseLyrics } from "../lib/lyrics";
import { setLocalMediaProxyPort } from "../lib/localMedia";
import { api, isTauriRuntime } from "../lib/tauri";
import { isLocalTrack } from "../lib/track";
import type { LyricLine, PlayMode, Track } from "../types/music";
import { useUiStore } from "./useUiStore";

interface PlayerState {
  proxyPort: number | null;
  queue: Track[];
  currentIndex: number;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  playMode: PlayMode;
  fmMode: boolean;
  fmLoading: boolean;
  seekNonce: number;
  pendingSeekTime: number | null;
  lyrics: LyricLine[];
  lyricsTrackId: number | null;
  lyricsLoading: boolean;
  sourcePlaylistId: number | null;
  hydrated: boolean;

  initPlayer: () => Promise<void>;
  currentTrack: () => Track | null;
  playTrackList: (
    tracks: Track[],
    startIndex?: number,
    fmMode?: boolean,
    sourcePlaylistId?: number | null,
  ) => void;
  playShuffled: (tracks: Track[], sourcePlaylistId?: number | null) => void;
  playNextInQueue: (track: Track) => void;
  playTrackAfterCurrent: (track: Track) => void;
  removeFromQueue: (index: number) => void;
  clearQueue: () => void;
  selectQueueIndex: (index: number) => void;
  togglePlay: () => void;
  setIsPlaying: (playing: boolean) => void;
  setIsBuffering: (buffering: boolean) => void;
  setTime: (currentTime: number, duration?: number) => void;
  seekTo: (seconds: number) => void;
  clearPendingSeek: () => void;
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  cyclePlayMode: () => void;
  toggleShuffle: () => void;
  toggleLoopOne: () => void;
  nextTrack: (auto?: boolean) => Promise<void>;
  prevTrack: () => void;
  startPersonalFm: () => Promise<void>;
  loadMoreFm: () => Promise<void>;
  trashCurrentFm: () => Promise<void>;
  loadLyricsForTrack: (track: Track) => Promise<void>;
  persistNow: () => void;
  schedulePersist: () => void;
}

let persistDebounceTimer: number | null = null;

export const usePlayerStore = create<PlayerState>((set, get) => ({
  proxyPort: null,
  queue: [],
  currentIndex: 0,
  isPlaying: false,
  isBuffering: false,
  currentTime: 0,
  duration: 0,
  volume: 0.85,
  muted: false,
  playMode: "order",
  fmMode: false,
  fmLoading: false,
  seekNonce: 0,
  pendingSeekTime: null,
  lyrics: [],
  lyricsTrackId: null,
  lyricsLoading: false,
  sourcePlaylistId: null,
  hydrated: false,

  initPlayer: async () => {
    if (!isTauriRuntime()) {
      set({ hydrated: true });
      return;
    }
    try {
      const [port, persisted] = await Promise.all([
        api.getProxyPort(),
        api.getPlaybackState(),
      ]);
      const validIndex =
        persisted.queue.length > 0
          ? Math.min(persisted.currentIndex, persisted.queue.length - 1)
          : 0;
      const track = persisted.queue[validIndex];
      setLocalMediaProxyPort(port);
      set({
        proxyPort: port,
        queue: persisted.queue,
        currentIndex: validIndex,
        currentTime: persisted.currentTime || 0,
        pendingSeekTime: persisted.currentTime > 0 ? persisted.currentTime : null,
        duration: track ? track.durationMs / 1000 : 0,
        volume: persisted.volume ?? 0.85,
        playMode: (persisted.playMode as PlayMode) || "order",
        fmMode: persisted.fmMode || false,
        isPlaying: false,
        hydrated: true,
      });
      if (track) {
        void get().loadLyricsForTrack(track);
      }
    } catch {
      set({ hydrated: true });
    }
  },

  currentTrack: () => {
    const { queue, currentIndex } = get();
    return queue[currentIndex] ?? null;
  },

  playTrackList: (tracks, startIndex = 0, fmMode = false, sourcePlaylistId = null) => {
    if (tracks.length === 0) return;
    const clamped = Math.max(0, Math.min(startIndex, tracks.length - 1));
    const track = tracks[clamped];
    set({
      queue: tracks,
      currentIndex: clamped,
      isPlaying: true,
      currentTime: 0,
      duration: track.durationMs / 1000,
      fmMode,
      sourcePlaylistId: fmMode ? null : sourcePlaylistId,
      pendingSeekTime: null,
    });
    void get().loadLyricsForTrack(track);
    get().persistNow();
  },

  playShuffled: (tracks, sourcePlaylistId = null) => {
    if (tracks.length === 0) return;
    const startIdx = Math.floor(Math.random() * tracks.length);
    set({ playMode: "shuffle" });
    get().playTrackList(tracks, startIdx, false, sourcePlaylistId);
  },

  playNextInQueue: (track) => {
    const { queue, currentIndex } = get();
    if (queue.length === 0) {
      get().playTrackList([track], 0, false);
      return;
    }
    const filtered = queue.filter((t) => t.id !== track.id);
    const current = queue[currentIndex];
    const newCurIdx = current
      ? Math.max(0, filtered.findIndex((t) => t.id === current.id))
      : 0;
    const insertAt = Math.min(newCurIdx + 1, filtered.length);
    filtered.splice(insertAt, 0, track);
    set({ queue: filtered, currentIndex: newCurIdx });
    useUiStore.getState().showToast(`已将《${track.name}》加入下一首播放`);
    get().persistNow();
  },

  playTrackAfterCurrent: (track) => {
    const { queue, currentIndex } = get();
    if (queue.length === 0) {
      get().playTrackList([track], 0, false);
      return;
    }

    const current = queue[currentIndex];
    const nextQueue = queue.filter((item) => item.id !== track.id);
    const currentPos = current
      ? nextQueue.findIndex((item) => item.id === current.id)
      : -1;
    const nextIndex = currentPos >= 0 ? currentPos + 1 : nextQueue.length;
    nextQueue.splice(nextIndex, 0, track);

    set({
      queue: nextQueue,
      currentIndex: nextIndex,
      isPlaying: true,
      currentTime: 0,
      duration: track.durationMs / 1000,
      pendingSeekTime: null,
    });
    void get().loadLyricsForTrack(track);
    get().persistNow();
  },

  removeFromQueue: (index) => {
    const { queue, currentIndex } = get();
    if (index < 0 || index >= queue.length) return;
    const nextQueue = [...queue];
    nextQueue.splice(index, 1);

    if (nextQueue.length === 0) {
      set({
        queue: [],
        currentIndex: 0,
        isPlaying: false,
        currentTime: 0,
        duration: 0,
        lyrics: [],
        lyricsTrackId: null,
      });
      get().persistNow();
      return;
    }

    let nextIdx = currentIndex;
    if (index < currentIndex) {
      nextIdx = currentIndex - 1;
    } else if (index === currentIndex) {
      nextIdx = Math.min(currentIndex, nextQueue.length - 1);
      const nextTrack = nextQueue[nextIdx];
      set({
        queue: nextQueue,
        currentIndex: nextIdx,
        currentTime: 0,
        duration: nextTrack.durationMs / 1000,
      });
      void get().loadLyricsForTrack(nextTrack);
      get().persistNow();
      return;
    }
    set({ queue: nextQueue, currentIndex: nextIdx });
    get().persistNow();
  },

  clearQueue: () => {
    set({
      queue: [],
      currentIndex: 0,
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      fmMode: false,
      lyrics: [],
      lyricsTrackId: null,
    });
    get().persistNow();
  },

  selectQueueIndex: (index) => {
    const { queue } = get();
    if (index < 0 || index >= queue.length) return;
    const track = queue[index];
    set({
      currentIndex: index,
      isPlaying: true,
      currentTime: 0,
      duration: track.durationMs / 1000,
      pendingSeekTime: null,
    });
    void get().loadLyricsForTrack(track);
    get().persistNow();
  },

  togglePlay: () => {
    const track = get().currentTrack();
    if (!track) return;
    set((s) => ({ isPlaying: !s.isPlaying }));
  },

  setIsPlaying: (isPlaying) => set({ isPlaying }),
  setIsBuffering: (isBuffering) => set({ isBuffering }),

  setTime: (currentTime, duration) =>
    set((s) => ({
      currentTime,
      duration:
        duration !== undefined && Number.isFinite(duration) && duration > 0
          ? duration
          : s.duration,
    })),

  seekTo: (seconds) =>
    set((s) => ({
      currentTime: seconds,
      pendingSeekTime: seconds,
      seekNonce: s.seekNonce + 1,
    })),

  clearPendingSeek: () => set({ pendingSeekTime: null }),

  setVolume: (volume) => {
    const clamped = Math.max(0, Math.min(1, volume));
    set({ volume: clamped, muted: clamped === 0 });
    get().schedulePersist();
  },

  toggleMute: () => {
    set((s) => ({ muted: !s.muted }));
    get().schedulePersist();
  },

  cyclePlayMode: () => {
    const order: PlayMode[] = ["order", "shuffle", "loop-one"];
    const next = order[(order.indexOf(get().playMode) + 1) % order.length];
    set({ playMode: next });
    const labels: Record<PlayMode, string> = {
      order: "列表循环",
      shuffle: "随机播放",
      "loop-one": "单曲循环",
    };
    useUiStore.getState().showToast(labels[next]);
    get().persistNow();
  },

  toggleShuffle: () => {
    const next: PlayMode = get().playMode === "shuffle" ? "order" : "shuffle";
    set({ playMode: next });
    useUiStore.getState().showToast(next === "shuffle" ? "随机播放" : "列表循环");
    get().persistNow();
  },

  toggleLoopOne: () => {
    const next: PlayMode = get().playMode === "loop-one" ? "order" : "loop-one";
    set({ playMode: next });
    useUiStore.getState().showToast(next === "loop-one" ? "单曲循环" : "列表循环");
    get().persistNow();
  },

  nextTrack: async (auto = false) => {
    const { queue, currentIndex, playMode, fmMode } = get();
    if (queue.length === 0) return;

    if (auto && playMode === "loop-one" && !fmMode) {
      get().seekTo(0);
      set({ isPlaying: true });
      return;
    }

    if (fmMode) {
      const nextIdx = currentIndex + 1;
      if (nextIdx >= queue.length - 1) {
        await get().loadMoreFm();
      }
      const latestQueue = get().queue;
      if (nextIdx < latestQueue.length) {
        get().selectQueueIndex(nextIdx);
      }
      return;
    }

    let nextIdx: number;
    if (playMode === "shuffle" && queue.length > 1) {
      do {
        nextIdx = Math.floor(Math.random() * queue.length);
      } while (nextIdx === currentIndex);
    } else {
      nextIdx = (currentIndex + 1) % queue.length;
    }
    get().selectQueueIndex(nextIdx);
  },

  prevTrack: () => {
    const { queue, currentIndex, currentTime } = get();
    if (queue.length === 0) return;
    if (currentTime > 3.5) {
      get().seekTo(0);
      return;
    }
    const prevIdx = (currentIndex - 1 + queue.length) % queue.length;
    get().selectQueueIndex(prevIdx);
  },

  startPersonalFm: async () => {
    if (!isTauriRuntime()) return;
    set({ fmLoading: true });
    try {
      const batch = await api.ncmPersonalFm();
      if (batch.length === 0) {
        useUiStore.getState().showToast("未获取到私人 FM 推荐歌曲");
        set({ fmLoading: false });
        return;
      }
      set({ fmLoading: false });
      get().playTrackList(batch, 0, true);
    } catch (err) {
      set({ fmLoading: false });
      useUiStore.getState().showToast(`启动私人 FM 失败: ${String(err)}`);
    }
  },

  loadMoreFm: async () => {
    if (!isTauriRuntime() || get().fmLoading) return;
    set({ fmLoading: true });
    try {
      const batch = await api.ncmPersonalFm();
      const existingIds = new Set(get().queue.map((t) => t.id));
      const fresh = batch.filter((t) => !existingIds.has(t.id));
      if (fresh.length > 0) {
        set((s) => ({ queue: [...s.queue, ...fresh] }));
      }
    } catch {
      // Ignore transient FM refill failure
    } finally {
      set({ fmLoading: false });
    }
  },

  trashCurrentFm: async () => {
    const track = get().currentTrack();
    if (!track) return;
    try {
      await api.ncmFmTrash(track.id);
      useUiStore.getState().showToast("已跳过并减少此类推荐");
    } catch {
      // Proceed to next anyway
    }
    await get().nextTrack(false);
  },

  loadLyricsForTrack: async (track) => {
    if (!isTauriRuntime()) return;
    const trackId = track.id;
    if (get().lyricsTrackId === trackId && get().lyrics.length > 0) return;
    set({ lyricsLoading: true, lyricsTrackId: trackId, lyrics: [] });
    try {
      const data = isLocalTrack(track)
        ? await api.localLyric(trackId)
        : await api.ncmLyric(trackId);
      if (get().lyricsTrackId !== trackId) return;
      set({
        lyrics: parseLyrics(data),
        lyricsLoading: false,
      });
    } catch {
      if (get().lyricsTrackId === trackId) {
        set({ lyrics: [], lyricsLoading: false });
      }
    }
  },

  persistNow: () => {
    if (persistDebounceTimer !== null) {
      window.clearTimeout(persistDebounceTimer);
      persistDebounceTimer = null;
    }
    if (!isTauriRuntime() || !get().hydrated) return;
    const { queue, currentIndex, currentTime, volume, playMode, fmMode } = get();
    void api
      .savePlaybackState({
        queue: queue.slice(0, 300),
        currentIndex,
        currentTime,
        volume,
        playMode,
        fmMode,
      })
      .catch(() => {});
  },

  schedulePersist: () => {
    if (persistDebounceTimer !== null) {
      window.clearTimeout(persistDebounceTimer);
    }
    persistDebounceTimer = window.setTimeout(() => {
      persistDebounceTimer = null;
      get().persistNow();
    }, 900);
  },
}));
