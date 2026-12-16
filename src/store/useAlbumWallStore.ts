import { create } from "zustand";
import { t } from "../i18n";
import {
  MAX_DENSITY_LEVEL,
  ncmAlbumWallKey,
  normalizeCoverCacheKey,
} from "../lib/albumWall";
import { extractCoverColorSort } from "../lib/coverPalette";
import { api, isTauriRuntime } from "../lib/tauri";
import type {
  AlbumColorCacheEntry,
  AlbumMetaCacheEntry,
  AlbumWallSortBy,
  AlbumWallSortDir,
  AlbumWallSourceFilter,
  AlbumWallState,
  ManualWallAlbum,
} from "../types/music";
import { useUiStore } from "./useUiStore";

const DEFAULT_WALL_STATE: AlbumWallState = {
  showNcmSubscribed: true,
  manualAlbums: [],
  ncmSyncedAlbums: [],
  ncmSyncedUserId: null,
  ncmSyncCount: null,
  ncmSyncPaidCount: null,
  ncmSyncHeadId: null,
  ncmSyncHeadSubTime: null,
  ncmSyncedAt: 0,
  hiddenKeys: [],
  pinnedKeys: [],
  metaCache: {},
  colorCache: {},
  density: 2,
  coverOnly: false,
  sortBy: "added",
  sortDir: "desc",
  hideSingles: false,
};

function normalizeWallState(raw: Partial<AlbumWallState> | null | undefined): AlbumWallState {
  if (!raw) return { ...DEFAULT_WALL_STATE };
  const sortBy =
    raw.sortBy === "added" ||
    raw.sortBy === "title" ||
    raw.sortBy === "artist" ||
    raw.sortBy === "year" ||
    raw.sortBy === "tracks" ||
    raw.sortBy === "color"
      ? raw.sortBy
      : "added";
  const sortDir = raw.sortDir === "asc" ? "asc" : "desc";
  const density =
    typeof raw.density === "number" && Number.isFinite(raw.density)
      ? Math.max(0, Math.min(MAX_DENSITY_LEVEL, Math.round(raw.density)))
      : 2;
  return {
    showNcmSubscribed:
      typeof raw.showNcmSubscribed === "boolean" ? raw.showNcmSubscribed : true,
    manualAlbums: Array.isArray(raw.manualAlbums) ? raw.manualAlbums : [],
    ncmSyncedAlbums: Array.isArray(raw.ncmSyncedAlbums) ? raw.ncmSyncedAlbums : [],
    ncmSyncedUserId:
      typeof raw.ncmSyncedUserId === "number" ? raw.ncmSyncedUserId : null,
    ncmSyncCount: typeof raw.ncmSyncCount === "number" ? raw.ncmSyncCount : null,
    ncmSyncPaidCount:
      typeof raw.ncmSyncPaidCount === "number" ? raw.ncmSyncPaidCount : null,
    ncmSyncHeadId: typeof raw.ncmSyncHeadId === "number" ? raw.ncmSyncHeadId : null,
    ncmSyncHeadSubTime:
      typeof raw.ncmSyncHeadSubTime === "number" ? raw.ncmSyncHeadSubTime : null,
    ncmSyncedAt: typeof raw.ncmSyncedAt === "number" ? raw.ncmSyncedAt : 0,
    hiddenKeys: Array.isArray(raw.hiddenKeys) ? raw.hiddenKeys : [],
    pinnedKeys: Array.isArray(raw.pinnedKeys) ? raw.pinnedKeys : [],
    metaCache: raw.metaCache && typeof raw.metaCache === "object" ? raw.metaCache : {},
    colorCache:
      raw.colorCache && typeof raw.colorCache === "object" ? raw.colorCache : {},
    density,
    coverOnly: Boolean(raw.coverOnly),
    sortBy,
    sortDir,
    hideSingles: Boolean(raw.hideSingles),
  };
}

let persistTimer: number | null = null;
let bootstrapPromise: Promise<void> | null = null;
let yearBackfillRunId = 0;
let colorExtractRunId = 0;

function schedulePersist(wall: AlbumWallState): void {
  if (!isTauriRuntime()) return;
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
  }
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    void api.saveAlbumWallState(wall).catch(() => {});
  }, 350);
}

interface AlbumWallStore {
  wall: AlbumWallState;
  hydrated: boolean;
  syncing: boolean;
  syncError: string;
  sourceFilter: AlbumWallSourceFilter;
  query: string;
  savedScrollTop: number;
  manageDialogOpen: boolean;
  yearBackfillProgress: { done: number; total: number } | null;
  colorExtractProgress: { done: number; total: number } | null;

  bootstrap: () => Promise<void>;
  syncNcm: (userId: number | null, force?: boolean) => Promise<void>;
  setSourceFilter: (filter: AlbumWallSourceFilter) => void;
  setQuery: (query: string) => void;
  setSavedScrollTop: (top: number) => void;
  setManageDialogOpen: (open: boolean) => void;

  setShowNcmSubscribed: (enabled: boolean) => void;
  setDensity: (density: number) => void;
  stepDensity: (delta: number) => boolean;
  setCoverOnly: (coverOnly: boolean) => void;
  setHideSingles: (hideSingles: boolean) => void;
  setSort: (sortBy: AlbumWallSortBy, sortDir?: AlbumWallSortDir) => void;

  isNcmAlbumOnWall: (albumId: number) => boolean;
  addManualAlbum: (album: Omit<ManualWallAlbum, "addedAt">) => void;
  removeOrHideNcmAlbum: (albumId: number, albumName?: string) => void;
  toggleNcmAlbumOnWall: (album: Omit<ManualWallAlbum, "addedAt">) => boolean;
  setAlbumHidden: (key: string, hidden: boolean) => void;
  setHiddenKeysBatch: (keys: string[], hidden: boolean) => void;
  togglePin: (key: string) => void;

  recordAlbumMeta: (albumId: number, entry: AlbumMetaCacheEntry) => void;
  startYearBackfill: (albumIds: number[]) => void;
  stopYearBackfill: () => void;
  startColorExtraction: (
    items: Array<{ picUrl: string }>,
    proxyPort: number | null,
  ) => void;
  stopColorExtraction: () => void;
}

export const useAlbumWallStore = create<AlbumWallStore>((set, get) => {
  const mutateWall = (updater: (prev: AlbumWallState) => AlbumWallState) => {
    set((state) => {
      const next = updater(state.wall);
      schedulePersist(next);
      return { wall: next };
    });
  };

  return {
    wall: { ...DEFAULT_WALL_STATE },
    hydrated: false,
    syncing: false,
    syncError: "",
    sourceFilter: "all",
    query: "",
    savedScrollTop: 0,
    manageDialogOpen: false,
    yearBackfillProgress: null,
    colorExtractProgress: null,

    bootstrap: async () => {
      if (!isTauriRuntime()) {
        set({ hydrated: true });
        return;
      }
      if (get().hydrated) return;
      if (bootstrapPromise) return bootstrapPromise;
      bootstrapPromise = (async () => {
        try {
          const loaded = await api.getAlbumWallState();
          set({ wall: normalizeWallState(loaded), hydrated: true });
        } catch {
          set({ hydrated: true });
        } finally {
          bootstrapPromise = null;
        }
      })();
      return bootstrapPromise;
    },

    syncNcm: async (userId, force = false) => {
      if (!isTauriRuntime() || !userId) return;
      if (!get().hydrated) {
        await get().bootstrap();
      }
      if (get().syncing) return;

      const prev = get().wall;
      const sameUser = prev.ncmSyncedUserId === userId;
      const shouldForce = force || !sameUser || prev.ncmSyncedAt === 0;

      set({ syncing: true, syncError: "" });
      try {
        const res = await api.ncmSyncSubAlbums({
          cachedCount: sameUser ? prev.ncmSyncCount : null,
          cachedPaidCount: sameUser ? prev.ncmSyncPaidCount : null,
          cachedHeadId: sameUser ? prev.ncmSyncHeadId : null,
          cachedHeadSubTime: sameUser ? prev.ncmSyncHeadSubTime : null,
          force: shouldForce,
        });

        mutateWall((cur) => {
          if (res.unchanged && cur.ncmSyncedUserId === userId) {
            return {
              ...cur,
              ncmSyncedAt: Date.now(),
            };
          }
          const nextMeta = { ...cur.metaCache };
          for (const al of res.albums) {
            if (al.publishTime && al.publishTime > 0) {
              nextMeta[String(al.id)] = {
                ...nextMeta[String(al.id)],
                publishTime: al.publishTime,
                albumType: al.albumType ?? nextMeta[String(al.id)]?.albumType ?? null,
                size: al.size > 0 ? al.size : nextMeta[String(al.id)]?.size ?? null,
              };
            }
          }
          return {
            ...cur,
            ncmSyncedAlbums: res.albums,
            ncmSyncedUserId: userId,
            ncmSyncCount: res.count,
            ncmSyncPaidCount: res.paidCount,
            ncmSyncHeadId: res.headId,
            ncmSyncHeadSubTime: res.headSubTime,
            ncmSyncedAt: Date.now(),
            metaCache: nextMeta,
          };
        });

        if (force) {
          const total = get().wall.ncmSyncedAlbums.length;
          useUiStore
            .getState()
            .showToast(t("albumWall.syncedToast", { count: total }));
        }
      } catch (err) {
        const msg = String(err);
        set({ syncError: msg });
        if (force) {
          useUiStore
            .getState()
            .showToast(t("albumWall.syncFailed", { error: msg }));
        }
      } finally {
        set({ syncing: false });
      }
    },

    setSourceFilter: (sourceFilter) => set({ sourceFilter }),
    setQuery: (query) => set({ query }),
    setSavedScrollTop: (savedScrollTop) => set({ savedScrollTop }),
    setManageDialogOpen: (manageDialogOpen) => set({ manageDialogOpen }),

    setShowNcmSubscribed: (showNcmSubscribed) => {
      mutateWall((cur) => ({ ...cur, showNcmSubscribed }));
    },

    setDensity: (density) => {
      const clamped = Math.max(0, Math.min(MAX_DENSITY_LEVEL, Math.round(density)));
      if (get().wall.density === clamped) return;
      mutateWall((cur) => ({ ...cur, density: clamped }));
    },

    stepDensity: (delta) => {
      const current = get().wall.density;
      const next = Math.max(0, Math.min(MAX_DENSITY_LEVEL, current + delta));
      if (next === current) return false;
      mutateWall((cur) => ({ ...cur, density: next }));
      return true;
    },

    setCoverOnly: (coverOnly) => {
      mutateWall((cur) => ({ ...cur, coverOnly }));
    },

    setHideSingles: (hideSingles) => {
      mutateWall((cur) => ({ ...cur, hideSingles }));
    },

    setSort: (sortBy, sortDir) => {
      mutateWall((cur) => {
        const nextDir: AlbumWallSortDir =
          sortDir ??
          (cur.sortBy === sortBy
            ? cur.sortDir === "asc"
              ? "desc"
              : "asc"
            : sortBy === "title" || sortBy === "artist" || sortBy === "color"
              ? "asc"
              : "desc");
        return { ...cur, sortBy, sortDir: nextDir };
      });
    },

    isNcmAlbumOnWall: (albumId) => {
      const wall = get().wall;
      const key = ncmAlbumWallKey(albumId);
      if (wall.hiddenKeys.includes(key)) return false;
      if (wall.manualAlbums.some((a) => a.id === albumId)) return true;
      if (wall.showNcmSubscribed && wall.ncmSyncedAlbums.some((a) => a.id === albumId)) {
        return true;
      }
      return false;
    },

    addManualAlbum: (album) => {
      const key = ncmAlbumWallKey(album.id);
      mutateWall((cur) => {
        const hiddenKeys = cur.hiddenKeys.filter((k) => k !== key);
        const exists = cur.manualAlbums.some((a) => a.id === album.id);
        const manualAlbums = exists
          ? cur.manualAlbums.map((a) =>
              a.id === album.id
                ? {
                    ...a,
                    ...album,
                    addedAt: a.addedAt || Date.now(),
                  }
                : a,
            )
          : [{ ...album, addedAt: Date.now() }, ...cur.manualAlbums];
        const nextMeta =
          album.publishTime && album.publishTime > 0
            ? {
                ...cur.metaCache,
                [String(album.id)]: {
                  ...cur.metaCache[String(album.id)],
                  publishTime: album.publishTime,
                  size: album.size > 0 ? album.size : cur.metaCache[String(album.id)]?.size ?? null,
                },
              }
            : cur.metaCache;
        return { ...cur, hiddenKeys, manualAlbums, metaCache: nextMeta };
      });
      useUiStore
        .getState()
        .showToast(t("albumWall.addedToast", { name: album.name }));
    },

    removeOrHideNcmAlbum: (albumId, albumName) => {
      const key = ncmAlbumWallKey(albumId);
      mutateWall((cur) => {
        const manualAlbums = cur.manualAlbums.filter((a) => a.id !== albumId);
        const inSynced = cur.ncmSyncedAlbums.some((a) => a.id === albumId);
        const hiddenKeys =
          inSynced && !cur.hiddenKeys.includes(key)
            ? [...cur.hiddenKeys, key]
            : cur.hiddenKeys;
        const pinnedKeys = cur.pinnedKeys.filter((k) => k !== key);
        return { ...cur, manualAlbums, hiddenKeys, pinnedKeys };
      });
      if (albumName) {
        useUiStore
          .getState()
          .showToast(t("albumWall.removedToast", { name: albumName }));
      }
    },

    toggleNcmAlbumOnWall: (album) => {
      const currentlyOn = get().isNcmAlbumOnWall(album.id);
      if (currentlyOn) {
        get().removeOrHideNcmAlbum(album.id, album.name);
        return false;
      }
      const key = ncmAlbumWallKey(album.id);
      const wall = get().wall;
      const inSynced = wall.showNcmSubscribed && wall.ncmSyncedAlbums.some((a) => a.id === album.id);
      if (inSynced && wall.hiddenKeys.includes(key)) {
        mutateWall((cur) => ({
          ...cur,
          hiddenKeys: cur.hiddenKeys.filter((k) => k !== key),
        }));
        useUiStore
          .getState()
          .showToast(t("albumWall.addedToast", { name: album.name }));
      } else {
        get().addManualAlbum(album);
      }
      return true;
    },

    setAlbumHidden: (key, hidden) => {
      mutateWall((cur) => {
        const has = cur.hiddenKeys.includes(key);
        if (hidden === has) return cur;
        const hiddenKeys = hidden
          ? [...cur.hiddenKeys, key]
          : cur.hiddenKeys.filter((k) => k !== key);
        const pinnedKeys = hidden
          ? cur.pinnedKeys.filter((k) => k !== key)
          : cur.pinnedKeys;
        return { ...cur, hiddenKeys, pinnedKeys };
      });
    },

    setHiddenKeysBatch: (keys, hidden) => {
      const keySet = new Set(keys);
      mutateWall((cur) => {
        if (hidden) {
          const nextHidden = new Set(cur.hiddenKeys);
          for (const k of keys) nextHidden.add(k);
          return {
            ...cur,
            hiddenKeys: Array.from(nextHidden),
            pinnedKeys: cur.pinnedKeys.filter((k) => !keySet.has(k)),
          };
        }
        return {
          ...cur,
          hiddenKeys: cur.hiddenKeys.filter((k) => !keySet.has(k)),
        };
      });
    },

    togglePin: (key) => {
      const wasPinned = get().wall.pinnedKeys.includes(key);
      mutateWall((cur) => ({
        ...cur,
        pinnedKeys: wasPinned
          ? cur.pinnedKeys.filter((k) => k !== key)
          : [key, ...cur.pinnedKeys],
      }));
      useUiStore
        .getState()
        .showToast(
          wasPinned ? t("albumWall.unpinnedToast") : t("albumWall.pinnedToast"),
        );
    },

    recordAlbumMeta: (albumId, entry) => {
      const idKey = String(albumId);
      const existing = get().wall.metaCache[idKey];
      if (
        existing &&
        existing.publishTime === entry.publishTime &&
        existing.size === entry.size &&
        existing.albumType === entry.albumType
      ) {
        return;
      }
      mutateWall((cur) => ({
        ...cur,
        metaCache: {
          ...cur.metaCache,
          [idKey]: {
            publishTime: entry.publishTime ?? existing?.publishTime ?? null,
            albumType: entry.albumType ?? existing?.albumType ?? null,
            size: entry.size ?? existing?.size ?? null,
          },
        },
      }));
    },

    startYearBackfill: (albumIds) => {
      if (!isTauriRuntime()) return;
      const wall = get().wall;
      const missing = albumIds.filter((id) => {
        const cached = wall.metaCache[String(id)];
        return !cached || !cached.publishTime || cached.publishTime <= 0;
      });
      if (missing.length === 0) {
        set({ yearBackfillProgress: null });
        return;
      }

      const runId = ++yearBackfillRunId;
      set({ yearBackfillProgress: { done: 0, total: missing.length } });

      void (async () => {
        let cursor = 0;
        let done = 0;
        let pendingBatch: Record<string, AlbumMetaCacheEntry> = {};

        const flush = () => {
          const keys = Object.keys(pendingBatch);
          if (keys.length === 0) return;
          const chunk = pendingBatch;
          pendingBatch = {};
          mutateWall((cur) => ({
            ...cur,
            metaCache: { ...cur.metaCache, ...chunk },
          }));
        };

        const worker = async () => {
          while (cursor < missing.length && yearBackfillRunId === runId) {
            const id = missing[cursor++];
            try {
              const detail = await api.ncmAlbumDetail(id);
              if (yearBackfillRunId !== runId) return;
              pendingBatch[String(id)] = {
                publishTime: detail.publishTime > 0 ? detail.publishTime : -1,
                size: detail.tracks.length > 0 ? detail.tracks.length : null,
              };
            } catch {
              // On error, skip without poisoning cache so it can retry later
            }
            done += 1;
            if (done % 4 === 0) {
              flush();
            }
            if (yearBackfillRunId === runId) {
              set({ yearBackfillProgress: { done, total: missing.length } });
            }
            await new Promise((r) => window.setTimeout(r, 320));
          }
        };

        await Promise.all([worker(), worker()]);
        flush();
        if (yearBackfillRunId === runId) {
          set({ yearBackfillProgress: null });
        }
      })();
    },

    stopYearBackfill: () => {
      yearBackfillRunId += 1;
      if (get().yearBackfillProgress !== null) {
        set({ yearBackfillProgress: null });
      }
    },

    startColorExtraction: (items, proxyPort) => {
      const wall = get().wall;
      const seen = new Set<string>();
      const missing: Array<{ cacheKey: string; picUrl: string }> = [];
      for (const item of items) {
        if (!item.picUrl) continue;
        const cacheKey = normalizeCoverCacheKey(item.picUrl);
        if (!cacheKey || seen.has(cacheKey) || wall.colorCache[cacheKey]) continue;
        seen.add(cacheKey);
        missing.push({ cacheKey, picUrl: item.picUrl });
      }
      if (missing.length === 0) {
        set({ colorExtractProgress: null });
        return;
      }

      const runId = ++colorExtractRunId;
      set({ colorExtractProgress: { done: 0, total: missing.length } });

      void (async () => {
        let cursor = 0;
        let done = 0;
        let pendingBatch: Record<string, AlbumColorCacheEntry> = {};

        const flush = () => {
          if (Object.keys(pendingBatch).length === 0) return;
          const chunk = pendingBatch;
          pendingBatch = {};
          mutateWall((cur) => ({
            ...cur,
            colorCache: { ...cur.colorCache, ...chunk },
          }));
        };

        const worker = async () => {
          while (cursor < missing.length && colorExtractRunId === runId) {
            const target = missing[cursor++];
            try {
              const color = await extractCoverColorSort(target.picUrl, proxyPort);
              if (colorExtractRunId !== runId) return;
              if (color) {
                pendingBatch[target.cacheKey] = color;
              }
            } catch {
              // Ignore failed covers
            }
            done += 1;
            if (done % 8 === 0) {
              flush();
            }
            if (colorExtractRunId === runId) {
              set({ colorExtractProgress: { done, total: missing.length } });
            }
            await new Promise((r) => window.setTimeout(r, 24));
          }
        };

        await Promise.all([worker(), worker(), worker(), worker()]);
        flush();
        if (colorExtractRunId === runId) {
          set({ colorExtractProgress: null });
        }
      })();
    },

    stopColorExtraction: () => {
      colorExtractRunId += 1;
      if (get().colorExtractProgress !== null) {
        set({ colorExtractProgress: null });
      }
    },
  };
});
