import { api } from "./tauri";
import type {
  CollectedAlbumOrigin,
  PlaylistOriginRequest,
  PlaylistSummary,
} from "../types/music";

export const EMPTY_COLLECTED_ORIGINS: CollectedAlbumOrigin[] = [];

const CACHE_STORAGE_PREFIX = "encore:collectedAlbumOriginsCache:v3:";
const LEGACY_CACHE_KEYS = [
  "encore:collectedAlbumOriginsCache",
  "encore:collectedAlbumOriginsCache:v2",
] as const;
const ORIGINS_CACHE_VERSION = "1";

interface CachedPlaylistOrigins {
  fingerprint: string;
  albumIds: number[];
}

interface PersistentOriginsCache {
  version: 1;
  playlists: Record<string, CachedPlaylistOrigins>;
  albums: Record<string, CollectedAlbumOrigin>;
}

export interface PlaylistOriginsLookup {
  albums: CollectedAlbumOrigin[];
  dirty: PlaylistOriginRequest[];
  signature: string;
}

const accountCaches = new Map<number, PersistentOriginsCache>();
const inflight = new Map<string, Promise<CollectedAlbumOrigin[]>>();
// Chunked playlist loading can finish several batches in quick succession.
// Coalesce the (potentially large) localStorage JSON write into one trailing
// persist so each completed chunk does not block the main thread.
const PERSIST_DEBOUNCE_MS = 350;
const persistTimers = new Map<number, number>();

function cacheStorageKey(userId: number): string {
  return `${CACHE_STORAGE_PREFIX}${userId}`;
}

function emptyCache(): PersistentOriginsCache {
  return { version: 1, playlists: {}, albums: {} };
}

export function pruneLegacyCollectedAlbumOriginsCaches(): void {
  try {
    for (const key of LEGACY_CACHE_KEYS) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // 存储不可用时只保留内存缓存
  }
}

function readAccountCache(userId: number): PersistentOriginsCache {
  const existing = accountCaches.get(userId);
  if (existing) return existing;
  pruneLegacyCollectedAlbumOriginsCaches();
  let parsed: Partial<PersistentOriginsCache> | null = null;
  try {
    const raw = window.localStorage.getItem(cacheStorageKey(userId));
    parsed = raw ? (JSON.parse(raw) as Partial<PersistentOriginsCache>) : null;
  } catch {
    parsed = null;
  }
  const normalized = emptyCache();
  if (parsed?.version === 1 && parsed.playlists && parsed.albums) {
    for (const [playlistId, entry] of Object.entries(parsed.playlists)) {
      if (
        entry &&
        typeof entry.fingerprint === "string" &&
        Array.isArray(entry.albumIds)
      ) {
        normalized.playlists[playlistId] = {
          fingerprint: entry.fingerprint,
          albumIds: entry.albumIds.filter(
            (id): id is number => typeof id === "number" && Number.isFinite(id),
          ),
        };
      }
    }
    for (const [albumId, album] of Object.entries(parsed.albums)) {
      if (
        album &&
        typeof album.id === "number" &&
        typeof album.name === "string" &&
        typeof album.picUrl === "string" &&
        Array.isArray(album.artists)
      ) {
        normalized.albums[albumId] = album;
      }
    }
  }
  const valid = normalized;
  accountCaches.set(userId, valid);
  return valid;
}

function cancelPendingPersist(userId?: number): void {
  if (userId === undefined) {
    for (const timer of persistTimers.values()) window.clearTimeout(timer);
    persistTimers.clear();
    return;
  }
  const timer = persistTimers.get(userId);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    persistTimers.delete(userId);
  }
}

function writeAccountCache(
  userId: number,
  cache: PersistentOriginsCache,
): void {
  accountCaches.set(userId, cache);
  try {
    window.localStorage.setItem(cacheStorageKey(userId), JSON.stringify(cache));
  } catch {
    // 超限或存储被禁用时，本次会话仍可使用内存缓存
  }
}

function persistAccountCache(
  userId: number,
  cache: PersistentOriginsCache,
): void {
  cancelPendingPersist(userId);
  writeAccountCache(userId, cache);
}

function schedulePersistAccountCache(
  userId: number,
  cache: PersistentOriginsCache,
): void {
  accountCaches.set(userId, cache);
  const existing = persistTimers.get(userId);
  if (existing !== undefined) window.clearTimeout(existing);
  persistTimers.set(
    userId,
    window.setTimeout(() => {
      persistTimers.delete(userId);
      const latest = accountCaches.get(userId);
      if (latest) writeAccountCache(userId, latest);
    }, PERSIST_DEBOUNCE_MS),
  );
}

// Make sure a debounced write is not lost if the app closes mid-gesture.
if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    const pending = Array.from(persistTimers.keys());
    cancelPendingPersist();
    for (const userId of pending) {
      const cache = accountCaches.get(userId);
      if (cache) writeAccountCache(userId, cache);
    }
  });
}

/**
 * 「最近听过 / 最近播放」这类 listening history 不是用户维护的歌单，
 * 全专辑模式只统计歌单里现有的曲目，需要把它排除在外。
 */
export function isHistoryPlaylist(
  playlist: Pick<PlaylistSummary, "name">,
): boolean {
  const name = playlist.name.trim().toLowerCase();
  return (
    name.includes("最近听过") ||
    name.includes("最近播放") ||
    name.includes("最近常听") ||
    name.includes("recently played") ||
    name.includes("recent play")
  );
}

export function filterOriginPlaylists(
  playlists: PlaylistSummary[],
): PlaylistSummary[] {
  return playlists.filter((p) => !isHistoryPlaylist(p));
}

/**
 * 部分特殊歌单的 trackUpdateTime 每次请求都会变成当前时间；缓存必须使用
 * 稳定的 updateTime，否则每次 refreshPlaylists 都会让整份缓存失效。
 */
export function playlistOriginFingerprint(
  playlist: PlaylistSummary,
): string {
  const stable =
    typeof playlist.stableUpdateTime === "number" &&
    Number.isFinite(playlist.stableUpdateTime)
      ? playlist.stableUpdateTime
      : playlist.specialType === 100
        ? 0
        : playlist.updateTime;
  return `${ORIGINS_CACHE_VERSION}:${playlist.id}:${playlist.trackCount}:${stable}`;
}

export function playlistOriginsSignature(
  playlists: PlaylistSummary[],
): string {
  return filterOriginPlaylists(playlists)
    .map(playlistOriginFingerprint)
    .join(",");
}

function mergeContributions(
  playlists: PlaylistSummary[],
  cache: PersistentOriginsCache,
): CollectedAlbumOrigin[] {
  const seen = new Set<number>();
  const albums: CollectedAlbumOrigin[] = [];
  for (const playlist of playlists) {
    const entry = cache.playlists[String(playlist.id)];
    if (!entry) continue;
    for (const albumId of entry.albumIds) {
      if (seen.has(albumId)) continue;
      const album = cache.albums[String(albumId)];
      if (!album) continue;
      seen.add(albumId);
      albums.push(album);
    }
  }
  return albums;
}

/**
 * 读取当前账号下按歌单增量缓存的专辑出处。命中的歌单立即合并返回，
 * 只有缺失或指纹变化的歌单会进入 dirty。
 */
export function getCachedCollectedAlbums(
  userId: number,
  playlists: PlaylistSummary[],
): PlaylistOriginsLookup {
  const active = filterOriginPlaylists(playlists);
  const signature = active.map(playlistOriginFingerprint).join(",");
  if (active.length === 0) {
    return { albums: EMPTY_COLLECTED_ORIGINS, dirty: [], signature };
  }

  const cache = readAccountCache(userId);
  const activeIds = new Set(active.map((p) => String(p.id)));
  let pruned = false;
  for (const id of Object.keys(cache.playlists)) {
    if (!activeIds.has(id)) {
      delete cache.playlists[id];
      pruned = true;
    }
  }

  const referencedAlbums = new Set<string>();
  for (const entry of Object.values(cache.playlists)) {
    for (const albumId of entry.albumIds) referencedAlbums.add(String(albumId));
  }
  for (const id of Object.keys(cache.albums)) {
    if (!referencedAlbums.has(id)) {
      delete cache.albums[id];
      pruned = true;
    }
  }
  if (pruned) persistAccountCache(userId, cache);

  const dirty: PlaylistOriginRequest[] = [];
  for (const playlist of active) {
    const fingerprint = playlistOriginFingerprint(playlist);
    const entry = cache.playlists[String(playlist.id)];
    if (!entry || entry.fingerprint !== fingerprint) {
      dirty.push({ id: playlist.id, fingerprint });
    }
  }

  return {
    albums: mergeContributions(active, cache),
    dirty,
    signature,
  };
}

/**
 * 只请求 dirty 歌单；成功返回的歌单写入按歌单缓存，失败项不落盘，
 * 下次进入或手动刷新时自然重试。
 */
export function fetchCollectedAlbumOrigins(
  userId: number,
  playlists: PlaylistSummary[],
  dirty: PlaylistOriginRequest[],
  force = false,
): Promise<CollectedAlbumOrigin[]> {
  const key = `${userId}|${force ? "force" : "auto"}|${dirty
    .map((item) => `${item.id}:${item.fingerprint}`)
    .join(",")}`;
  const existing = inflight.get(key);
  if (existing) return existing;

  const request = api
    .ncmCollectedAlbumOrigins(dirty, force)
    .then((result) => {
      const cache = readAccountCache(userId);
      for (const contribution of result.items) {
        for (const album of contribution.albums) {
          cache.albums[String(album.id)] = album;
        }
        cache.playlists[String(contribution.id)] = {
          fingerprint: contribution.fingerprint,
          albumIds: contribution.albums.map((album) => album.id),
        };
      }
      schedulePersistAccountCache(userId, cache);
      return mergeContributions(filterOriginPlaylists(playlists), cache);
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, request);
  return request;
}

export function clearCachedCollectedAlbums(userId?: number): void {
  pruneLegacyCollectedAlbumOriginsCaches();
  cancelPendingPersist(userId);
  if (userId === undefined) {
    accountCaches.clear();
    try {
      const keys: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key?.startsWith(CACHE_STORAGE_PREFIX)) keys.push(key);
      }
      for (const key of keys) window.localStorage.removeItem(key);
    } catch {
      // Ignore
    }
    return;
  }
  accountCaches.delete(userId);
  try {
    window.localStorage.removeItem(cacheStorageKey(userId));
  } catch {
    // Ignore
  }
}
