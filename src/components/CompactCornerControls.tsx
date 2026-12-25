import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type WheelEvent,
} from "react";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { useI18n } from "../i18n";
import { formatSeconds } from "../lib/format";
import { MOTION_MS } from "../lib/motion";
import { isAmTrack, isLocalTrack, isQqTrack } from "../lib/track";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { ZoneInk } from "../lib/fullscreenCoverPalette";
import type { Track } from "../types/music";
import { AmMarquee } from "./AmMarquee";
import { AmSlider } from "./AmSlider";
import {
  AmBackwardIcon,
  AmForwardIcon,
  AmHeartIcon,
  AmMoreIcon,
  AmPauseIcon,
  AmPlayIcon,
  AmRepeatIcon,
  AmRepeatOneIcon,
  AmShuffleIcon,
  AmVolumeIcon,
} from "./AppleMusicIcons";
import { ArtistLinks } from "./ArtistLinks";
import { AudioQualityTrigger } from "./AudioQualityPopover";
import { LocalFormatBadge } from "./LocalFormatBadge";

const VOLUME_POPOVER_FADE_MS = 150;
const PILL_INTRO_HIDE_MS = 2400;

/** Same rounded-pill capsule hit test used by the bottom-center Dock. */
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

interface CompactCornerControlsProps {
  track: Track;
  /** Ink for the frameless bottom-left title/artist text over the artwork. */
  controlsZoneInk: ZoneInk;
  /** Ink shared with the bottom-center Dock so both pills use identical glass. */
  dockZoneInk: ZoneInk;
  visible: boolean;
  windowVisible: boolean;
  onScrubPreviewChange: (value: number | null) => void;
  closing?: boolean;
}

/**
 * Isolated scrubber slice so high-frequency `currentTime` ticks only re-render
 * the inline capsule slider and timestamp instead of the whole corner widget.
 */
function CompactPillScrubber({
  trackId,
  buffering,
  onScrubPreviewChange,
  onDraggingChange,
}: {
  trackId: string | number;
  buffering: boolean;
  onScrubPreviewChange: (value: number | null) => void;
  onDraggingChange: (dragging: boolean) => void;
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
      onDraggingChange(value !== null);
    },
    [onDraggingChange, onScrubPreviewChange],
  );

  return (
    <div className="flex items-center gap-1.5 flex-1 min-w-[28px] w-[clamp(48px,7.5vw,116px)]">
      <AmSlider
        value={displayTime}
        max={duration || 100}
        step={0.25}
        ariaLabel={t("player.progress")}
        variant="overlay"
        compact
        fillOpacityScale={1}
        commitOnRelease
        resetKey={trackId}
        buffering={buffering}
        formatTooltip={formatSeconds}
        onPreviewChange={handlePreviewChange}
        onChange={(val) => seekTo(val)}
        className="flex-1 min-w-0"
      />
      <span className="am-fc-pill-time max-[1060px]:hidden text-[10.5px] font-semibold text-white/70 tabular-nums shrink-0 min-w-[28px] text-right">
        {formatSeconds(displayTime)}
      </span>
    </div>
  );
}

/**
 * Full-bleed cover bottom-left compact controls:
 * - Reuses the exact bottom Dock row height (`h-14 pb-3`), glass material
 *   (`.am-immersive-dock-pill` + `dockZoneInk`), `h-8` button sizing, and
 *   relative `top` slide (`0px` <-> `calc(3.5rem + 18px)`) so both bottom pills
 *   align pixel-for-pixel without overlapping.
 * - Uses the song title itself as the collapsed grabber ("小白条"): hovering the
 *   title reveals the pill (leaving artist links & audio quality clickable when
 *   collapsed), and leaving the live capsule/title zone retracts immediately
 *   just like the bottom-center Dock.
 */
export function CompactCornerControls({
  track,
  controlsZoneInk,
  dockZoneInk,
  visible,
  windowVisible,
  onScrubPreviewChange,
  closing = false,
}: CompactCornerControlsProps) {
  const { t } = useI18n();
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);
  const transportPrompt = useUiStore((s) => s.confirm);
  const dismissConfirm = useUiStore((s) => s.dismissConfirm);

  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const toggleLoopOne = usePlayerStore((s) => s.toggleLoopOne);

  const likedIds = useAuthStore((s) => s.likedIds);
  const qqLikedMids = useAuthStore((s) => s.qqLikedMids);
  const amLikedIds = useAuthStore((s) => s.amLikedIds);
  const toggleLikeTrack = useAuthStore((s) => s.toggleLikeTrack);

  const localTrack = isLocalTrack(track);
  const liked =
    !localTrack &&
    (isQqTrack(track)
      ? Boolean(track.sourceId && qqLikedMids.has(track.sourceId))
      : isAmTrack(track)
        ? Boolean(
            (track.catalogId || track.sourceId) &&
              amLikedIds.has((track.catalogId || track.sourceId)!),
          )
        : likedIds.has(track.id));

  const [pillVisible, setPillVisible] = useState(true);
  const [entered, setEntered] = useState(false);
  const [volOpen, setVolOpen] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const volPresence = useAnimatedPresence(volOpen, VOLUME_POPOVER_FADE_MS);
  const [volPos, setVolPos] = useState<{ left: number }>({ left: 260 });

  const [heartPopKey, setHeartPopKey] = useState(0);
  const [prevAnimKey, setPrevAnimKey] = useState(0);
  const [nextAnimKey, setNextAnimKey] = useState(0);
  const [playBounceKey, setPlayBounceKey] = useState(0);

  const pillHideTimerRef = useRef<number | null>(null);
  const volCloseTimerRef = useRef<number | null>(null);
  const hoverArmedRef = useRef(false);
  const pillHoveredRef = useRef(false);
  const scrubbingRef = useRef(false);
  const focusInsideRef = useRef(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerZoneRef = useRef<HTMLDivElement | null>(null);
  const infoBlockRef = useRef<HTMLDivElement | null>(null);
  const dockRowRef = useRef<HTMLDivElement | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const volBtnRef = useRef<HTMLButtonElement | null>(null);
  const volPopoverRef = useRef<HTMLDivElement | null>(null);

  const clearPillHideTimer = useCallback(() => {
    if (pillHideTimerRef.current !== null) {
      window.clearTimeout(pillHideTimerRef.current);
      pillHideTimerRef.current = null;
    }
  }, []);

  const clearVolCloseTimer = useCallback(() => {
    if (volCloseTimerRef.current !== null) {
      window.clearTimeout(volCloseTimerRef.current);
      volCloseTimerRef.current = null;
    }
  }, []);

  const revealPill = useCallback(() => {
    clearPillHideTimer();
    setPillVisible(true);
  }, [clearPillHideTimer]);

  const schedulePillHide = useCallback(
    (delayMs = 0) => {
      clearPillHideTimer();
      if (
        pillHoveredRef.current ||
        scrubbingRef.current ||
        focusInsideRef.current ||
        volOpen ||
        qualityOpen ||
        Boolean(transportPrompt)
      ) {
        return;
      }
      if (delayMs <= 0) {
        setPillVisible(false);
        return;
      }
      pillHideTimerRef.current = window.setTimeout(() => {
        pillHideTimerRef.current = null;
        if (
          !pillHoveredRef.current &&
          !scrubbingRef.current &&
          !focusInsideRef.current
        ) {
          setPillVisible(false);
        }
      }, delayMs);
    },
    [clearPillHideTimer, qualityOpen, transportPrompt, volOpen],
  );

  // Mount off-screen/low, then lift the capsule and title into place on the
  // next painted frame so enabling the corner controls accompanies the layout
  // glide instead of popping in.
  useEffect(() => {
    if (closing) return;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf1 = 0;
      raf2 = requestAnimationFrame(() => {
        raf2 = 0;
        setEntered(true);
      });
    });
    return () => {
      if (raf1) cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
    };
  }, [closing]);

  // Match the bottom Dock's entry cadence: brief intro reveal + armed hover
  // after MOTION_MS.slow so opening the overlay never misfires hover.
  useEffect(() => {
    if (!visible) {
      clearPillHideTimer();
      clearVolCloseTimer();
      hoverArmedRef.current = false;
      pillHoveredRef.current = false;
      setVolOpen(false);
      return;
    }
    hoverArmedRef.current = false;
    const armTimer = window.setTimeout(() => {
      hoverArmedRef.current = true;
    }, MOTION_MS.slow);
    revealPill();
    schedulePillHide(PILL_INTRO_HIDE_MS);
    return () => {
      window.clearTimeout(armTimer);
      clearPillHideTimer();
      clearVolCloseTimer();
    };
  }, [visible, revealPill, schedulePillHide, clearPillHideTimer, clearVolCloseTimer]);

  // Keep pill revealed while a confirmation prompt, volume popover, or quality
  // popover is open; retract smoothly once they dismiss.
  useEffect(() => {
    if (transportPrompt || volOpen || qualityOpen) {
      revealPill();
    } else if (visible) {
      schedulePillHide(0);
    }
  }, [transportPrompt, volOpen, qualityOpen, visible, revealPill, schedulePillHide]);

  const pillShown =
    !closing &&
    entered &&
    (pillVisible || Boolean(transportPrompt) || volOpen || qualityOpen);
  // Keep the capsule/title at the same resting offset while its exit animation
  // plays, instead of sliding away at the same time as the fade.
  const lastPillShownRef = useRef(false);
  if (!closing) lastPillShownRef.current = pillShown;
  const laidOutPillShown = closing ? lastPillShownRef.current : pillShown;
  const surfaceClass = `am-fc-surface ${
    closing ? "am-fc-surface--exit" : "am-fc-surface--enter"
  }`;

  const isPointInLiveZone = useCallback((x: number, y: number) => {
    let inPill = false;
    let pillRectTop = window.innerHeight - 55;
    let pillRectLeft = 20;
    let pillRectRight = 380;

    const pill = pillRef.current;
    const row = dockRowRef.current;
    const host = row?.offsetParent as HTMLElement | null;
    if (pill && row && host) {
      const hostRect = host.getBoundingClientRect();
      const rowTop =
        row.offsetTop - (Number.parseFloat(getComputedStyle(row).top) || 0);
      pillRectLeft = hostRect.left + row.offsetLeft + pill.offsetLeft;
      pillRectTop = hostRect.top + rowTop + pill.offsetTop;
      pillRectRight = pillRectLeft + pill.offsetWidth;
      const pillRectBottom = pillRectTop + pill.offsetHeight;
      inPill = isPointInCapsule(
        x,
        y,
        pillRectLeft,
        pillRectRight,
        pillRectTop,
        pillRectBottom,
      );
    }

    let inInfoOrCorner = false;
    const info = infoBlockRef.current;
    const trigger = triggerZoneRef.current;
    const hostRect = rootRef.current?.getBoundingClientRect();
    if (info || trigger) {
      const infoRect = info?.getBoundingClientRect();
      const triggerRect = trigger?.getBoundingClientRect();
      const zoneLeft = hostRect?.left ?? 0;
      const zoneRight = Math.max(
        pillRectRight,
        infoRect?.right ?? 0,
        triggerRect?.right ?? 0,
      );
      const zoneTop = Math.min(
        infoRect?.top ?? window.innerHeight,
        triggerRect?.top ?? window.innerHeight,
      );
      const zoneBottom = hostRect?.bottom ?? window.innerHeight;
      inInfoOrCorner =
        x >= zoneLeft &&
        x <= zoneRight &&
        y >= zoneTop - 4 &&
        y <= zoneBottom;
    }

    let inVolPopover = false;
    const volPop = volPopoverRef.current;
    if (volPop) {
      const r = volPop.getBoundingClientRect();
      inVolPopover =
        x >= r.left - 4 &&
        x <= r.right + 4 &&
        y >= r.top - 4 &&
        y <= r.bottom + 12;
    }

    return inPill || inInfoOrCorner || inVolPopover;
  }, []);

  // Dock-identical capsule + title bridge hit test, ONLY attached while the
  // corner pill is revealed (zero idle pointermove overhead).
  useEffect(() => {
    if (!visible || !pillShown) return;

    const onPointerMove = (e: PointerEvent) => {
      if (!hoverArmedRef.current) return;
      const inside = isPointInLiveZone(e.clientX, e.clientY);
      pillHoveredRef.current = inside;
      if (inside) {
        revealPill();
        return;
      }
      schedulePillHide(0);
    };

    const onPointerLeaveWindow = () => {
      if (!hoverArmedRef.current) return;
      pillHoveredRef.current = false;
      schedulePillHide(0);
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onPointerLeaveWindow);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onPointerLeaveWindow);
    };
  }, [visible, pillShown, isPointInLiveZone, revealPill, schedulePillHide]);

  // Anchor volume popover as a sibling of the glass pill (never nested inside a
  // backdrop-filter ancestor — satisfies Backdrop Root Ban #5).
  useLayoutEffect(() => {
    if (!volOpen || !volBtnRef.current) return;
    const rect = volBtnRef.current.getBoundingClientRect();
    const hostRect = rootRef.current?.getBoundingClientRect();
    const hostLeft = hostRect?.left ?? 0;
    const hostWidth = hostRect?.width ?? window.innerWidth;
    const popW = 156;
    const centered = rect.left - hostLeft + rect.width / 2 - popW / 2;
    const clamped = Math.max(16, Math.min(hostWidth - popW - 16, centered));
    setVolPos({ left: clamped });
  }, [volOpen, pillShown]);

  // Dismiss volume popover on outside click or Escape
  useEffect(() => {
    if (!volOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        (volBtnRef.current && volBtnRef.current.contains(target)) ||
        (volPopoverRef.current && volPopoverRef.current.contains(target))
      ) {
        return;
      }
      setVolOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setVolOpen(false);
      }
    };
    const onResize = () => setVolOpen(false);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [volOpen]);

  // Song title acts as the grabber ("小白条") — identical to handleDockGuidePointerEnter
  const handleTitleGuideEnter = useCallback(() => {
    if (!hoverArmedRef.current) return;
    pillHoveredRef.current = true;
    revealPill();
  }, [revealPill]);

  const handlePillPointerEnter = useCallback(() => {
    if (!hoverArmedRef.current) return;
    pillHoveredRef.current = true;
    revealPill();
  }, [revealPill]);

  const handlePillPointerLeave = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (isPointInLiveZone(e.clientX, e.clientY)) return;
      pillHoveredRef.current = false;
      schedulePillHide(0);
    },
    [isPointInLiveZone, schedulePillHide],
  );

  const handleVolTriggerEnter = useCallback(() => {
    clearVolCloseTimer();
    setVolOpen(true);
  }, [clearVolCloseTimer]);

  const handleVolTriggerLeave = useCallback(() => {
    clearVolCloseTimer();
    volCloseTimerRef.current = window.setTimeout(() => {
      volCloseTimerRef.current = null;
      setVolOpen(false);
    }, 260);
  }, [clearVolCloseTimer]);

  const handleVolumeWheel = useCallback(
    (e: WheelEvent<HTMLButtonElement>) => {
      e.preventDefault();
      clearVolCloseTimer();
      setVolOpen(true);
      const current = muted ? 0 : volume;
      const next = Math.max(
        0,
        Math.min(1, current + (e.deltaY < 0 ? 0.05 : -0.05)),
      );
      setVolume(next);
    },
    [clearVolCloseTimer, muted, setVolume, volume],
  );

  const handleOpenMore = useCallback(
    (e: MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      openTrackMenu({
        x: rect.right,
        y: rect.top - 8,
        track,
        queueIndex: usePlayerStore.getState().currentIndex,
      });
    },
    [openTrackMenu, track],
  );

  const handleScrubDraggingChange = useCallback(
    (dragging: boolean) => {
      scrubbingRef.current = dragging;
      if (dragging) {
        revealPill();
      } else {
        schedulePillHide(0);
      }
    },
    [revealPill, schedulePillHide],
  );

  const volIconLevel =
    muted || volume <= 0.001
      ? "muted"
      : volume < 0.34
        ? "low"
        : volume < 0.68
          ? "mid"
          : "high";

  const cornerLeft = "clamp(20px, 2.5vw, 32px)";

  return (
    <div
      ref={rootRef}
      aria-hidden={closing || undefined}
      className="pointer-events-none absolute inset-0 z-20"
    >
      {/* Generous bottom-left corner trigger zone covering the resting title,
          artist, quality badge, and surrounding corner margin (never overlapping
          the bottom-center Dock). */}
      <div
        ref={triggerZoneRef}
        aria-hidden="true"
        onPointerEnter={handleTitleGuideEnter}
        className="pointer-events-auto absolute left-0 bottom-0"
        style={{
          width: "min(404px, calc(50vw - 156px))",
          height: "104px",
          pointerEvents: closing ? "none" : "auto",
        }}
      />

      {/* Frameless Editorial Track Info (Title + Artist + Audio Quality).
          Hovering anywhere in the bottom-left corner zone reveals the pill
          while keeping artist links and audio quality clickable. */}
      <div
        ref={infoBlockRef}
        data-fc-zone-ink={controlsZoneInk}
        onPointerEnter={handleTitleGuideEnter}
        className="pointer-events-auto absolute"
        style={{
          left: cornerLeft,
          bottom: "16px",
          // Fixed to the all-corner width (Corner Controls + Corner Lyrics), so the
          // title never re-wraps when the lyrics/queue panel opens or closes.
          maxWidth: "min(440px, calc(50vw - 80px))",
          transform: `translateY(${laidOutPillShown ? -48 : 0}px)`,
          pointerEvents: closing ? "none" : undefined,
          transition: "transform var(--dur-base) var(--ease-standard)",
        }}
      >
        <div className={surfaceClass}>
          <div
            tabIndex={0}
            onFocus={revealPill}
            className="select-text cursor-pointer rounded-md focus-visible:outline-white"
          >
            <AmMarquee
              text={track.name}
              active={visible && windowVisible && isPlaying}
              className="am-immersive-title w-full text-[clamp(22px,2.7vh,28px)] font-bold tracking-[-0.03em] leading-[1.2] pb-[0.06em]"
            />
          </div>
          <div className="mt-0.5 flex items-center gap-2 min-w-0 text-[14px] font-medium text-white/72">
            <div className="am-immersive-artist min-w-0 truncate">
              <ArtistLinks
                artists={track.artists}
                source={track.source}
                linkClassName="hover:text-white cursor-pointer transition-colors duration-150"
              />
            </div>
            <div className="shrink-0">
              {localTrack ? (
                <LocalFormatBadge track={track} variant="overlay" />
              ) : (
                <AudioQualityTrigger
                  variant="overlay"
                  onOpenChange={setQualityOpen}
                />
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Bottom-Left Control Pill — reuses the exact `.am-dock-row` (`h-14 pb-3`),
          `top` slide (`0px` <-> `calc(3.5rem + 18px)`), `dockZoneInk`, and
          `.am-immersive-dock-pill` glass surface as the bottom-center Dock so
          height, vertical alignment, material, and motion match 1:1. */}
      <div
        data-fc-zone-ink={dockZoneInk}
        className="pointer-events-none absolute inset-x-0 bottom-0 h-14"
      >
        <div
          ref={dockRowRef}
          aria-hidden={closing ? true : !pillShown || undefined}
          className="am-dock-row relative h-14 pb-3 flex items-center justify-start"
          style={{
            paddingLeft: cornerLeft,
            top: laidOutPillShown ? "0px" : "calc(3.5rem + 18px)",
            pointerEvents: "none",
            transition: "top var(--dur-base) var(--ease-standard)",
          }}
          onFocusCapture={revealPill}
          onBlurCapture={() => {
            focusInsideRef.current = false;
            schedulePillHide(600);
          }}
        >
          <div
            ref={pillRef}
            onPointerEnter={handlePillPointerEnter}
            onPointerLeave={handlePillPointerLeave}
            onFocusCapture={() => {
              focusInsideRef.current = true;
              revealPill();
            }}
            className={`am-immersive-dock-pill am-fc-corner-pill inline-flex items-center gap-0.5 p-1 rounded-full bg-white/[0.11] border border-white/[0.14] shadow-[0_12px_32px_rgba(0,0,0,0.35)] ${surfaceClass}`}
            style={{
              pointerEvents: closing ? "none" : pillShown ? "auto" : "none",
              maxWidth: "min(372px, calc(50vw - 196px))",
            }}
          >
            {transportPrompt ? (
              <div className="flex items-center justify-between gap-2.5 px-1.5 min-w-[240px]">
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => dismissConfirm(true)}
                    className="am-pressable h-8 px-3 rounded-full text-[12px] font-semibold text-white bg-white/16 hover:bg-white/24 cursor-pointer"
                  >
                    {transportPrompt.confirmLabel ?? t("common.confirm")}
                  </button>
                  <button
                    type="button"
                    onClick={() => dismissConfirm(false)}
                    className="am-pressable h-8 px-3 rounded-full text-[12px] font-semibold text-white/75 bg-white/8 hover:bg-white/16 cursor-pointer"
                  >
                    {transportPrompt.cancelLabel ?? t("common.cancel")}
                  </button>
                </div>
                <span className="min-w-0 text-[12px] font-semibold text-white/92 truncate">
                  {transportPrompt.title}
                </span>
              </div>
            ) : (
              <>
                <div className="inline-flex items-center shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setPrevAnimKey((k) => k + 1);
                      prevTrack();
                    }}
                    aria-label={t("common.previous")}
                    data-tooltip={t("common.previous")}
                    className="am-pressable am-transport-btn w-7 h-8 rounded-full flex items-center justify-center text-white/90 cursor-pointer"
                  >
                    <AmBackwardIcon
                      animKey={prevAnimKey}
                      className="w-[17px] h-[14px]"
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setPlayBounceKey((k) => k + 1);
                      togglePlay();
                    }}
                    aria-label={
                      isPlaying ? t("common.pause") : t("common.play")
                    }
                    data-tooltip={
                      isPlaying ? t("common.pause") : t("common.play")
                    }
                    className="am-pressable am-transport-btn w-8 h-8 rounded-full flex items-center justify-center text-white cursor-pointer"
                  >
                    <span
                      key={playBounceKey}
                      className={`inline-flex items-center justify-center ${
                        playBounceKey > 0 ? "am-media-bounce" : ""
                      }`}
                    >
                      {isPlaying ? (
                        <AmPauseIcon className="w-[18px] h-[18px]" />
                      ) : (
                        <AmPlayIcon className="w-[18px] h-[18px] ml-0.5" />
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
                    className="am-pressable am-transport-btn w-7 h-8 rounded-full flex items-center justify-center text-white/90 cursor-pointer"
                  >
                    <AmForwardIcon
                      animKey={nextAnimKey}
                      className="w-[17px] h-[14px]"
                    />
                  </button>
                </div>

                <CompactPillScrubber
                  trackId={track.id}
                  buffering={isBuffering && isPlaying}
                  onScrubPreviewChange={onScrubPreviewChange}
                  onDraggingChange={handleScrubDraggingChange}
                />

                <div className="inline-flex items-center shrink-0">
                  {!localTrack && (
                    <button
                      type="button"
                      onClick={() => {
                        setHeartPopKey((k) => k + 1);
                        void toggleLikeTrack(track);
                      }}
                      aria-label={liked ? t("common.unlike") : t("common.like")}
                      data-tooltip={
                        liked ? t("common.unlike") : t("common.like")
                      }
                      className="am-pressable w-7 h-8 rounded-full flex items-center justify-center hover:bg-white/10 cursor-pointer"
                      style={{
                        color: liked
                          ? "var(--accent)"
                          : "rgba(255,255,255,0.72)",
                      }}
                    >
                      <AmHeartIcon
                        key={heartPopKey}
                        filled={liked}
                        className={`w-[14px] h-[14px] ${
                          heartPopKey > 0 ? "am-heart-pop" : ""
                        }`}
                      />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={toggleShuffle}
                    aria-label={t("player.shuffleOff")}
                    aria-pressed={playMode === "shuffle"}
                    data-tooltip={
                      playMode === "shuffle"
                        ? t("player.shuffleOn")
                        : t("player.shuffleOff")
                    }
                    className={`am-pressable w-7 h-8 rounded-full flex items-center justify-center cursor-pointer ${
                      playMode === "shuffle"
                        ? "bg-white/24 text-white"
                        : "text-white/62 hover:text-white hover:bg-white/10"
                    }`}
                  >
                    <AmShuffleIcon className="w-[14px] h-[14px]" />
                  </button>

                  <button
                    type="button"
                    onClick={toggleLoopOne}
                    aria-label={t("player.loopOneOff")}
                    aria-pressed={playMode === "loop-one"}
                    data-tooltip={
                      playMode === "loop-one"
                        ? t("player.loopOneOn")
                        : t("player.loopOneOff")
                    }
                    className={`am-pressable w-7 h-8 rounded-full flex items-center justify-center cursor-pointer ${
                      playMode === "loop-one"
                        ? "bg-white/24 text-white"
                        : "text-white/62 hover:text-white hover:bg-white/10"
                    }`}
                  >
                    {playMode === "loop-one" ? (
                      <AmRepeatOneIcon className="w-[14px] h-[14px]" />
                    ) : (
                      <AmRepeatIcon className="w-[14px] h-[14px]" />
                    )}
                  </button>

                  <button
                    ref={volBtnRef}
                    type="button"
                    onClick={() => setVolOpen((v) => !v)}
                    onPointerEnter={handleVolTriggerEnter}
                    onPointerLeave={handleVolTriggerLeave}
                    onWheel={handleVolumeWheel}
                    aria-label={t("player.volume")}
                    aria-expanded={volOpen}
                    data-tooltip={t("player.volume")}
                    className={`am-pressable w-7 h-8 rounded-full flex items-center justify-center cursor-pointer ${
                      volOpen
                        ? "bg-white/24 text-white"
                        : "text-white/68 hover:text-white hover:bg-white/10"
                    }`}
                  >
                    <AmVolumeIcon
                      level={volIconLevel}
                      className="w-[14px] h-[14px]"
                    />
                  </button>

                  <button
                    type="button"
                    onClick={handleOpenMore}
                    aria-label={t("common.moreActions")}
                    data-tooltip={t("common.moreActions")}
                    className="am-pressable w-7 h-8 rounded-full flex items-center justify-center text-white/68 hover:text-white hover:bg-white/10 cursor-pointer"
                  >
                    <AmMoreIcon className="w-[14px] h-[14px]" />
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Sibling Frosted Volume Popover (shares exact Dock glass material &
          dockZoneInk; conditionally unmounted when closed, zero nested glass). */}
      {volPresence.mounted && (
        <div
          data-fc-zone-ink={dockZoneInk}
          className="pointer-events-none absolute inset-0 z-30"
        >
          <div
            ref={volPopoverRef}
            onPointerEnter={() => {
              clearVolCloseTimer();
              pillHoveredRef.current = true;
              revealPill();
            }}
            onPointerLeave={() => {
              handleVolTriggerLeave();
            }}
            className="am-immersive-dock-pill am-fc-corner-pill absolute h-9 w-[156px] px-2.5 rounded-full bg-white/[0.11] border border-white/[0.14] shadow-[0_12px_32px_rgba(0,0,0,0.35)] flex items-center gap-2"
            style={{
              left: `${volPos.left}px`,
              bottom: volPresence.visible ? "62px" : "54px",
              opacity: volPresence.visible ? 1 : 0,
              pointerEvents: volPresence.visible ? "auto" : "none",
              transition: `bottom ${VOLUME_POPOVER_FADE_MS}ms var(--ease-emphasized), opacity ${VOLUME_POPOVER_FADE_MS}ms var(--ease-fade), background-color 320ms ease, border-color 320ms ease, box-shadow 320ms ease`,
            }}
          >
            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? t("player.unmute") : t("player.mute")}
              className="am-pressable w-6 h-6 rounded-full flex items-center justify-center text-white/78 hover:text-white shrink-0 cursor-pointer"
            >
              <AmVolumeIcon
                level={volIconLevel}
                className="w-[14px] h-[14px]"
              />
            </button>
            <AmSlider
              value={muted ? 0 : volume}
              max={1}
              step={0.01}
              ariaLabel={t("player.volume")}
              variant="overlay"
              compact
              fillOpacityScale={1}
              onChange={(val) => setVolume(val)}
              className="flex-1 min-w-0"
            />
            <span className="am-fc-pill-time text-[10.5px] font-semibold text-white/70 tabular-nums shrink-0 min-w-[26px] text-right">
              {Math.round((muted ? 0 : volume) * 100)}%
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
