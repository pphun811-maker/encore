import { useMemo, useRef, useState } from "react";
import { Check, Disc3, Loader2, RefreshCw, Search, X } from "lucide-react";
import { useDialogTransition } from "../hooks/useDialogTransition";
import { useI18n } from "../i18n";
import { ncmAlbumWallKey } from "../lib/albumWall";
import { resizeCover } from "../lib/format";
import { useScrollEdges } from "../lib/useScrollEdges";
import { useAlbumWallStore } from "../store/useAlbumWallStore";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";
import { NativeAutoHideScrollbar } from "./AutoHideScrollbar";
import { GlassCloseButton } from "./GlassCloseButton";
import { LiquidGlass } from "./LiquidGlass";

/**
 * 「管理网易云专辑」玻璃弹窗：
 * - 控制是否在专辑墙显示网易云收藏与已购数字专辑；
 * - 支持搜索、全选、全不选及逐张勾选要显示的专辑（隐藏仅改 Encore 本地数据，绝不回写网易云）；
 * - 若有已隐藏的本地专辑，也可在此一键恢复。
 */
export function ManageNcmAlbumsDialog() {
  const { t } = useI18n();
  const open = useAlbumWallStore((s) => s.manageDialogOpen);
  const setOpen = useAlbumWallStore((s) => s.setManageDialogOpen);
  const wall = useAlbumWallStore((s) => s.wall);
  const syncing = useAlbumWallStore((s) => s.syncing);
  const syncNcm = useAlbumWallStore((s) => s.syncNcm);
  const setShowNcmSubscribed = useAlbumWallStore((s) => s.setShowNcmSubscribed);
  const setAlbumHidden = useAlbumWallStore((s) => s.setAlbumHidden);
  const setHiddenKeysBatch = useAlbumWallStore((s) => s.setHiddenKeysBatch);

  const user = useAuthStore((s) => s.user);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const [query, setQuery] = useState("");
  const listRef = useRef<HTMLDivElement | null>(null);

  const { dialogProps, requestClose } = useDialogTransition(open, () => {
    setOpen(false);
    setQuery("");
  });

  const hiddenSet = useMemo(() => new Set(wall.hiddenKeys), [wall.hiddenKeys]);

  const hiddenLocalKeys = useMemo(
    () => wall.hiddenKeys.filter((k) => k.startsWith("local:")),
    [wall.hiddenKeys],
  );

  const syncedAlbums = wall.ncmSyncedAlbums;
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return syncedAlbums;
    return syncedAlbums.filter((al) => {
      if (al.name.toLowerCase().includes(q)) return true;
      if (al.artists.some((a) => a.name.toLowerCase().includes(q))) return true;
      if (al.aliases.some((a) => a.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [query, syncedAlbums]);

  const shownCount = useMemo(() => {
    if (!wall.showNcmSubscribed) return 0;
    let count = 0;
    for (const al of syncedAlbums) {
      if (!hiddenSet.has(ncmAlbumWallKey(al.id))) count += 1;
    }
    return count;
  }, [wall.showNcmSubscribed, syncedAlbums, hiddenSet]);

  const listEdges = useScrollEdges(
    listRef,
    `${open ? 1 : 0}-${filtered.length}-${wall.showNcmSubscribed ? 1 : 0}`,
  );

  const handleSelectAllFiltered = () => {
    if (!wall.showNcmSubscribed) setShowNcmSubscribed(true);
    setHiddenKeysBatch(
      filtered.map((al) => ncmAlbumWallKey(al.id)),
      false,
    );
  };

  const handleHideAllFiltered = () => {
    setHiddenKeysBatch(
      filtered.map((al) => ncmAlbumWallKey(al.id)),
      true,
    );
  };

  return (
    <dialog
      aria-labelledby="manage-ncm-albums-title"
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
        <div className="p-6 flex flex-col max-h-[80vh]">
          {/* Header (zero border-bottom, paired with scroll mask below) */}
          <div className="flex items-start justify-between gap-4 mb-4">
            <div className="min-w-0 flex-1">
              <h1
                id="manage-ncm-albums-title"
                className="text-[18px] font-bold tracking-[-0.02em]"
              >
                {t("albumWall.manageTitle")}
              </h1>
              {syncedAlbums.length > 0 && (
                <p
                  className="text-[12.5px] tabular-nums mt-0.5"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {t("albumWall.manageShownSummary", {
                    shown: shownCount,
                    total: syncedAlbums.length,
                  })}
                </p>
              )}
            </div>
            <GlassCloseButton
              onClick={requestClose}
              ariaLabel={t("common.close")}
            />
          </div>

          {/* Master toggle card (uses var(--bg-input) per AGENTS.md §5) */}
          <div
            className="flex items-center justify-between gap-3 px-4 py-3 rounded-[14px] mb-3"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <span className="text-[13.5px] font-medium">
              {t("albumWall.manageShowToggle")}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={wall.showNcmSubscribed}
              aria-label={t("albumWall.manageShowToggle")}
              onClick={() => setShowNcmSubscribed(!wall.showNcmSubscribed)}
              className="relative inline-flex items-center p-0 w-[38px] h-[22px] rounded-full shrink-0 transition-colors duration-200 cursor-pointer"
              style={{
                backgroundColor: wall.showNcmSubscribed
                  ? "var(--accent)"
                  : "var(--lg-inset-bg-hover)",
                boxShadow: wall.showNcmSubscribed
                  ? "inset 0 1px 1px rgba(0,0,0,0.12)"
                  : "inset 0 0 0 1px var(--border-subtle)",
              }}
            >
              <span
                className="absolute top-[2px] left-[2px] w-[18px] h-[18px] rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.35)] transition-transform duration-[var(--dur-base)]"
                style={{
                  transform: wall.showNcmSubscribed
                    ? "translate3d(16px, 0, 0)"
                    : "translate3d(0, 0, 0)",
                  transitionTimingFunction: "var(--ease-emphasized)",
                }}
              />
            </button>
          </div>

          {/* Action bar: search + batch actions + force sync */}
          {user && (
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
                  placeholder={t("albumWall.manageSearchPlaceholder")}
                  className="flex-1 min-w-0 bg-transparent text-[13px] outline-none placeholder:text-[var(--text-tertiary)]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => setQuery("")}
                    aria-label={t("nav.clearSearch")}
                    className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>

              {filtered.length > 0 && (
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

              <button
                type="button"
                disabled={syncing}
                onClick={() => void syncNcm(user.userId, true)}
                title={t("albumWall.syncNow")}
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
            </div>
          )}

          {/* Scrollable album checklist */}
          {!user ? (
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
          ) : syncedAlbums.length === 0 ? (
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
                  onClick={() => void syncNcm(user.userId, true)}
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
                className="am-queue-mask max-h-[360px] overflow-y-auto am-hide-native-scrollbar space-y-1 pr-1"
              >
                {filtered.map((al) => {
                  const key = ncmAlbumWallKey(al.id);
                  const checked = wall.showNcmSubscribed && !hiddenSet.has(key);
                  const artistLabel =
                    al.artists.map((a) => a.name).join(" / ") ||
                    t("common.unknownArtist");
                  return (
                    <button
                      key={al.id}
                      type="button"
                      onClick={() => {
                        if (!wall.showNcmSubscribed) {
                          setShowNcmSubscribed(true);
                          setAlbumHidden(key, false);
                        } else {
                          setAlbumHidden(key, !hiddenSet.has(key));
                        }
                      }}
                      className="am-pressable w-full flex items-center gap-3 px-2.5 py-2 rounded-[12px] hover:bg-[var(--bg-hover)] transition-colors duration-150 text-left cursor-pointer"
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
                            {al.name}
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
                      {al.size > 0 && (
                        <span
                          className="shrink-0 text-[11.5px] tabular-nums"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          {t("common.songsShort", { count: al.size })}
                        </span>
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

          {/* Optional restore strip for hidden local albums */}
          {hiddenLocalKeys.length > 0 && (
            <div
              className="mt-3 px-3.5 py-2 rounded-[12px] flex items-center justify-between gap-3 text-[12.5px]"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <span style={{ color: "var(--text-secondary)" }}>
                {t("albumWall.hiddenLocalNotice", {
                  count: hiddenLocalKeys.length,
                })}
              </span>
              <button
                type="button"
                onClick={() => setHiddenKeysBatch(hiddenLocalKeys, false)}
                className="am-pressable font-semibold cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                {t("albumWall.restoreHiddenLocal")}
              </button>
            </div>
          )}
        </div>
      </LiquidGlass>
    </dialog>
  );
}
