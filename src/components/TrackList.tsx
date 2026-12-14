import {
  memo,
  useRef,
  useState,
  type DragEvent,
  type PointerEvent,
} from "react";
import {
  GripVertical,
  Heart,
  ListPlus,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import { useI18n } from "../i18n";
import { formatDuration, resizeCover } from "../lib/format";
import { isLocalTrack } from "../lib/track";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { Track } from "../types/music";
import { AmPauseIcon, AmPlayIcon } from "./AppleMusicIcons";
import { ArtistLinks } from "./ArtistLinks";

interface TrackListProps {
  tracks: Track[];
  showReason?: boolean;
  /** Hide the Album column on AlbumView where every track belongs to the same album */
  hideAlbum?: boolean;
  /** "album" mode removes repeated mini covers and uses Apple Music index/play/equalizer gutter */
  variant?: "playlist" | "album";
  /** Optional owning playlist ID so Sidebar can show a live equalizer on the active playlist */
  sourcePlaylistId?: number | null;
  /** Local library rows hide NetEase-only like / collect actions */
  mode?: "ncm" | "local";
  /** Search results play as a temporary next track instead of replacing the queue */
  playbackMode?: "replace" | "insert-next";
  /** Enable pointer dragging to change the playlist order */
  reorderable?: boolean;
  onReorder?: (from: number, to: number) => void;
  /** Let the track menu remove this row from the currently open playlist */
  onRemoveFromPlaylist?: (track: Track) => void | Promise<void>;
}

export const TrackList = memo(function TrackList({
  tracks,
  showReason = false,
  hideAlbum = false,
  variant = "playlist",
  sourcePlaylistId = null,
  mode = "ncm",
  playbackMode = "replace",
  reorderable = false,
  onReorder,
  onRemoveFromPlaylist,
}: TrackListProps) {
  const { t } = useI18n();
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);
  const playTrackAfterCurrent = usePlayerStore(
    (s) => s.playTrackAfterCurrent,
  );

  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const setRoute = useUiStore((s) => s.setRoute);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);
  const dragArmedRef = useRef<number | null>(null);
  const dropCommittedRef = useRef(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropHint, setDropHint] = useState<{
    index: number;
    after: boolean;
  } | null>(null);

  const activeTrackId = queue[currentIndex]?.id ?? null;
  const playTrackAt = (index: number) => {
    if (playbackMode === "insert-next") {
      playTrackAfterCurrent(tracks[index]);
    } else {
      playTrackList(tracks, index, false, sourcePlaylistId);
    }
  };

  if (tracks.length === 0) {
    return (
      <div
        className="py-16 text-center text-[14px]"
        style={{ color: "var(--text-tertiary)" }}
      >
        {t("tracklist.empty")}
      </div>
    );
  }

  const isAlbumMode = variant === "album";
  const effectiveHideAlbum = hideAlbum || isAlbumMode;
  const gridCols = effectiveHideAlbum
    ? "grid-cols-[40px_minmax(0,1fr)_148px]"
    : "grid-cols-[36px_minmax(0,1.45fr)_minmax(0,0.85fr)_148px]";
  const canReorder = reorderable && Boolean(onReorder) && !isAlbumMode;

  const handleDragStart = (
    event: DragEvent<HTMLDivElement>,
    index: number,
  ) => {
    if (!canReorder || dragArmedRef.current !== index) {
      event.preventDefault();
      return;
    }
    dragArmedRef.current = null;
    dropCommittedRef.current = false;
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", tracks[index].name);
    setDragIndex(index);
    setDropHint(null);
  };

  const handleRowDragOver = (
    event: DragEvent<HTMLDivElement>,
    index: number,
  ) => {
    if (!canReorder || dragIndex === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY >= rect.top + rect.height / 2;
    setDropHint((previous) =>
      previous?.index === index && previous.after === after
        ? previous
        : { index, after },
    );
  };

  const finishReorder = () => {
    if (
      !dropCommittedRef.current &&
      canReorder &&
      dragIndex !== null &&
      dropHint !== null &&
      onReorder
    ) {
      dropCommittedRef.current = true;
      let insertIndex = dropHint.index + (dropHint.after ? 1 : 0);
      if (dragIndex < insertIndex) insertIndex -= 1;
      const target = Math.max(
        0,
        Math.min(tracks.length - 1, insertIndex),
      );
      if (target !== dragIndex) onReorder(dragIndex, target);
    }
  };

  const resetDragState = () => {
    dragArmedRef.current = null;
    setDragIndex(null);
    setDropHint(null);
  };

  return (
    <div className="w-full select-none">
      {/* Subtle Apple Music Column Header */}
      <div
        className={`grid ${gridCols} gap-3 px-3.5 py-2 text-[12px] font-medium mb-1`}
        style={{
          color: "var(--text-tertiary)",
          borderBottom: "1px solid var(--border-subtle)",
        }}
      >
        <div className="text-center" />
        <div>{t("tracklist.colSong")}</div>
        {!effectiveHideAlbum && (
          <div className="truncate">{t("tracklist.colAlbum")}</div>
        )}
        <div className="text-right pr-2">{t("tracklist.colDuration")}</div>
      </div>

      {/* Apple Music Zebra Rows (no heavy dividers, artwork hover play mask) */}
      <div className="space-y-0.5">
        {tracks.map((track, idx) => {
          const isCurrent = track.id === activeTrackId;
          const local = mode === "local" || isLocalTrack(track);
          const liked = !local && likedIds.has(track.id);

          const handlePlayClick = () => {
            if (isCurrent) {
              togglePlay();
            } else {
              playTrackAt(idx);
            }
          };

          return (
            <div
              key={`${track.id}-${idx}`}
              draggable={canReorder}
              onDragStart={(event) => handleDragStart(event, idx)}
              onDragOver={(event) => handleRowDragOver(event, idx)}
              onDrop={(event) => {
                if (!canReorder) return;
                event.preventDefault();
                finishReorder();
                resetDragState();
              }}
              onDragEnd={resetDragState}
              onDoubleClick={() => playTrackAt(idx)}
              onPointerDown={(e) => {
                // Press-and-hold: open while the right button is held so the
                // user can drag onto an item and release to activate it.
                if (e.button !== 2) return;
                e.preventDefault();
                e.stopPropagation();
                openTrackMenu({
                  x: e.clientX,
                  y: e.clientY,
                  track,
                  tracks,
                  trackIndex: idx,
                  playbackMode,
                  onRemoveFromPlaylist: onRemoveFromPlaylist
                    ? () => onRemoveFromPlaylist(track)
                    : undefined,
                  hold: true,
                });
              }}
              onContextMenu={(e) => e.preventDefault()}
              data-compact={isAlbumMode ? "true" : undefined}
              data-dragging={dragIndex === idx ? "true" : undefined}
              className={`am-track-row group relative grid ${gridCols} gap-3 items-center px-3.5 ${
                isAlbumMode ? "h-[48px]" : "h-[56px]"
              } rounded-[14px] transition-colors duration-150 ${
                isCurrent
                  ? "bg-[var(--bg-active)]"
                  : "even:bg-[var(--bg-zebra)] hover:bg-[var(--bg-hover)]"
              } ${dragIndex === idx ? "opacity-45" : ""}`}
            >
              {dropHint?.index === idx && (
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute left-2.5 right-2.5 z-20 h-[2px] rounded-full ${
                    dropHint.after ? "-bottom-[1px]" : "-top-[1px]"
                  }`}
                  style={{ backgroundColor: "var(--accent)" }}
                />
              )}
              {/* Track Index (in Album mode: swaps to Apple Music play button on hover or rose-red equalizer when playing) */}
              <div className="relative flex items-center justify-center h-8">
                {isAlbumMode ? (
                  <>
                    <div
                      className={`flex items-center justify-center transition-opacity duration-150 group-hover:opacity-0 group-focus-within:opacity-0`}
                    >
                      {isCurrent && isPlaying ? (
                        <div className="flex items-end gap-[2.5px] h-3.5">
                          <span
                            className="w-[2.5px] h-full rounded-full am-eq-bar"
                            style={{
                              backgroundColor: "var(--accent)",
                              animationDelay: "0ms",
                            }}
                          />
                          <span
                            className="w-[2.5px] h-full rounded-full am-eq-bar"
                            style={{
                              backgroundColor: "var(--accent)",
                              animationDelay: "220ms",
                            }}
                          />
                          <span
                            className="w-[2.5px] h-full rounded-full am-eq-bar"
                            style={{
                              backgroundColor: "var(--accent)",
                              animationDelay: "420ms",
                            }}
                          />
                        </div>
                      ) : (
                        <span
                          className="text-[13px] font-medium tabular-nums"
                          style={{
                            color: isCurrent
                              ? "var(--accent)"
                              : "var(--text-tertiary)",
                          }}
                        >
                          {idx + 1}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={handlePlayClick}
                      aria-label={
                        isCurrent && isPlaying
                          ? t("common.pauseTrack", { name: track.name })
                          : t("common.playTrack", { name: track.name })
                      }
                      className="am-pressable absolute inset-0 flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 cursor-pointer"
                      style={{ color: "var(--accent)" }}
                    >
                      {isCurrent && isPlaying ? (
                        <AmPauseIcon className="w-3.5 h-3.5" />
                      ) : (
                        <AmPlayIcon className="w-3.5 h-3.5 ml-0.5" />
                      )}
                    </button>
                  </>
                ) : (
                  <>
                    <span
                      className={`text-[12.5px] font-medium tabular-nums ${
                        canReorder
                          ? "transition-opacity duration-150 group-hover:opacity-0"
                          : ""
                      }`}
                      style={{
                        color: isCurrent
                          ? "var(--accent)"
                          : "var(--text-tertiary)",
                      }}
                    >
                      {idx + 1}
                    </span>
                    {canReorder && (
                      <button
                        type="button"
                        draggable={false}
                        onPointerDown={(
                          event: PointerEvent<HTMLButtonElement>,
                        ) => {
                          if (event.button !== 0) return;
                          dragArmedRef.current = idx;
                        }}
                        onPointerUp={() => {
                          dragArmedRef.current = null;
                        }}
                        onPointerCancel={() => {
                          dragArmedRef.current = null;
                        }}
                        onClick={(event) => event.preventDefault()}
                        aria-label={t("tracklist.dragReorderAria", {
                          name: track.name,
                        })}
                        title={t("tracklist.dragReorderTitle")}
                        className="absolute inset-0 flex items-center justify-center rounded-md opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-grab active:cursor-grabbing transition-opacity duration-150"
                        style={{ color: "var(--text-tertiary)" }}
                      >
                        <GripVertical className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </>
                )}
              </div>

              {/* Cover (playlist mode only) + Title + Artist */}
              <div className="flex items-center gap-3 min-w-0">
                {!isAlbumMode && (
                  <button
                    type="button"
                    onClick={handlePlayClick}
                    aria-label={
                      isCurrent && isPlaying
                        ? t("common.pauseTrack", { name: track.name })
                        : t("common.playTrack", { name: track.name })
                    }
                    className="am-pressable am-cover-hairline relative w-[42px] h-[42px] rounded-[7px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_2px_8px_-2px_rgba(0,0,0,0.22)] cursor-pointer"
                  >
                    <img
                      src={resizeCover(track.album.picUrl, 100)}
                      alt=""
                      loading="lazy"
                      className="w-full h-full object-cover"
                    />

                    {/* Playing equalizer mask (visible when active & not hovered) */}
                    {isCurrent && isPlaying && (
                      <div className="absolute inset-0 bg-black/45 flex items-center justify-center group-hover:opacity-0 transition-opacity duration-150">
                        <div className="flex items-end gap-[2.5px] h-3.5">
                          <span
                            className="w-[3px] h-full rounded-full bg-white am-eq-bar"
                            style={{ animationDelay: "0ms" }}
                          />
                          <span
                            className="w-[3px] h-full rounded-full bg-white am-eq-bar"
                            style={{ animationDelay: "220ms" }}
                          />
                          <span
                            className="w-[3px] h-full rounded-full bg-white am-eq-bar"
                            style={{ animationDelay: "420ms" }}
                          />
                        </div>
                      </div>
                    )}

                    {/* Hover play/pause overlay directly over artwork (Apple Music signature) */}
                    <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 flex items-center justify-center text-white">
                      {isCurrent && isPlaying ? (
                        <AmPauseIcon className="w-4 h-4" />
                      ) : (
                        <AmPlayIcon className="w-4 h-4 ml-0.5" />
                      )}
                    </div>
                  </button>
                )}

                <div className="min-w-0 flex-1">
                  <div
                    className="text-[14px] font-medium tracking-[-0.01em] truncate leading-snug"
                    style={{
                      color: isCurrent
                        ? "var(--accent)"
                        : "var(--text-primary)",
                    }}
                  >
                    {track.name}
                  </div>
                  <div
                    className="text-[12.5px] truncate flex items-center gap-2 mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <ArtistLinks
                      artists={track.artists}
                      className="truncate"
                    />
                    {showReason && track.reason && (
                      <span
                        className="truncate text-[11.5px]"
                        style={{ color: "var(--text-tertiary)" }}
                      >
                        {track.reason}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* Album (clickable to AlbumView) */}
              {!effectiveHideAlbum && (
                <div
                  className="text-[13px] truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {track.album.id > 0 ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setRoute({ kind: "album", id: track.album.id });
                      }}
                      className="max-w-full truncate text-left hover:text-[var(--text-primary)] transition-colors duration-150 cursor-pointer"
                    >
                      {track.album.name}
                    </button>
                  ) : (
                    <span>{track.album.name}</span>
                  )}
                </div>
              )}

              {/* Actions + More Menu + Duration */}
              <div className="flex items-center justify-end gap-0.5">
                {!local && (
                  <button
                    type="button"
                    onClick={() => void toggleLike(track.id)}
                    aria-label={liked ? t("common.unlike") : t("common.like")}
                    className={`am-pressable w-7 h-7 rounded-full flex items-center justify-center transition-opacity duration-150 hover:bg-[var(--bg-hover)] cursor-pointer ${
                      liked
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                    }`}
                    style={{
                      color: liked ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    <Heart
                      className="w-3.5 h-3.5"
                      fill={liked ? "currentColor" : "none"}
                    />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => playNextInQueue(track)}
                  aria-label={t("menu.playNext")}
                  title={t("menu.playNext")}
                  className="am-pressable w-7 h-7 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ListPlus className="w-3.5 h-3.5" />
                </button>
                {!local && (
                  <button
                    type="button"
                    onClick={() => setAddToPlaylistTrack(track)}
                    aria-label={t("menu.addToPlaylist")}
                    title={t("menu.addToPlaylist")}
                    className="am-pressable w-7 h-7 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    openTrackMenu({
                      x: rect.right,
                      y: rect.bottom + 4,
                      track,
                      tracks,
                      trackIndex: idx,
                      playbackMode,
                      onRemoveFromPlaylist: onRemoveFromPlaylist
                        ? () => onRemoveFromPlaylist(track)
                        : undefined,
                    });
                  }}
                  aria-label={t("common.moreActions")}
                  title={t("common.moreActions")}
                  className="am-pressable w-7 h-7 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <MoreHorizontal className="w-3.5 h-3.5" />
                </button>
                <span
                  className="text-[12.5px] tabular-nums w-10 text-right pr-1"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {formatDuration(track.durationMs)}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
