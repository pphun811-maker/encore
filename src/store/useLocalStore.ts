import { create } from "zustand";
import { t } from "../i18n";
import { api, isTauriRuntime } from "../lib/tauri";
import type { LocalLibrarySnapshot } from "../types/music";
import { useUiStore } from "./useUiStore";

interface LocalState {
  snapshot: LocalLibrarySnapshot | null;
  loading: boolean;
  scanning: boolean;
  loaded: boolean;
  error: string;

  bootstrap: () => Promise<void>;
  chooseFolder: () => Promise<void>;
  refresh: () => Promise<void>;
}

let bootstrapPromise: Promise<void> | null = null;

export const useLocalStore = create<LocalState>((set, get) => ({
  snapshot: null,
  loading: false,
  scanning: false,
  loaded: false,
  error: "",

  bootstrap: async () => {
    if (!isTauriRuntime()) {
      set({ loaded: true });
      return;
    }
    if (get().loaded || get().loading) return;
    if (bootstrapPromise) return bootstrapPromise;

    bootstrapPromise = (async () => {
      set({ loading: true, error: "" });
      try {
        const snapshot = await api.getLocalLibrary();
        set({ snapshot, loaded: true });
      } catch (err) {
        set({ error: String(err), loaded: true });
      } finally {
        set({ loading: false });
        bootstrapPromise = null;
      }
    })();
    return bootstrapPromise;
  },

  chooseFolder: async () => {
    if (!isTauriRuntime() || get().scanning) return;
    try {
      const folder = await api.pickLocalMusicFolder();
      if (!folder) return;
      set({ scanning: true, error: "" });
      const snapshot = await api.scanLocalMusic(folder);
      set({ snapshot, loaded: true });
      useUiStore
        .getState()
        .showToast(
          snapshot.tracks.length > 0
            ? t("local.importedToast", { count: snapshot.tracks.length })
            : t("local.noAudioFound"),
        );
    } catch (err) {
      const message = String(err);
      set({ error: message });
      useUiStore.getState().showToast(t("local.scanFailed", { error: message }));
    } finally {
      set({ scanning: false });
    }
  },

  refresh: async () => {
    if (!isTauriRuntime() || get().scanning) return;
    const root = get().snapshot?.root;
    if (!root) {
      await get().chooseFolder();
      return;
    }
    set({ scanning: true, error: "" });
    try {
      const snapshot = await api.scanLocalMusic(root);
      set({ snapshot, loaded: true });
      useUiStore
        .getState()
        .showToast(t("local.refreshedToast", { count: snapshot.tracks.length }));
    } catch (err) {
      const message = String(err);
      set({ error: message });
      useUiStore.getState().showToast(t("local.refreshFailed", { error: message }));
    } finally {
      set({ scanning: false });
    }
  },
}));
