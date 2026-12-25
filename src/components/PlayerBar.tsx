import { useRef, useState, type MouseEvent, type WheelEvent } from "react";
import { ChevronDown, Loader2, Maximize2, ThumbsDown } from "lucide-react";
import { useWindowVisible } from "../hooks/useWindowActivity";
import { useI18n } from "../i18n";
import { formatSeconds, resizeCover } from "../lib/format";
import { isAmTrack, isLocalTrack, isQqTrack } from "../lib/track";
import { useAuthStore } from "../store/useAuthStore";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import { AmMarquee } from "./AmMarquee";
import { AmSlider } from "./AmSlider";
import {
  AmBackwardIcon,
  AmForwardIcon,
  AmHeartIcon,
  AmLyricsIcon,
  AmMoreIcon,
  AmPauseIcon,
  AmPlayIcon,
  AmPlaylistIcon,
  AmQueueIcon,
  AmRepeatIcon,
  AmRepeatOneIcon,
  AmShuffleIcon,
  AmVolumeIcon,
} from "./AppleMusicIcons";
import { ArtistLinks } from "./ArtistLinks";
import { AudioQualityTrigger } from "./AudioQualityPopover";
import { LocalFormatBadge } from "./LocalFormatBadge";
import { LiquidGlass } from "./LiquidGlass";

function PlayerScrubber({
  disabled,
  resetKey,
  buffering,
  covered = false,
}: {
  disabled: boolean;
  resetKey?: number;
  buffering?: boolean;
  covered?: boolean;
}) {
  const { t } = useI18n();
  const frozenTimeRef = useRef(0);
  const currentTime = usePlayerStore((s) => {
    if (covered) return frozenTimeRef.current;
    frozenTimeRef.current = s.currentTime;
    return s.currentTime;
  });
  const duration = usePlayerStore((s) => s.duration);
  const seekTo = usePlayerStore((s) => s.seekTo);
  const [scrubPreview, setScrubPreview] = useState<number | null>(null);
  const displayTime = scrubPreview ?? currentTime;
  const remaining = Math.max(0, (duration || 0) - displayTime);

  return (
    <div className="w-full flex items-center gap-3 mt-1">
      {/* Optical alignment: times have no fixed width so the 12px gap (≈ two digit
          widths at 10px) stays identical on both sides of the track; the elapsed time
          starts flush with the title's left edge, and the remaining time ends flush
          with the "..." dots' right edge via a 7px outer margin (24px button insets
          the 14px glyph by ~7px) instead of inner padding. */}
      <span
        className="text-[10px] font-medium tabular-nums shrink-0 leading-none"
        style={{ color: "var(--text-tertiary-strong)" }}
      >
        {formatSeconds(displayTime)}
      </span>
      <AmSlider
        value={displayTime}
        max={duration || 100}
        step={0.25}
        disabled={disabled}
        ariaLabel={t("player.progress")}
        variant="theme"
        tone="accent"
        fillOpacityScale={0.8}
        commitOnRelease
        resetKey={resetKey}
        buffering={buffering}
        formatTooltip={formatSeconds}
        onPreviewChange={setScrubPreview}
        onChange={(val) => seekTo(val)}
        className="flex-1 !h-3.5"
      />
      <span
        className="text-[10px] font-medium tabular-nums text-right mr-[7px] shrink-0 leading-none"
        style={{ color: "var(--text-tertiary-strong)" }}
      >
        -{formatSeconds(remaining)}
      </span>
    </div>
  );
}

function getVolumeLevel(
  volume: number,
  muted: boolean,
): "muted" | "low" | "mid" | "high" {
  if (muted || volume <= 0.005) return "muted";
  if (volume < 0.34) return "low";
  if (volume < 0.68) return "mid";
  return "high";
}

export function PlayerBar({ covered = false }: { covered?: boolean }) {
  const { t } = useI18n();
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
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle);
  const toggleLoopOne = usePlayerStore((s) => s.toggleLoopOne);
  const trashCurrentFm = usePlayerStore((s) => s.trashCurrentFm);

  const likedIds = useAuthStore((s) => s.likedIds);
  const qqLikedMids = useAuthStore((s) => s.qqLikedMids);
  const amLikedIds = useAuthStore((s) => s.amLikedIds);
  const toggleLikeTrack = useAuthStore((s) => s.toggleLikeTrack);

  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const toggleLyrics = useUiStore((s) => s.toggleLyrics);
  const queueOpen = useUiStore((s) => s.queueOpen);
  const queuePanelView = useUiStore((s) => s.queuePanelView);
  const toggleQueuePanel = useUiStore((s) => s.toggleQueuePanel);
  const dockCollapsed = useUiStore((s) => s.dockCollapsed);
  const setDockCollapsed = useUiStore((s) => s.setDockCollapsed);
  const openTrackMenu = useUiStore((s) => s.openTrackMenu);

  const windowVisible = useWindowVisible();

  const [heartPopKey, setHeartPopKey] = useState(0);
  const [prevAnimKey, setPrevAnimKey] = useState(0);
  const [nextAnimKey, setNextAnimKey] = useState(0);
  const [playBounceKey, setPlayBounceKey] = useState(0);
  const [volBumpKey, setVolBumpKey] = useState(0);

  const localTrack = isLocalTrack(track);
  const liked =
    track && !localTrack
      ? isQqTrack(track)
        ? Boolean(track.sourceId && qqLikedMids.has(track.sourceId))
        : isAmTrack(track)
          ? Boolean(
              (track.catalogId || track.sourceId) &&
                amLikedIds.has((track.catalogId || track.sourceId)!),
            )
          : likedIds.has(track.id)
      : false;
  // The marquee needs a string for its reset key; it is built from the same names
  // `<ArtistLinks>` renders, so the key changes exactly when the visible text does.
  const artistLabel = track
    ? track.artists.map((a) => a.name).join(" / ") || t("common.unknownArtist")
    : "";

  const handleToggleLike = () => {
    if (!track || localTrack) return;
    setHeartPopKey((k) => k + 1);
    void toggleLikeTrack(track);
  };

  const handleOpenMore = (e: MouseEvent<HTMLButtonElement>) => {
    if (!track) return;
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    openTrackMenu({
      x: rect.right,
      y: rect.top - 8,
      track,
      queueIndex: usePlayerStore.getState().currentIndex,
    });
  };

  const handleVolumeWheel = (e: WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.05 : -0.05;
    const base = muted ? 0 : volume;
    setVolume(Math.max(0, Math.min(1, Number((base + step).toFixed(2)))));
  };

  return (
    <>
      <footer
        aria-hidden={dockCollapsed || undefined}
        inert={dockCollapsed || undefined}
        className={`absolute left-1/2 -translate-x-1/2 w-[min(calc(100%-16px),960px)] z-30 select-none ${
          dockCollapsed ? "pointer-events-none" : "pointer-events-auto"
        }`}
        style={{
          // Animate layout offset instead of transform: while a transformed
          // ancestor is moving on the compositor, Chromium drops the dock
          // glass layer's backdrop-filter until the motion settles.
          bottom: dockCollapsed ? -88 : 8,
          transition: "bottom var(--dur-slow) var(--ease-standard)",
        }}
      >
        <LiquidGlass
          variant="dock"
          radius={24}
          reducedTransparency={reducedTransparency}
          gaussianGlass={gaussianGlass}
          className="w-full"
        >
          <div className="h-[72px] px-3.5 flex items-center justify-between gap-3">
          {/* LEFT: Native Apple Music 5-Button Transport Cluster */}
          <div className="flex items-center gap-1 shrink-0">
            {fmMode ? (
              <button
                type="button"
                onClick={() => void trashCurrentFm()}
                disabled={!track}
                data-tooltip={t("player.dislikeSkip")}
                aria-label={t("player.dislikeSkip")}
                className="am-pressable am-transport-btn w-7 h-7 rounded-full flex items-center justify-center disabled:opacity-35 cursor-pointer"
                style={{ color: "var(--text-secondary)" }}
              >
                <ThumbsDown className="w-3.5 h-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={toggleShuffle}
                data-tooltip={
                  playMode === "shuffle"
                    ? t("player.shuffleOn")
                    : t("player.shuffleOff")
                }
                aria-label={t("player.shuffleOff")}
                aria-pressed={playMode === "shuffle"}
                className="am-pressable am-transport-btn w-7 h-7 rounded-full flex items-center justify-center cursor-pointer"
                style={{
                  color:
                    playMode === "shuffle"
                      ? "var(--accent)"
                      : "var(--text-secondary)",
                  backgroundColor:
                    playMode === "shuffle"
                      ? "var(--lg-sidebar-active-bg)"
                      : undefined,
                }}
              >
                <AmShuffleIcon className="w-3.5 h-3.5" />
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                setPrevAnimKey((k) => k + 1);
                prevTrack();
              }}
              disabled={!track}
              aria-label={t("common.previous")}
              data-tooltip={t("common.previous")}
              className="am-pressable am-transport-btn w-8 h-8 rounded-full flex items-center justify-center disabled:opacity-35 cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              <AmBackwardIcon animKey={prevAnimKey} className="w-[21px] h-[17px]" />
            </button>

            <button
              type="button"
              onClick={() => {
                setPlayBounceKey((k) => k + 1);
                togglePlay();
              }}
              disabled={!track}
              aria-label={isPlaying ? t("common.pause") : t("common.play")}
              data-tooltip={isPlaying ? t("common.pause") : t("common.play")}
              className="am-pressable am-transport-btn w-9 h-9 rounded-full flex items-center justify-center disabled:opacity-35 cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              {isBuffering && isPlaying ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <span
                  key={playBounceKey}
                  className={`inline-flex items-center justify-center ${
                    playBounceKey > 0 ? "am-media-bounce" : ""
                  }`}
                >
                  {isPlaying ? (
                    <AmPauseIcon className="w-[22px] h-[22px]" />
                  ) : (
                    <AmPlayIcon className="w-[22px] h-[22px] ml-0.5" />
                  )}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => {
                setNextAnimKey((k) => k + 1);
                void nextTrack(false);
              }}
              disabled={!track}
              aria-label={t("common.next")}
              data-tooltip={t("common.next")}
              className="am-pressable am-transport-btn w-8 h-8 rounded-full flex items-center justify-center disabled:opacity-35 cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              <AmForwardIcon animKey={nextAnimKey} className="w-[21px] h-[17px]" />
            </button>

            {!fmMode && (
              <button
                type="button"
                onClick={toggleLoopOne}
                data-tooltip={
                  playMode === "loop-one"
                    ? t("player.loopOneOn")
                    : t("player.loopOneOff")
                }
                aria-label={t("player.loopOneOff")}
                aria-pressed={playMode === "loop-one"}
                className="am-pressable am-transport-btn w-7 h-7 rounded-full flex items-center justify-center cursor-pointer"
                style={{
                  color:
                    playMode === "loop-one"
                      ? "var(--accent)"
                      : "var(--text-secondary)",
                  backgroundColor:
                    playMode === "loop-one"
                      ? "var(--lg-sidebar-active-bg)"
                      : undefined,
                }}
              >
                {playMode === "loop-one" ? (
                  <AmRepeatOneIcon className="w-3.5 h-3.5" />
                ) : (
                  <AmRepeatIcon className="w-3.5 h-3.5" />
                )}
              </button>
            )}
          </div>

          {/* CENTER: Now Playing info + scrubber sit directly on the dock glass (no nested panel) */}
          <div className="flex-1 min-w-[240px] max-w-[496px] h-[58px] px-2 flex items-center gap-3 overflow-hidden">
            {track ? (
              <>
                <button
                  type="button"
                  onClick={toggleLyrics}
                  aria-label={t("player.openFullscreenLyrics")}
                  data-tooltip={t("player.openFullscreenLyrics")}
                  data-tooltip-anchor="cursor"
                  className="am-pressable am-cover-hairline group relative w-[48px] h-[48px] rounded-[8px] overflow-hidden shrink-0 bg-[var(--bg-card)] shadow-[0_4px_12px_-3px_rgba(0,0,0,0.28)] cursor-pointer"
                >
                  <img
                    key={track.id}
                    src={resizeCover(track.album.picUrl, 160)}
                    alt={track.name}
                    className="am-cover-fade w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />
                  <div className="absolute inset-0 bg-black/42 opacity-0 group-hover:opacity-100 transition-opacity duration-150 flex items-center justify-center z-10">
                    <Maximize2 className="w-3.5 h-3.5 text-white" />
                  </div>
                </button>

                <div className="flex-1 min-w-0 flex flex-col justify-center pr-0.5">
                  {/* Top Info Row: title and artist sit side by side on one line and the
                      audio-quality badge lands directly to the right of the artist.
                      The artist block is right-anchored against that badge (`ml-auto`) and
                      grows leftward by its own name width, capped at half of the text area
                      (title + artist); past that cap it becomes a scrolling marquee. The
                      title only takes the width of its own text and shrinks when both names
                      are long, so the empty gap between a short title and the artist stays
                      non-interactive instead of stretching the title's hover/click hitbox.
                      Both are marquees, so an over-long title scrolls exactly like a long artist.
                      The 1px lift is optical, not layout: `items-center` aligns line
                      boxes, and a 13px face in a 17px box puts its visual reference (the
                      x-height band) ~1px below the centreline of the 14px icons in the
                      24px badge buttons. Cap height alone reads as aligned, which is why
                      this only shows up against those icons. */}
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="flex items-center gap-2 min-w-0 flex-1 relative -top-px">
                      <button
                        type="button"
                        onClick={toggleLyrics}
                        className="min-w-0 flex-initial text-left cursor-pointer hover:text-[var(--accent)] transition-colors duration-150"
                      >
                        <AmMarquee
                          text={track.name}
                          active={
                            isPlaying &&
                            windowVisible &&
                            !lyricsOpen &&
                            !dockCollapsed
                          }
                          className="text-[13px] font-semibold tracking-[-0.012em] leading-[17px]"
                        />
                      </button>

                      <div
                        className="min-w-0 max-w-[50%] flex-none ml-auto"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <AmMarquee
                          text={artistLabel}
                          content={
                            <ArtistLinks
                              artists={track.artists}
                              source={track.source}
                            />
                          }
                          active={
                            isPlaying &&
                            windowVisible &&
                            !lyricsOpen &&
                            !dockCollapsed
                          }
                          className="text-[11.5px] leading-[15px]"
                        />
                      </div>
                    </div>

                    {/* Apple Music Inline LCD Badges & Micro Actions */}
                    <div className="flex items-center gap-0.5 shrink-0">
                      {localTrack ? (
                        <LocalFormatBadge track={track} />
                      ) : (
                        <AudioQualityTrigger variant="theme" />
                      )}

                      {!localTrack && (
                        <button
                          type="button"
                          onClick={handleToggleLike}
                          aria-label={liked ? t("common.unlike") : t("common.like")}
                          data-tooltip={liked ? t("common.unlike") : t("common.like")}
                          className="am-pressable w-6 h-6 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer"
                          style={{
                            color: liked
                              ? "var(--accent)"
                              : "var(--text-secondary)",
                          }}
                        >
                          <AmHeartIcon
                            key={heartPopKey}
                            filled={liked}
                            className={`w-3.5 h-3.5 ${heartPopKey > 0 ? "am-heart-pop" : ""}`}
                          />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={handleOpenMore}
                        aria-label={t("common.moreActions")}
                        data-tooltip={t("common.moreActions")}
                        className="am-pressable w-6 h-6 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <AmMoreIcon className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Integrated Apple Music Capsule Scrubber */}
                  <PlayerScrubber
                    disabled={false}
                    resetKey={track.id}
                    buffering={isBuffering && isPlaying}
                    covered={covered}
                  />
                </div>
              </>
            ) : (
              <div className="w-full flex items-center justify-center gap-2.5">
                <div
                  className="w-8 h-8 rounded-[8px] shrink-0 flex items-center justify-center"
                  style={{
                    backgroundColor: "var(--lg-inset-bg-hover)",
                    color: "var(--text-tertiary)",
                  }}
                >
                  <AmPlaylistIcon className="w-4 h-4 opacity-70" />
                </div>
                <span
                  className="text-[12.5px] font-medium"
                  style={{ color: "var(--text-tertiary)" }}
                >
                  {t("player.notPlaying")}
                </span>
              </div>
            )}
          </div>

          {/* RIGHT: Volume Slider + Lyrics + Up Next Queue + Collapse Dock */}
          <div className="flex items-center justify-end gap-1 shrink-0">
            <div
              onWheel={handleVolumeWheel}
              data-tooltip={t("player.volumeWheelHint")}
              className="flex items-center gap-1.5 w-[96px] mr-0.5"
            >
              <button
                type="button"
                onClick={() => {
                  setVolBumpKey((k) => k + 1);
                  toggleMute();
                }}
                aria-label={muted ? t("player.unmute") : t("player.mute")}
                data-tooltip={muted ? t("player.unmute") : t("player.mute")}
                className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer shrink-0"
                style={{ color: "var(--text-secondary)" }}
              >
                <span
                  key={volBumpKey}
                  className={`inline-flex ${volBumpKey > 0 ? "am-volume-bump" : ""}`}
                >
                  <AmVolumeIcon
                    level={getVolumeLevel(volume, muted)}
                    className="w-[17px] h-[17px]"
                  />
                </span>
              </button>
              <AmSlider
                value={muted ? 0 : volume}
                max={1}
                step={0.005}
                ariaLabel={t("player.volume")}
                variant="theme"
                tone="neutral"
                fillOpacityScale={0.8}
                onChange={(val) => setVolume(val)}
                onEdgeHit={() => setVolBumpKey((k) => k + 1)}
                className="flex-1"
              />
            </div>

            <button
              type="button"
              onClick={() => toggleQueuePanel("lyrics")}
              disabled={!track}
              aria-label={t("player.lyricsPanel")}
              data-tooltip={t("player.lyrics")}
              aria-pressed={queueOpen && queuePanelView === "lyrics"}
              className="am-pressable w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-35 cursor-pointer shrink-0"
              style={{
                color:
                  queueOpen && queuePanelView === "lyrics"
                    ? "var(--accent)"
                    : "var(--text-secondary)",
                backgroundColor:
                  queueOpen && queuePanelView === "lyrics"
                    ? "var(--lg-sidebar-active-bg)"
                    : undefined,
              }}
            >
              <AmLyricsIcon
                filled={queueOpen && queuePanelView === "lyrics"}
                className="w-[17px] h-[17px]"
              />
            </button>

            <button
              type="button"
              onClick={() => toggleQueuePanel("queue")}
              aria-label={t("player.queue")}
              data-tooltip={t("player.queue")}
              aria-pressed={queueOpen && queuePanelView === "queue"}
              className="am-pressable w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer shrink-0"
              style={{
                color:
                  queueOpen && queuePanelView === "queue"
                    ? "var(--accent)"
                    : "var(--text-secondary)",
                backgroundColor:
                  queueOpen && queuePanelView === "queue"
                    ? "var(--lg-sidebar-active-bg)"
                    : undefined,
              }}
            >
              <AmQueueIcon className="w-[17px] h-[17px]" />
            </button>

            <button
              type="button"
              onClick={() => setDockCollapsed(true)}
              aria-label={t("player.collapseDock")}
              data-tooltip={t("player.collapseDock")}
              className="am-pressable w-8 h-8 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer shrink-0"
              style={{ color: "var(--text-secondary)" }}
            >
              <ChevronDown className="w-4 h-4" />
            </button>
          </div>
        </div>
      </LiquidGlass>
    </footer>

      {/* Collapsed dock reveal pill: sits flush at the bottom edge of the workspace */}
      {dockCollapsed && (
        <button
          type="button"
          onClick={() => setDockCollapsed(false)}
          aria-label={t("player.expandDock")}
          data-tooltip={t("player.expandDock")}
          className="pointer-events-auto group absolute bottom-1 left-1/2 -translate-x-1/2 z-30 h-7 px-10 flex items-center justify-center rounded-full cursor-pointer"
        >
          <span
            className="block w-12 h-[5px] rounded-full opacity-45 group-hover:opacity-85 group-hover:w-14 group-active:scale-[0.97] transition-[width,opacity,transform] duration-150"
            style={{ backgroundColor: "var(--text-primary)" }}
          />
        </button>
      )}
    </>
  );
}
