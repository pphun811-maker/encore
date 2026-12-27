import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ChevronRight, Loader2, MoreHorizontal } from "lucide-react";
import { useAnimatedPresence } from "../../hooks/useAnimatedPresence";
import { useI18n } from "../../i18n";
import {
  amAlbumWallKey,
  getDensityPreset,
  ncmAlbumWallKey,
  qqAlbumWallKey,
} from "../../lib/albumWall";
import {
  formatDuration,
  formatPlayCount,
  resizeCover,
} from "../../lib/format";
import { searchLocalLibrary } from "../../lib/librarySearch";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../../lib/motion";
import { recordSearchVisit } from "../../lib/searchHistory";
import { SOLID_CAPSULE_GLOSS } from "../../lib/solidCapsuleGloss";
import { api, isTauriRuntime } from "../../lib/tauri";
import { withTrackOrigin } from "../../lib/trackOrigin";
import { useLocalStore } from "../../store/useLocalStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type {
  AlbumSummary,
  ArtistSummary,
  PlaylistSummary,
  SearchResult,
  Track,
  TrackOrigin,
} from "../../types/music";
import { AlbumWallCard } from "../AlbumWallCard";
import { AlbumWallPlayButton } from "../AlbumWallPlayButton";
import { AmPauseIcon, AmPlayIcon } from "../AppleMusicIcons";
import { ArtistLinks } from "../ArtistLinks";
import { CapsuleTabs } from "../CapsuleTabs";
import { TrackList } from "../TrackList";

interface SearchViewProps {
  keyword: string;
}

type SearchTab = "all" | "local" | "songs" | "artists" | "albums" | "playlists";
type SearchSource = "ncm" | "qq" | "am";

let lastSearchSource: SearchSource = "ncm";

const SEARCH_PAGE_SIZE = 50;
const SEARCH_CACHE_LIMIT = 16;
const SEARCH_ALBUM_PRESET = getDensityPreset(10);
const SEARCH_ALBUM_CARD_STYLE = {
  width: "100%",
  borderRadius: `${SEARCH_ALBUM_PRESET.radius}px`,
} as const;

interface CachedSearchEntry {
  result: SearchResult;
  nonce: number;
}

// 离开搜索页（点进歌手/专辑/歌单再返回）时保留搜索结果与所选标签，避免反复重载。
const SEARCH_TAB_CACHE_LIMIT = 64;
const searchResultCache = new Map<string, CachedSearchEntry>();
const searchTabCache = new Map<string, SearchTab>();

function writeSearchTabCache(key: string, tab: SearchTab) {
  if (searchTabCache.has(key)) searchTabCache.delete(key);
  searchTabCache.set(key, tab);
  while (searchTabCache.size > SEARCH_TAB_CACHE_LIMIT) {
    const oldest = searchTabCache.keys().next().value;
    if (oldest === undefined) break;
    searchTabCache.delete(oldest);
  }
}

function writeSearchCache(key: string, entry: CachedSearchEntry) {
  if (searchResultCache.has(key)) searchResultCache.delete(key);
  searchResultCache.set(key, entry);
  if (searchResultCache.size > SEARCH_CACHE_LIMIT) {
    const oldest = searchResultCache.keys().next().value;
    if (oldest !== undefined) searchResultCache.delete(oldest);
  }
}

/**
 * A few searches are jokes rather than queries. Matched on the keyword with every whitespace
 * character dropped (half-width and full-width alike) and case folded, so "Nuru Po" and
 * "nurupo" land on the same entry.
 */
const SEARCH_EASTER_EGGS: Record<string, string> = {
  nurupo: "Ga!",
  ぬるぽ: "ガッ！",
};

function searchEasterEgg(keyword: string): string | null {
  return SEARCH_EASTER_EGGS[keyword.replace(/\s+/g, "").toLowerCase()] ?? null;
}

type TopMatch =
  | { kind: "artist"; artist: ArtistSummary }
  | { kind: "album"; album: AlbumSummary }
  | { kind: "song"; song: Track };

function pickTopMatch(keyword: string, result: SearchResult): TopMatch | null {
  const q = keyword.trim().toLowerCase();
  const topArtist = result.artists[0];
  const topAlbum = result.albums[0];
  const topSong = result.songs[0];

  if (topArtist) {
    const name = topArtist.name.toLowerCase();
    const aliasMatch = topArtist.aliases.some(
      (a) => a.toLowerCase() === q || a.toLowerCase().includes(q),
    );
    if (name === q || name.startsWith(q) || q.includes(name) || aliasMatch) {
      return { kind: "artist", artist: topArtist };
    }
  }

  if (topAlbum) {
    const name = topAlbum.name.toLowerCase();
    if (name === q || (q.length >= 2 && name.startsWith(q))) {
      return { kind: "album", album: topAlbum };
    }
  }

  if (topSong) {
    return { kind: "song", song: topSong };
  }
  if (topArtist) {
    return { kind: "artist", artist: topArtist };
  }
  if (topAlbum) {
    return { kind: "album", album: topAlbum };
  }
  return null;
}

function SearchSkeleton() {
  return (
    <div className="space-y-8 animate-pulse">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 space-y-3">
          <div className="h-5 w-24 rounded-md bg-[var(--bg-card)]" />
          <div className="h-[196px] rounded-[20px] bg-[var(--bg-card)]/75" />
        </div>
        <div className="lg:col-span-7 space-y-3">
          <div className="h-5 w-20 rounded-md bg-[var(--bg-card)]" />
          <div className="space-y-1.5">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="h-[46px] rounded-[12px] bg-[var(--bg-card)]/65"
              />
            ))}
          </div>
        </div>
      </div>
      <div className="space-y-3">
        <div className="h-5 w-20 rounded-md bg-[var(--bg-card)]" />
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-6">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="space-y-2.5">
              <div className="aspect-square rounded-[16px] bg-[var(--bg-card)]/70" />
              <div className="h-3.5 w-3/4 rounded bg-[var(--bg-card)]" />
              <div className="h-3 w-1/2 rounded bg-[var(--bg-card)]/65" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function SearchSectionHeader({
  title,
  onSeeAll,
}: {
  title: string;
  onSeeAll?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-[19px] font-bold tracking-[-0.025em]">{title}</h2>
      {onSeeAll && (
        <button
          type="button"
          onClick={onSeeAll}
          className="inline-flex items-center gap-0.5 text-[13px] font-medium cursor-pointer transition-colors duration-150 hover:text-[var(--accent)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <span>{t("search.seeAll")}</span>
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
}

function SearchPlaylistCard({
  playlist,
  quickPlaying,
  onOpen,
  onQuickPlay,
}: {
  playlist: PlaylistSummary;
  quickPlaying: boolean;
  onOpen: () => void;
  onQuickPlay: () => void;
}) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const hoverControls = useAnimatedPresence(
    hovered,
    MOTION_MS.quick + MOTION_EXIT_BUFFER_MS,
  );

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHovered(false);
        }
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      className="group text-left cursor-pointer"
    >
      <div className="am-cover-hairline relative aspect-square rounded-[16px] overflow-hidden bg-[var(--bg-card)] shadow-[0_10px_26px_-10px_rgba(0,0,0,0.32)] mb-2.5">
        <img
          src={resizeCover(playlist.coverImgUrl, 400)}
          alt={playlist.name}
          loading="lazy"
          decoding="async"
          className="w-full h-full object-cover group-hover:scale-[1.035] transition-transform duration-300"
        />
        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/18 transition-colors duration-200">
          {hoverControls.mounted && (
            <div
              data-visible={hoverControls.visible ? "true" : "false"}
              className={`am-album-wall-hover-controls absolute inset-0 flex items-end justify-start p-2.5 ${
                hoverControls.visible ? "" : "pointer-events-none"
              }`}
            >
              <AlbumWallPlayButton
                ariaLabel={t("discover.playPlaylistAria", {
                  name: playlist.name,
                })}
                tooltip={t("discover.playPlaylistTitle")}
                loading={quickPlaying}
                onClick={onQuickPlay}
              />
            </div>
          )}
        </div>
      </div>
      <div className="text-[13.5px] font-medium line-clamp-2 group-hover:text-[var(--accent)] transition-colors duration-150">
        {playlist.name}
      </div>
      <div
        className="text-[12px] mt-0.5 truncate flex items-center gap-2"
        style={{ color: "var(--text-secondary)" }}
      >
        <span className="truncate">{playlist.creatorName}</span>
        {playlist.playCount > 0 && (
          <span className="shrink-0 tabular-nums">
            {t("common.playCountShort", {
              count: formatPlayCount(playlist.playCount),
            })}
          </span>
        )}
      </div>
    </div>
  );
}

function SearchArtistCard({
  artist,
  onOpen,
}: {
  artist: ArtistSummary;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const secondary =
    artist.aliases.length > 0
      ? artist.aliases.join(" / ")
      : artist.albumSize > 0 || artist.musicSize > 0
        ? t("search.artistStats", {
            albums: artist.albumSize,
            songs: artist.musicSize,
          })
        : "";

  return (
    <button
      type="button"
      onClick={onOpen}
      className="group flex flex-col items-center text-center cursor-pointer"
    >
      <div className="relative aspect-square w-full rounded-full overflow-hidden bg-[var(--bg-card)] shadow-[0_10px_26px_-10px_rgba(0,0,0,0.32)] mb-3">
        {artist.picUrl ? (
          <img
            src={resizeCover(artist.picUrl, 400)}
            alt={artist.name}
            loading="lazy"
            decoding="async"
            className="w-full h-full object-cover group-hover:scale-[1.035] transition-transform duration-300"
          />
        ) : (
          <div
            className="w-full h-full flex items-center justify-center text-[40px] font-bold text-[var(--accent-ink)]"
            style={{
              background:
                "linear-gradient(145deg, color-mix(in srgb, var(--accent) 90%, transparent), rgba(80,80,90,0.95))",
            }}
          >
            {artist.name.slice(0, 1).toUpperCase()}
          </div>
        )}
        <div className="absolute inset-0 bg-black/0 group-hover:bg-black/14 transition-colors duration-200" />
      </div>
      <div className="text-[14px] font-semibold truncate max-w-full group-hover:text-[var(--accent)] transition-colors duration-150">
        {artist.name}
      </div>
      {secondary && (
        <div
          className="text-[12px] mt-0.5 truncate max-w-full"
          style={{ color: "var(--text-secondary)" }}
        >
          {secondary}
        </div>
      )}
    </button>
  );
}

export function SearchView({ keyword }: SearchViewProps) {
  const { t } = useI18n();
  const normalizedKeyword = keyword.trim().toLowerCase();
  const matchingLocate = useUiStore((s) => {
    const req = s.pendingLocate;
    if (!req || req.origin.kind !== "search") return null;
    return req.origin.keyword.trim().toLowerCase() === normalizedKeyword
      ? req
      : null;
  });
  const [searchSource, setSearchSourceState] = useState<SearchSource>(() => {
    const req = useUiStore.getState().pendingLocate;
    if (
      req?.origin.kind === "search" &&
      req.origin.keyword.trim().toLowerCase() === normalizedKeyword &&
      req.origin.searchSource
    ) {
      lastSearchSource = req.origin.searchSource;
      return req.origin.searchSource;
    }
    return lastSearchSource;
  });
  const setSearchSource = useCallback((next: SearchSource) => {
    lastSearchSource = next;
    setSearchSourceState(next);
  }, []);
  const cacheKey = `${searchSource}:${normalizedKeyword}`;

  const setRoute = useUiStore((s) => s.setRoute);
  const setPageHeader = useUiStore((s) => s.setPageHeader);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);
  const openAlbumMenu = useUiStore((s) => s.openAlbumMenu);
  const showToast = useUiStore((s) => s.showToast);
  // Every submitted search bumps this, a repeat of the same keyword included: the route itself
  // does not change then (so nothing above re-renders), but the query still has to run again.
  const searchNonce = useUiStore((s) => s.searchNonce);

  const activeTrackId = usePlayerStore(
    (s) => s.queue[s.currentIndex]?.id ?? null,
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const playTrackAfterCurrent = usePlayerStore(
    (s) => s.playTrackAfterCurrent,
  );
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const localSnapshot = useLocalStore((s) => s.snapshot);
  const localLoaded = useLocalStore((s) => s.loaded);

  useEffect(() => {
    if (!localLoaded) {
      void useLocalStore.getState().bootstrap();
    }
  }, [localLoaded]);

  const localHits = useMemo(
    () => searchLocalLibrary(keyword, localSnapshot),
    [keyword, localSnapshot],
  );
  const localTotal = localHits.tracks.length + localHits.albums.length;

  const [tab, setTabState] = useState<SearchTab>(() => {
    const req = useUiStore.getState().pendingLocate;
    if (
      req?.origin.kind === "search" &&
      req.origin.keyword.trim().toLowerCase() === normalizedKeyword &&
      req.origin.searchTab
    ) {
      writeSearchTabCache(cacheKey, req.origin.searchTab);
      return req.origin.searchTab;
    }
    return searchTabCache.get(cacheKey) ?? "all";
  });
  const [result, setResult] = useState<SearchResult | null>(() => {
    const cached = searchResultCache.get(cacheKey);
    return cached && cached.nonce === searchNonce ? cached.result : null;
  });
  const [loading, setLoading] = useState(() => {
    const cached = searchResultCache.get(cacheKey);
    return !(cached && cached.nonce === searchNonce);
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [retrySeq, setRetrySeq] = useState(0);
  const [quickPlayingAlbumId, setQuickPlayingAlbumId] = useState<number | null>(
    null,
  );
  const [quickPlayingPlaylistId, setQuickPlayingPlaylistId] = useState<
    number | null
  >(null);

  const setTab = useCallback(
    (next: SearchTab) => {
      setTabState(next);
      writeSearchTabCache(cacheKey, next);
    },
    [cacheKey],
  );

  // Sync restored tab when navigating between different search keywords.
  useEffect(() => {
    const saved = searchTabCache.get(cacheKey) ?? "all";
    setTabState(
      saved === "local" && localLoaded && localTotal === 0 ? "all" : saved,
    );
  }, [cacheKey, localLoaded, localTotal]);

  // Restore search platform & tab when arriving via "定位到来源" (no forced centering).
  useEffect(() => {
    if (!matchingLocate || matchingLocate.origin.kind !== "search") return;
    const targetSource = matchingLocate.origin.searchSource ?? searchSource;
    const targetTab = matchingLocate.origin.searchTab;
    if (matchingLocate.origin.searchSource && targetSource !== searchSource) {
      setSearchSource(targetSource);
    }
    if (targetTab) {
      writeSearchTabCache(`${targetSource}:${normalizedKeyword}`, targetTab);
      setTabState(targetTab);
    }
    useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
  }, [matchingLocate, normalizedKeyword, searchSource, setSearchSource]);

  const searchOrigin = useMemo<TrackOrigin>(
    () => ({
      kind: "search",
      keyword,
      searchSource,
      searchTab: tab,
    }),
    [keyword, searchSource, tab],
  );
  const localTabOrigin = useMemo<TrackOrigin>(
    () => ({
      kind: "search",
      keyword,
      searchSource,
      searchTab: "local",
    }),
    [keyword, searchSource],
  );
  const songsTabOrigin = useMemo<TrackOrigin>(
    () => ({
      kind: "search",
      keyword,
      searchSource,
      searchTab: "songs",
    }),
    [keyword, searchSource],
  );

  const egg = searchEasterEgg(keyword);
  const headingText = egg ?? t("search.heading", { keyword });

  useEffect(() => {
    setPageHeader({ title: headingText });
    return () => setPageHeader(null);
  }, [headingText, setPageHeader]);

  useEffect(() => {
    if (!keyword.trim() || !isTauriRuntime()) {
      setLoading(false);
      return;
    }

    const cached = searchResultCache.get(cacheKey);
    if (cached && cached.nonce === searchNonce && retrySeq === 0) {
      setResult(cached.result);
      setError("");
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError("");
    const req =
      searchSource === "am"
        ? api.amSearch(keyword, Math.min(SEARCH_PAGE_SIZE, 25), 0)
        : searchSource === "qq"
          ? api.qqSearch(keyword, SEARCH_PAGE_SIZE, 0)
          : api.ncmSearch(keyword, SEARCH_PAGE_SIZE, 0);
    void req
      .then((res) => {
        if (!cancelled) {
          writeSearchCache(cacheKey, { result: res, nonce: searchNonce });
          setResult(res);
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
  }, [keyword, searchSource, cacheKey, searchNonce, retrySeq]);

  const albumByKeyRef = useRef<Map<string, AlbumSummary>>(new Map());
  useEffect(() => {
    const map = new Map<string, AlbumSummary>();
    for (const al of result?.albums ?? []) {
      map.set(String(al.id), al);
    }
    albumByKeyRef.current = map;
  }, [result?.albums]);

  const handleQuickPlayAlbum = useCallback(
    async (
      albumId: number,
      albumMid?: string,
      source?: "ncm" | "qq" | "am",
    ) => {
      if (quickPlayingAlbumId === albumId) return;
      setQuickPlayingAlbumId(albumId);
      try {
        const isAm = source === "am" || searchSource === "am";
        const isQq = !isAm && (source === "qq" || searchSource === "qq");
        const detail =
          isAm && albumMid
            ? await api.amAlbumDetail(albumMid)
            : isQq && albumMid
              ? await api.qqAlbumDetail(albumMid)
              : await api.ncmAlbumDetail(albumId);
        if (detail.tracks.length > 0) {
          const albumOrigin: TrackOrigin =
            isAm && albumMid
              ? { kind: "album", id: albumId, source: "am", mid: albumMid }
              : isQq && albumMid
                ? { kind: "album", id: albumId, source: "qq", mid: albumMid }
                : { kind: "album", id: albumId, source: "ncm" };
          playTrackList(
            detail.tracks,
            0,
            false,
            null,
            {
              type: "album",
              id: albumId,
            },
            albumOrigin,
          );
        }
      } catch (err) {
        showToast(String(err));
      } finally {
        setQuickPlayingAlbumId((cur) => (cur === albumId ? null : cur));
      }
    },
    [playTrackList, quickPlayingAlbumId, searchSource, showToast],
  );

  const handleQuickPlayPlaylist = useCallback(
    async (
      playlistId: number,
      source?: "ncm" | "qq" | "am",
      playlistMid?: string,
    ) => {
      if (quickPlayingPlaylistId === playlistId) return;
      setQuickPlayingPlaylistId(playlistId);
      try {
        const isAm = source === "am" || searchSource === "am";
        const isQq = !isAm && (source === "qq" || searchSource === "qq");
        const detail = isAm
          ? await api.amPlaylistDetail(playlistMid || String(playlistId))
          : isQq
            ? await api.qqPlaylistDetail(playlistId)
            : await api.ncmPlaylistDetail(playlistId);
        if (detail.tracks.length > 0) {
          const playlistOrigin: TrackOrigin = isAm
            ? {
                kind: "playlist",
                id: playlistId,
                source: "am",
                mid: playlistMid || String(playlistId),
              }
            : isQq
              ? { kind: "playlist", id: playlistId, source: "qq" }
              : { kind: "playlist", id: playlistId, source: "ncm" };
          playTrackList(
            detail.tracks,
            0,
            false,
            playlistId,
            {
              type: "list",
              id: playlistId,
            },
            playlistOrigin,
          );
        }
      } catch (err) {
        showToast(String(err));
      } finally {
        setQuickPlayingPlaylistId((cur) => (cur === playlistId ? null : cur));
      }
    },
    [playTrackList, quickPlayingPlaylistId, searchSource, showToast],
  );

  const openSearchAlbumMenuByKey = useCallback(
    (
      cardKey: string | undefined,
      x: number,
      y: number,
      hold: boolean,
      triggerEl?: HTMLElement | null,
    ) => {
      if (!cardKey) return;
      const al = albumByKeyRef.current.get(cardKey);
      if (!al) return;
      const alIsAm = al.source === "am" || searchSource === "am";
      const alIsQq = !alIsAm && (al.source === "qq" || searchSource === "qq");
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
        artists: al.artistName ? [{ id: 0, name: al.artistName }] : [],
        picUrl: al.picUrl,
        size: al.size,
        publishTime: al.publishTime > 0 ? al.publishTime : null,
        surface: "catalog",
        hold,
        triggerEl,
      });
    },
    [openAlbumMenu, searchSource],
  );

  const handleAlbumCardOpen = useCallback(
    (cardKey?: string) => {
      if (!cardKey) return;
      const al = albumByKeyRef.current.get(cardKey);
      const id = Number(cardKey);
      if (al && (al.source === "am" || searchSource === "am") && al.mid) {
        setRoute({ kind: "album", id: al.id, source: "am", mid: al.mid });
        return;
      }
      if (al && (al.source === "qq" || searchSource === "qq") && al.mid) {
        setRoute({ kind: "album", id: al.id, source: "qq", mid: al.mid });
        return;
      }
      if (Number.isFinite(id) && id > 0) {
        if (al) {
          recordSearchVisit({
            kind: "album",
            albumId: al.id,
            name: al.name,
            artistName: al.artistName,
            picUrl: al.picUrl,
          });
        }
        setRoute({ kind: "album", id });
      }
    },
    [searchSource, setRoute],
  );

  const handleOpenLocalAlbum = useCallback(
    (cardKey?: string) => {
      if (!cardKey) return;
      const al = localHits.albums.find((a) => a.key === cardKey);
      if (al) {
        recordSearchVisit({
          kind: "local-album",
          albumKey: al.key,
          name: al.name,
          artistName: al.albumArtist,
          picUrl: al.picUrl,
        });
      }
      setRoute({ kind: "local-album", key: cardKey });
    },
    [localHits.albums, setRoute],
  );

  const handleQuickPlayLocalAlbum = useCallback(
    (cardKey?: string) => {
      if (!cardKey || !localSnapshot) return;
      const al = localHits.albums.find((a) => a.key === cardKey);
      if (!al) return;
      const idSet = new Set(al.trackIds);
      const tracks = localSnapshot.tracks.filter((tr) => idSet.has(tr.id));
      if (tracks.length > 0) {
        playTrackList(tracks, 0, false, null, null, {
          kind: "local-album",
          key: cardKey,
        });
      }
    },
    [localHits.albums, localSnapshot, playTrackList],
  );

  const openArtistFromSearch = useCallback(
    (artist: ArtistSummary) => {
      const isAm = artist.source === "am" || searchSource === "am";
      const isQq = !isAm && (artist.source === "qq" || searchSource === "qq");
      if (!isQq && !isAm) {
        recordSearchVisit({
          kind: "artist",
          artistId: artist.id,
          name: artist.name,
          picUrl: artist.picUrl,
        });
      }
      setRoute(
        isAm
          ? { kind: "artist", id: artist.id, source: "am", mid: artist.mid }
          : isQq
            ? { kind: "artist", id: artist.id, source: "qq", mid: artist.mid }
            : { kind: "artist", id: artist.id },
      );
    },
    [searchSource, setRoute],
  );

  const openPlaylistFromSearch = useCallback(
    (pl: PlaylistSummary) => {
      const isAm = pl.source === "am" || searchSource === "am";
      const isQq = !isAm && (pl.source === "qq" || searchSource === "qq");
      if (!isQq && !isAm) {
        recordSearchVisit({
          kind: "playlist",
          playlistId: pl.id,
          name: pl.name,
          picUrl: pl.coverImgUrl,
          trackCount: pl.trackCount,
        });
      }
      setRoute(
        isAm
          ? {
              kind: "playlist",
              id: pl.id,
              source: "am",
              mid: pl.mid || String(pl.id),
            }
          : isQq
            ? { kind: "playlist", id: pl.id, source: "qq" }
            : { kind: "playlist", id: pl.id },
      );
    },
    [searchSource, setRoute],
  );

  const handleAlbumCardQuickPlay = useCallback(
    (cardKey?: string) => {
      if (!cardKey) return;
      const al = albumByKeyRef.current.get(cardKey);
      const id = Number(cardKey);
      if (Number.isFinite(id) && id > 0) {
        void handleQuickPlayAlbum(id, al?.mid, al?.source);
      }
    },
    [handleQuickPlayAlbum],
  );

  const handleAlbumCardMore = useCallback(
    (rect: DOMRect, cardKey?: string, triggerEl?: HTMLElement | null) => {
      openSearchAlbumMenuByKey(
        cardKey,
        rect.right,
        rect.bottom + 4,
        false,
        triggerEl,
      );
    },
    [openSearchAlbumMenuByKey],
  );

  const handleAlbumCardPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, cardKey?: string) => {
      if (e.button !== 2) return;
      e.preventDefault();
      e.stopPropagation();
      openSearchAlbumMenuByKey(cardKey, e.clientX, e.clientY, true);
    },
    [openSearchAlbumMenuByKey],
  );

  const handleLoadMoreSongs = useCallback(async () => {
    if (!result || loadingMore) return;
    if (result.songs.length >= result.totalSongs) return;
    setLoadingMore(true);
    try {
      const next =
        searchSource === "am"
          ? await api.amSearch(
              keyword,
              Math.min(SEARCH_PAGE_SIZE, 25),
              result.songs.length,
            )
          : searchSource === "qq"
            ? await api.qqSearch(keyword, SEARCH_PAGE_SIZE, result.songs.length)
            : await api.ncmSearch(keyword, SEARCH_PAGE_SIZE, result.songs.length);
      setResult((prev) => {
        if (!prev) return prev;
        const seen = new Set(prev.songs.map((s) => `${s.source ?? "ncm"}:${s.sourceId ?? s.id}`));
        const appended = next.songs.filter(
          (s) => !seen.has(`${s.source ?? "ncm"}:${s.sourceId ?? s.id}`),
        );
        const merged: SearchResult = {
          ...prev,
          songs: [...prev.songs, ...appended],
          totalSongs: Math.max(prev.totalSongs, next.totalSongs),
        };
        writeSearchCache(cacheKey, { result: merged, nonce: searchNonce });
        return merged;
      });
    } catch (err) {
      showToast(String(err));
    } finally {
      setLoadingMore(false);
    }
  }, [cacheKey, keyword, loadingMore, result, searchNonce, searchSource, showToast]);

  const topMatch = useMemo(
    () => (result ? pickTopMatch(keyword, result) : null),
    [keyword, result],
  );

  const renderTopMatchCard = () => {
    if (!topMatch) return null;

    if (topMatch.kind === "artist") {
      const { artist } = topMatch;
      const stats =
        artist.albumSize > 0 || artist.musicSize > 0
          ? t("search.artistStats", {
              albums: artist.albumSize,
              songs: artist.musicSize,
            })
          : artist.aliases.join(" / ");

      return (
        <button
          type="button"
          onClick={() => openArtistFromSearch(artist)}
          className="group w-full h-full min-h-[196px] rounded-[20px] p-5 text-left flex flex-col justify-between gap-4 cursor-pointer transition-colors duration-150 hover:bg-[var(--bg-hover)]"
          style={{
            backgroundColor: "var(--bg-card)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-4">
            <div className="w-[84px] h-[84px] rounded-full overflow-hidden shrink-0 bg-[var(--bg-input)] shadow-[0_10px_24px_-10px_rgba(0,0,0,0.35)]">
              {artist.picUrl ? (
                <img
                  src={resizeCover(artist.picUrl, 300)}
                  alt={artist.name}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
                />
              ) : (
                <div
                  className="w-full h-full flex items-center justify-center text-[30px] font-bold text-[var(--accent-ink)]"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  {artist.name.slice(0, 1).toUpperCase()}
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <span
                className="inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold"
                style={{
                  backgroundColor: "var(--bg-input)",
                  color: "var(--text-secondary)",
                }}
              >
                {t("search.artistBadge")}
              </span>
              <div className="text-[22px] font-bold tracking-[-0.025em] truncate group-hover:text-[var(--accent)] transition-colors duration-150">
                {artist.name}
              </div>
              {stats && (
                <div
                  className="text-[12.5px] truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {stats}
                </div>
              )}
            </div>
          </div>
        </button>
      );
    }

    if (topMatch.kind === "album") {
      const { album } = topMatch;
      const openTopAlbum = () => {
        const isAm = album.source === "am" || searchSource === "am";
        const isQq = !isAm && (album.source === "qq" || searchSource === "qq");
        setRoute(
          isAm && album.mid
            ? { kind: "album", id: album.id, source: "am", mid: album.mid }
            : isQq && album.mid
              ? { kind: "album", id: album.id, source: "qq", mid: album.mid }
              : { kind: "album", id: album.id },
        );
      };
      return (
        <div
          role="button"
          tabIndex={0}
          onClick={openTopAlbum}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              openTopAlbum();
            }
          }}
          className="group w-full h-full min-h-[196px] rounded-[20px] p-5 text-left flex flex-col justify-between gap-4 cursor-pointer transition-colors duration-150 hover:bg-[var(--bg-hover)]"
          style={{
            backgroundColor: "var(--bg-card)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          <div className="flex items-center gap-4">
            <div className="am-cover-hairline w-[84px] h-[84px] rounded-[14px] overflow-hidden shrink-0 bg-[var(--bg-input)] shadow-[0_10px_24px_-10px_rgba(0,0,0,0.35)]">
              <img
                src={resizeCover(album.picUrl, 300)}
                alt={album.name}
                loading="lazy"
                decoding="async"
                className="w-full h-full object-cover group-hover:scale-[1.04] transition-transform duration-300"
              />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <span
                className="inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold"
                style={{
                  backgroundColor: "var(--bg-input)",
                  color: "var(--text-secondary)",
                }}
              >
                {t("search.albumBadge")}
              </span>
              <div className="text-[20px] font-bold tracking-[-0.025em] line-clamp-2 group-hover:text-[var(--accent)] transition-colors duration-150">
                {album.name}
              </div>
              {album.artistName && (
                <div
                  className="text-[12.5px] truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {album.artistName}
                </div>
              )}
            </div>
            <AlbumWallPlayButton
              ariaLabel={album.name}
              tooltip={t("discover.playPlaylistTitle")}
              loading={quickPlayingAlbumId === album.id}
              onClick={() => void handleQuickPlayAlbum(album.id, album.mid, album.source)}
            />
          </div>
        </div>
      );
    }

    const { song } = topMatch;
    const isActive = activeTrackId === song.id;
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => {
          if (isActive) {
            togglePlay();
          } else {
            playTrackAfterCurrent(song, searchOrigin);
          }
        }}
        onPointerDown={(e) => {
          if (e.button !== 2) return;
          e.preventDefault();
          e.stopPropagation();
          openTrackMenu({
            x: e.clientX,
            y: e.clientY,
            track: withTrackOrigin(song, searchOrigin),
            playbackMode: "insert-next",
            hold: true,
          });
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            if (isActive) togglePlay();
            else playTrackAfterCurrent(song, searchOrigin);
          }
        }}
        className="group w-full h-full min-h-[196px] rounded-[20px] p-5 text-left flex flex-col justify-between gap-4 cursor-pointer transition-colors duration-150 hover:bg-[var(--bg-hover)]"
        style={{
          backgroundColor: "var(--bg-card)",
          border: "1px solid var(--border-subtle)",
        }}
      >
        <div className="flex items-center gap-4">
          <div className="am-cover-hairline relative w-[84px] h-[84px] rounded-[14px] overflow-hidden shrink-0 bg-[var(--bg-input)] shadow-[0_10px_24px_-10px_rgba(0,0,0,0.35)]">
            <img
              src={resizeCover(song.album.picUrl, 300)}
              alt={song.album.name}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-colors duration-150 flex items-center justify-center">
              <span className="w-9 h-9 rounded-full bg-black/55 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-150">
                {isActive && isPlaying ? (
                  <AmPauseIcon className="w-4 h-4" />
                ) : (
                  <AmPlayIcon className="w-4 h-4 ml-0.5" />
                )}
              </span>
            </div>
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <span
              className="inline-block px-2 py-0.5 rounded-full text-[11px] font-semibold"
              style={{
                backgroundColor: "var(--bg-input)",
                color: "var(--text-secondary)",
              }}
            >
              {t("search.songBadge")}
            </span>
            <div
              className="text-[20px] font-bold tracking-[-0.025em] line-clamp-2 transition-colors duration-150"
              style={{
                color: isActive ? "var(--accent)" : "var(--text-primary)",
              }}
            >
              {song.name}
            </div>
            <div
              className="text-[12.5px] truncate"
              style={{ color: "var(--text-secondary)" }}
              onClick={(e) => e.stopPropagation()}
            >
              <ArtistLinks artists={song.artists} source={song.source ?? searchSource} />
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderLocalSection = (compact: boolean) => {
    if (localTotal === 0) return null;
    const shownAlbums = compact
      ? localHits.albums.slice(0, 4)
      : localHits.albums;
    const shownTracks = compact
      ? localHits.tracks.slice(0, 4)
      : localHits.tracks;

    return (
      <section className="space-y-4">
        <SearchSectionHeader
          title={t("search.sectionLocal")}
          onSeeAll={
            compact &&
            (localHits.tracks.length > shownTracks.length ||
              localHits.albums.length > shownAlbums.length)
              ? () => setTab("local")
              : undefined
          }
        />

        {shownAlbums.length > 0 && (
          <div
            className="grid w-full grid-cols-2 md:grid-cols-4"
            style={{
              columnGap: `${SEARCH_ALBUM_PRESET.colGap}px`,
              rowGap: `${SEARCH_ALBUM_PRESET.rowGap}px`,
            }}
          >
            {shownAlbums.map((al) => (
              <AlbumWallCard
                key={al.key}
                cardKey={al.key}
                name={al.name}
                artistText={al.albumArtist}
                picUrl={al.picUrl}
                preset={SEARCH_ALBUM_PRESET}
                hideMeta={false}
                className="am-artist-album-card"
                style={SEARCH_ALBUM_CARD_STYLE}
                onOpen={handleOpenLocalAlbum}
                onQuickPlay={handleQuickPlayLocalAlbum}
              />
            ))}
          </div>
        )}

        {shownTracks.length > 0 &&
          (compact ? (
            <div className="space-y-1">
              {shownTracks.map((track) => {
                const isActive = activeTrackId === track.id;
                const formatTag = track.fileFormat
                  ? track.fileFormat.toUpperCase()
                  : t("search.localSongBadge");
                return (
                  <div
                    key={track.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => {
                      if (isActive) togglePlay();
                      else playTrackAfterCurrent(track, searchOrigin);
                    }}
                    onPointerDown={(e) => {
                      if (e.button !== 2) return;
                      e.preventDefault();
                      e.stopPropagation();
                      openTrackMenu({
                        x: e.clientX,
                        y: e.clientY,
                        track: withTrackOrigin(track, searchOrigin),
                        playbackMode: "insert-next",
                        hold: true,
                      });
                    }}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        if (isActive) togglePlay();
                        else playTrackAfterCurrent(track, searchOrigin);
                      }
                    }}
                    className="group flex items-center gap-3 px-2.5 h-[52px] rounded-[12px] cursor-pointer transition-colors duration-120 hover:bg-[var(--bg-hover)]"
                  >
                    <div className="am-cover-hairline relative w-10 h-10 rounded-[8px] overflow-hidden shrink-0 bg-[var(--bg-card)]">
                      {track.album.picUrl && (
                        <img
                          src={resizeCover(track.album.picUrl, 120)}
                          alt={track.album.name}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      )}
                      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/35 transition-colors duration-120 flex items-center justify-center">
                        <span className="text-white opacity-0 group-hover:opacity-100 transition-opacity duration-120">
                          {isActive && isPlaying ? (
                            <AmPauseIcon className="w-3.5 h-3.5" />
                          ) : (
                            <AmPlayIcon className="w-3.5 h-3.5 ml-0.5" />
                          )}
                        </span>
                      </div>
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="text-[13.5px] font-medium truncate"
                          style={{
                            color: isActive
                              ? "var(--accent)"
                              : "var(--text-primary)",
                          }}
                        >
                          {track.name}
                        </span>
                        <span
                          className="px-1.5 py-[1px] rounded text-[10px] font-semibold shrink-0"
                          style={{
                            backgroundColor: "var(--bg-input)",
                            color: "var(--text-secondary)",
                          }}
                        >
                          {formatTag}
                        </span>
                      </div>
                      <div
                        className="text-[12px] truncate"
                        style={{ color: "var(--text-secondary)" }}
                        onClick={(e) => e.stopPropagation()}
                      >
                        <ArtistLinks artists={track.artists} source={track.source} />
                      </div>
                    </div>

                    <span
                      className="text-[12px] tabular-nums shrink-0"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      {formatDuration(track.durationMs)}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <TrackList
              tracks={shownTracks}
              mode="local"
              playbackMode="insert-next"
              trackOrigin={localTabOrigin}
            />
          ))}
      </section>
    );
  };

  const renderAllTab = () => {
    const hasOnline =
      Boolean(result) &&
      ((result?.songs.length ?? 0) > 0 ||
        (result?.artists.length ?? 0) > 0 ||
        (result?.albums.length ?? 0) > 0 ||
        (result?.playlists.length ?? 0) > 0);

    if (!hasOnline && localTotal === 0) {
      return (
        <div
          className="py-20 text-center text-[14px]"
          style={{ color: "var(--text-tertiary)" }}
        >
          {t("search.noResults", { keyword })}
        </div>
      );
    }

    const previewSongs = result?.songs.slice(0, 4) ?? [];
    const previewArtists = result?.artists.slice(0, 5) ?? [];
    const previewAlbums = result?.albums.slice(0, 4) ?? [];
    const previewPlaylists = result?.playlists.slice(0, 5) ?? [];

    return (
      <div className="space-y-9 pb-6">
        {/* Local library matches surface first so lossless local copies are one click away */}
        {localTotal > 0 && renderLocalSection(true)}

        {/* Top Result + Top Songs */}
        {(topMatch || previewSongs.length > 0) && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {topMatch && (
              <section className="lg:col-span-5 flex flex-col gap-3">
                <SearchSectionHeader title={t("search.topResult")} />
                <div className="flex-1">{renderTopMatchCard()}</div>
              </section>
            )}

            {previewSongs.length > 0 && (
              <section
                className={`${topMatch ? "lg:col-span-7" : "lg:col-span-12"} flex flex-col gap-3`}
              >
                <SearchSectionHeader
                  title={t("search.sectionSongs")}
                  onSeeAll={
                    (result?.songs.length ?? 0) > previewSongs.length
                      ? () => setTab("songs")
                      : undefined
                  }
                />
                <div className="space-y-1">
                  {previewSongs.map((track) => {
                    const isActive = activeTrackId === track.id;
                    return (
                      <div
                        key={track.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                          if (isActive) togglePlay();
                          else playTrackAfterCurrent(track, searchOrigin);
                        }}
                        onPointerDown={(e) => {
                          if (e.button !== 2) return;
                          e.preventDefault();
                          e.stopPropagation();
                          openTrackMenu({
                            x: e.clientX,
                            y: e.clientY,
                            track: withTrackOrigin(track, searchOrigin),
                            playbackMode: "insert-next",
                            hold: true,
                          });
                        }}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return;
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            if (isActive) togglePlay();
                            else playTrackAfterCurrent(track, searchOrigin);
                          }
                        }}
                        className="group flex items-center gap-3 px-2.5 h-[52px] rounded-[12px] cursor-pointer transition-colors duration-120 hover:bg-[var(--bg-hover)]"
                      >
                        <div className="am-cover-hairline relative w-10 h-10 rounded-[8px] overflow-hidden shrink-0 bg-[var(--bg-card)]">
                          <img
                            src={resizeCover(track.album.picUrl, 120)}
                            alt={track.album.name}
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute inset-0 bg-black/0 group-hover:bg-black/35 transition-colors duration-120 flex items-center justify-center">
                            <span className="text-white opacity-0 group-hover:opacity-100 transition-opacity duration-120">
                              {isActive && isPlaying ? (
                                <AmPauseIcon className="w-3.5 h-3.5" />
                              ) : (
                                <AmPlayIcon className="w-3.5 h-3.5 ml-0.5" />
                              )}
                            </span>
                          </div>
                        </div>

                        <div className="min-w-0 flex-1">
                          <div
                            className="text-[13.5px] font-medium truncate"
                            style={{
                              color: isActive
                                ? "var(--accent)"
                                : "var(--text-primary)",
                            }}
                          >
                            {track.name}
                          </div>
                          <div
                            className="text-[12px] truncate"
                            style={{ color: "var(--text-secondary)" }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <ArtistLinks artists={track.artists} source={track.source} />
                          </div>
                        </div>

                        <span
                          className="text-[12px] tabular-nums shrink-0"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          {formatDuration(track.durationMs)}
                        </span>

                        <button
                          type="button"
                          aria-label={t("common.moreActions")}
                          data-tooltip={t("common.moreActions")}
                          onClick={(e) => {
                            e.stopPropagation();
                            const rect =
                              e.currentTarget.getBoundingClientRect();
                            openTrackMenu({
                              x: rect.right,
                              y: rect.bottom + 4,
                              track: withTrackOrigin(track, searchOrigin),
                              playbackMode: "insert-next",
                            });
                          }}
                          className="w-7 h-7 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-input)] cursor-pointer transition-opacity duration-120 shrink-0"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <MoreHorizontal className="w-4 h-4" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        )}

        {/* Artists */}
        {previewArtists.length > 0 && (
          <section className="space-y-4">
            <SearchSectionHeader
              title={t("search.sectionArtists")}
              onSeeAll={
                (result?.artists.length ?? 0) > previewArtists.length
                  ? () => setTab("artists")
                  : undefined
              }
            />
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-6">
              {previewArtists.map((artist) => (
                <SearchArtistCard
                  key={artist.id}
                  artist={artist}
                  onOpen={() => openArtistFromSearch(artist)}
                />
              ))}
            </div>
          </section>
        )}

        {/* Albums */}
        {previewAlbums.length > 0 && (
          <section className="space-y-4">
            <SearchSectionHeader
              title={t("search.sectionAlbums")}
              onSeeAll={
                (result?.albums.length ?? 0) > previewAlbums.length
                  ? () => setTab("albums")
                  : undefined
              }
            />
            <div
              className="grid w-full grid-cols-2 md:grid-cols-4"
              style={{
                columnGap: `${SEARCH_ALBUM_PRESET.colGap}px`,
                rowGap: `${SEARCH_ALBUM_PRESET.rowGap}px`,
              }}
            >
              {previewAlbums.map((al) => (
                <AlbumWallCard
                  key={al.id}
                  cardKey={String(al.id)}
                  ncmAlbumId={
                    al.source === "qq" ||
                    al.source === "am" ||
                    searchSource === "qq" ||
                    searchSource === "am"
                      ? 0
                      : al.id
                  }
                  name={al.name}
                  artistText={al.artistName}
                  picUrl={al.picUrl}
                  preset={SEARCH_ALBUM_PRESET}
                  hideMeta={false}
                  quickPlaying={quickPlayingAlbumId === al.id}
                  className="am-artist-album-card"
                  style={SEARCH_ALBUM_CARD_STYLE}
                  onOpen={handleAlbumCardOpen}
                  onQuickPlay={handleAlbumCardQuickPlay}
                  onMore={handleAlbumCardMore}
                  onPointerDown={handleAlbumCardPointerDown}
                />
              ))}
            </div>
          </section>
        )}

        {/* Playlists */}
        {previewPlaylists.length > 0 && (
          <section className="space-y-4">
            <SearchSectionHeader
              title={t("search.sectionPlaylists")}
              onSeeAll={
                (result?.playlists.length ?? 0) > previewPlaylists.length
                  ? () => setTab("playlists")
                  : undefined
              }
            />
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-6">
              {previewPlaylists.map((pl) => (
                <SearchPlaylistCard
                  key={pl.id}
                  playlist={pl}
                  quickPlaying={quickPlayingPlaylistId === pl.id}
                  onOpen={() => openPlaylistFromSearch(pl)}
                  onQuickPlay={() => void handleQuickPlayPlaylist(pl.id, pl.source, pl.mid)}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    );
  };

  const renderResults = () => {
    if (tab === "local") {
      return <div className="pb-6">{renderLocalSection(false)}</div>;
    }

    if (tab === "all") {
      return renderAllTab();
    }

    if (!result) return null;

    if (tab === "songs") {
      if (result.songs.length === 0) {
        return (
          <div className="py-16 text-center text-[14px] text-[var(--text-tertiary)]">
            {t("search.noSongs")}
          </div>
        );
      }
      const hasMore = result.songs.length < result.totalSongs;
      return (
        <div className="space-y-4 pb-6">
          <TrackList
            tracks={result.songs}
            playbackMode="insert-next"
            trackOrigin={songsTabOrigin}
          />
          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadMoreSongs()}
                className="am-pressable inline-flex items-center gap-2 px-5 h-9 rounded-full text-[13px] font-semibold cursor-pointer disabled:opacity-60"
                style={{
                  color: "var(--text-primary)",
                  ...SOLID_CAPSULE_GLOSS,
                }}
              >
                {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {loadingMore
                    ? t("search.loadingMore")
                    : t("search.loadMore")}
                </span>
              </button>
            </div>
          )}
        </div>
      );
    }

    if (tab === "artists") {
      if (result.artists.length === 0) {
        return (
          <div className="py-16 text-center text-[14px] text-[var(--text-tertiary)]">
            {t("search.noArtists")}
          </div>
        );
      }
      return (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-6 pb-6">
          {result.artists.map((artist) => (
            <SearchArtistCard
              key={artist.id}
              artist={artist}
              onOpen={() => openArtistFromSearch(artist)}
            />
          ))}
        </div>
      );
    }

    if (tab === "albums") {
      if (result.albums.length === 0) {
        return (
          <div className="py-16 text-center text-[14px] text-[var(--text-tertiary)]">
            {t("search.noAlbums")}
          </div>
        );
      }
      return (
        <div
          className="grid w-full grid-cols-2 md:grid-cols-4 pb-6"
          style={{
            columnGap: `${SEARCH_ALBUM_PRESET.colGap}px`,
            rowGap: `${SEARCH_ALBUM_PRESET.rowGap}px`,
          }}
        >
          {result.albums.map((al) => (
            <AlbumWallCard
              key={al.id}
              cardKey={String(al.id)}
              ncmAlbumId={
                al.source === "qq" ||
                al.source === "am" ||
                searchSource === "qq" ||
                searchSource === "am"
                  ? 0
                  : al.id
              }
              name={al.name}
              artistText={al.artistName}
              picUrl={al.picUrl}
              preset={SEARCH_ALBUM_PRESET}
              hideMeta={false}
              quickPlaying={quickPlayingAlbumId === al.id}
              className="am-artist-album-card"
              style={SEARCH_ALBUM_CARD_STYLE}
              onOpen={handleAlbumCardOpen}
              onQuickPlay={handleAlbumCardQuickPlay}
              onMore={handleAlbumCardMore}
              onPointerDown={handleAlbumCardPointerDown}
            />
          ))}
        </div>
      );
    }

    if (result.playlists.length === 0) {
      return (
        <div className="py-16 text-center text-[14px] text-[var(--text-tertiary)]">
          {t("search.noPlaylists")}
        </div>
      );
    }

    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-6 pb-6">
        {result.playlists.map((pl) => (
          <SearchPlaylistCard
            key={pl.id}
            playlist={pl}
            quickPlaying={quickPlayingPlaylistId === pl.id}
            onOpen={() => openPlaylistFromSearch(pl)}
            onQuickPlay={() => void handleQuickPlayPlaylist(pl.id, pl.source, pl.mid)}
          />
        ))}
      </div>
    );
  };

  return (
    <div className="px-8 pt-2 pb-0 max-w-[1360px] mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <h1 className="text-[30px] font-bold tracking-[-0.03em] truncate">
            {headingText}
          </h1>
          <div
            role="tablist"
            aria-label={t("search.platformAria")}
            className="inline-flex items-center p-[3px] rounded-full shrink-0"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {(
              [
                { id: "ncm", label: t("search.platformNcm") },
                { id: "qq", label: t("search.platformQq") },
                { id: "am", label: t("search.platformAm") },
              ] as Array<{ id: SearchSource; label: string }>
            ).map((opt) => {
              const active = searchSource === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSearchSource(opt.id)}
                  className="am-pressable px-3 h-[26px] rounded-full text-[12px] transition-colors duration-150 cursor-pointer"
                  style={{
                    backgroundColor: active
                      ? "var(--bg-segment-active)"
                      : "transparent",
                    color: active
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                    fontWeight: active ? 600 : 500,
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <CapsuleTabs
          items={[
            { id: "all", label: t("search.tabAll") },
            ...(localTotal > 0
              ? [
                  {
                    id: "local" as const,
                    label: t("search.tabLocal"),
                    count: localTotal,
                  },
                ]
              : []),
            {
              id: "songs",
              label: t("search.tabSongs"),
              count: result?.totalSongs,
            },
            {
              id: "artists",
              label: t("search.tabArtists"),
              count: result?.totalArtists,
            },
            {
              id: "albums",
              label: t("search.tabAlbums"),
              count: result?.totalAlbums,
            },
            {
              id: "playlists",
              label: t("search.tabPlaylists"),
              count: result?.totalPlaylists,
            },
          ]}
          value={tab}
          onChange={setTab}
        />
      </div>

      {loading ? (
        localTotal > 0 ? (
          <div className="space-y-8 pb-6">
            {renderLocalSection(true)}
            <SearchSkeleton />
          </div>
        ) : (
          <SearchSkeleton />
        )
      ) : error ? (
        <div className="space-y-8 pb-6">
          {localTotal > 0 && renderLocalSection(false)}
          <div className="py-12 flex flex-col items-center justify-center gap-4 text-center">
            <div className="text-[14px] text-[var(--text-secondary)]">
              {t("search.failed", { error })}
            </div>
            <button
              type="button"
              onClick={() => setRetrySeq((n) => n + 1)}
              className="am-pressable px-5 h-9 rounded-full text-[13px] font-semibold cursor-pointer"
              style={{
                color: "var(--text-primary)",
                ...SOLID_CAPSULE_GLOSS,
              }}
            >
              {t("search.retry")}
            </button>
          </div>
        </div>
      ) : (
        renderResults()
      )}
    </div>
  );
}
