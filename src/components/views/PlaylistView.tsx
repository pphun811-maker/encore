import { useCallback, useEffect, useMemo, useState } from "react";
import { Heart, MoreVertical, Shuffle } from "lucide-react";
import { t as i18nT, useI18n } from "../../i18n";
import {
  extractCoverPalette,
  type CoverPalette,
} from "../../lib/coverPalette";
import {
  formatArtists,
  formatPlayCount,
  resizeCover,
} from "../../lib/format";
import { SOLID_CAPSULE_GLOSS } from "../../lib/solidCapsuleGloss";
import { useRouteAmbient } from "../../hooks/useRouteAmbient";
import { useFullBleedHeroExpand } from "../../hooks/useFullBleedHeroExpand";
import { api, isTauriRuntime } from "../../lib/tauri";
import { getTrackUid } from "../../lib/track";
import { noteTrackRemovedFromPlaylist } from "../../lib/playlistMembership";
import {
  getCachedPlaylistDetail,
  setCachedPlaylistDetail,
} from "../../lib/playlistDetailCache";
import { useAuthStore } from "../../store/useAuthStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type { PlaylistDetail, TrackOrigin } from "../../types/music";
import { AmPlayIcon } from "../AppleMusicIcons";
import { HeroCenterTitle } from "../HeroCenterTitle";
import { ListSearchBox } from "../ListSearchBox";
import { TrackList } from "../TrackList";

interface PlaylistViewProps {
  playlistId: number;
  source?: "ncm" | "qq" | "am";
  playlistMid?: string;
}

/* Extend the full-bleed hero 12px left beneath the sidebar (x = 252 -> 264) and
 * feather with a fixed-pixel 0px -> 18px 11-stop S curve (x = 252 -> 270). The
 * handoff continues 6px past the sidebar edge while staying 10px before the
 * navigation buttons.
 *
 * The wrapper carries the left fade and the image layer carries the bottom fade;
 * nested masks multiply, so the bottom fade is painted exactly once. Collapsing
 * collapses all 11 left-fade stops to 0px with the same stop count, keeping the
 * mask-image transition interpolable. */
const HERO_LEFT_FADE_MASK =
  "linear-gradient(to right, transparent 0px, rgba(0,0,0,0.028) 1.8px, rgba(0,0,0,0.104) 3.6px, rgba(0,0,0,0.216) 5.4px, rgba(0,0,0,0.352) 7.2px, rgba(0,0,0,0.5) 9px, rgba(0,0,0,0.648) 10.8px, rgba(0,0,0,0.784) 12.6px, rgba(0,0,0,0.896) 14.4px, rgba(0,0,0,0.972) 16.2px, black 18px)";
const HERO_LEFT_FADE_NONE =
  "linear-gradient(to right, transparent 0px, rgba(0,0,0,0.028) 0px, rgba(0,0,0,0.104) 0px, rgba(0,0,0,0.216) 0px, rgba(0,0,0,0.352) 0px, rgba(0,0,0,0.5) 0px, rgba(0,0,0,0.648) 0px, rgba(0,0,0,0.784) 0px, rgba(0,0,0,0.896) 0px, rgba(0,0,0,0.972) 0px, black 0px)";
const HERO_BOTTOM_FADE_MASK =
  "linear-gradient(to bottom, black 0%, black 70%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.028)) 73%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.104)) 76%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.216)) 79%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.352)) 82%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.5)) 85%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.648)) 88%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.784)) 91%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.896)) 94%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1) * 0.972)) 97%, rgba(0,0,0,calc(1 - var(--hero-bottom-fade, 1))) 100%)";
const HERO_LEFT_FADE_TRANSITION =
  "mask-image var(--dur-slower) var(--ease-standard)";

function PlaylistSkeleton({ fullBleed }: { fullBleed: boolean }) {
  if (fullBleed) {
    // Mirrors the full-bleed hero: a 570px edge-to-edge cover with the title,
    // meta and actions anchored bottom-left, then the track rows below. The
    // skeleton previously always drew the classic square-cover layout, which
    // made the page jump when the full hero loaded.
    return (
      <div className="pb-10 animate-pulse">
        <div className="relative overflow-hidden -mt-[58px] h-[570px]">
          <div className="absolute inset-0 bg-[var(--bg-card)]/55" />
          <div className="absolute inset-x-0 bottom-0 z-10 px-8 pb-8">
            <div className="min-w-0 space-y-2.5">
              <div className="h-8 w-2/5 max-w-[440px] rounded-lg bg-[var(--bg-card)]" />
              <div className="h-5 w-1/3 max-w-[320px] rounded-md bg-[var(--bg-card)]" />
              <div className="h-4 w-1/2 max-w-[520px] rounded-md bg-[var(--bg-card)]" />
              <div className="flex gap-3 pt-2.5">
                <div className="h-10 w-28 rounded-full bg-[var(--bg-card)]" />
                <div className="h-10 w-32 rounded-full bg-[var(--bg-card)]" />
              </div>
            </div>
          </div>
        </div>
        <div className="px-6 max-w-[1360px] mx-auto">
          <div className="space-y-2 mt-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div
                key={i}
                className="h-14 rounded-[14px] bg-[var(--bg-card)]/65"
              />
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="px-8 pt-3 pb-10 max-w-[1360px] mx-auto animate-pulse">
      <div className="flex flex-col sm:flex-row sm:items-end gap-8 pb-8">
        <div className="w-[228px] h-[228px] rounded-[18px] bg-[var(--bg-card)] shrink-0" />
        <div className="flex-1 space-y-3 pb-1">
          <div className="h-8 w-2/5 rounded-lg bg-[var(--bg-card)]" />
          <div className="h-5 w-1/3 rounded-md bg-[var(--bg-card)]" />
          <div className="h-4 w-1/2 rounded-md bg-[var(--bg-card)]" />
          <div className="flex gap-3 pt-2">
            <div className="h-10 w-28 rounded-full bg-[var(--bg-card)]" />
            <div className="h-10 w-32 rounded-full bg-[var(--bg-card)]" />
          </div>
        </div>
      </div>
      <div className="space-y-2 mt-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="h-14 rounded-[14px] bg-[var(--bg-card)]/65" />
        ))}
      </div>
    </div>
  );
}

export function PlaylistView({
  playlistId,
  source = "ncm",
  playlistMid,
}: PlaylistViewProps) {
  const { t } = useI18n();
  const routeMid = useUiStore((s) =>
    s.route.kind === "playlist" &&
    s.route.id === playlistId &&
    (s.route.source ?? "ncm") === source
      ? s.route.mid
      : undefined,
  );
  const resolvedAmMid = playlistMid || routeMid || String(playlistId);
  const isQq = source === "qq";
  const isAm = source === "am";
  // 进入歌单先渲染轻量骨架屏，避免缓存中的大歌单同步渲染卡住路由切换动画；
  // 校验完更新时间后再决定直接展示缓存还是继续加载新详情。
  const [detail, setDetail] = useState<PlaylistDetail | null>(null);
  const [palette, setPalette] = useState<CoverPalette | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [savingAction, setSavingAction] = useState<
    "reorder" | "remove" | null
  >(null);
  const [subscribing, setSubscribing] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const setPageHeader = useUiStore((s) => s.setPageHeader);
  const playlistHeroStyle = useUiStore((s) => s.settings.playlistHeroStyle);
  const { heroRef, stickyRef, expanded } = useFullBleedHeroExpand(
    playlistHeroStyle === "full" && !loading && !!detail,
  );
  const [heroShowName, setHeroShowName] = useState(false);
  useEffect(() => {
    if (!expanded) setHeroShowName(false);
  }, [expanded]);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const showToast = useUiStore((s) => s.showToast);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const setPlaylistEditTarget = useUiStore((s) => s.setPlaylistEditTarget);
  const playlistInfoPatch = useUiStore((s) => s.playlistInfoPatch);
  const notifyPlaylistInfoUpdated = useUiStore(
    (s) => s.notifyPlaylistInfoUpdated,
  );
  const user = useAuthStore((s) => s.user);
  const qqUser = useAuthStore((s) => s.qqUser);
  const amUser = useAuthStore((s) => s.amUser);
  const refreshPlaylists = useAuthStore((s) => s.refreshPlaylists);
  const refreshQqPlaylists = useAuthStore((s) => s.refreshQqPlaylists);
  const refreshAmPlaylists = useAuthStore((s) => s.refreshAmPlaylists);
  const patchPlaylist = useAuthStore((s) => s.patchPlaylist);

  const playlistOrigin = useMemo<TrackOrigin>(
    () =>
      isAm
        ? {
            kind: "playlist",
            id: detail?.id ?? playlistId,
            source: "am",
            mid: resolvedAmMid,
          }
        : isQq
          ? { kind: "playlist", id: detail?.id ?? playlistId, source: "qq" }
          : { kind: "playlist", id: detail?.id ?? playlistId, source: "ncm" },
    [detail?.id, isAm, isQq, playlistId, resolvedAmMid],
  );

  const matchingLocate = useUiStore((s) => {
    const req = s.pendingLocate;
    if (!req || req.origin.kind !== "playlist") return null;
    if ((req.origin.source ?? "ncm") !== source) return null;
    if (isAm) {
      return (req.origin.mid || String(req.origin.id)) === resolvedAmMid
        ? req
        : null;
    }
    return req.origin.id === playlistId ? req : null;
  });

  useEffect(() => {
    if (!isTauriRuntime()) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    let raf1: number | null = null;
    let raf2: number | null = null;
    setError("");
    setLoading(true);

    if (isAm) {
      void api
        .amPlaylistDetail(resolvedAmMid)
        .then((res) => {
          if (cancelled) return;
          setDetail(res);
          setError("");
          setLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setError(String(err));
          setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    if (isQq) {
      void api
        .qqPlaylistDetail(playlistId)
        .then((res) => {
          if (cancelled) return;
          setDetail(res);
          setError("");
          setLoading(false);
        })
        .catch((err) => {
          if (cancelled) return;
          setError(String(err));
          setLoading(false);
        });
      return () => {
        cancelled = true;
      };
    }

    const cached =
      reloadNonce === 0 ? getCachedPlaylistDetail(playlistId) : undefined;

    const findSummaryUpdateTime = (): number | null => {
      const auth = useAuthStore.getState();
      const summary =
        auth.playlists.find((p) => p.id === playlistId) ??
        auth.recommendPlaylists.find((p) => p.id === playlistId);
      return summary ? summary.updateTime : null;
    };

    const showCached = () => {
      if (cancelled || !cached) return;
      setDetail(cached.detail);
      setLoading(false);
    };

    const fetchDetail = async () => {
      try {
        const res = await api.ncmPlaylistDetail(playlistId);
        if (cancelled) return;
        const serverUpdateTime =
          typeof res.updateTime === "number" && res.updateTime > 0
            ? res.updateTime
            : (findSummaryUpdateTime() ?? 0);
        setCachedPlaylistDetail(playlistId, res, serverUpdateTime);
        setDetail(res);
        setError("");
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        // 校验通过后新详情拉取失败时，退回展示缓存内容而不是错误页。
        if (cached) {
          showCached();
        } else {
          setError(String(err));
          setLoading(false);
        }
      }
    };

    if (!cached) {
      setLoading(true);
      void fetchDetail();
    } else {
      const localUpdateTime = findSummaryUpdateTime();
      if (localUpdateTime !== null && localUpdateTime !== cached.updateTime) {
        // 本地摘要已表明歌单更新：照常显示加载屏幕并重新拉取详情。
        setLoading(true);
        void fetchDetail();
        void refreshPlaylists().catch(() => {});
      } else {
        // 先让歌单页的加载屏幕完成至少一帧绘制，再展示缓存内容：
        // 点击导航后立即切入歌单页，不在导航栏上卡顿；缓存命中时加载屏幕只闪一下。
        raf1 = window.requestAnimationFrame(() => {
          raf1 = null;
          raf2 = window.requestAnimationFrame(() => {
            raf2 = null;
            if (cancelled) return;
            showCached();
            // 后台刷新歌单摘要；若服务端更新时间已变化，再静默拉取新详情替换。
            void (async () => {
              try {
                await refreshPlaylists();
              } catch {
                return;
              }
              if (cancelled) return;
              const freshUpdateTime = findSummaryUpdateTime();
              if (freshUpdateTime === null) return;
              if (freshUpdateTime === cached.updateTime) return;
              void fetchDetail();
            })();
          });
        });
      }
    }

    return () => {
      cancelled = true;
      if (raf1 !== null) window.cancelAnimationFrame(raf1);
      if (raf2 !== null) window.cancelAnimationFrame(raf2);
    };
  }, [playlistId, isQq, isAm, resolvedAmMid, reloadNonce, refreshPlaylists]);

  // 侧栏右键「编辑」/ 收藏状态变化时，由全局弹窗或菜单广播补丁，当前歌单页同步更新；
  // 封面上传后若摘要里暂时拿不到新地址，则重新拉一次详情。
  useEffect(() => {
    const patch = playlistInfoPatch;
    if (!patch) return;
    const applyPatch = (current: PlaylistDetail): PlaylistDetail => {
      if (current.id !== patch.id) return current;
      let next = current;
      if (patch.name !== undefined || patch.description !== undefined) {
        next = {
          ...next,
          ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.description !== undefined
            ? { description: patch.description }
            : {}),
        };
      }
      if (patch.subscribed !== undefined) {
        next = { ...next, subscribed: patch.subscribed };
      }
      if (patch.coverImgUrl) {
        next = { ...next, coverImgUrl: patch.coverImgUrl };
      }
      return next;
    };
    setDetail((current) => (current ? applyPatch(current) : current));
    const cached = getCachedPlaylistDetail(patch.id);
    if (cached) {
      const patched = applyPatch(cached.detail);
      if (patched !== cached.detail) {
        setCachedPlaylistDetail(patch.id, patched, cached.updateTime);
      }
    }
    if (
      patch.id === playlistId &&
      patch.coverChanged &&
      !patch.coverImgUrl
    ) {
      setReloadNonce((n) => n + 1);
    }
  }, [playlistInfoPatch, playlistId]);

  useEffect(() => {
    if (!detail?.coverImgUrl) return;
    let cancelled = false;
    void extractCoverPalette(detail.coverImgUrl, proxyPort).then((pal) => {
      if (!cancelled) setPalette(pal);
    });
    return () => {
      cancelled = true;
    };
  }, [detail?.coverImgUrl, proxyPort]);

  useEffect(() => {
    if (!detail) {
      setPageHeader(null);
      return;
    }
    setPageHeader({
      title: detail.name,
      coverUrl: detail.coverImgUrl,
      onPlay:
        detail.tracks.length > 0
          ? () =>
              playTrackList(
                detail.tracks,
                0,
                false,
                detail.id,
                null,
                playlistOrigin,
              )
          : undefined,
    });
    return () => setPageHeader(null);
  }, [detail, playTrackList, playlistOrigin, setPageHeader]);

  useRouteAmbient(
    detail?.coverImgUrl,
    palette?.fromImage ? palette.deep : null,
  );

  const hasQuery = query.trim().length > 0;
  const filteredTracks = useMemo(() => {
    const tracks = detail?.tracks ?? [];
    const keyword = query.trim().toLowerCase();
    if (!keyword) return tracks;
    return tracks.filter((track) => {
      const haystack = [
        track.name,
        formatArtists(track),
        track.album.name,
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(keyword);
    });
  }, [detail?.tracks, query]);

  useEffect(() => {
    if (!matchingLocate || loading) return;
    if (error || !detail) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(i18nT("menu.locateSourceUnavailable"));
      return;
    }
    const exists = detail.tracks.some(
      (tr) =>
        getTrackUid(tr) === matchingLocate.trackUid ||
        tr.id === matchingLocate.trackId,
    );
    if (!exists) {
      useUiStore.getState().clearPendingLocate(matchingLocate.nonce);
      showToast(i18nT("menu.locateTrackNotFound"));
      return;
    }
    if (query.trim()) {
      const inFiltered = filteredTracks.some(
        (tr) =>
          getTrackUid(tr) === matchingLocate.trackUid ||
          tr.id === matchingLocate.trackId,
      );
      if (!inFiltered) {
        setQuery("");
      }
    }
  }, [matchingLocate, loading, error, detail, query, filteredTracks, showToast]);

  const isOwnNcmPlaylist =
    !isQq && !isAm && detail !== null && user !== null && detail.creatorId === user.userId;
  const isOwnQqPlaylist =
    isQq &&
    detail !== null &&
    qqUser !== null &&
    detail.creatorId > 0 &&
    detail.creatorId === qqUser.userId;
  const isOwnAmPlaylist =
    isAm &&
    detail !== null &&
    (detail.mid ?? resolvedAmMid).startsWith("p.") &&
    !detail.subscribed;
  const isOwnPlaylist = isOwnNcmPlaylist || isOwnQqPlaylist || isOwnAmPlaylist;
  // Apple Music 可收藏任意资料库歌单（含自建），状态来自独立 favorites；
  // 网易云 / QQ 只能收藏别人的歌单，自己的歌单平台不允许收藏。
  const canToggleFavorite =
    detail?.specialType !== 5 && (isAm || !isOwnPlaylist);
  const favoriteActive = isAm
    ? Boolean(detail?.favorited)
    : Boolean(detail?.subscribed);
  const canReorderNcmPlaylist =
    !isQq && !isAm && isOwnPlaylist && (detail.specialType === 0 || detail.specialType === 5);
  const canReorderQqPlaylist =
    isQq &&
    isOwnQqPlaylist &&
    detail !== null &&
    (detail.specialType === 0 || detail.specialType === 5);
  const canReorderAmPlaylist =
    isAm && isOwnAmPlaylist && detail !== null && detail.specialType === 0;
  const canReorderPlaylist =
    canReorderNcmPlaylist || canReorderQqPlaylist || canReorderAmPlaylist;
  const canEditQqPlaylist =
    isOwnQqPlaylist && detail !== null && detail.specialType === 0;
  const canEditAmPlaylist =
    isOwnAmPlaylist && detail !== null && detail.specialType === 0;
  const canRemoveFromPlaylist =
    (isOwnNcmPlaylist && detail.specialType === 0) ||
    canEditQqPlaylist ||
    canEditAmPlaylist;
  const canEditInfo =
    canRemoveFromPlaylist || canEditQqPlaylist || canEditAmPlaylist;
  const playlistSaving = savingAction !== null;

  const handleReorder = useCallback(
    async (from: number, to: number) => {
      if (
        !detail ||
        !canReorderPlaylist ||
        savingAction !== null ||
        hasQuery ||
        from === to
      ) {
        return;
      }
      const previousTracks = detail.tracks;
      const nextTracks = [...previousTracks];
      const [moved] = nextTracks.splice(from, 1);
      if (!moved) return;
      nextTracks.splice(to, 0, moved);

      setDetail((current) =>
        current && current.id === detail.id
          ? { ...current, tracks: nextTracks }
          : current,
      );
      setSavingAction("reorder");
      try {
        if (isAm) {
          const amPlaylistId = detail.mid ?? resolvedAmMid;
          await api.amPlaylistReorderTracks(
            amPlaylistId,
            nextTracks.map((track) => track.sourceId ?? ""),
          );
        } else if (isQq) {
          await api.qqPlaylistReorderTracks(
            detail.id,
            nextTracks.map((track) => track.id),
          );
        } else {
          await api.ncmPlaylistReorderTracks(
            detail.id,
            nextTracks.map((track) => track.id),
          );
          patchPlaylist(detail.id, {
            updateTime: Date.now(),
            trackCount: Math.max(0, (detail.trackCount ?? 0) - 1),
          });
        }
      } catch (err) {
        setDetail((current) =>
          current && current.id === detail.id
            ? { ...current, tracks: previousTracks }
            : current,
        );
        showToast(i18nT("playlist.reorderFailed", { error: String(err) }));
      } finally {
        setSavingAction(null);
      }
    },
    [
      canReorderPlaylist,
      detail,
      hasQuery,
      isAm,
      isQq,
      patchPlaylist,
      resolvedAmMid,
      savingAction,
      showToast,
    ],
  );

  const handleRemoveTrack = useCallback(
    async (track: PlaylistDetail["tracks"][number]) => {
      if (!detail || !canRemoveFromPlaylist || savingAction !== null) return;
      const removedIndex = detail.tracks.indexOf(track);
      if (removedIndex < 0) return;

      const previousTracks = detail.tracks;
      const previousTrackCount = detail.trackCount;
      const nextTracks = previousTracks.filter(
        (_, index) => index !== removedIndex,
      );
      setDetail((current) =>
        current && current.id === detail.id
          ? {
              ...current,
              tracks: nextTracks,
              trackCount: Math.max(0, current.trackCount - 1),
            }
          : current,
      );
      setSavingAction("remove");
      try {
        if (isAm) {
          const trackId = track.sourceId ?? "";
          if (!trackId) {
            throw new Error("缺少 Apple Music 歌曲 ID");
          }
          await api.amPlaylistRemoveTrack(
            detail.mid ?? resolvedAmMid,
            trackId,
          );
          await refreshAmPlaylists().catch(() => {});
        } else if (isQq) {
          await api.qqPlaylistRemoveTrack(detail.id, track.id);
          await refreshQqPlaylists().catch(() => {});
        } else {
          await api.ncmPlaylistRemoveTrack(detail.id, track.id);
          noteTrackRemovedFromPlaylist(detail.id, track.id);
          patchPlaylist(detail.id, { updateTime: Date.now() });
        }
        showToast(i18nT("playlist.removedToast", { name: track.name }));
      } catch (err) {
        setDetail((current) =>
          current && current.id === detail.id
            ? {
                ...current,
                tracks: previousTracks,
                trackCount: previousTrackCount,
              }
            : current,
        );
        showToast(i18nT("playlist.removeFailed", { error: String(err) }));
      } finally {
        setSavingAction(null);
      }
    },
    [
      canRemoveFromPlaylist,
      detail,
      isAm,
      isQq,
      patchPlaylist,
      refreshAmPlaylists,
      refreshQqPlaylists,
      resolvedAmMid,
      savingAction,
      showToast,
    ],
  );

  const handleToggleSubscribe = useCallback(async () => {
    if (!detail) return;
    if (isAm) {
      if (!amUser) {
        setLoginOpen(true, "am");
        showToast(i18nT("auth.amSignInRequired"));
        return;
      }
    } else if (isQq) {
      if (!qqUser) {
        setLoginOpen(true, "qq");
        showToast(i18nT("auth.qqSignInRequired"));
        return;
      }
    } else if (!user) {
      setLoginOpen(true);
      showToast(i18nT("auth.signInRequired"));
      return;
    }
    const nextSubscribed = !detail.subscribed;
    const nextFavorited = !detail.favorited;
    const amPlaylistId = detail.mid || resolvedAmMid;
    setSubscribing(true);
    try {
      if (isAm) {
        await api.amPlaylistFavorite(amPlaylistId, nextFavorited);
      } else if (isQq) {
        await api.qqPlaylistSubscribe(detail.id, nextSubscribed);
      } else {
        await api.ncmPlaylistSubscribe(detail.id, nextSubscribed);
      }
      setDetail((current) =>
        current && current.id === detail.id
          ? isAm
            ? { ...current, favorited: nextFavorited }
            : { ...current, subscribed: nextSubscribed }
          : current,
      );
      const nextActive = isAm ? nextFavorited : nextSubscribed;
      if (isAm) {
        await refreshAmPlaylists().catch(() => {});
      } else if (isQq) {
        await refreshQqPlaylists().catch(() => {});
      } else {
        notifyPlaylistInfoUpdated({
          id: detail.id,
          subscribed: nextSubscribed,
        });
        await refreshPlaylists().catch(() => {});
      }
      showToast(
        nextActive
          ? i18nT("playlist.subscribedToast", { name: detail.name })
          : i18nT("playlist.unsubscribedToast", { name: detail.name }),
      );
    } catch (err) {
      showToast(i18nT("playlist.subscribeFailed", { error: String(err) }));
    } finally {
      setSubscribing(false);
    }
  }, [
    detail,
    isAm,
    isQq,
    amUser,
    qqUser,
    user,
    resolvedAmMid,
    setLoginOpen,
    showToast,
    refreshPlaylists,
    refreshQqPlaylists,
    refreshAmPlaylists,
    notifyPlaylistInfoUpdated,
  ]);

  if (loading) {
    return <PlaylistSkeleton fullBleed={playlistHeroStyle === "full"} />;
  }

  if (error || !detail) {
    return (
      <div className="py-20 text-center text-[14px] text-[var(--text-secondary)]">
        {error || t("playlist.loadFailed")}
      </div>
    );
  }

  const isFullBleedHero = playlistHeroStyle === "full";
  const cover = resizeCover(detail.coverImgUrl, isFullBleedHero ? 1080 : 500);
  const ambientThumb = resizeCover(detail.coverImgUrl, 64);

  const heroActions = (
    <div className="flex items-center gap-3 pt-2.5">
      <button
        type="button"
        disabled={detail.tracks.length === 0}
        onClick={() =>
          playTrackList(detail.tracks, 0, false, detail.id, null, playlistOrigin)
        }
        className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-[var(--accent-ink)] disabled:opacity-40 cursor-pointer"
        style={{
          background:
            "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
          boxShadow:
            "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px var(--accent-glow)",
        }}
      >
        <AmPlayIcon className="w-4 h-4" />
        <span>{t("common.play")}</span>
      </button>
      <button
        type="button"
        disabled={detail.tracks.length === 0}
        onClick={() => playShuffled(detail.tracks, detail.id, null, playlistOrigin)}
        className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
        style={{
          ...SOLID_CAPSULE_GLOSS,
          color: "var(--accent)",
        }}
      >
        <Shuffle className="w-4 h-4" />
        <span>{t("common.shuffle")}</span>
      </button>
      {canToggleFavorite && (
        <button
          type="button"
          disabled={subscribing}
          onClick={() => void handleToggleSubscribe()}
          className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-50 cursor-pointer"
          style={{
            ...SOLID_CAPSULE_GLOSS,
            color: "var(--accent)",
          }}
        >
          <Heart
            className="w-4 h-4"
            fill={favoriteActive ? "currentColor" : "none"}
          />
          <span>
            {favoriteActive
              ? t("playlist.subscribed")
              : t("playlist.subscribe")}
          </span>
        </button>
      )}
      {canEditInfo && (
        <button
          type="button"
          onClick={() =>
            setPlaylistEditTarget({
              id: detail.id,
              source: isAm ? "am" : isQq ? "qq" : "ncm",
              mid: isAm ? detail.mid ?? resolvedAmMid : undefined,
              name: detail.name,
              description: detail.description,
              coverImgUrl: detail.coverImgUrl,
            })
          }
          aria-label={t("playlist.edit")}
          data-tooltip={t("playlist.edit")}
          className="am-pressable inline-flex items-center justify-center w-[40px] h-[40px] rounded-full hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
          style={{
            ...SOLID_CAPSULE_GLOSS,
            color: "var(--text-primary)",
          }}
        >
          <MoreVertical className="w-[18px] h-[18px]" />
        </button>
      )}
    </div>
  );

  return (
    <div className="pb-0">
      {isFullBleedHero ? (
        <div
          ref={heroRef}
          className={`relative overflow-hidden -mt-[58px] am-hero-expand${
            expanded ? " cursor-pointer" : ""
          }`}
          onClick={
            expanded ? () => setHeroShowName((value) => !value) : undefined
          }
          style={{
            height: "570px",
            marginLeft: sidebarCollapsed ? 0 : -12,
            transition:
              "height var(--dur-slower) var(--ease-emphasized), margin-left var(--dur-slower) var(--ease-standard)",
          }}
        >
          <div
            aria-hidden="true"
            className="absolute inset-0"
            style={{
              maskImage: sidebarCollapsed
                ? HERO_LEFT_FADE_NONE
                : HERO_LEFT_FADE_MASK,
              WebkitMaskImage: sidebarCollapsed
                ? HERO_LEFT_FADE_NONE
                : HERO_LEFT_FADE_MASK,
              transition: HERO_LEFT_FADE_TRANSITION,
              transform: "translateZ(0)",
            }}
          >
            <div
              className="am-hero-cover-layer"
              style={{
                maskImage: HERO_BOTTOM_FADE_MASK,
                WebkitMaskImage: HERO_BOTTOM_FADE_MASK,
              }}
            >
              <img
                src={cover}
                alt=""
                data-hero-cover="true"
                draggable={false}
                className="am-hero-cover"
              />
            </div>
          </div>

          <div
            className="pointer-events-none absolute inset-y-0 right-0"
            style={{
              left: sidebarCollapsed ? 0 : 12,
              transition: "left var(--dur-slower) var(--ease-standard)",
            }}
          >
            <HeroCenterTitle
              text={detail.name}
              active={expanded}
              showLiveLyric
              showName={heroShowName}
            />
          </div>

          <div
            ref={stickyRef}
            className="am-hero-sticky absolute inset-x-0 bottom-0 z-10 px-8 pb-6"
            style={{ bottom: "0px" }}
          >
            <div
              className={
                sidebarCollapsed
                  ? "min-w-0 transition-[padding-left]"
                  : "min-w-0 pl-[12px] transition-[padding-left]"
              }
              style={{
                transitionDuration: "var(--dur-slower)",
                transitionTimingFunction: "var(--ease-standard)",
              }}
            >
              <h1
                className="text-[32px] font-bold tracking-[-0.03em] leading-tight line-clamp-2 select-text cursor-text text-white"
                style={{ textShadow: "0 1px 3px rgba(0,0,0,0.6)" }}
              >
                {detail.name}
              </h1>

              <div className="am-hero-details mt-2.5 mb-2.5">
                <div className="min-h-0 overflow-hidden space-y-2.5">
                  <div
                    className="flex flex-wrap items-center gap-4 text-[13.5px] text-white/80"
                    style={{ textShadow: "0 1px 12px rgba(0,0,0,0.55)" }}
                  >
                    <span className="inline-flex items-center gap-2">
                      {detail.creatorAvatar && (
                        <img
                          src={resizeCover(detail.creatorAvatar, 64)}
                          alt=""
                          className="w-5 h-5 rounded-full object-cover ring-1 ring-white/30"
                        />
                      )}
                      <span className="font-semibold select-text cursor-text text-white">
                        {detail.creatorName}
                      </span>
                    </span>
                    <span className="tabular-nums">
                      {t("common.songsCount", { count: detail.trackCount })}
                    </span>
                    {detail.playCount > 0 && (
                      <span className="tabular-nums">
                        {t("common.playCount", {
                          count: formatPlayCount(detail.playCount),
                        })}
                      </span>
                    )}
                  </div>

                  {detail.description && (
                    <p className="text-[13.5px] leading-relaxed line-clamp-2 max-w-[680px] select-text cursor-text text-white/75">
                      {detail.description}
                    </p>
                  )}
                </div>
              </div>

              <div className="am-hero-details">
                {/* Extra padding keeps the Play button's glow (all sides) from
                    being clipped by the collapse wrapper; negative margins keep layout. */}
                <div className="min-h-0 overflow-hidden px-6 pb-5 -mx-6 -mb-5">
                  {heroActions}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="relative px-8 pt-3 pb-8">
          <div className="relative z-10 max-w-[1360px] mx-auto flex flex-col sm:flex-row sm:items-end gap-8">
            <div className="relative w-[228px] h-[228px] shrink-0">
              {ambientThumb && (
                <img
                  src={ambientThumb}
                  alt=""
                  aria-hidden="true"
                  className="absolute inset-0 w-full h-full object-cover rounded-[20px] translate-y-4 scale-[0.92] blur-xl opacity-48 pointer-events-none"
                />
              )}
              <div className="am-cover-hairline relative z-10 w-full h-full rounded-[18px] overflow-hidden bg-[var(--bg-card)] shadow-[0_14px_34px_-12px_rgba(0,0,0,0.42)]">
                <img
                  src={cover}
                  alt={detail.name}
                  className="w-full h-full object-cover"
                />
              </div>
            </div>

            <div className="min-w-0 flex-1 space-y-2.5 pb-1">
              <h1 className="text-[32px] font-bold tracking-[-0.03em] leading-tight line-clamp-2 select-text cursor-text">
                {detail.name}
              </h1>

              <div
                className="flex flex-wrap items-center gap-4 text-[13.5px]"
                style={{ color: "var(--text-secondary)" }}
              >
                <span className="inline-flex items-center gap-2">
                  {detail.creatorAvatar && (
                    <img
                      src={resizeCover(detail.creatorAvatar, 64)}
                      alt=""
                      className="w-5 h-5 rounded-full object-cover ring-1 ring-black/10"
                    />
                  )}
                  <span
                    className="font-semibold select-text cursor-text"
                    style={{ color: "var(--accent)" }}
                  >
                    {detail.creatorName}
                  </span>
                </span>
                <span className="tabular-nums">
                  {t("common.songsCount", { count: detail.trackCount })}
                </span>
                {detail.playCount > 0 && (
                  <span className="tabular-nums">
                    {t("common.playCount", {
                      count: formatPlayCount(detail.playCount),
                    })}
                  </span>
                )}
              </div>

              {detail.description && (
                <p
                  className="text-[13.5px] leading-relaxed line-clamp-2 max-w-[680px] select-text cursor-text"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {detail.description}
                </p>
              )}

              {heroActions}
            </div>
          </div>
        </div>
      )}

      <div className="px-6 max-w-[1360px] mx-auto">
        {detail.tracks.length > 0 && (
          <div className="flex items-center justify-between gap-4 px-3.5 pb-3">
            <ListSearchBox
              value={query}
              onChange={setQuery}
              placeholder={t("playlist.searchPlaceholder")}
              ariaLabel={t("playlist.searchAria")}
            />
            <span
              className="text-[12px] tabular-nums"
              style={{
                color: hasQuery
                  ? "var(--text-secondary)"
                  : "var(--text-tertiary)",
              }}
            >
              {hasQuery
                ? t("common.resultsCount", { count: filteredTracks.length })
                : savingAction === "reorder"
                  ? t("playlist.savingOrder")
                  : savingAction === "remove"
                    ? t("playlist.removingTrack")
                    : canReorderPlaylist
                      ? null
                      : t("playlist.orderedByPlaylist")}
            </span>
          </div>
        )}
        {hasQuery && filteredTracks.length === 0 ? (
          <div
            className="py-16 text-center text-[14px]"
            style={{ color: "var(--text-secondary)" }}
          >
            {t("playlist.noMatches", { query: query.trim() })}
          </div>
        ) : (
          <TrackList
            tracks={filteredTracks}
            sourcePlaylistId={detail.id}
            trackOrigin={playlistOrigin}
            locateRequest={matchingLocate}
            reorderable={
              canReorderPlaylist && !hasQuery && !playlistSaving && !loading
            }
            onReorder={handleReorder}
            onRemoveFromPlaylist={
              canRemoveFromPlaylist && !playlistSaving
                ? handleRemoveTrack
                : undefined
            }
          />
        )}
      </div>

    </div>
  );
}
