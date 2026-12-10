import { useEffect, useState } from "react";
import { Loader2, Shuffle } from "lucide-react";
import { formatPlayCount, resizeCover } from "../../lib/format";
import { api, isTauriRuntime } from "../../lib/tauri";
import { usePlayerStore } from "../../store/usePlayerStore";
import type { PlaylistDetail } from "../../types/music";
import { AmPlayIcon } from "../AppleMusicIcons";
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
      <div className="h-[60vh] flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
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
  const ambientThumb = resizeCover(detail.coverImgUrl, 64);

  return (
    <div className="pb-6">
      {/* Apple Music Seamless Ambient Hero */}
      <div className="relative px-8 pt-3 pb-8">
        {ambientThumb && (
          <div
            aria-hidden="true"
            className="absolute -top-[58px] inset-x-0 h-[320px] pointer-events-none overflow-hidden"
            style={{
              contain: "strict",
              maskImage:
                "linear-gradient(to bottom, #000 0%, rgba(0,0,0,0.45) 55%, transparent 100%)",
              WebkitMaskImage:
                "linear-gradient(to bottom, #000 0%, rgba(0,0,0,0.45) 55%, transparent 100%)",
            }}
          >
            <div
              className="absolute -inset-8 bg-cover bg-center opacity-22"
              style={{
                backgroundImage: `url(${ambientThumb})`,
                filter: "blur(24px) saturate(175%)",
                transform: "translateZ(0) scale(1.1)",
              }}
            />
          </div>
        )}

        <div className="relative z-10 max-w-[1360px] mx-auto flex flex-col sm:flex-row sm:items-end gap-8">
          {/* Cover with Colored Ambient Shadow */}
          <div className="relative w-[228px] h-[228px] shrink-0">
            {ambientThumb && (
              <img
                src={ambientThumb}
                alt=""
                aria-hidden="true"
                className="absolute inset-0 w-full h-full object-cover rounded-[16px] translate-y-4 scale-[0.92] blur-xl opacity-48 pointer-events-none"
              />
            )}
            <img
              src={cover}
              alt={detail.name}
              className="relative z-10 w-full h-full rounded-[14px] object-cover bg-[var(--bg-card)] shadow-[0_14px_34px_-12px_rgba(0,0,0,0.42)]"
            />
          </div>

          <div className="min-w-0 flex-1 space-y-2.5 pb-1">
            <h1 className="text-[32px] font-bold tracking-[-0.03em] leading-tight line-clamp-2 select-text cursor-text">
              {detail.name}
            </h1>

            <div
              className="flex flex-wrap items-center gap-4 text-[13.5px]"
              style={{ color: "var(--text-secondary)" }}
            >
              <span className="inline-flex items-center gap-2">
                {detail.creatorAvatar && (
                  <img
                    src={resizeCover(detail.creatorAvatar, 64)}
                    alt=""
                    className="w-5 h-5 rounded-full object-cover ring-1 ring-black/10"
                  />
                )}
                <span
                  className="font-semibold select-text cursor-text"
                  style={{ color: "var(--accent)" }}
                >
                  {detail.creatorName}
                </span>
              </span>
              <span className="tabular-nums">{detail.trackCount} 首歌曲</span>
              {detail.playCount > 0 && (
                <span className="tabular-nums">
                  {formatPlayCount(detail.playCount)} 次播放
                </span>
              )}
            </div>

            {detail.description && (
              <p
                className="text-[13.5px] leading-relaxed line-clamp-2 max-w-[680px] select-text cursor-text"
                style={{ color: "var(--text-secondary)" }}
              >
                {detail.description}
              </p>
            )}

            <div className="flex items-center gap-3 pt-2.5">
              <button
                type="button"
                disabled={detail.tracks.length === 0}
                onClick={() => playTrackList(detail.tracks, 0, false)}
                className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-white disabled:opacity-40 cursor-pointer"
                style={{
                  background:
                    "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
                  boxShadow:
                    "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px rgba(250,35,59,0.5)",
                }}
              >
                <AmPlayIcon className="w-4 h-4" />
                <span>播放</span>
              </button>
              <button
                type="button"
                disabled={detail.tracks.length === 0}
                onClick={() => playShuffled(detail.tracks)}
                className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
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

      <div className="px-6 max-w-[1360px] mx-auto">
        <TrackList tracks={detail.tracks} />
      </div>
    </div>
  );
}
