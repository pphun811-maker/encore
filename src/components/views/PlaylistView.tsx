import { useCallback, useEffect, useMemo, useState } from "react";
import { Search, Shuffle, X } from "lucide-react";
import { t as i18nT, useI18n } from "../../i18n";
import {
  extractCoverPalette,
  type CoverPalette,
} from "../../lib/coverPalette";
import {
  formatArtists,
  formatPlayCount,
  resizeCover,
} from "../../lib/format";
import { useRouteAmbient } from "../../hooks/useRouteAmbient";
import { api, isTauriRuntime } from "../../lib/tauri";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type { PlaylistDetail } from "../../types/music";
import { AmPlayIcon } from "../AppleMusicIcons";
import { TrackList } from "../TrackList";

interface PlaylistViewProps {
  playlistId: number;
}

/* The hero carries two independent masks: the left fade on the wrapper, the bottom
 * fade on the image itself. Nested masks multiply, so the bottom fade is painted
 * exactly once no matter what the sidebar does. Collapsing only narrows the left
 * fade to zero and leaves the bottom ramp byte-identical.
 *
 * The previous version stacked two copies of the artwork instead (a "left + bottom"
 * base and a "bottom only" overlay cross-fading on top of it). Where the base is
 * translucent — the whole bottom band — the overlay's copy showed through it, so the
 * composited ramp became `1 - (1 - a)^2` instead of `a`: the fade got visibly
 * shorter and lighter as soon as the sidebar collapsed. Two masks on two different
 * boxes can't do that, and they need no second <img> either.
 *
 * The left fade is a value pair rather than a mask switch so the two states can
 * interpolate: same stop count, every stop at 0% means "no fade at all". */
const HERO_LEFT_FADE_MASK =
  "linear-gradient(to right, transparent 0%, rgba(0,0,0,0.028) 0.3%, rgba(0,0,0,0.104) 0.6%, rgba(0,0,0,0.216) 0.9%, rgba(0,0,0,0.352) 1.2%, rgba(0,0,0,0.5) 1.5%, rgba(0,0,0,0.648) 1.8%, rgba(0,0,0,0.784) 2.1%, rgba(0,0,0,0.896) 2.4%, rgba(0,0,0,0.972) 2.7%, black 3%)";
const HERO_LEFT_FADE_NONE =
  "linear-gradient(to right, transparent 0%, rgba(0,0,0,0.028) 0%, rgba(0,0,0,0.104) 0%, rgba(0,0,0,0.216) 0%, rgba(0,0,0,0.352) 0%, rgba(0,0,0,0.5) 0%, rgba(0,0,0,0.648) 0%, rgba(0,0,0,0.784) 0%, rgba(0,0,0,0.896) 0%, rgba(0,0,0,0.972) 0%, black 0%)";
const HERO_BOTTOM_FADE_MASK =
  "linear-gradient(to bottom, black 0%, black 70%, rgba(0,0,0,0.972) 73%, rgba(0,0,0,0.896) 76%, rgba(0,0,0,0.784) 79%, rgba(0,0,0,0.648) 82%, rgba(0,0,0,0.5) 85%, rgba(0,0,0,0.352) 88%, rgba(0,0,0,0.216) 91%, rgba(0,0,0,0.104) 94%, rgba(0,0,0,0.028) 97%, transparent 100%)";
const HERO_LEFT_FADE_TRANSITION =
  "mask-image var(--dur-base) var(--ease-standard)";

function PlaylistSkeleton() {
  return (
    <div className="px-8 pt-3 pb-10 max-w-[1360px] mx-auto animate-pulse">
      <div className="flex flex-col sm:flex-row sm:items-end gap-8 pb-8">
        <div className="w-[228px] h-[228px] rounded-[18px] bg-[var(--bg-card)] shrink-0" />
        <div className="flex-1 space-y-3 pb-1">
          <div className="h-8 w-2/5 rounded-lg bg-[var(--bg-card)]" />
          <div className="h-5 w-1/3 rounded-md bg-[var(--bg-card)]" />
          <div className="h-4 w-1/2 rounded-md bg-[var(--bg-card)]" />
          <div className="flex gap-3 pt-2">
            <div className="h-10 w-28 rounded-full bg-[var(--bg-card)]" />
            <div className="h-10 w-32 rounded-full bg-[var(--bg-card)]" />
          </div>
        </div>
      </div>
      <div className="space-y-2 mt-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-14 rounded-[14px] bg-[var(--bg-card)]/65" />
        ))}
      </div>
    </div>
  );
}

export function PlaylistView({ playlistId }: PlaylistViewProps) {
  const { t } = useI18n();
  const [detail, setDetail] = useState<PlaylistDetail | null>(null);
  const [palette, setPalette] = useState<CoverPalette | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [savingAction, setSavingAction] = useState<
    "reorder" | "remove" | null
  >(null);

  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setPageHeader = useUiStore((s) => s.setPageHeader);
  const playlistHeroStyle = useUiStore((s) => s.settings.playlistHeroStyle);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const showToast = useUiStore((s) => s.showToast);
  const user = useAuthStore((s) => s.user);

  useEffect(() => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError("");
    setPalette(null);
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

  useEffect(() => {
    if (!detail?.coverImgUrl) return;
    let cancelled = false;
    void extractCoverPalette(detail.coverImgUrl, proxyPort).then((pal) => {
      if (!cancelled) setPalette(pal);
    });
    return () => {
      cancelled = true;
    };
  }, [detail?.coverImgUrl, proxyPort]);

  useEffect(() => {
    if (!detail) {
      setPageHeader(null);
      return;
    }
    setPageHeader({
      title: detail.name,
      coverUrl: detail.coverImgUrl,
      onPlay:
        detail.tracks.length > 0
          ? () => playTrackList(detail.tracks, 0, false, detail.id)
          : undefined,
    });
    return () => setPageHeader(null);
  }, [detail, playTrackList, setPageHeader]);

  useRouteAmbient(
    detail?.coverImgUrl,
    palette?.fromImage ? palette.deep : null,
  );

  const hasQuery = query.trim().length > 0;
  const filteredTracks = useMemo(() => {
    const tracks = detail?.tracks ?? [];
    const keyword = query.trim().toLowerCase();
    if (!keyword) return tracks;
    return tracks.filter((track) => {
      const haystack = [
        track.name,
        formatArtists(track),
        track.album.name,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [detail?.tracks, query]);

  const isOwnPlaylist =
    detail !== null && user !== null && detail.creatorId === user.userId;
  const canReorderPlaylist =
    isOwnPlaylist && (detail.specialType === 0 || detail.specialType === 5);
  const canRemoveFromPlaylist = isOwnPlaylist && detail.specialType === 0;
  const playlistSaving = savingAction !== null;

  const handleReorder = useCallback(
    async (from: number, to: number) => {
      if (
        !detail ||
        !canReorderPlaylist ||
        savingAction !== null ||
        hasQuery ||
        from === to
      ) {
        return;
      }
      const previousTracks = detail.tracks;
      const nextTracks = [...previousTracks];
      const [moved] = nextTracks.splice(from, 1);
      if (!moved) return;
      nextTracks.splice(to, 0, moved);

      setDetail((current) =>
        current && current.id === detail.id
          ? { ...current, tracks: nextTracks }
          : current,
      );
      setSavingAction("reorder");
      try {
        await api.ncmPlaylistReorderTracks(
          detail.id,
          nextTracks.map((track) => track.id),
        );
      } catch (err) {
        setDetail((current) =>
          current && current.id === detail.id
            ? { ...current, tracks: previousTracks }
            : current,
        );
        showToast(i18nT("playlist.reorderFailed", { error: String(err) }));
      } finally {
        setSavingAction(null);
      }
    },
    [canReorderPlaylist, detail, hasQuery, savingAction, showToast],
  );

  const handleRemoveTrack = useCallback(
    async (track: PlaylistDetail["tracks"][number]) => {
      if (!detail || !canRemoveFromPlaylist || savingAction !== null) return;
      const removedIndex = detail.tracks.indexOf(track);
      if (removedIndex < 0) return;

      const previousTracks = detail.tracks;
      const previousTrackCount = detail.trackCount;
      const nextTracks = previousTracks.filter(
        (_, index) => index !== removedIndex,
      );
      setDetail((current) =>
        current && current.id === detail.id
          ? {
              ...current,
              tracks: nextTracks,
              trackCount: Math.max(0, current.trackCount - 1),
            }
          : current,
      );
      setSavingAction("remove");
      try {
        await api.ncmPlaylistRemoveTrack(detail.id, track.id);
        showToast(i18nT("playlist.removedToast", { name: track.name }));
      } catch (err) {
        setDetail((current) =>
          current && current.id === detail.id
            ? {
                ...current,
                tracks: previousTracks,
                trackCount: previousTrackCount,
              }
            : current,
        );
        showToast(i18nT("playlist.removeFailed", { error: String(err) }));
      } finally {
        setSavingAction(null);
      }
    },
    [canRemoveFromPlaylist, detail, savingAction, showToast],
  );

  if (loading) {
    return <PlaylistSkeleton />;
  }

  if (error || !detail) {
    return (
      <div className="py-20 text-center text-[14px] text-[var(--text-secondary)]">
        {error || t("playlist.loadFailed")}
      </div>
    );
  }

  const isFullBleedHero = playlistHeroStyle === "full";
  const cover = resizeCover(detail.coverImgUrl, isFullBleedHero ? 1080 : 500);
  const ambientThumb = resizeCover(detail.coverImgUrl, 64);

  const heroActions = (
    <div className="flex items-center gap-3 pt-2.5">
      <button
        type="button"
        disabled={detail.tracks.length === 0}
        onClick={() => playTrackList(detail.tracks, 0, false, detail.id)}
        className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-white disabled:opacity-40 cursor-pointer"
        style={{
          background: "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
          boxShadow:
            "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px rgba(250,35,59,0.5)",
        }}
      >
        <AmPlayIcon className="w-4 h-4" />
        <span>{t("common.play")}</span>
      </button>
      <button
        type="button"
        disabled={detail.tracks.length === 0}
        onClick={() => playShuffled(detail.tracks, detail.id)}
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
  );

  return (
    <div className="pb-6">
      {isFullBleedHero ? (
        <div className="relative overflow-hidden -mt-[58px] h-[570px]">
          <div
            aria-hidden="true"
            className="absolute inset-0"
            style={{
              maskImage: sidebarCollapsed ? HERO_LEFT_FADE_NONE : HERO_LEFT_FADE_MASK,
              WebkitMaskImage: sidebarCollapsed ? HERO_LEFT_FADE_NONE : HERO_LEFT_FADE_MASK,
              transition: HERO_LEFT_FADE_TRANSITION,
              transform: "translateZ(0)",
            }}
          >
            <img
              src={cover}
              alt=""
              className="w-full h-full object-cover"
              style={{
                maskImage: HERO_BOTTOM_FADE_MASK,
                WebkitMaskImage: HERO_BOTTOM_FADE_MASK,
                transform: "translateZ(0)",
              }}
            />
          </div>

          <div className="absolute inset-x-0 bottom-0 z-10 px-8 pb-8">
            <div className="min-w-0 space-y-2.5">
              <h1
                className="text-[32px] font-bold tracking-[-0.03em] leading-tight line-clamp-2 select-text cursor-text text-white"
                style={{ textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}
              >
                {detail.name}
              </h1>

              <div
                className="flex flex-wrap items-center gap-4 text-[13.5px] text-white/80"
                style={{ textShadow: "0 1px 12px rgba(0,0,0,0.55)" }}
              >
                <span className="inline-flex items-center gap-2">
                  {detail.creatorAvatar && (
                    <img
                      src={resizeCover(detail.creatorAvatar, 64)}
                      alt=""
                      className="w-5 h-5 rounded-full object-cover ring-1 ring-white/30"
                    />
                  )}
                  <span className="font-semibold select-text cursor-text text-white">
                    {detail.creatorName}
                  </span>
                </span>
                <span className="tabular-nums">
                  {t("common.songsCount", { count: detail.trackCount })}
                </span>
                {detail.playCount > 0 && (
                  <span className="tabular-nums">
                    {t("common.playCount", {
                      count: formatPlayCount(detail.playCount),
                    })}
                  </span>
                )}
              </div>

              {detail.description && (
                <p className="text-[13.5px] leading-relaxed line-clamp-2 max-w-[680px] select-text cursor-text text-white/75">
                  {detail.description}
                </p>
              )}

              {heroActions}
            </div>
          </div>
        </div>
      ) : (
        <div className="relative px-8 pt-3 pb-8">
          <div className="relative z-10 max-w-[1360px] mx-auto flex flex-col sm:flex-row sm:items-end gap-8">
            <div className="relative w-[228px] h-[228px] shrink-0">
              {ambientThumb && (
                <img
                  src={ambientThumb}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full object-cover rounded-[20px] translate-y-4 scale-[0.92] blur-xl opacity-48 pointer-events-none"
                />
              )}
              <div className="am-cover-hairline relative z-10 w-full h-full rounded-[18px] overflow-hidden bg-[var(--bg-card)] shadow-[0_14px_34px_-12px_rgba(0,0,0,0.42)]">
                <img
                  src={cover}
                  alt={detail.name}
                  className="w-full h-full object-cover"
                />
              </div>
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
                <span className="tabular-nums">
                  {t("common.songsCount", { count: detail.trackCount })}
                </span>
                {detail.playCount > 0 && (
                  <span className="tabular-nums">
                    {t("common.playCount", {
                      count: formatPlayCount(detail.playCount),
                    })}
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

              {heroActions}
            </div>
          </div>
        </div>
      )}

      <div className="px-6 max-w-[1360px] mx-auto">
        {detail.tracks.length > 0 && (
          <div className="flex items-center justify-between gap-4 px-3.5 pb-3">
            <div
              className="relative flex items-center h-[34px] w-[300px] px-3"
              style={{
                borderLeft: "1px solid var(--lg-inset-border)",
              }}
            >
              <Search
                className="w-3.5 h-3.5 shrink-0 mr-2"
                style={{ color: "var(--text-tertiary)" }}
              />
              <input
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") setQuery("");
                }}
                placeholder={t("playlist.searchPlaceholder")}
                aria-label={t("playlist.searchAria")}
                className="am-no-focus-ring w-full bg-transparent border-0 outline-none text-[13px] placeholder:text-[var(--text-tertiary)] select-text"
                style={{ color: "var(--text-primary)" }}
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label={t("nav.clearSearch")}
                  className="p-0.5 rounded-full hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer transition-colors duration-150"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <span
              className="text-[12px] tabular-nums"
              style={{
                color: hasQuery
                  ? "var(--text-secondary)"
                  : "var(--text-tertiary)",
              }}
            >
              {hasQuery
                ? t("common.resultsCount", { count: filteredTracks.length })
                : savingAction === "reorder"
                  ? t("playlist.savingOrder")
                  : savingAction === "remove"
                    ? t("playlist.removingTrack")
                    : canReorderPlaylist
                      ? t("playlist.dragToReorder")
                      : t("playlist.orderedByPlaylist")}
            </span>
          </div>
        )}
        {hasQuery && filteredTracks.length === 0 ? (
          <div
            className="py-16 text-center text-[14px]"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("playlist.noMatches", { query: query.trim() })}
          </div>
        ) : (
          <TrackList
            tracks={filteredTracks}
            sourcePlaylistId={detail.id}
            reorderable={
              canReorderPlaylist && !hasQuery && !playlistSaving && !loading
            }
            onReorder={handleReorder}
            onRemoveFromPlaylist={
              canRemoveFromPlaylist && !playlistSaving
                ? handleRemoveTrack
                : undefined
            }
          />
        )}
      </div>
    </div>
  );
}
