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

const META_BLOCK_HEIGHT = 48; // 8px top gap + 20px title + 2px gap + 18px artist
const ROW_OVERSCAN = 3;

function PopoverSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="relative inline-flex items-center p-0 w-[36px] h-[20px] rounded-full shrink-0 transition-colors duration-200 cursor-pointer"
      style={{
        backgroundColor: checked ? "var(--accent)" : "var(--lg-inset-bg-hover)",
        boxShadow: checked
          ? "inset 0 1px 1px rgba(0,0,0,0.12)"
          : "inset 0 0 0 1px var(--border-subtle)",
      }}
    >
      <span
        className="absolute top-[2px] left-[2px] w-[16px] h-[16px] rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.35)] transition-transform duration-[var(--dur-base)]"
        style={{
          transform: checked
            ? "translate3d(16px, 0, 0)"
            : "translate3d(0, 0, 0)",
          transitionTimingFunction: "var(--ease-emphasized)",
        }}
      />
    </button>
  );
}

interface FlipSnapshot {
  rects: Map<string, DOMRect>;
  anchorKey: string | null;
  anchorOffsetInViewport: number;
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

  const bootstrapWall = useAlbumWallStore((s) => s.bootstrap);
  const syncNcm = useAlbumWallStore((s) => s.syncNcm);
  const setSourceFilter = useAlbumWallStore((s) => s.setSourceFilter);
  const setQuery = useAlbumWallStore((s) => s.setQuery);
  const setSavedScrollTop = useAlbumWallStore((s) => s.setSavedScrollTop);
  const setManageDialogOpen = useAlbumWallStore((s) => s.setManageDialogOpen);
  const setDensity = useAlbumWallStore((s) => s.setDensity);
  const stepDensity = useAlbumWallStore((s) => s.stepDensity);
  const setCoverOnly = useAlbumWallStore((s) => s.setCoverOnly);
  const setHideSingles = useAlbumWallStore((s) => s.setHideSingles);
  const setSort = useAlbumWallStore((s) => s.setSort);
  const startYearBackfill = useAlbumWallStore((s) => s.startYearBackfill);
  const stopYearBackfill = useAlbumWallStore((s) => s.stopYearBackfill);
  const startColorExtraction = useAlbumWallStore((s) => s.startColorExtraction);
  const stopColorExtraction = useAlbumWallStore((s) => s.stopColorExtraction);

  const user = useAuthStore((s) => s.user);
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

  // Lightweight fingerprint-checked sync when user is signed in
  useEffect(() => {
    if (!hydrated || !user) return;
    const elapsed = Date.now() - wall.ncmSyncedAt;
    if (wall.ncmSyncedUserId !== user.userId || elapsed > 60_000) {
      void syncNcm(user.userId, false);
    }
  }, [hydrated, user?.userId]);

  useEffect(() => {
    setPageHeader({ title: t("albumWall.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);

  const { items, counts } = useMemo(
    () =>
      buildWallAlbums(wall, localSnapshot, {
        sourceFilter,
        query,
        hideSingles: wall.hideSingles,
        sortBy: wall.sortBy,
        sortDir: wall.sortDir,
      }),
    [wall, localSnapshot, sourceFilter, query],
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
  const colGap = wall.coverOnly ? preset.coverOnlyGap : preset.colGap;
  const rowGap = wall.coverOnly ? preset.coverOnlyGap : preset.rowGap;
  const effectiveWidth = Math.max(320, gridWidth);
  const cols = Math.max(
    2,
    Math.floor((effectiveWidth + colGap) / (preset.minWidth + colGap)),
  );
  const cardWidth = (effectiveWidth - colGap * (cols - 1)) / cols;
  const metaHeight = wall.coverOnly ? 0 : META_BLOCK_HEIGHT;
  const rowHeight = cardWidth + metaHeight + rowGap;
  const totalRows = Math.ceil(items.length / cols);
  const totalHeight = Math.max(0, totalRows * rowHeight - (totalRows > 0 ? rowGap : 0));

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

    // Restore saved scroll position when returning to the album wall
    if (savedScrollTop > 0) {
      window.requestAnimationFrame(() => {
        if (mainEl) {
          mainEl.scrollTop = savedScrollTop;
        }
      });
    }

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
      setSavedScrollTop(mainEl.scrollTop);
      mainEl.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [setSavedScrollTop]);

  // Capture currently visible cards' bounding rects before density / coverOnly transition
  const captureFlipSnapshot = useCallback(() => {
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
    flipSnapshotRef.current = { rects, anchorKey, anchorOffsetInViewport };
  }, []);

  // Run smooth FLIP zoom animation after density or coverOnly changes
  useLayoutEffect(() => {
    const snap = flipSnapshotRef.current;
    if (!snap) return;
    flipSnapshotRef.current = null;

    const gridEl = gridRef.current;
    const mainEl = rootRef.current?.closest("main") as HTMLElement | null;
    if (!gridEl || !mainEl) return;

    // Keep viewport anchored on the same album row across column-count changes
    if (snap.anchorKey) {
      const anchorIndex = items.findIndex((it) => it.key === snap.anchorKey);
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

    const animated: HTMLElement[] = [];
    const cards = gridEl.querySelectorAll<HTMLElement>("[data-wall-card-key]");
    for (const card of cards) {
      const key = card.dataset.wallCardKey;
      if (!key) continue;
      const prevRect = snap.rects.get(key);
      const nextRect = card.getBoundingClientRect();
      if (nextRect.width <= 0 || nextRect.height <= 0) continue;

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
      } else {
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

    const raf = window.requestAnimationFrame(() => {
      for (const card of animated) {
        card.style.transition =
          "transform 300ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease-out";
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
    }, 330);

    return () => {
      window.cancelAnimationFrame(raf);
      window.clearTimeout(cleanupTimer);
    };
  }, [wall.density, wall.coverOnly, cols, rowHeight]);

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
      if (now - lastWheelZoomRef.current < 85) return;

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
      if (next === wall.density) return;
      captureFlipSnapshot();
      setDensity(next);
    },
    [captureFlipSnapshot, setDensity, wall.density],
  );

  const handleToggleCoverOnly = useCallback(
    (next: boolean) => {
      captureFlipSnapshot();
      setCoverOnly(next);
    },
    [captureFlipSnapshot, setCoverOnly],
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
    const out: Array<{ item: WallAlbumItem; row: number; col: number }> = [];
    for (let r = startRow; r <= endRow; r += 1) {
      const base = r * cols;
      for (let c = 0; c < cols; c += 1) {
        const idx = base + c;
        if (idx >= items.length) break;
        out.push({ item: items[idx], row: r, col: c });
      }
    }
    return out;
  }, [items, totalRows, startRow, endRow, cols]);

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
    (e: ReactPointerEvent<HTMLElement>, item: WallAlbumItem) => {
      if (e.button !== 2) return;
      e.preventDefault();
      e.stopPropagation();
      openMenuForItem(item, e.clientX, e.clientY, true);
    },
    [openMenuForItem],
  );

  const sortOptions: Array<{ id: AlbumWallSortBy; label: string }> = [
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
  const hasFilterAccent = wall.hideSingles || wall.coverOnly;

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
    <div ref={rootRef} className="px-8 pt-3 pb-10 min-h-full">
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

          {/* Manage NetEase albums dialog trigger */}
          <button
            type="button"
            onClick={() => setManageDialogOpen(true)}
            title={t("albumWall.manageNcm")}
            aria-label={t("albumWall.manageNcm")}
            className="am-pressable inline-flex items-center justify-center w-[34px] h-[34px] rounded-full cursor-pointer transition-colors duration-150 hover:bg-[var(--bg-hover)]"
            style={{
              backgroundColor: "var(--bg-input)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-primary)",
            }}
          >
            {syncing ? (
              <Loader2 className="w-4 h-4 animate-spin" />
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
              {!wall.coverOnly && (
                <div className="mt-2 space-y-1.5">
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
          <h2 className="text-[17px] font-semibold">
            {hasAnyAlbums
              ? t("albumWall.emptyFiltered")
              : t("albumWall.emptyTitle")}
          </h2>
          {!hasAnyAlbums ? (
            <p
              className="text-[13.5px] leading-relaxed"
              style={{ color: "var(--text-secondary)" }}
            >
              {t("albumWall.emptyDesc")}
            </p>
          ) : (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setSourceFilter("all");
                setHideSingles(false);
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
          )}
        </div>
      ) : (
        /* Row-Virtualized Full-Width Album Wall Grid */
        <div
          ref={gridRef}
          className="relative w-full"
          style={{ height: `${totalHeight}px` }}
        >
          {visibleSlice.map(({ item, row, col }) => {
            const left = col * (cardWidth + colGap);
            const top = row * rowHeight;
            const coverSrc = resizeCover(item.picUrl, preset.thumbSize);
            const btnSize = preset.compactControls ? "w-7 h-7" : "w-9 h-9";
            const iconSize = preset.compactControls ? "w-3.5 h-3.5" : "w-4 h-4";
            const padSize = preset.compactControls ? "p-1.5" : "p-2.5";
            const primaryArtist = item.artists[0];
            const clickableArtist =
              item.source === "ncm" && primaryArtist && primaryArtist.id > 0;

            return (
              <div
                key={item.key}
                data-wall-card-key={item.key}
                role="button"
                tabIndex={0}
                onClick={() => handleOpenAlbum(item)}
                onPointerDown={(e) => handleCardPointerDown(e, item)}
                onContextMenu={(e) => e.preventDefault()}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    handleOpenAlbum(item);
                  }
                }}
                className="group absolute text-left cursor-pointer select-none outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                style={{
                  left: `${left}px`,
                  top: `${top}px`,
                  width: `${cardWidth}px`,
                  borderRadius: `${preset.radius}px`,
                }}
              >
                {/* 1:1 Album Artwork */}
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
                      className="absolute top-2 right-2 w-5 h-5 rounded-full flex items-center justify-center text-white bg-black/55 border border-white/15 pointer-events-none"
                    >
                      <Pin className="w-2.5 h-2.5" />
                    </span>
                  )}

                  {/* Apple Music desktop hover overlay: bottom-left Play + bottom-right More */}
                  <div
                    className={`absolute inset-0 bg-black/0 group-hover:bg-black/22 transition-colors duration-200 flex items-end justify-between ${padSize}`}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleQuickPlay(item);
                      }}
                      onPointerDown={(e) => e.stopPropagation()}
                      aria-label={t("artist.playAlbumAria", { name: item.name })}
                      title={t("artist.playAlbumTitle")}
                      className={`am-pressable ${btnSize} rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 translate-y-1 group-hover:translate-y-0 transition-[opacity,transform,background-color] duration-200 shadow-[0_6px_18px_rgba(0,0,0,0.42)] bg-black/58 hover:bg-[var(--accent)] border border-white/18 cursor-pointer z-10`}
                      style={{ transitionTimingFunction: "var(--ease-apple)" }}
                    >
                      {quickPlayingKey === item.key ? (
                        <Loader2 className={`${iconSize} animate-spin`} />
                      ) : (
                        <AmPlayIcon className={`${iconSize} ml-0.5`} />
                      )}
                    </button>

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        openMenuForItem(item, rect.right, rect.bottom + 4, false);
                      }}
                      onPointerDown={(e) => e.stopPropagation()}
                      aria-label={t("common.moreActions")}
                      title={t("common.moreActions")}
                      className={`am-pressable ${btnSize} rounded-full flex items-center justify-center text-white opacity-0 group-hover:opacity-100 focus-visible:opacity-100 translate-y-1 group-hover:translate-y-0 transition-[opacity,transform,background-color] duration-200 shadow-[0_6px_18px_rgba(0,0,0,0.42)] bg-black/58 hover:bg-[var(--accent)] border border-white/18 cursor-pointer z-10`}
                      style={{ transitionTimingFunction: "var(--ease-apple)" }}
                    >
                      <MoreHorizontal className={iconSize} />
                    </button>
                  </div>
                </div>

                {/* Minimal 2-line metadata below cover (hidden in cover-only wall mode) */}
                {!wall.coverOnly && (
                  <div className="mt-2 px-0.5">
                    <div className="text-[13px] font-medium leading-[20px] truncate group-hover:text-[var(--accent)] transition-colors duration-150">
                      {item.name}
                    </div>
                    <div
                      className="text-[12px] leading-[18px] mt-[2px] truncate"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {clickableArtist ? (
                        <span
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
                  <div className="flex items-center justify-between mb-2">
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
                        className="am-pressable inline-flex items-center gap-1 px-2 h-[22px] rounded-full text-[11px] font-medium cursor-pointer"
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
                        <span>{t("albumWall.sortAsc")}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSort(wall.sortBy, "desc")}
                        className="am-pressable inline-flex items-center gap-1 px-2 h-[22px] rounded-full text-[11px] font-medium cursor-pointer"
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
                        <span>{t("albumWall.sortDesc")}</span>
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
                          className="am-pressable flex items-center justify-between px-2.5 h-[30px] rounded-[10px] text-[12.5px] font-medium cursor-pointer transition-colors duration-150"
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

                {/* View & Filter Switches */}
                <div className="space-y-2.5">
                  <div
                    className="text-[11.5px] font-semibold tracking-[-0.01em]"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    {t("albumWall.displayTitle")}
                  </div>

                  <div
                    className="rounded-[12px] px-3 py-2.5 space-y-2.5"
                    style={{
                      backgroundColor: "var(--bg-input)",
                      border: "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[12.5px] leading-snug">
                        {t("albumWall.hideSingles")}
                      </span>
                      <PopoverSwitch
                        checked={wall.hideSingles}
                        onChange={setHideSingles}
                        label={t("albumWall.hideSingles")}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-[12.5px] leading-snug">
                        {t("albumWall.coverOnly")}
                      </span>
                      <PopoverSwitch
                        checked={wall.coverOnly}
                        onChange={handleToggleCoverOnly}
                        label={t("albumWall.coverOnly")}
                      />
                    </div>
                  </div>
                </div>

                {/* 6-Level Grid Density Control */}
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
                      className="am-pressable w-6 h-6 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                    <div className="flex-1 flex items-center justify-between px-1">
                      {Array.from({ length: MAX_DENSITY_LEVEL + 1 }).map((_, lvl) => {
                        const active = wall.density === lvl;
                        return (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => handleSetDensityAnimated(lvl)}
                            aria-label={`${t("albumWall.densityLabel")} ${lvl + 1}`}
                            className="w-6 h-6 rounded-full flex items-center justify-center cursor-pointer"
                          >
                            <span
                              className="rounded-full transition-all duration-150"
                              style={{
                                width: active ? "11px" : "6px",
                                height: active ? "11px" : "6px",
                                backgroundColor: active
                                  ? "var(--accent)"
                                  : "var(--text-tertiary)",
                                opacity: active ? 1 : 0.45,
                              }}
                            />
                          </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      disabled={wall.density >= MAX_DENSITY_LEVEL}
                      onClick={() => handleSetDensityAnimated(wall.density + 1)}
                      className="am-pressable w-6 h-6 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            </LiquidGlass>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
