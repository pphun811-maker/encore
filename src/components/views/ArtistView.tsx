import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Loader2, Shuffle } from "lucide-react";
import { t as i18nT, useI18n } from "../../i18n";
import {
  amAlbumWallKey,
  getDensityPreset,
  ncmAlbumWallKey,
  qqAlbumWallKey,
} from "../../lib/albumWall";
import {
  extractCoverPalette,
  type CoverPalette,
} from "../../lib/coverPalette";
import { formatArtists, resizeCover } from "../../lib/format";
import { SOLID_CAPSULE_GLOSS } from "../../lib/solidCapsuleGloss";
import { useRouteAmbient } from "../../hooks/useRouteAmbient";
import { useFullBleedHeroExpand } from "../../hooks/useFullBleedHeroExpand";
import { api, isTauriRuntime } from "../../lib/tauri";
import { getTrackUid } from "../../lib/track";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type { AlbumSummary, ArtistDetail, Track, TrackOrigin } from "../../types/music";
import { AlbumWallCard } from "../AlbumWallCard";
import { CapsuleTabs } from "../CapsuleTabs";
import { AmPlayIcon } from "../AppleMusicIcons";
import { HeroCenterTitle } from "../HeroCenterTitle";
import { ListSearchBox } from "../ListSearchBox";
import { TrackList } from "../TrackList";

interface ArtistViewProps {
  artistId: number;
  source?: "ncm" | "qq" | "am";
  artistMid?: string;
}

type ArtistTab = "songs" | "albums" | "about";

// 固定按专辑墙第 11 档（大封面）的样式展示，一行 4 张，标题始终可见。
const ARTIST_ALBUM_PRESET = getDensityPreset(10);
const ARTIST_ALBUM_COLUMNS = 4;
const ARTIST_ALBUM_PAGE_SIZE = 12;
const ARTIST_ALBUM_CARD_STYLE = {
  width: "100%",
  borderRadius: `${ARTIST_ALBUM_PRESET.radius}px`,
} as const;

interface ArtistAlbumsCacheEntry {
  albums: AlbumSummary[];
  nextOffset: number;
  hasMore: boolean;
}

// 离开歌手页（例如打开专辑再返回）时保留标签页与已加载的专辑进度（带上限防内存增长）。
const ARTIST_ALBUMS_CACHE_LIMIT = 20;
const ARTIST_TAB_CACHE_LIMIT = 60;
const artistAlbumsCache = new Map<string, ArtistAlbumsCacheEntry>();
const artistTabCache = new Map<string, ArtistTab>();

function writeArtistAlbumsCache(key: string, entry: ArtistAlbumsCacheEntry) {
  if (artistAlbumsCache.has(key)) artistAlbumsCache.delete(key);
  artistAlbumsCache.set(key, entry);
  while (artistAlbumsCache.size > ARTIST_ALBUMS_CACHE_LIMIT) {
    const oldest = artistAlbumsCache.keys().next().value;
    if (oldest === undefined) break;
    artistAlbumsCache.delete(oldest);
  }
}

function writeArtistTabCache(key: string, tab: ArtistTab) {
  if (artistTabCache.has(key)) artistTabCache.delete(key);
  artistTabCache.set(key, tab);
  while (artistTabCache.size > ARTIST_TAB_CACHE_LIMIT) {
    const oldest = artistTabCache.keys().next().value;
    if (oldest === undefined) break;
    artistTabCache.delete(oldest);
  }
}

/* Extend the full-bleed hero 12px left beneath the sidebar (x = 252 -> 264) and
 * feather with a fixed-pixel 0px -> 18px 11-stop S curve (x = 252 -> 270). The
 * handoff continues 6px past the sidebar edge while staying 10px before the
 * navigation buttons. */
const HERO_LEFT_FADE_MASK =
  "linear-gradient(to right, transparent 0px, rgba(0,0,0,0.028) 1.8px, rgba(0,0,0,0.104) 3.6px, rgba(0,0,0,0.216) 5.4px, rgba(0,0,0,0.352) 7.2px, rgba(0,0,0,0.5) 9px, rgba(0,0,0,0.648) 10.8px, rgba(0,0,0,0.784) 12.6px, rgba(0,0,0,0.896) 14.4px, rgba(0,0,0,0.972) 16.2px, black 18px)";
const HERO_LEFT_FADE_NONE =
  "linear-gradient(to right, transparent 0px, rgba(0,0,0,0.028) 0px, rgba(0,0,0,0.104) 0px, rgba(0,0,0,0.216) 0px, rgba(0,0,0,0.352) 0px, rgba(0,0,0,0.5) 0px, rgba(0,0,0,0.648) 0px, rgba(0,0,0,0.784) 0px, rgba(0,0,0,0.896) 0px, rgba(0,0,0,0.972) 0px, black 0px)";
const HERO_BOTTOM_FADE_MASK =
  "linear-gradient(to bottom, black 0%, black 70%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.028)) 73%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.104)) 76%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.216)) 79%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.352)) 82%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.5)) 85%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.648)) 88%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.784)) 91%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.896)) 94%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.972)) 97%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1))) 100%)";
const HERO_LEFT_FADE_TRANSITION =
  "mask-image var(--dur-slower) var(--ease-standard)";

function ArtistSkeleton({ fullBleed }: { fullBleed: boolean }) {
  if (fullBleed) {
    return (
      <div className="pb-10 animate-pulse">
        <div className="relative overflow-hidden -mt-[58px] h-[570px]">
          <div className="absolute inset-0 bg-[var(--bg-card)]/55" />
          <div className="absolute inset-x-0 bottom-0 z-10 px-8 pb-8">
            <div className="min-w-0 space-y-2.5">
              <div className="h-8 w-2/5 max-w-[440px] rounded-lg bg-[var(--bg-card)]" />
              <div className="h-5 w-1/4 max-w-[280px] rounded-md bg-[var(--bg-card)]" />
              <div className="flex gap-3 pt-2.5">
                <div className="h-10 w-28 rounded-full bg-[var(--bg-card)]" />
                <div className="h-10 w-32 rounded-full bg-[var(--bg-card)]" />
              </div>
            </div>
          </div>
        </div>
        <div className="px-8 pt-6 max-w-[1360px] mx-auto">
          <div className="h-9 w-56 rounded-full bg-[var(--bg-card)]/70" />
          <div className="space-y-2 mt-6">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-14 rounded-[14px] bg-[var(--bg-card)]/65"
              />
            ))}
          </div>
        </div>
      </div>
    );
  }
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

export function ArtistView({
  artistId,
  source = "ncm",
  artistMid,
}: ArtistViewProps) {
  const { t } = useI18n();
  const isQq = source === "qq";
  const isAm = source === "am";
  const artistCacheKey = isAm
    ? `am:${artistMid || artistId}`
    : isQq
      ? `qq:${artistMid || artistId}`
      : `ncm:${artistId}`;
  const [detail, setDetail] = useState<ArtistDetail | null>(null);
  const [palette, setPalette] = useState<CoverPalette | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [activeTab, setActiveTab] = useState<ArtistTab>(
    () => artistTabCache.get(artistCacheKey) ?? "songs",
  );
  const [quickPlayingAlbumId, setQuickPlayingAlbumId] = useState<number | null>(
    null,
  );
  const [albums, setAlbums] = useState<AlbumSummary[]>(
    () => artistAlbumsCache.get(artistCacheKey)?.albums ?? [],
  );
  const [albumsLoading, setAlbumsLoading] = useState(false);
  const [albumsError, setAlbumsError] = useState("");
  const [songQuery, setSongQuery] = useState("");
  const [allSongs, setAllSongs] = useState<Track[] | null>(null);
  const [allSongsLoading, setAllSongsLoading] = useState(false);
  const [allSongsError, setAllSongsError] = useState("");
  const allSongsLoadingRef = useRef(false);
  const songsRequestIdRef = useRef(0);
  const albumsRef = useRef<AlbumSummary[]>(albums);
  const albumOffsetRef = useRef(0);
  const albumHasMoreRef = useRef(true);
  const albumLoadingRef = useRef(false);
  const albumRequestIdRef = useRef(0);
  const albumsSentinelRef = useRef<HTMLDivElement | null>(null);

  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setRoute = useUiStore((s) => s.setRoute);
  const openAlbumMenu = useUiStore((s) => s.openAlbumMenu);
  const setPageHeader = useUiStore((s) => s.setPageHeader);
  const artistHeroStyle = useUiStore((s) => s.settings.artistHeroStyle);
  const { heroRef, stickyRef, expanded } = useFullBleedHeroExpand(
    artistHeroStyle === "full" && !loading && !!detail,
  );
  const [heroShowName, setHeroShowName] = useState(false);
  useEffect(() => {
    if (!expanded) setHeroShowName(false);
  }, [expanded]);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const showToast = useUiStore((s) => s.showToast);

  const artistOriginBase = useMemo<TrackOrigin>(
    () =>
      isAm
        ? {
            kind: "artist",
            id: detail?.id ?? artistId,
            source: "am",
            mid: artistMid || detail?.mid,
          }
        : isQq
          ? {
              kind: "artist",
              id: detail?.id ?? artistId,
              source: "qq",
              mid: artistMid || detail?.mid,
            }
          : { kind: "artist", id: detail?.id ?? artistId, source: "ncm" },
    [artistId, artistMid, detail?.id, detail?.mid, isAm, isQq],
  );

  const artistListOrigin = useMemo<TrackOrigin>(() => {
    const trimmed = songQuery.trim();
    return trimmed
      ? { ...artistOriginBase, artistQuery: trimmed }
      : artistOriginBase;
  }, [artistOriginBase, songQuery]);

  const matchingLocate = useUiStore((s) => {
    const req = s.pendingLocate;
    if (!req || req.origin.kind !== "artist") return null;
    if ((req.origin.source ?? "ncm") !== source) return null;
    if (isAm || isQq) {
      return (req.origin.mid || "") === (artistMid || "") ? req : null;
    }
    return req.origin.id === artistId ? req : null;
  });

  useEffect(() => {
    setActiveTab(artistTabCache.get(artistCacheKey) ?? "songs");
    setSongQuery("");
    setAllSongs(null);
    setAllSongsLoading(false);
    setAllSongsError("");
    allSongsLoadingRef.current = false;
    songsRequestIdRef.current++;
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }
    if (isAm && !artistMid) {
      setLoading(false);
      setError(i18nT("artist.amMissingId"));
      return;
    }
    if (isQq && !artistMid) {
      setLoading(false);
      setError("缺少 QQ 音乐歌手标识");
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    setPalette(null);
    const req = isAm
      ? api.amArtistDetail(artistMid!)
      : isQq
        ? api.qqArtistDetail(artistMid!)
        : api.ncmArtistDetail(artistId);
    void req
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
  }, [artistId, artistMid, isQq, isAm, artistCacheKey]);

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

  const loadNextAlbumPage = async () => {
    if (
      !isTauriRuntime() ||
      albumLoadingRef.current ||
      !albumHasMoreRef.current
    ) {
      return;
    }
    albumLoadingRef.current = true;
    setAlbumsLoading(true);
    setAlbumsError("");
    const requestId = albumRequestIdRef.current;
    const offset = albumOffsetRef.current;
    try {
      const page = isAm
        ? await api.amArtistAlbums(
            artistMid || detail?.mid || "",
            ARTIST_ALBUM_PAGE_SIZE,
            offset,
          )
        : isQq
          ? await api.qqArtistAlbums(
              artistMid || detail?.mid || "",
              offset,
              ARTIST_ALBUM_PAGE_SIZE,
            )
          : await api.ncmArtistAlbums(artistId, offset, ARTIST_ALBUM_PAGE_SIZE);
      if (requestId !== albumRequestIdRef.current) return;
      const combined =
        offset === 0 ? page.albums : [...albumsRef.current, ...page.albums];
      albumsRef.current = combined;
      albumOffsetRef.current = offset + page.albums.length;
      albumHasMoreRef.current =
        page.hasMore &&
        page.albums.length > 0 &&
        albumOffsetRef.current < page.total;
      setAlbums(combined);
      writeArtistAlbumsCache(artistCacheKey, {
        albums: combined,
        nextOffset: albumOffsetRef.current,
        hasMore: albumHasMoreRef.current,
      });
      setAlbumsLoading(false);
    } catch (err) {
      if (requestId !== albumRequestIdRef.current) return;
      albumHasMoreRef.current = false;
      setAlbumsError(String(err));
      setAlbumsLoading(false);
    } finally {
      if (requestId === albumRequestIdRef.current) {
        albumLoadingRef.current = false;
      }
    }
  };
  const loadNextAlbumRef = useRef<() => void>(() => {});
  loadNextAlbumRef.current = () => {
    void loadNextAlbumPage();
  };

  useEffect(() => {
    if (activeTab !== "albums" || !detail) return;
    const requestId = ++albumRequestIdRef.current;
    albumLoadingRef.current = false;
    setAlbumsError("");
    const cached = artistAlbumsCache.get(artistCacheKey);
    if (cached) {
      albumsRef.current = cached.albums;
      albumOffsetRef.current = cached.nextOffset;
      albumHasMoreRef.current = cached.hasMore;
      setAlbums(cached.albums);
      setAlbumsLoading(false);
      return () => {
        if (albumRequestIdRef.current === requestId) {
          albumRequestIdRef.current++;
        }
      };
    }
    albumsRef.current = [];
    albumOffsetRef.current = 0;
    albumHasMoreRef.current = true;
    setAlbums([]);
    void loadNextAlbumPage();
    return () => {
      if (albumRequestIdRef.current === requestId) {
        albumRequestIdRef.current++;
      }
    };
  }, [activeTab, artistCacheKey, detail]);

  useEffect(() => {
    if (activeTab !== "albums" || !detail) return;
    const el = albumsSentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          loadNextAlbumRef.current();
        }
      },
      { rootMargin: "200px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeTab, artistId, detail, albums.length]);

  useEffect(() => {
    if (
      isAm ||
      !songQuery.trim() ||
      allSongs !== null ||
      allSongsLoadingRef.current ||
      allSongsError ||
      !isTauriRuntime()
    ) {
      return;
    }
    const requestId = ++songsRequestIdRef.current;
    allSongsLoadingRef.current = true;
    setAllSongsLoading(true);
    const req = isQq
      ? api.qqArtistSongs(artistMid || detail?.mid || "")
      : api.ncmArtistSongs(artistId);
    void req
      .then((songs) => {
        if (requestId !== songsRequestIdRef.current) return;
        allSongsLoadingRef.current = false;
        setAllSongs(songs);
        setAllSongsLoading(false);
      })
      .catch((err) => {
        if (requestId !== songsRequestIdRef.current) return;
        allSongsLoadingRef.current = false;
        setAllSongsError(String(err));
        setAllSongsLoading(false);
      });
  }, [songQuery, artistId, artistMid, detail?.mid, isQq, isAm, allSongs, allSongsError]);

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
          ? () =>
              playTrackList(
                detail.hotSongs,
                0,
                false,
                null,
                {
                  type: "artist",
                  id: detail.id,
                },
                artistOriginBase,
              )
          : undefined,
    });
    return () => setPageHeader(null);
  }, [artistOriginBase, detail, playTrackList, setPageHeader]);

  useRouteAmbient(detail?.picUrl, palette?.fromImage ? palette.deep : null);

  const hasSongQuery = songQuery.trim().length > 0;
  const filteredSongs = useMemo(() => {
    if (!hasSongQuery) return detail?.hotSongs ?? [];
    const keyword = songQuery.trim().toLowerCase();
    const source = allSongs ?? [];
    return source.filter((track) => {
      const haystack = [track.name, formatArtists(track), track.album.name]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [hasSongQuery, songQuery, detail?.hotSongs, allSongs]);

  const handleSelectTab = (tab: ArtistTab) => {
    setActiveTab(tab);
    writeArtistTabCache(artistCacheKey, tab);
  };

  useEffect(() => {
    if (!matchingLocate || loading) return;
    if (error || !detail) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(i18nT("menu.locateSourceUnavailable"));
      return;
    }
    if (activeTab !== "songs") {
      setActiveTab("songs");
      writeArtistTabCache(artistCacheKey, "songs");
      return;
    }
    const matchesTarget = (tr: Track) =>
      getTrackUid(tr) === matchingLocate.trackUid ||
      tr.id === matchingLocate.trackId;

    const inHotSongs = detail.hotSongs.some(matchesTarget);
    if (inHotSongs) {
      if (songQuery.trim() && !filteredSongs.some(matchesTarget)) {
        setSongQuery("");
      }
      return;
    }

    // Track is outside hotSongs (e.g. played from artist-wide song search).
    if (isAm) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(i18nT("menu.locateTrackNotFound"));
      return;
    }

    const fallbackQuery =
      (matchingLocate.origin.kind === "artist"
        ? matchingLocate.origin.artistQuery?.trim()
        : "") || matchingLocate.trackName.trim();

    if (!songQuery.trim() && fallbackQuery) {
      setSongQuery(fallbackQuery);
      return;
    }
    if (allSongsLoading) return;
    if (allSongsError) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(i18nT("menu.locateSourceUnavailable"));
      return;
    }
    if (allSongs !== null) {
      if (!allSongs.some(matchesTarget)) {
        useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
        showToast(i18nT("menu.locateTrackNotFound"));
        return;
      }
      if (
        !filteredSongs.some(matchesTarget) &&
        matchingLocate.trackName.trim() &&
        songQuery.trim() !== matchingLocate.trackName.trim()
      ) {
        setSongQuery(matchingLocate.trackName.trim());
      }
    }
  }, [
    matchingLocate,
    loading,
    error,
    detail,
    activeTab,
    artistCacheKey,
    songQuery,
    filteredSongs,
    isAm,
    allSongs,
    allSongsLoading,
    allSongsError,
    showToast,
  ]);

  const quickPlayingAlbumIdRef = useRef<number | null>(quickPlayingAlbumId);
  quickPlayingAlbumIdRef.current = quickPlayingAlbumId;
  const detailRef = useRef<ArtistDetail | null>(detail);
  detailRef.current = detail;
  const albumByKeyRef = useRef<Map<string, AlbumSummary>>(new Map());
  albumByKeyRef.current = useMemo(() => {
    const map = new Map<string, AlbumSummary>();
    for (const al of albums) map.set(String(al.id), al);
    return map;
  }, [albums]);

  const handleQuickPlayAlbum = useCallback(
    async (albumId: number, albumMid?: string) => {
      if (!isTauriRuntime() || quickPlayingAlbumIdRef.current === albumId) return;
      setQuickPlayingAlbumId(albumId);
      try {
        const album =
          isAm && albumMid
            ? await api.amAlbumDetail(albumMid)
            : isQq && albumMid
              ? await api.qqAlbumDetail(albumMid)
              : await api.ncmAlbumDetail(albumId);
        if (album.tracks.length > 0) {
          const albumOrigin: TrackOrigin =
            isAm && albumMid
              ? { kind: "album", id: albumId, source: "am", mid: albumMid }
              : isQq && albumMid
                ? { kind: "album", id: albumId, source: "qq", mid: albumMid }
                : { kind: "album", id: albumId, source: "ncm" };
          playTrackList(
            album.tracks,
            0,
            false,
            null,
            {
              type: "album",
              id: albumId,
            },
            albumOrigin,
          );
        } else {
          showToast(t("artist.albumNoPlayable"));
        }
      } catch {
        showToast(t("artist.albumLoadFailed"));
      } finally {
        setQuickPlayingAlbumId((cur) => (cur === albumId ? null : cur));
      }
    },
    [isQq, isAm, playTrackList, showToast, t],
  );

  const openArtistAlbumMenuByKey = useCallback(
    (
      cardKey: string | undefined,
      x: number,
      y: number,
      hold: boolean,
      triggerEl?: HTMLElement | null,
    ) => {
      const curDetail = detailRef.current;
      if (!cardKey || !curDetail) return;
      const al = albumByKeyRef.current.get(cardKey);
      if (!al) return;
      const alIsAm = isAm || al.source === "am";
      const alIsQq = !alIsAm && (isQq || al.source === "qq");
      openAlbumMenu({
        x,
        y,
        key: alIsAm && al.mid
          ? amAlbumWallKey(al.mid)
          : alIsQq && al.mid
            ? qqAlbumWallKey(al.mid)
            : ncmAlbumWallKey(al.id),
        source: alIsAm ? "am" : alIsQq ? "qq" : "ncm",
        ncmId: alIsAm || alIsQq ? undefined : al.id,
        qqMid: alIsQq ? al.mid : undefined,
        amMid: alIsAm ? al.mid : undefined,
        name: al.name,
        artists: [
          {
            id: curDetail.id,
            name: al.artistName || curDetail.name,
            mid: curDetail.mid,
          },
        ],
        picUrl: al.picUrl,
        size: al.size,
        publishTime: al.publishTime > 0 ? al.publishTime : null,
        surface: "catalog",
        hold,
        triggerEl,
      });
    },
    [isQq, isAm, openAlbumMenu],
  );

  const handleAlbumCardOpen = useCallback(
    (cardKey?: string) => {
      if (!cardKey) return;
      const al = albumByKeyRef.current.get(cardKey);
      const id = Number(cardKey);
      if (isAm && al?.mid) {
        setRoute({ kind: "album", id: al.id, source: "am", mid: al.mid });
      } else if (isQq && al?.mid) {
        setRoute({ kind: "album", id: al.id, source: "qq", mid: al.mid });
      } else if (Number.isFinite(id) && id > 0) {
        setRoute({ kind: "album", id });
      }
    },
    [isQq, isAm, setRoute],
  );

  const handleAlbumCardQuickPlay = useCallback(
    (cardKey?: string) => {
      if (!cardKey) return;
      const al = albumByKeyRef.current.get(cardKey);
      const id = Number(cardKey);
      if (Number.isFinite(id) && id > 0) {
        void handleQuickPlayAlbum(id, al?.mid);
      }
    },
    [handleQuickPlayAlbum],
  );

  const handleAlbumCardMore = useCallback(
    (rect: DOMRect, cardKey?: string, triggerEl?: HTMLElement | null) => {
      openArtistAlbumMenuByKey(
        cardKey,
        rect.right,
        rect.bottom + 4,
        false,
        triggerEl,
      );
    },
    [openArtistAlbumMenuByKey],
  );

  const handleAlbumCardPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, cardKey?: string) => {
      if (e.button !== 2) return;
      e.preventDefault();
      e.stopPropagation();
      openArtistAlbumMenuByKey(cardKey, e.clientX, e.clientY, true);
    },
    [openArtistAlbumMenuByKey],
  );

  if (loading) {
    return <ArtistSkeleton fullBleed={artistHeroStyle === "full"} />;
  }

  if (error || !detail) {
    return (
      <div className="py-20 text-center text-[14px] text-[var(--text-secondary)]">
        {error || t("artist.loadFailed")}
      </div>
    );
  }

  const isFullBleedHero = artistHeroStyle === "full";
  const avatar = resizeCover(detail.picUrl, isFullBleedHero ? 1080 : 500);
  const ambientThumb = resizeCover(detail.picUrl, 64);
  const albumCount = detail.albumSize > 0 ? detail.albumSize : albums.length;

  const heroButtons = (
                <div className="flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    disabled={detail.hotSongs.length === 0}
                    onClick={() =>
                      playTrackList(
                        detail.hotSongs,
                        0,
                        false,
                        null,
                        {
                          type: "artist",
                          id: detail.id,
                        },
                        artistOriginBase,
                      )
                    }
                    className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-[var(--accent-ink)] disabled:opacity-40 cursor-pointer"
                    style={{
                      background:
                        "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
                      boxShadow:
                        "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px var(--accent-glow)",
                    }}
                  >
                    <AmPlayIcon className="w-4 h-4" />
                    <span>{t("common.playAll")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={detail.hotSongs.length === 0}
                    onClick={() =>
                      playShuffled(
                        detail.hotSongs,
                        null,
                        {
                          type: "artist",
                          id: detail.id,
                        },
                        artistOriginBase,
                      )
                    }
                    className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                    style={{
                      ...SOLID_CAPSULE_GLOSS,
                      color: "var(--accent)",
                    }}
                  >
                    <Shuffle className="w-4 h-4" />
                    <span>{t("common.shuffle")}</span>
                  </button>
                </div>
  );

  return (
    <div className="pb-8">
      {/* Apple Music Seamless Artist Hero + Top Tab Bar */}
      {isFullBleedHero ? (
        <>
          <div
            ref={heroRef}
            className={`relative overflow-hidden -mt-[58px] am-hero-expand${
              expanded ? " cursor-pointer" : ""
            }`}
            onClick={
              expanded ? () => setHeroShowName((value) => !value) : undefined
            }
            style={{
              height: "570px",
              marginLeft: sidebarCollapsed ? 0 : -12,
              transition:
                "height var(--dur-slower) var(--ease-emphasized), margin-left var(--dur-slower) var(--ease-standard)",
            }}
          >
            <div
              aria-hidden="true"
              className="absolute inset-0"
              style={{
                maskImage: sidebarCollapsed
                  ? HERO_LEFT_FADE_NONE
                  : HERO_LEFT_FADE_MASK,
                WebkitMaskImage: sidebarCollapsed
                  ? HERO_LEFT_FADE_NONE
                  : HERO_LEFT_FADE_MASK,
                transition: HERO_LEFT_FADE_TRANSITION,
                transform: "translateZ(0)",
              }}
            >
              <div
                className="am-hero-cover-layer"
                style={{
                  maskImage: HERO_BOTTOM_FADE_MASK,
                  WebkitMaskImage: HERO_BOTTOM_FADE_MASK,
                }}
              >
                <img
                  src={avatar}
                  alt=""
                  data-hero-cover="true"
                  draggable={false}
                  className="am-hero-cover"
                />
              </div>
            </div>

            <div
              className="pointer-events-none absolute inset-y-0 right-0"
              style={{
                left: sidebarCollapsed ? 0 : 12,
                transition: "left var(--dur-slower) var(--ease-standard)",
              }}
            >
              <HeroCenterTitle
                text={detail.name}
                active={expanded}
                showLiveLyric
                showName={heroShowName}
              />
            </div>

            <div
              ref={stickyRef}
              className="am-hero-sticky absolute inset-x-0 bottom-0 z-10 px-8 pb-6"
              style={{ bottom: "0px" }}
            >
              <div
                className={
                  sidebarCollapsed
                    ? "min-w-0 transition-[padding-left]"
                    : "min-w-0 pl-[12px] transition-[padding-left]"
                }
                style={{
                  transitionDuration: "var(--dur-slower)",
                  transitionTimingFunction: "var(--ease-standard)",
                }}
              >
                <h1
                  className="text-[32px] font-bold tracking-[-0.03em] leading-tight line-clamp-2 select-text cursor-text text-white"
                  style={{ textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}
                >
                  {detail.name}
                </h1>

                {detail.aliases.length > 0 && (
                  <div className="am-hero-details mt-2.5 mb-2.5">
                    <div className="min-h-0 overflow-hidden">
                      <p
                        className="text-[13.5px] truncate select-text cursor-text text-white/80"
                        style={{ textShadow: "0 1px 12px rgba(0,0,0,0.55)" }}
                      >
                        {detail.aliases.join(" / ")}
                      </p>
                    </div>
                  </div>
                )}

                <div className="am-hero-details">
                  <div className="min-h-0 overflow-hidden px-6 pb-5 -mx-6 -mb-5">
                    {heroButtons}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="relative px-8 pt-1">
            <div className="relative z-10 max-w-[1360px] mx-auto">
              <CapsuleTabs
                items={[
                  { id: "songs", label: t("artist.tabSongs") },
                  {
                    id: "albums",
                    label: t("artist.tabAlbums"),
                    count: albumCount,
                  },
                  { id: "about", label: t("artist.tabAbout") },
                ]}
                value={activeTab}
                onChange={handleSelectTab}
                ariaLabel={t("artist.tabsAria")}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="relative px-8 pt-3">
          <div className="relative z-10 max-w-[1360px] mx-auto">
            <div className="flex flex-col sm:flex-row sm:items-center gap-8 pb-7">
              <div className="relative w-[176px] h-[176px] shrink-0">
                {ambientThumb && (
                  <img
                    src={ambientThumb}
                    alt=""
                    aria-hidden="true"
                    className="absolute inset-0 w-full h-full object-cover rounded-full translate-y-4 scale-[0.92] blur-xl opacity-48 pointer-events-none"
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

                {heroButtons}
              </div>
            </div>

            <CapsuleTabs
              items={[
                { id: "songs", label: t("artist.tabSongs") },
                {
                  id: "albums",
                  label: t("artist.tabAlbums"),
                  count: albumCount,
                },
                { id: "about", label: t("artist.tabAbout") },
              ]}
              value={activeTab}
              onChange={handleSelectTab}
              ariaLabel={t("artist.tabsAria")}
            />
          </div>
        </div>
      )}

      {/* Tab Content */}
      <div className="max-w-[1360px] mx-auto">
        {activeTab === "songs" && (
          <section className="px-6 space-y-3 pt-7">
            <div className="flex items-center justify-start gap-4 px-2">
              <ListSearchBox
                value={songQuery}
                onChange={(value) => {
                  setSongQuery(value);
                  if (allSongsError) setAllSongsError("");
                }}
                placeholder={t("artist.searchPlaceholder")}
                ariaLabel={t("artist.searchAria")}
              />
            </div>
            {hasSongQuery && allSongsLoading ? (
              <div
                className="py-12 flex items-center justify-center gap-2 text-[14px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>{t("artist.searching")}</span>
              </div>
            ) : hasSongQuery && allSongsError ? (
              <div
                className="py-12 text-center text-[14px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("artist.loadFailed")}
              </div>
            ) : hasSongQuery && filteredSongs.length === 0 ? (
              <div
                className="py-12 text-center text-[14px]"
                style={{ color: "var(--text-tertiary)" }}
              >
                {t("playlist.noMatches", { query: songQuery.trim() })}
              </div>
            ) : (
              <TrackList
                tracks={filteredSongs}
                playSource={{ type: "artist", id: detail.id }}
                trackOrigin={artistListOrigin}
                locateRequest={matchingLocate}
              />
            )}
          </section>
        )}

        {activeTab === "albums" && (
          <section className="px-8 pt-7">
            {albumsError && albums.length === 0 ? (
              <div
                className="py-16 text-center text-[14px]"
                style={{ color: "var(--text-tertiary)" }}
              >
                {t("artist.loadFailed")}
              </div>
            ) : albums.length === 0 && albumsLoading ? (
              <div
                className="grid w-full"
                style={{
                  gridTemplateColumns: `repeat(${ARTIST_ALBUM_COLUMNS}, minmax(0, 1fr))`,
                  columnGap: `${ARTIST_ALBUM_PRESET.colGap}px`,
                  rowGap: `${ARTIST_ALBUM_PRESET.rowGap}px`,
                }}
              >
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="animate-pulse">
                    <div
                      className="aspect-square bg-[var(--bg-card)]"
                      style={{
                        borderRadius: `${ARTIST_ALBUM_PRESET.radius}px`,
                      }}
                    />
                    <div
                      className="h-3.5 w-3/4 rounded bg-[var(--bg-card)]"
                      style={{ marginTop: `${ARTIST_ALBUM_PRESET.metaTopGap}px` }}
                    />
                    <div
                      className="h-3 w-1/2 rounded bg-[var(--bg-card)]/70"
                      style={{ marginTop: `${ARTIST_ALBUM_PRESET.artistTopGap}px` }}
                    />
                  </div>
                ))}
              </div>
            ) : albums.length === 0 ? (
              <div
                className="py-16 text-center text-[14px]"
                style={{ color: "var(--text-tertiary)" }}
              >
                {t("artist.noAlbums")}
              </div>
            ) : (
              <>
                <div
                  className="grid w-full"
                  style={{
                    gridTemplateColumns: `repeat(${ARTIST_ALBUM_COLUMNS}, minmax(0, 1fr))`,
                    columnGap: `${ARTIST_ALBUM_PRESET.colGap}px`,
                    rowGap: `${ARTIST_ALBUM_PRESET.rowGap}px`,
                  }}
                >
                  {albums.map((al) => (
                    <AlbumWallCard
                      key={al.mid || al.id}
                      cardKey={String(al.id)}
                      ncmAlbumId={
                        isQq || isAm || al.source === "qq" || al.source === "am"
                          ? 0
                          : al.id
                      }
                      name={al.name}
                      artistText={al.artistName || detail.name}
                      picUrl={al.picUrl}
                      preset={ARTIST_ALBUM_PRESET}
                      hideMeta={false}
                      quickPlaying={quickPlayingAlbumId === al.id}
                      className="am-artist-album-card"
                      style={ARTIST_ALBUM_CARD_STYLE}
                      onOpen={handleAlbumCardOpen}
                      onQuickPlay={handleAlbumCardQuickPlay}
                      onMore={handleAlbumCardMore}
                      onPointerDown={handleAlbumCardPointerDown}
                    />
                  ))}
                </div>
                <div
                  ref={albumsSentinelRef}
                  className="h-px w-full"
                  aria-hidden="true"
                />
                {albumsLoading && (
                  <div
                    className="flex items-center justify-center py-6"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    <Loader2 className="w-5 h-5 animate-spin" />
                  </div>
                )}
              </>
            )}
          </section>
        )}

        {activeTab === "about" && (
          <section className="px-8 max-w-[780px] space-y-5 pt-6">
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
