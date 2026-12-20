import { useRef } from "react";
import { useAnimatedPresence } from "./useAnimatedPresence";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../lib/motion";

/**
 * CSS exit animation length (`.am-glass-menu-close` = `--dur-instant`) plus one paint buffer, so
 * the final frame at opacity 0 is actually presented before the menu is unmounted.
 */
export const CONTEXT_MENU_EXIT_MS = MOTION_MS.instant + MOTION_EXIT_BUFFER_MS;

/**
 * Keeps a right-click menu's last data alive for its reverse-pop exit
 * animation. Returns `closing = true` while the menu is playing out (the
 * caller should apply the close class and ignore interactions).
 */
export function useContextMenuPresence<T>(menu: T | null): {
  menu: T | null;
  closing: boolean;
} {
  const lastMenuRef = useRef<T | null>(menu);
  if (menu) lastMenuRef.current = menu;
  const presence = useAnimatedPresence(menu !== null, CONTEXT_MENU_EXIT_MS);
  if (menu) return { menu, closing: false };
  if (presence.mounted) return { menu: lastMenuRef.current, closing: true };
  return { menu: null, closing: false };
}
