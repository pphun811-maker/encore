import { useRef } from "react";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { resizeCover } from "../lib/format";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../lib/motion";
import { usePreblurredCover } from "../lib/preblurredCover";
import { useUiStore } from "../store/useUiStore";

/** Sidebar aura fade pulse; matches the `--dur-slower` opacity transition below. */
const AURA_FADE_MS = MOTION_MS.slower;
const AURA_EXIT_MS = AURA_FADE_MS + MOTION_EXIT_BUFFER_MS;
const AURA_BLUR_PX = 4;

/**
 * Window-background veil painted underneath `SidebarAura` (and above `RouteAmbient`)
 * so detail pages' full-window ambient never double-exposes under the sidebar and
 * instead cross-dissolves smoothly into `SidebarAura` across the 232px..340px gutter.
 * Uses a single flat `color-mix(in oklab, var(--bg-window) ..., transparent)` gradient
 * (zero nested masks, zero `@property`, and a visual no-op on routes without `RouteAmbient`).
 */
const AURA_VEIL_BG =
  "linear-gradient(to right, var(--bg-window) 0px, var(--bg-window) 232px, color-mix(in oklab, var(--bg-window) 92%, transparent) 248px, color-mix(in oklab, var(--bg-window) 75%, transparent) 264px, color-mix(in oklab, var(--bg-window) 55%, transparent) 276px, color-mix(in oklab, var(--bg-window) 34%, transparent) 288px, color-mix(in oklab, var(--bg-window) 18%, transparent) 300px, color-mix(in oklab, var(--bg-window) 6%, transparent) 316px, transparent 340px)";

/**
 * Smooth multi-stop right feather anchored to the expanded sidebar's right rim (264px).
 * Holds full saturation under the glass through 244px, spills visibly past the 264px border
 * into the gutter (80% at 264px, ~46% near the 280px nav pill edge), then tapers
 * asymptotically to zero at 328px so there is no Mach-band cutoff.
 */
const AURA_MASK =
  "linear-gradient(to right, #000 0px, #000 244px, rgba(0, 0, 0, 0.94) 254px, rgba(0, 0, 0, 0.8) 264px, rgba(0, 0, 0, 0.6) 274px, rgba(0, 0, 0, 0.38) 284px, rgba(0, 0, 0, 0.18) 296px, rgba(0, 0, 0, 0.05) 310px, transparent 328px)";

interface SidebarAuraProps {
  /** Current track cover (already resized for the sidebar wash). */
  coverUrl: string;
  /** Suppresses the wash (e.g. when reduced transparency is enabled). */
  suppressed: boolean;
}

/**
 * Subtle ambient cover wash behind the floating Liquid Glass sidebar.
 *
 * Kept mounted through the exit half of its opacity fade so turning the aura on
 * or off fades smoothly instead of snapping. Its 328px footprint extends 64px
 * beyond the expanded sidebar's right border (8 + 256 = 264px): the visible
 * halo spills cleanly into the gutter while its tail dissolves into either the
 * window background or the complementary left feather of `RouteAmbient`.
 */
export function SidebarAura({ coverUrl, suppressed }: SidebarAuraProps) {
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const active = Boolean(coverUrl) && !suppressed;
  const presence = useAnimatedPresence(active, AURA_EXIT_MS);
  const lastCoverRef = useRef(coverUrl);
  if (coverUrl) lastCoverRef.current = coverUrl;
  const shownCover = coverUrl || lastCoverRef.current;
  const preblurred = usePreblurredCover(
    presence.mounted ? shownCover : undefined,
    AURA_BLUR_PX,
  );
  const fallbackThumb = shownCover ? resizeCover(shownCover, 48) : "";

  if (!shownCover || !presence.mounted) return null;

  // Route changes only fade opacity; the horizontal retract stays tied to the sidebar morph.
  const shown = presence.visible && !sidebarCollapsed;

  return (
    <>
      <div
        aria-hidden="true"
        className="absolute left-0 top-0 bottom-0 w-[340px] pointer-events-none z-0"
        style={{
          background: AURA_VEIL_BG,
          opacity: shown ? 1 : 0,
          transform: sidebarCollapsed ? "translateX(-28px)" : "none",
          transitionProperty: "opacity, transform",
          transitionDuration: "var(--dur-slower)",
          transitionTimingFunction:
            "var(--ease-fade), var(--ease-standard)",
        }}
      />
      <div
        aria-hidden="true"
        className="absolute left-0 top-0 bottom-0 w-[328px] pointer-events-none z-0 overflow-hidden"
        style={{
          opacity: shown ? "var(--ambient-aura-opacity)" : 0,
          transform: sidebarCollapsed ? "translateX(-28px)" : "none",
          transitionProperty: "opacity, transform",
          transitionDuration: "var(--dur-slower)",
          transitionTimingFunction:
            "var(--ease-fade), var(--ease-standard)",
          maskImage: AURA_MASK,
          WebkitMaskImage: AURA_MASK,
        }}
      >
        {preblurred ? (
          <div
            className="am-aura-cover-blur absolute inset-0 bg-cover bg-center transition-[background-image] duration-700"
            style={{
              backgroundImage: `url(${preblurred})`,
              contain: "strict",
            }}
          />
        ) : (
          <div
            className="am-aura-cover-blur absolute -inset-12 bg-cover bg-center transition-[background-image] duration-700"
            style={{
              backgroundImage: `url(${fallbackThumb})`,
              filter: "blur(28px) saturate(180%)",
              transform: "translateZ(0) scale(1.15)",
              contain: "strict",
            }}
          />
        )}
      </div>
    </>
  );
}
