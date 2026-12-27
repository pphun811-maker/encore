import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import type { LyricLineMouseEvent } from "@applemusic-like-lyrics/core";
import {
  LyricPlayer,
  type LyricPlayerRef,
} from "@applemusic-like-lyrics/react";
import { ChevronUp, Loader2, Trash2, X } from "lucide-react";
import { useAmllLyricDriver } from "../hooks/useAmllLyricDriver";
import { useLyricSublineExit } from "../hooks/useLyricSublineExit";
import { getLiveAudioTime } from "../hooks/useAudioEngine";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { useLongPressReorder } from "../hooks/useLongPressReorder";
import { useVirtualQueueWindow } from "../hooks/useVirtualQueueWindow";
import { useWindowVisible } from "../hooks/useWindowActivity";
import { useI18n } from "../i18n";
import { resizeCover } from "../lib/format";
import { reducedMotion } from "../lib/liquid-glass.js";
import { PLAYED_ROW_MUTED_CLASS } from "../lib/trackRowStyle";
import { manualNextBlockLength } from "../lib/manualNextQueue";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../lib/motion";
import { queueAnchorScrollTop } from "../lib/queueAnchor";
import { useFlipReorder } from "../lib/useFlipReorder";
import { useScrollEdges } from "../lib/useScrollEdges";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { Track } from "../types/music";
import { AmPauseIcon, AmPlayIcon } from "./AppleMusicIcons";
import { ArtistLinks } from "./ArtistLinks";
import { NativeAutoHideScrollbar } from "./AutoHideScrollbar";
import { GlassCloseButton } from "./GlassCloseButton";
import { LiquidGlass } from "./LiquidGlass";

// Same hairline for both section breaks (history → up next, and the manual
// 下一首 block), mirroring the immersive queue so the two lists read alike.
const QUEUE_DIVIDER_CLASS = "mx-2.5 my-1.5 h-px";
const DRAWER_ROW_HEIGHT = 56;
const DRAWER_ROW_STRIDE = 58; // 56px row + 2px gap (space-y-0.5)
const DRAWER_DIVIDER_OFFSET = 15; // 1px line + 12px vertical margin + 2px gap

// The panel hangs from a fixed top edge (60px) and leaves room for the player
// bar below, so its full height is `100vh - 172px`. The bottom bar trims that
// height down; the floor keeps the header plus a row or two of content.
const DRAWER_VERTICAL_RESERVE = 172;
// 168 × 1.4: the floor still has to fit the header and a couple of queue rows
// without squashing the list.
const DRAWER_MIN_HEIGHT = 235;

// The singing line is parked 20% down the panel (≈80% of the way up from its
// bottom edge) at the default full height. It is deliberately a viewport
// *ratio*: shrinking the panel lifts the line with the viewport, which is what
// we want — up to a point. At the 235px floor the lyric strip is only ~150px
// tall, so 20% would put the line's centre 30px from the top edge: the current
// line gets clipped and the previous one disappears. The anchor therefore never
// climbs closer than LYRIC_ANCHOR_MIN_PX to the top, which leaves a sliver of
// the previous line visible at the minimum height. The floor only engages in
// the last stretch of the drag, so the default height is untouched.
const LYRIC_ANCHOR_RATIO = 0.2;
const LYRIC_ANCHOR_MIN_PX = 44;

const DRAWER_LYRIC_PLAYER_STYLE = {
  "--amll-lp-color": "var(--text-primary)",
  "--amll-lp-font-size": "19px",
  "--amll-lp-hover-bg-color": "var(--lg-inset-bg-hover)",
  "--amll-lp-line-padding-x": "0.35em",
} as CSSProperties;


function DrawerLyrics({
  track,
  active,
}: {
  track: Track | null;
  active: boolean;
}) {
  const { t } = useI18n();
  const lyrics = usePlayerStore((s) => s.lyrics);
  const lyricsTrackId = usePlayerStore((s) => s.lyricsTrackId);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const trackNonce = usePlayerStore((s) => s.trackNonce);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const setIsPlaying = usePlayerStore((s) => s.setIsPlaying);
  const showLyricTranslation = useUiStore(
    (s) => s.settings.showLyricTranslation,
  );
  const showLyricRomaji = useUiStore((s) => s.settings.showLyricRomaji);
  const updateSettings = useUiStore((s) => s.updateSettings);
  const windowVisible = useWindowVisible();

  const lyricPlayerRef = useRef<LyricPlayerRef | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  useLyricSublineExit(viewportRef);

  // The panel's height is written straight to the DOM while dragging (no state
  // change to react to), so the lyric viewport's own ResizeObserver is what
  // keeps the anchor honest.
  const [alignPosition, setAlignPosition] = useState(LYRIC_ANCHOR_RATIO);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const height = viewport.clientHeight;
      if (height <= 0) return;
      const next = Math.min(
        Math.max(LYRIC_ANCHOR_RATIO, LYRIC_ANCHOR_MIN_PX / height),
        1,
      );
      setAlignPosition((prev) =>
        Math.abs(prev - next) < 0.0005 ? prev : next,
      );
    };
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(apply);
    };
    apply();
    const observer = new ResizeObserver(schedule);
    observer.observe(viewport);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  const lyricsMatchTrack =
    !track || lyricsTrackId === null || lyricsTrackId === track.id;
  const displayLyrics = useMemo(
    () => (lyricsMatchTrack ? structuredClone(lyrics) : []),
    [lyrics, lyricsMatchTrack],
  );
  const initialLyricTimeMs = useMemo(
    () => Math.max(0, Math.round(getLiveAudioTime() * 1000)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [displayLyrics, trackNonce],
  );
  const hasTranslation = useMemo(
    () => lyrics.some((line) => Boolean(line.translatedLyric)),
    [lyrics],
  );
  const hasRomaji = useMemo(
    () => lyrics.some((line) => Boolean(line.romanLyric)),
    [lyrics],
  );

  const { playing: lyricPlaying, wakeLyrics } = useAmllLyricDriver({
    playerRef: lyricPlayerRef,
    viewportRef,
    active: active && Boolean(track),
    windowVisible,
    isPlaying,
    hasLyrics: displayLyrics.length > 0,
    trackId: track ? trackNonce : null,
    seekNonce,
    lyricsKey: displayLyrics,
  });

  const handleLineClick = useCallback(
    (event: LyricLineMouseEvent) => {
      const targetMs = event.line.getLine()?.startTime;
      if (
        typeof targetMs !== "number" ||
        !Number.isFinite(targetMs) ||
        targetMs < 0
      ) {
        return;
      }
      const player = lyricPlayerRef.current?.lyricPlayer;
      player?.setCurrentTime(Math.round(targetMs), true);
      player?.update(0);
      seekTo(targetMs / 1000);
      if (!usePlayerStore.getState().isPlaying) setIsPlaying(true);
    },
    [seekTo, setIsPlaying],
  );

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={viewportRef}
        className="relative flex-1 min-h-0 am-lyrics-mask"
        data-show-translation={showLyricTranslation ? "true" : "false"}
        data-show-romaji={showLyricRomaji ? "true" : "false"}
        onWheel={() => {
          if (!isPlaying) wakeLyrics(2500);
        }}
        onPointerDown={() => {
          if (!isPlaying) wakeLyrics(2500);
        }}
        onTouchStart={() => {
          if (!isPlaying) wakeLyrics(2500);
        }}
      >
        {lyricsLoading ? (
          <div
            className="h-full flex items-center justify-center gap-2 text-[13px]"
            style={{ color: "var(--text-tertiary)" }}
          >
            <Loader2 className="w-4 h-4 animate-spin" />
            {t("lyrics.loading")}
          </div>
        ) : displayLyrics.length === 0 ? (
          <div
            className="h-full px-6 flex items-center justify-center text-center text-[13.5px] leading-relaxed"
            style={{ color: "var(--text-tertiary)" }}
          >
            {t("lyrics.instrumental")}
          </div>
        ) : (
          <LyricPlayer
            ref={lyricPlayerRef}
            className="w-full h-full am-amll-lyrics"
            style={DRAWER_LYRIC_PLAYER_STYLE}
            lyricLines={displayLyrics}
            currentTime={initialLyricTimeMs}
            isSeeking
            playing={lyricPlaying}
            disabled
            // 20% from the top at full height; rises with the shrinking panel
            // but stops ~44px from the top edge so the previous line stays
            // partly visible at the minimum height.
            alignPosition={alignPosition}
            alignAnchor="center"
            wordFadeWidth={0.5}
            enableSpring={!reducedMotion.matches}
            enableBlur={!reducedMotion.matches}
            enableScale={!reducedMotion.matches}
            onLyricLineClick={handleLineClick}
          />
        )}
      </div>

      {/* The translation / romaji toggles float over the bottom of the lyric
          area instead of owning a row of their own. They sit outside the masked
          viewport (a child of `.am-lyrics-mask` would be eaten by its bottom
          fade).

          Deliberately bare: no tint, no border, no backdrop frost. A backdrop
          blur under them was tried in several shapes (tinted capsule, blur-only,
          masked feather, stacked layers) and always ended up either showing a
          plate or reading as transparency, so the toggles are plain glyphs that
          let the lyrics run underneath. */}
      {!lyricsLoading &&
        displayLyrics.length > 0 &&
        (hasTranslation || hasRomaji) && (
        <div className="absolute bottom-1 right-1.5 z-30 p-1.5">
          <div className="relative flex items-center gap-0.5">
            {hasTranslation && (
              <button
                type="button"
                onClick={() => {
                  wakeLyrics(2000);
                  void updateSettings({
                    showLyricTranslation: !showLyricTranslation,
                  });
                }}
                aria-label={t("lyrics.translation")}
                aria-pressed={showLyricTranslation}
                data-tooltip={
                  showLyricTranslation
                    ? t("lyrics.hideTranslation")
                    : t("lyrics.showTranslation")
                }
                className="am-pressable w-7 h-7 rounded-full flex items-center justify-center text-[11.5px] font-semibold cursor-pointer transition-opacity duration-150 hover:opacity-80"
                style={{
                  color: showLyricTranslation
                    ? "var(--accent)"
                    : "var(--text-tertiary)",
                }}
              >
                {t("lyrics.translationBadge")}
              </button>
            )}
            {hasRomaji && (
              <button
                type="button"
                onClick={() => {
                  wakeLyrics(2000);
                  void updateSettings({
                    showLyricRomaji: !showLyricRomaji,
                  });
                }}
                aria-label={t("lyrics.romaji")}
                aria-pressed={showLyricRomaji}
                data-tooltip={
                  showLyricRomaji
                    ? t("lyrics.hideRomaji")
                    : t("lyrics.showRomaji")
                }
                className="am-pressable w-7 h-7 rounded-full flex items-center justify-center text-[11.5px] font-semibold cursor-pointer transition-opacity duration-150 hover:opacity-80"
                style={{
                  color: showLyricRomaji
                    ? "var(--accent)"
                    : "var(--text-tertiary)",
                }}
              >
                {t("lyrics.romajiBadge")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function QueueDrawer({ covered = false }: { covered?: boolean }) {
  const queueOpen = useUiStore((s) => s.queueOpen);
  const { mounted, visible, closing } = useAnimatedPresence(
    queueOpen,
    MOTION_MS.slow + MOTION_EXIT_BUFFER_MS,
  );
  if (!mounted) return null;
  return (
    <QueueDrawerContent
      covered={covered}
      mounted={mounted}
      visible={visible}
      closing={closing}
    />
  );
}

function QueueDrawerContent({
  covered = false,
  mounted,
  visible,
  closing,
}: {
  covered?: boolean;
  mounted: boolean;
  visible: boolean;
  closing: boolean;
}) {
  const { t } = useI18n();
  const queueOpen = useUiStore((s) => s.queueOpen);
  const queuePanelView = useUiStore((s) => s.queuePanelView);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const queue = usePlayerStore((s) => s.queue);
  const queueHistory = usePlayerStore((s) => s.history);
  const insertedNextIds = usePlayerStore((s) => s.insertedNextIds);
  const queueOrderNonce = usePlayerStore((s) => s.queueOrderNonce);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const playTrackNow = usePlayerStore((s) => s.playTrackNow);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const reorderQueue = usePlayerStore((s) => s.reorderQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);
  const isLyricsView = queuePanelView === "lyrics";

  const [rolledUp, setRolledUp] = useState(false);
  const [resizing, setResizing] = useState(false);
  const asideRef = useRef<HTMLElement | null>(null);
  const activeRowRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const upcomingListRef = useRef<HTMLDivElement | null>(null);
  const listScrollTopRef = useRef<number | null>(null);
  const positionedForRef = useRef<number | null>(null);
  const lastNonceRef = useRef(queueOrderNonce);
  const queueDragCancelRef = useRef<(() => boolean) | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    startY: number;
    startHeight: number;
  } | null>(null);

  // Height overrides are written straight to the box instead of going through
  // state: one update per pointer sample would re-render every queue row (and
  // the AMLL player in lyrics view) on each frame of the drag, while only the
  // bottom edge actually moves.
  const applyHeight = (height: number | null) => {
    const host = asideRef.current;
    if (!host) return;
    // The `null` branch repeats the value the JSX renders, so later React
    // renders (which only write style keys whose prop value changed) leave the
    // dragged height alone.
    host.style.height =
      height === null ? "calc(100vh - 172px)" : `${height}px`;
  };

  // The panel hangs from a fixed top edge, so the bottom bar is a window edge:
  // dragging it down shortens the panel, dragging up restores it.
  const beginResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const host = asideRef.current;
    if (!host) return;
    event.preventDefault();
    // Capture so the drag survives leaving the 24px strip or the window.
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      // offsetHeight is the layout box, unaffected by the 0.96 entrance scale.
      startHeight: host.offsetHeight,
    };
    setResizing(true);
  };

  const moveResize = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const max = Math.max(
      DRAWER_MIN_HEIGHT,
      window.innerHeight - DRAWER_VERTICAL_RESERVE,
    );
    const next = drag.startHeight + (event.clientY - drag.startY);
    applyHeight(Math.round(Math.min(Math.max(next, DRAWER_MIN_HEIGHT), max)));
  };

  const endResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    dragRef.current = null;
    setResizing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  // Every open starts from the expanded state, even when the previous close was mid-roll-up.
  useEffect(() => {
    if (queueOpen) setRolledUp(false);
  }, [queueOpen]);

  useEffect(() => {
    if (!mounted) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (queueDragCancelRef.current?.()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      setQueueOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mounted, setQueueOpen]);

  // Park the playing row at the same spot the immersive queue uses (80% of the
  // way up from the bottom edge) instead of centring it, so the last history
  // entry peeks above and the rest of the list is what plays next. Anchored
  // once per track / drawer opening; a reorder keeps the current offset so it
  // does not fight the row animation.
  useEffect(() => {
    if (!mounted || !visible || rolledUp || isLyricsView) return;
    const reordered = lastNonceRef.current !== queueOrderNonce;
    lastNonceRef.current = queueOrderNonce;
    const raf = requestAnimationFrame(() => {
      const container = listRef.current;
      if (!container) return;
      if (reordered) {
        positionedForRef.current = currentIndex;
        if (listScrollTopRef.current !== null) {
          container.scrollTop = listScrollTopRef.current;
        }
        return;
      }
      if (positionedForRef.current !== currentIndex) {
        const row = activeRowRef.current;
        if (row) {
          container.scrollTo({
            top: queueAnchorScrollTop(container, row),
            behavior: "smooth",
          });
        }
        positionedForRef.current = currentIndex;
      } else if (listScrollTopRef.current !== null) {
        container.scrollTop = listScrollTopRef.current;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [
    currentIndex,
    mounted,
    queue.length,
    queueOrderNonce,
    visible,
    rolledUp,
    isLyricsView,
  ]);

  const { currentRow, upcomingRows, reorderItems } = useMemo(() => {
    const idOccurrences = new Map<number, number>();
    const rows = queue.slice(currentIndex).map((track, offset) => {
      const idx = currentIndex + offset;
      const occurrence = idOccurrences.get(track.id) ?? 0;
      idOccurrences.set(track.id, occurrence + 1);
      return { track, idx, flipKey: `${track.id}#${occurrence}` };
    });
    const upcoming = rows.slice(1);
    return {
      currentRow: rows[0] ?? null,
      upcomingRows: upcoming,
      reorderItems: upcoming.map(({ idx, flipKey }) => ({
        key: flipKey,
        index: idx,
      })),
    };
  }, [queue, currentIndex]);

  // The history block is a pure log: every entry the store recorded keeps its
  // place, duplicates included, even when the same song is also queued below or
  // is the one playing right now. Oldest first, so the track that just finished
  // sits directly above the current song.
  const historyRows = useMemo(() => {
    const historyOccurrences = new Map<number, number>();
    return queueHistory
      .slice(0, 15)
      .reverse()
      .map((track) => {
        const occurrence = historyOccurrences.get(track.id) ?? 0;
        historyOccurrences.set(track.id, occurrence + 1);
        return { track, flipKey: `history-${track.id}#${occurrence}` };
      });
  }, [queueHistory]);

  const remainingCount = Math.max(queue.length - currentIndex, 0);
  // Songs added through "下一首播放" sit as one block right above the untouched
  // playlist, so a hairline marks where the user's picks end.
  const manualBlockCount = useMemo(
    () => manualNextBlockLength(queue, currentIndex, insertedNextIds),
    [queue, currentIndex, insertedNextIds],
  );

  const virtualLayout = useMemo(
    () => ({
      listRef: upcomingListRef,
      rowHeight: DRAWER_ROW_HEIGHT,
      rowStride: DRAWER_ROW_STRIDE,
      dividerAfterCount: manualBlockCount,
      dividerOffset: DRAWER_DIVIDER_OFFSET,
    }),
    [manualBlockCount],
  );

  const queueReorder = useLongPressReorder({
    items: reorderItems,
    containerRef: listRef,
    enabled:
      mounted &&
      visible &&
      !closing &&
      !rolledUp &&
      !isLyricsView &&
      upcomingRows.length > 1,
    onReorder: reorderQueue,
    virtualLayout,
  });
  queueDragCancelRef.current = queueReorder.cancelDrag;

  const visibleUpcomingRows = useMemo(() => {
    if (!queueReorder.orderedKeys) return upcomingRows;
    const byKey = new Map(upcomingRows.map((row) => [row.flipKey, row]));
    return queueReorder.orderedKeys.flatMap((key) => {
      const row = byKey.get(key);
      return row ? [row] : [];
    });
  }, [upcomingRows, queueReorder.orderedKeys]);

  const virtualWindow = useVirtualQueueWindow({
    scrollerRef: listRef,
    listRef: upcomingListRef,
    totalCount: visibleUpcomingRows.length,
    rowHeight: DRAWER_ROW_HEIGHT,
    rowStride: DRAWER_ROW_STRIDE,
    dividerAfterCount: manualBlockCount,
    dividerOffset: DRAWER_DIVIDER_OFFSET,
    enabled: mounted && !rolledUp && !isLyricsView && queue.length > 0,
  });

  useFlipReorder(
    listRef,
    `${queueOrderNonce}:${queueReorder.previewNonce}`,
    mounted && visible && !rolledUp && !isLyricsView,
    queue.length,
    queueReorder.activeKey,
    queueReorder.activeKey ? MOTION_MS.base : MOTION_MS.flip,
  );
  // `queuePanelView` belongs in the revision: the hook binds to whatever
  // element the ref points at when it runs, and the list is unmounted while the
  // lyrics view is showing. Opening lyrics first left the hook with no element,
  // and switching to the queue then reused the untouched `{ atTop, atBottom }`
  // defaults, which collapse both fades in `.am-queue-mask` — the panel looked
  // like its masks had stopped working.
  const listEdges = useScrollEdges(
    listRef,
    `${queue.length}-${currentIndex}-${mounted}-${rolledUp}-${queuePanelView}`,
  );

  if (!mounted) return null;

  const currentTrack = queue[currentIndex] ?? null;

  const renderRow = (
    track: Track,
    idx: number,
    active: boolean,
    flipKey: string,
    reorderable = false,
    topPx?: number,
  ) => {
    const isReordering =
      reorderable && queueReorder.activeKey === flipKey;
    const rowStyle: CSSProperties | undefined =
      topPx !== undefined
        ? {
            position: "absolute",
            left: 0,
            right: 0,
            top: `${topPx}px`,
            height: `${DRAWER_ROW_HEIGHT}px`,
          }
        : active
          ? {
              backgroundColor: "var(--lg-sidebar-active-bg)",
              border: "1px solid var(--lg-sidebar-active-border)",
            }
          : undefined;
    return (
      <div
        key={flipKey}
        data-flip-key={flipKey}
        data-reorder-key={reorderable ? flipKey : undefined}
        data-reordering={isReordering ? "true" : undefined}
        ref={active ? activeRowRef : undefined}
        aria-current={active ? "true" : undefined}
        onPointerDown={
          reorderable
            ? (event) => queueReorder.onPointerDown(flipKey, event)
            : undefined
        }
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (queueReorder.activeKey) return;
          openTrackMenu({
            x: e.clientX,
            y: e.clientY,
            track,
            queueIndex: idx,
          });
        }}
        className={`am-queue-drawer-row group flex items-center gap-2.5 px-2.5 py-2 rounded-[14px] transition-colors duration-150 ${
          active ? "" : "hover:bg-[var(--lg-inset-bg)]"
        } ${reorderable ? "cursor-grab" : ""} ${
          isReordering ? "am-queue-drag-placeholder" : ""
        }`}
        style={rowStyle}
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1 text-left">
          <button
            type="button"
            onClick={() => (active ? togglePlay() : selectQueueIndex(idx))}
            aria-label={
              active && isPlaying
                ? t("common.pauseTrack", { name: track.name })
                : t("common.playTrack", { name: track.name })
            }
            data-tooltip={
              active && isPlaying
                ? t("common.pauseTrack", { name: track.name })
                : t("common.playTrack", { name: track.name })
            }
            className="am-pressable am-cover-hairline relative w-10 h-10 rounded-[7px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-sm cursor-pointer"
          >
            <img
              src={resizeCover(track.album.picUrl, 96)}
              alt=""
              draggable={false}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center text-white">
              {active && isPlaying ? (
                <AmPauseIcon className="w-3.5 h-3.5" />
              ) : (
                <AmPlayIcon className="w-3.5 h-3.5 ml-0.5" />
              )}
            </div>
          </button>

          <div className="min-w-0 flex-1">
            <button
              type="button"
              onClick={() => selectQueueIndex(idx)}
              className="block max-w-full text-[13px] leading-[18px] font-semibold truncate text-left cursor-pointer"
              style={{
                color: active ? "var(--accent)" : "var(--text-primary)",
              }}
            >
              {track.name}
            </button>
            <div
              className="text-[11.5px] leading-[17px] truncate mt-0.5"
              style={{ color: "var(--text-secondary)" }}
            >
              <ArtistLinks artists={track.artists} source={track.source} />
            </div>
          </div>
        </div>

        <button
          type="button"
          data-reorder-ignore="true"
          onClick={() => removeFromQueue(idx)}
          aria-label={t("queue.removeTrack", { name: track.name })}
          data-tooltip={t("queue.removeTrack", { name: track.name })}
          className="am-pressable w-6 h-6 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-[var(--lg-inset-bg-hover)] transition-opacity duration-150 cursor-pointer shrink-0"
          style={{ color: "var(--text-tertiary)" }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  };

  return (
    <aside
      ref={asideRef}
      aria-label={isLyricsView ? t("player.lyricsPanel") : t("player.queue")}
      className="absolute top-[60px] right-3 w-[346px] z-40 select-none transition-transform"
      style={{
        height: "calc(100vh - 172px)",
        // A px height must not outlive the window it was measured in.
        maxHeight: "calc(100vh - 172px)",
        transformOrigin: "top right",
        transform:
          visible && !closing
            ? "none"
            : "translate3d(calc(100% + 26px), 0, 0) scale(0.96)",
        // Promote only while the slide is in flight; a permanent will-change pins a compositor
        // layer for the whole time the drawer is open.
        willChange: closing || !visible ? "transform" : undefined,
        pointerEvents:
          visible && !closing ? (rolledUp ? "none" : "auto") : "none",
        transitionDuration: "var(--dur-slow)",
        transitionTimingFunction: "var(--ease-standard)",
      }}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className={`h-full w-full ${
          rolledUp ? "am-drawer-rolled" : ""
        }`}
      >
        {/* Top Bar (click title or chevron to roll up / expand smoothly).
            No hairline under it: the header reads as part of the panel body,
            matching the immersive queue where the title floats over the list. */}
        <div
          className="px-4 h-[60px] flex items-center justify-between shrink-0"
          style={{
            pointerEvents:
              rolledUp && visible && !closing ? "auto" : undefined,
          }}
        >
          <button
            type="button"
            onClick={() => setRolledUp((v) => !v)}
            className="min-w-0 flex-1 text-left cursor-pointer group"
            data-tooltip={
              rolledUp
                ? isLyricsView
                  ? t("queue.expandLyrics")
                  : t("queue.expandQueue")
                : isLyricsView
                  ? t("queue.collapseLyrics")
                  : t("queue.collapseQueue")
            }
          >
            {isLyricsView ? (
              <p className="text-[14px] font-semibold tracking-[-0.015em] truncate group-hover:text-[var(--accent)] transition-colors duration-150">
                {currentTrack?.name ?? t("queue.noTrack")}
              </p>
            ) : (
              <div className="flex items-baseline gap-2 min-w-0">
                <h2 className="text-[15.5px] font-bold tracking-[-0.02em] group-hover:text-[var(--accent)] transition-colors duration-150 shrink-0">
                  {t("player.queue")}
                </h2>
                <span
                  className="text-[11.5px] tabular-nums shrink-0"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {t("queue.remainingShort", { count: remainingCount })}
                </span>
                {currentTrack && (
                  <span
                    aria-hidden={!rolledUp}
                    className="min-w-0 flex-1 self-center text-[12px] truncate transition-opacity duration-[var(--dur-slow)]"
                    style={{
                      color: "var(--text-secondary)",
                      opacity: rolledUp ? 1 : 0,
                    }}
                  >
                    {currentTrack.name}
                  </span>
                )}
              </div>
            )}
          </button>

          <div className="flex items-center gap-1 shrink-0">
            {!isLyricsView && queue.length > 0 && (
              <button
                type="button"
                onClick={clearQueue}
                aria-hidden={rolledUp}
                aria-label={t("queue.clearQueue")}
                data-tooltip={t("queue.clearQueue")}
                tabIndex={rolledUp ? -1 : 0}
                className={`am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer transition-opacity duration-[var(--dur-slow)] ${
                  rolledUp ? "opacity-0 pointer-events-none" : "opacity-100"
                }`}
                style={{ color: "var(--text-secondary)" }}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setRolledUp((v) => !v)}
              aria-label={
                rolledUp
                  ? isLyricsView
                    ? t("queue.expandLyricsAria")
                    : t("queue.expandQueueAria")
                  : isLyricsView
                    ? t("queue.collapseLyricsAria")
                    : t("queue.collapseQueue")
              }
              data-tooltip={rolledUp ? t("queue.expand") : t("queue.collapse")}
              className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <ChevronUp
                className={`w-4 h-4 transition-transform duration-250 ${
                  rolledUp ? "rotate-180" : "rotate-0"
                }`}
              />
            </button>
            <GlassCloseButton
              onClick={() => setQueueOpen(false)}
              ariaLabel={
                isLyricsView ? t("queue.closeLyrics") : t("queue.closeQueue")
              }
              title={t("common.close")}
            />
          </div>
        </div>

        {/* Collapsible Queue Body */}
        <div
          aria-hidden={rolledUp}
          className="flex-1 min-h-0 flex flex-col overflow-hidden transition-opacity duration-[var(--dur-slow)] ease-[var(--ease-standard)]"
          style={{
            opacity: rolledUp ? 0 : 1,
            pointerEvents: rolledUp || closing ? "none" : "auto",
          }}
        >
          {isLyricsView ? (
            <DrawerLyrics
              track={currentTrack}
              active={!closing && !rolledUp && !covered}
            />
          ) : (
            <div className="relative flex-1 min-h-0 flex flex-col">
              <div
                ref={listRef}
                onScroll={(e) => {
                  listScrollTopRef.current = e.currentTarget.scrollTop;
                }}
                data-at-top={listEdges.atTop ? "true" : "false"}
                data-at-bottom={listEdges.atBottom ? "true" : "false"}
                className={`am-queue-mask flex-1 min-h-0 overflow-y-auto am-hide-native-scrollbar pl-2.5 pr-1.5 mr-1 py-2.5 space-y-4 ${
                  queueReorder.activeKey ? "am-queue-drag-list" : ""
                }`}
              >
              {queue.length === 0 ? (
                <div
                  className="py-16 text-center text-[13px]"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {t("queue.empty")}
                </div>
              ) : (
                <div className="space-y-0.5">
                  {historyRows.length > 0 && (
                    <Fragment>
                      {historyRows.map(({ track, flipKey }) => (
                        <button
                          key={flipKey}
                          data-flip-key={flipKey}
                          type="button"
                          onClick={() => playTrackNow(track)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            openTrackMenu({
                              x: e.clientX,
                              y: e.clientY,
                              track,
                              fromQueue: true,
                            });
                          }}
                          className={`am-pressable-subtle group w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[10px] text-left cursor-pointer ${PLAYED_ROW_MUTED_CLASS} hover:opacity-100 hover:bg-[var(--bg-hover)] transition-colors duration-200`}
                        >
                          <div className="am-cover-hairline relative w-8 h-8 rounded-[6px] overflow-hidden shrink-0 bg-[var(--bg-card)]">
                            <img
                              src={resizeCover(track.album.picUrl, 80)}
                              alt=""
                              draggable={false}
                              loading="lazy"
                              decoding="async"
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="min-w-0 flex-1">
                            {/* Explicit leading keeps the row on a whole pixel so
                                the divider below lands on the pixel grid. */}
                            <div
                              className="text-[12.5px] leading-[18px] font-medium truncate"
                              style={{ color: "var(--text-primary)" }}
                            >
                              {track.name}
                            </div>
                            <div
                              className="text-[11px] leading-[16px] truncate mt-0.5"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {track.artists.map((a) => a.name).join(" / ")}
                            </div>
                          </div>
                        </button>
                      ))}
                      <div
                        aria-hidden
                        data-queue-divider="history"
                        className={QUEUE_DIVIDER_CLASS}
                        style={{ backgroundColor: "var(--border-subtle)" }}
                      />
                    </Fragment>
                  )}
                  {currentRow &&
                    renderRow(
                      currentRow.track,
                      currentRow.idx,
                      true,
                      currentRow.flipKey,
                    )}
                  {visibleUpcomingRows.length > 0 && (
                    <div
                      ref={upcomingListRef}
                      className="relative"
                      style={{ height: `${virtualWindow.totalHeight}px` }}
                    >
                      {visibleUpcomingRows
                        .slice(virtualWindow.start, virtualWindow.end)
                        .map(({ track, idx, flipKey }, offset) => {
                          const position = virtualWindow.start + offset;
                          return renderRow(
                            track,
                            idx,
                            false,
                            flipKey,
                            upcomingRows.length > 1,
                            virtualWindow.slotTop(position),
                          );
                        })}
                      {virtualWindow.hasDivider &&
                        manualBlockCount >= virtualWindow.start &&
                        manualBlockCount <= virtualWindow.end && (
                          <div
                            aria-hidden
                            data-queue-divider="inserted"
                            className="mx-2.5 h-px"
                            style={{
                              position: "absolute",
                              left: 0,
                              right: 0,
                              top: `${virtualWindow.dividerTop + 6}px`,
                              backgroundColor: "var(--border-subtle)",
                            }}
                          />
                        )}
                    </div>
                  )}
                </div>
              )}
              </div>
              <NativeAutoHideScrollbar
                scrollRef={listRef}
                className="right-0 top-0 bottom-0 z-20"
              />
            </div>
          )}

          {/* Bottom resize handle: drag to change the panel height. The grab
              area spans the full strip (24px tall) so the thin pill stays easy
              to catch, and double-click restores the default height. */}
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={t("queue.resizeAria")}
            data-tooltip={t("queue.resizeTitle")}
            data-tooltip-anchor="cursor"
            onPointerDown={beginResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onDoubleClick={() => applyHeight(null)}
            className="group h-6 w-full shrink-0 flex items-center justify-center cursor-ns-resize touch-none"
          >
            <span
              className={`block h-1 rounded-full transition-[width,opacity] duration-150 ${
                resizing
                  ? "w-12 opacity-80"
                  : "w-10 opacity-35 group-hover:opacity-75 group-hover:w-12"
              }`}
              style={{ backgroundColor: "var(--text-secondary)" }}
            />
          </div>
        </div>
      </LiquidGlass>
    </aside>
  );
}
