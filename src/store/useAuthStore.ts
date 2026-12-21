import { create } from "zustand";
import { t } from "../i18n";
import { api, isTauriRuntime } from "../lib/tauri";
import {
  setPlaylistMembershipOwner,
  syncPlaylistMemberships,
} from "../lib/playlistMembership";
import { clearCachedPlaylistDetails } from "../lib/playlistDetailCache";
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
  refreshPlaylists: () => Promise<void>;
  patchPlaylist: (
    id: number,
    patch: Partial<
      Pick<PlaylistSummary, "name" | "description" | "updateTime" | "trackCount">
    >,
  ) => void;
  logout: () => Promise<void>;
  toggleLike: (trackId: number) => Promise<void>;
  markLiked: (trackId: number) => Promise<void>;
  isLiked: (trackId: number) => boolean;
}

// Monotonic epoch incremented on logout/bootstrap so stale in-flight
// `refreshAccountData` responses can never restore a signed-out session.
let authEpoch = 0;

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
    const epoch = ++authEpoch;
    set({ initializing: true });
    try {
      const profile = await api.ncmAccountInfo();
      if (epoch !== authEpoch) return;
      set({ user: profile, initializing: false });
      if (profile) {
        await get().refreshAccountData();
      }
    } catch {
      if (epoch !== authEpoch) return;
      set({ user: null, initializing: false });
    }
  },

  refreshAccountData: async () => {
    if (!isTauriRuntime()) return;
    const epoch = authEpoch;
    set({ discoverLoading: true });
    try {
      const profile = await api.ncmAccountInfo();
      if (epoch !== authEpoch) {
        set({ discoverLoading: false });
        return;
      }
      if (!profile) {
        setPlaylistMembershipOwner(null);
        clearCachedPlaylistDetails();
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

      if (epoch !== authEpoch) {
        set({ discoverLoading: false });
        return;
      }
      set({
        playlists,
        likedIds: new Set(likedArr),
        dailySongs,
        recommendPlaylists,
        discoverLoading: false,
      });
      // 登录/刷新账号数据后，后台预热各歌单的曲目成员缓存，供添加弹窗即时判定。
      syncPlaylistMemberships(playlists, profile.userId);
    } catch (err) {
      if (epoch !== authEpoch) {
        set({ discoverLoading: false });
        return;
      }
      set({ discoverLoading: false });
      useUiStore.getState().showToast(t("auth.loadFailed", { error: String(err) }));
    }
  },

  refreshPlaylists: async () => {
    const { user } = get();
    if (!user || !isTauriRuntime()) return;
    const playlists = await api.ncmUserPlaylists(user.userId);
    // 用户可能在请求期间退出登录：只在该账号仍处于登录态时写回。
    if (get().user?.userId === user.userId) {
      set({ playlists });
      syncPlaylistMemberships(playlists, user.userId);
    }
  },

  patchPlaylist: (id, patch) => {
    set((state) => ({
      playlists: state.playlists.map((p) =>
        p.id === id ? { ...p, ...patch } : p,
      ),
    }));
  },

  logout: async () => {
    authEpoch += 1;
    if (isTauriRuntime()) {
      try {
        await api.ncmLogout();
      } catch {
        // Ignore
      }
    }
    setPlaylistMembershipOwner(null);
    clearCachedPlaylistDetails();
    set({
      user: null,
      playlists: [],
      likedIds: new Set(),
      dailySongs: [],
      recommendPlaylists: [],
    });
    useUiStore.getState().showToast(t("auth.signedOut"));
  },

  toggleLike: async (trackId) => {
    const { user, likedIds } = get();
    if (!user) {
      useUiStore.getState().setLoginOpen(true);
      useUiStore.getState().showToast(t("auth.signInRequired"));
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
        .showToast(nextLiked ? t("auth.liked") : t("auth.unliked"));
    } catch (err) {
      // Revert only this trackId so concurrent likes on other tracks are preserved.
      set((state) => {
        const reverted = new Set(state.likedIds);
        if (currentlyLiked) {
          reverted.add(trackId);
        } else {
          reverted.delete(trackId);
        }
        return { likedIds: reverted };
      });
      useUiStore.getState().showToast(t("auth.actionFailed", { error: String(err) }));
    }
  },

  // 确保歌曲处于红心状态（用于「添加到我喜欢的音乐」：加入红心歌单即点亮红心），
  // 不做取消喜欢，已喜欢时直接返回。
  markLiked: async (trackId) => {
    const { user, likedIds } = get();
    if (!user) {
      useUiStore.getState().setLoginOpen(true);
      useUiStore.getState().showToast(t("auth.signInRequired"));
      throw new Error("Not signed in");
    }
    if (likedIds.has(trackId)) return;
    const updated = new Set(likedIds);
    updated.add(trackId);
    set({ likedIds: updated });
    try {
      await api.ncmLikeSong(trackId, true);
    } catch (err) {
      set((state) => {
        const reverted = new Set(state.likedIds);
        reverted.delete(trackId);
        return { likedIds: reverted };
      });
      throw err;
    }
  },

  isLiked: (trackId) => get().likedIds.has(trackId),
}));
