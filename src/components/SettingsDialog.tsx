import { useEffect, useRef, useState } from "react";
import { LogOut, Trash2, X } from "lucide-react";
import { AUDIO_LEVEL_LABELS, formatBytes, resizeCover } from "../lib/format";
import { api, isTauriRuntime } from "../lib/tauri";
import { useAuthStore } from "../store/useAuthStore";
import { useUiStore } from "../store/useUiStore";
import type { AudioLevel, CacheStats, ThemeMode } from "../types/music";

const CACHE_LIMIT_OPTIONS = [
  { label: "不缓存", mb: 0 },
  { label: "512 MB", mb: 512 },
  { label: "1 GB", mb: 1024 },
  { label: "2 GB", mb: 2048 },
  { label: "5 GB", mb: 5120 },
];

export function SettingsDialog() {
  const open = useUiStore((s) => s.settingsOpen);
  const setOpen = useUiStore((s) => s.setSettingsOpen);
  const settings = useUiStore((s) => s.settings);
  const updateSettings = useUiStore((s) => s.updateSettings);
  const reducedTransparency = useUiStore((s) => s.reducedTransparency);
  const setReducedTransparency = useUiStore((s) => s.setReducedTransparency);
  const setLoginOpen = useUiStore((s) => s.setLoginOpen);
  const showToast = useUiStore((s) => s.showToast);

  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);

  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      if (isTauriRuntime()) {
        void api.getCacheStats().then(setCacheStats).catch(() => {});
      }
    } else if (!open && dialog.open) {
      dialog.close();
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

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="settings-title"
      onClose={() => setOpen(false)}
      className="am-dialog"
      {...({ closedby: "any" } as Record<string, string>)}
    >
      <div className="p-6 max-h-[82vh] overflow-y-auto am-scroll space-y-6">
        <div className="flex items-center justify-between">
          <h1
            id="settings-title"
            className="text-[18px] font-bold tracking-[-0.02em]"
          >
            设置
          </h1>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="关闭设置"
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)]"
            style={{ color: "var(--text-secondary)" }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Account */}
        <section className="space-y-2.5">
          <h2
            className="text-[12.5px] font-semibold"
            style={{ color: "var(--text-tertiary)" }}
          >
            网易云账号
          </h2>
          {user ? (
            <div
              className="flex items-center justify-between p-3 rounded-xl"
              style={{ backgroundColor: "var(--bg-card)" }}
            >
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src={resizeCover(user.avatarUrl, 96)}
                  alt={user.nickname}
                  className="w-10 h-10 rounded-full object-cover"
                />
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold truncate">
                    {user.nickname}
                  </div>
                  <div
                    className="text-[12px]"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    {user.vipType > 0 ? "黑胶 VIP / SVIP" : "普通用户"}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  void logout();
                  setOpen(false);
                }}
                className="px-3 py-1.5 rounded-lg text-[12.5px] font-medium flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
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
              className="w-full py-2.5 rounded-xl text-[13.5px] font-semibold text-white"
              style={{ backgroundColor: "var(--accent)" }}
            >
              登录网易云音乐账号
            </button>
          )}
        </section>

        {/* Theme */}
        <section className="space-y-2.5">
          <h2
            className="text-[12.5px] font-semibold"
            style={{ color: "var(--text-tertiary)" }}
          >
            外观主题
          </h2>
          <div
            className="grid grid-cols-3 p-1 rounded-lg"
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
                className={`py-1.5 text-[13px] font-medium rounded-md transition-colors duration-150 ${
                  settings.theme === opt.value
                    ? "bg-[var(--bg-window)] shadow-sm text-[var(--text-primary)]"
                    : "text-[var(--text-secondary)]"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </section>

        {/* Audio Quality */}
        <section className="space-y-2.5">
          <h2
            className="text-[12.5px] font-semibold"
            style={{ color: "var(--text-tertiary)" }}
          >
            默认播放音质
          </h2>
          <div className="space-y-1.5">
            {(["standard", "exhigh", "lossless", "hires"] as AudioLevel[]).map(
              (lvl) => {
                const info = AUDIO_LEVEL_LABELS[lvl];
                const checked = settings.audioLevel === lvl;
                return (
                  <label
                    key={lvl}
                    className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl cursor-pointer transition-colors duration-150 ${
                      checked
                        ? "bg-[var(--bg-active)]"
                        : "hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <div>
                      <div className="text-[13.5px] font-medium">
                        {info.label}
                      </div>
                      <div
                        className="text-[12px]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        {info.desc}
                      </div>
                    </div>
                    <input
                      type="radio"
                      name="audio-level"
                      checked={checked}
                      onChange={() => void updateSettings({ audioLevel: lvl })}
                      className="w-4 h-4"
                    />
                  </label>
                );
              },
            )}
          </div>
        </section>

        {/* Audio Disk Cache */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2
              className="text-[12.5px] font-semibold"
              style={{ color: "var(--text-tertiary)" }}
            >
              本地音频缓存（LRU 自动淘汰）
            </h2>
            <button
              type="button"
              disabled={clearing}
              onClick={() => void handleClearCache()}
              className="text-[12.5px] font-medium flex items-center gap-1 hover:opacity-75 transition-opacity duration-150 disabled:opacity-50"
              style={{ color: "var(--accent)" }}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{clearing ? "清理中…" : "清空缓存"}</span>
            </button>
          </div>

          <div
            className="p-3.5 rounded-xl space-y-3"
            style={{ backgroundColor: "var(--bg-card)" }}
          >
            <div className="flex items-center justify-between text-[13px]">
              <span style={{ color: "var(--text-secondary)" }}>当前已用</span>
              <span className="font-medium tabular-nums">
                {cacheStats
                  ? `${formatBytes(cacheStats.usedBytes)}（${cacheStats.fileCount} 首）`
                  : "0 MB"}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="cache-limit-select"
                className="text-[13px]"
                style={{ color: "var(--text-secondary)" }}
              >
                缓存上限
              </label>
              <select
                id="cache-limit-select"
                value={settings.maxCacheMb}
                onChange={(e) => {
                  const mb = Number(e.target.value);
                  void updateSettings({ maxCacheMb: mb }).then(() => {
                    if (isTauriRuntime()) {
                      void api
                        .getCacheStats()
                        .then(setCacheStats)
                        .catch(() => {});
                    }
                  });
                }}
                className="rounded-lg px-2.5 py-1.5 text-[13px] outline-none"
                style={{
                  backgroundColor: "var(--bg-window)",
                  color: "var(--text-primary)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                {CACHE_LIMIT_OPTIONS.map((opt) => (
                  <option key={opt.mb} value={opt.mb}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        {/* Window close & lyrics preferences */}
        <section className="space-y-4 pt-1">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-[13.5px] font-medium">降低液态玻璃透明度</div>
              <div
                className="text-[12px]"
                style={{ color: "var(--text-secondary)" }}
              >
                关闭液态玻璃边缘折射并提高面板不透明度，增强文字对比度
              </div>
            </div>
            <input
              type="checkbox"
              checked={reducedTransparency}
              onChange={(e) => setReducedTransparency(e.target.checked)}
              aria-label="降低液态玻璃透明度"
              className="w-4 h-4 cursor-pointer"
            />
          </div>

          <div className="flex items-center justify-between">
            <div>
              <div className="text-[13.5px] font-medium">显示歌词翻译</div>
              <div
                className="text-[12px]"
                style={{ color: "var(--text-secondary)" }}
              >
                在沉浸歌词页同步显示外语歌词中文翻译（自动记住上次状态）
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.showLyricTranslation}
              onChange={(e) =>
                void updateSettings({
                  showLyricTranslation: e.target.checked,
                })
              }
              aria-label="显示歌词翻译"
              className="w-4 h-4 cursor-pointer"
            />
          </div>

          <div className="flex items-center justify-between">
            <div>
              <div className="text-[13.5px] font-medium">
                关闭窗口时最小化到系统托盘
              </div>
              <div
                className="text-[12px]"
                style={{ color: "var(--text-secondary)" }}
              >
                保持音乐在后台流畅播放，右键托盘图标可切歌或退出
              </div>
            </div>
            <input
              type="checkbox"
              checked={settings.closeToTray}
              onChange={(e) =>
                void updateSettings({ closeToTray: e.target.checked })
              }
              aria-label="关闭窗口时最小化到系统托盘"
              className="w-4 h-4 cursor-pointer"
            />
          </div>
        </section>
      </div>
    </dialog>
  );
}
