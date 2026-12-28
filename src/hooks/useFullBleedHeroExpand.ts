import { useEffect, useRef, useState } from "react";
import { createCoverPanController } from "../lib/coverPan";
import { prefersReducedMotion } from "../lib/motion";
import { useUiStore } from "../store/useUiStore";
import { useWindowVisible } from "./useWindowActivity";

const HERO_BASE_HEIGHT = 570;
const DOCK_TOP = 80;
const DOCK_GAP = 8;
const BLOCK_PADDING_BOTTOM = 24;
const SWIPE_GAP_MS = 120;
const RETREAT_DELAY_MS = 430;
/** Expanded hero blur radius (matches `.am-hero-expand[data-expanded="true"] .am-hero-cover`). */
const COVER_BLUR_OVERSCAN_PX = 24;

function resetHeroCover(hero: HTMLElement) {
  hero.querySelectorAll<HTMLElement>("[data-hero-cover]").forEach((img) => {
    img.style.width = "";
    img.style.height = "";
    img.style.left = "";
    img.style.top = "";
    img.style.objectPosition = "center 50%";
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
  const panMeasureRef = useRef<() => number | null>(() => null);
  const panApplyRef = useRef<(pct: number) => void>(() => {});
  const [panController] = useState(() =>
    createCoverPanController({
      measureExcess: () => panMeasureRef.current(),
      applyPct: (pct) => panApplyRef.current(pct),
      canPan: () => canAnimateRef.current,
    }),
  );
  const heroRef = useRef<HTMLDivElement | null>(null);
  const stickyRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HeroStage>(0);
  const viewportHeightRef = useRef(780);

  useEffect(() => {
    if (canAnimate) {
      if (stageRef.current === 1) panController.resume();
    } else {
      panController.pause();
    }
  }, [canAnimate, panController]);

  useEffect(() => () => panController.dispose(), [panController]);

  useEffect(() => {
    if (!enabled) {
      stageRef.current = 0;
      setExpanded(false);
      panController.snapToOrigin();
      const hero = heroRef.current;
      if (hero) {
        hero.style.height = `${HERO_BASE_HEIGHT}px`;
        hero.dataset.expanded = "false";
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
      overscan: number;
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
      // Expanded full-bleed hero blurs the cover (blur(12px)). A width-bound
      // cover (every square album cover) has its image left edge sitting on
      // the hero's left edge — the sidebar seam — and CSS blur fades an image
      // edge to transparent, so the seam (and the pan-extreme top/bottom
      // edges) turned into a dark groove blending the cover with the window
      // background. In the expanded state only, overscan the fitted box by
      // the blur kernel radius so blur never samples past the image edge;
      // the cover layers still clip cleanly to the hero box.
      const overscan = stageRef.current === 1 ? COVER_BLUR_OVERSCAN_PX : 0;
      const scale = Math.max(
        (width + overscan * 2) / naturalWidth,
        (height + overscan * 2) / naturalHeight,
      );
      const scaledWidth = naturalWidth * scale;
      const scaledHeight = naturalHeight * scale;
      coverLayout = {
        width,
        height,
        scaledWidth,
        scaledHeight,
        overscan,
        excess: Math.max(0, scaledHeight - height - overscan * 2),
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
      pct: number,
    ) => {
      const x = ((layout.width - layout.scaledWidth) / 2).toFixed(3);
      const y = (
        -(layout.overscan + (layout.excess * pct) / 100)
      ).toFixed(3);
      const transform = `translate3d(${x}px, ${y}px, 0)`;
      for (const img of getCoverElements()) {
        img.style.transform = transform;
      }
    };

    const applyCoverPct = (pct: number) => {
      const layout = coverLayout ?? measureCoverLayout();
      if (layout) {
        applyCoverTransform(layout, pct);
        return;
      }
      for (const img of getCoverElements()) {
        img.style.width = "";
        img.style.height = "";
        img.style.left = "";
        img.style.top = "";
        img.style.objectPosition = `center ${pct}%`;
        img.style.transform = "translateZ(0)";
      }
    };

    const applyCoverGeometry = () => {
      const layout = measureCoverLayout();
      if (layout) {
        applyCoverBox(layout);
        applyCoverTransform(layout, panController.getPct());
        return;
      }
      applyCoverPct(panController.getPct());
    };

    panMeasureRef.current = () => {
      const layout = coverLayout ?? measureCoverLayout();
      return layout ? layout.excess : null;
    };
    panApplyRef.current = applyCoverPct;

    const setStage = (stage: HeroStage) => {
      const previous = stageRef.current;
      if (previous === stage) return;
      stageRef.current = stage;
      apply();
      if (stage === 1) {
        applyCoverGeometry();
        panController.start();
      } else if (previous === 1) {
        panController.reset(prefersReducedMotion());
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

    const handleCoverLoad = () => {
      applyCoverGeometry();
      if (
        stageRef.current === 1 &&
        !panController.isPanning() &&
        !panController.isResetting()
      ) {
        panController.start();
      }
    };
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

    const onCollapseHero = () => {
      if (stageRef.current > 0) {
        clearTimers();
        setStage(0);
      }
    };

    main.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("am:collapse-hero", onCollapseHero);
    return () => {
      main.removeEventListener("wheel", onWheel);
      window.removeEventListener("am:collapse-hero", onCollapseHero);
      clearTimers();
      panController.cancel();
      panMeasureRef.current = () => null;
      panApplyRef.current = () => {};
      coverImages.forEach((img) =>
        img.removeEventListener("load", handleCoverLoad),
      );
      coverObserver.disconnect();
      const hero = heroRef.current;
      if (hero) resetHeroCover(hero);
      observer.disconnect();
      document.documentElement.removeAttribute("data-hero-expanded");
    };
  }, [enabled, panController]);

  return { heroRef, stickyRef, expanded };
}
