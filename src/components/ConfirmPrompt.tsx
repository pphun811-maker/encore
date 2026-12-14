import { useEffect } from "react";
import { useI18n } from "../i18n";
import { useUiStore } from "../store/useUiStore";
import { LiquidGlass } from "./LiquidGlass";

/**
 * One-line decision prompt shown above the dock — the same liquid-glass capsule
 * the "已将《…》加入下一首播放" toast uses, so asking for an answer never
 * interrupts the page with a sheet: text on the left, 确认 / 取消 on the right.
 *
 * The immersive stage answers the same request inline in its transport row
 * instead, so this only renders while that view is closed.
 */
export function ConfirmPrompt() {
  const { t } = useI18n();
  const request = useUiStore((s) => s.confirm);
  const dismissConfirm = useUiStore((s) => s.dismissConfirm);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);

  const active = Boolean(request) && !lyricsOpen;

  // Esc answers "取消", matching every other sheet in the app.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        dismissConfirm(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, dismissConfirm]);

  if (!request || !active) return null;

  return (
    <div
      role="alertdialog"
      aria-label={request.title}
      className={`absolute bottom-[98px] z-[61] -translate-x-1/2 ${
        sidebarCollapsed
          ? "left-1/2"
          : "left-[calc(264px+(100%-264px)/2)]"
      }`}
    >
      <div className="am-glass-toast-in">
        <LiquidGlass
          variant="pill"
          radius={999}
          reducedTransparency={reducedTransparency}
          gaussianGlass={gaussianGlass}
        >
          <div className="pl-4 pr-1.5 h-[40px] flex items-center gap-3 whitespace-nowrap">
            <span className="text-[13px] font-semibold tracking-[-0.01em]">
              {request.title}
            </span>
            <span className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => dismissConfirm(true)}
                className="am-pressable h-[28px] px-3 rounded-full text-[12.5px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: "var(--lg-inset-bg-hover)",
                  color: "var(--accent)",
                }}
              >
                {request.confirmLabel ?? t("common.confirm")}
              </button>
              <button
                type="button"
                onClick={() => dismissConfirm(false)}
                className="am-pressable h-[28px] px-3 rounded-full text-[12.5px] font-semibold cursor-pointer"
                style={{
                  backgroundColor: "var(--lg-inset-bg-hover)",
                  color: "var(--text-secondary)",
                }}
              >
                {request.cancelLabel ?? t("common.cancel")}
              </button>
            </span>
          </div>
        </LiquidGlass>
      </div>
    </div>
  );
}
