import { create } from "zustand";
import { api, isTauriRuntime } from "../lib/tauri";
import type {
  ActiveRoute,
  AppSettings,
  ThemeMode,
  Track,
  TrackContextMenuState,
} from "../types/music";

interface ToastMessage {
  id: number;
  text: string;
}

interface UiState {
  route: ActiveRoute;
  searchInput: string;
  settings: AppSettings;
  queueOpen: boolean;
  lyricsOpen: boolean;
  loginOpen: boolean;
  settingsOpen: boolean;
  addToPlaylistTrack: Track | null;
  contextMenu: TrackContextMenuState | null;
  toast: ToastMessage | null;

  setRoute: (route: ActiveRoute) => void;
  setSearchInput: (value: string) => void;
  submitSearch: (keyword: string) => void;
  loadSettings: () => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  setQueueOpen: (open: boolean) => void;
  toggleQueue: () => void;
  setLyricsOpen: (open: boolean) => void;
  toggleLyrics: () => void;
  setLoginOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setAddToPlaylistTrack: (track: Track | null) => void;
  openTrackMenu: (menu: TrackContextMenuState) => void;
  closeTrackMenu: () => void;
  showToast: (text: string) => void;
}

let toastTimer: number | null = null;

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
  searchInput: "",
  settings: {
    theme: "system",
    audioLevel: "lossless",
    maxCacheMb: 2048,
    closeToTray: true,
    showLyricTranslation: true,
  },
  queueOpen: false,
  lyricsOpen: false,
  loginOpen: false,
  settingsOpen: false,
  addToPlaylistTrack: null,
  contextMenu: null,
  toast: null,

  setRoute: (route) => set({ route, lyricsOpen: false, contextMenu: null }),
  setSearchInput: (searchInput) => set({ searchInput }),
  submitSearch: (keyword) => {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    set({
      searchInput: trimmed,
      route: { kind: "search", keyword: trimmed },
      lyricsOpen: false,
    });
  },

  loadSettings: async () => {
    if (!isTauriRuntime()) return;
    try {
      const settings = await api.getSettings();
      applyThemeToDocument(settings.theme);
      set({ settings });
    } catch {
      // Keep defaults
    }
  },

  updateSettings: async (patch) => {
    const next: AppSettings = { ...get().settings, ...patch };
    applyThemeToDocument(next.theme);
    set({ settings: next });
    if (isTauriRuntime()) {
      try {
        await api.saveSettings(next);
      } catch (err) {
        get().showToast(`保存设置失败: ${String(err)}`);
      }
    }
  },

  setQueueOpen: (queueOpen) => set({ queueOpen }),
  toggleQueue: () => set((s) => ({ queueOpen: !s.queueOpen })),
  setLyricsOpen: (lyricsOpen) => set({ lyricsOpen }),
  toggleLyrics: () => set((s) => ({ lyricsOpen: !s.lyricsOpen })),
  setLoginOpen: (loginOpen) => set({ loginOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setAddToPlaylistTrack: (addToPlaylistTrack) => set({ addToPlaylistTrack }),
  openTrackMenu: (contextMenu) => set({ contextMenu }),
  closeTrackMenu: () => set({ contextMenu: null }),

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
}));
