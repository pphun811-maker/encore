pub mod cache;

use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::header::{
    ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_ORIGIN, ACCESS_CONTROL_EXPOSE_HEADERS, CACHE_CONTROL,
    CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE,
};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use futures_util::StreamExt;
use serde::Deserialize;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, RwLock};
use tokio_util::io::ReaderStream;

use crate::audio_proxy::cache::{mime_for_ext, sanitize_ext, AudioCache};
use crate::ncm::models::SongUrlData;
use crate::ncm::NcmClient;

struct CachedSongUrl {
    data: SongUrlData,
    fetched_at: Instant,
}

#[derive(Clone)]
struct ProxyState {
    ncm: NcmClient,
    cache: Arc<AudioCache>,
    url_cache: Arc<RwLock<HashMap<(u64, String), CachedSongUrl>>>,
    in_flight: Arc<Mutex<HashSet<(u64, String)>>>,
}

#[derive(Deserialize)]
struct StreamQuery {
    level: Option<String>,
}

#[derive(Deserialize)]
struct CoverQuery {
    url: String,
}

pub async fn start_audio_proxy(ncm: NcmClient, cache: Arc<AudioCache>) -> Result<u16, String> {
    let state = ProxyState {
        ncm,
        cache,
        url_cache: Arc::new(RwLock::new(HashMap::new())),
        in_flight: Arc::new(Mutex::new(HashSet::new())),
    };

    let app = Router::new()
        .route("/stream/{song_id}", get(stream_handler))
        .route("/cover", get(cover_handler))
        .with_state(state);

    let listener = TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .map_err(|e| format!("绑定本地音频代理端口失败: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("获取本地音频代理端口失败: {e}"))?
        .port();

    tokio::spawn(async move {
        if let Err(err) = axum::serve(listener, app).await {
            tracing::error!("audio proxy server stopped: {err}");
        }
    });

    Ok(port)
}

async fn stream_handler(
    State(state): State<ProxyState>,
    Path(song_id): Path<u64>,
    Query(query): Query<StreamQuery>,
    headers: HeaderMap,
) -> Response {
    let level = query.level.unwrap_or_else(|| "lossless".to_string());
    let range_header = headers
        .get(RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    // 1. Check local disk cache first
    if let Some(cached) = state.cache.lookup(song_id, &level) {
        return serve_local_file(cached.path, cached.size, cached.content_type, range_header).await;
    }

    // 2. Resolve upstream NetEase CDN URL (short in-memory cache for Range requests)
    let url_info = match resolve_song_url(&state, song_id, &level).await {
        Ok(info) => info,
        Err(msg) => {
            return (StatusCode::BAD_GATEWAY, msg).into_response();
        }
    };

    let Some(upstream_url) = url_info.url.clone() else {
        return (StatusCode::NOT_FOUND, "该歌曲暂无可用音源").into_response();
    };

    // 3. Kick off background full-file cache download once per (song_id, level)
    spawn_background_cache(
        state.clone(),
        song_id,
        level.clone(),
        upstream_url.clone(),
        url_info.file_type.clone(),
    );

    // 4. Stream directly from NetEase CDN with transparent Range passthrough
    let mut req = state
        .ncm
        .http_client()
        .get(&upstream_url)
        .header("Referer", "https://music.163.com");
    if let Some(ref range) = range_header {
        req = req.header(RANGE, range);
    }

    let upstream = match req.send().await {
        Ok(resp) => resp,
        Err(err) => {
            return (StatusCode::BAD_GATEWAY, format!("音源请求失败: {err}")).into_response();
        }
    };

    let status = StatusCode::from_u16(upstream.status().as_u16()).unwrap_or(StatusCode::OK);
    let mut builder = Response::builder()
        .status(status)
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        )
        .header(ACCEPT_RANGES, "bytes");

    let content_type = upstream
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string)
        .unwrap_or_else(|| mime_for_ext(&url_info.file_type).to_string());
    if let Ok(val) = HeaderValue::from_str(&content_type) {
        builder = builder.header(CONTENT_TYPE, val);
    }
    if let Some(cl) = upstream.headers().get(CONTENT_LENGTH) {
        builder = builder.header(CONTENT_LENGTH, cl.clone());
    }
    if let Some(cr) = upstream.headers().get(CONTENT_RANGE) {
        builder = builder.header(CONTENT_RANGE, cr.clone());
    }

    let body = Body::from_stream(upstream.bytes_stream());
    builder
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn resolve_song_url(
    state: &ProxyState,
    song_id: u64,
    level: &str,
) -> Result<SongUrlData, String> {
    let key = (song_id, level.to_string());
    {
        let guard = state.url_cache.read().await;
        if let Some(entry) = guard.get(&key) {
            if entry.fetched_at.elapsed() < Duration::from_secs(600) {
                return Ok(entry.data.clone());
            }
        }
    }

    let fresh = state
        .ncm
        .song_url(song_id, level)
        .await
        .map_err(|e| e.to_string())?;

    {
        let mut guard = state.url_cache.write().await;
        // Keep map bounded
        if guard.len() > 200 {
            guard.retain(|_, v| v.fetched_at.elapsed() < Duration::from_secs(600));
        }
        guard.insert(
            key,
            CachedSongUrl {
                data: fresh.clone(),
                fetched_at: Instant::now(),
            },
        );
    }

    Ok(fresh)
}

fn spawn_background_cache(
    state: ProxyState,
    song_id: u64,
    level: String,
    url: String,
    file_type: String,
) {
    if state.cache.max_bytes() == 0 {
        return;
    }
    tokio::spawn(async move {
        let key = (song_id, level.clone());
        {
            let mut set = state.in_flight.lock().await;
            if !set.insert(key.clone()) {
                return;
            }
        }

        let _guard = InFlightGuard {
            set: state.in_flight.clone(),
            key,
        };

        if state.cache.lookup(song_id, &level).is_some() {
            return;
        }

        let ext = sanitize_ext(&file_type);
        let tmp_path = state.cache.temp_path(song_id, &level);
        let final_path = state.cache.file_path(song_id, &level, ext);

        let Ok(resp) = state
            .ncm
            .http_client()
            .get(&url)
            .header("Referer", "https://music.163.com")
            .send()
            .await
        else {
            return;
        };

        if !resp.status().is_success() {
            return;
        }

        let expected_len = resp.content_length();
        let Ok(mut file) = tokio::fs::File::create(&tmp_path).await else {
            return;
        };

        let mut written: u64 = 0;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(bytes) => {
                    if file.write_all(&bytes).await.is_err() {
                        let _ = tokio::fs::remove_file(&tmp_path).await;
                        return;
                    }
                    written += bytes.len() as u64;
                }
                Err(_) => {
                    let _ = tokio::fs::remove_file(&tmp_path).await;
                    return;
                }
            }
        }

        if file.flush().await.is_err() {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return;
        }
        drop(file);

        if written == 0 || expected_len.is_some_and(|exp| written < exp) {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return;
        }

        if tokio::fs::rename(&tmp_path, &final_path).await.is_ok() {
            let cache = state.cache.clone();
            let protect = final_path.clone();
            let _ = tokio::task::spawn_blocking(move || {
                cache.evict_if_needed(Some(&protect));
            })
            .await;
        } else {
            let _ = tokio::fs::remove_file(&tmp_path).await;
        }
    });
}

struct InFlightGuard {
    set: Arc<Mutex<HashSet<(u64, String)>>>,
    key: (u64, String),
}

impl Drop for InFlightGuard {
    fn drop(&mut self) {
        let set = self.set.clone();
        let key = self.key.clone();
        tokio::spawn(async move {
            set.lock().await.remove(&key);
        });
    }
}

async fn serve_local_file(
    path: std::path::PathBuf,
    total_size: u64,
    content_type: &'static str,
    range_header: Option<String>,
) -> Response {
    let Ok(mut file) = tokio::fs::File::open(&path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };

    if let Some(range_str) = range_header {
        if let Some((start, end)) = parse_byte_range(&range_str, total_size) {
            if file.seek(SeekFrom::Start(start)).await.is_err() {
                return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
            }
            let chunk_len = end - start + 1;
            let limited = file.take(chunk_len);
            let stream = ReaderStream::with_capacity(limited, 64 * 1024);

            return Response::builder()
                .status(StatusCode::PARTIAL_CONTENT)
                .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .header(
                    ACCESS_CONTROL_EXPOSE_HEADERS,
                    "Content-Range, Content-Length, Accept-Ranges",
                )
                .header(ACCEPT_RANGES, "bytes")
                .header(CONTENT_TYPE, content_type)
                .header(CONTENT_LENGTH, chunk_len.to_string())
                .header(CONTENT_RANGE, format!("bytes {start}-{end}/{total_size}"))
                .body(Body::from_stream(stream))
                .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
        } else {
            return Response::builder()
                .status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(CONTENT_RANGE, format!("bytes */{total_size}"))
                .body(Body::empty())
                .unwrap_or_else(|_| StatusCode::RANGE_NOT_SATISFIABLE.into_response());
        }
    }

    let stream = ReaderStream::with_capacity(file, 64 * 1024);
    Response::builder()
        .status(StatusCode::OK)
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(
            ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Range, Content-Length, Accept-Ranges",
        )
        .header(ACCEPT_RANGES, "bytes")
        .header(CONTENT_TYPE, content_type)
        .header(CONTENT_LENGTH, total_size.to_string())
        .body(Body::from_stream(stream))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn parse_byte_range(header: &str, total_size: u64) -> Option<(u64, u64)> {
    if total_size == 0 {
        return None;
    }
    let spec = header.strip_prefix("bytes=")?.split(',').next()?.trim();
    let (start_str, end_str) = spec.split_once('-')?;

    if start_str.is_empty() {
        let suffix: u64 = end_str.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_size.saturating_sub(suffix);
        return Some((start, total_size - 1));
    }

    let start: u64 = start_str.parse().ok()?;
    if start >= total_size {
        return None;
    }
    let end = if end_str.is_empty() {
        total_size - 1
    } else {
        end_str.parse::<u64>().ok()?.min(total_size - 1)
    };
    if start > end {
        return None;
    }
    Some((start, end))
}

fn is_allowed_cover_url(raw: &str) -> Option<reqwest::Url> {
    let parsed = reqwest::Url::parse(raw.trim()).ok()?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return None,
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let allowed = host == "music.126.net"
        || host.ends_with(".music.126.net")
        || host == "126.net"
        || host.ends_with(".126.net");
    if allowed {
        Some(parsed)
    } else {
        None
    }
}

async fn cover_handler(
    State(state): State<ProxyState>,
    Query(query): Query<CoverQuery>,
) -> Response {
    let Some(target) = is_allowed_cover_url(&query.url) else {
        return (
            StatusCode::BAD_REQUEST,
            [(ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            "不支持的封面域名",
        )
            .into_response();
    };

    let upstream = match state
        .ncm
        .http_client()
        .get(target)
        .header("Referer", "https://music.163.com")
        .send()
        .await
    {
        Ok(resp) => resp,
        Err(err) => {
            return (
                StatusCode::BAD_GATEWAY,
                [(ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
                format!("封面代理请求失败: {err}"),
            )
                .into_response();
        }
    };

    if !upstream.status().is_success() {
        let status = StatusCode::from_u16(upstream.status().as_u16())
            .unwrap_or(StatusCode::BAD_GATEWAY);
        return (
            status,
            [(ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
            "封面拉取失败",
        )
            .into_response();
    }

    let content_type = upstream
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();

    let bytes = match upstream.bytes().await {
        Ok(b) => b,
        Err(err) => {
            return (
                StatusCode::BAD_GATEWAY,
                [(ACCESS_CONTROL_ALLOW_ORIGIN, "*")],
                format!("读取封面字节失败: {err}"),
            )
                .into_response();
        }
    };

    Response::builder()
        .status(StatusCode::OK)
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(CACHE_CONTROL, "public, max-age=86400")
        .header(CONTENT_TYPE, content_type)
        .header(CONTENT_LENGTH, bytes.len().to_string())
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[cfg(test)]
mod tests {
    use super::{is_allowed_cover_url, parse_byte_range};

    #[test]
    fn test_parse_byte_range_variants() {
        assert_eq!(parse_byte_range("bytes=0-1023", 5000), Some((0, 1023)));
        assert_eq!(parse_byte_range("bytes=100-", 5000), Some((100, 4999)));
        assert_eq!(parse_byte_range("bytes=0-99999", 5000), Some((0, 4999)));
        assert_eq!(parse_byte_range("bytes=-500", 5000), Some((4500, 4999)));
        assert_eq!(parse_byte_range("bytes=5000-5001", 5000), None);
    }

    #[test]
    fn test_cover_url_allowlist() {
        assert!(is_allowed_cover_url("https://p1.music.126.net/abc/123.jpg?param=256y256").is_some());
        assert!(is_allowed_cover_url("http://p4.music.126.net/xyz.png").is_some());
        assert!(is_allowed_cover_url("https://img.126.net/cover.jpg").is_some());
        assert!(is_allowed_cover_url("https://evil.example.com/music.126.net/a.jpg").is_none());
        assert!(is_allowed_cover_url("file:///C:/Windows/win.ini").is_none());
    }
}
