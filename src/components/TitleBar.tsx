import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Minus, Square, Copy, X } from "lucide-react";
import { isTauriRuntime } from "../lib/tauri";

interface TitleBarProps {
  title?: string;
}

export function TitleBar({ title }: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);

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
      data-tauri-drag-region
      className="h-10 shrink-0 flex items-center justify-between pl-6 pr-2 select-none"
      style={{ borderBottom: "1px solid var(--border-subtle)" }}
    >
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 text-[13px] font-medium truncate"
        style={{ color: "var(--text-secondary)" }}
      >
        {title || ""}
      </div>

      <div className="flex items-center gap-0.5">
        <button
          type="button"
          onClick={handleMinimize}
          aria-label="最小化"
          className="w-9 h-7 rounded-md flex items-center justify-center transition-colors duration-150 hover:bg-[var(--bg-hover)]"
          style={{ color: "var(--text-secondary)" }}
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={handleToggleMaximize}
          aria-label={maximized ? "还原窗口" : "最大化"}
          className="w-9 h-7 rounded-md flex items-center justify-center transition-colors duration-150 hover:bg-[var(--bg-hover)]"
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
          className="w-9 h-7 rounded-md flex items-center justify-center transition-colors duration-150 hover:bg-[#e81123] hover:text-white"
          style={{ color: "var(--text-secondary)" }}
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </header>
  );
}
