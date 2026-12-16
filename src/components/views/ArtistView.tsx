import { useEffect, useState } from "react";
import { Loader2, MoreHorizontal, Shuffle } from "lucide-react";
import { useI18n } from "../../i18n";
import { ncmAlbumWallKey } from "../../lib/albumWall";
import {
  extractCoverPalette,
  type CoverPalette,
} from "../../lib/coverPalette";
import { resizeCover } from "../../lib/format";
import { useRouteAmbient } from "../../hooks/useRouteAmbient";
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
  const { t } = useI18n();
  const [detail, setDetail] = useState<ArtistDetail | null>(null);
  const [palette, setPalette] = useState<CoverPalette | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState<ArtistTab>("songs");
  const [quickPlayingAlbumId, setQuickPlayingAlbumId] = useState<number | null>(
    null,
  );

  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setRoute = useUiStore((s) => s.setRoute);
  const openAlbumMenu = useUiStore((s) => s.openAlbumMenu);
  const setPageHeader = useUiStore((s) => s.setPageHeader);
  const showToast = useUiStore((s) => s.showToast);

  useEffect(() => {
    setActiveTab("songs");
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    setPalette(null);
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

  useEffect(() => {
    if (!detail?.picUrl) return;
    let cancelled = false;
    void extractCoverPalette(detail.picUrl, proxyPort).then((pal) => {
      if (!cancelled) setPalette(pal);
    });
    return () => {
      cancelled = true;
    };
  }, [detail?.picUrl, proxyPort]);

  useEffect(() => {
    if (!detail) {
      setPageHeader(null);
      return;
    }
    setPageHeader({
      title: detail.name,
      coverUrl: detail.picUrl,
      onPlay:
        detail.hotSongs.length > 0
          ? () => playTrackList(detail.hotSongs, 0, false)
          : undefined,
    });
    return () => setPageHeader(null);
  }, [detail, playTrackList, setPageHeader]);

  useRouteAmbient(detail?.picUrl, palette?.fromImage ? palette.deep : null);

  const handleQuickPlayAlbum = async (albumId: number) => {
    if (!isTauriRuntime() || quickPlayingAlbumId === albumId) return;
    setQuickPlayingAlbumId(albumId);
    try {
      const album = await api.ncmAlbumDetail(albumId);
      if (album.tracks.length > 0) {
        playTrackList(album.tracks, 0, false);
      } else {
        showToast(t("artist.albumNoPlayable"));
      }
    } catch {
      showToast(t("artist.albumLoadFailed"));
    } finally {
      setQuickPlayingAlbumId((cur) => (cur === albumId ? null : cur));
    }
  };

  if (loading) {
    return (
      <div className="px-8 pt-3 pb-10 max-w-[1360px] mx-auto animate-pulse">
        <div className="flex flex-col sm:flex-row sm:items-center gap-8 pb-8">
          <div className="w-[176px] h-[176px] rounded-full bg-[var(--bg-card)] shrink-0" />
          <div className="flex-1 space-y-3">
            <div className="h-9 w-1/3 rounded-lg bg-[var(--bg-card)]" />
            <div className="h-4 w-1/4 rounded-md bg-[var(--bg-card)]" />
            <div className="flex gap-3 pt-2">
              <div className="h-10 w-28 rounded-full bg-[var(--bg-card)]" />
              <div className="h-10 w-28 rounded-full bg-[var(--bg-card)]" />
            </div>
          </div>
        </div>
        <div className="space-y-2 mt-6">
          {Array.from({ length: 7 }).map((_, i) => (
            <div key={i} className="h-14 rounded-[14px] bg-[var(--bg-card)]/65" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <div className="py-20 text-center text-[14px] text-[var(--text-secondary)]">
        {error || t("artist.loadFailed")}
      </div>
    );
  }

  const avatar = resizeCover(detail.picUrl, 500);
  const ambientThumb = resizeCover(detail.picUrl, 64);
  const albumCount = detail.albumSize || detail.albums.length;

  return (
    <div className="pb-8">
      {/* Apple Music Seamless Artist Hero + Top Tab Bar */}
      <div className="relative px-8 pt-3">
        <div className="relative z-10 max-w-[1360px] mx-auto">
          <div className="flex flex-col sm:flex-row sm:items-center gap-8 pb-7">
            <div className="relative w-[176px] h-[176px] shrink-0">
              {ambientThumb && (
                <img
                  src={ambientThumb}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full object-cover rounded-full translate-y-3 scale-[0.9] blur-xl opacity-48 pointer-events-none"
                />
              )}
              <img
                src={avatar}
                alt={detail.name}
                className="relative z-10 w-full h-full rounded-full object-cover bg-[var(--bg-card)] shadow-[0_14px_34px_-12px_rgba(0,0,0,0.4)]"
              />
            </div>

            <div className="min-w-0 flex-1 space-y-2.5">
              <h1 className="text-[34px] font-bold tracking-[-0.032em] leading-tight select-text cursor-text">
                {detail.name}
              </h1>

              {detail.aliases.length > 0 && (
                <p
                  className="text-[14px] truncate select-text cursor-text"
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
                  className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-white disabled:opacity-40 cursor-pointer"
                  style={{
                    background:
                      "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
                    boxShadow:
                      "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px rgba(250,35,59,0.5)",
                  }}
                >
                  <AmPlayIcon className="w-4 h-4" />
                  <span>{t("common.playAll")}</span>
                </button>
                <button
                  type="button"
                  disabled={detail.hotSongs.length === 0}
                  onClick={() => playShuffled(detail.hotSongs)}
                  className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                  style={{
                    backgroundColor: "var(--bg-card)",
                    color: "var(--accent)",
                  }}
                >
                  <Shuffle className="w-4 h-4" />
                  <span>{t("common.shuffle")}</span>
                </button>
              </div>
            </div>
          </div>

          {/* Horizontal Tabs */}
          <div
            role="tablist"
            aria-label={t("artist.tabsAria")}
            className="flex items-center gap-7"
            style={{ borderBottom: "1px solid var(--border-subtle)" }}
          >
            {(
              [
                { id: "songs", label: t("artist.tabSongs") },
                { id: "albums", label: t("artist.tabAlbums"), count: albumCount },
                { id: "about", label: t("artist.tabAbout") },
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
                  // `items-baseline` would ride the count up onto the label's cap line (it is a
                  // 11px run in a 15px line box); centring it keeps the number on the label's
                  // optical middle instead of hanging off its top-right corner.
                  className="relative pb-3 text-[15px] transition-colors duration-150 cursor-pointer flex items-center gap-1"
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
                      className="text-[11px] font-medium tabular-nums leading-none"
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
      <div className="max-w-[1360px] mx-auto pt-6">
        {activeTab === "songs" && (
          <section className="px-6 space-y-3">
            <h2 className="px-2 text-[19px] font-bold tracking-[-0.025em]">
              {t("artist.topSongs")}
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
                {t("artist.noAlbums")}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-6">
                {detail.albums.map((al) => {
                  const year =
                    al.publishTime > 0
                      ? new Date(al.publishTime).getFullYear()
                      : null;
                  return (
                    <div
                      key={al.id}
                      onClick={() => setRoute({ kind: "album", id: al.id })}
                      onPointerDown={(e) => {
                        if (e.button !== 2) return;
                        e.preventDefault();
                        e.stopPropagation();
                        openAlbumMenu({
                          x: e.clientX,
                          y: e.clientY,
                          key: ncmAlbumWallKey(al.id),
                          source: "ncm",
                          ncmId: al.id,
                          name: al.name,
                          artists: [
                            {
                              id: detail.id,
                              name: al.artistName || detail.name,
                            },
                          ],
                          picUrl: al.picUrl,
                          size: al.size,
                          publishTime: al.publishTime > 0 ? al.publishTime : null,
                          surface: "catalog",
                          hold: true,
                        });
                      }}
                      onContextMenu={(e) => e.preventDefault()}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setRoute({ kind: "album", id: al.id });
                        }
                      }}
                      className="group text-left cursor-pointer"
                    >
                      <div className="am-cover-hairline relative aspect-square rounded-[16px] overflow-hidden bg-[var(--bg-card)] shadow-[0_10px_26px_-10px_rgba(0,0,0,0.32)] mb-2.5">
                        <img
                          src={resizeCover(al.picUrl, 400)}
                          alt={al.name}
                          loading="lazy"
                          className="w-full h-full object-cover group-hover:scale-[1.035] transition-transform duration-300"
                        />
                        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/18 transition-colors duration-200 flex items-end justify-between p-2.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleQuickPlayAlbum(al.id);
                            }}
                            onPointerDown={(e) => e.stopPropagation()}
                            aria-label={t("artist.playAlbumAria", { name: al.name })}
                            title={t("artist.playAlbumTitle")}
                            className="am-pressable w-9 h-9 rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 translate-y-1.5 group-hover:translate-y-0 transition-[opacity,transform,background-color] duration-200 shadow-[0_6px_18px_rgba(0,0,0,0.42)] bg-black/58 hover:bg-[var(--accent)] border border-white/18 cursor-pointer z-10"
                            style={{ transitionTimingFunction: "var(--ease-apple)" }}
                          >
                            {quickPlayingAlbumId === al.id ? (
                              <Loader2 className="w-4 h-4 animate-spin" />
                            ) : (
                              <AmPlayIcon className="w-4 h-4 ml-0.5" />
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect = e.currentTarget.getBoundingClientRect();
                              openAlbumMenu({
                                x: rect.right,
                                y: rect.bottom + 4,
                                key: ncmAlbumWallKey(al.id),
                                source: "ncm",
                                ncmId: al.id,
                                name: al.name,
                                artists: [
                                  {
                                    id: detail.id,
                                    name: al.artistName || detail.name,
                                  },
                                ],
                                picUrl: al.picUrl,
                                size: al.size,
                                publishTime:
                                  al.publishTime > 0 ? al.publishTime : null,
                                surface: "catalog",
                                hold: false,
                              });
                            }}
                            onPointerDown={(e) => e.stopPropagation()}
                            aria-label={t("common.moreActions")}
                            title={t("common.moreActions")}
                            className="am-pressable w-9 h-9 rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 translate-y-1.5 group-hover:translate-y-0 transition-[opacity,transform,background-color] duration-200 shadow-[0_6px_18px_rgba(0,0,0,0.42)] bg-black/58 hover:bg-[var(--accent)] border border-white/18 cursor-pointer z-10"
                            style={{ transitionTimingFunction: "var(--ease-apple)" }}
                          >
                            <MoreHorizontal className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                      <div className="text-[13.5px] font-medium leading-snug line-clamp-2 group-hover:text-[var(--accent)] transition-colors duration-150">
                        {al.name}
                      </div>
                      <div
                        className="text-[12px] mt-0.5 tabular-nums flex items-center gap-2.5"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {year && <span>{year}</span>}
                        {al.size > 0 && (
                          <span>{t("common.songsShort", { count: al.size })}</span>
                        )}
                      </div>
                    </div>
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
                <span>{t("artist.tracksCount", { count: detail.musicSize })}</span>
              )}
              {albumCount > 0 && (
                <span>{t("artist.albumsCount", { count: albumCount })}</span>
              )}
            </div>
            <div className="space-y-2">
              <h2 className="text-[17px] font-bold tracking-[-0.02em]">
                {t("artist.bioTitle")}
              </h2>
              <p
                className="text-[14px] leading-7 whitespace-pre-line select-text cursor-text"
                style={{ color: "var(--text-secondary)" }}
              >
                {detail.briefDesc || t("artist.noBio")}
              </p>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
