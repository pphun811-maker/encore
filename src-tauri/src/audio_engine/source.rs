use std::fs::{self, File, OpenOptions};
use std::future::Future;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::header::{CONTENT_LENGTH, CONTENT_RANGE, RANGE};
use reqwest::StatusCode;
use symphonia::core::io::MediaSource;

use crate::audio_proxy::cache::{sanitize_ext, AudioCache, InFlightDownloads};
use crate::local::LocalLibrary;
use crate::ncm::models::SongUrlData;
use crate::ncm::NcmClient;
use crate::qq::QqClient;

use crate::audio_engine::types::{EngineError, TrackSpec};

/// If a seek/read offset jumps more than 2 MiB beyond the current sequential download watermark,
/// issue an on-demand HTTP Range request instead of blocking for the whole file to catch up.
const RANGE_BYPASS_THRESHOLD: u64 = 2 * 1024 * 1024;
/// Chunk size fetched per on-demand Range read (256 KiB covers typical MP4 `moov` boxes & seeks).
const RANGE_FETCH_CHUNK: u64 = 256 * 1024;
/// Maximum total memory kept in the per-stream far-range cache.
const MAX_TAIL_CACHE_BYTES: usize = 4 * 1024 * 1024;
/// Max retries when refreshing expired CDN URLs on 403/410.
const MAX_URL_REFRESH_ATTEMPTS: usize = 3;

static NEXT_TMP_NONCE: AtomicU64 = AtomicU64::new(1);

/// Abstraction over online song URL resolution (NetEase / QQ Music) so CDN 403 refresh &
/// streaming can be tested deterministically against a local mock HTTP server.
pub trait UrlResolver: Send + Sync + 'static {
    fn http_client_for(&self, _source: &str) -> &reqwest::Client;

    fn referer_for(&self, source: &str) -> &'static str {
        if source == "qq" {
            "https://y.qq.com/"
        } else {
            "https://music.163.com"
        }
    }

    fn resolve_track_url<'a>(
        &'a self,
        spec: &'a TrackSpec,
    ) -> Pin<Box<dyn Future<Output = Result<SongUrlData, EngineError>> + Send + 'a>>;
}

pub struct NcmUrlResolver {
    ncm: NcmClient,
}

impl NcmUrlResolver {
    pub fn new(ncm: NcmClient) -> Self {
        Self { ncm }
    }
}

impl UrlResolver for NcmUrlResolver {
    fn http_client_for(&self, _source: &str) -> &reqwest::Client {
        self.ncm.http_client()
    }

    fn resolve_track_url<'a>(
        &'a self,
        spec: &'a TrackSpec,
    ) -> Pin<Box<dyn Future<Output = Result<SongUrlData, EngineError>> + Send + 'a>> {
        Box::pin(async move {
            self.ncm
                .song_url(spec.track_id, &spec.audio_level)
                .await
                .map_err(|err| EngineError::Network(err.to_string()))
        })
    }
}

pub struct MultiSourceUrlResolver {
    ncm: NcmClient,
    qq: QqClient,
}

impl MultiSourceUrlResolver {
    pub fn new(ncm: NcmClient, qq: QqClient) -> Self {
        Self { ncm, qq }
    }
}

impl UrlResolver for MultiSourceUrlResolver {
    fn http_client_for(&self, source: &str) -> &reqwest::Client {
        if source == "qq" {
            self.qq.http_client()
        } else {
            self.ncm.http_client()
        }
    }

    fn resolve_track_url<'a>(
        &'a self,
        spec: &'a TrackSpec,
    ) -> Pin<Box<dyn Future<Output = Result<SongUrlData, EngineError>> + Send + 'a>> {
        Box::pin(async move {
            if spec.effective_source() == "qq" {
                let song_mid = spec
                    .source_id
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .ok_or_else(|| {
                        EngineError::SourceUnavailable("缺少 QQ 音乐歌曲标识 (songmid)".to_string())
                    })?;
                self.qq
                    .song_url(
                        spec.track_id,
                        song_mid,
                        spec.media_mid.as_deref(),
                        &spec.audio_level,
                    )
                    .await
                    .map_err(EngineError::Network)
            } else {
                self.ncm
                    .song_url(spec.track_id, &spec.audio_level)
                    .await
                    .map_err(|err| EngineError::Network(err.to_string()))
            }
        })
    }
}

/// Opened audio source ready to pass into `GaplessDecoder::open`.
pub struct OpenedAudioSource {
    pub source: Box<dyn MediaSource>,
    pub ext_hint: Option<String>,
    pub is_remote_streaming: bool,
}

/// Opens a unified audio source for `TrackSpec`:
/// 1. Local track -> direct `std::fs::File` (including ALAC `.m4a`, zero transcode / zero cache).
/// 2. Online cache hit -> direct `std::fs::File` from `audio-cache`.
/// 3. Online uncached -> single-stream `ProgressiveCacheSource` with atomic cache commit & CDN 403 refresh.
pub async fn open_track_source(
    spec: &TrackSpec,
    local_library: &LocalLibrary,
    cache: Arc<AudioCache>,
    in_flight: InFlightDownloads,
    resolver: Arc<dyn UrlResolver>,
    rt_handle: tokio::runtime::Handle,
    cancel: Arc<AtomicBool>,
) -> Result<OpenedAudioSource, EngineError> {
    if cancel.load(Ordering::Acquire) {
        return Err(EngineError::Cancelled);
    }

    let effective_source = spec.effective_source();
    if effective_source == "local" {
        let entry = local_library.resolve(spec.track_id).ok_or_else(|| {
            EngineError::SourceUnavailable("本地歌曲不存在，请重新扫描音乐文件夹".to_string())
        })?;
        let ext = entry
            .audio_path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase());
        if ext.as_deref() == Some("opus") {
            return Err(EngineError::UnsupportedFormat(
                "暂不支持 Opus 格式，当前支持 FLAC / WAV / ALAC / MP3 / AAC / OGG Vorbis"
                    .to_string(),
            ));
        }
        let file = File::open(&entry.audio_path)
            .map_err(|err| EngineError::Io(format!("打开本地音频失败: {err}")))?;
        return Ok(OpenedAudioSource {
            source: Box::new(file),
            ext_hint: ext,
            is_remote_streaming: false,
        });
    }

    // Check local audio-cache first (zero network).
    if let Some(cached) = cache.lookup_for(effective_source, spec.track_id, &spec.audio_level) {
        let ext = cached
            .path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase());
        let file = File::open(&cached.path)
            .map_err(|err| EngineError::Io(format!("打开缓存音频失败: {err}")))?;
        return Ok(OpenedAudioSource {
            source: Box::new(file),
            ext_hint: ext,
            is_remote_streaming: false,
        });
    }

    // Online uncached: resolve CDN URL and launch single-stream ProgressiveCacheSource.
    let url_info = resolver.resolve_track_url(spec).await?;
    if cancel.load(Ordering::Acquire) {
        return Err(EngineError::Cancelled);
    }

    let Some(initial_url) = url_info.url.clone().filter(|u| !u.is_empty()) else {
        return Err(EngineError::SourceUnavailable(
            "该歌曲暂无可用音源（可能受版权或 VIP 限制）".to_string(),
        ));
    };

    let ext = sanitize_ext(&url_info.file_type).to_string();
    let source = ProgressiveCacheSource::start(
        spec.clone(),
        ext.clone(),
        initial_url,
        cache,
        in_flight,
        resolver,
        rt_handle,
        cancel,
    )
    .await?;

    Ok(OpenedAudioSource {
        source: Box::new(source),
        ext_hint: Some(ext),
        is_remote_streaming: true,
    })
}

struct CachedRangeChunk {
    offset: u64,
    data: Vec<u8>,
}

struct DownloadState {
    spec: TrackSpec,
    tmp_path: PathBuf,
    current_url: Mutex<String>,
    downloaded_bytes: AtomicU64,
    total_len: AtomicU64,
    finished: AtomicBool,
    committed: AtomicBool,
    cancelled: Arc<AtomicBool>,
    cancel_notify: tokio::sync::Notify,
    error: Mutex<Option<String>>,
    tail_cache: Mutex<Vec<CachedRangeChunk>>,
    wait_lock: Mutex<()>,
    wait_cvar: Condvar,
}

impl DownloadState {
    fn notify_all(&self) {
        let _guard = self.wait_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.wait_cvar.notify_all();
    }

    fn set_error(&self, msg: String) {
        if let Ok(mut guard) = self.error.lock() {
            if guard.is_none() {
                *guard = Some(msg);
            }
        }
        self.finished.store(true, Ordering::Release);
        self.notify_all();
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
        self.cancel_notify.notify_waiters();
        self.notify_all();
    }
}

impl Drop for DownloadState {
    fn drop(&mut self) {
        // Ensure any uncommitted temporary file is cleaned up after all handles close.
        if !self.committed.load(Ordering::Acquire) {
            let _ = fs::remove_file(&self.tmp_path);
        }
    }
}

/// Single-stream HTTP download + local disk cache `MediaSource`.
///
/// - Downloads sequentially into a unique `.tmp_{song_id}_{level}_{nonce}` file opened with
///   Windows `FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE` so concurrent reading and
///   atomic rename on completion never fail with `ERROR_SHARING_VIOLATION`.
/// - Supports far-ahead HTTP `Range` reads (e.g., MP4 `moov` at EOF or remote Seek) with a small
///   in-memory cache.
/// - Automatically refreshes expired NetEase CDN URLs on `403 Forbidden` / `410 Gone` and resumes
///   seamlessly from the exact byte offset.
pub struct ProgressiveCacheSource {
    state: Arc<DownloadState>,
    reader: File,
    pos: u64,
    resolver: Arc<dyn UrlResolver>,
    rt_handle: tokio::runtime::Handle,
}

impl ProgressiveCacheSource {
    #[allow(clippy::too_many_arguments)]
    pub async fn start(
        spec: TrackSpec,
        ext: String,
        initial_url: String,
        cache: Arc<AudioCache>,
        in_flight: InFlightDownloads,
        resolver: Arc<dyn UrlResolver>,
        rt_handle: tokio::runtime::Handle,
        cancel: Arc<AtomicBool>,
    ) -> Result<Self, EngineError> {
        let nonce = NEXT_TMP_NONCE.fetch_add(1, Ordering::Relaxed);
        let tmp_path = cache.temp_path_with_nonce_for(
            spec.effective_source(),
            spec.track_id,
            &spec.audio_level,
            nonce,
        );
        if let Some(parent) = tmp_path.parent() {
            let _ = fs::create_dir_all(parent);
        }

        // Open writer + reader with full Windows sharing (READ|WRITE|DELETE) so concurrent reads
        // and final atomic rename succeed without ERROR_SHARING_VIOLATION.
        let writer = open_shared_writer(&tmp_path)
            .map_err(|err| EngineError::Io(format!("创建缓存临时文件失败: {err}")))?;
        let reader = open_shared_reader(&tmp_path)
            .map_err(|err| EngineError::Io(format!("打开缓存临时文件读句柄失败: {err}")))?;

        let state = Arc::new(DownloadState {
            spec: spec.clone(),
            tmp_path: tmp_path.clone(),
            current_url: Mutex::new(initial_url.clone()),
            downloaded_bytes: AtomicU64::new(0),
            total_len: AtomicU64::new(0),
            finished: AtomicBool::new(false),
            committed: AtomicBool::new(false),
            cancelled: cancel.clone(),
            cancel_notify: tokio::sync::Notify::new(),
            error: Mutex::new(None),
            tail_cache: Mutex::new(Vec::new()),
            wait_lock: Mutex::new(()),
            wait_cvar: Condvar::new(),
        });

        // Perform the initial HTTP GET (handling immediate 403 URL expiry) so we know
        // `Content-Length` before Symphonia probes `is_seekable()` / `byte_len()`.
        let (first_resp, active_url) = open_stream_with_refresh(
            &resolver,
            &spec,
            &initial_url,
            0,
            &cancel,
        )
        .await?;

        if let Ok(mut guard) = state.current_url.lock() {
            *guard = active_url;
        }
        if let Some(len) = extract_total_length(&first_resp, 0) {
            state.total_len.store(len, Ordering::Release);
        }

        // Spawn background sequential downloader writing into `tmp_path`.
        let bg_state = state.clone();
        let bg_resolver = resolver.clone();
        let bg_cache = cache.clone();
        let bg_in_flight = in_flight.clone();
        let bg_ext = ext;
        rt_handle.spawn(async move {
            run_background_download(
                bg_state,
                writer,
                first_resp,
                bg_resolver,
                bg_cache,
                bg_in_flight,
                bg_ext,
            )
            .await;
        });

        Ok(Self {
            state,
            reader,
            pos: 0,
            resolver,
            rt_handle,
        })
    }

    fn read_from_tail_cache(&self, offset: u64, dst: &mut [u8]) -> Option<usize> {
        let guard = self.state.tail_cache.lock().ok()?;
        for chunk in guard.iter() {
            let chunk_end = chunk.offset.saturating_add(chunk.data.len() as u64);
            if offset >= chunk.offset && offset < chunk_end {
                let rel = (offset - chunk.offset) as usize;
                let avail = chunk.data.len() - rel;
                let n = avail.min(dst.len());
                dst[..n].copy_from_slice(&chunk.data[rel..rel + n]);
                return Some(n);
            }
        }
        None
    }

    fn fetch_range_on_demand(&self, offset: u64, dst: &mut [u8]) -> io::Result<usize> {
        if let Some(n) = self.read_from_tail_cache(offset, dst) {
            return Ok(n);
        }

        let total = self.state.total_len.load(Ordering::Acquire);
        if total > 0 && offset >= total {
            return Ok(0);
        }

        let want_len = (dst.len() as u64).max(RANGE_FETCH_CHUNK);
        let end_inclusive = if total > 0 {
            offset
                .saturating_add(want_len)
                .saturating_sub(1)
                .min(total.saturating_sub(1))
        } else {
            offset.saturating_add(want_len).saturating_sub(1)
        };

        let url = self
            .state
            .current_url
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let resolver = self.resolver.clone();
        let state = self.state.clone();

        let fetched = self.rt_handle.block_on(async move {
            fetch_http_range_with_refresh(
                &resolver,
                &state,
                &url,
                offset,
                end_inclusive,
            )
            .await
        });

        let data = fetched.map_err(|err| io::Error::other(err.to_string()))?;
        if data.is_empty() {
            return Ok(0);
        }

        let n = data.len().min(dst.len());
        dst[..n].copy_from_slice(&data[..n]);

        // Store fetched slice in bounded in-memory tail cache so subsequent Symphonia probe reads
        // hit RAM instead of issuing extra Range round-trips.
        if let Ok(mut guard) = self.state.tail_cache.lock() {
            let mut cur_bytes: usize = guard.iter().map(|c| c.data.len()).sum();
            while cur_bytes + data.len() > MAX_TAIL_CACHE_BYTES && !guard.is_empty() {
                let evicted = guard.remove(0);
                cur_bytes = cur_bytes.saturating_sub(evicted.data.len());
            }
            if data.len() <= MAX_TAIL_CACHE_BYTES {
                guard.push(CachedRangeChunk { offset, data });
            }
        }

        Ok(n)
    }
}

impl Drop for ProgressiveCacheSource {
    fn drop(&mut self) {
        // Cancel background download only if not yet finished? No: if playback switched away
        // mid-track, cancelling immediately frees the socket and removes the incomplete `.tmp_`.
        // If download already completed, `finished` is already true so `cancel()` is a no-op.
        if !self.state.finished.load(Ordering::Acquire) {
            self.state.cancel();
        }
    }
}

impl Read for ProgressiveCacheSource {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }

        loop {
            if self.state.cancelled.load(Ordering::Acquire) {
                // Symphonia retries Interrupted reads forever; cancellation must
                // be a terminal error so a superseded decoder can exit and the
                // pending Load/Stop command can run.
                return Err(io::Error::new(
                    io::ErrorKind::ConnectionAborted,
                    "cancelled",
                ));
            }

            let downloaded = self.state.downloaded_bytes.load(Ordering::Acquire);
            let total = self.state.total_len.load(Ordering::Acquire);

            if total > 0 && self.pos >= total {
                return Ok(0);
            }

            // Fast path: bytes are already downloaded on local disk.
            if self.pos < downloaded {
                let avail = (downloaded - self.pos).min(buf.len() as u64) as usize;
                self.reader.seek(SeekFrom::Start(self.pos))?;
                let n = self.reader.read(&mut buf[..avail])?;
                self.pos = self.pos.saturating_add(n as u64);
                return Ok(n);
            }

            // If we already cached this range (e.g., MP4 trailing `moov` probe), serve from RAM.
            if let Some(n) = self.read_from_tail_cache(self.pos, buf) {
                self.pos = self.pos.saturating_add(n as u64);
                return Ok(n);
            }

            if self.state.finished.load(Ordering::Acquire) {
                if let Ok(guard) = self.state.error.lock() {
                    if let Some(ref msg) = *guard {
                        return Err(io::Error::other(msg.clone()));
                    }
                }
                return Ok(0);
            }

            // Far-ahead Range bypass (non-fast-start M4A `moov` at EOF or far Seek).
            let near_eof_probe = total > 0
                && self.pos.saturating_add(256 * 1024) >= total
                && self.pos > downloaded.saturating_add(128 * 1024);
            if self.pos > downloaded.saturating_add(RANGE_BYPASS_THRESHOLD) || near_eof_probe {
                let n = self.fetch_range_on_demand(self.pos, buf)?;
                self.pos = self.pos.saturating_add(n as u64);
                return Ok(n);
            }

            // Wait on Condvar until sequential downloader advances past `self.pos` or cancels.
            let guard = self
                .state
                .wait_lock
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if self.state.downloaded_bytes.load(Ordering::Acquire) > self.pos
                || self.state.finished.load(Ordering::Acquire)
                || self.state.cancelled.load(Ordering::Acquire)
            {
                continue;
            }
            let _ = self
                .state
                .wait_cvar
                .wait_timeout(guard, Duration::from_millis(50));
        }
    }
}

impl Seek for ProgressiveCacheSource {
    fn seek(&mut self, style: SeekFrom) -> io::Result<u64> {
        let total = self.state.total_len.load(Ordering::Acquire);
        let new_pos: i128 = match style {
            SeekFrom::Start(offset) => offset as i128,
            SeekFrom::Current(delta) => self.pos as i128 + delta as i128,
            SeekFrom::End(delta) => {
                if total == 0 && !self.state.finished.load(Ordering::Acquire) {
                    return Err(io::Error::new(
                        io::ErrorKind::Unsupported,
                        "stream length unknown",
                    ));
                }
                let effective_end = if total > 0 {
                    total
                } else {
                    self.state.downloaded_bytes.load(Ordering::Acquire)
                };
                effective_end as i128 + delta as i128
            }
        };

        if new_pos < 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "seek before start of stream",
            ));
        }
        self.pos = new_pos as u64;
        Ok(self.pos)
    }
}

impl MediaSource for ProgressiveCacheSource {
    fn is_seekable(&self) -> bool {
        self.state.total_len.load(Ordering::Acquire) > 0
            || self.state.finished.load(Ordering::Acquire)
    }

    fn byte_len(&self) -> Option<u64> {
        let total = self.state.total_len.load(Ordering::Acquire);
        if total > 0 {
            Some(total)
        } else if self.state.finished.load(Ordering::Acquire) {
            Some(self.state.downloaded_bytes.load(Ordering::Acquire))
        } else {
            None
        }
    }
}

async fn run_background_download(
    state: Arc<DownloadState>,
    mut writer: File,
    initial_resp: reqwest::Response,
    resolver: Arc<dyn UrlResolver>,
    cache: Arc<AudioCache>,
    in_flight: InFlightDownloads,
    ext: String,
) {
    let mut written: u64 = 0;
    let mut current_resp = Some(initial_resp);
    let mut retries = 0usize;

    loop {
        if state.cancelled.load(Ordering::Acquire) {
            drop(writer);
            let _ = fs::remove_file(&state.tmp_path);
            state.finished.store(true, Ordering::Release);
            state.notify_all();
            return;
        }

        let resp = match current_resp.take() {
            Some(r) => r,
            None => {
                let cur_url = state
                    .current_url
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                match open_stream_with_refresh(
                    &resolver,
                    &state.spec,
                    &cur_url,
                    written,
                    &state.cancelled,
                )
                .await
                {
                    Ok((r, updated_url)) => {
                        if let Ok(mut g) = state.current_url.lock() {
                            *g = updated_url;
                        }
                        if state.total_len.load(Ordering::Acquire) == 0 {
                            if let Some(len) = extract_total_length(&r, written) {
                                state.total_len.store(len, Ordering::Release);
                            }
                        }
                        r
                    }
                    Err(EngineError::Cancelled) => {
                        drop(writer);
                        let _ = fs::remove_file(&state.tmp_path);
                        state.finished.store(true, Ordering::Release);
                        state.notify_all();
                        return;
                    }
                    Err(err) => {
                        state.set_error(err.to_string());
                        drop(writer);
                        let _ = fs::remove_file(&state.tmp_path);
                        return;
                    }
                }
            }
        };

        let mut stream = resp.bytes_stream();
        let mut stream_interrupted = false;

        loop {
            if state.cancelled.load(Ordering::Acquire) {
                drop(stream);
                drop(writer);
                let _ = fs::remove_file(&state.tmp_path);
                state.finished.store(true, Ordering::Release);
                state.notify_all();
                return;
            }

            let next_item = tokio::select! {
                biased;
                _ = state.cancel_notify.notified() => None,
                item = stream.next() => item,
            };

            if state.cancelled.load(Ordering::Acquire) {
                drop(stream);
                drop(writer);
                let _ = fs::remove_file(&state.tmp_path);
                state.finished.store(true, Ordering::Release);
                state.notify_all();
                return;
            }

            let Some(item) = next_item else {
                break;
            };

            match item {
                Ok(chunk) => {
                    if chunk.is_empty() {
                        continue;
                    }
                    if let Err(err) = writer.write_all(&chunk) {
                        state.set_error(format!("写入音频缓存失败: {err}"));
                        drop(stream);
                        drop(writer);
                        let _ = fs::remove_file(&state.tmp_path);
                        return;
                    }
                    written = written.saturating_add(chunk.len() as u64);
                    state.downloaded_bytes.store(written, Ordering::Release);
                    state.notify_all();
                }
                Err(err) => {
                    tracing::warn!(
                        song_id = state.spec.track_id,
                        source = state.spec.effective_source(),
                        written,
                        "progressive download chunk error, retrying: {err}"
                    );
                    stream_interrupted = true;
                    break;
                }
            }
        }

        if state.cancelled.load(Ordering::Acquire) {
            drop(writer);
            let _ = fs::remove_file(&state.tmp_path);
            state.finished.store(true, Ordering::Release);
            state.notify_all();
            return;
        }

        let expected_total = state.total_len.load(Ordering::Acquire);
        let incomplete = stream_interrupted || (expected_total > 0 && written < expected_total);

        if incomplete && retries < MAX_URL_REFRESH_ATTEMPTS {
            retries += 1;
            // Force URL refresh on next loop iteration if connection was cut by CDN.
            if let Ok(fresh) = resolver.resolve_track_url(&state.spec).await {
                if let Some(new_url) = fresh.url.filter(|u| !u.is_empty()) {
                    if let Ok(mut g) = state.current_url.lock() {
                        *g = new_url;
                    }
                }
            }
            continue;
        }

        if incomplete {
            state.set_error("音频流下载中断且重试失败".to_string());
            drop(writer);
            let _ = fs::remove_file(&state.tmp_path);
            return;
        }

        // Complete! Flush & drop writer handle before atomic rename into `audio-cache`.
        let _ = writer.flush();
        drop(writer);

        if expected_total == 0 {
            state.total_len.store(written, Ordering::Release);
        }

        // Commit to disk cache if caching is enabled (`max_bytes > 0`) and no other writer owns key.
        if cache.max_bytes() > 0 && written > 0 {
            let eff_src = state.spec.effective_source();
            let in_flight_level = if eff_src == "qq" {
                format!("qq:{}", state.spec.audio_level)
            } else {
                state.spec.audio_level.clone()
            };
            let key = (state.spec.track_id, in_flight_level);
            let acquired = {
                let mut guard = in_flight.lock().await;
                guard.insert(key.clone())
            };
            if acquired {
                let final_path = cache.file_path_for(
                    eff_src,
                    state.spec.track_id,
                    &state.spec.audio_level,
                    &ext,
                );
                if !final_path.exists() {
                    if fs::rename(&state.tmp_path, &final_path).is_ok() {
                        state.committed.store(true, Ordering::Release);
                        cache.evict_if_needed(Some(&final_path));
                    }
                }
                let mut guard = in_flight.lock().await;
                guard.remove(&key);
            }
        }

        state.finished.store(true, Ordering::Release);
        state.notify_all();
        return;
    }
}

async fn open_stream_with_refresh(
    resolver: &Arc<dyn UrlResolver>,
    spec: &TrackSpec,
    initial_url: &str,
    offset: u64,
    cancel: &AtomicBool,
) -> Result<(reqwest::Response, String), EngineError> {
    let mut url = initial_url.to_string();
    let eff_src = spec.effective_source();
    let referer = resolver.referer_for(eff_src);

    for attempt in 0..=MAX_URL_REFRESH_ATTEMPTS {
        if cancel.load(Ordering::Acquire) {
            return Err(EngineError::Cancelled);
        }

        let mut req = resolver
            .http_client_for(eff_src)
            .get(&url)
            .header("Referer", referer);
        if offset > 0 {
            req = req.header(RANGE, format!("bytes={offset}-"));
        }

        let resp = req
            .send()
            .await
            .map_err(|err| EngineError::Network(format!("请求音频流失败: {err}")))?;

        let status = resp.status();
        if status.is_success() {
            if offset > 0 && status == StatusCode::OK {
                // Server ignored Range and restarted from 0 — reject to avoid corrupting file.
                return Err(EngineError::Network("服务器不支持断点续传 Range 请求".to_string()));
            }
            return Ok((resp, url));
        }

        if matches!(status, StatusCode::FORBIDDEN | StatusCode::GONE)
            && attempt < MAX_URL_REFRESH_ATTEMPTS
        {
            tracing::info!(
                song_id = spec.track_id,
                source = eff_src,
                %status,
                attempt,
                "CDN URL expired, refreshing via song_url()"
            );
            let fresh = resolver.resolve_track_url(spec).await?;
            let Some(new_url) = fresh.url.filter(|u| !u.is_empty()) else {
                return Err(EngineError::SourceUnavailable(
                    "刷新音源链接失败，歌曲暂无可用音源".to_string(),
                ));
            };
            url = new_url;
            continue;
        }

        return Err(EngineError::Network(format!("音源 HTTP 异常状态: {status}")));
    }

    Err(EngineError::Network("多次刷新音源链接后仍失败".to_string()))
}

async fn fetch_http_range_with_refresh(
    resolver: &Arc<dyn UrlResolver>,
    state: &DownloadState,
    initial_url: &str,
    start: u64,
    end_inclusive: u64,
) -> Result<Vec<u8>, EngineError> {
    let mut url = initial_url.to_string();
    let range_val = format!("bytes={start}-{end_inclusive}");
    let eff_src = state.spec.effective_source();
    let referer = resolver.referer_for(eff_src);

    for attempt in 0..=MAX_URL_REFRESH_ATTEMPTS {
        if state.cancelled.load(Ordering::Acquire) {
            return Err(EngineError::Cancelled);
        }

        let mut resp = resolver
            .http_client_for(eff_src)
            .get(&url)
            .header("Referer", referer)
            .header(RANGE, &range_val)
            .send()
            .await
            .map_err(|err| EngineError::Network(format!("Range 请求失败: {err}")))?;

        let status = resp.status();
        if status.is_success() {
            if start > 0 && status != StatusCode::PARTIAL_CONTENT {
                return Err(EngineError::Network(format!(
                    "Range 请求未返回 206 Partial Content (HTTP {status})"
                )));
            }
            let expected_len = end_inclusive.saturating_sub(start).saturating_add(1);
            let max_bytes = expected_len.saturating_add(4096) as usize;
            if let Some(cl) = resp.content_length() {
                if cl > max_bytes as u64 {
                    return Err(EngineError::Network(format!(
                        "Range 响应长度超限 ({cl} > {max_bytes})"
                    )));
                }
            }
            let mut out = Vec::with_capacity((expected_len as usize).min(max_bytes));
            while let Some(chunk) = resp
                .chunk()
                .await
                .map_err(|err| EngineError::Network(format!("读取 Range 响应失败: {err}")))?
            {
                if state.cancelled.load(Ordering::Acquire) {
                    return Err(EngineError::Cancelled);
                }
                if out.len().saturating_add(chunk.len()) > max_bytes {
                    return Err(EngineError::Network("Range 响应超出预期字节上限".to_string()));
                }
                out.extend_from_slice(&chunk);
            }
            return Ok(out);
        }

        if matches!(status, StatusCode::FORBIDDEN | StatusCode::GONE)
            && attempt < MAX_URL_REFRESH_ATTEMPTS
        {
            let fresh = resolver.resolve_track_url(&state.spec).await?;
            let Some(new_url) = fresh.url.filter(|u| !u.is_empty()) else {
                return Err(EngineError::SourceUnavailable("刷新音源链接失败".to_string()));
            };
            if let Ok(mut g) = state.current_url.lock() {
                *g = new_url.clone();
            }
            url = new_url;
            continue;
        }

        return Err(EngineError::Network(format!("Range 请求 HTTP 异常: {status}")));
    }

    Err(EngineError::Network("Range 请求重试耗尽".to_string()))
}

fn extract_total_length(resp: &reqwest::Response, start_offset: u64) -> Option<u64> {
    if let Some(cr) = resp.headers().get(CONTENT_RANGE).and_then(|v| v.to_str().ok()) {
        // Format: "bytes 0-1023/4096"
        if let Some((_, total_str)) = cr.rsplit_once('/') {
            if let Ok(total) = total_str.trim().parse::<u64>() {
                if total > 0 {
                    return Some(total);
                }
            }
        }
    }
    if let Some(cl) = resp
        .headers()
        .get(CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
    {
        if cl > 0 {
            return Some(start_offset.saturating_add(cl));
        }
    }
    None
}

fn open_shared_writer(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.create(true).write(true).truncate(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_SHARE_READ (1) | FILE_SHARE_WRITE (2) | FILE_SHARE_DELETE (4)
        opts.share_mode(1 | 2 | 4);
    }
    opts.open(path)
}

fn open_shared_reader(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(1 | 2 | 4);
    }
    opts.open(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::extract::State as AxumState;
    use axum::http::{HeaderMap, HeaderValue};
    use axum::response::{IntoResponse, Response};
    use axum::routing::get;
    use axum::Router;
    use std::sync::atomic::AtomicUsize;

    use crate::audio_proxy::cache::new_in_flight_downloads;

    #[derive(Clone)]
    struct MockCdnState {
        payload: Arc<Vec<u8>>,
        valid_token: Arc<Mutex<String>>,
        fail_expired_count: Arc<AtomicUsize>,
    }

    async fn mock_cdn_handler(
        AxumState(st): AxumState<MockCdnState>,
        axum::extract::Path(token): axum::extract::Path<String>,
        headers: HeaderMap,
    ) -> Response {
        let current = st.valid_token.lock().unwrap().clone();
        if token != current {
            st.fail_expired_count.fetch_add(1, Ordering::SeqCst);
            return (StatusCode::FORBIDDEN, "expired").into_response();
        }

        let total = st.payload.len();
        if let Some(range_hdr) = headers.get(RANGE).and_then(|v| v.to_str().ok()) {
            if let Some(spec) = range_hdr.strip_prefix("bytes=") {
                let mut parts = spec.split('-');
                let start: usize = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
                let end: usize = parts
                    .next()
                    .and_then(|s| if s.is_empty() { None } else { s.parse().ok() })
                    .unwrap_or(total.saturating_sub(1))
                    .min(total.saturating_sub(1));
                if start <= end && start < total {
                    let slice = st.payload[start..=end].to_vec();
                    let cr = format!("bytes {start}-{end}/{total}");
                    return Response::builder()
                        .status(StatusCode::PARTIAL_CONTENT)
                        .header(CONTENT_LENGTH, slice.len())
                        .header(CONTENT_RANGE, HeaderValue::from_str(&cr).unwrap())
                        .body(Body::from(slice))
                        .unwrap();
                }
            }
        }

        Response::builder()
            .status(StatusCode::OK)
            .header(CONTENT_LENGTH, total)
            .body(Body::from(st.payload.as_ref().clone()))
            .unwrap()
    }

    struct MockUrlResolver {
        client: reqwest::Client,
        base_url: String,
        valid_token: Arc<Mutex<String>>,
        refresh_calls: Arc<AtomicUsize>,
    }

    impl UrlResolver for MockUrlResolver {
        fn http_client_for(&self, _source: &str) -> &reqwest::Client {
            &self.client
        }

        fn resolve_track_url<'a>(
            &'a self,
            spec: &'a TrackSpec,
        ) -> Pin<Box<dyn Future<Output = Result<SongUrlData, EngineError>> + Send + 'a>> {
            let token = self.valid_token.lock().unwrap().clone();
            let base = self.base_url.clone();
            let calls = self.refresh_calls.clone();
            let song_id = spec.track_id;
            let level = spec.audio_level.clone();
            Box::pin(async move {
                calls.fetch_add(1, Ordering::SeqCst);
                Ok(SongUrlData {
                    id: song_id,
                    url: Some(format!("{base}/audio/{token}")),
                    br: 320_000,
                    size: 0,
                    file_type: "flac".to_string(),
                    level,
                    is_trial: false,
                })
            })
        }
    }

    #[tokio::test]
    async fn test_progressive_source_403_refresh_and_cache_commit() {
        let payload: Vec<u8> = (0..(512 * 1024u32))
            .map(|i| ((i.wrapping_mul(31) ^ (i >> 3)) & 0xFF) as u8)
            .collect();
        let valid_token = Arc::new(Mutex::new("fresh_token_v2".to_string()));
        let fail_expired_count = Arc::new(AtomicUsize::new(0));
        let refresh_calls = Arc::new(AtomicUsize::new(0));

        let cdn_state = MockCdnState {
            payload: Arc::new(payload.clone()),
            valid_token: valid_token.clone(),
            fail_expired_count: fail_expired_count.clone(),
        };

        let app = Router::new()
            .route("/audio/{token}", get(mock_cdn_handler))
            .with_state(cdn_state);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let cache_dir = std::env::temp_dir().join(format!(
            "encore_test_prog_cache_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&cache_dir);
        let cache = Arc::new(AudioCache::new(cache_dir.clone(), 100));
        let in_flight = new_in_flight_downloads();

        let resolver: Arc<dyn UrlResolver> = Arc::new(MockUrlResolver {
            client: reqwest::Client::new(),
            base_url: format!("http://127.0.0.1:{port}"),
            valid_token: valid_token.clone(),
            refresh_calls: refresh_calls.clone(),
        });

        let cancel = Arc::new(AtomicBool::new(false));
        let rt_handle = tokio::runtime::Handle::current();

        // Pass an EXPIRED URL (`expired_v1`) to force HTTP 403 -> automatic refresh to `fresh_token_v2`.
        let mut src = ProgressiveCacheSource::start(
            TrackSpec {
                track_id: 999001,
                track_nonce: 1,
                is_local: false,
                audio_level: "lossless".to_string(),
                duration_ms: 0,
                source: "ncm".to_string(),
                source_id: None,
                media_mid: None,
            },
            "flac".to_string(),
            format!("http://127.0.0.1:{port}/audio/expired_v1"),
            cache.clone(),
            in_flight,
            resolver,
            rt_handle,
            cancel,
        )
        .await
        .expect("403 refresh must recover seamlessly");

        assert!(fail_expired_count.load(Ordering::SeqCst) >= 1, "expected initial 403 hit");
        assert!(refresh_calls.load(Ordering::SeqCst) >= 1, "expected song_url refresh call");
        assert!(src.is_seekable());
        assert_eq!(src.byte_len(), Some(payload.len() as u64));

        // Test seeking to tail (MP4 moov pattern) and reading back to start in blocking task.
        let expected = payload.clone();
        let read_back = tokio::task::spawn_blocking(move || {
            src.seek(SeekFrom::End(-64)).unwrap();
            let mut tail = vec![0u8; 64];
            src.read_exact(&mut tail).unwrap();
            assert_eq!(&tail[..], &expected[expected.len() - 64..]);

            src.seek(SeekFrom::Start(0)).unwrap();
            let mut full = Vec::with_capacity(expected.len());
            src.read_to_end(&mut full).unwrap();
            full
        })
        .await
        .unwrap();

        assert_eq!(read_back, payload, "streamed bytes must match source bit-for-bit");

        // Wait briefly for atomic rename into audio-cache.
        tokio::time::sleep(Duration::from_millis(80)).await;
        let cached = cache
            .lookup(999001, "lossless")
            .expect("completed stream must be atomically committed to audio-cache");
        assert_eq!(cached.size, payload.len() as u64);

        let _ = fs::remove_dir_all(&cache_dir);
    }

    #[tokio::test]
    async fn test_progressive_source_cancel_wakes_and_cleans_tmp() {
        // Throttled HTTP server that sends 4 KiB then stalls forever, simulating a mid-stream
        // track skip where the old ProgressiveCacheSource must abort in <100ms and delete `.tmp_`.
        async fn slow_handler() -> Response {
            let stream = futures_util::stream::unfold(0u8, |step| async move {
                if step == 0 {
                    Some((Ok::<_, io::Error>(axum::body::Bytes::from(vec![0x5Au8; 4096])), 1))
                } else {
                    tokio::time::sleep(Duration::from_secs(30)).await;
                    None
                }
            });
            Response::builder()
                .status(StatusCode::OK)
                .header(CONTENT_LENGTH, 10 * 1024 * 1024)
                .body(Body::from_stream(stream))
                .unwrap()
        }

        let app = Router::new().route("/slow", get(slow_handler));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let cache_dir = std::env::temp_dir().join(format!(
            "encore_test_prog_cancel_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&cache_dir);
        let cache = Arc::new(AudioCache::new(cache_dir.clone(), 100));
        let in_flight = new_in_flight_downloads();

        let resolver: Arc<dyn UrlResolver> = Arc::new(MockUrlResolver {
            client: reqwest::Client::new(),
            base_url: format!("http://127.0.0.1:{port}"),
            valid_token: Arc::new(Mutex::new("unused".to_string())),
            refresh_calls: Arc::new(AtomicUsize::new(0)),
        });

        let cancel = Arc::new(AtomicBool::new(false));
        let rt_handle = tokio::runtime::Handle::current();

        let mut src = ProgressiveCacheSource::start(
            TrackSpec {
                track_id: 888001,
                track_nonce: 1,
                is_local: false,
                audio_level: "hires".to_string(),
                duration_ms: 0,
                source: "ncm".to_string(),
                source_id: None,
                media_mid: None,
            },
            "flac".to_string(),
            format!("http://127.0.0.1:{port}/slow"),
            cache.clone(),
            in_flight,
            resolver,
            rt_handle,
            cancel.clone(),
        )
        .await
        .unwrap();

        let cancel_trigger = cancel.clone();
        let started = std::time::Instant::now();
        let read_handle = tokio::task::spawn_blocking(move || {
            // Read past initial 4 KiB so `read()` enters the Condvar wait.
            let mut first = vec![0u8; 4096];
            src.read_exact(&mut first).unwrap();
            let mut next = vec![0u8; 4096];
            let err = src.read(&mut next).expect_err("cancelled read must error");
            assert_eq!(err.kind(), io::ErrorKind::ConnectionAborted);
            drop(src);
        });

        tokio::time::sleep(Duration::from_millis(60)).await;
        cancel_trigger.store(true, Ordering::Release);
        read_handle.await.unwrap();
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "cancel wakeup took too long"
        );

        // Give background task a moment to close its write handle and remove the temp file.
        tokio::time::sleep(Duration::from_millis(120)).await;
        let leftover: Vec<_> = fs::read_dir(&cache_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name())
            .collect();
        assert!(
            leftover.is_empty(),
            "expected all temporary files cleaned up after cancel, found: {leftover:?}"
        );

        let _ = fs::remove_dir_all(&cache_dir);
    }
}
