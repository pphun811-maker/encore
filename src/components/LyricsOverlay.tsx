import { useEffect, useMemo, useRef } from "react";
import {
  ChevronDown,
  Heart,
  Loader2,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { formatArtists, formatSeconds, resizeCover } from "../lib/format";
import { findActiveLyricIndex } from "../lib/lyrics";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";

export function LyricsOverlay() {
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const setLyricsOpen = useUiStore((s) => s.setLyricsOpen);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);

  const queue = usePlayerStore((s) => s.queue);
  const currentIndex = usePlayerStore((s) => s.currentIndex);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const currentTime = usePlayerStore((s) => s.currentTime);
  const duration = usePlayerStore((s) => s.duration);
  const volume = usePlayerStore((s) => s.volume);
  const muted = usePlayerStore((s) => s.muted);
  const playMode = usePlayerStore((s) => s.playMode);
  const lyrics = usePlayerStore((s) => s.lyrics);
  const lyricsLoading = usePlayerStore((s) => s.lyricsLoading);

  const togglePlay = usePlayerStore((s) => s.togglePlay);
  const nextTrack = usePlayerStore((s) => s.nextTrack);
  const prevTrack = usePlayerStore((s) => s.prevTrack);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const setVolume = usePlayerStore((s) => s.setVolume);
  const toggleMute = usePlayerStore((s) => s.toggleMute);
  const cyclePlayMode = usePlayerStore((s) => s.cyclePlayMode);

  const likedIds = useAuthStore((s) => s.likedIds);
  const toggleLike = useAuthStore((s) => s.toggleLike);

  const track = queue[currentIndex] ?? null;
  const activeIndex = useMemo(
    () => findActiveLyricIndex(lyrics, currentTime),
    [lyrics, currentTime],
  );

  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const userScrollingUntilRef = useRef(0);

  // Esc closes fullscreen lyrics
  useEffect(() => {
    if (!lyricsOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLyricsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lyricsOpen, setLyricsOpen]);

  // Smooth auto-scroll active line into vertical center
  useEffect(() => {
    if (!lyricsOpen || activeIndex < 0) return;
    if (Date.now() < userScrollingUntilRef.current) return;
    const el = lineRefs.current[activeIndex];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [activeIndex, lyricsOpen]);

  if (!lyricsOpen || !track) return null;

  const liked = likedIds.has(track.id);
  const coverLg = resizeCover(track.album.picUrl, 640);
  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const volumePct = muted ? 0 : Math.round(volume * 100);

  return (
    <div
      className="fixed inset-0 z-50 overflow-hidden bg-[#101014] text-white select-none flex flex-col"
      style={{ colorScheme: "dark" }}
    >
      {/* Dynamic Blurred Album Art Backdrop */}
      <div
        className="am-lyrics-backdrop"
        style={{ backgroundImage: coverLg ? `url(${coverLg})` : undefined }}
      />
      <div
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "radial-gradient(circle at 24% 48%, rgba(0,0,0,0.22) 0%, rgba(10,10,14,0.62) 100%)",
        }}
      />

      {/* Top Drag Bar + Close Button */}
      <div
        data-tauri-drag-region
        className="relative z-10 h-14 px-6 flex items-center justify-between shrink-0"
      >
        <div className="text-[13px] font-medium text-white/60 truncate">
          {track.album.name}
        </div>
        <button
          type="button"
          onClick={() => setLyricsOpen(false)}
          aria-label="收起沉浸歌词"
          className="w-9 h-9 rounded-full bg-white/12 hover:bg-white/20 transition-colors duration-150 flex items-center justify-center"
        >
          <ChevronDown className="w-5 h-5 text-white" />
        </button>
      </div>

      {/* Main Two-Column Apple Music Stage */}
      <div className="relative z-10 flex-1 min-h-0 max-w-[1160px] w-full mx-auto px-10 pb-10 flex items-center gap-14">
        {/* Left: Artwork & Player Controls */}
        <div className="w-[340px] shrink-0 flex flex-col">
          <div className="flex justify-center mb-7">
            <img
              src={coverLg}
              alt={track.name}
              className="w-[320px] h-[320px] rounded-[14px] object-cover shadow-[0_28px_60px_-14px_rgba(0,0,0,0.65)] transition-transform duration-500"
              style={{
                transform: isPlaying ? "scale(1)" : "scale(0.92)",
                transitionTimingFunction: "cubic-bezier(0.16, 1, 0.3, 1)",
              }}
            />
          </div>

          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="min-w-0 flex-1">
              <h1 className="text-[22px] font-bold tracking-[-0.02em] truncate">
                {track.name}
              </h1>
              <p className="text-[15px] text-white/68 truncate mt-0.5">
                {formatArtists(track)}
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0 pt-1">
              <button
                type="button"
                onClick={() => void toggleLike(track.id)}
                aria-label={liked ? "取消喜欢" : "喜欢"}
                className="p-2 rounded-full hover:bg-white/12 transition-colors duration-150"
                style={{ color: liked ? "#fa2d48" : "rgba(255,255,255,0.72)" }}
              >
                <Heart
                  className="w-5 h-5"
                  fill={liked ? "currentColor" : "none"}
                />
              </button>
              <button
                type="button"
                onClick={() => setAddToPlaylistTrack(track)}
                aria-label="收藏到歌单"
                className="p-2 rounded-full hover:bg-white/12 transition-colors duration-150 text-white/72"
              >
                <Plus className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Scrubber */}
          <div className="mb-5">
            <input
              type="range"
              min={0}
              max={duration || 100}
              step={0.25}
              value={Math.min(currentTime, duration || 100)}
              onChange={(e) => seekTo(Number(e.target.value))}
              aria-label="播放进度"
              className="am-slider w-full h-4"
              style={{
                background: `linear-gradient(to right, rgba(255,255,255,0.92) 0%, rgba(255,255,255,0.92) ${progress}%, rgba(255,255,255,0.22) ${progress}%, rgba(255,255,255,0.22) 100%)`,
                backgroundSize: "100% 4px",
                backgroundRepeat: "no-repeat",
                backgroundPosition: "center",
              }}
            />
            <div className="flex justify-between text-[11.5px] text-white/55 tabular-nums mt-0.5">
              <span>{formatSeconds(currentTime)}</span>
              <span>-{formatSeconds(Math.max(0, duration - currentTime))}</span>
            </div>
          </div>

          {/* Transport */}
          <div className="flex items-center justify-center gap-7 mb-5">
            <button
              type="button"
              onClick={cyclePlayMode}
              aria-label="切换播放模式"
              className="p-2 rounded-full hover:bg-white/12 transition-colors duration-150"
              style={{
                color: playMode === "order" ? "rgba(255,255,255,0.65)" : "#fa2d48",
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
            <button
              type="button"
              onClick={prevTrack}
              aria-label="上一首"
              className="p-2 rounded-full hover:bg-white/12 transition-colors duration-150"
            >
              <SkipBack className="w-6 h-6" fill="currentColor" />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? "暂停" : "播放"}
              className="w-13 h-13 rounded-full bg-white text-black flex items-center justify-center hover:scale-105 active:scale-95 transition-transform duration-150"
            >
              {isPlaying ? (
                <Pause className="w-6 h-6" fill="currentColor" />
              ) : (
                <Play className="w-6 h-6 ml-0.5" fill="currentColor" />
              )}
            </button>
            <button
              type="button"
              onClick={() => void nextTrack(false)}
              aria-label="下一首"
              className="p-2 rounded-full hover:bg-white/12 transition-colors duration-150"
            >
              <SkipForward className="w-6 h-6" fill="currentColor" />
            </button>
            <div className="w-8" />
          </div>

          {/* Volume */}
          <div className="flex items-center gap-2.5 px-2">
            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? "取消静音" : "静音"}
              className="text-white/65 hover:text-white transition-colors duration-150"
            >
              {muted || volume === 0 ? (
                <VolumeX className="w-4 h-4" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              onChange={(e) => setVolume(Number(e.target.value))}
              aria-label="音量"
              className="am-slider flex-1 h-4"
              style={{
                background: `linear-gradient(to right, rgba(255,255,255,0.85) 0%, rgba(255,255,255,0.85) ${volumePct}%, rgba(255,255,255,0.22) ${volumePct}%, rgba(255,255,255,0.22) 100%)`,
                backgroundSize: "100% 4px",
                backgroundRepeat: "no-repeat",
                backgroundPosition: "center",
              }}
            />
          </div>
        </div>

        {/* Right: Apple Music Kinetic Scrolling Lyrics */}
        <div
          onWheel={() => {
            userScrollingUntilRef.current = Date.now() + 4000;
          }}
          className="flex-1 min-w-0 h-full overflow-y-auto am-scroll am-lyrics-mask pr-4"
        >
          {lyricsLoading ? (
            <div className="h-full flex items-center justify-center text-white/60 gap-2">
              <Loader2 className="w-5 h-5 animate-spin" />
              <span className="text-[15px]">正在加载歌词…</span>
            </div>
          ) : lyrics.length === 0 ? (
            <div className="h-full flex items-center text-[24px] font-bold text-white/45">
              纯音乐，或暂未收录同步歌词
            </div>
          ) : (
            <div className="py-[32vh] flex flex-col gap-7">
              {lyrics.map((line, idx) => {
                const active = idx === activeIndex;
                return (
                  <button
                    key={`${line.time}-${idx}`}
                    ref={(el) => {
                      lineRefs.current[idx] = el;
                    }}
                    type="button"
                    onClick={() => {
                      userScrollingUntilRef.current = 0;
                      seekTo(line.time);
                    }}
                    className={`am-lyric-line text-left cursor-pointer ${
                      active ? "is-active" : ""
                    }`}
                  >
                    <div className="text-[28px] leading-[1.28] font-bold tracking-[-0.02em] text-white">
                      {line.text}
                    </div>
                    {line.translation && (
                      <div className="text-[16px] leading-[1.45] font-medium text-white/75 mt-1.5">
                        {line.translation}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
