import { create } from "zustand";
import { t } from "../i18n";
import {
  applyAccentToDocument,
  normalizeAccentColor,
  readStoredAccentColor,
  storeAccentColor,
} from "../lib/accentColors";
import type { Rgb } from "../lib/coverPalette";
import {
  normalizeStaticBgAlbumOverride,
  readStaticBgAlbumOverrides,
  writeStaticBgAlbumOverrides,
  type StaticBgAlbumOverrides,
} from "../lib/staticBgAlbum";
import { recordSearchHistory } from "../lib/searchHistory";
import { api, isTauriRuntime } from "../lib/tauri";
import { getTrackUid } from "../lib/track";
import {
  isValidTrackOrigin,
  originToRoute,
  originToRouteKey,
  routeToKey,
} from "../lib/trackOrigin";
import type {
  ActiveRoute,
  AlbumContextMenuState,
  AppSettings,
  CoverEnrichMode,
  DynamicBgSpeed,
  DynamicBgStyle,
  ImmersiveDockMode,
  ImmersiveMarginMode,
  KaraokeQuality,
  ArtistHeroStyle,
  LocateTrackRequest,
  PlaylistHeroStyle,
  PlaylistSortMode,
  StaticBgAlbumOverride,
  StaticBgStyle,
  ThemeMode,
  Track,
  TrackContextMenuState,
} from "../types/music";

interface ToastMessage {
  id: number;
  text: string;
}

export interface PageHeaderContext {
  title: string;
  coverUrl?: string;
  onPlay?: () => void;
}

export interface RouteAmbient {
  coverUrl: string;
  tint: Rgb | null;
}

export type QueuePanelView = "queue" | "lyrics";
export type LiquidGlassStyle = "liquid" | "classic";

/**
 * One short question that needs an answer before an action proceeds.
 *
 * Two surfaces answer the same request so neither is ever seen twice: the
 * immersive stage swaps it into its transport row, and everywhere else it
 * floats above the dock as the same liquid-glass pill the toast uses.
 */
export interface ConfirmRequest {
  title: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel?: () => void;
}

export interface PlaylistEditTarget {
  id: number;
  source?: "ncm" | "qq" | "am";
  mid?: string;
  name: string;
  description: string;
  coverImgUrl: string;
}

export interface PlaylistInfoPatch {
  seq: number;
  id: number;
  name?: string;
  description?: string;
  coverImgUrl?: string;
  coverChanged?: boolean;
  subscribed?: boolean;
}

export interface PlaylistContextMenuState {
  x: number;
  y: number;
  playlistId: number;
  playlistName: string;
  description: string;
  coverImgUrl: string;
  kind: "created" | "subscribed";
  source?: "ncm" | "qq" | "am";
  mid?: string;
  hold?: boolean;
}

const REDUCED_TRANSPARENCY_KEY = "encore:reduced-transparency";
const LEGACY_REDUCED_TRANSPARENCY_KEY = "music-lite:reduced-transparency";
const GAUSSIAN_GLASS_KEY = "encore:gaussian-glass";
const LIQUID_GLASS_STYLE_KEY = "encore:liquid-glass-style";
const LEGACY_DOCK_GLASS_STYLE_KEY = "encore:dock-glass-style";
const MAX_HISTORY = 40;

function readReducedTransparency(): boolean {
  try {
    const current = window.localStorage.getItem(REDUCED_TRANSPARENCY_KEY);
    if (current !== null) return current === "1";
    return window.localStorage.getItem(LEGACY_REDUCED_TRANSPARENCY_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Read synchronously on store creation so the very first painted frame already knows the mode.
 * Going through `AppSettings` instead would leave a window where the glass renders with the
 * liquid material and then drops it once `loadSettings()` resolves.
 */
function readGaussianGlass(): boolean {
  try {
    return window.localStorage.getItem(GAUSSIAN_GLASS_KEY) === "1";
  } catch {
    return false;
  }
}

function applyLiquidGlassStyleAttr(style: LiquidGlassStyle): void {
  if (typeof document === "undefined") return;
  if (style === "classic") {
    document.documentElement.dataset.lgStyle = "classic";
  } else {
    delete document.documentElement.dataset.lgStyle;
  }
}

function readLiquidGlassStyle(): LiquidGlassStyle {
  let style: LiquidGlassStyle = "liquid";
  try {
    const saved =
      window.localStorage.getItem(LIQUID_GLASS_STYLE_KEY) ??
      window.localStorage.getItem(LEGACY_DOCK_GLASS_STYLE_KEY);
    if (saved === "classic") style = "classic";
  } catch {
    style = "liquid";
  }
  applyLiquidGlassStyleAttr(style);
  return style;
}

function routesEqual(a: ActiveRoute, b: ActiveRoute): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "playlist" && b.kind === "playlist") {
    return (
      a.id === b.id &&
      (a.source ?? "ncm") === (b.source ?? "ncm") &&
      (a.mid ?? "") === (b.mid ?? "")
    );
  }
  if (a.kind === "artist" && b.kind === "artist") {
    return (
      a.id === b.id &&
      (a.source ?? "ncm") === (b.source ?? "ncm") &&
      (a.mid ?? "") === (b.mid ?? "")
    );
  }
  if (a.kind === "album" && b.kind === "album") {
    return (
      a.id === b.id &&
      (a.source ?? "ncm") === (b.source ?? "ncm") &&
      (a.mid ?? "") === (b.mid ?? "")
    );
  }
  if (a.kind === "local-album" && b.kind === "local-album") return a.key === b.key;
  if (a.kind === "search" && b.kind === "search") return a.keyword === b.keyword;
  return true;
}

interface UiState {
  route: ActiveRoute;
  history: ActiveRoute[];
  historyIndex: number;
  searchInput: string;
  /** Bumped on every submitted search. A repeat of the same keyword is not a route change (the
   *  route object is unchanged, so `setRoute` short-circuits), but it still has to re-run the
   *  query — otherwise a failed or stale result set can never be retried with Enter. */
  searchNonce: number;
  settings: AppSettings;
  staticBgAlbumOverrides: StaticBgAlbumOverrides;
  reducedTransparency: boolean;
  gaussianGlass: boolean;
  liquidGlassStyle: LiquidGlassStyle;
  sidebarCollapsed: boolean;
  dockCollapsed: boolean;
  queueOpen: boolean;
  queuePanelView: QueuePanelView;
  lyricsOpen: boolean;
  loginOpen: boolean;
  loginPlatform: "ncm" | "qq" | "am";
  settingsOpen: boolean;
  playlistCreateOpen: boolean;
  playlistEditTarget: PlaylistEditTarget | null;
  playlistInfoPatch: PlaylistInfoPatch | null;
  playlistMenu: PlaylistContextMenuState | null;
  albumMenu: AlbumContextMenuState | null;
  addToPlaylistTrack: Track | null;
  addToPlaylistBatch: { title: string; tracks: Track[] } | null;
  contextMenu: TrackContextMenuState | null;
  toast: ToastMessage | null;
  confirm: ConfirmRequest | null;
  pageHeader: PageHeaderContext | null;
  routeAmbient: RouteAmbient | null;
  pendingLocate: LocateTrackRequest | null;

  setRoute: (route: ActiveRoute) => void;
  goBack: () => void;
  goForward: () => void;
  locateTrackSource: (track: Track) => boolean;
  clearPendingLocate: (nonce?: number) => void;
  setSearchInput: (value: string) => void;
  submitSearch: (keyword: string) => void;
  liveSearch: (keyword: string) => void;
  loadSettings: () => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  setStaticBgAlbumOverride: (
    albumKey: string,
    patch: StaticBgAlbumOverride,
    persist?: boolean,
  ) => void;
  setReducedTransparency: (enabled: boolean) => void;
  setGaussianGlass: (enabled: boolean) => void;
  setLiquidGlassStyle: (style: LiquidGlassStyle) => void;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebarCollapsed: () => void;
  setDockCollapsed: (collapsed: boolean) => void;
  toggleDockCollapsed: () => void;
  setQueueOpen: (open: boolean) => void;
  toggleQueuePanel: (view: QueuePanelView) => void;
  setLyricsOpen: (open: boolean) => void;
  toggleLyrics: () => void;
  setLoginOpen: (open: boolean, platform?: "ncm" | "qq" | "am") => void;
  setSettingsOpen: (open: boolean) => void;
  setPlaylistCreateOpen: (open: boolean) => void;
  setPlaylistEditTarget: (target: PlaylistEditTarget | null) => void;
  notifyPlaylistInfoUpdated: (
    patch: Omit<PlaylistInfoPatch, "seq">,
  ) => void;
  openPlaylistMenu: (menu: PlaylistContextMenuState) => void;
  closePlaylistMenu: () => void;
  openAlbumMenu: (menu: AlbumContextMenuState) => void;
  closeAlbumMenu: () => void;
  setAddToPlaylistTrack: (track: Track | null) => void;
  setAddToPlaylistBatch: (batch: { title: string; tracks: Track[] } | null) => void;
  openTrackMenu: (menu: TrackContextMenuState) => void;
  closeTrackMenu: () => void;
  showToast: (text: string) => void;
  requestConfirm: (request: ConfirmRequest) => void;
  dismissConfirm: (accepted: boolean) => void;
  setPageHeader: (header: PageHeaderContext | null) => void;
  setRouteAmbient: (ambient: RouteAmbient | null) => void;
}

let toastTimer: number | null = null;
let locateNonceSeq = 0;

function normalizeDynamicBgStyle(value: unknown): DynamicBgStyle {
  const num = Number(value);
  if (num === 1 || num === 2 || num === 3 || num === 4 || num === 5) return num;
  return 1;
}

function normalizeDynamicBgSpeed(value: unknown): DynamicBgSpeed {
  const num = Number(value);
  if (num === 1 || num === 2 || num === 3) return num;
  return 2;
}

function normalizeStaticBgStyle(value: unknown): StaticBgStyle {
  return value === "fullscreen" ? "fullscreen" : "normal";
}

/** 0.45 (dimmed but never black) .. 1 (untouched artwork). */
export function normalizeStaticBgBrightness(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 1;
  return Math.min(1, Math.max(0.45, num));
}

function normalizeImmersiveMarginMode(value: unknown): ImmersiveMarginMode {
  return value === "wide" ? "wide" : "balanced";
}

function normalizeImmersiveDockMode(value: unknown): ImmersiveDockMode {
  if (value === "always-text" || value === "icon-only") return value;
  return "dynamic";
}

function normalizePlaylistHeroStyle(value: unknown): PlaylistHeroStyle {
  return value === "classic" ? "classic" : "full";
}

function normalizeArtistHeroStyle(value: unknown): ArtistHeroStyle {
  return value === "full" ? "full" : "classic";
}

function normalizePlaylistSortMode(value: unknown): PlaylistSortMode {
  if (value === "create-time" || value === "update-time") return value;
  return "netease";
}

function normalizeKaraokeQuality(value: unknown): KaraokeQuality {
  return value === "high" ? "high" : "standard";
}

function normalizeCoverEnrichMode(value: unknown): CoverEnrichMode {
  if (value === "off") return "off";
  return "smart";
}

function normalizeSettings(raw: AppSettings): AppSettings {
  return {
    ...raw,
    accentColor: normalizeAccentColor(raw.accentColor),
    dynamicBgStyle: normalizeDynamicBgStyle(raw.dynamicBgStyle),
    dynamicBgSpeed: normalizeDynamicBgSpeed(raw.dynamicBgSpeed),
    dynamicBgBpmSync:
      typeof raw.dynamicBgBpmSync === "boolean" ? raw.dynamicBgBpmSync : true,
    staticBgStyle: normalizeStaticBgStyle(raw.staticBgStyle),
    staticBgScroll:
      typeof raw.staticBgScroll === "boolean" ? raw.staticBgScroll : false,
    staticBgBlur:
      typeof raw.staticBgBlur === "boolean" ? raw.staticBgBlur : false,
    staticBgBrightness: normalizeStaticBgBrightness(raw.staticBgBrightness),
    staticBgHideCover:
      typeof raw.staticBgHideCover === "boolean"
        ? raw.staticBgHideCover
        : false,
    staticBgCompactControls:
      typeof raw.staticBgCompactControls === "boolean"
        ? raw.staticBgCompactControls
        : false,
    staticBgCornerLyrics:
      typeof raw.staticBgCornerLyrics === "boolean"
        ? raw.staticBgCornerLyrics
        : false,
    perTrackImmersiveStyle:
      typeof raw.perTrackImmersiveStyle === "boolean"
        ? raw.perTrackImmersiveStyle
        : true,
    showLyricRomaji:
      typeof raw.showLyricRomaji === "boolean" ? raw.showLyricRomaji : true,
    keyboardMode:
      typeof raw.keyboardMode === "boolean" ? raw.keyboardMode : true,
    immersiveMarginMode: normalizeImmersiveMarginMode(
      raw.immersiveMarginMode,
    ),
    immersiveDockMode: normalizeImmersiveDockMode(raw.immersiveDockMode),
    playlistHeroStyle: normalizePlaylistHeroStyle(raw.playlistHeroStyle),
    artistHeroStyle: normalizeArtistHeroStyle(raw.artistHeroStyle),
    playlistSortMode: normalizePlaylistSortMode(raw.playlistSortMode),
    karaokeQuality: normalizeKaraokeQuality(raw.karaokeQuality),
    karaokePreRenderNext:
      typeof raw.karaokePreRenderNext === "boolean"
        ? raw.karaokePreRenderNext
        : false,
    karaokeModelDir:
      typeof raw.karaokeModelDir === "string" ? raw.karaokeModelDir : "",
    coverEnrichMode: normalizeCoverEnrichMode(raw.coverEnrichMode),
  };
}

export function applyThemeToDocument(mode: ThemeMode): void {
  const root = document.documentElement;
  if (mode === "system") {
    root.removeAttribute("data-theme");
  } else {
    root.setAttribute("data-theme", mode);
  }
}

export const useUiStore = create<UiState>((set, get) => ({
  route: { kind: "discover" },
  history: [{ kind: "discover" }],
  historyIndex: 0,
  searchInput: "",
  searchNonce: 0,
  settings: {
    theme: "system",
    accentColor: "red",
    audioLevel: "lossless",
    maxCacheMb: 2048,
    closeToTray: true,
    keyboardMode: true,
    showLyricTranslation: true,
    showLyricRomaji: true,
    dynamicBackground: true,
    dynamicBgStyle: 1,
    dynamicBgSpeed: 2,
    dynamicBgBpmSync: true,
    staticBgStyle: "normal",
    staticBgScroll: false,
    staticBgBlur: false,
    staticBgBrightness: 1,
    staticBgHideCover: false,
    staticBgCompactControls: false,
    staticBgCornerLyrics: false,
    perTrackImmersiveStyle: true,
    immersiveMarginMode: "balanced",
    immersiveDockMode: "dynamic",
    playlistHeroStyle: "full",
    artistHeroStyle: "classic",
    playlistSortMode: "netease",
    karaokeQuality: "standard",
    karaokePreRenderNext: false,
    karaokeModelDir: "",
    coverEnrichMode: "smart",
  },
  staticBgAlbumOverrides: readStaticBgAlbumOverrides(),
  reducedTransparency: readReducedTransparency(),
  gaussianGlass: readGaussianGlass(),
  liquidGlassStyle: readLiquidGlassStyle(),
  sidebarCollapsed: false,
  dockCollapsed: false,
  queueOpen: false,
  queuePanelView: "queue",
  lyricsOpen: false,
  loginOpen: false,
  loginPlatform: "ncm",
  settingsOpen: false,
  playlistCreateOpen: false,
  playlistEditTarget: null,
  playlistInfoPatch: null,
  playlistMenu: null,
  albumMenu: null,
  addToPlaylistTrack: null,
  addToPlaylistBatch: null,
  contextMenu: null,
  toast: null,
  confirm: null,
  pageHeader: null,
  routeAmbient: null,
  pendingLocate: null,

  setRoute: (route) =>
    set((state) => {
      const keepLocate =
        state.pendingLocate !== null &&
        originToRouteKey(state.pendingLocate.origin) === routeToKey(route);
      if (routesEqual(state.route, route)) {
        return {
          lyricsOpen: false,
          contextMenu: null,
          playlistMenu: null,
          albumMenu: null,
          ...(keepLocate ? {} : { pendingLocate: null }),
        };
      }
      const truncated = state.history.slice(0, state.historyIndex + 1);
      const nextHistory = [...truncated, route].slice(-MAX_HISTORY);
      return {
        route,
        history: nextHistory,
        historyIndex: nextHistory.length - 1,
        lyricsOpen: false,
        contextMenu: null,
        playlistMenu: null,
        albumMenu: null,
        pageHeader: null,
        routeAmbient: null,
        ...(keepLocate ? {} : { pendingLocate: null }),
      };
    }),

  goBack: () =>
    set((state) => {
      if (state.historyIndex <= 0) return state;
      const nextIndex = state.historyIndex - 1;
      const nextRoute = state.history[nextIndex];
      return {
        route: nextRoute,
        historyIndex: nextIndex,
        lyricsOpen: false,
        contextMenu: null,
        playlistMenu: null,
        albumMenu: null,
        pageHeader: null,
        routeAmbient: null,
        pendingLocate: null,
      };
    }),

  goForward: () =>
    set((state) => {
      if (state.historyIndex >= state.history.length - 1) return state;
      const nextIndex = state.historyIndex + 1;
      const nextRoute = state.history[nextIndex];
      return {
        route: nextRoute,
        historyIndex: nextIndex,
        lyricsOpen: false,
        contextMenu: null,
        playlistMenu: null,
        albumMenu: null,
        pageHeader: null,
        routeAmbient: null,
        pendingLocate: null,
      };
    }),

  locateTrackSource: (track) => {
    const origin = track.origin;
    if (!isValidTrackOrigin(origin)) {
      get().showToast(t("menu.locateNoSource"));
      return false;
    }
    const targetRoute = originToRoute(origin);
    const shouldCenter = origin.kind !== "search" && origin.kind !== "fm";
    const nonce = ++locateNonceSeq;
    const request: LocateTrackRequest = {
      nonce,
      origin: { ...origin },
      trackUid: getTrackUid(track),
      trackId: track.id,
      trackName: track.name,
      shouldCenter,
    };
    set({
      pendingLocate: request,
      queueOpen: false,
      lyricsOpen: false,
      contextMenu: null,
      ...(origin.kind === "search"
        ? { searchInput: origin.keyword.trim() }
        : {}),
    });
    get().setRoute(targetRoute);
    if (shouldCenter && typeof window !== "undefined") {
      window.dispatchEvent(new Event("am:collapse-hero"));
    }
    return true;
  },

  clearPendingLocate: (nonce) =>
    set((state) => {
      if (!state.pendingLocate) return state;
      if (nonce !== undefined && state.pendingLocate.nonce !== nonce) {
        return state;
      }
      return { pendingLocate: null };
    }),

  setSearchInput: (searchInput) => set({ searchInput }),

  submitSearch: (keyword) => {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    recordSearchHistory(trimmed);
    // The nonce goes up on every submit, including a repeat of the keyword already on screen.
    // `setRoute` treats an identical route as a no-op, so without this the search page would
    // just sit on its old result (or its error) and Enter would look broken.
    set((state) => ({
      searchInput: trimmed,
      searchNonce: state.searchNonce + 1,
    }));
    get().setRoute({ kind: "search", keyword: trimmed });
  },

  // 在搜索页边打字边刷新结果：不把半截输入写入搜索历史，也不破坏输入焦点。
  liveSearch: (keyword) => {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    const cur = get().route;
    if (cur.kind === "search" && cur.keyword === trimmed) return;
    get().setRoute({ kind: "search", keyword: trimmed });
  },

  loadSettings: async () => {
    const storedAccent = readStoredAccentColor();
    applyAccentToDocument(storedAccent);
    if (!isTauriRuntime()) {
      set({
        settings: normalizeSettings({
          ...get().settings,
          accentColor: storedAccent,
        }),
      });
      return;
    }
    try {
      const loaded = await api.getSettings();
      const settings = normalizeSettings({ ...get().settings, ...loaded });
      applyThemeToDocument(settings.theme);
      applyAccentToDocument(settings.accentColor);
      storeAccentColor(settings.accentColor);
      set({ settings });
    } catch {
      set({
        settings: normalizeSettings({
          ...get().settings,
          accentColor: storedAccent,
        }),
      });
    }
  },

  updateSettings: async (patch) => {
    const next = normalizeSettings({ ...get().settings, ...patch });
    applyThemeToDocument(next.theme);
    applyAccentToDocument(next.accentColor);
    storeAccentColor(next.accentColor);
    set({ settings: next });
    if (isTauriRuntime()) {
      try {
        await api.saveSettings(next);
      } catch (err) {
        get().showToast(t("settings.saveFailed", { error: String(err) }));
      }
    }
  },

  setStaticBgAlbumOverride: (albumKey, patch, persist = true) => {
    if (!albumKey) return;
    set((state) => {
      const previous = state.staticBgAlbumOverrides[albumKey];
      const next = normalizeStaticBgAlbumOverride({
        ...(previous ?? {}),
        ...patch,
      });
      if (!next) return state;
      if (
        previous?.blur === next.blur &&
        previous?.positionY === next.positionY
      ) {
        return state;
      }
      return {
        staticBgAlbumOverrides: {
          ...state.staticBgAlbumOverrides,
          [albumKey]: next,
        },
      };
    });
    if (persist) {
      writeStaticBgAlbumOverrides(get().staticBgAlbumOverrides);
    }
  },

  setReducedTransparency: (reducedTransparency) => {
    try {
      window.localStorage.setItem(
        REDUCED_TRANSPARENCY_KEY,
        reducedTransparency ? "1" : "0",
      );
    } catch {
      // Ignore storage failures
    }
    set({ reducedTransparency });
  },

  setGaussianGlass: (gaussianGlass) => {
    try {
      window.localStorage.setItem(
        GAUSSIAN_GLASS_KEY,
        gaussianGlass ? "1" : "0",
      );
    } catch {
      // Ignore storage failures
    }
    set({ gaussianGlass });
  },

  setLiquidGlassStyle: (liquidGlassStyle) => {
    applyLiquidGlassStyleAttr(liquidGlassStyle);
    try {
      window.localStorage.setItem(LIQUID_GLASS_STYLE_KEY, liquidGlassStyle);
    } catch {
      // Ignore storage failures
    }
    set({ liquidGlassStyle });
  },

  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  toggleSidebarCollapsed: () =>
    set((s) => ({ sidebarCollapsed: !s.sidebarCollapsed })),
  setDockCollapsed: (dockCollapsed) => set({ dockCollapsed }),
  toggleDockCollapsed: () =>
    set((s) => ({ dockCollapsed: !s.dockCollapsed })),
  setQueueOpen: (queueOpen) => set({ queueOpen }),
  toggleQueuePanel: (view) =>
    set((s) =>
      s.queueOpen && s.queuePanelView === view
        ? { queueOpen: false }
        : { queueOpen: true, queuePanelView: view },
    ),
  setLyricsOpen: (lyricsOpen) =>
    set(
      lyricsOpen
        ? { lyricsOpen: true, queueOpen: false }
        : { lyricsOpen: false },
    ),
  toggleLyrics: () =>
    set((s) =>
      s.lyricsOpen
        ? { lyricsOpen: false }
        : { lyricsOpen: true, queueOpen: false },
    ),
  setLoginOpen: (loginOpen, platform) =>
    set((s) => ({
      loginOpen,
      loginPlatform: platform ?? s.loginPlatform,
    })),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setPlaylistCreateOpen: (playlistCreateOpen) =>
    set({ playlistCreateOpen }),
  setPlaylistEditTarget: (playlistEditTarget) => set({ playlistEditTarget }),
  notifyPlaylistInfoUpdated: (patch) =>
    set((state) => ({
      playlistInfoPatch: {
        ...patch,
        seq: (state.playlistInfoPatch?.seq ?? 0) + 1,
      },
    })),
  openPlaylistMenu: (playlistMenu) => set({ playlistMenu }),
  closePlaylistMenu: () => set({ playlistMenu: null }),
  openAlbumMenu: (albumMenu) => set({ albumMenu }),
  closeAlbumMenu: () => set({ albumMenu: null }),
  setAddToPlaylistTrack: (addToPlaylistTrack) =>
    set({ addToPlaylistTrack, addToPlaylistBatch: null }),
  setAddToPlaylistBatch: (addToPlaylistBatch) =>
    set({ addToPlaylistBatch, addToPlaylistTrack: null }),
  openTrackMenu: (contextMenu) => set({ contextMenu }),
  closeTrackMenu: () => set({ contextMenu: null }),
  setPageHeader: (pageHeader) => set({ pageHeader }),
  setRouteAmbient: (routeAmbient) => set({ routeAmbient }),

  showToast: (text) => {
    if (toastTimer) {
      window.clearTimeout(toastTimer);
    }
    const id = Date.now();
    set({ toast: { id, text } });
    toastTimer = window.setTimeout(() => {
      if (get().toast?.id === id) {
        set({ toast: null });
      }
    }, 2600);
  },

  requestConfirm: (confirm) => set({ confirm }),

  dismissConfirm: (accepted) => {
    const pending = get().confirm;
    // Clear first: the handlers may open another dialog or push a toast.
    set({ confirm: null });
    if (!pending) return;
    if (accepted) pending.onConfirm();
    else pending.onCancel?.();
  },
}));
