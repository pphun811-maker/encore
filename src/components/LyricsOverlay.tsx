import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { LyricLineMouseEvent } from "@applemusic-like-lyrics/core";
import { LyricPlayer, type LyricPlayerRef } from "@applemusic-like-lyrics/react";
import { Loader2, X } from "lucide-react";
import { useAmllLyricDriver } from "../hooks/useAmllLyricDriver";
import { getLiveAudioTime } from "../hooks/useAudioEngine";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { useLongPressReorder } from "../hooks/useLongPressReorder";
import { useVirtualQueueWindow } from "../hooks/useVirtualQueueWindow";
import { useWindowVisible } from "../hooks/useWindowActivity";
import { useI18n } from "../i18n";
import { formatSeconds, resizeCover } from "../lib/format";
import { PLAYED_ROW_MUTED_CLASS } from "../lib/trackRowStyle";
import { manualNextBlockLength } from "../lib/manualNextQueue";
import { MOTION_EASE, MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../lib/motion";
import { queueAnchorScrollTop } from "../lib/queueAnchor";
import { useFlipReorder } from "../lib/useFlipReorder";
import { useScrollEdges } from "../lib/useScrollEdges";
import { isAmTrack, isLocalTrack, isQqTrack } from "../lib/track";
import { reducedMotion } from "../lib/liquid-glass.js";
import { staticBgAlbumKey } from "../lib/staticBgAlbum";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { Track } from "../types/music";
import { AmMarquee } from "./AmMarquee";
import { AmSlider } from "./AmSlider";
import {
  AmBackwardIcon,
  AmForwardIcon,
  AmHeartIcon,
  AmLyricsIcon,
  AmMoreIcon,
  AmPauseIcon,
  AmPlayIcon,
  AmQueueIcon,
  AmRepeatIcon,
  AmRepeatOneIcon,
  AmShuffleIcon,
  AmSingIcon,
  AmVolumeIcon,
} from "./AppleMusicIcons";
import { ArtistLinks } from "./ArtistLinks";
import { AudioQualityTrigger } from "./AudioQualityPopover";
import { CompactCornerControls } from "./CompactCornerControls";
import { CornerSingleLyric } from "./CornerSingleLyric";
import { CoverStage } from "./CoverStage";
import { DynamicBgTrigger } from "./DynamicBgPopover";
import { FluidMeshBackdrop } from "./FluidMeshBackdrop";
import { StaticCoverBackdrop } from "./StaticCoverBackdrop";
import {
  DEFAULT_FULLSCREEN_PALETTE,
  type FullscreenCoverPalette,
} from "../lib/fullscreenCoverPalette";
import { LocalFormatBadge } from "./LocalFormatBadge";

type StageMode = "lyrics" | "queue" | "artwork";

/**
 * One FLIP pair: `rect` is the element's box before the stage reflow. `rigid`
 * marks the lyrics/queue panel (one element holds both stages), whose centred
 * block keeps its size across the reflow and must glide sideways as a rigid
 * body — see `runStageFlip`.
 */
type StageFlipPair = {
  el: HTMLElement;
  rect: DOMRect;
  rigid?: {
    anchor: HTMLElement;
    anchorRect: DOMRect;
    /** Centre for the fixed-width lyric block, left edge for the full-width queue list. */
    align: "center" | "start";
  };
};

const CORNER_FADE_IN_MS = 420;
const CORNER_FADE_OUT_MS = 460;
const CORNER_FADE_EXIT_MS = CORNER_FADE_OUT_MS + MOTION_EXIT_BUFFER_MS;
const LYRIC_SUBLINE_EXIT_MS = MOTION_MS.base + MOTION_EXIT_BUFFER_MS;
const CORNER_FADE_IN_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
const CORNER_FADE_OUT_EASE = "cubic-bezier(0.4, 0, 0.2, 1)";
const CORNER_FADE_IN_FRAMES: Keyframe[] = [
  { opacity: 0, transform: "translateY(10px)", filter: "blur(8px)" },
  { opacity: 1, transform: "translateY(0)", filter: "blur(0px)" },
];
const CORNER_FADE_OUT_FRAMES: Keyframe[] = [
  { opacity: 1, transform: "translateY(0)", filter: "blur(0px)" },
  { opacity: 0, transform: "translateY(-9px)", filter: "blur(7px)" },
];

/**
 * Render `open` immediately, then keep a node mounted briefly after it closes
 * so its exit transition can finish before unmounting.
 */
function useExitPresence(open: boolean, exitMs: number) {
  const [rendered, setRendered] = useState(open);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (open) {
      setRendered(true);
      return;
    }
    if (!rendered) return;
    const timer = window.setTimeout(
      () => {
        if (!openRef.current) setRendered(false);
      },
      reducedMotion.matches ? 0 : exitMs,
    );
    return () => window.clearTimeout(timer);
  }, [open, rendered, exitMs]);
  return { rendered: open || rendered, closing: !open && rendered };
}

// The dock's hover zone starts as the dock capsule itself (a rounded-full
// pill) for its upper half, then continues straight down from the capsule's
// midline at full capsule width to the very bottom edge of the app. That keeps
// the resting capsule hit shape while making the strip below it live all the
// way to the window edge; the upper corners and everything outside stay inert.
const isPointInDockHoverZone = (
  x: number,
  y: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
  bottomEdge: number,
) => {
  if (isPointInCapsule(x, y, left, right, top, bottom)) return true;
  const midY = (top + bottom) / 2;
  return x >= left && x <= right && y >= midY && y <= bottomEdge;
};

const isPointInCapsule = (
  x: number,
  y: number,
  left: number,
  right: number,
  top: number,
  bottom: number,
) => {
  if (x < left || x > right || y < top || y > bottom) return false;
  const radius = Math.min((bottom - top) / 2, (right - left) / 2);
  const cx = Math.min(Math.max(x, left + radius), right - radius);
  const cy = (top + bottom) / 2;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius + 0.01;
};
const DOCK_FALLBACK_PILL_WIDTH = 190;
const DOCK_FALLBACK_PILL_HEIGHT = 42;
const DOCK_FALLBACK_BOTTOM_GAP = 13;
const IMMERSIVE_PLAYER_WIDTH = "clamp(344px, 44vh, 404px)";
// Artwork-only stage: the details column sits beside the large cover.
const IMMERSIVE_DETAILS_WIDTH = "clamp(340px, 38vw, 500px)";
// Only when lyrics/queue AND the cover are both closed does the stage become
// "player only": give the title/controls a much longer line so a two-line
// centered title still has room without shrinking the type.
const IMMERSIVE_DETAILS_WIDTH_PLAYER_ONLY = "clamp(480px, 50vw, 760px)";
// Below ~748px viewport height the width clamp bottoms out at 344px and stops
// shrinking, which made the left player taller than the stage at the minimum
// window height. Scale the whole player (cover, controls, typography and
// spacing) proportionally with viewport height instead; 604px is its layout
// height at the 344px design width and 144px is the surrounding chrome budget
// (top bar + bottom dock + stage padding). Above 748px this is clamped to 1,
// keeping the existing 344–404px width scaling unchanged.
const IMMERSIVE_PLAYER_ZOOM =
  "min(1, max(0.55, calc((100vh - 144px) / 604px)))";
const IMMERSIVE_EQUAL_MARGIN = "clamp(48px, 8.5vh, 76px)";
const IMMERSIVE_WIDE_SIDE_MARGIN = "clamp(32px, 5vw, 96px)";
const IMMERSIVE_WIDE_COLUMN_GAP = "clamp(24px, 3vw, 56px)";
// One hairline definition shared by every section break in the up-next list
// (history → queue, manual 下一首 block → rest), so the two never drift apart.
const QUEUE_DIVIDER_CLASS = "mx-2 my-1.5 h-px bg-white/12";
const IMMERSIVE_ROW_HEIGHT = 64;
const IMMERSIVE_ROW_STRIDE = 68; // 64px row + 4px gap (space-y-1)
const IMMERSIVE_DIVIDER_OFFSET = 17; // 1px line + 12px vertical margin + 4px gap

const IMMERSIVE_LYRIC_PLAYER_STYLE = {
  "--amll-lp-color": "#ffffff",
  "--amll-lp-font-size": "30px",
  "--amll-lp-hover-bg-color": "rgba(255, 255, 255, 0.08)",
  "--amll-lp-line-padding-x": "0.65em",
} as CSSProperties;

function ImmersiveScrubber({
  track,
  localTrack,
  buffering,
  isArtworkOnly,
  fullContrast = false,
  onScrubPreviewChange,
}: {
  track: Track;
  localTrack: boolean;
  buffering: boolean;
  isArtworkOnly: boolean;
  fullContrast?: boolean;
  onScrubPreviewChange: (value: number | null) => void;
}) {
  const { t } = useI18n();
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);
  const displayTime = scrubPreview ?? currentTime;

  const handlePreviewChange = useCallback(
    (value: number | null) => {
      setScrubPreview(value);
      onScrubPreviewChange(value);
    },
    [onScrubPreviewChange],
  );

  return (
    <div className={isArtworkOnly ? "mb-7" : "mb-4"}>
      <AmSlider
        value={displayTime}
        max={duration || 100}
        step={0.25}
        ariaLabel={t("player.progress")}
        variant="overlay"
        fillOpacityScale={fullContrast ? 1 : 0.8}
        commitOnRelease
        resetKey={track.id}
        buffering={buffering}
        formatTooltip={formatSeconds}
        onPreviewChange={handlePreviewChange}
        onChange={(val) => seekTo(val)}
      />
      <div className="flex items-center justify-between text-[11.5px] text-white/58 tabular-nums mt-1">
        <span>{formatSeconds(displayTime)}</span>
        {localTrack ? (
          <LocalFormatBadge track={track} variant="overlay" />
        ) : (
          <AudioQualityTrigger variant="overlay" />
        )}
        <span>-{formatSeconds(Math.max(0, duration - displayTime))}</span>
      </div>
    </div>
  );
}

function ImmersiveQueuePanel({
  visible,
  queueVerticalInset,
  scrollTopRef,
  positionedForRef,
  lastNonceRef,
  dragCancelRef,
}: {
  visible: boolean;
  queueVerticalInset: string;
  scrollTopRef: React.MutableRefObject<number | null>;
  positionedForRef: React.MutableRefObject<number | null>;
  lastNonceRef: React.MutableRefObject<number>;
  dragCancelRef: React.MutableRefObject<(() => boolean) | null>;
}) {
  const { t } = useI18n();
  const queue = usePlayerStore((s) => s.queue);
  const queueHistory = usePlayerStore((s) => s.history);
  const insertedNextIds = usePlayerStore((s) => s.insertedNextIds);
  const queueOrderNonce = usePlayerStore((s) => s.queueOrderNonce);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const playTrackNow = usePlayerStore((s) => s.playTrackNow);
  const reorderQueue = usePlayerStore((s) => s.reorderQueue);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);

  const activeQueueRowRef = useRef<HTMLButtonElement | null>(null);
  const queueScrollRef = useRef<HTMLDivElement | null>(null);
  const upcomingListRef = useRef<HTMLDivElement | null>(null);

  // Restore saved scrollTop immediately on mount (switching back from lyrics)
  // before the first paint so there is no flash at scrollTop = 0.
  useLayoutEffect(() => {
    const container = queueScrollRef.current;
    if (
      container &&
      positionedForRef.current === currentIndex &&
      scrollTopRef.current !== null
    ) {
      container.scrollTop = scrollTopRef.current;
    }
  }, [currentIndex, positionedForRef, scrollTopRef]);

  useEffect(() => {
    if (!visible) return;
    const reordered = lastNonceRef.current !== queueOrderNonce;
    lastNonceRef.current = queueOrderNonce;
    const raf = requestAnimationFrame(() => {
      const container = queueScrollRef.current;
      if (!container) return;
      if (reordered) {
        positionedForRef.current = currentIndex;
        if (scrollTopRef.current !== null) {
          container.scrollTop = scrollTopRef.current;
        }
        return;
      }
      if (positionedForRef.current !== currentIndex) {
        const row = activeQueueRowRef.current;
        if (row) {
          container.scrollTo({
            top: queueAnchorScrollTop(container, row),
            behavior: "smooth",
          });
        }
        positionedForRef.current = currentIndex;
      } else if (scrollTopRef.current !== null) {
        container.scrollTop = scrollTopRef.current;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [
    currentIndex,
    queue.length,
    queueOrderNonce,
    visible,
    lastNonceRef,
    positionedForRef,
    scrollTopRef,
  ]);

  const { currentRow, upcomingRows, reorderItems } = useMemo(() => {
    const idOccurrences = new Map<number, number>();
    const rows = queue.slice(currentIndex).map((item, offset) => {
      const idx = currentIndex + offset;
      const occurrence = idOccurrences.get(item.id) ?? 0;
      idOccurrences.set(item.id, occurrence + 1);
      return { item, idx, flipKey: `${item.id}#${occurrence}` };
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

  const historyRows = useMemo(() => {
    const historyOccurrences = new Map<number, number>();
    return queueHistory
      .slice(0, 15)
      .reverse()
      .map((item) => {
        const occurrence = historyOccurrences.get(item.id) ?? 0;
        historyOccurrences.set(item.id, occurrence + 1);
        return { item, flipKey: `history-${item.id}#${occurrence}` };
      });
  }, [queueHistory]);

  const remainingCount = Math.max(queue.length - currentIndex, 0);
  const manualBlockCount = useMemo(
    () => manualNextBlockLength(queue, currentIndex, insertedNextIds),
    [queue, currentIndex, insertedNextIds],
  );

  const virtualLayout = useMemo(
    () => ({
      listRef: upcomingListRef,
      rowHeight: IMMERSIVE_ROW_HEIGHT,
      rowStride: IMMERSIVE_ROW_STRIDE,
      dividerAfterCount: manualBlockCount,
      dividerOffset: IMMERSIVE_DIVIDER_OFFSET,
    }),
    [manualBlockCount],
  );

  const queueReorder = useLongPressReorder({
    items: reorderItems,
    containerRef: queueScrollRef,
    enabled: visible && upcomingRows.length > 1,
    onReorder: reorderQueue,
    virtualLayout,
  });

  useEffect(() => {
    dragCancelRef.current = queueReorder.cancelDrag;
    return () => {
      if (dragCancelRef.current === queueReorder.cancelDrag) {
        dragCancelRef.current = null;
      }
    };
  }, [dragCancelRef, queueReorder.cancelDrag]);

  const visibleUpcomingRows = useMemo(() => {
    if (!queueReorder.orderedKeys) return upcomingRows;
    const byKey = new Map(upcomingRows.map((row) => [row.flipKey, row]));
    return queueReorder.orderedKeys.flatMap((key) => {
      const row = byKey.get(key);
      return row ? [row] : [];
    });
  }, [upcomingRows, queueReorder.orderedKeys]);

  const virtualWindow = useVirtualQueueWindow({
    scrollerRef: queueScrollRef,
    listRef: upcomingListRef,
    totalCount: visibleUpcomingRows.length,
    rowHeight: IMMERSIVE_ROW_HEIGHT,
    rowStride: IMMERSIVE_ROW_STRIDE,
    dividerAfterCount: manualBlockCount,
    dividerOffset: IMMERSIVE_DIVIDER_OFFSET,
    enabled: queue.length > 0,
  });

  useFlipReorder(
    queueScrollRef,
    `${queueOrderNonce}:${queueReorder.previewNonce}`,
    visible,
    queue.length,
    queueReorder.activeKey,
    queueReorder.activeKey ? MOTION_MS.base : MOTION_MS.flip,
  );

  const queueEdges = useScrollEdges(
    queueScrollRef,
    `${queue.length}-${currentIndex}`,
  );

  const renderQueueRow = (
    row: { item: Track; idx: number; flipKey: string },
    reorderable = false,
    topPx?: number,
  ) => {
    const { item, idx, flipKey } = row;
    const isCur = idx === currentIndex;
    const isReordering =
      reorderable && queueReorder.activeKey === flipKey;
    return (
      <div
        key={flipKey}
        data-flip-key={flipKey}
        data-reorder-key={reorderable ? flipKey : undefined}
        data-reordering={isReordering ? "true" : undefined}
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
            track: item,
            queueIndex: idx,
          });
        }}
        className={`am-queue-immersive-row group/queue relative rounded-[14px] ${
          isReordering ? "am-queue-drag-placeholder" : ""
        }`}
        style={
          topPx !== undefined
            ? {
                position: "absolute",
                left: 0,
                right: 0,
                top: `${topPx}px`,
                height: `${IMMERSIVE_ROW_HEIGHT}px`,
              }
            : undefined
        }
      >
        <button
          type="button"
          ref={isCur ? activeQueueRowRef : undefined}
          aria-current={isCur ? "true" : undefined}
          onClick={() => (isCur ? togglePlay() : selectQueueIndex(idx))}
          className={`am-pressable-subtle group w-full flex items-center gap-3 px-3 py-2.5 rounded-[14px] text-left cursor-pointer transition-colors duration-200 ${
            isCur
              ? "bg-white/[0.06]"
              : "group-hover/queue:bg-white/[0.04]"
          } ${reorderable ? "cursor-grab" : ""}`}
        >
          <div className="am-cover-hairline relative w-11 h-11 rounded-[8px] overflow-hidden shrink-0 bg-white/10">
            <img
              src={resizeCover(item.album.picUrl, 120)}
              alt=""
              draggable={false}
              loading="lazy"
              decoding="async"
              className="w-full h-full object-cover"
            />
            <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center text-white">
              {isCur && isPlaying ? (
                <AmPauseIcon className="w-4 h-4" />
              ) : (
                <AmPlayIcon className="w-4 h-4 ml-0.5" />
              )}
            </div>
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[14.5px] leading-[20px] font-semibold text-white truncate">
              {item.name}
            </div>
            <div className="text-[12.5px] leading-[17px] text-white/62 truncate mt-0.5">
              {item.artists.map((a) => a.name).join(" / ")}
            </div>
          </div>
          {isCur && (
            <span className="text-[11px] font-semibold text-white/50 shrink-0 transition-opacity duration-150 group-hover/queue:opacity-0">
              {t("immersive.nowPlaying")}
            </span>
          )}
        </button>
        <button
          type="button"
          data-reorder-ignore="true"
          onClick={() => removeFromQueue(idx)}
          aria-label={t("queue.removeTrack", { name: item.name })}
          data-tooltip={t("queue.removeTrack", { name: item.name })}
          className="am-pressable absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center opacity-0 group-hover/queue:opacity-100 hover:bg-white/10 transition-opacity duration-150 cursor-pointer"
          style={{ color: "rgba(255, 255, 255, 0.42)" }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  };

  return (
    <div
      className="absolute inset-0 flex justify-center items-center am-stage-fade-in am-immersive-queue"
      style={{
        paddingTop: queueVerticalInset,
        paddingBottom: queueVerticalInset,
      }}
    >
      <div className="w-full h-[102.5%] max-h-[775px] flex flex-col">
        <div className="flex items-baseline justify-between px-3 pb-3 shrink-0">
          <h2 className="text-[19px] font-bold tracking-[-0.02em] text-white">
            {t("player.queue")}
          </h2>
          <div className="flex items-baseline gap-3 shrink-0">
            <span className="text-[12.5px] text-white/55 tabular-nums">
              {t("queue.remainingShort", { count: remainingCount })}
            </span>
          </div>
        </div>
        <div
          ref={queueScrollRef}
          onScroll={(e) => {
            scrollTopRef.current = e.currentTarget.scrollTop;
          }}
          data-at-top={queueEdges.atTop ? "true" : "false"}
          data-at-bottom={queueEdges.atBottom ? "true" : "false"}
          className={`am-queue-mask flex-1 min-h-0 overflow-y-auto am-hide-native-scrollbar py-3 pr-2 space-y-1 ${
            queueReorder.activeKey ? "am-queue-drag-list" : ""
          }`}
        >
          {historyRows.length > 0 && (
            <Fragment>
              {historyRows.map(({ item, flipKey }) => (
                <button
                  key={flipKey}
                  data-flip-key={flipKey}
                  type="button"
                  onClick={() => playTrackNow(item)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    openTrackMenu({
                      x: e.clientX,
                      y: e.clientY,
                      track: item,
                      fromQueue: true,
                    });
                  }}
                  className={`am-queue-history-row am-pressable-subtle group w-full flex items-center gap-3 px-3 py-2 rounded-[14px] text-left cursor-pointer transition-[color,background-color,opacity] duration-200 ${PLAYED_ROW_MUTED_CLASS} hover:opacity-100 hover:bg-white/[0.04]`}
                >
                  <div className="am-cover-hairline relative w-9 h-9 rounded-[7px] overflow-hidden shrink-0 bg-white/10">
                    <img
                      src={resizeCover(item.album.picUrl, 96)}
                      alt=""
                      draggable={false}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center text-white">
                      <AmPlayIcon className="w-3.5 h-3.5 ml-0.5" />
                    </div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="text-[13px] leading-[18px] font-medium text-white/90 truncate">
                      {item.name}
                    </div>
                    <div className="text-[11.5px] leading-[16px] text-white/55 truncate mt-0.5">
                      {item.artists.map((a) => a.name).join(" / ")}
                    </div>
                  </div>
                </button>
              ))}
              <div
                aria-hidden
                className={QUEUE_DIVIDER_CLASS}
                data-queue-divider="history"
              />
            </Fragment>
          )}
          {currentRow && renderQueueRow(currentRow)}
          {visibleUpcomingRows.length > 0 && (
            <div
              ref={upcomingListRef}
              className="relative"
              style={{ height: `${virtualWindow.totalHeight}px` }}
            >
              {visibleUpcomingRows
                .slice(virtualWindow.start, virtualWindow.end)
                .map((row, offset) => {
                  const position = virtualWindow.start + offset;
                  return renderQueueRow(
                    row,
                    upcomingRows.length > 1,
                    virtualWindow.slotTop(position),
                  );
                })}
              {virtualWindow.hasDivider &&
                manualBlockCount >= virtualWindow.start &&
                manualBlockCount <= virtualWindow.end && (
                  <div
                    aria-hidden
                    className="mx-2 h-px bg-white/12"
                    data-queue-divider="inserted"
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      top: `${virtualWindow.dividerTop + 6}px`,
                    }}
                  />
                )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

const BACKDROP_CROSSFADE_MS = 560;

/**
 * Isolated warm WebGL backdrop layer so closing the immersive overlay unmounts
 * all interactive UI (scrubber, CoverStage, AMLL LyricPlayer, StaticCoverBackdrop,
 * listeners, observers) while keeping only the single WebGL canvas warm for
 * instant open when `dynamicBackground` is enabled.
 */
function WarmDynamicBackdrop({
  visible,
  onBpmChange,
}: {
  visible: boolean;
  onBpmChange: (bpm: number | null) => void;
}) {
  const dynamicBackground = useUiStore((s) => s.settings.dynamicBackground);
  const dynamicBgStyle = useUiStore((s) => s.settings.dynamicBgStyle);
  const dynamicBgSpeed = useUiStore((s) => s.settings.dynamicBgSpeed);
  const dynamicBgBpmSync = useUiStore((s) => s.settings.dynamicBgBpmSync);
  const audioLevel = useUiStore((s) => s.settings.audioLevel);
  const track = usePlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const hasLyric = usePlayerStore((s) => s.lyrics.length > 0);
  const windowVisible = useWindowVisible();
  const presence = useAnimatedPresence(dynamicBackground, BACKDROP_CROSSFADE_MS);

  if (!track || !presence.mounted) return null;

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 pointer-events-none"
      style={{
        opacity: dynamicBackground ? 1 : 0,
        transition: "opacity 520ms var(--ease-standard)",
      }}
    >
      <FluidMeshBackdrop
        coverUrl={track.album.picUrl}
        trackId={track.id}
        isLocal={isLocalTrack(track)}
        audioLevel={audioLevel}
        // Render one frame while hidden, then settle to a paused canvas so
        // entry reveals the dynamic style immediately without spinning the GPU
        // behind a closed overlay.
        isPlaying={isPlaying && visible}
        hasLyric={hasLyric}
        active={windowVisible && dynamicBackground}
        overlayVisible={visible}
        dynamicBackground={dynamicBackground}
        style={dynamicBgStyle}
        speed={dynamicBgSpeed}
        bpmSync={dynamicBgBpmSync}
        windowVisible={windowVisible}
        onBpmChange={onBpmChange}
      />
    </div>
  );
}

export function LyricsOverlay() {
  const { t } = useI18n();
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const dynamicBackground = useUiStore((s) => s.settings.dynamicBackground);
  const hasTrack = usePlayerStore((s) => Boolean(s.queue[s.currentIndex]));
  const [stageMode, setStageMode] = useState<StageMode>("lyrics");
  const [detectedBpm, setDetectedBpm] = useState<number | null>(null);
  const { mounted, visible } = useAnimatedPresence(
    lyricsOpen && hasTrack,
    MOTION_MS.base + MOTION_EXIT_BUFFER_MS,
  );
  // Keep ONLY the minimal WebGL warm backdrop mounted while closed when dynamic
  // background is enabled; unmount the entire interactive overlay subtree on
  // close (and everything in static cover mode) to honor Guardrail 10.
  if (!hasTrack || (!mounted && !dynamicBackground)) return null;
  return (
    <div
      role="dialog"
      aria-modal={visible ? "true" : undefined}
      aria-hidden={visible ? undefined : true}
      aria-label={t("immersive.aria")}
      className="absolute inset-0 z-50 overflow-hidden bg-[#101014] text-white select-none flex flex-col transition-[opacity,transform]"
      style={{
        colorScheme: "dark",
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? "auto" : "none",
        transform: visible
          ? "translateY(0) scale(1)"
          : "translateY(28px) scale(0.975)",
        transitionDuration: "var(--dur-base)",
        transitionTimingFunction: "var(--ease-standard)",
      }}
    >
      <WarmDynamicBackdrop visible={visible} onBpmChange={setDetectedBpm} />
      {mounted && (
        <LyricsOverlayContent
          mounted={mounted}
          visible={visible}
          stageMode={stageMode}
          setStageMode={setStageMode}
          detectedBpm={detectedBpm}
        />
      )}
    </div>
  );
}

function LyricsOverlayContent({
  mounted,
  visible,
  stageMode,
  setStageMode,
  detectedBpm,
}: {
  mounted: boolean;
  visible: boolean;
  stageMode: StageMode;
  setStageMode: React.Dispatch<React.SetStateAction<StageMode>>;
  detectedBpm: number | null;
}) {
  const { t } = useI18n();
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const setLyricsOpen = useUiStore((s) => s.setLyricsOpen);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);
  const transportPrompt = useUiStore((s) => s.confirm);
  const dismissConfirm = useUiStore((s) => s.dismissConfirm);
  const showLyricTranslation = useUiStore(
    (s) => s.settings.showLyricTranslation,
  );
  const showLyricRomaji = useUiStore((s) => s.settings.showLyricRomaji);
  const dynamicBackground = useUiStore((s) => s.settings.dynamicBackground);
  const staticBgPresence = useAnimatedPresence(
    !dynamicBackground,
    BACKDROP_CROSSFADE_MS,
  );
  const staticBgStyle = useUiStore((s) => s.settings.staticBgStyle);
  const staticBgScroll = useUiStore((s) => s.settings.staticBgScroll);
  const staticBgBlur = useUiStore((s) => s.settings.staticBgBlur);
  const staticBgBrightness = useUiStore((s) => s.settings.staticBgBrightness);
  const staticBgHideCover = useUiStore((s) => s.settings.staticBgHideCover);
  const staticBgCompactControls = useUiStore(
    (s) => s.settings.staticBgCompactControls,
  );
  const staticBgCornerLyrics = useUiStore(
    (s) => s.settings.staticBgCornerLyrics,
  );
  const isFullscreenCover =
    !dynamicBackground && staticBgStyle === "fullscreen";
  const isNormalStatic = !dynamicBackground && staticBgStyle === "normal";
  const isCompactCornerControls = isFullscreenCover && staticBgCompactControls;
  const isCornerLyrics = isFullscreenCover && staticBgCornerLyrics;
  // Hiding the foreground cover applies to dynamic and full-bleed static
  // backgrounds, never to Normal static blur mode.
  const hideForegroundCover =
    (!isNormalStatic && staticBgHideCover) || isCompactCornerControls;
  // The special "player only" typography/width needs BOTH conditions: no right
  // column (artwork stage or bottom-right corner lyrics) AND the foreground
  // cover hidden. With two-column lyrics/queue open, the stage stays unchanged.
  const isArtworkStage = stageMode === "artwork";
  const showCornerLyrics = isCornerLyrics && stageMode === "lyrics";
  const isSingleColumnStage = isArtworkStage || showCornerLyrics;
  const isPlayerOnlyStage =
    isSingleColumnStage && hideForegroundCover && !isCompactCornerControls;
  const allowTitleWrap = isPlayerOnlyStage;
  const [coverPalette, setCoverPalette] = useState<FullscreenCoverPalette>(
    DEFAULT_FULLSCREEN_PALETTE,
  );
  const effectivePalette = isFullscreenCover
    ? coverPalette
    : DEFAULT_FULLSCREEN_PALETTE;
  const lyricsZoneInk = effectivePalette.lyrics.ink;
  const lyricPlayerStyle = useMemo<CSSProperties>(() => {
    if (!isFullscreenCover) return IMMERSIVE_LYRIC_PLAYER_STYLE;
    const isDark = lyricsZoneInk === "dark";
    const rgb = isDark
      ? effectivePalette.inkDarkRgb
      : effectivePalette.inkLightRgb;
    return {
      "--amll-lp-color": `rgb(${rgb})`,
      "--amll-lp-font-size": "30px",
      "--amll-lp-hover-bg-color": `rgba(${rgb}, ${isDark ? 0.08 : 0.09})`,
      "--amll-lp-line-padding-x": "0.65em",
    } as CSSProperties;
  }, [
    isFullscreenCover,
    lyricsZoneInk,
    effectivePalette.inkDarkRgb,
    effectivePalette.inkLightRgb,
  ]);
  const fullscreenPaletteVars = useMemo<CSSProperties | undefined>(() => {
    if (!isFullscreenCover) return undefined;
    return {
      "--fc-ink-dark-rgb": effectivePalette.inkDarkRgb,
      "--fc-ink-dark-muted-rgb": effectivePalette.inkDarkMutedRgb,
      "--fc-ink-light-rgb": effectivePalette.inkLightRgb,
      "--fc-light-halo-rgb": effectivePalette.lightHaloRgb,
      "--fc-glass-light-rgb": effectivePalette.glassLightRgb,
      "--fc-deep-rgb": effectivePalette.deepToneRgb,
    } as CSSProperties;
  }, [isFullscreenCover, effectivePalette]);
  const immersiveMarginMode = useUiStore(
    (s) => s.settings.immersiveMarginMode,
  );
  const immersiveDockMode = useUiStore(
    (s) => s.settings.immersiveDockMode,
  );
  const updateSettings = useUiStore((s) => s.updateSettings);

  const track = usePlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const prevQueueTrack = usePlayerStore((s) =>
    s.queue.length > 1
      ? s.queue[(s.currentIndex - 1 + s.queue.length) % s.queue.length]
      : null,
  );
  const nextQueueTrack = usePlayerStore((s) =>
    s.queue.length > 1 ? s.queue[(s.currentIndex + 1) % s.queue.length] : null,
  );
  const trackNonce = usePlayerStore((s) => s.trackNonce);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const lyricsTrackId = usePlayerStore((s) => s.lyricsTrackId);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
  const compactPresence = useExitPresence(
    isCompactCornerControls && mounted,
    CORNER_FADE_EXIT_MS,
  );
  const cornerStageOpen = showCornerLyrics && mounted && !lyricsLoading;
  const cornerPresence = useExitPresence(cornerStageOpen, CORNER_FADE_EXIT_MS);
  const rightPanelPresence = useExitPresence(
    !showCornerLyrics,
    CORNER_FADE_EXIT_MS,
  );
  const playerColPresence = useExitPresence(
    !isCompactCornerControls,
    CORNER_FADE_EXIT_MS,
  );
  const karaokeEnabled = usePlayerStore((s) => s.karaokeEnabled);
  const karaokeVocalLevel = usePlayerStore((s) => s.karaokeVocalLevel);
  const karaokePhase = usePlayerStore((s) => s.karaokePhase);
  const karaokeProgress = usePlayerStore((s) => s.karaokeProgress);
  const karaokeMessage = usePlayerStore((s) => s.karaokeMessage);
  const karaokeProvider = usePlayerStore((s) => s.karaokeProvider);
  const karaokeQuality = useUiStore((s) => s.settings.karaokeQuality);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const setIsPlaying = usePlayerStore((s) => s.setIsPlaying);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const seekNonce = usePlayerStore((s) => s.seekNonce);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const toggleLoopOne = usePlayerStore((s) => s.toggleLoopOne);
  const toggleKaraoke = usePlayerStore((s) => s.toggleKaraoke);
  const setKaraokeVocalLevel = usePlayerStore((s) => s.setKaraokeVocalLevel);

  const likedIds = useAuthStore((s) => s.likedIds);
  const qqLikedMids = useAuthStore((s) => s.qqLikedMids);
  const amLikedIds = useAuthStore((s) => s.amLikedIds);
  const toggleLikeTrack = useAuthStore((s) => s.toggleLikeTrack);

  const windowVisible = useWindowVisible();
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);
  const [heartPopKey, setHeartPopKey] = useState(0);
  const [prevAnimKey, setPrevAnimKey] = useState(0);
  const [nextAnimKey, setNextAnimKey] = useState(0);
  const [playBounceKey, setPlayBounceKey] = useState(0);
  const [volMinBumpKey, setVolMinBumpKey] = useState(0);
  const [volMaxBumpKey, setVolMaxBumpKey] = useState(0);
  const [dockVisible, setDockVisible] = useState(true);

  const lyricPlayerRef = useRef<LyricPlayerRef | null>(null);
  const lyricViewportRef = useRef<HTMLDivElement | null>(null);
  const queueScrollTopRef = useRef<number | null>(null);
  const queuePositionedForRef = useRef<number | null>(null);
  const queueLastNonceRef = useRef(usePlayerStore.getState().queueOrderNonce);
  const queueDragCancelRef = useRef<(() => boolean) | null>(null);
  const dockPillRef = useRef<HTMLDivElement | null>(null);
  const coverFlipRef = useRef<HTMLDivElement | null>(null);
  const detailsFlipRef = useRef<HTMLDivElement | null>(null);
  const playerColRef = useRef<HTMLDivElement | null>(null);
  const rightPanelRef = useRef<HTMLDivElement | null>(null);
  const titleTextRef = useRef<HTMLDivElement | null>(null);
  const titleMoveRectRef = useRef<DOMRect | null>(null);
  const titleMoveAnimRef = useRef<Animation | null>(null);
  const previousPlayerOnlyStageRef = useRef(isPlayerOnlyStage);
  const captureTitleTextRect = useCallback(() => {
    const element = titleTextRef.current;
    if (!element) return null;
    const range = document.createRange();
    range.selectNodeContents(element);
    const rect = range.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? rect : null;
  }, []);
  const stageFlipRef = useRef<StageFlipPair[] | null>(null);
  // Live WAAPI animations, so a rapid mode switch cancels the in-flight glide before measuring
  // the "First" rect again (otherwise the new one starts from a half-animated position).
  const stageFlipAnimsRef = useRef<Map<HTMLElement, Animation>>(new Map());
  const coverFadeAnimRef = useRef<Animation | null>(null);
  const cornerFlipRef = useRef<StageFlipPair[] | null>(null);
  const overlayVisibleRef = useRef(visible);
  overlayVisibleRef.current = visible;
  const stageModeRef = useRef(stageMode);
  stageModeRef.current = stageMode;
  const rightPanelExitRectRef = useRef<DOMRect | null>(null);
  const playerColExitRectRef = useRef<DOMRect | null>(null);
  // Layout snapshot frozen while the player column fades into Corner Controls,
  // so the exiting control only loses opacity/blur and never reflows (e.g.
  // player-only width + wrapped title collapsing to the compact article width).
  const playerColExitLayoutRef = useRef<{
    detailsWidth: string | undefined;
    allowTitleWrap: boolean;
  } | null>(null);
  // Entering fullscreen static from dynamic/normal has no old static rect to
  // freeze; unmount the old player column right away instead of holding it
  // visible during the presence exit window.
  const playerColSkipExitRef = useRef(false);
  const rightPanelAnimRef = useRef<Animation | null>(null);
  const playerColAnimRef = useRef<Animation | null>(null);
  const prevShowCornerLyricsRef = useRef(showCornerLyrics);
  const prevCompactRef = useRef(isCompactCornerControls);
  const hiddenFlipRef = useRef<{
    coverRect: DOMRect | null;
    detailsRect: DOMRect | null;
    toHidden: boolean;
    hadCover: boolean;
  } | null>(null);
  const [exitCoverRect, setExitCoverRect] = useState<DOMRect | null>(null);
  const lyricSubExitTimersRef = useRef<Map<HTMLElement, number>>(new Map());

  const finishLyricSublineExit = useCallback((element: HTMLElement) => {
    window.clearTimeout(lyricSubExitTimersRef.current.get(element));
    lyricSubExitTimersRef.current.delete(element);
    element.classList.remove("am-lyrics-subline-exit");
    delete element.dataset.amSublineExit;
    element.style.removeProperty("--am-lyrics-subline-exit-offset");
  }, []);

  const clearLyricSublineExits = useCallback(
    (role?: "translation" | "romanization") => {
      for (const element of Array.from(
        lyricSubExitTimersRef.current.keys(),
      )) {
        if (role && element.dataset.amSublineExit !== role) continue;
        finishLyricSublineExit(element);
      }
    },
    [finishLyricSublineExit],
  );

  // Turning translation/romanization off collapses the row's layout height at
  // once (height/margin zero), while the very same DOM row stays pinned to its
  // old visual spot and only its opacity fades out. Measuring every leaving
  // row before/after the collapse in one pass gives the exact offset for
  // wrapped rows and for translation+romaji closing together, without painting
  // any overlay copy over neighbouring lines.
  const startLyricSublineExits = useCallback(
    (roles: ReadonlyArray<"translation" | "romanization">) => {
      const panel = rightPanelRef.current;
      if (!panel || reducedMotion.matches || roles.length === 0) return;
      const selector = roles
        .map((role) => `.am-amll-lyrics [data-amll-role="${role}"]`)
        .join(", ");
      const nodes: Array<{
        el: HTMLElement;
        role: "translation" | "romanization";
        top: number;
      }> = [];
      panel.querySelectorAll<HTMLElement>(selector).forEach((el) => {
        const role = el.dataset.amllRole as
          | "translation"
          | "romanization"
          | undefined;
        if (!role || el.classList.contains("am-lyrics-subline-exit")) return;
        if (!(el.textContent ?? "").trim()) return;
        const style = getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        nodes.push({ el, role, top: rect.top });
      });
      if (nodes.length === 0) return;
      for (const { el, role } of nodes) {
        el.dataset.amSublineExit = role;
        el.classList.add("am-lyrics-subline-exit");
      }
      for (const { el, top } of nodes) {
        const collapsedTop = el.getBoundingClientRect().top;
        el.style.setProperty(
          "--am-lyrics-subline-exit-offset",
          `${(top - collapsedTop).toFixed(2)}px`,
        );
        const timer = window.setTimeout(
          () => finishLyricSublineExit(el),
          LYRIC_SUBLINE_EXIT_MS,
        );
        lyricSubExitTimersRef.current.set(el, timer);
      }
    },
    [finishLyricSublineExit],
  );

  useEffect(
    () => () => {
      for (const element of Array.from(lyricSubExitTimersRef.current.keys())) {
        finishLyricSublineExit(element);
      }
      lyricSubExitTimersRef.current.clear();
      rightPanelAnimRef.current?.cancel();
      rightPanelAnimRef.current = null;
      playerColAnimRef.current?.cancel();
      playerColAnimRef.current = null;
    },
    [finishLyricSublineExit],
  );

  // The store notifies synchronously before React commits the new setting, so
  // capture the old layout here instead of mutating refs during render. An
  // interrupted render must not leave stale geometry for the next commit.
  useLayoutEffect(() => {
    return useUiStore.subscribe((state, previousState) => {
      const prev = previousState.settings;
      const next = state.settings;
      const leavingRoles: Array<"translation" | "romanization"> = [];
      if (prev.showLyricTranslation && !next.showLyricTranslation) {
        leavingRoles.push("translation");
      }
      if (prev.showLyricRomaji && !next.showLyricRomaji) {
        leavingRoles.push("romanization");
      }
      if (leavingRoles.length > 0) {
        startLyricSublineExits(leavingRoles);
      }
      if (!prev.showLyricTranslation && next.showLyricTranslation) {
        clearLyricSublineExits("translation");
      }
      if (!prev.showLyricRomaji && next.showLyricRomaji) {
        clearLyricSublineExits("romanization");
      }
      if (prev.staticBgHideCover !== next.staticBgHideCover) {
        titleMoveRectRef.current = captureTitleTextRect();
        hiddenFlipRef.current = {
          coverRect: coverFlipRef.current?.getBoundingClientRect() ?? null,
          detailsRect: detailsFlipRef.current?.getBoundingClientRect() ?? null,
          toHidden: next.staticBgHideCover,
          hadCover: coverFlipRef.current !== null,
        };
      }
      const prevFullscreen =
        !prev.dynamicBackground && prev.staticBgStyle === "fullscreen";
      const nextFullscreen =
        !next.dynamicBackground && next.staticBgStyle === "fullscreen";
      // Leaving Full Cover (e.g. back to the dynamic backdrop) drops Corner
      // Controls, so an open lyrics/queue column reflows back to its default
      // track: glide it like a Corner toggle instead of snapping.
      if (prevFullscreen && !nextFullscreen) {
        const panel = rightPanelRef.current;
        const queueStage = stageModeRef.current === "queue";
        if (
          panel &&
          overlayVisibleRef.current &&
          (queueStage || stageModeRef.current === "lyrics")
        ) {
          const anchor = queueStage
            ? panel
            : (lyricViewportRef.current ?? panel);
          cornerFlipRef.current = [
            {
              el: panel,
              rect: panel.getBoundingClientRect(),
              rigid: {
                anchor,
                anchorRect: anchor.getBoundingClientRect(),
                align: queueStage ? "start" : "center",
              },
            },
          ];
        }
        return;
      }
      if (!nextFullscreen || !overlayVisibleRef.current) return;
      const prevCompactActive =
        prevFullscreen && prev.staticBgCompactControls;
      const nextCompactActive =
        nextFullscreen && next.staticBgCompactControls;
      const prevCornerActive =
        prevFullscreen && prev.staticBgCornerLyrics;
      const nextCornerActive =
        nextFullscreen && next.staticBgCornerLyrics;
      if (
        prevCompactActive === nextCompactActive &&
        prevCornerActive === nextCornerActive
      ) {
        return;
      }
      const enablingCompact = !prevCompactActive && nextCompactActive;
      const enablingCornerLyrics = !prevCornerActive && nextCornerActive;
      if (enablingCompact) {
        if (prevFullscreen && playerColRef.current) {
          playerColSkipExitRef.current = false;
          playerColExitRectRef.current =
            playerColRef.current.getBoundingClientRect();
          const details = detailsFlipRef.current;
          playerColExitLayoutRef.current = {
            detailsWidth: details ? getComputedStyle(details).width : undefined,
            allowTitleWrap: Boolean(
              titleTextRef.current?.querySelector(".am-immersive-title--wrap"),
            ),
          };
        } else {
          playerColSkipExitRef.current = true;
          playerColExitRectRef.current = null;
          playerColExitLayoutRef.current = null;
        }
      }
      if (enablingCornerLyrics) {
        if (
          prevFullscreen &&
          stageModeRef.current === "lyrics" &&
          rightPanelRef.current
        ) {
          rightPanelExitRectRef.current =
            rightPanelRef.current.getBoundingClientRect();
        } else {
          rightPanelExitRectRef.current = null;
        }
      }
      titleMoveRectRef.current = captureTitleTextRect();
      const pairs: StageFlipPair[] = [];
      if (coverFlipRef.current && !enablingCompact) {
        const cover = coverFlipRef.current;
        pairs.push({ el: cover, rect: cover.getBoundingClientRect() });
      }
      if (detailsFlipRef.current && !enablingCompact) {
        const details = detailsFlipRef.current;
        pairs.push({ el: details, rect: details.getBoundingClientRect() });
      }
      if (rightPanelRef.current && !enablingCornerLyrics) {
        // Lyrics and Up Next share this column and glide as rigid bodies. The
        // lyric block is centred with a fixed width, so its centre is the
        // anchor; Up Next is a full-width, left-aligned list whose width also
        // changes, so only its left edge can be held to the old position.
        const panel = rightPanelRef.current;
        const queueStage = stageModeRef.current === "queue";
        const anchor = queueStage ? panel : (lyricViewportRef.current ?? panel);
        pairs.push({
          el: panel,
          rect: panel.getBoundingClientRect(),
          rigid: {
            anchor,
            anchorRect: anchor.getBoundingClientRect(),
            align: queueStage ? "start" : "center",
          },
        });
      }
      cornerFlipRef.current = pairs;
    });
  }, [
    captureTitleTextRect,
    startLyricSublineExits,
    clearLyricSublineExits,
  ]);

  const pendingHideFlip = hiddenFlipRef.current;
  const ghostCoverRect = hideForegroundCover
    ? exitCoverRect ??
      (pendingHideFlip?.toHidden && !reducedMotion.matches
        ? pendingHideFlip.coverRect
        : null)
    : null;
  const keepCoverDuringCompactExit =
    isCompactCornerControls &&
    playerColPresence.closing &&
    !reducedMotion.matches &&
    (isNormalStatic || !staticBgHideCover);
  const showCoverDom =
    !hideForegroundCover || ghostCoverRect !== null || keepCoverDuringCompactExit;
  const dockHideTimerRef = useRef<number | null>(null);
  const dockHoveredRef = useRef(false);
  // Hover is ignored for a short window after entering so the click position
  // on the home mini-cover cannot latch the dock open as the overlay mounts.
  const dockHoverArmedRef = useRef(false);
  const dynamicMenuOpenRef = useRef(false);
  const karaokeSliderActiveRef = useRef(false);

  const hasTranslation = useMemo(
    () => lyrics.some((l) => Boolean(l.translatedLyric)),
    [lyrics],
  );

  const hasRomaji = useMemo(
    () => lyrics.some((l) => Boolean(l.romanLyric)),
    [lyrics],
  );

  // Keep the array reference stable so translation visibility is a pure CSS
  // change and AMLL never rebuilds/repositions its whole lyric layout.
  // Guard against rendering a previous track's lyrics during a track transition.
  const lyricsMatchTrack =
    !track || lyricsTrackId === null || lyricsTrackId === track.id;
  const displayLyrics = useMemo(() => {
    return lyricsMatchTrack ? structuredClone(lyrics) : [];
  }, [lyrics, lyricsMatchTrack]);

  // Seed AMLL's initial mount/remount time with the live playhead whenever
  // lyrics load, track switches, or the right-side LyricPlayer remounts so it
  // never initializes at a stale timestamp.
  const initialLyricTimeMs = useMemo(
    () => Math.max(0, Math.round(getLiveAudioTime() * 1000)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [displayLyrics, isSingleColumnStage, trackNonce],
  );

  const { playing: lyricPlaying, wakeLyrics } = useAmllLyricDriver({
    playerRef: lyricPlayerRef,
    viewportRef: lyricViewportRef,
    active:
      mounted &&
      lyricsOpen &&
      stageMode === "lyrics" &&
      !isCornerLyrics &&
      Boolean(track),
    windowVisible,
    isPlaying,
    hasLyrics: displayLyrics.length > 0,
    trackId: track ? trackNonce : null,
    seekNonce,
    scrubPreview,
    lyricsKey: displayLyrics,
  });

  // Pressing the active lyrics/queue button again closes it back to the pure
  // artwork stage. The cover and details blocks' rects are captured before
  // the switch so the layout effect below can glide them to their new spots.
  const toggleStageMode = useCallback(
    (mode: Exclude<StageMode, "artwork">) => {
      const els = [coverFlipRef.current, detailsFlipRef.current].filter(
        (el): el is HTMLDivElement => el !== null,
      );
      titleMoveRectRef.current = captureTitleTextRect();
      stageFlipRef.current = els.map((el) => ({
        el,
        rect: el.getBoundingClientRect(),
      }));
      if (mode === "lyrics" && stageMode !== "lyrics") {
        wakeLyrics(2000);
      }
      setStageMode((current) => (current === mode ? "artwork" : mode));
    },
    [captureTitleTextRect, stageMode, wakeLyrics],
  );

  const runStageFlip = (pairs: StageFlipPair[]) => {
    const anims = stageFlipAnimsRef.current;
    for (const anim of anims.values()) anim.cancel();
    anims.clear();
    if (pairs.length === 0 || reducedMotion.matches) return;
    const glide = (target: HTMLElement, frames: Keyframe[], easing: string) => {
      const animation = target.animate(frames, {
        duration: MOTION_MS.slower,
        easing,
      });
      anims.set(target, animation);
      void animation.finished
        .catch(() => {})
        .then(() => {
          if (anims.get(target) === animation) anims.delete(target);
        });
    };
    for (const { el, rect, rigid } of pairs) {
      if (!el.isConnected) continue;
      const to = el.getBoundingClientRect();
      let dx = rect.left - to.left;
      const dy = rect.top - to.top;
      let sx = to.width > 0 ? rect.width / to.width : 1;
      // A lyrics/queue panel is never stretched: its text must keep its shape,
      // and AMLL moves its lines to a new height with its own spring rather
      // than instantly, so a vertical scale would start from the wrong place.
      const sy = rigid ? 1 : to.height > 0 ? rect.height / to.height : 1;
      let easing: string = MOTION_EASE.standard;
      if (rigid?.anchor.isConnected) {
        // The block keeps its anchor point, so sliding from it is the whole
        // horizontal move even while the grid track around it grows or shrinks.
        const anchorTo = rigid.anchor.getBoundingClientRect();
        dx =
          rigid.align === "start"
            ? rigid.anchorRect.left - anchorTo.left
            : rigid.anchorRect.left +
                rigid.anchorRect.width / 2 -
                (anchorTo.left + anchorTo.width / 2);
        sx = 1;
        // A short slide reads as a hard cut under the front-loaded standard
        // curve; the gentle fade curve keeps it fluid and in step with the
        // player column's fade-out.
        easing = MOTION_EASE.fade;
      }
      if (
        Math.abs(dx) >= 0.5 ||
        Math.abs(dy) >= 0.5 ||
        Math.abs(sx - 1) >= 0.005 ||
        Math.abs(sy - 1) >= 0.005
      ) {
        glide(
          el,
          [
            {
              transformOrigin: "top left",
              transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`,
            },
            { transformOrigin: "top left", transform: "none" },
          ],
          easing,
        );
      }
    }
  };

  // FLIP animation: when the stage mode changes, the cover and details blocks
  // glide from their previous rects to the new ones (position + size), so the
  // title, progress bar and controls move together instead of jumping.
  //
  // WAAPI instead of a CSS transition: a transition's `transitionend` bubbles from every child
  // (hover states, sliders), which used to cut the 400ms glide short and snap the block into
  // place. `el.animate` cannot be cut short that way, interrupts cleanly, and leaves no inline
  // style behind when it finishes.
  useLayoutEffect(() => {
    const pairs = stageFlipRef.current;
    stageFlipRef.current = null;
    runStageFlip(pairs ?? []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageMode]);

  // Corner Controls / Corner Lyrics toggles: the stage keeps the same blocks but
  // reflows into a different grid. Reuse the stage FLIP so the lyrics/queue column
  // glides sideways as a rigid block instead of teleporting.
  useLayoutEffect(() => {
    const pending = cornerFlipRef.current;
    cornerFlipRef.current = null;
    if (!pending) return;
    runStageFlip(pending);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stageMode, isCompactCornerControls, isCornerLyrics]);

  // Enabling Corner Lyrics fades the main lyrics panel out with the exact same
  // opacity + blur motion as a corner lyric line exit; switching back replays
  // the mirrored enter. The panel is pinned to its old rect during the exit
  // (fixed position) so the stage can reflow underneath it immediately.
  useLayoutEffect(() => {
    const wasShown = prevShowCornerLyricsRef.current;
    prevShowCornerLyricsRef.current = showCornerLyrics;
    if (wasShown === showCornerLyrics) return;
    if (!showCornerLyrics) rightPanelExitRectRef.current = null;
    const panel = rightPanelRef.current;
    if (!panel) return;
    rightPanelAnimRef.current?.cancel();
    rightPanelAnimRef.current = null;
    if (reducedMotion.matches) return;
    if (showCornerLyrics) {
      const animation = panel.animate(CORNER_FADE_OUT_FRAMES, {
        duration: CORNER_FADE_OUT_MS,
        easing: CORNER_FADE_OUT_EASE,
        fill: "forwards",
      });
      rightPanelAnimRef.current = animation;
    } else if (wasShown) {
      const animation = panel.animate(CORNER_FADE_IN_FRAMES, {
        duration: CORNER_FADE_IN_MS,
        easing: CORNER_FADE_IN_EASE,
      });
      rightPanelAnimRef.current = animation;
      void animation.finished
        .catch(() => {})
        .then(() => {
          if (rightPanelAnimRef.current === animation) {
            rightPanelAnimRef.current = null;
          }
        });
    }
  }, [showCornerLyrics]);

  // Enabling Corner Controls fades the original player/control column out
  // (pinned to its old rect so the grid reflow does not shift it mid-fade);
  // turning Corner Controls off replays the mirrored opacity + blur enter.
  useLayoutEffect(() => {
    const wasCompact = prevCompactRef.current;
    prevCompactRef.current = isCompactCornerControls;
    if (wasCompact === isCompactCornerControls) return;
    const element = playerColRef.current;
    if (!element) return;
    playerColAnimRef.current?.cancel();
    playerColAnimRef.current = null;
    if (reducedMotion.matches) return;
    if (isCompactCornerControls) {
      const rect = playerColExitRectRef.current;
      playerColExitRectRef.current = null;
      if (!rect) return;
      const to = element.getBoundingClientRect();
      const dx = rect.left - to.left;
      const dy = rect.top - to.top;
      const sx = to.width > 0 ? rect.width / to.width : 1;
      const sy = to.height > 0 ? rect.height / to.height : 1;
      // With the layout frozen (e.g. Corner Lyrics already open) old and new
      // rects match: fade opacity + blur only, no scale/translation at all.
      const hasGeometryShift =
        Math.abs(dx) > 0.5 ||
        Math.abs(dy) > 0.5 ||
        Math.abs(sx - 1) > 0.005 ||
        Math.abs(sy - 1) > 0.005;
      const animation = element.animate(
        hasGeometryShift
          ? [
              {
                opacity: 1,
                filter: "blur(0px)",
                transformOrigin: "top left",
                transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`,
              },
              {
                opacity: 0,
                filter: "blur(7px)",
                transformOrigin: "top left",
                transform: `translate3d(${dx}px, ${dy - 9}px, 0) scale(${sx}, ${sy})`,
              },
            ]
          : [
              { opacity: 1, filter: "blur(0px)" },
              { opacity: 0, filter: "blur(7px)" },
            ],
        {
          duration: CORNER_FADE_OUT_MS,
          easing: CORNER_FADE_OUT_EASE,
          fill: "forwards",
        },
      );
      playerColAnimRef.current = animation;
    } else {
      const parsed = Number.parseFloat(getComputedStyle(element).opacity);
      const animation = element.animate(
        [
          {
            opacity: Number.isFinite(parsed) ? parsed : 0,
            filter: "blur(8px)",
            transform: "translateY(10px)",
          },
          { opacity: 1, filter: "blur(0px)", transform: "translateY(0px)" },
        ],
        {
          duration: CORNER_FADE_IN_MS,
          easing: CORNER_FADE_IN_EASE,
        },
      );
      playerColAnimRef.current = animation;
      void animation.finished
        .catch(() => {})
        .then(() => {
          if (playerColAnimRef.current === animation) {
            playerColAnimRef.current = null;
          }
        });
    }
  }, [isCompactCornerControls]);

  // Hide-cover toggle: glide the player block to its new spot (same WAAPI
  // FLIP as closing lyrics/queue) while the foreground cover fades out and
  // back in. During the exit fade the cover is pinned to its old rect
  // (`position: fixed`, outside the zoomed column) so the layout reflows
  // immediately underneath it.
  useLayoutEffect(() => {
    const pending = hiddenFlipRef.current;
    if (!pending) return;
    hiddenFlipRef.current = null;
    // Capture the visual opacity before cancelling an in-flight fade so fast
    // back-and-forth toggles reverse from the current frame instead of snapping.
    const wrapperBefore = coverFlipRef.current;
    const parsedOpacity = wrapperBefore
      ? Number.parseFloat(getComputedStyle(wrapperBefore).opacity)
      : 1;
    const currentOpacity = Number.isFinite(parsedOpacity) ? parsedOpacity : 1;
    if (coverFadeAnimRef.current) {
      coverFadeAnimRef.current.cancel();
      coverFadeAnimRef.current = null;
    }

    const glideDetails = () => {
      const details = detailsFlipRef.current;
      if (!details || !pending.detailsRect || reducedMotion.matches) return;
      const anims = stageFlipAnimsRef.current;
      const existing = anims.get(details);
      if (existing) {
        existing.cancel();
        anims.delete(details);
      }
      if (!details.isConnected) return;
      const to = details.getBoundingClientRect();
      const dx = pending.detailsRect.left - to.left;
      const dy = pending.detailsRect.top - to.top;
      const sx = to.width > 0 ? pending.detailsRect.width / to.width : 1;
      const sy = to.height > 0 ? pending.detailsRect.height / to.height : 1;
      if (
        Math.abs(dx) < 0.5 &&
        Math.abs(dy) < 0.5 &&
        Math.abs(sx - 1) < 0.005 &&
        Math.abs(sy - 1) < 0.005
      ) {
        return;
      }
      const animation = details.animate(
        [
          {
            transformOrigin: "top left",
            transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`,
          },
          { transformOrigin: "top left", transform: "none" },
        ],
        { duration: MOTION_MS.slower, easing: MOTION_EASE.standard },
      );
      anims.set(details, animation);
      void animation.finished
        .catch(() => {})
        .then(() => {
          if (anims.get(details) === animation) anims.delete(details);
        });
    };

    if (pending.toHidden) {
      if (!pending.coverRect || reducedMotion.matches) return;
      setExitCoverRect(pending.coverRect);
      glideDetails();
      const wrapper = coverFlipRef.current;
      if (!wrapper) {
        setExitCoverRect(null);
        return;
      }
      const fade = wrapper.animate(
        [{ opacity: currentOpacity }, { opacity: 0 }],
        {
          duration: MOTION_MS.slower,
          easing: MOTION_EASE.standard,
          fill: "forwards",
        },
      );
      coverFadeAnimRef.current = fade;
      void fade.finished
        .catch(() => {})
        .then(() => {
          if (coverFadeAnimRef.current !== fade) return;
          coverFadeAnimRef.current = null;
          setExitCoverRect(null);
        });
    } else {
      setExitCoverRect(null);
      if (reducedMotion.matches) return;
      glideDetails();
      const wrapper = coverFlipRef.current;
      if (wrapper) {
        const startOpacity = pending.hadCover ? currentOpacity : 0;
        if (Math.abs(startOpacity - 1) > 0.001) {
          const fade = wrapper.animate(
            [{ opacity: startOpacity }, { opacity: 1 }],
            {
              duration: MOTION_MS.slower,
              easing: MOTION_EASE.standard,
            },
          );
          coverFadeAnimRef.current = fade;
          void fade.finished
            .catch(() => {})
            .then(() => {
              if (coverFadeAnimRef.current !== fade) return;
              coverFadeAnimRef.current = null;
            });
        }
      }
    }
  }, [hideForegroundCover]);

  // Run after the details block FLIP starts so this local title glide measures
  // its new alignment inside the block's starting visual position.
  useLayoutEffect(() => {
    const wasPlayerOnlyStage = previousPlayerOnlyStageRef.current;
    previousPlayerOnlyStageRef.current = isPlayerOnlyStage;
    if (wasPlayerOnlyStage === isPlayerOnlyStage) return;

    titleMoveAnimRef.current?.cancel();
    titleMoveAnimRef.current = null;
    const from = titleMoveRectRef.current;
    titleMoveRectRef.current = null;
    const element = titleTextRef.current;
    const to = captureTitleTextRect();
    if (!from || !to || !element || reducedMotion.matches) return;

    const dx = from.left - to.left;
    if (Math.abs(dx) < 0.5) return;

    const animation = element.animate(
      [
        { transform: `translate3d(${dx}px, 0, 0)` },
        { transform: "translate3d(0, 0, 0)" },
      ],
      { duration: MOTION_MS.slower, easing: MOTION_EASE.standard },
    );
    titleMoveAnimRef.current = animation;
    void animation.finished
      .catch(() => {})
      .then(() => {
        if (titleMoveAnimRef.current === animation) {
          titleMoveAnimRef.current = null;
        }
      });
  }, [captureTitleTextRect, isPlayerOnlyStage]);

  const prevBelowTitleTopRef = useRef<{
    top: number;
    offsetParent: Element | null;
  } | null>(null);
  const belowTitleAnimsRef = useRef<Map<HTMLElement, Animation>>(new Map());
  const belowTitleSettleRafRef = useRef<number | null>(null);
  const belowTitleSettlePendingRef = useRef(false);
  const belowTitleSettleGenerationRef = useRef(0);

  useEffect(
    () => () => {
      for (const anim of stageFlipAnimsRef.current.values()) anim.cancel();
      stageFlipAnimsRef.current.clear();
      for (const anim of belowTitleAnimsRef.current.values()) anim.cancel();
      belowTitleAnimsRef.current.clear();
      titleMoveAnimRef.current?.cancel();
      titleMoveAnimRef.current = null;
      belowTitleSettleGenerationRef.current += 1;
      belowTitleSettlePendingRef.current = false;
      if (belowTitleSettleRafRef.current !== null) {
        cancelAnimationFrame(belowTitleSettleRafRef.current);
        belowTitleSettleRafRef.current = null;
      }
      if (coverFadeAnimRef.current) {
        coverFadeAnimRef.current.cancel();
        coverFadeAnimRef.current = null;
      }
    },
    [],
  );

  const getBelowTitleAnimations = (
    details: HTMLElement | null,
    rows: HTMLElement[],
  ) =>
    [
      ...(details?.getAnimations() ?? []),
      ...rows.flatMap((row) => row.getAnimations()),
    ].filter(
      (animation) =>
        animation.playState !== "finished" && animation.playState !== "idle",
    );

  const scheduleBelowTitleSettle = () => {
    if (belowTitleSettlePendingRef.current) return;
    belowTitleSettlePendingRef.current = true;
    const generation = ++belowTitleSettleGenerationRef.current;

    const waitForAnimations = () => {
      if (generation !== belowTitleSettleGenerationRef.current) return;
      const details = detailsFlipRef.current;
      const rows = details
        ? (Array.from(details.children).slice(1) as HTMLElement[])
        : [];
      const animations = getBelowTitleAnimations(details, rows);
      if (animations.length > 0) {
        void Promise.allSettled(animations.map((animation) => animation.finished))
          .then(waitForAnimations);
        return;
      }

      belowTitleSettleRafRef.current = requestAnimationFrame(() => {
        belowTitleSettleRafRef.current = null;
        if (generation !== belowTitleSettleGenerationRef.current) return;
        const currentDetails = detailsFlipRef.current;
        const currentRows = currentDetails
          ? (Array.from(currentDetails.children).slice(1) as HTMLElement[])
          : [];
        if (getBelowTitleAnimations(currentDetails, currentRows).length > 0) {
          waitForAnimations();
          return;
        }
        if (currentRows.length > 0) {
          prevBelowTitleTopRef.current = {
            top: currentRows[0].offsetTop,
            offsetParent: currentRows[0].offsetParent,
          };
        }
        belowTitleSettlePendingRef.current = false;
      });
    };

    waitForAnimations();
  };

  // When a wrapped title adds a line, the scrubber / transport / volume rows
  // are pushed down. Glide them from their previous layout offset so the extra
  // line eases in instead of snapping the whole lower half of the player.
  useLayoutEffect(() => {
    const details = detailsFlipRef.current;
    const rows = details
      ? (Array.from(details.children).slice(1) as HTMLElement[])
      : [];
    if (rows.length === 0) {
      prevBelowTitleTopRef.current = null;
      return;
    }
    // Only trust `offsetTop` while nothing is animating. A block FLIP makes the
    // transformed details block the row's offsetParent (offsetTop then jumps by
    // the whole stage offset when it ends), and the width transition changes
    // the number of wrapped title lines, so offsetTop moves mid-glide. A React
    // render during either used to fire a bogus FLIP on the lower rows — the
    // intermittent "sudden jump" when settling into the player-only stage.
    if (getBelowTitleAnimations(details, rows).length > 0) {
      prevBelowTitleTopRef.current = null;
      // Wait for the actual animations to finish. This remains safe if a stage
      // transition is paused or extended; no deadline can sample an intermediate
      // offsetTop, and no frame loop runs while an animation is idle.
      scheduleBelowTitleSettle();
      return;
    }
    const top = rows[0].offsetTop;
    const offsetParent = rows[0].offsetParent;
    const prev = prevBelowTitleTopRef.current;
    prevBelowTitleTopRef.current = { top, offsetParent };
    if (
      !allowTitleWrap ||
      prev === null ||
      prev.offsetParent !== offsetParent ||
      reducedMotion.matches
    ) {
      return;
    }
    const dy = prev.top - top;
    if (Math.abs(dy) < 0.5 || Math.abs(dy) > 260) return;
    const anims = belowTitleAnimsRef.current;
    for (const row of rows) {
      const existing = anims.get(row);
      if (existing) existing.cancel();
      const anim = row.animate(
        [{ transform: `translateY(${dy}px)` }, { transform: "none" }],
        { duration: MOTION_MS.slower, easing: MOTION_EASE.standard },
      );
      anims.set(row, anim);
      void anim.finished
        .catch(() => {})
        .then(() => {
          if (anims.get(row) === anim) anims.delete(row);
        });
    }
  });

  const clearDockHideTimer = useCallback(() => {
    if (dockHideTimerRef.current !== null) {
      window.clearTimeout(dockHideTimerRef.current);
      dockHideTimerRef.current = null;
    }
  }, []);

  const revealDock = useCallback(() => {
    clearDockHideTimer();
    setDockVisible(true);
  }, [clearDockHideTimer]);

  const scheduleDockHide = useCallback(
    (delayMs = 1400) => {
      clearDockHideTimer();
      if (
        dockHoveredRef.current ||
        dynamicMenuOpenRef.current ||
        karaokeSliderActiveRef.current
      ) {
        return;
      }
      dockHideTimerRef.current = window.setTimeout(() => {
        dockHideTimerRef.current = null;
        if (
          !dockHoveredRef.current &&
          !dynamicMenuOpenRef.current &&
          !karaokeSliderActiveRef.current
        ) {
          setDockVisible(false);
        }
      }, delayMs);
    },
    [clearDockHideTimer],
  );

  // Shared hit test for the dock hover zone. The capsule's own pointerleave
  // also uses it: when the dock slides up from hidden while the cursor rests
  // in the bottom strip, the moving pill can pass under the cursor and fire a
  // synthetic pointerleave while the cursor never left the extended zone.
  const isDockHoverPoint = useCallback((x: number, y: number) => {
    const pill = dockPillRef.current;
    const row = pill?.offsetParent as HTMLElement | null;
    const host = row?.offsetParent as HTMLElement | null;
    if (pill && row && host) {
      // Layout offsets ignore transforms, but the dock row's relative `top`
      // slide is part of its layout offset; subtract the current `top` so the
      // hover zone always matches the capsule's resting (visible) position.
      const hostRect = host.getBoundingClientRect();
      const rowTop =
        row.offsetTop - (Number.parseFloat(getComputedStyle(row).top) || 0);
      const left = hostRect.left + row.offsetLeft + pill.offsetLeft;
      const top = hostRect.top + rowTop + pill.offsetTop;
      return isPointInDockHoverZone(
        x,
        y,
        left,
        left + pill.offsetWidth,
        top,
        top + pill.offsetHeight,
        window.innerHeight,
      );
    }
    return isPointInDockHoverZone(
      x,
      y,
      window.innerWidth / 2 - DOCK_FALLBACK_PILL_WIDTH,
      window.innerWidth / 2 + DOCK_FALLBACK_PILL_WIDTH,
      window.innerHeight - DOCK_FALLBACK_BOTTOM_GAP - DOCK_FALLBACK_PILL_HEIGHT,
      window.innerHeight - DOCK_FALLBACK_BOTTOM_GAP,
      window.innerHeight,
    );
  }, []);

  const handleImmersivePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!mounted || !dockHoverArmedRef.current) return;
      const inDockArea = isDockHoverPoint(event.clientX, event.clientY);
      dockHoveredRef.current = inDockArea;
      if (inDockArea) {
        revealDock();
        return;
      }
      if (!dynamicMenuOpenRef.current && !karaokeSliderActiveRef.current) {
        scheduleDockHide(0);
      }
    },
    [mounted, isDockHoverPoint, revealDock, scheduleDockHide],
  );

  const handleImmersivePointerLeave = useCallback(() => {
    if (!dockHoverArmedRef.current) return;
    dockHoveredRef.current = false;
    scheduleDockHide(0);
  }, [scheduleDockHide]);

  // The dock hover zone now runs all the way to the bottom window edge, so a
  // pointer leaving the app through that edge must always release the hover
  // latch (the historical "dock never retracts" bug happened when the release
  // event was missed while the capsule appeared under a stationary cursor).
  // Keep the overlay's own pointerleave, and mirror it at the document edge /
  // window blur so a fast exit can never leave dockHoveredRef stuck true.
  useEffect(() => {
    const releaseDockHover = () => {
      if (!dockHoverArmedRef.current) return;
      dockHoveredRef.current = false;
      scheduleDockHide(0);
    };
    const rootEl = document.documentElement;
    rootEl.addEventListener("mouseleave", releaseDockHover);
    window.addEventListener("blur", releaseDockHover);
    return () => {
      rootEl.removeEventListener("mouseleave", releaseDockHover);
      window.removeEventListener("blur", releaseDockHover);
    };
  }, [scheduleDockHide]);

  const handleDockGuidePointerEnter = useCallback(() => {
    if (!dockHoverArmedRef.current) return;
    revealDock();
  }, [revealDock]);

  const handleDockPointerEnter = useCallback(() => {
    if (!dockHoverArmedRef.current) return;
    dockHoveredRef.current = true;
    revealDock();
  }, [revealDock]);

  const handleDockPointerLeave = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (
        dockHoverArmedRef.current &&
        isDockHoverPoint(event.clientX, event.clientY)
      ) {
        return;
      }
      dockHoveredRef.current = false;
      scheduleDockHide(0);
    },
    [isDockHoverPoint, scheduleDockHide],
  );

  const handleDynamicBgOpenChange = useCallback(
    (open: boolean) => {
      dynamicMenuOpenRef.current = open;
      if (open) {
        revealDock();
      } else {
        scheduleDockHide(0);
      }
    },
    [revealDock, scheduleDockHide],
  );

  useEffect(() => {
    return () => {
      clearDockHideTimer();
    };
  }, [clearDockHideTimer]);

  useEffect(() => {
    if (!mounted) return;
    revealDock();
    scheduleDockHide(2400);
    return () => clearDockHideTimer();
  }, [mounted, revealDock, scheduleDockHide, clearDockHideTimer]);

  useEffect(() => {
    if (!lyricsOpen || !track) return;
    // Fresh immersive entry (or track change): allow the one-time anchor
    // positioning for the queue panel again.
    queuePositionedForRef.current = null;
    queueScrollTopRef.current = null;
    dockHoveredRef.current = false;
    dockHoverArmedRef.current = false;
    const armTimer = window.setTimeout(() => {
      dockHoverArmedRef.current = true;
    }, MOTION_MS.slow);
    return () => window.clearTimeout(armTimer);
  }, [lyricsOpen, track?.id, trackNonce]);

  // Escape to close — but a pending transport decision swallows the first Esc
  // so cancelling the prompt never kicks the user out of the immersive stage.
  useEffect(() => {
    if (!mounted) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (queueDragCancelRef.current?.()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (useUiStore.getState().confirm) {
        e.preventDefault();
        e.stopPropagation();
        useUiStore.getState().dismissConfirm(false);
        return;
      }
      setLyricsOpen(false);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [mounted, setLyricsOpen]);

  const handleLyricLineClick = useCallback(
    (e: LyricLineMouseEvent) => {
      const targetMs = e.line.getLine()?.startTime;
      if (
        typeof targetMs !== "number" ||
        !Number.isFinite(targetMs) ||
        targetMs < 0
      ) {
        return;
      }
      // SPlayer pattern: notify AMLL with isSeek=true first so spring layout & interlude reset cleanly
      const player = lyricPlayerRef.current?.lyricPlayer;
      player?.setCurrentTime(Math.round(targetMs), true);
      player?.update(0);
      seekTo(targetMs / 1000);
      if (!usePlayerStore.getState().isPlaying) {
        setIsPlaying(true);
      }
    },
    [seekTo, setIsPlaying],
  );

  // The stage stays rendered while hidden (the wrapper gates on hasTrack) so the
  // WebGL backdrop can keep a painted frame warm; `mounted`/`visible` gate the
  // expensive lyric driver and dock animations instead.
  if (!track) return null;

  const localTrack = isLocalTrack(track);
  const amTrack = !localTrack && isAmTrack(track);
  const liked =
    !localTrack &&
    (isQqTrack(track)
      ? Boolean(track.sourceId && qqLikedMids.has(track.sourceId))
      : amTrack
        ? Boolean(
            (track.catalogId || track.sourceId) &&
              amLikedIds.has((track.catalogId || track.sourceId)!),
          )
        : likedIds.has(track.id));
  const isArtworkOnly = isSingleColumnStage;
  const isBalancedMargin = immersiveMarginMode === "balanced";
  const stageSideMargin = isBalancedMargin
    ? IMMERSIVE_EQUAL_MARGIN
    : IMMERSIVE_WIDE_SIDE_MARGIN;
  const stageColumnGap = isBalancedMargin
    ? IMMERSIVE_EQUAL_MARGIN
    : IMMERSIVE_WIDE_COLUMN_GAP;
  // Keep the queue vertically centered with resolution-stable insets derived
  // from the same clamp used by the left player. The 8px reduction makes the
  // queue a little taller than the player without changing its margin logic.
  const queueVerticalInset = isBalancedMargin
    ? `max(0px, calc(${stageSideMargin} - 8px))`
    : "16px";
  // The two-column stage keeps its original width whether or not the cover is
  // hidden; only the player-only stage widens (see the details width below).
  const playerWidth = isArtworkOnly
    ? undefined
    : `min(${IMMERSIVE_PLAYER_WIDTH}, calc(100vw - 64px))`;
  const detailsWidth = isArtworkOnly
    ? isPlayerOnlyStage
      ? IMMERSIVE_DETAILS_WIDTH_PLAYER_ONLY
      : IMMERSIVE_DETAILS_WIDTH
    : undefined;
  // Keep the exiting player column on its pre-compact layout while it fades:
  // otherwise the player-only width/title wrap snaps to the compact layout and
  // the original controls visibly change length during the opacity+blur fade.
  const frozenPlayerColLayout =
    isCompactCornerControls &&
    playerColPresence.closing &&
    !playerColSkipExitRef.current
      ? playerColExitLayoutRef.current
      : null;
  const colDetailsWidth = frozenPlayerColLayout
    ? frozenPlayerColLayout.detailsWidth
    : detailsWidth;
  const colAllowTitleWrap = frozenPlayerColLayout
    ? frozenPlayerColLayout.allowTitleWrap
    : allowTitleWrap;
  const renderPlayerCol =
    !isCompactCornerControls ||
    (playerColPresence.rendered && !playerColSkipExitRef.current);
  const rightPanelExitRect =
    showCornerLyrics && rightPanelPresence.closing && !reducedMotion.matches
      ? rightPanelExitRectRef.current
      : null;
  const renderRightPanel = !isArtworkOnly || Boolean(rightPanelExitRect);

  const handleOpenMore = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    openTrackMenu({
      x: rect.right,
      y: rect.bottom + 8,
      track,
      queueIndex: usePlayerStore.getState().currentIndex,
    });
  };

  // 伴奏胶囊的三态：仅在真正分离完成时为 active（图标 + 人声控制条），
  // 开启后尚未完成（含初始 idle 瞬间）一律视为 preparing（图标 + 进度/准备文字）。
  const karaokePreparing =
    karaokeEnabled && karaokePhase !== "active" && karaokePhase !== "error";
  const karaokeActive = karaokeEnabled && karaokePhase === "active";
  const karaokeView: "idle" | "preparing" | "active" = karaokePreparing
    ? "preparing"
    : karaokeActive
      ? "active"
      : "idle";
  const karaokeStatusText =
    karaokePhase === "downloading"
      ? t("karaoke.downloading", {
          percent: Math.round(karaokeProgress * 100),
        })
      : karaokePhase === "separating"
        ? t("karaoke.separating", {
            percent: Math.round(karaokeProgress * 100),
          })
        : t("karaoke.preparing");

  return (
    <div
      data-fullscreen-cover={isFullscreenCover ? "true" : undefined}
      className="relative z-10 flex-1 min-h-0 w-full flex flex-col"
      onPointerMove={handleImmersivePointerMove}
      onPointerLeave={handleImmersivePointerLeave}
      style={fullscreenPaletteVars}
    >
      {staticBgPresence.mounted && (
        <div
          aria-hidden="true"
          className="absolute inset-0 pointer-events-none"
          style={{
            opacity: dynamicBackground ? 0 : 1,
            transition: "opacity 520ms var(--ease-standard)",
          }}
        >
          <StaticCoverBackdrop
            coverUrl={track.album.picUrl}
            albumKey={staticBgAlbumKey(track)}
            styleMode={staticBgStyle}
            isPlaying={isPlaying}
            scroll={staticBgScroll}
            blurFallback={staticBgBlur}
            brightness={staticBgBrightness}
            compactControls={isCompactCornerControls}
            cornerLyrics={isCornerLyrics}
            active={visible && !dynamicBackground}
            windowVisible={windowVisible}
            onPaletteChange={setCoverPalette}
          />
        </div>
      )}

      {/* Top Drag Bar + Center Collapse Bar */}
      <div
        data-tauri-drag-region
        data-fc-zone-ink={isFullscreenCover ? effectivePalette.top.ink : undefined}
        className={`${
          isBalancedMargin ? "absolute inset-x-0 top-0" : "relative"
        } z-20 h-14 shrink-0`}
      >
        {/* Top center white grabber bar serves as the collapse control */}
        <button
          type="button"
          onClick={() => setLyricsOpen(false)}
          aria-label={t("immersive.closeAria")}
          data-tooltip={t("immersive.closeTitle")}
          className="group absolute left-1/2 -translate-x-1/2 top-2.5 h-8 px-8 flex items-center justify-center cursor-pointer rounded-full focus-visible:outline-white"
        >
          <span className="am-immersive-grabber block w-12 h-[5px] rounded-full bg-white/35 group-hover:bg-white/72 group-hover:w-14 group-active:scale-[0.97] transition-[width,background-color,transform] duration-150" />
        </button>
      </div>

      {/* Main Apple Music Stage (Two-Column Lyrics/Queue, Split Artwork / Details).
          The single-column artwork stage is grid-centered, so a wrapped title
          keeps the whole player vertically centered as it grows. */}
      <div
        className={`relative z-10 flex-1 min-h-0 w-full grid ${
          isBalancedMargin && !isArtworkOnly && !isCompactCornerControls
            ? "items-start"
            : "items-center"
        } ${
          isArtworkOnly
            ? "grid-cols-1"
            : isCompactCornerControls
              ? "grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] grid-rows-[minmax(0,1fr)] max-[760px]:grid-cols-1"
              : isBalancedMargin
                ? "grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] max-[760px]:grid-cols-1 max-[760px]:grid-rows-[auto_minmax(0,1fr)]"
                : "grid-cols-2 grid-rows-[minmax(0,1fr)] max-[760px]:grid-cols-1 max-[760px]:grid-rows-[auto_minmax(0,1fr)]"
        }`}
        style={{
          paddingLeft: stageSideMargin,
          paddingRight: stageSideMargin,
          paddingTop: isBalancedMargin ? stageSideMargin : 0,
          // Corner Controls float outside the grid, so an open lyrics/queue stage
          // keeps its usual bottom padding instead of being squeezed upward.
          paddingBottom:
            isCompactCornerControls && isArtworkOnly
              ? 24
              : isBalancedMargin
                ? stageSideMargin
                : 24,
          columnGap:
            isArtworkOnly || isCompactCornerControls
              ? undefined
              : stageColumnGap,
        }}
      >
        {/* Artwork + Native Apple Music Player Controls (omitted in compact
            bottom-left corner mode, where CompactCornerControls takes over).
            While the control fade-out finishes, the same column stays mounted
            so it can blur/fade away in place before unmounting. */}
        {renderPlayerCol ? (
        <div
          ref={playerColRef}
          data-fc-zone-ink={
            isFullscreenCover ? effectivePalette.controls.ink : undefined
          }
          className={`am-immersive-player-col shrink-0 ${
            isArtworkOnly
              ? "flex items-center justify-center"
              : isBalancedMargin
                ? "flex flex-col justify-self-start"
                : "flex flex-col justify-self-center"
          }`}
          style={{
            width: playerWidth,
            gap: isArtworkOnly ? "clamp(44px, 5.2vw, 84px)" : undefined,
            zoom: isArtworkOnly ? undefined : IMMERSIVE_PLAYER_ZOOM,
            pointerEvents: isCompactCornerControls ? "none" : undefined,
          }}
        >
          {showCoverDom && (
            <div
              ref={coverFlipRef}
              className={isArtworkOnly ? "shrink-0" : "flex justify-center mb-7"}
              style={
                ghostCoverRect
                  ? {
                      position: "fixed",
                      left: `${ghostCoverRect.left}px`,
                      top: `${ghostCoverRect.top}px`,
                      width: `${ghostCoverRect.width}px`,
                      height: `${ghostCoverRect.height}px`,
                      margin: 0,
                      pointerEvents: "none",
                    }
                  : isArtworkOnly
                    ? { width: "clamp(360px, min(60vh, 36vw), 560px)" }
                    : undefined
              }
            >
              <CoverStage
                coverUrl={track.album.picUrl}
                trackId={track.id}
                trackName={track.name}
                previousCoverUrl={prevQueueTrack?.album.picUrl}
                nextCoverUrl={nextQueueTrack?.album.picUrl}
                isPlaying={isPlaying}
                sizeClass="w-full aspect-square"
                onPrevious={() => {
                  setPrevAnimKey((k) => k + 1);
                  prevTrack();
                }}
                onNext={() => {
                  setNextAnimKey((k) => k + 1);
                  void nextTrack(false);
                }}
                onTogglePlay={() => {
                  setPlayBounceKey((k) => k + 1);
                  togglePlay();
                }}
              />
            </div>
          )}

          <div
            ref={detailsFlipRef}
            className={`am-immersive-details min-w-0 ${
              isArtworkOnly
                ? "flex shrink-0 flex-col justify-center"
                : "w-full"
            }`}
            style={colDetailsWidth ? { width: colDetailsWidth } : undefined}
          >
            {/* Same section gap the scrubber uses before the transport row:
                16px in the ordinary stage, 28px in the artwork-only stage. */}
            <div className={isArtworkOnly ? "mb-7" : "mb-4"}>
              <div ref={titleTextRef} className="select-text cursor-text">
                <AmMarquee
                  text={track.name}
                  active={
                    visible && windowVisible && isPlaying && !colAllowTitleWrap
                  }
                  wrap={colAllowTitleWrap}
                  // Player-only stage: the centered title gets 120% of the
                  // player width, shifted -10% so it overhangs both sides by
                  // 10% each while its centre stays aligned with the player.
                  style={
                    colAllowTitleWrap
                      ? { width: "120%", marginLeft: "-10%" }
                      : undefined
                  }
                  className={`am-immersive-title w-full ${
                    colAllowTitleWrap ? "am-immersive-title--wrap" : ""
                  } ${
                    isArtworkOnly
                      ? "text-[clamp(37.5px,4.25vh,50px)] font-bold tracking-[-0.04em] leading-[1.2] pb-[0.1em]"
                      : "text-[22px] font-bold tracking-[-0.025em] leading-snug"
                  }`}
                />
              </div>
              <div
                className={`flex items-center justify-between gap-3 ${
                  isArtworkOnly ? "mt-[6.86px]" : "mt-[3.92px]"
                } ${
                  isArtworkOnly
                    ? "text-[clamp(16px,2.1vh,20px)] leading-[1.35] text-white/72"
                    : "text-[15.5px] text-white/72"
                }`}
              >
                <div className="am-immersive-artist min-w-0 truncate">
                  <ArtistLinks
                    artists={track.artists}
                    source={track.source}
                    linkClassName="hover:text-white cursor-pointer transition-colors duration-150"
                  />
                </div>
                <div
                  className={`flex items-center gap-1 shrink-0 ${
                    isArtworkOnly ? "-my-2" : "-my-1.5 translate-y-px"
                  }`}
                >
                  {!localTrack && (
                    <button
                      type="button"
                      onClick={() => {
                        setHeartPopKey((k) => k + 1);
                        void toggleLikeTrack(track);
                      }}
                      aria-label={liked ? t("common.unlike") : t("common.like")}
                      data-tooltip={liked ? t("common.unlike") : t("common.like")}
                      className="am-pressable w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/14 cursor-pointer"
                      style={{
                        color: liked
                          ? "var(--accent)"
                          : "rgba(255,255,255,0.78)",
                      }}
                    >
                      <AmHeartIcon
                        key={heartPopKey}
                        filled={liked}
                        className={`w-5 h-5 ${heartPopKey > 0 ? "am-heart-pop" : ""}`}
                      />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleOpenMore}
                    aria-label={t("common.moreActions")}
                    data-tooltip={t("common.moreActions")}
                    className="am-pressable w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/14 text-white/78 cursor-pointer"
                  >
                    <AmMoreIcon className="w-5 h-5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Apple Music Capsule Scrubber + Center Lossless Badge */}
            <ImmersiveScrubber
              track={track}
              localTrack={localTrack}
              buffering={isBuffering && isPlaying}
              isArtworkOnly={isArtworkOnly}
              fullContrast={isFullscreenCover}
              onScrubPreviewChange={setScrubPreview}
            />

            {/* Native Apple Music SF Symbols Transport — a pending decision
                (e.g. clearing the manual "下一首播放" queue before switching
                play mode) takes over the entire row. */}
            {transportPrompt ? (
              <div
                className={`flex items-center justify-between gap-4 px-2 h-14 am-menu-pop ${
                  isArtworkOnly ? "mb-7" : "mb-5"
                }`}
              >
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => dismissConfirm(true)}
                    className="am-pressable h-10 px-4 rounded-full text-[13px] font-semibold text-white bg-white/12 hover:bg-white/22 cursor-pointer"
                  >
                    {transportPrompt.confirmLabel ?? t("common.confirm")}
                  </button>
                  <button
                    type="button"
                    onClick={() => dismissConfirm(false)}
                    className="am-pressable h-10 px-4 rounded-full text-[13px] font-semibold text-white/72 bg-white/8 hover:bg-white/18 cursor-pointer"
                  >
                    {transportPrompt.cancelLabel ?? t("common.cancel")}
                  </button>
                </div>
                <span className="min-w-0 text-[15px] font-semibold text-white/92 truncate">
                  {transportPrompt.title}
                </span>
              </div>
            ) : (
              <div
                className={`flex items-center justify-between px-2 ${
                  isArtworkOnly ? "mb-7" : "mb-5"
                }`}
              >
                <button
                  type="button"
                  onClick={toggleShuffle}
                  aria-label={t("player.shuffleOff")}
                  data-tooltip={
                    playMode === "shuffle"
                      ? t("player.shuffleOn")
                      : t("player.shuffleOff")
                  }
                  className="am-pressable am-transport-btn w-10 h-10 rounded-full flex items-center justify-center cursor-pointer"
                  style={{
                    color:
                      playMode === "shuffle"
                        ? "#ffffff"
                        : "rgba(255,255,255,0.58)",
                    backgroundColor:
                      playMode === "shuffle" ? "rgba(255,255,255,0.22)" : undefined,
                  }}
                >
                  <AmShuffleIcon className="w-[18px] h-[18px]" />
                </button>

                <div className="flex items-center gap-7">
                  <button
                    type="button"
                    onClick={() => {
                      setPrevAnimKey((k) => k + 1);
                      prevTrack();
                    }}
                    aria-label={t("common.previous")}
                    data-tooltip={t("common.previous")}
                    className="am-pressable am-transport-btn w-12 h-12 rounded-full flex items-center justify-center text-white/92 cursor-pointer"
                  >
                    <AmBackwardIcon animKey={prevAnimKey} className="w-9 h-7" />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setPlayBounceKey((k) => k + 1);
                      togglePlay();
                    }}
                    aria-label={isPlaying ? t("common.pause") : t("common.play")}
                    data-tooltip={isPlaying ? t("common.pause") : t("common.play")}
                    className="am-pressable am-transport-btn w-14 h-14 rounded-full flex items-center justify-center text-white cursor-pointer"
                  >
                    <span
                      key={playBounceKey}
                      className={`inline-flex items-center justify-center ${
                        playBounceKey > 0 ? "am-media-bounce" : ""
                      }`}
                    >
                      {isPlaying ? (
                        <AmPauseIcon className="w-9 h-9" />
                      ) : (
                        <AmPlayIcon className="w-9 h-9 ml-0.5" />
                      )}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setNextAnimKey((k) => k + 1);
                      void nextTrack(false);
                    }}
                    aria-label={t("common.next")}
                    data-tooltip={t("common.next")}
                    className="am-pressable am-transport-btn w-12 h-12 rounded-full flex items-center justify-center text-white/92 cursor-pointer"
                  >
                    <AmForwardIcon animKey={nextAnimKey} className="w-9 h-7" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={toggleLoopOne}
                  aria-label={t("player.loopOneOff")}
                  data-tooltip={
                    playMode === "loop-one"
                      ? t("player.loopOneOn")
                      : t("player.loopOneOff")
                  }
                  className="am-pressable am-transport-btn w-10 h-10 rounded-full flex items-center justify-center cursor-pointer"
                  style={{
                    color:
                      playMode === "loop-one"
                        ? "#ffffff"
                        : "rgba(255,255,255,0.58)",
                    backgroundColor:
                      playMode === "loop-one" ? "rgba(255,255,255,0.22)" : undefined,
                  }}
                >
                  {playMode === "loop-one" ? (
                    <AmRepeatOneIcon className="w-[18px] h-[18px]" />
                  ) : (
                    <AmRepeatIcon className="w-[18px] h-[18px]" />
                  )}
                </button>
              </div>
            )}

            {/* Apple Music Volume Bar */}
            <div className="flex items-center gap-3.5 px-1">
              <button
                type="button"
                onClick={() => {
                  setVolMinBumpKey((k) => k + 1);
                  toggleMute();
                }}
                aria-label={muted ? t("player.unmute") : t("player.mute")}
                data-tooltip={muted ? t("player.unmute") : t("player.mute")}
                className="h-6 inline-flex items-center justify-center text-white/58 hover:text-white transition-colors duration-150 shrink-0 cursor-pointer"
              >
                <span
                  key={volMinBumpKey}
                  className={`inline-flex ${volMinBumpKey > 0 ? "am-volume-bump" : ""}`}
                >
                  <AmVolumeIcon
                    level={muted || volume === 0 ? "muted" : "low"}
                    className="w-[18px] h-[18px]"
                  />
                </span>
              </button>
              <AmSlider
                value={muted ? 0 : volume}
                max={1}
                step={0.005}
                ariaLabel={t("player.volume")}
                variant="overlay"
                fillOpacityScale={isFullscreenCover ? 1 : 0.8}
                onChange={(val) => setVolume(val)}
                onEdgeHit={(edge) => {
                  if (edge === "min") setVolMinBumpKey((k) => k + 1);
                  else setVolMaxBumpKey((k) => k + 1);
                }}
                className="flex-1"
              />
              <button
                type="button"
                onClick={() => {
                  setVolMaxBumpKey((k) => k + 1);
                  setVolume(1);
                }}
                aria-label={t("player.maxVolume")}
                data-tooltip={t("player.maxVolume")}
                className="h-6 inline-flex items-center justify-center text-white/58 hover:text-white transition-colors duration-150 shrink-0 cursor-pointer"
              >
                <span
                  key={volMaxBumpKey}
                  className={`inline-flex ${volMaxBumpKey > 0 ? "am-volume-bump" : ""}`}
                >
                  <AmVolumeIcon level="high" className="w-[18px] h-[18px]" />
                </span>
              </button>
            </div>
          </div>
        </div>
        ) : !isArtworkOnly ? (
          <div aria-hidden="true" className="max-[760px]:hidden" />
        ) : null}

        {/* Right panel: both panels stay mounted across stage switches so their
            scroll offsets are preserved; only visibility + fade-in changes.
            Enabling Corner Lyrics keeps it pinned briefly for the exit fade. */}
        {renderRightPanel && (
          <div
            ref={rightPanelRef}
            aria-hidden={rightPanelExitRect ? true : undefined}
            data-fc-zone-ink={
              isFullscreenCover ? effectivePalette.lyrics.ink : undefined
            }
            className="relative min-w-0 w-full h-full"
            style={
              rightPanelExitRect
                ? {
                    position: "fixed",
                    left: `${rightPanelExitRect.left}px`,
                    top: `${rightPanelExitRect.top}px`,
                    width: `${rightPanelExitRect.width}px`,
                    height: `${rightPanelExitRect.height}px`,
                    margin: 0,
                    zIndex: 30,
                    pointerEvents: "none",
                  }
                : undefined
            }
          >
            {/* AMLL Spring-Physics Word-by-Word Lyrics */}
            <div
              className={`absolute inset-0 flex justify-center ${
                stageMode === "lyrics"
                  ? "am-stage-fade-in"
                  : "invisible pointer-events-none"
              }`}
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
            {/* The hover probe sits on the wrapper — the full lyric viewport —
                rather than on the mask, so the hit area does not depend on the
                mask's fade implementation. */}
            <div
              ref={lyricViewportRef}
              className="relative w-full max-w-[600px] h-full"
            >
              <div
                className="relative w-full h-full am-lyrics-mask"
                style={{ isolation: "isolate" }}
                data-show-translation={showLyricTranslation ? "true" : "false"}
                data-show-romaji={showLyricRomaji ? "true" : "false"}
              >
                {lyricsLoading ? (
                  <div className="h-full flex items-center justify-center text-white/65 gap-2">
                    <Loader2 className="w-5 h-5 animate-spin" />
                    <span className="text-[15px]">{t("lyrics.loading")}</span>
                  </div>
                ) : displayLyrics.length === 0 ? (
                  <div className="h-full flex items-center text-[24px] font-bold text-white/45">
                    {t("lyrics.instrumental")}
                  </div>
                ) : (
                  <LyricPlayer
                    ref={lyricPlayerRef}
                    className="w-full h-full am-amll-lyrics"
                    style={lyricPlayerStyle}
                    lyricLines={displayLyrics}
                    currentTime={initialLyricTimeMs}
                    isSeeking
                    playing={lyricPlaying}
                    disabled
                    alignPosition={0.35}
                    alignAnchor="center"
                    wordFadeWidth={0.5}
                    enableSpring={!reducedMotion.matches}
                    enableBlur={!reducedMotion.matches}
                    enableScale={!reducedMotion.matches}
                    onLyricLineClick={handleLyricLineClick}
                  />
                )}
              </div>
            </div>
            </div>

            {/* Embedded Immersive Up Next Queue (mounted only when active; scroll
                position is preserved via refs across Lyrics ⇄ Queue switches) */}
            {stageMode === "queue" && (
              <ImmersiveQueuePanel
                visible={visible}
                queueVerticalInset={queueVerticalInset}
                scrollTopRef={queueScrollTopRef}
                positionedForRef={queuePositionedForRef}
                lastNonceRef={queueLastNonceRef}
                dragCancelRef={queueDragCancelRef}
              />
            )}
          </div>
        )}
      </div>

      {/* Bottom-left compact corner controls (Full-bleed Cover option);
          kept mounted briefly on close so the capsule can slide back out. */}
      {compactPresence.rendered && (
        <CompactCornerControls
          track={track}
          controlsZoneInk={effectivePalette.controls.ink}
          dockZoneInk={effectivePalette.dock.ink}
          visible={visible}
          windowVisible={windowVisible}
          onScrubPreviewChange={setScrubPreview}
          closing={compactPresence.closing}
        />
      )}

      {/* Bottom-right single-line lyric (Full-bleed Cover option);
          kept mounted briefly on close so its exit fade can finish. */}
      {cornerPresence.rendered && (
        <CornerSingleLyric
          lyrics={lyrics}
          zoneInk={effectivePalette.lyrics.ink}
          glowRgb={
            effectivePalette.lyrics.ink === "dark"
              ? effectivePalette.inkDarkRgb
              : effectivePalette.inkLightRgb
          }
          visible={visible}
          windowVisible={windowVisible}
          isPlaying={isPlaying}
          trackNonce={trackNonce}
          seekNonce={seekNonce}
          scrubPreview={scrubPreview}
          showTranslation={showLyricTranslation}
          showRomaji={showLyricRomaji}
          closing={cornerPresence.closing}
        />
      )}

      {/* Bottom guide bar reveals the immersive Dock on hover */}
      <button
        type="button"
        aria-hidden={dockVisible || undefined}
        tabIndex={dockVisible ? -1 : 0}
        aria-label={t("immersive.showDock")}
        // The bottom guide is just another grabber: keep it on the top bar's
        // ink zone so its colour always matches the top grabber, even when the
        // dock region samples a different part of the cover.
        data-fc-zone-ink={
          isFullscreenCover ? effectivePalette.top.ink : undefined
        }
        onPointerEnter={handleDockGuidePointerEnter}
        onFocus={revealDock}
        className={`group absolute left-1/2 -translate-x-1/2 bottom-3.5 z-20 h-8 px-8 flex items-center justify-center cursor-pointer rounded-full transition-opacity duration-[var(--dur-base)] ease-[var(--ease-standard)] focus-visible:outline-white ${
          dockVisible ? "opacity-0 pointer-events-none" : "opacity-100"
        }`}
      >
        <span className="am-immersive-grabber block w-12 h-[5px] rounded-full bg-white/35 group-hover:bg-white/72 group-hover:w-14 group-active:scale-[0.97] transition-[width,background-color,transform] duration-150" />
      </button>

      {/* Bottom Apple Music Immersive Mode Dock (Lyrics / Queue / Pure Cover / Translation) */}
      <div
        aria-hidden={!dockVisible || undefined}
        data-dock-mode={immersiveDockMode}
        data-fc-zone-ink={
          isFullscreenCover ? effectivePalette.dock.ink : undefined
        }
        className="am-dock-row relative z-10 h-14 px-8 pb-3 flex items-center justify-center shrink-0"
        style={{
          // Slide with relative `top` rather than transform/opacity: Chromium
          // disables the pill's backdrop-filter while an ancestor is moving
          // via compositor transform, and any ancestor `opacity < 1` creates a
          // Backdrop Root, which made the blur snap in only once the reveal
          // finished. Layout-offset animation repaints the glass every frame.
          top: dockVisible ? "0px" : "calc(3.5rem + 18px)",
          pointerEvents: dockVisible ? "auto" : "none",
          transition: "top var(--dur-base) var(--ease-standard)",
        }}
        onFocusCapture={revealDock}
        onBlurCapture={() => scheduleDockHide(600)}
      >
        <div
          ref={dockPillRef}
          className="am-immersive-dock-pill inline-flex items-center gap-1 p-1 rounded-full bg-white/[0.11] border border-white/[0.14] shadow-[0_12px_32px_rgba(0,0,0,0.35)]"
          onPointerEnter={handleDockPointerEnter}
          onPointerLeave={handleDockPointerLeave}
        >
          <button
            type="button"
            data-dock-item="lyrics"
            onClick={() => toggleStageMode("lyrics")}
            data-tooltip={t("immersive.lyricsViewTitle")}
            aria-label={t("immersive.lyricsView")}
            aria-pressed={stageMode === "lyrics"}
            className={`am-dock-btn h-8 rounded-full inline-flex items-center text-[12.5px] font-semibold cursor-pointer ${
              stageMode === "lyrics"
                ? "bg-white/24 text-white"
                : "text-white/62 hover:text-white hover:bg-white/10"
            }`}
          >
            <AmLyricsIcon
              filled={stageMode === "lyrics"}
              className="w-4 h-4 shrink-0"
            />
            <span className="am-dock-btn-label">
              <span className="am-dock-btn-text">{t("player.lyrics")}</span>
            </span>
          </button>

          <button
            type="button"
            data-dock-item="queue"
            onClick={() => toggleStageMode("queue")}
            data-tooltip={t("immersive.queueViewTitle")}
            aria-label={t("player.queue")}
            aria-pressed={stageMode === "queue"}
            className={`am-dock-btn h-8 rounded-full inline-flex items-center text-[12.5px] font-semibold cursor-pointer ${
              stageMode === "queue"
                ? "bg-white/24 text-white"
                : "text-white/62 hover:text-white hover:bg-white/10"
            }`}
          >
            <AmQueueIcon className="w-4 h-4 shrink-0" />
            <span className="am-dock-btn-label">
              <span className="am-dock-btn-text">{t("player.queueShort")}</span>
            </span>
          </button>

          <div
            aria-hidden="true"
            className="am-immersive-dock-sep w-px h-4 bg-white/18 mx-0.5 shrink-0"
          />

          <DynamicBgTrigger
            detectedBpm={detectedBpm}
            isPlaying={isPlaying}
            onOpenChange={handleDynamicBgOpenChange}
          />

          {!amTrack && (
            <div className="inline-flex items-center shrink-0">
              <div
                data-dock-item="karaoke"
              data-karaoke={karaokeView}
              onClick={(e) => {
                // Active view owns a slider; its icon button handles the
                // toggle, so only idle / preparing expand the hit area to the
                // whole capsule (clicking "下载中/准备中" cancels too).
                if (karaokeView === "active") return;
                if ((e.target as HTMLElement).closest(".am-karaoke-slider"))
                  return;
                karaokeSliderActiveRef.current = false;
                revealDock();
                toggleKaraoke();
              }}
              className={`am-karaoke-capsule h-8 rounded-full inline-flex items-center text-[12.5px] font-semibold shrink-0 ${
                karaokeView === "idle"
                  ? "text-white/55 hover:bg-white/12 hover:text-white/90 cursor-pointer"
                  : karaokeView === "preparing"
                    ? "bg-white/24 text-white cursor-pointer"
                    : "bg-white/24 text-white"
              }`}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  karaokeSliderActiveRef.current = false;
                  revealDock();
                  toggleKaraoke();
                }}
                data-tooltip={
                  !karaokeEnabled
                    ? karaokeQuality === "high"
                      ? t("karaoke.enableHigh")
                      : t("karaoke.enable")
                    : karaokeActive
                      ? karaokeProvider
                        ? t("karaoke.disableWithProvider", {
                            detail: `${karaokeQuality === "high" ? t("karaoke.highPrefix") : ""}${karaokeProvider}`,
                          })
                        : t("karaoke.disable")
                      : karaokeMessage || t("karaoke.processingCancel")
                }
                aria-label={t("karaoke.aria")}
                aria-pressed={karaokeEnabled}
                className="am-karaoke-icon-btn am-pressable rounded-full focus-visible:outline-white"
              >
                <span className="am-karaoke-icon-layer am-karaoke-icon-loader">
                  <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                </span>
                <span className="am-karaoke-icon-layer am-karaoke-icon-sing">
                  <AmSingIcon
                    filled={karaokeEnabled}
                    className="w-4 h-4 shrink-0"
                  />
                </span>
              </button>
              <span
                className="am-karaoke-status"
                aria-hidden={karaokeView !== "preparing" || undefined}
              >
                {karaokeStatusText}
              </span>
              <div
                className="am-karaoke-slider"
                aria-hidden={karaokeView !== "active" || undefined}
                onPointerDown={() => {
                  karaokeSliderActiveRef.current = true;
                  revealDock();
                }}
              >
                <AmSlider
                  value={karaokeVocalLevel}
                  min={0}
                  max={1}
                  step={0.01}
                  ariaLabel={t("karaoke.vocalLevelAria")}
                  variant="overlay"
                  formatTooltip={(val) =>
                    t("karaoke.vocalTooltip", {
                      percent: Math.round(val * 100),
                    })
                  }
                  onChange={(val) => setKaraokeVocalLevel(val)}
                  onCommit={() => {
                    karaokeSliderActiveRef.current = false;
                    scheduleDockHide(800);
                  }}
                  className="w-[76px]"
                />
              </div>
            </div>
          </div>
          )}

          {hasTranslation && (
            <button
              type="button"
              onClick={() => {
                wakeLyrics(2000);
                void updateSettings({
                  showLyricTranslation: !showLyricTranslation,
                });
              }}
              data-tooltip={
                showLyricTranslation
                  ? t("lyrics.hideTranslation")
                  : t("lyrics.showTranslation")
              }
              aria-label={t("lyrics.translation")}
              aria-pressed={showLyricTranslation}
              className={`am-pressable w-8 h-8 rounded-full flex items-center justify-center text-[12px] font-semibold cursor-pointer shrink-0 ${
                showLyricTranslation
                  ? "bg-white/24 text-white"
                  : "text-white/55 hover:bg-white/12 hover:text-white/90"
              }`}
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
            data-tooltip={
                showLyricRomaji ? t("lyrics.hideRomaji") : t("lyrics.showRomaji")
              }
              aria-label={t("lyrics.romaji")}
              aria-pressed={showLyricRomaji}
              className={`am-pressable w-8 h-8 rounded-full flex items-center justify-center text-[12px] font-semibold cursor-pointer shrink-0 ${
                showLyricRomaji
                  ? "bg-white/24 text-white"
                  : "text-white/55 hover:bg-white/12 hover:text-white/90"
              }`}
            >
              {t("lyrics.romajiBadge")}
            </button>
          )}
        </div>

        <div
          aria-hidden="true"
          className="inline-flex items-center h-0 overflow-hidden pointer-events-none select-none shrink-0"
        >
          <span
            className="am-dock-cw-slot text-[12.5px] font-semibold"
            data-for="lyrics"
          >
            <span className="am-dock-cw-text">{t("player.lyrics")}</span>
          </span>
          <span
            className="am-dock-cw-slot text-[12.5px] font-semibold"
            data-for="queue"
          >
            <span className="am-dock-cw-text">{t("player.queueShort")}</span>
          </span>
          <span
            className="am-dock-cw-slot text-[12.5px] font-semibold"
            data-for="dynbg"
          >
            <span className="am-dock-cw-text">{t("dynbg.short")}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
