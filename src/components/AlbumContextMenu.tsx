import { type ReactNode } from "react";
import {
  Disc3,
  Download,
  EyeOff,
  FolderOpen,
  ImagePlus,
  ListEnd,
  ListPlus,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Shuffle,
  Trash2,
  UserRound,
} from "lucide-react";
import { useI18n } from "../i18n";
import { api, isTauriRuntime } from "../lib/tauri";
import { useAlbumWallStore } from "../store/useAlbumWallStore";
import { useCoverOverrideStore } from "../store/useCoverOverrideStore";
import { useLocalStore } from "../store/useLocalStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { AlbumContextMenuState, Track, TrackOrigin } from "../types/music";
import { useContextMenuPresence } from "../hooks/useContextMenuPresence";
import { AmContextMenu } from "./AmContextMenu";
import { AmPlayIcon } from "./AppleMusicIcons";

async function resolveAlbumTracks(menu: AlbumContextMenuState): Promise<Track[]> {
  if (menu.source === "local" && menu.localKey) {
    const snap = useLocalStore.getState().snapshot;
    const album = snap?.albums?.find((a) => a.key === menu.localKey);
    if (!album || !snap) return [];
    const byId = new Map(snap.tracks.map((t) => [t.id, t]));
    return album.trackIds
      .map((id) => byId.get(id))
      .filter((t): t is Track => Boolean(t));
  }
  if (menu.source === "am" && menu.amMid && isTauriRuntime()) {
    const detail = await api.amAlbumDetail(menu.amMid);
    return detail.tracks;
  }
  if (menu.source === "qq" && menu.qqMid && isTauriRuntime()) {
    const detail = await api.qqAlbumDetail(menu.qqMid);
    return detail.tracks;
  }
  if (menu.source === "ncm" && menu.ncmId && isTauriRuntime()) {
    const detail = await api.ncmAlbumDetail(menu.ncmId);
    useAlbumWallStore.getState().recordAlbumMeta(menu.ncmId, {
      publishTime: detail.publishTime > 0 ? detail.publishTime : -1,
      size: detail.tracks.length > 0 ? detail.tracks.length : null,
    });
    return detail.tracks;
  }
  return [];
}

/**
 * 专辑卡片的右键 / 「···」操作菜单，与歌曲/歌单菜单共用同一套 AmContextMenu 玻璃壳，
 * 支持按住右键拖动松手激活手势。
 */
export function AlbumContextMenu() {
  const rawMenu = useUiStore((s) => s.albumMenu);
  const { menu, closing } = useContextMenuPresence(rawMenu);
  if (!menu) return null;
  return <AlbumContextMenuContent menu={menu} closing={closing} />;
}

function AlbumContextMenuContent({
  menu,
  closing,
}: {
  menu: NonNullable<ReturnType<typeof useUiStore.getState>["albumMenu"]>;
  closing: boolean;
}) {
  const { t } = useI18n();
  const closeMenu = useUiStore((s) => s.closeAlbumMenu);
  const setRoute = useUiStore((s) => s.setRoute);
  const setAddToPlaylistBatch = useUiStore((s) => s.setAddToPlaylistBatch);
  const showToast = useUiStore((s) => s.showToast);
  const openCoverPicker = useCoverOverrideStore((s) => s.openPicker);

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playShuffled = usePlayerStore((s) => s.playShuffled);
  const playTracksNextInQueue = usePlayerStore((s) => s.playTracksNextInQueue);
  const appendTracksToQueue = usePlayerStore((s) => s.appendTracksToQueue);

  const wall = useAlbumWallStore((s) => s.wall);
  const isNcmAlbumSaved = useAlbumWallStore((s) => s.isNcmAlbumSaved);
  const toggleNcmAlbumSaved = useAlbumWallStore((s) => s.toggleNcmAlbumSaved);
  const isQqAlbumSaved = useAlbumWallStore((s) => s.isQqAlbumSaved);
  const toggleQqAlbumOnWall = useAlbumWallStore((s) => s.toggleQqAlbumOnWall);
  const isAmAlbumSaved = useAlbumWallStore((s) => s.isAmAlbumSaved);
  const toggleAmAlbumOnWall = useAlbumWallStore((s) => s.toggleAmAlbumOnWall);
  const setAlbumHidden = useAlbumWallStore((s) => s.setAlbumHidden);
  const removeOrHideLocalAlbum = useAlbumWallStore((s) => s.removeOrHideLocalAlbum);
  const setRenameTarget = useAlbumWallStore((s) => s.setRenameTarget);
  const togglePin = useAlbumWallStore((s) => s.togglePin);

  const isLocal = menu.source === "local";
  const isQq = menu.source === "qq";
  const isAm = menu.source === "am";
  const isPinned = wall.pinnedKeys.includes(menu.key);
  const isManualOnly = isLocal && !wall.showLocalAlbums;
  const isSaved = isAm
    ? Boolean(menu.amMid && isAmAlbumSaved(menu.amMid))
    : isQq
      ? Boolean(menu.qqMid && isQqAlbumSaved(menu.qqMid))
      : !isLocal && menu.ncmId !== undefined
        ? isNcmAlbumSaved(menu.ncmId)
        : false;
  const clickableArtists = isLocal
    ? []
    : menu.artists.filter((a) => (isQq || isAm ? Boolean(a.mid) : a.id > 0));

  const albumOrigin: TrackOrigin | null = isLocal
    ? menu.localKey
      ? { kind: "local-album", key: menu.localKey }
      : null
    : isAm
      ? menu.amMid
        ? { kind: "album", id: menu.ncmId ?? 0, source: "am", mid: menu.amMid }
        : null
      : isQq
        ? menu.qqMid
          ? { kind: "album", id: menu.ncmId ?? 0, source: "qq", mid: menu.qqMid }
          : null
        : menu.ncmId !== undefined && menu.ncmId > 0
          ? { kind: "album", id: menu.ncmId, source: "ncm" }
          : null;

  const runWithTracks = (action: (tracks: Track[]) => void) => {
    const snapshot = menu;
    closeMenu();
    void (async () => {
      try {
        const tracks = await resolveAlbumTracks(snapshot);
        if (tracks.length === 0) {
          showToast(t("artist.albumNoPlayable"));
          return;
        }
        action(tracks);
      } catch {
        showToast(t("artist.albumLoadFailed"));
      }
    })();
  };

  const itemClass =
    "am-pressable w-full flex items-center gap-2.5 px-2.5 h-[32px] rounded-[14px] text-[13px] font-medium text-left hover:bg-[var(--lg-inset-bg-hover)] focus:bg-[var(--lg-inset-bg-hover)] cursor-pointer";
  const primaryItemClass = `${itemClass} h-[38px] rounded-[15px]`;

  const separator = (key: string) => (
    <div
      key={key}
      className="my-1 mx-1.5 h-px"
      style={{ backgroundColor: "var(--border-subtle)" }}
    />
  );

  const canMatchCover =
    !isLocal && !isQq && !isAm && menu.ncmId !== undefined && menu.ncmId > 0;
  const overrideUrl = canMatchCover
    ? useCoverOverrideStore.getState().overrides[menu.ncmId!]
    : undefined;
  const effectivePicUrl = overrideUrl || menu.picUrl;

  const handleExportCover = () => {
    const coverUrl = effectivePicUrl;
    const albumName = menu.name;
    const artistName = menu.artists
      .map((artist) => artist.name)
      .filter(Boolean)
      .join(" / ");
    closeMenu();
    if (!coverUrl) {
      showToast(t("album.exportCoverUnavailable"));
      return;
    }
    if (!isTauriRuntime()) return;
    void api
      .exportAlbumCover({
        coverUrl,
        albumName,
        artistName: artistName || null,
        dialogTitle: t("album.exportCoverDialogTitle"),
      })
      .then((result) => {
        if (result) {
          showToast(t("album.exportCoverSuccess", { fileName: result.fileName }));
        }
      })
      .catch((err) => {
        showToast(t("album.exportCoverFailed", { error: String(err) }));
      });
  };

  const handleOpenExportFolder = () => {
    closeMenu();
    if (!isTauriRuntime()) return;
    void api.openExportedCoversDir().catch((err) => {
      showToast(t("album.openExportFolderFailed", { error: String(err) }));
    });
  };

  const handleMatchCover = () => {
    if (!canMatchCover) return;
    const albumId = menu.ncmId!;
    const artistName =
      menu.artists
        .map((artist) => artist.name)
        .filter(Boolean)
        .join(" / ") || t("common.unknownArtist");
    openCoverPicker({
      albumId,
      albumName: menu.originalName ?? menu.name,
      artistName,
      originalPicUrl: menu.picUrl,
      currentPicUrl: effectivePicUrl,
    });
    closeMenu();
  };

  if (menu.surface === "cover") {
    const coverRows: ReactNode[] = [
      <button
        key="export-cover"
        type="button"
        role="menuitem"
        disabled={!effectivePicUrl}
        onClick={handleExportCover}
        className={`${primaryItemClass} disabled:opacity-45 disabled:cursor-not-allowed`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{t("album.exportCover")}</span>
      </button>,
    ];

    if (canMatchCover) {
      coverRows.push(
        <button
          key="match-cover"
          type="button"
          role="menuitem"
          onClick={handleMatchCover}
          className={itemClass}
        >
          <ImagePlus className="w-4 h-4 shrink-0" />
          <span>{t("albumWall.changeCover")}</span>
        </button>,
      );
    }

    coverRows.push(separator("sep-export-dir"));
    coverRows.push(
      <button
        key="open-export-dir"
        type="button"
        role="menuitem"
        onClick={handleOpenExportFolder}
        className={itemClass}
      >
        <FolderOpen className="w-4 h-4 shrink-0" />
        <span>{t("album.openExportFolder")}</span>
      </button>,
    );

    return (
      <AmContextMenu
        menu={menu}
        ariaLabel={t("album.coverMenuAria")}
        rows={coverRows}
        onClose={closeMenu}
        closing={closing}
      />
    );
  }

  const rows: ReactNode[] = [];

  rows.push(
    <button
      key="play"
      type="button"
      role="menuitem"
      onClick={() =>
        runWithTracks((tracks) =>
          playTrackList(
            tracks,
            0,
            false,
            null,
            !isLocal && menu.ncmId !== undefined && menu.ncmId > 0
              ? { type: "album", id: menu.ncmId }
              : null,
            albumOrigin,
          ),
        )
      }
      className={primaryItemClass}
    >
      <AmPlayIcon className="w-3.5 h-3.5 shrink-0 ml-0.5" />
      <span>{t("common.play")}</span>
    </button>,
  );

  rows.push(
    <button
      key="shuffle"
      type="button"
      role="menuitem"
      onClick={() =>
        runWithTracks((tracks) =>
          playShuffled(
            tracks,
            null,
            !isLocal && menu.ncmId !== undefined && menu.ncmId > 0
              ? { type: "album", id: menu.ncmId }
              : null,
            albumOrigin,
          ),
        )
      }
      className={itemClass}
    >
      <Shuffle className="w-4 h-4 shrink-0" />
      <span>{t("common.shuffle")}</span>
    </button>,
  );

  rows.push(
    <button
      key="play-next"
      type="button"
      role="menuitem"
      onClick={() =>
        runWithTracks((tracks) =>
          playTracksNextInQueue(tracks, menu.name, albumOrigin),
        )
      }
      className={itemClass}
    >
      <ListPlus className="w-4 h-4 shrink-0" />
      <span>{t("albumWall.playNextAlbum")}</span>
    </button>,
  );

  rows.push(
    <button
      key="play-last"
      type="button"
      role="menuitem"
      onClick={() =>
        runWithTracks((tracks) =>
          appendTracksToQueue(tracks, menu.name, albumOrigin),
        )
      }
      className={itemClass}
    >
      <ListEnd className="w-4 h-4 shrink-0" />
      <span>{t("albumWall.playLastAlbum")}</span>
    </button>,
  );

  rows.push(separator("sep-wall"));

  if (!isLocal && !isQq && !isAm) {
    rows.push(
      <button
        key="add-to-playlist"
        type="button"
        role="menuitem"
        onClick={() =>
          runWithTracks((tracks) =>
            setAddToPlaylistBatch({ title: menu.name, tracks }),
          )
        }
        className={itemClass}
      >
        <Plus className="w-4 h-4 shrink-0" />
        <span>{t("albumWall.addAlbumToPlaylist")}</span>
      </button>,
    );
  }

  if (menu.surface === "wall") {
    rows.push(
      <button
        key="pin"
        type="button"
        role="menuitem"
        onClick={() => {
          togglePin(menu.key);
          closeMenu();
        }}
        className={itemClass}
      >
        {isPinned ? (
          <PinOff className="w-4 h-4 shrink-0" />
        ) : (
          <Pin className="w-4 h-4 shrink-0" />
        )}
        <span>{isPinned ? t("albumWall.unpin") : t("albumWall.pin")}</span>
      </button>,
    );

    rows.push(
      <button
        key="rename"
        type="button"
        role="menuitem"
        onClick={() => {
          const artistText =
            menu.artists.map((a) => a.name).filter(Boolean).join(" / ") ||
            t("common.unknownArtist");
          setRenameTarget({
            key: menu.key,
            originalName: menu.originalName ?? menu.name,
            currentName: menu.name,
            artistText,
            picUrl: menu.picUrl,
          });
          closeMenu();
        }}
        className={itemClass}
      >
        <Pencil className="w-4 h-4 shrink-0" />
        <span>{t("albumWall.renameDisplayTitle")}</span>
      </button>,
    );

    rows.push(
      <button
        key="remove-or-hide"
        type="button"
        role="menuitem"
        onClick={() => {
          if (isLocal && menu.localKey) {
            removeOrHideLocalAlbum(menu.localKey, menu.name);
          } else {
            setAlbumHidden(menu.key, true);
            showToast(t("albumWall.hiddenToast", { name: menu.name }));
          }
          closeMenu();
        }}
        className={itemClass}
        style={{ color: "var(--accent)" }}
      >
        {isManualOnly ? (
          <Trash2 className="w-4 h-4 shrink-0" />
        ) : (
          <EyeOff className="w-4 h-4 shrink-0" />
        )}
        <span>
          {isManualOnly
            ? t("albumWall.removeFromWall")
            : t("albumWall.hideFromWall")}
        </span>
      </button>,
    );
  } else if (isAm && menu.amMid) {
    rows.push(
      <button
        key="toggle-saved"
        type="button"
        role="menuitem"
        onClick={() => {
          toggleAmAlbumOnWall({
            id: menu.ncmId ?? 0,
            name: menu.name,
            picUrl: menu.picUrl,
            artists: menu.artists,
            size: menu.size,
            publishTime: menu.publishTime ?? null,
            source: "am",
            mid: menu.amMid!,
          });
          closeMenu();
        }}
        className={itemClass}
      >
        {isSaved ? (
          <Trash2 className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
        ) : (
          <Disc3 className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
        )}
        <span>
          {isSaved ? t("album.uncollect") : t("album.addToWall")}
        </span>
      </button>,
    );
  } else if (isQq && menu.qqMid) {
    rows.push(
      <button
        key="toggle-saved"
        type="button"
        role="menuitem"
        onClick={() => {
          toggleQqAlbumOnWall({
            id: menu.ncmId ?? 0,
            name: menu.name,
            picUrl: menu.picUrl,
            artists: menu.artists,
            size: menu.size,
            publishTime: menu.publishTime ?? null,
            source: "qq",
            mid: menu.qqMid!,
          });
          closeMenu();
        }}
        className={itemClass}
      >
        {isSaved ? (
          <Trash2 className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
        ) : (
          <Disc3 className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
        )}
        <span>
          {isSaved ? t("album.uncollect") : t("album.addToWall")}
        </span>
      </button>,
    );
  } else if (!isLocal && menu.ncmId !== undefined) {
    rows.push(
      <button
        key="toggle-saved"
        type="button"
        role="menuitem"
        onClick={() => {
          void toggleNcmAlbumSaved({
            id: menu.ncmId!,
            name: menu.name,
            picUrl: menu.picUrl,
            artists: menu.artists,
            size: menu.size,
            publishTime: menu.publishTime ?? null,
          });
          closeMenu();
        }}
        className={itemClass}
      >
        {isSaved ? (
          <Trash2 className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
        ) : (
          <Disc3 className="w-4 h-4 shrink-0" style={{ color: "var(--accent)" }} />
        )}
        <span>
          {isSaved ? t("album.uncollect") : t("album.addToWall")}
        </span>
      </button>,
    );
  }

  rows.push(separator("sep-nav"));

  rows.push(
    <button
      key="view-album"
      type="button"
      role="menuitem"
      onClick={() => {
        if (isLocal && menu.localKey) {
          setRoute({ kind: "local-album", key: menu.localKey });
        } else if (isAm && menu.amMid) {
          setRoute({
            kind: "album",
            id: menu.ncmId ?? 0,
            source: "am",
            mid: menu.amMid,
          });
        } else if (isQq && menu.qqMid) {
          setRoute({
            kind: "album",
            id: menu.ncmId ?? 0,
            source: "qq",
            mid: menu.qqMid,
          });
        } else if (menu.ncmId !== undefined) {
          setRoute({ kind: "album", id: menu.ncmId });
        }
        closeMenu();
      }}
      className={itemClass}
    >
      <Disc3 className="w-4 h-4 shrink-0" />
      <span>{t("albumWall.viewAlbum")}</span>
    </button>,
  );

  if (canMatchCover) {
    rows.push(
      <button
        key="match-cover"
        type="button"
        role="menuitem"
        onClick={handleMatchCover}
        className={itemClass}
      >
        <ImagePlus className="w-4 h-4 shrink-0" />
        <span>{t("albumWall.changeCover")}</span>
      </button>,
    );
  }

  if (effectivePicUrl) {
    rows.push(
      <button
        key="export-cover"
        type="button"
        role="menuitem"
        onClick={handleExportCover}
        className={itemClass}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{t("album.exportCover")}</span>
      </button>,
    );
  }

  for (const artist of clickableArtists.slice(0, 3)) {
    rows.push(
      <button
        key={`artist-${artist.mid || artist.id}`}
        type="button"
        role="menuitem"
        onClick={() => {
          setRoute(
            isAm && artist.mid
              ? { kind: "artist", id: artist.id, source: "am", mid: artist.mid }
              : isQq && artist.mid
                ? { kind: "artist", id: artist.id, source: "qq", mid: artist.mid }
                : { kind: "artist", id: artist.id },
          );
          closeMenu();
        }}
        className={itemClass}
      >
        <UserRound className="w-4 h-4 shrink-0" />
        <span className="truncate">
          {t("menu.artist", { name: artist.name })}
        </span>
      </button>,
    );
  }

  if (isLocal && menu.folderPath) {
    rows.push(
      <button
        key="open-folder"
        type="button"
        role="menuitem"
        onClick={() => {
          const target = menu.folderPath!;
          closeMenu();
          void api.revealInExplorer(target).catch((err) => {
            showToast(t("albumWall.openFolderFailed", { error: String(err) }));
          });
        }}
        className={itemClass}
      >
        <FolderOpen className="w-4 h-4 shrink-0" />
        <span>{t("albumWall.openFolder")}</span>
      </button>,
    );
  }

  return (
    <AmContextMenu
      menu={menu}
      ariaLabel={t("albumWall.menuAria")}
      rows={rows}
      onClose={closeMenu}
      closing={closing}
    />
  );
}
