import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import { flushActivePlaySession } from "../hooks/useAudioEngine";
import { api, isTauriRuntime } from "../lib/tauri";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  | "installing"
  | "unconfigured"
  | "error";

interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  availableVersion: string | null;
  releaseNotes: string;
  releaseDate: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  progressPercent: number | null;
  error: string | null;
  dismissedBanner: boolean;

  initVersion: () => Promise<void>;
  checkForUpdates: (options?: { silent?: boolean }) => Promise<void>;
  downloadAndInstall: () => Promise<void>;
  dismissBanner: () => void;
}

// 仅在模块内持有原生 Update 句柄，不放进 Zustand 避免触发无关序列化或重渲染。
let pendingUpdate: Update | null = null;
let versionLoaded = false;

export const useUpdateStore = create<UpdateState>((set, get) => ({
  status: "idle",
  currentVersion: "0.1.0",
  availableVersion: null,
  releaseNotes: "",
  releaseDate: null,
  downloadedBytes: 0,
  totalBytes: null,
  progressPercent: null,
  error: null,
  dismissedBanner: false,

  initVersion: async () => {
    if (versionLoaded || !isTauriRuntime()) return;
    versionLoaded = true;
    try {
      const version = await getVersion();
      if (version) {
        set({ currentVersion: version });
      }
    } catch {
      // Keep fallback version string.
    }
  },

  checkForUpdates: async (options) => {
    const silent = options?.silent ?? false;
    const current = get().status;
    if (
      current === "checking" ||
      current === "downloading" ||
      current === "installing"
    ) {
      return;
    }

    await get().initVersion();

    if (!isTauriRuntime()) {
      if (!silent) {
        set({ status: "unconfigured", error: null });
      }
      return;
    }

    let configured = false;
    try {
      configured = await api.updaterIsConfigured();
    } catch {
      configured = false;
    }

    if (!configured) {
      if (!silent) {
        set({ status: "unconfigured", error: null });
      }
      return;
    }

    set({ status: "checking", error: null });

    try {
      const update = await check();
      if (update) {
        if (pendingUpdate && pendingUpdate !== update) {
          void pendingUpdate.close().catch(() => {});
        }
        pendingUpdate = update;
        set({
          status: "available",
          availableVersion: update.version,
          releaseNotes: (update.body ?? "").trim(),
          releaseDate: update.date ?? null,
          downloadedBytes: 0,
          totalBytes: null,
          progressPercent: null,
          error: null,
          dismissedBanner: false,
        });
      } else {
        if (pendingUpdate) {
          void pendingUpdate.close().catch(() => {});
          pendingUpdate = null;
        }
        set({
          status: silent ? "idle" : "up-to-date",
          availableVersion: null,
          releaseNotes: "",
          releaseDate: null,
          error: null,
        });
      }
    } catch (err) {
      if (silent) {
        set({ status: "idle", error: null });
      } else {
        set({
          status: "error",
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  },

  downloadAndInstall: async () => {
    const update = pendingUpdate;
    if (!update) return;
    const status = get().status;
    if (status === "downloading" || status === "installing") return;

    set({
      status: "downloading",
      downloadedBytes: 0,
      totalBytes: null,
      progressPercent: 0,
      error: null,
    });

    let downloaded = 0;
    let total: number | null = null;
    let lastCommitAt = 0;
    let lastPct = -1;

    try {
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
          downloaded = 0;
          lastPct = 0;
          lastCommitAt = performance.now();
          set({
            status: "downloading",
            downloadedBytes: 0,
            totalBytes: total,
            progressPercent: total ? 0 : null,
          });
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          const pct =
            total && total > 0
              ? Math.min(100, Math.round((downloaded / total) * 100))
              : null;
          const now = performance.now();
          // 节流状态提交，避免高频下载分片触发密集重渲染。
          const pctChanged = pct !== null && pct !== lastPct;
          if (pctChanged || now - lastCommitAt >= 120) {
            lastCommitAt = now;
            if (pct !== null) lastPct = pct;
            set({
              downloadedBytes: downloaded,
              totalBytes: total,
              progressPercent: pct,
            });
          }
        } else if (event.event === "Finished") {
          set({
            status: "installing",
            downloadedBytes: total ?? downloaded,
            progressPercent: 100,
          });
        }
      });

      set({ status: "installing" });
      // 重启安装前先结算当前听歌上报会话，避免丢失最后一段播放时长。
      await flushActivePlaySession("interrupt").catch(() => {});
      // 提前停止原生音频输出，避免重装/重启瞬间音频设备占用。
      await api.audioStop().catch(() => {});
      await relaunch();
    } catch (err) {
      set({
        status: "error",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  },

  dismissBanner: () => set({ dismissedBanner: true }),
}));
