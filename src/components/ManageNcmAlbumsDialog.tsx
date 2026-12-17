import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Disc3, FolderOpen, Loader2, RefreshCw, Search, X } from "lucide-react";
import { useCollectedAlbumOrigins } from "../hooks/useCollectedAlbumOrigins";
import { useDialogTransition } from "../hooks/useDialogTransition";
import { useI18n } from "../i18n";
import { ncmAlbumWallKey } from "../lib/albumWall";
import { resizeCover } from "../lib/format";
import { useScrollEdges } from "../lib/useScrollEdges";
import { useAlbumWallStore } from "../store/useAlbumWallStore";
import { useAuthStore } from "../store/useAuthStore";
import { useLocalStore } from "../store/useLocalStore";
import { useUiStore } from "../store/useUiStore";
import type { NcmSubAlbum } from "../types/music";
import { NativeAutoHideScrollbar } from "./AutoHideScrollbar";
import { CapsuleSwitch } from "./CapsuleSwitch";
import { GlassCloseButton } from "./GlassCloseButton";
import { LiquidGlass } from "./LiquidGlass";

const MANAGE_ROW_HEIGHT = 56;
const MANAGE_ROW_GAP = 4;
const MANAGE_ROW_STRIDE = MANAGE_ROW_HEIGHT + MANAGE_ROW_GAP;
const MANAGE_LIST_VIEWPORT_HEIGHT = 340;
const MANAGE_ROW_OVERSCAN = 6;

/**
 * 「管理专辑墙」玻璃弹窗：
 * - 顶部控制「展示专辑名称」开关与当前来源的自动显示开关；
 * - 支持切换「网易云 / 本地」两个来源，按需搜索、全选、全不选及逐张勾选要展示的专辑；
 * - 所有隐藏与挑选仅改 Encore 本地数据，绝不回写网易云或本地音频文件。
 */
export function ManageNcmAlbumsDialog() {
  const open = useAlbumWallStore((s) => s.manageDialogOpen);
  if (!open) return null;
  return <ManageNcmAlbumsDialogContent />;
}

function ManageNcmAlbumsDialogContent() {
  const { t } = useI18n();
  const open = useAlbumWallStore((s) => s.manageDialogOpen);
  const tab = useAlbumWallStore((s) => s.manageDialogTab);
  const setOpen = useAlbumWallStore((s) => s.setManageDialogOpen);
  const setTab = useAlbumWallStore((s) => s.setManageDialogTab);
  const wall = useAlbumWallStore((s) => s.wall);
  const syncing = useAlbumWallStore((s) => s.syncing);
  const syncNcm = useAlbumWallStore((s) => s.syncNcm);
  const setCoverOnly = useAlbumWallStore((s) => s.setCoverOnly);
  const setShowLocalAlbums = useAlbumWallStore((s) => s.setShowLocalAlbums);
  const setOnlyCollectedAlbums = useAlbumWallStore((s) => s.setOnlyCollectedAlbums);
  const setReadPlaylistTracks = useAlbumWallStore(
    (s) => s.setReadPlaylistTracks,
  );
  const setAlbumHidden = useAlbumWallStore((s) => s.setAlbumHidden);
  const setHiddenKeysBatch = useAlbumWallStore((s) => s.setHiddenKeysBatch);
  const toggleLocalAlbumSilent = useAlbumWallStore((s) => s.toggleLocalAlbumSilent);
  const setPickedLocalKeysBatch = useAlbumWallStore((s) => s.setPickedLocalKeysBatch);

  const user = useAuthStore((s) => s.user);
  const refreshPlaylists = useAuthStore((s) => s.refreshPlaylists);
  const localSnapshot = useLocalStore((s) => s.snapshot);
  const localScanning = useLocalStore((s) => s.scanning);
  const refreshLocal = useLocalStore((s) => s.refresh);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const setRoute = useUiStore((s) => s.setRoute);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement | null>(null);
  const {
    albums: originAlbums,
    loading: originsLoading,
    refresh: refreshOrigins,
  } = useCollectedAlbumOrigins(
    open &&
      tab === "ncm" &&
      !wall.onlyCollectedAlbums &&
      wall.readPlaylistTracks,
  );

  const { dialogProps, requestClose } = useDialogTransition(open, () => {
    setOpen(false);
    setQuery("");
  });

  // Fetch NetEase subscribed & purchased albums on demand when opening the NetEase tab.
  // 同时轻量刷新歌单列表与收藏变动（命中缓存时不会重新拉取全曲专辑）。
  useEffect(() => {
    if (!open || tab !== "ncm" || !user) return;
    if (!wall.onlyCollectedAlbums && wall.readPlaylistTracks) {
      void refreshPlaylists().catch(() => {});
    }
    const elapsed = Date.now() - wall.ncmSyncedAt;
    if (
      wall.ncmSyncedUserId !== user.userId ||
      wall.ncmSyncedAlbums.length === 0 ||
      elapsed > 60_000
    ) {
      void syncNcm(user.userId, false);
    }
  }, [
    open,
    tab,
    user?.userId,
    wall.onlyCollectedAlbums,
    wall.readPlaylistTracks,
  ]);

  // 全曲模式（关闭「仅显示收藏专辑」）的歌单专辑出处列表由 useCollectedAlbumOrigins
  // 提供：按用户与歌单签名缓存，只有歌单变化或手动刷新时才重新请求。

  const hiddenSet = useMemo(() => new Set(wall.hiddenKeys), [wall.hiddenKeys]);
  const pickedLocalSet = useMemo(
    () => new Set(wall.pickedLocalKeys),
    [wall.pickedLocalKeys],
  );
  const customTitles = wall.customTitles ?? {};

  const syncedAlbums = wall.ncmSyncedAlbums;
  const localAlbums = localSnapshot?.albums ?? [];

  // 收藏/已购专辑始终是基础集合；开启「读取歌单内歌曲」后再并入歌单出处，
  // 并优先使用已同步收藏的元数据补齐封面、曲目数与已购标记。
  const sourceNcmAlbums = useMemo<NcmSubAlbum[]>(() => {
    if (wall.onlyCollectedAlbums) return syncedAlbums;
    const merged = new Map<number, NcmSubAlbum>();
    for (const album of syncedAlbums) merged.set(album.id, album);
    if (!wall.readPlaylistTracks) return Array.from(merged.values());
    for (const origin of originAlbums) {
      const synced = merged.get(origin.id);
      if (!synced) {
        merged.set(origin.id, {
          id: origin.id,
          name: origin.name,
          picUrl: origin.picUrl,
          artists: origin.artists,
          size: 0,
          subTime: 0,
          aliases: [],
          publishTime: null,
          albumType: null,
          isPurchased: false,
          isSubscribed: false,
        });
      } else {
        merged.set(origin.id, {
          ...synced,
          name: synced.name || origin.name,
          picUrl: synced.picUrl || origin.picUrl,
          artists: synced.artists.length > 0 ? synced.artists : origin.artists,
        });
      }
    }
    return Array.from(merged.values());
  }, [
    wall.onlyCollectedAlbums,
    wall.readPlaylistTracks,
    originAlbums,
    syncedAlbums,
  ]);

  const filteredNcm = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sourceNcmAlbums;
    return sourceNcmAlbums.filter((al) => {
      const custom = customTitles[ncmAlbumWallKey(al.id)]?.toLowerCase();
      if (custom && custom.includes(q)) return true;
      if (al.name.toLowerCase().includes(q)) return true;
      if (al.artists.some((a) => a.name.toLowerCase().includes(q))) return true;
      if (al.aliases.some((a) => a.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [query, sourceNcmAlbums, customTitles]);

  const filteredLocal = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return localAlbums;
    return localAlbums.filter((al) => {
      const custom = customTitles[al.key]?.toLowerCase();
      if (custom && custom.includes(q)) return true;
      if (al.name.toLowerCase().includes(q)) return true;
      if (al.albumArtist.toLowerCase().includes(q)) return true;
      if (al.artists.some((a) => a.name.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [query, localAlbums, customTitles]);

  const ncmShownCount = useMemo(() => {
    let count = 0;
    for (const al of sourceNcmAlbums) {
      if (!hiddenSet.has(ncmAlbumWallKey(al.id))) count += 1;
    }
    return count;
  }, [sourceNcmAlbums, hiddenSet]);

  const localShownCount = useMemo(() => {
    let count = 0;
    for (const al of localAlbums) {
      if (hiddenSet.has(al.key)) continue;
      if (wall.showLocalAlbums || pickedLocalSet.has(al.key)) {
        count += 1;
      }
    }
    return count;
  }, [wall.showLocalAlbums, localAlbums, hiddenSet, pickedLocalSet]);

  const activeFilteredLen = tab === "ncm" ? filteredNcm.length : filteredLocal.length;
  const [ncmWindow, setNcmWindow] = useState<{ start: number; end: number }>({
    start: 0,
    end: 20,
  });

  useEffect(() => {
    if (tab !== "ncm") return;
    const el = listRef.current;
    const total = filteredNcm.length;
    if (!el || total === 0) {
      setNcmWindow((prev) =>
        prev.start === 0 && prev.end === 0 ? prev : { start: 0, end: 0 },
      );
      return;
    }

    let rafId: number | null = null;
    const updateWindow = () => {
      rafId = null;
      const scrollTop = el.scrollTop;
      const viewH = el.clientHeight || MANAGE_LIST_VIEWPORT_HEIGHT;
      const start = Math.max(
        0,
        Math.floor(scrollTop / MANAGE_ROW_STRIDE) - MANAGE_ROW_OVERSCAN,
      );
      const end = Math.min(
        total,
        Math.ceil((scrollTop + viewH) / MANAGE_ROW_STRIDE) + MANAGE_ROW_OVERSCAN,
      );
      setNcmWindow((prev) =>
        prev.start === start && prev.end === end ? prev : { start, end },
      );
    };
    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updateWindow);
    };

    updateWindow();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      el.removeEventListener("scroll", onScroll);
    };
  }, [tab, filteredNcm.length, query, wall.onlyCollectedAlbums, wall.readPlaylistTracks]);

  const ncmTotalHeight = Math.max(
    0,
    filteredNcm.length * MANAGE_ROW_STRIDE - MANAGE_ROW_GAP,
  );
  const visibleNcmStart = Math.min(ncmWindow.start, filteredNcm.length);
  const visibleNcmEnd = Math.min(
    Math.max(ncmWindow.end, visibleNcmStart + 1),
    filteredNcm.length,
  );
  const visibleNcmSlice = filteredNcm.slice(visibleNcmStart, visibleNcmEnd);

  const listEdges = useScrollEdges(
    listRef,
    `${open ? 1 : 0}-${tab}-${activeFilteredLen}-${wall.onlyCollectedAlbums ? 1 : 0}-${wall.showLocalAlbums ? 1 : 0}-${wall.readPlaylistTracks ? 1 : 0}`,
  );

  const handleSelectAllFiltered = () => {
    if (tab === "ncm") {
      // 只控制显示/隐藏：全曲模式下歌单专辑的显示不改变「收藏」状态
      if (filteredNcm.length > 0) {
        setHiddenKeysBatch(
          filteredNcm.map((al) => ncmAlbumWallKey(al.id)),
          false,
        );
      }
    } else {
      if (wall.showLocalAlbums) {
        setHiddenKeysBatch(
          filteredLocal.map((al) => al.key),
          false,
        );
      } else {
        setPickedLocalKeysBatch(
          filteredLocal.map((al) => al.key),
          true,
        );
      }
    }
  };

  const handleHideAllFiltered = () => {
    if (tab === "ncm") {
      if (filteredNcm.length > 0) {
        setHiddenKeysBatch(
          filteredNcm.map((al) => ncmAlbumWallKey(al.id)),
          true,
        );
      }
    } else {
      if (wall.showLocalAlbums) {
        setHiddenKeysBatch(
          filteredLocal.map((al) => al.key),
          true,
        );
      } else {
        setPickedLocalKeysBatch(
          filteredLocal.map((al) => al.key),
          false,
        );
      }
    }
  };

  const handleSyncNcm = () => {
    if (!user) return;
    if (!wall.onlyCollectedAlbums && wall.readPlaylistTracks) {
      refreshOrigins();
      void refreshPlaylists().catch(() => {});
    }
    void syncNcm(user.userId, true);
  };

  // 关闭「仅显示收藏专辑」切到全部专辑模式时：只轻量刷新歌单摘要，
  // 曲目出处列表命中缓存就直接复用，不整表重载。
  const handleToggleOnlyCollected = (onlyCollected: boolean) => {
    setOnlyCollectedAlbums(onlyCollected);
    if (!onlyCollected && wall.readPlaylistTracks && user) {
      void refreshPlaylists().catch(() => {});
    }
  };

  const showAlbumNames = !wall.coverOnly;
  const activeTotal =
    tab === "ncm" ? sourceNcmAlbums.length : localAlbums.length;
  const activeShown = tab === "ncm" ? ncmShownCount : localShownCount;

  return (
    <dialog
      aria-labelledby="manage-wall-albums-title"
      {...dialogProps}
      className={`${dialogProps.className} am-dialog-glass`}
      style={{ maxWidth: "560px" }}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className="w-full"
      >
        <div className="p-6 flex flex-col max-h-[82vh]">
          {/* Header (zero border-bottom, paired with scroll mask below) */}
          <div className="flex items-start justify-between gap-4 mb-4">
            <div className="min-w-0 flex-1">
              <h1
                id="manage-wall-albums-title"
                className="text-[18px] font-bold tracking-[-0.02em]"
              >
                {t("albumWall.manageTitle")}
              </h1>
              {activeTotal > 0 && (
                <p
                  className="text-[12.5px] tabular-nums mt-0.5"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("albumWall.manageShownSummary", {
                    shown: activeShown,
                    total: activeTotal,
                  })}
                </p>
              )}
            </div>
            <GlassCloseButton
              onClick={requestClose}
              ariaLabel={t("common.close")}
            />
          </div>

          {/* Display & source auto-show settings card (var(--bg-input) per AGENTS.md §5) */}
          <div
            className="rounded-[14px] px-4 py-3 mb-3 space-y-2.5"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <div className="flex items-center justify-between gap-3">
              <span className="text-[13.5px] font-medium">
                {t("albumWall.showAlbumNames")}
              </span>
              <CapsuleSwitch
                checked={showAlbumNames}
                onChange={(show) => setCoverOnly(!show)}
                label={t("albumWall.showAlbumNames")}
              />
            </div>

            <div
              className="h-px"
              style={{ backgroundColor: "var(--border-subtle)" }}
            />

            {tab === "ncm" ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-[13.5px] font-medium">
                  {t("albumWall.manageOnlyCollected")}
                </span>
                <CapsuleSwitch
                  checked={wall.onlyCollectedAlbums}
                  onChange={handleToggleOnlyCollected}
                  label={t("albumWall.manageOnlyCollected")}
                />
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="text-[13.5px] font-medium">
                  {t("albumWall.manageShowLocalToggle")}
                </span>
                <CapsuleSwitch
                  checked={wall.showLocalAlbums}
                  onChange={setShowLocalAlbums}
                  label={t("albumWall.manageShowLocalToggle")}
                />
              </div>
            )}

            {tab === "ncm" && (
              <>
                <div
                  className="h-px"
                  style={{ backgroundColor: "var(--border-subtle)" }}
                />
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium">
                      {t("albumWall.manageReadPlaylistTracks")}
                    </div>
                    <div
                      className="text-[11px] mt-0.5 leading-relaxed"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("settings.readPlaylistTracksDesc")}
                    </div>
                  </div>
                  <CapsuleSwitch
                    checked={wall.readPlaylistTracks}
                    onChange={setReadPlaylistTracks}
                    label={t("albumWall.manageReadPlaylistTracks")}
                  />
                </div>
              </>
            )}
          </div>

          {/* Source tab switch (NetEase / Local) */}
          <div className="flex items-center justify-between gap-2 mb-3">
            <div
              role="tablist"
              aria-label={t("albumWall.manageTitle")}
              className="inline-flex items-center p-[3px] rounded-full"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {(
                [
                  {
                    id: "ncm" as const,
                    label: t("albumWall.sourceNcm"),
                    shown: ncmShownCount,
                  },
                  {
                    id: "local" as const,
                    label: t("albumWall.sourceLocal"),
                    shown: localShownCount,
                  },
                ]
              ).map((opt) => {
                const active = tab === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setTab(opt.id);
                      setQuery("");
                    }}
                    className="am-pressable px-3.5 h-[28px] rounded-full text-[12.5px] font-medium transition-colors duration-150 cursor-pointer flex items-center gap-1.5"
                    style={{
                      backgroundColor: active
                        ? "var(--bg-segment-active)"
                        : "transparent",
                      color: active
                        ? "var(--text-primary)"
                        : "var(--text-secondary)",
                      fontWeight: active ? 600 : 500,
                    }}
                  >
                    <span>{opt.label}</span>
                    {opt.shown > 0 && (
                      <span
                        className="text-[11px] tabular-nums"
                        style={{
                          color: active
                            ? "var(--text-secondary)"
                            : "var(--text-tertiary)",
                        }}
                      >
                        {opt.shown}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Action bar: search + batch actions + refresh */}
          {((tab === "ncm" && user) || (tab === "local" && localAlbums.length > 0)) && (
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <div
                className="relative flex-1 min-w-[180px] flex items-center h-[34px] rounded-[11px] px-2.5"
                style={{
                  backgroundColor: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <Search
                  className="w-3.5 h-3.5 shrink-0 mr-2"
                  style={{ color: "var(--text-tertiary)" }}
                />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={
                    tab === "ncm"
                      ? t("albumWall.manageSearchPlaceholder")
                      : t("albumWall.manageSearchLocalPlaceholder")
                  }
                  className="flex-1 min-w-0 bg-transparent text-[13px] outline-none placeholder:text-[var(--text-tertiary)]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={t("nav.clearSearch")}
                    data-tooltip={t("nav.clearSearch")}
                    className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {activeFilteredLen > 0 && (
                <>
                  <button
                    type="button"
                    onClick={handleSelectAllFiltered}
                    className="am-pressable h-[34px] px-3 rounded-[11px] text-[12.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {t("albumWall.manageSelectAll")}
                  </button>
                  <button
                    type="button"
                    onClick={handleHideAllFiltered}
                    className="am-pressable h-[34px] px-3 rounded-[11px] text-[12.5px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                    style={{
                      backgroundColor: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {t("albumWall.manageHideAll")}
                  </button>
                </>
              )}

              {tab === "ncm" && user && (
                <button
                  type="button"
                  disabled={syncing}
                  onClick={handleSyncNcm}
                  data-tooltip={t("albumWall.syncNow")}
                  aria-label={t("albumWall.syncNow")}
                  className="am-pressable h-[34px] w-[34px] rounded-[11px] flex items-center justify-center cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {syncing ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                </button>
              )}

              {tab === "local" && localSnapshot?.root && (
                <button
                  type="button"
                  disabled={localScanning}
                  onClick={() => void refreshLocal()}
                  data-tooltip={t("local.rescan")}
                  aria-label={t("local.rescan")}
                  className="am-pressable h-[34px] w-[34px] rounded-[11px] flex items-center justify-center cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-primary)",
                  }}
                >
                  {localScanning ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
            </div>
          )}

          {/* Scrollable checklist */}
          {tab === "ncm" ? (
            !user ? (
              <div className="py-10 text-center space-y-3">
                <p
                  className="text-[13.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("albumWall.manageNotSignedIn")}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    requestClose();
                    setLoginOpen(true);
                  }}
                  className="am-pressable px-5 py-2 rounded-full text-[13px] font-semibold text-white cursor-pointer"
                  style={{ backgroundColor: "var(--accent)" }}
                >
                  {t("common.goToSignIn")}
                </button>
              </div>
            ) : !wall.onlyCollectedAlbums &&
              wall.readPlaylistTracks &&
              originsLoading &&
              sourceNcmAlbums.length === 0 ? (
              <div className="py-10 flex items-center justify-center gap-2 text-[13.5px]">
                <Loader2
                  className="w-4 h-4 animate-spin"
                  style={{ color: "var(--text-tertiary)" }}
                />
                <span style={{ color: "var(--text-secondary)" }}>
                  {t("albumWall.manageCollectedLoading")}
                </span>
              </div>
            ) : sourceNcmAlbums.length === 0 ? (
              <div className="py-10 text-center space-y-3">
                <p
                  className="text-[13.5px]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {syncing ? t("albumWall.syncing") : t("albumWall.manageEmpty")}
                </p>
                {!syncing && (
                  <button
                    type="button"
                    onClick={handleSyncNcm}
                    className="am-pressable px-4 py-2 rounded-full text-[13px] font-medium cursor-pointer"
                    style={{
                      backgroundColor: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    {t("albumWall.syncNow")}
                  </button>
                )}
              </div>
            ) : (
              <div className="relative flex-1 min-h-0">
                <div
                  ref={listRef}
                  data-at-top={listEdges.atTop ? "true" : "false"}
                  data-at-bottom={listEdges.atBottom ? "true" : "false"}
                  className="am-queue-mask max-h-[340px] overflow-y-auto am-hide-native-scrollbar pr-1"
                >
                  <div
                    className="relative w-full"
                    style={{ height: `${ncmTotalHeight}px` }}
                  >
                    {visibleNcmSlice.map((al, offset) => {
                      const index = visibleNcmStart + offset;
                      const key = ncmAlbumWallKey(al.id);
                      const checked = !hiddenSet.has(key);
                      const displayTitle = customTitles[key]?.trim() || al.name;
                      const artistLabel =
                        al.artists.map((a) => a.name).join(" / ") ||
                        t("common.unknownArtist");
                      return (
                        <button
                          key={al.id}
                          type="button"
                          onClick={() => setAlbumHidden(key, checked)}
                          className="am-manage-album-row am-pressable absolute inset-x-0 flex items-center gap-3 px-2.5 h-[56px] rounded-[12px] hover:bg-[var(--bg-hover)] transition-colors duration-150 text-left cursor-pointer"
                          style={{ top: `${index * MANAGE_ROW_STRIDE}px` }}
                        >
                          <span
                            className="w-5 h-5 rounded-[6px] shrink-0 flex items-center justify-center transition-colors duration-150"
                            style={{
                              backgroundColor: checked
                                ? "var(--accent)"
                                : "var(--bg-input)",
                              border: checked
                                ? "1px solid transparent"
                                : "1px solid var(--border-subtle)",
                              color: "#ffffff",
                            }}
                          >
                            {checked && <Check className="w-3.5 h-3.5 stroke-[2.6]" />}
                          </span>
                          <span className="am-cover-hairline block w-10 h-10 rounded-[7px] overflow-hidden shrink-0 bg-[var(--bg-input)] flex items-center justify-center">
                            {al.picUrl ? (
                              <img
                                src={resizeCover(al.picUrl, 96)}
                                alt=""
                                loading="lazy"
                                decoding="async"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              <Disc3
                                className="w-4 h-4"
                                style={{ color: "var(--text-tertiary)" }}
                              />
                            )}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="text-[13.5px] font-medium truncate">
                                {displayTitle}
                              </span>
                              {al.isPurchased && (
                                <span
                                  className="shrink-0 text-[10.5px] font-semibold px-1.5 py-0.5 rounded-[5px]"
                                  style={{
                                    backgroundColor: "var(--bg-segment-active)",
                                    color: "var(--accent)",
                                  }}
                                >
                                  {t("albumWall.purchasedTag")}
                                </span>
                              )}
                            </div>
                            <div
                              className="text-[12px] truncate"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {artistLabel}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
                <NativeAutoHideScrollbar
                  scrollRef={listRef}
                  className="right-0 top-0 bottom-0 z-10"
                />
              </div>
            )
          ) : localAlbums.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <p
                className="text-[13.5px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("albumWall.manageLocalEmpty")}
              </p>
              <button
                type="button"
                onClick={() => {
                  requestClose();
                  setRoute({ kind: "local" });
                }}
                className="am-pressable inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[13px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>{t("albumWall.goToLocalMusic")}</span>
              </button>
            </div>
          ) : (
            <div className="relative flex-1 min-h-0">
              <div
                ref={listRef}
                data-at-top={listEdges.atTop ? "true" : "false"}
                data-at-bottom={listEdges.atBottom ? "true" : "false"}
                className="am-queue-mask max-h-[340px] overflow-y-auto am-hide-native-scrollbar space-y-1 pr-1"
              >
                {filteredLocal.map((al) => {
                  const checked = wall.showLocalAlbums
                    ? !hiddenSet.has(al.key)
                    : pickedLocalSet.has(al.key) && !hiddenSet.has(al.key);
                  const displayTitle = customTitles[al.key]?.trim() || al.name;
                  const artistLabel =
                    al.albumArtist ||
                    al.artists.map((a) => a.name).join(" / ") ||
                    t("common.unknownArtist");
                  return (
                    <button
                      key={al.key}
                      type="button"
                      onClick={() => {
                        if (wall.showLocalAlbums) {
                          setAlbumHidden(al.key, !hiddenSet.has(al.key));
                        } else {
                          toggleLocalAlbumSilent(al.key);
                        }
                      }}
                      className="am-manage-album-row am-pressable w-full flex items-center gap-3 px-2.5 py-2 rounded-[12px] hover:bg-[var(--bg-hover)] transition-colors duration-150 text-left cursor-pointer"
                    >
                      <span
                        className="w-5 h-5 rounded-[6px] shrink-0 flex items-center justify-center transition-colors duration-150"
                        style={{
                          backgroundColor: checked
                            ? "var(--accent)"
                            : "var(--bg-input)",
                          border: checked
                            ? "1px solid transparent"
                            : "1px solid var(--border-subtle)",
                          color: "#ffffff",
                        }}
                      >
                        {checked && <Check className="w-3.5 h-3.5 stroke-[2.6]" />}
                      </span>
                      <span className="am-cover-hairline block w-10 h-10 rounded-[7px] overflow-hidden shrink-0 bg-[var(--bg-input)] flex items-center justify-center">
                        {al.picUrl ? (
                          <img
                            src={resizeCover(al.picUrl, 96)}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Disc3
                            className="w-4 h-4"
                            style={{ color: "var(--text-tertiary)" }}
                          />
                        )}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[13.5px] font-medium truncate">
                            {displayTitle}
                          </span>
                          {al.fileFormat && (
                            <span
                              className="shrink-0 text-[10.5px] font-semibold px-1.5 py-0.5 rounded-[5px]"
                              style={{
                                backgroundColor: "var(--bg-segment-active)",
                                color: "var(--text-secondary)",
                              }}
                            >
                              {al.fileFormat}
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[12px] truncate"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {artistLabel}
                        </div>
                      </div>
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
