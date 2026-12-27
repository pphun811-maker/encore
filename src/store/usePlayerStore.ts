import { create } from "zustand";
import { t } from "../i18n";
import { parseLyrics } from "../lib/lyrics";
import { setLocalMediaProxyConfig } from "../lib/localMedia";
import { manualNextBlockLength } from "../lib/manualNextQueue";
import { api, isTauriRuntime, type AudioTrackSpec } from "../lib/tauri";
import { getTrackSource, getTrackUid, isAmTrack, isLocalTrack, isQqTrack } from "../lib/track";
import {
  isValidTrackOrigin,
  playSourceToTrackOrigin,
  withTrackOrigin,
  withTracksOrigin,
} from "../lib/trackOrigin";
import type {
  AudioLevel,
  KaraokePhase,
  LyricLine,
  PlayMode,
  PlaySourceContext,
  PlaySourceType,
  Track,
  TrackOrigin,
} from "../types/music";
import { useUiStore } from "./useUiStore";

export interface ResolvedNextTrack {
  spec: AudioTrackSpec;
  track: Track;
  nextIndex: number;
  isLoopOne: boolean;
}

interface PlayerState {
  proxyPort: number | null;
  queue: Track[];
  orderedQueue: Track[] | null;
  /**
   * Bumped every time playback of a slot starts. The queue may legitimately hold
   * the same track twice ("下一首播放" stacking), so the audio engine cannot use
   * the track id alone to detect a new playback.
   */
  trackNonce: number;
  /** Most recently played tracks, newest first. Display-only, max 15. */
  history: Track[];
  /**
   * Ids of the songs the user pushed in with "下一首播放". They sit as one
   * contiguous block directly above the untouched queue, and the up-next list
   * draws a hairline underneath the block to separate the two. Marks are
   * dropped as soon as the playhead moves past them.
   */
  insertedNextIds: number[];
  currentIndex: number;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  muted: boolean;
  playMode: PlayMode;
  queueOrderNonce: number;
  /**
   * Direction of the most recent track change, so the cover stage can slide the
   * artwork in from the correct side no matter which control triggered it
   * (dock buttons, media keys, tray, auto-advance — not just the cover hotzones).
   */
  lastNavDirection: 1 | -1;
  fmMode: boolean;
  fmLoading: boolean;
  seekNonce: number;
  pendingSeekTime: number | null;
  lyrics: LyricLine[];
  lyricsTrackId: number | null;
  lyricsLoading: boolean;
  sourcePlaylistId: number | null;
  playSource: PlaySourceContext | null;
  hydrated: boolean;
  karaokeEnabled: boolean;
  karaokeVocalLevel: number;
  karaokePhase: KaraokePhase;
  karaokeProgress: number;
  karaokeMessage: string;
  karaokeProvider: string | null;

  initPlayer: () => Promise<void>;
  currentTrack: () => Track | null;
  applyAlbumCoverOverride: (
    albumId: number,
    coverUrl: string | null,
  ) => void;
  restoreAlbumCoverFromServer: (albumId: number, originalUrl: string) => void;
  playTrackList: (
    tracks: Track[],
    startIndex?: number,
    fmMode?: boolean,
    sourcePlaylistId?: number | null,
    playSource?: PlaySourceContext | null,
    trackOrigin?: TrackOrigin | null,
  ) => void;
  playShuffled: (
    tracks: Track[],
    sourcePlaylistId?: number | null,
    playSource?: PlaySourceContext | null,
    trackOrigin?: TrackOrigin | null,
  ) => void;
  playNextInQueue: (track: Track, trackOrigin?: TrackOrigin | null) => void;
  appendToInsertedNext: (track: Track, trackOrigin?: TrackOrigin | null) => void;
  playTracksNextInQueue: (
    tracks: Track[],
    label?: string,
    trackOrigin?: TrackOrigin | null,
  ) => void;
  appendTracksToQueue: (
    tracks: Track[],
    label?: string,
    trackOrigin?: TrackOrigin | null,
  ) => void;
  clearInsertedNext: () => void;
  playTrackAfterCurrent: (track: Track, trackOrigin?: TrackOrigin | null) => void;
  removeFromQueue: (index: number) => void;
  reorderQueue: (fromIndex: number, toIndex: number) => void;
  clearQueue: () => void;
  selectQueueIndex: (index: number) => void;
  playTrackNow: (track: Track) => void;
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
  commitEngineTransition: (toTrackNonce: number, durationSec?: number) => boolean;
  prevTrack: () => void;
  startPersonalFm: () => Promise<void>;
  loadMoreFm: () => Promise<void>;
  trashCurrentFm: () => Promise<void>;
  loadLyricsForTrack: (track: Track) => Promise<void>;
  prefetchLyricsForTrack: (track: Track) => Promise<void>;
  setKaraokeEnabled: (enabled: boolean) => void;
  toggleKaraoke: () => void;
  setKaraokeVocalLevel: (level: number) => void;
  setKaraokeStatus: (patch: {
    phase?: KaraokePhase;
    progress?: number;
    message?: string;
    provider?: string | null;
  }) => void;
  persistNow: () => void;
  schedulePersist: () => void;
}

let persistDebounceTimer: number | null = null;

// Persist the monotonic trackNonce counter on globalThis seeded from wall time
// so Vite HMR reloads of `usePlayerStore` never reset nonces back to 1 and
// collide with an already-running Rust WASAPI trackNonce.
const GLOBAL_NONCE_KEY = "__encoreMonotonicTrackNonce";
const globalNonceHost = globalThis as Record<string, unknown>;
let monotonicTrackNonce =
  typeof globalNonceHost[GLOBAL_NONCE_KEY] === "number" &&
  Number.isFinite(globalNonceHost[GLOBAL_NONCE_KEY])
    ? (globalNonceHost[GLOBAL_NONCE_KEY] as number)
    : Math.floor(Date.now() / 1000) * 1000;
globalNonceHost[GLOBAL_NONCE_KEY] = monotonicTrackNonce;

function syncMonotonicTrackNonce(next: number) {
  if (next > monotonicTrackNonce) {
    monotonicTrackNonce = next;
    globalNonceHost[GLOBAL_NONCE_KEY] = monotonicTrackNonce;
  }
}

function allocateTrackNonce(): number {
  monotonicTrackNonce += 1;
  globalNonceHost[GLOBAL_NONCE_KEY] = monotonicTrackNonce;
  return monotonicTrackNonce;
}

const LYRICS_CACHE_LIMIT = 24;
const ORIGINAL_COVER_CACHE_LIMIT = 500;
const FM_QUEUE_MAX_LENGTH = 200;
const FM_KEEP_PLAYED_PREFIX = 40;
const lyricsCache = new Map<string, LyricLine[]>();
const inFlightLyricPrefetch = new Set<string>();
const originalNcmAlbumCovers = new Map<number, string>();
let activeLyricsUid = "";

function rememberOriginalNcmAlbumCover(albumId: number, url: string) {
  if (originalNcmAlbumCovers.has(albumId)) {
    originalNcmAlbumCovers.delete(albumId);
  }
  originalNcmAlbumCovers.set(albumId, url);
  while (originalNcmAlbumCovers.size > ORIGINAL_COVER_CACHE_LIMIT) {
    const oldest = originalNcmAlbumCovers.keys().next().value;
    if (oldest === undefined) break;
    originalNcmAlbumCovers.delete(oldest);
  }
}

function isNcmTrack(track: Track): boolean {
  return (track.source ?? "ncm") === "ncm";
}

export function getOriginalNcmAlbumCover(albumId: number): string | undefined {
  return originalNcmAlbumCovers.get(albumId);
}

function applyCoverOverrideToTrackList(
  tracks: Track[],
  albumId: number,
  coverUrl: string | null,
): { tracks: Track[]; changed: boolean } {
  let changed = false;
  const next = tracks.map((track) => {
    if (!isNcmTrack(track) || track.album.id !== albumId) return track;
    const currentUrl = track.album.picUrl ?? "";
    if (coverUrl) {
      if (
        !originalNcmAlbumCovers.has(albumId) &&
        currentUrl &&
        currentUrl !== coverUrl
      ) {
        rememberOriginalNcmAlbumCover(albumId, currentUrl);
      }
      if (currentUrl === coverUrl) return track;
      changed = true;
      return { ...track, album: { ...track.album, picUrl: coverUrl } };
    }
    const original = originalNcmAlbumCovers.get(albumId);
    if (!original || currentUrl === original) return track;
    changed = true;
    return { ...track, album: { ...track.album, picUrl: original } };
  });
  return changed ? { tracks: next, changed: true } : { tracks, changed: false };
}

function restoreOriginalOnTrackList(
  tracks: Track[],
  albumId: number,
  originalUrl: string,
): { tracks: Track[]; changed: boolean } {
  let changed = false;
  const next = tracks.map((track) => {
    if (!isNcmTrack(track) || track.album.id !== albumId) return track;
    if (track.album.picUrl === originalUrl) return track;
    changed = true;
    return { ...track, album: { ...track.album, picUrl: originalUrl } };
  });
  return changed ? { tracks: next, changed: true } : { tracks, changed: false };
}

function rememberCachedLyrics(trackUid: string, lines: LyricLine[]) {
  if (lyricsCache.has(trackUid)) {
    lyricsCache.delete(trackUid);
  }
  lyricsCache.set(trackUid, lines);
  while (lyricsCache.size > LYRICS_CACHE_LIMIT) {
    const oldestKey = lyricsCache.keys().next().value;
    if (oldestKey === undefined) break;
    lyricsCache.delete(oldestKey);
  }
}

interface NextSlotMemo {
  key: string;
  resolved: ResolvedNextTrack;
}

let lastNextSlotMemo: NextSlotMemo | null = null;
const recentNextByNonce = new Map<number, ResolvedNextTrack>();
const nonceSourceOverrides = new Map<number, PlaySourceContext | null>();

function rememberPlaySourceOverride(
  nonce: number,
  source: PlaySourceContext | null,
) {
  nonceSourceOverrides.set(nonce, source);
  if (nonceSourceOverrides.size > 16) {
    const oldestKey = nonceSourceOverrides.keys().next().value;
    if (oldestKey !== undefined) nonceSourceOverrides.delete(oldestKey);
  }
}

export function peekPlaySourceOverride(
  nonce: number,
): PlaySourceContext | null | undefined {
  return nonceSourceOverrides.get(nonce);
}

function rememberNextSlot(resolved: ResolvedNextTrack) {
  recentNextByNonce.set(resolved.spec.trackNonce, resolved);
  while (recentNextByNonce.size > 8) {
    const oldest = recentNextByNonce.keys().next().value;
    if (oldest === undefined) break;
    recentNextByNonce.delete(oldest);
  }
}

/**
 * Purely resolves the upcoming track spec for Rust `audio_set_next`, binding a
 * stable monotonic `nextTrackNonce` to `(trackNonce, nextIndex, trackId, playMode, fmMode, audioLevel)`
 * so repeated evaluations are idempotent while any queue/mode/quality change immediately
 * allocates a fresh nonce and invalidates the old preload.
 */
export function resolveNextTrackSpec(
  state: Pick<
    PlayerState,
    "queue" | "currentIndex" | "trackNonce" | "playMode" | "fmMode"
  >,
  audioLevel: AudioLevel,
): ResolvedNextTrack | null {
  const { queue, currentIndex, trackNonce, playMode, fmMode } = state;
  if (queue.length === 0 || currentIndex < 0 || currentIndex >= queue.length) {
    return null;
  }

  let nextIndex: number;
  let isLoopOne = false;
  if (playMode === "loop-one" && !fmMode) {
    nextIndex = currentIndex;
    isLoopOne = true;
  } else if (fmMode) {
    nextIndex = currentIndex + 1;
    if (nextIndex >= queue.length) return null;
  } else {
    nextIndex = (currentIndex + 1) % queue.length;
  }

  const track = queue[nextIndex];
  if (!track) return null;

  const source = getTrackSource(track);
  if (source === "am") return null;
  const key = `${trackNonce}:${nextIndex}:${source}:${track.sourceId ?? track.id}:${playMode}:${fmMode ? 1 : 0}:${audioLevel}`;
  if (lastNextSlotMemo && lastNextSlotMemo.key === key) {
    return lastNextSlotMemo.resolved;
  }

  const nextNonce = allocateTrackNonce();
  const resolved: ResolvedNextTrack = {
    spec: {
      trackId: track.id,
      trackNonce: nextNonce,
      isLocal: isLocalTrack(track),
      audioLevel,
      durationMs: Math.max(0, Math.round(track.durationMs || 0)),
      source,
      sourceId: track.sourceId ?? null,
      mediaMid: track.mediaMid ?? null,
    },
    track,
    nextIndex,
    isLoopOne,
  };
  lastNextSlotMemo = { key, resolved };
  rememberNextSlot(resolved);
  return resolved;
}

export function peekNextTrackForNonce(
  toTrackNonce: number,
): ResolvedNextTrack | null {
  return recentNextByNonce.get(toTrackNonce) ?? null;
}

function shuffleWithCurrentFirst(
  tracks: Track[],
  currentIndex: number,
): Track[] {
  if (tracks.length < 2) return [...tracks];
  const current = tracks[currentIndex];
  const rest = tracks.filter((_, i) => i !== currentIndex);
  for (let i = rest.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [rest[i], rest[j]] = [rest[j], rest[i]];
  }
  return [current, ...rest];
}

function indexOfTrack(tracks: Track[], track: Track | null): number {
  if (!track) return 0;
  const byRef = tracks.indexOf(track);
  if (byRef >= 0) return byRef;
  const found = tracks.findIndex((t) => t.id === track.id);
  return found >= 0 ? found : 0;
}

function trackOriginsEqual(
  a: TrackOrigin | null | undefined,
  b: TrackOrigin | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  switch (a.kind) {
    case "playlist":
      return (
        b.kind === "playlist" &&
        a.id === b.id &&
        (a.source ?? "ncm") === (b.source ?? "ncm") &&
        (a.mid ?? "") === (b.mid ?? "")
      );
    case "album":
      return (
        b.kind === "album" &&
        a.id === b.id &&
        (a.source ?? "ncm") === (b.source ?? "ncm") &&
        (a.mid ?? "") === (b.mid ?? "")
      );
    case "local-album":
      return b.kind === "local-album" && a.key === b.key;
    case "artist":
      return (
        b.kind === "artist" &&
        a.id === b.id &&
        (a.source ?? "ncm") === (b.source ?? "ncm") &&
        (a.mid ?? "") === (b.mid ?? "") &&
        (a.artistQuery ?? "") === (b.artistQuery ?? "")
      );
    case "search":
      return (
        b.kind === "search" &&
        a.keyword === b.keyword &&
        (a.searchSource ?? "ncm") === (b.searchSource ?? "ncm") &&
        (a.searchTab ?? "all") === (b.searchTab ?? "all")
      );
    default:
      return true;
  }
}

const HISTORY_LIMIT = 15;

/**
 * Pure chronological log of what has played, newest first, capped at 15.
 * Duplicates are intentional: the same song can show up several times, so the
 * log is self-sufficient and never has to borrow entries from the live queue.
 */
function pushHistory(history: Track[], track: Track | null): Track[] {
  if (!track) return history;
  return [track, ...history].slice(0, HISTORY_LIMIT);
}

/**
 * Insert a copy of `track` right after `after`. No de-duplication on purpose:
 * "下一首播放" is allowed to stack the same song several times.
 */
function insertAfterTrack(
  list: Track[],
  track: Track,
  after: Track | null,
): Track[] {
  const next = [...list];
  const pos = after ? next.findIndex((t) => t.id === after.id) : -1;
  next.splice(pos >= 0 ? pos + 1 : next.length, 0, track);
  return next;
}

/**
 * Drop the contiguous block of user-queued tracks that sits right after
 * `startIndex`. Returns the list untouched when there is nothing to remove.
 */
function stripInsertedRun(
  list: Track[],
  startIndex: number,
  insertedNextIds: readonly number[],
): Track[] {
  const runLength = manualNextBlockLength(
    list,
    startIndex,
    insertedNextIds,
  );
  if (runLength === 0) return list;
  return [
    ...list.slice(0, startIndex + 1),
    ...list.slice(startIndex + 1 + runLength),
  ];
}

function playModeChange(state: PlayerState, next: PlayMode): Partial<PlayerState> {
  const prev = state.playMode;
  if (next === prev) return {};
  const base: Partial<PlayerState> = { playMode: next };
  if (next === "shuffle" && !state.fmMode && state.queue.length > 1) {
    // Only the part that has not played yet is shuffled. Tracks before the
    // current one stay parked in front of it (they are the history), so
    // enabling shuffle can never resurrect an already-heard song as up next,
    // and "previous track" still walks back through them.
    const head = state.queue.slice(0, state.currentIndex);
    const remainder = state.queue.slice(state.currentIndex);
    base.orderedQueue = [...state.queue];
    base.queue = [...head, ...shuffleWithCurrentFirst(remainder, 0)];
    base.currentIndex = Math.max(0, head.length);
    base.queueOrderNonce = state.queueOrderNonce + 1;
  } else if (prev === "shuffle" && next !== "shuffle" && state.orderedQueue) {
    base.queue = state.orderedQueue;
    base.currentIndex = indexOfTrack(
      state.orderedQueue,
      state.queue[state.currentIndex],
    );
    base.orderedQueue = null;
    base.queueOrderNonce = state.queueOrderNonce + 1;
  }
  return base;
}

function commitPlayModeChange(then: PlayMode) {
  const state = usePlayerStore.getState();
  if (then === state.playMode) return;
  usePlayerStore.setState(playModeChange(state, then));
  state.persistNow();
}

/**
 * Set while a confirmed action re-runs itself, so the guard below does not ask
 * a second time on the way back in.
 */
let manualListGuardBypass = false;

/**
 * Single implementation of the "clear the manual 下一首播放 list?" question.
 *
 * Every user-initiated action that would drop or override the manual block
 * routes through here, so the prompt looks and behaves the same everywhere and
 * there is only one place to reason about. Returns `true` when the action was
 * deferred to the prompt — the caller must then bail out and run nothing.
 * Returns `false` when there is nothing to ask: the caller simply carries on
 * with its own body (the guard never runs the action itself, so each play runs
 * exactly once).
 */
export function guardManualNextList(action: () => void): boolean {
  const state = usePlayerStore.getState();
  // Nothing to ask: say "go ahead" and let the caller run its own body. The
  // guard must never invoke `action` here — the actions are re-entrant (they
  // call themselves through `get()`), so running it and then letting the caller
  // continue would recurse into itself forever.
  if (manualListGuardBypass || state.insertedNextIds.length === 0) {
    return false;
  }
  useUiStore.getState().requestConfirm({
    title: t("playback.clearManualTitle"),
    confirmLabel: t("common.confirm"),
    cancelLabel: t("common.cancel"),
    onConfirm: () => {
      usePlayerStore.getState().clearInsertedNext();
      manualListGuardBypass = true;
      try {
        action();
      } finally {
        manualListGuardBypass = false;
      }
    },
  });
  return true;
}

/**
 * Only turning shuffle *on* rewrites the queue (it shuffles everything from the
 * current track onward), which would silently swallow the songs pushed in with
 * "下一首播放". Every other transition is harmless:
 *
 * - into/out of 单曲循环 only repeats the current track — the queue, including
 *   the manual block, is left exactly as it is, so nothing to ask about;
 * - shuffle → order restores the natural order the user came from (it is a
 *   "closing", not an "activating"), so it goes through silently as well.
 */
function requestPlayModeChange(then: PlayMode) {
  const state = usePlayerStore.getState();
  if (then === state.playMode) return;
  if (then !== "shuffle") {
    commitPlayModeChange(then);
    return;
  }
  if (guardManualNextList(() => commitPlayModeChange(then))) return;
  commitPlayModeChange(then);
}

export const usePlayerStore = create<PlayerState>((set, get) => ({
  proxyPort: null,
  queue: [],
  orderedQueue: null,
  trackNonce: 0,
  history: [],
  insertedNextIds: [],
  currentIndex: 0,
  isPlaying: false,
  isBuffering: false,
  currentTime: 0,
  duration: 0,
  volume: 0.85,
  muted: false,
  playMode: "order",
  queueOrderNonce: 0,
  lastNavDirection: 1,
  fmMode: false,
  fmLoading: false,
  seekNonce: 0,
  pendingSeekTime: null,
  lyrics: [],
  lyricsTrackId: null,
  lyricsLoading: false,
  sourcePlaylistId: null,
  playSource: null,
  hydrated: false,
  karaokeEnabled: false,
  karaokeVocalLevel: 0.2,
  karaokePhase: "idle",
  karaokeProgress: 0,
  karaokeMessage: "",
  karaokeProvider: null,

  initPlayer: async () => {
    if (!isTauriRuntime()) {
      set({ hydrated: true });
      return;
    }
    try {
      const [port, token, persisted] = await Promise.all([
        api.getProxyPort(),
        api.getProxyToken(),
        api.getPlaybackState(),
      ]);
      const validIndex =
        persisted.queue.length > 0
          ? Math.min(persisted.currentIndex, persisted.queue.length - 1)
          : 0;
      const track = persisted.queue[validIndex];
      const restoredSource: PlaySourceContext | null = persisted.fmMode
        ? { type: "userfm", id: 0 }
        : persisted.sourceType === "list" ||
            persisted.sourceType === "album" ||
            persisted.sourceType === "artist" ||
            persisted.sourceType === "dailySongRecommend" ||
            persisted.sourceType === "userfm"
          ? {
              type: persisted.sourceType as PlaySourceType,
              id: typeof persisted.sourceId === "number" ? persisted.sourceId : 0,
            }
          : null;
      const legacyOrigin = playSourceToTrackOrigin(
        restoredSource,
        persisted.fmMode,
      );
      const hydrateTrackOrigin = (item: Track): Track => {
        if (isValidTrackOrigin(item.origin)) return item;
        if (legacyOrigin) return withTrackOrigin(item, legacyOrigin);
        if (isLocalTrack(item)) return withTrackOrigin(item, { kind: "local" });
        return item;
      };
      const hydratedQueue = persisted.queue.map(hydrateTrackOrigin);
      const hydratedOrderedQueue =
        persisted.playMode === "shuffle" && persisted.orderedQueue?.length
          ? persisted.orderedQueue.map(hydrateTrackOrigin)
          : null;
      setLocalMediaProxyConfig(port, token);
      set({
        proxyPort: port,
        queue: hydratedQueue,
        orderedQueue: hydratedOrderedQueue,
        history: persisted.history?.slice(0, HISTORY_LIMIT) ?? [],
        currentIndex: validIndex,
        trackNonce: track ? allocateTrackNonce() : 0,
        currentTime: persisted.currentTime || 0,
        pendingSeekTime: persisted.currentTime > 0 ? persisted.currentTime : null,
        duration: track ? track.durationMs / 1000 : 0,
        volume: persisted.volume ?? 0.85,
        playMode: (persisted.playMode as PlayMode) || "order",
        fmMode: persisted.fmMode || false,
        playSource: restoredSource,
        sourcePlaylistId:
          restoredSource?.type === "list" && restoredSource.id > 0
            ? restoredSource.id
            : null,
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

  applyAlbumCoverOverride: (albumId, coverUrl) => {
    if (!Number.isFinite(albumId) || albumId <= 0) return;
    const normalizedCoverUrl =
      coverUrl && coverUrl.trim() ? coverUrl : null;
    const state = get();
    const queueResult = applyCoverOverrideToTrackList(
      state.queue,
      albumId,
      normalizedCoverUrl,
    );
    const orderedResult = state.orderedQueue
      ? applyCoverOverrideToTrackList(
          state.orderedQueue,
          albumId,
          normalizedCoverUrl,
        )
      : { tracks: null as Track[] | null, changed: false };
    const historyResult = applyCoverOverrideToTrackList(
      state.history,
      albumId,
      normalizedCoverUrl,
    );
    if (
      !queueResult.changed &&
      !orderedResult.changed &&
      !historyResult.changed
    ) {
      return;
    }
    set({
      ...(queueResult.changed ? { queue: queueResult.tracks } : {}),
      ...(orderedResult.changed
        ? { orderedQueue: orderedResult.tracks }
        : {}),
      ...(historyResult.changed ? { history: historyResult.tracks } : {}),
    });
  },

  restoreAlbumCoverFromServer: (albumId, originalUrl) => {
    if (
      !Number.isFinite(albumId) ||
      albumId <= 0 ||
      !originalUrl.trim()
    ) {
      return;
    }
    originalNcmAlbumCovers.set(albumId, originalUrl);
    const state = get();
    const queueResult = restoreOriginalOnTrackList(
      state.queue,
      albumId,
      originalUrl,
    );
    const orderedResult = state.orderedQueue
      ? restoreOriginalOnTrackList(state.orderedQueue, albumId, originalUrl)
      : { tracks: null as Track[] | null, changed: false };
    const historyResult = restoreOriginalOnTrackList(
      state.history,
      albumId,
      originalUrl,
    );
    if (
      !queueResult.changed &&
      !orderedResult.changed &&
      !historyResult.changed
    ) {
      return;
    }
    set({
      ...(queueResult.changed ? { queue: queueResult.tracks } : {}),
      ...(orderedResult.changed
        ? { orderedQueue: orderedResult.tracks }
        : {}),
      ...(historyResult.changed ? { history: historyResult.tracks } : {}),
    });
  },

  playTrackList: (
    tracks,
    startIndex = 0,
    fmMode = false,
    sourcePlaylistId = null,
    playSource = null,
    trackOrigin = null,
  ) => {
    if (tracks.length === 0) return;
    // Starting another list replaces the queue outright, so the manual block
    // goes with it — ask first (FM batches are automated, they skip the ask).
    if (
      !fmMode &&
      guardManualNextList(() =>
        get().playTrackList(
          tracks,
          startIndex,
          fmMode,
          sourcePlaylistId,
          playSource,
          trackOrigin,
        ),
      )
    ) {
      return;
    }
    const clamped = Math.max(0, Math.min(startIndex, tracks.length - 1));
    const prevTrack = get().currentTrack();
    const resolvedSource: PlaySourceContext | null = fmMode
      ? { type: "userfm", id: 0 }
      : playSource
        ? playSource
        : sourcePlaylistId && sourcePlaylistId > 0
          ? { type: "list", id: sourcePlaylistId }
          : null;
    const resolvedOrigin: TrackOrigin | null =
      trackOrigin ??
      (fmMode
        ? { kind: "fm" }
        : resolvedSource?.type === "dailySongRecommend"
          ? { kind: "daily" }
          : resolvedSource?.type === "album" && resolvedSource.id > 0
            ? { kind: "album", id: resolvedSource.id, source: "ncm" }
            : resolvedSource?.type === "artist" && resolvedSource.id > 0
              ? { kind: "artist", id: resolvedSource.id, source: "ncm" }
              : resolvedSource?.type === "list" && resolvedSource.id > 0
                ? { kind: "playlist", id: resolvedSource.id, source: "ncm" }
                : null);
    const taggedTracks = resolvedOrigin
      ? withTracksOrigin(tracks, resolvedOrigin)
      : tracks;
    const shouldShuffle =
      get().playMode === "shuffle" && !fmMode && taggedTracks.length > 1;
    const orderedQueue = shouldShuffle ? [...taggedTracks] : null;
    const queue = shouldShuffle
      ? shuffleWithCurrentFirst(taggedTracks, clamped)
      : taggedTracks;
    const currentIdx = shouldShuffle ? 0 : clamped;
    const track = queue[currentIdx];
    const resolvedPlaylistId =
      resolvedSource?.type === "list" && resolvedSource.id > 0
        ? resolvedSource.id
        : null;
    set({
      queue,
      orderedQueue,
      // A fresh list starts with an empty manual queue.
      insertedNextIds: [],
      history: pushHistory(get().history, prevTrack),
      currentIndex: currentIdx,
      trackNonce: allocateTrackNonce(),
      isPlaying: true,
      currentTime: 0,
      duration: track.durationMs / 1000,
      fmMode,
      sourcePlaylistId: resolvedPlaylistId,
      playSource: resolvedSource,
      pendingSeekTime: null,
    });
    void get().loadLyricsForTrack(track);
    get().persistNow();
  },

  playShuffled: (
    tracks,
    sourcePlaylistId = null,
    playSource = null,
    trackOrigin = null,
  ) => {
    if (tracks.length === 0) return;
    const startIdx = Math.floor(Math.random() * tracks.length);
    set({ playMode: "shuffle" });
    get().playTrackList(
      tracks,
      startIdx,
      false,
      sourcePlaylistId,
      playSource,
      trackOrigin,
    );
  },

  playNextInQueue: (track, trackOrigin = null) => {
    const item = trackOrigin ? withTrackOrigin(track, trackOrigin) : track;
    const { queue, orderedQueue, currentIndex, insertedNextIds } = get();
    if (queue.length === 0) {
      get().playTrackList([item], 0, false);
      return;
    }

    const current = queue[currentIndex] ?? null;
    const insertAt = Math.min(currentIndex + 1, queue.length);
    const manualEnd =
      insertAt + manualNextBlockLength(queue, currentIndex, insertedNextIds);

    // Where does this song already sit ahead of the playhead?
    // If a copy already sits inside the manual-next block with a *different*
    // source origin, keep it untouched so both entries retain their own origin.
    let existingAt = -1;
    for (let i = insertAt; i < queue.length; i += 1) {
      if (queue[i].id !== item.id) continue;
      if (
        i > insertAt &&
        i < manualEnd &&
        !trackOriginsEqual(queue[i].origin, item.origin)
      ) {
        continue;
      }
      existingAt = i;
      break;
    }

    // Asking for the song that is *already* queued next means "play it again",
    // so a second copy is stacked (duplicates stay possible on purpose).
    // A copy sitting further down the list is moved up instead of duplicated:
    // one click must never make the same song play twice.
    const stacking = existingAt === insertAt;
    const replacedEntry =
      existingAt >= 0 && !stacking ? queue[existingAt] : null;
    const nextQueue = [...queue];
    if (existingAt >= 0 && !stacking) nextQueue.splice(existingAt, 1);
    nextQueue.splice(insertAt, 0, item);

    let nextOrdered: Track[] | null = null;
    if (orderedQueue) {
      nextOrdered = [...orderedQueue];
      if (replacedEntry) {
        const byRef = nextOrdered.indexOf(replacedEntry);
        const at =
          byRef >= 0
            ? byRef
            : nextOrdered.findIndex((t) => t.id === item.id);
        if (at >= 0) nextOrdered.splice(at, 1);
      }
      nextOrdered = insertAfterTrack(nextOrdered, item, current);
    }

    set({
      queue: nextQueue,
      insertedNextIds: [...insertedNextIds, item.id],
      orderedQueue: nextOrdered,
    });
    useUiStore.getState().showToast(t("playback.addedNext", { name: item.name }));
    get().persistNow();
  },

  /**
   * Append a track to the *end* of the manual "下一首播放" block, so a few picks
   * can be lined up as a short hand-made set list without leaving the page.
   * Only offered while such a block already exists; if it somehow does not, the
   * track just becomes the next song (bootstrapping the block).
   */
  appendToInsertedNext: (track, trackOrigin = null) => {
    const item = trackOrigin ? withTrackOrigin(track, trackOrigin) : track;
    const { queue, orderedQueue, currentIndex, insertedNextIds } = get();
    if (queue.length === 0 || insertedNextIds.length === 0) {
      get().playNextInQueue(item);
      return;
    }

    // Walk past the contiguous manual block that sits right behind the current
    // track — the same run the queue UI outlines with a divider.
    const end =
      currentIndex +
      1 +
      manualNextBlockLength(queue, currentIndex, insertedNextIds);
    const insertAt = Math.min(end, queue.length);

    // Same rule as "下一首播放": a copy that sits further down the playlist is
    // moved to the end of the block instead of being duplicated; asking for the
    // song that already ends the block stacks another play on purpose.
    let existingAt = -1;
    for (let i = insertAt; i < queue.length; i += 1) {
      if (queue[i].id === item.id) {
        existingAt = i;
        break;
      }
    }
    const stacking = existingAt === insertAt;
    const replacedEntry =
      existingAt >= 0 && !stacking ? queue[existingAt] : null;

    const nextQueue = [...queue];
    if (existingAt >= 0 && !stacking) nextQueue.splice(existingAt, 1);
    nextQueue.splice(insertAt, 0, item);

    let nextOrdered: Track[] | null = null;
    if (orderedQueue) {
      nextOrdered = [...orderedQueue];
      if (replacedEntry) {
        const byRef = nextOrdered.indexOf(replacedEntry);
        const at =
          byRef >= 0
            ? byRef
            : nextOrdered.findIndex((t) => t.id === item.id);
        if (at >= 0) nextOrdered.splice(at, 1);
      }
      // Anchor on the song that currently ends the block so the restored order
      // keeps the same shape once shuffle is turned off again.
      const anchor = queue[end - 1] ?? null;
      let at = -1;
      if (anchor) {
        const anchorByRef = nextOrdered.lastIndexOf(anchor);
        if (anchorByRef >= 0) {
          at = anchorByRef;
        } else {
          for (let i = nextOrdered.length - 1; i >= 0; i -= 1) {
            if (nextOrdered[i].id === anchor.id) {
              at = i;
              break;
            }
          }
        }
      }
      nextOrdered.splice(at >= 0 ? at + 1 : nextOrdered.length, 0, item);
    }

    set({
      queue: nextQueue,
      orderedQueue: nextOrdered,
      insertedNextIds: [...insertedNextIds, item.id],
    });
    useUiStore.getState().showToast(t("playback.addedLast", { name: item.name }));
    get().persistNow();
  },

  playTracksNextInQueue: (tracks, label, trackOrigin = null) => {
    if (tracks.length === 0) return;
    const items = trackOrigin ? withTracksOrigin(tracks, trackOrigin) : tracks;
    const { queue, orderedQueue, currentIndex, insertedNextIds } = get();
    if (queue.length === 0) {
      get().playTrackList(items, 0, false);
      return;
    }
    const insertAt = Math.min(currentIndex + 1, queue.length);
    const nextQueue = [...queue];
    nextQueue.splice(insertAt, 0, ...items);

    let nextOrdered: Track[] | null = null;
    if (orderedQueue) {
      const current = queue[currentIndex] ?? null;
      nextOrdered = [...orderedQueue];
      const byRef = current ? nextOrdered.indexOf(current) : -1;
      const anchorIdx =
        byRef >= 0
          ? byRef
          : current
            ? nextOrdered.findIndex((item) => item.id === current.id)
            : -1;
      nextOrdered.splice(anchorIdx >= 0 ? anchorIdx + 1 : 0, 0, ...items);
    }

    set({
      queue: nextQueue,
      orderedQueue: nextOrdered,
      insertedNextIds: [...items.map((item) => item.id), ...insertedNextIds],
    });
    useUiStore
      .getState()
      .showToast(
        t("playback.addedNext", { name: label || items[0].album.name || items[0].name }),
      );
    get().persistNow();
  },

  appendTracksToQueue: (tracks, label, trackOrigin = null) => {
    if (tracks.length === 0) return;
    const items = trackOrigin ? withTracksOrigin(tracks, trackOrigin) : tracks;
    const { queue, orderedQueue } = get();
    if (queue.length === 0) {
      get().playTrackList(items, 0, false);
      return;
    }
    const nextQueue = [...queue, ...items];
    const nextOrdered = orderedQueue ? [...orderedQueue, ...items] : null;
    set({
      queue: nextQueue,
      orderedQueue: nextOrdered,
    });
    useUiStore
      .getState()
      .showToast(
        t("playback.addedLast", { name: label || items[0].album.name || items[0].name }),
      );
    get().persistNow();
  },

  /** Remove the manual "下一首播放" block, leaving the playlist untouched. */
  clearInsertedNext: () => {
    const { queue, orderedQueue, currentIndex, insertedNextIds } = get();
    if (insertedNextIds.length === 0) return;
    const nextQueue = stripInsertedRun(
      queue,
      currentIndex,
      insertedNextIds,
    );
    const orderedStart = orderedQueue
      ? orderedQueue.findIndex((t) => t.id === queue[currentIndex]?.id)
      : -1;
    const nextOrdered =
      orderedQueue && orderedStart >= 0
        ? stripInsertedRun(
            orderedQueue,
            orderedStart,
            insertedNextIds,
          )
        : orderedQueue;

    set({ queue: nextQueue, orderedQueue: nextOrdered, insertedNextIds: [] });
    get().persistNow();
  },

  playTrackAfterCurrent: (track, trackOrigin = null) => {
    const item = trackOrigin ? withTrackOrigin(track, trackOrigin) : track;
    const { queue, orderedQueue, currentIndex } = get();
    if (queue.length === 0) {
      get().playTrackList([item], 0, false);
      return;
    }

    const current = queue[currentIndex];
    // Preserve any other copy of the same song that has a different origin so
    // playing a track from Search never overwrites an existing entry's source.
    const nextQueue = queue.filter(
      (entry) =>
        entry.id !== item.id ||
        !trackOriginsEqual(entry.origin, item.origin),
    );
    const currentByRef = current ? nextQueue.indexOf(current) : -1;
    const currentPos =
      currentByRef >= 0
        ? currentByRef
        : current
          ? nextQueue.findIndex((entry) => entry.id === current.id)
          : -1;
    const nextIndex = currentPos >= 0 ? currentPos + 1 : nextQueue.length;
    nextQueue.splice(nextIndex, 0, item);

    set({
      queue: nextQueue,
      orderedQueue: orderedQueue
        ? insertAfterTrack(orderedQueue, item, current)
        : null,
      currentIndex: nextIndex,
      trackNonce: allocateTrackNonce(),
      isPlaying: true,
      currentTime: 0,
      duration: item.durationMs / 1000,
      pendingSeekTime: null,
    });
    void get().loadLyricsForTrack(item);
    get().persistNow();
  },

  removeFromQueue: (index) => {
    const { queue, orderedQueue, currentIndex } = get();
    if (index < 0 || index >= queue.length) return;
    const removed = queue[index];
    const nextQueue = [...queue];
    nextQueue.splice(index, 1);
    // Remove exactly one matching entry from the order snapshot: the queue may
    // hold the same song several times, and only one copy is going away.
    let nextOrdered: Track[] | null = null;
    if (orderedQueue) {
      nextOrdered = [...orderedQueue];
      const byRef = nextOrdered.indexOf(removed);
      const at =
        byRef >= 0
          ? byRef
          : nextOrdered.findIndex((t) => t.id === removed.id);
      if (at >= 0) nextOrdered.splice(at, 1);
    }

    if (nextQueue.length === 0) {
      set({
        queue: [],
        orderedQueue: null,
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
        orderedQueue: nextOrdered,
        currentIndex: nextIdx,
        trackNonce: allocateTrackNonce(),
        currentTime: 0,
        duration: nextTrack.durationMs / 1000,
      });
      void get().loadLyricsForTrack(nextTrack);
      get().persistNow();
      return;
    }
    set({ queue: nextQueue, orderedQueue: nextOrdered, currentIndex: nextIdx });
    get().persistNow();
  },

  reorderQueue: (fromIndex, toIndex) => {
    const {
      queue,
      orderedQueue,
      currentIndex,
      insertedNextIds,
      queueOrderNonce,
    } = get();
    if (
      fromIndex <= currentIndex ||
      toIndex <= currentIndex ||
      fromIndex >= queue.length ||
      toIndex >= queue.length ||
      fromIndex === toIndex
    ) {
      return;
    }

    // The "下一首播放" block is a positional run right after the current
    // track. Keep that boundary stable while dragging across it, then rebuild
    // the marks from the rows that occupy the run in the new order.
    const manualBlockCount = manualNextBlockLength(
      queue,
      currentIndex,
      insertedNextIds,
    );

    const nextQueue = [...queue];
    const [moved] = nextQueue.splice(fromIndex, 1);
    if (!moved) return;
    nextQueue.splice(toIndex, 0, moved);

    const nextInsertedNextIds =
      manualBlockCount > 0
        ? nextQueue
            .slice(
              currentIndex + 1,
              currentIndex + 1 + manualBlockCount,
            )
            .map((track) => track.id)
        : insertedNextIds;

    // A manual drag becomes the new baseline too. Otherwise turning shuffle
    // off would discard this arrangement and restore marks for a different
    // order than the one the user just chose.
    set({
      queue: nextQueue,
      orderedQueue: orderedQueue ? [...nextQueue] : null,
      insertedNextIds: nextInsertedNextIds,
      queueOrderNonce: queueOrderNonce + 1,
    });
    get().persistNow();
  },

  clearQueue: () => {
    set({
      queue: [],
      orderedQueue: null,
      insertedNextIds: [],
      currentIndex: 0,
      isPlaying: false,
      currentTime: 0,
      duration: 0,
      fmMode: false,
      sourcePlaylistId: null,
      playSource: null,
      lyrics: [],
      lyricsTrackId: null,
      // The history block is rendered from this log, so a "clear" that left it
      // behind looked like the clear had only half worked: the panel kept a
      // column of tracks with nothing playing. Both views read the same list,
      // so emptying it here is what makes the button mean what it says.
      history: [],
    });
    get().persistNow();
  },

  selectQueueIndex: (index) => {
    const { queue, currentIndex } = get();
    if (index < 0 || index >= queue.length) return;
    const track = queue[index];
    const prevTrack = queue[currentIndex] ?? null;
    set({
      history: pushHistory(get().history, prevTrack),
      currentIndex: index,
      trackNonce: allocateTrackNonce(),
      isPlaying: true,
      currentTime: 0,
      duration: track.durationMs / 1000,
      pendingSeekTime: null,
    });
    void get().loadLyricsForTrack(track);
    get().persistNow();
  },

  /**
   * Play `track` in the current slot, leaving the rest of the queue exactly as
   * it is.
   *
   * The recent-play block is a pure log, so a pick from it only does two things:
   * the interrupted song is appended to the log, and the current slot's song is
   * replaced by the picked one. The picked song is NOT moved out of its old
   * queue position — the previous implementation spliced it out and overwrote
   * the current slot, which deleted one queue entry per click and shifted every
   * index in between, so a few history picks quietly ate the playlist.
   */
  playTrackNow: (track) => {
    const { queue, currentIndex, orderedQueue, sourcePlaylistId } = get();
    if (queue.length === 0) {
      get().playTrackList([track], 0, false, sourcePlaylistId);
      return;
    }

    const prevTrack = queue[currentIndex] ?? null;
    if (prevTrack && prevTrack.id === track.id) return;

    // A history pick is an explicit "play something else", so it asks about the
    // manual block exactly like starting another list does.
    if (guardManualNextList(() => get().playTrackNow(track))) return;

    // Replace in place: same length, same order, nothing else moves.
    const nextQueue = [...queue];
    nextQueue[currentIndex] = track;

    // Keep the ordered snapshot in the same shape so turning shuffle off later
    // still restores an order containing what is actually playing. It is a
    // snapshot of the same slot, so the entry is swapped rather than moved.
    let nextOrdered: Track[] | null = null;
    if (orderedQueue) {
      nextOrdered = [...orderedQueue];
      const at = prevTrack
        ? nextOrdered.findIndex((item) => item.id === prevTrack.id)
        : -1;
      if (at >= 0) nextOrdered[at] = track;
    }

    const nextNonce = allocateTrackNonce();
    // Replacing the current slot from history should not inherit the surrounding playlist context.
    rememberPlaySourceOverride(
      nextNonce,
      track.album?.id && track.album.id > 0
        ? { type: "album", id: track.album.id }
        : null,
    );

    set({
      queue: nextQueue,
      orderedQueue: nextOrdered,
      currentIndex,
      trackNonce: nextNonce,
      history: pushHistory(get().history, prevTrack),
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
    requestPlayModeChange(next);
  },

  toggleShuffle: () => {
    requestPlayModeChange(get().playMode === "shuffle" ? "order" : "shuffle");
  },

  toggleLoopOne: () => {
    const next: PlayMode = get().playMode === "loop-one" ? "order" : "loop-one";
    requestPlayModeChange(next);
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
        set({ lastNavDirection: 1 });
        get().selectQueueIndex(nextIdx);
      }
      return;
    }

    // The queue itself is shuffled while in shuffle mode, so playback follows
    // the same order shown in the up-next list instead of rolling a new random
    // index on every skip.
    const nextIdx = (currentIndex + 1) % queue.length;
    set({ lastNavDirection: 1 });
    get().selectQueueIndex(nextIdx);
  },

  commitEngineTransition: (toTrackNonce, durationSec) => {
    const state = get();
    if (toTrackNonce <= 0 || state.trackNonce === toTrackNonce) {
      return false;
    }
    if (toTrackNonce > monotonicTrackNonce) {
      syncMonotonicTrackNonce(toTrackNonce);
    }

    const { queue, currentIndex, playMode, fmMode } = state;
    if (queue.length === 0) return false;

    const planned = recentNextByNonce.get(toTrackNonce) ?? null;
    const validDuration =
      durationSec !== undefined && Number.isFinite(durationSec) && durationSec > 0
        ? durationSec
        : null;

    if ((planned ? planned.isLoopOne : playMode === "loop-one" && !fmMode)) {
      const current = queue[currentIndex];
      if (!current) return false;
      set({
        trackNonce: toTrackNonce,
        isPlaying: true,
        isBuffering: false,
        currentTime: 0,
        duration: validDuration ?? current.durationMs / 1000,
        pendingSeekTime: null,
      });
      get().persistNow();
      return true;
    }

    let nextIdx: number;
    if (
      planned &&
      planned.nextIndex >= 0 &&
      planned.nextIndex < queue.length &&
      queue[planned.nextIndex]?.id === planned.track.id
    ) {
      nextIdx = planned.nextIndex;
    } else if (fmMode) {
      nextIdx = currentIndex + 1;
      if (nextIdx >= queue.length) return false;
    } else {
      nextIdx = (currentIndex + 1) % queue.length;
    }

    const prevTrack = queue[currentIndex] ?? null;
    const nextTrack = queue[nextIdx];
    if (!nextTrack) return false;

    const nextTrackUid = getTrackUid(nextTrack);
    const cachedLyrics = lyricsCache.get(nextTrackUid);
    if (cachedLyrics) {
      activeLyricsUid = nextTrackUid;
    }
    set({
      history: pushHistory(state.history, prevTrack),
      currentIndex: nextIdx,
      trackNonce: toTrackNonce,
      lastNavDirection: 1,
      isPlaying: true,
      isBuffering: false,
      currentTime: 0,
      duration: validDuration ?? nextTrack.durationMs / 1000,
      pendingSeekTime: null,
      ...(cachedLyrics
        ? {
            lyrics: cachedLyrics,
            lyricsTrackId: nextTrack.id,
            lyricsLoading: false,
          }
        : {}),
    });

    if (!cachedLyrics) {
      void get().loadLyricsForTrack(nextTrack);
    }
    if (fmMode && nextIdx >= queue.length - 2) {
      void get().loadMoreFm();
    }
    get().persistNow();
    return true;
  },

  prevTrack: () => {
    const { queue, currentIndex, currentTime } = get();
    if (queue.length === 0) return;
    if (currentTime > 3.5) {
      get().seekTo(0);
      return;
    }
    const prevIdx = (currentIndex - 1 + queue.length) % queue.length;
    set({ lastNavDirection: -1 });
    get().selectQueueIndex(prevIdx);
  },

  startPersonalFm: async () => {
    if (!isTauriRuntime()) return;
    set({ fmLoading: true });
    try {
      const batch = await api.ncmPersonalFm();
      if (batch.length === 0) {
        useUiStore.getState().showToast(t("fm.noTracks"));
        set({ fmLoading: false });
        return;
      }
      set({ fmLoading: false });
      get().playTrackList(batch, 0, true);
    } catch (err) {
      set({ fmLoading: false });
      useUiStore.getState().showToast(t("fm.startFailed", { error: String(err) }));
    }
  },

  loadMoreFm: async () => {
    if (!isTauriRuntime() || get().fmLoading) return;
    set({ fmLoading: true });
    try {
      const batch = await api.ncmPersonalFm();
      const existingIds = new Set(get().queue.map((t) => t.id));
      const fresh = withTracksOrigin(
        batch.filter((t) => !existingIds.has(t.id)),
        { kind: "fm" },
      );
      if (fresh.length > 0) {
        set((s) => {
          const combined = [...s.queue, ...fresh];
          if (
            combined.length > FM_QUEUE_MAX_LENGTH &&
            s.currentIndex > FM_KEEP_PLAYED_PREFIX
          ) {
            const drop = Math.min(
              s.currentIndex - FM_KEEP_PLAYED_PREFIX,
              combined.length - FM_QUEUE_MAX_LENGTH,
            );
            return {
              queue: combined.slice(drop),
              currentIndex: s.currentIndex - drop,
            };
          }
          return { queue: combined };
        });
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
      useUiStore.getState().showToast(t("fm.trashedToast"));
    } catch {
      // Proceed to next anyway
    }
    await get().nextTrack(false);
  },

  loadLyricsForTrack: async (track) => {
    if (!isTauriRuntime()) return;
    const trackId = track.id;
    const trackUid = getTrackUid(track);
    if (activeLyricsUid === trackUid && get().lyrics.length > 0) return;
    const cached = lyricsCache.get(trackUid);
    if (cached) {
      activeLyricsUid = trackUid;
      set({ lyrics: cached, lyricsTrackId: trackId, lyricsLoading: false });
      return;
    }
    activeLyricsUid = trackUid;
    set({ lyricsLoading: true, lyricsTrackId: trackId, lyrics: [] });
    try {
      const data = isLocalTrack(track)
        ? await api.localLyric(trackId)
        : isQqTrack(track)
          ? await api.qqLyric(trackId, track.sourceId ?? "")
          : isAmTrack(track)
            ? await api.amLyrics(track.catalogId || track.sourceId || String(trackId))
            : await api.ncmLyric(trackId);
      const parsed = parseLyrics(data);
      rememberCachedLyrics(trackUid, parsed);
      if (activeLyricsUid !== trackUid) return;
      set({
        lyrics: parsed,
        lyricsLoading: false,
      });
    } catch {
      if (activeLyricsUid === trackUid) {
        set({ lyrics: [], lyricsLoading: false });
      }
    }
  },

  prefetchLyricsForTrack: async (track) => {
    if (!isTauriRuntime()) return;
    const trackId = track.id;
    const trackUid = getTrackUid(track);
    if (lyricsCache.has(trackUid) || inFlightLyricPrefetch.has(trackUid)) return;
    inFlightLyricPrefetch.add(trackUid);
    try {
      const data = isLocalTrack(track)
        ? await api.localLyric(trackId)
        : isQqTrack(track)
          ? await api.qqLyric(trackId, track.sourceId ?? "")
          : isAmTrack(track)
            ? await api.amLyrics(track.catalogId || track.sourceId || String(trackId))
            : await api.ncmLyric(trackId);
      rememberCachedLyrics(trackUid, parseLyrics(data));
    } catch {
      // Best-effort prefetch; active load handles fallback cleanly
    } finally {
      inFlightLyricPrefetch.delete(trackUid);
    }
  },

  persistNow: () => {
    if (persistDebounceTimer !== null) {
      window.clearTimeout(persistDebounceTimer);
      persistDebounceTimer = null;
    }
    if (!isTauriRuntime() || !get().hydrated) return;
    const {
      queue,
      orderedQueue,
      history,
      currentIndex,
      currentTime,
      volume,
      playMode,
      fmMode,
      playSource,
    } = get();
    const PERSIST_QUEUE_LIMIT = 300;
    const clampedIdx =
      queue.length > 0
        ? Math.max(0, Math.min(currentIndex, queue.length - 1))
        : 0;
    let queueStart = 0;
    if (queue.length > PERSIST_QUEUE_LIMIT) {
      queueStart = Math.max(
        0,
        Math.min(
          clampedIdx - Math.floor(PERSIST_QUEUE_LIMIT / 2),
          queue.length - PERSIST_QUEUE_LIMIT,
        ),
      );
    }
    const persistedQueue = queue.slice(
      queueStart,
      queueStart + PERSIST_QUEUE_LIMIT,
    );
    const persistedIndex = Math.max(0, clampedIdx - queueStart);

    let persistedOrderedQueue: Track[] | undefined;
    if (orderedQueue && orderedQueue.length > 0) {
      if (orderedQueue.length <= PERSIST_QUEUE_LIMIT) {
        persistedOrderedQueue = orderedQueue;
      } else {
        const curTrack = queue[clampedIdx];
        const ordIdx = curTrack
          ? orderedQueue.findIndex((t) => t.id === curTrack.id)
          : 0;
        const center = ordIdx >= 0 ? ordIdx : 0;
        const ordStart = Math.max(
          0,
          Math.min(
            center - Math.floor(PERSIST_QUEUE_LIMIT / 2),
            orderedQueue.length - PERSIST_QUEUE_LIMIT,
          ),
        );
        persistedOrderedQueue = orderedQueue.slice(
          ordStart,
          ordStart + PERSIST_QUEUE_LIMIT,
        );
      }
    }

    void api
      .savePlaybackState({
        queue: persistedQueue,
        orderedQueue: persistedOrderedQueue,
        history: history.slice(0, HISTORY_LIMIT),
        currentIndex: persistedIndex,
        currentTime,
        volume,
        playMode,
        fmMode,
        sourceType: playSource?.type ?? null,
        sourceId: playSource?.id ?? null,
      })
      .catch(() => {});
  },

  setKaraokeEnabled: (enabled) => {
    set((state) => ({
      karaokeEnabled: enabled,
      karaokePhase: enabled ? state.karaokePhase : "idle",
      karaokeProgress: enabled ? state.karaokeProgress : 0,
      karaokeMessage: enabled ? state.karaokeMessage : "",
    }));
  },

  toggleKaraoke: () => {
    const next = !get().karaokeEnabled;
    get().setKaraokeEnabled(next);
  },

  setKaraokeVocalLevel: (level) => {
    const clamped = Math.max(0, Math.min(1, level));
    set({ karaokeVocalLevel: clamped });
  },

  setKaraokeStatus: (patch) => {
    set((state) => ({
      karaokePhase: patch.phase ?? state.karaokePhase,
      karaokeProgress: patch.progress ?? state.karaokeProgress,
      karaokeMessage: patch.message ?? state.karaokeMessage,
      karaokeProvider:
        patch.provider !== undefined ? patch.provider : state.karaokeProvider,
    }));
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

// A "下一首播放" mark only describes songs that are still ahead of the
// playhead. Once the queue moves past one (or it leaves the queue) the mark is
// dropped, so a later loop-around can never draw a stray divider. Doing this in
// one place keeps every queue mutation (next/prev/select/shuffle/remove) honest
// without sprinkling bookkeeping through all of them.
usePlayerStore.subscribe((state, prev) => {
  const { insertedNextIds, queue, currentIndex } = state;
  if (insertedNextIds.length === 0) return;
  if (
    prev.queue === queue &&
    prev.currentIndex === currentIndex &&
    prev.insertedNextIds === insertedNextIds
  ) {
    return;
  }
  const available = new Map<number, number>();
  for (let i = currentIndex + 1; i < queue.length; i += 1) {
    const id = queue[i].id;
    available.set(id, (available.get(id) ?? 0) + 1);
  }
  const kept: number[] = [];
  for (const id of insertedNextIds) {
    const count = available.get(id) ?? 0;
    if (count === 0) continue;
    kept.push(id);
    if (count === 1) available.delete(id);
    else available.set(id, count - 1);
  }
  if (kept.length !== insertedNextIds.length) {
    usePlayerStore.setState({ insertedNextIds: kept });
  }
});
