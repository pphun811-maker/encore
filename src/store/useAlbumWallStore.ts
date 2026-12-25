import { create } from "zustand";
import { t } from "../i18n";
import {
  CURRENT_WALL_SCHEMA_VERSION,
  DEFAULT_DENSITY_LEVEL,
  MAX_DENSITY_LEVEL,
  amAlbumWallKey,
  ncmAlbumWallKey,
  normalizeCoverCacheKey,
  qqAlbumWallKey,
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
  NcmSubAlbum,
} from "../types/music";
import { useAuthStore } from "./useAuthStore";
import { useUiStore } from "./useUiStore";

const LEGACY_V1_DENSITY_MAP = [5, 6, 8, 9, 10, 11] as const;

const DEFAULT_WALL_STATE: AlbumWallState = {
  schemaVersion: CURRENT_WALL_SCHEMA_VERSION,
  showLocalAlbums: true,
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
  onlyCollectedAlbums: true,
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
  const needsSchemaPersist = rawVersion < CURRENT_WALL_SCHEMA_VERSION;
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
    migrated: needsSchemaPersist,
    state: {
      schemaVersion: CURRENT_WALL_SCHEMA_VERSION,
      showLocalAlbums:
        typeof raw.showLocalAlbums === "boolean"
          ? raw.showLocalAlbums
          : true,
      pickedLocalKeys: Array.isArray(raw.pickedLocalKeys)
        ? raw.pickedLocalKeys
        : [],
      customTitles:
        raw.customTitles && typeof raw.customTitles === "object"
          ? raw.customTitles
          : {},
      // v5：早期版本会把歌单专辑误写入本地收藏（manualAlbums）。
      // 收藏态已改为与网易云真实收藏同步，这里清掉历史遗留的本地收藏记录。
      manualAlbums:
        rawVersion < 5
          ? []
          : Array.isArray(raw.manualAlbums)
            ? raw.manualAlbums
            : [],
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
      // v7: default changed to "only show collected albums"; older state is migrated to on once.
      onlyCollectedAlbums:
        rawVersion < 7
          ? true
          : typeof raw.onlyCollectedAlbums === "boolean"
            ? raw.onlyCollectedAlbums
            : true,
    },
  };
}

let persistTimer: number | null = null;
let pendingPersistWall: AlbumWallState | null = null;
let pagehidePersistHooked = false;
let bootstrapPromise: Promise<void> | null = null;
let yearBackfillRunId = 0;
let colorExtractRunId = 0;
// 正在同步到网易云的专辑收藏请求，避免重复点击触发并发写操作
const pendingNcmAlbumSaves = new Set<number>();

function flushPendingPersist(): void {
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
    persistTimer = null;
  }
  const wall = pendingPersistWall;
  pendingPersistWall = null;
  if (wall && isTauriRuntime()) {
    void api.saveAlbumWallState(wall).catch(() => {});
  }
}

function schedulePersist(wall: AlbumWallState, delayMs = 350): void {
  if (!isTauriRuntime()) return;
  pendingPersistWall = wall;
  if (!pagehidePersistHooked && typeof window !== "undefined") {
    pagehidePersistHooked = true;
    window.addEventListener("pagehide", flushPendingPersist);
  }
  if (persistTimer !== null) {
    window.clearTimeout(persistTimer);
  }
  persistTimer = window.setTimeout(() => {
    persistTimer = null;
    const latest = pendingPersistWall;
    pendingPersistWall = null;
    if (latest) {
      void api.saveAlbumWallState(latest).catch(() => {});
    }
  }, delayMs);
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

  setShowLocalAlbums: (enabled: boolean) => void;
  setDensity: (density: number) => void;
  stepDensity: (delta: number) => boolean;
  setCoverOnly: (coverOnly: boolean) => void;
  setOnlyCollectedAlbums: (onlyCollectedAlbums: boolean) => void;
  setSort: (sortBy: AlbumWallSortBy, sortDir?: AlbumWallSortDir) => void;

  isNcmAlbumSaved: (albumId: number) => boolean;
  isQqAlbumSaved: (mid: string) => boolean;
  isAmAlbumSaved: (mid: string) => boolean;
  isLocalAlbumOnWall: (localKey: string) => boolean;
  addManualAlbum: (album: Omit<ManualWallAlbum, "addedAt">) => void;
  toggleQqAlbumOnWall: (album: Omit<ManualWallAlbum, "addedAt"> & { mid: string }) => void;
  toggleAmAlbumOnWall: (album: Omit<ManualWallAlbum, "addedAt"> & { mid: string }) => void;
  toggleManualAlbumSilent: (album: Omit<ManualWallAlbum, "addedAt">) => void;
  setManualAlbumsBatch: (
    albums: Array<Omit<ManualWallAlbum, "addedAt">>,
    include: boolean,
  ) => void;
  toggleLocalAlbumOnWall: (localKey: string, albumName: string) => boolean;
  toggleLocalAlbumSilent: (localKey: string) => void;
  setPickedLocalKeysBatch: (keys: string[], include: boolean) => void;
  removeOrHideLocalAlbum: (localKey: string, albumName?: string) => void;
  toggleNcmAlbumSaved: (album: Omit<ManualWallAlbum, "addedAt">) => Promise<void>;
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
  const mutateWall = (
    updater: (prev: AlbumWallState) => AlbumWallState,
    persistDelayMs = 350,
  ) => {
    set((state) => {
      const next = updater(state.wall);
      schedulePersist(next, persistDelayMs);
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
    setSavedScrollTop: (savedScrollTop) => {
      if (get().savedScrollTop === savedScrollTop) return;
      set({ savedScrollTop });
    },
    setManageDialogOpen: (manageDialogOpen) => set({ manageDialogOpen }),
    openManageDialog: (tab) =>
      set((state) => ({
        manageDialogOpen: true,
        manageDialogTab: tab ?? state.manageDialogTab,
      })),
    setManageDialogTab: (manageDialogTab) => set({ manageDialogTab }),
    setRenameTarget: (renameTarget) => set({ renameTarget }),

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

    setOnlyCollectedAlbums: (onlyCollectedAlbums) => {
      mutateWall((cur) => ({
        ...cur,
        onlyCollectedAlbums,
        // 切到「全部专辑」模式时自动打开「全部显示」，把隐藏的网易云专辑重新显示出来
        hiddenKeys: onlyCollectedAlbums
          ? cur.hiddenKeys
          : cur.hiddenKeys.filter((key) => !key.startsWith("ncm:")),
      }));
    },

    setSort: (sortBy, sortDir) => {
      mutateWall((cur) => ({
        ...cur,
        sortBy,
        // 正序/倒序全局共用一份状态：切换排序方式时保持当前方向不变
        sortDir: sortDir ?? cur.sortDir,
      }));
    },

    // 专辑是否已收藏：以网易云账号的真实收藏（已订阅）为准，不再使用本地手动收藏
    isNcmAlbumSaved: (albumId) => {
      const wall = get().wall;
      const user = useAuthStore.getState().user;
      if (!user || wall.ncmSyncedUserId !== user.userId) return false;
      return wall.ncmSyncedAlbums.some(
        (a) => a.id === albumId && a.isSubscribed,
      );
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

    isQqAlbumSaved: (mid) => {
      const clean = mid.trim();
      if (!clean) return false;
      const wall = get().wall;
      const key = qqAlbumWallKey(clean);
      if (wall.hiddenKeys.includes(key)) return false;
      return wall.manualAlbums.some(
        (a) => a.source === "qq" && a.mid === clean,
      );
    },

    toggleQqAlbumOnWall: (album) => {
      const clean = album.mid.trim();
      if (!clean) return;
      const key = qqAlbumWallKey(clean);
      const already = get().isQqAlbumSaved(clean);
      mutateWall((cur) => {
        if (already) {
          return {
            ...cur,
            manualAlbums: cur.manualAlbums.filter(
              (a) => !(a.source === "qq" && a.mid === clean),
            ),
            pinnedKeys: cur.pinnedKeys.filter((k) => k !== key),
          };
        }
        const hiddenKeys = cur.hiddenKeys.filter((k) => k !== key);
        const filtered = cur.manualAlbums.filter(
          (a) => !(a.source === "qq" && a.mid === clean),
        );
        const manualAlbums: ManualWallAlbum[] = [
          { ...album, source: "qq", mid: clean, addedAt: Date.now() },
          ...filtered,
        ];
        return { ...cur, hiddenKeys, manualAlbums };
      });
      useUiStore
        .getState()
        .showToast(
          already
            ? t("albumWall.removedToast", { name: album.name })
            : t("albumWall.addedToast", { name: album.name }),
        );
    },

    isAmAlbumSaved: (mid) => {
      const clean = mid.trim();
      if (!clean) return false;
      const wall = get().wall;
      const key = amAlbumWallKey(clean);
      if (wall.hiddenKeys.includes(key)) return false;
      return wall.manualAlbums.some(
        (a) => a.source === "am" && a.mid === clean,
      );
    },

    toggleAmAlbumOnWall: (album) => {
      const clean = album.mid.trim();
      if (!clean) return;
      const key = amAlbumWallKey(clean);
      const already = get().isAmAlbumSaved(clean);
      mutateWall((cur) => {
        if (already) {
          return {
            ...cur,
            manualAlbums: cur.manualAlbums.filter(
              (a) => !(a.source === "am" && a.mid === clean),
            ),
            pinnedKeys: cur.pinnedKeys.filter((k) => k !== key),
          };
        }
        const hiddenKeys = cur.hiddenKeys.filter((k) => k !== key);
        const filtered = cur.manualAlbums.filter(
          (a) => !(a.source === "am" && a.mid === clean),
        );
        const manualAlbums: ManualWallAlbum[] = [
          { ...album, source: "am", mid: clean, addedAt: Date.now() },
          ...filtered,
        ];
        return { ...cur, hiddenKeys, manualAlbums };
      });
      useUiStore
        .getState()
        .showToast(
          already
            ? t("albumWall.removedToast", { name: album.name })
            : t("albumWall.addedToast", { name: album.name }),
        );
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

    // 收藏 / 取消收藏专辑：直接同步网易云账号的真实收藏状态（乐观更新，失败回滚）
    toggleNcmAlbumSaved: async (album) => {
      const user = useAuthStore.getState().user;
      if (!user) {
        useUiStore.getState().setLoginOpen(true);
        useUiStore.getState().showToast(t("auth.signInRequired"));
        return;
      }
      if (pendingNcmAlbumSaves.has(album.id)) return;
      pendingNcmAlbumSaves.add(album.id);

      const key = ncmAlbumWallKey(album.id);
      const wall = get().wall;
      const sameOwner = wall.ncmSyncedUserId === user.userId;
      const baseSynced = sameOwner ? wall.ncmSyncedAlbums : [];
      const existing = baseSynced.find((a) => a.id === album.id);
      const currentlySaved = Boolean(existing?.isSubscribed);
      const nextSaved = !currentlySaved;

      const prevWasHidden = wall.hiddenKeys.includes(key);
      const prevManualEntry = wall.manualAlbums.find((a) => a.id === album.id) ?? null;
      const prevOwner = wall.ncmSyncedUserId;

      mutateWall((cur) => {
        const currentSynced = cur.ncmSyncedUserId === user.userId
          ? cur.ncmSyncedAlbums
          : [];
        const currentExisting = currentSynced.find((a) => a.id === album.id);
        let nextSynced: NcmSubAlbum[];
        if (nextSaved) {
          const entry: NcmSubAlbum = {
            id: album.id,
            name: album.name,
            picUrl: album.picUrl,
            artists: album.artists,
            size:
              album.size > 0
                ? album.size
                : (cur.metaCache[String(album.id)]?.size ??
                  currentExisting?.size ??
                  0),
            subTime: Date.now(),
            aliases: currentExisting?.aliases ?? [],
            publishTime:
              album.publishTime ?? currentExisting?.publishTime ?? null,
            albumType: currentExisting?.albumType ?? null,
            isPurchased: currentExisting?.isPurchased ?? false,
            isSubscribed: true,
          };
          nextSynced = [
            entry,
            ...currentSynced.filter((a) => a.id !== album.id),
          ];
        } else {
          nextSynced = currentSynced
            .map((a) =>
              a.id === album.id ? { ...a, isSubscribed: false } : a,
            )
            .filter((a) => a.id !== album.id || a.isPurchased);
        }
        return {
          ...cur,
          ncmSyncedUserId: user.userId,
          ncmSyncedAlbums: nextSynced,
          hiddenKeys: nextSaved
            ? cur.hiddenKeys.filter((k) => k !== key)
            : cur.hiddenKeys,
          manualAlbums: cur.manualAlbums.filter((a) => a.id !== album.id),
        };
      });

      try {
        await api.ncmAlbumSubscribe(album.id, nextSaved);
        useUiStore.getState().showToast(
          nextSaved
            ? t("albumWall.addedToast", { name: album.name })
            : t("albumWall.removedToast", { name: album.name }),
        );
      } catch (err) {
        // Surgically revert only this album's state so concurrent saves on other albums survive.
        mutateWall((cur) => {
          const filtered = cur.ncmSyncedAlbums.filter((a) => a.id !== album.id);
          const restoredSynced = existing ? [existing, ...filtered] : filtered;
          const restoredHidden = prevWasHidden
            ? cur.hiddenKeys.includes(key)
              ? cur.hiddenKeys
              : [...cur.hiddenKeys, key]
            : cur.hiddenKeys.filter((k) => k !== key);
          const restoredManual = prevManualEntry
            ? cur.manualAlbums.some((a) => a.id === album.id)
              ? cur.manualAlbums
              : [...cur.manualAlbums, prevManualEntry]
            : cur.manualAlbums;
          return {
            ...cur,
            ncmSyncedUserId: sameOwner ? cur.ncmSyncedUserId : prevOwner,
            ncmSyncedAlbums: restoredSynced,
            hiddenKeys: restoredHidden,
            manualAlbums: restoredManual,
          };
        });
        useUiStore
          .getState()
          .showToast(
            t("albumWall.saveFailed", { error: String(err) }),
          );
      } finally {
        pendingNcmAlbumSaves.delete(album.id);
      }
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

        const flush = (final = false) => {
          const keys = Object.keys(pendingBatch);
          if (keys.length === 0) return;
          const chunk = pendingBatch;
          pendingBatch = {};
          mutateWall(
            (cur) => ({
              ...cur,
              metaCache: { ...cur.metaCache, ...chunk },
            }),
            final ? 350 : 2500,
          );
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
        flush(true);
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

        const flush = (final = false) => {
          if (Object.keys(pendingBatch).length === 0) return;
          const chunk = pendingBatch;
          pendingBatch = {};
          mutateWall(
            (cur) => ({
              ...cur,
              colorCache: { ...cur.colorCache, ...chunk },
            }),
            final ? 350 : 2500,
          );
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
        flush(true);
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
