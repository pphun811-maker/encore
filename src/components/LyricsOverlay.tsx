import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Heart,
  Loader2,
  Plus,
  Repeat,
  Repeat1,
  RotateCcw,
  Shuffle,
  Volume1,
  Volume2,
  VolumeX,
} from "lucide-react";
import { formatSeconds, resizeCover } from "../lib/format";
import { createSpring, type SpringController } from "../lib/liquid-glass.js";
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
import { FluidMeshBackdrop } from "./FluidMeshBackdrop";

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

  // Smooth open/close mount lifecycle (zero hard return-null pop, zero GPU cost when closed)
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);
  const [isBrowsing, setIsBrowsing] = useState(false);
  const [heartPopKey, setHeartPopKey] = useState(0);

  useEffect(() => {
    if (lyricsOpen && track) {
      setMounted(true);
      const raf = requestAnimationFrame(() => {
        requestAnimationFrame(() => setVisible(true));
      });
      return () => cancelAnimationFrame(raf);
    }
    setVisible(false);
    const timer = window.setTimeout(() => {
      setMounted(false);
      setIsBrowsing(false);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [lyricsOpen, track]);

  const activeIndex = useMemo(
    () => findActiveLyricIndex(lyrics, currentTime),
    [lyrics, currentTime],
  );
  const hasTranslation = useMemo(
    () => lyrics.some((l) => Boolean(l.translation)),
    [lyrics],
  );

  const scrollBoxRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scrollSpringRef = useRef<SpringController | null>(null);
  const browseTimerRef = useRef<number | null>(null);
  const browsingRef = useRef(false);
  browsingRef.current = isBrowsing;

  // Escape to close
  useEffect(() => {
    if (!mounted) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setLyricsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mounted, setLyricsOpen]);

  // Compute exact scroll target for a given lyric index
  const getTargetScrollTop = useCallback((idx: number): number | null => {
    const container = scrollBoxRef.current;
    const el = lineRefs.current[idx];
    if (!container || !el) return null;
    const anchorY = container.clientHeight * 0.4;
    const target = el.offsetTop + el.offsetHeight * 0.5 - anchorY;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    return Math.max(0, Math.min(maxScroll, target));
  }, []);

  // Initialize fixed-timestep spring controller for buttery lyric scrolling
  useEffect(() => {
    if (!mounted) return;
    const spring = createSpring(
      scrollBoxRef.current?.scrollTop ?? 0,
      (val) => {
        if (browsingRef.current) return;
        const container = scrollBoxRef.current;
        if (container) {
          container.scrollTop = val;
        }
      },
      { stiffness: 170, damping: 24, mass: 1 },
    );
    scrollSpringRef.current = spring;
    return () => {
      spring.stop();
      scrollSpringRef.current = null;
      if (browseTimerRef.current !== null) {
        window.clearTimeout(browseTimerRef.current);
        browseTimerRef.current = null;
      }
    };
  }, [mounted]);

  // Spring-scroll smoothly to active lyric line whenever activeIndex updates
  useEffect(() => {
    if (!mounted || !visible || activeIndex < 0 || browsingRef.current) return;
    const target = getTargetScrollTop(activeIndex);
    if (target === null) return;
    const container = scrollBoxRef.current;
    const spring = scrollSpringRef.current;
    if (!container || !spring) return;

    // Seed spring from live scrollTop if currently idle so there's never a sudden jump
    if (Math.abs(spring.value - container.scrollTop) > 2) {
      spring.set(container.scrollTop, { immediate: true });
    }
    spring.set(target);
  }, [activeIndex, mounted, visible, getTargetScrollTop]);

  // Keep centered without jitter on translation toggle or window resize (Constraint #4)
  useEffect(() => {
    if (!mounted) return;
    const snapCurrentLine = () => {
      if (browsingRef.current || activeIndex < 0) return;
      const target = getTargetScrollTop(activeIndex);
      if (target !== null) {
        scrollSpringRef.current?.set(target, { immediate: true });
      }
    };

    const raf = requestAnimationFrame(snapCurrentLine);
    const container = scrollBoxRef.current;
    if (!container) return () => cancelAnimationFrame(raf);

    const observer = new ResizeObserver(() => {
      snapCurrentLine();
    });
    observer.observe(container);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, [mounted, showLyricTranslation, lyrics.length, activeIndex, getTargetScrollTop]);

  // Immediately yield control to manual wheel/touch/scrollbar scrolling (never fight user!)
  const enterManualBrowsing = useCallback(() => {
    scrollSpringRef.current?.stop();
    if (!browsingRef.current) {
      setIsBrowsing(true);
    }
    if (browseTimerRef.current !== null) {
      window.clearTimeout(browseTimerRef.current);
    }
    browseTimerRef.current = window.setTimeout(() => {
      browseTimerRef.current = null;
      setIsBrowsing(false);
    }, 3200);
  }, []);

  const returnToActiveLine = useCallback(() => {
    if (browseTimerRef.current !== null) {
      window.clearTimeout(browseTimerRef.current);
      browseTimerRef.current = null;
    }
    browsingRef.current = false;
    setIsBrowsing(false);
    if (activeIndex < 0) return;
    const container = scrollBoxRef.current;
    const target = getTargetScrollTop(activeIndex);
    if (container && target !== null && scrollSpringRef.current) {
      scrollSpringRef.current.set(container.scrollTop, { immediate: true });
      scrollSpringRef.current.set(target);
    }
  }, [activeIndex, getTargetScrollTop]);

  if (!mounted || !track) return null;

  const liked = likedIds.has(track.id);
  const coverLg = resizeCover(track.album.picUrl, 640);
  const displayTime = scrubPreview ?? currentTime;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="沉浸歌词"
      className="absolute inset-0 z-50 overflow-hidden bg-[#101014] text-white select-none flex flex-col transition-[opacity,transform] duration-300"
      style={{
        colorScheme: "dark",
        opacity: visible ? 1 : 0,
        transform: visible
          ? "translateY(0) scale(1)"
          : "translateY(28px) scale(0.975)",
        transitionTimingFunction: "var(--ease-apple)",
      }}
    >
      {/* Fluid Mesh Gradient Canvas + CORS-safe Real Cover Hue Base */}
      <FluidMeshBackdrop
        coverUrl={track.album.picUrl}
        trackId={track.id}
        isPlaying={isPlaying}
      />

      {/* Top Drag Bar + Clickable Album + Center Collapse Bar */}
      <div
        data-tauri-drag-region
        className="relative z-10 h-14 px-6 flex items-center justify-between shrink-0"
      >
        {track.album.id > 0 ? (
          <button
            type="button"
            onClick={() => setRoute({ kind: "album", id: track.album.id })}
            className="text-[13px] font-medium text-white/70 hover:text-white truncate transition-colors duration-150 cursor-pointer max-w-[360px]"
          >
            {track.album.name}
          </button>
        ) : (
          <div className="text-[13px] font-medium text-white/60 truncate max-w-[360px] select-text cursor-text">
            {track.album.name}
          </div>
        )}

        {/* Top center white grabber bar serves as the collapse control */}
        <button
          type="button"
          onClick={() => setLyricsOpen(false)}
          aria-label="收起沉浸歌词"
          title="收起播放页 (Esc)"
          className="group absolute left-1/2 -translate-x-1/2 top-2.5 h-8 px-8 flex items-center justify-center cursor-pointer rounded-full focus-visible:outline-white"
        >
          <span className="block w-12 h-[5px] rounded-full bg-white/35 group-hover:bg-white/70 group-hover:w-14 group-active:scale-95 transition-[width,background-color,transform] duration-150" />
        </button>

        <div aria-hidden="true" className="w-9 h-9 shrink-0" />
      </div>

      {/* Main Two-Column Apple Music Stage */}
      <div className="relative z-10 flex-1 min-h-0 max-w-[1200px] w-full mx-auto px-10 pb-10 flex items-center gap-16">
        {/* Left: Artwork Stage & Native Apple Music Player Controls */}
        <div className="w-[356px] shrink-0 flex flex-col">
          <div className="flex justify-center mb-8">
            <div className="relative w-[332px] h-[332px]">
              <img
                src={coverLg}
                alt={track.name}
                className="w-full h-full rounded-[16px] object-cover shadow-[0_32px_72px_-16px_rgba(0,0,0,0.72)] transition-transform duration-500"
                style={{
                  transform: isPlaying ? "scale(1)" : "scale(0.91)",
                  transitionTimingFunction: "var(--ease-apple)",
                }}
              />
            </div>
          </div>

          <div className="flex items-start justify-between gap-3 mb-4">
            <div className="min-w-0 flex-1">
              <h1 className="text-[22px] font-bold tracking-[-0.025em] truncate select-text cursor-text">
                {track.name}
              </h1>
              <div className="text-[15.5px] text-white/72 truncate mt-0.5">
                <ArtistLinks
                  artists={track.artists}
                  linkClassName="hover:text-white cursor-pointer transition-colors duration-150"
                />
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0 pt-1">
              <button
                type="button"
                onClick={() => {
                  setHeartPopKey((k) => k + 1);
                  void toggleLike(track.id);
                }}
                aria-label={liked ? "取消喜欢" : "喜欢"}
                className="am-pressable w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/14 cursor-pointer"
                style={{ color: liked ? "#fa2d48" : "rgba(255,255,255,0.76)" }}
              >
                <Heart
                  key={heartPopKey}
                  className={`w-5 h-5 ${heartPopKey > 0 ? "am-heart-pop" : ""}`}
                  fill={liked ? "currentColor" : "none"}
                />
              </button>
              <button
                type="button"
                onClick={() => setAddToPlaylistTrack(track)}
                aria-label="收藏到歌单"
                className="am-pressable w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/14 text-white/76 cursor-pointer"
              >
                <Plus className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Apple Music Capsule Scrubber (release-commit + hover time preview) */}
          <div className="mb-5">
            <AmSlider
              value={displayTime}
              max={duration || 100}
              step={0.25}
              ariaLabel="播放进度"
              variant="overlay"
              commitOnRelease
              formatTooltip={formatSeconds}
              onPreviewChange={setScrubPreview}
              onChange={(val) => seekTo(val)}
            />
            <div className="flex justify-between text-[11.5px] text-white/58 tabular-nums mt-0.5">
              <span>{formatSeconds(displayTime)}</span>
              <span>-{formatSeconds(Math.max(0, duration - displayTime))}</span>
            </div>
          </div>

          {/* Native Apple Music SF Symbols Transport */}
          <div className="flex items-center justify-between px-3 mb-6">
            <button
              type="button"
              onClick={cyclePlayMode}
              aria-label="切换播放模式"
              className="am-pressable w-9 h-9 rounded-full flex items-center justify-center hover:bg-white/14 cursor-pointer"
              style={{
                color:
                  playMode === "order" ? "rgba(255,255,255,0.62)" : "#fa2d48",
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
                className="am-pressable w-11 h-11 rounded-full flex items-center justify-center text-white/92 hover:bg-white/14 cursor-pointer"
              >
                <AmBackwardIcon className="w-8 h-6" />
              </button>

              <button
                type="button"
                onClick={togglePlay}
                aria-label={isPlaying ? "暂停" : "播放"}
                className="am-pressable w-12 h-12 rounded-full flex items-center justify-center text-white hover:bg-white/14 cursor-pointer"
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
                className="am-pressable w-11 h-11 rounded-full flex items-center justify-center text-white/92 hover:bg-white/14 cursor-pointer"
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
              title={showLyricTranslation ? "隐藏歌词翻译" : "显示歌词翻译"}
              aria-label={
                showLyricTranslation ? "隐藏歌词翻译" : "显示歌词翻译"
              }
              aria-pressed={showLyricTranslation}
              className={`am-pressable w-9 h-9 rounded-full flex items-center justify-center text-[13px] font-semibold cursor-pointer ${
                showLyricTranslation
                  ? "bg-white/24 text-white"
                  : "text-white/50 hover:bg-white/14 hover:text-white/88"
              } ${!hasTranslation ? "opacity-45" : ""}`}
            >
              译
            </button>
          </div>

          {/* Apple Music Volume Bar */}
          <div className="flex items-center gap-3 px-1">
            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? "取消静音" : "静音"}
              className="text-white/58 hover:text-white transition-colors duration-150 shrink-0 cursor-pointer"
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
              className="text-white/58 hover:text-white transition-colors duration-150 shrink-0 cursor-pointer"
            >
              <Volume2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Right: Spring-Physics Kinetic Lyrics with Distance Depth Blur */}
        <div className="relative flex-1 min-w-0 h-full">
          <div
            ref={scrollBoxRef}
            onWheel={enterManualBrowsing}
            onTouchMove={enterManualBrowsing}
            onPointerDown={(e) => {
              // Yield when grabbing the native scrollbar
              if (
                scrollBoxRef.current &&
                e.clientX >=
                  scrollBoxRef.current.getBoundingClientRect().right - 16
              ) {
                enterManualBrowsing();
              }
            }}
            className="w-full h-full overflow-y-auto am-scroll am-lyrics-mask pr-5"
          >
            {lyricsLoading ? (
              <div className="h-full flex items-center justify-center text-white/65 gap-2">
                <Loader2 className="w-5 h-5 animate-spin" />
                <span className="text-[15px]">正在加载歌词…</span>
              </div>
            ) : lyrics.length === 0 ? (
              <div className="h-full flex items-center text-[24px] font-bold text-white/45">
                纯音乐，或暂未收录同步歌词
              </div>
            ) : (
              <div className="py-[36vh] flex flex-col gap-7">
                {lyrics.map((line, idx) => {
                  const dist =
                    activeIndex >= 0 ? Math.abs(idx - activeIndex) : 0;
                  const active = idx === activeIndex;

                  // Distance-based Apple Music depth blur (auto-cleared while user manually browses)
                  const restOpacity = isBrowsing
                    ? active
                      ? 1
                      : 0.72
                    : dist === 0
                      ? 1
                      : dist === 1
                        ? 0.48
                        : dist === 2
                          ? 0.3
                          : 0.17;

                  const restBlur =
                    isBrowsing || activeIndex < 0
                      ? 0
                      : dist === 0
                        ? 0
                        : dist === 1
                          ? 0.8
                          : dist === 2
                            ? 1.7
                            : 2.8;

                  const restScale = active ? 1 : dist === 1 ? 0.975 : 0.95;

                  return (
                    <button
                      key={`${line.time}-${idx}`}
                      ref={(el) => {
                        lineRefs.current[idx] = el;
                      }}
                      type="button"
                      onClick={() => {
                        if (browseTimerRef.current !== null) {
                          window.clearTimeout(browseTimerRef.current);
                          browseTimerRef.current = null;
                        }
                        browsingRef.current = false;
                        setIsBrowsing(false);
                        seekTo(line.time);
                      }}
                      className="am-lyric-line text-left cursor-pointer rounded-xl px-2 py-1 -mx-2 hover:bg-white/[0.06] active:scale-[0.985]"
                      style={{
                        opacity: restOpacity,
                        filter: restBlur > 0 ? `blur(${restBlur}px)` : "none",
                        transform: `scale(${restScale})`,
                        textShadow: active
                          ? "0 4px 28px rgba(255, 255, 255, 0.28)"
                          : "none",
                      }}
                    >
                      <div className="text-[29px] leading-[1.28] font-bold tracking-[-0.022em] text-white">
                        {line.text}
                      </div>
                      {showLyricTranslation && line.translation && (
                        <div className="text-[16.5px] leading-[1.45] font-medium text-white/76 mt-1.5">
                          {line.translation}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Floating Return-to-Current Pill when manually browsing lyrics */}
          {isBrowsing && lyrics.length > 0 && activeIndex >= 0 && (
            <button
              type="button"
              onClick={returnToActiveLine}
              className="am-pressable absolute bottom-4 right-6 inline-flex items-center gap-1.5 px-3.5 h-[34px] rounded-full text-[12.5px] font-semibold text-white bg-white/18 hover:bg-white/28 border border-white/20 shadow-[0_10px_28px_rgba(0,0,0,0.4)] cursor-pointer transition-[background-color,transform] duration-150"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>回到当前句</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
