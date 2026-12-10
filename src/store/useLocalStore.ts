import { create } from "zustand";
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
            ? `已导入 ${snapshot.tracks.length} 首本地歌曲`
            : "未在所选文件夹中找到支持的音频文件",
        );
    } catch (err) {
      const message = String(err);
      set({ error: message });
      useUiStore.getState().showToast(`扫描本地音乐失败: ${message}`);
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
        .showToast(`本地音乐已刷新，共 ${snapshot.tracks.length} 首歌曲`);
    } catch (err) {
      const message = String(err);
      set({ error: message });
      useUiStore.getState().showToast(`刷新本地音乐失败: ${message}`);
    } finally {
      set({ scanning: false });
    }
  },
}));
