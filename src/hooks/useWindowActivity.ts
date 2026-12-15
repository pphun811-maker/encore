import { useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauriRuntime } from "../lib/tauri";

export interface WindowActivity {
  /** False when document is hidden, minimized, or closed to system tray */
  visible: boolean;
  /** True when the OS window currently has foreground focus */
  focused: boolean;
}

type Listener = () => void;

const listeners = new Set<Listener>();
let initialized = false;
let tauriVisible = true;
let state: WindowActivity = {
  visible: typeof document !== "undefined" ? !document.hidden : true,
  focused: typeof document !== "undefined" ? document.hasFocus() : true,
};

function emitChange(nextVisible: boolean, nextFocused: boolean) {
  if (state.visible === nextVisible && state.focused === nextFocused) return;
  state = { visible: nextVisible, focused: nextFocused };
  listeners.forEach((fn) => fn());
}

function syncFromDom() {
  const visible = !document.hidden && tauriVisible;
  const focused = visible && document.hasFocus();
  emitChange(visible, focused);
}

function ensureInitialized() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      emitChange(false, false);
    } else {
      syncFromDom();
    }
  });

  window.addEventListener("focus", () => {
    tauriVisible = true;
    emitChange(!document.hidden, !document.hidden);
  });

  window.addEventListener("blur", () => {
    emitChange(!document.hidden && tauriVisible, false);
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
        const visible = tauriVisible && !document.hidden;
        emitChange(visible, visible && foc);
      })
      .catch(() => {});

    void win
      .onFocusChanged(({ payload: focused }) => {
        if (focused) {
          tauriVisible = true;
          emitChange(!document.hidden, !document.hidden);
        } else {
          emitChange(!document.hidden && tauriVisible, false);
        }
      })
      .catch(() => {});

    void listen<boolean>("window:visibility", (event) => {
      tauriVisible = Boolean(event.payload);
      const visible = tauriVisible && !document.hidden;
      emitChange(visible, visible && state.focused);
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

export function useWindowActivity(): WindowActivity {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
