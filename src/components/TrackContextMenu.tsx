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
import { formatArtists } from "../lib/format";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import { AmPlayIcon } from "./AppleMusicIcons";

export function TrackContextMenu() {
  const menu = useUiStore((s) => s.contextMenu);
  const closeTrackMenu = useUiStore((s) => s.closeTrackMenu);
  const setRoute = useUiStore((s) => s.setRoute);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const showToast = useUiStore((s) => s.showToast);

  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);

  const playTrackList = usePlayerStore((s) => s.playTrackList);
  const playNextInQueue = usePlayerStore((s) => s.playNextInQueue);
  const selectQueueIndex = usePlayerStore((s) => s.selectQueueIndex);
  const removeFromQueue = usePlayerStore((s) => s.removeFromQueue);

  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: -9999,
    top: -9999,
  });

  useLayoutEffect(() => {
    if (!menu) return;
    const el = menuRef.current;
    const width = el?.offsetWidth ?? 220;
    const height = el?.offsetHeight ?? 300;
    const margin = 10;
    const left = Math.min(
      Math.max(margin, menu.x),
      Math.max(margin, window.innerWidth - width - margin),
    );
    const top = Math.min(
      Math.max(margin, menu.y),
      Math.max(margin, window.innerHeight - height - margin),
    );
    setPos({ left, top });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        closeTrackMenu();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeTrackMenu();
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

  const { track, tracks, trackIndex, queueIndex } = menu;
  const liked = likedIds.has(track.id);
  const clickableArtists = track.artists.filter((a) => a.id > 0);

  const itemClass =
    "w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium text-left transition-colors duration-100 hover:bg-[var(--bg-hover)] cursor-pointer";

  const handlePlayNow = () => {
    if (queueIndex !== undefined) {
      selectQueueIndex(queueIndex);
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
      className="fixed z-[70] min-w-[216px] max-w-[260px] p-1.5 rounded-xl am-glass shadow-[0_18px_44px_-10px_rgba(0,0,0,0.42)] select-none"
      style={{
        left: pos.left,
        top: pos.top,
        border: "1px solid var(--border-subtle)",
        color: "var(--text-primary)",
      }}
    >
      <button type="button" role="menuitem" onClick={handlePlayNow} className={itemClass}>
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

      <div
        className="my-1 h-px"
        style={{ backgroundColor: "var(--border-subtle)" }}
      />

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

      {(clickableArtists.length > 0 || track.album.id > 0) && (
        <>
          <div
            className="my-1 h-px"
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
        className="my-1 h-px"
        style={{ backgroundColor: "var(--border-subtle)" }}
      />

      <button type="button" role="menuitem" onClick={handleCopy} className={itemClass}>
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
  );
}
