import { t } from "../i18n";
import type {
  AlbumColorCacheEntry,
  AlbumWallSortBy,
  AlbumWallSortDir,
  AlbumWallSourceFilter,
  AlbumWallState,
  ArtistBrief,
  LocalLibrarySnapshot,
  WallAlbumItem,
} from "../types/music";

export interface AlbumWallDensityPreset {
  level: number;
  /** Minimum card width (px) used to compute dynamic column count */
  minWidth: number;
  /** Column gap (px) */
  colGap: number;
  /** Row gap (px) when showing metadata below covers */
  rowGap: number;
  /** Row gap (px) when in cover-only mode */
  coverOnlyGap: number;
  /** Corner radius (px) scaled proportionally to cover size */
  radius: number;
  /** Cover thumbnail request size for NetEase CDN `?param=` */
  thumbSize: 300 | 400;
  /** Whether to use slightly compact hover buttons on dense levels */
  compactControls: boolean;
}

/**
 * 6 density levels (0 = ultra-dense mosaic, 5 = large showcase).
 * Default level is 2 (~178px cards, 5–6 cols on standard desktop, 7–9 on wide monitors).
 */
export const ALBUM_WALL_DENSITIES: readonly AlbumWallDensityPreset[] = [
  {
    level: 0,
    minWidth: 112,
    colGap: 12,
    rowGap: 18,
    coverOnlyGap: 10,
    radius: 10,
    thumbSize: 300,
    compactControls: true,
  },
  {
    level: 1,
    minWidth: 142,
    colGap: 16,
    rowGap: 22,
    coverOnlyGap: 12,
    radius: 12,
    thumbSize: 300,
    compactControls: true,
  },
  {
    level: 2,
    minWidth: 176,
    colGap: 20,
    rowGap: 26,
    coverOnlyGap: 14,
    radius: 14,
    thumbSize: 400,
    compactControls: false,
  },
  {
    level: 3,
    minWidth: 210,
    colGap: 22,
    rowGap: 28,
    coverOnlyGap: 16,
    radius: 15,
    thumbSize: 400,
    compactControls: false,
  },
  {
    level: 4,
    minWidth: 248,
    colGap: 24,
    rowGap: 30,
    coverOnlyGap: 18,
    radius: 16,
    thumbSize: 400,
    compactControls: false,
  },
  {
    level: 5,
    minWidth: 292,
    colGap: 26,
    rowGap: 32,
    coverOnlyGap: 20,
    radius: 18,
    thumbSize: 400,
    compactControls: false,
  },
];

export const MAX_DENSITY_LEVEL = ALBUM_WALL_DENSITIES.length - 1;

export function getDensityPreset(level: number): AlbumWallDensityPreset {
  const clamped = Math.max(0, Math.min(MAX_DENSITY_LEVEL, Math.round(level)));
  return ALBUM_WALL_DENSITIES[clamped];
}

export function ncmAlbumWallKey(id: number): string {
  return `ncm:${id}`;
}

export function normalizeCoverCacheKey(picUrl: string): string {
  if (!picUrl) return "";
  const safe = picUrl.startsWith("http://") ? `https://${picUrl.slice(7)}` : picUrl;
  const idx = safe.indexOf("?param=");
  return idx >= 0 ? safe.slice(0, idx) : safe;
}

function formatArtistNames(artists: ArtistBrief[]): string {
  if (!artists || artists.length === 0) return t("common.unknownArtist");
  return artists.map((a) => a.name).filter(Boolean).join(" / ") || t("common.unknownArtist");
}

/**
 * Normalize `(albumName, artistName)` for deduplicating local lossless albums against
 * NetEase albums in the "All" view (preferring local lossless when names match).
 */
export function normalizeAlbumDedupKey(name: string, artist: string): string {
  const clean = (raw: string) =>
    raw
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\u200b-\u200d\ufeff]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const n = clean(name);
  const a = clean(artist);
  if (!n) return "";
  return `${n}\u001f${a}`;
}

function stripLeadingArticle(raw: string): string {
  return raw.replace(/^(?:the|an?)\s+/i, "").trim();
}

function yearFromPublishTime(publishTime: number | null | undefined): number | null {
  if (!publishTime || !Number.isFinite(publishTime) || publishTime <= 0) return null;
  const y = new Date(publishTime).getFullYear();
  return y >= 1900 && y <= 2100 ? y : null;
}

function colorSortRank(entry: AlbumColorCacheEntry | undefined): [number, number, number] {
  if (!entry) return [2, 0, 0]; // Unextracted covers stay at the end
  if (entry.hue !== null && entry.hue !== undefined && Number.isFinite(entry.hue)) {
    // Chromatic covers: group 0, ordered cleanly around the 360° color wheel, tie-break by lightness
    return [0, entry.hue, 1 - entry.lightness];
  }
  // Achromatic covers (black -> gray -> white): group 1
  return [1, entry.lightness, 0];
}

export interface BuildWallOptions {
  sourceFilter: AlbumWallSourceFilter;
  query: string;
  hideSingles: boolean;
  sortBy: AlbumWallSortBy;
  sortDir: AlbumWallSortDir;
}

export interface BuildWallResult {
  items: WallAlbumItem[];
  counts: {
    all: number;
    ncm: number;
    local: number;
  };
}

export function buildWallAlbums(
  wall: AlbumWallState,
  localSnapshot: LocalLibrarySnapshot | null,
  options: BuildWallOptions,
): BuildWallResult {
  const hiddenSet = new Set(wall.hiddenKeys);
  const pinnedOrder = new Map<string, number>();
  wall.pinnedKeys.forEach((key, idx) => {
    if (!pinnedOrder.has(key)) pinnedOrder.set(key, idx);
  });

  // 1. Local lossless albums
  const localItems: WallAlbumItem[] = [];
  const localDedupKeys = new Set<string>();
  for (const al of localSnapshot?.albums ?? []) {
    if (hiddenSet.has(al.key)) continue;
    const artistText = al.albumArtist || formatArtistNames(al.artists);
    const dedup = normalizeAlbumDedupKey(al.name, artistText);
    if (dedup) localDedupKeys.add(dedup);
    localItems.push({
      key: al.key,
      source: "local",
      localKey: al.key,
      name: al.name,
      artists: al.artists.length > 0 ? al.artists : [{ id: 0, name: artistText }],
      artistText,
      picUrl: al.picUrl,
      trackCount: al.trackCount,
      addedAt: al.addedAt || 0,
      year: al.year ?? null,
      publishTime: al.year ? Date.UTC(al.year, 0, 1) : null,
      aliases: [],
      pinned: pinnedOrder.has(al.key),
      isManual: false,
      isNcmSubscribed: false,
      isPurchased: false,
      folderPath: al.folderPath ?? null,
      fileFormat: al.fileFormat,
    });
  }

  // 2. NetEase albums: merge manual picks + (if enabled) synced subscribed/purchased albums
  const ncmMap = new Map<number, WallAlbumItem>();

  if (wall.showNcmSubscribed) {
    for (const sub of wall.ncmSyncedAlbums) {
      const key = ncmAlbumWallKey(sub.id);
      if (hiddenSet.has(key)) continue;
      const cachedMeta = wall.metaCache[String(sub.id)];
      const publishTime =
        (sub.publishTime && sub.publishTime > 0 ? sub.publishTime : null) ??
        (cachedMeta?.publishTime && cachedMeta.publishTime > 0
          ? cachedMeta.publishTime
          : null);
      const trackCount =
        sub.size > 0 ? sub.size : (cachedMeta?.size ?? 0);
      const artistText = formatArtistNames(sub.artists);
      ncmMap.set(sub.id, {
        key,
        source: "ncm",
        ncmId: sub.id,
        name: sub.name,
        artists: sub.artists,
        artistText,
        picUrl: sub.picUrl,
        trackCount,
        addedAt: sub.subTime || 0,
        year: yearFromPublishTime(publishTime),
        publishTime,
        aliases: sub.aliases ?? [],
        pinned: pinnedOrder.has(key),
        isManual: false,
        isNcmSubscribed: sub.isSubscribed,
        isPurchased: sub.isPurchased,
      });
    }
  }

  for (const manual of wall.manualAlbums) {
    const key = ncmAlbumWallKey(manual.id);
    if (hiddenSet.has(key)) continue;
    const cachedMeta = wall.metaCache[String(manual.id)];
    const publishTime =
      (manual.publishTime && manual.publishTime > 0 ? manual.publishTime : null) ??
      (cachedMeta?.publishTime && cachedMeta.publishTime > 0
        ? cachedMeta.publishTime
        : null);
    const existing = ncmMap.get(manual.id);
    if (existing) {
      existing.isManual = true;
      existing.addedAt = Math.max(existing.addedAt, manual.addedAt || 0);
      if (!existing.publishTime && publishTime) {
        existing.publishTime = publishTime;
        existing.year = yearFromPublishTime(publishTime);
      }
      if (existing.trackCount === 0 && manual.size > 0) {
        existing.trackCount = manual.size;
      }
    } else {
      const artistText = formatArtistNames(manual.artists);
      ncmMap.set(manual.id, {
        key,
        source: "ncm",
        ncmId: manual.id,
        name: manual.name,
        artists: manual.artists,
        artistText,
        picUrl: manual.picUrl,
        trackCount: manual.size > 0 ? manual.size : (cachedMeta?.size ?? 0),
        addedAt: manual.addedAt || 0,
        year: yearFromPublishTime(publishTime),
        publishTime,
        aliases: [],
        pinned: pinnedOrder.has(key),
        isManual: true,
        isNcmSubscribed: false,
        isPurchased: false,
      });
    }
  }

  const ncmItems = Array.from(ncmMap.values());

  // Deduplicated "All" list: prefer local lossless over NetEase when normalized (name, artist) matches
  const allItems: WallAlbumItem[] = [
    ...localItems,
    ...ncmItems.filter((item) => {
      const dedup = normalizeAlbumDedupKey(item.name, item.artistText);
      return !dedup || !localDedupKeys.has(dedup);
    }),
  ];

  const counts = {
    all: allItems.length,
    ncm: ncmItems.length,
    local: localItems.length,
  };

  let list =
    options.sourceFilter === "local"
      ? [...localItems]
      : options.sourceFilter === "ncm"
        ? [...ncmItems]
        : allItems;

  // Hide singles filter (keep trackCount === 0 e.g. purchased albums whose count hasn't been fetched yet)
  if (options.hideSingles) {
    list = list.filter((item) => item.trackCount === 0 || item.trackCount >= 4);
  }

  // Live in-wall query filter
  const q = options.query.trim().toLowerCase();
  if (q) {
    list = list.filter((item) => {
      if (item.name.toLowerCase().includes(q)) return true;
      if (item.artistText.toLowerCase().includes(q)) return true;
      if (item.aliases.some((a) => a.toLowerCase().includes(q))) return true;
      return false;
    });
  }

  // Sort: pinned items always stay at the front in their pin order
  const dir = options.sortDir === "asc" ? 1 : -1;
  list.sort((a, b) => {
    const aPin = pinnedOrder.get(a.key);
    const bPin = pinnedOrder.get(b.key);
    if (aPin !== undefined && bPin !== undefined) return aPin - bPin;
    if (aPin !== undefined) return -1;
    if (bPin !== undefined) return 1;

    switch (options.sortBy) {
      case "added": {
        const cmp = (a.addedAt - b.addedAt) * dir;
        return cmp !== 0 ? cmp : a.name.localeCompare(b.name, "zh-CN");
      }
      case "title": {
        const cmp =
          stripLeadingArticle(a.name).localeCompare(
            stripLeadingArticle(b.name),
            "zh-CN",
            { numeric: true, sensitivity: "base" },
          ) * dir;
        return cmp !== 0 ? cmp : a.artistText.localeCompare(b.artistText, "zh-CN");
      }
      case "artist": {
        const cmp =
          stripLeadingArticle(a.artistText).localeCompare(
            stripLeadingArticle(b.artistText),
            "zh-CN",
            { numeric: true, sensitivity: "base" },
          ) * dir;
        if (cmp !== 0) return cmp;
        const ya = a.year ?? 0;
        const yb = b.year ?? 0;
        if (ya !== yb) return yb - ya;
        return a.name.localeCompare(b.name, "zh-CN");
      }
      case "year": {
        const aHas = a.year !== null;
        const bHas = b.year !== null;
        if (aHas !== bHas) return aHas ? -1 : 1; // Always push unknown year to bottom
        if (aHas && bHas) {
          const cmp = ((a.year ?? 0) - (b.year ?? 0)) * dir;
          if (cmp !== 0) return cmp;
          const ptCmp = ((a.publishTime ?? 0) - (b.publishTime ?? 0)) * dir;
          if (ptCmp !== 0) return ptCmp;
        }
        return a.name.localeCompare(b.name, "zh-CN");
      }
      case "tracks": {
        const cmp = (a.trackCount - b.trackCount) * dir;
        return cmp !== 0 ? cmp : a.name.localeCompare(b.name, "zh-CN");
      }
      case "color": {
        const ra = colorSortRank(wall.colorCache[normalizeCoverCacheKey(a.picUrl)]);
        const rb = colorSortRank(wall.colorCache[normalizeCoverCacheKey(b.picUrl)]);
        // Keep unextracted covers at the very end in both asc and desc
        if ((ra[0] === 2) !== (rb[0] === 2)) return ra[0] === 2 ? 1 : -1;
        if (ra[0] !== rb[0]) return (ra[0] - rb[0]) * dir;
        if (ra[1] !== rb[1]) return (ra[1] - rb[1]) * dir;
        if (ra[2] !== rb[2]) return (ra[2] - rb[2]) * dir;
        return a.name.localeCompare(b.name, "zh-CN");
      }
    }
  });

  return { items: list, counts };
}
