import { useEffect, useState, type WheelEvent } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ChevronLeft, ChevronRight, Copy, Minus, Square, X } from "lucide-react";
import { isTauriRuntime } from "../lib/tauri";
import { useUiStore } from "../store/useUiStore";
import { LiquidGlass } from "./LiquidGlass";

interface TitleBarProps {
  title?: string;
  scrolled: boolean;
  onHeaderWheel?: (e: WheelEvent<HTMLElement>) => void;
}

export function TitleBar({ title, scrolled, onHeaderWheel }: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);

  const history = useUiStore((s) => s.history);
  const historyIndex = useUiStore((s) => s.historyIndex);
  const goBack = useUiStore((s) => s.goBack);
  const goForward = useUiStore((s) => s.goForward);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);

  const canGoBack = historyIndex > 0;
  const canGoForward = historyIndex < history.length - 1;

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    void win.isMaximized().then(setMaximized).catch(() => {});
    const unlistenPromise = win.onResized(() => {
      void win.isMaximized().then(setMaximized).catch(() => {});
    });
    return () => {
      void unlistenPromise.then((u) => u());
    };
  }, []);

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
      className="absolute top-0 inset-x-0 h-[56px] z-20 pointer-events-none select-none flex items-center justify-between pl-4 pr-3"
    >
      {/* Progressive fade scrim when scrolled (NO backdrop-filter -> zero nesting conflicts) */}
      <div
        aria-hidden="true"
        className="am-header-scrim absolute inset-x-0 top-0 h-[76px] pointer-events-none"
        style={{ opacity: scrolled ? 1 : 0 }}
      />

      {/* Dedicated Tauri drag strip behind interactive pills; forwards wheel to <main> */}
      <div
        data-tauri-drag-region
        onWheel={onHeaderWheel}
        className="absolute inset-0 pointer-events-auto"
      />

      {/* Left: Floating Liquid Glass Back / Forward Navigation Pill */}
      <div className="relative z-10 pointer-events-auto">
        <LiquidGlass
          variant="pill"
          radius={999}
          pressSquish
          reducedTransparency={reducedTransparency}
          className="h-[34px]"
        >
          <div className="h-full flex items-center px-1 gap-0.5">
            <button
              type="button"
              onClick={goBack}
              disabled={!canGoBack}
              aria-label="后退"
              title="后退 (Alt+←)"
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
              aria-label="前进"
              title="前进 (Alt+→)"
              className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] disabled:opacity-30 disabled:cursor-default cursor-pointer"
              style={{ color: "var(--text-primary)" }}
            >
              <ChevronRight className="w-4 h-4" strokeWidth={2.2} />
            </button>
          </div>
        </LiquidGlass>
      </div>

      {/* Center: Scroll-revealed Liquid Glass Title Pill (pointer-events-none to preserve drag region) */}
      <div
        aria-hidden={!scrolled}
        className="relative z-10 pointer-events-none transition-[opacity,transform] duration-200"
        style={{
          opacity: scrolled && title ? 1 : 0,
          transform:
            scrolled && title
              ? "translateY(0) scale(1)"
              : "translateY(-4px) scale(0.96)",
          transitionTimingFunction: "var(--ease-apple)",
        }}
      >
        <LiquidGlass
          variant="pill"
          radius={999}
          reducedTransparency={reducedTransparency}
          className="h-[32px] max-w-[300px]"
        >
          <div className="h-full px-4 flex items-center justify-center">
            <span className="text-[13px] font-semibold tracking-[-0.015em] truncate">
              {title || ""}
            </span>
          </div>
        </LiquidGlass>
      </div>

      {/* Right: Floating Liquid Glass Windows Window Controls Pill */}
      <div className="relative z-10 pointer-events-auto">
        <LiquidGlass
          variant="pill"
          radius={999}
          pressSquish
          reducedTransparency={reducedTransparency}
          className="h-[34px]"
        >
          <div className="h-full flex items-center px-1 gap-0.5">
            <button
              type="button"
              onClick={handleMinimize}
              aria-label="最小化"
              title="最小化"
              className="am-pressable w-8 h-7 rounded-full flex items-center justify-center hover:bg-[var(--lg-inset-bg)] cursor-pointer"
              style={{ color: "var(--text-secondary)" }}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleToggleMaximize}
              aria-label={maximized ? "还原窗口" : "最大化"}
              title={maximized ? "还原窗口" : "最大化"}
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
              aria-label="关闭到托盘"
              title="关闭到托盘"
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
