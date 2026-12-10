import { useEffect, useState } from "react";
import { Loader2, Play, Shuffle } from "lucide-react";
import { resizeCover } from "../../lib/format";
import { api, isTauriRuntime } from "../../lib/tauri";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type { ArtistDetail } from "../../types/music";
import { TrackList } from "../TrackList";

interface ArtistViewProps {
  artistId: number;
}

export function ArtistView({ artistId }: ArtistViewProps) {
  const [detail, setDetail] = useState<ArtistDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setRoute = useUiStore((s) => s.setRoute);

  useEffect(() => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    void api
      .ncmArtistDetail(artistId)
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
  }, [artistId]);

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span>正在加载艺人主页…</span>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="py-20 text-center text-[14px] text-[var(--text-secondary)]">
        {error || "未能加载艺人信息"}
      </div>
    );
  }

  const avatar = resizeCover(detail.picUrl, 500);

  return (
    <div className="pb-12 space-y-8">
      {/* Artist Header */}
      <div className="relative overflow-hidden px-8 pt-8 pb-7">
        {avatar && (
          <div
            className="absolute inset-0 opacity-20 blur-3xl scale-110 pointer-events-none"
            style={{
              backgroundImage: `url(${avatar})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }}
          />
        )}

        <div className="relative z-10 max-w-[1320px] mx-auto flex flex-col sm:flex-row sm:items-end gap-7">
          <img
            src={avatar}
            alt={detail.name}
            className="w-[196px] h-[196px] rounded-full object-cover shrink-0 bg-[var(--bg-card)] shadow-[0_18px_40px_-12px_rgba(0,0,0,0.38)]"
          />

          <div className="min-w-0 flex-1 space-y-2.5">
            <h1 className="text-[34px] font-bold tracking-[-0.03em] leading-tight">
              {detail.name}
            </h1>

            <div
              className="flex flex-wrap items-center gap-4 text-[13.5px] tabular-nums"
              style={{ color: "var(--text-secondary)" }}
            >
              {detail.musicSize > 0 && <span>{detail.musicSize} 首歌曲</span>}
              {detail.albumSize > 0 && <span>{detail.albumSize} 张专辑</span>}
            </div>

            {detail.briefDesc && (
              <p
                className="text-[13.5px] leading-relaxed line-clamp-2 max-w-[700px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {detail.briefDesc}
              </p>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                disabled={detail.hotSongs.length === 0}
                onClick={() => playTrackList(detail.hotSongs, 0, false)}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-[14px] font-semibold text-white hover:opacity-95 transition-opacity duration-150 disabled:opacity-40"
                style={{ backgroundColor: "var(--accent)" }}
              >
                <Play className="w-4 h-4" fill="currentColor" />
                <span>播放热门歌曲</span>
              </button>
              <button
                type="button"
                disabled={detail.hotSongs.length === 0}
                onClick={() => playShuffled(detail.hotSongs)}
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

      {/* Top Songs */}
      <section className="px-6 max-w-[1320px] mx-auto space-y-3">
        <h2 className="px-2 text-[19px] font-bold tracking-[-0.02em]">
          热门歌曲
        </h2>
        <TrackList tracks={detail.hotSongs} />
      </section>

      {/* Albums Grid */}
      {detail.albums.length > 0 && (
        <section className="px-8 max-w-[1320px] mx-auto space-y-4">
          <h2 className="text-[19px] font-bold tracking-[-0.02em]">专辑</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-5">
            {detail.albums.map((al) => {
              const year =
                al.publishTime > 0
                  ? new Date(al.publishTime).getFullYear()
                  : null;
              return (
                <button
                  key={al.id}
                  type="button"
                  onClick={() => setRoute({ kind: "album", id: al.id })}
                  className="group text-left focus:outline-none"
                >
                  <div className="relative aspect-square rounded-xl overflow-hidden bg-[var(--bg-card)] shadow-[0_6px_20px_-8px_rgba(0,0,0,0.26)] mb-2.5">
                    <img
                      src={resizeCover(al.picUrl, 400)}
                      alt={al.name}
                      loading="lazy"
                      className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                    />
                  </div>
                  <div className="text-[13.5px] font-medium leading-snug line-clamp-2">
                    {al.name}
                  </div>
                  <div
                    className="text-[12px] mt-0.5 tabular-nums flex items-center gap-2"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {year && <span>{year}</span>}
                    {al.size > 0 && <span>{al.size} 首</span>}
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
