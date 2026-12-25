import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { useI18n } from "../i18n";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { getAudioLevelLabel } from "../lib/format";
import { GLASS_FADE_MS } from "../lib/motion";
import { usePlayerStore } from "../store/usePlayerStore";
import { useUiStore } from "../store/useUiStore";
import type { AudioLevel } from "../types/music";
import { AmLosslessIcon } from "./AppleMusicIcons";
import { LiquidGlass } from "./LiquidGlass";

const AUDIO_LEVELS: AudioLevel[] = ["hires", "lossless", "exhigh", "standard"];

interface AudioQualityTriggerProps {
  /** "theme" for bottom PlayerBar; "overlay" for dark fullscreen LyricsOverlay */
  variant?: "theme" | "overlay";
  /** Optional visibility callback so auto-hiding corner controls stay steady while open */
  onOpenChange?: (open: boolean) => void;
}

/**
 * Apple Music inline Audio Quality badge + floating selector popover.
 * Clicking switches audio quality in-place instead of opening the full Settings dialog.
 */
export function AudioQualityTrigger({
  variant = "theme",
  onOpenChange,
}: AudioQualityTriggerProps) {
  const { t } = useI18n();
  const audioLevel = useUiStore((s) => s.settings.audioLevel);
  const isAmTrack = usePlayerStore(
    (s) => s.queue[s.currentIndex]?.source === "am",
  );
  const updateSettings = useUiStore((s) => s.updateSettings);
  const showToast = useUiStore((s) => s.showToast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const [open, setOpen] = useState(false);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => {
    onOpenChangeRef.current?.(open);
    return () => {
      if (open) onOpenChangeRef.current?.(false);
    };
  }, [open]);
  const presence = useAnimatedPresence(open, GLASS_FADE_MS);
  const [pos, setPos] = useState<{ left: number; bottom: number }>({
    left: 0,
    bottom: 0,
  });

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  const isLossless = audioLevel === "lossless" || audioLevel === "hires";

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const rect = btnRef.current.getBoundingClientRect();
    const popW = 228;
    const rawLeft = rect.left + rect.width / 2 - popW / 2;
    const clampedLeft = Math.max(
      12,
      Math.min(window.innerWidth - popW - 12, rawLeft),
    );
    const bottom = window.innerHeight - rect.top + 10;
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

  const handleSelect = (lvl: AudioLevel) => {
    setOpen(false);
    if (lvl === audioLevel) return;
    void updateSettings({ audioLevel: lvl });
    showToast(
      t("quality.switchedToast", { label: getAudioLevelLabel(lvl).label }),
    );
  };

  const isOverlay = variant === "overlay";
  const currentInfo = getAudioLevelLabel(audioLevel);

  if (isAmTrack) {
    return isOverlay ? (
      <span
        data-tooltip={t("quality.amTooltip")}
        className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/[0.1] text-white/80 select-none"
      >
        <span className="text-[10.5px] font-semibold tracking-tight">
          {t("quality.amCodec")}
        </span>
      </span>
    ) : (
      <span
        data-tooltip={t("quality.amTooltip")}
        aria-label={t("quality.amTooltip")}
        className="h-6 px-1.5 rounded-full flex items-center gap-1 select-none shrink-0"
        style={{ color: "var(--text-secondary)" }}
      >
        <span className="text-[10px] font-semibold tracking-tight">
          {t("quality.amCodec")}
        </span>
      </span>
    );
  }

  return (
    <>
      {isOverlay ? (
        <button
          ref={btnRef}
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          data-tooltip={t("quality.currentTitle", { label: currentInfo.label })}
          className={`am-pressable inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full transition-colors duration-150 cursor-pointer ${
            open
              ? "bg-white/24 text-white"
              : "bg-white/[0.08] hover:bg-white/[0.16] text-white/78 hover:text-white"
          }`}
        >
          {isLossless && <AmLosslessIcon className="w-4 h-2.5" />}
          <span className="text-[10.5px] font-semibold tracking-tight">
            {audioLevel === "hires"
              ? t("quality.hires.overlay")
              : currentInfo.short}
          </span>
        </button>
      ) : (
        <button
          ref={btnRef}
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          data-tooltip={t("quality.currentTitle", { label: currentInfo.label })}
          aria-label={t("quality.currentAria", { label: currentInfo.label })}
          className={`am-pressable h-6 px-1.5 rounded-full flex items-center gap-1 hover:bg-[var(--lg-inset-bg-hover)] cursor-pointer ${
            open ? "bg-[var(--lg-inset-bg-hover)]" : ""
          }`}
          style={{
            color: open ? "var(--text-primary)" : "var(--text-secondary)",
          }}
        >
          {isLossless ? (
            <>
              <AmLosslessIcon className="w-[18px] h-[11px]" />
              {audioLevel === "hires" && (
                <span className="text-[9.5px] font-bold tracking-tight">
                  Hi-Res
                </span>
              )}
            </>
          ) : (
            <span className="text-[10px] font-semibold">
              {currentInfo.short}
            </span>
          )}
        </button>
      )}

      {presence.mounted &&
        createPortal(
          <div
            ref={popRef}
            className="fixed z-[70] w-[228px]"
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
              <LiquidGlass
                variant="drawer"
                radius={20}
                reducedTransparency={reducedTransparency}
                gaussianGlass={gaussianGlass}
                className="w-full"
              >
                <div
                  role="menu"
                  aria-label={t("quality.switchAria")}
                  className="p-1.5 select-none"
                  style={{ color: "var(--text-primary)" }}
                >
                  <div
                    className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-tight"
                    style={{ color: "var(--text-tertiary)" }}
                  >
                    {t("quality.title")}
                  </div>
                  <div className="space-y-0.5">
                    {AUDIO_LEVELS.map((lvl) => {
                      const info = getAudioLevelLabel(lvl);
                      const active = audioLevel === lvl;
                      const showWave = lvl === "lossless" || lvl === "hires";
                      return (
                        <button
                          key={lvl}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => handleSelect(lvl)}
                          className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-[14px] text-left cursor-pointer transition-colors duration-150 ${
                            active
                              ? "bg-[var(--bg-active)]"
                              : "hover:bg-[var(--bg-hover)]"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-[13px] font-semibold leading-tight">
                              <span>{info.label}</span>
                              {showWave && (
                                <AmLosslessIcon
                                  className="w-3.5 h-2.5 shrink-0 opacity-75"
                                  style={{
                                    color: active
                                      ? "var(--accent)"
                                      : undefined,
                                  }}
                                />
                              )}
                            </div>
                            <div
                              className="text-[11px] truncate mt-0.5"
                              style={{ color: "var(--text-secondary)" }}
                            >
                              {info.desc}
                            </div>
                          </div>
                          <span
                            className="w-4 h-4 flex items-center justify-center shrink-0"
                            style={{
                              color: "var(--accent)",
                              opacity: active ? 1 : 0,
                            }}
                          >
                            <Check
                              className="w-4 h-4"
                              strokeWidth={2.5}
                            />
                          </span>
                        </button>
                      );
                    })}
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
