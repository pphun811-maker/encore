import { listen } from "@tauri-apps/api/event";
import { create } from "zustand";
import { api, isTauriRuntime } from "../lib/tauri";
import type {
  CoverEnrichMode,
  CoverEnrichResult,
  CoverOverrideUpdatedEvent,
} from "../types/music";
import {
  getOriginalNcmAlbumCover,
  usePlayerStore,
} from "./usePlayerStore";
import { useUiStore } from "./useUiStore";

export interface AlbumCoverPickerTarget {
  albumId: number;
  albumName: string;
  artistName: string;
  originalPicUrl: string;
  currentPicUrl: string;
}

interface CoverOverrideState {
  overrides: Record<number, string>;
  hydrated: boolean;
  pickerTarget: AlbumCoverPickerTarget | null;
  bootstrap: () => Promise<void>;
  refreshOverrides: () => Promise<void>;
  openPicker: (target: AlbumCoverPickerTarget) => void;
  closePicker: () => void;
  applyLocalUpdate: (albumId: number, coverUrl: string | null) => void;
  triggerAutoEnrich: (params: {
    albumId: number;
    albumName: string;
    artistName: string;
    originalPicUrl: string;
    trackName?: string;
  }) => Promise<CoverEnrichResult | null>;
  clearSessionChecked: () => void;
}

const UPDATED_EVENT = "cover-override:updated";
const CLEARED_EVENT = "cover-override:cleared";
const UPDATED_BOUND_KEY = "__encoreCoverOverrideUpdatedBound";
const CLEARED_BOUND_KEY = "__encoreCoverOverrideClearedBound";
const UPDATED_HANDLER_KEY = "__encoreCoverOverrideUpdatedHandler";
const CLEARED_HANDLER_KEY = "__encoreCoverOverrideClearedHandler";

let bootstrapPromise: Promise<void> | null = null;
let listenersBound = false;
const SESSION_CHECKED_LIMIT = 500;
const sessionChecked = new Map<
  number,
  { mode: CoverEnrichMode; originalPicUrl: string }
>();
const inFlightAuto = new Set<string>();

function rememberSessionChecked(
  albumId: number,
  entry: { mode: CoverEnrichMode; originalPicUrl: string },
) {
  if (sessionChecked.has(albumId)) sessionChecked.delete(albumId);
  sessionChecked.set(albumId, entry);
  while (sessionChecked.size > SESSION_CHECKED_LIMIT) {
    const oldest = sessionChecked.keys().next().value;
    if (oldest === undefined) break;
    sessionChecked.delete(oldest);
  }
}

function normalizeOverrides(
  raw: Record<string, string> | null | undefined,
): Record<number, string> {
  const next: Record<number, string> = {};
  for (const [key, value] of Object.entries(raw ?? {})) {
    const albumId = Number(key);
    if (
      Number.isFinite(albumId) &&
      albumId > 0 &&
      typeof value === "string" &&
      value.trim()
    ) {
      next[albumId] = value;
    }
  }
  return next;
}

function applyOverridesToPlayer(
  next: Record<number, string>,
  previous?: Record<number, string>,
) {
  const ids = new Set<number>();
  for (const key of Object.keys(next)) ids.add(Number(key));
  if (previous) {
    for (const key of Object.keys(previous)) ids.add(Number(key));
  }
  const player = usePlayerStore.getState();
  for (const albumId of ids) {
    const nextUrl = next[albumId] ?? null;
    if (previous && nextUrl === (previous[albumId] ?? null)) continue;
    player.applyAlbumCoverOverride(albumId, nextUrl);
  }
}

function syncPlayerOverridesAfterHydration() {
  const apply = () => {
    applyOverridesToPlayer(useCoverOverrideStore.getState().overrides);
  };
  if (usePlayerStore.getState().hydrated) {
    apply();
    return;
  }
  const unsubscribe = usePlayerStore.subscribe((state, prev) => {
    if (state.hydrated && !prev.hydrated) {
      unsubscribe();
      apply();
    }
  });
}

function restoreMissingOriginals(albumIds: number[]) {
  if (!isTauriRuntime()) return;
  for (const albumId of albumIds) {
    if (
      !Number.isFinite(albumId) ||
      albumId <= 0 ||
      getOriginalNcmAlbumCover(albumId)
    ) {
      continue;
    }
    void api
      .ncmAlbumDetail(albumId)
      .then((detail) => {
        if (detail.picUrl) {
          usePlayerStore
            .getState()
            .restoreAlbumCoverFromServer(albumId, detail.picUrl);
        }
      })
      .catch(() => {});
  }
}

function bindCoverEventListeners() {
  if (!isTauriRuntime()) return;
  const host = window as unknown as Record<string, unknown>;

  host[UPDATED_HANDLER_KEY] = (payload: CoverOverrideUpdatedEvent) => {
    if (!payload || !Number.isFinite(payload.albumId)) return;
    useCoverOverrideStore
      .getState()
      .applyLocalUpdate(payload.albumId, payload.coverUrl ?? null);
    if (!payload.coverUrl) {
      restoreMissingOriginals([payload.albumId]);
    }
  };
  host[CLEARED_HANDLER_KEY] = () => {
    void useCoverOverrideStore
      .getState()
      .refreshOverrides()
      .catch(() => {});
  };

  if (listenersBound) return;
  listenersBound = true;

  if (!host[UPDATED_BOUND_KEY]) {
    host[UPDATED_BOUND_KEY] = true;
    void listen<CoverOverrideUpdatedEvent>(UPDATED_EVENT, (event) => {
      const handler = host[UPDATED_HANDLER_KEY] as
        | ((payload: CoverOverrideUpdatedEvent) => void)
        | undefined;
      handler?.(event.payload);
    }).catch(() => {
      host[UPDATED_BOUND_KEY] = false;
    });
  }

  if (!host[CLEARED_BOUND_KEY]) {
    host[CLEARED_BOUND_KEY] = true;
    void listen<{ cleared?: number }>(CLEARED_EVENT, () => {
      const handler = host[CLEARED_HANDLER_KEY] as (() => void) | undefined;
      handler?.();
    }).catch(() => {
      host[CLEARED_BOUND_KEY] = false;
    });
  }
}

export const useCoverOverrideStore = create<CoverOverrideState>((set, get) => ({
  overrides: {},
  hydrated: false,
  pickerTarget: null,

  bootstrap: async () => {
    if (bootstrapPromise) return bootstrapPromise;
    bootstrapPromise = (async () => {
      bindCoverEventListeners();
      if (!isTauriRuntime()) {
        set({ hydrated: true });
        syncPlayerOverridesAfterHydration();
        return;
      }
      try {
        const raw = await api.getCoverOverrides();
        const next = normalizeOverrides(raw);
        set({ overrides: next, hydrated: true });
        syncPlayerOverridesAfterHydration();
      } catch {
        set({ hydrated: true });
      }
    })();
    return bootstrapPromise;
  },

  refreshOverrides: async () => {
    if (!isTauriRuntime()) return;
    const raw = await api.getCoverOverrides();
    const next = normalizeOverrides(raw);
    const previous = get().overrides;
    set({ overrides: next, hydrated: true });
    applyOverridesToPlayer(next, previous);
    const removedIds = Object.keys(previous)
      .map(Number)
      .filter((albumId) => previous[albumId] && !next[albumId]);
    restoreMissingOriginals(removedIds);
  },

  openPicker: (target) => {
    if (!target || !Number.isFinite(target.albumId) || target.albumId <= 0) {
      return;
    }
    set({ pickerTarget: target });
  },

  closePicker: () => set({ pickerTarget: null }),

  applyLocalUpdate: (albumId, coverUrl) => {
    if (!Number.isFinite(albumId) || albumId <= 0) return;
    const normalized = coverUrl && coverUrl.trim() ? coverUrl : null;
    set((state) => {
      if (normalized === null) {
        if (!(albumId in state.overrides)) {
          return state.hydrated ? state : { hydrated: true };
        }
        const next = { ...state.overrides };
        delete next[albumId];
        return { overrides: next, hydrated: true };
      }
      if (state.overrides[albumId] === normalized) {
        return state.hydrated ? state : { hydrated: true };
      }
      return {
        overrides: { ...state.overrides, [albumId]: normalized },
        hydrated: true,
      };
    });
    usePlayerStore.getState().applyAlbumCoverOverride(albumId, normalized);
  },

  triggerAutoEnrich: async (params) => {
    const {
      albumId,
      albumName,
      artistName,
      originalPicUrl,
      trackName,
    } = params;
    if (!Number.isFinite(albumId) || albumId <= 0 || !isTauriRuntime()) {
      return null;
    }
    const existingOverride = get().overrides[albumId];
    if (
      typeof existingOverride === "string" &&
      existingOverride.trim().length > 0
    ) {
      return null;
    }
    const mode = useUiStore.getState().settings.coverEnrichMode;
    if (mode === "off") return null;

    const checked = sessionChecked.get(albumId);
    if (checked?.mode === mode && checked.originalPicUrl === originalPicUrl) {
      return null;
    }

    const inFlightKey = `${albumId}:${mode}:${originalPicUrl}`;
    if (inFlightAuto.has(inFlightKey)) return null;
    inFlightAuto.add(inFlightKey);
    try {
      const payload = {
        albumId,
        albumName,
        artistName,
        originalPicUrl,
        ...(trackName && trackName.trim()
          ? { trackName: trackName.trim() }
          : {}),
      };
      const result = await api.autoEnrichNcmAlbum(payload);
      if (
        result.status !== "off" &&
        result.reason !== "probe-network-error"
      ) {
        rememberSessionChecked(albumId, { mode, originalPicUrl });
      }
      if (
        result.coverUrl &&
        useUiStore.getState().settings.coverEnrichMode !== "off"
      ) {
        get().applyLocalUpdate(albumId, result.coverUrl);
      }
      return result;
    } catch {
      return null;
    } finally {
      inFlightAuto.delete(inFlightKey);
    }
  },

  clearSessionChecked: () => {
    sessionChecked.clear();
  },
}));
