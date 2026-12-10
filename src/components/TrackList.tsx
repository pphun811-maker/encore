import { Heart, ListPlus, Play, Plus } from "lucide-react";
import { formatDuration, resizeCover } from "../lib/format";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { Track } from "../types/music";
import { ArtistLinks } from "./ArtistLinks";

interface TrackListProps {
  tracks: Track[];
  showReason?: boolean;
}

export function TrackList({ tracks, showReason = false }: TrackListProps) {
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);

  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const setRoute = useUiStore((s) => s.setRoute);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);

  const activeTrackId = queue[currentIndex]?.id ?? null;

  if (tracks.length === 0) {
    return (
      <div
        className="py-16 text-center text-[14px]"
        style={{ color: "var(--text-tertiary)" }}
      >
        暂无歌曲
      </div>
    );
  }

  return (
    <div className="w-full">
      {/* Header Row */}
      <div
        className="grid grid-cols-[42px_minmax(0,1.4fr)_minmax(0,0.8fr)_132px] gap-3 px-4 py-2 text-[12px] font-medium"
        style={{
          color: "var(--text-tertiary)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div className="text-center">#</div>
        <div>歌曲</div>
        <div className="truncate">专辑</div>
        <div className="text-right pr-2">时长</div>
      </div>

      {/* Rows */}
      <div className="divide-y divide-[var(--border-subtle)]/50">
        {tracks.map((track, idx) => {
          const isCurrent = track.id === activeTrackId;
          const liked = likedIds.has(track.id);

          return (
            <div
              key={`${track.id}-${idx}`}
              onDoubleClick={() => playTrackList(tracks, idx, false)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                openTrackMenu({
                  x: e.clientX,
                  y: e.clientY,
                  track,
                  tracks,
                  trackIndex: idx,
                });
              }}
              className={`group grid grid-cols-[42px_minmax(0,1.4fr)_minmax(0,0.8fr)_132px] gap-3 items-center px-4 h-[54px] rounded-lg transition-colors duration-150 ${
                isCurrent
                  ? "bg-[var(--bg-active)]"
                  : "hover:bg-[var(--bg-hover)]"
              }`}
            >
              {/* Index / Play button / Equalizer */}
              <div className="flex items-center justify-center">
                {isCurrent && isPlaying ? (
                  <div
                    className="flex items-end gap-[2px] h-3.5 group-hover:hidden"
                    aria-label="正在播放"
                  >
                    <span
                      className="w-[3px] h-full rounded-full am-eq-bar"
                      style={{
                        backgroundColor: "var(--accent)",
                        animationDelay: "0ms",
                      }}
                    />
                    <span
                      className="w-[3px] h-full rounded-full am-eq-bar"
                      style={{
                        backgroundColor: "var(--accent)",
                        animationDelay: "220ms",
                      }}
                    />
                    <span
                      className="w-[3px] h-full rounded-full am-eq-bar"
                      style={{
                        backgroundColor: "var(--accent)",
                        animationDelay: "420ms",
                      }}
                    />
                  </div>
                ) : (
                  <span
                    className="text-[12.5px] tabular-nums group-hover:hidden"
                    style={{
                      color: isCurrent
                        ? "var(--accent)"
                        : "var(--text-tertiary)",
                    }}
                  >
                    {idx + 1}
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => playTrackList(tracks, idx, false)}
                  aria-label={`播放 ${track.name}`}
                  className="hidden group-hover:flex items-center justify-center w-7 h-7 rounded-full"
                  style={{ color: "var(--accent)" }}
                >
                  <Play className="w-3.5 h-3.5 ml-0.5" fill="currentColor" />
                </button>
              </div>

              {/* Cover + Title + Artist */}
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src={resizeCover(track.album.picUrl, 100)}
                  alt=""
                  loading="lazy"
                  className="w-10 h-10 rounded-[6px] object-cover shrink-0 bg-[var(--bg-card)] shadow-[0_1px_3px_rgba(0,0,0,0.12)]"
                />
                <div className="min-w-0 flex-1">
                  <div
                    className="text-[14px] font-medium truncate"
                    style={{
                      color: isCurrent
                        ? "var(--accent)"
                        : "var(--text-primary)",
                    }}
                  >
                    {track.name}
                  </div>
                  <div
                    className="text-[12.5px] truncate flex items-center gap-2"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <ArtistLinks
                      artists={track.artists}
                      className="truncate"
                    />
                    {showReason && track.reason && (
                      <span
                        className="truncate text-[11.5px]"
                        style={{ color: "var(--text-tertiary)" }}
                      >
                        {track.reason}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Album (clickable to AlbumView) */}
              <div
                className="text-[13px] truncate"
                style={{ color: "var(--text-secondary)" }}
              >
                {track.album.id > 0 ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setRoute({ kind: "album", id: track.album.id });
                    }}
                    className="max-w-full truncate text-left hover:text-[var(--text-primary)] transition-colors duration-150 cursor-pointer"
                  >
                    {track.album.name}
                  </button>
                ) : (
                  <span>{track.album.name}</span>
                )}
              </div>

              {/* Actions + Duration */}
              <div className="flex items-center justify-end gap-1">
                <button
                  type="button"
                  onClick={() => void toggleLike(track.id)}
                  aria-label={liked ? "取消喜欢" : "喜欢"}
                  className={`p-1.5 rounded-md transition-opacity duration-150 hover:bg-[var(--bg-hover)] ${
                    liked
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-100"
                  }`}
                  style={{
                    color: liked ? "var(--accent)" : "var(--text-secondary)",
                  }}
                >
                  <Heart
                    className="w-3.5 h-3.5"
                    fill={liked ? "currentColor" : "none"}
                  />
                </button>
                <button
                  type="button"
                  onClick={() => playNextInQueue(track)}
                  aria-label="下一首播放"
                  title="下一首播放"
                  className="p-1.5 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-150 hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ListPlus className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setAddToPlaylistTrack(track)}
                  aria-label="收藏到歌单"
                  title="收藏到歌单"
                  className="p-1.5 rounded-md opacity-0 group-hover:opacity-100 transition-opacity duration-150 hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                <span
                  className="text-[12.5px] tabular-nums w-11 text-right pr-1"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {formatDuration(track.durationMs)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
