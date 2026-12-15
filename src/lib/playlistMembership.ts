import { api, isTauriRuntime } from "./tauri";
import type { PlaylistSummary } from "../types/music";

/**
 * Session cache of "which songs are in which playlist", warmed in the background
 * right after login / playlist refresh.
 *
 * Why: `/weapi/v6/playlist/detail` has ~1.5–2s round-trip; querying it when the
 * Add-to-playlist dialog opens always feels slow. Prefetching once and keeping
 * the cache updated on local add/remove makes the dialog show "已添加" instantly.
 * Entries older than `STALE_MS` are revalidated lazily in the background.
 */
const STALE_MS = 30_000;

const membership = new Map<number, Set<number>>();
const syncedAt = new Map<number, number>();
const inflight = new Map<number, Promise<boolean>>();
const fetchSeq = new Map<number, number>();
const listeners = new Set<() => void>();
let ownerId: number | null = null;
let revision = 0;

function emit() {
  revision += 1;
  for (const listener of listeners) listener();
}

export function subscribePlaylistMembership(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getPlaylistMembershipRevision() {
  return revision;
}

export function getPlaylistMembership(
  playlistId: number,
): ReadonlySet<number> | undefined {
  return membership.get(playlistId);
}

/** 切换账号/退出登录时清空；同一账号重复调用不清理。 */
export function setPlaylistMembershipOwner(id: number | null) {
  if (ownerId === id) return;
  ownerId = id;
  membership.clear();
  syncedAt.clear();
  inflight.clear();
  fetchSeq.clear();
  emit();
}

function startFetch(playlistId: number, force = false): Promise<boolean> {
  const existing = inflight.get(playlistId);
  if (existing && !force) return existing;
  if (!isTauriRuntime() || ownerId === null) return Promise.resolve(false);
  const owner = ownerId;
  const seq = (fetchSeq.get(playlistId) ?? 0) + 1;
  fetchSeq.set(playlistId, seq);
  let request: Promise<boolean>;
  request = api
    .ncmPlaylistTrackIds(playlistId)
    .then((ids) => {
      if (owner !== ownerId || fetchSeq.get(playlistId) !== seq) return false;
      membership.set(playlistId, new Set(ids));
      syncedAt.set(playlistId, Date.now());
      emit();
      return true;
    })
    .catch(() => false)
    .finally(() => {
      if (inflight.get(playlistId) === request) {
        inflight.delete(playlistId);
      }
      emit();
    });
  inflight.set(playlistId, request);
  emit();
  return request;
}

/** 没有缓存时发起请求；已有缓存直接返回。 */
export function ensurePlaylistMembership(playlistId: number) {
  if (membership.has(playlistId)) return Promise.resolve(true);
  return startFetch(playlistId);
}

/**
 * 打开弹窗时调用：有缓存立即返回（界面瞬间出状态），超过 STALE_MS 的条目
 * 在后台静默刷新；没有缓存则立即开始拉取，完成后通过订阅自动更新界面。
 */
export function refreshPlaylistMembership(playlistId: number) {
  if (!membership.has(playlistId)) return startFetch(playlistId);
  if (Date.now() - (syncedAt.get(playlistId) ?? 0) >= STALE_MS) {
    void startFetch(playlistId);
  }
  return Promise.resolve(true);
}

/**
 * 刚往歌单里加完歌后调用：绕过 inflight 缓存强制重新拉取，确认服务端已经
 * 收录该歌曲。返回的 Promise 完成后，成员集合与 syncedAt 已更新。
 */
export function revalidatePlaylistMembership(playlistId: number) {
  return startFetch(playlistId, true);
}

export function noteTrackAddedToPlaylist(playlistId: number, trackId: number) {
  const set = membership.get(playlistId);
  if (!set || set.has(trackId)) return;
  set.add(trackId);
  syncedAt.set(playlistId, Date.now());
  emit();
}

export function noteTrackRemovedFromPlaylist(
  playlistId: number,
  trackId: number,
) {
  const set = membership.get(playlistId);
  if (!set || !set.has(trackId)) return;
  set.delete(trackId);
  syncedAt.set(playlistId, Date.now());
  emit();
}

/**
 * 账号歌单列表变化时调用：切换账号自动清空，清理已删除歌单，空歌单直接记为
 * 空集合，其余未缓存的歌单并发预热。
 */
export function syncPlaylistMemberships(
  playlists: PlaylistSummary[],
  userId: number,
) {
  setPlaylistMembershipOwner(userId);
  const owned = playlists.filter(
    (p) => !p.subscribed && p.creatorId === userId && p.specialType !== 5,
  );
  const validIds = new Set(owned.map((p) => p.id));
  let changed = false;
  for (const id of [...membership.keys()]) {
    if (!validIds.has(id)) {
      membership.delete(id);
      syncedAt.delete(id);
      changed = true;
    }
  }
  for (const pl of owned) {
    if (pl.trackCount === 0) {
      if (!membership.has(pl.id)) {
        membership.set(pl.id, new Set());
        syncedAt.set(pl.id, Date.now());
        changed = true;
      }
      continue;
    }
    void ensurePlaylistMembership(pl.id);
  }
  if (changed) emit();
}
