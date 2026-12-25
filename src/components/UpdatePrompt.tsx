import { useRef } from "react";
import { useAnimatedPresence } from "../hooks/useAnimatedPresence";
import { useI18n } from "../i18n";
import { GLASS_FADE_MS } from "../lib/motion";
import { useUiStore } from "../store/useUiStore";
import { useUpdateStore } from "../store/useUpdateStore";
import { LiquidGlass } from "./LiquidGlass";

/**
 * Non-intrusive update notification capsule above the player dock.
 * Reuses the exact same pill glass & bottom-up fade as ConfirmPrompt and Toast,
 * and stays completely unmounted whenever there is no active update prompt.
 */
export function UpdatePrompt() {
  const status = useUpdateStore((s) => s.status);
  const dismissedBanner = useUpdateStore((s) => s.dismissedBanner);
  const lyricsOpen = useUiStore((s) => s.lyricsOpen);
  const hasConfirm = useUiStore((s) => Boolean(s.confirm));

  const active =
    (status === "available" ||
      status === "downloading" ||
      status === "installing") &&
    !dismissedBanner &&
    !lyricsOpen &&
    !hasConfirm;

  const presence = useAnimatedPresence(active, GLASS_FADE_MS);
  if (!presence.mounted) return null;

  return <UpdatePromptContent visible={presence.visible} />;
}

function UpdatePromptContent({ visible }: { visible: boolean }) {
  const { t } = useI18n();
  const status = useUpdateStore((s) => s.status);
  const availableVersion = useUpdateStore((s) => s.availableVersion);
  const progressPercent = useUpdateStore((s) => s.progressPercent);
  const downloadAndInstall = useUpdateStore((s) => s.downloadAndInstall);
  const dismissBanner = useUpdateStore((s) => s.dismissBanner);

  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);

  const lastVersionRef = useRef(availableVersion);
  if (availableVersion) lastVersionRef.current = availableVersion;
  const displayVersion = availableVersion ?? lastVersionRef.current ?? "";

  const busy = status === "downloading" || status === "installing";
  const label =
    status === "installing"
      ? t("update.installing")
      : status === "downloading"
        ? progressPercent !== null
          ? t("update.downloadingPct", { pct: progressPercent })
          : t("update.downloading")
        : t("update.promptAvailable", { version: displayVersion });

  return (
    <div
      role="status"
      aria-live="polite"
      className={`absolute bottom-[98px] z-[60] -translate-x-1/2 ${
        sidebarCollapsed
          ? "left-1/2"
          : "left-[calc(264px+(100%-264px)/2)]"
      } ${visible ? "" : "pointer-events-none"}`}
    >
      <div
        className={`am-glass-fade am-glass-fade--from-below ${
          visible ? "is-shown" : ""
        }`}
      >
        <LiquidGlass
          variant="pill"
          radius={999}
          reducedTransparency={reducedTransparency}
          gaussianGlass={gaussianGlass}
        >
          <div className="pl-4 pr-1.5 h-[40px] flex items-center gap-3 whitespace-nowrap">
            <span className="text-[13px] font-semibold tracking-[-0.01em] tabular-nums">
              {label}
            </span>
            {!busy && (
              <span className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => void downloadAndInstall()}
                  className="am-pressable h-[28px] px-3 rounded-full text-[12.5px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--lg-inset-bg-hover)",
                    color: "var(--accent)",
                  }}
                >
                  {t("update.updateNow")}
                </button>
                <button
                  type="button"
                  onClick={dismissBanner}
                  className="am-pressable h-[28px] px-3 rounded-full text-[12.5px] font-semibold cursor-pointer"
                  style={{
                    backgroundColor: "var(--lg-inset-bg-hover)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {t("update.later")}
                </button>
              </span>
            )}
          </div>
        </LiquidGlass>
      </div>
    </div>
  );
}
