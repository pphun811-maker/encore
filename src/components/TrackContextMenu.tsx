import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Copy,
  Disc3,
  Heart,
  ListPlus,
  Plus,
  Trash2,
  UserRound,
} from "lucide-react";
import { formatArtists, resizeCover } from "../lib/format";
import { isLocalTrack } from "../lib/track";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import { AmPlayIcon } from "./AppleMusicIcons";
import { LiquidGlass } from "./LiquidGlass";

export function TrackContextMenu() {
  const menu = useUiStore((s) => s.contextMenu);
  const closeTrackMenu = useUiStore((s) => s.closeTrackMenu);
  const setRoute = useUiStore((s) => s.setRoute);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const showToast = useUiStore((s) => s.showToast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);

  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);
  const playTrackAfterCurrent = usePlayerStore(
    (s) => s.playTrackAfterCurrent,
  );
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{
    left: number;
    top: number;
    origin: string;
  }>({
    left: -9999,
    top: -9999,
    origin: "top left",
  });

  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    const width = el?.offsetWidth ?? 236;
    const height = el?.offsetHeight ?? 340;
    const margin = 12;

    const flipX = menu.x + width + margin > window.innerWidth;
    const flipY = menu.y + height + margin > window.innerHeight;

    const left = Math.min(
      Math.max(margin, flipX ? menu.x - width : menu.x),
      Math.max(margin, window.innerWidth - width - margin),
    );
    const top = Math.min(
      Math.max(margin, flipY ? menu.y - height : menu.y),
      Math.max(margin, window.innerHeight - height - margin),
    );
    const origin = `${flipY ? "bottom" : "top"} ${flipX ? "right" : "left"}`;
    setPos({ left, top, origin });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeTrackMenu();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeTrackMenu();
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const items = Array.from(
          menuRef.current?.querySelectorAll<HTMLButtonElement>(
            '[role="menuitem"]',
          ) ?? [],
        );
        if (items.length === 0) return;
        const curIdx = items.indexOf(
          document.activeElement as HTMLButtonElement,
        );
        const nextIdx =
          e.key === "ArrowDown"
            ? (curIdx + 1) % items.length
            : (curIdx - 1 + items.length) % items.length;
        items[nextIdx]?.focus();
      }
    };
    const handleDismiss = () => closeTrackMenu();

    window.addEventListener("pointerdown", handlePointerDown, true);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("scroll", handleDismiss, true);
    window.addEventListener("blur", handleDismiss);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown, true);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("scroll", handleDismiss, true);
      window.removeEventListener("blur", handleDismiss);
    };
  }, [menu, closeTrackMenu]);

  if (!menu) return null;

  const { track, tracks, trackIndex, queueIndex, playbackMode } = menu;
  const local = isLocalTrack(track);
  const liked = !local && likedIds.has(track.id);
  const clickableArtists = local
    ? []
    : track.artists.filter((a) => a.id > 0);

  const itemClass =
    "am-pressable w-full flex items-center gap-2.5 px-2.5 h-[32px] rounded-[14px] text-[13px] font-medium text-left hover:bg-[var(--lg-inset-bg-hover)] focus:bg-[var(--lg-inset-bg-hover)] cursor-pointer";

  const handlePlayNow = () => {
    if (queueIndex !== undefined) {
      selectQueueIndex(queueIndex);
    } else if (playbackMode === "insert-next") {
      playTrackAfterCurrent(track);
    } else if (tracks && trackIndex !== undefined) {
      playTrackList(tracks, trackIndex, false);
    } else {
      playTrackList([track], 0, false);
    }
    closeTrackMenu();
  };

  const handleCopy = () => {
    const text = `${track.name} - ${formatArtists(track)}`;
    void navigator.clipboard
      ?.writeText(text)
      .then(() => showToast("已复制歌名与艺人"))
      .catch(() => showToast("复制失败"));
    closeTrackMenu();
  };

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="歌曲操作菜单"
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[70] min-w-[232px] max-w-[272px] select-none am-menu-pop"
      style={{
        left: pos.left,
        top: pos.top,
        transformOrigin: pos.origin,
      }}
    >
      <LiquidGlass
        variant="menu"
        radius={16}
        optics={{ blur: 4 }}
        reducedTransparency={reducedTransparency}
        className="w-full"
      >
        <div className="p-1.5" style={{ color: "var(--text-primary)" }}>
          {/* Native Apple Music Track Mini Header */}
          <div className="flex items-center gap-2.5 px-2 py-1.5 mb-1">
            <img
              src={resizeCover(track.album.picUrl, 80)}
              alt=""
              className="w-8 h-8 rounded-[10px] object-cover shrink-0 bg-[var(--bg-card)] shadow-sm"
            />
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] font-semibold truncate leading-tight">
                {track.name}
              </div>
              <div
                className="text-[11px] truncate mt-0.5"
                style={{ color: "var(--text-secondary)" }}
              >
                {formatArtists(track)}
              </div>
            </div>
          </div>

          <div
            className="mx-1.5 mb-1 h-px"
            style={{ backgroundColor: "var(--border-subtle)" }}
          />

          <button
            type="button"
            role="menuitem"
            onClick={handlePlayNow}
            className={itemClass}
          >
            <AmPlayIcon className="w-3.5 h-3.5 shrink-0" />
            <span>立即播放</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              playNextInQueue(track);
              closeTrackMenu();
            }}
            className={itemClass}
          >
            <ListPlus className="w-4 h-4 shrink-0" />
            <span>下一首播放</span>
          </button>

          {!local && (
            <div
              className="my-1 mx-1.5 h-px"
              style={{ backgroundColor: "var(--border-subtle)" }}
            />
          )}

          {!local && (
            <>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  void toggleLike(track.id);
                  closeTrackMenu();
                }}
                className={itemClass}
              >
                <Heart
                  className="w-4 h-4 shrink-0"
                  fill={liked ? "currentColor" : "none"}
                  style={{ color: liked ? "var(--accent)" : undefined }}
                />
                <span>{liked ? "取消喜欢" : "我喜欢"}</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setAddToPlaylistTrack(track);
                  closeTrackMenu();
                }}
                className={itemClass}
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>收藏到歌单</span>
              </button>
            </>
          )}

          {(clickableArtists.length > 0 || track.album.id > 0) && (
            <>
              <div
                className="my-1 mx-1.5 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />
              {clickableArtists.slice(0, 3).map((artist) => (
                <button
                  key={artist.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setRoute({ kind: "artist", id: artist.id });
                    closeTrackMenu();
                  }}
                  className={itemClass}
                >
                  <UserRound className="w-4 h-4 shrink-0" />
                  <span className="truncate">
                    {clickableArtists.length > 1
                      ? `艺人：${artist.name}`
                      : `查看艺人：${artist.name}`}
                  </span>
                </button>
              ))}
              {track.album.id > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setRoute({ kind: "album", id: track.album.id });
                    closeTrackMenu();
                  }}
                  className={itemClass}
                >
                  <Disc3 className="w-4 h-4 shrink-0" />
                  <span className="truncate">查看专辑：{track.album.name}</span>
                </button>
              )}
            </>
          )}

          <div
            className="my-1 mx-1.5 h-px"
            style={{ backgroundColor: "var(--border-subtle)" }}
          />

          <button
            type="button"
            role="menuitem"
            onClick={handleCopy}
            className={itemClass}
          >
            <Copy className="w-4 h-4 shrink-0" />
            <span>复制歌名与艺人</span>
          </button>

          {queueIndex !== undefined && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                removeFromQueue(queueIndex);
                closeTrackMenu();
              }}
              className={itemClass}
              style={{ color: "var(--accent)" }}
            >
              <Trash2 className="w-4 h-4 shrink-0" />
              <span>从待播清单移除</span>
            </button>
          )}
        </div>
      </LiquidGlass>
    </div>
  );
}
