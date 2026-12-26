import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  GripVertical,
  Heart,
  ListPlus,
  MoreHorizontal,
  Plus,
} from "lucide-react";
import { useI18n } from "../i18n";
import {
  DRAG_GHOST_DRAG_SCALE,
  DRAG_GHOST_SETTLED_SHADOW,
  DRAG_GHOST_SETTLE_MS,
  DRAG_GHOST_SHADOW,
  createDragGhost,
} from "../lib/dragGhost";
import { formatDuration, resizeCover } from "../lib/format";
import { MOTION_EASE, prefersReducedMotion } from "../lib/motion";
import { getTrackUid, isAmTrack, isLocalTrack, isQqTrack } from "../lib/track";
import { scrollToTopAsync, withTrackOrigin } from "../lib/trackOrigin";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type {
  LocateTrackRequest,
  PlaySourceContext,
  Track,
  TrackOrigin,
} from "../types/music";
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
  /** Optional explicit NetEase playback source context (e.g. album or dailySongRecommend) */
  playSource?: PlaySourceContext | null;
  /** Per-track source origin recorded when songs are played or queued from this list */
  trackOrigin?: TrackOrigin | null;
  /** Pending "定位到来源" locate request targeting a track inside this list */
  locateRequest?: LocateTrackRequest | null;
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
  /** Insertion point, 0..tracks.length, recomputed on every pointer sample. */
  slot: number;
  /** Index the rows are currently displaced for (-1 = still in their real order). */
  displaced: number;
  /** Fixed row pitch cached at pointer-down (56+2 playlist / 48+2 album). */
  rowHeight: number;
  stride: number;
  /** List container top in viewport coordinates at pointer-down. */
  listTop: number;
  scroller: HTMLElement | null;
  scrollTop: number;
  raf: number;
  /** Floating copy of the row that the gesture carries under the pointer. */
  ghost: HTMLElement | null;
  /** Viewport top the ghost was lifted from; its left/top are already fixed at the row rect. */
  ghostTop: number;
}

const ROW_GAP = 2;
const ROW_OVERSCAN = 24;

export const TrackList = memo(function TrackList({
  tracks,
  showReason = false,
  hideAlbum = false,
  variant = "playlist",
  sourcePlaylistId = null,
  playSource = null,
  trackOrigin = null,
  locateRequest = null,
  mode = "ncm",
  playbackMode = "replace",
  reorderable = false,
  onReorder,
  onRemoveFromPlaylist,
}: TrackListProps) {
  const { t, locale } = useI18n();
  const activeTrackUid = usePlayerStore((s) =>
    getTrackUid(s.queue[s.currentIndex]),
  );
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);
  const playTrackAfterCurrent = usePlayerStore(
    (s) => s.playTrackAfterCurrent,
  );

  const likedIds = useAuthStore((s) => s.likedIds);
  const qqLikedMids = useAuthStore((s) => s.qqLikedMids);
  const amLikedIds = useAuthStore((s) => s.amLikedIds);
  const toggleLikeTrack = useAuthStore((s) => s.toggleLikeTrack);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const setRoute = useUiStore((s) => s.setRoute);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);
  const listRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  /** Pending settle timer, and the copy it is still flying. Held outside the session because the
   *  session is dropped the moment the pointer is released. */
  const settleRef = useRef<number | null>(null);
  const flyingRef = useRef<HTMLElement | null>(null);
  const settleAnimRef = useRef<Animation | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [highlightedRow, setHighlightedRow] = useState<{
    index: number;
    nonce: number;
  } | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const handledLocateNonceRef = useRef<number>(0);
  const locateRunIdRef = useRef<number>(0);

  const isAlbumMode = variant === "album";
  const rowHeight = isAlbumMode ? 48 : 56;
  const rowStride = rowHeight + ROW_GAP;
  const tracksLengthRef = useRef(tracks.length);
  tracksLengthRef.current = tracks.length;
  /** Mounted row elements by logical index — windowed rendering keeps this tiny (≈30). */
  const rowElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const scrollerRef = useRef<HTMLElement | null>(null);
  const [rowRange, setRowRange] = useState(() => ({
    start: 0,
    end: Math.min(tracks.length, 24),
  }));
  const rowRangeRef = useRef(rowRange);
  /** Exact React elements for rendered rows, reused while only the scroll window
   *  changes so React skips reconciling/render work for rows that stay mounted. */
  const rowCacheRef = useRef<Map<number, ReactNode>>(new Map());
  const rowDepsRef = useRef<unknown[] | null>(null);

  const playTrackAt = (index: number) => {
    if (playbackMode === "insert-next") {
      playTrackAfterCurrent(tracks[index], trackOrigin);
    } else {
      playTrackList(
        tracks,
        index,
        false,
        sourcePlaylistId,
        playSource,
        trackOrigin,
      );
    }
  };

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
   * Rows are a fixed pitch and only the visible slice is in the DOM, so the insertion
   * slot is derived arithmetically from the pointer's content-space Y: no per-row
   * hit test and no full-list DOM to measure. */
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
  const applySlotTransforms = (session: DragSession) => {
    const target = session.displaced;
    for (const [i, el] of rowElsRef.current) {
      let delta = 0;
      // The grabbed row becomes the hollow placeholder in the destination slot, exactly like the
      // queue drag: the neighbours slide over the box it left behind.
      if (i === session.index) delta = target - session.index;
      else if (i < session.index && i >= target) delta = 1;
      else if (i > session.index && i <= target) delta = -1;
      el.style.transform =
        delta === 0 ? "" : `translateY(${delta * session.stride}px)`;
    }
  };

  const placeSlot = (session: DragSession, slot: number) => {
    // The grabbed row is still in the list, so a downward slot loses one position.
    const target = slot > session.index ? slot - 1 : slot;
    if (target === session.displaced) return;
    session.displaced = target;
    applySlotTransforms(session);
  };

  /** Insertion slot from the pointer's Y: the number of row midpoints above it. */
  const resolveSlot = (session: DragSession) => {
    // Rows stay at a fixed pitch; scrolling up (scrollTop grows) lifts them on screen.
    const scrolled = session.scroller
      ? session.scroller.scrollTop - session.scrollTop
      : 0;
    const localY = session.lastY - (session.listTop - scrolled);
    const slot = Math.max(
      0,
      Math.min(
        tracksLengthRef.current,
        Math.ceil((localY - session.rowHeight / 2) / session.stride),
      ),
    );
    session.slot = slot;
    placeSlot(session, slot);
  };

  /** Lift the row into the shared frosted copy used by the queue drag (see `createDragGhost`). */
  const liftRow = (el: HTMLElement, isCurrent: boolean) => {
    const rect = el.getBoundingClientRect();
    // The copy mounts inside the app's workspace, not on `<body>`: the root is an isolated
    // stacking context, so a body child would outrank the queue drawer and immersive overlay.
    const host =
      listRef.current?.closest<HTMLElement>("[data-app-workspace]") ??
      document.body;
    return createDragGhost(el, rect, {
      host,
      zIndex: 20,
      isCurrent,
      stripAttributes: ["data-row-index"],
    });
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
      session.listTop +
      index * session.stride -
      scrolled +
      (reorder ? (target - index) * session.stride : 0);

    const finish = () => {
      if (settleRef.current !== null) {
        window.clearTimeout(settleRef.current);
        settleRef.current = null;
      }
      settleAnimRef.current = null;
      flyingRef.current = null;
      ghost?.remove();
      document.body.classList.remove("am-queue-dragging");
      // Drop the slot transition together with the transforms: if the rows were allowed to glide
      // back while React re-orders them, the committed list would visibly travel twice.
      listRef.current?.removeAttribute("data-reordering");
      for (const el of rowElsRef.current.values()) el.style.transform = "";
      setDragIndex(null);
      if (reorder) onReorder?.(index, target);
    };

    if (!ghost || prefersReducedMotion()) {
      finish();
      return;
    }
    // Same drop glide as the queue drag: the copy seats itself in the slot, its shadow hands off
    // to the resting row's, then the copy fades out as the real row is committed underneath.
    const dx = 0;
    const dy = landingY - session.ghostTop;
    const fromTransform =
      ghost.style.transform ||
      `translate3d(0, 0, 0) scale(${DRAG_GHOST_DRAG_SCALE})`;
    ghost.style.transition = "none";
    const animation = ghost.animate(
      [
        {
          transform: fromTransform,
          boxShadow: DRAG_GHOST_SHADOW,
          opacity: 0.98,
          offset: 0,
          easing: MOTION_EASE.emphasized,
        },
        {
          transform: `translate3d(${dx}px, ${dy}px, 0) scale(1)`,
          boxShadow: DRAG_GHOST_SETTLED_SHADOW,
          opacity: 0.98,
          offset: 0.72,
          easing: "linear",
        },
        {
          transform: `translate3d(${dx}px, ${dy}px, 0) scale(1)`,
          boxShadow: DRAG_GHOST_SETTLED_SHADOW,
          opacity: 0,
          offset: 1,
        },
      ],
      {
        duration: DRAG_GHOST_SETTLE_MS,
        easing: MOTION_EASE.emphasized,
      },
    );
    settleAnimRef.current = animation;
    let completed = false;
    const complete = () => {
      if (completed) return;
      completed = true;
      finish();
    };
    animation.addEventListener("finish", complete, { once: true });
    flyingRef.current = ghost;
    settleRef.current = window.setTimeout(
      complete,
      DRAG_GHOST_SETTLE_MS + 80,
    );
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
    if (tracksLengthRef.current === 0) return;
    // Also stops text selection and the native image/link drag from taking over.
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const scroller =
      scrollerRef.current ?? findScroller(list) ?? list.closest<HTMLElement>("[data-app-scroll]");
    const listRect = list.getBoundingClientRect();
    dragRef.current = {
      index,
      pointerId: event.pointerId,
      startY: event.clientY,
      lastY: event.clientY,
      moved: false,
      slot: index,
      displaced: index,
      rowHeight,
      stride: rowStride,
      listTop: listRect.top,
      scroller,
      scrollTop: scroller?.scrollTop ?? 0,
      raf: requestAnimationFrame(autoScrollTick),
      ghost: null,
      ghostTop: 0,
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
      const el =
        rowElsRef.current.get(session.index) ??
        listRef.current?.querySelector<HTMLElement>(
          `[data-row-index="${session.index}"]`,
        );
      if (el) {
        const rect = el.getBoundingClientRect();
        session.ghost = liftRow(
          el,
          getTrackUid(tracks[session.index]) === activeTrackUid,
        );
        session.ghostTop = rect.top;
      }
      document.body.classList.add("am-queue-dragging");
      // Set the reorder attribute synchronously so the neighbours' transform transition is already
      // active when the very first slot displacement is written below.
      listRef.current?.setAttribute("data-reordering", "true");
      setDragIndex(session.index);
    }
    if (session.ghost) {
      session.ghost.style.transition = "none";
      const dy = event.clientY - session.startY;
      session.ghost.style.transform = `translate3d(0, ${dy}px, 0) scale(${DRAG_GHOST_DRAG_SCALE})`;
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
      const active = dragRef.current;
      if (active) {
        dragRef.current = null;
        if (active.raf) cancelAnimationFrame(active.raf);
        active.ghost?.remove();
      }
      if (settleRef.current !== null) {
        window.clearTimeout(settleRef.current);
        settleRef.current = null;
      }
      settleAnimRef.current?.cancel();
      settleAnimRef.current = null;
      flyingRef.current?.remove();
      flyingRef.current = null;
      document.body.classList.remove("am-queue-dragging");
    },
    [],
  );

  // ---- Windowed rows ---------------------------------------------------------
  // A 1–2k row playlist used to mount every row in the DOM; even with
  // content-visibility:auto the browser still paid IntersectionObserver, style,
  // hit-test and layerize work for all of them on every scroll frame. Rows are a
  // fixed pitch, so only the visible slice (plus overscan) is mounted now.
  const updateRowRange = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    const scroller =
      scrollerRef.current ??
      findScroller(list) ??
      list.closest<HTMLElement>("[data-app-scroll]");
    scrollerRef.current = scroller;
    const n = tracksLengthRef.current;
    if (n === 0) {
      const prev = rowRangeRef.current;
      if (prev.start !== 0 || prev.end !== 0) {
        const next = { start: 0, end: 0 };
        rowRangeRef.current = next;
        setRowRange(next);
      }
      return;
    }
    const listRect = list.getBoundingClientRect();
    let viewTop: number;
    let viewportH: number;
    if (scroller) {
      const scrollerRect = scroller.getBoundingClientRect();
      viewTop = scrollerRect.top - listRect.top;
      viewportH = scroller.clientHeight;
    } else {
      viewTop = -listRect.top;
      viewportH = window.innerHeight;
    }
    // Only re-window once the visible span comes within a couple of rows of the
    // mounted slice's edge; recomputing every row would re-render React on every
    // ~58px of scroll (~20 commits/s), which showed up as 60ms frame spikes.
    const firstVisible = Math.max(0, Math.floor(viewTop / rowStride));
    const lastVisible = Math.min(
      n,
      Math.ceil((viewTop + viewportH) / rowStride),
    );
    const prev = rowRangeRef.current;
    if (
      (prev.start === 0 && prev.end === n) ||
      (prev.end > prev.start &&
        firstVisible >= prev.start + 3 &&
        lastVisible <= prev.end - 3)
    ) {
      return;
    }
    const start = Math.max(0, firstVisible - ROW_OVERSCAN);
    const end = Math.min(n, lastVisible + ROW_OVERSCAN);
    if (prev.start !== start || prev.end !== end) {
      const next = { start, end };
      rowRangeRef.current = next;
      setRowRange(next);
    }
  }, [rowStride]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const scroller =
      scrollerRef.current ??
      findScroller(list) ??
      list.closest<HTMLElement>("[data-app-scroll]");
    scrollerRef.current = scroller;
    updateRowRange();
    const raf = requestAnimationFrame(updateRowRange);
    const onScroll = () => updateRowRange();
    if (scroller) scroller.addEventListener("scroll", onScroll, { passive: true });
    const onResize = () => updateRowRange();
    window.addEventListener("resize", onResize);
    window.addEventListener("am:scroll-restored", onResize);
    const ro = new ResizeObserver(onResize);
    if (scroller) ro.observe(scroller);
    const content = scroller?.firstElementChild;
    if (content) ro.observe(content);
    ro.observe(list);
    return () => {
      cancelAnimationFrame(raf);
      if (scroller) scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("am:scroll-restored", onResize);
      ro.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [updateRowRange, tracks.length, rowStride]);

  // Rows that mount mid-drag (auto-scroll) need the slot displacement applied to
  // their fresh DOM node; mounted rows keep their imperative transform otherwise.
  useLayoutEffect(() => {
    const session = dragRef.current;
    if (session) applySlotTransforms(session);
  }, [rowRange.start, rowRange.end]);

  // Invalidate any in-flight scroll promise / highlight timer on real unmount.
  useEffect(
    () => () => {
      locateRunIdRef.current += 1;
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
    },
    [],
  );

  // Locate a target track inside this (virtualized) list: compute its exact
  // vertical center in the main scroller, smoothly scroll there, await scroll
  // completion, ensure the virtual window mounts the row, then flash once.
  //
  // StrictMode-safe: do NOT mark `handledLocateNonceRef` or clear `pendingLocate`
  // synchronously before the animation frame fires, otherwise React 19 StrictMode's
  // mount→cleanup→remount cycle cancels the first RAF and skips the second.
  useEffect(() => {
    if (!locateRequest || !locateRequest.shouldCenter) return;
    if (handledLocateNonceRef.current === locateRequest.nonce) return;

    let targetIdx = tracks.findIndex(
      (tr) => getTrackUid(tr) === locateRequest.trackUid,
    );
    if (targetIdx < 0) {
      targetIdx = tracks.findIndex((tr) => tr.id === locateRequest.trackId);
    }
    if (targetIdx < 0) return;

    const locateNonce = locateRequest.nonce;
    let rafCancelled = false;
    const raf = requestAnimationFrame(() => {
      if (rafCancelled) return;
      if (handledLocateNonceRef.current === locateNonce) return;
      const list = listRef.current;
      if (!list) return;
      const scroller =
        scrollerRef.current ??
        findScroller(list) ??
        list.closest<HTMLElement>("[data-app-scroll='true']") ??
        document.querySelector<HTMLElement>("[data-app-scroll='true']");
      if (!scroller) return;
      scrollerRef.current = scroller;

      handledLocateNonceRef.current = locateNonce;
      useUiStore.getState().clearPendingLocate(locateNonce);

      const runId = ++locateRunIdRef.current;
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      setHighlightedRow(null);

      const computeCenterScrollTop = () => {
        const scrollerRect = scroller.getBoundingClientRect();
        const listRect = list.getBoundingClientRect();
        const listTopInScroller =
          listRect.top - scrollerRect.top + scroller.scrollTop;
        const rowCenterInScroller =
          listTopInScroller + targetIdx * rowStride + rowHeight / 2;
        const maxScroll = Math.max(
          0,
          scroller.scrollHeight - scroller.clientHeight,
        );
        return Math.max(
          0,
          Math.min(
            maxScroll,
            Math.round(rowCenterInScroller - scroller.clientHeight / 2),
          ),
        );
      };

      const targetScrollTop = computeCenterScrollTop();
      const behavior: ScrollBehavior = prefersReducedMotion()
        ? "auto"
        : "smooth";

      void scrollToTopAsync(scroller, targetScrollTop, behavior).then(() => {
        if (locateRunIdRef.current !== runId) return;
        const correctedTop = computeCenterScrollTop();
        if (Math.abs(scroller.scrollTop - correctedTop) > 4) {
          scroller.scrollTop = correctedTop;
        }
        updateRowRange();
        setHighlightedRow({ index: targetIdx, nonce: locateNonce });
        highlightTimerRef.current = window.setTimeout(() => {
          highlightTimerRef.current = null;
          setHighlightedRow((prev) =>
            prev && prev.nonce === locateNonce ? null : prev,
          );
        }, 1550);
      });
    });

    return () => {
      rafCancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [locateRequest, tracks, rowHeight, rowStride, updateRowRange]);

  // Any state that a row's JSX closes over invalidates the element cache; a pure
  // scroll-window shift keeps every already-mounted row's element identical.
  const rowDeps = [
    tracks,
    activeTrackUid,
    isPlaying,
    likedIds,
    qqLikedMids,
    amLikedIds,
    canReorder,
    dragIndex,
    highlightedRow?.index ?? -1,
    highlightedRow?.nonce ?? 0,
    onReorder,
    onRemoveFromPlaylist,
    playbackMode,
    mode,
    variant,
    hideAlbum,
    showReason,
    sourcePlaylistId,
    playSource?.type ?? null,
    playSource?.id ?? null,
    trackOrigin,
    rowStride,
    locale,
    playTrackList,
    togglePlay,
    playNextInQueue,
    playTrackAfterCurrent,
    setAddToPlaylistTrack,
    setRoute,
    openTrackMenu,
    toggleLikeTrack,
  ];
  const prevRowDeps = rowDepsRef.current;
  if (
    prevRowDeps === null ||
    prevRowDeps.length !== rowDeps.length ||
    rowDeps.some((value, index) => value !== prevRowDeps[index])
  ) {
    rowDepsRef.current = rowDeps;
    rowCacheRef.current.clear();
  }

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

  const sliceStart = Math.max(0, Math.min(rowRange.start, tracks.length));
  const sliceEnd = Math.max(sliceStart, Math.min(rowRange.end, tracks.length));
  const visibleTracks = tracks.slice(sliceStart, sliceEnd);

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

      {/* Apple Music Zebra Rows (no heavy dividers, artwork hover play mask).
          Only the visible slice is mounted; absolute rows keep the same fixed pitch. */}
      <div
        className="relative w-full"
        ref={listRef}
        data-reordering={dragIndex !== null ? "true" : undefined}
        style={{ height: Math.max(0, tracks.length * rowStride - ROW_GAP) }}
      >
        {visibleTracks.map((track, offset) => {
          const idx = sliceStart + offset;
          const cached = rowCacheRef.current.get(idx);
          if (cached) return cached;
          const isCurrent = getTrackUid(track) === activeTrackUid;
          const local = mode === "local" || isLocalTrack(track);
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

          const handlePlayClick = () => {
            if (isCurrent) {
              togglePlay();
            } else {
              playTrackAt(idx);
            }
          };

          const element = (
            <div
              key={`${track.id}-${idx}`}
              ref={(el) => {
                if (el) rowElsRef.current.set(idx, el);
                else rowElsRef.current.delete(idx);
              }}
              data-row-index={idx}
              style={{
                position: "absolute",
                left: 0,
                right: 0,
                top: idx * rowStride,
                height: rowHeight,
              }}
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
                  track: withTrackOrigin(track, trackOrigin),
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
              className={`am-track-row group grid ${gridCols} gap-3 items-center px-3.5 ${
                isAlbumMode ? "h-[48px]" : "h-[56px]"
              } rounded-[14px] transition-colors duration-150 ${
                isCurrent
                  ? "bg-[var(--bg-active)]"
                  : `${
                      idx % 2 === 1 ? "bg-[var(--bg-zebra)]" : ""
                    } hover:bg-[var(--bg-hover)]`
              } ${dragIndex === idx ? "am-queue-drag-placeholder" : ""} ${
                highlightedRow?.index === idx ? "am-track-row-locate-flash" : ""
              }`}
            >
              {/* Track Index (in Album mode: swaps to Apple Music play button on hover) */}
              <div className="relative flex items-center justify-center h-8">
                {isAlbumMode ? (
                  <>
                    <div
                      className={`flex items-center justify-center transition-opacity duration-150 group-hover:opacity-0 group-focus-within:opacity-0`}
                    >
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
                    className="am-pressable am-cover-btn am-cover-hairline relative w-[42px] h-[42px] rounded-[7px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_2px_8px_-2px_rgba(0,0,0,0.22)] cursor-pointer"
                  >
                    <img
                      src={resizeCover(track.album.picUrl, 100)}
                      alt=""
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover"
                    />

                    {/* Hover play/pause overlay directly over artwork (Apple Music signature).
                        Keyboard focus is handled by `.am-cover-btn:focus-visible` rather
                        than group-focus-within so mouse clicks do not pin the overlay after
                        the pointer leaves the row. */}
                    <div className="am-cover-play absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center text-white">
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
                      source={track.source}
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
                  {am ? (
                    track.album.mid ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRoute({
                            kind: "album",
                            id: track.album.id,
                            source: "am",
                            mid: track.album.mid,
                          });
                        }}
                        className="max-w-full truncate text-left hover:text-[var(--text-primary)] transition-colors duration-150 cursor-pointer"
                      >
                        {track.album.name}
                      </button>
                    ) : (
                      <span>{track.album.name}</span>
                    )
                  ) : qq ? (
                    track.album.mid ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setRoute({
                            kind: "album",
                            id: track.album.id,
                            source: "qq",
                            mid: track.album.mid,
                          });
                        }}
                        className="max-w-full truncate text-left hover:text-[var(--text-primary)] transition-colors duration-150 cursor-pointer"
                      >
                        {track.album.name}
                      </button>
                    ) : (
                      <span>{track.album.name}</span>
                    )
                  ) : track.album.id > 0 ? (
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
                    onClick={() => void toggleLikeTrack(track)}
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
                  onClick={() => playNextInQueue(track, trackOrigin)}
                  aria-label={t("menu.playNext")}
                  data-tooltip={t("menu.playNext")}
                  className="am-pressable w-7 h-7 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity duration-150 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ListPlus className="w-3.5 h-3.5" />
                </button>
                {!local && !qq && !am && (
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
                      track: withTrackOrigin(track, trackOrigin),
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
          rowCacheRef.current.set(idx, element);
          return element;
        })}
      </div>
    </div>
  );
});
