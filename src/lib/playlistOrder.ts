/** 歌单最近活跃时间：优先 updateTime（含 trackUpdateTime），退回 createTime，缺失为 0。 */
export const playlistRecency = (p: {
  updateTime?: number;
  createTime?: number;
}) => p.updateTime || p.createTime || 0;

/**
 * 歌单按最近更新时间倒序，时间相同时按 id 倒序兜底。
 * 导航栏「创建的歌单」与「添加歌曲到歌单」弹窗共用同一套顺序。
 */
export function sortPlaylistsByRecency<
  T extends { id: number; updateTime?: number; createTime?: number },
>(list: T[]): T[] {
  return [...list].sort(
    (a, b) => playlistRecency(b) - playlistRecency(a) || b.id - a.id,
  );
}
