import type {
  StaticBgAlbumOverride,
  Track,
} from "../types/music";

export const STATIC_BG_BLUR_DEFAULT_PX = 12;
export const STATIC_BG_BLUR_MAX_PX = 60;
export const STATIC_BG_POSITION_DEFAULT = 50;
// Reserved entry used while "per-track immersive style" is off: one style for
// every album. The per-album entries are never touched, so turning it back on
// resumes exactly where each album left off.
export const STATIC_BG_SHARED_KEY = "shared";

const STATIC_BG_ALBUM_STORAGE_KEY =
  "encore:static-bg-album-overrides:v1";

export type StaticBgAlbumOverrides = Record<
  string,
  StaticBgAlbumOverride
>;

function normalizeLabel(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase();
}

/**
 * Stable album identity for per-album backdrop effects. NetEase albums use
 * their album id; local albums (whose album id is 0) fall back to metadata.
 */
export function staticBgAlbumKey(
  track: Pick<
    Track,
    "source" | "album" | "artists" | "localPath"
  > | null | undefined,
): string {
  if (!track) return "";
  if (track.album.id > 0) return `album:${track.album.id}`;
  const albumName = normalizeLabel(track.album.name);
  if (track.source === "local") {
    const parts = (track.localPath ?? "")
      .replace(/\\/g, "/")
      .split("/")
      .filter(Boolean);
    const folder =
      parts.length >= 2 ? normalizeLabel(parts[parts.length - 2]) : "";
    return `meta:local:${albumName}:${folder}`;
  }
  const artistName = normalizeLabel(track.artists[0]?.name ?? "");
  return `meta:ncm:${albumName}:${artistName}`;
}

function normalizeBlur(value: unknown): number | undefined {
  const num = Number(value);
  if (!Number.isFinite(num)) return undefined;
  return Number(
    (
      Math.round(
        Math.min(STATIC_BG_BLUR_MAX_PX, Math.max(0, num)) * 10,
      ) / 10
    ).toFixed(1),
  );
}

function normalizePositionY(value: unknown): number | undefined {
  const num = Number(value);
  if (!Number.isFinite(num)) return undefined;
  return Math.round(Math.min(100, Math.max(0, num)));
}

export function normalizeStaticBgAlbumOverride(
  raw: unknown,
): StaticBgAlbumOverride | null {
  if (!raw || typeof raw !== "object") return null;
  const source = raw as Record<string, unknown>;
  const next: StaticBgAlbumOverride = {};
  const blur = normalizeBlur(source.blur);
  const positionY = normalizePositionY(source.positionY);
  if (blur !== undefined) next.blur = blur;
  if (positionY !== undefined) next.positionY = positionY;
  return Object.keys(next).length > 0 ? next : null;
}

export function normalizeStaticBgAlbumOverrides(
  raw: unknown,
): StaticBgAlbumOverrides {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const next: StaticBgAlbumOverrides = {};
  for (const [key, value] of Object.entries(
    raw as Record<string, unknown>,
  )) {
    if (!key) continue;
    const override = normalizeStaticBgAlbumOverride(value);
    if (override) next[key] = override;
  }
  return next;
}

export function readStaticBgAlbumOverrides(): StaticBgAlbumOverrides {
  try {
    if (typeof window === "undefined") return {};
    const raw = window.localStorage.getItem(
      STATIC_BG_ALBUM_STORAGE_KEY,
    );
    if (!raw) return {};
    return normalizeStaticBgAlbumOverrides(JSON.parse(raw));
  } catch {
    return {};
  }
}

export function writeStaticBgAlbumOverrides(
  overrides: StaticBgAlbumOverrides,
): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(
      STATIC_BG_ALBUM_STORAGE_KEY,
      JSON.stringify(overrides),
    );
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export function resolveStaticBgAlbumEffect(
  override: StaticBgAlbumOverride | undefined,
  legacyBlurEnabled: boolean,
): { blurPx: number; positionY: number } {
  return {
    blurPx:
      override?.blur ??
      (legacyBlurEnabled ? STATIC_BG_BLUR_DEFAULT_PX : 0),
    positionY:
      override?.positionY ?? STATIC_BG_POSITION_DEFAULT,
  };
}
