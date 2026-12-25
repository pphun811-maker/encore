import { getLocale, t } from "../i18n";
import type { AudioLevel, Track } from "../types/music";
import { getLocalMediaProxyToken, resolveLocalMediaUrl } from "./localMedia";

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0:00";
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const totalSec = Math.floor(sec);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export function formatPlayCount(count: number): string {
  if (getLocale() === "en") {
    if (count >= 1_000_000_000) {
      return `${(count / 1_000_000_000).toFixed(1)}B`;
    }
    if (count >= 1_000_000) {
      return `${(count / 1_000_000).toFixed(1)}M`;
    }
    if (count >= 10_000) {
      return `${(count / 1_000).toFixed(1)}K`;
    }
    return count.toLocaleString("en-US");
  }
  if (count >= 100_000_000) {
    return `${(count / 100_000_000).toFixed(1)} 亿`;
  }
  if (count >= 10_000) {
    return `${(count / 10_000).toFixed(1)} 万`;
  }
  return String(count);
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export function formatListenDuration(seconds: number): string {
  const isEn = getLocale() === "en";
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return isEn ? "0 min" : "0 分钟";
  }
  if (seconds < 60) {
    const s = Math.round(seconds);
    return isEn ? `${s} sec` : `${s} 秒`;
  }
  if (seconds < 3600) {
    const m = Math.round(seconds / 60);
    return isEn ? `${m} min` : `${m} 分钟`;
  }
  const hours = seconds / 3600;
  const formatted =
    hours >= 100
      ? Math.round(hours).toLocaleString(isEn ? "en-US" : "zh-CN")
      : hours.toFixed(1);
  return isEn ? `${formatted} hr` : `${formatted} 小时`;
}

export function formatHoursMinutes(totalMs: number): string {
  const totalMins = Math.round(totalMs / 60000);
  const isEn = getLocale() === "en";
  if (totalMins >= 60) {
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    if (isEn) {
      return mins > 0 ? `${hrs} hr ${mins} min` : `${hrs} hr`;
    }
    return mins > 0 ? `${hrs} 小时 ${mins} 分钟` : `${hrs} 小时`;
  }
  return isEn ? `${totalMins} min` : `${totalMins} 分钟`;
}

export function formatArtists(track: Track | null | undefined): string {
  if (!track || !track.artists || track.artists.length === 0) {
    return t("common.unknownArtist");
  }
  return track.artists.map((a) => a.name).join(" / ");
}

export function resizeCover(url: string | undefined, size = 300): string {
  if (!url) return "";
  const local = resolveLocalMediaUrl(url);
  if (local !== url) return local;
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  const safe = url.startsWith("http://") ? `https://${url.slice(7)}` : url;

  if (safe.includes("mzstatic.com/")) {
    const appleSize =
      size <= 150 ? 200 : size <= 300 ? 400 : size <= 600 ? 600 : 1200;
    if (safe.includes("{w}x{h}")) {
      return safe
        .replace(/\{w\}x\{h\}bb/g, `${appleSize}x${appleSize}bb`)
        .replace(/\{w\}x\{h\}/g, `${appleSize}x${appleSize}`)
        .replace(/\{f\}/g, "jpg");
    }
    return safe.replace(
      /\/\d+x\d+bb(\.[a-z0-9]+)$/i,
      `/${appleSize}x${appleSize}bb$1`,
    );
  }

  if (safe.includes("dzcdn.net/")) {
    const dzSize = size <= 250 ? 250 : size <= 500 ? 500 : 1000;
    return safe.replace(/\/\d+x\d+-/, `/${dzSize}x${dzSize}-`);
  }

  if (safe.includes("imge.kugou.com/stdmusic/")) {
    const kugouSize = size <= 240 ? 240 : 400;
    return safe.replace(
      /\/stdmusic\/(?:\d+|\{size\})\//,
      `/stdmusic/${kugouSize}/`,
    );
  }

  if (safe.includes("y.gtimg.cn/music/photo_new/")) {
    const qqSize = size <= 150 ? 150 : size <= 300 ? 300 : size <= 500 ? 500 : 800;
    return safe.replace(/R\d+x\d+M000/, `R${qqSize}x${qqSize}M000`);
  }
  if (
    safe.includes("qpic.cn") ||
    safe.includes("qlogo.cn") ||
    safe.includes("gtimg.cn") ||
    safe.includes("y.qq.com")
  ) {
    return safe;
  }

  if (safe.includes("music.126.net") || safe.includes(".126.net/")) {
    if (safe.includes("?param=")) return safe;
    const separator = safe.includes("?") ? "&" : "?";
    return `${safe}${separator}param=${size}y${size}`;
  }

  return safe;
}

/**
 * Route external cover artwork through the local Rust Axum `/cover` CORS proxy
 * so WebGL `MeshGradientRenderer` and Canvas color extraction never fail on NetEase CDN CORS.
 */
export function buildProxiedCoverUrl(
  url: string | undefined,
  proxyPort: number | null,
  size = 256,
): string {
  if (!url) return "";
  if (url.startsWith("local://")) return resizeCover(url, size);
  if (url.startsWith("data:") || url.startsWith("blob:")) return url;
  const sized = resizeCover(url, size);
  if (proxyPort && proxyPort > 0) {
    const token = getLocalMediaProxyToken();
    const tokenParam = token ? `&token=${encodeURIComponent(token)}` : "";
    return `http://127.0.0.1:${proxyPort}/cover?url=${encodeURIComponent(sized)}${tokenParam}`;
  }
  return sized;
}

export function getAudioLevelLabel(
  level: AudioLevel,
): { short: string; label: string; desc: string } {
  switch (level) {
    case "standard":
      return {
        short: t("quality.standard.short"),
        label: t("quality.standard.label"),
        desc: t("quality.standard.desc"),
      };
    case "exhigh":
      return {
        short: t("quality.exhigh.short"),
        label: t("quality.exhigh.label"),
        desc: t("quality.exhigh.desc"),
      };
    case "lossless":
      return {
        short: t("quality.lossless.short"),
        label: t("quality.lossless.label"),
        desc: t("quality.lossless.desc"),
      };
    case "hires":
      return {
        short: t("quality.hires.short"),
        label: t("quality.hires.label"),
        desc: t("quality.hires.desc"),
      };
  }
}
