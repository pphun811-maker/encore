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
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { getLiveAudioTime } from "../hooks/useAudioEngine";
import { useLongPressReorder } from "../hooks/useLongPressReorder";
import { useWindowActivity } from "../hooks/useWindowActivity";
import { useI18n } from "../i18n";
import { formatSeconds, resizeCover } from "../lib/format";
import { PLAYED_ROW_MUTED_CLASS } from "../lib/trackRowStyle";
import { useLyricAutoAlign } from "../lib/lyricAutoAlign";
import { manualNextBlockLength } from "../lib/manualNextQueue";
import { MOTION_EASE, MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../lib/motion";
import { queueAnchorScrollTop } from "../lib/queueAnchor";
import { useFlipReorder } from "../lib/useFlipReorder";
import { useScrollEdges } from "../lib/useScrollEdges";
import { isLocalTrack } from "../lib/track";
import { reducedMotion } from "../lib/liquid-glass.js";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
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
import { CoverStage } from "./CoverStage";
import { DynamicBgTrigger } from "./DynamicBgPopover";
import { FluidMeshBackdrop } from "./FluidMeshBackdrop";
import { LocalFormatBadge } from "./LocalFormatBadge";

type StageMode = "lyrics" | "queue" | "artwork";

// The dock's hover zone is the dock capsule itself (a rounded-full pill), so
// the gap under the capsule — and the window edge below it — stays inert.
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
const IMMERSIVE_EQUAL_MARGIN = "clamp(48px, 8.5vh, 76px)";
const IMMERSIVE_WIDE_SIDE_MARGIN = "clamp(32px, 5vw, 96px)";
const IMMERSIVE_WIDE_COLUMN_GAP = "clamp(24px, 3vw, 56px)";
// One hairline definition shared by every section break in the up-next list
// (history → queue, manual 下一首 block → rest), so the two never drift apart.
const QUEUE_DIVIDER_CLASS = "mx-2 my-1.5 h-px bg-white/12";

export function LyricsOverlay() {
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
  const audioLevel = useUiStore((s) => s.settings.audioLevel);
  const dynamicBackground = useUiStore((s) => s.settings.dynamicBackground);
  const dynamicBgStyle = useUiStore((s) => s.settings.dynamicBgStyle);
  const dynamicBgSpeed = useUiStore((s) => s.settings.dynamicBgSpeed);
  const dynamicBgBpmSync = useUiStore((s) => s.settings.dynamicBgBpmSync);
  const immersiveMarginMode = useUiStore(
    (s) => s.settings.immersiveMarginMode,
  );
  const immersiveDockMode = useUiStore(
    (s) => s.settings.immersiveDockMode,
  );
  const updateSettings = useUiStore((s) => s.updateSettings);

  const queue = usePlayerStore((s) => s.queue);
  const queueHistory = usePlayerStore((s) => s.history);
  const insertedNextIds = usePlayerStore((s) => s.insertedNextIds);
  const queueOrderNonce = usePlayerStore((s) => s.queueOrderNonce);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);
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
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const playTrackNow = usePlayerStore((s) => s.playTrackNow);
  const reorderQueue = usePlayerStore((s) => s.reorderQueue);
  const toggleKaraoke = usePlayerStore((s) => s.toggleKaraoke);
  const setKaraokeVocalLevel = usePlayerStore((s) => s.setKaraokeVocalLevel);

  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);

  const track = queue[currentIndex] ?? null;

  const { visible: windowVisible, focused: windowFocused } = useWindowActivity();

  const { mounted, visible } = useAnimatedPresence(
    lyricsOpen && Boolean(track),
    MOTION_MS.base + MOTION_EXIT_BUFFER_MS,
  );
  const [stageMode, setStageMode] = useState<StageMode>("lyrics");
  const [detectedBpm, setDetectedBpm] = useState<number | null>(null);
  const [lyricWake, setLyricWake] = useState(false);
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
  const maintainAutoAlign = useLyricAutoAlign(
    lyricPlayerRef,
    lyricViewportRef,
  );
  const activeQueueRowRef = useRef<HTMLButtonElement | null>(null);
  const queueScrollRef = useRef<HTMLDivElement | null>(null);
  const queueScrollTopRef = useRef<number | null>(null);
  const queuePositionedForRef = useRef<number | null>(null);
  const queueLastNonceRef = useRef(queueOrderNonce);
  const queueDragCancelRef = useRef<(() => boolean) | null>(null);
  const lyricsSeekedForRef = useRef<number | null>(null);
  // Guard the two time-sync effects below so merely toggling lyrics/queue does
  // not look like a seek. The one-time entry seek is handled by the rAF clock.
  const lastExplicitSeekRef = useRef({ nonce: seekNonce, preview: scrubPreview });
  const lastPausedTimeRef = useRef(currentTime);
  const seekNonceRef = useRef(seekNonce);
  const scrubPreviewRef = useRef(scrubPreview);
  const pausedTimeRef = useRef(currentTime);
  seekNonceRef.current = seekNonce;
  scrubPreviewRef.current = scrubPreview;
  pausedTimeRef.current = currentTime;
  const dockPillRef = useRef<HTMLDivElement | null>(null);
  const coverFlipRef = useRef<HTMLDivElement | null>(null);
  const detailsFlipRef = useRef<HTMLDivElement | null>(null);
  const stageFlipRef = useRef<
    Array<{ el: HTMLDivElement; rect: DOMRect }> | null
  >(null);
  // Live WAAPI animations, so a rapid mode switch cancels the in-flight glide before measuring
  // the "First" rect again (otherwise the new one starts from a half-animated position).
  const stageFlipAnimsRef = useRef<Map<HTMLElement, Animation>>(new Map());
  const lyricWakeTimerRef = useRef<number | null>(null);
  const dockHideTimerRef = useRef<number | null>(null);
  const dockHoveredRef = useRef(false);
  // Hover is ignored for a short window after entering so the click position
  // on the home mini-cover cannot latch the dock open as the overlay mounts.
  const dockHoverArmedRef = useRef(false);
  const dynamicMenuOpenRef = useRef(false);
  const karaokeSliderActiveRef = useRef(false);

  const wakeLyrics = useCallback((durationMs = 2000) => {
    if (lyricWakeTimerRef.current !== null) {
      window.clearTimeout(lyricWakeTimerRef.current);
    }
    setLyricWake(true);
    lyricWakeTimerRef.current = window.setTimeout(() => {
      lyricWakeTimerRef.current = null;
      setLyricWake(false);
    }, durationMs);
  }, []);

  // Pressing the active lyrics/queue button again closes it back to the pure
  // artwork stage. The cover and details blocks' rects are captured before
  // the switch so the layout effect below can glide them to their new spots.
  const toggleStageMode = useCallback(
    (mode: Exclude<StageMode, "artwork">) => {
      const els = [coverFlipRef.current, detailsFlipRef.current].filter(
        (el): el is HTMLDivElement => el !== null,
      );
      stageFlipRef.current = els.map((el) => ({
        el,
        rect: el.getBoundingClientRect(),
      }));
      if (mode === "lyrics" && stageMode !== "lyrics") {
        wakeLyrics(2000);
      }
      setStageMode((current) => (current === mode ? "artwork" : mode));
    },
    [stageMode, wakeLyrics],
  );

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
    const anims = stageFlipAnimsRef.current;
    for (const anim of anims.values()) anim.cancel();
    anims.clear();
    if (!pairs || pairs.length === 0 || reducedMotion.matches) return;
    for (const { el, rect } of pairs) {
      if (!el.isConnected) continue;
      const to = el.getBoundingClientRect();
      const dx = rect.left - to.left;
      const dy = rect.top - to.top;
      const sx = to.width > 0 ? rect.width / to.width : 1;
      const sy = to.height > 0 ? rect.height / to.height : 1;
      if (
        Math.abs(dx) < 0.5 &&
        Math.abs(dy) < 0.5 &&
        Math.abs(sx - 1) < 0.005 &&
        Math.abs(sy - 1) < 0.005
      ) {
        continue;
      }
      const animation = el.animate(
        [
          {
            transformOrigin: "top left",
            transform: `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`,
          },
          { transformOrigin: "top left", transform: "none" },
        ],
        { duration: MOTION_MS.slower, easing: MOTION_EASE.standard },
      );
      anims.set(el, animation);
      void animation.finished
        .catch(() => {})
        .then(() => {
          if (anims.get(el) === animation) anims.delete(el);
        });
    }
  }, [stageMode]);

  useEffect(
    () => () => {
      for (const anim of stageFlipAnimsRef.current.values()) anim.cancel();
      stageFlipAnimsRef.current.clear();
    },
    [],
  );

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

  const handleImmersivePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!mounted || !dockHoverArmedRef.current) return;
      const pill = dockPillRef.current;
      const row = pill?.offsetParent as HTMLElement | null;
      const host = row?.offsetParent as HTMLElement | null;
      let inDockArea: boolean;
      if (pill && row && host) {
        // Layout offsets ignore the slide transform, so the zone stays on the
        // dock's resting capsule even while the dock is tucked away.
        const hostRect = host.getBoundingClientRect();
        const left = hostRect.left + row.offsetLeft + pill.offsetLeft;
        const top = hostRect.top + row.offsetTop + pill.offsetTop;
        inDockArea = isPointInCapsule(
          event.clientX,
          event.clientY,
          left,
          left + pill.offsetWidth,
          top,
          top + pill.offsetHeight,
        );
      } else {
        inDockArea = isPointInCapsule(
          event.clientX,
          event.clientY,
          window.innerWidth / 2 - DOCK_FALLBACK_PILL_WIDTH,
          window.innerWidth / 2 + DOCK_FALLBACK_PILL_WIDTH,
          window.innerHeight - DOCK_FALLBACK_BOTTOM_GAP - DOCK_FALLBACK_PILL_HEIGHT,
          window.innerHeight - DOCK_FALLBACK_BOTTOM_GAP,
        );
      }
      dockHoveredRef.current = inDockArea;
      if (inDockArea) {
        revealDock();
        return;
      }
      if (!dynamicMenuOpenRef.current && !karaokeSliderActiveRef.current) {
        scheduleDockHide(0);
      }
    },
    [mounted, revealDock, scheduleDockHide],
  );

  const handleImmersivePointerLeave = useCallback(() => {
    if (!dockHoverArmedRef.current) return;
    dockHoveredRef.current = false;
    scheduleDockHide(0);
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

  const handleDockPointerLeave = useCallback(() => {
    dockHoveredRef.current = false;
    scheduleDockHide(0);
  }, [scheduleDockHide]);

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
      if (lyricWakeTimerRef.current !== null) {
        window.clearTimeout(lyricWakeTimerRef.current);
      }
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
    // positioning for both panels again.
    queuePositionedForRef.current = null;
    queueScrollTopRef.current = null;
    lyricsSeekedForRef.current = null;
    dockHoveredRef.current = false;
    dockHoverArmedRef.current = false;
    lastExplicitSeekRef.current = {
      nonce: seekNonceRef.current,
      preview: scrubPreviewRef.current,
    };
    lastPausedTimeRef.current = pausedTimeRef.current;
    const armTimer = window.setTimeout(() => {
      dockHoverArmedRef.current = true;
    }, MOTION_MS.slow);
    return () => window.clearTimeout(armTimer);
  }, [lyricsOpen, track]);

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
  const displayLyrics = useMemo(() => {
    return structuredClone(lyrics);
  }, [lyrics]);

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

  // Anchor the current row only once per track / immersive entry. When the
  // user switches back from lyrics, restore the cached scrollTop instead so
  // toggling panels never replays the long smooth scroll.
  useEffect(() => {
    if (!mounted || !visible || stageMode !== "queue") return;
    const reordered = queueLastNonceRef.current !== queueOrderNonce;
    queueLastNonceRef.current = queueOrderNonce;
    const raf = requestAnimationFrame(() => {
      const container = queueScrollRef.current;
      if (!container) return;
      // A shuffle reorder already animates every row into place. Keep the
      // current scroll offset instead of also smooth-scrolling to the current
      // row, which would fight the position animation.
      if (reordered) {
        queuePositionedForRef.current = currentIndex;
        if (queueScrollTopRef.current !== null) {
          container.scrollTop = queueScrollTopRef.current;
        }
        return;
      }
      if (queuePositionedForRef.current !== currentIndex) {
        const row = activeQueueRowRef.current;
        if (row) {
          // Park the row at a fixed ratio of the viewport height instead of
          // centring it, so the history block above only shows its last entry.
          container.scrollTo({
            top: queueAnchorScrollTop(container, row),
            behavior: "smooth",
          });
        }
        queuePositionedForRef.current = currentIndex;
      } else if (queueScrollTopRef.current !== null) {
        container.scrollTop = queueScrollTopRef.current;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [currentIndex, mounted, queue.length, queueOrderNonce, visible, stageMode]);

  // Allow AMLL LyricPlayer springs to settle briefly when paused/seeking/resizing, then halt its rAF loop
  useEffect(() => {
    if (!mounted || !visible || !windowVisible || stageMode !== "lyrics") return;
    if (isPlaying) {
      if (lyricWakeTimerRef.current !== null) {
        window.clearTimeout(lyricWakeTimerRef.current);
        lyricWakeTimerRef.current = null;
      }
      setLyricWake(false);
      return;
    }
    wakeLyrics(1800);
  }, [
    mounted,
    visible,
    windowVisible,
    stageMode,
    isPlaying,
    track?.id,
    displayLyrics,
    seekNonce,
    scrubPreview,
    wakeLyrics,
  ]);

  useEffect(() => {
    if (!mounted || !visible || !windowVisible || stageMode !== "lyrics" || isPlaying) {
      return;
    }
    const onResize = () => wakeLyrics(1500);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [mounted, visible, windowVisible, stageMode, isPlaying, wakeLyrics]);

  // High-precision 60fps integer-millisecond clock feed directly to AMLL (zero React re-renders)
  useEffect(() => {
    if (
      !mounted ||
      !visible ||
      !windowVisible ||
      stageMode !== "lyrics" ||
      displayLyrics.length === 0
    ) {
      return;
    }

    const pushTime = (isSeek = false) => {
      const player = lyricPlayerRef.current?.lyricPlayer;
      if (!player) return;
      const ms = Math.max(0, Math.round(getLiveAudioTime() * 1000));
      player.setCurrentTime(ms, isSeek);
    };

    // Snap once per track / immersive entry. Switching back from the queue
    // panel feeds time without a seek so AMLL keeps its cached scroll offset,
    // avoiding the slide from the top of the lyrics.
    if (lyricsSeekedForRef.current !== track?.id) {
      pushTime(true);
      lyricsSeekedForRef.current = track?.id ?? null;
    } else {
      pushTime(false);
    }

    if (!isPlaying) return;

    let rafId = 0;
    const tick = () => {
      pushTime(false);
      maintainAutoAlign();
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [
    mounted,
    visible,
    windowVisible,
    stageMode,
    isPlaying,
    displayLyrics,
    track?.id,
    maintainAutoAlign,
  ]);

  // Reflect explicit seeks (slider scrub, SMTC seek, or keyboard seek) immediately.
  // Toggling stageMode alone must not be treated as a seek, otherwise AMLL resets
  // its scroll to the top every time the lyrics panel is reopened.
  useEffect(() => {
    if (!mounted || !visible || stageMode !== "lyrics") return;
    const player = lyricPlayerRef.current?.lyricPlayer;
    if (!player) return;
    if (
      lastExplicitSeekRef.current.nonce === seekNonce &&
      lastExplicitSeekRef.current.preview === scrubPreview
    ) {
      return;
    }
    lastExplicitSeekRef.current = { nonce: seekNonce, preview: scrubPreview };
    const targetSec = scrubPreview ?? getLiveAudioTime();
    player.setCurrentTime(Math.max(0, Math.round(targetSec * 1000)), true);
    lyricsSeekedForRef.current = track?.id ?? null;
  }, [seekNonce, scrubPreview, mounted, visible, stageMode, track?.id]);

  // Keep paused lyric position synced if currentTime updates while paused.
  // Use a non-seek push: real seeks are already handled above, and forcing a
  // seek here was another source of the repeated slide-from-top animation.
  useEffect(() => {
    if (!mounted || !visible || stageMode !== "lyrics" || isPlaying) return;
    if (lastPausedTimeRef.current === currentTime) return;
    const player = lyricPlayerRef.current?.lyricPlayer;
    if (!player) return;
    lastPausedTimeRef.current = currentTime;
    player.setCurrentTime(Math.max(0, Math.round(currentTime * 1000)), false);
    lyricsSeekedForRef.current = track?.id ?? null;
  }, [isPlaying, currentTime, mounted, visible, stageMode, track?.id]);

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
      lyricPlayerRef.current?.lyricPlayer?.setCurrentTime(Math.round(targetMs), true);
      seekTo(targetMs / 1000);
      if (!usePlayerStore.getState().isPlaying) {
        setIsPlaying(true);
      }
    },
    [seekTo, setIsPlaying],
  );

  // Up-next lists the current track and everything after it; earlier queue
  // entries are represented by the read-only recent-history block instead.
  const idOccurrences = new Map<number, number>();
  const queueRows = queue.slice(currentIndex).map((item, offset) => {
    const idx = currentIndex + offset;
    const occurrence = idOccurrences.get(item.id) ?? 0;
    idOccurrences.set(item.id, occurrence + 1);
    return { item, idx, flipKey: `${item.id}#${occurrence}` };
  });
  const currentRow = queueRows[0] ?? null;
  const upcomingRows = queueRows.slice(1);

  // Songs the user queued with "下一首播放" form a block directly above the
  // current song; everything after it is the playlist in its original order, so
  // a hairline is drawn between the two blocks. The count keeps that boundary
  // steady while a row is dragged across it.
  const manualBlockCount = manualNextBlockLength(
    queue,
    currentIndex,
    insertedNextIds,
  );
  const userBlockDivider = (offset: number) =>
    manualBlockCount > 0 &&
    offset === manualBlockCount &&
    offset < queueRows.length - 1;

  const queueReorder = useLongPressReorder({
    items: upcomingRows.map(({ idx, flipKey }) => ({
      key: flipKey,
      index: idx,
    })),
    containerRef: queueScrollRef,
    enabled:
      mounted &&
      visible &&
      stageMode === "queue" &&
      upcomingRows.length > 1,
    onReorder: reorderQueue,
  });
  queueDragCancelRef.current = queueReorder.cancelDrag;
  useFlipReorder(
    queueScrollRef,
    `${queueOrderNonce}:${queueReorder.previewNonce}`,
    mounted && visible && stageMode === "queue",
    queue.length,
    queueReorder.activeKey,
    queueReorder.activeKey ? MOTION_MS.base : MOTION_MS.flip,
  );

  const queueEdges = useScrollEdges(
    queueScrollRef,
    `${queue.length}-${currentIndex}-${stageMode}-${mounted}`,
  );

  if (!mounted || !track) return null;

  const localTrack = isLocalTrack(track);
  const liked = !localTrack && likedIds.has(track.id);
  const prevQueueTrack =
    queue.length > 1
      ? queue[(currentIndex - 1 + queue.length) % queue.length]
      : null;
  const nextQueueTrack =
    queue.length > 1 ? queue[(currentIndex + 1) % queue.length] : null;
  const displayTime = scrubPreview ?? currentTime;
  const isArtworkOnly = stageMode === "artwork";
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

  // The history block is a pure log: every entry the store recorded keeps its
  // place, duplicates included, even when the same song is also queued below or
  // is the one playing right now. Filtering it against the up-next rows made
  // entries appear and disappear as the queue moved.
  // Store keeps history newest-first as a plain log (duplicates allowed, capped
  // at 15). The list renders it oldest-first so the track that just finished
  // sits directly above the current song, matching the up-next list below.
  // Duplicates are allowed in the log, so keys need an occurrence suffix.
  const historyOccurrences = new Map<number, number>();
  const historyRows = queueHistory
    .slice(0, 15)
    .reverse()
    .map((item) => {
      const occurrence = historyOccurrences.get(item.id) ?? 0;
      historyOccurrences.set(item.id, occurrence + 1);
      return { item, flipKey: `history-${item.id}#${occurrence}` };
    });
  const remainingCount = Math.max(queue.length - currentIndex, 0);

  const handleOpenMore = (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    openTrackMenu({
      x: rect.right,
      y: rect.bottom + 8,
      track,
      queueIndex: currentIndex,
    });
  };
  const upcomingRowByKey = new Map(
    upcomingRows.map((row) => [row.flipKey, row]),
  );
  const visibleUpcomingRows = queueReorder.orderedKeys.flatMap((key) => {
    const row = upcomingRowByKey.get(key);
    return row ? [row] : [];
  });

  const renderQueueRow = (
    row: (typeof queueRows)[number],
    reorderable = false,
  ) => {
    const { item, idx, flipKey } = row;
    const isCur = idx === currentIndex;
    const isReordering =
      reorderable && queueReorder.activeKey === flipKey;
    // The row is a `<button>` and so is the remove affordance, so the two cannot nest: the copy
    // that carries the flip/reorder keys is a wrapper around both, exactly like the drawer's rows.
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
        className={`group/queue relative rounded-[14px] ${
          isReordering ? "am-queue-drag-placeholder" : ""
        }`}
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
          className="am-pressable absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 rounded-full flex items-center justify-center opacity-0 group-hover/queue:opacity-100 hover:bg-white/10 transition-opacity duration-150 cursor-pointer"
          style={{ color: "rgba(255, 255, 255, 0.42)" }}
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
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
      role="dialog"
      aria-modal="true"
      aria-label={t("immersive.aria")}
      className="absolute inset-0 z-50 overflow-hidden bg-[#101014] text-white select-none flex flex-col transition-[opacity,transform]"
      onPointerMove={handleImmersivePointerMove}
      onPointerLeave={handleImmersivePointerLeave}
      style={{
        colorScheme: "dark",
        opacity: visible ? 1 : 0,
        transform: visible
          ? "translateY(0) scale(1)"
          : "translateY(28px) scale(0.975)",
        transitionDuration: "var(--dur-base)",
        transitionTimingFunction: "var(--ease-standard)",
      }}
    >
      {/* Multi-style WebGL dynamic backdrop (Styles 1-5 + Speed 1-3 + instant Rust BPM sync) */}
      <FluidMeshBackdrop
        coverUrl={track.album.picUrl}
        trackId={track.id}
        isLocal={localTrack}
        audioLevel={audioLevel}
        isPlaying={isPlaying}
        hasLyric={lyrics.length > 0}
        active={visible}
        dynamicBackground={dynamicBackground}
        style={dynamicBgStyle}
        speed={dynamicBgSpeed}
        bpmSync={dynamicBgBpmSync}
        windowVisible={windowVisible}
        windowFocused={windowFocused}
        onBpmChange={setDetectedBpm}
      />

      {/* Top Drag Bar + Center Collapse Bar */}
      <div
        data-tauri-drag-region
        className={`${
          isBalancedMargin ? "absolute inset-x-0 top-0" : "relative"
        } z-20 h-14 shrink-0`}
      >
        {/* Top center white grabber bar serves as the collapse control */}
        <button
          type="button"
          onClick={() => setLyricsOpen(false)}
          aria-label={t("immersive.closeAria")}
          title={t("immersive.closeTitle")}
          className="group absolute left-1/2 -translate-x-1/2 top-2.5 h-8 px-8 flex items-center justify-center cursor-pointer rounded-full focus-visible:outline-white"
        >
          <span className="block w-12 h-[5px] rounded-full bg-white/35 group-hover:bg-white/72 group-hover:w-14 group-active:scale-95 transition-[width,background-color,transform] duration-150" />
        </button>
      </div>

      {/* Main Apple Music Stage (Two-Column Lyrics/Queue, Split Artwork / Details) */}
      <div
        className={`relative z-10 flex-1 min-h-0 w-full grid ${
          isBalancedMargin && !isArtworkOnly ? "items-start" : "items-center"
        } ${
          isArtworkOnly
            ? "grid-cols-1"
            : isBalancedMargin
              ? "grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] max-[760px]:grid-cols-1 max-[760px]:grid-rows-[auto_minmax(0,1fr)]"
              : "grid-cols-2 grid-rows-[minmax(0,1fr)] max-[760px]:grid-cols-1 max-[760px]:grid-rows-[auto_minmax(0,1fr)]"
        }`}
        style={{
          paddingLeft: stageSideMargin,
          paddingRight: stageSideMargin,
          paddingTop: isBalancedMargin ? stageSideMargin : 0,
          paddingBottom: isBalancedMargin ? stageSideMargin : 24,
          columnGap: isArtworkOnly ? undefined : stageColumnGap,
        }}
      >
        {/* Artwork + Native Apple Music Player Controls */}
        <div
          className={`shrink-0 ${
            isArtworkOnly
              ? "flex items-center justify-center"
              : isBalancedMargin
                ? "flex flex-col justify-self-start"
                : "flex flex-col justify-self-center"
          }`}
          style={{
            width: isArtworkOnly
              ? undefined
              : `min(${IMMERSIVE_PLAYER_WIDTH}, calc(100vw - 64px))`,
            gap: isArtworkOnly ? "clamp(44px, 5.2vw, 84px)" : undefined,
          }}
        >
          <div
            ref={coverFlipRef}
            className={isArtworkOnly ? "shrink-0" : "flex justify-center mb-7"}
            style={
              isArtworkOnly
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

          <div
            ref={detailsFlipRef}
            className={`min-w-0 ${
              isArtworkOnly
                ? "flex shrink-0 flex-col justify-center"
                : "w-full"
            }`}
            style={
              isArtworkOnly
                ? { width: "clamp(340px, 38vw, 500px)" }
                : undefined
            }
          >
            <div
              className={`flex items-start justify-between gap-3 ${
                isArtworkOnly ? "mb-7" : "mb-4"
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="select-text cursor-text">
                  <AmMarquee
                    text={track.name}
                    active={visible && windowVisible && windowFocused && isPlaying}
                    className={
                      isArtworkOnly
                        ? "text-[clamp(37.5px,4.25vh,50px)] font-bold tracking-[-0.04em] leading-[1.2] pb-[0.1em]"
                        : "text-[22px] font-bold tracking-[-0.025em] leading-snug"
                    }
                  />
                </div>
                <div
                  className={`truncate mt-0.5 ${
                    isArtworkOnly
                      ? "text-[clamp(16px,2.1vh,20px)] leading-[1.35] text-white/72"
                      : "text-[15.5px] text-white/72"
                  }`}
                >
                  <ArtistLinks
                    artists={track.artists}
                    linkClassName="hover:text-white cursor-pointer transition-colors duration-150"
                  />
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0 pt-1">
                {!localTrack && (
                  <button
                    type="button"
                    onClick={() => {
                      setHeartPopKey((k) => k + 1);
                      void toggleLike(track.id);
                    }}
                    aria-label={liked ? t("common.unlike") : t("common.like")}
                    className="am-pressable w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/14 cursor-pointer"
                    style={{
                      color: liked ? "#fa2d48" : "rgba(255,255,255,0.78)",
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
                  title={t("common.moreActions")}
                  className="am-pressable w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/14 text-white/78 cursor-pointer"
                >
                  <AmMoreIcon className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Apple Music Capsule Scrubber + Center Lossless Badge */}
            <div className={isArtworkOnly ? "mb-7" : "mb-4"}>
              <AmSlider
                value={displayTime}
                max={duration || 100}
                step={0.25}
                ariaLabel={t("player.progress")}
                variant="overlay"
                fillOpacityScale={0.8}
                commitOnRelease
                resetKey={track.id}
                buffering={isBuffering && isPlaying}
                formatTooltip={formatSeconds}
                onPreviewChange={setScrubPreview}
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
                  title={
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
                    className="am-pressable am-transport-btn w-12 h-12 rounded-full flex items-center justify-center text-white/92 cursor-pointer"
                  >
                    <AmForwardIcon animKey={nextAnimKey} className="w-9 h-7" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={toggleLoopOne}
                  aria-label={t("player.loopOneOff")}
                  title={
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
                fillOpacityScale={0.8}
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

        {/* Right panel: both panels stay mounted across stage switches so their
            scroll offsets are preserved; only visibility + fade-in changes. */}
        {!isArtworkOnly && (
          <div className="relative min-w-0 w-full h-full">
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
                    style={
                      {
                        "--amll-lp-color": "#ffffff",
                        "--amll-lp-font-size": "30px",
                        "--amll-lp-hover-bg-color": "rgba(255, 255, 255, 0.08)",
                        "--amll-lp-line-padding-x": "0.65em",
                      } as CSSProperties
                    }
                    lyricLines={displayLyrics}
                    playing={isPlaying}
                    disabled={
                      !visible ||
                      !windowVisible ||
                      stageMode !== "lyrics" ||
                      (!isPlaying && !lyricWake)
                    }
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

            {/* Embedded Immersive Up Next Queue */}
            <div
              className={`absolute inset-0 flex justify-center items-center ${
                stageMode === "queue"
                  ? "am-stage-fade-in"
                  : "invisible pointer-events-none"
              }`}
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
                queueScrollTopRef.current = e.currentTarget.scrollTop;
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
                      className={`am-pressable-subtle group w-full flex items-center gap-3 px-3 py-2 rounded-[14px] text-left cursor-pointer transition-colors duration-200 ${PLAYED_ROW_MUTED_CLASS} hover:opacity-100 hover:bg-white/[0.04]`}
                    >
                      <div className="am-cover-hairline relative w-9 h-9 rounded-[7px] overflow-hidden shrink-0 bg-white/10">
                        <img
                          src={resizeCover(item.album.picUrl, 96)}
                          alt=""
                          className="w-full h-full object-cover"
                        />
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center text-white">
                          <AmPlayIcon className="w-3.5 h-3.5 ml-0.5" />
                        </div>
                      </div>
                      <div className="min-w-0 flex-1">
                        {/* Explicit leading keeps the row on a whole pixel: the
                            two lines add up to the 36px cover height, so the row
                            is 52px and the divider below it lands on the pixel
                            grid instead of being smeared across two rows. */}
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
              {visibleUpcomingRows.map((row, position) => (
                <Fragment key={row.flipKey}>
                  {renderQueueRow(row, upcomingRows.length > 1)}
                  {userBlockDivider(position + 1) && (
                    <div
                      aria-hidden
                      className={QUEUE_DIVIDER_CLASS}
                      data-queue-divider="inserted"
                    />
                  )}
                </Fragment>
              ))}
              </div>
            </div>
            </div>
          </div>
        )}
      </div>

      {/* Bottom guide bar reveals the immersive Dock on hover */}
      <button
        type="button"
        aria-hidden={dockVisible || undefined}
        tabIndex={dockVisible ? -1 : 0}
        aria-label={t("immersive.showDock")}
        title={t("immersive.showDock")}
        onPointerEnter={handleDockGuidePointerEnter}
        onFocus={revealDock}
        className={`group absolute left-1/2 -translate-x-1/2 bottom-3.5 z-20 h-8 px-8 flex items-center justify-center cursor-pointer rounded-full transition-opacity duration-[var(--dur-base)] ease-[var(--ease-standard)] focus-visible:outline-white ${
          dockVisible ? "opacity-0 pointer-events-none" : "opacity-100"
        }`}
      >
        <span className="block w-12 h-[5px] rounded-full bg-white/35 group-hover:bg-white/72 group-hover:w-14 group-active:scale-95 transition-[width,background-color,transform] duration-150" />
      </button>

      {/* Bottom Apple Music Immersive Mode Dock (Lyrics / Queue / Pure Cover / Translation) */}
      <div
        aria-hidden={!dockVisible || undefined}
        data-dock-mode={immersiveDockMode}
        className="am-dock-row relative z-10 h-14 px-8 pb-3 flex items-center justify-center shrink-0 transition-[transform,opacity]"
        style={{
          transform: dockVisible
            ? "translate3d(0, 0, 0)"
            : "translate3d(0, calc(100% + 18px), 0)",
          opacity: dockVisible ? 1 : 0,
          pointerEvents: dockVisible ? "auto" : "none",
          transitionDuration: "var(--dur-base)",
          transitionTimingFunction: "var(--ease-standard)",
        }}
        onFocusCapture={revealDock}
        onBlurCapture={() => scheduleDockHide(600)}
      >
        <div
          ref={dockPillRef}
          className="inline-flex items-center gap-1 p-1 rounded-full bg-white/[0.11] border border-white/[0.14] shadow-[0_12px_32px_rgba(0,0,0,0.35)]"
          onPointerEnter={handleDockPointerEnter}
          onPointerLeave={handleDockPointerLeave}
        >
          <button
            type="button"
            data-dock-item="lyrics"
            onClick={() => toggleStageMode("lyrics")}
            title={t("immersive.lyricsViewTitle")}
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
            title={t("immersive.queueViewTitle")}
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
            className="w-px h-4 bg-white/18 mx-0.5 shrink-0"
          />

          <DynamicBgTrigger
            detectedBpm={detectedBpm}
            isPlaying={isPlaying}
            onOpenChange={handleDynamicBgOpenChange}
          />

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
                title={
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

          <button
            type="button"
            onClick={() => {
              wakeLyrics(2000);
              void updateSettings({
                showLyricTranslation: !showLyricTranslation,
              });
            }}
            title={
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
            } ${!hasTranslation ? "opacity-45" : ""}`}
          >
            {t("lyrics.translationBadge")}
          </button>

          {hasRomaji && (
            <button
              type="button"
              onClick={() => {
                wakeLyrics(2000);
                void updateSettings({
                  showLyricRomaji: !showLyricRomaji,
                });
              }}
              title={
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
