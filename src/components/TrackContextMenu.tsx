import { type ReactNode } from "react";
import {
  Copy,
  Disc3,
  Heart,
  ImagePlus,
  ListEnd,
  ListPlus,
  LocateFixed,
  Plus,
  Trash2,
  UserRound,
} from "lucide-react";
import { useI18n } from "../i18n";
import { formatArtists } from "../lib/format";
import { isAmTrack, isLocalTrack, isQqTrack } from "../lib/track";
import {
  isValidTrackOrigin,
  playSourceToTrackOrigin,
  withTrackOrigin,
} from "../lib/trackOrigin";
import { useAuthStore } from "../store/useAuthStore";
import { useCoverOverrideStore } from "../store/useCoverOverrideStore";
import {
  getOriginalNcmAlbumCover,
  usePlayerStore,
} from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import { useContextMenuPresence } from "../hooks/useContextMenuPresence";
import { AmContextMenu } from "./AmContextMenu";

export function TrackContextMenu() {
  const rawMenu = useUiStore((s) => s.contextMenu);
  const { menu, closing } = useContextMenuPresence(rawMenu);
  if (!menu) return null;
  return <TrackContextMenuContent menu={menu} closing={closing} />;
}

function TrackContextMenuContent({
  menu,
  closing,
}: {
  menu: NonNullable<ReturnType<typeof useUiStore.getState>["contextMenu"]>;
  closing: boolean;
}) {
  const { t } = useI18n();
  const closeTrackMenu = useUiStore((s) => s.closeTrackMenu);
  const setRoute = useUiStore((s) => s.setRoute);
  const locateTrackSource = useUiStore((s) => s.locateTrackSource);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const showToast = useUiStore((s) => s.showToast);
  const openCoverPicker = useCoverOverrideStore((s) => s.openPicker);

  const likedIds = useAuthStore((s) => s.likedIds);
  const qqLikedMids = useAuthStore((s) => s.qqLikedMids);
  const amLikedIds = useAuthStore((s) => s.amLikedIds);
  const toggleLikeTrack = useAuthStore((s) => s.toggleLikeTrack);

  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);
  const appendToInsertedNext = usePlayerStore((s) => s.appendToInsertedNext);
  // "最后一首" only makes sense once a hand-made 下一首 block exists — it simply
  // extends that list, so the entry stays hidden until there is one.
  const hasManualNext = usePlayerStore((s) => s.insertedNextIds.length > 0);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const playSource = usePlayerStore((s) => s.playSource);
  const fmMode = usePlayerStore((s) => s.fmMode);

  const { track, queueIndex, fromQueue, onRemoveFromPlaylist } = menu;
  const isQueueContext = queueIndex !== undefined || Boolean(fromQueue);
  const local = isLocalTrack(track);
  const resolvedOrigin = isQueueContext
    ? isValidTrackOrigin(track.origin)
      ? track.origin
      : queueIndex !== undefined
        ? playSourceToTrackOrigin(playSource, fmMode) ??
          (local ? ({ kind: "local" } as const) : null)
        : null
    : null;
  const showLocateSource = isQueueContext;
  const canLocateSource = Boolean(resolvedOrigin);
  const qq = !local && isQqTrack(track);
  const am = !local && isAmTrack(track);
  const liked =
    !local &&
    (qq
      ? Boolean(track.sourceId && qqLikedMids.has(track.sourceId))
      : am
        ? Boolean(
            (track.catalogId || track.sourceId) &&
              amLikedIds.has((track.catalogId || track.sourceId)!),
          )
        : likedIds.has(track.id));
  const clickableArtists = local
    ? []
    : track.artists.filter((a) => (qq || am ? Boolean(a.mid) : a.id > 0));

  const itemClass =
    "am-pressable w-full flex items-center gap-2.5 px-2.5 h-[32px] rounded-[14px] text-[13px] font-medium text-left hover:bg-[var(--lg-inset-bg-hover)] focus:bg-[var(--lg-inset-bg-hover)] cursor-pointer";
  // The queue action is the first row now that the track header is gone, so it
  // gets ~1.4× the normal row height and a bit more weight to read as primary.
  const primaryItemClass = `${itemClass} h-[45px] rounded-[16px]`;

  const handleCopy = () => {
    const text = `${track.name} - ${formatArtists(track)}`;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => showToast(t("menu.copiedToast")))
      .catch(() => showToast(t("menu.copyFailedToast")));
    closeTrackMenu();
  };

  // Rows are collected in reading order, then mirrored when the menu had to open
  // upwards: the pointer then sits at the bottom-right corner, so the primary
  // queue actions belong at the bottom, right under it, mirroring how a menu
  // that opens downwards keeps them at the top.
  const rows: ReactNode[] = [];
  const separator = (key: string) => (
    <div
      key={key}
      className="my-1 mx-1.5 h-px"
      style={{ backgroundColor: "var(--border-subtle)" }}
    />
  );

  if (hasManualNext) {
    rows.push(
      <button
        key="append-last"
        type="button"
        role="menuitem"
        onClick={() => {
          appendToInsertedNext(track);
          closeTrackMenu();
        }}
        className={primaryItemClass}
      >
        <ListEnd className="w-4 h-4 shrink-0" />
        <span>{t("menu.playLast")}</span>
      </button>,
    );
  }

  rows.push(
    <button
      key="play-next"
      type="button"
      role="menuitem"
      onClick={() => {
        playNextInQueue(track);
        closeTrackMenu();
      }}
      className={primaryItemClass}
    >
      <ListPlus className="w-4 h-4 shrink-0" />
      <span>{t("menu.playNextShort")}</span>
    </button>,
  );

  if (!local) {
    rows.push(separator("sep-library"));
    if (!qq && !am) {
      rows.push(
        <button
          key="add-to-playlist"
          type="button"
          role="menuitem"
          onClick={() => {
            setAddToPlaylistTrack(track);
            closeTrackMenu();
          }}
          className={itemClass}
        >
          <Plus className="w-4 h-4 shrink-0" />
          <span>{t("menu.addToPlaylist")}</span>
        </button>,
      );
    }
    rows.push(
      <button
        key="like"
        type="button"
        role="menuitem"
        onClick={() => {
          void toggleLikeTrack(track);
          closeTrackMenu();
        }}
        className={itemClass}
      >
        <Heart
          className="w-4 h-4 shrink-0"
          fill={liked ? "currentColor" : "none"}
          style={{ color: liked ? "var(--accent)" : undefined }}
        />
        <span>{liked ? t("menu.unlike") : t("menu.like")}</span>
      </button>,
    );
  }

  const canOpenAlbum = qq || am ? Boolean(track.album.mid) : track.album.id > 0;
  if (showLocateSource || clickableArtists.length > 0 || canOpenAlbum) {
    rows.push(separator("sep-links"));
    if (showLocateSource) {
      rows.push(
        <button
          key="locate-source"
          type="button"
          role="menuitem"
          disabled={!canLocateSource}
          aria-disabled={!canLocateSource || undefined}
          data-tooltip={!canLocateSource ? t("menu.locateNoSource") : undefined}
          onClick={() => {
            if (!resolvedOrigin) return;
            locateTrackSource(
              isValidTrackOrigin(track.origin)
                ? track
                : withTrackOrigin(track, resolvedOrigin),
            );
            closeTrackMenu();
          }}
          className={
            canLocateSource
              ? itemClass
              : "w-full flex items-center gap-2.5 px-2.5 h-[32px] rounded-[14px] text-[13px] font-medium text-left opacity-45 cursor-not-allowed"
          }
        >
          <LocateFixed className="w-4 h-4 shrink-0" />
          <span>{t("menu.locateSource")}</span>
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
              am && artist.mid
                ? { kind: "artist", id: artist.id, source: "am", mid: artist.mid }
                : qq && artist.mid
                  ? { kind: "artist", id: artist.id, source: "qq", mid: artist.mid }
                  : { kind: "artist", id: artist.id },
            );
            closeTrackMenu();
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
    if (canOpenAlbum) {
      rows.push(
        <button
          key="album"
          type="button"
          role="menuitem"
          onClick={() => {
            setRoute(
              am && track.album.mid
                ? {
                    kind: "album",
                    id: track.album.id,
                    source: "am",
                    mid: track.album.mid,
                  }
                : qq && track.album.mid
                  ? {
                      kind: "album",
                      id: track.album.id,
                      source: "qq",
                      mid: track.album.mid,
                    }
                  : { kind: "album", id: track.album.id },
            );
            closeTrackMenu();
          }}
          className={itemClass}
        >
          <Disc3 className="w-4 h-4 shrink-0" />
          <span className="truncate">
            {t("menu.viewAlbum", { name: track.album.name })}
          </span>
        </button>,
      );
    }
    if (!local && !qq && !am && track.album.id > 0) {
      rows.push(
        <button
          key="match-album-cover"
          type="button"
          role="menuitem"
          onClick={() => {
            const albumId = track.album.id;
            const originalPicUrl =
              getOriginalNcmAlbumCover(albumId) ??
              track.album.picUrl ??
              "";
            const currentPicUrl =
              useCoverOverrideStore.getState().overrides[albumId] ??
              track.album.picUrl ??
              "";
            openCoverPicker({
              albumId,
              albumName: track.album.name,
              artistName: formatArtists(track),
              originalPicUrl,
              currentPicUrl,
            });
            closeTrackMenu();
          }}
          className={itemClass}
        >
          <ImagePlus className="w-4 h-4 shrink-0" />
          <span>{t("menu.matchAlbumCover")}</span>
        </button>,
      );
    }
  }

  rows.push(separator("sep-copy"));
  rows.push(
    <button
      key="copy"
      type="button"
      role="menuitem"
      onClick={handleCopy}
      className={itemClass}
    >
      <Copy className="w-4 h-4 shrink-0" />
      <span>{t("menu.copyTrackInfo")}</span>
    </button>,
  );

  if (queueIndex !== undefined) {
    const index = queueIndex;
    rows.push(
      <button
        key="remove-from-queue"
        type="button"
        role="menuitem"
        onClick={() => {
          removeFromQueue(index);
          closeTrackMenu();
        }}
        className={itemClass}
        style={{ color: "var(--accent)" }}
      >
        <Trash2 className="w-4 h-4 shrink-0" />
        <span>{t("menu.removeFromQueue")}</span>
      </button>,
    );
  }

  if (onRemoveFromPlaylist) {
    rows.push(
      <button
        key="remove-from-playlist"
        type="button"
        role="menuitem"
        onClick={() => {
          closeTrackMenu();
          void onRemoveFromPlaylist();
        }}
        className={itemClass}
        style={{ color: "var(--accent)" }}
      >
        <Trash2 className="w-4 h-4 shrink-0" />
        <span>{t("menu.removeFromPlaylist")}</span>
      </button>,
    );
  }

  return (
    <AmContextMenu
      menu={menu}
      ariaLabel={t("menu.aria")}
      rows={rows}
      onClose={closeTrackMenu}
      closing={closing}
    />
  );
}
