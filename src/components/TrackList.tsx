import {
  memo,
  useEffect,
  useRef,
  useState,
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

/** One in-flight grab from the row handle. See the reorder block inside `TrackList`. */
interface DragSession {
  index: number;
  pointerId: number;
  startY: number;
  lastY: number;
  moved: boolean;
  /** Insertion point, 0..rows.length, recomputed on every pointer sample. */
  slot: number;
  /** Row geometry cached at pointer-down (viewport coordinates, unscrolled). */
  rows: { top: number; height: number }[];
  /** Uniform row pitch: row height plus the 2px `space-y-0.5` gap. */
  stride: number;
  /** Row elements, so the empty slot can be moved without re-rendering the list. */
  els: HTMLElement[];
  /** Index the rows are currently displaced for (-1 = still in their real order). */
  displaced: number;
  scroller: HTMLElement | null;
  scrollTop: number;
  raf: number;
  /** Floating copy of the row that the gesture carries under the pointer. */
  ghost: HTMLElement | null;
  /** Viewport position the ghost was lifted from, kept as the origin of its transform. */
  ghostX: number;
  ghostY: number;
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
  const activeTrackId = usePlayerStore(
    (s) => s.queue[s.currentIndex]?.id ?? null,
  );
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
  const listRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  /** Pending settle timer, and the copy it is still flying. Held outside the session because the
   *  session is dropped the moment the pointer is released. */
  const settleRef = useRef<number | null>(null);
  const flyingRef = useRef<HTMLElement | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);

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

  /* Reordering is a pointer gesture, not an HTML5 drag.
   *
   * The rows used to be `draggable` with `dragstart`/`dragover`/`drop` handlers. That never
   * fires in the app: on Windows, Tauri registers its own window-level drop target (the
   * `dragDropEnabled` default) on the WebView2 side, and the webview stops delivering HTML5
   * drag events to the page — the handle armed itself, the browser never started a drag, and
   * nothing happened. Pointer events are unaffected by that, work identically in the browser
   * preview, and let us decide the drop target from the pointer itself instead of from
   * `dataTransfer` bookkeeping.
   *
   * The session caches every row's rect once, at pointer-down. Rows never move while dragging
   * (no live reorder), so the only thing that can change their positions is the list scrolling —
   * which is folded back in as `scrollTop - scrollTopAtStart`. That keeps the hit test O(rows)
   * arithmetic per pointermove instead of O(rows) layout reads. */

  const measureRows = (): {
    rows: { top: number; height: number }[];
    els: HTMLElement[];
    stride: number;
  } => {
    const list = listRef.current;
    if (!list) return { rows: [], els: [], stride: 58 };
    const els = Array.from(list.children) as HTMLElement[];
    const rows = els.map((child) => {
      const rect = child.getBoundingClientRect();
      return { top: rect.top, height: rect.height };
    });
    const stride =
      rows.length > 1
        ? Math.round(rows[1].top - rows[0].top)
        : (rows[0]?.height ?? 56) + 2;
    return { rows, els, stride };
  };

  const findScroller = (start: HTMLElement | null) => {
    let el: HTMLElement | null = start?.parentElement ?? null;
    while (el && el !== document.body) {
      const style = getComputedStyle(el);
      if (
        /(auto|scroll)/.test(style.overflowY) &&
        el.scrollHeight > el.clientHeight + 1
      ) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  };

  /** Open the drop slot by sliding the rest of the list one row over and closing the gap the
   *  grabbed row left behind. Nothing is drawn on top of the list: the destination is shown by
   *  the emptiness it makes, so the pointer can sit inside the slot it is about to fill.
   *
   *  Only the rows *between* the origin and the target move, which keeps the operation to one
   *  transform per row and no re-render — the DOM order stays put until the drop is committed. */
  const placeSlot = (session: DragSession, slot: number) => {
    // The grabbed row is still in the list, so a downward slot loses one position.
    const target = slot > session.index ? slot - 1 : slot;
    if (target === session.displaced) return;
    session.displaced = target;
    session.els.forEach((el, i) => {
      let delta = 0;
      if (i < session.index && i >= target) delta = 1;
      else if (i > session.index && i <= target) delta = -1;
      el.style.transform =
        delta === 0 ? "" : `translateY(${delta * session.stride}px)`;
    });
  };

  /** Insertion slot from the pointer's Y: the number of row midpoints above it. */
  const resolveSlot = (session: DragSession) => {
    // Rows were measured before the drag; scrolling up (scrollTop grows) lifts them on screen.
    const scrolled = session.scroller
      ? session.scroller.scrollTop - session.scrollTop
      : 0;
    let slot = 0;
    for (const row of session.rows) {
      if (session.lastY > row.top - scrolled + row.height / 2) slot += 1;
    }
    session.slot = slot;
    placeSlot(session, slot);
  };

  /** Lift a copy of the row so the gesture carries the whole row, exactly as it reads in the
   *  list, instead of a floating caret. Cloning the node keeps that fidelity for free — the
   *  copy is inert (no pointer events, hidden from assistive tech) and is thrown away on drop.
   *
   *  The copy is painted with the *hover* of the row it came from, not with a card colour: a
   *  lifted row that is a different shade from the one the pointer was over reads as another
   *  object being dragged around. Those hover tints are translucent (`--bg-hover`, and the
   *  accent wash `--bg-active` on the playing row), so they are layered over the window colour
   *  the list itself sits on — otherwise the rows underneath would show through the copy. */
  const liftRow = (el: HTMLElement, isCurrent: boolean) => {
    const rect = el.getBoundingClientRect();
    const radius = getComputedStyle(el).borderRadius || "14px";
    const tint = isCurrent ? "var(--bg-active)" : "var(--bg-hover)";
    const ghost = el.cloneNode(true) as HTMLElement;
    ghost.setAttribute("data-reorder-ghost", "true");
    ghost.setAttribute("aria-hidden", "true");
    // `inert` keeps the copy out of the tab order and off the click path entirely.
    ghost.setAttribute("inert", "");
    ghost.removeAttribute("data-dragging");
    ghost.style.cssText = [
      "position:fixed",
      "left:0",
      "top:0",
      "margin:0",
      `width:${rect.width}px`,
      `height:${rect.height}px`,
      "pointer-events:none",
      // Below the floating dock and side panels, above the list and bottom veil.
      "z-index:20",
      `border-radius:${radius}`,
      "background-color:var(--bg-window)",
      `background-image:linear-gradient(${tint},${tint})`,
      "box-shadow:0 18px 38px -14px rgba(0,0,0,0.46), 0 4px 12px -5px rgba(0,0,0,0.3)",
      "will-change:transform",
      `transform:translate3d(${rect.left}px, ${rect.top}px, 0) scale(1.012)`,
    ].join(";");
    // **The copy mounts inside the app's workspace, not on `<body>`.**
    //
    //  The root app div carries `isolate`, i.e. `isolation: isolate`, which makes it a stacking
    //  context. A copy parented to `<body>` is a *sibling* of that context, so any positive
    //  `z-index` on it outranks the whole app — the queue drawer (`z-40`) and the immersive
    //  overlay (`z-50`) are all trapped one level down and can never paint over it, which is
    //  exactly the "dragged song floats on top of the panel" bug. Mounting the copy inside the
    //  workspace puts it back in the same context as those panels, where the numbers mean what
    //  they say and the copy can slide under them.
    const host =
      listRef.current?.closest<HTMLElement>("[data-app-workspace]") ??
      document.body;
    host.appendChild(ghost);
    return ghost;
  };

  /** Keeps a long list reachable: scrolling while the pointer parks near either edge. */
  const autoScrollTick = () => {
    const session = dragRef.current;
    if (!session) return;
    const scroller = session.scroller;
    if (scroller) {
      const rect = scroller.getBoundingClientRect();
      const band = 64;
      const fromTop = session.lastY - rect.top;
      const fromBottom = rect.bottom - session.lastY;
      let delta = 0;
      if (fromTop < band) delta = -Math.ceil(((band - fromTop) / band) * 16);
      else if (fromBottom < band)
        delta = Math.ceil(((band - fromBottom) / band) * 16);
      if (delta !== 0) {
        const before = scroller.scrollTop;
        scroller.scrollTop = before + delta;
        if (scroller.scrollTop !== before) resolveSlot(session);
      }
    }
    session.raf = requestAnimationFrame(autoScrollTick);
  };

  /** Put the floating row down.
   *
   *  The drop is animated instead of instantaneous: the copy glides from wherever the pointer let
   *  go into the box the neighbours have already opened for it, and only once it has arrived is
   *  the real row revealed there and the list re-ordered underneath. Committing first would show
   *  the row in the slot while its copy is still in the air — two rows for the length of the
   *  animation. A cancel takes the same trip, back to where the row came from. */
  const stopDrag = (commit: boolean) => {
    const session = dragRef.current;
    if (!session) return;
    dragRef.current = null;
    if (session.raf) cancelAnimationFrame(session.raf);

    const { index, moved, slot, ghost } = session;
    const target = Math.max(
      0,
      Math.min(tracks.length - 1, slot > index ? slot - 1 : slot),
    );
    const reorder = commit && moved && Boolean(onReorder) && target !== index;
    // Where the emptied box ended up: the grabbed row's own top, shifted by however many rows the
    // neighbours gave way, and lifted by whatever the list scrolled during the gesture.
    const scrolled = session.scroller
      ? session.scroller.scrollTop - session.scrollTop
      : 0;
    const landingY =
      (session.rows[index]?.top ?? session.ghostY) -
      scrolled +
      (reorder ? (target - index) * session.stride : 0);

    const finish = () => {
      settleRef.current = null;
      flyingRef.current = null;
      ghost?.remove();
      // Drop the slot transition together with the transforms: if the rows were allowed to glide
      // back while React re-orders them, the committed list would visibly travel twice.
      listRef.current?.removeAttribute("data-reordering");
      for (const el of session.els) el.style.transform = "";
      setDragIndex(null);
      if (reorder) onReorder?.(index, target);
    };

    if (!ghost) {
      finish();
      return;
    }
    // Shrinking back to true size on the way in is what makes it read as the row being seated in
    // the slot rather than as a card dropped on top of the list; the shadow drops with it so the
    // elevation ends exactly where the resting row's does (i.e. none). Both layers have to be
    // zeroed rather than set to `none` — a shadow list only interpolates against a matching one.
    ghost.style.transition =
      "transform 180ms var(--ease-standard), box-shadow 180ms var(--ease-standard)";
    ghost.style.transform = `translate3d(${session.ghostX}px, ${landingY}px, 0) scale(1)`;
    ghost.style.boxShadow =
      "0 0 0 0 rgba(0,0,0,0), 0 0 0 0 rgba(0,0,0,0)";
    // A timer, not `transitionend`: a cancel that lands back on the exact pixel it started from
    // produces no transition at all, and the session would then never be torn down.
    flyingRef.current = ghost;
    settleRef.current = window.setTimeout(finish, 190);
  };

  const beginDrag = (
    event: PointerEvent<HTMLButtonElement>,
    index: number,
  ) => {
    // A grab cannot start while the previous row is still flying into its slot: the list has not
    // been re-ordered yet, so the geometry measured now would be one row out.
    if (!canReorder || event.button !== 0 || settleRef.current !== null) return;
    const list = listRef.current;
    if (!list) return;
    const { rows, els, stride } = measureRows();
    if (rows.length === 0) return;
    // Also stops text selection and the native image/link drag from taking over.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const scroller = findScroller(list);
    dragRef.current = {
      index,
      pointerId: event.pointerId,
      startY: event.clientY,
      lastY: event.clientY,
      moved: false,
      slot: index,
      rows,
      stride,
      els,
      displaced: index,
      scroller,
      scrollTop: scroller?.scrollTop ?? 0,
      raf: requestAnimationFrame(autoScrollTick),
      ghost: null,
      ghostX: 0,
      ghostY: 0,
    };
  };

  const moveDrag = (event: PointerEvent<HTMLButtonElement>) => {
    const session = dragRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    session.lastY = event.clientY;
    if (!session.moved) {
      // A click on the handle must stay a click, not a one-row jump.
      if (Math.abs(event.clientY - session.startY) < 4) return;
      session.moved = true;
      const el = session.els[session.index];
      if (el) {
        const rect = el.getBoundingClientRect();
        session.ghost = liftRow(
          el,
          tracks[session.index]?.id === activeTrackId,
        );
        session.ghostX = rect.left;
        session.ghostY = rect.top;
      }
      setDragIndex(session.index);
    }
    if (session.ghost) {
      const dy = event.clientY - session.startY;
      session.ghost.style.transform = `translate3d(${session.ghostX}px, ${
        session.ghostY + dy
      }px, 0) scale(1.012)`;
    }
    resolveSlot(session);
  };

  const endDrag = (event: PointerEvent<HTMLButtonElement>, commit: boolean) => {
    const session = dragRef.current;
    if (!session || event.pointerId !== session.pointerId) return;
    // Commit first: releasing the capture fires `lostpointercapture` synchronously, and that
    // handler has to find the session already gone instead of cancelling the drop.
    stopDrag(commit);
    if (event.currentTarget.hasPointerCapture(session.pointerId)) {
      event.currentTarget.releasePointerCapture(session.pointerId);
    }
  };

  // Escape abandons the drag without moving anything.
  useEffect(() => {
    if (dragIndex === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") stopDrag(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dragIndex]);

  // Navigating away mid-flight unmounts the list while the copy is still a child of `<body>`,
  // where nothing else would ever take it down.
  useEffect(
    () => () => {
      if (settleRef.current !== null) {
        window.clearTimeout(settleRef.current);
        settleRef.current = null;
      }
      flyingRef.current?.remove();
      flyingRef.current = null;
    },
    [],
  );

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
      <div
        className="space-y-0.5"
        ref={listRef}
        data-reordering={dragIndex !== null ? "true" : undefined}
      >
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
              }`}
            >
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
                      data-tooltip={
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
                        onPointerDown={(event) => beginDrag(event, idx)}
                        onPointerMove={moveDrag}
                        onPointerUp={(event) => endDrag(event, true)}
                        onPointerCancel={(event) => endDrag(event, false)}
                        onLostPointerCapture={() => stopDrag(false)}
                        onClick={(event) => event.preventDefault()}
                        aria-label={t("tracklist.dragReorderAria", {
                          name: track.name,
                        })}
                        data-tooltip={t("tracklist.dragReorderTitle")}
                        data-tooltip-anchor="cursor"
                        // `touch-none` hands touch presses to the pointer handlers instead of
                        // letting the list scroll underneath them.
                        className="absolute inset-0 flex items-center justify-center rounded-md opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-grab active:cursor-grabbing touch-none transition-opacity duration-150"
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
                    data-tooltip={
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

                {/* Album mode has no cover and no album column, so the title and the artist share
                    one line: name pinned to the left, artist parked against the actions so the
                    pair reads as a single credit line instead of a cramped two-storey block. */}
                <div
                  className={
                    isAlbumMode
                      ? "flex min-w-0 flex-1 items-center gap-4"
                      : "min-w-0 flex-1"
                  }
                >
                  <div
                    className={`text-[14px] font-medium tracking-[-0.01em] leading-snug ${
                      isAlbumMode ? "min-w-0 flex-1 truncate" : "truncate"
                    }`}
                    style={{
                      color: isCurrent
                        ? "var(--accent)"
                        : "var(--text-primary)",
                    }}
                  >
                    {track.name}
                  </div>
                  <div
                    className={`text-[12.5px] flex items-center gap-2 ${
                      isAlbumMode
                        ? "min-w-0 max-w-[46%] shrink-0 truncate"
                        : "truncate mt-0.5"
                    }`}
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
                  data-tooltip={liked ? t("common.unlike") : t("common.like")}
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
                  data-tooltip={t("menu.playNext")}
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
                    data-tooltip={t("menu.addToPlaylist")}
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
                  data-tooltip={t("common.moreActions")}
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
