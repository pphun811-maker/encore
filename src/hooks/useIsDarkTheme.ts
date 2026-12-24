import { useSyncExternalStore } from "react";
import { useUiStore } from "../store/useUiStore";

const systemDarkMedia =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;

const systemThemeListeners = new Set<() => void>();

function notifySystemThemeListeners() {
  for (const listener of systemThemeListeners) listener();
}

function subscribeToSystemTheme(onStoreChange: () => void) {
  if (!systemDarkMedia) return () => {};

  systemThemeListeners.add(onStoreChange);
  if (systemThemeListeners.size === 1) {
    systemDarkMedia.addEventListener("change", notifySystemThemeListeners);
  }

  return () => {
    systemThemeListeners.delete(onStoreChange);
    if (systemThemeListeners.size === 0) {
      systemDarkMedia.removeEventListener("change", notifySystemThemeListeners);
    }
  };
}

function getSystemDarkSnapshot() {
  return systemDarkMedia?.matches ?? false;
}

export function useIsDarkTheme(): boolean {
  const theme = useUiStore((state) => state.settings.theme);
  const systemDark = useSyncExternalStore(
    subscribeToSystemTheme,
    getSystemDarkSnapshot,
    getSystemDarkSnapshot,
  );

  return theme === "dark" || (theme === "system" && systemDark);
}
