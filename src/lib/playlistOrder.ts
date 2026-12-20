import type { PlaylistSortMode } from "../types/music";

function playlistTimestamp(time: unknown): number {
  return typeof time === "number" && Number.isFinite(time) ? time : 0;
}

/** 歌单创建时间；缺失或非法时间戳按 0 处理。 */
export const playlistCreateTime = (p: { createTime?: number }) =>
  playlistTimestamp(p.createTime);

/** 歌单更新时间（含曲目变更时间）；缺失或非法时间戳按 0 处理。 */
export const playlistUpdateTime = (p: { updateTime?: number }) =>
  playlistTimestamp(p.updateTime);

/**
 * 统一歌单排序：
 * - netease：原样保留网易云接口返回的顺序。
 * - create-time：新创建的歌单在前；时间相同或缺失时保持原顺序（数组下标兜底），
 *   保证结果稳定且不因每次刷新出现无意义的抖动。
 * - update-time：最近更新的歌单在前，缺失/相同时间戳同样保持原序。
 * 包含「我喜欢的音乐」的列表在按时间排序时仍将它固定在最前。
 */
export function sortPlaylists<
  T extends {
    specialType?: number;
    createTime?: number;
    updateTime?: number;
  },
>(list: readonly T[], mode: PlaylistSortMode): T[] {
  if (mode === "netease") return [...list];

  const playlistTime =
    mode === "update-time" ? playlistUpdateTime : playlistCreateTime;
  const pinned = list.filter((playlist) => playlist.specialType === 5);
  const sorted = list
    .map((playlist, index) => ({ playlist, index }))
    .filter(({ playlist }) => playlist.specialType !== 5)
    .sort(
      (a, b) =>
        playlistTime(b.playlist) - playlistTime(a.playlist) ||
        a.index - b.index,
    )
    .map(({ playlist }) => playlist);
  return [...pinned, ...sorted];
}
