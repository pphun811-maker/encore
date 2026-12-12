import { Fragment, useEffect, useRef, useState } from "react";
import { ChevronUp, Trash2, X } from "lucide-react";
import { resizeCover } from "../lib/format";
import { queueAnchorScrollTop } from "../lib/queueAnchor";
import { useFlipReorder } from "../lib/useFlipReorder";
import { useScrollEdges } from "../lib/useScrollEdges";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { Track } from "../types/music";
import { AmPauseIcon, AmPlayIcon } from "./AppleMusicIcons";
import { ArtistLinks } from "./ArtistLinks";
import { LiquidGlass } from "./LiquidGlass";

// Same hairline for both section breaks (history → up next, and the manual
// 下一首 block), mirroring the immersive queue so the two lists read alike.
const QUEUE_DIVIDER_CLASS = "mx-2.5 my-1.5 h-px";

export function QueueDrawer() {
  const queueOpen = useUiStore((s) => s.queueOpen);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);

  const queue = usePlayerStore((s) => s.queue);
  const queueHistory = usePlayerStore((s) => s.history);
  const insertedNextIds = usePlayerStore((s) => s.insertedNextIds);
  const queueOrderNonce = usePlayerStore((s) => s.queueOrderNonce);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const playTrackNow = usePlayerStore((s) => s.playTrackNow);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [rolledUp, setRolledUp] = useState(false);
  const activeRowRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const listScrollTopRef = useRef<number | null>(null);
  const positionedForRef = useRef<number | null>(null);
  const lastNonceRef = useRef(queueOrderNonce);

  useEffect(() => {
    if (queueOpen) {
      setRolledUp(false);
      setMounted(true);
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setVisible(true));
      });
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    const timer = window.setTimeout(() => setMounted(false), 260);
    return () => window.clearTimeout(timer);
  }, [queueOpen]);

  useEffect(() => {
    if (!mounted) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setQueueOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mounted, setQueueOpen]);

  // Park the playing row at the same spot the immersive queue uses (80% of the
  // way up from the bottom edge) instead of centring it, so the last history
  // entry peeks above and the rest of the list is what plays next. Anchored
  // once per track / drawer opening; a reorder keeps the current offset so it
  // does not fight the row animation.
  useEffect(() => {
    if (!mounted || !visible || rolledUp) return;
    const reordered = lastNonceRef.current !== queueOrderNonce;
    lastNonceRef.current = queueOrderNonce;
    const raf = requestAnimationFrame(() => {
      const container = listRef.current;
      if (!container) return;
      if (reordered) {
        positionedForRef.current = currentIndex;
        if (listScrollTopRef.current !== null) {
          container.scrollTop = listScrollTopRef.current;
        }
        return;
      }
      if (positionedForRef.current !== currentIndex) {
        const row = activeRowRef.current;
        if (row) {
          container.scrollTo({
            top: queueAnchorScrollTop(container, row),
            behavior: "smooth",
          });
        }
        positionedForRef.current = currentIndex;
      } else if (listScrollTopRef.current !== null) {
        container.scrollTop = listScrollTopRef.current;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [
    currentIndex,
    mounted,
    queue.length,
    queueOrderNonce,
    visible,
    rolledUp,
  ]);

  const idOccurrences = new Map<number, number>();
  const queueRows = queue.slice(currentIndex).map((track, offset) => {
    const idx = currentIndex + offset;
    const occurrence = idOccurrences.get(track.id) ?? 0;
    idOccurrences.set(track.id, occurrence + 1);
    return { track, idx, flipKey: `${track.id}#${occurrence}` };
  });
  // Only tracks still queued *below* the current one are suppressed from the
  // history block (they already show as up next). The current song is exempt:
  // its earlier plays are real entries and stay visible while it plays.
  const queuedBelowIds = new Set(
    queueRows.slice(1).map((row) => row.track.id),
  );
  // Oldest first, so the track that just finished sits directly above the
  // current song — same descending reading order as the up-next list below.
  // Duplicates are allowed in the log, so keys need an occurrence suffix.
  const historyOccurrences = new Map<number, number>();
  const historyRows = queueHistory
    .filter((track) => !queuedBelowIds.has(track.id))
    .slice(0, 15)
    .reverse()
    .map((track) => {
      const occurrence = historyOccurrences.get(track.id) ?? 0;
      historyOccurrences.set(track.id, occurrence + 1);
      return { track, flipKey: `history-${track.id}#${occurrence}` };
    });
  const remainingCount = Math.max(queue.length - currentIndex, 0);
  // Songs added through "下一首播放" sit as one block right above the untouched
  // playlist, so a hairline marks where the user's picks end.
  const insertedIdSet = new Set(insertedNextIds);
  let userBlockEnd: number | null = null;
  for (let offset = 1; offset < queueRows.length; offset += 1) {
    if (!insertedIdSet.has(queueRows[offset].track.id)) break;
    userBlockEnd = offset;
  }
  const userBlockDivider = (offset: number) =>
    userBlockEnd !== null && offset === userBlockEnd && offset < queueRows.length - 1;

  useFlipReorder(listRef, queueOrderNonce, mounted && visible && !rolledUp);
  const listEdges = useScrollEdges(
    listRef,
    `${queue.length}-${currentIndex}-${mounted}-${rolledUp}`,
  );

  if (!mounted) return null;

  const currentTrack = queue[currentIndex] ?? null;

  const renderRow = (
    track: Track,
    idx: number,
    active: boolean,
    flipKey: string,
  ) => (
    <div
      key={flipKey}
      data-flip-key={flipKey}
      ref={active ? activeRowRef : undefined}
      aria-current={active ? "true" : undefined}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        openTrackMenu({
          x: e.clientX,
          y: e.clientY,
          track,
          queueIndex: idx,
        });
      }}
      className={`group flex items-center gap-2.5 px-2.5 py-2 rounded-[14px] transition-colors duration-150 ${
        active ? "" : "hover:bg-[var(--lg-inset-bg)]"
      }`}
      style={
        active
          ? {
              backgroundColor: "var(--lg-sidebar-active-bg)",
              border: "1px solid var(--lg-sidebar-active-border)",
            }
          : undefined
      }
    >
      <div className="flex items-center gap-2.5 min-w-0 flex-1 text-left">
        <button
          type="button"
          onClick={() => (active ? togglePlay() : selectQueueIndex(idx))}
          aria-label={
            active && isPlaying ? `暂停 ${track.name}` : `播放 ${track.name}`
          }
          className="am-pressable am-cover-hairline relative w-10 h-10 rounded-[7px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-sm cursor-pointer"
        >
          <img
            src={resizeCover(track.album.picUrl, 96)}
            alt=""
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center text-white">
            {active && isPlaying ? (
              <AmPauseIcon className="w-3.5 h-3.5" />
            ) : (
              <AmPlayIcon className="w-3.5 h-3.5 ml-0.5" />
            )}
          </div>
        </button>

        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={() => selectQueueIndex(idx)}
            className="block max-w-full text-[13px] leading-[18px] font-semibold truncate text-left cursor-pointer"
            style={{
              color: active ? "var(--accent)" : "var(--text-primary)",
            }}
          >
            {track.name}
          </button>
          <div
            className="text-[11.5px] leading-[17px] truncate mt-0.5"
            style={{ color: "var(--text-secondary)" }}
          >
            <ArtistLinks artists={track.artists} />
          </div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => removeFromQueue(idx)}
        aria-label={`移除 ${track.name}`}
        className="am-pressable w-6 h-6 rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-[var(--lg-inset-bg-hover)] transition-opacity duration-150 cursor-pointer shrink-0"
        style={{ color: "var(--text-tertiary)" }}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );

  return (
    <aside
      aria-label="待播清单"
      className="absolute top-[60px] right-3 w-[346px] z-40 select-none transition-[opacity,transform,height]"
      style={{
        height: rolledUp ? "60px" : "calc(100vh - 172px)",
        transformOrigin: "top right",
        opacity: visible ? 1 : 0,
        transform: visible
          ? "translate3d(0, 0, 0) scaleY(1)"
          : "translate3d(0, -18px, 0) scaleY(0.92)",
        transitionDuration: "var(--dur-base)",
        transitionTimingFunction: "var(--ease-standard)",
      }}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        className="h-full w-full"
      >
        {/* Top Bar (click title or chevron to roll up / expand smoothly) */}
        <div
          className="px-4 h-[60px] flex items-center justify-between shrink-0"
          style={{
            borderBottom: rolledUp
              ? "1px solid transparent"
              : "1px solid var(--border-subtle)",
          }}
        >
          <button
            type="button"
            onClick={() => setRolledUp((v) => !v)}
            className="min-w-0 flex-1 text-left cursor-pointer group"
            title={rolledUp ? "向下展开待播清单" : "向上收起待播清单"}
          >
            <div className="flex items-center gap-2">
              <h2 className="text-[15.5px] font-bold tracking-[-0.02em] group-hover:text-[var(--accent)] transition-colors duration-150">
                待播清单
              </h2>
              {rolledUp && currentTrack && (
                <span
                  className="text-[12px] truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {currentTrack.name}
                </span>
              )}
            </div>
            <p
              className="text-[11.5px] tabular-nums mt-0.5"
              style={{ color: "var(--text-tertiary)" }}
            >
              剩 {remainingCount} 首歌曲
            </p>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            {!rolledUp && queue.length > 0 && (
              <button
                type="button"
                onClick={clearQueue}
                className="am-pressable px-2.5 h-7 rounded-full text-[12px] font-medium hover:bg-[var(--lg-inset-bg)] flex items-center gap-1 cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setRolledUp((v) => !v)}
              aria-label={rolledUp ? "展开待播清单" : "向上收起待播清单"}
              title={rolledUp ? "向下展开" : "向上收起"}
              className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <ChevronUp
                className={`w-4 h-4 transition-transform duration-250 ${
                  rolledUp ? "rotate-180" : "rotate-0"
                }`}
              />
            </button>
            <button
              type="button"
              onClick={() => setQueueOpen(false)}
              aria-label="关闭待播清单"
              title="关闭"
              className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Collapsible Queue Body */}
        <div
          aria-hidden={rolledUp}
          className="flex-1 min-h-0 flex flex-col overflow-hidden transition-opacity duration-[var(--dur-base)] ease-[var(--ease-standard)]"
          style={{
            opacity: rolledUp ? 0 : 1,
            pointerEvents: rolledUp ? "none" : "auto",
          }}
        >
          <div
            ref={listRef}
            onScroll={(e) => {
              listScrollTopRef.current = e.currentTarget.scrollTop;
            }}
            data-at-top={listEdges.atTop ? "true" : "false"}
            data-at-bottom={listEdges.atBottom ? "true" : "false"}
            className="am-queue-mask flex-1 min-h-0 overflow-y-auto am-scroll am-scroll-compact pl-2.5 pr-1.5 mr-1 py-2.5 space-y-4"
          >
            {queue.length === 0 ? (
              <div
                className="py-16 text-center text-[13px]"
                style={{ color: "var(--text-tertiary)" }}
              >
                待播清单为空
              </div>
            ) : (
              <div className="space-y-0.5">
                {historyRows.length > 0 && (
                  <Fragment>
                    {historyRows.map(({ track, flipKey }) => (
                      <button
                        key={flipKey}
                        data-flip-key={flipKey}
                        type="button"
                        onClick={() => playTrackNow(track)}
                        className="am-pressable-subtle group w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-[10px] text-left cursor-pointer opacity-55 hover:opacity-100 hover:bg-[var(--bg-hover)] transition-colors duration-200"
                      >
                        <div className="am-cover-hairline relative w-8 h-8 rounded-[6px] overflow-hidden shrink-0 bg-[var(--bg-card)]">
                          <img
                            src={resizeCover(track.album.picUrl, 80)}
                            alt=""
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          {/* Explicit leading keeps the row on a whole pixel so
                              the divider below lands on the pixel grid. */}
                          <div
                            className="text-[12.5px] leading-[18px] font-medium truncate"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {track.name}
                          </div>
                          <div
                            className="text-[11px] leading-[16px] truncate mt-0.5"
                            style={{ color: "var(--text-secondary)" }}
                          >
                            {track.artists.map((a) => a.name).join(" / ")}
                          </div>
                        </div>
                      </button>
                    ))}
                    <div
                      aria-hidden
                      data-queue-divider="history"
                      className={QUEUE_DIVIDER_CLASS}
                      style={{ backgroundColor: "var(--border-subtle)" }}
                    />
                  </Fragment>
                )}
                {queueRows.map(({ track, idx, flipKey }) => (
                  <Fragment key={flipKey}>
                    {renderRow(track, idx, idx === currentIndex, flipKey)}
                    {userBlockDivider(idx - currentIndex) && (
                      <div
                        aria-hidden
                        data-queue-divider="inserted"
                        className={QUEUE_DIVIDER_CLASS}
                        style={{ backgroundColor: "var(--border-subtle)" }}
                      />
                    )}
                  </Fragment>
                ))}
              </div>
            )}
          </div>

          {/* Bottom Roll-Up Handle Strip */}
          <button
            type="button"
            onClick={() => setRolledUp(true)}
            aria-label="向上收起待播清单"
            title="向上收起"
            className="group h-6 w-full shrink-0 flex items-center justify-center cursor-pointer"
          >
            <span
              className="block w-10 h-1 rounded-full opacity-35 group-hover:opacity-75 group-hover:w-12 transition-[width,opacity] duration-150"
              style={{ backgroundColor: "var(--text-secondary)" }}
            />
          </button>
        </div>
      </LiquidGlass>
    </aside>
  );
}
