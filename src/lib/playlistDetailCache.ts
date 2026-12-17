import type { PlaylistDetail } from "../types/music";

/**
 * 会话内歌单详情缓存：key 为歌单 ID，记录拉取详情时的服务端 updateTime。
 * 再次进入同一歌单时先展示缓存，再用最新歌单摘要的 updateTime 校验是否需要刷新。
 */
export interface CachedPlaylistDetail {
  detail: PlaylistDetail;
  updateTime: number;
}

const MAX_CACHED_PLAYLISTS = 24;
const cache = new Map<number, CachedPlaylistDetail>();

export function getCachedPlaylistDetail(
  playlistId: number,
): CachedPlaylistDetail | undefined {
  return cache.get(playlistId);
}

export function setCachedPlaylistDetail(
  playlistId: number,
  detail: PlaylistDetail,
  updateTime: number,
): void {
  if (cache.has(playlistId)) {
    cache.delete(playlistId);
  }
  cache.set(playlistId, { detail, updateTime });
  while (cache.size > MAX_CACHED_PLAYLISTS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function clearCachedPlaylistDetails(): void {
  cache.clear();
}
