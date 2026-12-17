import { useEffect, useRef, useState } from "react";
import { Check, FolderOpen, LogOut, RefreshCw, Trash2 } from "lucide-react";
import { useDialogTransition } from "../hooks/useDialogTransition";
import { SUPPORTED_LOCALES, useI18n } from "../i18n";
import {
  formatBytes,
  formatListenDuration,
  getAudioLevelLabel,
  resizeCover,
} from "../lib/format";
import { api, isTauriRuntime } from "../lib/tauri";
import { useScrollEdges } from "../lib/useScrollEdges";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";
import type {
  AudioLevel,
  CacheStats,
  ImmersiveDockMode,
  ImmersiveMarginMode,
  KaraokeQuality,
  ListenStats,
  ArtistHeroStyle,
  PlaylistHeroStyle,
  PlaylistSortMode,
  ThemeMode,
} from "../types/music";
import { AmLosslessIcon } from "./AppleMusicIcons";
import { NativeAutoHideScrollbar } from "./AutoHideScrollbar";
import { GlassCloseButton } from "./GlassCloseButton";
import { LiquidGlass } from "./LiquidGlass";

const CACHE_LIMIT_MBS = [0, 512, 1024, 2048, 5120] as const;

const AUDIO_LEVELS: AudioLevel[] = ["standard", "exhigh", "lossless", "hires"];

function AmSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className="relative inline-flex items-center p-0 w-[42px] h-[24px] rounded-full shrink-0 transition-colors duration-200 cursor-pointer"
      style={{
        backgroundColor: checked ? "var(--accent)" : "var(--lg-inset-bg-hover)",
        boxShadow: checked
          ? "inset 0 1px 1px rgba(0,0,0,0.12)"
          : "inset 0 0 0 1px var(--border-subtle)",
      }}
    >
      <span
        className="absolute top-[2px] left-[2px] w-[20px] h-[20px] rounded-full bg-white shadow-[0_2px_6px_rgba(0,0,0,0.28)] transition-transform duration-[var(--dur-base)]"
        style={{
          transform: checked
            ? "translate3d(18px, 0, 0)"
            : "translate3d(0, 0, 0)",
          transitionTimingFunction: "var(--ease-emphasized)",
        }}
      />
    </button>
  );
}

export function SettingsDialog() {
  const { t, locale, setLocale } = useI18n();
  const open = useUiStore((s) => s.settingsOpen);
  const setOpen = useUiStore((s) => s.setSettingsOpen);
  const settings = useUiStore((s) => s.settings);
  const updateSettings = useUiStore((s) => s.updateSettings);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const setReducedTransparency = useUiStore((s) => s.setReducedTransparency);
  const gaussianGlass = useUiStore((s) => s.gaussianGlass);
  const setGaussianGlass = useUiStore((s) => s.setGaussianGlass);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const showToast = useUiStore((s) => s.showToast);

  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  // Closing is animated: the sheet fades out (same curve as the confirm sheet)
  // and only then is the dialog actually taken down.
  const { dialogRef, dialogProps, requestClose } = useDialogTransition(
    open,
    () => setOpen(false),
  );
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [karaokeRuntimeDir, setKaraokeRuntimeDir] = useState<string | null>(
    null,
  );
  const [clearing, setClearing] = useState(false);
  const [listenStats, setListenStats] = useState<ListenStats | null>(null);
  const [listenStatsLoading, setListenStatsLoading] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const scrollEdges = useScrollEdges(
    scrollRef,
    `${open}-${Boolean(user)}-${Boolean(listenStats)}-${Boolean(cacheStats)}-${listenStatsLoading}`,
  );

  const loadListenStats = async () => {
    if (!isTauriRuntime() || !user) {
      setListenStats(null);
      return;
    }
    setListenStatsLoading(true);
    try {
      setListenStats(await api.ncmListenStats());
    } catch {
      setListenStats(null);
    } finally {
      setListenStatsLoading(false);
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && dialog.open && isTauriRuntime()) {
      void api.getCacheStats().then(setCacheStats).catch(() => {});
      void api
        .karaokeStatus()
        .then((status) => setKaraokeRuntimeDir(status.runtimeDir))
        .catch(() => {});
      void loadListenStats();
    }
  }, [open]);

  const handleClearCache = async () => {
    if (!isTauriRuntime()) return;
    setClearing(true);
    try {
      const next = await api.clearAudioCache();
      setCacheStats(next);
      showToast(t("settings.cacheClearedToast"));
    } catch (err) {
      showToast(t("settings.cacheClearFailed", { error: String(err) }));
    } finally {
      setClearing(false);
    }
  };

  const refreshKaraokeRuntimeDir = async () => {
    if (!isTauriRuntime()) return;
    try {
      const status = await api.karaokeStatus();
      setKaraokeRuntimeDir(status.runtimeDir);
    } catch {
      // Keep the previously shown path
    }
  };

  const applyKaraokeModelDir = async (dir: string) => {
    await updateSettings({ karaokeModelDir: dir });
    await refreshKaraokeRuntimeDir();
  };

  const handlePickKaraokeModelDir = async () => {
    if (!isTauriRuntime()) return;
    try {
      const picked = await api.pickFolder(t("settings.karaokeModelDirPickTitle"));
      if (!picked) return;
      await applyKaraokeModelDir(picked);
    } catch (err) {
      showToast(
        t("settings.karaokeModelDirPickFailed", { error: String(err) }),
      );
    }
  };

  const maxBytes = settings.maxCacheMb * 1024 * 1024;
  const usedBytes = cacheStats?.usedBytes ?? 0;
  const audioUsedBytes = cacheStats?.audioUsedBytes ?? 0;
  const audioFileCount = cacheStats?.audioFileCount ?? 0;
  const karaokeUsedBytes = cacheStats?.karaokeUsedBytes ?? 0;
  const karaokeFileCount = cacheStats?.karaokeFileCount ?? 0;
  const cachePct =
    maxBytes > 0 ? Math.min(100, Math.round((usedBytes / maxBytes) * 100)) : 0;
  const usedPct = usedBytes > 0 ? Math.max(2, cachePct) : 0;
  const karaokePct =
    usedBytes > 0 ? Math.round(usedPct * (karaokeUsedBytes / usedBytes)) : 0;
  const audioPct = Math.max(0, usedPct - karaokePct);

  return (
    <dialog
      aria-labelledby="settings-title"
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
      <div className="flex flex-col max-h-[84vh] select-none">
        {/* Sticky Apple Sheet Header. No divider line: like the sidebar / lyrics / queue, the
            scrollable body carries the shared top+bottom edge fade (`.am-queue-mask`) instead. */}
        <div className="px-6 py-4 flex items-center justify-between shrink-0">
          <h1
            id="settings-title"
            className="text-[17px] font-bold tracking-[-0.02em]"
          >
            {t("settings.title")}
          </h1>
          <GlassCloseButton
            onClick={requestClose}
            ariaLabel={t("settings.closeAria")}
          />
        </div>

        {/* Inset Scrollable Content Area */}
        <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={scrollRef}
            data-at-top={scrollEdges.atTop ? "true" : "false"}
            data-at-bottom={scrollEdges.atBottom ? "true" : "false"}
            className="am-queue-mask flex-1 min-h-0 overflow-y-auto am-hide-native-scrollbar px-6 py-5 space-y-5"
          >
          {/* Account Card */}
          <section className="space-y-2">
            <h2
              className="px-1 text-[12px] font-semibold tracking-tight"
              style={{ color: "var(--text-tertiary)" }}
            >
              {t("settings.sectionAccount")}
            </h2>
            {user ? (
              <div
                className="flex items-center justify-between gap-3 px-4 py-3 rounded-[18px]"
                style={{
                  backgroundColor: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="am-cover-hairline w-10 h-10 rounded-full overflow-hidden shrink-0">
                    <img
                      src={resizeCover(user.avatarUrl, 96)}
                      alt={user.nickname}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 text-[14px] font-semibold truncate">
                    {user.nickname}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void logout();
                    requestClose();
                  }}
                  className="am-pressable px-3 h-8 rounded-full text-[12.5px] font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                  style={{ color: "var(--accent)" }}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{t("settings.signOut")}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  requestClose();
                  setLoginOpen(true);
                }}
                className="am-pressable w-full h-10 rounded-full text-[13.5px] font-semibold text-white cursor-pointer"
                style={{
                  background:
                    "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
                }}
              >
                {t("settings.signInNcm")}
              </button>
            )}
          </section>

          {/* NetEase listening footprint */}
          <section className="space-y-2">
            <h2
              className="px-1 text-[12px] font-semibold tracking-tight"
              style={{ color: "var(--text-tertiary)" }}
            >
              {t("settings.sectionFootprint")}
            </h2>
            {user ? (
              <div
                className="rounded-[18px] overflow-hidden"
                style={{
                  backgroundColor: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3.5">
                  <div>
                    <div
                      className="text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("settings.totalListenTime")}
                    </div>
                    <div className="mt-0.5 text-[17px] font-bold tracking-[-0.02em]">
                      {listenStatsLoading && !listenStats
                        ? t("settings.loadingShort")
                        : formatListenDuration(
                            listenStats?.totalDurationSeconds ?? 0,
                          )}
                    </div>
                  </div>
                  <div>
                    <div
                      className="text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("settings.weekListenTime")}
                    </div>
                    <div className="mt-0.5 text-[17px] font-bold tracking-[-0.02em]">
                      {listenStatsLoading && !listenStats
                        ? t("settings.loadingShort")
                        : formatListenDuration(
                            listenStats?.weekDurationSeconds ?? 0,
                          )}
                    </div>
                  </div>
                  <div>
                    <div
                      className="text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("settings.totalSongs")}
                    </div>
                    <div className="mt-0.5 text-[17px] font-bold tracking-[-0.02em]">
                      {listenStats
                        ? listenStats.listenSongs.toLocaleString(
                            locale === "en" ? "en-US" : "zh-CN",
                          )
                        : "—"}{" "}
                      <span className="text-[11.5px] font-medium">
                        {t("settings.songsUnit")}
                      </span>
                    </div>
                  </div>
                  <div>
                    <div
                      className="text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("settings.todayListenTime")}
                    </div>
                    <div className="mt-0.5 text-[17px] font-bold tracking-[-0.02em]">
                      {listenStatsLoading && !listenStats
                        ? t("settings.loadingShort")
                        : formatListenDuration(
                            listenStats?.todayDurationSeconds ?? 0,
                          )}
                    </div>
                  </div>
                </div>
                <div
                  className="mx-4 h-px"
                  style={{ backgroundColor: "var(--border-subtle)" }}
                />
                <div className="px-4 py-2.5 flex items-center justify-between gap-3">
                  <div
                    className="text-[11.5px] leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.footprintNote")}
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadListenStats()}
                    disabled={listenStatsLoading}
                    className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 disabled:opacity-50"
                    style={{ color: "var(--text-secondary)" }}
                    aria-label={t("settings.refreshStatsAria")}
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        listenStatsLoading ? "animate-spin" : ""
                      }`}
                    />
                  </button>
                </div>
              </div>
            ) : (
              <div
                className="px-4 py-3 rounded-[18px] text-[12.5px]"
                style={{
                  backgroundColor: "var(--bg-input)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                {t("settings.footprintSignInHint")}
              </div>
            )}
          </section>

          {/* Appearance & Glass */}
          <section className="space-y-2">
            <h2
              className="px-1 text-[12px] font-semibold tracking-tight"
              style={{ color: "var(--text-tertiary)" }}
            >
              {t("settings.sectionAppearance")}
            </h2>
            <div
              className="rounded-[18px] overflow-hidden"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <span className="text-[13.5px] font-medium">
                  {t("settings.language")}
                </span>
                <div
                  className="inline-grid grid-cols-2 p-0.5 rounded-[14px] w-[228px]"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {SUPPORTED_LOCALES.map((opt) => (
                    <button
                      key={opt.code}
                      type="button"
                      onClick={() => setLocale(opt.code)}
                      className={`py-1 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        locale === opt.code
                          ? "bg-[var(--bg-segment-active)] shadow-sm text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <span className="text-[13.5px] font-medium">
                  {t("settings.theme")}
                </span>
                <div
                  className="inline-grid grid-cols-3 p-0.5 rounded-[14px] w-[228px]"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {(
                    [
                      { value: "system", label: t("settings.themeSystem") },
                      { value: "light", label: t("settings.themeLight") },
                      { value: "dark", label: t("settings.themeDark") },
                    ] as Array<{ value: ThemeMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => void updateSettings({ theme: opt.value })}
                      className={`py-1 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.theme === opt.value
                          ? "bg-[var(--bg-segment-active)] shadow-sm text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    {t("settings.reducedTransparency")}
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.reducedTransparencyDesc")}
                  </div>
                </div>
                <AmSwitch
                  checked={reducedTransparency}
                  onChange={setReducedTransparency}
                  label={t("settings.reducedTransparency")}
                />
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    {t("settings.gaussianGlass")}
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.gaussianGlassDesc")}
                  </div>
                </div>
                <AmSwitch
                  checked={gaussianGlass}
                  onChange={setGaussianGlass}
                  label={t("settings.gaussianGlass")}
                />
              </div>

            </div>
          </section>

          {/* Layout */}
          <section className="space-y-2">
            <h2
              className="px-1 text-[12px] font-semibold tracking-tight"
              style={{ color: "var(--text-tertiary)" }}
            >
              {t("settings.sectionLayout")}
            </h2>
            <div
              className="rounded-[18px] overflow-hidden"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    {t("settings.immersiveMargin")}
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.immersiveMarginDesc")}
                  </div>
                </div>
                <div
                  className="inline-grid grid-cols-2 p-0.5 rounded-[14px] w-[228px] shrink-0"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {(
                    [
                      { value: "balanced", label: t("settings.marginBalanced") },
                      { value: "wide", label: t("settings.marginWide") },
                    ] as Array<{ value: ImmersiveMarginMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        void updateSettings({
                          immersiveMarginMode: opt.value,
                        })
                      }
                      className={`py-1 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.immersiveMarginMode === opt.value
                          ? "bg-[var(--bg-segment-active)] shadow-sm text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div
                    id="settings-immersive-dock-mode"
                    className="text-[13.5px] font-medium"
                  >
                    {t("settings.immersiveDockMode")}
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.immersiveDockModeDesc")}
                  </div>
                </div>
                <div
                  role="group"
                  aria-labelledby="settings-immersive-dock-mode"
                  className="inline-grid grid-cols-3 p-0.5 rounded-[14px] w-[276px] shrink-0"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {(
                    [
                      {
                        value: "always-text",
                        label: t("settings.dockAlwaysText"),
                      },
                      { value: "dynamic", label: t("settings.dockDynamic") },
                      {
                        value: "icon-only",
                        label: t("settings.dockIconOnly"),
                      },
                    ] as Array<{ value: ImmersiveDockMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={
                        settings.immersiveDockMode === opt.value
                      }
                      onClick={() =>
                        void updateSettings({
                          immersiveDockMode: opt.value,
                        })
                      }
                      className={`py-1 text-[12.5px] font-medium whitespace-nowrap rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.immersiveDockMode === opt.value
                          ? "bg-[var(--bg-segment-active)] shadow-sm text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    {t("settings.playlistCover")}
                  </div>
                </div>
                <div
                  className="inline-grid grid-cols-2 p-0.5 rounded-[14px] w-[228px] shrink-0"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {(
                    [
                      { value: "full", label: t("settings.heroFull") },
                      { value: "classic", label: t("settings.heroClassic") },
                    ] as Array<{ value: PlaylistHeroStyle; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        void updateSettings({ playlistHeroStyle: opt.value })
                      }
                      className={`py-1 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.playlistHeroStyle === opt.value
                          ? "bg-[var(--bg-segment-active)] shadow-sm text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    {t("settings.artistCover")}
                  </div>
                </div>
                <div
                  className="inline-grid grid-cols-2 p-0.5 rounded-[14px] w-[228px] shrink-0"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {(
                    [
                      { value: "full", label: t("settings.heroFull") },
                      { value: "classic", label: t("settings.heroClassic") },
                    ] as Array<{ value: ArtistHeroStyle; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        void updateSettings({ artistHeroStyle: opt.value })
                      }
                      className={`py-1 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.artistHeroStyle === opt.value
                          ? "bg-[var(--bg-segment-active)] shadow-sm text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div
                    id="settings-playlist-sort-mode"
                    className="text-[13.5px] font-medium"
                  >
                    {t("settings.playlistSortMode")}
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.playlistSortModeDesc")}
                  </div>
                </div>
                <div
                  role="group"
                  aria-labelledby="settings-playlist-sort-mode"
                  className="inline-grid grid-cols-3 p-0.5 rounded-[14px] w-[300px] shrink-0"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {(
                    [
                      {
                        value: "netease",
                        label: t("settings.playlistSortNetease"),
                      },
                      {
                        value: "create-time",
                        label: t("settings.playlistSortCreateTime"),
                      },
                      {
                        value: "update-time",
                        label: t("settings.playlistSortUpdateTime"),
                      },
                    ] as Array<{ value: PlaylistSortMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={settings.playlistSortMode === opt.value}
                      onClick={() =>
                        void updateSettings({
                          playlistSortMode: opt.value,
                        })
                      }
                      className={`py-1 text-[12.5px] font-medium whitespace-nowrap rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.playlistSortMode === opt.value
                          ? "bg-[var(--bg-segment-active)] shadow-sm text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* Playback & Audio Quality (2x2 compact Apple cards + Lyrics Toggle) */}
          <section className="space-y-2">
            <h2
              className="px-1 text-[12px] font-semibold tracking-tight"
              style={{ color: "var(--text-tertiary)" }}
            >
              {t("settings.sectionPlayback")}
            </h2>
            <div className="grid grid-cols-2 gap-2">
              {AUDIO_LEVELS.map((lvl) => {
                const info = getAudioLevelLabel(lvl);
                const checked = settings.audioLevel === lvl;
                const isLossless = lvl === "lossless" || lvl === "hires";
                return (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => void updateSettings({ audioLevel: lvl })}
                    className="am-pressable flex items-start justify-between gap-2 px-3.5 py-2.5 rounded-[16px] text-left cursor-pointer transition-colors duration-150"
                    style={{
                      backgroundColor: checked
                        ? "var(--bg-active)"
                        : "var(--bg-input)",
                      backgroundClip: "padding-box",
                      border: checked
                        ? "1px solid color-mix(in oklab, var(--accent) 42%, transparent)"
                        : "1px solid var(--border-subtle)",
                    }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[13px] font-semibold leading-snug">
                        <span>{info.label}</span>
                        {isLossless && (
                          <AmLosslessIcon
                            className="w-3.5 h-2.5 shrink-0 opacity-80"
                            style={{
                              color: checked ? "var(--accent)" : undefined,
                            }}
                          />
                        )}
                      </div>
                      <div
                        className="text-[11px] mt-0.5 truncate"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {info.desc}
                      </div>
                    </div>
                    <span
                      className="w-4 h-4 rounded-full flex items-center justify-center shrink-0 mt-0.5"
                      style={{
                        backgroundColor: checked
                          ? "var(--accent)"
                          : "transparent",
                        color: "#ffffff",
                        border: checked
                          ? "none"
                          : "1.5px solid var(--border-subtle)",
                      }}
                    >
                      {checked && <Check className="w-2.5 h-2.5" strokeWidth={3} />}
                    </span>
                  </button>
                );
              })}
            </div>

            <div
              className="rounded-[18px] overflow-hidden"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    {t("settings.karaokeQuality")}
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.karaokeQualityDesc")}
                  </div>
                </div>
                <div
                  className="inline-grid grid-cols-2 p-0.5 rounded-[14px] w-[196px] shrink-0"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {(
                    [
                      { value: "standard", label: t("settings.karaokeStandard") },
                      { value: "high", label: t("settings.karaokeHigh") },
                    ] as Array<{ value: KaraokeQuality; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        void updateSettings({ karaokeQuality: opt.value })
                      }
                      className={`py-1 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.karaokeQuality === opt.value
                          ? "bg-[var(--bg-segment-active)] shadow-sm text-[var(--text-primary)]"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    {t("settings.karaokePreRenderNext")}
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.karaokePreRenderNextDesc")}
                  </div>
                </div>
                <AmSwitch
                  checked={settings.karaokePreRenderNext}
                  onChange={(next) =>
                    void updateSettings({ karaokePreRenderNext: next })
                  }
                  label={t("settings.karaokePreRenderNext")}
                />
              </div>
            </div>
          </section>

          {/* Disk Cache & Window Behavior */}
          <section className="space-y-2">
            <div className="px-1 flex items-center justify-between">
              <h2
                className="text-[12px] font-semibold tracking-tight"
                style={{ color: "var(--text-tertiary)" }}
              >
                {t("settings.sectionCacheGeneral")}
              </h2>
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClearCache()}
                className="text-[12px] font-semibold flex items-center gap-1 hover:opacity-75 transition-opacity duration-150 disabled:opacity-45 cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>
                  {clearing ? t("settings.clearingCache") : t("settings.clearCache")}
                </span>
              </button>
            </div>

            <div
              className="rounded-[18px] overflow-hidden"
              style={{
                backgroundColor: "var(--bg-input)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {/* Cache Usage Bar + Segmented Limit */}
              <div className="px-4 py-3 space-y-2.5">
                <div className="flex items-center justify-between gap-3 text-[13px]">
                  <span style={{ color: "var(--text-secondary)" }}>
                    {t("settings.audioCacheLabel")}
                  </span>
                  <div
                    className="flex items-center gap-3 text-[11.5px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: "var(--accent)" }}
                      />
                      {t("settings.cacheLegendSongs")}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="w-2 h-2 rounded-full"
                        style={{ backgroundColor: "#f5b400" }}
                      />
                      {t("settings.cacheLegendKaraoke")}
                    </span>
                  </div>
                </div>

                {maxBytes > 0 && (
                  <div
                    className="h-[5px] w-full rounded-full overflow-hidden flex"
                    style={{ backgroundColor: "var(--bg-input)" }}
                  >
                    {audioPct > 0 && (
                      <div
                        className="h-full transition-[width] duration-300"
                        style={{
                          width: `${audioPct}%`,
                          backgroundColor: "var(--accent)",
                        }}
                      />
                    )}
                    {karaokePct > 0 && (
                      <div
                        className="h-full transition-[width] duration-300"
                        style={{
                          width: `${karaokePct}%`,
                          backgroundColor: "#f5b400",
                        }}
                      />
                    )}
                  </div>
                )}

                <div
                  className="flex items-center justify-between gap-3 flex-wrap text-[11.5px] tabular-nums"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span>
                    {cacheStats
                      ? t("settings.cacheSongStats", {
                          size: formatBytes(audioUsedBytes),
                          count: audioFileCount,
                        })
                      : "0 MB"}
                  </span>
                  <span>
                    {cacheStats
                      ? t("settings.cacheKaraokeStats", {
                          size: formatBytes(karaokeUsedBytes),
                          count: karaokeFileCount,
                        })
                      : "0 MB"}
                  </span>
                </div>

                <div
                  className="grid grid-cols-5 p-0.5 rounded-[14px]"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {CACHE_LIMIT_MBS.map((mb) => {
                    const active = settings.maxCacheMb === mb;
                    const label =
                      mb === 0
                        ? t("common.off")
                        : mb >= 1024
                          ? `${mb / 1024} GB`
                          : `${mb} MB`;
                    return (
                      <button
                        key={mb}
                        type="button"
                        onClick={() => {
                          void updateSettings({ maxCacheMb: mb }).then(() => {
                            if (isTauriRuntime()) {
                              void api
                                .getCacheStats()
                                .then(setCacheStats)
                                .catch(() => {});
                            }
                          });
                        }}
                        className={`py-1 text-[12px] font-medium rounded-[12px] tabular-nums transition-colors duration-150 cursor-pointer ${
                          active
                            ? "bg-[var(--bg-segment-active)] shadow-sm text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium">
                      {t("settings.karaokeModelDir")}
                    </div>
                    <div
                      className="text-[11.5px] mt-0.5"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {t("settings.karaokeModelDirDesc")}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {settings.karaokeModelDir.trim() && (
                      <button
                        type="button"
                        onClick={() => void applyKaraokeModelDir("")}
                        className="am-pressable px-3 h-8 rounded-full text-[12.5px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                        style={{
                          color: "var(--accent)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        {t("settings.karaokeModelDirReset")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handlePickKaraokeModelDir()}
                      className="am-pressable inline-flex items-center gap-1.5 px-3 h-8 rounded-full text-[12.5px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{
                        backgroundColor: "var(--bg-input)",
                        border: "1px solid var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>{t("settings.karaokeModelDirChoose")}</span>
                    </button>
                  </div>
                </div>
                <div
                  className="px-3 py-2 rounded-[12px] text-[11.5px] leading-relaxed break-all select-text"
                  style={{
                    backgroundColor: "var(--bg-input)",
                    border: "1px solid var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  <span
                    className="font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {settings.karaokeModelDir.trim()
                      ? t("settings.karaokeModelDirCustomTag")
                      : t("settings.karaokeModelDirDefaultTag")}
                  </span>
                  <div className="mt-0.5">
                    {karaokeRuntimeDir ||
                      settings.karaokeModelDir.trim() ||
                      "—"}
                  </div>
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    {t("settings.closeToTray")}
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.closeToTrayDesc")}
                  </div>
                </div>
                <AmSwitch
                  checked={settings.closeToTray}
                  onChange={(next) =>
                    void updateSettings({ closeToTray: next })
                  }
                  label={t("settings.closeToTray")}
                />
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    {t("settings.keyboardMode")}
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {t("settings.keyboardModeDesc")}
                  </div>
                </div>
                <AmSwitch
                  checked={settings.keyboardMode}
                  onChange={(next) =>
                    void updateSettings({ keyboardMode: next })
                  }
                  label={t("settings.keyboardMode")}
                />
              </div>
            </div>
          </section>
          </div>
          <NativeAutoHideScrollbar
            scrollRef={scrollRef}
            className="right-0 top-0 bottom-0 z-20"
          />
        </div>
      </div>
      </LiquidGlass>
    </dialog>
  );
}
