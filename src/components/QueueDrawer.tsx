import { Trash2, X } from "lucide-react";
import { resizeCover } from "../lib/format";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import { ArtistLinks } from "./ArtistLinks";

export function QueueDrawer() {
  const queueOpen = useUiStore((s) => s.queueOpen);
  const setQueueOpen = useUiStore((s) => s.setQueueOpen);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);
  const clearQueue = usePlayerStore((s) => s.clearQueue);

  if (!queueOpen) return null;

  return (
    <aside
      aria-label="待播清单"
      className="fixed top-10 right-0 bottom-[78px] w-[340px] am-glass z-40 flex flex-col shadow-2xl"
      style={{ borderLeft: "1px solid var(--border-subtle)" }}
    >
      <div
        className="px-4 py-3.5 flex items-center justify-between shrink-0"
        style={{ borderBottom: "1px solid var(--border-subtle)" }}
      >
        <div>
          <h2 className="text-[15px] font-semibold">待播清单</h2>
          <p
            className="text-[12px] tabular-nums"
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
              className="px-2 py-1 rounded-md text-[12px] hover:bg-[var(--bg-hover)] transition-colors duration-150 flex items-center gap-1"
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
            className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors duration-150"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto am-scroll p-2 space-y-0.5">
        {queue.length === 0 ? (
          <div
            className="py-16 text-center text-[13px]"
            style={{ color: "var(--text-tertiary)" }}
          >
            待播清单为空
          </div>
        ) : (
          queue.map((track, idx) => {
            const active = idx === currentIndex;
            return (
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
                className={`group flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors duration-150 ${
                  active ? "bg-[var(--bg-active)]" : "hover:bg-[var(--bg-hover)]"
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0 flex-1 text-left">
                  <button
                    type="button"
                    onClick={() => selectQueueIndex(idx)}
                    aria-label={`播放 ${track.name}`}
                    className="shrink-0"
                  >
                    <img
                      src={resizeCover(track.album.picUrl, 96)}
                      alt=""
                      className="w-9 h-9 rounded-[5px] object-cover bg-[var(--bg-card)]"
                    />
                  </button>
                  <div className="min-w-0 flex-1">
                    <button
                      type="button"
                      onClick={() => selectQueueIndex(idx)}
                      className="block max-w-full text-[13px] font-medium truncate text-left"
                      style={{
                        color: active ? "var(--accent)" : "var(--text-primary)",
                      }}
                    >
                      {track.name}
                    </button>
                    <div
                      className="text-[11.5px] truncate"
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
                  className="p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-[var(--bg-hover)] transition-opacity duration-150"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
