import { useEffect, useState } from "react";
import { Loader2, Play, Shuffle } from "lucide-react";
import { formatPlayCount, resizeCover } from "../../lib/format";
import { api, isTauriRuntime } from "../../lib/tauri";
import { usePlayerStore } from "../../store/usePlayerStore";
import type { PlaylistDetail } from "../../types/music";
import { TrackList } from "../TrackList";

interface PlaylistViewProps {
  playlistId: number;
}

export function PlaylistView({ playlistId }: PlaylistViewProps) {
  const [detail, setDetail] = useState<PlaylistDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);

  useEffect(() => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void api
      .ncmPlaylistDetail(playlistId)
      .then((res) => {
        if (!cancelled) {
          setDetail(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(String(err));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [playlistId]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span>正在加载歌单…</span>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="py-20 text-center text-[14px] text-[var(--text-secondary)]">
        {error || "未能加载歌单内容"}
      </div>
    );
  }

  const cover = resizeCover(detail.coverImgUrl, 500);

  return (
    <div className="pb-10">
      {/* Apple Music macOS Playlist Hero */}
      <div className="relative overflow-hidden px-8 pt-7 pb-7">
        {cover && (
          <div
            className="absolute inset-0 opacity-20 blur-3xl scale-110 pointer-events-none"
            style={{
              backgroundImage: `url(${cover})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
          />
        )}

        <div className="relative z-10 max-w-[1320px] mx-auto flex flex-col sm:flex-row sm:items-end gap-7">
          <img
            src={cover}
            alt={detail.name}
            className="w-[216px] h-[216px] rounded-[12px] object-cover shrink-0 bg-[var(--bg-card)] shadow-[0_18px_40px_-12px_rgba(0,0,0,0.38)]"
          />

          <div className="min-w-0 flex-1 space-y-2.5">
            <h1 className="text-[30px] font-bold tracking-[-0.025em] leading-tight line-clamp-2">
              {detail.name}
            </h1>

            <div
              className="flex flex-wrap items-center gap-3.5 text-[13.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              <span className="inline-flex items-center gap-2">
                {detail.creatorAvatar && (
                  <img
                    src={resizeCover(detail.creatorAvatar, 64)}
                    alt=""
                    className="w-5 h-5 rounded-full object-cover"
                  />
                )}
                <span className="font-medium text-[var(--text-primary)]">
                  {detail.creatorName}
                </span>
              </span>
              <span className="tabular-nums">{detail.trackCount} 首歌曲</span>
              {detail.playCount > 0 && (
                <span>{formatPlayCount(detail.playCount)} 次播放</span>
              )}
            </div>

            {detail.description && (
              <p
                className="text-[13.5px] leading-relaxed line-clamp-2 max-w-[680px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {detail.description}
              </p>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                disabled={detail.tracks.length === 0}
                onClick={() => playTrackList(detail.tracks, 0, false)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-[14px] font-semibold text-white hover:opacity-95 transition-opacity duration-150 disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)" }}
              >
                <Play className="w-4 h-4" fill="currentColor" />
                <span>播放</span>
              </button>
              <button
                type="button"
                disabled={detail.tracks.length === 0}
                onClick={() => playShuffled(detail.tracks)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-[14px] font-semibold hover:bg-[var(--bg-hover)] transition-colors duration-150 disabled:opacity-40"
                style={{
                  backgroundColor: "var(--bg-card)",
                  color: "var(--accent)",
                }}
              >
                <Shuffle className="w-4 h-4" />
                <span>随机播放</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div className="px-6 max-w-[1320px] mx-auto">
        <TrackList tracks={detail.tracks} />
      </div>
    </div>
  );
}
