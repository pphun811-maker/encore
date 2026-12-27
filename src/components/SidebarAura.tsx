import { useRef } from "react";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { resizeCover } from "../lib/format";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../lib/motion";
import { usePreblurredCover } from "../lib/preblurredCover";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";

/** Sidebar aura fade pulse; matches the `--dur-slower` opacity transition below. */
const AURA_FADE_MS = MOTION_MS.slower;
const AURA_EXIT_MS = AURA_FADE_MS + MOTION_EXIT_BUFFER_MS;
const AURA_BLUR_PX = 4;

/**
 * Window-background column mask behind the floating sidebar. It softens
 * RouteAmbient continuously across 0px -> 264px down to a 35% residual tint
 * floor at x = 0px (matching the full-bleed Hero's left bleed mask so the far
 * left edge stays gently tinted instead of dropping to pure black). On collapse
 * it fades in place; the sidebar itself supplies the geometry animation.
 */
export function SidebarAuraMask() {
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);

  return (
    <div
      aria-hidden="true"
      className="absolute left-0 top-0 bottom-0 w-[264px] pointer-events-none z-0"
      style={{
        background:
          "linear-gradient(to right, color-mix(in oklab, var(--bg-window) 65%, transparent) 0px, color-mix(in oklab, var(--bg-window) 63.2%, transparent) 26.4px, color-mix(in oklab, var(--bg-window) 58.2%, transparent) 52.8px, color-mix(in oklab, var(--bg-window) 51%, transparent) 79.2px, color-mix(in oklab, var(--bg-window) 42.1%, transparent) 105.6px, color-mix(in oklab, var(--bg-window) 32.5%, transparent) 132px, color-mix(in oklab, var(--bg-window) 22.9%, transparent) 158.4px, color-mix(in oklab, var(--bg-window) 14%, transparent) 184.8px, color-mix(in oklab, var(--bg-window) 6.8%, transparent) 211.2px, color-mix(in oklab, var(--bg-window) 1.8%, transparent) 237.6px, transparent 264px)",
        opacity: sidebarCollapsed ? 0 : 1,
        transitionProperty: "opacity",
        transitionDuration: "var(--dur-slower)",
        transitionTimingFunction: "var(--ease-fade)",
      }}
    />
  );
}

/**
 * In-card sidebar wash: a pure var(--bg-window) pad plus the current track
 * cover aura. Living inside the `<aside>` means the sidebar's own width/height
 * transition clips both layers naturally; collapse/expand only fades opacity
 * and never slides the cover sideways.
 */
export function SidebarAura() {
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const suppressed = useUiStore((s) => s.reducedTransparency);
  const coverUrl = usePlayerStore(
    (s) => s.queue[s.currentIndex]?.album.picUrl ?? "",
  );
  const active = Boolean(coverUrl) && !suppressed && !sidebarCollapsed;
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
  const fadeStyle = {
    transitionProperty: "opacity",
    transitionDuration: "var(--dur-slower)",
    transitionTimingFunction: "var(--ease-fade)",
  } as const;

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 rounded-[20px] pointer-events-none overflow-hidden"
    >
      <div
        className="absolute inset-0"
        style={{
          background: "var(--bg-window)",
          opacity: sidebarCollapsed ? 0 : 1,
          ...fadeStyle,
        }}
      />
      {shownCover && presence.mounted && (
        <div
          className="absolute inset-0 overflow-hidden"
          style={{
            opacity: shown ? "var(--ambient-aura-opacity)" : 0,
            ...fadeStyle,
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
    </div>
  );
}
