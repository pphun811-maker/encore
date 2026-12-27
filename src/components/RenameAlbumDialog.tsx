import { useEffect, useRef, useState, type FormEvent } from "react";
import { Disc3, RotateCcw } from "lucide-react";
import { useDialogTransition } from "../hooks/useDialogTransition";
import { useI18n } from "../i18n";
import { resizeCover } from "../lib/format";
import { useAlbumWallStore } from "../store/useAlbumWallStore";
import { useUiStore } from "../store/useUiStore";
import { GlassCloseButton } from "./GlassCloseButton";
import { LiquidGlass } from "./LiquidGlass";

/**
 * 「修改专辑展示名称」玻璃弹窗：
 * 仅修改 Encore 本地专辑墙与详情页展示的标题，不改动本地音频标签，也不回写网易云。
 */
export function RenameAlbumDialog() {
  const target = useAlbumWallStore((s) => s.renameTarget);
  if (!target) return null;
  return <RenameAlbumDialogContent />;
}

function RenameAlbumDialogContent() {
  const { t } = useI18n();
  const target = useAlbumWallStore((s) => s.renameTarget);
  const setTarget = useAlbumWallStore((s) => s.setRenameTarget);
  const customTitles = useAlbumWallStore((s) => s.wall.customTitles);
  const setAlbumCustomTitle = useAlbumWallStore((s) => s.setAlbumCustomTitle);

  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);

  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const open = Boolean(target);

  const { dialogProps, requestClose } = useDialogTransition(open, () => {
    setTarget(null);
  });

  useEffect(() => {
    if (!target) return;
    setValue(target.currentName);
    const raf = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [target]);

  const hasCustomOverride = Boolean(target && customTitles[target.key]?.trim());

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!target) return;
    const trimmed = value.trim();
    if (!trimmed || trimmed === target.originalName.trim()) {
      setAlbumCustomTitle(target.key, null);
    } else {
      setAlbumCustomTitle(target.key, trimmed);
    }
    requestClose();
  };

  const handleReset = () => {
    if (!target) return;
    setAlbumCustomTitle(target.key, null);
    requestClose();
  };

  return (
    <dialog
      aria-labelledby="rename-album-dialog-title"
      {...dialogProps}
      className={`${dialogProps.className} am-dialog-glass`}
      style={{ maxWidth: "440px" }}
    >
      <LiquidGlass
        variant="drawer"
        radius={20}
        reducedTransparency={reducedTransparency}
        gaussianGlass={gaussianGlass}
        className="w-full"
      >
        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div className="flex items-start justify-between gap-4">
            <h1
              id="rename-album-dialog-title"
              className="text-[18px] font-bold tracking-[-0.02em]"
            >
              {t("albumWall.renameDialogTitle")}
            </h1>
            <GlassCloseButton
              onClick={requestClose}
              ariaLabel={t("common.close")}
            />
          </div>

          {target && (
            <div
              className="flex items-center gap-3 p-2.5 rounded-[14px]"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <span className="am-cover-hairline block w-11 h-11 rounded-[8px] overflow-hidden shrink-0 bg-[var(--bg-card)] flex items-center justify-center">
                {target.picUrl ? (
                  <img
                    src={resizeCover(target.picUrl, 96)}
                    alt=""
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Disc3
                    className="w-4 h-4"
                    style={{ color: "var(--text-tertiary)" }}
                  />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium truncate">
                  {target.originalName}
                </div>
                <div
                  className="text-[12px] truncate"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {target.artistText}
                </div>
              </div>
            </div>
          )}

          <div>
            <input
              ref={inputRef}
              type="text"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={t("albumWall.renamePlaceholder")}
              aria-label={t("albumWall.renameDialogTitle")}
              className="w-full h-[40px] px-3.5 rounded-[12px] text-[13.5px] outline-none placeholder:text-[var(--text-tertiary)] focus:ring-2 focus:ring-[var(--accent)]"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            />
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <div>
              {hasCustomOverride && (
                <button
                  type="button"
                  onClick={handleReset}
                  className="am-pressable inline-flex items-center gap-1.5 h-[36px] px-3.5 rounded-full text-[13px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{t("albumWall.renameReset")}</span>
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={requestClose}
                className="am-pressable h-[36px] px-4 rounded-full text-[13px] font-medium cursor-pointer hover:bg-[var(--bg-hover)]"
                style={{
                  backgroundColor: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-primary)",
                }}
              >
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                className="am-pressable h-[36px] px-5 rounded-full text-[13px] font-semibold text-[var(--accent-ink)] cursor-pointer"
                style={{ backgroundColor: "var(--accent)" }}
              >
                {t("common.save")}
              </button>
            </div>
          </div>
        </form>
      </LiquidGlass>
    </dialog>
  );
}
