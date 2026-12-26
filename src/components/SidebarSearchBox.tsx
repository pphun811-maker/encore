import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  Clock,
  Disc3,
  ListMusic,
  ListPlus,
  Music2,
  Search,
  UserRound,
  X,
} from "lucide-react";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { useI18n } from "../i18n";
import { formatArtists, resizeCover } from "../lib/format";
import {
  matchLibrarySuggestions,
  type LibrarySuggestMatch,
} from "../lib/librarySearch";
import { GLASS_FADE_MS } from "../lib/motion";
import {
  clearSearchHistory,
  readSearchHistory,
  recordSearchVisit,
  removeSearchHistoryEntry,
  subscribeSearchHistory,
  type SearchHistoryEntry,
} from "../lib/searchHistory";
import { api, isTauriRuntime } from "../lib/tauri";
import { isLocalTrack } from "../lib/track";
import { useScrollEdges } from "../lib/useScrollEdges";
import { useLocalStore } from "../store/useLocalStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type {
  SearchSuggestAlbum,
  SearchSuggestArtist,
  SearchSuggestPlaylist,
  SearchSuggestResult,
  SearchSuggestSong,
  Track,
} from "../types/music";
import { AmPlayIcon } from "./AppleMusicIcons";
import { LiquidGlass } from "./LiquidGlass";

const SUGGEST_DEBOUNCE_MS = 180;
const LIVE_SEARCH_DEBOUNCE_MS = 420;
const SUGGEST_CACHE_TTL_MS = 5 * 60 * 1000;
const SUGGEST_CACHE_LIMIT = 50;

interface CachedSuggestEntry {
  data: SearchSuggestResult;
  ts: number;
}

const suggestCache = new Map<string, CachedSuggestEntry>();

function readCachedSuggest(key: string): SearchSuggestResult | null {
  const entry = suggestCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > SUGGEST_CACHE_TTL_MS) {
    suggestCache.delete(key);
    return null;
  }
  return entry.data;
}

function writeCachedSuggest(key: string, data: SearchSuggestResult) {
  if (suggestCache.has(key)) suggestCache.delete(key);
  suggestCache.set(key, { data, ts: Date.now() });
  if (suggestCache.size > SUGGEST_CACHE_LIMIT) {
    const oldest = suggestCache.keys().next().value;
    if (oldest !== undefined) suggestCache.delete(oldest);
  }
}

type SuggestActionItem =
  | { key: string; kind: "history"; entry: SearchHistoryEntry }
  | { key: string; kind: "library"; match: LibrarySuggestMatch }
  | { key: string; kind: "keyword"; keyword: string }
  | { key: string; kind: "search-raw"; keyword: string }
  | { key: string; kind: "artist"; artist: SearchSuggestArtist }
  | { key: string; kind: "album"; album: SearchSuggestAlbum }
  | { key: string; kind: "song"; song: SearchSuggestSong }
  | { key: string; kind: "playlist"; playlist: SearchSuggestPlaylist };

function itemCompletionText(item: SuggestActionItem): string | null {
  switch (item.kind) {
    case "history":
      return item.entry.kind === "keyword"
        ? item.entry.keyword
        : item.entry.name;
    case "library":
      switch (item.match.kind) {
        case "local-track":
          return item.match.track.name;
        case "local-album":
          return item.match.album.name;
        case "my-playlist":
          return item.match.playlist.name;
        case "collected-album":
          return item.match.album.name;
      }
    case "keyword":
    case "search-raw":
      return item.keyword;
    case "artist":
      return item.artist.name;
    case "album":
      return item.album.name;
    case "song":
      return item.song.name;
    case "playlist":
      return item.playlist.name;
  }
}

function renderHighlightedText(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + q.length);
  const after = text.slice(idx + q.length);
  return (
    <>
      {before}
      <span className="font-semibold" style={{ color: "var(--accent)" }}>
        {match}
      </span>
      {after}
    </>
  );
}

interface SidebarSearchBoxProps {
  inputRef: RefObject<HTMLInputElement | null>;
  isCollapsed: boolean;
}

export function SidebarSearchBox({
  inputRef,
  isCollapsed,
}: SidebarSearchBoxProps) {
  const { t } = useI18n();
  const searchInput = useUiStore((s) => s.searchInput);
  const setSearchInput = useUiStore((s) => s.setSearchInput);
  const submitSearch = useUiStore((s) => s.submitSearch);
  const liveSearch = useUiStore((s) => s.liveSearch);
  const setRoute = useUiStore((s) => s.setRoute);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const isOnSearchRoute = useUiStore((s) => s.route.kind === "search");
  const playTrackAfterCurrent = usePlayerStore(
    (s) => s.playTrackAfterCurrent,
  );
  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);

  const listboxId = useId();
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const requestSeqRef = useRef(0);
  const composingRef = useRef(false);

  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [history, setHistory] = useState<SearchHistoryEntry[]>(() =>
    readSearchHistory(),
  );
  const [suggest, setSuggest] = useState<SearchSuggestResult | null>(null);
  // Bumped once when local library finishes lazily loading so 0ms matches refresh.
  const localLoaded = useLocalStore((s) => s.loaded);

  useEffect(() => subscribeSearchHistory(setHistory), []);

  // Collapse or entering immersive lyrics immediately dismisses any open suggestion popover.
  useEffect(() => {
    if (isCollapsed || lyricsOpen) {
      setFocused(false);
      setDismissed(true);
    }
  }, [isCollapsed, lyricsOpen]);

  const trimmed = searchInput.trim();
  const cacheKey = trimmed.toLowerCase();

  const open =
    focused &&
    !dismissed &&
    !isCollapsed &&
    !lyricsOpen &&
    (trimmed.length > 0 || history.length > 0);

  const presence = useAnimatedPresence(open, GLASS_FADE_MS);

  // 0ms personal & local library matches (local tracks, local albums, playlists, collected albums).
  const libraryMatches = useMemo<LibrarySuggestMatch[]>(() => {
    if (!open || !trimmed) return [];
    void localLoaded;
    return matchLibrarySuggestions(trimmed, 5);
  }, [open, trimmed, localLoaded]);

  // Debounced online suggestions with in-memory LRU cache & stale-response guard.
  useEffect(() => {
    if (!open || !trimmed) {
      if (!trimmed) setSuggest(null);
      return;
    }

    const cached = readCachedSuggest(cacheKey);
    if (cached) {
      setSuggest(cached);
      return;
    }

    if (!isTauriRuntime()) {
      setSuggest(null);
      return;
    }

    const seq = ++requestSeqRef.current;
    const timer = window.setTimeout(() => {
      void Promise.all([
        api.ncmSearchSuggest(trimmed).catch(() => null),
        api.qqSearchSuggest(trimmed).catch(() => null),
        api.amSearchSuggest(trimmed).catch(() => null),
      ])
        .then(([ncmRes, qqRes, amRes]) => {
          if (requestSeqRef.current !== seq) return;
          if (!ncmRes && !qqRes && !amRes) {
            setSuggest(null);
            return;
          }
          const kwSeen = new Set<string>();
          const keywords: string[] = [];
          for (const kw of [
            ...(ncmRes?.keywords ?? []),
            ...(qqRes?.keywords ?? []),
            ...(amRes?.keywords ?? []),
          ]) {
            const key = kw.toLowerCase();
            if (!kwSeen.has(key) && keywords.length < 6) {
              kwSeen.add(key);
              keywords.push(kw);
            }
          }
          const merged: SearchSuggestResult = {
            keywords,
            songs: [
              ...(ncmRes?.songs ?? []).slice(0, 3),
              ...(qqRes?.songs ?? []).slice(0, 2),
              ...(amRes?.songs ?? []).slice(0, 2),
            ],
            artists: [
              ...(ncmRes?.artists ?? []).slice(0, 2),
              ...(qqRes?.artists ?? []).slice(0, 2),
              ...(amRes?.artists ?? []).slice(0, 2),
            ],
            albums: [
              ...(ncmRes?.albums ?? []).slice(0, 2),
              ...(qqRes?.albums ?? []).slice(0, 2),
              ...(amRes?.albums ?? []).slice(0, 2),
            ],
            playlists: [
              ...(ncmRes?.playlists ?? []),
              ...(amRes?.playlists ?? []).slice(0, 2),
            ],
          };
          writeCachedSuggest(cacheKey, merged);
          setSuggest(merged);
        })
        .catch(() => {
          if (requestSeqRef.current !== seq) return;
          setSuggest(null);
        });
    }, SUGGEST_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [open, trimmed, cacheKey]);

  // Live search-as-you-type while already on the SearchView: pauses briefly after
  // typing stops, then refreshes the page in place without polluting search history.
  useEffect(() => {
    if (!focused || !isOnSearchRoute || !trimmed) return;
    const timer = window.setTimeout(() => {
      if (composingRef.current) return;
      liveSearch(trimmed);
    }, LIVE_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [focused, isOnSearchRoute, trimmed, liveSearch]);

  const items = useMemo<SuggestActionItem[]>(() => {
    if (!trimmed) {
      return history.map((entry) => ({
        key: `history:${entry.id}`,
        kind: "history",
        entry,
      }));
    }

    const out: SuggestActionItem[] = [];
    for (const match of libraryMatches) {
      const id =
        match.kind === "local-track"
          ? `lt:${match.track.id}`
          : match.kind === "local-album"
            ? `la:${match.album.key}`
            : match.kind === "my-playlist"
              ? `mp:${match.playlist.id}`
              : `ca:${match.album.id}`;
      out.push({ key: `lib:${id}`, kind: "library", match });
    }

    if (suggest) {
      for (const kw of suggest.keywords) {
        out.push({ key: `kw:${kw}`, kind: "keyword", keyword: kw });
      }
      for (const artist of suggest.artists) {
        out.push({
          key: `ar:${artist.source ?? "ncm"}:${artist.mid || artist.id}`,
          kind: "artist",
          artist,
        });
      }
      for (const album of suggest.albums) {
        out.push({
          key: `al:${album.source ?? "ncm"}:${album.mid || album.id}`,
          kind: "album",
          album,
        });
      }
      for (const song of suggest.songs) {
        out.push({
          key: `sg:${song.source ?? "ncm"}:${song.mid || song.id}`,
          kind: "song",
          song,
        });
      }
      for (const playlist of suggest.playlists) {
        out.push({
          key: `pl:${playlist.source ?? "ncm"}:${playlist.id}`,
          kind: "playlist",
          playlist,
        });
      }
    }

    if (out.length === 0) {
      out.push({ key: `raw:${trimmed}`, kind: "search-raw", keyword: trimmed });
    }
    return out;
  }, [trimmed, history, libraryMatches, suggest]);

  // Reset keyboard highlight whenever the query or suggestion set changes.
  useEffect(() => {
    setActiveIndex(-1);
  }, [trimmed, items.length]);

  const closePopover = useCallback(() => {
    setDismissed(true);
    setActiveIndex(-1);
  }, []);

  const queueNextTrack = useCallback(
    (track: Track) => {
      const origin = trimmed
        ? isLocalTrack(track)
          ? ({ kind: "search", keyword: trimmed, searchTab: "local" } as const)
          : ({
              kind: "search",
              keyword: trimmed,
              searchSource:
                track.source === "qq" || track.source === "am"
                  ? track.source
                  : "ncm",
              searchTab: "all",
            } as const)
        : null;
      playNextInQueue(track, origin);
    },
    [playNextInQueue, trimmed],
  );

  const executeItem = useCallback(
    (item: SuggestActionItem) => {
      closePopover();
      inputRef.current?.blur();

      switch (item.kind) {
        case "history": {
          const entry = item.entry;
          if (entry.kind === "keyword") {
            submitSearch(entry.keyword);
            return;
          }
          if (entry.kind === "artist") {
            recordSearchVisit({
              kind: "artist",
              artistId: entry.artistId,
              name: entry.name,
              picUrl: entry.picUrl,
            });
            setRoute({ kind: "artist", id: entry.artistId });
            return;
          }
          if (entry.kind === "album") {
            recordSearchVisit({
              kind: "album",
              albumId: entry.albumId,
              name: entry.name,
              artistName: entry.artistName,
              picUrl: entry.picUrl,
            });
            setRoute({ kind: "album", id: entry.albumId });
            return;
          }
          if (entry.kind === "local-album") {
            recordSearchVisit({
              kind: "local-album",
              albumKey: entry.albumKey,
              name: entry.name,
              artistName: entry.artistName,
              picUrl: entry.picUrl,
            });
            setRoute({ kind: "local-album", key: entry.albumKey });
            return;
          }
          recordSearchVisit({
            kind: "playlist",
            playlistId: entry.playlistId,
            name: entry.name,
            picUrl: entry.picUrl,
            trackCount: entry.trackCount,
          });
          setRoute({ kind: "playlist", id: entry.playlistId });
          return;
        }
        case "library": {
          const match = item.match;
          if (match.kind === "local-track") {
            playTrackAfterCurrent(
              match.track,
              trimmed
                ? { kind: "search", keyword: trimmed, searchTab: "local" }
                : null,
            );
            return;
          }
          if (match.kind === "local-album") {
            recordSearchVisit({
              kind: "local-album",
              albumKey: match.album.key,
              name: match.album.name,
              artistName: match.album.albumArtist,
              picUrl: match.album.picUrl,
            });
            setRoute({ kind: "local-album", key: match.album.key });
            return;
          }
          if (match.kind === "my-playlist") {
            recordSearchVisit({
              kind: "playlist",
              playlistId: match.playlist.id,
              name: match.playlist.name,
              picUrl: match.playlist.coverImgUrl,
              trackCount: match.playlist.trackCount,
            });
            setRoute({ kind: "playlist", id: match.playlist.id });
            return;
          }
          recordSearchVisit({
            kind: "album",
            albumId: match.album.id,
            name: match.album.name,
            artistName: match.album.artists.map((a) => a.name).join(" / "),
            picUrl: match.album.picUrl,
          });
          setRoute({ kind: "album", id: match.album.id });
          return;
        }
        case "keyword":
        case "search-raw":
          submitSearch(item.keyword);
          return;
        case "artist":
          if (item.artist.source === "am" && item.artist.mid) {
            setRoute({
              kind: "artist",
              id: item.artist.id,
              source: "am",
              mid: item.artist.mid,
            });
            return;
          }
          if (item.artist.source === "qq" && item.artist.mid) {
            setRoute({
              kind: "artist",
              id: item.artist.id,
              source: "qq",
              mid: item.artist.mid,
            });
            return;
          }
          recordSearchVisit({
            kind: "artist",
            artistId: item.artist.id,
            name: item.artist.name,
            picUrl: item.artist.picUrl,
          });
          setRoute({ kind: "artist", id: item.artist.id });
          return;
        case "album":
          if (item.album.source === "am" && item.album.mid) {
            setRoute({
              kind: "album",
              id: item.album.id,
              source: "am",
              mid: item.album.mid,
            });
            return;
          }
          if (item.album.source === "qq" && item.album.mid) {
            setRoute({
              kind: "album",
              id: item.album.id,
              source: "qq",
              mid: item.album.mid,
            });
            return;
          }
          recordSearchVisit({
            kind: "album",
            albumId: item.album.id,
            name: item.album.name,
            artistName: item.album.artistName,
            picUrl: item.album.picUrl,
          });
          setRoute({ kind: "album", id: item.album.id });
          return;
        case "playlist":
          if (item.playlist.source === "am") {
            setRoute({
              kind: "playlist",
              id: item.playlist.id,
              source: "am",
              mid: item.playlist.mid || String(item.playlist.id),
            });
            return;
          }
          recordSearchVisit({
            kind: "playlist",
            playlistId: item.playlist.id,
            name: item.playlist.name,
            picUrl: item.playlist.coverImgUrl,
            trackCount: item.playlist.trackCount,
          });
          setRoute({ kind: "playlist", id: item.playlist.id });
          return;
        case "song": {
          if (item.song.track) {
            playTrackAfterCurrent(
              item.song.track,
              trimmed
                ? {
                    kind: "search",
                    keyword: trimmed,
                    searchSource: item.song.source ?? "ncm",
                    searchTab: "all",
                  }
                : null,
            );
            return;
          }
          const query = item.song.artistName
            ? `${item.song.name} ${item.song.artistName}`
            : item.song.name;
          submitSearch(query);
          return;
        }
      }
    },
    [closePopover, inputRef, playTrackAfterCurrent, setRoute, submitSearch, trimmed],
  );

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed) return;
    closePopover();
    inputRef.current?.blur();
    submitSearch(trimmed);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Respect IME composition (CJK input): never hijack keys mid-composition.
    if (e.nativeEvent.isComposing || composingRef.current || e.keyCode === 229) {
      return;
    }

    if (e.key === "Escape") {
      if (open) {
        e.preventDefault();
        e.stopPropagation();
        closePopover();
      } else {
        inputRef.current?.blur();
      }
      return;
    }

    if (!open || items.length === 0) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % items.length);
      return;
    }

    if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? items.length - 1 : prev - 1));
      return;
    }

    // Tab fills the highlighted suggestion into the input so the user can keep refining.
    if (e.key === "Tab") {
      const targetIndex = activeIndex >= 0 ? activeIndex : 0;
      const target = items[targetIndex];
      const fillText = target ? itemCompletionText(target) : null;
      if (fillText && fillText !== searchInput) {
        e.preventDefault();
        setSearchInput(fillText);
        setActiveIndex(-1);
        setDismissed(false);
      }
      return;
    }

    if (e.key === "Enter" && activeIndex >= 0 && activeIndex < items.length) {
      e.preventDefault();
      executeItem(items[activeIndex]);
    }
  };

  // Close popover on outside pointerdown or window resize.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        (anchorRef.current && anchorRef.current.contains(target)) ||
        (popRef.current && popRef.current.contains(target))
      ) {
        return;
      }
      closePopover();
    };
    const onResize = () => closePopover();
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, closePopover]);

  const activeOptionId =
    open && activeIndex >= 0 && activeIndex < items.length
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  return (
    <search className="flex-1 min-w-0">
      <form onSubmit={handleSubmit} className="w-full min-w-0">
        <div
          ref={anchorRef}
          className="group relative flex items-center rounded-full h-[34px] px-3 transition-[background-color,border-color,box-shadow] duration-150"
          style={{
            backgroundColor: "var(--lg-inset-bg)",
            border: "1px solid var(--lg-inset-border)",
          }}
        >
          <Search
            className="w-3.5 h-3.5 shrink-0 mr-2"
            style={{ color: "var(--text-tertiary)" }}
          />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={open ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            aria-label={t("nav.searchAria")}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            value={searchInput}
            onFocus={() => {
              setFocused(true);
              setDismissed(false);
              if (!useLocalStore.getState().loaded) {
                void useLocalStore.getState().bootstrap();
              }
            }}
            onBlur={() => {
              setFocused(false);
            }}
            onCompositionStart={() => {
              composingRef.current = true;
            }}
            onCompositionEnd={() => {
              composingRef.current = false;
            }}
            onChange={(e) => {
              setSearchInput(e.target.value);
              setDismissed(false);
            }}
            onKeyDown={handleKeyDown}
            placeholder={t("nav.search")}
            className="am-no-focus-ring w-full bg-transparent border-0 outline-none text-[13px] placeholder:text-[var(--text-tertiary)] select-text"
            style={{ color: "var(--text-primary)" }}
          />
          {searchInput && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setSearchInput("");
                setSuggest(null);
                setDismissed(false);
                inputRef.current?.focus();
              }}
              aria-label={t("nav.clearSearch")}
              data-tooltip={t("nav.clearSearch")}
              className="p-0.5 rounded-full hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer transition-colors duration-150"
              style={{ color: "var(--text-tertiary)" }}
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
      </form>

      {presence.mounted &&
        createPortal(
          <SearchSuggestPopoverContent
            anchorRef={anchorRef}
            popRef={popRef}
            listboxId={listboxId}
            visible={presence.visible}
            query={trimmed}
            items={items}
            activeIndex={activeIndex}
            onHoverIndex={setActiveIndex}
            onSelectItem={executeItem}
            onQueueNext={queueNextTrack}
            onRemoveHistory={(id) => removeSearchHistoryEntry(id)}
            onClearHistory={() => clearSearchHistory()}
          />,
          document.body,
        )}
    </search>
  );
}

interface SearchSuggestPopoverContentProps {
  anchorRef: RefObject<HTMLDivElement | null>;
  popRef: RefObject<HTMLDivElement | null>;
  listboxId: string;
  visible: boolean;
  query: string;
  items: SuggestActionItem[];
  activeIndex: number;
  onHoverIndex: (index: number) => void;
  onSelectItem: (item: SuggestActionItem) => void;
  onQueueNext: (track: Track) => void;
  onRemoveHistory: (id: string) => void;
  onClearHistory: () => void;
}

function SearchSuggestPopoverContent({
  anchorRef,
  popRef,
  listboxId,
  visible,
  query,
  items,
  activeIndex,
  onHoverIndex,
  onSelectItem,
  onQueueNext,
  onRemoveHistory,
  onClearHistory,
}: SearchSuggestPopoverContentProps) {
  const { t } = useI18n();
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const listRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; width: number }>({
    left: 16,
    top: 56,
    width: 332,
  });

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const desiredWidth = Math.min(352, Math.max(308, rect.width + 76));
    const maxLeft = Math.max(12, window.innerWidth - desiredWidth - 12);
    const left = Math.max(12, Math.min(maxLeft, rect.left - 38));
    const top = rect.bottom + 8;
    setPos({ left, top, width: desiredWidth });
  }, [anchorRef, visible]);

  const edges = useScrollEdges(listRef, `${query}-${items.length}`);

  useEffect(() => {
    if (activeIndex < 0) return;
    const el = document.getElementById(`${listboxId}-opt-${activeIndex}`);
    el?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, listboxId]);

  const indexByKey = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item, idx) => map.set(item.key, idx));
    return map;
  }, [items]);

  const historyItems = items.filter(
    (i): i is Extract<SuggestActionItem, { kind: "history" }> =>
      i.kind === "history",
  );
  const libraryItems = items.filter(
    (i): i is Extract<SuggestActionItem, { kind: "library" }> =>
      i.kind === "library",
  );
  const keywordItems = items.filter(
    (i): i is Extract<SuggestActionItem, { kind: "keyword" | "search-raw" }> =>
      i.kind === "keyword" || i.kind === "search-raw",
  );
  const artistItems = items.filter(
    (i): i is Extract<SuggestActionItem, { kind: "artist" }> =>
      i.kind === "artist",
  );
  const albumItems = items.filter(
    (i): i is Extract<SuggestActionItem, { kind: "album" }> =>
      i.kind === "album",
  );
  const songItems = items.filter(
    (i): i is Extract<SuggestActionItem, { kind: "song" }> => i.kind === "song",
  );
  const playlistItems = items.filter(
    (i): i is Extract<SuggestActionItem, { kind: "playlist" }> =>
      i.kind === "playlist",
  );

  const rowClass = (isActive: boolean) =>
    `group w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[12px] text-left cursor-pointer transition-colors duration-100 ${
      isActive ? "" : "hover:bg-[var(--lg-inset-bg)]"
    }`;

  const rowStyle = (isActive: boolean) =>
    isActive
      ? { backgroundColor: "var(--lg-inset-bg-hover)" }
      : undefined;

  return (
    <div
      ref={popRef}
      className="fixed z-[60] select-none"
      style={{
        left: `${pos.left}px`,
        top: `${pos.top}px`,
        width: `${pos.width}px`,
        pointerEvents: visible ? "auto" : "none",
      }}
      onMouseDown={(e) => {
        // Keep focus on the search input so click handlers fire before blur.
        e.preventDefault();
      }}
    >
      <div className={`am-glass-fade ${visible ? "is-shown" : ""}`}>
        <LiquidGlass
          variant="drawer"
          radius={20}
          reducedTransparency={reducedTransparency}
          gaussianGlass={gaussianGlass}
          className="w-full"
        >
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label={t("search.suggestAria")}
            data-at-top={edges.atTop ? "true" : "false"}
            data-at-bottom={edges.atBottom ? "true" : "false"}
            className="am-queue-mask am-hide-native-scrollbar max-h-[min(480px,calc(100vh-120px))] overflow-y-auto p-2 space-y-2.5"
            style={{ color: "var(--text-primary)" }}
          >
            {/* Recent Searches & Visited Entities */}
            {historyItems.length > 0 && (
              <div>
                <div className="flex items-center justify-between px-2.5 pb-1">
                  <span
                    className="text-[11px] font-semibold tracking-[-0.01em]"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    {t("search.suggestRecent")}
                  </span>
                  <button
                    type="button"
                    onClick={onClearHistory}
                    className="text-[11px] font-medium cursor-pointer transition-colors duration-150 hover:text-[var(--accent)]"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    {t("search.suggestClearRecent")}
                  </button>
                </div>
                <div className="space-y-0.5">
                  {historyItems.map((item) => {
                    const idx = indexByKey.get(item.key) ?? -1;
                    const isActive = idx === activeIndex;
                    const entry = item.entry;
                    const isArtist = entry.kind === "artist";
                    const pic = entry.kind === "keyword" ? "" : entry.picUrl;
                    const subtitle =
                      entry.kind === "keyword"
                        ? ""
                        : entry.kind === "artist"
                          ? t("search.artistBadge")
                          : entry.kind === "album"
                            ? entry.artistName || t("search.albumBadge")
                            : entry.kind === "local-album"
                              ? entry.artistName || t("search.localAlbumBadge")
                              : entry.trackCount > 0
                                ? t("search.playlistTracksCount", {
                                    count: entry.trackCount,
                                  })
                                : t("search.playlistBadge");

                    return (
                      <div
                        key={item.key}
                        id={`${listboxId}-opt-${idx}`}
                        role="option"
                        aria-selected={isActive}
                        onPointerEnter={() => onHoverIndex(idx)}
                        onClick={() => onSelectItem(item)}
                        className={rowClass(isActive)}
                        style={rowStyle(isActive)}
                      >
                        {entry.kind === "keyword" ? (
                          <Clock
                            className="w-3.5 h-3.5 shrink-0"
                            style={{ color: "var(--text-tertiary)" }}
                          />
                        ) : (
                          <div
                            className={`w-7 h-7 ${isArtist ? "rounded-full" : "rounded-[7px]"} overflow-hidden shrink-0 flex items-center justify-center`}
                            style={{ backgroundColor: "var(--bg-input)" }}
                          >
                            {pic ? (
                              <img
                                src={resizeCover(pic, 120)}
                                alt={entry.name}
                                loading="lazy"
                                decoding="async"
                                className="w-full h-full object-cover"
                              />
                            ) : isArtist ? (
                              <UserRound
                                className="w-3.5 h-3.5"
                                style={{ color: "var(--text-tertiary)" }}
                              />
                            ) : entry.kind === "playlist" ? (
                              <ListMusic
                                className="w-3.5 h-3.5"
                                style={{ color: "var(--text-tertiary)" }}
                              />
                            ) : (
                              <Disc3
                                className="w-3.5 h-3.5"
                                style={{ color: "var(--text-tertiary)" }}
                              />
                            )}
                          </div>
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="truncate text-[13px] font-medium">
                            {entry.kind === "keyword"
                              ? entry.keyword
                              : entry.name}
                          </div>
                          {subtitle && (
                            <div
                              className="text-[11px] truncate"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {subtitle}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          aria-label={t("search.suggestRemoveRecent")}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveHistory(entry.id);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded-full hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer transition-opacity duration-100 shrink-0"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 0ms Personal & Local Library Matches */}
            {libraryItems.length > 0 && (
              <div>
                <div
                  className="px-2.5 pb-1 text-[11px] font-semibold tracking-[-0.01em]"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {t("search.suggestLibrary")}
                </div>
                <div className="space-y-0.5">
                  {libraryItems.map((item) => {
                    const idx = indexByKey.get(item.key) ?? -1;
                    const isActive = idx === activeIndex;
                    const m = item.match;

                    if (m.kind === "local-track") {
                      const track = m.track;
                      const artists = formatArtists(track);
                      const formatTag = track.fileFormat
                        ? track.fileFormat.toUpperCase()
                        : t("search.localSongBadge");
                      return (
                        <div
                          key={item.key}
                          id={`${listboxId}-opt-${idx}`}
                          role="option"
                          aria-selected={isActive}
                          onPointerEnter={() => onHoverIndex(idx)}
                          onClick={() => onSelectItem(item)}
                          className={rowClass(isActive)}
                          style={rowStyle(isActive)}
                        >
                          <div
                            className="relative w-8 h-8 rounded-[7px] overflow-hidden shrink-0 flex items-center justify-center"
                            style={{ backgroundColor: "var(--bg-input)" }}
                          >
                            {track.album.picUrl ? (
                              <img
                                src={resizeCover(track.album.picUrl, 120)}
                                alt={track.album.name}
                                loading="lazy"
                                decoding="async"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Music2
                                className="w-4 h-4"
                                style={{ color: "var(--text-secondary)" }}
                              />
                            )}
                            <span className="absolute inset-0 bg-black/0 group-hover:bg-black/38 transition-colors duration-100 flex items-center justify-center text-white opacity-0 group-hover:opacity-100">
                              <AmPlayIcon className="w-3 h-3 ml-0.5" />
                            </span>
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-[13px] font-medium truncate">
                              {renderHighlightedText(track.name, query)}
                            </div>
                            <div
                              className="text-[11px] truncate flex items-center gap-1.5"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              <span
                                className="px-1.5 py-[1px] rounded text-[9.5px] font-semibold shrink-0"
                                style={{
                                  backgroundColor: "var(--bg-input)",
                                  color: "var(--text-secondary)",
                                }}
                              >
                                {formatTag}
                              </span>
                              <span className="truncate">{artists}</span>
                            </div>
                          </div>
                          <button
                            type="button"
                            aria-label={t("menu.playNext")}
                            data-tooltip={t("menu.playNext")}
                            onClick={(e) => {
                              e.stopPropagation();
                              onQueueNext(track);
                            }}
                            className="opacity-0 group-hover:opacity-100 p-1.5 rounded-full hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer transition-opacity duration-100 shrink-0"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <ListPlus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    }

                    const title =
                      m.kind === "local-album"
                        ? m.album.name
                        : m.kind === "my-playlist"
                          ? m.playlist.name
                          : m.album.name;
                    const pic =
                      m.kind === "local-album"
                        ? m.album.picUrl
                        : m.kind === "my-playlist"
                          ? m.playlist.coverImgUrl
                          : m.album.picUrl;
                    const badge =
                      m.kind === "local-album"
                        ? t("search.localAlbumBadge")
                        : m.kind === "my-playlist"
                          ? t("search.myPlaylistBadge")
                          : t("search.collectedAlbumBadge");
                    const sub =
                      m.kind === "local-album"
                        ? m.album.albumArtist
                        : m.kind === "my-playlist"
                          ? t("search.playlistTracksCount", {
                              count: m.playlist.trackCount,
                            })
                          : m.album.artists.map((a) => a.name).join(" / ");

                    return (
                      <div
                        key={item.key}
                        id={`${listboxId}-opt-${idx}`}
                        role="option"
                        aria-selected={isActive}
                        onPointerEnter={() => onHoverIndex(idx)}
                        onClick={() => onSelectItem(item)}
                        className={rowClass(isActive)}
                        style={rowStyle(isActive)}
                      >
                        <div
                          className="w-8 h-8 rounded-[7px] overflow-hidden shrink-0 flex items-center justify-center"
                          style={{ backgroundColor: "var(--bg-input)" }}
                        >
                          {pic ? (
                            <img
                              src={resizeCover(pic, 120)}
                              alt={title}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          ) : m.kind === "my-playlist" ? (
                            <ListMusic
                              className="w-4 h-4"
                              style={{ color: "var(--text-tertiary)" }}
                            />
                          ) : (
                            <Disc3
                              className="w-4 h-4"
                              style={{ color: "var(--text-tertiary)" }}
                            />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-medium truncate">
                            {renderHighlightedText(title, query)}
                          </div>
                          <div
                            className="text-[11px] truncate flex items-center gap-1.5"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <span
                              className="px-1.5 py-[1px] rounded text-[9.5px] font-semibold shrink-0"
                              style={{
                                backgroundColor: "var(--bg-input)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              {badge}
                            </span>
                            {sub && <span className="truncate">{sub}</span>}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Keyword completions */}
            {keywordItems.length > 0 && (
              <div>
                {keywordItems[0].kind === "keyword" && (
                  <div className="flex items-center justify-between px-2.5 pb-1">
                    <span
                      className="text-[11px] font-semibold tracking-[-0.01em]"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      {t("search.suggestKeywords")}
                    </span>
                    <span
                      className="text-[10.5px]"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      {t("search.suggestTabHint")}
                    </span>
                  </div>
                )}
                <div className="space-y-0.5">
                  {keywordItems.map((item) => {
                    const idx = indexByKey.get(item.key) ?? -1;
                    const isActive = idx === activeIndex;
                    return (
                      <div
                        key={item.key}
                        id={`${listboxId}-opt-${idx}`}
                        role="option"
                        aria-selected={isActive}
                        onPointerEnter={() => onHoverIndex(idx)}
                        onClick={() => onSelectItem(item)}
                        className={rowClass(isActive)}
                        style={rowStyle(isActive)}
                      >
                        <Search
                          className="w-3.5 h-3.5 shrink-0"
                          style={{ color: "var(--text-tertiary)" }}
                        />
                        <span className="flex-1 min-w-0 truncate text-[13px]">
                          {item.kind === "search-raw"
                            ? t("search.suggestSearchFor", {
                                keyword: item.keyword,
                              })
                            : renderHighlightedText(item.keyword, query)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Online Artists */}
            {artistItems.length > 0 && (
              <div>
                <div
                  className="px-2.5 pb-1 text-[11px] font-semibold tracking-[-0.01em]"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {t("search.sectionArtists")}
                </div>
                <div className="space-y-0.5">
                  {artistItems.map((item) => {
                    const idx = indexByKey.get(item.key) ?? -1;
                    const isActive = idx === activeIndex;
                    return (
                      <div
                        key={item.key}
                        id={`${listboxId}-opt-${idx}`}
                        role="option"
                        aria-selected={isActive}
                        onPointerEnter={() => onHoverIndex(idx)}
                        onClick={() => onSelectItem(item)}
                        className={rowClass(isActive)}
                        style={rowStyle(isActive)}
                      >
                        <div
                          className="w-8 h-8 rounded-full overflow-hidden shrink-0 flex items-center justify-center"
                          style={{ backgroundColor: "var(--bg-input)" }}
                        >
                          {item.artist.picUrl ? (
                            <img
                              src={resizeCover(item.artist.picUrl, 120)}
                              alt={item.artist.name}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <UserRound
                              className="w-4 h-4"
                              style={{ color: "var(--text-tertiary)" }}
                            />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-medium truncate">
                            {renderHighlightedText(item.artist.name, query)}
                          </div>
                          <div
                            className="text-[11px] truncate"
                            style={{ color: "var(--text-tertiary)" }}
                          >
                            {t("search.artistBadge")}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Online Albums */}
            {albumItems.length > 0 && (
              <div>
                <div
                  className="px-2.5 pb-1 text-[11px] font-semibold tracking-[-0.01em]"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {t("search.sectionAlbums")}
                </div>
                <div className="space-y-0.5">
                  {albumItems.map((item) => {
                    const idx = indexByKey.get(item.key) ?? -1;
                    const isActive = idx === activeIndex;
                    return (
                      <div
                        key={item.key}
                        id={`${listboxId}-opt-${idx}`}
                        role="option"
                        aria-selected={isActive}
                        onPointerEnter={() => onHoverIndex(idx)}
                        onClick={() => onSelectItem(item)}
                        className={rowClass(isActive)}
                        style={rowStyle(isActive)}
                      >
                        <div
                          className="w-8 h-8 rounded-[7px] overflow-hidden shrink-0 flex items-center justify-center"
                          style={{ backgroundColor: "var(--bg-input)" }}
                        >
                          {item.album.picUrl ? (
                            <img
                              src={resizeCover(item.album.picUrl, 120)}
                              alt={item.album.name}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Disc3
                              className="w-4 h-4"
                              style={{ color: "var(--text-tertiary)" }}
                            />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-medium truncate">
                            {renderHighlightedText(item.album.name, query)}
                          </div>
                          <div
                            className="text-[11px] truncate"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {item.album.artistName || t("search.albumBadge")}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Online Songs (with real cover art & direct play) */}
            {songItems.length > 0 && (
              <div>
                <div
                  className="px-2.5 pb-1 text-[11px] font-semibold tracking-[-0.01em]"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {t("search.sectionSongs")}
                </div>
                <div className="space-y-0.5">
                  {songItems.map((item) => {
                    const idx = indexByKey.get(item.key) ?? -1;
                    const isActive = idx === activeIndex;
                    const coverUrl =
                      item.song.track?.album.picUrl || item.song.picUrl;
                    const sub = [item.song.artistName, item.song.albumName]
                      .filter(Boolean)
                      .join(" / ");
                    const fullTrack = item.song.track ?? null;

                    return (
                      <div
                        key={item.key}
                        id={`${listboxId}-opt-${idx}`}
                        role="option"
                        aria-selected={isActive}
                        onPointerEnter={() => onHoverIndex(idx)}
                        onClick={() => onSelectItem(item)}
                        className={rowClass(isActive)}
                        style={rowStyle(isActive)}
                      >
                        <div
                          className="relative w-8 h-8 rounded-[7px] overflow-hidden shrink-0 flex items-center justify-center"
                          style={{ backgroundColor: "var(--bg-input)" }}
                        >
                          {coverUrl ? (
                            <img
                              src={resizeCover(coverUrl, 120)}
                              alt={item.song.albumName || item.song.name}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <Music2
                              className="w-4 h-4"
                              style={{ color: "var(--text-secondary)" }}
                            />
                          )}
                          {fullTrack && (
                            <span className="absolute inset-0 bg-black/0 group-hover:bg-black/38 transition-colors duration-100 flex items-center justify-center text-white opacity-0 group-hover:opacity-100">
                              <AmPlayIcon className="w-3 h-3 ml-0.5" />
                            </span>
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-medium truncate">
                            {renderHighlightedText(item.song.name, query)}
                          </div>
                          {sub && (
                            <div
                              className="text-[11px] truncate"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {sub}
                            </div>
                          )}
                        </div>
                        {fullTrack && (
                          <button
                            type="button"
                            aria-label={t("menu.playNext")}
                            data-tooltip={t("menu.playNext")}
                            onClick={(e) => {
                              e.stopPropagation();
                              onQueueNext(fullTrack);
                            }}
                            className="opacity-0 group-hover:opacity-100 p-1.5 rounded-full hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer transition-opacity duration-100 shrink-0"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            <ListPlus className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Online Playlists */}
            {playlistItems.length > 0 && (
              <div>
                <div
                  className="px-2.5 pb-1 text-[11px] font-semibold tracking-[-0.01em]"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {t("search.sectionPlaylists")}
                </div>
                <div className="space-y-0.5">
                  {playlistItems.map((item) => {
                    const idx = indexByKey.get(item.key) ?? -1;
                    const isActive = idx === activeIndex;
                    return (
                      <div
                        key={item.key}
                        id={`${listboxId}-opt-${idx}`}
                        role="option"
                        aria-selected={isActive}
                        onPointerEnter={() => onHoverIndex(idx)}
                        onClick={() => onSelectItem(item)}
                        className={rowClass(isActive)}
                        style={rowStyle(isActive)}
                      >
                        <div
                          className="w-8 h-8 rounded-[7px] overflow-hidden shrink-0 flex items-center justify-center"
                          style={{ backgroundColor: "var(--bg-input)" }}
                        >
                          {item.playlist.coverImgUrl ? (
                            <img
                              src={resizeCover(item.playlist.coverImgUrl, 120)}
                              alt={item.playlist.name}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <ListMusic
                              className="w-4 h-4"
                              style={{ color: "var(--text-tertiary)" }}
                            />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] font-medium truncate">
                            {renderHighlightedText(item.playlist.name, query)}
                          </div>
                          <div
                            className="text-[11px] truncate tabular-nums"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {item.playlist.trackCount > 0
                              ? t("search.playlistTracksCount", {
                                  count: item.playlist.trackCount,
                                })
                              : t("search.playlistBadge")}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </LiquidGlass>
      </div>
    </div>
  );
}
