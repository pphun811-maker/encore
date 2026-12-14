import { useEffect, useState } from "react";
import { Check, LogOut, RefreshCw, Trash2, X } from "lucide-react";
import { useDialogTransition } from "../hooks/useDialogTransition";
import {
  AUDIO_LEVEL_LABELS,
  formatBytes,
  formatListenDuration,
  resizeCover,
} from "../lib/format";
import { api, isTauriRuntime } from "../lib/tauri";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";
import type {
  AudioLevel,
  CacheStats,
  DynamicBgSpeed,
  DynamicBgStyle,
  ImmersiveMarginMode,
  KaraokeQuality,
  ListenStats,
  PlaylistHeroStyle,
  ThemeMode,
} from "../types/music";
import { AmLosslessIcon } from "./AppleMusicIcons";

const CACHE_LIMIT_OPTIONS = [
  { label: "关闭", mb: 0 },
  { label: "512 MB", mb: 512 },
  { label: "1 GB", mb: 1024 },
  { label: "2 GB", mb: 2048 },
  { label: "5 GB", mb: 5120 },
];

const AUDIO_LEVELS: AudioLevel[] = ["standard", "exhigh", "lossless", "hires"];
const BG_STYLES: DynamicBgStyle[] = [1, 2, 3, 4, 5];
const BG_SPEEDS: DynamicBgSpeed[] = [1, 2, 3];
const IMMERSIVE_MARGIN_MODES: Array<{
  value: ImmersiveMarginMode;
  label: string;
}> = [
  { value: "balanced", label: "等距边距" },
  { value: "wide", label: "宽幅边距" },
];
const PLAYLIST_HERO_STYLES: Array<{
  value: PlaylistHeroStyle;
  label: string;
}> = [
  { value: "full", label: "全屏封面" },
  { value: "classic", label: "普通封面" },
];
const KARAOKE_QUALITIES: Array<{
  value: KaraokeQuality;
  label: string;
}> = [
  { value: "standard", label: "标准" },
  { value: "high", label: "高精度" },
];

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
  const [clearing, setClearing] = useState(false);
  const [listenStats, setListenStats] = useState<ListenStats | null>(null);
  const [listenStatsLoading, setListenStatsLoading] = useState(false);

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
      void loadListenStats();
    }
  }, [open]);

  const handleClearCache = async () => {
    if (!isTauriRuntime()) return;
    setClearing(true);
    try {
      const next = await api.clearAudioCache();
      setCacheStats(next);
      showToast("本地音频缓存已清空");
    } catch (err) {
      showToast(`清理失败: ${String(err)}`);
    } finally {
      setClearing(false);
    }
  };

  const maxBytes = settings.maxCacheMb * 1024 * 1024;
  const usedBytes = cacheStats?.usedBytes ?? 0;
  const cachePct =
    maxBytes > 0 ? Math.min(100, Math.round((usedBytes / maxBytes) * 100)) : 0;

  return (
    <dialog
      aria-labelledby="settings-title"
      {...dialogProps}
    >
      <div className="flex flex-col max-h-[84vh] select-none">
        {/* Sticky Apple Sheet Header (scrollbar strictly stays inside body below) */}
        <div
          className="px-6 py-4 flex items-center justify-between shrink-0"
          style={{ borderBottom: "1px solid var(--border-subtle)" }}
        >
          <h1
            id="settings-title"
            className="text-[17px] font-bold tracking-[-0.02em]"
          >
            设置
          </h1>
          <button
            type="button"
            onClick={requestClose}
            aria-label="关闭设置"
            className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{
              backgroundColor: "var(--bg-card)",
              color: "var(--text-secondary)",
            }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Inset Scrollable Content Area */}
        <div className="flex-1 min-h-0 overflow-y-auto am-scroll am-scroll-compact px-6 py-5 space-y-5">
          {/* Account Card */}
          <section className="space-y-2">
            <h2
              className="px-1 text-[12px] font-semibold tracking-tight"
              style={{ color: "var(--text-tertiary)" }}
            >
              网易云账号
            </h2>
            {user ? (
              <div
                className="flex items-center justify-between gap-3 px-4 py-3 rounded-[18px]"
                style={{
                  backgroundColor: "var(--bg-card)",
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
                    setOpen(false);
                  }}
                  className="am-pressable px-3 h-8 rounded-full text-[12.5px] font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                  style={{ color: "var(--accent)" }}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>退出登录</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  setLoginOpen(true);
                }}
                className="am-pressable w-full h-10 rounded-full text-[13.5px] font-semibold text-white cursor-pointer"
                style={{
                  background:
                    "linear-gradient(180deg, #ff475f 0%, var(--accent) 100%)",
                }}
              >
                登录网易云音乐账号
              </button>
            )}
          </section>

          {/* NetEase listening footprint */}
          <section className="space-y-2">
            <h2
              className="px-1 text-[12px] font-semibold tracking-tight"
              style={{ color: "var(--text-tertiary)" }}
            >
              网易云听歌足迹
            </h2>
            {user ? (
              <div
                className="rounded-[18px] overflow-hidden"
                style={{
                  backgroundColor: "var(--bg-card)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 px-4 py-3.5">
                  <div>
                    <div
                      className="text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      累计听歌时长
                    </div>
                    <div className="mt-0.5 text-[17px] font-bold tracking-[-0.02em]">
                      {listenStatsLoading && !listenStats
                        ? "读取中"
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
                      本周听歌时长
                    </div>
                    <div className="mt-0.5 text-[17px] font-bold tracking-[-0.02em]">
                      {listenStatsLoading && !listenStats
                        ? "读取中"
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
                      累计听歌量
                    </div>
                    <div className="mt-0.5 text-[17px] font-bold tracking-[-0.02em]">
                      {listenStats
                        ? listenStats.listenSongs.toLocaleString("zh-CN")
                        : "—"}{" "}
                      <span className="text-[11.5px] font-medium">首</span>
                    </div>
                  </div>
                  <div>
                    <div
                      className="text-[11.5px]"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      今日听歌时长
                    </div>
                    <div className="mt-0.5 text-[17px] font-bold tracking-[-0.02em]">
                      {listenStatsLoading && !listenStats
                        ? "读取中"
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
                    播放达到有效时长后，切歌或播完会写入网易云听歌记录与听歌时长，数据可能有几分钟延迟。
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadListenStats()}
                    disabled={listenStatsLoading}
                    className="am-pressable w-7 h-7 rounded-full flex items-center justify-center hover:bg-[var(--bg-hover)] cursor-pointer shrink-0 disabled:opacity-50"
                    style={{ color: "var(--text-secondary)" }}
                    aria-label="刷新网易云听歌数据"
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
                  backgroundColor: "var(--bg-card)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                登录网易云账号后，可查看累计听歌时长与本周听歌时长。
              </div>
            )}
          </section>

          {/* Appearance & Glass */}
          <section className="space-y-2">
            <h2
              className="px-1 text-[12px] font-semibold tracking-tight"
              style={{ color: "var(--text-tertiary)" }}
            >
              外观与玻璃质感
            </h2>
            <div
              className="rounded-[18px] overflow-hidden"
              style={{
                backgroundColor: "var(--bg-card)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <span className="text-[13.5px] font-medium">外观主题</span>
                <div
                  className="inline-grid grid-cols-3 p-0.5 rounded-[14px] w-[228px]"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {(
                    [
                      { value: "system", label: "跟随系统" },
                      { value: "light", label: "浅色" },
                      { value: "dark", label: "深色" },
                    ] as Array<{ value: ThemeMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => void updateSettings({ theme: opt.value })}
                      className={`py-1 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.theme === opt.value
                          ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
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
                    降低液态玻璃透明度
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    关闭边缘折射并提高面板不透明度，增强对比度
                  </div>
                </div>
                <AmSwitch
                  checked={reducedTransparency}
                  onChange={setReducedTransparency}
                  label="降低液态玻璃透明度"
                />
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    高斯模糊玻璃
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    去掉液态玻璃的高光与边缘质感，只保留透明、折射与模糊
                  </div>
                </div>
                <AmSwitch
                  checked={gaussianGlass}
                  onChange={setGaussianGlass}
                  label="高斯模糊玻璃"
                />
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    播放页动态背景
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    沉浸播放页展示动态专辑色背景，关闭后保持静止画面
                  </div>
                </div>
                <AmSwitch
                  checked={settings.dynamicBackground}
                  onChange={(next) =>
                    void updateSettings({ dynamicBackground: next })
                  }
                  label="播放页动态背景"
                />
              </div>

              {settings.dynamicBackground && (
                <>
                  <div
                    className="mx-4 h-px"
                    style={{ backgroundColor: "var(--border-subtle)" }}
                  />

                  <div className="px-4 py-3 space-y-2">
                    <div className="text-[13px] font-medium">背景样式</div>
                    <div
                      className="grid grid-cols-5 p-0.5 rounded-[14px]"
                      style={{ backgroundColor: "var(--bg-input)" }}
                    >
                      {BG_STYLES.map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() =>
                            void updateSettings({ dynamicBgStyle: s })
                          }
                          className={`py-1 text-[12px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                            settings.dynamicBgStyle === s
                              ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
                              : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          样式 {s}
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
                      <div className="text-[13px] font-medium">
                        随歌曲 BPM 变化
                      </div>
                      <div
                        className="text-[11.5px] mt-0.5"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        开启后由实时识别的歌曲节拍与强弱完全接管流速
                      </div>
                    </div>
                    <AmSwitch
                      checked={settings.dynamicBgBpmSync}
                      onChange={(next) =>
                        void updateSettings({ dynamicBgBpmSync: next })
                      }
                      label="随歌曲 BPM 变化"
                    />
                  </div>

                  <div
                    className="mx-4 h-px"
                    style={{ backgroundColor: "var(--border-subtle)" }}
                  />

                  <div
                    className={`px-4 py-3 flex items-center justify-between gap-4 transition-opacity duration-150 ${
                      settings.dynamicBgBpmSync ? "opacity-45" : "opacity-100"
                    }`}
                  >
                    <div className="min-w-0">
                      <span className="text-[13px] font-medium">运动速度</span>
                      {settings.dynamicBgBpmSync && (
                        <div
                          className="text-[11px] mt-0.5"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          已由 BPM 接管，关闭上方开关后可手动选择
                        </div>
                      )}
                    </div>
                    <div
                      className="inline-grid grid-cols-3 p-0.5 rounded-[14px] w-[228px] shrink-0"
                      style={{ backgroundColor: "var(--bg-input)" }}
                    >
                      {BG_SPEEDS.map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          disabled={settings.dynamicBgBpmSync}
                          onClick={() =>
                            void updateSettings({ dynamicBgSpeed: sp })
                          }
                          className={`py-1 text-[12px] font-medium rounded-[12px] transition-colors duration-150 ${
                            settings.dynamicBgBpmSync
                              ? "cursor-not-allowed text-[var(--text-secondary)]"
                              : settings.dynamicBgSpeed === sp
                                ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)] cursor-pointer"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                          }`}
                        >
                          速度 {sp}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </section>

          {/* Layout */}
          <section className="space-y-2">
            <h2
              className="px-1 text-[12px] font-semibold tracking-tight"
              style={{ color: "var(--text-tertiary)" }}
            >
              界面布局
            </h2>
            <div
              className="rounded-[18px] overflow-hidden"
              style={{
                backgroundColor: "var(--bg-card)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    沉浸播放页边距
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    等距边距让内容区距窗口上、下、左、右的留白保持一致
                  </div>
                </div>
                <div
                  className="inline-grid grid-cols-2 p-0.5 rounded-[14px] w-[228px] shrink-0"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {IMMERSIVE_MARGIN_MODES.map((opt) => (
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
                          ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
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
                  <div className="text-[13.5px] font-medium">歌单封面</div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    全屏封面铺满歌单页顶部，普通封面使用独立方形封面
                  </div>
                </div>
                <div
                  className="inline-grid grid-cols-2 p-0.5 rounded-[14px] w-[228px] shrink-0"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {PLAYLIST_HERO_STYLES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        void updateSettings({ playlistHeroStyle: opt.value })
                      }
                      className={`py-1 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.playlistHeroStyle === opt.value
                          ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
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
              播放与默认音质
            </h2>
            <div className="grid grid-cols-2 gap-2">
              {AUDIO_LEVELS.map((lvl) => {
                const info = AUDIO_LEVEL_LABELS[lvl];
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
                        : "var(--bg-card)",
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
                backgroundColor: "var(--bg-card)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">伴奏分离策略</div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    标准模式单模型轻量分离（约 64 MB），高精度采用双模型频域保护融合，大幅减少误杀合成器与乐器（额外下载约 56 MB）
                  </div>
                </div>
                <div
                  className="inline-grid grid-cols-2 p-0.5 rounded-[14px] w-[176px] shrink-0"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {KARAOKE_QUALITIES.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() =>
                        void updateSettings({ karaokeQuality: opt.value })
                      }
                      className={`py-1 text-[12.5px] font-medium rounded-[12px] transition-colors duration-150 cursor-pointer ${
                        settings.karaokeQuality === opt.value
                          ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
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

          {/* Disk Cache & Window Behavior */}
          <section className="space-y-2">
            <div className="px-1 flex items-center justify-between">
              <h2
                className="text-[12px] font-semibold tracking-tight"
                style={{ color: "var(--text-tertiary)" }}
              >
                缓存与通用
              </h2>
              <button
                type="button"
                disabled={clearing}
                onClick={() => void handleClearCache()}
                className="text-[12px] font-semibold flex items-center gap-1 hover:opacity-75 transition-opacity duration-150 disabled:opacity-45 cursor-pointer"
                style={{ color: "var(--accent)" }}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{clearing ? "清理中…" : "清空缓存"}</span>
              </button>
            </div>

            <div
              className="rounded-[18px] overflow-hidden"
              style={{
                backgroundColor: "var(--bg-card)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              {/* Cache Usage Bar + Segmented Limit */}
              <div className="px-4 py-3 space-y-2.5">
                <div className="flex items-center justify-between text-[13px]">
                  <span style={{ color: "var(--text-secondary)" }}>
                    本地音频缓存（LRU 自动淘汰）
                  </span>
                  <span className="font-semibold tabular-nums">
                    {cacheStats
                      ? `${formatBytes(cacheStats.usedBytes)}（${cacheStats.fileCount} 首）`
                      : "0 MB"}
                  </span>
                </div>

                {maxBytes > 0 && (
                  <div
                    className="h-[5px] w-full rounded-full overflow-hidden"
                    style={{ backgroundColor: "var(--bg-input)" }}
                  >
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
                      style={{
                        width: `${Math.max(usedBytes > 0 ? 2 : 0, cachePct)}%`,
                        backgroundColor: "var(--accent)",
                      }}
                    />
                  </div>
                )}

                <div
                  className="grid grid-cols-5 p-0.5 rounded-[14px]"
                  style={{ backgroundColor: "var(--bg-input)" }}
                >
                  {CACHE_LIMIT_OPTIONS.map((opt) => {
                    const active = settings.maxCacheMb === opt.mb;
                    return (
                      <button
                        key={opt.mb}
                        type="button"
                        onClick={() => {
                          void updateSettings({ maxCacheMb: opt.mb }).then(
                            () => {
                              if (isTauriRuntime()) {
                                void api
                                  .getCacheStats()
                                  .then(setCacheStats)
                                  .catch(() => {});
                              }
                            },
                          );
                        }}
                        className={`py-1 text-[12px] font-medium rounded-[12px] tabular-nums transition-colors duration-150 cursor-pointer ${
                          active
                            ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">显示歌词翻译</div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    在沉浸歌词页同步显示外语歌词中文翻译
                  </div>
                </div>
                <AmSwitch
                  checked={settings.showLyricTranslation}
                  onChange={(next) =>
                    void updateSettings({ showLyricTranslation: next })
                  }
                  label="显示歌词翻译"
                />
              </div>

              <div
                className="mx-4 h-px"
                style={{ backgroundColor: "var(--border-subtle)" }}
              />

              <div className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">
                    关闭窗口时最小化到系统托盘
                  </div>
                  <div
                    className="text-[11.5px] mt-0.5"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    保持后台流畅播放，右键托盘图标可切歌或退出
                  </div>
                </div>
                <AmSwitch
                  checked={settings.closeToTray}
                  onChange={(next) =>
                    void updateSettings({ closeToTray: next })
                  }
                  label="关闭窗口时最小化到系统托盘"
                />
              </div>
            </div>
          </section>
        </div>
      </div>
    </dialog>
  );
}
