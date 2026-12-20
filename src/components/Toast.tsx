import { useRef } from "react";
import { GLASS_FADE_MS } from "../lib/motion";
import { useUiStore } from "../store/useUiStore";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { LiquidGlass } from "./LiquidGlass";

export function Toast() {
  const toast = useUiStore((s) => s.toast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const dockCollapsed = useUiStore((s) => s.dockCollapsed);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  // The confirm prompt uses this exact capsule and position; while a decision
  // is pending it owns the slot, otherwise the two would stack on each other.
  const pendingConfirm = useUiStore((s) => s.confirm);

  const open = Boolean(toast) && !pendingConfirm;
  const presence = useAnimatedPresence(open, GLASS_FADE_MS);
  // The store clears `toast` when its timer fires, so keep the text around for the exit half
  // of `.am-glass-fade` instead of unmounting the capsule the moment it goes null.
  const lastToastRef = useRef(toast);
  if (toast) lastToastRef.current = toast;
  const shown = toast ?? lastToastRef.current;

  if (!shown || !presence.mounted) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`absolute -translate-x-1/2 z-[60] pointer-events-none transition-[bottom] duration-200 ${
        !lyricsOpen && dockCollapsed ? "bottom-[36px]" : "bottom-[98px]"
      } ${
        lyricsOpen || sidebarCollapsed
          ? "left-1/2"
          : "left-[calc(264px+(100%-264px)/2)]"
      }`}
    >
      <div
        className={`am-glass-fade am-glass-fade--from-below ${
          presence.visible ? "is-shown" : ""
        }`}
      >
        <LiquidGlass
          variant="pill"
          radius={999}
          reducedTransparency={reducedTransparency}
          gaussianGlass={gaussianGlass}
        >
          <div className="px-4 h-[36px] flex items-center justify-center text-[13px] font-semibold tracking-[-0.01em] whitespace-nowrap">
            {shown.text}
          </div>
        </LiquidGlass>
      </div>
    </div>
  );
}
