import { useEffect, useState } from "react";
import { Loader2, Shuffle } from "lucide-react";
import { resizeCover } from "../../lib/format";
import { api, isTauriRuntime } from "../../lib/tauri";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type { ArtistDetail } from "../../types/music";
import { AmPlayIcon } from "../AppleMusicIcons";
import { TrackList } from "../TrackList";

interface ArtistViewProps {
  artistId: number;
}

type ArtistTab = "songs" | "albums" | "about";

export function ArtistView({ artistId }: ArtistViewProps) {
  const [detail, setDetail] = useState<ArtistDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState<ArtistTab>("songs");

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setRoute = useUiStore((s) => s.setRoute);

  useEffect(() => {
    setActiveTab("songs");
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
  const albumCount = detail.albumSize || detail.albums.length;

  return (
    <div className="pb-12">
      {/* Artist Header + Top Tab Bar */}
      <div className="relative overflow-hidden px-8 pt-7">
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

        <div className="relative z-10 max-w-[1320px] mx-auto">
          <div className="flex flex-col sm:flex-row sm:items-center gap-7 pb-7">
            <img
              src={avatar}
              alt={detail.name}
              className="w-[168px] h-[168px] rounded-full object-cover shrink-0 bg-[var(--bg-card)] shadow-[0_18px_40px_-12px_rgba(0,0,0,0.38)]"
            />

            <div className="min-w-0 flex-1 space-y-2.5">
              <h1 className="text-[32px] font-bold tracking-[-0.03em] leading-tight">
                {detail.name}
              </h1>

              {detail.aliases.length > 0 && (
                <p
                  className="text-[13.5px] truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {detail.aliases.join(" / ")}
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
                  <AmPlayIcon className="w-4 h-4" />
                  <span>播放全部</span>
                </button>
                <button
                  type="button"
                  disabled={detail.hotSongs.length === 0}
                  onClick={() => playShuffled(detail.hotSongs)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-[14px] font-semibold hover:bg-[var(--bg-hover)] transition-colors duration-150 disabled:opacity-40"
                  style={{
                    backgroundColor: "var(--bg-card)",
                    color: "var(--text-primary)",
                  }}
                >
                  <Shuffle className="w-4 h-4" />
                  <span>随机播放</span>
                </button>
              </div>
            </div>
          </div>

          {/* Horizontal Tabs: 歌曲 | 专辑 | 歌手详情 */}
          <div
            role="tablist"
            aria-label="艺人页面切换"
            className="flex items-center gap-7"
            style={{ borderBottom: "1px solid var(--border-subtle)" }}
          >
            {(
              [
                { id: "songs", label: "歌曲" },
                { id: "albums", label: "专辑", count: albumCount },
                { id: "about", label: "歌手详情" },
              ] as Array<{ id: ArtistTab; label: string; count?: number }>
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className="relative pb-3 text-[15px] transition-colors duration-150 cursor-pointer flex items-start gap-1"
                  style={{
                    color: active
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                    fontWeight: active ? 700 : 500,
                  }}
                >
                  <span>{tab.label}</span>
                  {tab.count !== undefined && tab.count > 0 && (
                    <span
                      className="text-[11px] font-medium tabular-nums leading-none mt-0.5"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      {tab.count}
                    </span>
                  )}
                  {active && (
                    <span
                      className="absolute left-0 right-0 bottom-0 h-[2.5px] rounded-full"
                      style={{ backgroundColor: "var(--accent)" }}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Tab Content */}
      <div className="max-w-[1320px] mx-auto pt-6">
        {activeTab === "songs" && (
          <section className="px-6 space-y-3">
            <h2 className="px-2 text-[18px] font-bold tracking-[-0.02em]">
              热门歌曲
            </h2>
            <TrackList tracks={detail.hotSongs} />
          </section>
        )}

        {activeTab === "albums" && (
          <section className="px-8">
            {detail.albums.length === 0 ? (
              <div
                className="py-16 text-center text-[14px]"
                style={{ color: "var(--text-tertiary)" }}
              >
                暂无专辑数据
              </div>
            ) : (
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
                      className="group text-left focus:outline-none cursor-pointer"
                    >
                      <div className="relative aspect-square rounded-xl overflow-hidden bg-[var(--bg-card)] shadow-[0_6px_20px_-8px_rgba(0,0,0,0.26)] mb-2.5">
                        <img
                          src={resizeCover(al.picUrl, 400)}
                          alt={al.name}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-[1.03] transition-transform duration-300"
                        />
                      </div>
                      <div className="text-[13.5px] font-medium leading-snug line-clamp-2 group-hover:text-[var(--accent)] transition-colors duration-150">
                        {al.name}
                      </div>
                      <div
                        className="text-[12px] mt-0.5 tabular-nums flex items-center gap-2.5"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {year && <span>{year}</span>}
                        {al.size > 0 && <span>{al.size} 首</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {activeTab === "about" && (
          <section className="px-8 max-w-[780px] space-y-5">
            <div
              className="flex flex-wrap items-center gap-6 text-[14px] tabular-nums"
              style={{ color: "var(--text-secondary)" }}
            >
              {detail.musicSize > 0 && (
                <span>收录单曲：{detail.musicSize} 首</span>
              )}
              {albumCount > 0 && <span>发行专辑：{albumCount} 张</span>}
            </div>
            <div className="space-y-2">
              <h2 className="text-[16px] font-bold">艺人简介</h2>
              <p
                className="text-[14px] leading-7 whitespace-pre-line"
                style={{ color: "var(--text-secondary)" }}
              >
                {detail.briefDesc || "暂无艺人简介"}
              </p>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
