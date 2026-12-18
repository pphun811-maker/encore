import { useRef, useState, type ReactNode } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Heart,
  Loader2,
  LogIn,
  MoreHorizontal,
  Radio,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { resizeCover } from "../../lib/format";
import { sortPlaylists } from "../../lib/playlistOrder";
import { api, isTauriRuntime } from "../../lib/tauri";
import { useAuthStore } from "../../store/useAuthStore";
import {
  guardManualNextList,
  usePlayerStore,
} from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type { PlaylistSummary } from "../../types/music";
import { AmPauseIcon, AmPlayIcon } from "../AppleMusicIcons";
import { ArtistLinks } from "../ArtistLinks";

function HorizontalShelf({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const scrollByPage = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({
      left: dir * Math.max(360, el.clientWidth * 0.78),
      behavior: "smooth",
    });
  };

  return (
    <section className="space-y-3.5">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-[20px] font-bold tracking-[-0.025em]">{title}</h2>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => scrollByPage(-1)}
            aria-label={t("discover.scrollLeft", { title })}
            data-tooltip={t("discover.scrollLeft", { title })}
            className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{
              backgroundColor: "var(--bg-card)",
              color: "var(--text-secondary)",
            }}
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => scrollByPage(1)}
            aria-label={t("discover.scrollRight", { title })}
            data-tooltip={t("discover.scrollRight", { title })}
            className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{
              backgroundColor: "var(--bg-card)",
              color: "var(--text-secondary)",
            }}
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div
        ref={scrollerRef}
        className="am-shelf-scroll flex gap-5 overflow-x-auto pb-2 snap-x snap-mandatory scroll-pl-1"
      >
        {children}
      </div>
    </section>
  );
}

function PlaylistShelfCard({
  playlist,
  subtitle,
  onOpen,
  onQuickPlay,
  quickPlaying,
}: {
  playlist: PlaylistSummary;
  subtitle: string;
  onOpen: () => void;
  onQuickPlay: () => void;
  quickPlaying: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className="group w-[184px] shrink-0 snap-start text-left cursor-pointer"
    >
      <div className="am-cover-hairline relative aspect-square rounded-[16px] overflow-hidden bg-[var(--bg-card)] shadow-[0_10px_26px_-10px_rgba(0,0,0,0.36)] mb-2.5">
        <img
          src={resizeCover(playlist.coverImgUrl, 400)}
          alt={playlist.name}
          loading="lazy"
          className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.035]"
        />
        {/* Apple Music macOS bottom-left quick-play circle (plays directly without leaving page) */}
        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/18 transition-colors duration-200 flex items-end justify-start p-2.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onQuickPlay();
            }}
            aria-label={t("discover.playPlaylistAria", { name: playlist.name })}
            data-tooltip={t("discover.playPlaylistTitle")}
            className="am-pressable w-9 h-9 rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 translate-y-1.5 group-hover:translate-y-0 transition-[opacity,transform,background-color] duration-200 shadow-[0_6px_18px_rgba(0,0,0,0.42)] bg-black/58 hover:bg-[var(--accent)] border border-white/18 cursor-pointer z-10"
            style={{
              transitionTimingFunction: "var(--ease-apple)",
            }}
          >
            {quickPlaying ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <AmPlayIcon className="w-4 h-4 ml-0.5" />
            )}
          </button>
        </div>
      </div>
      <div className="text-[13.5px] font-medium leading-snug line-clamp-2 group-hover:text-[var(--accent)] transition-colors duration-150">
        {playlist.name}
      </div>
      <div
        className="text-[12px] mt-0.5 truncate tabular-nums"
        style={{ color: "var(--text-secondary)" }}
      >
        {subtitle}
      </div>
    </div>
  );
}

export function DiscoverView() {
  const { t, locale } = useI18n();
  const user = useAuthStore((s) => s.user);
  const initializing = useAuthStore((s) => s.initializing);
  const discoverLoading = useAuthStore((s) => s.discoverLoading);
  const dailySongs = useAuthStore((s) => s.dailySongs);
  const playlists = useAuthStore((s) => s.playlists);
  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);
  const refreshAccountData = useAuthStore((s) => s.refreshAccountData);

  const activeTrackId = usePlayerStore(
    (s) => s.queue[s.currentIndex]?.id ?? null,
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const startPersonalFm = usePlayerStore((s) => s.startPersonalFm);

  const setRoute = useUiStore((s) => s.setRoute);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);
  const showToast = useUiStore((s) => s.showToast);
  const playlistSortMode = useUiStore((s) => s.settings.playlistSortMode);
  const [quickPlayingId, setQuickPlayingId] = useState<number | null>(null);

  const handleQuickPlayPlaylist = async (playlistId: number) => {
    if (!isTauriRuntime() || quickPlayingId === playlistId) return;
    setQuickPlayingId(playlistId);
    try {
      const detail = await api.ncmPlaylistDetail(playlistId);
      if (detail.tracks.length > 0) {
        playTrackList(detail.tracks, 0, false, playlistId);
      } else {
        showToast(t("discover.playlistNoPlayable"));
      }
    } catch {
      showToast(t("discover.playlistLoadFailed"));
    } finally {
      setQuickPlayingId((cur) => (cur === playlistId ? null : cur));
    }
  };

  if (initializing) {
    return (
      <div className="h-[60vh] flex items-center justify-center gap-2 text-[14px] text-[var(--text-secondary)]">
        <Loader2 className="w-5 h-5 animate-spin" />
        <span>{t("discover.readingAccount")}</span>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-[640px] mx-auto pt-24 px-6 text-center">
        <div
          className="w-[68px] h-[68px] rounded-[20px] mx-auto mb-6 flex items-center justify-center"
          style={{
            background:
              "linear-gradient(150deg, var(--accent-top) 0%, var(--accent) 62%, color-mix(in srgb, var(--accent) 85%, black) 100%)",
            boxShadow:
              "inset 0 1px 0 rgba(255,255,255,0.4), 0 18px 36px -10px var(--accent-glow)",
          }}
        >
          <Sparkles className="w-8 h-8 text-white" />
        </div>
        <h1 className="text-[34px] font-bold tracking-[-0.032em] leading-tight">
          {t("discover.welcomeTitle")}
        </h1>
        <p
          className="mt-3 text-[15px] leading-relaxed max-w-[440px] mx-auto"
          style={{ color: "var(--text-secondary)" }}
        >
          {t("discover.welcomeDesc")}
        </p>
        <div className="mt-8">
          <button
            type="button"
            onClick={() => setLoginOpen(true)}
            className="am-pressable inline-flex items-center gap-2 px-7 h-[44px] rounded-full text-[14.5px] font-semibold text-white cursor-pointer"
            style={{
              background:
                "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
              boxShadow:
                "inset 0 1px 0 rgba(255,255,255,0.28), 0 12px 24px -8px var(--accent-glow-strong)",
            }}
          >
            <LogIn className="w-4 h-4" />
            <span>{t("discover.scanSignIn")}</span>
          </button>
        </div>
      </div>
    );
  }

  const today = new Date();
  const dateLabel =
    locale === "en"
      ? today.toLocaleDateString("en-US", { month: "short", day: "numeric" })
      : `${today.getMonth() + 1} 月 ${today.getDate()} 日`;
  const dailyCover = dailySongs[0]?.album.picUrl;
  const fmCover = dailySongs[1]?.album.picUrl ?? dailyCover;
  const orderedPlaylists = sortPlaylists(playlists, playlistSortMode);

  return (
    <div className="px-8 pt-2 pb-6 max-w-[1360px] mx-auto space-y-10">
      {/* Apple Music Editorial Masthead */}
      <div
        className="flex items-end justify-between pb-3.5"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <h1 className="text-[34px] font-bold tracking-[-0.035em] leading-none">
          {t("nav.discover")}
        </h1>
        <button
          type="button"
          onClick={() => void refreshAccountData()}
          disabled={discoverLoading}
          className="am-pressable inline-flex items-center gap-1.5 px-3.5 h-[32px] rounded-full text-[12.5px] font-medium hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
          style={{
            backgroundColor: "var(--bg-card)",
            color: "var(--text-secondary)",
          }}
        >
          <RefreshCw
            className={`w-3.5 h-3.5 ${discoverLoading ? "animate-spin" : ""}`}
          />
          <span>{t("discover.refreshRecs")}</span>
        </button>
      </div>

      {/* Apple Music Editorial Featured Showcase */}
      <section className="space-y-3.5">
        <h2 className="text-[20px] font-bold tracking-[-0.025em] px-1">
          {t("discover.topPicks")}
        </h2>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Daily Recommendation Showcase Card */}
          <div
            onClick={() => setRoute({ kind: "daily" })}
            className="group relative h-[228px] rounded-[20px] overflow-hidden cursor-pointer flex flex-col justify-end shadow-[0_18px_42px_-16px_rgba(0,0,0,0.42)]"
            style={{ backgroundColor: "var(--bg-card)" }}
          >
            {dailyCover && (
              <img
                src={resizeCover(dailyCover, 600)}
                alt=""
                className="absolute inset-0 w-full h-full object-cover scale-[1.025] group-hover:scale-[1.065] transition-transform duration-500"
                style={{ transitionTimingFunction: "var(--ease-apple)" }}
              />
            )}
            <div
              className="absolute inset-0"
              style={{
                background:
                  "linear-gradient(to top, rgba(7,7,11,0.94) 0%, rgba(7,7,11,0.72) 24%, rgba(7,7,11,0.32) 48%, rgba(7,7,11,0.06) 72%, rgba(7,7,11,0.12) 100%)",
              }}
            />
            <div className="absolute inset-0 rounded-[20px] ring-1 ring-inset ring-white/10 pointer-events-none" />

            {/* Floating Bottom Info Band */}
            <div className="relative z-10 px-6 pb-5 pt-10 flex items-end justify-between gap-4 text-white">
              <div className="min-w-0">
                <div className="text-[12.5px] font-medium text-white/80 mb-1">
                  {t("discover.dailyUpdated", { date: dateLabel })}
                </div>
                <h3 className="text-[26px] font-bold tracking-[-0.028em] leading-tight">
                  {t("discover.dailyTitle")}
                </h3>
                <p className="text-[13px] text-white/75 mt-1 tabular-nums">
                  {t("discover.dailyDesc", { count: dailySongs.length })}
                </p>
              </div>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (dailySongs.length > 0) {
                    playTrackList(dailySongs, 0, false);
                  }
                }}
                aria-label={t("discover.playDailyAria")}
                data-tooltip={t("discover.playDailyAria")}
                className="am-pressable w-11 h-11 rounded-full bg-white/92 text-[var(--accent)] flex items-center justify-center shrink-0 shadow-[0_8px_22px_rgba(0,0,0,0.35)] hover:bg-white cursor-pointer"
              >
                <AmPlayIcon className="w-5 h-5 ml-0.5" />
              </button>
            </div>
          </div>

          {/* Personal FM Showcase Card */}
          <div
            onClick={() => {
              const enterFm = () => {
                setRoute({ kind: "fm" });
                void startPersonalFm();
              };
              if (guardManualNextList(enterFm)) return;
              enterFm();
            }}
            className="group relative h-[228px] rounded-[20px] overflow-hidden cursor-pointer flex flex-col justify-end shadow-[0_18px_42px_-16px_rgba(0,0,0,0.42)]"
            style={{
              background:
                "linear-gradient(135deg, #272730 0%, #17171d 52%, color-mix(in srgb, var(--accent) 22%, #17171d) 100%)",
            }}
          >
            {fmCover && (
              <img
                src={resizeCover(fmCover, 500)}
                alt=""
                className="absolute inset-0 w-full h-full object-cover scale-[1.025] group-hover:scale-[1.065] transition-transform duration-500"
                style={{ transitionTimingFunction: "var(--ease-apple)" }}
              />
            )}
            <div
              className="absolute inset-0"
              style={{
                background:
                  "linear-gradient(to top, rgba(7,7,11,0.94) 0%, rgba(7,7,11,0.72) 24%, rgba(7,7,11,0.32) 48%, rgba(7,7,11,0.06) 72%, rgba(7,7,11,0.12) 100%)",
              }}
            />
            <div className="absolute inset-0 rounded-[20px] ring-1 ring-inset ring-white/10 pointer-events-none" />

            <div className="relative z-10 px-6 pb-5 pt-10 flex items-end justify-between gap-4 text-white">
              <div className="min-w-0">
                <div className="text-[12.5px] font-medium text-white/75 mb-1">
                  {t("discover.fmTagline")}
                </div>
                <h3 className="text-[26px] font-bold tracking-[-0.028em] leading-tight">
                  {t("nav.fm")}
                </h3>
                <p className="text-[13px] text-white/75 mt-1">
                  {t("discover.fmDesc")}
                </p>
              </div>
              <div
                className="am-pressable w-11 h-11 rounded-full flex items-center justify-center shrink-0"
                style={{
                  background:
                    "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
                  boxShadow: "0 8px 22px var(--accent-glow-soft)",
                }}
              >
                <Radio className="w-5 h-5 text-white" />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Apple Music Style Recommended Songs Grid (replaces Recommended Playlists) */}
      {dailySongs.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-[20px] font-bold tracking-[-0.025em]">
              {t("discover.recommendedSongs")}
            </h2>
            <button
              type="button"
              onClick={() => setRoute({ kind: "daily" })}
              className="inline-flex items-center gap-0.5 text-[13px] font-semibold cursor-pointer hover:opacity-75 transition-opacity duration-150"
              style={{ color: "var(--accent)" }}
            >
              <span>{t("common.viewAll")}</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-x-5 gap-y-1.5">
            {dailySongs.slice(0, 12).map((track, idx) => {
              const isCurrent = track.id === activeTrackId;
              const liked = likedIds.has(track.id);
              const handlePlay = () => {
                if (isCurrent) {
                  togglePlay();
                } else {
                  playTrackList(dailySongs, idx, false);
                }
              };

              return (
                <div
                  key={track.id}
                  onDoubleClick={handlePlay}
                  onPointerDown={(e) => {
                    // Press-and-hold, then drag onto an item and release.
                    if (e.button !== 2) return;
                    e.preventDefault();
                    e.stopPropagation();
                    openTrackMenu({
                      x: e.clientX,
                      y: e.clientY,
                      track,
                      tracks: dailySongs,
                      trackIndex: idx,
                      hold: true,
                    });
                  }}
                  onContextMenu={(e) => e.preventDefault()}
                  className={`group flex items-center gap-3 p-2 rounded-[16px] transition-colors duration-150 ${
                    isCurrent
                      ? "bg-[var(--bg-active)]"
                      : "hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <button
                    type="button"
                    onClick={handlePlay}
                    aria-label={
                      isCurrent && isPlaying
                        ? t("common.pauseTrack", { name: track.name })
                        : t("common.playTrack", { name: track.name })
                    }
                    data-tooltip={
                      isCurrent && isPlaying
                        ? t("common.pauseTrack", { name: track.name })
                        : t("common.playTrack", { name: track.name })
                    }
                    className="am-pressable am-cover-btn am-cover-hairline relative w-[52px] h-[52px] rounded-[12px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_4px_12px_-3px_rgba(0,0,0,0.28)] cursor-pointer"
                  >
                    <img
                      src={resizeCover(track.album.picUrl, 120)}
                      alt={track.name}
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />
                    {isCurrent && (
                      <div
                        className={`am-cover-eq absolute inset-0 bg-black/45 flex items-center justify-center group-hover:opacity-0 transition-opacity duration-150 ${
                          isPlaying ? "opacity-100" : "opacity-0 am-eq-idle"
                        }`}
                      >
                        <div className="flex items-end gap-[2.5px] h-3.5">
                          <span
                            className="w-[3px] h-full rounded-full bg-white am-eq-bar"
                            style={{ animationDelay: "0ms" }}
                          />
                          <span
                            className="w-[3px] h-full rounded-full bg-white am-eq-bar"
                            style={{ animationDelay: "220ms" }}
                          />
                          <span
                            className="w-[3px] h-full rounded-full bg-white am-eq-bar"
                            style={{ animationDelay: "420ms" }}
                          />
                        </div>
                      </div>
                    )}
                    <div className="am-cover-play absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center text-white">
                      {isCurrent && isPlaying ? (
                        <AmPauseIcon className="w-4 h-4" />
                      ) : (
                        <AmPlayIcon className="w-4 h-4 ml-0.5" />
                      )}
                    </div>
                  </button>

                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={handlePlay}
                      className="block max-w-full truncate text-left text-[14px] font-semibold leading-snug cursor-pointer"
                      style={{
                        color: isCurrent
                          ? "var(--accent)"
                          : "var(--text-primary)",
                      }}
                    >
                      {track.name}
                    </button>
                    <div
                      className="text-[12.5px] truncate mt-0.5"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <ArtistLinks artists={track.artists} />
                    </div>
                    {track.reason && (
                      <div
                        className="text-[11px] truncate mt-0.5"
                        style={{ color: "var(--text-tertiary)" }}
                      >
                        {track.reason}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void toggleLike(track.id)}
                      aria-label={liked ? t("common.unlike") : t("common.like")}
                      data-tooltip={liked ? t("common.unlike") : t("common.like")}
                      className={`am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer transition-opacity duration-150 ${
                        liked
                          ? "opacity-100"
                          : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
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
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        openTrackMenu({
                          x: rect.right,
                          y: rect.bottom + 4,
                          track,
                          tracks: dailySongs,
                          trackIndex: idx,
                        });
                      }}
                      aria-label={t("common.moreActions")}
                      data-tooltip={t("common.moreActions")}
                      className="am-pressable w-7 h-7 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-[var(--bg-hover)] transition-opacity duration-150 cursor-pointer"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <MoreHorizontal className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* User Playlists Horizontal Shelf */}
      {orderedPlaylists.length > 0 && (
        <HorizontalShelf title={t("discover.myPlaylists")}>
          {orderedPlaylists.slice(0, 14).map((pl) => (
            <PlaylistShelfCard
              key={pl.id}
              playlist={pl}
              subtitle={t("common.songsCount", { count: pl.trackCount })}
              onOpen={() => setRoute({ kind: "playlist", id: pl.id })}
              onQuickPlay={() => void handleQuickPlayPlaylist(pl.id)}
              quickPlaying={quickPlayingId === pl.id}
            />
          ))}
        </HorizontalShelf>
      )}
    </div>
  );
}
