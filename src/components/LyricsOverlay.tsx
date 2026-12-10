import { useEffect, useMemo, useRef } from "react";
import {
  ChevronDown,
  Heart,
  Loader2,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { formatSeconds, resizeCover } from "../lib/format";
import { findActiveLyricIndex } from "../lib/lyrics";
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

export function LyricsOverlay() {
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const setLyricsOpen = useUiStore((s) => s.setLyricsOpen);
  const setAddToPlaylistTrack = useUiStore((s) => s.setAddToPlaylistTrack);
  const setRoute = useUiStore((s) => s.setRoute);
  const showLyricTranslation = useUiStore(
    (s) => s.settings.showLyricTranslation,
  );
  const updateSettings = useUiStore((s) => s.updateSettings);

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
  const hasTranslation = useMemo(
    () => lyrics.some((l) => Boolean(l.translation)),
    [lyrics],
  );

  return (
    <div
      className="fixed inset-0 z-50 overflow-hidden bg-[#101014] text-white select-none flex flex-col"
      style={{ colorScheme: "dark" }}
    >
      {/* Dynamic Blurred Album Art Backdrop (isolated GPU layer) */}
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

      {/* Top Drag Bar + Clickable Album + Close Button */}
      <div
        data-tauri-drag-region
        className="relative z-10 h-14 px-6 flex items-center justify-between shrink-0"
      >
        {track.album.id > 0 ? (
          <button
            type="button"
            onClick={() => setRoute({ kind: "album", id: track.album.id })}
            className="text-[13px] font-medium text-white/65 hover:text-white truncate transition-colors duration-150 cursor-pointer"
          >
            {track.album.name}
          </button>
        ) : (
          <div className="text-[13px] font-medium text-white/60 truncate">
            {track.album.name}
          </div>
        )}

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
        {/* Left: Artwork & Native Apple Music Player Controls */}
        <div className="w-[344px] shrink-0 flex flex-col">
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
              <div className="text-[15px] text-white/70 truncate mt-0.5">
                <ArtistLinks
                  artists={track.artists}
                  linkClassName="hover:text-white cursor-pointer transition-colors duration-150"
                />
              </div>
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

          {/* Apple Music Capsule Scrubber */}
          <div className="mb-5">
            <AmSlider
              value={currentTime}
              max={duration || 100}
              step={0.25}
              ariaLabel="播放进度"
              variant="overlay"
              onChange={(val) => seekTo(val)}
            />
            <div className="flex justify-between text-[11.5px] text-white/55 tabular-nums mt-0.5">
              <span>{formatSeconds(currentTime)}</span>
              <span>-{formatSeconds(Math.max(0, duration - currentTime))}</span>
            </div>
          </div>

          {/* Native Apple Music SF Symbols Transport (standalone bare glyphs) */}
          <div className="flex items-center justify-between px-4 mb-6">
            <button
              type="button"
              onClick={cyclePlayMode}
              aria-label="切换播放模式"
              className="w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/12 transition-colors duration-150"
              style={{
                color: playMode === "order" ? "rgba(255,255,255,0.62)" : "#fa2d48",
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

            <div className="flex items-center gap-7">
              <button
                type="button"
                onClick={prevTrack}
                aria-label="上一首"
                className="w-11 h-11 rounded-full flex items-center justify-center text-white/92 hover:bg-white/12 active:scale-90 transition-[background-color,transform] duration-150"
              >
                <AmBackwardIcon className="w-8 h-6" />
              </button>

              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? "暂停" : "播放"}
                className="w-12 h-12 rounded-full flex items-center justify-center text-white hover:bg-white/12 active:scale-90 transition-[background-color,transform] duration-150"
              >
                {isPlaying ? (
                  <AmPauseIcon className="w-8 h-8" />
                ) : (
                  <AmPlayIcon className="w-8 h-8" />
                )}
              </button>

              <button
                type="button"
                onClick={() => void nextTrack(false)}
                aria-label="下一首"
                className="w-11 h-11 rounded-full flex items-center justify-center text-white/92 hover:bg-white/12 active:scale-90 transition-[background-color,transform] duration-150"
              >
                <AmForwardIcon className="w-8 h-6" />
              </button>
            </div>

            <button
              type="button"
              onClick={() =>
                void updateSettings({
                  showLyricTranslation: !showLyricTranslation,
                })
              }
              title={
                showLyricTranslation ? "隐藏歌词翻译" : "显示歌词翻译"
              }
              aria-label={
                showLyricTranslation ? "隐藏歌词翻译" : "显示歌词翻译"
              }
              aria-pressed={showLyricTranslation}
              className={`w-9 h-9 rounded-full flex items-center justify-center text-[13px] font-semibold transition-colors duration-150 ${
                showLyricTranslation
                  ? "bg-white/22 text-white"
                  : "text-white/48 hover:bg-white/12 hover:text-white/85"
              } ${!hasTranslation ? "opacity-45" : ""}`}
            >
              译
            </button>
          </div>

          {/* Apple Music Volume Bar bookended by low/high speaker icons */}
          <div className="flex items-center gap-3 px-1">
            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? "取消静音" : "静音"}
              className="text-white/55 hover:text-white transition-colors duration-150 shrink-0"
            >
              {muted || volume === 0 ? (
                <VolumeX className="w-4 h-4" />
              ) : (
                <Volume1 className="w-4 h-4" />
              )}
            </button>
            <AmSlider
              value={muted ? 0 : volume}
              max={1}
              step={0.005}
              ariaLabel="音量"
              variant="overlay"
              onChange={(val) => setVolume(val)}
              className="flex-1"
            />
            <button
              type="button"
              onClick={() => setVolume(1)}
              aria-label="最大音量"
              className="text-white/55 hover:text-white transition-colors duration-150 shrink-0"
            >
              <Volume2 className="w-4 h-4" />
            </button>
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
                    {showLyricTranslation && line.translation && (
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
