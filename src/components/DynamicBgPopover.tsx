import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import {
  resolveStaticBgAlbumEffect,
  STATIC_BG_BLUR_MAX_PX,
  staticBgAlbumKey,
  STATIC_BG_SHARED_KEY,
} from "../lib/staticBgAlbum";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { DynamicBgSpeed, DynamicBgStyle, StaticBgStyle } from "../types/music";
import { GLASS_FADE_MS } from "../lib/motion";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { AmDynamicBgIcon } from "./AppleMusicIcons";
import { CapsuleSwitch } from "./CapsuleSwitch";
import { AmSlider } from "./AmSlider";
import { LiquidGlass } from "./LiquidGlass";

const BG_STYLES: DynamicBgStyle[] = [1, 2, 3, 4, 5];
const BG_SPEEDS: DynamicBgSpeed[] = [1, 2, 3];
const POPOVER_WIDTH = 368;

interface DynamicBgTriggerProps {
  detectedBpm: number | null;
  isPlaying: boolean;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Floating playback-background control popover anchored to the immersive Dock.
 * Mutually exclusive radio selection between Dynamic Background (Styles 1-5,
 * BPM sync, Speed 1-3) and Static Background (unblurred cover + optional vertical pan).
 */
export function DynamicBgTrigger({
  detectedBpm,
  isPlaying,
  onOpenChange,
}: DynamicBgTriggerProps) {
  const { t } = useI18n();
  const dynamicBackground = useUiStore((s) => s.settings.dynamicBackground);
  const dynamicBgStyle = useUiStore((s) => s.settings.dynamicBgStyle);
  const dynamicBgSpeed = useUiStore((s) => s.settings.dynamicBgSpeed);
  const dynamicBgBpmSync = useUiStore((s) => s.settings.dynamicBgBpmSync);

  const [open, setOpen] = useState(false);
  // Same enter/exit as the home lyrics/queue glass panels: keep the portal mounted through
  // the exit half of `.am-glass-fade` instead of letting the panel disappear instantly.
  const presence = useAnimatedPresence(open, GLASS_FADE_MS);
  const [pos, setPos] = useState<{ left: number; bottom: number }>({
    left: 0,
    bottom: 0,
  });

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const openStateRef = useRef(open);

  useEffect(() => {
    if (openStateRef.current === open) return;
    openStateRef.current = open;
    onOpenChange?.(open);
  }, [open, onOpenChange]);

  useEffect(() => {
    return () => {
      if (openStateRef.current) onOpenChange?.(false);
    };
  }, [onOpenChange]);

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    const rawLeft = rect.left + rect.width / 2 - POPOVER_WIDTH / 2;
    const clampedLeft = Math.max(
      12,
      Math.min(window.innerWidth - POPOVER_WIDTH - 12, rawLeft),
    );
    const bottom = window.innerHeight - rect.top + 12;
    setPos({ left: clampedLeft, bottom });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        (btnRef.current && btnRef.current.contains(target)) ||
        (popRef.current && popRef.current.contains(target))
      ) {
        return;
      }
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    const onResize = () => setOpen(false);

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  const isStaticMode = !dynamicBackground;

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-dock-item="dynbg"
        onClick={() => setOpen((v) => !v)}
        data-tooltip={
          isStaticMode
            ? t("dynbg.tooltipStatic")
            : dynamicBgBpmSync
              ? t("dynbg.tooltipBpm", { style: dynamicBgStyle })
              : t("dynbg.tooltipSpeed", {
                  style: dynamicBgStyle,
                  speed: dynamicBgSpeed,
                })
        }
        aria-label={t("dynbg.settingsAria")}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`am-dock-btn h-8 rounded-full inline-flex items-center text-[12.5px] font-semibold cursor-pointer ${
          open
            ? "bg-white/24 text-white"
            : "bg-white/14 text-white/90 hover:bg-white/22 hover:text-white"
        }`}
      >
        <AmDynamicBgIcon className="w-4 h-4 shrink-0" />
        <span className="am-dock-btn-label">
          <span className="am-dock-btn-text">{t("dynbg.short")}</span>
        </span>
      </button>

      {presence.mounted &&
        createPortal(
          <DynamicBgPopoverContent
            popRef={popRef}
            pos={pos}
            visible={presence.visible}
            detectedBpm={detectedBpm}
            isPlaying={isPlaying}
          />,
          document.body,
        )}
    </>
  );
}

function DynamicBgPopoverContent({
  popRef,
  pos,
  visible,
  detectedBpm,
  isPlaying,
}: {
  popRef: React.RefObject<HTMLDivElement | null>;
  pos: { left: number; bottom: number };
  visible: boolean;
  detectedBpm: number | null;
  isPlaying: boolean;
}) {
  const { t } = useI18n();
  const dynamicBackground = useUiStore((s) => s.settings.dynamicBackground);
  const dynamicBgStyle = useUiStore((s) => s.settings.dynamicBgStyle);
  const dynamicBgSpeed = useUiStore((s) => s.settings.dynamicBgSpeed);
  const dynamicBgBpmSync = useUiStore((s) => s.settings.dynamicBgBpmSync);
  const staticBgStyle = useUiStore((s) => s.settings.staticBgStyle);
  const staticBgScroll = useUiStore((s) => s.settings.staticBgScroll);
  const staticBgBlur = useUiStore((s) => s.settings.staticBgBlur);
  const staticBgBrightness = useUiStore((s) => s.settings.staticBgBrightness);
  const staticBgHideCover = useUiStore((s) => s.settings.staticBgHideCover);
  const staticBgCompactControls = useUiStore(
    (s) => s.settings.staticBgCompactControls,
  );
  const staticBgCornerLyrics = useUiStore(
    (s) => s.settings.staticBgCornerLyrics,
  );
  const trackAlbumKey = usePlayerStore((s) =>
    staticBgAlbumKey(s.queue[s.currentIndex] ?? null),
  );
  const perTrackStyle = useUiStore(
    (s) => s.settings.perTrackImmersiveStyle,
  );
  // With per-track styles off the sliders edit one shared entry; every album's
  // own entry stays saved and resumes when the switch is turned back on.
  const currentAlbumKey = perTrackStyle
    ? trackAlbumKey
    : STATIC_BG_SHARED_KEY;
  const albumOverride = useUiStore((s) =>
    currentAlbumKey
      ? s.staticBgAlbumOverrides[currentAlbumKey]
      : undefined,
  );
  const setStaticBgAlbumOverride = useUiStore(
    (s) => s.setStaticBgAlbumOverride,
  );
  const updateSettings = useUiStore((s) => s.updateSettings);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const isDynamicMode = dynamicBackground;
  const isStaticMode = !dynamicBackground;
  const isNormalStatic = isStaticMode && staticBgStyle === "normal";
  const isFullscreenStatic = isStaticMode && staticBgStyle === "fullscreen";
  const albumEffect = resolveStaticBgAlbumEffect(
    albumOverride,
    staticBgBlur,
  );

  const bpmStatusText = !isDynamicMode
    ? t("dynbg.bpmOff")
    : detectedBpm !== null
      ? `${detectedBpm} BPM`
      : !isPlaying
        ? t("dynbg.bpmPaused")
        : t("dynbg.bpmDetecting");

  return (
    <div
      ref={popRef}
      className="fixed z-[70]"
      style={{
        width: `${POPOVER_WIDTH}px`,
        left: `${pos.left}px`,
        bottom: `${pos.bottom}px`,
        pointerEvents: visible ? "auto" : "none",
      }}
    >
      <div
        className={`am-glass-fade am-glass-fade--from-below ${
          visible ? "is-shown" : ""
        }`}
      >
        {/* Reuses the exact LiquidGlass variant/radius of the home lyrics/queue panel. */}
        <LiquidGlass
          variant="drawer"
          radius={20}
          reducedTransparency={reducedTransparency}
          gaussianGlass={gaussianGlass}
          className="w-full"
        >
          <div
            role="dialog"
            aria-label={t("dynbg.settingsAria")}
            className="rounded-[20px] p-3.5 space-y-3 select-none max-h-[calc(100vh-88px)] overflow-y-auto am-hide-native-scrollbar"
            style={{ color: "var(--text-primary)" }}
          >
            {/* Top segmented switcher: only renders the active mode's controls
                so the popover stays compact instead of stacking disabled sections. */}
            <div
              role="radiogroup"
              aria-label={t("dynbg.settingsAria")}
              className="grid grid-cols-2 gap-1 p-0.5 rounded-[11px]"
              style={{ backgroundColor: "var(--bg-input)" }}
            >
              <button
                type="button"
                role="radio"
                aria-checked={isDynamicMode}
                aria-label={t("dynbg.enableAria")}
                onClick={() => {
                  if (!isDynamicMode) {
                    void updateSettings({ dynamicBackground: true });
                  }
                }}
                className={`py-1.5 px-2.5 rounded-[9px] text-[12px] font-semibold transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                  isDynamicMode
                    ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-sm"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {t("dynbg.title")}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={isStaticMode}
                aria-label={t("dynbg.staticEnableAria")}
                onClick={() => {
                  if (!isStaticMode) {
                    void updateSettings({ dynamicBackground: false });
                  }
                }}
                className={`py-1.5 px-2.5 rounded-[9px] text-[12px] font-semibold transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                  isStaticMode
                    ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-sm"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {t("dynbg.staticTitle")}
              </button>
            </div>

            {isDynamicMode ? (
              <div className="space-y-3">
                {/* Style 1..5 — same inline row as the static style picker */}
                <div className="flex items-center gap-3">
                  <span
                    className="text-[12px] font-medium shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("dynbg.style")}
                  </span>
                  <div
                    className="grid grid-cols-5 gap-1 p-0.5 rounded-[10px] flex-1 min-w-0"
                    style={{ backgroundColor: "var(--bg-input)" }}
                  >
                    {BG_STYLES.map((s) => {
                      const active = dynamicBgStyle === s;
                      return (
                        <button
                          key={s}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            void updateSettings({ dynamicBgStyle: s })
                          }
                          className={`py-1.5 rounded-[8px] text-[11.5px] font-semibold transition-colors duration-150 whitespace-nowrap cursor-pointer ${
                            active
                              ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-sm"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          {t("dynbg.styleItem", { n: s })}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* BPM Sync */}
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[12.5px] font-medium">
                        {t("dynbg.bpmSync")}
                      </span>
                      {dynamicBgBpmSync && (
                        <span
                          className="px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold tabular-nums"
                          style={{
                            backgroundColor: "var(--lg-inset-bg-hover)",
                            color: "var(--text-primary)",
                          }}
                        >
                          {bpmStatusText}
                        </span>
                      )}
                    </div>
                    <div
                      className="text-[11px] mt-0.5"
                      style={{ color: "var(--text-tertiary-strong)" }}
                    >
                      {t("dynbg.bpmSyncDesc")}
                    </div>
                  </div>
                  <CapsuleSwitch
                    checked={dynamicBgBpmSync}
                    onChange={(next) =>
                      void updateSettings({ dynamicBgBpmSync: next })
                    }
                    label={t("dynbg.bpmSyncAria")}
                  />
                </div>

                {/* Speed 1..3 (manual mode only; dimmed when BPM takes over) */}
                <div
                  className={`flex items-center gap-3 transition-opacity duration-150 ${
                    dynamicBgBpmSync ? "opacity-40" : "opacity-100"
                  }`}
                >
                  <span
                    className="text-[12px] font-medium shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("dynbg.speed")}
                    {dynamicBgBpmSync && (
                      <span
                        className="ml-2 text-[10.5px]"
                        style={{ color: "var(--text-tertiary-strong)" }}
                      >
                        {t("dynbg.bpmManaged")}
                      </span>
                    )}
                  </span>
                  <div
                    className="grid grid-cols-3 gap-1 p-0.5 rounded-[10px] flex-1 min-w-0"
                    style={{ backgroundColor: "var(--bg-input)" }}
                  >
                    {BG_SPEEDS.map((sp) => {
                      const active = !dynamicBgBpmSync && dynamicBgSpeed === sp;
                      return (
                        <button
                          key={sp}
                          type="button"
                          disabled={dynamicBgBpmSync}
                          aria-pressed={active}
                          onClick={() =>
                            void updateSettings({ dynamicBgSpeed: sp })
                          }
                          className={`py-1.5 rounded-[8px] text-[12px] font-semibold transition-colors duration-150 ${
                            dynamicBgBpmSync
                              ? "cursor-not-allowed text-[var(--text-tertiary)]"
                              : active
                                ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-sm cursor-pointer"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                          }`}
                        >
                          {t("dynbg.speedItem", { n: sp })}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                {/* Inline style row: Normal vs Full Cover */}
                <div className="flex items-center justify-between gap-3">
                  <span
                    className="text-[12px] font-medium shrink-0"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("dynbg.staticStyle")}
                  </span>
                  <div
                    className="grid grid-cols-2 gap-1 p-0.5 rounded-[10px] w-[216px]"
                    style={{ backgroundColor: "var(--bg-input)" }}
                  >
                    {(["normal", "fullscreen"] as StaticBgStyle[]).map(
                      (mode) => {
                        const active = staticBgStyle === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              void updateSettings({ staticBgStyle: mode })
                            }
                            className={`py-1 px-2 rounded-[8px] text-[11.5px] font-semibold transition-colors duration-150 whitespace-nowrap truncate cursor-pointer ${
                              active
                                ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-sm"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                            }`}
                          >
                            {mode === "normal"
                              ? t("dynbg.staticStyleNormal")
                              : t("dynbg.staticStyleFullscreen")}
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>

                {/* Background brightness: applies to both static styles */}
                <div className="space-y-1">
                  <div
                    className="flex items-center justify-between text-[11.5px] font-medium"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <span>{t("dynbg.staticBrightness")}</span>
                    <span
                      className="text-[10.5px] tabular-nums"
                      style={{ color: "var(--text-tertiary-strong)" }}
                    >
                      {Math.round(staticBgBrightness * 100)}%
                    </span>
                  </div>
                  <AmSlider
                    value={staticBgBrightness * 100}
                    min={45}
                    max={100}
                    step={1}
                    variant="theme"
                    tone="accent"
                    ariaLabel={t("dynbg.staticBrightnessAria")}
                    onChange={(v) =>
                      void updateSettings({
                        staticBgBrightness: Math.round(v) / 100,
                      })
                    }
                  />
                </div>

                {/* Full-bleed cover options: only shown in Full Cover style */}
                {isFullscreenStatic && (
                  <div className="space-y-2.5 pt-0.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="text-[12.5px] font-medium">
                        {t("dynbg.staticScroll")}
                      </div>
                      <CapsuleSwitch
                        checked={staticBgScroll}
                        onChange={(next) =>
                          void updateSettings({ staticBgScroll: next })
                        }
                        label={t("dynbg.staticScrollAria")}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <div className="text-[12.5px] font-medium">
                        {t("dynbg.staticCompactControls")}
                      </div>
                      <CapsuleSwitch
                        checked={staticBgCompactControls}
                        onChange={(next) =>
                          void updateSettings({
                            staticBgCompactControls: next,
                          })
                        }
                        label={t("dynbg.staticCompactControlsAria")}
                      />
                    </div>

                    <div className="flex items-center justify-between gap-3">
                      <div className="text-[12.5px] font-medium">
                        {t("dynbg.staticCornerLyrics")}
                      </div>
                      <CapsuleSwitch
                        checked={staticBgCornerLyrics}
                        onChange={(next) =>
                          void updateSettings({
                            staticBgCornerLyrics: next,
                          })
                        }
                        label={t("dynbg.staticCornerLyricsAria")}
                      />
                    </div>

                    {/* Side-by-side per-album sliders to keep vertical height tight */}
                    <div className="grid grid-cols-2 gap-3 pt-0.5">
                      <div className="space-y-1 min-w-0">
                        <div
                          className="flex items-center justify-between gap-1 text-[11.5px] font-medium"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <span className="truncate">{t("dynbg.staticBlur")}</span>
                          <span
                            className="text-[10.5px] tabular-nums shrink-0"
                            style={{ color: "var(--text-tertiary-strong)" }}
                          >
                            {Math.round(
                              (albumEffect.blurPx / STATIC_BG_BLUR_MAX_PX) *
                                100,
                            )}%
                          </span>
                        </div>
                        <AmSlider
                          value={albumEffect.blurPx}
                          min={0}
                          max={STATIC_BG_BLUR_MAX_PX}
                          step={STATIC_BG_BLUR_MAX_PX / 100}
                          disabled={!currentAlbumKey}
                          variant="theme"
                          tone="accent"
                          commitOnRelease
                          ariaLabel={t("dynbg.staticBlurAria")}
                          onPreviewChange={(v) => {
                            if (v === null || !currentAlbumKey) return;
                            setStaticBgAlbumOverride(
                              currentAlbumKey,
                              { blur: v },
                              false,
                            );
                          }}
                          onChange={(v) => {
                            if (!currentAlbumKey) return;
                            setStaticBgAlbumOverride(
                              currentAlbumKey,
                              { blur: v },
                              true,
                            );
                          }}
                        />
                      </div>

                      <div
                        className={`space-y-1 min-w-0 transition-opacity duration-150 ${
                          staticBgScroll ? "opacity-40" : "opacity-100"
                        }`}
                      >
                        <div
                          className="flex items-center justify-between gap-1 text-[11.5px] font-medium"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          <span className="truncate">
                            {t("dynbg.staticPosition")}
                          </span>
                          <span
                            className="text-[10.5px] tabular-nums shrink-0"
                            style={{ color: "var(--text-tertiary-strong)" }}
                          >
                            {Math.round(albumEffect.positionY)}%
                          </span>
                        </div>
                        <AmSlider
                          value={albumEffect.positionY}
                          min={0}
                          max={100}
                          step={1}
                          disabled={staticBgScroll || !currentAlbumKey}
                          variant="theme"
                          tone="accent"
                          commitOnRelease
                          ariaLabel={t("dynbg.staticPositionAria")}
                          onPreviewChange={(v) => {
                            if (v === null || !currentAlbumKey) return;
                            setStaticBgAlbumOverride(
                              currentAlbumKey,
                              { positionY: Math.round(v) },
                              false,
                            );
                          }}
                          onChange={(v) => {
                            if (!currentAlbumKey) return;
                            setStaticBgAlbumOverride(
                              currentAlbumKey,
                              { positionY: Math.round(v) },
                              true,
                            );
                          }}
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Shared section: hiding the foreground album cover applies to
                dynamic and full-bleed static modes; disabled in Normal static
                blur mode where the cover card is the sole artwork anchor. */}
            <div
              className="h-px"
              style={{ backgroundColor: "var(--border-subtle)" }}
            />
            <div
              inert={isNormalStatic || undefined}
              className={`flex items-center justify-between gap-3 transition-opacity duration-150 ${
                isNormalStatic
                  ? "opacity-40 pointer-events-none"
                  : "opacity-100"
              }`}
            >
              <div className="text-[12.5px] font-medium">
                {t("dynbg.staticHideCover")}
              </div>
              <CapsuleSwitch
                checked={!isNormalStatic && staticBgHideCover}
                disabled={isNormalStatic}
                onChange={(next) =>
                  void updateSettings({ staticBgHideCover: next })
                }
                label={t("dynbg.staticHideCoverAria")}
              />
            </div>
          </div>
        </LiquidGlass>
      </div>
    </div>
  );
}
