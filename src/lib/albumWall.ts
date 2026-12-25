import { t } from "../i18n";
import type {
  AlbumColorCacheEntry,
  AlbumWallSortBy,
  AlbumWallSortDir,
  AlbumWallSourceFilter,
  AlbumWallState,
  ArtistBrief,
  CollectedAlbumOrigin,
  LocalLibrarySnapshot,
  WallAlbumItem,
} from "../types/music";

export type AlbumWallControlMode = "mini" | "compact" | "normal";

export interface AlbumWallDensityPreset {
  level: number;
  /** Minimum card width (px) used to compute dynamic column count */
  minWidth: number;
  /** Column gap (px) when showing metadata below covers */
  colGap: number;
  /** Row gap (px) when showing metadata below covers */
  rowGap: number;
  /** Uniform gap (px) when metadata is hidden (cover-only or zoomed-out auto-hide) */
  coverOnlyGap: number;
  /** Corner radius (px) scaled proportionally to cover size */
  radius: number;
  /** Cover thumbnail request size for NetEase CDN `?param=` */
  thumbSize: 160 | 200 | 240 | 300 | 400;
  /** Automatically hide title & artist text below readable threshold */
  autoHideMeta: boolean;
  /** Sub-linearly scaled album title font size (px) */
  titleSize: number;
  /** Album title line-height (px) */
  titleLineHeight: number;
  /** Sub-linearly scaled artist font size (px) */
  artistSize: number;
  /** Artist line-height (px) */
  artistLineHeight: number;
  /** Gap between cover bottom and title (px) */
  metaTopGap: number;
  /** Gap between title and artist (px) */
  artistTopGap: number;
  /** Exact metadata block height (px) used for virtualized row geometry */
  metaHeight: number;
  /** Hover overlay button sizing/layout */
  controlMode: AlbumWallControlMode;
}

/**
 * 12 fine-grained density levels (0 = 38px ultra-dense mosaic, 11 = 290px large showcase).
 * Levels 0–4 automatically hide album title & artist for a clean mosaic cover wall.
 * Levels 5–11 scale typography sub-linearly so titles stay crisp and legible.
 * Default level is 8 (~176px cards).
 */
export const CURRENT_WALL_SCHEMA_VERSION = 7;
export const DEFAULT_DENSITY_LEVEL = 8;

export const ALBUM_WALL_DENSITIES: readonly AlbumWallDensityPreset[] = [
  {
    level: 0,
    minWidth: 38,
    colGap: 4,
    rowGap: 4,
    coverOnlyGap: 4,
    radius: 4,
    thumbSize: 160,
    autoHideMeta: true,
    titleSize: 11,
    titleLineHeight: 15,
    artistSize: 10,
    artistLineHeight: 14,
    metaTopGap: 0,
    artistTopGap: 0,
    metaHeight: 0,
    controlMode: "mini",
  },
  {
    level: 1,
    minWidth: 48,
    colGap: 5,
    rowGap: 5,
    coverOnlyGap: 5,
    radius: 5,
    thumbSize: 160,
    autoHideMeta: true,
    titleSize: 11,
    titleLineHeight: 15,
    artistSize: 10,
    artistLineHeight: 14,
    metaTopGap: 0,
    artistTopGap: 0,
    metaHeight: 0,
    controlMode: "mini",
  },
  {
    level: 2,
    minWidth: 60,
    colGap: 6,
    rowGap: 6,
    coverOnlyGap: 6,
    radius: 6,
    thumbSize: 160,
    autoHideMeta: true,
    titleSize: 11,
    titleLineHeight: 15,
    artistSize: 10,
    artistLineHeight: 14,
    metaTopGap: 0,
    artistTopGap: 0,
    metaHeight: 0,
    controlMode: "mini",
  },
  {
    level: 3,
    minWidth: 74,
    colGap: 8,
    rowGap: 8,
    coverOnlyGap: 7,
    radius: 7,
    thumbSize: 200,
    autoHideMeta: true,
    titleSize: 11,
    titleLineHeight: 15,
    artistSize: 10,
    artistLineHeight: 14,
    metaTopGap: 0,
    artistTopGap: 0,
    metaHeight: 0,
    controlMode: "mini",
  },
  {
    level: 4,
    minWidth: 90,
    colGap: 10,
    rowGap: 10,
    coverOnlyGap: 8,
    radius: 8,
    thumbSize: 240,
    autoHideMeta: true,
    titleSize: 11,
    titleLineHeight: 15,
    artistSize: 10,
    artistLineHeight: 14,
    metaTopGap: 0,
    artistTopGap: 0,
    metaHeight: 0,
    controlMode: "compact",
  },
  {
    level: 5,
    minWidth: 108,
    colGap: 12,
    rowGap: 16,
    coverOnlyGap: 10,
    radius: 10,
    thumbSize: 300,
    autoHideMeta: false,
    titleSize: 11.5,
    titleLineHeight: 16,
    artistSize: 10.5,
    artistLineHeight: 14,
    metaTopGap: 5,
    artistTopGap: 1,
    metaHeight: 36,
    controlMode: "compact",
  },
  {
    level: 6,
    minWidth: 128,
    colGap: 14,
    rowGap: 19,
    coverOnlyGap: 11,
    radius: 11,
    thumbSize: 300,
    autoHideMeta: false,
    titleSize: 12,
    titleLineHeight: 17,
    artistSize: 11,
    artistLineHeight: 15,
    metaTopGap: 6,
    artistTopGap: 1,
    metaHeight: 39,
    controlMode: "compact",
  },
  {
    level: 7,
    minWidth: 150,
    colGap: 17,
    rowGap: 22,
    coverOnlyGap: 13,
    radius: 12,
    thumbSize: 300,
    autoHideMeta: false,
    titleSize: 12.5,
    titleLineHeight: 18,
    artistSize: 11.5,
    artistLineHeight: 16,
    metaTopGap: 7,
    artistTopGap: 2,
    metaHeight: 43,
    controlMode: "normal",
  },
  {
    level: 8,
    minWidth: 176,
    colGap: 20,
    rowGap: 26,
    coverOnlyGap: 14,
    radius: 14,
    thumbSize: 400,
    autoHideMeta: false,
    titleSize: 13,
    titleLineHeight: 20,
    artistSize: 12,
    artistLineHeight: 18,
    metaTopGap: 8,
    artistTopGap: 2,
    metaHeight: 48,
    controlMode: "normal",
  },
  {
    level: 9,
    minWidth: 208,
    colGap: 22,
    rowGap: 28,
    coverOnlyGap: 16,
    radius: 15,
    thumbSize: 400,
    autoHideMeta: false,
    titleSize: 13.5,
    titleLineHeight: 20,
    artistSize: 12.5,
    artistLineHeight: 18,
    metaTopGap: 8,
    artistTopGap: 2,
    metaHeight: 48,
    controlMode: "normal",
  },
  {
    level: 10,
    minWidth: 246,
    colGap: 24,
    rowGap: 30,
    coverOnlyGap: 18,
    radius: 16,
    thumbSize: 400,
    autoHideMeta: false,
    titleSize: 14,
    titleLineHeight: 21,
    artistSize: 13,
    artistLineHeight: 19,
    metaTopGap: 9,
    artistTopGap: 2,
    metaHeight: 51,
    controlMode: "normal",
  },
  {
    level: 11,
    minWidth: 290,
    colGap: 26,
    rowGap: 32,
    coverOnlyGap: 20,
    radius: 18,
    thumbSize: 400,
    autoHideMeta: false,
    titleSize: 14.5,
    titleLineHeight: 22,
    artistSize: 13,
    artistLineHeight: 19,
    metaTopGap: 9,
    artistTopGap: 2,
    metaHeight: 52,
    controlMode: "normal",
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

export function qqAlbumWallKey(mid: string): string {
  return `qq:${mid}`;
}

export function amAlbumWallKey(mid: string): string {
  return `am:${mid}`;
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
  sortBy: AlbumWallSortBy;
  sortDir: AlbumWallSortDir;
  /** Albums referenced by playlist tracks, shown on the wall only in "all albums" mode. */
  originAlbums?: CollectedAlbumOrigin[];
}

export interface BuildWallResult {
  items: WallAlbumItem[];
  counts: {
    all: number;
    ncm: number;
    qq: number;
    am: number;
    local: number;
  };
}

export function buildWallAlbums(
  wall: AlbumWallState,
  localSnapshot: LocalLibrarySnapshot | null,
  options: BuildWallOptions,
): BuildWallResult {
  const hiddenSet = new Set(wall.hiddenKeys);
  const pickedLocalSet = new Set(wall.pickedLocalKeys);
  const customTitles = wall.customTitles ?? {};
  const pinnedOrder = new Map<string, number>();
  wall.pinnedKeys.forEach((key, idx) => {
    if (!pinnedOrder.has(key)) pinnedOrder.set(key, idx);
  });
  const customOrderMap = new Map<string, number>();
  (wall.customOrder ?? []).forEach((key, idx) => {
    if (!customOrderMap.has(key)) customOrderMap.set(key, idx);
  });

  // 1. Local lossless albums (opt-in by default unless showLocalAlbums is enabled;
  //    hidden entirely in "仅显示收藏专辑" mode)
  const localItems: WallAlbumItem[] = [];
  const localDedupKeys = new Set<string>();
  for (const al of wall.onlyCollectedAlbums ? [] : (localSnapshot?.albums ?? [])) {
    if (hiddenSet.has(al.key)) continue;
    if (!wall.showLocalAlbums && !pickedLocalSet.has(al.key)) continue;
    const artistText = al.albumArtist || formatArtistNames(al.artists);
    const customName = customTitles[al.key]?.trim();
    const displayName = customName || al.name;
    const origDedup = normalizeAlbumDedupKey(al.name, artistText);
    if (origDedup) localDedupKeys.add(origDedup);
    const dispDedup = normalizeAlbumDedupKey(displayName, artistText);
    if (dispDedup) localDedupKeys.add(dispDedup);
    localItems.push({
      key: al.key,
      source: "local",
      localKey: al.key,
      name: displayName,
      originalName: al.name,
      artists: al.artists.length > 0 ? al.artists : [{ id: 0, name: artistText }],
      artistText,
      picUrl: al.picUrl,
      trackCount: al.trackCount,
      addedAt: al.addedAt || 0,
      year: al.year ?? null,
      publishTime: al.year ? Date.UTC(al.year, 0, 1) : null,
      aliases: [],
      pinned: pinnedOrder.has(al.key),
      isManual: pickedLocalSet.has(al.key),
      isNcmSubscribed: false,
      isPurchased: false,
      folderPath: al.folderPath ?? null,
      fileFormat: al.fileFormat,
    });
  }

  // 2. NetEase albums
  //    - Only collected albums: albums genuinely favorited on NetEase (subscribed/purchased)
  //    - All albums: albums referenced by tracks in any current playlist (excluding "recently
  //      played" history), without mixing in old favorites that are no longer in a playlist
  const ncmMap = new Map<number, WallAlbumItem>();
  const syncedById = new Map(wall.ncmSyncedAlbums.map((sub) => [sub.id, sub]));
  // Playlist albums have no favorite timestamp, so their original order in the
  // "Manage Album Wall" list is used as the basis for "recently added".
  const originRank = new Map<string, number>();
  (options.originAlbums ?? []).forEach((origin, index) => {
    const key = ncmAlbumWallKey(origin.id);
    if (!originRank.has(key)) originRank.set(key, index);
  });

  if (wall.onlyCollectedAlbums) {
    for (const sub of wall.ncmSyncedAlbums) {
      const key = ncmAlbumWallKey(sub.id);
      if (hiddenSet.has(key)) continue;
      const cachedMeta = wall.metaCache[String(sub.id)];
      const publishTime =
        (sub.publishTime && sub.publishTime > 0 ? sub.publishTime : null) ??
        (cachedMeta?.publishTime && cachedMeta.publishTime > 0
          ? cachedMeta.publishTime
          : null);
      const trackCount = sub.size > 0 ? sub.size : (cachedMeta?.size ?? 0);
      const artistText = formatArtistNames(sub.artists);
      const customName = customTitles[key]?.trim();
      ncmMap.set(sub.id, {
        key,
        source: "ncm",
        ncmId: sub.id,
        name: customName || sub.name,
        originalName: sub.name,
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

  // All-albums mode: albums appearing in playlist tracks are shown on the wall directly,
  // without changing their collected status.
  if (!wall.onlyCollectedAlbums) {
    for (const origin of options.originAlbums ?? []) {
      if (ncmMap.has(origin.id)) continue;
      const key = ncmAlbumWallKey(origin.id);
      if (hiddenSet.has(key)) continue;
      const synced = syncedById.get(origin.id);
      const artistText = formatArtistNames(origin.artists);
      const customName = customTitles[key]?.trim();
      const cachedMeta = wall.metaCache[String(origin.id)];
      const publishTime =
        (synced?.publishTime && synced.publishTime > 0
          ? synced.publishTime
          : null) ??
        (cachedMeta?.publishTime && cachedMeta.publishTime > 0
          ? cachedMeta.publishTime
          : null);
      ncmMap.set(origin.id, {
        key,
        source: "ncm",
        ncmId: origin.id,
        name: customName || origin.name,
        originalName: origin.name,
        artists: origin.artists,
        artistText,
        picUrl: origin.picUrl,
        trackCount:
          synced && synced.size > 0
            ? synced.size
            : (cachedMeta?.size ?? 0),
        addedAt: synced?.subTime || 0,
        year: yearFromPublishTime(publishTime),
        publishTime,
        aliases: synced?.aliases ?? [],
        pinned: pinnedOrder.has(key),
        isManual: false,
        isNcmSubscribed: synced?.isSubscribed ?? false,
        isPurchased: synced?.isPurchased ?? false,
      });
    }
  }

  const qqItems: WallAlbumItem[] = [];
  const seenQqMids = new Set<string>();
  const amItems: WallAlbumItem[] = [];
  const seenAmMids = new Set<string>();
  for (const manual of wall.manualAlbums) {
    if (manual.source === "am") {
      const mid = manual.mid?.trim();
      if (!mid || seenAmMids.has(mid)) continue;
      seenAmMids.add(mid);
      const key = amAlbumWallKey(mid);
      if (hiddenSet.has(key)) continue;
      const publishTime =
        manual.publishTime && manual.publishTime > 0 ? manual.publishTime : null;
      const artistText = formatArtistNames(manual.artists);
      const customName = customTitles[key]?.trim();
      amItems.push({
        key,
        source: "am",
        amMid: mid,
        name: customName || manual.name,
        originalName: manual.name,
        artists: manual.artists,
        artistText,
        picUrl: manual.picUrl,
        trackCount: manual.size > 0 ? manual.size : 0,
        addedAt: manual.addedAt || 0,
        year: yearFromPublishTime(publishTime),
        publishTime,
        aliases: [],
        pinned: pinnedOrder.has(key),
        isManual: true,
        isNcmSubscribed: false,
        isPurchased: false,
      });
      continue;
    }
    if (manual.source === "qq") {
      const mid = manual.mid?.trim();
      if (!mid || seenQqMids.has(mid)) continue;
      seenQqMids.add(mid);
      const key = qqAlbumWallKey(mid);
      if (hiddenSet.has(key)) continue;
      const publishTime =
        manual.publishTime && manual.publishTime > 0 ? manual.publishTime : null;
      const artistText = formatArtistNames(manual.artists);
      const customName = customTitles[key]?.trim();
      qqItems.push({
        key,
        source: "qq",
        qqMid: mid,
        name: customName || manual.name,
        originalName: manual.name,
        artists: manual.artists,
        artistText,
        picUrl: manual.picUrl,
        trackCount: manual.size > 0 ? manual.size : 0,
        addedAt: manual.addedAt || 0,
        year: yearFromPublishTime(publishTime),
        publishTime,
        aliases: [],
        pinned: pinnedOrder.has(key),
        isManual: true,
        isNcmSubscribed: false,
        isPurchased: false,
      });
      continue;
    }
    if (wall.onlyCollectedAlbums) continue;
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
      const customName = customTitles[key]?.trim();
      ncmMap.set(manual.id, {
        key,
        source: "ncm",
        ncmId: manual.id,
        name: customName || manual.name,
        originalName: manual.name,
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
  const onlineItems = [...amItems, ...qqItems, ...ncmItems];

  // Deduplicated "All" list: prefer local lossless over online when normalized (name, artist) matches.
  // Skip per-album NFKC normalization when there are no local albums to deduplicate against.
  const allItems: WallAlbumItem[] =
    localDedupKeys.size === 0
      ? [...onlineItems]
      : [
          ...localItems,
          ...onlineItems.filter((item) => {
            const origDedup = normalizeAlbumDedupKey(item.originalName, item.artistText);
            const dispDedup = normalizeAlbumDedupKey(item.name, item.artistText);
            return (
              (!origDedup || !localDedupKeys.has(origDedup)) &&
              (!dispDedup || !localDedupKeys.has(dispDedup))
            );
          }),
        ];

  const counts = {
    all: allItems.length,
    ncm: ncmItems.length,
    qq: qqItems.length,
    am: amItems.length,
    local: localItems.length,
  };

  let list =
    options.sourceFilter === "local"
      ? [...localItems]
      : options.sourceFilter === "ncm"
        ? [...ncmItems]
        : options.sourceFilter === "qq"
          ? [...qqItems]
          : options.sourceFilter === "am"
            ? [...amItems]
            : allItems;

  // Live in-wall query filter
  const q = options.query.trim().toLowerCase();
  if (q) {
    list = list.filter((item) => {
      if (item.name.toLowerCase().includes(q)) return true;
      if (item.originalName.toLowerCase().includes(q)) return true;
      if (item.artistText.toLowerCase().includes(q)) return true;
      if (item.aliases.some((a) => a.toLowerCase().includes(q))) return true;
      return false;
    });
  }

  // Sort: pinned items always stay at the front in their pin order
  const dir = options.sortDir === "asc" ? 1 : -1;
  // 手动排序在尚未覆盖当前全部专辑时（从未拖拽过，或新增了专辑），默认按「最近添加」排序
  const hasCompleteCustomOrder =
    options.sortBy !== "custom" ||
    list.every((item) => customOrderMap.has(item.key));
  const sortBy =
    options.sortBy === "custom" && !hasCompleteCustomOrder
      ? "added"
      : options.sortBy;
  list.sort((a, b) => {
    const aPin = pinnedOrder.get(a.key);
    const bPin = pinnedOrder.get(b.key);
    if (aPin !== undefined && bPin !== undefined) return aPin - bPin;
    if (aPin !== undefined) return -1;
    if (bPin !== undefined) return 1;

    switch (sortBy) {
      case "custom": {
        const aOrd = customOrderMap.get(a.key);
        const bOrd = customOrderMap.get(b.key);
        if (aOrd !== undefined && bOrd !== undefined) {
          return (aOrd - bOrd) * dir;
        }
        // Keep newly added albums (not yet placed in customOrder) at the front
        if (aOrd === undefined && bOrd !== undefined) return -1;
        if (aOrd !== undefined && bOrd === undefined) return 1;
        // 「最近添加」按“越新越靠前”为升序方向
        const addedCmp = (b.addedAt - a.addedAt) * dir;
        return addedCmp !== 0
          ? addedCmp
          : a.name.localeCompare(b.name, "zh-CN") * dir;
      }
      case "added": {
        // All-albums mode: playlist albums use the exact same order as "Manage Album Wall".
        const aRank = originRank.get(a.key);
        const bRank = originRank.get(b.key);
        if (
          !wall.onlyCollectedAlbums &&
          aRank !== undefined &&
          bRank !== undefined
        ) {
          return (aRank - bRank) * dir;
        }
        // 「最近添加」按“越新越靠前”为升序方向
        const cmp = (b.addedAt - a.addedAt) * dir;
        return cmp !== 0
          ? cmp
          : a.name.localeCompare(b.name, "zh-CN") * dir;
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
