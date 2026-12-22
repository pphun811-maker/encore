import { create } from "zustand";
import { t } from "../i18n";
import { api, isTauriRuntime } from "../lib/tauri";
import { isLocalTrack, isQqTrack } from "../lib/track";
import {
  setPlaylistMembershipOwner,
  syncPlaylistMemberships,
} from "../lib/playlistMembership";
import { clearCachedPlaylistDetails } from "../lib/playlistDetailCache";
import type { PlaylistSummary, Track, UserProfile } from "../types/music";
import { useUiStore } from "./useUiStore";

interface AuthState {
  user: UserProfile | null;
  qqUser: UserProfile | null;
  initializing: boolean;
  playlists: PlaylistSummary[];
  qqPlaylists: PlaylistSummary[];
  likedIds: Set<number>;
  qqLikedMids: Set<string>;
  dailySongs: Track[];
  recommendPlaylists: PlaylistSummary[];
  discoverLoading: boolean;

  bootstrap: () => Promise<void>;
  refreshAccountData: () => Promise<void>;
  refreshQqAccountData: () => Promise<void>;
  refreshPlaylists: () => Promise<void>;
  patchPlaylist: (
    id: number,
    patch: Partial<
      Pick<PlaylistSummary, "name" | "description" | "updateTime" | "trackCount">
    >,
  ) => void;
  logout: () => Promise<void>;
  logoutQq: () => Promise<void>;
  toggleLike: (trackId: number) => Promise<void>;
  toggleLikeTrack: (track: Track) => Promise<void>;
  markLiked: (trackId: number) => Promise<void>;
  isLiked: (trackId: number) => boolean;
  isTrackLiked: (track: Track | null | undefined) => boolean;
}

// Monotonic epochs incremented on logout/bootstrap so stale in-flight responses
// can never restore a signed-out session.
let authEpoch = 0;
let qqAuthEpoch = 0;

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  qqUser: null,
  initializing: true,
  playlists: [],
  qqPlaylists: [],
  likedIds: new Set<number>(),
  qqLikedMids: new Set<string>(),
  dailySongs: [],
  recommendPlaylists: [],
  discoverLoading: false,

  bootstrap: async () => {
    if (!isTauriRuntime()) {
      set({ initializing: false });
      return;
    }
    const epoch = ++authEpoch;
    const qqEpoch = ++qqAuthEpoch;
    set({ initializing: true });
    try {
      const [ncmProfile, qqProfile] = await Promise.all([
        api.ncmAccountInfo().catch(() => null),
        api.qqAccountInfo().catch(() => null),
      ]);
      if (epoch === authEpoch) {
        set({ user: ncmProfile });
      }
      if (qqEpoch === qqAuthEpoch) {
        set({ qqUser: qqProfile });
      }
      set({ initializing: false });
      await Promise.all([
        ncmProfile && epoch === authEpoch
          ? get().refreshAccountData()
          : Promise.resolve(),
        qqProfile && qqEpoch === qqAuthEpoch
          ? get().refreshQqAccountData()
          : Promise.resolve(),
      ]);
    } catch {
      if (epoch === authEpoch) {
        set({ user: null });
      }
      set({ initializing: false });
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

  refreshQqAccountData: async () => {
    if (!isTauriRuntime()) return;
    const epoch = qqAuthEpoch;
    try {
      const profile = await api.qqAccountInfo();
      if (epoch !== qqAuthEpoch) return;
      if (!profile) {
        set({
          qqUser: null,
          qqPlaylists: [],
          qqLikedMids: new Set(),
        });
        return;
      }
      set({ qqUser: profile });
      const [qqPlaylists, likedMids] = await Promise.all([
        api.qqUserPlaylists().catch(() => []),
        api.qqLikedMids().catch(() => []),
      ]);
      if (epoch !== qqAuthEpoch) return;
      set({
        qqPlaylists,
        qqLikedMids: new Set(likedMids),
      });
    } catch (err) {
      if (epoch !== qqAuthEpoch) return;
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

  logoutQq: async () => {
    qqAuthEpoch += 1;
    if (isTauriRuntime()) {
      try {
        await api.qqLogout();
      } catch {
        // Ignore
      }
    }
    set({
      qqUser: null,
      qqPlaylists: [],
      qqLikedMids: new Set(),
    });
    useUiStore.getState().showToast("已退出 QQ 音乐");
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

  isTrackLiked: (track) => {
    if (!track || isLocalTrack(track)) return false;
    if (isQqTrack(track)) {
      const mid = track.sourceId?.trim();
      return mid ? get().qqLikedMids.has(mid) : false;
    }
    return get().likedIds.has(track.id);
  },

  toggleLikeTrack: async (track) => {
    if (isLocalTrack(track)) return;
    if (!isQqTrack(track)) {
      await get().toggleLike(track.id);
      return;
    }
    const { qqUser, qqLikedMids } = get();
    if (!qqUser) {
      useUiStore.getState().setLoginOpen(true);
      useUiStore.getState().showToast("请先登录 QQ 音乐");
      return;
    }
    const mid = track.sourceId?.trim();
    if (!mid) return;
    const currentlyLiked = qqLikedMids.has(mid);
    const nextLiked = !currentlyLiked;

    const updated = new Set(qqLikedMids);
    if (nextLiked) updated.add(mid);
    else updated.delete(mid);
    set({ qqLikedMids: updated });

    try {
      await api.qqLikeSong(track.id, mid, nextLiked);
      useUiStore
        .getState()
        .showToast(nextLiked ? t("auth.liked") : t("auth.unliked"));
    } catch (err) {
      set((state) => {
        const reverted = new Set(state.qqLikedMids);
        if (currentlyLiked) reverted.add(mid);
        else reverted.delete(mid);
        return { qqLikedMids: reverted };
      });
      useUiStore.getState().showToast(t("auth.actionFailed", { error: String(err) }));
    }
  },
}));
