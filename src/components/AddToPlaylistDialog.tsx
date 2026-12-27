import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ListMusic, Loader2 } from "lucide-react";
import { useDialogTransition } from "../hooks/useDialogTransition";
import { useI18n } from "../i18n";
import { resizeCover } from "../lib/format";
import {
  getPlaylistMembership,
  getPlaylistMembershipRevision,
  noteTrackAddedToPlaylist,
  refreshPlaylistMembership,
  revalidatePlaylistMembership,
  subscribePlaylistMembership,
} from "../lib/playlistMembership";
import { sortPlaylists } from "../lib/playlistOrder";
import { api, isTauriRuntime } from "../lib/tauri";
import { PLAYED_ROW_MUTED_CLASS } from "../lib/trackRowStyle";
import { useScrollEdges } from "../lib/useScrollEdges";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";
import { NativeAutoHideScrollbar } from "./AutoHideScrollbar";
import { GlassCloseButton } from "./GlassCloseButton";
import { LiquidGlass } from "./LiquidGlass";

export function AddToPlaylistDialog() {
  const isOpen = useUiStore((s) =>
    Boolean(s.addToPlaylistTrack || s.addToPlaylistBatch),
  );
  if (!isOpen) return null;
  return <AddToPlaylistDialogContent />;
}

function AddToPlaylistDialogContent() {
  const { t } = useI18n();
  const track = useUiStore((s) => s.addToPlaylistTrack);
  const batch = useUiStore((s) => s.addToPlaylistBatch);
  const setTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const setBatch = useUiStore((s) => s.setAddToPlaylistBatch);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const showToast = useUiStore((s) => s.showToast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const playlistSortMode = useUiStore((s) => s.settings.playlistSortMode);

  const user = useAuthStore((s) => s.user);
  const playlists = useAuthStore((s) => s.playlists);
  const likedIds = useAuthStore((s) => s.likedIds);
  const patchPlaylist = useAuthStore((s) => s.patchPlaylist);
  const markLiked = useAuthStore((s) => s.markLiked);

  // 每个歌单独立记录「添加并等待服务端确认」的中间态，允许连续点选多个歌单。
  const [pendingIds, setPendingIds] = useState<Set<number>>(() => new Set());
  const [batchDoneIds, setBatchDoneIds] = useState<Set<number>>(() => new Set());
  const listRef = useRef<HTMLDivElement | null>(null);
  const isOpen = Boolean(track || batch);
  const { dialogProps, requestClose } = useDialogTransition(isOpen, () => {
    setTrack(null);
    setBatch(null);
    setBatchDoneIds(new Set());
  });

  // 与导航栏同一套顺序：「我喜欢的音乐」置顶，其余自建歌单遵循歌单排序设置。
  const ownedPlaylists = user
    ? sortPlaylists(
        playlists.filter(
          (p) => !p.subscribed && p.creatorId === user.userId,
        ),
        playlistSortMode,
      )
    : [];
  const ownedPlaylistKey = ownedPlaylists.map((p) => p.id).join(",");
  const trackId = track?.id ?? null;
  const batchKey = batch ? `${batch.title}:${batch.tracks.length}` : "";
  const userId = user?.userId ?? null;

  // 歌单成员状态来自后台预热的缓存（见 lib/playlistMembership.ts）：通常直接命中
  // 缓存瞬时显示；未命中/过期时后台刷新，完成后通过订阅自动更新界面。
  useSyncExternalStore(
    subscribePlaylistMembership,
    getPlaylistMembershipRevision,
    getPlaylistMembershipRevision,
  );

  useEffect(() => {
    setBatchDoneIds(new Set());
    if ((!trackId && !batchKey) || userId === null || !isTauriRuntime()) return;
    if (listRef.current) listRef.current.scrollTop = 0;
    for (const pl of ownedPlaylists) {
      if (pl.specialType === 5 || pl.trackCount === 0) continue;
      void refreshPlaylistMembership(pl.id);
    }
  }, [trackId, batchKey, userId, ownedPlaylistKey]);

  const listEdges = useScrollEdges(
    listRef,
    `${trackId ?? 0}-${batchKey}-${userId ?? 0}-${ownedPlaylistKey}`,
  );

  const markPending = (playlistId: number, pending: boolean) => {
    setPendingIds((prev) => {
      const next = new Set(prev);
      if (pending) next.add(playlistId);
      else next.delete(playlistId);
      return next;
    });
  };

  const verifyTrackInPlaylist = async (playlistId: number, songId: number) => {
    // 添加接口返回后服务端歌单偶尔有延迟，重拉几次直到确认歌曲已在歌单内。
    const attempts = 6;
    for (let i = 0; i < attempts; i += 1) {
      if (i > 0) {
        await new Promise((resolve) => window.setTimeout(resolve, 500));
      }
      await revalidatePlaylistMembership(playlistId);
      if (getPlaylistMembership(playlistId)?.has(songId)) return true;
    }
    return false;
  };

  const handleSelect = async (playlistId: number) => {
    const pl = ownedPlaylists.find((p) => p.id === playlistId);
    if (batch) {
      if (batchDoneIds.has(playlistId) || pendingIds.has(playlistId)) return;
      const songIds = batch.tracks.map((item) => item.id);
      if (songIds.length === 0) return;
      markPending(playlistId, true);
      try {
        if (pl?.specialType === 5) {
          for (const id of songIds) {
            await markLiked(id);
          }
        } else {
          await api.ncmPlaylistAddTracks(playlistId, songIds);
          for (const id of songIds) {
            noteTrackAddedToPlaylist(playlistId, id);
          }
          void revalidatePlaylistMembership(playlistId);
        }
        patchPlaylist(playlistId, {
          updateTime: Date.now(),
          ...(pl ? { trackCount: pl.trackCount + songIds.length } : {}),
        });
        setBatchDoneIds((prev) => new Set(prev).add(playlistId));
        showToast(
          t("albumWall.addBatchSuccess", {
            name: batch.title,
            playlist: pl?.name ?? "",
          }),
        );
      } catch (err) {
        showToast(t("addPl.failedToast", { error: String(err) }));
      } finally {
        markPending(playlistId, false);
      }
      return;
    }

    if (!track) return;
    const alreadyAdded =
      pl?.specialType === 5
        ? likedIds.has(track.id)
        : Boolean(getPlaylistMembership(playlistId)?.has(track.id));
    if (alreadyAdded || pendingIds.has(playlistId)) return;
    markPending(playlistId, true);
    try {
      if (pl?.specialType === 5) {
        // 红心歌单即「我喜欢的音乐」：点喜欢接口会同时把歌曲加入该歌单，
        // 并点亮红心，避免歌单里有歌却未红心。接口成功即视为已添加。
        await markLiked(track.id);
      } else {
        await api.ncmPlaylistAddTrack(playlistId, track.id);
        // 不提前写入本地缓存，等重新拉取确认歌单里确实有这首歌后再点亮。
        const verified = await verifyTrackInPlaylist(playlistId, track.id);
        if (!verified) {
          noteTrackAddedToPlaylist(playlistId, track.id);
        }
      }
      // 本地同步更新导航栏里的歌单曲目数，无需重启或重新拉取。
      patchPlaylist(playlistId, {
        updateTime: Date.now(),
        ...(pl ? { trackCount: pl.trackCount + 1 } : {}),
      });
    } catch (err) {
      showToast(t("addPl.failedToast", { error: String(err) }));
    } finally {
      markPending(playlistId, false);
    }
  };

  return (
    <dialog
      aria-labelledby="add-pl-title"
      {...dialogProps}
      className={`${dialogProps.className} am-dialog-glass`}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className="w-full"
      >
        <div className="p-6">
          <div className="flex items-start justify-between gap-4 mb-4">
            <div className="min-w-0 flex-1">
              <h1 id="add-pl-title" className="text-[17px] font-bold">
                {t("addPl.title")}
              </h1>
              {(track || batch) && (
                <p
                  className="text-[12.5px] truncate mt-0.5"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {track ? track.name : batch?.title}
                </p>
              )}
            </div>
            <GlassCloseButton
              onClick={requestClose}
              ariaLabel={t("common.close")}
            />
          </div>

          {!user ? (
            <div className="py-8 text-center space-y-3">
              <p
                className="text-[13.5px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("addPl.signInPrompt")}
              </p>
              <button
                type="button"
                onClick={() => {
                  requestClose();
                  setLoginOpen(true);
                }}
                className="am-pressable px-5 py-2 rounded-full text-[13px] font-semibold text-[var(--accent-ink)] cursor-pointer"
                style={{ backgroundColor: "var(--accent)" }}
              >
                {t("common.goToSignIn")}
              </button>
            </div>
          ) : (
            <div className="relative">
              <div
                ref={listRef}
                data-at-top={listEdges.atTop ? "true" : "false"}
                data-at-bottom={listEdges.atBottom ? "true" : "false"}
                className="am-queue-mask max-h-[320px] overflow-y-auto am-hide-native-scrollbar space-y-1"
              >
              {ownedPlaylists.map((pl) => {
                const pending = pendingIds.has(pl.id);
                const alreadyAdded = batch
                  ? batchDoneIds.has(pl.id)
                  : track
                    ? pl.specialType === 5
                      ? likedIds.has(track.id)
                      : Boolean(getPlaylistMembership(pl.id)?.has(track.id))
                    : false;
                return (
                  <button
                    key={pl.id}
                    type="button"
                    disabled={alreadyAdded || pending}
                    onClick={() => void handleSelect(pl.id)}
                    className={
                      pending
                        ? `w-full flex items-center gap-3 p-2 rounded-[14px] text-left select-none cursor-default ${PLAYED_ROW_MUTED_CLASS}`
                        : alreadyAdded
                          ? `w-full flex items-center gap-3 p-2 rounded-[14px] text-left select-none cursor-default ${PLAYED_ROW_MUTED_CLASS}`
                          : "am-pressable w-full flex items-center gap-3 p-2 rounded-[14px] hover:bg-[var(--bg-hover)] transition-colors duration-150 text-left disabled:opacity-50 cursor-pointer"
                    }
                  >
                    {pl.coverImgUrl ? (
                      <span className="am-cover-hairline block w-10 h-10 rounded-[7px] overflow-hidden shrink-0 bg-[var(--bg-card)]">
                        <img
                          src={resizeCover(pl.coverImgUrl, 96)}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                      </span>
                    ) : (
                      <div className="w-10 h-10 rounded-[7px] bg-[var(--bg-card)] flex items-center justify-center shrink-0">
                        <ListMusic className="w-4 h-4" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-[14px] font-medium truncate">
                        {pl.name}
                      </div>
                      <div
                        className="text-[12px] tabular-nums"
                        style={{ color: "var(--text-tertiary)" }}
                      >
                        {t("common.songsCount", { count: pl.trackCount })}
                      </div>
                    </div>
                    {pending ? (
                      <Loader2
                        aria-label={t("addPl.adding")}
                        className="w-4 h-4 shrink-0 animate-spin"
                        style={{ color: "var(--text-tertiary)" }}
                      />
                    ) : (
                      alreadyAdded && (
                        <span
                          className="shrink-0 text-[12px] font-medium"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          {t("addPl.added")}
                        </span>
                      )
                    )}
                  </button>
                );
              })}
              </div>
              <NativeAutoHideScrollbar
                scrollRef={listRef}
                className="right-0 top-0 bottom-0 z-10"
              />
            </div>
          )}
        </div>
      </LiquidGlass>
    </dialog>
  );
}
