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

const AURA_MASK =
  "linear-gradient(to right, #000 0%, #000 calc(100% - 40px), transparent 100%)";

interface SidebarAuraProps {
  /** Current track cover (already resized for the sidebar wash). */
  coverUrl: string;
  /** Detail pages paint their own full-window ambient instead. */
  suppressed: boolean;
}

/**
 * Subtle ambient cover wash behind the floating Liquid Glass sidebar.
 *
 * Kept mounted through the exit half of its opacity fade so switching between
 * a discover-style page and a detail page fades the cover out and back in
 * instead of snapping. Its footprint is the expanded sidebar plus its left/right
 * 8px margins (8 + 256 + 8 = 272px), so the wash overhangs the sidebar's right
 * border by exactly the same 8px gap that separates it from the app's left edge.
 * The fade spans the last 40px, starting under the sidebar and reaching zero at
 * that 8px outer edge.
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
    <div
      aria-hidden="true"
      className="absolute left-0 top-0 bottom-0 w-[272px] pointer-events-none z-0 overflow-hidden"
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
  );
}
