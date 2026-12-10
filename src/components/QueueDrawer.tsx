import { useEffect, useState } from "react";
import { Trash2, X } from "lucide-react";
import { resizeCover } from "../lib/format";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { Track } from "../types/music";
import { AmPauseIcon, AmPlayIcon } from "./AppleMusicIcons";
import { ArtistLinks } from "./ArtistLinks";
import { LiquidGlass } from "./LiquidGlass";

export function QueueDrawer() {
  const queueOpen = useUiStore((s) => s.queueOpen);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (queueOpen) {
      setMounted(true);
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setVisible(true));
      });
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    const timer = window.setTimeout(() => setMounted(false), 240);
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

  if (!mounted) return null;

  const currentTrack = queue[currentIndex] ?? null;
  const upcoming = queue
    .map((track, idx) => ({ track, idx }))
    .filter(({ idx }) => idx > currentIndex);
  const earlier = queue
    .map((track, idx) => ({ track, idx }))
    .filter(({ idx }) => idx < currentIndex);

  const renderRow = (track: Track, idx: number, active: boolean) => (
    <div
      key={`${track.id}-${idx}`}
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
      className={`group flex items-center gap-2.5 px-2.5 py-2 rounded-[11px] transition-colors duration-150 ${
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
          aria-label={active && isPlaying ? `暂停 ${track.name}` : `播放 ${track.name}`}
          className="am-pressable relative w-10 h-10 rounded-[7px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-sm cursor-pointer"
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
            className="block max-w-full text-[13px] font-semibold truncate text-left cursor-pointer leading-snug"
            style={{
              color: active ? "var(--accent)" : "var(--text-primary)",
            }}
          >
            {track.name}
          </button>
          <div
            className="text-[11.5px] truncate mt-0.5"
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
      className="absolute top-[60px] right-3 bottom-[98px] w-[346px] z-40 select-none transition-[opacity,transform] duration-240"
      style={{
        opacity: visible ? 1 : 0,
        transform: visible
          ? "translateX(0) scale(1)"
          : "translateX(20px) scale(0.98)",
        transitionTimingFunction: "var(--ease-apple)",
      }}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        className="h-full w-full"
      >
        <div
          className="px-4 py-3.5 flex items-center justify-between shrink-0"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <div>
            <h2 className="text-[15.5px] font-bold tracking-[-0.02em]">
              待播清单
            </h2>
            <p
              className="text-[11.5px] tabular-nums mt-0.5"
              style={{ color: "var(--text-tertiary)" }}
            >
              共 {queue.length} 首歌曲
            </p>
          </div>

          <div className="flex items-center gap-1">
            {queue.length > 0 && (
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
              onClick={() => setQueueOpen(false)}
              aria-label="关闭待播清单"
              className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto am-scroll p-2.5 space-y-4">
          {queue.length === 0 ? (
            <div
              className="py-16 text-center text-[13px]"
              style={{ color: "var(--text-tertiary)" }}
            >
              待播清单为空
            </div>
          ) : (
            <>
              {currentTrack && (
                <div className="space-y-1.5">
                  <div
                    className="px-2 text-[11.5px] font-semibold"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    正在播放
                  </div>
                  {renderRow(currentTrack, currentIndex, true)}
                </div>
              )}

              {upcoming.length > 0 && (
                <div className="space-y-1">
                  <div
                    className="px-2 text-[11.5px] font-semibold flex items-center justify-between"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    <span>接下来播放</span>
                    <span className="tabular-nums">{upcoming.length} 首</span>
                  </div>
                  <div className="space-y-0.5">
                    {upcoming.map(({ track, idx }) => renderRow(track, idx, false))}
                  </div>
                </div>
              )}

              {earlier.length > 0 && (
                <div className="space-y-1">
                  <div
                    className="px-2 text-[11.5px] font-semibold flex items-center justify-between"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    <span>历史队列</span>
                    <span className="tabular-nums">{earlier.length} 首</span>
                  </div>
                  <div className="space-y-0.5">
                    {earlier.map(({ track, idx }) => renderRow(track, idx, false))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </LiquidGlass>
    </aside>
  );
}
