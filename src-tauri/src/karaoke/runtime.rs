use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};

pub const ORT_DLL_NAME: &str = "onnxruntime.dll";
pub const DML_DLL_NAME: &str = "DirectML.dll";
pub const MODEL_FILE_NAME: &str = "Kim_Vocal_2.onnx";
pub const INST_HQ4_MODEL_FILE_NAME: &str = "UVR-MDX-NET-Inst_HQ_4.onnx";
const LEGACY_MODEL_FILE_NAME: &str = "UVR_MDXNET_KARA_2.onnx";

/// Exact expected metadata for pinned Microsoft NuGet runtime DLLs (verified Authenticode
/// Microsoft-signed binaries from `Microsoft.ML.OnnxRuntime.DirectML 1.22.1` and
/// `Microsoft.AI.DirectML 1.15.4`).
pub const ORT_DLL_EXPECTED_SIZE: u64 = 16_468_024;
pub const ORT_DLL_EXPECTED_SHA256: &str =
    "f722dd91a311b9fa4b7f2341d22c379a72fb7bc5b639df18b64821f23cdde14b";
pub const DML_DLL_EXPECTED_SIZE: u64 = 18_527_776;
pub const DML_DLL_EXPECTED_SHA256: &str =
    "9c9e6d822561c6c41b90e6994b3e8857cf1d66dbfb1e0c4c799c7c89b4e92da1";

/// Exact expected metadata for Kim_Vocal_2.onnx (verified against official UVR5 `model_data.json`
/// last-10MB MD5 `970b3f9492014d18fefeedfe4773cb42` & official TRvlvr release).
pub const MODEL_EXPECTED_SIZE: u64 = 66_759_214;
pub const MODEL_EXPECTED_SHA256: &str =
    "ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b";

/// Exact expected metadata for UVR-MDX-NET-Inst_HQ_4.onnx (verified against official UVR5
/// `model_data_new.json` last-10MB MD5 `0f2a6bc5b49d87d64728ee40e23bceb1` & official TRvlvr release).
pub const INST_HQ4_EXPECTED_SIZE: u64 = 59_074_342;
pub const INST_HQ4_EXPECTED_SHA256: &str =
    "3c4b5b9b05090fdf238f38ba5046813982d50e2a652e9cb3324ea79720c3c9c8";

/// Official Microsoft NuGet FlatContainer URLs (pinned to match ort api-22).
const ORT_DML_NUPKG_URL: &str = "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime.directml/1.22.1/microsoft.ml.onnxruntime.directml.1.22.1.nupkg";
const ORT_DML_ZIP_ENTRY: &str = "runtimes/win-x64/native/onnxruntime.dll";

const AI_DML_NUPKG_URL: &str =
    "https://api.nuget.org/v3-flatcontainer/microsoft.ai.directml/1.15.4/microsoft.ai.directml.1.15.4.nupkg";
const AI_DML_ZIP_ENTRY: &str = "bin/x64-win/DirectML.dll";

/// Multi-source model URLs with automatic fallback (CN-friendly mirrors first, then official GitHub & HF).
const MODEL_URLS: &[&str] = &[
    "https://hf-mirror.com/seanghay/uvr_models/resolve/main/Kim_Vocal_2.onnx",
    "https://hf-mirror.com/Politrees/UVR_resources/resolve/main/models/MDXNet/Kim_Vocal_2.onnx",
    "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx",
    "https://huggingface.co/seanghay/uvr_models/resolve/main/Kim_Vocal_2.onnx",
];

const INST_HQ4_MODEL_URLS: &[&str] = &[
    "https://hf-mirror.com/Politrees/UVR_resources/resolve/main/models/MDXNet/UVR-MDX-NET-Inst_HQ_4.onnx",
    "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/UVR-MDX-NET-Inst_HQ_4.onnx",
    "https://huggingface.co/Politrees/UVR_resources/resolve/main/models/MDXNet/UVR-MDX-NET-Inst_HQ_4.onnx",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KaraokeQuality {
    Standard,
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ModelKind {
    KimVocal2,
    InstHq4,
}

impl ModelKind {
    pub fn file_name(self) -> &'static str {
        match self {
            Self::KimVocal2 => MODEL_FILE_NAME,
            Self::InstHq4 => INST_HQ4_MODEL_FILE_NAME,
        }
    }

    pub fn expected_size(self) -> u64 {
        match self {
            Self::KimVocal2 => MODEL_EXPECTED_SIZE,
            Self::InstHq4 => INST_HQ4_EXPECTED_SIZE,
        }
    }

    pub fn expected_sha256(self) -> &'static str {
        match self {
            Self::KimVocal2 => MODEL_EXPECTED_SHA256,
            Self::InstHq4 => INST_HQ4_EXPECTED_SHA256,
        }
    }

    pub fn urls(self) -> &'static [&'static str] {
        match self {
            Self::KimVocal2 => MODEL_URLS,
            Self::InstHq4 => INST_HQ4_MODEL_URLS,
        }
    }

    pub fn download_label(self) -> &'static str {
        match self {
            Self::KimVocal2 => "下载人声分离模型",
            Self::InstHq4 => "下载乐器保护模型",
        }
    }
}

impl KaraokeQuality {
    pub fn from_str_lossy(s: &str) -> Self {
        if s.eq_ignore_ascii_case("high") {
            Self::High
        } else {
            Self::Standard
        }
    }

    pub fn separating_label(self) -> &'static str {
        match self {
            Self::Standard => "分离伴奏",
            Self::High => "高精度分离",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KaraokeRuntimeStatus {
    pub ready: bool,
    pub has_ort: bool,
    pub has_dml: bool,
    pub has_model: bool,
    pub has_high_model: bool,
    pub runtime_dir: String,
    pub provider: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DownloadProgress {
    pub stage: &'static str,
    pub progress: f32,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub message: String,
}

pub fn ort_dll_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(ORT_DLL_NAME)
}

pub fn dml_dll_path(runtime_dir: &Path) -> PathBuf {
    runtime_dir.join(DML_DLL_NAME)
}

pub fn model_path(runtime_dir: &Path, kind: ModelKind) -> PathBuf {
    runtime_dir.join(kind.file_name())
}

/// 默认伴奏双轨缓存目录：固定放在应用可执行文件（安装目录）旁的 `karaoke-cache`。
/// 与模型目录、歌曲缓存相互独立，避免默认落到 C 盘 AppData。
pub fn karaoke_cache_dir(install_dir: &Path) -> PathBuf {
    install_dir.join("karaoke-cache")
}

/// 解析当前应用所在安装目录；优先使用可执行文件父目录，失败时回退到当前工作目录。
pub fn current_install_dir() -> PathBuf {
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(Path::to_path_buf))
        .or_else(|| std::env::current_dir().ok())
        .unwrap_or_else(|| PathBuf::from("."))
}

/// 当前应用默认伴奏缓存目录。
pub fn current_karaoke_cache_dir() -> PathBuf {
    karaoke_cache_dir(&current_install_dir())
}

#[cfg(test)]
mod path_tests {
    use super::*;

    #[test]
    fn karaoke_cache_lives_next_to_install_executable() {
        let install_dir = Path::new(r"E:\Encore Portable");
        assert_eq!(
            karaoke_cache_dir(install_dir),
            PathBuf::from(r"E:\Encore Portable\karaoke-cache")
        );
    }
}

fn has_exact_file(path: &Path, expected_size: u64) -> bool {
    fs::metadata(path)
        .map(|m| m.is_file() && m.len() == expected_size)
        .unwrap_or(false)
}

/// Verifies exact file size and SHA-256 digest before persisting or dynamically loading a native DLL.
pub fn verify_file_sha256(
    path: &Path,
    expected_size: u64,
    expected_sha256: &str,
    label: &str,
) -> Result<(), String> {
    let meta = fs::metadata(path)
        .map_err(|e| format!("无法访问组件文件 {label}: {e}"))?;
    if !meta.is_file() || meta.len() != expected_size {
        return Err(format!(
            "组件 {label} 大小校验失败（实际 {} 字节，期望 {expected_size} 字节），请重新下载",
            meta.len()
        ));
    }
    let mut file = File::open(path)
        .map_err(|e| format!("无法打开组件文件 {label}: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("校验组件 {label} 读取失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let actual = hex::encode(hasher.finalize());
    if !actual.eq_ignore_ascii_case(expected_sha256) {
        return Err(format!(
            "组件 {label} SHA-256 校验失败，已拒绝加载（可能已损坏或被篡改）"
        ));
    }
    Ok(())
}

fn has_exact_model(runtime_dir: &Path, kind: ModelKind) -> bool {
    has_exact_file(&model_path(runtime_dir, kind), kind.expected_size())
}

pub fn inspect_runtime(
    runtime_dir: &Path,
    quality: KaraokeQuality,
    provider: Option<String>,
) -> KaraokeRuntimeStatus {
    let has_ort = has_exact_file(&ort_dll_path(runtime_dir), ORT_DLL_EXPECTED_SIZE);
    let has_dml = has_exact_file(&dml_dll_path(runtime_dir), DML_DLL_EXPECTED_SIZE);
    let has_std_model = has_exact_model(runtime_dir, ModelKind::KimVocal2);
    let has_inst_hq4 = has_exact_model(runtime_dir, ModelKind::InstHq4);
    let models_ready = match quality {
        KaraokeQuality::Standard => has_std_model,
        KaraokeQuality::High => has_std_model && has_inst_hq4,
    };

    KaraokeRuntimeStatus {
        ready: has_ort && has_dml && models_ready,
        has_ort,
        has_dml,
        has_model: has_std_model,
        has_high_model: has_std_model && has_inst_hq4,
        runtime_dir: runtime_dir.to_string_lossy().to_string(),
        provider,
    }
}

/// Ensures `onnxruntime.dll`, `DirectML.dll`, and the ONNX model(s) required for `quality`
/// are present inside `runtime_dir`, downloading only missing components with SHA-256 verification.
pub async fn ensure_runtime_ready<F>(
    runtime_dir: &Path,
    quality: KaraokeQuality,
    cancel: &AtomicBool,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(DownloadProgress),
{
    fs::create_dir_all(runtime_dir).map_err(|e| format!("创建伴奏组件目录失败: {e}"))?;

    let status = inspect_runtime(runtime_dir, quality, None);
    if status.ready {
        return Ok(());
    }

    let client = reqwest::Client::builder()
        .user_agent("Encore/0.1.0")
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("初始化下载客户端失败: {e}"))?;

    let need_kim = !status.has_model;
    let need_hq4 = quality == KaraokeQuality::High && !has_exact_model(runtime_dir, ModelKind::InstHq4);

    let weight_ort: f32 = if status.has_ort { 0.0 } else { 0.18 };
    let weight_dml: f32 = if status.has_dml { 0.0 } else { 0.14 };
    let weight_kim: f32 = if need_kim { 0.36 } else { 0.0 };
    let weight_hq4: f32 = if need_hq4 { 0.32 } else { 0.0 };
    let total_weight = (weight_ort + weight_dml + weight_kim + weight_hq4).max(0.01);
    let mut completed_weight = 0.0f32;

    if !status.has_ort {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        download_and_extract_nuget_dll(
            &client,
            ORT_DML_NUPKG_URL,
            ORT_DML_ZIP_ENTRY,
            &ort_dll_path(runtime_dir),
            runtime_dir,
            "ort",
            ORT_DLL_EXPECTED_SIZE,
            ORT_DLL_EXPECTED_SHA256,
            cancel,
            |frac, dl, total| {
                let overall = (completed_weight + weight_ort * frac) / total_weight;
                on_progress(DownloadProgress {
                    stage: "runtime",
                    progress: overall.clamp(0.0, 0.99),
                    downloaded_bytes: dl,
                    total_bytes: total,
                    message: format!("下载推理引擎 {}%", (overall * 100.0).round() as u32),
                });
            },
        )
        .await?;
        completed_weight += weight_ort;
    }

    if !status.has_dml {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        download_and_extract_nuget_dll(
            &client,
            AI_DML_NUPKG_URL,
            AI_DML_ZIP_ENTRY,
            &dml_dll_path(runtime_dir),
            runtime_dir,
            "dml",
            DML_DLL_EXPECTED_SIZE,
            DML_DLL_EXPECTED_SHA256,
            cancel,
            |frac, dl, total| {
                let overall = (completed_weight + weight_dml * frac) / total_weight;
                on_progress(DownloadProgress {
                    stage: "runtime",
                    progress: overall.clamp(0.0, 0.99),
                    downloaded_bytes: dl,
                    total_bytes: total,
                    message: format!("下载显卡加速库 {}%", (overall * 100.0).round() as u32),
                });
            },
        )
        .await?;
        completed_weight += weight_dml;
    }

    if need_kim {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        let dest = model_path(runtime_dir, ModelKind::KimVocal2);
        let label = ModelKind::KimVocal2.download_label();
        download_model_with_fallback(
            &client,
            &dest,
            runtime_dir,
            ModelKind::KimVocal2,
            cancel,
            |frac, dl, total| {
                let overall = (completed_weight + weight_kim * frac) / total_weight;
                on_progress(DownloadProgress {
                    stage: "model",
                    progress: overall.clamp(0.0, 0.99),
                    downloaded_bytes: dl,
                    total_bytes: total,
                    message: format!("{label} {}%", (overall * 100.0).round() as u32),
                });
            },
        )
        .await?;
        completed_weight += weight_kim;
    }

    if need_hq4 {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        let dest = model_path(runtime_dir, ModelKind::InstHq4);
        let label = ModelKind::InstHq4.download_label();
        download_model_with_fallback(
            &client,
            &dest,
            runtime_dir,
            ModelKind::InstHq4,
            cancel,
            |frac, dl, total| {
                let overall = (completed_weight + weight_hq4 * frac) / total_weight;
                on_progress(DownloadProgress {
                    stage: "model",
                    progress: overall.clamp(0.0, 0.99),
                    downloaded_bytes: dl,
                    total_bytes: total,
                    message: format!("{label} {}%", (overall * 100.0).round() as u32),
                });
            },
        )
        .await?;
    }

    on_progress(DownloadProgress {
        stage: "model",
        progress: 1.0,
        downloaded_bytes: MODEL_EXPECTED_SIZE,
        total_bytes: MODEL_EXPECTED_SIZE,
        message: "伴奏组件已就绪".to_string(),
    });
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn download_and_extract_nuget_dll<F>(
    client: &reqwest::Client,
    url: &str,
    zip_entry_suffix: &str,
    dest_dll: &Path,
    runtime_dir: &Path,
    tag: &str,
    expected_size: u64,
    expected_sha256: &str,
    cancel: &AtomicBool,
    mut on_chunk: F,
) -> Result<(), String>
where
    F: FnMut(f32, u64, u64),
{
    let nupkg_tmp = runtime_dir.join(format!(".tmp_{tag}.nupkg"));
    let dll_tmp = runtime_dir.join(format!(".tmp_{tag}.dll"));
    let _ = fs::remove_file(&nupkg_tmp);
    let _ = fs::remove_file(&dll_tmp);

    let download_res = stream_to_file(client, url, &nupkg_tmp, None, cancel, &mut on_chunk).await;
    if let Err(err) = download_res {
        let _ = fs::remove_file(&nupkg_tmp);
        return Err(err);
    }

    let nupkg_path = nupkg_tmp.clone();
    let dll_tmp_path = dll_tmp.clone();
    let suffix = zip_entry_suffix.to_ascii_lowercase();
    let label = dest_dll
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| tag.to_string());
    let expected_sha = expected_sha256.to_string();
    let extract_res = tokio::task::spawn_blocking(move || {
        extract_zip_entry(&nupkg_path, &suffix, &dll_tmp_path)?;
        verify_file_sha256(&dll_tmp_path, expected_size, &expected_sha, &label)
    })
    .await
    .map_err(|e| format!("解压组件线程异常: {e}"))?;

    let _ = fs::remove_file(&nupkg_tmp);
    if let Err(err) = extract_res {
        let _ = fs::remove_file(&dll_tmp);
        return Err(err);
    }

    if cancel.load(Ordering::SeqCst) {
        let _ = fs::remove_file(&dll_tmp);
        return Err("cancelled".to_string());
    }

    replace_file_atomically(&dll_tmp, dest_dll)
        .map_err(|e| format!("写入 {} 失败: {e}", dest_dll.display()))?;
    Ok(())
}

async fn download_model_with_fallback<F>(
    client: &reqwest::Client,
    dest: &Path,
    runtime_dir: &Path,
    kind: ModelKind,
    cancel: &AtomicBool,
    mut on_chunk: F,
) -> Result<(), String>
where
    F: FnMut(f32, u64, u64),
{
    let tmp = runtime_dir.join(format!(".tmp_{}", kind.file_name()));
    let mut last_err = String::from("未能连接到模型下载源");
    let expected_size = kind.expected_size();
    let expected_sha256 = kind.expected_sha256();

    for (idx, url) in kind.urls().iter().enumerate() {
        if cancel.load(Ordering::SeqCst) {
            let _ = fs::remove_file(&tmp);
            return Err("cancelled".to_string());
        }
        let _ = fs::remove_file(&tmp);
        tracing::info!(
            source = idx + 1,
            model = kind.file_name(),
            url,
            "downloading karaoke ONNX model"
        );

        match stream_to_file(
            client,
            url,
            &tmp,
            Some(expected_size),
            cancel,
            &mut on_chunk,
        )
        .await
        {
            Ok(actual_sha256) => {
                if actual_sha256.eq_ignore_ascii_case(expected_sha256) {
                    replace_file_atomically(&tmp, dest)
                        .map_err(|e| format!("保存分离模型失败: {e}"))?;
                    // Clean up legacy KARA_2 model file after upgrade
                    let legacy = runtime_dir.join(LEGACY_MODEL_FILE_NAME);
                    if legacy.is_file() {
                        let _ = fs::remove_file(legacy);
                    }
                    return Ok(());
                }
                tracing::warn!(
                    url,
                    expected = expected_sha256,
                    actual = actual_sha256,
                    "model SHA-256 mismatch, trying fallback mirror"
                );
                let _ = fs::remove_file(&tmp);
                last_err = "模型文件校验失败".to_string();
            }
            Err(err) if err == "cancelled" => {
                let _ = fs::remove_file(&tmp);
                return Err("cancelled".to_string());
            }
            Err(err) => {
                tracing::warn!(url, err, "model download source failed, trying next mirror");
                let _ = fs::remove_file(&tmp);
                last_err = err;
            }
        }
    }

    Err(format!("人声分离模型下载失败（已尝试全部镜像）: {last_err}"))
}

async fn stream_to_file<F>(
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    expected_size: Option<u64>,
    cancel: &AtomicBool,
    on_chunk: &mut F,
) -> Result<String, String>
where
    F: FnMut(f32, u64, u64),
{
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("网络请求失败: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("下载源返回 HTTP {}", resp.status().as_u16()));
    }

    let total = resp.content_length().or(expected_size).unwrap_or(0);
    let mut file = File::create(dest).map_err(|e| format!("创建临时文件失败: {e}"))?;
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    let mut stream = resp.bytes_stream();
    while let Some(item) = stream.next().await {
        if cancel.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        let chunk = item.map_err(|e| format!("下载中断: {e}"))?;
        file.write_all(&chunk)
            .map_err(|e| format!("写入文件失败: {e}"))?;
        hasher.update(&chunk);
        downloaded = downloaded.saturating_add(chunk.len() as u64);

        if last_emit.elapsed() >= Duration::from_millis(120) {
            last_emit = Instant::now();
            let frac = if total > 0 {
                (downloaded as f32 / total as f32).clamp(0.0, 1.0)
            } else {
                0.0
            };
            on_chunk(frac, downloaded, total);
        }
    }

    file.flush().map_err(|e| format!("刷新文件失败: {e}"))?;
    drop(file);

    if let Some(exp) = expected_size {
        if downloaded != exp {
            return Err(format!(
                "文件大小不完整（收到 {downloaded} 字节，期望 {exp} 字节）"
            ));
        }
    } else if downloaded == 0 {
        return Err("下载文件为空".to_string());
    }

    on_chunk(1.0, downloaded, total.max(downloaded));
    Ok(hex::encode(hasher.finalize()))
}

fn extract_zip_entry(zip_path: &Path, target_suffix: &str, dest_path: &Path) -> Result<(), String> {
    let file = File::open(zip_path).map_err(|e| format!("打开组件压缩包失败: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("解析 NuGet 压缩包失败: {e}"))?;

    for idx in 0..archive.len() {
        let mut entry = archive
            .by_index(idx)
            .map_err(|e| format!("读取压缩包条目失败: {e}"))?;
        let normalized = entry.name().replace('\\', "/").to_ascii_lowercase();
        if normalized == target_suffix || normalized.ends_with(&format!("/{target_suffix}")) {
            let mut out = File::create(dest_path).map_err(|e| format!("创建目标 DLL 失败: {e}"))?;
            let mut buf = [0u8; 64 * 1024];
            loop {
                let n = entry
                    .read(&mut buf)
                    .map_err(|e| format!("解压 DLL 失败: {e}"))?;
                if n == 0 {
                    break;
                }
                out.write_all(&buf[..n])
                    .map_err(|e| format!("写入 DLL 失败: {e}"))?;
            }
            out.flush().map_err(|e| format!("刷新 DLL 失败: {e}"))?;
            return Ok(());
        }
    }

    Err(format!("压缩包中未找到 {target_suffix}"))
}

fn replace_file_atomically(tmp: &Path, dest: &Path) -> std::io::Result<()> {
    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(tmp, dest)
}
