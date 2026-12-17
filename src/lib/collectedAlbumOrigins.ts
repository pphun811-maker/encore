import { api } from "./tauri";
import type { CollectedAlbumOrigin, PlaylistSummary } from "../types/music";

export const EMPTY_COLLECTED_ORIGINS: CollectedAlbumOrigin[] = [];

const COLLECTED_CACHE_STORAGE_KEY = "encore:collectedAlbumOriginsCache:v2";
const LEGACY_COLLECTED_CACHE_STORAGE_KEY = "encore:collectedAlbumOriginsCache";
/** 专辑出处算法或来源过滤变化时递增，让旧缓存自然失效。 */
const ORIGINS_CACHE_VERSION = "3";

/**
 * 「最近听过 / 最近播放」这类 listening history 不是用户维护的歌单，
 * 全专辑模式只统计歌单里现有的曲目，需要把它排除在外。
 */
export function isHistoryPlaylist(playlist: Pick<PlaylistSummary, "name">): boolean {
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

export interface CollectedAlbumsCacheEntry {
  signature: string;
  collectedCount: number;
  albums: CollectedAlbumOrigin[];
}

const collectedAlbumsCache = new Map<string, CollectedAlbumsCacheEntry>();
const inflight = new Map<string, Promise<CollectedAlbumOrigin[]>>();

function readPersistedCollectedCache(): Record<string, CollectedAlbumsCacheEntry> {
  try {
    // Drop the legacy cache before loading so stale entries are never reused.
    window.localStorage.removeItem(LEGACY_COLLECTED_CACHE_STORAGE_KEY);
    const raw = window.localStorage.getItem(COLLECTED_CACHE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, CollectedAlbumsCacheEntry> = {};
    for (const [key, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      const entry = value as Partial<CollectedAlbumsCacheEntry> | null;
      if (
        entry &&
        typeof entry.signature === "string" &&
        typeof entry.collectedCount === "number" &&
        Array.isArray(entry.albums)
      ) {
        out[key] = {
          signature: entry.signature,
          collectedCount: entry.collectedCount,
          albums: entry.albums as CollectedAlbumOrigin[],
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function getCachedCollectedAlbums(
  userId: number,
): CollectedAlbumsCacheEntry | null {
  const key = String(userId);
  const cached = collectedAlbumsCache.get(key);
  if (cached) return cached;
  const persisted = readPersistedCollectedCache()[key];
  if (persisted) {
    collectedAlbumsCache.set(key, persisted);
    return persisted;
  }
  return null;
}

function setCachedCollectedAlbums(
  userId: number,
  entry: CollectedAlbumsCacheEntry,
): void {
  const key = String(userId);
  collectedAlbumsCache.set(key, entry);
  try {
    const all = readPersistedCollectedCache();
    all[key] = entry;
    window.localStorage.setItem(
      COLLECTED_CACHE_STORAGE_KEY,
      JSON.stringify(all),
    );
  } catch {
    // 存储不可用或超限时仅保留内存缓存
  }
}

export function clearCachedCollectedAlbums(): void {
  collectedAlbumsCache.clear();
  try {
    window.localStorage.removeItem(COLLECTED_CACHE_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function playlistOriginsSignature(playlists: PlaylistSummary[]): string {
  return (
    `${ORIGINS_CACHE_VERSION}|` +
    filterOriginPlaylists(playlists)
      .map((p) => `${p.id}:${p.trackCount}:${p.updateTime}`)
      .join(",")
  );
}

/**
 * Fetch deduplicated album origins from all playlist tracks for the given
 * signature, reusing any concurrent in-flight request. Results are cached per
 * account (memory + localStorage) so switching modes does not refetch.
 */
export function fetchCollectedAlbumOrigins(
  userId: number,
  signature: string,
  playlistIds: number[],
  collectedCount: number,
): Promise<CollectedAlbumOrigin[]> {
  const key = `${userId}|${signature}|${collectedCount}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const request = api
    .ncmCollectedAlbumOrigins(playlistIds)
    .then((albums) => {
      setCachedCollectedAlbums(userId, { signature, collectedCount, albums });
      return albums;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, request);
  return request;
}
