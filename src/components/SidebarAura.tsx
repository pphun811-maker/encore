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
 * Three layers keep the sidebar clean:
 * 1. z-0 column mask covers RouteAmbient with pure var(--bg-window) through
 *    252px, then feeds smoothly into the Hero transition through 270px.
 * 2. z-[12] rounded card pad matches the expanded sidebar footprint exactly and
 *    blocks the Hero's 12px left extension (252..264px) from showing through.
 * 3. z-[12] cover aura keeps the current track tint inside that card only.
 */
interface SidebarAuraProps {
  /** Current track cover (already resized for the sidebar wash). */
  coverUrl: string;
  /** Suppresses the wash (e.g. when reduced transparency is enabled). */
  suppressed: boolean;
}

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
  const shown = presence.visible && !sidebarCollapsed;

  return (
    <>
      <div
        aria-hidden="true"
        className="absolute left-0 top-0 bottom-0 w-[270px] pointer-events-none z-0"
        style={{
          background:
            "linear-gradient(to right, var(--bg-window) 0px, var(--bg-window) 252px, color-mix(in oklab, var(--bg-window) 78%, transparent) 257px, color-mix(in oklab, var(--bg-window) 50%, transparent) 261px, color-mix(in oklab, var(--bg-window) 22%, transparent) 265px, transparent 270px)",
          opacity: sidebarCollapsed ? 0 : 1,
          transform: sidebarCollapsed ? "translateX(-28px)" : "none",
          transitionProperty: "opacity, transform",
          transitionDuration: "var(--dur-slower)",
          transitionTimingFunction:
            "var(--ease-fade), var(--ease-standard)",
        }}
      />
      <div
        aria-hidden="true"
        className="absolute left-2 top-2 bottom-2 w-[256px] rounded-[20px] pointer-events-none z-[12]"
        style={{
          background: "var(--bg-window)",
          opacity: sidebarCollapsed ? 0 : 1,
          transform: sidebarCollapsed ? "translateX(-28px)" : "none",
          transitionProperty: "opacity, transform",
          transitionDuration: "var(--dur-slower)",
          transitionTimingFunction:
            "var(--ease-fade), var(--ease-standard)",
        }}
      />
      {shownCover && presence.mounted && (
        <div
          aria-hidden="true"
          className="absolute left-2 top-2 bottom-2 w-[256px] rounded-[20px] pointer-events-none z-[12] overflow-hidden"
          style={{
            opacity: shown ? "var(--ambient-aura-opacity)" : 0,
            transform: sidebarCollapsed ? "translateX(-28px)" : "none",
            transitionProperty: "opacity, transform",
            transitionDuration: "var(--dur-slower)",
            transitionTimingFunction:
              "var(--ease-fade), var(--ease-standard)",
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
      )}
    </>
  );
}
