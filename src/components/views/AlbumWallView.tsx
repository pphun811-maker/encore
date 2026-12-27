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
import { AlbumWallCard } from "../AlbumWallCard";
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

  const wallOnlyCollected = useAlbumWallStore((s) => s.wall.onlyCollectedAlbums);
  const wallShowLocal = useAlbumWallStore((s) => s.wall.showLocalAlbums);
  const wallSortBy = useAlbumWallStore((s) => s.wall.sortBy);
  const wallSortDir = useAlbumWallStore((s) => s.wall.sortDir);
  const wallDensity = useAlbumWallStore((s) => s.wall.density);
  const wallCoverOnly = useAlbumWallStore((s) => s.wall.coverOnly);
  const wallHiddenKeys = useAlbumWallStore((s) => s.wall.hiddenKeys);
  const wallPickedLocalKeys = useAlbumWallStore((s) => s.wall.pickedLocalKeys);
  const wallCustomTitles = useAlbumWallStore((s) => s.wall.customTitles);
  const wallPinnedKeys = useAlbumWallStore((s) => s.wall.pinnedKeys);
  const wallCustomOrder = useAlbumWallStore((s) => s.wall.customOrder);
  const wallNcmSyncedAlbums = useAlbumWallStore((s) => s.wall.ncmSyncedAlbums);
  const wallManualAlbums = useAlbumWallStore((s) => s.wall.manualAlbums);
  const wallNcmSyncedAt = useAlbumWallStore((s) => s.wall.ncmSyncedAt);
  const wallNcmSyncedUserId = useAlbumWallStore((s) => s.wall.ncmSyncedUserId);
  const activeColorCache = useAlbumWallStore((s) =>
    s.wall.sortBy === "color" ? s.wall.colorCache : null,
  );
  const activeMetaCache = useAlbumWallStore((s) =>
    s.wall.sortBy === "year" || s.wall.sortBy === "tracks"
      ? s.wall.metaCache
      : null,
  );
  const hydrated = useAlbumWallStore((s) => s.hydrated);
  const syncing = useAlbumWallStore((s) => s.syncing);
  const sourceFilter = useAlbumWallStore((s) => s.sourceFilter);
  const query = useAlbumWallStore((s) => s.query);
  const yearBackfillProgress = useAlbumWallStore((s) => s.yearBackfillProgress);
  const colorExtractProgress = useAlbumWallStore((s) => s.colorExtractProgress);
  const {
    albums: originAlbumList,
    loading: originsLoading,
  } = useCollectedAlbumOrigins(
    hydrated && !wallOnlyCollected,
  );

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
  const sliceRef = useRef<HTMLDivElement | null>(null);
  const spinnerRef = useRef<HTMLDivElement | null>(null);
  const flipSnapshotRef = useRef<FlipSnapshot | null>(null);
  const lastWheelZoomRef = useRef<number>(0);
  const densityBarRef = useRef<HTMLDivElement | null>(null);
  const dragOverlayRef = useRef<HTMLDivElement | null>(null);
  const dragOverlayCardRef = useRef<HTMLDivElement | null>(null);
  const dragSettleTimerRef = useRef<number | null>(null);
  const dragTargetRef = useRef<number>(-1);
  const suppressClickRef = useRef<boolean>(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const densityDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => {
    densityDragCleanupRef.current?.();
  }, []);

  const [gridWidth, setGridWidth] = useState(1040);
  const [scrollState, setScrollState] = useState<{
    scrollTop: number;
    viewportHeight: number;
    gridOffsetTop: number;
  }>(() => ({
    scrollTop: useAlbumWallStore.getState().savedScrollTop,
    viewportHeight: 800,
    gridOffsetTop: 140,
  }));
  // Route enters first with a loading screen; album cards are then revealed
  // for the visible rows only and appended progressively while scrolling.
  const [wallLoading, setWallLoading] = useState(true);
  const [loadedRows, setLoadedRows] = useState(0);
  const [loadingMoreAlbums, setLoadingMoreAlbums] = useState(false);

  // Bootstrap wall & local library on mount
  useEffect(() => {
    void bootstrapWall();
    void bootstrapLocal();
  }, [bootstrapWall, bootstrapLocal]);

  const wallDataReady = hydrated;

  useEffect(() => {
    if (!wallDataReady) return;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => setWallLoading(false));
    });
    return () => {
      window.cancelAnimationFrame(raf1);
      window.cancelAnimationFrame(raf2);
    };
  }, [wallDataReady]);

  // Refresh playlist summaries only when playlist-derived albums are enabled,
  // and always keep the lightweight NetEase collection badge in sync.
  useEffect(() => {
    if (!hydrated || !user) return;
    if (!wallOnlyCollected) {
      void refreshPlaylists().catch(() => {});
    }
    const elapsed = Date.now() - wallNcmSyncedAt;
    if (wallNcmSyncedUserId !== user.userId || elapsed > 60_000) {
      void syncNcm(user.userId, false);
    }
  }, [
    hydrated,
    user?.userId,
    refreshPlaylists,
    wallOnlyCollected,
  ]);

  useEffect(() => {
    setPageHeader({ title: t("albumWall.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);

  const { items, counts } = useMemo(
    () =>
      buildWallAlbums(useAlbumWallStore.getState().wall, localSnapshot, {
        sourceFilter,
        query,
        sortBy: wallSortBy,
        sortDir: wallSortDir,
        originAlbums: originAlbumList,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      wallHiddenKeys,
      wallPickedLocalKeys,
      wallCustomTitles,
      wallPinnedKeys,
      wallCustomOrder,
      wallOnlyCollected,
      wallShowLocal,
      wallNcmSyncedAlbums,
      wallManualAlbums,
      wallSortBy,
      wallSortDir,
      activeColorCache,
      activeMetaCache,
      localSnapshot,
      sourceFilter,
      query,
      originAlbumList,
    ],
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
    if (wallSortBy === "year" && ncmIdsForYear.length > 0) {
      startYearBackfill(ncmIdsForYear);
    } else {
      stopYearBackfill();
    }
    return () => stopYearBackfill();
  }, [wallSortBy, ncmIdsForYear.length, startYearBackfill, stopYearBackfill]);

  // Lazy background cover hue extraction only when sorting by color spectrum (Rainbow Wall)
  useEffect(() => {
    if (wallSortBy === "color" && items.length > 0) {
      startColorExtraction(items, proxyPort);
    } else {
      stopColorExtraction();
    }
    return () => stopColorExtraction();
  }, [wallSortBy, items.length, proxyPort, startColorExtraction, stopColorExtraction]);

  // Compute responsive grid geometry from container width + active density preset
  const preset = getDensityPreset(wallDensity);
  const hideMeta = wallCoverOnly || preset.autoHideMeta;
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

  const visibleRowsNeeded = Math.max(
    1,
    Math.ceil(
      Math.max(
        0,
        scrollState.scrollTop +
          scrollState.viewportHeight -
          scrollState.gridOffsetTop,
      ) / Math.max(1, rowHeight),
    ),
  );
  const initialVisibleRows = Math.min(totalRows, visibleRowsNeeded);
  const loadedRowsEffective =
    totalRows === 0
      ? 0
      : loadedRows > 0
        ? Math.min(loadedRows, totalRows)
        : initialVisibleRows;
  const wallResetKey = `${sourceFilter}|${query.trim()}|${
    wallOnlyCollected ? 1 : 0
  }|${wallShowLocal ? 1 : 0}`;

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
  const loadedItemLimit = Math.min(
    displayItems.length,
    loadedRowsEffective * cols,
  );

  // Reset the visible-first window when the album set changes.
  useEffect(() => {
    setLoadedRows(0);
    setLoadingMoreAlbums(false);
  }, [wallResetKey]);

  // On entering (after loading screen) only cover the rows actually visible in
  // the viewport. Measure the freshly mounted grid synchronously so header /
  // padding height differences cannot over- or under-count visible rows.
  useLayoutEffect(() => {
    if (wallLoading) {
      setLoadedRows(0);
      return;
    }
    if (totalRows <= 0) return;
    const gridEl = gridRef.current;
    const mainEl = rootRef.current?.closest("main") as HTMLElement | null;
    let scrollTop = scrollState.scrollTop;
    let viewportHeight = scrollState.viewportHeight;
    let gridOffsetTop = scrollState.gridOffsetTop;
    if (gridEl && mainEl) {
      gridOffsetTop =
        gridEl.getBoundingClientRect().top -
        mainEl.getBoundingClientRect().top +
        mainEl.scrollTop;
      scrollTop = mainEl.scrollTop;
      viewportHeight = mainEl.clientHeight || 800;
      setScrollState({ scrollTop, viewportHeight, gridOffsetTop });
    }
    const visibleBottom = Math.max(
      0,
      scrollTop + viewportHeight - gridOffsetTop,
    );
    const initial = Math.min(
      totalRows,
      Math.max(1, Math.ceil(visibleBottom / Math.max(1, rowHeight))),
    );
    setLoadedRows((prev) => (prev === 0 ? initial : prev));
    // Intentionally only react to loading/row count changes, not scroll:
    // further rows are appended by the scroll loader below.
  }, [wallLoading, totalRows, wallResetKey]);

  const visibleBottomRelative = Math.max(
    0,
    scrollState.scrollTop + scrollState.viewportHeight - scrollState.gridOffsetTop,
  );
  const requiredRows =
    totalRows === 0
      ? 0
      : Math.min(
          totalRows,
          Math.max(1, Math.ceil(visibleBottomRelative / Math.max(1, rowHeight))),
        );
  const requiredRowsRef = useRef(requiredRows);
  requiredRowsRef.current = requiredRows;
  const loadedBottomPx = loadedRowsEffective * rowHeight;
  const needMoreRows =
    !wallLoading &&
    totalRows > 0 &&
    loadedRowsEffective < totalRows &&
    visibleBottomRelative > loadedBottomPx + 0.5;

  useEffect(() => {
    if (!needMoreRows) {
      setLoadingMoreAlbums(false);
      return;
    }
    setLoadingMoreAlbums(true);
    const timer = window.setTimeout(() => {
      const targetRequired = requiredRowsRef.current;
      const gap = Math.max(1, targetRequired - loadedRowsEffective);
      const step = gap <= 2 ? 2 : Math.max(2, Math.ceil(gap / 2));
      setLoadedRows(Math.min(totalRows, loadedRowsEffective + step));
    }, 150);
    return () => window.clearTimeout(timer);
  }, [needMoreRows, loadedRowsEffective, totalRows]);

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

  // Observe grid container width once the grid actually mounts (after the
  // loading screen). Because cards inside the virtualized slice are laid out
  // by native CSS Grid (`repeat(cols, minmax(0, 1fr))`), horizontal window
  // resizing between column breakpoints only needs direct DOM height/offset
  // writes in a rAF — zero React re-renders of AlbumWallView or AlbumWallCard.
  // React state only commits when `cols` or the visible row window shifts, or
  // once the drag settles.
  const resizeCtxRef = useRef({
    cols,
    colGap,
    rowGap,
    metaHeight,
    minWidth: preset.minWidth,
    itemCount: items.length,
    loadedRowsEffective,
    startRow: 0,
    endRow: 0,
    scrollTop: scrollState.scrollTop,
    viewportHeight: scrollState.viewportHeight,
    gridOffsetTop: scrollState.gridOffsetTop,
  });

  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    let rafId: number | null = null;
    let settleTimer: number | null = null;

    const applyWidth = (forceCommit: boolean) => {
      const w = el.clientWidth;
      if (w <= 0) return;
      const ctx = resizeCtxRef.current;
      const effW = Math.max(320, w);
      const nextCols = Math.max(
        2,
        Math.floor((effW + ctx.colGap) / (ctx.minWidth + ctx.colGap)),
      );
      const nextCardWidth = (effW - ctx.colGap * (nextCols - 1)) / nextCols;
      const nextRowHeight = nextCardWidth + ctx.metaHeight + ctx.rowGap;
      const nextTotalRows = Math.ceil(ctx.itemCount / nextCols);
      const nextTotalHeight = Math.max(
        0,
        nextTotalRows * nextRowHeight - (nextTotalRows > 0 ? ctx.rowGap : 0),
      );

      layoutMetricsRef.current = {
        cols: nextCols,
        cardWidth: nextCardWidth,
        colGap: ctx.colGap,
        rowGap: ctx.rowGap,
        rowHeight: nextRowHeight,
        totalRows: nextTotalRows,
        itemCount: ctx.itemCount,
      };

      el.style.height = `${nextTotalHeight}px`;
      if (sliceRef.current) {
        sliceRef.current.style.top = `${ctx.startRow * nextRowHeight}px`;
      }
      if (spinnerRef.current) {
        spinnerRef.current.style.top = `${ctx.loadedRowsEffective * nextRowHeight + 8}px`;
      }

      const relTop = Math.max(0, ctx.scrollTop - ctx.gridOffsetTop);
      const liveStart = Math.max(
        0,
        Math.floor(relTop / Math.max(1, nextRowHeight)) - ROW_OVERSCAN,
      );
      const liveEnd = Math.min(
        nextTotalRows - 1,
        Math.ceil((relTop + ctx.viewportHeight) / Math.max(1, nextRowHeight)) +
          ROW_OVERSCAN,
      );
      const liveReq =
        nextTotalRows === 0
          ? 0
          : Math.min(
              nextTotalRows,
              Math.max(
                1,
                Math.ceil(
                  Math.max(
                    0,
                    ctx.scrollTop + ctx.viewportHeight - ctx.gridOffsetTop,
                  ) / Math.max(1, nextRowHeight),
                ),
              ),
            );

      const structuralChange =
        forceCommit ||
        nextCols !== ctx.cols ||
        liveStart !== ctx.startRow ||
        liveEnd !== ctx.endRow ||
        (liveReq > ctx.loadedRowsEffective &&
          ctx.loadedRowsEffective < nextTotalRows);

      if (structuralChange) {
        if (settleTimer !== null) {
          window.clearTimeout(settleTimer);
          settleTimer = null;
        }
        setGridWidth((prev) => (Math.abs(prev - w) < 1 ? prev : w));
        return;
      }

      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        const settledW = el.clientWidth;
        if (settledW > 0) {
          setGridWidth((prev) =>
            Math.abs(prev - settledW) < 1 ? prev : settledW,
          );
        }
      }, 180);
    };

    const onResize = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        applyWidth(false);
      });
    };

    applyWidth(true);
    const ro = new ResizeObserver(onResize);
    ro.observe(el);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      ro.disconnect();
    };
  }, [hydrated, items.length > 0, wallLoading]);

  // Track parent `<main>` scroll & viewport size for virtualization.
  // Only commit a new `scrollState` when the virtualized row window or
  // progressive-load row count actually shifts, avoiding per-pixel re-renders.
  useEffect(() => {
    const root = rootRef.current;
    const mainEl = root?.closest("main") as HTMLElement | null;
    if (!mainEl) return;

    let rafId: number | null = null;
    const measure = () => {
      rafId = null;
      const gridEl = gridRef.current;
      const scrollTop = mainEl.scrollTop;
      const viewportHeight = mainEl.clientHeight || 800;
      const gridOffsetTop = gridEl
        ? gridEl.getBoundingClientRect().top -
          mainEl.getBoundingClientRect().top +
          scrollTop
        : 140;

      if (Math.abs(useAlbumWallStore.getState().savedScrollTop - scrollTop) >= 1) {
        setSavedScrollTop(scrollTop);
      }
      setScrollState((prev) => {
        if (
          Math.abs(prev.scrollTop - scrollTop) < 0.5 &&
          prev.viewportHeight === viewportHeight &&
          Math.abs(prev.gridOffsetTop - gridOffsetTop) < 0.5
        ) {
          return prev;
        }
        const { rowHeight: rh, totalRows: tr } = layoutMetricsRef.current;
        if (rh > 0 && tr > 0) {
          const prevRel = Math.max(0, prev.scrollTop - prev.gridOffsetTop);
          const nextRel = Math.max(0, scrollTop - gridOffsetTop);
          const prevStart = Math.max(0, Math.floor(prevRel / rh) - ROW_OVERSCAN);
          const nextStart = Math.max(0, Math.floor(nextRel / rh) - ROW_OVERSCAN);
          const prevEnd = Math.min(
            tr - 1,
            Math.ceil((prevRel + prev.viewportHeight) / rh) + ROW_OVERSCAN,
          );
          const nextEnd = Math.min(
            tr - 1,
            Math.ceil((nextRel + viewportHeight) / rh) + ROW_OVERSCAN,
          );
          const prevReq = Math.ceil(
            Math.max(0, prev.scrollTop + prev.viewportHeight - prev.gridOffsetTop) / rh,
          );
          const nextReq = Math.ceil(
            Math.max(0, scrollTop + viewportHeight - gridOffsetTop) / rh,
          );
          if (
            prevStart === nextStart &&
            prevEnd === nextEnd &&
            prevReq === nextReq
          ) {
            return prev;
          }
        }
        return { scrollTop, viewportHeight, gridOffsetTop };
      });
    };

    const onScroll = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(measure);
    };
    measure();
    mainEl.addEventListener("scroll", onScroll, { passive: true });
    const mainObserver = new ResizeObserver(onScroll);
    mainObserver.observe(mainEl);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      mainEl.removeEventListener("scroll", onScroll);
      mainObserver.disconnect();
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
  }, [wallDensity, hideMeta, cols, rowHeight, dragState?.targetIndex]);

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
  resizeCtxRef.current = {
    cols,
    colGap,
    rowGap,
    metaHeight,
    minWidth: preset.minWidth,
    itemCount: items.length,
    loadedRowsEffective,
    startRow,
    endRow,
    scrollTop: scrollState.scrollTop,
    viewportHeight: scrollState.viewportHeight,
    gridOffsetTop: scrollState.gridOffsetTop,
  };
  const cardBaseStyle = useMemo(
    () => ({ width: "100%", borderRadius: `${preset.radius}px` }),
    [preset.radius],
  );

  const visibleSlice = useMemo(() => {
    if (totalRows === 0 || endRow < startRow) return [];
    const out: Array<{ item: WallAlbumItem; index: number; row: number; col: number }> = [];
    for (let r = startRow; r <= endRow; r += 1) {
      const base = r * cols;
      for (let c = 0; c < cols; c += 1) {
        const idx = base + c;
        if (idx >= displayItems.length || idx >= loadedItemLimit) break;
        out.push({ item: displayItems[idx], index: idx, row: r, col: c });
      }
    }
    return out;
  }, [displayItems, totalRows, startRow, endRow, cols, loadedItemLimit]);

  const itemByKeyRef = useRef<Map<string, WallAlbumItem>>(new Map());
  itemByKeyRef.current = useMemo(() => {
    const map = new Map<string, WallAlbumItem>();
    for (const item of displayItems) map.set(item.key, item);
    return map;
  }, [displayItems]);

  const handleOpenAlbum = useCallback(
    (item: WallAlbumItem) => {
      if (item.source === "local" && item.localKey) {
        setRoute({ kind: "local-album", key: item.localKey });
      } else if (item.source === "am" && item.amMid) {
        setRoute({
          kind: "album",
          id: item.ncmId ?? 0,
          source: "am",
          mid: item.amMid,
        });
      } else if (item.source === "qq" && item.qqMid) {
        setRoute({
          kind: "album",
          id: item.ncmId ?? 0,
          source: "qq",
          mid: item.qqMid,
        });
      } else if (item.ncmId !== undefined) {
        setRoute({ kind: "album", id: item.ncmId });
      }
    },
    [setRoute],
  );

  const handleCardOpenByKey = useCallback(
    (cardKey?: string) => {
      if (!cardKey || suppressClickRef.current) return;
      const item = itemByKeyRef.current.get(cardKey);
      if (item) handleOpenAlbum(item);
    },
    [handleOpenAlbum],
  );

  const handleCardArtistClickByKey = useCallback(
    (cardKey?: string) => {
      if (!cardKey) return;
      const item = itemByKeyRef.current.get(cardKey);
      const primaryArtist = item?.artists[0];
      if (item?.source === "am" && primaryArtist?.mid) {
        setRoute({
          kind: "artist",
          id: primaryArtist.id,
          source: "am",
          mid: primaryArtist.mid,
        });
      } else if (item?.source === "qq" && primaryArtist?.mid) {
        setRoute({
          kind: "artist",
          id: primaryArtist.id,
          source: "qq",
          mid: primaryArtist.mid,
        });
      } else if (item?.source === "ncm" && primaryArtist && primaryArtist.id > 0) {
        setRoute({ kind: "artist", id: primaryArtist.id });
      }
    },
    [setRoute],
  );

  const quickPlayingKeyRef = useRef<string | null>(quickPlayingKey);
  quickPlayingKeyRef.current = quickPlayingKey;

  const handleQuickPlay = useCallback(
    async (item: WallAlbumItem) => {
      if (quickPlayingKeyRef.current === item.key) return;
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
        } else if (item.source === "am" && item.amMid && isTauriRuntime()) {
          const detail = await api.amAlbumDetail(item.amMid);
          tracks = detail.tracks;
        } else if (item.source === "qq" && item.qqMid && isTauriRuntime()) {
          const detail = await api.qqAlbumDetail(item.qqMid);
          tracks = detail.tracks;
        } else if (item.ncmId !== undefined && isTauriRuntime()) {
          const detail = await api.ncmAlbumDetail(item.ncmId);
          useAlbumWallStore.getState().recordAlbumMeta(item.ncmId, {
            publishTime: detail.publishTime > 0 ? detail.publishTime : -1,
            size: detail.tracks.length > 0 ? detail.tracks.length : null,
          });
          tracks = detail.tracks;
        }
        if (tracks.length > 0) {
          const origin =
            item.source === "local" && item.localKey
              ? ({ kind: "local-album", key: item.localKey } as const)
              : item.source === "am" && item.amMid
                ? ({
                    kind: "album",
                    id: item.ncmId ?? 0,
                    source: "am",
                    mid: item.amMid,
                  } as const)
                : item.source === "qq" && item.qqMid
                  ? ({
                      kind: "album",
                      id: item.ncmId ?? 0,
                      source: "qq",
                      mid: item.qqMid,
                    } as const)
                  : item.ncmId !== undefined && item.ncmId > 0
                    ? ({ kind: "album", id: item.ncmId, source: "ncm" } as const)
                    : null;
          playTrackList(
            tracks,
            0,
            false,
            null,
            item.source === "ncm" && item.ncmId !== undefined && item.ncmId > 0
              ? { type: "album", id: item.ncmId }
              : null,
            origin,
          );
        } else {
          showToast(t("artist.albumNoPlayable"));
        }
      } catch {
        showToast(t("artist.albumLoadFailed"));
      } finally {
        setQuickPlayingKey((cur) => (cur === item.key ? null : cur));
      }
    },
    [playTrackList, showToast, t],
  );

  const handleCardQuickPlayByKey = useCallback(
    (cardKey?: string) => {
      if (!cardKey) return;
      const item = itemByKeyRef.current.get(cardKey);
      if (item) void handleQuickPlay(item);
    },
    [handleQuickPlay],
  );

  const openMenuForItem = useCallback(
    (
      item: WallAlbumItem,
      x: number,
      y: number,
      hold = false,
      triggerEl?: HTMLElement | null,
    ) => {
      openAlbumMenu({
        x,
        y,
        key: item.key,
        source: item.source,
        ncmId: item.ncmId,
        amMid: item.amMid,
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
        triggerEl,
      });
    },
    [openAlbumMenu],
  );

  const handleCardMoreByKey = useCallback(
    (rect: DOMRect, cardKey?: string, triggerEl?: HTMLElement | null) => {
      if (!cardKey) return;
      const item = itemByKeyRef.current.get(cardKey);
      if (item) {
        openMenuForItem(item, rect.right, rect.bottom + 4, false, triggerEl);
      }
    },
    [openMenuForItem],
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

  const handleCardPointerDownByKey = useCallback(
    (
      e: ReactPointerEvent<HTMLDivElement>,
      cardKey?: string,
      index?: number,
    ) => {
      if (!cardKey || index === undefined) return;
      const item = itemByKeyRef.current.get(cardKey);
      if (item) handleCardPointerDown(e, item, index);
    },
    [handleCardPointerDown],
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
    ...(counts.qq > 0
      ? [{ id: "qq" as const, label: t("search.platformQq"), count: counts.qq }]
      : []),
    ...(counts.am > 0
      ? [{ id: "am" as const, label: t("search.platformAm"), count: counts.am }]
      : []),
    { id: "local", label: t("albumWall.sourceLocal"), count: counts.local },
  ];

  const activeSortLabel =
    sortOptions.find((o) => o.id === wallSortBy)?.label ??
    t("albumWall.sortAdded");
  const hasFilterAccent = wallCoverOnly;

  const statusText = originsLoading
    ? t("albumWall.readingPlaylistAlbums")
    : syncing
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
                  data-tooltip={t("nav.clearSearch")}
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
            data-tooltip={t("albumWall.manageTitle")}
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
      {wallLoading ? (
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
                  className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-[var(--accent-ink)] disabled:opacity-40 cursor-pointer"
                  style={{
                    background:
                      "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
                    boxShadow:
                      "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px var(--accent-glow)",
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
                  className="am-pressable inline-flex items-center gap-2 px-6 h-[40px] rounded-full text-[14px] font-semibold text-[var(--accent-ink)] disabled:opacity-40 cursor-pointer"
                  style={{
                    background:
                      "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
                    boxShadow:
                      "inset 0 1px 0 rgba(255,255,255,0.26), 0 8px 18px -6px var(--accent-glow)",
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
          <div
            ref={sliceRef}
            className="absolute inset-x-0 grid"
            style={{
              top: `${startRow * rowHeight}px`,
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              columnGap: `${colGap}px`,
              rowGap: `${rowGap}px`,
            }}
          >
            {visibleSlice.map(({ item, index }) => {
              const primaryArtist = item.artists[0];
              const clickableArtist =
                item.source === "ncm" && primaryArtist && primaryArtist.id > 0;

              return (
                <AlbumWallCard
                  key={item.key}
                  cardKey={item.key}
                  itemIndex={index}
                  name={item.name}
                  artistText={item.artistText}
                  picUrl={item.picUrl}
                  pinned={item.pinned}
                  preset={preset}
                  hideMeta={hideMeta}
                  quickPlaying={quickPlayingKey === item.key}
                  isDraggedSlot={dragState?.item.key === item.key}
                  suppressHoverOverlay={Boolean(dragState)}
                  grabbing={Boolean(dragState)}
                  clickableArtist={Boolean(clickableArtist)}
                  style={cardBaseStyle}
                  onOpen={handleCardOpenByKey}
                  onQuickPlay={handleCardQuickPlayByKey}
                  onMore={
                    preset.controlMode === "mini"
                      ? undefined
                      : handleCardMoreByKey
                  }
                  onArtistClick={
                    clickableArtist ? handleCardArtistClickByKey : undefined
                  }
                  onPointerDown={handleCardPointerDownByKey}
                />
              );
            })}
          </div>
          {loadingMoreAlbums && (
            <div
              ref={spinnerRef}
              className="absolute left-1/2 -translate-x-1/2 flex items-center justify-center"
              style={{
                top: `${loadedRowsEffective * rowHeight + 8}px`,
                color: "var(--text-tertiary)",
              }}
              aria-hidden="true"
            >
              <Loader2 className="w-4 h-4 animate-spin" />
            </div>
          )}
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
                        onClick={() => setSort(wallSortBy, "asc")}
                        aria-label={t("albumWall.sortAsc")}
                        data-tooltip={t("albumWall.sortAsc")}
                        className="am-pressable inline-flex items-center justify-center px-2 h-[22px] rounded-full text-[11px] font-medium cursor-pointer"
                        style={{
                          backgroundColor:
                            wallSortDir === "asc"
                              ? "var(--bg-segment-active)"
                              : "transparent",
                          color:
                            wallSortDir === "asc"
                              ? "var(--text-primary)"
                              : "var(--text-secondary)",
                        }}
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setSort(wallSortBy, "desc")}
                        aria-label={t("albumWall.sortDesc")}
                        data-tooltip={t("albumWall.sortDesc")}
                        className="am-pressable inline-flex items-center justify-center px-2 h-[22px] rounded-full text-[11px] font-medium cursor-pointer"
                        style={{
                          backgroundColor:
                            wallSortDir === "desc"
                              ? "var(--bg-segment-active)"
                              : "transparent",
                          color:
                            wallSortDir === "desc"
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
                      const active = wallSortBy === opt.id;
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
                      disabled={wallDensity <= 0}
                      onClick={() => handleSetDensityAnimated(wallDensity - 1)}
                      aria-label={t("albumWall.densityDecrease")}
                      data-tooltip={t("albumWall.densityDecrease")}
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
                      aria-valuenow={wallDensity + 1}
                      onPointerDown={(e) => {
                        const el = densityBarRef.current;
                        if (!el) return;
                        densityDragCleanupRef.current?.();
                        const pointerId = e.pointerId;
                        try {
                          el.setPointerCapture(pointerId);
                        } catch {
                          // Ignore if capture is unsupported
                        }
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
                        const cleanup = () => {
                          window.removeEventListener("pointermove", onMove);
                          window.removeEventListener("pointerup", cleanup);
                          window.removeEventListener("pointercancel", cleanup);
                          window.removeEventListener("blur", cleanup);
                          try {
                            if (el.hasPointerCapture(pointerId)) {
                              el.releasePointerCapture(pointerId);
                            }
                          } catch {
                            // Element may already be detached
                          }
                          if (densityDragCleanupRef.current === cleanup) {
                            densityDragCleanupRef.current = null;
                          }
                        };
                        densityDragCleanupRef.current = cleanup;
                        window.addEventListener("pointermove", onMove);
                        window.addEventListener("pointerup", cleanup);
                        window.addEventListener("pointercancel", cleanup);
                        window.addEventListener("blur", cleanup);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
                          e.preventDefault();
                          handleSetDensityAnimated(Math.max(0, wallDensity - 1));
                        } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
                          e.preventDefault();
                          handleSetDensityAnimated(
                            Math.min(MAX_DENSITY_LEVEL, wallDensity + 1),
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
                            width: `${((wallDensity + 1) / (MAX_DENSITY_LEVEL + 1)) * 100}%`,
                            backgroundColor: "var(--accent)",
                          }}
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={wallDensity >= MAX_DENSITY_LEVEL}
                      onClick={() => handleSetDensityAnimated(wallDensity + 1)}
                      aria-label={t("albumWall.densityIncrease")}
                      data-tooltip={t("albumWall.densityIncrease")}
                      className="am-pressable w-6 h-6 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer shrink-0"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  {preset.autoHideMeta && !wallCoverOnly && (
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
