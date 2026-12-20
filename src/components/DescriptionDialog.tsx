import { useRef } from "react";
import { useDialogTransition } from "../hooks/useDialogTransition";
import { useI18n } from "../i18n";
import { useScrollEdges } from "../lib/useScrollEdges";
import { useUiStore } from "../store/useUiStore";
import { NativeAutoHideScrollbar } from "./AutoHideScrollbar";
import { LiquidGlass } from "./LiquidGlass";

interface DescriptionDialogProps {
  open: boolean;
  /** Full, untruncated text. Rendered as-is, line breaks preserved. */
  text: string;
  onClose: () => void;
}

/**
 * Full-text reader for album / single descriptions. Same native modal sheet as
 * the settings window (shared `am-dialog` + `LiquidGlass variant="drawer"` glass
 * surface, same fade in / fade out timing) but with nothing in it except the text:
 * no header, no close button — clicking the scrim or pressing Esc dismisses it.
 */
export function DescriptionDialog(props: DescriptionDialogProps) {
  if (!props.open) return null;
  return <DescriptionDialogContent {...props} />;
}

function DescriptionDialogContent({
  open,
  text,
  onClose,
}: DescriptionDialogProps) {
  const { t } = useI18n();
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const { dialogProps } = useDialogTransition(open, onClose);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const edges = useScrollEdges(scrollRef, `${open}-${text}`);

  return (
    <dialog
      aria-label={t("common.fullDescription")}
      {...dialogProps}
      className={`${dialogProps.className} am-dialog-glass`}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className="w-full"
      >
        <div className="relative">
          <div
            ref={scrollRef}
            className="px-6 py-5 max-h-[72vh] overflow-y-auto am-hide-native-scrollbar select-text whitespace-pre-line text-[13.5px] leading-relaxed"
            style={{ color: "var(--text-secondary)" }}
          >
            {text}
          </div>
          <NativeAutoHideScrollbar
            scrollRef={scrollRef}
            className="right-0 top-0 bottom-0 z-10"
          />
          {/* 与全局页面一致的上/下渐变：顶部滚动后淡入，底部还有内容时淡入 */}
          <div
            aria-hidden="true"
            className="am-header-scrim pointer-events-none absolute inset-x-0 top-0 h-[72px] z-[5] transition-opacity duration-200"
            style={{ opacity: edges.atTop ? 0 : 1 }}
          />
          <div
            aria-hidden="true"
            className="am-bottom-veil pointer-events-none absolute inset-x-0 bottom-0 h-[56px] z-[5] transition-opacity duration-200"
            style={{ opacity: edges.atBottom ? 0 : 1 }}
          />
        </div>
      </LiquidGlass>
    </dialog>
  );
}
