import {
  memo,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Disc3, Loader2, MoreHorizontal, Pin } from "lucide-react";
import { useI18n } from "../i18n";
import type { AlbumWallDensityPreset } from "../lib/albumWall";
import { resizeCover } from "../lib/format";
import { useUiStore } from "../store/useUiStore";
import { MOTION_EXIT_BUFFER_MS, MOTION_MS } from "../lib/motion";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { AmPlayIcon } from "./AppleMusicIcons";
import { LiquidGlass } from "./LiquidGlass";

interface AlbumWallCardProps {
  name: string;
  artistText: string;
  picUrl: string;
  preset: AlbumWallDensityPreset;
  hideMeta: boolean;
  pinned?: boolean;
  quickPlaying?: boolean;
  isDraggedSlot?: boolean;
  suppressHoverOverlay?: boolean;
  grabbing?: boolean;
  clickableArtist?: boolean;
  cardKey?: string;
  itemIndex?: number;
  left?: number;
  top?: number;
  width?: number;
  className?: string;
  style?: CSSProperties;
  onOpen: (cardKey?: string) => void;
  onQuickPlay: (cardKey?: string) => void;
  onMore?: (
    anchor: DOMRect,
    cardKey?: string,
    triggerEl?: HTMLElement | null,
  ) => void;
  onArtistClick?: (cardKey?: string) => void;
  onPointerDown?: (
    e: ReactPointerEvent<HTMLDivElement>,
    cardKey?: string,
    index?: number,
  ) => void;
}

/**
 * Shared album card used by the album wall and the artist page's Albums tab,
 * so both surfaces keep the exact same density, typography and hover controls.
 */
export const AlbumWallCard = memo(function AlbumWallCard({
  name,
  artistText,
  picUrl,
  preset,
  hideMeta,
  pinned = false,
  quickPlaying = false,
  isDraggedSlot = false,
  suppressHoverOverlay = false,
  grabbing = false,
  clickableArtist = false,
  cardKey,
  itemIndex,
  left,
  top,
  width,
  className = "",
  style,
  onOpen,
  onQuickPlay,
  onMore,
  onArtistClick,
  onPointerDown,
}: AlbumWallCardProps) {
  const { t } = useI18n();
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const [hovered, setHovered] = useState(false);
  const showHoverControls = hovered && !suppressHoverOverlay && !isDraggedSlot;
  const hoverControls = useAnimatedPresence(
    showHoverControls,
    MOTION_MS.quick + MOTION_EXIT_BUFFER_MS,
  );

  const coverSrc = resizeCover(picUrl, preset.thumbSize);
  const isMini = preset.controlMode === "mini";
  const isCompact = preset.controlMode === "compact";
  const btnSize = isMini
    ? preset.level === 0
      ? "w-6 h-6"
      : "w-7 h-7"
    : isCompact
      ? "w-7 h-7"
      : "w-9 h-9";
  const iconSize = isMini
    ? preset.level === 0
      ? "w-2.5 h-2.5"
      : "w-3 h-3"
    : isCompact
      ? "w-3.5 h-3.5"
      : "w-4 h-4";
  const padSize = isCompact ? "p-1.5" : "p-2.5";
  const resolvedStyle: CSSProperties | undefined =
    left !== undefined || top !== undefined || width !== undefined
      ? {
          ...style,
          ...(left !== undefined ? { left: `${left}px` } : null),
          ...(top !== undefined ? { top: `${top}px` } : null),
          ...(width !== undefined ? { width: `${width}px` } : null),
          borderRadius: `${preset.radius}px`,
        }
      : style;

  return (
    <div
      data-wall-card-key={cardKey}
      role="button"
      tabIndex={0}
      data-tooltip={hideMeta ? `${name} — ${artistText}` : undefined}
      data-tooltip-anchor={hideMeta ? "cursor" : undefined}
      onClick={() => onOpen(cardKey)}
      onPointerDown={
        onPointerDown ? (e) => onPointerDown(e, cardKey, itemIndex) : undefined
      }
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setHovered(false);
        }
      }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(cardKey);
        }
      }}
      className={`am-album-wall-card group text-left select-none outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
        grabbing ? "cursor-grabbing" : "cursor-pointer"
      } ${className}`}
      style={resolvedStyle}
    >
      {isDraggedSlot ? (
        <div
          className="relative aspect-square overflow-hidden"
          style={{
            borderRadius: `${preset.radius}px`,
            backgroundColor: "var(--bg-input)",
            border: "1px solid var(--border-subtle)",
            boxShadow: "inset 0 0 18px rgba(255, 255, 255, 0.06)",
          }}
        >
          {coverSrc && (
            <img
              src={coverSrc}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="block w-full h-full object-cover opacity-18"
            />
          )}
        </div>
      ) : (
        <div
          className="am-cover-hairline relative aspect-square overflow-hidden bg-[var(--bg-card)] shadow-[0_8px_22px_-10px_rgba(0,0,0,0.32)]"
          style={{ borderRadius: `${preset.radius}px` }}
        >
          {coverSrc ? (
            <img
              src={coverSrc}
              alt={name}
              loading="lazy"
              decoding="async"
              draggable={false}
              className="block w-full h-full object-cover"
            />
          ) : (
            <div
              className="w-full h-full flex items-center justify-center"
              style={{ color: "var(--text-tertiary)" }}
            >
              <Disc3 className="w-1/3 h-1/3" />
            </div>
          )}

          {pinned && (
            <span
              aria-hidden="true"
              className={`absolute rounded-full flex items-center justify-center text-white bg-black/55 border border-white/15 pointer-events-none ${
                isMini ? "top-1 right-1 w-4 h-4" : "top-2 right-2 w-5 h-5"
              }`}
            >
              <Pin className={isMini ? "w-2 h-2" : "w-2.5 h-2.5"} />
            </span>
          )}

          {!suppressHoverOverlay && (
            <div
              className={`absolute inset-0 bg-black/0 group-hover:bg-black/22 transition-colors duration-200 flex ${
                isMini
                  ? "items-center justify-center"
                  : `items-end justify-between ${padSize}`
              }`}
            >
              {hoverControls.mounted && (
                <div
                  data-visible={hoverControls.visible ? "true" : "false"}
                  className={`am-album-wall-hover-controls absolute inset-0 flex ${
                    isMini
                      ? "items-center justify-center"
                      : `items-end justify-between ${padSize}`
                  } ${hoverControls.visible ? "" : "pointer-events-none"}`}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onQuickPlay(cardKey);
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    aria-label={t("artist.playAlbumAria", { name })}
                    data-tooltip={t("artist.playAlbumTitle")}
                    className={`am-pressable group/ctrl ${btnSize} relative rounded-full flex items-center justify-center text-white cursor-pointer z-10`}
                  >
                    <LiquidGlass
                      variant="dock"
                      radius={999}
                      reducedTransparency={reducedTransparency}
                      gaussianGlass={gaussianGlass}
                      className="am-album-wall-control-glass pointer-events-none"
                      style={{ position: "absolute", inset: 0 }}
                    >
                      <span className="flex h-full w-full items-center justify-center">
                        {quickPlaying ? (
                          <Loader2 className={`${iconSize} animate-spin`} />
                        ) : (
                          <AmPlayIcon className={iconSize} />
                        )}
                      </span>
                    </LiquidGlass>
                    <span
                      aria-hidden="true"
                      className="am-album-wall-control-highlight pointer-events-none absolute inset-0 z-20 rounded-full bg-white/0 group-hover/ctrl:bg-white/15"
                    />
                  </button>

                  {!isMini && onMore && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onMore(
                          e.currentTarget.getBoundingClientRect(),
                          cardKey,
                          e.currentTarget,
                        );
                      }}
                      onPointerDown={(e) => e.stopPropagation()}
                      aria-label={t("common.moreActions")}
                      data-tooltip={t("common.moreActions")}
                      className={`am-pressable group/ctrl ${btnSize} relative rounded-full flex items-center justify-center text-white cursor-pointer z-10`}
                    >
                      <LiquidGlass
                        variant="dock"
                        radius={999}
                        reducedTransparency={reducedTransparency}
                        gaussianGlass={gaussianGlass}
                        className="am-album-wall-control-glass pointer-events-none"
                        style={{ position: "absolute", inset: 0 }}
                      >
                        <span className="flex h-full w-full items-center justify-center">
                          <MoreHorizontal className={iconSize} />
                        </span>
                      </LiquidGlass>
                      <span
                        aria-hidden="true"
                        className="am-album-wall-control-highlight pointer-events-none absolute inset-0 z-20 rounded-full bg-white/0 group-hover/ctrl:bg-white/15"
                      />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {!hideMeta && (
        <div
          className={`px-0.5 ${isDraggedSlot ? "opacity-25" : ""}`}
          style={{ marginTop: `${preset.metaTopGap}px` }}
        >
          <div
            className="font-medium truncate group-hover:text-[var(--accent)] transition-colors duration-150"
            style={{
              fontSize: `${preset.titleSize}px`,
              lineHeight: `${preset.titleLineHeight}px`,
            }}
          >
            {name}
          </div>
          <div
            className="truncate"
            style={{
              fontSize: `${preset.artistSize}px`,
              lineHeight: `${preset.artistLineHeight}px`,
              marginTop: `${preset.artistTopGap}px`,
              color: "var(--text-secondary)",
            }}
          >
            {clickableArtist && onArtistClick ? (
              <span
                data-artist-link="true"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onArtistClick(cardKey);
                }}
                className="hover:text-[var(--accent)] transition-colors duration-150"
              >
                {artistText}
              </span>
            ) : (
              artistText
            )}
          </div>
        </div>
      )}
    </div>
  );
});
