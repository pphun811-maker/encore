pub mod cache;

use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::body::Body;
use axum::extract::{Path, Query, Request, State};
use axum::http::header::{
    ACCEPT_RANGES, ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS,
    ACCESS_CONTROL_ALLOW_ORIGIN, ACCESS_CONTROL_EXPOSE_HEADERS, CACHE_CONTROL, CONTENT_LENGTH,
    CONTENT_RANGE, CONTENT_TYPE, ORIGIN, RANGE, VARY,
};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use futures_util::StreamExt;
use rand::RngCore;
use serde::Deserialize;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, RwLock};
use tokio_util::io::ReaderStream;

use crate::audio_proxy::cache::{mime_for_ext, sanitize_ext, AudioCache, InFlightDownloads};
use crate::local::{LocalEntry, LocalLibrary};
use crate::ncm::models::SongUrlData;
use crate::ncm::NcmClient;

struct CachedSongUrl {
    data: SongUrlData,
    fetched_at: Instant,
}

const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone)]
struct ProxyState {
    ncm: NcmClient,
    cover_http: reqwest::Client,
    cache: Arc<AudioCache>,
    local: Arc<LocalLibrary>,
    custom_covers_dir: PathBuf,
    url_cache: Arc<RwLock<HashMap<(u64, String), CachedSongUrl>>>,
    in_flight: Arc<Mutex<HashSet<(u64, String)>>>,
    local_transcode_lock: Arc<Mutex<()>>,
    token: Arc<String>,
}

#[derive(Deserialize)]
struct StreamQuery {
    level: Option<String>,
}

#[derive(Deserialize)]
struct CoverQuery {
    url: String,
}

pub async fn start_audio_proxy(
    ncm: NcmClient,
    cache: Arc<AudioCache>,
    local: Arc<LocalLibrary>,
    in_flight: InFlightDownloads,
    custom_covers_dir: PathBuf,
) -> Result<(u16, String), String> {
    let mut token_bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut token_bytes);
    let token = hex::encode(token_bytes);

    let cover_http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 {
                return attempt.error("封面重定向次数过多");
            }
            if is_allowed_cover_url(attempt.url().as_str()).is_some() {
                attempt.follow()
            } else {
                attempt.error("封面重定向目标不在允许域名范围内")
            }
        }))
        .build()
        .map_err(|e| format!("初始化封面代理客户端失败: {e}"))?;

    let state = ProxyState {
        ncm,
        cover_http,
        cache,
        local,
        custom_covers_dir,
        url_cache: Arc::new(RwLock::new(HashMap::new())),
        in_flight,
        local_transcode_lock: Arc::new(Mutex::new(())),
        token: Arc::new(token.clone()),
    };

    let app = Router::new()
        .route("/stream/{song_id}", get(stream_handler))
        .route("/cover", get(cover_handler))
        .route("/custom-cover/{album_id}", get(custom_cover_handler))
        .route("/local/{track_id}", get(local_audio_handler))
        .route("/local-cover/{track_id}", get(local_cover_handler))
        .route("/karaoke/{stem_key}/{stem}", get(karaoke_stem_handler))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            proxy_auth_and_cors,
        ))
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

    Ok((port, token))
}

fn is_allowed_proxy_origin(origin: &str) -> bool {
    matches!(
        origin,
        "http://tauri.localhost"
            | "https://tauri.localhost"
            | "tauri://localhost"
            | "http://localhost:1420"
            | "http://127.0.0.1:1420"
    )
}

fn extract_query_token(query: Option<&str>) -> Option<&str> {
    let query = query?;
    for pair in query.split('&') {
        if let Some(val) = pair.strip_prefix("token=") {
            return Some(val);
        }
    }
    None
}

async fn proxy_auth_and_cors(
    State(state): State<ProxyState>,
    req: Request,
    next: Next,
) -> Response {
    let origin = req
        .headers()
        .get(ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    if let Some(ref orig) = origin {
        if !is_allowed_proxy_origin(orig) {
            return (StatusCode::FORBIDDEN, "禁止跨域访问本地代理").into_response();
        }
    }

    if req.method() == Method::OPTIONS {
        let mut builder = Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
            .header(ACCESS_CONTROL_ALLOW_HEADERS, "Range, X-Encore-Token")
            .header(VARY, "Origin");
        if let Some(ref orig) = origin {
            if let Ok(val) = HeaderValue::from_str(orig) {
                builder = builder.header(ACCESS_CONTROL_ALLOW_ORIGIN, val);
            }
        }
        return builder
            .body(Body::empty())
            .unwrap_or_else(|_| StatusCode::NO_CONTENT.into_response());
    }

    let provided_token = req
        .headers()
        .get("x-encore-token")
        .and_then(|v| v.to_str().ok())
        .or_else(|| extract_query_token(req.uri().query()));

    if provided_token != Some(state.token.as_str()) {
        return (StatusCode::FORBIDDEN, "缺少或无效的本地代理会话令牌").into_response();
    }

    let mut resp = next.run(req).await;
    resp.headers_mut().remove(ACCESS_CONTROL_ALLOW_ORIGIN);
    if let Some(ref orig) = origin {
        if let Ok(val) = HeaderValue::from_str(orig) {
            resp.headers_mut().insert(ACCESS_CONTROL_ALLOW_ORIGIN, val);
            resp.headers_mut()
                .insert(VARY, HeaderValue::from_static("Origin"));
        }
    }
    resp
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

async fn local_audio_handler(
    State(state): State<ProxyState>,
    Path(track_id): Path<u64>,
    headers: HeaderMap,
) -> Response {
    let Some(entry) = state.local.resolve(track_id) else {
        return (StatusCode::NOT_FOUND, "本地歌曲不存在，请重新扫描音乐文件夹").into_response();
    };
    let range_header = headers
        .get(RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    if entry.needs_transcode {
        let path = match ensure_local_wav(&state, &entry).await {
            Ok(path) => path,
            Err(err) => {
                return (StatusCode::UNPROCESSABLE_ENTITY, err).into_response();
            }
        };
        let Ok(metadata) = tokio::fs::metadata(&path).await else {
            return StatusCode::NOT_FOUND.into_response();
        };
        return serve_local_file(path, metadata.len(), "audio/wav", range_header).await;
    }

    let Ok(metadata) = tokio::fs::metadata(&entry.audio_path).await else {
        return (
            StatusCode::NOT_FOUND,
            "本地音频文件已被移动或删除，请重新扫描音乐文件夹",
        )
            .into_response();
    };
    let extension = entry
        .audio_path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("mp3");
    let content_type = mime_for_ext(extension);
    serve_local_file(
        entry.audio_path,
        metadata.len(),
        content_type,
        range_header,
    )
    .await
}

async fn karaoke_stem_handler(
    State(state): State<ProxyState>,
    Path((stem_key, stem)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    if stem != "inst" && stem != "vocal" {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let Some(cached) = state.cache.lookup_karaoke_stem(&stem_key, &stem) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let range_header = headers
        .get(RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    serve_local_file(cached.path, cached.size, cached.content_type, range_header).await
}

async fn ensure_local_wav(state: &ProxyState, entry: &LocalEntry) -> Result<std::path::PathBuf, String> {
    let _guard = state.local_transcode_lock.lock().await;
    let track_id = entry.track.id;

    if let Some(cached) = state.cache.lookup(track_id, "local") {
        if cached.content_type == "audio/wav" {
            return Ok(cached.path);
        }
    }

    let final_path = state.cache.file_path(track_id, "local", "wav");
    let tmp_path = state.cache.temp_path(track_id, "local");
    if let Ok(metadata) = tokio::fs::metadata(&final_path).await {
        if metadata.is_file() && metadata.len() > 44 {
            return Ok(final_path);
        }
    }

    let source = entry.audio_path.clone();
    let temp = tmp_path.clone();
    let started = Instant::now();
    let source_bits = entry.track.bit_depth;
    tokio::task::spawn_blocking(move || transcode_audio_to_wav(&source, &temp, source_bits))
        .await
        .map_err(|err| format!("本地转码任务异常: {err}"))?
        .map_err(|err| format!("该 m4a 无法解码，可能是 DRM 加密或格式不受支持: {err}"))?;

    if let Err(err) = tokio::fs::rename(&tmp_path, &final_path).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        if !tokio::fs::metadata(&final_path)
            .await
            .map(|metadata| metadata.is_file())
            .unwrap_or(false)
        {
            return Err(format!("保存本地转码缓存失败: {err}"));
        }
    }

    let cache = state.cache.clone();
    let protect = final_path.clone();
    tokio::task::spawn_blocking(move || {
        cache.evict_if_needed(Some(&protect));
    })
    .await
    .ok();

    tracing::info!(
        track_id,
        elapsed_ms = started.elapsed().as_millis(),
        "local m4a transcoded to wav"
    );
    Ok(final_path)
}

fn transcode_audio_to_wav(
    input: &std::path::Path,
    output: &std::path::Path,
    preferred_bit_depth: u32,
) -> Result<(), String> {
    let file = std::fs::File::open(input).map_err(|err| err.to_string())?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(extension) = input.extension().and_then(|value| value.to_str()) {
        hint.with_extension(extension);
    }

    let mut format = symphonia::default::get_probe()
        .probe(
            &hint,
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|err| err.to_string())?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(|| "文件中没有可解码的音频轨道".to_string())?;
    let audio_params = track
        .codec_params
        .as_ref()
        .and_then(|params| params.audio())
        .ok_or_else(|| "缺少音频编解码参数".to_string())?;
    // Symphonia exposes no bit depth for ALAC codec parameters; Lofty's
    // MP4/ALAC reader supplies the real 24-bit value with the scan result.
    let source_bits = if preferred_bit_depth > 0 {
        preferred_bit_depth
    } else {
        audio_params.bits_per_sample.unwrap_or(16)
    };
    let output_bits = if source_bits > 16 { 24u16 } else { 16u16 };
    let target_codec = audio_params.codec;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make_audio_decoder(audio_params, &AudioDecoderOptions::default())
        .map_err(|err| format!("不支持的编码 {target_codec:?}: {err}"))?;

    let mut writer: Option<hound::WavWriter<std::io::BufWriter<std::fs::File>>> = None;
    let mut samples: Vec<f32> = Vec::new();
    let mut wrote_samples = false;

    loop {
        let packet = match format.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            Err(SymphoniaError::ResetRequired) => break,
            Err(err) => return Err(err.to_string()),
        };
        if packet.track_id != track_id {
            continue;
        }

        match decoder.decode(&packet) {
            Ok(audio_buf) => {
                let spec = audio_buf.spec();
                let sample_rate = spec.rate();
                let channels = spec.channels().count().max(1).min(u16::MAX as usize) as u16;
                if writer.is_none() {
                    let wav_spec = hound::WavSpec {
                        channels,
                        sample_rate,
                        bits_per_sample: output_bits,
                        sample_format: hound::SampleFormat::Int,
                    };
                    writer = Some(
                        hound::WavWriter::create(output, wav_spec)
                            .map_err(|err| err.to_string())?,
                    );
                }

                samples.resize(audio_buf.samples_interleaved(), 0.0);
                audio_buf.copy_to_slice_interleaved(&mut samples);
                let Some(wav) = writer.as_mut() else {
                    continue;
                };
                if output_bits == 24 {
                    for &sample in &samples {
                        let value = (sample.clamp(-1.0, 1.0) * 8_388_607.0).round() as i32;
                        wav.write_sample(value).map_err(|err| err.to_string())?;
                    }
                } else {
                    for &sample in &samples {
                        let value = (sample.clamp(-1.0, 1.0) * 32_767.0).round() as i16;
                        wav.write_sample(value).map_err(|err| err.to_string())?;
                    }
                }
                wrote_samples = true;
            }
            Err(SymphoniaError::DecodeError(_)) | Err(SymphoniaError::IoError(_)) => continue,
            Err(err) => return Err(err.to_string()),
        }
    }

    let writer = writer.ok_or_else(|| "解码后没有得到音频数据".to_string())?;
    if !wrote_samples {
        return Err("解码后没有得到音频数据".to_string());
    }
    writer.finalize().map_err(|err| err.to_string())
}

async fn local_cover_handler(
    State(state): State<ProxyState>,
    Path(track_id): Path<u64>,
) -> Response {
    let Some(entry) = state.local.resolve(track_id) else {
        return (StatusCode::NOT_FOUND, "本地歌曲不存在").into_response();
    };

    if let Some(path) = entry.cover_path.as_ref() {
        if let Ok(bytes) = tokio::fs::read(path).await {
            if !bytes.is_empty() {
                return Response::builder()
                    .status(StatusCode::OK)
                    .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .header(CACHE_CONTROL, "public, max-age=86400")
                    .header(CONTENT_TYPE, entry.cover_mime.clone())
                    .header(CONTENT_LENGTH, bytes.len().to_string())
                    .body(Body::from(bytes))
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
        }
    }

    let svg = local_cover_placeholder_svg(&entry.track.album.name, &entry.track.name);
    Response::builder()
        .status(StatusCode::OK)
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(CACHE_CONTROL, "public, max-age=86400")
        .header(CONTENT_TYPE, "image/svg+xml; charset=utf-8")
        .header(CONTENT_LENGTH, svg.len().to_string())
        .body(Body::from(svg))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn custom_cover_handler(
    State(state): State<ProxyState>,
    Path(album_id): Path<u64>,
) -> Response {
    const CANDIDATES: &[(&str, &str)] = &[
        ("jpg", "image/jpeg"),
        ("jpeg", "image/jpeg"),
        ("png", "image/png"),
        ("webp", "image/webp"),
    ];
    for (ext, mime) in CANDIDATES {
        let path = state.custom_covers_dir.join(format!("{album_id}.{ext}"));
        let Ok(bytes) = tokio::fs::read(&path).await else {
            continue;
        };
        if bytes.is_empty() {
            continue;
        }
        return Response::builder()
            .status(StatusCode::OK)
            .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(CACHE_CONTROL, "public, max-age=86400")
            .header(CONTENT_TYPE, *mime)
            .header(CONTENT_LENGTH, bytes.len().to_string())
            .body(Body::from(bytes))
            .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
    }
    StatusCode::NOT_FOUND.into_response()
}

fn local_cover_placeholder_svg(album: &str, title: &str) -> String {
    let seed = album
        .bytes()
        .chain(title.bytes())
        .fold(0u64, |hash, byte| {
            hash.wrapping_mul(131).wrapping_add(u64::from(byte))
        });
    let hue = seed % 360;
    let hue2 = (hue + 48) % 360;
    let album = escape_xml(if album.trim().is_empty() { "本地音乐" } else { album });
    let title = escape_xml(if title.trim().is_empty() { "未知歌曲" } else { title });
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">
<defs>
<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
<stop offset="0" stop-color="hsl({hue} 72% 44%)"/>
<stop offset="1" stop-color="hsl({hue2} 66% 24%)"/>
</linearGradient>
<radialGradient id="glow" cx="28%" cy="18%" r="76%">
<stop offset="0" stop-color="rgba(255,255,255,.42)"/>
<stop offset="1" stop-color="rgba(255,255,255,0)"/>
</radialGradient>
</defs>
<rect width="600" height="600" fill="url(#bg)"/>
<rect width="600" height="600" fill="url(#glow)"/>
<circle cx="486" cy="112" r="190" fill="rgba(255,255,255,.09)"/>
<text x="54" y="435" fill="rgba(255,255,255,.95)" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="34" font-weight="700">{album}</text>
<text x="54" y="486" fill="rgba(255,255,255,.62)" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="22">{title}</text>
<text x="54" y="555" fill="rgba(255,255,255,.34)" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="17" letter-spacing="4">ENCORE / LOCAL</text>
</svg>"##
    )
}

fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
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
            let stream = ReaderStream::with_capacity(limited, 512 * 1024);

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

    let stream = ReaderStream::with_capacity(file, 512 * 1024);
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

pub fn is_allowed_cover_url(raw: &str) -> Option<reqwest::Url> {
    let parsed = reqwest::Url::parse(raw.trim()).ok()?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return None,
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    const ALLOWED_DOMAINS: &[&str] = &[
        "126.net",
        "163.com",
        "gtimg.cn",
        "qq.com",
        "qpic.cn",
        "qlogo.cn",
        "mzstatic.com",
        "dzcdn.net",
        "coverartarchive.org",
        "archive.org",
        "kugou.com",
    ];
    let allowed = ALLOWED_DOMAINS
        .iter()
        .any(|domain| crate::cover_enrich::host_matches_domain(&host, domain));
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

    let referer = crate::cover_enrich::cover_referer_for_url(target.as_str());
    let mut request = state.cover_http.get(target);
    if let Some(referer) = referer {
        request = request.header("Referer", referer);
    }
    let mut upstream = match request.send().await {
        Ok(resp) => resp,
        Err(err) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("封面代理请求失败: {err}"),
            )
                .into_response();
        }
    };

    if !upstream.status().is_success() {
        let status = StatusCode::from_u16(upstream.status().as_u16())
            .unwrap_or(StatusCode::BAD_GATEWAY);
        return (status, "封面拉取失败").into_response();
    }

    if upstream
        .content_length()
        .is_some_and(|len| len > MAX_COVER_BYTES as u64)
    {
        return (StatusCode::PAYLOAD_TOO_LARGE, "封面体积超过上限").into_response();
    }

    let content_type = upstream
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();

    let mut bytes = Vec::with_capacity(
        upstream
            .content_length()
            .map(|l| (l as usize).min(MAX_COVER_BYTES))
            .unwrap_or(64 * 1024),
    );
    while let Some(chunk) = match upstream.chunk().await {
        Ok(c) => c,
        Err(err) => {
            return (
                StatusCode::BAD_GATEWAY,
                format!("读取封面字节失败: {err}"),
            )
                .into_response();
        }
    } {
        if bytes.len().saturating_add(chunk.len()) > MAX_COVER_BYTES {
            return (StatusCode::PAYLOAD_TOO_LARGE, "封面体积超过上限").into_response();
        }
        bytes.extend_from_slice(&chunk);
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(CACHE_CONTROL, "public, max-age=86400")
        .header(CONTENT_TYPE, content_type)
        .header(CONTENT_LENGTH, bytes.len().to_string())
        .body(Body::from(bytes))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

#[cfg(test)]
mod tests {
    use super::{
        extract_query_token, is_allowed_cover_url, is_allowed_proxy_origin, parse_byte_range,
    };

    #[test]
    fn test_proxy_auth_and_origin_helpers() {
        assert_eq!(extract_query_token(Some("level=lossless&token=abc123")), Some("abc123"));
        assert_eq!(extract_query_token(Some("token=xyz")), Some("xyz"));
        assert_eq!(extract_query_token(Some("level=lossless")), None);
        assert_eq!(extract_query_token(None), None);
        assert!(is_allowed_proxy_origin("http://tauri.localhost"));
        assert!(is_allowed_proxy_origin("https://tauri.localhost"));
        assert!(is_allowed_proxy_origin("http://localhost:1420"));
        assert!(!is_allowed_proxy_origin("https://evil.example.com"));
        assert!(!is_allowed_proxy_origin("null"));
    }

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
        assert!(is_allowed_cover_url("https://y.gtimg.cn/music/photo_new/T002R500x500M000000MkMni19ClKG.jpg").is_some());
        assert!(is_allowed_cover_url("https://p.qpic.cn/music_cover/abc/300").is_some());
        assert!(is_allowed_cover_url("https://is1-ssl.mzstatic.com/image/thumb/abc/600x600bb.jpg").is_some());
        assert!(is_allowed_cover_url("https://cdn-images.dzcdn.net/images/cover/abc/1000x1000.jpg").is_some());
        assert!(is_allowed_cover_url("https://coverartarchive.org/release-group/abc/front-500").is_some());
        assert!(is_allowed_cover_url("https://ia800.us.archive.org/BookReader/abc/front.jpg").is_some());
        assert!(is_allowed_cover_url("https://imge.kugou.com/stdmusic/400/20200101/abc.jpg").is_some());
        assert!(is_allowed_cover_url("https://mzstatic.com/image/thumb/a.jpg").is_some());
        assert!(is_allowed_cover_url("https://evil-mzstatic.com/a.jpg").is_none());
        assert!(is_allowed_cover_url("https://evil-dzcdn.net/a.jpg").is_none());
        assert!(is_allowed_cover_url("https://notcoverartarchive.org/a.jpg").is_none());
        assert!(is_allowed_cover_url("https://evil-kugou.com/a.jpg").is_none());
        assert!(is_allowed_cover_url("https://evil.example.com/music.126.net/a.jpg").is_none());
        assert!(is_allowed_cover_url("file:///C:/Windows/win.ini").is_none());
    }

    #[test]
    fn test_cover_referer_by_domain() {
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url("https://p1.music.126.net/a.jpg"),
            Some("https://music.163.com")
        );
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url("https://p1.music.163.com/a.jpg"),
            Some("https://music.163.com")
        );
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url("https://y.gtimg.cn/a.jpg"),
            Some("https://y.qq.com/")
        );
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url("https://y.qq.com/a.jpg"),
            Some("https://y.qq.com/")
        );
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url("https://p.qpic.cn/a.jpg"),
            Some("https://y.qq.com/")
        );
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url("https://qlogo.cn/a.jpg"),
            Some("https://y.qq.com/")
        );
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url(
                "https://is1-ssl.mzstatic.com/image/thumb/a/600x600bb.jpg"
            ),
            None
        );
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url(
                "https://cdn-images.dzcdn.net/images/cover/a/1000x1000.jpg"
            ),
            None
        );
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url(
                "https://coverartarchive.org/release-group/a/front-500"
            ),
            None
        );
        assert_eq!(
            crate::cover_enrich::cover_referer_for_url(
                "https://ia800.us.archive.org/BookReader/a/front.jpg"
            ),
            None
        );
    }

    #[test]
    #[ignore]
    fn transcode_reference_alac_smoke() {
        let input = std::env::var("ENCORE_ALAC_SAMPLE")
            .expect("set ENCORE_ALAC_SAMPLE to an Apple Music ALAC m4a");
        let output = std::env::temp_dir().join("encore-alac-transcode-smoke.wav");
        super::transcode_audio_to_wav(
            std::path::Path::new(&input),
            &output,
            24,
        )
        .expect("ALAC should decode to WAV");
        let mut reader = hound::WavReader::open(&output).expect("WAV should be readable");
        let spec = reader.spec();
        assert_eq!(spec.bits_per_sample, 24);
        assert!(spec.sample_rate >= 44_100);
        let samples: Vec<i32> = reader
            .samples::<i32>()
            .take(48_000)
            .filter_map(Result::ok)
            .collect();
        assert!(samples.iter().any(|sample| sample.unsigned_abs() > 1_000));
        assert!(samples.iter().all(|sample| sample.unsigned_abs() <= 8_388_607));
        let _ = std::fs::remove_file(&output);
    }
}
