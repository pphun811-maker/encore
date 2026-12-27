import { useLayoutEffect, useRef, type WheelEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Minus,
  Square,
  X,
} from "lucide-react";
import { useI18n } from "../i18n";
import { resizeCover } from "../lib/format";
import {
  GLASS_FADE_MS,
  MOTION_EASE,
  MOTION_MS,
  prefersReducedMotion,
} from "../lib/motion";
import { isTauriRuntime } from "../lib/tauri";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { useUiStore } from "../store/useUiStore";
import { AmPlayIcon } from "./AppleMusicIcons";
import { LiquidGlass } from "./LiquidGlass";

interface TitleBarProps {
  title?: string;
  scrolled: boolean;
  heroScrolled?: boolean;
  maximized?: boolean;
  onHeaderWheel?: (e: WheelEvent<HTMLElement>) => void;
  onScrollToTop: () => void;
  showScrollToBottom?: boolean;
  onScrollToBottom?: () => void;
}

export function TitleBar({
  title,
  scrolled,
  heroScrolled = false,
  maximized = false,
  onHeaderWheel,
  onScrollToTop,
  showScrollToBottom = false,
  onScrollToBottom,
}: TitleBarProps) {
  const { t } = useI18n();

  const history = useUiStore((s) => s.history);
  const historyIndex = useUiStore((s) => s.historyIndex);
  const goBack = useUiStore((s) => s.goBack);
  const goForward = useUiStore((s) => s.goForward);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const pageHeader = useUiStore((s) => s.pageHeader);

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < history.length - 1;
  const canNavigateHistory = canGoBack || canGoForward;

  // The context pill is scroll-revealed, so it crosses its threshold many times per session.
  // `.am-glass-fade` + the presence machine give it the same enter/exit the bottom capsule uses.
  const hasRichContext = Boolean(pageHeader?.title);
  const showPill = hasRichContext ? heroScrolled : Boolean(scrolled && title);
  const pillPresence = useAnimatedPresence(showPill, GLASS_FADE_MS);
  const bottomPresence = useAnimatedPresence(
    showScrollToBottom,
    GLASS_FADE_MS,
  );
  const topActionRef = useRef<HTMLDivElement | null>(null);
  const bottomActionRef = useRef<HTMLDivElement | null>(null);
  const topRectRef = useRef<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const bottomRectRef = useRef<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const actionPositionsRef = useRef<{ top?: number; bottom?: number }>({});

  // Keep the remaining pill anchored to the left nav pill when either action
  // button mounts or leaves; the exiting pill freezes at its old offset inside
  // the relative flex row so it does not keep a hole while fading out, and
  // still moves cleanly with the header if the sidebar collapses or resizes.
  useLayoutEffect(() => {
    if (!pillPresence.mounted) topRectRef.current = null;
    if (!bottomPresence.mounted) bottomRectRef.current = null;
    const prev = actionPositionsRef.current;
    const next: { top?: number; bottom?: number } = {};
    const actions: Array<{
      key: "top" | "bottom";
      el: HTMLDivElement | null;
      presence: typeof pillPresence;
    }> = [
      { key: "top", el: topActionRef.current, presence: pillPresence },
      { key: "bottom", el: bottomActionRef.current, presence: bottomPresence },
    ];
    for (const { key, el, presence } of actions) {
      if (!el || !presence.mounted || !presence.visible) continue;
      const left = el.offsetLeft;
      next[key] = left;
      const prevLeft = prev[key];
      if (
        prevLeft !== undefined &&
        Math.abs(prevLeft - left) > 0.5 &&
        !prefersReducedMotion()
      ) {
        void el.animate(
          [
            { transform: `translateX(${prevLeft - left}px)` },
            { transform: "translateX(0)" },
          ],
          { duration: MOTION_MS.quick, easing: MOTION_EASE.standard },
        );
      }
    }
    actionPositionsRef.current = next;
    if (pillPresence.mounted && pillPresence.visible && topActionRef.current) {
      const el = topActionRef.current;
      topRectRef.current = {
        left: el.offsetLeft,
        top: el.offsetTop,
        width: el.offsetWidth,
        height: el.offsetHeight,
      };
    }
    if (
      bottomPresence.mounted &&
      bottomPresence.visible &&
      bottomActionRef.current
    ) {
      const el = bottomActionRef.current;
      bottomRectRef.current = {
        left: el.offsetLeft,
        top: el.offsetTop,
        width: el.offsetWidth,
        height: el.offsetHeight,
      };
    }
  }, [
    pillPresence.mounted,
    pillPresence.visible,
    bottomPresence.mounted,
    bottomPresence.visible,
  ]);

  const exitingStyle = (
    rect: { left: number; top: number; width: number; height: number } | null,
  ) =>
    rect
      ? {
          position: "absolute" as const,
          left: rect.left,
          top: rect.top,
          width: rect.width,
          height: rect.height,
          zIndex: 30,
        }
      : undefined;

  const handleMinimize = () => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow().minimize();
  };

  const handleToggleMaximize = () => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow().toggleMaximize();
  };

  const handleClose = () => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow().close();
  };

  return (
    <header
      onWheel={onHeaderWheel}
      // The pills are top-aligned on the same 8px inset the sidebar uses (8px border inset
      // everywhere, 20px sidebar radius -> 28px concentric). Centring the 34px pills in the
      // 56px strip put them at 11px, i.e. 3px lower than the sidebar's own edge - visible as
      // soon as the sidebar collapses into a pill and the two sit side by side.
      className={`absolute top-0 right-0 h-[56px] z-30 pointer-events-none select-none flex items-start justify-between pt-2 pr-2 transition-[left] ${
        sidebarCollapsed ? "pl-[136px]" : "pl-4"
      }`}
      style={{
        left: sidebarCollapsed ? 0 : 264,
        transitionDuration: "var(--dur-slower)",
        transitionTimingFunction: "var(--ease-standard)",
      }}
    >
      {/* Dedicated Tauri drag strip behind interactive pills; forwards wheel to <main> */}
      <div
        data-tauri-drag-region
        onWheel={onHeaderWheel}
        className="absolute inset-0 pointer-events-auto"
      />

      {/* Left: Navigation and scroll-to-top controls */}
      <div className="relative z-10 pointer-events-auto flex items-center gap-2">
        <LiquidGlass
          variant="pill"
          radius={999}
          pressSquish
          reducedTransparency={reducedTransparency}
          gaussianGlass={gaussianGlass}
          className="h-[34px]"
        >
          <div className="h-full flex items-center px-1 gap-0.5">
            <button
              type="button"
              onClick={goBack}
              disabled={!canGoBack}
              aria-label={t("titlebar.back")}
              data-tooltip={t("titlebar.backTitle")}
              className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-30 disabled:cursor-default cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              <ChevronLeft className="w-4 h-4" strokeWidth={2.2} />
            </button>
            <div
              aria-hidden="true"
              className="w-px h-3.5"
              style={{ backgroundColor: "var(--border-subtle)" }}
            />
            <button
              type="button"
              onClick={goForward}
              disabled={!canGoForward}
              aria-label={t("titlebar.forward")}
              data-tooltip={t("titlebar.forwardTitle")}
              className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-30 disabled:cursor-default cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              <ChevronRight className="w-4 h-4" strokeWidth={2.2} />
            </button>
          </div>
        </LiquidGlass>
        {pillPresence.mounted && (
          <div
            ref={topActionRef}
            aria-hidden={!pillPresence.visible}
            style={
              pillPresence.visible ? undefined : exitingStyle(topRectRef.current)
            }
            className={`am-glass-fade shrink-0 ${
              pillPresence.visible ? "is-shown" : "pointer-events-none"
            }`}
          >
            <LiquidGlass
              variant="pill"
              radius={999}
              pressSquish
              reducedTransparency={reducedTransparency}
              gaussianGlass={gaussianGlass}
              className="w-[34px] h-[34px] shrink-0"
            >
              <div className="h-full w-full flex items-center justify-center">
                <button
                  type="button"
                  onClick={onScrollToTop}
                  disabled={!pillPresence.visible}
                  aria-label={t("titlebar.backToTop")}
                  data-tooltip={t("titlebar.backToTop")}
                  className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:cursor-default cursor-pointer"
                  style={{
                    color: "var(--text-primary)",
                    opacity: canNavigateHistory ? 1 : 0.3,
                  }}
                >
                  <ChevronUp className="w-4 h-4" strokeWidth={2.2} />
                </button>
              </div>
            </LiquidGlass>
          </div>
        )}
        {bottomPresence.mounted && (
          <div
            ref={bottomActionRef}
            aria-hidden={!bottomPresence.visible}
            style={
              bottomPresence.visible
                ? undefined
                : exitingStyle(bottomRectRef.current)
            }
            className={`am-glass-fade shrink-0 ${
              bottomPresence.visible ? "is-shown" : "pointer-events-none"
            }`}
          >
            <LiquidGlass
              variant="pill"
              radius={999}
              pressSquish
              reducedTransparency={reducedTransparency}
              gaussianGlass={gaussianGlass}
              className="w-[34px] h-[34px] shrink-0"
            >
              <div className="h-full w-full flex items-center justify-center">
                <button
                  type="button"
                  onClick={onScrollToBottom}
                  disabled={!bottomPresence.visible}
                  aria-label={t("titlebar.scrollToBottom")}
                  data-tooltip={t("titlebar.scrollToBottom")}
                  className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:cursor-default cursor-pointer"
                  style={{
                    color: "var(--text-primary)",
                    opacity: canNavigateHistory ? 1 : 0.3,
                  }}
                >
                  <ChevronUp
                    className="w-4 h-4 rotate-180"
                    strokeWidth={2.2}
                  />
                </button>
              </div>
            </LiquidGlass>
          </div>
        )}
      </div>

      {/* Center: Scroll-revealed Liquid Glass Context Pill (truly centered regardless of asymmetric side pills) */}
      {(() => {
        if (!pillPresence.mounted) return null;
        const pillTitle = pageHeader?.title || title || "";
        const pillCover = pageHeader?.coverUrl
          ? resizeCover(pageHeader.coverUrl, 64)
          : "";
        return (
          <div
            className={`absolute left-1/2 top-2 -translate-x-1/2 z-10 ${
              sidebarCollapsed
                ? "max-w-[min(360px,calc(100%-432px))]"
                : "max-w-[min(360px,calc(100%-264px))]"
            } ${
              pillPresence.visible && pageHeader?.onPlay
                ? "pointer-events-auto"
                : "pointer-events-none"
            }`}
          >
            <div
              className={`am-glass-fade ${
                pillPresence.visible ? "is-shown" : ""
              }`}
            >
              <LiquidGlass
                variant="pill"
                radius={999}
                reducedTransparency={reducedTransparency}
                gaussianGlass={gaussianGlass}
                className="h-[34px] max-w-full"
              >
                <div
                  className={`h-full flex items-center gap-2 ${
                    pillCover || pageHeader?.onPlay ? "pl-1.5 pr-1.5" : "px-4"
                  }`}
                >
                  {pillCover && (
                    <div className="am-cover-hairline w-[22px] h-[22px] rounded-full overflow-hidden shrink-0 bg-[var(--bg-card)]">
                      <img
                        src={pillCover}
                        alt=""
                        className="w-full h-full object-cover"
                      />
                    </div>
                  )}
                  <span
                    className={`text-[13px] font-semibold tracking-[-0.015em] truncate ${
                      !pillCover && pageHeader?.onPlay ? "pl-2.5" : ""
                    } ${pillCover && !pageHeader?.onPlay ? "pr-2.5" : ""}`}
                  >
                    {pillTitle}
                  </span>
                  {pageHeader?.onPlay && (
                    <button
                      type="button"
                      onClick={pageHeader.onPlay}
                      aria-label={t("common.playTrack", { name: pillTitle })}
                      data-tooltip={t("common.playAll")}
                      className="am-pressable w-[24px] h-[24px] rounded-full flex items-center justify-center text-[var(--accent-ink)] shrink-0 cursor-pointer"
                      style={{
                        background:
                          "linear-gradient(180deg, var(--accent-top) 0%, var(--accent) 100%)",
                      }}
                    >
                      <AmPlayIcon className="w-3 h-3 ml-0.5" />
                    </button>
                  )}
                </div>
              </LiquidGlass>
            </div>
          </div>
        );
      })()}

      {/* Right: Floating Liquid Glass Windows Window Controls Pill */}
      <div className="relative z-10 pointer-events-auto">
        <LiquidGlass
          variant="pill"
          radius={999}
          pressSquish
          reducedTransparency={reducedTransparency}
          gaussianGlass={gaussianGlass}
          className="h-[34px]"
        >
          <div className="h-full flex items-center px-1 gap-0.5">
            <button
              type="button"
              onClick={handleMinimize}
              aria-label={t("titlebar.minimize")}
              data-tooltip={t("titlebar.minimize")}
              className="am-pressable w-8 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleToggleMaximize}
              aria-label={maximized ? t("titlebar.restore") : t("titlebar.maximize")}
              data-tooltip={maximized ? t("titlebar.restore") : t("titlebar.maximize")}
              className="am-pressable w-8 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              {maximized ? (
                <Copy className="w-3 h-3" />
              ) : (
                <Square className="w-3 h-3" />
              )}
            </button>
            <button
              type="button"
              onClick={handleClose}
              aria-label={t("titlebar.closeToTray")}
              data-tooltip={t("titlebar.closeToTray")}
              className="am-pressable w-8 h-7 rounded-full flex items-center justify-center hover:bg-[#e81123] hover:text-white cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </LiquidGlass>
      </div>
    </header>
  );
}
