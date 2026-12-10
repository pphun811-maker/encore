import {
  Heart,
  ListMusic,
  Loader2,
  Maximize2,
  MessageSquareQuote,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  ThumbsDown,
  Volume2,
  VolumeX,
} from "lucide-react";
import { AUDIO_LEVEL_LABELS, formatSeconds, resizeCover } from "../lib/format";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import { AmSlider } from "./AmSlider";
import {
  AmBackwardIcon,
  AmForwardIcon,
  AmPauseIcon,
  AmPlayIcon,
} from "./AppleMusicIcons";
import { ArtistLinks } from "./ArtistLinks";

export function PlayerBar() {
  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const fmMode = usePlayerStore((s) => s.fmMode);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);
  const trashCurrentFm = usePlayerStore((s) => s.trashCurrentFm);

  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);

  const audioLevel = useUiStore((s) => s.settings.audioLevel);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const toggleLyrics = useUiStore((s) => s.toggleLyrics);
  const queueOpen = useUiStore((s) => s.queueOpen);
  const toggleQueue = useUiStore((s) => s.toggleQueue);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);

  const track = queue[currentIndex] ?? null;
  const liked = track ? likedIds.has(track.id) : false;

  return (
    <footer
      className="h-[78px] shrink-0 am-glass px-5 flex items-center justify-between gap-4 select-none relative z-30"
      style={{ borderTop: "1px solid var(--border-subtle)" }}
    >
      {/* Left: Track Info */}
      <div className="w-[30%] min-w-[220px] flex items-center gap-3">
        {track ? (
          <>
            <button
              type="button"
              onClick={toggleLyrics}
              aria-label="展开全屏歌词"
              className="group relative w-12 h-12 rounded-[8px] overflow-hidden shrink-0 shadow-sm bg-[var(--bg-card)]"
            >
              <img
                src={resizeCover(track.album.picUrl, 160)}
                alt={track.name}
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-black/45 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center">
                <Maximize2 className="w-4 h-4 text-white" />
              </div>
            </button>

            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={toggleLyrics}
                className="block text-[13.5px] font-semibold truncate max-w-full hover:text-[var(--accent)] transition-colors duration-150 text-left cursor-pointer"
              >
                {track.name}
              </button>
              <div
                className="text-[12px] truncate"
                style={{ color: "var(--text-secondary)" }}
              >
                <ArtistLinks artists={track.artists} />
              </div>
            </div>

            <button
              type="button"
              onClick={() => void toggleLike(track.id)}
              aria-label={liked ? "取消喜欢" : "喜欢"}
              className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors duration-150 shrink-0"
              style={{
                color: liked ? "var(--accent)" : "var(--text-secondary)",
              }}
            >
              <Heart className="w-4 h-4" fill={liked ? "currentColor" : "none"} />
            </button>

            <button
              type="button"
              onClick={() => setAddToPlaylistTrack(track)}
              aria-label="收藏到歌单"
              title="收藏到歌单"
              className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors duration-150 shrink-0"
              style={{ color: "var(--text-secondary)" }}
            >
              <Plus className="w-4 h-4" />
            </button>
          </>
        ) : (
          <div
            className="text-[13px]"
            style={{ color: "var(--text-tertiary)" }}
          >
            暂未播放歌曲
          </div>
        )}
      </div>

      {/* Center: Native Apple Music Transport + Capsule Scrubber */}
      <div className="flex-1 max-w-[520px] flex flex-col items-center gap-1">
        <div className="flex items-center gap-4">
          {fmMode ? (
            <button
              type="button"
              onClick={() => void trashCurrentFm()}
              disabled={!track}
              title="不喜欢并跳过"
              aria-label="不喜欢并跳过"
              className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors duration-150 disabled:opacity-35"
              style={{ color: "var(--text-secondary)" }}
            >
              <ThumbsDown className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={cyclePlayMode}
              title={
                playMode === "order"
                  ? "列表循环"
                  : playMode === "shuffle"
                    ? "随机播放"
                    : "单曲循环"
              }
              aria-label="切换播放模式"
              className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors duration-150"
              style={{
                color:
                  playMode === "order"
                    ? "var(--text-secondary)"
                    : "var(--accent)",
              }}
            >
              {playMode === "shuffle" ? (
                <Shuffle className="w-4 h-4" />
              ) : playMode === "loop-one" ? (
                <Repeat1 className="w-4 h-4" />
              ) : (
                <Repeat className="w-4 h-4" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={prevTrack}
            disabled={!track}
            aria-label="上一首"
            className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] active:scale-92 transition-[background-color,transform] duration-150 disabled:opacity-35"
          >
            <AmBackwardIcon className="w-6 h-5" />
          </button>

          <button
            type="button"
            onClick={togglePlay}
            disabled={!track}
            aria-label={isPlaying ? "暂停" : "播放"}
            className="w-10 h-10 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] active:scale-92 transition-[background-color,transform] duration-150 disabled:opacity-35"
            style={{ color: "var(--text-primary)" }}
          >
            {isBuffering && isPlaying ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : isPlaying ? (
              <AmPauseIcon className="w-6 h-6" />
            ) : (
              <AmPlayIcon className="w-6 h-6" />
            )}
          </button>

          <button
            type="button"
            onClick={() => void nextTrack(false)}
            disabled={!track}
            aria-label="下一首"
            className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] active:scale-92 transition-[background-color,transform] duration-150 disabled:opacity-35"
          >
            <AmForwardIcon className="w-6 h-5" />
          </button>

          <button
            type="button"
            onClick={toggleLyrics}
            disabled={!track}
            aria-label="歌词"
            title="沉浸歌词"
            className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors duration-150 disabled:opacity-35"
            style={{
              color: lyricsOpen ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            <MessageSquareQuote className="w-4 h-4" />
          </button>
        </div>

        {/* Capsule Scrubber */}
        <div className="w-full flex items-center gap-2.5">
          <span
            className="text-[11px] tabular-nums w-9 text-right"
            style={{ color: "var(--text-tertiary)" }}
          >
            {formatSeconds(currentTime)}
          </span>
          <AmSlider
            value={currentTime}
            max={duration || 100}
            step={0.25}
            disabled={!track}
            ariaLabel="播放进度"
            variant="theme"
            tone="accent"
            onChange={(val) => seekTo(val)}
            className="flex-1"
          />
          <span
            className="text-[11px] tabular-nums w-9"
            style={{ color: "var(--text-tertiary)" }}
          >
            {formatSeconds(duration)}
          </span>
        </div>
      </div>

      {/* Right: Quality, Queue, Volume */}
      <div className="w-[26%] min-w-[200px] flex items-center justify-end gap-2.5">
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title="切换音质"
          className="px-2 py-0.5 rounded-md text-[11.5px] font-medium hover:bg-[var(--bg-hover)] transition-colors duration-150"
          style={{
            color: "var(--text-secondary)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {AUDIO_LEVEL_LABELS[audioLevel].short}
        </button>

        <button
          type="button"
          onClick={toggleQueue}
          aria-label="待播清单"
          title="待播清单"
          className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] transition-colors duration-150"
          style={{
            color: queueOpen ? "var(--accent)" : "var(--text-secondary)",
          }}
        >
          <ListMusic className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 w-[116px]">
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? "取消静音" : "静音"}
            className="p-1 rounded-md hover:bg-[var(--bg-hover)] transition-colors duration-150 shrink-0"
            style={{ color: "var(--text-secondary)" }}
          >
            {muted || volume === 0 ? (
              <VolumeX className="w-4 h-4" />
            ) : (
              <Volume2 className="w-4 h-4" />
            )}
          </button>
          <AmSlider
            value={muted ? 0 : volume}
            max={1}
            step={0.005}
            ariaLabel="音量"
            variant="theme"
            tone="neutral"
            onChange={(val) => setVolume(val)}
            className="flex-1"
          />
        </div>
      </div>
    </footer>
  );
}
