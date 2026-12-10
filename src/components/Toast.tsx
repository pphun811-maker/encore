import { useUiStore } from "../store/useUiStore";

export function Toast() {
  const toast = useUiStore((s) => s.toast);
  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-[94px] left-1/2 -translate-x-1/2 z-[60] pointer-events-none"
    >
      <div
        className="px-4 py-2 rounded-full text-[13px] font-medium shadow-lg"
        style={{
          backgroundColor: "var(--text-primary)",
          color: "var(--bg-window)",
        }}
      >
        {toast.text}
      </div>
    </div>
  );
}
