import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import { useUiStore } from "../store/useUiStore";
import type { DynamicBgSpeed, DynamicBgStyle } from "../types/music";
import { GLASS_FADE_MS } from "../lib/motion";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { AmDynamicBgIcon } from "./AppleMusicIcons";
import { LiquidGlass } from "./LiquidGlass";

const BG_STYLES: DynamicBgStyle[] = [1, 2, 3, 4, 5];
const BG_SPEEDS: DynamicBgSpeed[] = [1, 2, 3];

interface DynamicBgTriggerProps {
  detectedBpm: number | null;
  isPlaying: boolean;
  onOpenChange?: (open: boolean) => void;
}

function OverlaySwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="relative inline-flex items-center p-0 w-[38px] h-[22px] rounded-full shrink-0 transition-colors duration-200 cursor-pointer"
      style={{
        backgroundColor: checked ? "var(--accent)" : "var(--lg-inset-bg-hover)",
        boxShadow: checked
          ? "inset 0 1px 1px rgba(0,0,0,0.12)"
          : "inset 0 0 0 1px var(--border-subtle)",
      }}
    >
      <span
        className="absolute top-[2px] left-[2px] w-[18px] h-[18px] rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.35)] transition-transform duration-[var(--dur-base)]"
        style={{
          transform: checked
            ? "translate3d(16px, 0, 0)"
            : "translate3d(0, 0, 0)",
          transitionTimingFunction: "var(--ease-emphasized)",
        }}
      />
    </button>
  );
}

/**
 * Floating dynamic-background control popover anchored to the immersive Dock.
 * Allows real-time switching between Styles 1–5, Speeds 1–3, and live BPM sync.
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
  const updateSettings = useUiStore((s) => s.updateSettings);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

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

  const bpmStatusText = !dynamicBackground
    ? t("dynbg.bpmOff")
    : detectedBpm !== null
      ? `${detectedBpm} BPM`
      : !isPlaying
        ? t("dynbg.bpmPaused")
        : t("dynbg.bpmDetecting");

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        data-dock-item="dynbg"
        onClick={() => setOpen((v) => !v)}
        title={
          dynamicBgBpmSync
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
          dynamicBackground || open
            ? "bg-white/24 text-white"
            : "text-white/55 hover:bg-white/12 hover:text-white/90"
        }`}
      >
        <AmDynamicBgIcon className="w-4 h-4 shrink-0" />
        <span className="am-dock-btn-label">
          <span className="am-dock-btn-text">{t("dynbg.short")}</span>
        </span>
      </button>

      {presence.mounted &&
        createPortal(
          <div
            ref={popRef}
            className="fixed z-[70] w-[340px]"
            style={{
              left: `${pos.left}px`,
              bottom: `${pos.bottom}px`,
              pointerEvents: presence.visible ? "auto" : "none",
            }}
          >
            <div
              className={`am-glass-fade am-glass-fade--from-below ${
                presence.visible ? "is-shown" : ""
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
                  className="rounded-[20px] p-3.5 space-y-3.5 select-none"
                  style={{ color: "var(--text-primary)" }}
                >
                  {/* Master toggle */}
                  <div className="flex items-center justify-between gap-3">
                    <div className="text-[13px] font-semibold tracking-tight">
                      {t("dynbg.title")}
                    </div>
                    <OverlaySwitch
                      checked={dynamicBackground}
                      onChange={(next) =>
                        void updateSettings({ dynamicBackground: next })
                      }
                      label={t("dynbg.enableAria")}
                    />
                  </div>

                  <div
                    className="h-px"
                    style={{ backgroundColor: "var(--border-subtle)" }}
                  />

                  <div
                    className={`space-y-3.5 transition-opacity duration-150 ${
                      dynamicBackground
                        ? "opacity-100"
                        : "opacity-45 pointer-events-none"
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
                              aria-pressed={active}
                              onClick={() =>
                                void updateSettings({ dynamicBgStyle: s })
                              }
                              className={`py-1.5 rounded-[8px] text-[11.5px] font-semibold transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                                active
                                  ? "bg-[var(--lg-inset-bg-hover)] text-[var(--text-primary)] shadow-sm"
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
                    <div className="flex items-center justify-between gap-3 pt-0.5">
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
                          style={{ color: "var(--text-tertiary)" }}
                        >
                          {t("dynbg.bpmSyncDesc")}
                        </div>
                      </div>
                      <OverlaySwitch
                        checked={dynamicBgBpmSync}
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
                              disabled={dynamicBgBpmSync}
                              aria-pressed={active}
                              onClick={() =>
                                void updateSettings({ dynamicBgSpeed: sp })
                              }
                              className={`py-1.5 rounded-[8px] text-[12px] font-semibold transition-colors duration-150 ${
                                dynamicBgBpmSync
                                  ? "cursor-not-allowed text-[var(--text-tertiary)]"
                                  : active
                                    ? "bg-[var(--lg-inset-bg-hover)] text-[var(--text-primary)] shadow-sm cursor-pointer"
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
                </div>
              </LiquidGlass>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
