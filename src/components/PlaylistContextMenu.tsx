import { type ReactNode } from "react";
import { HeartOff, Pencil, Trash2 } from "lucide-react";
import { useI18n } from "../i18n";
import { api } from "../lib/tauri";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";
import { useContextMenuPresence } from "../hooks/useContextMenuPresence";
import { AmContextMenu } from "./AmContextMenu";

/**
 * 导航栏歌单的右键菜单：与歌曲右键菜单共用同一块玻璃菜单壳（AmContextMenu）。
 * 自己创建的歌单只有「编辑」「删除」；收藏的歌单只有「取消收藏」。
 */
export function PlaylistContextMenu() {
  const rawMenu = useUiStore((s) => s.playlistMenu);
  const { menu, closing } = useContextMenuPresence(rawMenu);
  if (!menu) return null;
  return <PlaylistContextMenuContent menu={menu} closing={closing} />;
}

function PlaylistContextMenuContent({
  menu,
  closing,
}: {
  menu: NonNullable<ReturnType<typeof useUiStore.getState>["playlistMenu"]>;
  closing: boolean;
}) {
  const { t } = useI18n();
  const closeMenu = useUiStore((s) => s.closePlaylistMenu);
  const setRoute = useUiStore((s) => s.setRoute);
  const setPlaylistEditTarget = useUiStore((s) => s.setPlaylistEditTarget);
  const requestConfirm = useUiStore((s) => s.requestConfirm);
  const notifyPlaylistInfoUpdated = useUiStore(
    (s) => s.notifyPlaylistInfoUpdated,
  );
  const showToast = useUiStore((s) => s.showToast);
  const refreshPlaylists = useAuthStore((s) => s.refreshPlaylists);
  const refreshQqPlaylists = useAuthStore((s) => s.refreshQqPlaylists);
  const refreshAmPlaylists = useAuthStore((s) => s.refreshAmPlaylists);
  const source = menu.source ?? "ncm";
  const isQq = source === "qq";
  const isAm = source === "am";
  const playlistMid = menu.mid || String(menu.playlistId);

  const itemClass =
    "am-pressable w-full flex items-center gap-2.5 px-2.5 h-[32px] rounded-[14px] text-[13px] font-medium text-left hover:bg-[var(--lg-inset-bg-hover)] focus:bg-[var(--lg-inset-bg-hover)] cursor-pointer";

  const rows: ReactNode[] = [];

  if (menu.kind === "created") {
    rows.push(
      <button
        key="edit-playlist"
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          setPlaylistEditTarget({
            id: menu.playlistId,
            source,
            mid: isAm ? playlistMid : undefined,
            name: menu.playlistName,
            description: menu.description,
            coverImgUrl: menu.coverImgUrl,
          });
        }}
        className={itemClass}
      >
        <Pencil className="w-4 h-4 shrink-0" />
        <span>{t("playlist.edit")}</span>
      </button>,
    );
    rows.push(
      <button
        key="delete-playlist"
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          const id = menu.playlistId;
          const name = menu.playlistName;
          requestConfirm({
            title: t("playlist.deleteConfirm", { name }),
            confirmLabel: t("playlist.delete"),
            cancelLabel: t("common.cancel"),
            onConfirm: () => {
              void (async () => {
                try {
                  if (isAm) {
                    await api.amPlaylistDelete(playlistMid);
                  } else if (isQq) {
                    await api.qqPlaylistDelete(id);
                  } else {
                    await api.ncmPlaylistDelete(id);
                  }
                  if (isAm) {
                    await refreshAmPlaylists().catch(() => {});
                  } else if (isQq) {
                    await refreshQqPlaylists().catch(() => {});
                  } else {
                    await refreshPlaylists().catch(() => {});
                  }
                  const route = useUiStore.getState().route;
                  if (
                    route.kind === "playlist" &&
                    route.id === id &&
                    (route.source ?? "ncm") === source
                  ) {
                    setRoute({ kind: "discover" });
                  }
                  showToast(t("playlist.deletedToast", { name }));
                } catch (err) {
                  showToast(
                    t("playlist.deleteFailed", { error: String(err) }),
                  );
                }
              })();
            },
          });
        }}
        className={itemClass}
        style={{ color: "var(--accent)" }}
      >
        <Trash2 className="w-4 h-4 shrink-0" />
        <span>{t("playlist.delete")}</span>
      </button>,
    );
  } else {
    rows.push(
      <button
        key="unsubscribe-playlist"
        type="button"
        role="menuitem"
        onClick={() => {
          closeMenu();
          const id = menu.playlistId;
          const name = menu.playlistName;
          void (async () => {
            try {
              if (isAm) {
                await api.amPlaylistSubscribe(playlistMid, false);
              } else if (isQq) {
                await api.qqPlaylistSubscribe(id, false);
              } else {
                await api.ncmPlaylistSubscribe(id, false);
              }
              if (isAm) {
                await refreshAmPlaylists().catch(() => {});
              } else if (isQq) {
                await refreshQqPlaylists().catch(() => {});
              } else {
                await refreshPlaylists().catch(() => {});
              }
              notifyPlaylistInfoUpdated({ id, subscribed: false });
              showToast(t("playlist.unsubscribedToast", { name }));
            } catch (err) {
              showToast(
                t("playlist.unsubscribeFailed", { error: String(err) }),
              );
            }
          })();
        }}
        className={itemClass}
      >
        <HeartOff className="w-4 h-4 shrink-0" />
        <span>{t("playlist.unsubscribe")}</span>
      </button>,
    );
  }

  return (
    <AmContextMenu
      menu={menu}
      ariaLabel={t("menu.playlistAria")}
      rows={rows}
      onClose={closeMenu}
      closing={closing}
    />
  );
}
