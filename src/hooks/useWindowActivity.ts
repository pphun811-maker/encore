import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime } from "../lib/tauri";

export interface WindowActivity {
  /**
   * False only when Encore is minimized to the taskbar, hidden to the system tray,
   * or (in a plain browser preview) the tab itself is hidden. Being covered by
   * another app while still on the desktop keeps this true so animations keep running.
   */
  visible: boolean;
  /** True when the OS window currently has foreground focus */
  focused: boolean;
}

type Listener = () => void;

const listeners = new Set<Listener>();
let initialized = false;
let tauriVisible = true;
let state: WindowActivity = {
  visible: true,
  focused: typeof document !== "undefined" ? document.hasFocus() : true,
};

function computeVisible(): boolean {
  if (typeof window === "undefined") return true;
  // In Tauri, rely on the native window state (isVisible && !isMinimized) rather
  // than document.hidden: Chromium reports the document hidden when another app
  // fully covers the window, which must NOT pause Encore's animations.
  if (isTauriRuntime()) return tauriVisible;
  return typeof document !== "undefined" ? !document.hidden : true;
}

function emitChange(nextVisible: boolean, nextFocused: boolean) {
  if (state.visible === nextVisible && state.focused === nextFocused) return;
  state = { visible: nextVisible, focused: nextFocused };
  listeners.forEach((fn) => fn());
}

function syncFromDom() {
  const visible = computeVisible();
  const focused =
    visible && (typeof document !== "undefined" ? document.hasFocus() : true);
  emitChange(visible, focused);
}

function ensureInitialized() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  state = {
    visible: computeVisible(),
    focused: typeof document !== "undefined" ? document.hasFocus() : true,
  };

  document.addEventListener("visibilitychange", () => {
    // In Tauri this can fire for occlusion as well as minimize; computeVisible()
    // only tracks the native minimized/tray state, so occlusion keeps animations alive.
    syncFromDom();
  });

  window.addEventListener("focus", () => {
    tauriVisible = true;
    const visible = computeVisible();
    emitChange(visible, visible);
  });

  window.addEventListener("blur", () => {
    emitChange(computeVisible(), false);
  });

  window.addEventListener("pagehide", () => {
    emitChange(false, false);
  });

  window.addEventListener("pageshow", () => {
    tauriVisible = true;
    syncFromDom();
  });

  if (isTauriRuntime()) {
    const win = getCurrentWindow();
    void Promise.all([win.isVisible(), win.isMinimized(), win.isFocused()])
      .then(([vis, min, foc]) => {
        tauriVisible = vis && !min;
        const visible = computeVisible();
        emitChange(visible, visible && foc);
      })
      .catch(() => {});

    void win
      .onFocusChanged(({ payload: focused }) => {
        if (focused) {
          tauriVisible = true;
          const visible = computeVisible();
          emitChange(visible, visible);
        } else {
          const visible = computeVisible();
          emitChange(visible, false);
        }
      })
      .catch(() => {});

    void listen<boolean>("window:visibility", (event) => {
      tauriVisible = Boolean(event.payload);
      const visible = computeVisible();
      emitChange(
        visible,
        visible &&
          (typeof document !== "undefined" ? document.hasFocus() : state.focused),
      );
    }).catch(() => {});
  }
}

function subscribe(listener: Listener): () => void {
  ensureInitialized();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): WindowActivity {
  ensureInitialized();
  return state;
}

export function getWindowActivity(): WindowActivity {
  ensureInitialized();
  return state;
}

function getVisibleSnapshot(): boolean {
  ensureInitialized();
  return state.visible;
}

export function useWindowActivity(): WindowActivity {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribe only to window visibility (minimize / tray hide), ignoring focus/blur
 * transitions so focus changes do not re-render App, PlayerBar, LyricsOverlay, etc.
 */
export function useWindowVisible(): boolean {
  return useSyncExternalStore(subscribe, getVisibleSnapshot, getVisibleSnapshot);
}
