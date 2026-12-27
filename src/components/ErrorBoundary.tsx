import { Component, type ErrorInfo, type ReactNode } from "react";
import { isTauriRuntime } from "../lib/tauri";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  copied: boolean;
}

/**
 * Top-level fallback for the frameless transparent Tauri window so an uncaught
 * render error never collapses into an invisible, unclosable ghost window.
 */
export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null, copied: false };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary] Uncaught render error:", error, info.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleCopy = () => {
    const err = this.state.error;
    if (!err) return;
    const text = `${err.name}: ${err.message}\n${err.stack ?? ""}`.trim();
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(() => {
        this.setState({ copied: true });
        window.setTimeout(() => this.setState({ copied: false }), 2000);
      });
    }
  };

  private handleCloseWindow = async () => {
    if (!isTauriRuntime()) {
      window.close();
      return;
    }
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().close();
    } catch {
      window.close();
    }
  };

  render() {
    const { error, copied } = this.state;
    if (!error) return this.props.children;

    return (
      <div
        className="w-screen h-screen flex flex-col rounded-[28px] overflow-hidden select-none"
        style={{
          backgroundColor: "var(--bg-window, #1c1c1e)",
          color: "var(--text-primary, #f5f5f7)",
          border: "1px solid var(--border-subtle, rgba(255,255,255,0.12))",
        }}
      >
        <div
          data-tauri-drag-region
          className="h-11 px-4 flex items-center justify-between shrink-0"
        >
          <span className="text-[13px] font-medium opacity-75 pointer-events-none">
            Encore
          </span>
          <button
            type="button"
            onClick={() => void this.handleCloseWindow()}
            className="px-2.5 py-1 rounded-md text-[12px] opacity-80 hover:opacity-100 hover:bg-[var(--bg-hover)] transition-colors"
          >
            关闭窗口
          </button>
        </div>

        <div className="flex-1 flex items-center justify-center p-6">
          <div
            className="w-full max-w-[460px] rounded-[20px] p-6 space-y-4"
            style={{
              backgroundColor: "var(--bg-input, rgba(255,255,255,0.06))",
              border: "1px solid var(--border-subtle, rgba(255,255,255,0.12))",
            }}
          >
            <div className="space-y-1.5">
              <h1 className="text-[17px] font-semibold">界面发生异常</h1>
              <p className="text-[13px] opacity-75 leading-relaxed">
                渲染过程中捕获到未处理错误。你可以重新加载界面，或复制错误信息以便排查。
              </p>
            </div>

            <pre
              className="text-[12px] leading-relaxed p-3 rounded-xl overflow-auto max-h-40 select-text whitespace-pre-wrap break-all font-mono"
              style={{
                backgroundColor: "var(--bg-input, rgba(255,255,255,0.06))",
                border: "1px solid var(--border-subtle, rgba(255,255,255,0.12))",
              }}
            >
              {error.message || String(error)}
            </pre>

            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={this.handleReload}
                className="px-4 py-2 rounded-full text-[13px] font-medium bg-[var(--accent,#fa233b)] text-[var(--accent-ink,#ffffff)] hover:opacity-90 transition-opacity"
              >
                重新加载
              </button>
              <button
                type="button"
                onClick={this.handleCopy}
                className="px-4 py-2 rounded-full text-[13px] font-medium hover:bg-[var(--bg-hover)] transition-colors"
                style={{
                  backgroundColor: "var(--bg-input, rgba(255,255,255,0.08))",
                  border: "1px solid var(--border-subtle, rgba(255,255,255,0.14))",
                }}
              >
                {copied ? "已复制" : "复制错误信息"}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
}
