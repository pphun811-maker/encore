import { create } from "zustand";
import { api, isTauriRuntime } from "../lib/tauri";
import type { PlaylistSummary, Track, UserProfile } from "../types/music";
import { useUiStore } from "./useUiStore";

interface AuthState {
  user: UserProfile | null;
  initializing: boolean;
  playlists: PlaylistSummary[];
  likedIds: Set<number>;
  dailySongs: Track[];
  recommendPlaylists: PlaylistSummary[];
  discoverLoading: boolean;

  bootstrap: () => Promise<void>;
  refreshAccountData: () => Promise<void>;
  logout: () => Promise<void>;
  toggleLike: (trackId: number) => Promise<void>;
  isLiked: (trackId: number) => boolean;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  initializing: true,
  playlists: [],
  likedIds: new Set<number>(),
  dailySongs: [],
  recommendPlaylists: [],
  discoverLoading: false,

  bootstrap: async () => {
    if (!isTauriRuntime()) {
      set({ initializing: false });
      return;
    }
    set({ initializing: true });
    try {
      const profile = await api.ncmAccountInfo();
      set({ user: profile, initializing: false });
      if (profile) {
        await get().refreshAccountData();
      }
    } catch {
      set({ user: null, initializing: false });
    }
  },

  refreshAccountData: async () => {
    if (!isTauriRuntime()) return;
    set({ discoverLoading: true });
    try {
      const profile = await api.ncmAccountInfo();
      if (!profile) {
        set({
          user: null,
          playlists: [],
          likedIds: new Set(),
          dailySongs: [],
          recommendPlaylists: [],
          discoverLoading: false,
        });
        return;
      }
      set({ user: profile });

      const [playlists, likedArr, dailySongs, recommendPlaylists] =
        await Promise.all([
          api.ncmUserPlaylists(profile.userId).catch(() => []),
          api.ncmLikedIds(profile.userId).catch(() => []),
          api.ncmDailySongs().catch(() => []),
          api.ncmRecommendPlaylists().catch(() => []),
        ]);

      set({
        playlists,
        likedIds: new Set(likedArr),
        dailySongs,
        recommendPlaylists,
        discoverLoading: false,
      });
    } catch (err) {
      set({ discoverLoading: false });
      useUiStore.getState().showToast(`加载账号数据失败: ${String(err)}`);
    }
  },

  logout: async () => {
    if (isTauriRuntime()) {
      try {
        await api.ncmLogout();
      } catch {
        // Ignore
      }
    }
    set({
      user: null,
      playlists: [],
      likedIds: new Set(),
      dailySongs: [],
      recommendPlaylists: [],
    });
    useUiStore.getState().showToast("已退出网易云账号");
  },

  toggleLike: async (trackId) => {
    const { user, likedIds } = get();
    if (!user) {
      useUiStore.getState().setLoginOpen(true);
      useUiStore.getState().showToast("请先登录网易云账号");
      return;
    }
    const currentlyLiked = likedIds.has(trackId);
    const nextLiked = !currentlyLiked;

    // Optimistic update
    const updated = new Set(likedIds);
    if (nextLiked) {
      updated.add(trackId);
    } else {
      updated.delete(trackId);
    }
    set({ likedIds: updated });

    try {
      await api.ncmLikeSong(trackId, nextLiked);
      useUiStore
        .getState()
        .showToast(nextLiked ? "已添加到我喜欢的音乐" : "已取消喜欢");
    } catch (err) {
      // Revert on failure
      set({ likedIds });
      useUiStore.getState().showToast(`操作失败: ${String(err)}`);
    }
  },

  isLiked: (trackId) => get().likedIds.has(trackId),
}));
