let mediaProxyPort: number | null = null;
let mediaProxyToken: string | null = null;

const FALLBACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff536c"/><stop offset="1" stop-color="#8b1732"/></linearGradient></defs><rect width="240" height="240" fill="url(#g)"/><circle cx="120" cy="120" r="42" fill="none" stroke="rgba(255,255,255,.34)" stroke-width="3"/><circle cx="120" cy="120" r="8" fill="rgba(255,255,255,.82)"/><path d="M162 77v73a22 22 0 1 1-8-17V89l-38 8v62a22 22 0 1 1-8-17V83z" fill="rgba(255,255,255,.88)"/></svg>`;

export const LOCAL_COVER_FALLBACK = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(FALLBACK_SVG)}`;

export function setLocalMediaProxyPort(port: number | null): void {
  mediaProxyPort = port;
}

export function setLocalMediaProxyConfig(
  port: number | null,
  token: string | null,
): void {
  mediaProxyPort = port;
  mediaProxyToken = token;
}

export function getLocalMediaProxyToken(): string | null {
  return mediaProxyToken;
}

function withProxyToken(url: string): string {
  if (!mediaProxyToken) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}token=${encodeURIComponent(mediaProxyToken)}`;
}

export function resolveLocalMediaUrl(url: string | undefined): string {
  if (!url) return "";
  if (!url.startsWith("local://")) return url;
  if (!mediaProxyPort) return LOCAL_COVER_FALLBACK;
  return withProxyToken(
    `http://127.0.0.1:${mediaProxyPort}/${url.slice("local://".length)}`,
  );
}

export function localAudioUrl(trackId: number): string | null {
  if (!mediaProxyPort) return null;
  return withProxyToken(`http://127.0.0.1:${mediaProxyPort}/local/${trackId}`);
}
