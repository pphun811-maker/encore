import { useState, type WheelEvent } from "react";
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
import {
  AUDIO_LEVEL_LABELS,
  formatSeconds,
  resizeCover,
} from "../lib/format";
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
import { LiquidGlass } from "./LiquidGlass";

function PlayerScrubber({ disabled }: { disabled: boolean }) {
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);
  const displayTime = scrubPreview ?? currentTime;

  return (
    <div className="w-full flex items-center gap-2">
      <span
        className="text-[11px] tabular-nums w-9 text-right"
        style={{ color: "var(--text-tertiary)" }}
      >
        {formatSeconds(displayTime)}
      </span>
      <AmSlider
        value={displayTime}
        max={duration || 100}
        step={0.25}
        disabled={disabled}
        ariaLabel="播放进度"
        variant="theme"
        tone="accent"
        commitOnRelease
        formatTooltip={formatSeconds}
        onPreviewChange={setScrubPreview}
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
  );
}

export function PlayerBar() {
  const track = usePlayerStore((s) => s.queue[s.currentIndex] ?? null);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isBuffering = usePlayerStore((s) => s.isBuffering);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const fmMode = usePlayerStore((s) => s.fmMode);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);
  const trashCurrentFm = usePlayerStore((s) => s.trashCurrentFm);

  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);

  const audioLevel = useUiStore((s) => s.settings.audioLevel);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const toggleLyrics = useUiStore((s) => s.toggleLyrics);
  const queueOpen = useUiStore((s) => s.queueOpen);
  const toggleQueue = useUiStore((s) => s.toggleQueue);
  const setSettingsOpen = useUiStore((s) => s.setSettingsOpen);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);

  const [heartPopKey, setHeartPopKey] = useState(0);

  const liked = track ? likedIds.has(track.id) : false;

  const handleToggleLike = () => {
    if (!track) return;
    setHeartPopKey((k) => k + 1);
    void toggleLike(track.id);
  };

  const handleVolumeWheel = (e: WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.05 : -0.05;
    const base = muted ? 0 : volume;
    setVolume(Math.max(0, Math.min(1, Number((base + step).toFixed(2)))));
  };

  return (
    <footer className="absolute bottom-3.5 left-1/2 -translate-x-1/2 w-[min(calc(100%-36px),900px)] z-30 select-none">
      <LiquidGlass
        variant="dock"
        radius={24}
        reducedTransparency={reducedTransparency}
        className="w-full"
      >
        <div className="h-[72px] px-4 flex items-center justify-between gap-4">
          {/* Left: Artwork + Track Info + Like/Add */}
          <div className="w-[31%] min-w-[196px] flex items-center gap-3">
            {track ? (
              <>
                <button
                  type="button"
                  onClick={toggleLyrics}
                  aria-label="展开全屏歌词"
                  className="am-pressable group relative w-[48px] h-[48px] rounded-[10px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_6px_16px_-4px_rgba(0,0,0,0.32)] cursor-pointer"
                >
                  <img
                    src={resizeCover(track.album.picUrl, 160)}
                    alt={track.name}
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center">
                    <Maximize2 className="w-4 h-4 text-white" />
                  </div>
                </button>

                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={toggleLyrics}
                    className="block text-[13.5px] font-semibold tracking-[-0.01em] truncate max-w-full hover:text-[var(--accent)] transition-colors duration-150 text-left cursor-pointer leading-snug"
                  >
                    {track.name}
                  </button>
                  <div
                    className="text-[12px] truncate mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <ArtistLinks artists={track.artists} />
                  </div>
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={handleToggleLike}
                    aria-label={liked ? "取消喜欢" : "喜欢"}
                    className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
                    style={{
                      color: liked ? "var(--accent)" : "var(--text-secondary)",
                    }}
                  >
                    <Heart
                      key={heartPopKey}
                      className={`w-4 h-4 ${heartPopKey > 0 ? "am-heart-pop" : ""}`}
                      fill={liked ? "currentColor" : "none"}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => setAddToPlaylistTrack(track)}
                    aria-label="收藏到歌单"
                    title="收藏到歌单"
                    className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </>
            ) : (
              <div className="flex items-center gap-3">
                <div
                  className="w-[46px] h-[46px] rounded-[10px] shrink-0 flex items-center justify-center"
                  style={{
                    backgroundColor: "var(--lg-inset-bg)",
                    border: "1px solid var(--lg-inset-border)",
                    color: "var(--text-tertiary)",
                  }}
                >
                  <ListMusic className="w-5 h-5 opacity-60" />
                </div>
                <div
                  className="text-[13px] font-medium"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  暂未播放歌曲
                </div>
              </div>
            )}
          </div>

          {/* Center: Native Apple Music Transport + Capsule Scrubber */}
          <div className="flex-1 min-w-[230px] max-w-[430px] flex flex-col items-center justify-center gap-0.5">
            <div className="flex items-center gap-3">
              {fmMode ? (
                <button
                  type="button"
                  onClick={() => void trashCurrentFm()}
                  disabled={!track}
                  title="不喜欢并跳过"
                  aria-label="不喜欢并跳过"
                  className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <ThumbsDown className="w-3.5 h-3.5" />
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
                  className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
                  style={{
                    color:
                      playMode === "order"
                        ? "var(--text-secondary)"
                        : "var(--accent)",
                  }}
                >
                  {playMode === "shuffle" ? (
                    <Shuffle className="w-3.5 h-3.5" />
                  ) : playMode === "loop-one" ? (
                    <Repeat1 className="w-3.5 h-3.5" />
                  ) : (
                    <Repeat className="w-3.5 h-3.5" />
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={prevTrack}
                disabled={!track}
                aria-label="上一首"
                className="am-pressable w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer"
              >
                <AmBackwardIcon className="w-[22px] h-[18px]" />
              </button>

              <button
                type="button"
                onClick={togglePlay}
                disabled={!track}
                aria-label={isPlaying ? "暂停" : "播放"}
                className="am-pressable w-9 h-9 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer"
                style={{ color: "var(--text-primary)" }}
              >
                {isBuffering && isPlaying ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isPlaying ? (
                  <AmPauseIcon className="w-[22px] h-[22px]" />
                ) : (
                  <AmPlayIcon className="w-[22px] h-[22px]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void nextTrack(false)}
                disabled={!track}
                aria-label="下一首"
                className="am-pressable w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer"
              >
                <AmForwardIcon className="w-[22px] h-[18px]" />
              </button>

              <button
                type="button"
                onClick={toggleLyrics}
                disabled={!track}
                aria-label="歌词"
                title="沉浸歌词"
                className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer"
                style={{
                  color: lyricsOpen ? "var(--accent)" : "var(--text-secondary)",
                  backgroundColor: lyricsOpen
                    ? "var(--lg-sidebar-active-bg)"
                    : undefined,
                }}
              >
                <MessageSquareQuote className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Capsule Scrubber isolated from PlayerBar renders */}
            <PlayerScrubber disabled={!track} />
          </div>

          {/* Right: Quality Pill, Queue Toggle, Wheel-enabled Volume */}
          <div className="w-[27%] min-w-[178px] flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              title="切换音质"
              className="am-pressable px-2.5 h-[24px] rounded-full text-[11px] font-semibold tracking-[-0.01em] hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer shrink-0"
              style={{
                color: "var(--text-secondary)",
                backgroundColor: "var(--lg-inset-bg)",
                border: "1px solid var(--lg-inset-border)",
              }}
            >
              {AUDIO_LEVEL_LABELS[audioLevel].short}
            </button>

            <button
              type="button"
              onClick={toggleQueue}
              aria-label="待播清单"
              title="待播清单"
              className="am-pressable w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer shrink-0"
              style={{
                color: queueOpen ? "var(--accent)" : "var(--text-secondary)",
                backgroundColor: queueOpen
                  ? "var(--lg-sidebar-active-bg)"
                  : undefined,
              }}
            >
              <ListMusic className="w-4 h-4" />
            </button>

            <div
              onWheel={handleVolumeWheel}
              title="滚动滚轮可微调音量"
              className="flex items-center gap-1.5 w-[108px]"
            >
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted ? "取消静音" : "静音"}
                className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer shrink-0"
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
        </div>
      </LiquidGlass>
    </footer>
  );
}
