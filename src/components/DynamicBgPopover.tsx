import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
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

function ModeRadioDot({ selected }: { selected: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="w-[18px] h-[18px] rounded-full flex items-center justify-center shrink-0 transition-colors duration-150"
      style={{
        backgroundColor: selected ? "var(--accent)" : "transparent",
        border: selected
          ? "1.5px solid var(--accent)"
          : "1.5px solid var(--text-tertiary)",
      }}
    >
      <span
        className={`w-[7px] h-[7px] rounded-full bg-white transition-transform duration-150 ${
          selected ? "scale-100" : "scale-0"
        }`}
      />
    </span>
  );
}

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
    const popW = 340;
    const rawLeft = rect.left + rect.width / 2 - popW / 2;
    const clampedLeft = Math.max(
      12,
      Math.min(window.innerWidth - popW - 12, rawLeft),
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
  const updateSettings = useUiStore((s) => s.updateSettings);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const isDynamicMode = dynamicBackground;
  const isStaticMode = !dynamicBackground;
  const isFullscreenStatic = isStaticMode && staticBgStyle === "fullscreen";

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
      className="fixed z-[70] w-[340px]"
      style={{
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
                  {/* Section 1: Dynamic Background (radio master selector) */}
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
                    className="w-full flex items-center justify-between gap-3 py-0.5 rounded-[10px] text-left cursor-pointer hover:opacity-90 transition-opacity"
                  >
                    <span className="text-[13px] font-semibold tracking-tight">
                      {t("dynbg.title")}
                    </span>
                    <ModeRadioDot selected={isDynamicMode} />
                  </button>

                  <div
                    inert={!isDynamicMode || undefined}
                    className={`space-y-3 transition-opacity duration-150 ${
                      isDynamicMode
                        ? "opacity-100"
                        : "opacity-40 pointer-events-none"
                    }`}
                  >
                    {/* Style 1..5 */}
                    <div className="space-y-1.5">
                      <div
                        className="text-[11.5px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("dynbg.style")}
                      </div>
                      <div
                        className="grid grid-cols-5 gap-1 p-0.5 rounded-[10px]"
                        style={{ backgroundColor: "var(--bg-input)" }}
                      >
                        {BG_STYLES.map((s) => {
                          const active = dynamicBgStyle === s;
                          return (
                            <button
                              key={s}
                              type="button"
                              disabled={!isDynamicMode}
                              aria-pressed={active}
                              onClick={() =>
                                void updateSettings({ dynamicBgStyle: s })
                              }
                              className={`py-1.5 rounded-[8px] text-[11.5px] font-semibold transition-colors duration-150 whitespace-nowrap ${
                                !isDynamicMode
                                  ? "cursor-not-allowed text-[var(--text-tertiary)]"
                                  : active
                                    ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-sm cursor-pointer"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                              }`}
                            >
                              {t("dynbg.styleItem", { n: s })}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* BPM Sync */}
                    <div className="flex items-center justify-between gap-3 pt-0.5">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-[12.5px] font-medium">
                            {t("dynbg.bpmSync")}
                          </span>
                          {isDynamicMode && dynamicBgBpmSync && (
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
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          {t("dynbg.bpmSyncDesc")}
                        </div>
                      </div>
                      <CapsuleSwitch
                        checked={dynamicBgBpmSync}
                        disabled={!isDynamicMode}
                        onChange={(next) =>
                          void updateSettings({ dynamicBgBpmSync: next })
                        }
                        label={t("dynbg.bpmSyncAria")}
                      />
                    </div>

                    {/* Speed 1..3 (manual mode only; disabled when BPM takes over) */}
                    <div
                      className={`space-y-1.5 transition-opacity duration-150 ${
                        dynamicBgBpmSync ? "opacity-40" : "opacity-100"
                      }`}
                    >
                      <div
                        className="flex items-center justify-between text-[11.5px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <span>{t("dynbg.speed")}</span>
                        {dynamicBgBpmSync && (
                          <span
                            className="text-[10.5px]"
                            style={{ color: "var(--text-tertiary)" }}
                          >
                            {t("dynbg.bpmManaged")}
                          </span>
                        )}
                      </div>
                      <div
                        className="grid grid-cols-3 gap-1 p-0.5 rounded-[10px]"
                        style={{ backgroundColor: "var(--bg-input)" }}
                      >
                        {BG_SPEEDS.map((sp) => {
                          const active =
                            !dynamicBgBpmSync && dynamicBgSpeed === sp;
                          return (
                            <button
                              key={sp}
                              type="button"
                              disabled={!isDynamicMode || dynamicBgBpmSync}
                              aria-pressed={active}
                              onClick={() =>
                                void updateSettings({ dynamicBgSpeed: sp })
                              }
                              className={`py-1.5 rounded-[8px] text-[12px] font-semibold transition-colors duration-150 ${
                                !isDynamicMode || dynamicBgBpmSync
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

                  <div
                    className="h-px"
                    style={{ backgroundColor: "var(--border-subtle)" }}
                  />

                  {/* Section 2: Static Background (radio master selector) */}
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
                    className="w-full flex items-center justify-between gap-3 py-0.5 rounded-[10px] text-left cursor-pointer hover:opacity-90 transition-opacity"
                  >
                    <span className="text-[13px] font-semibold tracking-tight">
                      {t("dynbg.staticTitle")}
                    </span>
                    <ModeRadioDot selected={isStaticMode} />
                  </button>

                  <div
                    inert={!isStaticMode || undefined}
                    className={`space-y-3 transition-opacity duration-150 ${
                      isStaticMode
                        ? "opacity-100"
                        : "opacity-40 pointer-events-none"
                    }`}
                  >
                    {/* Static style: Normal (ultra-blurred) vs Full-Bleed Cover (Experimental) */}
                    <div className="space-y-1.5">
                      <div
                        className="text-[11.5px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {t("dynbg.staticStyle")}
                      </div>
                      <div
                        className="grid grid-cols-2 gap-1 p-0.5 rounded-[10px]"
                        style={{ backgroundColor: "var(--bg-input)" }}
                      >
                        {(["normal", "fullscreen"] as StaticBgStyle[]).map(
                          (mode) => {
                            const active = staticBgStyle === mode;
                            return (
                              <button
                                key={mode}
                                type="button"
                                disabled={!isStaticMode}
                                aria-pressed={active}
                                onClick={() =>
                                  void updateSettings({ staticBgStyle: mode })
                                }
                                className={`py-1.5 px-2 rounded-[8px] text-[11.5px] font-semibold transition-colors duration-150 whitespace-nowrap truncate ${
                                  !isStaticMode
                                    ? "cursor-not-allowed text-[var(--text-tertiary)]"
                                    : active
                                      ? "bg-[var(--bg-segment-active)] text-[var(--text-primary)] shadow-sm cursor-pointer"
                                      : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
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

                    {/* Background brightness: applies to both static styles.
                        100% = untouched artwork, 45% is the dimmest allowed. */}
                    <div className="space-y-1.5">
                      <div
                        className="flex items-center justify-between text-[11.5px] font-medium"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <span>{t("dynbg.staticBrightness")}</span>
                        <span
                          className="text-[10.5px] tabular-nums"
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          {Math.round(staticBgBrightness * 100)}%
                        </span>
                      </div>
                      <AmSlider
                        value={staticBgBrightness * 100}
                        min={45}
                        max={100}
                        step={1}
                        disabled={!isStaticMode}
                        variant="theme"
                        tone="accent"
                        ariaLabel={t("dynbg.staticBrightnessAria")}
                        onChange={(v) =>
                          void updateSettings({ staticBgBrightness: Math.round(v) / 100 })
                        }
                      />
                    </div>

                    {/* Full-bleed cover sub-options (disabled in Normal blur mode) */}
                    <div
                      inert={!isFullscreenStatic || undefined}
                      className={`space-y-3 transition-opacity duration-150 ${
                        isFullscreenStatic
                          ? "opacity-100"
                          : "opacity-40 pointer-events-none"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="text-[12.5px] font-medium">
                          {t("dynbg.staticScroll")}
                        </div>
                        <CapsuleSwitch
                          checked={staticBgScroll}
                          disabled={!isFullscreenStatic}
                          onChange={(next) =>
                            void updateSettings({ staticBgScroll: next })
                          }
                          label={t("dynbg.staticScrollAria")}
                        />
                      </div>

                      <div className="flex items-center justify-between gap-3">
                        <div className="text-[12.5px] font-medium">
                          {t("dynbg.staticBlur")}
                        </div>
                        <CapsuleSwitch
                          checked={staticBgBlur}
                          disabled={!isFullscreenStatic}
                          onChange={(next) =>
                            void updateSettings({ staticBgBlur: next })
                          }
                          label={t("dynbg.staticBlurAria")}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Shared section: hiding the foreground album cover applies to
                      dynamic AND static backgrounds, leaving the player alone. */}
                  <div
                    className="h-px"
                    style={{ backgroundColor: "var(--border-subtle)" }}
                  />
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-[12.5px] font-medium">
                      {t("dynbg.staticHideCover")}
                    </div>
                    <CapsuleSwitch
                      checked={staticBgHideCover}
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
