import { useUiStore } from "../store/useUiStore";
import { LiquidGlass } from "./LiquidGlass";

export function Toast() {
  const toast = useUiStore((s) => s.toast);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  // The confirm prompt uses this exact capsule and position; while a decision
  // is pending it owns the slot, otherwise the two would stack on each other.
  const pendingConfirm = useUiStore((s) => s.confirm);
  if (!toast || pendingConfirm) return null;

  return (
    <div
      key={toast.id}
      role="status"
      aria-live="polite"
      className={`absolute bottom-[98px] -translate-x-1/2 z-[60] pointer-events-none ${
        sidebarCollapsed ? "left-1/2" : "left-[calc(264px+(100%-264px)/2)]"
      }`}
    >
      <div className="am-glass-toast-in">
        <LiquidGlass
          variant="pill"
          radius={999}
          reducedTransparency={reducedTransparency}
          gaussianGlass={gaussianGlass}
        >
          <div className="px-4 h-[36px] flex items-center justify-center text-[13px] font-semibold tracking-[-0.01em] whitespace-nowrap">
            {toast.text}
          </div>
        </LiquidGlass>
      </div>
    </div>
  );
}
