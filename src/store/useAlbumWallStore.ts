import { create } from "zustand";
import { t } from "../i18n";
import {
  CURRENT_WALL_SCHEMA_VERSION,
  DEFAULT_DENSITY_LEVEL,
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

const LEGACY_V1_DENSITY_MAP = [5, 6, 8, 9, 10, 11] as const;

const DEFAULT_WALL_STATE: AlbumWallState = {
  schemaVersion: CURRENT_WALL_SCHEMA_VERSION,
  showNcmSubscribed: false,
  showLocalAlbums: false,
  pickedLocalKeys: [],
  customTitles: {},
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
  customOrder: [],
  metaCache: {},
  colorCache: {},
  density: DEFAULT_DENSITY_LEVEL,
  coverOnly: false,
  sortBy: "added",
  sortDir: "desc",
  hideSingles: false,
};

function normalizeWallState(
  raw: Partial<AlbumWallState> | null | undefined,
): { state: AlbumWallState; migrated: boolean } {
  if (!raw) return { state: { ...DEFAULT_WALL_STATE }, migrated: false };
  const rawVersion =
    typeof raw.schemaVersion === "number" && Number.isFinite(raw.schemaVersion)
      ? raw.schemaVersion
      : 1;
  const isLegacyV1 = rawVersion < 2;
  const isLegacyPreV3 = rawVersion < CURRENT_WALL_SCHEMA_VERSION;
  const sortBy =
    raw.sortBy === "custom" ||
    raw.sortBy === "added" ||
    raw.sortBy === "title" ||
    raw.sortBy === "artist" ||
    raw.sortBy === "year" ||
    raw.sortBy === "tracks" ||
    raw.sortBy === "color"
      ? raw.sortBy
      : "added";
  const sortDir = raw.sortDir === "asc" ? "asc" : "desc";
  let density = DEFAULT_DENSITY_LEVEL;
  if (typeof raw.density === "number" && Number.isFinite(raw.density)) {
    if (isLegacyV1) {
      const legacyIdx = Math.max(0, Math.min(5, Math.round(raw.density)));
      density = LEGACY_V1_DENSITY_MAP[legacyIdx];
    } else {
      density = Math.max(0, Math.min(MAX_DENSITY_LEVEL, Math.round(raw.density)));
    }
  }
  return {
    migrated: isLegacyPreV3,
    state: {
      schemaVersion: CURRENT_WALL_SCHEMA_VERSION,
      showNcmSubscribed: isLegacyV1
        ? false
        : typeof raw.showNcmSubscribed === "boolean"
          ? raw.showNcmSubscribed
          : false,
      showLocalAlbums: isLegacyPreV3
        ? false
        : typeof raw.showLocalAlbums === "boolean"
          ? raw.showLocalAlbums
          : false,
      pickedLocalKeys: Array.isArray(raw.pickedLocalKeys)
        ? raw.pickedLocalKeys
        : [],
      customTitles:
        raw.customTitles && typeof raw.customTitles === "object"
          ? raw.customTitles
          : {},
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
      customOrder: Array.isArray(raw.customOrder) ? raw.customOrder : [],
      metaCache: raw.metaCache && typeof raw.metaCache === "object" ? raw.metaCache : {},
      colorCache:
        raw.colorCache && typeof raw.colorCache === "object" ? raw.colorCache : {},
      density,
      coverOnly: Boolean(raw.coverOnly),
      sortBy,
      sortDir,
      hideSingles: Boolean(raw.hideSingles),
    },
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

export interface RenameAlbumTarget {
  key: string;
  originalName: string;
  currentName: string;
  artistText: string;
  picUrl: string;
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
  manageDialogTab: "ncm" | "local";
  renameTarget: RenameAlbumTarget | null;
  yearBackfillProgress: { done: number; total: number } | null;
  colorExtractProgress: { done: number; total: number } | null;

  bootstrap: () => Promise<void>;
  syncNcm: (userId: number | null, force?: boolean) => Promise<void>;
  setSourceFilter: (filter: AlbumWallSourceFilter) => void;
  setQuery: (query: string) => void;
  setSavedScrollTop: (top: number) => void;
  setManageDialogOpen: (open: boolean) => void;
  openManageDialog: (tab?: "ncm" | "local") => void;
  setManageDialogTab: (tab: "ncm" | "local") => void;
  setRenameTarget: (target: RenameAlbumTarget | null) => void;

  setShowNcmSubscribed: (enabled: boolean) => void;
  setShowLocalAlbums: (enabled: boolean) => void;
  setDensity: (density: number) => void;
  stepDensity: (delta: number) => boolean;
  setCoverOnly: (coverOnly: boolean) => void;
  setHideSingles: (hideSingles: boolean) => void;
  setSort: (sortBy: AlbumWallSortBy, sortDir?: AlbumWallSortDir) => void;

  isNcmAlbumOnWall: (albumId: number) => boolean;
  isLocalAlbumOnWall: (localKey: string) => boolean;
  addManualAlbum: (album: Omit<ManualWallAlbum, "addedAt">) => void;
  toggleManualAlbumSilent: (album: Omit<ManualWallAlbum, "addedAt">) => void;
  setManualAlbumsBatch: (
    albums: Array<Omit<ManualWallAlbum, "addedAt">>,
    include: boolean,
  ) => void;
  toggleLocalAlbumOnWall: (localKey: string, albumName: string) => boolean;
  toggleLocalAlbumSilent: (localKey: string) => void;
  setPickedLocalKeysBatch: (keys: string[], include: boolean) => void;
  removeOrHideLocalAlbum: (localKey: string, albumName?: string) => void;
  removeOrHideNcmAlbum: (albumId: number, albumName?: string) => void;
  toggleNcmAlbumOnWall: (album: Omit<ManualWallAlbum, "addedAt">) => boolean;
  setAlbumCustomTitle: (key: string, title: string | null) => void;
  setAlbumHidden: (key: string, hidden: boolean) => void;
  setHiddenKeysBatch: (keys: string[], hidden: boolean) => void;
  togglePin: (key: string) => void;
  reorderAlbums: (params: {
    visibleKeys: string[];
    fromIndex: number;
    toIndex: number;
    allCurrentKeys: string[];
  }) => void;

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
    manageDialogTab: "ncm",
    renameTarget: null,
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
          const { state, migrated } = normalizeWallState(loaded);
          set({ wall: state, hydrated: true });
          if (migrated) {
            schedulePersist(state);
          }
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
    openManageDialog: (tab) =>
      set((state) => ({
        manageDialogOpen: true,
        manageDialogTab: tab ?? state.manageDialogTab,
      })),
    setManageDialogTab: (manageDialogTab) => set({ manageDialogTab }),
    setRenameTarget: (renameTarget) => set({ renameTarget }),

    setShowNcmSubscribed: (showNcmSubscribed) => {
      mutateWall((cur) => ({ ...cur, showNcmSubscribed }));
    },

    setShowLocalAlbums: (showLocalAlbums) => {
      mutateWall((cur) => ({ ...cur, showLocalAlbums }));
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
            : sortBy === "custom" ||
                sortBy === "title" ||
                sortBy === "artist" ||
                sortBy === "color"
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

    isLocalAlbumOnWall: (localKey) => {
      const wall = get().wall;
      if (wall.hiddenKeys.includes(localKey)) return false;
      return wall.showLocalAlbums || wall.pickedLocalKeys.includes(localKey);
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

    toggleManualAlbumSilent: (album) => {
      const key = ncmAlbumWallKey(album.id);
      mutateWall((cur) => {
        const exists = cur.manualAlbums.some((a) => a.id === album.id);
        if (exists) {
          return {
            ...cur,
            manualAlbums: cur.manualAlbums.filter((a) => a.id !== album.id),
            pinnedKeys: cur.pinnedKeys.filter((k) => k !== key),
          };
        }
        const hiddenKeys = cur.hiddenKeys.filter((k) => k !== key);
        const manualAlbums = [{ ...album, addedAt: Date.now() }, ...cur.manualAlbums];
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
    },

    setManualAlbumsBatch: (albums, include) => {
      if (albums.length === 0) return;
      const idSet = new Set(albums.map((a) => a.id));
      const keySet = new Set(albums.map((a) => ncmAlbumWallKey(a.id)));
      mutateWall((cur) => {
        if (!include) {
          return {
            ...cur,
            manualAlbums: cur.manualAlbums.filter((a) => !idSet.has(a.id)),
            pinnedKeys: cur.pinnedKeys.filter((k) => !keySet.has(k)),
          };
        }
        const existingIds = new Set(cur.manualAlbums.map((a) => a.id));
        const now = Date.now();
        const additions: ManualWallAlbum[] = [];
        const nextMeta = { ...cur.metaCache };
        albums.forEach((al, idx) => {
          if (!existingIds.has(al.id)) {
            additions.push({ ...al, addedAt: now - idx });
          }
          if (al.publishTime && al.publishTime > 0) {
            nextMeta[String(al.id)] = {
              ...nextMeta[String(al.id)],
              publishTime: al.publishTime,
              size: al.size > 0 ? al.size : nextMeta[String(al.id)]?.size ?? null,
            };
          }
        });
        return {
          ...cur,
          hiddenKeys: cur.hiddenKeys.filter((k) => !keySet.has(k)),
          manualAlbums: [...additions, ...cur.manualAlbums],
          metaCache: nextMeta,
        };
      });
    },

    toggleLocalAlbumSilent: (localKey) => {
      mutateWall((cur) => {
        const exists = cur.pickedLocalKeys.includes(localKey);
        if (exists) {
          return {
            ...cur,
            pickedLocalKeys: cur.pickedLocalKeys.filter((k) => k !== localKey),
            pinnedKeys: cur.pinnedKeys.filter((k) => k !== localKey),
          };
        }
        return {
          ...cur,
          hiddenKeys: cur.hiddenKeys.filter((k) => k !== localKey),
          pickedLocalKeys: [localKey, ...cur.pickedLocalKeys],
        };
      });
    },

    setPickedLocalKeysBatch: (keys, include) => {
      if (keys.length === 0) return;
      const keySet = new Set(keys);
      mutateWall((cur) => {
        if (!include) {
          return {
            ...cur,
            pickedLocalKeys: cur.pickedLocalKeys.filter((k) => !keySet.has(k)),
            pinnedKeys: cur.pinnedKeys.filter((k) => !keySet.has(k)),
          };
        }
        const existing = new Set(cur.pickedLocalKeys);
        const additions = keys.filter((k) => !existing.has(k));
        return {
          ...cur,
          hiddenKeys: cur.hiddenKeys.filter((k) => !keySet.has(k)),
          pickedLocalKeys: [...additions, ...cur.pickedLocalKeys],
        };
      });
    },

    removeOrHideLocalAlbum: (localKey, albumName) => {
      const autoShow = get().wall.showLocalAlbums;
      mutateWall((cur) => {
        const pickedLocalKeys = cur.pickedLocalKeys.filter((k) => k !== localKey);
        const hiddenKeys =
          cur.showLocalAlbums && !cur.hiddenKeys.includes(localKey)
            ? [...cur.hiddenKeys, localKey]
            : cur.hiddenKeys;
        const pinnedKeys = cur.pinnedKeys.filter((k) => k !== localKey);
        return { ...cur, pickedLocalKeys, hiddenKeys, pinnedKeys };
      });
      if (albumName) {
        useUiStore
          .getState()
          .showToast(
            autoShow
              ? t("albumWall.hiddenToast", { name: albumName })
              : t("albumWall.removedToast", { name: albumName }),
          );
      }
    },

    toggleLocalAlbumOnWall: (localKey, albumName) => {
      const currentlyOn = get().isLocalAlbumOnWall(localKey);
      if (currentlyOn) {
        get().removeOrHideLocalAlbum(localKey, albumName);
        return false;
      }
      mutateWall((cur) => ({
        ...cur,
        hiddenKeys: cur.hiddenKeys.filter((k) => k !== localKey),
        pickedLocalKeys: cur.pickedLocalKeys.includes(localKey)
          ? cur.pickedLocalKeys
          : [localKey, ...cur.pickedLocalKeys],
      }));
      useUiStore
        .getState()
        .showToast(t("albumWall.addedToast", { name: albumName }));
      return true;
    },

    setAlbumCustomTitle: (key, title) => {
      const cleaned = (title ?? "").trim();
      mutateWall((cur) => {
        const nextTitles = { ...cur.customTitles };
        if (!cleaned) {
          delete nextTitles[key];
        } else {
          nextTitles[key] = cleaned;
        }
        return { ...cur, customTitles: nextTitles };
      });
      useUiStore
        .getState()
        .showToast(
          cleaned
            ? t("albumWall.renamedToast", { name: cleaned })
            : t("albumWall.renameResetToast"),
        );
    },

    removeOrHideNcmAlbum: (albumId, albumName) => {
      const key = ncmAlbumWallKey(albumId);
      mutateWall((cur) => {
        const manualAlbums = cur.manualAlbums.filter((a) => a.id !== albumId);
        const inSynced = cur.showNcmSubscribed && cur.ncmSyncedAlbums.some((a) => a.id === albumId);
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

    reorderAlbums: ({ visibleKeys, fromIndex, toIndex, allCurrentKeys }) => {
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= visibleKeys.length ||
        toIndex >= visibleKeys.length
      ) {
        return;
      }

      const wasCustom = get().wall.sortBy === "custom";
      const nextVisible = [...visibleKeys];
      const [movedKey] = nextVisible.splice(fromIndex, 1);
      if (!movedKey) return;
      nextVisible.splice(toIndex, 0, movedKey);

      mutateWall((cur) => {
        // Merge the reordered visible subset back into the full wall order
        const visibleSet = new Set(visibleKeys);
        let cursor = 0;
        const merged: string[] = [];
        const seen = new Set<string>();

        for (const k of allCurrentKeys) {
          const picked = visibleSet.has(k) ? nextVisible[cursor++] : k;
          if (picked && !seen.has(picked)) {
            seen.add(picked);
            merged.push(picked);
          }
        }
        while (cursor < nextVisible.length) {
          const k = nextVisible[cursor++];
          if (k && !seen.has(k)) {
            seen.add(k);
            merged.push(k);
          }
        }
        for (const k of cur.customOrder ?? []) {
          if (!seen.has(k)) {
            seen.add(k);
            merged.push(k);
          }
        }

        // Sync pinnedKeys if the dragged item moved within or across the pinned boundary
        const pinnedSet = new Set(cur.pinnedKeys);
        const visiblePinnedCount = visibleKeys.filter((k) => pinnedSet.has(k)).length;
        const wasPinned = pinnedSet.has(movedKey);
        let nextPinned = cur.pinnedKeys;

        if (wasPinned && toIndex >= visiblePinnedCount) {
          // Dragged a pinned album into the unpinned area -> unpin so it stays where dropped
          nextPinned = cur.pinnedKeys.filter((k) => k !== movedKey);
        } else if (!wasPinned && toIndex < visiblePinnedCount) {
          // Dragged an unpinned album into the pinned area -> pin at that exact slot
          const nextVisiblePinned = nextVisible
            .slice(0, visiblePinnedCount + 1)
            .filter((k) => k === movedKey || pinnedSet.has(k));
          const remainingPinned = cur.pinnedKeys.filter(
            (k) => !visibleSet.has(k) && k !== movedKey,
          );
          nextPinned = [...nextVisiblePinned, ...remainingPinned];
        } else if (wasPinned && toIndex < visiblePinnedCount) {
          // Reordered within the pinned section
          const nextVisiblePinned = nextVisible
            .slice(0, visiblePinnedCount)
            .filter((k) => pinnedSet.has(k));
          const remainingPinned = cur.pinnedKeys.filter((k) => !visibleSet.has(k));
          nextPinned = [...nextVisiblePinned, ...remainingPinned];
        }

        return {
          ...cur,
          pinnedKeys: nextPinned,
          customOrder: merged,
          sortBy: "custom",
          sortDir: "asc",
        };
      });

      if (!wasCustom) {
        useUiStore.getState().showToast(t("albumWall.switchedToCustomSort"));
      }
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
