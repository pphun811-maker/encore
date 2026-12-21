/**
 * Encore 更新与下载加速 Worker（可直接独立部署，也可并入你未来的 Cloudflare Workers 官网）。
 *
 * 提供 3 个接口：
 * - GET /api/update/latest.json          -> 代理并缓存 GitHub Release 的 latest.json，把安装包地址改成走本域名加速
 * - GET /api/update/download/:tag/:file  -> 仅允许转发本仓库 Release 文件，防止被他人滥用
 * - GET /api/download/latest             -> 给官网「立即下载」按钮使用，自动下载最新版 Windows 安装包
 */

const GITHUB_REPO = "pphun811-maker/encore";
const LATEST_MANIFEST_URL = `https://github.com/${GITHUB_REPO}/releases/latest/download/latest.json`;
const RELEASE_DOWNLOAD_PREFIX = `https://github.com/${GITHUB_REPO}/releases/download/`;

interface Env {
  GITHUB_REPO?: string;
}

interface UpdaterManifest {
  version?: string;
  notes?: string;
  pub_date?: string;
  platforms?: Record<
    string,
    {
      signature?: string;
      url?: string;
    }
  >;
}

const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

function isSafeSegment(seg: string): boolean {
  return (
    seg.length > 0 &&
    seg !== "." &&
    seg !== ".." &&
    !seg.includes("..") &&
    SAFE_SEGMENT.test(seg)
  );
}

function safeDecodeURIComponent(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function rewriteDownloadUrl(rawUrl: string, origin: string, repo: string): string {
  const prefix = `https://github.com/${repo}/releases/download/`;
  if (!rawUrl.startsWith(prefix)) return rawUrl;
  const rest = rawUrl.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return rawUrl;
  const tag = safeDecodeURIComponent(rest.slice(0, slash));
  const file = safeDecodeURIComponent(rest.slice(slash + 1));
  if (!tag || !file || !isSafeSegment(tag) || !isSafeSegment(file)) return rawUrl;
  return `${origin}/api/update/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`;
}

async function fetchUpstreamManifest(repo: string): Promise<Response> {
  const manifestUrl =
    repo === GITHUB_REPO
      ? LATEST_MANIFEST_URL
      : `https://github.com/${repo}/releases/latest/download/latest.json`;
  return fetch(manifestUrl, {
    headers: { "User-Agent": "Encore-Update-Proxy/1.0" },
    redirect: "follow",
    cf: { cacheEverything: true, cacheTtl: 180 },
  } as RequestInit);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const repo = (env.GITHUB_REPO || GITHUB_REPO).trim();

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    // 1. 客户端检查更新入口：拉取 GitHub latest.json 并把下载地址改成走当前域名
    if (url.pathname === "/api/update/latest.json") {
      const upstream = await fetchUpstreamManifest(repo);
      if (!upstream.ok) {
        return new Response("Upstream manifest unavailable", {
          status: upstream.status,
        });
      }

      const manifest = (await upstream.json()) as UpdaterManifest;
      if (manifest.platforms) {
        for (const entry of Object.values(manifest.platforms)) {
          if (entry && typeof entry.url === "string") {
            entry.url = rewriteDownloadUrl(entry.url, url.origin, repo);
          }
        }
      }

      return new Response(JSON.stringify(manifest), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=180",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    // 2. 安装包加速流式转发：严格限定只能转发本仓库 Releases 资产
    const downloadPrefix = "/api/update/download/";
    if (url.pathname.startsWith(downloadPrefix)) {
      const rest = url.pathname.slice(downloadPrefix.length);
      const parts = rest.split("/");
      if (parts.length !== 2) {
        return new Response("Bad Request", { status: 400 });
      }
      const tag = safeDecodeURIComponent(parts[0]);
      const file = safeDecodeURIComponent(parts[1]);
      if (tag === null || file === null) {
        return new Response("Bad Request", { status: 400 });
      }
      if (!isSafeSegment(tag) || !isSafeSegment(file)) {
        return new Response("Forbidden", { status: 403 });
      }

      const targetPrefix =
        repo === GITHUB_REPO
          ? RELEASE_DOWNLOAD_PREFIX
          : `https://github.com/${repo}/releases/download/`;
      const upstreamUrl = `${targetPrefix}${encodeURIComponent(tag)}/${encodeURIComponent(file)}`;

      const upstream = await fetch(upstreamUrl, {
        method: request.method,
        headers: { "User-Agent": "Encore-Update-Proxy/1.0" },
        redirect: "follow",
        cf: { cacheEverything: true, cacheTtl: 86400 },
      } as RequestInit);

      if (!upstream.ok) {
        return new Response("Asset not found", { status: upstream.status });
      }

      const headers = new Headers();
      const ct = upstream.headers.get("Content-Type");
      const cl = upstream.headers.get("Content-Length");
      if (ct) headers.set("Content-Type", ct);
      if (cl) headers.set("Content-Length", cl);
      headers.set("Content-Disposition", `attachment; filename="${file}"`);
      headers.set("Cache-Control", "public, max-age=86400");
      return new Response(upstream.body, {
        status: upstream.status,
        headers,
      });
    }

    // 3. 官网「立即下载」便捷入口：自动跳转到最新版 Windows 安装包的加速地址
    if (url.pathname === "/api/download/latest") {
      const upstream = await fetchUpstreamManifest(repo);
      if (!upstream.ok) {
        return new Response("Latest release unavailable", {
          status: upstream.status,
        });
      }
      const manifest = (await upstream.json()) as UpdaterManifest;
      const winUrl =
        manifest.platforms?.["windows-x86_64"]?.url ??
        manifest.platforms?.["windows-x86_64-nsis"]?.url;
      if (!winUrl) {
        return new Response("Windows installer not found in manifest", {
          status: 404,
        });
      }
      const proxied = rewriteDownloadUrl(winUrl, url.origin, repo);
      return Response.redirect(proxied, 302);
    }

    return new Response("Not Found", { status: 404 });
  },
};
