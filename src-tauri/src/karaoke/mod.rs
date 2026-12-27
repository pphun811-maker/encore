pub mod mdx;
pub mod runtime;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use ort::environment::Environment;
use ort::ep;
use ort::session::Session;
use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex as AsyncMutex;

use crate::audio_proxy::cache::{sanitize_ext, AudioCache, InFlightDownloads};
use crate::karaoke::runtime::{
    dml_dll_path, ensure_runtime_ready, inspect_runtime, model_path, ort_dll_path,
    verify_file_sha256, KaraokeQuality, KaraokeRuntimeStatus, ModelKind, DML_DLL_EXPECTED_SHA256,
    DML_DLL_EXPECTED_SIZE, DML_DLL_NAME, ORT_DLL_EXPECTED_SHA256, ORT_DLL_EXPECTED_SIZE,
    ORT_DLL_NAME,
};
use crate::local::LocalLibrary;
use crate::ncm::NcmClient;
use crate::qq::QqClient;

const SESSION_IDLE_TTL: Duration = Duration::from_secs(60);
/// Even while karaoke mode remains toggled on, reclaim idle ONNX/DirectML sessions
/// after 10 minutes of no separation activity (e.g. long pause) to free GPU VRAM/RAM.
const WARM_SESSION_IDLE_TTL: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KaraokeStartResult {
    pub job_id: u64,
    pub stem_key: String,
    pub ready: bool,
    pub cached: bool,
    pub provider: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KaraokeProgressEvent {
    pub job_id: u64,
    pub stem_key: String,
    /// `"downloading" | "loading" | "separating" | "ready" | "cancelled" | "error"`
    pub phase: String,
    pub progress: f32,
    pub message: String,
    pub provider: Option<String>,
}

struct CachedSession {
    session: Session,
    provider: &'static str,
    last_used: Instant,
}

#[derive(Default)]
struct SessionPool {
    kim_vocal_2: Option<CachedSession>,
    inst_hq4: Option<CachedSession>,
}

impl SessionPool {
    fn take(&mut self, kind: ModelKind) -> Option<CachedSession> {
        match kind {
            ModelKind::KimVocal2 => self.kim_vocal_2.take(),
            ModelKind::InstHq4 => self.inst_hq4.take(),
        }
    }

    fn put(&mut self, kind: ModelKind, sess: CachedSession) {
        match kind {
            ModelKind::KimVocal2 => self.kim_vocal_2 = Some(sess),
            ModelKind::InstHq4 => self.inst_hq4 = Some(sess),
        }
    }

    fn touch_all(&mut self) {
        let now = Instant::now();
        if let Some(ref mut s) = self.kim_vocal_2 {
            s.last_used = now;
        }
        if let Some(ref mut s) = self.inst_hq4 {
            s.last_used = now;
        }
    }

    fn reap_expired(&mut self, ttl: Duration) -> bool {
        let mut reaped = false;
        if self
            .kim_vocal_2
            .as_ref()
            .is_some_and(|s| s.last_used.elapsed() >= ttl)
        {
            self.kim_vocal_2 = None;
            reaped = true;
        }
        if self
            .inst_hq4
            .as_ref()
            .is_some_and(|s| s.last_used.elapsed() >= ttl)
        {
            self.inst_hq4 = None;
            reaped = true;
        }
        reaped
    }
}

struct ActiveJob {
    job_id: u64,
    stem_key: String,
    cancel: Arc<AtomicBool>,
}

pub struct KaraokeManager {
    /// 模型与运行时 DLL 目录，可在设置中动态修改（默认 app_data_dir/karaoke-runtime）。
    runtime_dir: StdMutex<PathBuf>,
    cache: Arc<AudioCache>,
    in_flight: InFlightDownloads,
    local: Arc<LocalLibrary>,
    ncm: NcmClient,
    qq: QqClient,
    ort_env: OnceLock<Arc<Environment>>,
    session_pool: Arc<StdMutex<SessionPool>>,
    keep_session_warm: Arc<AtomicBool>,
    reaper_gen: Arc<AtomicU64>,
    last_provider: Arc<StdMutex<Option<&'static str>>>,
    download_lock: Arc<AsyncMutex<()>>,
    active_job: Arc<StdMutex<Option<ActiveJob>>>,
    next_job_id: AtomicU64,
}

impl KaraokeManager {
    pub fn new(
        runtime_dir: PathBuf,
        cache: Arc<AudioCache>,
        in_flight: InFlightDownloads,
        local: Arc<LocalLibrary>,
        ncm: NcmClient,
        qq: QqClient,
    ) -> Self {
        Self {
            runtime_dir: StdMutex::new(runtime_dir),
            cache,
            in_flight,
            local,
            ncm,
            qq,
            ort_env: OnceLock::new(),
            session_pool: Arc::new(StdMutex::new(SessionPool::default())),
            keep_session_warm: Arc::new(AtomicBool::new(false)),
            reaper_gen: Arc::new(AtomicU64::new(0)),
            last_provider: Arc::new(StdMutex::new(None)),
            download_lock: Arc::new(AsyncMutex::new(())),
            active_job: Arc::new(StdMutex::new(None)),
            next_job_id: AtomicU64::new(1),
        }
    }

    fn runtime_dir_snapshot(&self) -> PathBuf {
        self.runtime_dir
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// 切换模型目录：取消当前任务、清空已加载会话，下次分离/下载使用新目录。
    /// 伴奏缓存目录独立于模型目录，不随之迁移。
    pub fn set_runtime_dir(&self, dir: PathBuf) {
        *self
            .runtime_dir
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = dir;
        if let Ok(mut pool) = self.session_pool.lock() {
            *pool = SessionPool::default();
        }
        self.cancel_current();
    }

    pub fn stem_key(track_id: u64, source: &str, quality: KaraokeQuality) -> String {
        let base = match source {
            "local" => format!("local_{track_id}"),
            "qq" => format!("qq_{track_id}"),
            _ => format!("ncm_{track_id}"),
        };
        match quality {
            KaraokeQuality::Standard => base,
            KaraokeQuality::High => format!("{base}_hq"),
        }
    }

    pub fn runtime_status(&self, quality: KaraokeQuality) -> KaraokeRuntimeStatus {
        let provider = self
            .last_provider
            .lock()
            .ok()
            .and_then(|g| g.map(str::to_string));
        inspect_runtime(&self.runtime_dir_snapshot(), quality, provider)
    }

    pub fn cancel_current(&self) {
        self.cancel_job(None);
    }

    /// Cancels the active job if `expected_job_id` is `None` or matches the active job's id.
    /// Avoids cancelling an already-started pre-render job for the next track during track switch.
    pub fn cancel_job(&self, expected_job_id: Option<u64>) {
        if let Ok(mut guard) = self.active_job.lock() {
            let should_cancel = match (guard.as_ref(), expected_job_id) {
                (Some(_), None) => true,
                (Some(job), Some(id)) => job.job_id == id,
                (None, _) => false,
            };
            if should_cancel {
                if let Some(job) = guard.take() {
                    job.cancel.store(true, Ordering::SeqCst);
                }
            }
        }
    }

    pub fn release_session_now(self: &Arc<Self>) {
        // User turned karaoke mode off: stop keeping session warm and schedule idle release
        // so quick off/on toggles stay instant while long idle releases VRAM/RAM to 0.
        self.keep_session_warm.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = self.session_pool.try_lock() {
            guard.touch_all();
        }
        self.schedule_idle_reaper();
    }

    #[allow(clippy::too_many_arguments)]
    pub fn start_separation(
        self: &Arc<Self>,
        app: AppHandle,
        track_id: u64,
        is_local: bool,
        source: Option<String>,
        source_id: Option<String>,
        media_mid: Option<String>,
        level: String,
        quality: KaraokeQuality,
    ) -> KaraokeStartResult {
        let eff_source = if is_local || source.as_deref() == Some("local") {
            "local".to_string()
        } else if source.as_deref() == Some("qq") {
            "qq".to_string()
        } else {
            "ncm".to_string()
        };
        let stem_key = Self::stem_key(track_id, &eff_source, quality);

        // Keep ONNX session warm across songs while karaoke mode is active (Option A),
        // dropping the unused HQ model immediately if the user switched back to Standard.
        self.keep_session_warm.store(true, Ordering::SeqCst);
        if quality == KaraokeQuality::Standard {
            if let Ok(mut guard) = self.session_pool.try_lock() {
                guard.inst_hq4 = None;
            }
        }
        self.schedule_idle_reaper();

        // Fast path: both aligned WAV stems already cached in LRU audio-cache
        if self.cache.lookup_karaoke_stems(&stem_key).is_some() {
            let job_id = self.next_job_id.fetch_add(1, Ordering::SeqCst);
            let provider = self
                .last_provider
                .lock()
                .ok()
                .and_then(|g| g.map(str::to_string));
            return KaraokeStartResult {
                job_id,
                stem_key,
                ready: true,
                cached: true,
                provider,
            };
        }

        // Reuse an in-flight separation (e.g. next-track pre-render) for the exact same stem_key
        // instead of cancelling it at 80% and restarting from 0%.
        if let Ok(guard) = self.active_job.lock() {
            if let Some(ref existing) = *guard {
                if existing.stem_key == stem_key && !existing.cancel.load(Ordering::SeqCst) {
                    return KaraokeStartResult {
                        job_id: existing.job_id,
                        stem_key,
                        ready: false,
                        cached: false,
                        provider: None,
                    };
                }
            }
        }

        let job_id = self.next_job_id.fetch_add(1, Ordering::SeqCst);

        // Cancel any previous in-flight separation or download for a different track
        self.cancel_current();

        let cancel = Arc::new(AtomicBool::new(false));
        if let Ok(mut guard) = self.active_job.lock() {
            *guard = Some(ActiveJob {
                job_id,
                stem_key: stem_key.clone(),
                cancel: cancel.clone(),
            });
        }

        let mgr = Arc::clone(self);
        let stem_key_task = stem_key.clone();
        tauri::async_runtime::spawn(async move {
            mgr.run_job(
                app,
                job_id,
                track_id,
                eff_source,
                source_id,
                media_mid,
                level,
                quality,
                stem_key_task,
                cancel,
            )
            .await;
        });

        KaraokeStartResult {
            job_id,
            stem_key,
            ready: false,
            cached: false,
            provider: None,
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_job(
        self: Arc<Self>,
        app: AppHandle,
        job_id: u64,
        track_id: u64,
        source: String,
        source_id: Option<String>,
        media_mid: Option<String>,
        level: String,
        quality: KaraokeQuality,
        stem_key: String,
        cancel: Arc<AtomicBool>,
    ) {
        let emit = |phase: &str, progress: f32, message: String, provider: Option<String>| {
            let _ = app.emit(
                "karaoke:progress",
                KaraokeProgressEvent {
                    job_id,
                    stem_key: stem_key.clone(),
                    phase: phase.to_string(),
                    progress,
                    message,
                    provider,
                },
            );
        };

        // 1. Download runtime DLLs & selected ONNX model on demand if missing
        let runtime_dir = self.runtime_dir_snapshot();
        {
            let _dl_guard = self.download_lock.lock().await;
            if cancel.load(Ordering::SeqCst) {
                emit("cancelled", 0.0, String::new(), None);
                return;
            }
            if !inspect_runtime(&runtime_dir, quality, None).ready {
                emit("downloading", 0.0, "正在准备伴奏组件…".to_string(), None);
                let dl_res = ensure_runtime_ready(&runtime_dir, quality, &cancel, |p| {
                    emit("downloading", p.progress, p.message, None);
                })
                .await;
                if let Err(err) = dl_res {
                    if err == "cancelled" || cancel.load(Ordering::SeqCst) {
                        emit("cancelled", 0.0, String::new(), None);
                    } else {
                        emit("error", 0.0, err, None);
                    }
                    return;
                }
            }
        }

        if cancel.load(Ordering::SeqCst) {
            emit("cancelled", 0.0, String::new(), None);
            return;
        }

        // 2. Resolve full source audio on disk (local path or cached/downloaded online file)
        emit("loading", 0.05, "正在读取音频…".to_string(), None);
        let source_guard = match self
            .resolve_source_audio(
                track_id,
                &source,
                source_id.as_deref(),
                media_mid.as_deref(),
                &level,
                job_id,
                &cancel,
            )
            .await
        {
            Ok(src) => src,
            Err(err) if err == "cancelled" => {
                emit("cancelled", 0.0, String::new(), None);
                return;
            }
            Err(err) => {
                emit("error", 0.0, err, None);
                return;
            }
        };

        if cancel.load(Ordering::SeqCst) {
            emit("cancelled", 0.0, String::new(), None);
            return;
        }

        // 3. Run decode + ONNX MDX-Net separation + WAV write on blocking thread
        let mgr_blocking = Arc::clone(&self);
        let app_blocking = app.clone();
        let stem_key_blocking = stem_key.clone();
        let cancel_blocking = cancel.clone();
        let source_path = source_guard.path.clone();

        let result = tokio::task::spawn_blocking(move || {
            mgr_blocking.separate_and_cache_blocking(
                &app_blocking,
                job_id,
                &stem_key_blocking,
                &source_path,
                quality,
                &cancel_blocking,
            )
        })
        .await;

        drop(source_guard);

        // Clear active job handle if it is still ours
        if let Ok(mut guard) = self.active_job.lock() {
            if guard.as_ref().is_some_and(|j| j.job_id == job_id) {
                *guard = None;
            }
        }

        match result {
            Ok(Ok(provider)) => {
                emit(
                    "ready",
                    1.0,
                    "伴奏已就绪".to_string(),
                    Some(provider.to_string()),
                );
                self.schedule_idle_reaper();
            }
            Ok(Err(err)) if err == "cancelled" => {
                emit("cancelled", 0.0, String::new(), None);
                self.schedule_idle_reaper();
            }
            Ok(Err(err)) => {
                tracing::error!(job_id, %stem_key, %err, "karaoke separation failed");
                emit("error", 0.0, err, None);
                self.schedule_idle_reaper();
            }
            Err(join_err) => {
                emit("error", 0.0, format!("分离线程异常: {join_err}"), None);
            }
        }
    }

    fn separate_and_cache_blocking(
        &self,
        app: &AppHandle,
        job_id: u64,
        stem_key: &str,
        source_path: &Path,
        quality: KaraokeQuality,
        cancel: &AtomicBool,
    ) -> Result<&'static str, String> {
        let started = Instant::now();

        // Double check cache right before heavy work
        if self.cache.lookup_karaoke_stems(stem_key).is_some() {
            let provider = self
                .last_provider
                .lock()
                .ok()
                .and_then(|g| *g)
                .unwrap_or("DirectML");
            return Ok(provider);
        }

        let audio = mdx::decode_audio_to_stereo_44100(source_path, cancel)?;
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }

        let _ = app.emit(
            "karaoke:progress",
            KaraokeProgressEvent {
                job_id,
                stem_key: stem_key.to_string(),
                phase: "loading".to_string(),
                progress: 0.12,
                message: "加载推理引擎…".to_string(),
                provider: None,
            },
        );

        let mut cached_kim = self.take_or_load_session(ModelKind::KimVocal2)?;
        let provider = cached_kim.provider;
        if let Ok(mut p) = self.last_provider.lock() {
            *p = Some(provider);
        }

        let sep_label = quality.separating_label();
        let _ = app.emit(
            "karaoke:progress",
            KaraokeProgressEvent {
                job_id,
                stem_key: stem_key.to_string(),
                phase: "separating".to_string(),
                progress: 0.0,
                message: format!("{sep_label} ({provider}) 0%"),
                provider: Some(provider.to_string()),
            },
        );

        let mut last_emit = Instant::now();
        let mut emit_progress = |frac: f32| {
            if last_emit.elapsed() >= Duration::from_millis(100) || frac >= 0.999 {
                last_emit = Instant::now();
                let pct = (frac * 100.0).round() as u32;
                let _ = app.emit(
                    "karaoke:progress",
                    KaraokeProgressEvent {
                        job_id,
                        stem_key: stem_key.to_string(),
                        phase: "separating".to_string(),
                        progress: frac.clamp(0.0, 0.99),
                        message: format!("{sep_label} ({provider}) {pct}%"),
                        provider: Some(provider.to_string()),
                    },
                );
            }
        };

        let sep_res = match quality {
            KaraokeQuality::Standard => {
                // Fast single-model Kim_Vocal_2 (UVR5 DSP + 25% Hann overlap, ~5.5s on DirectML)
                let res = mdx::separate_stereo_44100_with_spec(
                    &mut cached_kim.session,
                    mdx::KIM_VOCAL_2_SPEC,
                    &audio,
                    false,
                    true,
                    cancel,
                    &mut emit_progress,
                );
                cached_kim.last_used = Instant::now();
                if let Ok(mut pool) = self.session_pool.lock() {
                    pool.put(ModelKind::KimVocal2, cached_kim);
                }
                res
            }
            KaraokeQuality::High => {
                // Dual-Model Conservative Min-Spec Ensemble (UVR5 synth-safe pro strategy):
                // Pass 1 (0..54%): Kim_Vocal_2 (Vocals-primary, 25.46 dB Inst_SIR)
                // Pass 2 (54..96%): UVR-MDX-NET-Inst_HQ_4 (Instrumental-primary, 15.51 dB Inst_SDR, full 22kHz)
                // Pass 3 (96..100%): Frequency-domain Min-Spec vocal fusion protecting synths/instruments
                let kim_res = mdx::separate_stereo_44100_with_spec(
                    &mut cached_kim.session,
                    mdx::KIM_VOCAL_2_SPEC,
                    &audio,
                    false,
                    false,
                    cancel,
                    |f| emit_progress(f * 0.54),
                );
                cached_kim.last_used = Instant::now();
                if let Ok(mut pool) = self.session_pool.lock() {
                    pool.put(ModelKind::KimVocal2, cached_kim);
                }
                match kim_res {
                    Err(e) => Err(e),
                    Ok((_inst_kim, vocal_kim)) => {
                        if cancel.load(Ordering::SeqCst) {
                            Err("cancelled".to_string())
                        } else {
                            match self.take_or_load_session(ModelKind::InstHq4) {
                                Err(e) => Err(e),
                                Ok(mut cached_hq4) => {
                                    let hq4_res = mdx::separate_stereo_44100_with_spec(
                                        &mut cached_hq4.session,
                                        mdx::INST_HQ_4_SPEC,
                                        &audio,
                                        false,
                                        false,
                                        cancel,
                                        |f| emit_progress(0.54 + f * 0.42),
                                    );
                                    cached_hq4.last_used = Instant::now();
                                    if let Ok(mut pool) = self.session_pool.lock() {
                                        pool.put(ModelKind::InstHq4, cached_hq4);
                                    }
                                    hq4_res.map(|(_inst_hq4, vocal_hq4)| {
                                        emit_progress(0.97);
                                        mdx::fuse_vocals_min_spec(&audio, &vocal_kim, &vocal_hq4)
                                    })
                                }
                            }
                        }
                    }
                }
            }
        };

        let (inst, vocal) = sep_res?;
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }

        let tmp_inst = self.cache.karaoke_temp_path(stem_key, "inst");
        let tmp_vocal = self.cache.karaoke_temp_path(stem_key, "vocal");
        let final_inst = self.cache.karaoke_stem_path(stem_key, "inst");
        let final_vocal = self.cache.karaoke_stem_path(stem_key, "vocal");

        let (inst_res, vocal_res) = std::thread::scope(|scope| {
            let h_inst = scope.spawn(|| mdx::write_stereo_wav_16(&tmp_inst, &inst));
            let h_vocal = scope.spawn(|| mdx::write_stereo_wav_16(&tmp_vocal, &vocal));
            (
                h_inst.join().unwrap_or_else(|_| Err("写入伴奏线程异常".to_string())),
                h_vocal.join().unwrap_or_else(|_| Err("写入人声线程异常".to_string())),
            )
        });
        if let Err(err) = inst_res.and(vocal_res) {
            let _ = fs::remove_file(&tmp_inst);
            let _ = fs::remove_file(&tmp_vocal);
            return Err(err);
        }
        if cancel.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&tmp_inst);
            let _ = fs::remove_file(&tmp_vocal);
            return Err("cancelled".to_string());
        }

        if final_inst.exists() {
            let _ = fs::remove_file(&final_inst);
        }
        if final_vocal.exists() {
            let _ = fs::remove_file(&final_vocal);
        }
        if let Err(err) = fs::rename(&tmp_inst, &final_inst) {
            let _ = fs::remove_file(&tmp_inst);
            let _ = fs::remove_file(&tmp_vocal);
            return Err(format!("保存伴奏缓存失败: {err}"));
        }
        if let Err(err) = fs::rename(&tmp_vocal, &final_vocal) {
            let _ = fs::remove_file(&final_inst);
            let _ = fs::remove_file(&tmp_vocal);
            return Err(format!("保存人声缓存失败: {err}"));
        }

        self.cache
            .evict_if_needed_protecting(&[final_inst.as_path(), final_vocal.as_path()]);

        tracing::info!(
            stem_key,
            provider,
            elapsed_ms = started.elapsed().as_millis(),
            samples = audio.len(),
            "karaoke dual-stem separation completed"
        );
        Ok(provider)
    }

    fn init_ort_env(&self) -> Result<Arc<Environment>, String> {
        if let Some(env) = self.ort_env.get() {
            return Ok(Arc::clone(env));
        }

        let runtime_dir = self.runtime_dir_snapshot();
        let dml = dml_dll_path(&runtime_dir);
        let ort_dll = ort_dll_path(&runtime_dir);
        if !ort_dll.is_file() {
            return Err("缺少 onnxruntime.dll，请重试下载".to_string());
        }
        verify_file_sha256(
            &ort_dll,
            ORT_DLL_EXPECTED_SIZE,
            ORT_DLL_EXPECTED_SHA256,
            ORT_DLL_NAME,
        )?;

        if dml.is_file() {
            verify_file_sha256(
                &dml,
                DML_DLL_EXPECTED_SIZE,
                DML_DLL_EXPECTED_SHA256,
                DML_DLL_NAME,
            )?;
            if let Err(err) = ort::util::preload_dylib(&dml) {
                tracing::warn!(%err, "failed to preload DirectML.dll; will continue");
            }
        }

        let env = ort::init_from(&ort_dll)
            .map_err(|e| format!("加载 onnxruntime.dll 失败: {e}"))?
            .with_name("EncoreKaraoke")
            .build()
            .map_err(|e| format!("初始化 ONNX Runtime 环境失败: {e}"))?;

        let arc = Arc::new(env);
        let _ = self.ort_env.set(Arc::clone(&arc));
        Ok(self.ort_env.get().cloned().unwrap_or(arc))
    }

    fn take_or_load_session(&self, kind: ModelKind) -> Result<CachedSession, String> {
        if let Ok(mut pool) = self.session_pool.lock() {
            if let Some(existing) = pool.take(kind) {
                return Ok(existing);
            }
        }

        let env = self.init_ort_env()?;
        let model = model_path(&self.runtime_dir_snapshot(), kind);
        if !model.is_file() {
            return Err(format!("缺少分离模型文件 {}", kind.file_name()));
        }

        // 1. Prefer Windows DirectML GPU acceleration (explicit error_on_failure to detect cleanly)
        let dml_attempt = Session::builder(&env).and_then(|b| {
            b.with_memory_pattern(false)?
                .with_parallel_execution(false)?
                .with_execution_providers([ep::DirectML::default().build().error_on_failure()])?
                .commit_from_file(&model)
        });

        match dml_attempt {
            Ok(session) => {
                tracing::info!(
                    model = kind.file_name(),
                    "karaoke ONNX session initialized with DirectML GPU EP"
                );
                return Ok(CachedSession {
                    session,
                    provider: "DirectML",
                    last_used: Instant::now(),
                });
            }
            Err(err) => {
                tracing::warn!(
                    %err,
                    model = kind.file_name(),
                    "DirectML initialization failed; falling back to CPU execution provider"
                );
            }
        }

        // 2. Automatic CPU fallback when no compatible DX12 GPU / driver is present
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 8))
            .unwrap_or(4);
        let session = Session::builder(&env)
            .map_err(|e| format!("创建 CPU 推理会话失败: {e}"))?
            .with_memory_pattern(false)
            .map_err(|e| format!("配置 CPU 内存策略失败: {e}"))?
            .with_intra_threads(threads)
            .map_err(|e| format!("设置 CPU 线程数失败: {e}"))?
            .commit_from_file(&model)
            .map_err(|e| format!("加载分离模型失败: {e}"))?;

        tracing::info!(
            threads,
            model = kind.file_name(),
            "karaoke ONNX session initialized with CPU EP"
        );
        Ok(CachedSession {
            session,
            provider: "CPU",
            last_used: Instant::now(),
        })
    }

    fn schedule_idle_reaper(self: &Arc<Self>) {
        let pool = Arc::clone(&self.session_pool);
        let warm = Arc::clone(&self.keep_session_warm);
        let gen_counter = Arc::clone(&self.reaper_gen);
        let my_gen = gen_counter.fetch_add(1, Ordering::SeqCst) + 1;
        let ttl = if warm.load(Ordering::SeqCst) {
            WARM_SESSION_IDLE_TTL
        } else {
            SESSION_IDLE_TTL
        };
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(ttl + Duration::from_secs(2)).await;
            if gen_counter.load(Ordering::SeqCst) != my_gen {
                return;
            }
            let effective_ttl = if warm.load(Ordering::SeqCst) {
                WARM_SESSION_IDLE_TTL
            } else {
                SESSION_IDLE_TTL
            };
            if let Ok(mut guard) = pool.try_lock() {
                if guard.reap_expired(effective_ttl) {
                    tracing::info!(
                        idle_secs = effective_ttl.as_secs(),
                        "karaoke ONNX session(s) auto-released after idle timeout"
                    );
                }
            }
        });
    }

    #[allow(clippy::too_many_arguments)]
    async fn resolve_source_audio(
        &self,
        track_id: u64,
        source: &str,
        source_id: Option<&str>,
        media_mid: Option<&str>,
        level: &str,
        job_id: u64,
        cancel: &AtomicBool,
    ) -> Result<SourceAudioGuard, String> {
        if source == "local" {
            let entry = self
                .local
                .resolve(track_id)
                .ok_or_else(|| "本地歌曲不存在，请重新扫描音乐文件夹".to_string())?;
            if !entry.audio_path.is_file() {
                return Err("本地音频文件不存在或已被移动".to_string());
            }
            return Ok(SourceAudioGuard {
                path: entry.audio_path,
                delete_on_drop: false,
            });
        }

        // Check existing audio-cache first (prefer requested level, then any cached quality)
        let candidate_levels = [level, "lossless", "exhigh", "higher", "standard", "hires"];
        for lvl in candidate_levels {
            if let Some(cached) = self.cache.lookup_for(source, track_id, lvl) {
                return Ok(SourceAudioGuard {
                    path: cached.path,
                    delete_on_drop: false,
                });
            }
        }

        // If audio_engine / audio_proxy is actively downloading this track into cache, wait briefly
        // via the shared `in_flight` registry instead of guessing a single `.tmp` filename.
        let in_flight_key = (
            track_id,
            if source == "qq" {
                format!("qq:{level}")
            } else {
                level.to_string()
            },
        );
        let max_wait = if level == "hires" {
            Duration::from_millis(1500)
        } else {
            Duration::from_secs(6)
        };
        let wait_started = Instant::now();
        while wait_started.elapsed() < max_wait {
            let downloading = self.in_flight.lock().await.contains(&in_flight_key);
            if !downloading {
                break;
            }
            if cancel.load(Ordering::SeqCst) {
                return Err("cancelled".to_string());
            }
            if let Some(cached) = self.cache.lookup_for(source, track_id, level) {
                return Ok(SourceAudioGuard {
                    path: cached.path,
                    delete_on_drop: false,
                });
            }
            tokio::time::sleep(Duration::from_millis(120)).await;
        }
        if let Some(cached) = self.cache.lookup_for(source, track_id, level) {
            return Ok(SourceAudioGuard {
                path: cached.path,
                delete_on_drop: false,
            });
        }

        // MDX-Net runs at 44.1 kHz; for uncached Hi-Res tracks prefer 44.1 kHz lossless FLAC
        // (zero encoder delay, zero resampling, 3-4x faster download than 96kHz Hi-Res)
        let fetch_level = if level == "hires" { "lossless" } else { level };
        let (url_info, http_client, referer) = if source == "qq" {
            let song_mid = source_id
                .filter(|s| !s.trim().is_empty())
                .ok_or_else(|| "缺少 QQ 音乐歌曲标识，无法分离伴奏".to_string())?;
            let info = match self.qq.song_url(track_id, song_mid, media_mid, fetch_level).await {
                Ok(info) if info.url.is_some() => info,
                _ if fetch_level != level => self
                    .qq
                    .song_url(track_id, song_mid, media_mid, level)
                    .await
                    .map_err(|e| format!("获取 QQ 音乐音源失败: {e}"))?,
                Err(e) => return Err(format!("获取 QQ 音乐音源失败: {e}")),
                Ok(info) => info,
            };
            (info, self.qq.http_client(), "https://y.qq.com/")
        } else {
            let info = match self.ncm.song_url(track_id, fetch_level).await {
                Ok(info) if info.url.is_some() => info,
                _ if fetch_level != level => self
                    .ncm
                    .song_url(track_id, level)
                    .await
                    .map_err(|e| format!("获取歌曲音源失败: {e}"))?,
                Err(e) => return Err(format!("获取歌曲音源失败: {e}")),
                Ok(info) => info,
            };
            (info, self.ncm.http_client(), "https://music.163.com")
        };
        let upstream_url = url_info
            .url
            .ok_or_else(|| "该歌曲暂无可用音源，无法分离伴奏".to_string())?;

        let ext = sanitize_ext(&url_info.file_type);
        let tmp_src = self
            .cache
            .dir()
            .join(format!(".tmp_kara_src_{job_id}_{source}_{track_id}.{ext}"));

        let resp = http_client
            .get(&upstream_url)
            .header("Referer", referer)
            .send()
            .await
            .map_err(|e| format!("拉取音源失败: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("拉取音源返回 HTTP {}", resp.status().as_u16()));
        }

        let mut file = tokio::fs::File::create(&tmp_src)
            .await
            .map_err(|e| format!("创建临时音频文件失败: {e}"))?;
        let mut stream = resp.bytes_stream();
        while let Some(item) = stream.next().await {
            if cancel.load(Ordering::SeqCst) {
                drop(file);
                let _ = tokio::fs::remove_file(&tmp_src).await;
                return Err("cancelled".to_string());
            }
            let chunk = item.map_err(|e| format!("下载音频流中断: {e}"))?;
            if let Err(err) = file.write_all(&chunk).await {
                drop(file);
                let _ = tokio::fs::remove_file(&tmp_src).await;
                return Err(format!("写入临时音频失败: {err}"));
            }
        }
        file.flush()
            .await
            .map_err(|e| format!("刷新临时音频失败: {e}"))?;
        drop(file);

        Ok(SourceAudioGuard {
            path: tmp_src,
            delete_on_drop: true,
        })
    }
}

struct SourceAudioGuard {
    path: PathBuf,
    delete_on_drop: bool,
}

impl Drop for SourceAudioGuard {
    fn drop(&mut self) {
        if self.delete_on_drop {
            let _ = fs::remove_file(&self.path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Live end-to-end smoke test: downloads NuGet DLLs + UVR_MDXNET_KARA_2.onnx into a temp dir,
    /// verifies SHA-256, initializes ort + DirectML EP, and runs a 2-second stereo separation.
    #[test]
    #[ignore = "downloads ~75MB runtime/model over network and runs live ONNX inference"]
    fn live_download_and_directml_smoke() {
        let base = std::env::temp_dir().join("encore-karaoke-smoke");
        let _ = fs::remove_dir_all(&base);
        let runtime_dir = base.join("runtime");
        let cache = Arc::new(AudioCache::new(base.join("cache"), 512));
        let local = Arc::new(LocalLibrary::new(
            base.join("local.json"),
            base.join("covers"),
        ));
        let ncm = NcmClient::new(Default::default());
        let qq = QqClient::new(Default::default());
        let mgr = KaraokeManager::new(
            runtime_dir.clone(),
            cache,
            crate::audio_proxy::cache::new_in_flight_downloads(),
            local,
            ncm,
            qq,
        );

        let rt = tokio::runtime::Runtime::new().unwrap();
        let cancel = AtomicBool::new(false);
        rt.block_on(async {
            ensure_runtime_ready(
                &runtime_dir,
                KaraokeQuality::Standard,
                &cancel,
                |p| {
                    eprintln!("[smoke-dl] {} {:.0}%", p.message, p.progress * 100.0);
                },
            )
            .await
            .expect("runtime download failed");
        });

        let status = mgr.runtime_status(KaraokeQuality::Standard);
        assert!(status.ready, "runtime should be ready after download");

        let mut cached = mgr
            .take_or_load_session(ModelKind::KimVocal2)
            .expect("failed to load ONNX session");
        eprintln!("[smoke-ort] loaded session with provider={}", cached.provider);

        let len = (mdx::TARGET_SAMPLE_RATE as usize) * 2;
        let mut audio = vec![[0.0f32; 2]; len];
        for (i, frame) in audio.iter_mut().enumerate() {
            let t = i as f64 / mdx::TARGET_SAMPLE_RATE as f64;
            let tau = 2.0 * std::f64::consts::PI * t;
            frame[0] = (0.3 * (440.0 * tau).sin() + 0.2 * (880.0 * tau).sin()) as f32;
            frame[1] = (0.3 * (440.0 * tau).sin() - 0.2 * (660.0 * tau).cos()) as f32;
        }

        let t0 = Instant::now();
        let (inst, vocal) = mdx::separate_stereo_44100(
            &mut cached.session,
            &audio,
            false,
            &cancel,
            |_| {},
        )
        .expect("separation failed");
        eprintln!(
            "[smoke-infer] provider={} elapsed_ms={} samples={}",
            cached.provider,
            t0.elapsed().as_millis(),
            inst.len()
        );

        assert_eq!(inst.len(), len);
        assert_eq!(vocal.len(), len);
        for i in 0..len {
            assert!(inst[i][0].is_finite() && inst[i][1].is_finite());
            assert!(vocal[i][0].is_finite() && vocal[i][1].is_finite());
            assert!((inst[i][0] + vocal[i][0] - audio[i][0]).abs() < 1e-5);
            assert!((inst[i][1] + vocal[i][1] - audio[i][1]).abs() < 1e-5);
        }

        drop(cached);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    #[ignore = "benchmarks real cached tracks with installed karaoke-runtime"]
    fn bench_real_karaoke_pipeline() {
        let app_data = PathBuf::from(std::env::var("APPDATA").unwrap()).join("com.encore.app");
        let runtime_dir = app_data.join("karaoke-runtime");
        let cache_dir = app_data.join("audio-cache");
        let cache = Arc::new(AudioCache::new(cache_dir.clone(), 5120));
        let local = Arc::new(LocalLibrary::new(
            app_data.join("local-library.json"),
            app_data.join("local-covers"),
        ));
        let ncm = NcmClient::new(Default::default());
        let qq = QqClient::new(Default::default());
        let mgr = KaraokeManager::new(
            runtime_dir,
            cache,
            crate::audio_proxy::cache::new_in_flight_downloads(),
            local,
            ncm,
            qq,
        );

        let t_sess = Instant::now();
        let mut cached_kim = mgr
            .take_or_load_session(ModelKind::KimVocal2)
            .expect("load Kim_Vocal_2");
        let kim_load_ms = t_sess.elapsed().as_millis();
        let t_hq4 = Instant::now();
        let mut cached_hq4 = mgr
            .take_or_load_session(ModelKind::InstHq4)
            .expect("load Inst_HQ_4");
        let hq4_load_ms = t_hq4.elapsed().as_millis();
        eprintln!(
            "[bench] session load: kim={}ms hq4={}ms provider={}",
            kim_load_ms, hq4_load_ms, cached_kim.provider
        );

        let cancel = AtomicBool::new(false);
        let rms = |buf: &[[f32; 2]]| -> f32 {
            let s: f64 = buf
                .iter()
                .map(|f| (f[0] as f64) * (f[0] as f64) + (f[1] as f64) * (f[1] as f64))
                .sum();
            (10.0 * (s / (buf.len() as f64 * 2.0)).max(1e-12).log10()) as f32
        };
        let peak = |buf: &[[f32; 2]]| -> f32 {
            buf.iter()
                .fold(0.0f32, |m, f| m.max(f[0].abs()).max(f[1].abs()))
        };

        for name in ["1394402692_hires.flac", "22050541_hires.flac"] {
            let p = cache_dir.join(name);
            if !p.exists() {
                continue;
            }
            let t0 = Instant::now();
            let audio = mdx::decode_audio_to_stereo_44100(&p, &cancel).expect("decode");
            let decode_ms = t0.elapsed().as_millis();

            // Standard mode: Kim_Vocal_2 + denoise
            let t1 = Instant::now();
            let (inst_std, voc_std) = mdx::separate_stereo_44100_with_spec(
                &mut cached_kim.session,
                mdx::KIM_VOCAL_2_SPEC,
                &audio,
                true,
                true,
                &cancel,
                |_| {},
            )
            .expect("std sep");
            let std_ms = t1.elapsed().as_millis();

            // High-precision Dual-Model Min-Spec Ensemble: Kim_Vocal_2 + Inst_HQ_4
            let t2 = Instant::now();
            let (_i1, v1) = mdx::separate_stereo_44100_with_spec(
                &mut cached_kim.session,
                mdx::KIM_VOCAL_2_SPEC,
                &audio,
                false,
                false,
                &cancel,
                |_| {},
            )
            .expect("kim pass");
            let p1_ms = t2.elapsed().as_millis();

            let t3 = Instant::now();
            let (_i2, v2) = mdx::separate_stereo_44100_with_spec(
                &mut cached_hq4.session,
                mdx::INST_HQ_4_SPEC,
                &audio,
                false,
                false,
                &cancel,
                |_| {},
            )
            .expect("hq4 pass");
            let p2_ms = t3.elapsed().as_millis();

            let t4 = Instant::now();
            let (inst_hi, voc_hi) = mdx::fuse_vocals_min_spec(&audio, &v1, &v2);
            let fuse_ms = t4.elapsed().as_millis();

            eprintln!(
                "[bench] {name} STANDARD: decode={}ms sep={}ms TOTAL={}ms | inst_rms={:.2}dB peak={:.4} | voc_rms={:.2}dB",
                decode_ms,
                std_ms,
                decode_ms + std_ms,
                rms(&inst_std),
                peak(&inst_std),
                rms(&voc_std),
            );
            eprintln!(
                "[bench] {name} HIGH(Dual Min-Spec): decode={}ms kim={}ms hq4={}ms fuse={}ms TOTAL={}ms | inst_rms={:.2}dB peak={:.4} | voc_rms={:.2}dB",
                decode_ms,
                p1_ms,
                p2_ms,
                fuse_ms,
                decode_ms + p1_ms + p2_ms + fuse_ms,
                rms(&inst_hi),
                peak(&inst_hi),
                rms(&voc_hi),
            );
        }
    }
}
