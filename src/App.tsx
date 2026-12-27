import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type WheelEvent,
} from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AddToPlaylistDialog } from "./components/AddToPlaylistDialog";
import { AlbumCoverPickerDialog } from "./components/AlbumCoverPickerDialog";
import { AlbumContextMenu } from "./components/AlbumContextMenu";
import { ManageNcmAlbumsDialog } from "./components/ManageNcmAlbumsDialog";
import { RenameAlbumDialog } from "./components/RenameAlbumDialog";
import {
  PlaylistCreateDialog,
  PlaylistEditDialog,
} from "./components/PlaylistInfoDialog";
import { PlaylistContextMenu } from "./components/PlaylistContextMenu";
import { NativeAutoHideScrollbar } from "./components/AutoHideScrollbar";
import { ConfirmPrompt } from "./components/ConfirmPrompt";
import { LoginDialog } from "./components/LoginDialog";
import { LyricsOverlay } from "./components/LyricsOverlay";
import { PlayerBar } from "./components/PlayerBar";
import { QueueDrawer } from "./components/QueueDrawer";
import { RouteAmbient } from "./components/RouteAmbient";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { SidebarAuraMask } from "./components/SidebarAura";
import { TitleBar } from "./components/TitleBar";
import { Toast } from "./components/Toast";
import { TrackContextMenu } from "./components/TrackContextMenu";
import { UpdatePrompt } from "./components/UpdatePrompt";
import { AlbumView } from "./components/views/AlbumView";
import { AlbumWallView } from "./components/views/AlbumWallView";
import { ArtistView } from "./components/views/ArtistView";
import { DailySongsView } from "./components/views/DailySongsView";
import { DiscoverView } from "./components/views/DiscoverView";
import { PersonalFmView } from "./components/views/PersonalFmView";
import { PlaylistView } from "./components/views/PlaylistView";
import { SearchView } from "./components/views/SearchView";
import { LocalMusicView } from "./components/views/LocalMusicView";
import { useAudioEngine } from "./hooks/useAudioEngine";
import { useWindowVisible } from "./hooks/useWindowActivity";
import { getLocale, syncNativeLocale, useI18n } from "./i18n";
import { installGlobalTooltip } from "./lib/globalTooltip";
import { requestGlassResync } from "./lib/glassResync";
import { prefersReducedMotion } from "./lib/motion";
import { installScrollActivity } from "./lib/scrollActivity";
import { useTaskbarCover } from "./lib/taskbarCover";
import { isTauriRuntime } from "./lib/tauri";
import { originToRouteKey, routeToKey } from "./lib/trackOrigin";
import { useAlbumWallStore } from "./store/useAlbumWallStore";
import { useAuthStore } from "./store/useAuthStore";
import { useCoverOverrideStore } from "./store/useCoverOverrideStore";
import {
  getOriginalNcmAlbumCover,
  usePlayerStore,
} from "./store/usePlayerStore";
import { useUiStore } from "./store/useUiStore";
import { useUpdateStore } from "./store/useUpdateStore";

// Keyboard mode: Tab focus traversal + Space/Enter activation of focused controls.
// Text entry keeps normal Space/Enter behavior so search and dialog inputs stay usable.
const KEYBOARD_INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "area[href]",
  "summary",
  "input",
  "textarea",
  "select",
  "[contenteditable='true']",
  "[contenteditable='']",
  "[role='button']",
  "[role='link']",
  "[role='switch']",
  "[role='checkbox']",
  "[role='radio']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='menuitemcheckbox']",
  "[role='menuitemradio']",
  "[role='option']",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function isTextEntryElement(target: Element | null): boolean {
  if (!target) return false;
  const entry = target.closest(
    "input, textarea, [contenteditable='true'], [contenteditable='']",
  );
  if (!entry) return false;
  if (entry.tagName === "INPUT") {
    const type = (entry.getAttribute("type") || "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return true;
}

/**
 * Isolated leaf host for `useAudioEngine()` so its ~17 store subscriptions
 * (queue, volume, seek, karaoke phase, etc.) never re-render the root `<App />` shell.
 */
function AudioEngineHost() {
  const { audioRef, handlers } = useAudioEngine();
  if (isTauriRuntime()) return null;
  return <audio ref={audioRef} crossOrigin="anonymous" preload="auto" {...handlers} />;
}

export function App() {
  const { t } = useI18n();
  const route = useUiStore((s) => s.route);
  const loadSettings = useUiStore((s) => s.loadSettings);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const dockCollapsed = useUiStore((s) => s.dockCollapsed);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const keyboardMode = useUiStore((s) => s.settings.keyboardMode);
  const bootstrapAuth = useAuthStore((s) => s.bootstrap);
  const authUserId = useAuthStore((s) => s.user?.userId ?? null);
  const bootstrapAlbumWall = useAlbumWallStore((s) => s.bootstrap);
  const syncAlbumWallNcm = useAlbumWallStore((s) => s.syncNcm);
  const initPlayer = usePlayerStore((s) => s.initPlayer);
  const bootstrapCoverOverrides = useCoverOverrideStore((s) => s.bootstrap);
  const triggerAutoEnrich = useCoverOverrideStore((s) => s.triggerAutoEnrich);
  const coverEnrichMode = useUiStore((s) => s.settings.coverEnrichMode);

  const currentTrack = usePlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const currentTrackId = currentTrack?.id ?? 0;
  const currentTrackAlbumId = currentTrack?.album.id ?? 0;
  const currentTrackSource = currentTrack?.source ?? "ncm";
  useTaskbarCover();
  const windowVisible = useWindowVisible();

  const mainScrollRef = useRef<HTMLElement | null>(null);
  const [mainScrolled, setMainScrolled] = useState(false);
  const [heroScrolled, setHeroScrolled] = useState(false);
  // Mirrors the two scroll-threshold booleans. `scroll` fires every frame; committing
  // an App re-render per event (even with an unchanged value) re-rendered the entire
  // shell during scrolling, so only cross the state boundary on an actual change.
  const mainScrolledRef = useRef(false);
  const heroScrolledRef = useRef(false);
  const [mainAtBottom, setMainAtBottom] = useState(true);
  const mainAtBottomRef = useRef(true);
  const isPlaylistRouteRef = useRef(route.kind === "playlist");
  isPlaylistRouteRef.current = route.kind === "playlist";
  const updateMainAtBottom = useCallback((el?: HTMLElement | null) => {
    if (!isPlaylistRouteRef.current) {
      if (!mainAtBottomRef.current) {
        mainAtBottomRef.current = true;
        setMainAtBottom(true);
      }
      return;
    }
    const node = el ?? mainScrollRef.current;
    if (!node) return;
    const max = Math.max(0, node.scrollHeight - node.clientHeight);
    const atBottom = max <= 0 || node.scrollTop >= max - 2;
    if (mainAtBottomRef.current !== atBottom) {
      mainAtBottomRef.current = atBottom;
      setMainAtBottom(atBottom);
    }
  }, []);
  const [windowMaximized, setWindowMaximized] = useState(false);
  const [windowFullscreen, setWindowFullscreen] = useState(false);
  const [lyricsCovering, setLyricsCovering] = useState(false);
  const [bootstrapReady, setBootstrapReady] = useState(false);

  useEffect(() => installGlobalTooltip(), []);
  useEffect(() => installScrollActivity(), []);

  // F11 true-fullscreen (covers the OS dock/taskbar) is managed here so
  // leaving immersive always restores the pre-immersive window state.
  // Entering immersive itself never changes the window state: a maximized
  // window stays normally maximized with the taskbar visible.
  const trueFullscreenRef = useRef(false);
  const immersiveWindowSessionRef = useRef(false);
  const preImmersiveMaximizedRef = useRef<boolean | null>(null);

  // Once the opaque LyricsOverlay finishes entering (300ms), hide the underlying
  // workspace so Chromium skips painting/compositing LiquidGlass filters behind it.
  // The dynamic backdrop stays warmed under a closed overlay, so entry timing is
  // identical for static and dynamic backgrounds.
  useEffect(() => {
    if (lyricsOpen && currentTrack) {
      const timer = window.setTimeout(() => setLyricsCovering(true), 340);
      return () => window.clearTimeout(timer);
    }
    setLyricsCovering(false);
  }, [lyricsOpen, currentTrack]);

  // Coming back from a hidden round trip (immersive cover, minimize, tray) can leave a glass lens
  // measured against the old box, so ask every LiquidGlass instance to re-verify its geometry.
  useEffect(() => {
    if (lyricsCovering) return;
    const timer = window.setTimeout(requestGlassResync, 0);
    return () => window.clearTimeout(timer);
  }, [lyricsCovering]);

  useEffect(() => {
    if (!windowVisible) return;
    const timer = window.setTimeout(requestGlassResync, 0);
    return () => window.clearTimeout(timer);
  }, [windowVisible]);

  // Keep outer 28px rounded window corners in sync with window state
  // (0px when maximized or true-fullscreen). Rust emits `window:state` only on
  // actual maximize/fullscreen transitions, avoiding per-pixel resize IPC churn.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    void win.isMaximized().then(setWindowMaximized).catch(() => {});
    void win
      .isFullscreen()
      .then((v) => {
        trueFullscreenRef.current = v;
        setWindowFullscreen(v);
      })
      .catch(() => {});
    const unlistenPromise = listen<{
      maximized: boolean;
      fullscreen: boolean;
    }>("window:state", (event) => {
      const { maximized, fullscreen } = event.payload;
      setWindowMaximized(maximized);
      trueFullscreenRef.current = fullscreen;
      setWindowFullscreen(fullscreen);
    });
    return () => {
      void unlistenPromise.then((u) => u());
    };
  }, []);

  // 启动后延迟 6 秒静默检查一次更新，避免与启动首屏和音频恢复争抢资源。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const timer = window.setTimeout(() => {
      void useUpdateStore.getState().checkForUpdates({ silent: true });
    }, 6000);
    return () => window.clearTimeout(timer);
  }, []);

  // 把窗口圆角同步给 CSS 变量，供顶层弹窗的 ::backdrop / 退出 scrim 复用，
  // 避免全屏模糊层以直角盖住 App shell 的圆角。
  useEffect(() => {
    const radius = windowMaximized || windowFullscreen ? "0px" : "28px";
    document.documentElement.style.setProperty("--app-window-radius", radius);
  }, [windowMaximized, windowFullscreen]);

  const setImmersiveFullscreen = useCallback(async (enabled: boolean) => {
    if (!isTauriRuntime()) return;
    const previous = trueFullscreenRef.current;
    trueFullscreenRef.current = enabled;
    setWindowFullscreen(enabled);
    try {
      await getCurrentWindow().setFullscreen(enabled);
    } catch {
      // The window capability may be unavailable in a plain browser preview.
      trueFullscreenRef.current = previous;
      setWindowFullscreen(previous);
    }
  }, []);

  // Remember the window state on entry so F11 can restore it later. Entering
  // immersive does not touch maximize/fullscreen: maximized stays maximized.
  useEffect(() => {
    if (!isTauriRuntime()) return;
    const shouldBeImmersive = lyricsOpen && Boolean(currentTrack);

    if (shouldBeImmersive && !immersiveWindowSessionRef.current) {
      immersiveWindowSessionRef.current = true;
      const win = getCurrentWindow();
      void win.isMaximized().then((maximized) => {
        preImmersiveMaximizedRef.current = maximized;
        setWindowMaximized(maximized);
      }).catch(() => {});
      return;
    }

    if (!shouldBeImmersive && immersiveWindowSessionRef.current) {
      immersiveWindowSessionRef.current = false;
      const wasMaximized = preImmersiveMaximizedRef.current;
      if (trueFullscreenRef.current) {
        void (async () => {
          await setImmersiveFullscreen(false);
          if (wasMaximized === true) {
            try {
              await getCurrentWindow().maximize();
            } catch {
              // Ignore restore failures; onResized will re-sync the state.
            }
          }
          setWindowMaximized(wasMaximized ?? false);
        })();
      }
      preImmersiveMaximizedRef.current = null;
    }
  }, [lyricsOpen, currentTrack, setImmersiveFullscreen]);

  const toggleImmersiveFullscreen = useCallback(() => {
    if (!isTauriRuntime() || !immersiveWindowSessionRef.current) return;
    const win = getCurrentWindow();
    if (!trueFullscreenRef.current) {
      void (async () => {
        if (preImmersiveMaximizedRef.current === null) {
          try {
            preImmersiveMaximizedRef.current = await win.isMaximized();
          } catch {
            // Keep the entry-time snapshot when the query fails.
          }
        }
        await setImmersiveFullscreen(true);
      })();
      return;
    }
    void (async () => {
      await setImmersiveFullscreen(false);
      if (preImmersiveMaximizedRef.current === true) {
        try {
          await win.maximize();
        } catch {
          // Ignore restore failures; onResized will re-sync the state.
        }
      }
      setWindowMaximized(preImmersiveMaximizedRef.current ?? false);
    })();
  }, [setImmersiveFullscreen]);

  useEffect(() => {
    if (
      import.meta.env.DEV &&
      !isTauriRuntime() &&
      new URLSearchParams(window.location.search).has("preview")
    ) {
      void import("./lib/devPreview").then((m) => m.hydrateDevPreview());
      return;
    }
    syncNativeLocale(getLocale());
    void Promise.all([
      loadSettings(),
      bootstrapAuth(),
      initPlayer(),
      bootstrapAlbumWall(),
      bootstrapCoverOverrides(),
    ])
      .catch(() => {})
      .finally(() => setBootstrapReady(true));
  }, [
    loadSettings,
    bootstrapAuth,
    initPlayer,
    bootstrapAlbumWall,
    bootstrapCoverOverrides,
  ]);

  useEffect(() => {
    if (
      !bootstrapReady ||
      coverEnrichMode === "off" ||
      currentTrackSource !== "ncm" ||
      currentTrackAlbumId <= 0
    ) {
      return;
    }
    const timer = window.setTimeout(() => {
      const state = usePlayerStore.getState();
      const track = state.queue[state.currentIndex];
      if (!track || (track.source ?? "ncm") !== "ncm" || track.album.id <= 0) {
        return;
      }
      const artistName = track.artists
        .map((artist) => artist.name)
        .filter(Boolean)
        .join(" / ");
      void triggerAutoEnrich({
        albumId: track.album.id,
        albumName: track.album.name,
        artistName,
        trackName: track.name,
        originalPicUrl:
          getOriginalNcmAlbumCover(track.album.id) ??
          track.album.picUrl ??
          "",
      });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [
    bootstrapReady,
    currentTrackId,
    currentTrackAlbumId,
    currentTrackSource,
    coverEnrichMode,
    triggerAutoEnrich,
  ]);

  // Silently fingerprint-check & sync NetEase subscribed albums after login
  useEffect(() => {
    if (!authUserId) return;
    void syncAlbumWallNcm(authUserId, false);
  }, [authUserId, syncAlbumWallNcm]);

  // Each page keeps its own scroll position. Offsets are remembered per route key and
  // restored when that route is opened again; async content that grows after mount is
  // handled by re-applying the target until it can be reached or the user scrolls.
  const routeKey = routeToKey(route);
  const scrollPositionsRef = useRef<Map<string, number>>(new Map());
  const activeScrollRouteRef = useRef<string>("");
  const pendingScrollRestoreRef = useRef<{ key: string; target: number } | null>(
    null,
  );

  useLayoutEffect(() => {
    const el = mainScrollRef.current;
    if (!el) return;
    activeScrollRouteRef.current = routeKey;
    const pendingLocate = useUiStore.getState().pendingLocate;
    const locatingThisRoute =
      pendingLocate !== null &&
      pendingLocate.shouldCenter &&
      originToRouteKey(pendingLocate.origin) === routeKey;
    if (locatingThisRoute) {
      pendingScrollRestoreRef.current = null;
      return;
    }
    const target = Math.max(0, scrollPositionsRef.current.get(routeKey) ?? 0);

    const maxScrollable = () => Math.max(0, el.scrollHeight - el.clientHeight);
    const applyTarget = () => {
      const next = Math.min(target, maxScrollable());
      if (Math.abs(el.scrollTop - next) > 0.5) {
        el.scrollTop = next;
        // Windowed lists (TrackList) mount after this child layout effect but before
        // the parent one runs; tell them the scroll jumped so they mount the right slice.
        window.dispatchEvent(new Event("am:scroll-restored"));
      }
    };

    applyTarget();
    const top = el.scrollTop;
    const nextMain = top > 20;
    const nextHero = top > 210;
    if (mainScrolledRef.current !== nextMain) {
      mainScrolledRef.current = nextMain;
      setMainScrolled(nextMain);
    }
    if (heroScrolledRef.current !== nextHero) {
      heroScrolledRef.current = nextHero;
      setHeroScrolled(nextHero);
    }
    updateMainAtBottom(el);

    let observer: ResizeObserver | null = null;
    let stopped = false;
    const stopPendingRestore = () => {
      if (stopped) return;
      stopped = true;
      observer?.disconnect();
      observer = null;
      if (pendingScrollRestoreRef.current?.key === routeKey) {
        pendingScrollRestoreRef.current = null;
      }
      window.removeEventListener("wheel", stopPendingRestore, true);
      window.removeEventListener("pointerdown", stopPendingRestore, true);
      window.removeEventListener("touchstart", stopPendingRestore, true);
      window.removeEventListener("keydown", stopPendingRestore, true);
      window.removeEventListener("am:collapse-hero", stopPendingRestore);
    };

    if (target > maxScrollable()) {
      // Content is still loading or shorter than the remembered offset. Keep the
      // intended target until the page can actually scroll that far.
      pendingScrollRestoreRef.current = { key: routeKey, target };
      const firstChild = el.firstElementChild;
      observer = new ResizeObserver(() => {
        if (stopped) return;
        const activeLocate = useUiStore.getState().pendingLocate;
        if (
          activeLocate &&
          activeLocate.shouldCenter &&
          originToRouteKey(activeLocate.origin) === routeKey
        ) {
          stopPendingRestore();
          return;
        }
        applyTarget();
        if (maxScrollable() >= target) stopPendingRestore();
      });
      if (firstChild) observer.observe(firstChild);
      window.addEventListener("wheel", stopPendingRestore, {
        capture: true,
        passive: true,
      });
      window.addEventListener("pointerdown", stopPendingRestore, {
        capture: true,
        passive: true,
      });
      window.addEventListener("touchstart", stopPendingRestore, {
        capture: true,
        passive: true,
      });
      window.addEventListener("keydown", stopPendingRestore, true);
      window.addEventListener("am:collapse-hero", stopPendingRestore);
    }

    return stopPendingRestore;
  }, [routeKey, updateMainAtBottom]);

  useEffect(() => {
    if (route.kind !== "playlist") {
      if (!mainAtBottomRef.current) {
        mainAtBottomRef.current = true;
        setMainAtBottom(true);
      }
      return;
    }
    const el = mainScrollRef.current;
    if (!el) return;
    const update = () => updateMainAtBottom(el);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    const content = el.firstElementChild;
    if (content) observer.observe(content);
    return () => observer.disconnect();
  }, [routeKey, route.kind, updateMainAtBottom]);

  // Memoised so collapsing/expanding the sidebar (which re-renders App to change
  // the workspace margin) does not re-render the active route's whole view tree.
  // Views read their own store slices, so they never need App's re-renders.
  const routeContent = useMemo(
    () => (
      <div key={routeKey} className="am-route-stage min-h-full">
        {route.kind === "discover" && <DiscoverView />}
        {route.kind === "daily" && <DailySongsView />}
        {route.kind === "fm" && <PersonalFmView />}
        {route.kind === "albums" && <AlbumWallView />}
        {route.kind === "playlist" && (
          <PlaylistView playlistId={route.id} source={route.source} />
        )}
        {route.kind === "artist" && (
          <ArtistView
            artistId={route.id}
            source={route.source}
            artistMid={route.mid}
          />
        )}
        {route.kind === "album" && (
          <AlbumView
            albumId={route.id}
            source={route.source}
            albumMid={route.mid}
          />
        )}
        {route.kind === "local-album" && <AlbumView localAlbumKey={route.key} />}
        {route.kind === "local" && <LocalMusicView />}
        {route.kind === "search" && <SearchView keyword={route.keyword} />}
      </div>
    ),
    [route, routeKey],
  );

  // Disable browser default context menu on blank UI (keep native menu inside inputs or text selection)
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      const selected = window.getSelection()?.toString().trim();
      if (selected && selected.length > 0) {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener("contextmenu", onContextMenu);
    return () => window.removeEventListener("contextmenu", onContextMenu);
  }, []);

  // Block dragging any image out of the app (e.g. saving artwork by drag-drop).
  useEffect(() => {
    const onDragStart = (e: DragEvent) => {
      const target = e.target;
      if (
        target instanceof Element &&
        (target.tagName === "IMG" || target.closest("img"))
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("dragstart", onDragStart, true);
    return () => window.removeEventListener("dragstart", onDragStart, true);
  }, []);

  // Keyboard focus hygiene:
  // - Mouse clicks on buttons/cards must not leave residual DOM focus behind,
  //   otherwise any later keypress (Space, shortcuts, screenshots) triggers
  //   Chromium's `:focus-visible` ring on the last-clicked button or hijacks Space.
  // - Focus rings only appear when Keyboard Mode is enabled and the user
  //   explicitly engages keyboard traversal with Tab.
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.focusRing = "off";

    const blurNonTextFocus = () => {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        !isTextEntryElement(active) &&
        active.tagName !== "SELECT"
      ) {
        active.blur();
      }
    };

    const onPointerDown = () => {
      root.dataset.focusRing = "off";
    };

    const onMouseClick = (e: MouseEvent) => {
      // Real pointer clicks have e.detail > 0; keyboard-synthesized clicks
      // (Enter/Space on a Tab-focused button) have e.detail === 0.
      if (e.detail <= 0) return;
      root.dataset.focusRing = "off";
      blurNonTextFocus();
    };

    const onKeyDownCapture = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      const kbOn = useUiStore.getState().settings.keyboardMode;
      if (e.key === "Tab") {
        if (kbOn) {
          root.dataset.focusRing = "on";
        }
        return;
      }
      if (root.dataset.focusRing === "on") return;
      // Outside active Tab traversal, clear stale non-text button focus before
      // Chromium paints `:focus-visible` or routes Space/Enter to an old button.
      blurNonTextFocus();
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("click", onMouseClick);
    window.addEventListener("keydown", onKeyDownCapture, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("click", onMouseClick);
      window.removeEventListener("keydown", onKeyDownCapture, true);
    };
  }, []);

  // Keyboard mode: when off, Tab cannot move focus and Space/Enter cannot activate
  // focused controls (typing in text fields and global shortcuts keep working).
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.keyboardMode = keyboardMode ? "on" : "off";
    if (!keyboardMode) {
      root.dataset.focusRing = "off";
    }
    if (keyboardMode) return;
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
    ) {
      document.activeElement.blur();
    }
    const blockKeyboardActivation = (e: KeyboardEvent) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.key !== "Enter" && e.key !== " " && e.code !== "Space") return;
      const eventTarget = e.target instanceof Element ? e.target : null;
      const active =
        document.activeElement instanceof Element
          ? document.activeElement
          : null;
      const focusTarget =
        eventTarget && eventTarget !== document.body
          ? eventTarget
          : active;
      if (isTextEntryElement(focusTarget)) return;
      const isInteractive =
        Boolean(eventTarget?.closest(KEYBOARD_INTERACTIVE_SELECTOR)) ||
        Boolean(active?.closest(KEYBOARD_INTERACTIVE_SELECTOR));
      if (!isInteractive) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", blockKeyboardActivation, true);
    window.addEventListener("keyup", blockKeyboardActivation, true);
    return () => {
      window.removeEventListener("keydown", blockKeyboardActivation, true);
      window.removeEventListener("keyup", blockKeyboardActivation, true);
    };
  }, [keyboardMode]);

  // Global keyboard shortcuts: F11 immersive fullscreen, Space play/pause, Ctrl+K search, Alt+Arrow navigation
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "F11") {
        if (!immersiveWindowSessionRef.current) return;
        e.preventDefault();
        toggleImmersiveFullscreen();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_" || e.key === "0")) {
        e.preventDefault();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        window.dispatchEvent(new Event("am:focus-search"));
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        useUiStore.getState().toggleSidebarCollapsed();
        return;
      }

      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        useUiStore.getState().goBack();
        return;
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        useUiStore.getState().goForward();
        return;
      }

      if (e.code !== "Space") return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "BUTTON"
      ) {
        return;
      }
      e.preventDefault();
      usePlayerStore.getState().togglePlay();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleImmersiveFullscreen]);

  // Prevent Chromium WebView2 native Ctrl+wheel browser zoom across the desktop shell
  // (AlbumWallView handles Ctrl+wheel in capture phase for its own grid density zoom).
  useEffect(() => {
    const blockBrowserZoom = (e: globalThis.WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
      }
    };
    window.addEventListener("wheel", blockBrowserZoom, { passive: false });
    return () => window.removeEventListener("wheel", blockBrowserZoom);
  }, []);

  // Mouse side buttons (back / forward)
  useEffect(() => {
    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 3) {
        e.preventDefault();
        useUiStore.getState().goBack();
      } else if (e.button === 4) {
        e.preventDefault();
        useUiStore.getState().goForward();
      }
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, []);

  const handleMainScroll = useCallback(() => {
    const top = mainScrollRef.current?.scrollTop ?? 0;
    const activeKey = activeScrollRouteRef.current;
    if (activeKey) {
      const pending = pendingScrollRestoreRef.current;
      // While a restore is still waiting for content to grow, don't overwrite the
      // remembered target with the temporarily clamped offset.
      if (
        !pending ||
        pending.key !== activeKey ||
        Math.abs(top - pending.target) <= 1
      ) {
        const map = scrollPositionsRef.current;
        if (map.has(activeKey)) map.delete(activeKey);
        map.set(activeKey, top);
        if (map.size > 80) {
          const oldest = map.keys().next().value;
          if (oldest !== undefined) map.delete(oldest);
        }
      }
    }
    const next = top > 20;
    const nextHero = top > 210;
    if (mainScrolledRef.current !== next) {
      mainScrolledRef.current = next;
      setMainScrolled(next);
    }
    if (heroScrolledRef.current !== nextHero) {
      heroScrolledRef.current = nextHero;
      setHeroScrolled(nextHero);
    }
    updateMainAtBottom(mainScrollRef.current);
  }, [updateMainAtBottom]);

  const handleScrollToTop = useCallback(() => {
    mainScrollRef.current?.scrollTo({
      top: 0,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, []);

  const handleScrollToBottom = useCallback(() => {
    const el = mainScrollRef.current;
    if (!el) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    el.scrollTo({
      top: max,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  }, []);

  // Forward wheel events from transparent top drag bar to the main scroll container
  const handleHeaderWheel = useCallback((e: WheelEvent<HTMLElement>) => {
    if (e.ctrlKey || e.metaKey) return;
    const el = mainScrollRef.current;
    if (!el || Math.abs(e.deltaY) < 0.5) return;
    el.scrollTop += e.deltaY;
  }, []);

  const titleLabel =
    route.kind === "discover"
      ? t("nav.discover")
      : route.kind === "daily"
        ? t("nav.daily")
        : route.kind === "fm"
          ? t("nav.fm")
          : route.kind === "albums"
            ? t("nav.albums")
            : route.kind === "artist"
              ? t("nav.artist")
              : route.kind === "album" || route.kind === "local-album"
                ? t("nav.album")
                : route.kind === "local"
                  ? t("nav.local")
                  : route.kind === "search"
                    ? t("nav.searchTitle", { keyword: route.keyword })
                    : t("nav.playlist");

  // Only pause ambient loops when minimized / hidden to tray; being covered by
  // another app on the desktop must keep animations running.
  const pauseAmbientAnimations = !windowVisible;

  return (
    <div
      data-animations-paused={pauseAmbientAnimations ? "true" : undefined}
      data-lg-root="true"
      className={`relative h-screen w-screen overflow-hidden bg-[var(--bg-window)] isolate ${
        windowMaximized || windowFullscreen ? "rounded-none" : "rounded-[28px] am-window-corner"
      }`}
      style={
        windowMaximized || windowFullscreen
          ? undefined
          : {
              backgroundClip: "padding-box",
            }
      }
    >
      {/* Audio engine host (native Rust WASAPI + SMTC in Tauri, fallback `<audio>` in browser preview) */}
      <AudioEngineHost />

      {/* Main app shell: hidden from compositor once opaque LyricsOverlay fully covers it */}
      <div
        aria-hidden={lyricsCovering || undefined}
        data-animations-paused={lyricsCovering ? "true" : undefined}
        className="relative h-full w-full"
        style={
          lyricsCovering
            ? { visibility: "hidden", pointerEvents: "none" }
            : undefined
        }
      >
        {/* Shared full-window ambient for playlist / album / artist / daily / local pages */}
        <RouteAmbient />

        {/* Full-width header fade. It spans the whole window (sidebar and gutter included) so the
            dimmed band is continuous and no vertical seam shows at the workspace's left edge. */}
        <div
          aria-hidden="true"
          className="am-header-scrim pointer-events-none absolute inset-x-0 top-0 h-[124px] z-[15]"
          style={{ opacity: mainScrolled ? 1 : 0 }}
        />

        {/* Window-background column mask behind the floating sidebar; the pure card
            pad and in-card cover wash live inside <Sidebar /> so the aside's own
            width/height transition clips them without a separate exit animation. */}
        <SidebarAuraMask />

        {/* Bottom contrast veil continuation under the expanded sidebar. The workspace's own
            `.am-bottom-veil` starts at x = 264px, while this sibling mirrors the same gradient
            over the sidebar's 264px footprint (z-15 < sidebar z-30), so both halves meet at
            the same x without double-stacking in the left-bottom gap. */}
        <div
          aria-hidden="true"
          className={`am-bottom-veil pointer-events-none absolute left-0 bottom-0 h-[104px] z-[15] transition-[width,opacity] ${
            sidebarCollapsed ? "w-0" : "w-[264px]"
          }`}
          style={{
            opacity: dockCollapsed ? 0 : 1,
            transitionDuration: "var(--dur-slower)",
            transitionTimingFunction: "var(--ease-standard)",
          }}
        />

        {/* Transparent Sticky TitleBar with floating glass nav/window pills.
            Lifted to the app-shell z-30 plane so all three pills share the
            sidebar's layer instead of being trapped under the z-15 header scrim.
            Kept before <Sidebar /> in DOM order so the collapsed sidebar pill
            stays on top of the header's drag strip. */}
        <TitleBar
          title={titleLabel}
          scrolled={mainScrolled}
          heroScrolled={heroScrolled}
          maximized={windowMaximized}
          onHeaderWheel={handleHeaderWheel}
          onScrollToTop={handleScrollToTop}
          showScrollToBottom={route.kind === "playlist" && !mainAtBottom}
          onScrollToBottom={handleScrollToBottom}
        />

        {/* Floating Liquid Glass Sidebar (20px radius + 8px inset = 28px concentric with window) */}
        <Sidebar />

        {/* Full-window workspace; the main canvas keeps the sidebar inset so heroes can
            extend beneath the sidebar card while regular content stays in the right column. */}
        <div
          data-app-workspace="true"
          className="relative h-full w-full flex flex-col overflow-hidden z-10"
        >
          {/* Full-height scrollable canvas so content glides underneath top pills & bottom dock */}
          <main
            ref={mainScrollRef}
            data-app-scroll="true"
            onScroll={handleMainScroll}
            className={`h-full w-full overflow-y-auto overflow-x-hidden am-hide-native-scrollbar pt-[58px] scroll-pt-[64px] transition-[padding-left] ${
              sidebarCollapsed ? "pl-0" : "pl-[264px]"
            } ${
              dockCollapsed
                ? "pb-8 scroll-pb-8"
                : route.kind === "albums" ||
                    route.kind === "playlist" ||
                    route.kind === "search"
                  ? "pb-[88px] scroll-pb-[88px]"
                  : "pb-[126px] scroll-pb-[126px]"
            }`}
            style={{
              transitionDuration: "var(--dur-slower)",
              transitionTimingFunction: "var(--ease-standard)",
            }}
          >
            {routeContent}
          </main>

          <NativeAutoHideScrollbar
            key={routeKey}
            scrollRef={mainScrollRef}
            className={`right-0 top-[58px] ${
              dockCollapsed ? "bottom-3" : "bottom-[104px]"
            } z-30`}
          />

          {/* Soft bottom contrast veil behind the floating dock (zero backdrop-filter) */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute right-0 bottom-0 h-[104px] z-20 am-bottom-veil transition-[left,opacity] ${
              sidebarCollapsed ? "left-0" : "left-[264px]"
            }`}
            style={{
              opacity: dockCollapsed ? 0 : 1,
              transitionDuration: "var(--dur-slower)",
              transitionTimingFunction: "var(--ease-standard)",
            }}
          />

          {/* Bottom Floating Liquid Glass Player Dock (centered in right main area) */}
          <div
            className={`pointer-events-none absolute inset-y-0 right-0 z-30 transition-[left] ${
              sidebarCollapsed ? "left-0" : "left-[264px]"
            }`}
            style={{
              transitionDuration: "var(--dur-slower)",
              transitionTimingFunction: "var(--ease-standard)",
            }}
          >
            <PlayerBar covered={lyricsCovering} />
          </div>
        </div>

        {/* Queue Drawer sits under LyricsOverlay */}
        <QueueDrawer covered={lyricsCovering} />
      </div>

      {/* Overlays & Native Dialogs */}
      <LyricsOverlay />
      <LoginDialog />
      <AddToPlaylistDialog />
      <PlaylistCreateDialog />
      <PlaylistEditDialog />
      <ConfirmPrompt />
      <UpdatePrompt />
      <SettingsDialog />
      <TrackContextMenu />
      <PlaylistContextMenu />
      <AlbumContextMenu />
      <ManageNcmAlbumsDialog />
      <RenameAlbumDialog />
      <AlbumCoverPickerDialog />
      <Toast />

      {/* Top-most anti-aliased window edge stroke (never covered by RouteAmbient or LyricsOverlay) */}
      {!windowMaximized && !windowFullscreen && (
        <div
          aria-hidden="true"
          className="am-window-corner pointer-events-none absolute inset-0 z-[100] rounded-[inherit]"
          style={{
            boxShadow: "inset 0 0 0 1px var(--window-edge)",
          }}
        />
      )}
    </div>
  );
}
export default App;
