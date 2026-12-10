import { useUiStore } from "../store/useUiStore";
import { LiquidGlass } from "./LiquidGlass";

export function Toast() {
  const toast = useUiStore((s) => s.toast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  if (!toast) return null;

  return (
    <div
      key={toast.id}
      role="status"
      aria-live="polite"
      className="absolute bottom-[98px] left-[calc(264px+(100%-264px)/2)] -translate-x-1/2 z-[60] pointer-events-none"
    >
      <div className="am-toast-in">
        <LiquidGlass
          variant="pill"
          radius={999}
          reducedTransparency={reducedTransparency}
        >
          <div className="px-4 h-[36px] flex items-center justify-center text-[13px] font-semibold tracking-[-0.01em] whitespace-nowrap">
            {toast.text}
          </div>
        </LiquidGlass>
      </div>
    </div>
  );
}
