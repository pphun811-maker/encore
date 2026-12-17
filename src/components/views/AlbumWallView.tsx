import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  Disc3,
  FolderOpen,
  ListMusic,
  Loader2,
  Minus,
  MoreHorizontal,
  Pin,
  Plus,
  Search,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useAnimatedPresence } from "../../hooks/useAnimatedPresence";
import { useCollectedAlbumOrigins } from "../../hooks/useCollectedAlbumOrigins";
import { SOLID_CAPSULE_GLOSS } from "../../lib/solidCapsuleGloss";
import { useI18n } from "../../i18n";
import {
  buildWallAlbums,
  getDensityPreset,
  MAX_DENSITY_LEVEL,
} from "../../lib/albumWall";
import { resizeCover } from "../../lib/format";
import { GLASS_FADE_MS } from "../../lib/motion";
import { api, isTauriRuntime } from "../../lib/tauri";
import { useAlbumWallStore } from "../../store/useAlbumWallStore";
import { useAuthStore } from "../../store/useAuthStore";
import { useLocalStore } from "../../store/useLocalStore";
import { usePlayerStore } from "../../store/usePlayerStore";
import { useUiStore } from "../../store/useUiStore";
import type {
  AlbumWallSortBy,
  AlbumWallSourceFilter,
  Track,
  WallAlbumItem,
} from "../../types/music";
import { AmPlayIcon } from "../AppleMusicIcons";
import { LiquidGlass } from "../LiquidGlass";

const ROW_OVERSCAN = 3;

interface FlipSnapshot {
  rects: Map<string, DOMRect>;
  anchorKey: string | null;
  anchorOffsetInViewport: number;
  preserveScrollAnchor: boolean;
}

interface ActiveDragState {
  item: WallAlbumItem;
  fromIndex: number;
  targetIndex: number;
  width: number;
  grabOffsetX: number;
  grabOffsetY: number;
  initialX: number;
  initialY: number;
}

export function AlbumWallView() {
  const { t } = useI18n();

  const wall = useAlbumWallStore((s) => s.wall);
  const hydrated = useAlbumWallStore((s) => s.hydrated);
  const syncing = useAlbumWallStore((s) => s.syncing);
  const sourceFilter = useAlbumWallStore((s) => s.sourceFilter);
  const query = useAlbumWallStore((s) => s.query);
  const savedScrollTop = useAlbumWallStore((s) => s.savedScrollTop);
  const yearBackfillProgress = useAlbumWallStore((s) => s.yearBackfillProgress);
  const colorExtractProgress = useAlbumWallStore((s) => s.colorExtractProgress);
  const originAlbumList = useCollectedAlbumOrigins(!wall.onlyCollectedAlbums).albums;

  const bootstrapWall = useAlbumWallStore((s) => s.bootstrap);
  const syncNcm = useAlbumWallStore((s) => s.syncNcm);
  const setSourceFilter = useAlbumWallStore((s) => s.setSourceFilter);
  const setQuery = useAlbumWallStore((s) => s.setQuery);
  const setSavedScrollTop = useAlbumWallStore((s) => s.setSavedScrollTop);
  const openManageDialog = useAlbumWallStore((s) => s.openManageDialog);
  const setDensity = useAlbumWallStore((s) => s.setDensity);
  const stepDensity = useAlbumWallStore((s) => s.stepDensity);
  const setSort = useAlbumWallStore((s) => s.setSort);
  const reorderAlbums = useAlbumWallStore((s) => s.reorderAlbums);
  const startYearBackfill = useAlbumWallStore((s) => s.startYearBackfill);
  const stopYearBackfill = useAlbumWallStore((s) => s.stopYearBackfill);
  const startColorExtraction = useAlbumWallStore((s) => s.startColorExtraction);
  const stopColorExtraction = useAlbumWallStore((s) => s.stopColorExtraction);

  const user = useAuthStore((s) => s.user);
  const refreshPlaylists = useAuthStore((s) => s.refreshPlaylists);
  const localSnapshot = useLocalStore((s) => s.snapshot);
  const bootstrapLocal = useLocalStore((s) => s.bootstrap);
  const proxyPort = usePlayerStore((s) => s.proxyPort);
  const playTrackList = usePlayerStore((s) => s.playTrackList);

  const setRoute = useUiStore((s) => s.setRoute);
  const openAlbumMenu = useUiStore((s) => s.openAlbumMenu);
  const setPageHeader = useUiStore((s) => s.setPageHeader);
  const showToast = useUiStore((s) => s.showToast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const [quickPlayingKey, setQuickPlayingKey] = useState<string | null>(null);
  const [hoveredCardKey, setHoveredCardKey] = useState<string | null>(null);
  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsPresence = useAnimatedPresence(optionsOpen, GLASS_FADE_MS);
  const [popoverPos, setPopoverPos] = useState<{ right: number; top: number }>({
    right: 28,
    top: 112,
  });

  const optionsBtnRef = useRef<HTMLButtonElement | null>(null);
  const optionsPopRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const flipSnapshotRef = useRef<FlipSnapshot | null>(null);
  const lastWheelZoomRef = useRef<number>(0);
  const densityBarRef = useRef<HTMLDivElement | null>(null);
  const dragOverlayRef = useRef<HTMLDivElement | null>(null);
  const dragOverlayCardRef = useRef<HTMLDivElement | null>(null);
  const dragSettleTimerRef = useRef<number | null>(null);
  const dragTargetRef = useRef<number>(-1);
  const suppressClickRef = useRef<boolean>(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const [gridWidth, setGridWidth] = useState(1040);
  const [scrollState, setScrollState] = useState<{
    scrollTop: number;
    viewportHeight: number;
    gridOffsetTop: number;
  }>({
    scrollTop: savedScrollTop,
    viewportHeight: 800,
    gridOffsetTop: 140,
  });

  // Bootstrap wall & local library on mount
  useEffect(() => {
    void bootstrapWall();
    void bootstrapLocal();
  }, [bootstrapWall, bootstrapLocal]);

  // Refresh playlist summaries (for all-albums origins) and NetEase album collection
  // state (for the collected-only mode and per-album saved badges).
  useEffect(() => {
    if (!hydrated || !user) return;
    if (!wall.onlyCollectedAlbums) {
      void refreshPlaylists().catch(() => {});
    }
    const elapsed = Date.now() - wall.ncmSyncedAt;
    if (wall.ncmSyncedUserId !== user.userId || elapsed > 60_000) {
      void syncNcm(user.userId, false);
    }
  }, [
    hydrated,
    user?.userId,
    refreshPlaylists,
    wall.onlyCollectedAlbums,
  ]);

  useEffect(() => {
    setPageHeader({ title: t("albumWall.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);

  const { items, counts } = useMemo(
    () =>
      buildWallAlbums(wall, localSnapshot, {
        sourceFilter,
        query,
        sortBy: wall.sortBy,
        sortDir: wall.sortDir,
        originAlbums: originAlbumList,
      }),
    [wall, localSnapshot, sourceFilter, query, originAlbumList],
  );

  // Lazy background year backfill only when sorting by release year
  const ncmIdsForYear = useMemo(
    () =>
      items
        .filter((it) => it.source === "ncm" && it.ncmId !== undefined)
        .map((it) => it.ncmId!),
    [items],
  );

  useEffect(() => {
    if (wall.sortBy === "year" && ncmIdsForYear.length > 0) {
      startYearBackfill(ncmIdsForYear);
    } else {
      stopYearBackfill();
    }
    return () => stopYearBackfill();
  }, [wall.sortBy, ncmIdsForYear.length, startYearBackfill, stopYearBackfill]);

  // Lazy background cover hue extraction only when sorting by color spectrum (Rainbow Wall)
  useEffect(() => {
    if (wall.sortBy === "color" && items.length > 0) {
      startColorExtraction(items, proxyPort);
    } else {
      stopColorExtraction();
    }
    return () => stopColorExtraction();
  }, [wall.sortBy, items.length, proxyPort, startColorExtraction, stopColorExtraction]);

  // Compute responsive grid geometry from container width + active density preset
  const preset = getDensityPreset(wall.density);
  const hideMeta = wall.coverOnly || preset.autoHideMeta;
  const colGap = hideMeta ? preset.coverOnlyGap : preset.colGap;
  const rowGap = hideMeta ? preset.coverOnlyGap : preset.rowGap;
  const effectiveWidth = Math.max(320, gridWidth);
  const cols = Math.max(
    2,
    Math.floor((effectiveWidth + colGap) / (preset.minWidth + colGap)),
  );
  const cardWidth = (effectiveWidth - colGap * (cols - 1)) / cols;
  const metaHeight = hideMeta ? 0 : preset.metaHeight;
  const rowHeight = cardWidth + metaHeight + rowGap;
  const totalRows = Math.ceil(items.length / cols);
  const totalHeight = Math.max(0, totalRows * rowHeight - (totalRows > 0 ? rowGap : 0));

  // Live preview-reordered items during drag-and-drop
  const displayItems = useMemo(() => {
    if (!dragState || dragState.fromIndex === dragState.targetIndex) {
      return items;
    }
    const next = [...items];
    const [moved] = next.splice(dragState.fromIndex, 1);
    if (!moved) return items;
    next.splice(dragState.targetIndex, 0, moved);
    return next;
  }, [items, dragState]);

  const layoutMetricsRef = useRef({
    cols,
    cardWidth,
    colGap,
    rowGap,
    rowHeight,
    totalRows,
    itemCount: items.length,
  });
  layoutMetricsRef.current = {
    cols,
    cardWidth,
    colGap,
    rowGap,
    rowHeight,
    totalRows,
    itemCount: items.length,
  };

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      if (dragSettleTimerRef.current !== null) {
        window.clearTimeout(dragSettleTimerRef.current);
        dragSettleTimerRef.current = null;
      }
    },
    [],
  );

  const prevFilterRef = useRef({ sourceFilter, query });
  useEffect(() => {
    const prev = prevFilterRef.current;
    if (prev.sourceFilter === sourceFilter && prev.query === query) return;
    prevFilterRef.current = { sourceFilter, query };
    const mainEl = rootRef.current?.closest("main") as HTMLElement | null;
    if (mainEl) mainEl.scrollTop = 0;
    setSavedScrollTop(0);
  }, [sourceFilter, query, setSavedScrollTop]);

  // Observe grid container width
  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const updateWidth = () => {
      const w = el.clientWidth;
      if (w > 0) setGridWidth((prev) => (Math.abs(prev - w) < 1 ? prev : w));
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hydrated, items.length > 0]);

  // Track parent `<main>` scroll for virtualization & scroll-position restoration
  useEffect(() => {
    const root = rootRef.current;
    const mainEl = root?.closest("main") as HTMLElement | null;
    if (!mainEl) return;

    let rafId: number | null = null;
    const measure = () => {
      rafId = null;
      const gridEl = gridRef.current;
      const gridOffsetTop = gridEl
        ? gridEl.getBoundingClientRect().top -
          mainEl.getBoundingClientRect().top +
          mainEl.scrollTop
        : 140;
      setScrollState({
        scrollTop: mainEl.scrollTop,
        viewportHeight: mainEl.clientHeight || 800,
        gridOffsetTop,
      });
      setSavedScrollTop(mainEl.scrollTop);
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(measure);
    };

    measure();
    mainEl.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      mainEl.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [setSavedScrollTop]);

  // Capture currently visible cards' bounding rects before density / coverOnly / drag transitions
  const captureFlipSnapshot = useCallback((preserveScrollAnchor = true) => {
    const gridEl = gridRef.current;
    const mainEl = rootRef.current?.closest("main") as HTMLElement | null;
    if (!gridEl || !mainEl) return;
    const mainRect = mainEl.getBoundingClientRect();
    const rects = new Map<string, DOMRect>();
    let anchorKey: string | null = null;
    let anchorOffsetInViewport = 0;

    const cards = gridEl.querySelectorAll<HTMLElement>("[data-wall-card-key]");
    for (const card of cards) {
      const key = card.dataset.wallCardKey;
      if (!key) continue;
      const rect = card.getBoundingClientRect();
      rects.set(key, rect);
      if (anchorKey === null && rect.bottom > mainRect.top + 60) {
        anchorKey = key;
        anchorOffsetInViewport = rect.top - mainRect.top;
      }
    }
    flipSnapshotRef.current = {
      rects,
      anchorKey,
      anchorOffsetInViewport,
      preserveScrollAnchor,
    };
  }, []);

  // Run smooth FLIP zoom / drag-reorder animation after layout transitions
  useLayoutEffect(() => {
    const snap = flipSnapshotRef.current;
    if (!snap) return;
    flipSnapshotRef.current = null;

    const gridEl = gridRef.current;
    const mainEl = rootRef.current?.closest("main") as HTMLElement | null;
    if (!gridEl || !mainEl) return;

    // Keep viewport anchored on the same album row across column-count changes
    if (snap.preserveScrollAnchor && snap.anchorKey) {
      const anchorIndex = displayItems.findIndex((it) => it.key === snap.anchorKey);
      if (anchorIndex >= 0) {
        const anchorRow = Math.floor(anchorIndex / cols);
        const gridOffsetTop =
          gridEl.getBoundingClientRect().top -
          mainEl.getBoundingClientRect().top +
          mainEl.scrollTop;
        const targetScrollTop = Math.max(
          0,
          gridOffsetTop + anchorRow * rowHeight - snap.anchorOffsetInViewport,
        );
        if (Math.abs(mainEl.scrollTop - targetScrollTop) > 2) {
          mainEl.scrollTop = targetScrollTop;
        }
      }
    }

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const draggedKey = dragState?.item.key ?? null;
    const mainRect = mainEl.getBoundingClientRect();
    const animated: HTMLElement[] = [];
    const cards = gridEl.querySelectorAll<HTMLElement>("[data-wall-card-key]");
    for (const card of cards) {
      const key = card.dataset.wallCardKey;
      if (!key || key === draggedKey) continue;
      const prevRect = snap.rects.get(key);
      const nextRect = card.getBoundingClientRect();
      if (nextRect.width <= 0 || nextRect.height <= 0) continue;
      if (nextRect.bottom < mainRect.top - 120 || nextRect.top > mainRect.bottom + 120) {
        continue;
      }

      if (prevRect) {
        const dx = prevRect.left - nextRect.left;
        const dy = prevRect.top - nextRect.top;
        const sx = prevRect.width / nextRect.width;
        const sy = prevRect.height / nextRect.height;
        if (
          Math.abs(dx) < 0.5 &&
          Math.abs(dy) < 0.5 &&
          Math.abs(sx - 1) < 0.005 &&
          Math.abs(sy - 1) < 0.005
        ) {
          continue;
        }
        card.style.transition = "none";
        card.style.transformOrigin = "0 0";
        card.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
        animated.push(card);
      } else if (snap.preserveScrollAnchor) {
        card.style.transition = "none";
        card.style.transformOrigin = "50% 50%";
        card.style.transform = "scale(0.92)";
        card.style.opacity = "0";
        animated.push(card);
      }
    }

    if (animated.length === 0) return;

    // Force single layout flush before animating into final positions
    void gridEl.offsetWidth;

    const durMs = snap.preserveScrollAnchor ? 300 : 210;
    const raf = window.requestAnimationFrame(() => {
      for (const card of animated) {
        card.style.transition =
          `transform ${durMs}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out`;
        card.style.transform = "none";
        card.style.opacity = "";
      }
    });

    const cleanupTimer = window.setTimeout(() => {
      for (const card of animated) {
        card.style.transition = "";
        card.style.transform = "";
        card.style.transformOrigin = "";
        card.style.opacity = "";
      }
    }, durMs + 30);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(cleanupTimer);
    };
  }, [wall.density, hideMeta, cols, rowHeight, dragState?.targetIndex]);

  // Ctrl + Mouse Wheel density zoom (non-passive so WebView2 browser zoom never triggers)
  useEffect(() => {
    const onWheel = (e: globalThis.WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      // Do not steal wheel if a modal dialog is open on top
      if (document.querySelector("dialog[open]")) return;
      e.preventDefault();
      e.stopPropagation();

      if (Math.abs(e.deltaY) < 4) return;
      const now = performance.now();
      if (now - lastWheelZoomRef.current < 55) return;

      // Wheel up (deltaY < 0) = larger covers (+1); wheel down = denser/smaller (-1)
      const delta = e.deltaY < 0 ? 1 : -1;
      const cur = useAlbumWallStore.getState().wall.density;
      const next = Math.max(0, Math.min(MAX_DENSITY_LEVEL, cur + delta));
      if (next === cur) return;

      lastWheelZoomRef.current = now;
      captureFlipSnapshot();
      stepDensity(delta);
    };

    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    return () =>
      window.removeEventListener("wheel", onWheel, { capture: true });
  }, [captureFlipSnapshot, stepDensity]);

  const handleSetDensityAnimated = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(MAX_DENSITY_LEVEL, Math.round(next)));
      if (clamped === useAlbumWallStore.getState().wall.density) return;
      captureFlipSnapshot();
      setDensity(clamped);
    },
    [captureFlipSnapshot, setDensity],
  );

  // Position and outside-click close for the Sort & Display glass popover
  useLayoutEffect(() => {
    if (!optionsOpen || !optionsBtnRef.current) return;
    const rect = optionsBtnRef.current.getBoundingClientRect();
    const right = Math.max(16, window.innerWidth - rect.right);
    const top = Math.min(window.innerHeight - 360, rect.bottom + 8);
    setPopoverPos({ right, top: Math.max(64, top) });
  }, [optionsOpen]);

  useEffect(() => {
    if (!optionsOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        (optionsBtnRef.current && optionsBtnRef.current.contains(target)) ||
        (optionsPopRef.current && optionsPopRef.current.contains(target))
      ) {
        return;
      }
      setOptionsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOptionsOpen(false);
      }
    };
    const onResize = () => setOptionsOpen(false);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [optionsOpen]);

  // Compute virtualized visible row window
  const relScrollTop = Math.max(0, scrollState.scrollTop - scrollState.gridOffsetTop);
  const startRow = Math.max(0, Math.floor(relScrollTop / rowHeight) - ROW_OVERSCAN);
  const endRow = Math.min(
    totalRows - 1,
    Math.ceil((relScrollTop + scrollState.viewportHeight) / rowHeight) + ROW_OVERSCAN,
  );

  const visibleSlice = useMemo(() => {
    if (totalRows === 0 || endRow < startRow) return [];
    const out: Array<{ item: WallAlbumItem; index: number; row: number; col: number }> = [];
    for (let r = startRow; r <= endRow; r += 1) {
      const base = r * cols;
      for (let c = 0; c < cols; c += 1) {
        const idx = base + c;
        if (idx >= displayItems.length) break;
        out.push({ item: displayItems[idx], index: idx, row: r, col: c });
      }
    }
    return out;
  }, [displayItems, totalRows, startRow, endRow, cols]);

  const handleOpenAlbum = useCallback(
    (item: WallAlbumItem) => {
      if (item.source === "local" && item.localKey) {
        setRoute({ kind: "local-album", key: item.localKey });
      } else if (item.ncmId !== undefined) {
        setRoute({ kind: "album", id: item.ncmId });
      }
    },
    [setRoute],
  );

  const handleQuickPlay = useCallback(
    async (item: WallAlbumItem) => {
      if (quickPlayingKey === item.key) return;
      setQuickPlayingKey(item.key);
      try {
        let tracks: Track[] = [];
        if (item.source === "local" && item.localKey) {
          const snap = useLocalStore.getState().snapshot;
          const al = snap?.albums?.find((a) => a.key === item.localKey);
          if (snap && al) {
            const byId = new Map(snap.tracks.map((tr) => [tr.id, tr]));
            tracks = al.trackIds
              .map((id) => byId.get(id))
              .filter((tr): tr is Track => Boolean(tr));
          }
        } else if (item.ncmId !== undefined && isTauriRuntime()) {
          const detail = await api.ncmAlbumDetail(item.ncmId);
          useAlbumWallStore.getState().recordAlbumMeta(item.ncmId, {
            publishTime: detail.publishTime > 0 ? detail.publishTime : -1,
            size: detail.tracks.length > 0 ? detail.tracks.length : null,
          });
          tracks = detail.tracks;
        }
        if (tracks.length > 0) {
          playTrackList(tracks, 0, false);
        } else {
          showToast(t("artist.albumNoPlayable"));
        }
      } catch {
        showToast(t("artist.albumLoadFailed"));
      } finally {
        setQuickPlayingKey((cur) => (cur === item.key ? null : cur));
      }
    },
    [playTrackList, quickPlayingKey, showToast, t],
  );

  const openMenuForItem = useCallback(
    (item: WallAlbumItem, x: number, y: number, hold = false) => {
      openAlbumMenu({
        x,
        y,
        key: item.key,
        source: item.source,
        ncmId: item.ncmId,
        localKey: item.localKey,
        name: item.name,
        originalName: item.originalName,
        artists: item.artists,
        picUrl: item.picUrl,
        size: item.trackCount,
        publishTime: item.publishTime,
        folderPath: item.folderPath ?? null,
        surface: "wall",
        hold,
      });
    },
    [openAlbumMenu],
  );

  const handleCardPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLElement>, item: WallAlbumItem, index: number) => {
      if (e.button === 2) {
        e.preventDefault();
        e.stopPropagation();
        openMenuForItem(item, e.clientX, e.clientY, true);
        return;
      }

      if (e.button !== 0 || items.length < 2) return;
      if (dragSettleTimerRef.current !== null) return;
      if ((e.target as HTMLElement | null)?.closest("button, [data-artist-link]")) {
        return;
      }

      const cardEl = e.currentTarget;
      const cardRect = cardEl.getBoundingClientRect();
      const startX = e.clientX;
      const startY = e.clientY;
      const grabOffsetX = startX - cardRect.left;
      const grabOffsetY = startY - cardRect.top;

      let activated = false;
      let curX = startX;
      let curY = startY;
      let autoScrollRaf: number | null = null;

      const updateTargetFromPointer = (px: number, py: number) => {
        const gridEl = gridRef.current;
        if (!gridEl) return;
        const gridRect = gridEl.getBoundingClientRect();
        const m = layoutMetricsRef.current;
        const relX = px - gridRect.left;
        const relY = py - gridRect.top;
        const stepX = m.cardWidth + m.colGap;
        const stepY = m.rowHeight;
        const col = Math.max(
          0,
          Math.min(m.cols - 1, Math.floor((relX + m.colGap * 0.5) / stepX)),
        );
        const row = Math.max(
          0,
          Math.min(m.totalRows - 1, Math.floor((relY + m.rowGap * 0.5) / stepY)),
        );
        const nextIdx = Math.max(0, Math.min(m.itemCount - 1, row * m.cols + col));
        if (nextIdx !== dragTargetRef.current) {
          dragTargetRef.current = nextIdx;
          captureFlipSnapshot(false);
          setDragState((prev) =>
            prev ? { ...prev, targetIndex: nextIdx } : prev,
          );
        }
      };

      const autoScrollTick = () => {
        autoScrollRaf = null;
        if (!activated) return;
        const mainEl = rootRef.current?.closest("main") as HTMLElement | null;
        if (mainEl) {
          const rect = mainEl.getBoundingClientRect();
          const topZone = 72;
          const bottomZone = 96;
          let delta = 0;
          if (curY < rect.top + topZone) {
            delta = -Math.ceil(((rect.top + topZone - curY) / topZone) * 14);
          } else if (curY > rect.bottom - bottomZone) {
            delta = Math.ceil(((curY - (rect.bottom - bottomZone)) / bottomZone) * 14);
          }
          if (delta !== 0) {
            const before = mainEl.scrollTop;
            mainEl.scrollTop = before + delta;
            if (mainEl.scrollTop !== before) {
              updateTargetFromPointer(curX, curY);
            }
          }
        }
        autoScrollRaf = window.requestAnimationFrame(autoScrollTick);
      };

      const cleanupListeners = () => {
        if (autoScrollRaf !== null) {
          window.cancelAnimationFrame(autoScrollRaf);
          autoScrollRaf = null;
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onKeyDown, true);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        dragCleanupRef.current = null;
      };

      const finish = (commit: boolean) => {
        cleanupListeners();
        if (!activated) return;
        activated = false;
        const finalTarget = dragTargetRef.current;
        dragTargetRef.current = -1;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 60);

        const completeDrop = () => {
          dragSettleTimerRef.current = null;
          setDragState(null);
          if (!commit || finalTarget < 0 || finalTarget === index) return;

          const storeState = useAlbumWallStore.getState();
          const allCurrentKeys = buildWallAlbums(
            storeState.wall,
            useLocalStore.getState().snapshot,
            {
              sourceFilter: "all",
              query: "",
              sortBy: storeState.wall.sortBy,
              sortDir: storeState.wall.sortDir,
              originAlbums: originAlbumList,
            },
          ).items.map((x) => x.key);

          reorderAlbums({
            visibleKeys: items.map((x) => x.key),
            fromIndex: index,
            toIndex: finalTarget,
            allCurrentKeys,
          });
        };

        // 吸附动画与歌单行拖动落位一致：180ms 内浮层滑入目标格并收回 1.04 放大，
        // 阴影同时收敛到静止卡片的大小，落位完成后才真正提交排序并移除浮层。
        const overlay = dragOverlayRef.current;
        const gridEl = gridRef.current;
        if (!overlay || !gridEl) {
          completeDrop();
          return;
        }
        const metrics = layoutMetricsRef.current;
        const landingIndex = commit && finalTarget >= 0 ? finalTarget : index;
        const landingCol = landingIndex % metrics.cols;
        const landingRow = Math.floor(landingIndex / metrics.cols);
        const gridRect = gridEl.getBoundingClientRect();
        const landingX = gridRect.left + landingCol * (metrics.cardWidth + metrics.colGap);
        const landingY = gridRect.top + landingRow * metrics.rowHeight;

        overlay.style.transition = "transform 180ms var(--ease-standard)";
        overlay.style.transform = `translate3d(${landingX}px, ${landingY}px, 0) scale(1)`;
        const cardLayer = dragOverlayCardRef.current;
        if (cardLayer) {
          cardLayer.style.transition = "box-shadow 180ms var(--ease-standard)";
          cardLayer.style.boxShadow =
            "0 0 0 0 rgba(0, 0, 0, 0), 0 0 0 0 rgba(0, 0, 0, 0), 0 0 0 0 rgba(255, 255, 255, 0)";
        }
        dragSettleTimerRef.current = window.setTimeout(completeDrop, 190);
      };

      const onMove = (ev: PointerEvent) => {
        curX = ev.clientX;
        curY = ev.clientY;
        if (!activated) {
          if (Math.hypot(curX - startX, curY - startY) < 6) return;
          activated = true;
          dragTargetRef.current = index;
          suppressClickRef.current = true;
          document.body.style.cursor = "grabbing";
          document.body.style.userSelect = "none";
          setDragState({
            item,
            fromIndex: index,
            targetIndex: index,
            width: cardRect.width,
            grabOffsetX,
            grabOffsetY,
            initialX: curX - grabOffsetX,
            initialY: curY - grabOffsetY,
          });
          autoScrollRaf = window.requestAnimationFrame(autoScrollTick);
        }

        if (dragOverlayRef.current) {
          dragOverlayRef.current.style.transform = `translate3d(${curX - grabOffsetX}px, ${curY - grabOffsetY}px, 0) scale(1.04)`;
        }
        updateTargetFromPointer(curX, curY);
      };

      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          finish(false);
        }
      };

      dragCleanupRef.current?.();
      dragCleanupRef.current = cleanupListeners;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKeyDown, true);
    },
    [captureFlipSnapshot, items, openMenuForItem, reorderAlbums],
  );

  const sortOptions: Array<{ id: AlbumWallSortBy; label: string; fullWidth?: boolean }> = [
    { id: "custom", label: t("albumWall.sortCustom"), fullWidth: true },
    { id: "added", label: t("albumWall.sortAdded") },
    { id: "title", label: t("albumWall.sortName") },
    { id: "artist", label: t("albumWall.sortArtist") },
    { id: "year", label: t("albumWall.sortYear") },
    { id: "color", label: t("albumWall.sortColor") },
    { id: "tracks", label: t("albumWall.sortTracks") },
  ];

  const sourceOptions: Array<{ id: AlbumWallSourceFilter; label: string; count: number }> = [
    { id: "all", label: t("albumWall.sourceAll"), count: counts.all },
    { id: "ncm", label: t("albumWall.sourceNcm"), count: counts.ncm },
    { id: "local", label: t("albumWall.sourceLocal"), count: counts.local },
  ];

  const activeSortLabel =
    sortOptions.find((o) => o.id === wall.sortBy)?.label ??
    t("albumWall.sortAdded");
  const hasFilterAccent = wall.coverOnly;

  const statusText = syncing
    ? t("albumWall.syncing")
    : yearBackfillProgress
      ? t("albumWall.backfillingYears", {
          done: yearBackfillProgress.done,
          total: yearBackfillProgress.total,
        })
      : colorExtractProgress
        ? t("albumWall.extractingColors", {
            done: colorExtractProgress.done,
            total: colorExtractProgress.total,
          })
        : null;

  const hasAnyAlbums = counts.all > 0 || counts.ncm > 0 || counts.local > 0;

  return (
    <div ref={rootRef} className="px-8 pt-3 pb-0 min-h-full">
      {/* Header & Controls Row */}
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 mb-6">
        <div className="flex items-baseline gap-3 min-w-0">
          <h1 className="text-[32px] font-bold tracking-[-0.03em] leading-tight">
            {t("albumWall.title")}
          </h1>
          <span
            className="text-[13px] font-medium tabular-nums shrink-0"
            style={{ color: "var(--text-tertiary)" }}
          >
            {t("albumWall.albumsCount", { count: items.length })}
          </span>
          {statusText && (
            <span
              className="inline-flex items-center gap-1.5 text-[12px] tabular-nums shrink-0"
              style={{ color: "var(--text-secondary)" }}
            >
              <Loader2 className="w-3 h-3 animate-spin" />
              <span>{statusText}</span>
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Source segmented control (All / NetEase / Local) */}
          <div
            role="tablist"
            aria-label={t("albumWall.title")}
            className="inline-flex items-center p-[3px] rounded-full"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {sourceOptions.map((opt) => {
              const active = sourceFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSourceFilter(opt.id)}
                  className="am-pressable px-3 h-[28px] rounded-full text-[12.5px] font-medium transition-colors duration-150 cursor-pointer flex items-center gap-1.5"
                  style={{
                    backgroundColor: active
                      ? "var(--bg-segment-active)"
                      : "transparent",
                    color: active
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                    fontWeight: active ? 600 : 500,
                  }}
                >
                  <span>{opt.label}</span>
                  {opt.count > 0 && (
                    <span
                      className="text-[11px] tabular-nums"
                      style={{
                        color: active
                          ? "var(--text-secondary)"
                          : "var(--text-tertiary)",
                      }}
                    >
                      {opt.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Live in-wall filter input */}
          <div
            className="relative flex items-center h-[34px] w-[196px] rounded-full px-3"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <Search
              className="w-3.5 h-3.5 shrink-0 mr-2"
              style={{ color: "var(--text-tertiary)" }}
            />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("albumWall.filterPlaceholder")}
              className="flex-1 min-w-0 bg-transparent text-[12.5px] outline-none placeholder:text-[var(--text-tertiary)]"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label={t("nav.clearSearch")}
                className="w-4 h-4 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          {/* Sort, Display & Density popover trigger */}
          <button
            ref={optionsBtnRef}
            type="button"
            aria-label={t("albumWall.sortAria")}
            aria-expanded={optionsOpen}
            onClick={() => setOptionsOpen((v) => !v)}
            className="am-pressable inline-flex items-center gap-1.5 h-[34px] px-3.5 rounded-full text-[12.5px] font-medium cursor-pointer transition-colors duration-150 hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: hasFilterAccent
                ? "var(--accent-soft)"
                : "var(--bg-input)",
              border: hasFilterAccent
                ? "1px solid var(--accent)"
                : "1px solid var(--border-subtle)",
              color: hasFilterAccent
                ? "var(--accent)"
                : "var(--text-primary)",
            }}
          >
            <ArrowUpDown className="w-3.5 h-3.5 shrink-0" />
            <span>{activeSortLabel}</span>
          </button>

          {/* Manage / Pick albums dialog trigger (icon only) */}
          <button
            type="button"
            onClick={() =>
              openManageDialog(sourceFilter === "local" ? "local" : "ncm")
            }
            title={t("albumWall.manageTitle")}
            aria-label={t("albumWall.manageTitle")}
            className="am-pressable inline-flex items-center justify-center w-[34px] h-[34px] rounded-full cursor-pointer transition-colors duration-150 hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {syncing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <SlidersHorizontal className="w-3.5 h-3.5" />
            )}
          </button>
        </div>
      </div>

      {/* Empty States */}
      {!hydrated ? (
        <div
          className="grid animate-pulse"
          style={{
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            columnGap: `${colGap}px`,
            rowGap: `${rowGap}px`,
          }}
        >
          {Array.from({ length: cols * 3 }).map((_, idx) => (
            <div key={idx}>
              <div
                className="aspect-square bg-[var(--bg-card)]"
                style={{ borderRadius: `${preset.radius}px` }}
              />
              {!hideMeta && (
                <div style={{ marginTop: `${preset.metaTopGap}px` }} className="space-y-1.5">
                  <div className="h-3.5 w-3/4 rounded bg-[var(--bg-card)]" />
                  <div className="h-3 w-1/2 rounded bg-[var(--bg-card)]" />
                </div>
              )}
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="py-24 max-w-[460px] mx-auto text-center space-y-3">
          <div
            className="w-14 h-14 mx-auto rounded-[18px] flex items-center justify-center"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-tertiary)",
            }}
          >
            <Disc3 className="w-7 h-7" />
          </div>
          {sourceFilter === "ncm" && counts.ncm === 0 && !query ? (
            <>
              <h2 className="text-[17px] font-semibold">
                {t("albumWall.emptyNcmTitle")}
              </h2>
              <p
                className="text-[13.5px] leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("albumWall.emptyNcmDesc")}
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => openManageDialog("ncm")}
                  className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-white disabled:opacity-40 cursor-pointer"
                  style={{
                    background:
                      "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
                    boxShadow:
                      "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px rgba(250,35,59,0.5)",
                  }}
                >
                  <ListMusic className="w-4 h-4" />
                  <span>{t("albumWall.pickNcmButton")}</span>
                </button>
              </div>
            </>
          ) : sourceFilter === "local" && counts.local === 0 && !query ? (
            <>
              <h2 className="text-[17px] font-semibold">
                {t("albumWall.emptyLocalTitle")}
              </h2>
              <p
                className="text-[13.5px] leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("albumWall.emptyLocalDesc")}
              </p>
              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => openManageDialog("local")}
                  className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                  style={{
                    ...SOLID_CAPSULE_GLOSS,
                    color: "var(--accent)",
                  }}
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>{t("albumWall.pickLocalButton")}</span>
                </button>
              </div>
            </>
          ) : !hasAnyAlbums ? (
            <>
              <h2 className="text-[17px] font-semibold">
                {t("albumWall.emptyTitle")}
              </h2>
              <p
                className="text-[13.5px] leading-relaxed"
                style={{ color: "var(--text-secondary)" }}
              >
                {t("albumWall.emptyDesc")}
              </p>
              <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => openManageDialog("ncm")}
                  className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-white disabled:opacity-40 cursor-pointer"
                  style={{
                    background:
                      "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
                    boxShadow:
                      "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px rgba(250,35,59,0.5)",
                  }}
                >
                  <ListMusic className="w-4 h-4" />
                  <span>{t("albumWall.pickNcmButton")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => openManageDialog("local")}
                  className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                  style={{
                    ...SOLID_CAPSULE_GLOSS,
                    color: "var(--accent)",
                  }}
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>{t("albumWall.pickLocalButton")}</span>
                </button>
              </div>
            </>
          ) : (
            <>
              <h2 className="text-[17px] font-semibold">
                {t("albumWall.emptyFiltered")}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setSourceFilter("all");
                }}
                className="am-pressable px-4 py-2 rounded-full text-[13px] font-medium cursor-pointer"
                style={{
                  backgroundColor: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {t("albumWall.resetFilters")}
              </button>
            </>
          )}
        </div>
      ) : (
        /* Row-Virtualized Full-Width Album Wall Grid */
        <div
          ref={gridRef}
          className="relative w-full"
          style={{ height: `${totalHeight}px` }}
        >
          {visibleSlice.map(({ item, index, row, col }) => {
            const left = col * (cardWidth + colGap);
            const top = row * rowHeight;
            const coverSrc = resizeCover(item.picUrl, preset.thumbSize);
            const isDraggedSlot = dragState?.item.key === item.key;
            const isMini = preset.controlMode === "mini";
            const isCompact = preset.controlMode === "compact";
            const btnSize = isMini
              ? preset.level === 0
                ? "w-6 h-6"
                : "w-7 h-7"
              : isCompact
                ? "w-7 h-7"
                : "w-9 h-9";
            const iconSize = isMini
              ? preset.level === 0
                ? "w-2.5 h-2.5"
                : "w-3 h-3"
              : isCompact
                ? "w-3.5 h-3.5"
                : "w-4 h-4";
            const padSize = isCompact ? "p-1.5" : "p-2.5";
            const primaryArtist = item.artists[0];
            const clickableArtist =
              item.source === "ncm" && primaryArtist && primaryArtist.id > 0;

            return (
              <div
                key={item.key}
                data-wall-card-key={item.key}
                role="button"
                tabIndex={0}
                title={hideMeta ? `${item.name} — ${item.artistText}` : undefined}
                onClick={() => {
                  if (suppressClickRef.current) return;
                  handleOpenAlbum(item);
                }}
                onPointerDown={(e) => handleCardPointerDown(e, item, index)}
                onPointerEnter={() => setHoveredCardKey(item.key)}
                onPointerLeave={() =>
                  setHoveredCardKey((cur) => (cur === item.key ? null : cur))
                }
                onFocus={() => setHoveredCardKey(item.key)}
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                    setHoveredCardKey((cur) =>
                      cur === item.key ? null : cur,
                    );
                  }
                }}
                onContextMenu={(e) => e.preventDefault()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleOpenAlbum(item);
                  }
                }}
                className={`group absolute text-left select-none outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                  dragState ? "cursor-grabbing" : "cursor-pointer"
                }`}
                style={{
                  left: `${left}px`,
                  top: `${top}px`,
                  width: `${cardWidth}px`,
                  borderRadius: `${preset.radius}px`,
                }}
              >
                {/* 1:1 Album Artwork (or soft recessed drop-target placeholder while dragging) */}
                {isDraggedSlot ? (
                  <div
                    className="relative aspect-square overflow-hidden"
                    style={{
                      borderRadius: `${preset.radius}px`,
                      backgroundColor: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                      boxShadow: "inset 0 0 18px rgba(255, 255, 255, 0.06)",
                    }}
                  >
                    {coverSrc && (
                      <img
                        src={coverSrc}
                        alt=""
                        aria-hidden="true"
                        draggable={false}
                        className="block w-full h-full object-cover opacity-18"
                      />
                    )}
                  </div>
                ) : (
                <div
                  className="am-cover-hairline relative aspect-square overflow-hidden bg-[var(--bg-card)] shadow-[0_8px_22px_-10px_rgba(0,0,0,0.32)]"
                  style={{ borderRadius: `${preset.radius}px` }}
                >
                  {coverSrc ? (
                    <img
                      src={coverSrc}
                      alt={item.name}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      className="block w-full h-full object-cover"
                    />
                  ) : (
                    <div
                      className="w-full h-full flex items-center justify-center"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      <Disc3 className="w-1/3 h-1/3" />
                    </div>
                  )}

                  {/* Subtle pin indicator when pinned */}
                  {item.pinned && (
                    <span
                      aria-hidden="true"
                      className={`absolute rounded-full flex items-center justify-center text-white bg-black/55 border border-white/15 pointer-events-none ${
                        isMini ? "top-1 right-1 w-4 h-4" : "top-2 right-2 w-5 h-5"
                      }`}
                    >
                      <Pin className={isMini ? "w-2 h-2" : "w-2.5 h-2.5"} />
                    </span>
                  )}

                  {/* Apple Music desktop hover overlay (hidden while dragging) */}
                  {!dragState && (
                  <div
                    className={`absolute inset-0 bg-black/0 group-hover:bg-black/22 transition-colors duration-200 flex ${
                      isMini
                        ? "items-center justify-center"
                        : `items-end justify-between ${padSize}`
                    }`}
                  >
                    {hoveredCardKey === item.key && (
                      <>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleQuickPlay(item);
                          }}
                          onPointerDown={(e) => e.stopPropagation()}
                          aria-label={t("artist.playAlbumAria", {
                            name: item.name,
                          })}
                          title={t("artist.playAlbumTitle")}
                          className={`am-pressable group/ctrl ${btnSize} relative rounded-full flex items-center justify-center text-white cursor-pointer z-10`}
                        >
                          <LiquidGlass
                            variant="dock"
                            radius={999}
                            reducedTransparency={reducedTransparency}
                            gaussianGlass={gaussianGlass}
                            className="pointer-events-none"
                            style={{ position: "absolute", inset: 0 }}
                          >
                            <span className="flex h-full w-full items-center justify-center">
                              {quickPlayingKey === item.key ? (
                                <Loader2
                                  className={`${iconSize} animate-spin`}
                                />
                              ) : (
                                <AmPlayIcon
                                  className={`${iconSize} ml-0.5`}
                                />
                              )}
                            </span>
                          </LiquidGlass>
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-20 rounded-full bg-white/0 transition-colors duration-150 group-hover/ctrl:bg-white/15"
                          />
                        </button>

                        {!isMini && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const rect =
                                e.currentTarget.getBoundingClientRect();
                              openMenuForItem(
                                item,
                                rect.right,
                                rect.bottom + 4,
                                false,
                              );
                            }}
                            onPointerDown={(e) => e.stopPropagation()}
                            aria-label={t("common.moreActions")}
                            title={t("common.moreActions")}
                            className={`am-pressable group/ctrl ${btnSize} relative rounded-full flex items-center justify-center text-white cursor-pointer z-10`}
                          >
                            <LiquidGlass
                              variant="dock"
                              radius={999}
                              reducedTransparency={reducedTransparency}
                              gaussianGlass={gaussianGlass}
                              className="pointer-events-none"
                              style={{ position: "absolute", inset: 0 }}
                            >
                              <span className="flex h-full w-full items-center justify-center">
                                <MoreHorizontal className={iconSize} />
                              </span>
                            </LiquidGlass>
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 z-20 rounded-full bg-white/0 transition-colors duration-150 group-hover/ctrl:bg-white/15"
                            />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                  )}
                </div>
                )}

                {/* Sub-linearly scaled 2-line metadata (auto-hidden on dense mosaic levels or cover-only mode) */}
                {!hideMeta && (
                  <div
                    className={`px-0.5 ${isDraggedSlot ? "opacity-25" : ""}`}
                    style={{ marginTop: `${preset.metaTopGap}px` }}
                  >
                    <div
                      className="font-medium truncate group-hover:text-[var(--accent)] transition-colors duration-150"
                      style={{
                        fontSize: `${preset.titleSize}px`,
                        lineHeight: `${preset.titleLineHeight}px`,
                      }}
                    >
                      {item.name}
                    </div>
                    <div
                      className="truncate"
                      style={{
                        fontSize: `${preset.artistSize}px`,
                        lineHeight: `${preset.artistLineHeight}px`,
                        marginTop: `${preset.artistTopGap}px`,
                        color: "var(--text-secondary)",
                      }}
                    >
                      {clickableArtist ? (
                        <span
                          data-artist-link="true"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setRoute({ kind: "artist", id: primaryArtist.id });
                          }}
                          className="hover:text-[var(--accent)] transition-colors duration-150"
                        >
                          {item.artistText}
                        </span>
                      ) : (
                        item.artistText
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Sort, Filter & Density Liquid Glass Popover (matches DynamicBgPopover pattern) */}
      {optionsPresence.mounted &&
        createPortal(
          <div
            ref={optionsPopRef}
            className="fixed z-[90] w-[296px]"
            style={{
              right: `${popoverPos.right}px`,
              top: `${popoverPos.top}px`,
              pointerEvents: optionsPresence.visible ? "auto" : "none",
            }}
          >
            <div
              className={`am-glass-fade ${
                optionsPresence.visible ? "is-shown" : ""
              }`}
            >
              <LiquidGlass
                variant="drawer"
                radius={20}
                reducedTransparency={reducedTransparency}
                gaussianGlass={gaussianGlass}
                className="w-full"
              >
              <div className="p-4 space-y-4">
                {/* Sort By */}
                <div>
                  <div className="flex items-start justify-between mb-2">
                    <span
                      className="text-[11.5px] font-semibold tracking-[-0.01em]"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      {t("albumWall.sortTitle")}
                    </span>
                    <div
                      className="inline-flex items-center p-[2px] rounded-full"
                      style={{
                        backgroundColor: "var(--bg-input)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setSort(wall.sortBy, "asc")}
                        aria-label={t("albumWall.sortAsc")}
                        className="am-pressable inline-flex items-center justify-center px-2 h-[22px] rounded-full text-[11px] font-medium cursor-pointer"
                        style={{
                          backgroundColor:
                            wall.sortDir === "asc"
                              ? "var(--bg-segment-active)"
                              : "transparent",
                          color:
                            wall.sortDir === "asc"
                              ? "var(--text-primary)"
                              : "var(--text-secondary)",
                        }}
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSort(wall.sortBy, "desc")}
                        aria-label={t("albumWall.sortDesc")}
                        className="am-pressable inline-flex items-center justify-center px-2 h-[22px] rounded-full text-[11px] font-medium cursor-pointer"
                        style={{
                          backgroundColor:
                            wall.sortDir === "desc"
                              ? "var(--bg-segment-active)"
                              : "transparent",
                          color:
                            wall.sortDir === "desc"
                              ? "var(--text-primary)"
                              : "var(--text-secondary)",
                        }}
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {sortOptions.map((opt) => {
                      const active = wall.sortBy === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setSort(opt.id)}
                          className={`am-pressable flex items-center justify-between px-2.5 h-[30px] rounded-[10px] text-[12.5px] font-medium cursor-pointer transition-colors duration-150 ${
                            opt.fullWidth ? "col-span-2" : ""
                          }`}
                          style={{
                            backgroundColor: active
                              ? "var(--bg-segment-active)"
                              : "var(--bg-input)",
                            border: "1px solid var(--border-subtle)",
                            color: active
                              ? "var(--text-primary)"
                              : "var(--text-secondary)",
                          }}
                        >
                          <span className="truncate">{opt.label}</span>
                          {active && (
                            <Check
                              className="w-3.5 h-3.5 shrink-0"
                              style={{ color: "var(--accent)" }}
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* 12-Level Grid Density Control (pure capsule bar without thumb dot) */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span
                      className="text-[11.5px] font-semibold tracking-[-0.01em]"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      {t("albumWall.densityLabel")}
                    </span>
                    <span
                      className="text-[11px]"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      {t("albumWall.densityHint")}
                    </span>
                  </div>
                  <div
                    className="flex items-center gap-2 px-2.5 py-2 rounded-[12px]"
                    style={{
                      backgroundColor: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <button
                      type="button"
                      disabled={wall.density <= 0}
                      onClick={() => handleSetDensityAnimated(wall.density - 1)}
                      aria-label={t("albumWall.densityDecrease")}
                      className="am-pressable w-6 h-6 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer shrink-0"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <div
                      ref={densityBarRef}
                      role="slider"
                      tabIndex={0}
                      aria-label={t("albumWall.densityLabel")}
                      aria-valuemin={1}
                      aria-valuemax={MAX_DENSITY_LEVEL + 1}
                      aria-valuenow={wall.density + 1}
                      onPointerDown={(e) => {
                        const el = densityBarRef.current;
                        if (!el) return;
                        el.setPointerCapture(e.pointerId);
                        const updateFromClientX = (clientX: number) => {
                          const rect = el.getBoundingClientRect();
                          if (rect.width <= 0) return;
                          const ratio = Math.max(
                            0,
                            Math.min(1, (clientX - rect.left) / rect.width),
                          );
                          const lvl = Math.round(ratio * MAX_DENSITY_LEVEL);
                          handleSetDensityAnimated(lvl);
                        };
                        updateFromClientX(e.clientX);
                        const onMove = (ev: PointerEvent) => updateFromClientX(ev.clientX);
                        const onUp = () => {
                          window.removeEventListener("pointermove", onMove);
                          window.removeEventListener("pointerup", onUp);
                          window.removeEventListener("pointercancel", onUp);
                        };
                        window.addEventListener("pointermove", onMove);
                        window.addEventListener("pointerup", onUp);
                        window.addEventListener("pointercancel", onUp);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                          e.preventDefault();
                          handleSetDensityAnimated(Math.max(0, wall.density - 1));
                        } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                          e.preventDefault();
                          handleSetDensityAnimated(
                            Math.min(MAX_DENSITY_LEVEL, wall.density + 1),
                          );
                        }
                      }}
                      className="flex-1 h-6 flex items-center cursor-pointer select-none outline-none"
                    >
                      <div
                        className="relative w-full h-[6px] rounded-full overflow-hidden"
                        style={{ backgroundColor: "var(--lg-inset-bg-hover)" }}
                      >
                        <div
                          className="h-full rounded-full transition-[width] duration-150"
                          style={{
                            width: `${((wall.density + 1) / (MAX_DENSITY_LEVEL + 1)) * 100}%`,
                            backgroundColor: "var(--accent)",
                          }}
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={wall.density >= MAX_DENSITY_LEVEL}
                      onClick={() => handleSetDensityAnimated(wall.density + 1)}
                      aria-label={t("albumWall.densityIncrease")}
                      className="am-pressable w-6 h-6 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer shrink-0"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {preset.autoHideMeta && !wall.coverOnly && (
                    <div
                      className="text-[11px] px-0.5"
                      style={{ color: "var(--text-tertiary)" }}
                    >
                      {t("albumWall.autoHiddenHint")}
                    </div>
                  )}
                </div>
              </div>
            </LiquidGlass>
            </div>
          </div>,
          document.body,
        )}

      {/* Floating elevated card while dragging to reorder */}
      {dragState &&
        createPortal(
          <div
            ref={dragOverlayRef}
            className="fixed left-0 top-0 z-[95] pointer-events-none select-none"
            style={{
              width: `${dragState.width}px`,
              transform: `translate3d(${dragState.initialX}px, ${dragState.initialY}px, 0) scale(1.04)`,
              transformOrigin: "center center",
            }}
          >
            <div className="relative aspect-square">
              {/* Soft cover-tinted luminous halo around the lifted album edge */}
              {dragState.item.picUrl && (
                <img
                  src={resizeCover(dragState.item.picUrl, 64)}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="absolute inset-0 w-full h-full object-cover scale-[1.06] blur-[16px] opacity-55 pointer-events-none"
                  style={{ borderRadius: `${preset.radius}px` }}
                />
              )}
              <div
                ref={dragOverlayCardRef}
                className="am-cover-hairline relative z-10 w-full h-full overflow-hidden bg-[var(--bg-card)]"
                style={{
                  borderRadius: `${preset.radius}px`,
                  boxShadow:
                    "0 22px 46px -12px rgba(0, 0, 0, 0.46), 0 0 22px rgba(255, 255, 255, 0.22), 0 0 0 1px rgba(255, 255, 255, 0.28)",
                }}
              >
                {dragState.item.picUrl ? (
                  <img
                    src={resizeCover(dragState.item.picUrl, preset.thumbSize)}
                    alt=""
                    draggable={false}
                    className="block w-full h-full object-cover"
                  />
                ) : (
                  <div
                    className="w-full h-full flex items-center justify-center"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    <Disc3 className="w-1/3 h-1/3" />
                  </div>
                )}
              </div>
            </div>
            {!hideMeta && (
              <div
                className="px-0.5"
                style={{ marginTop: `${preset.metaTopGap}px` }}
              >
                <div
                  className="font-medium truncate"
                  style={{
                    fontSize: `${preset.titleSize}px`,
                    lineHeight: `${preset.titleLineHeight}px`,
                  }}
                >
                  {dragState.item.name}
                </div>
                <div
                  className="truncate"
                  style={{
                    fontSize: `${preset.artistSize}px`,
                    lineHeight: `${preset.artistLineHeight}px`,
                    marginTop: `${preset.artistTopGap}px`,
                    color: "var(--text-secondary)",
                  }}
                >
                  {dragState.item.artistText}
                </div>
              </div>
            )}
          </div>,
          document.body,
        )}
    </div>
  );
}
