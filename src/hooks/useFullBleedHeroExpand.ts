import { useEffect, useRef, useState } from "react";
import { useUiStore } from "../store/useUiStore";
import { useWindowVisible } from "./useWindowActivity";

const HERO_BASE_HEIGHT = 570;
const DOCK_TOP = 80;
const DOCK_GAP = 8;
const BLOCK_PADDING_BOTTOM = 24;
const SWIPE_GAP_MS = 120;
const RETREAT_DELAY_MS = 430;
const COVER_ORIGIN_Y = 10;
const PAN_SPEED_PX_PER_SEC = 11;
const RESET_MS = 820;

function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * t) - 1) / 2;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function resetHeroCover(hero: HTMLElement) {
  hero.querySelectorAll<HTMLElement>("[data-hero-cover]").forEach((img) => {
    img.style.width = "";
    img.style.height = "";
    img.style.left = "";
    img.style.top = "";
    img.style.objectPosition = `center ${COVER_ORIGIN_Y}%`;
    img.style.transform = "translateZ(0)";
  });
}

type HeroStage = 0 | 0.5 | 1;

/**
 * Wheel-driven full-bleed hero expansion.
 *
 * Opening behaves like flipping an AirPods case: the first upward scroll only
 * lifts the cover halfway and holds briefly; if a second upward scroll follows
 * within a short window the cover flips fully open, otherwise it falls back.
 * Scrolling down closes it again. Styles transition through the global motion
 * curves in CSS.
 */
export function useFullBleedHeroExpand(enabled: boolean) {
  const [expanded, setExpanded] = useState(false);
  const windowVisible = useWindowVisible();
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const canAnimate = windowVisible && !lyricsOpen;
  const canAnimateRef = useRef(canAnimate);
  canAnimateRef.current = canAnimate;
  const panControlRef = useRef<{
    pause: () => void;
    resume: () => void;
  } | null>(null);
  const heroRef = useRef<HTMLDivElement | null>(null);
  const stickyRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HeroStage>(0);
  const viewportHeightRef = useRef(780);
  const coverYRef = useRef(COVER_ORIGIN_Y);
  const panRafRef = useRef(0);
  const resetRafRef = useRef(0);

  useEffect(() => {
    const ctrl = panControlRef.current;
    if (!ctrl) return;
    if (canAnimate) {
      if (stageRef.current === 1) ctrl.resume();
    } else {
      ctrl.pause();
    }
  }, [canAnimate]);

  useEffect(() => {
    if (!enabled) {
      stageRef.current = 0;
      setExpanded(false);
      if (panRafRef.current) cancelAnimationFrame(panRafRef.current);
      if (resetRafRef.current) cancelAnimationFrame(resetRafRef.current);
      panRafRef.current = 0;
      resetRafRef.current = 0;
      const hero = heroRef.current;
      if (hero) {
        hero.style.height = `${HERO_BASE_HEIGHT}px`;
        hero.dataset.expanded = "false";
        coverYRef.current = COVER_ORIGIN_Y;
        resetHeroCover(hero);
      }
      if (stickyRef.current) stickyRef.current.style.bottom = "0px";
      document.documentElement.removeAttribute("data-hero-expanded");
      return;
    }

    const main = document.querySelector<HTMLElement>("[data-app-scroll='true']");
    if (!main) return;

    let swipeActive = false;
    let swipeEndTimer = 0;
    let retreatTimer = 0;

    const clearTimers = () => {
      if (swipeEndTimer) window.clearTimeout(swipeEndTimer);
      if (retreatTimer) window.clearTimeout(retreatTimer);
      swipeEndTimer = 0;
      retreatTimer = 0;
      swipeActive = false;
    };

    const apply = () => {
      const vh = viewportHeightRef.current;
      const progress = stageRef.current;
      const height =
        HERO_BASE_HEIGHT + Math.max(0, vh - HERO_BASE_HEIGHT) * progress;
      const isExpanded = progress === 1;
      setExpanded(isExpanded);
      const hero = heroRef.current;
      if (hero) {
        hero.style.height = `${height}px`;
        hero.dataset.expanded = isExpanded ? "true" : "false";
      }
      if (isExpanded) {
        document.documentElement.dataset.heroExpanded = "true";
      } else {
        document.documentElement.removeAttribute("data-hero-expanded");
      }
      const sticky = stickyRef.current;
      if (sticky) {
        const clampBottom =
          vh - (DOCK_TOP - BLOCK_PADDING_BOTTOM + DOCK_GAP);
        sticky.style.bottom = `${Math.max(0, height - clampBottom)}px`;
      }
    };

    let cachedCovers: HTMLImageElement[] = [];
    const refreshCoverElements = () => {
      cachedCovers = heroRef.current
        ? Array.from(
            heroRef.current.querySelectorAll<HTMLImageElement>(
              "[data-hero-cover]",
            ),
          )
        : [];
      return cachedCovers;
    };
    const getCoverElements = () =>
      cachedCovers.length > 0 && cachedCovers[0].isConnected
        ? cachedCovers
        : refreshCoverElements();

    let coverLayout: {
      width: number;
      height: number;
      scaledWidth: number;
      scaledHeight: number;
      excess: number;
    } | null = null;

    const measureCoverLayout = () => {
      const hero = heroRef.current;
      const cover = getCoverElements()[0];
      const naturalWidth = cover?.naturalWidth ?? 0;
      const naturalHeight = cover?.naturalHeight ?? 0;
      const width = hero?.clientWidth ?? 0;
      const height = hero?.clientHeight ?? 0;
      if (
        !hero ||
        !naturalWidth ||
        !naturalHeight ||
        width <= 0 ||
        height <= 0
      ) {
        coverLayout = null;
        return null;
      }
      const scale = Math.max(width / naturalWidth, height / naturalHeight);
      const scaledWidth = naturalWidth * scale;
      const scaledHeight = naturalHeight * scale;
      coverLayout = {
        width,
        height,
        scaledWidth,
        scaledHeight,
        excess: Math.max(0, scaledHeight - height),
      };
      return coverLayout;
    };

    // Write static cover-fitted dimensions only when layout/image geometry changes
    // (resize / load / pan start), never on every 165Hz animation frame.
    const applyCoverBox = (layout: NonNullable<typeof coverLayout>) => {
      for (const img of refreshCoverElements()) {
        img.style.width = `${layout.scaledWidth}px`;
        img.style.height = `${layout.scaledHeight}px`;
        img.style.left = "0px";
        img.style.top = "0px";
        img.style.objectPosition = "center center";
      }
    };

    // Pure compositor-only transform update for smooth per-frame sub-pixel panning.
    const applyCoverTransform = (
      layout: NonNullable<typeof coverLayout>,
    ) => {
      const x = ((layout.width - layout.scaledWidth) / 2).toFixed(3);
      const y = (-(layout.excess * coverYRef.current) / 100).toFixed(3);
      const transform = `translate3d(${x}px, ${y}px, 0)`;
      for (const img of getCoverElements()) {
        img.style.transform = transform;
      }
    };

    const applyCoverGeometry = () => {
      const layout = measureCoverLayout();
      if (layout) {
        applyCoverBox(layout);
        applyCoverTransform(layout);
        return;
      }
      for (const img of refreshCoverElements()) {
        img.style.width = "";
        img.style.height = "";
        img.style.left = "";
        img.style.top = "";
        img.style.objectPosition = `center ${coverYRef.current}%`;
        img.style.transform = "translateZ(0)";
      }
    };

    const setCoverY = (y: number) => {
      coverYRef.current = y;
      const layout = coverLayout ?? measureCoverLayout();
      if (layout) {
        applyCoverTransform(layout);
      } else {
        for (const img of getCoverElements()) {
          img.style.objectPosition = `center ${y}%`;
        }
      }
    };

    let panStartY = COVER_ORIGIN_Y;
    let panEndY = 100;
    let panStartedAt = 0;
    let panLegMs = 1000;

    // Object-position percentages pan the image across the excess height of
    // its cover-fit box, so pixel travel scales with window/cover size.
    // Convert a percent span into a duration that keeps pixel speed constant.
    const getExcessHeight = (): number => {
      const hero = heroRef.current;
      if (!hero) return 1;
      const cover = hero.querySelector<HTMLImageElement>("[data-hero-cover]");
      const cw = hero.clientWidth || 1;
      const ch = viewportHeightRef.current || hero.clientHeight || 1;
      const nw = cover?.naturalWidth || cw;
      const nh = cover?.naturalHeight || ch;
      const scale = Math.max(cw / nw, ch / nh);
      return Math.max(1, nh * scale - ch);
    };

    const legDurationMs = (fromY: number, toY: number): number => {
      const excess = getExcessHeight();
      const distancePx = (Math.abs(toY - fromY) / 100) * excess;
      return Math.max(400, (distancePx / PAN_SPEED_PX_PER_SEC) * 1000);
    };

    const panFrame = (now: number) => {
      if (!canAnimateRef.current) {
        panRafRef.current = 0;
        return;
      }
      const t = Math.min(1, (now - panStartedAt) / panLegMs);
      setCoverY(panStartY + (panEndY - panStartY) * easeInOutSine(t));
      if (t >= 1) {
        // Alternate between the bottom-most and top-most crops.
        panStartY = panEndY;
        panEndY = panEndY === 100 ? 0 : 100;
        panStartedAt = now;
        panLegMs = legDurationMs(panStartY, panEndY);
      }
      panRafRef.current = requestAnimationFrame(panFrame);
    };

    const startPan = () => {
      if (panRafRef.current) cancelAnimationFrame(panRafRef.current);
      if (resetRafRef.current) cancelAnimationFrame(resetRafRef.current);
      panRafRef.current = 0;
      resetRafRef.current = 0;
      applyCoverGeometry();
      if (!canAnimateRef.current) return;
      panStartY = coverYRef.current;
      panEndY = panEndY === 0 ? 0 : 100;
      if (Math.abs(panStartY - panEndY) < 0.5) {
        panEndY = panEndY === 100 ? 0 : 100;
      }
      panStartedAt = performance.now();
      panLegMs = legDurationMs(panStartY, panEndY);
      panRafRef.current = requestAnimationFrame(panFrame);
    };

    panControlRef.current = {
      pause: () => {
        if (panRafRef.current) {
          cancelAnimationFrame(panRafRef.current);
          panRafRef.current = 0;
        }
      },
      resume: () => {
        if (!panRafRef.current && stageRef.current === 1) {
          startPan();
        }
      },
    };

    const resetCover = () => {
      if (panRafRef.current) cancelAnimationFrame(panRafRef.current);
      if (resetRafRef.current) cancelAnimationFrame(resetRafRef.current);
      panRafRef.current = 0;
      resetRafRef.current = 0;
      const fromY = coverYRef.current;
      if (Math.abs(fromY - COVER_ORIGIN_Y) < 0.05) {
        setCoverY(COVER_ORIGIN_Y);
        return;
      }
      const startedAt = performance.now();
      const resetFrame = (now: number) => {
        const t = Math.min(1, (now - startedAt) / RESET_MS);
        setCoverY(
          fromY + (COVER_ORIGIN_Y - fromY) * easeOutCubic(t),
        );
        if (t < 1) {
          resetRafRef.current = requestAnimationFrame(resetFrame);
        } else {
          resetRafRef.current = 0;
          setCoverY(COVER_ORIGIN_Y);
        }
      };
      resetRafRef.current = requestAnimationFrame(resetFrame);
    };

    const setStage = (stage: HeroStage) => {
      const previous = stageRef.current;
      if (previous === stage) return;
      stageRef.current = stage;
      apply();
      if (stage === 1) {
        startPan();
      } else if (previous === 1) {
        resetCover();
      }
    };

    const syncViewport = () => {
      viewportHeightRef.current = main.clientHeight || 780;
      apply();
      applyCoverGeometry();
    };
    syncViewport();
    const observer = new ResizeObserver(syncViewport);
    observer.observe(main);

    const handleCoverLoad = () => applyCoverGeometry();
    const coverImages = getCoverElements();
    coverImages.forEach((img) => img.addEventListener("load", handleCoverLoad));
    const coverObserver = new ResizeObserver(() => applyCoverGeometry());
    const heroElement = heroRef.current;
    if (heroElement) coverObserver.observe(heroElement);
    applyCoverGeometry();

    const armRetreat = () => {
      if (retreatTimer) window.clearTimeout(retreatTimer);
      retreatTimer = window.setTimeout(() => {
        retreatTimer = 0;
        if (stageRef.current === 0.5) {
          clearTimers();
          setStage(0);
        }
      }, RETREAT_DELAY_MS);
    };

    const markSwipeActive = () => {
      swipeActive = true;
      if (swipeEndTimer) window.clearTimeout(swipeEndTimer);
      swipeEndTimer = window.setTimeout(() => {
        swipeActive = false;
        swipeEndTimer = 0;
      }, SWIPE_GAP_MS);
    };

    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey || event.deltaY === 0) return;
      const delta =
        event.deltaMode === 1
          ? event.deltaY * 16
          : event.deltaMode === 2
            ? event.deltaY * viewportHeightRef.current
            : event.deltaY;
      const stage = stageRef.current;
      const discreteNotch = Math.abs(event.deltaY) >= 50;

      if (delta < 0) {
        if (main.scrollTop > 0.5 && stage === 0) return;
        event.preventDefault();
        if (main.scrollTop > 0) main.scrollTop = 0;

        if (stage === 0) {
          setStage(0.5);
          if (discreteNotch) {
            swipeActive = false;
          } else {
            markSwipeActive();
          }
          armRetreat();
        } else if (stage === 0.5) {
          if (discreteNotch || !swipeActive) {
            clearTimers();
            setStage(1);
          } else {
            armRetreat();
          }
        }
      } else if (stage > 0) {
        event.preventDefault();
        clearTimers();
        setStage(0);
      }
    };

    main.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      panControlRef.current = null;
      main.removeEventListener("wheel", onWheel);
      clearTimers();
      if (panRafRef.current) cancelAnimationFrame(panRafRef.current);
      if (resetRafRef.current) cancelAnimationFrame(resetRafRef.current);
      panRafRef.current = 0;
      resetRafRef.current = 0;
      coverImages.forEach((img) =>
        img.removeEventListener("load", handleCoverLoad),
      );
      coverObserver.disconnect();
      const hero = heroRef.current;
      if (hero) resetHeroCover(hero);
      coverYRef.current = COVER_ORIGIN_Y;
      observer.disconnect();
      document.documentElement.removeAttribute("data-hero-expanded");
    };
  }, [enabled]);

  return { heroRef, stickyRef, expanded };
}
