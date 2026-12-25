const SEARCH_HISTORY_KEY = "encore:search-history";
const MAX_SEARCH_HISTORY = 10;

export type SearchHistoryEntry =
  | { kind: "keyword"; id: string; keyword: string }
  | {
      kind: "artist";
      id: string;
      artistId: number;
      name: string;
      picUrl: string;
    }
  | {
      kind: "album";
      id: string;
      albumId: number;
      name: string;
      artistName: string;
      picUrl: string;
    }
  | {
      kind: "local-album";
      id: string;
      albumKey: string;
      name: string;
      artistName: string;
      picUrl: string;
    }
  | {
      kind: "playlist";
      id: string;
      playlistId: number;
      name: string;
      picUrl: string;
      trackCount: number;
    };

export type SearchVisitInput =
  | { kind: "artist"; artistId: number; name: string; picUrl: string }
  | {
      kind: "album";
      albumId: number;
      name: string;
      artistName: string;
      picUrl: string;
    }
  | {
      kind: "local-album";
      albumKey: string;
      name: string;
      artistName: string;
      picUrl: string;
    }
  | {
      kind: "playlist";
      playlistId: number;
      name: string;
      picUrl: string;
      trackCount: number;
    };

type HistoryListener = (items: SearchHistoryEntry[]) => void;
const listeners = new Set<HistoryListener>();

function emitHistory(items: SearchHistoryEntry[]) {
  for (const fn of listeners) {
    fn(items);
  }
}

function normalizeEntry(raw: unknown): SearchHistoryEntry | null {
  if (typeof raw === "string") {
    const keyword = raw.trim();
    if (!keyword) return null;
    return {
      kind: "keyword",
      id: `kw:${keyword.toLowerCase()}`,
      keyword,
    };
  }
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  switch (obj.kind) {
    case "keyword": {
      const keyword = typeof obj.keyword === "string" ? obj.keyword.trim() : "";
      if (!keyword) return null;
      return {
        kind: "keyword",
        id: `kw:${keyword.toLowerCase()}`,
        keyword,
      };
    }
    case "artist": {
      const artistId = Number(obj.artistId);
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      if (!Number.isFinite(artistId) || artistId <= 0 || !name) return null;
      return {
        kind: "artist",
        id: `ar:${artistId}`,
        artistId,
        name,
        picUrl: typeof obj.picUrl === "string" ? obj.picUrl : "",
      };
    }
    case "album": {
      const albumId = Number(obj.albumId);
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      if (!Number.isFinite(albumId) || albumId <= 0 || !name) return null;
      return {
        kind: "album",
        id: `al:${albumId}`,
        albumId,
        name,
        artistName: typeof obj.artistName === "string" ? obj.artistName : "",
        picUrl: typeof obj.picUrl === "string" ? obj.picUrl : "",
      };
    }
    case "local-album": {
      const albumKey =
        typeof obj.albumKey === "string" ? obj.albumKey.trim() : "";
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      if (!albumKey || !name) return null;
      return {
        kind: "local-album",
        id: `lal:${albumKey}`,
        albumKey,
        name,
        artistName: typeof obj.artistName === "string" ? obj.artistName : "",
        picUrl: typeof obj.picUrl === "string" ? obj.picUrl : "",
      };
    }
    case "playlist": {
      const playlistId = Number(obj.playlistId);
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      if (!Number.isFinite(playlistId) || playlistId <= 0 || !name) return null;
      const trackCount = Number(obj.trackCount);
      return {
        kind: "playlist",
        id: `pl:${playlistId}`,
        playlistId,
        name,
        picUrl: typeof obj.picUrl === "string" ? obj.picUrl : "",
        trackCount: Number.isFinite(trackCount) && trackCount > 0 ? trackCount : 0,
      };
    }
    default:
      return null;
  }
}

export function readSearchHistory(): SearchHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(SEARCH_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: SearchHistoryEntry[] = [];
    for (const item of parsed) {
      const entry = normalizeEntry(item);
      if (!entry || seen.has(entry.id)) continue;
      seen.add(entry.id);
      out.push(entry);
      if (out.length >= MAX_SEARCH_HISTORY) break;
    }
    return out;
  } catch {
    return [];
  }
}

function writeSearchHistory(items: SearchHistoryEntry[]): SearchHistoryEntry[] {
  const next = items.slice(0, MAX_SEARCH_HISTORY);
  try {
    window.localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota / private mode failures.
  }
  emitHistory(next);
  return next;
}

function prependHistoryEntry(entry: SearchHistoryEntry): SearchHistoryEntry[] {
  const prev = readSearchHistory().filter((item) => item.id !== entry.id);
  return writeSearchHistory([entry, ...prev]);
}

export function recordSearchHistory(keyword: string): SearchHistoryEntry[] {
  const trimmed = keyword.trim();
  if (!trimmed) return readSearchHistory();
  return prependHistoryEntry({
    kind: "keyword",
    id: `kw:${trimmed.toLowerCase()}`,
    keyword: trimmed,
  });
}

export function recordSearchVisit(input: SearchVisitInput): SearchHistoryEntry[] {
  switch (input.kind) {
    case "artist":
      return prependHistoryEntry({
        ...input,
        id: `ar:${input.artistId}`,
      });
    case "album":
      return prependHistoryEntry({
        ...input,
        id: `al:${input.albumId}`,
      });
    case "local-album":
      return prependHistoryEntry({
        ...input,
        id: `lal:${input.albumKey}`,
      });
    case "playlist":
      return prependHistoryEntry({
        ...input,
        id: `pl:${input.playlistId}`,
      });
  }
}

export function removeSearchHistoryEntry(id: string): SearchHistoryEntry[] {
  const prev = readSearchHistory().filter((item) => item.id !== id);
  return writeSearchHistory(prev);
}

export function clearSearchHistory(): SearchHistoryEntry[] {
  return writeSearchHistory([]);
}

export function subscribeSearchHistory(listener: HistoryListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
