use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::Serialize;

use crate::audio_proxy::is_allowed_cover_url;
use crate::cover_enrich::{cover_referer_for_url, host_matches_domain};
use crate::karaoke::runtime::current_install_dir;
use crate::local::LocalLibrary;
use crate::storage::{write_file_atomic, Storage};

const MAX_EXPORT_COVER_BYTES: usize = 24 * 1024 * 1024;
const EXPORTED_COVERS_DIR_NAME: &str = "exported-covers";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportCoverResult {
    pub path: String,
    pub file_name: String,
}

/// Default directory for exported album covers: `<install_dir>/exported-covers`
/// (same convention as `karaoke-cache`), falling back to `<app_data_dir>/exported-covers`
/// if the install directory is not writable.
pub fn resolve_exported_covers_dir(storage: &Storage) -> Result<PathBuf, String> {
    let primary = current_install_dir().join(EXPORTED_COVERS_DIR_NAME);
    if ensure_writable_dir(&primary) {
        return Ok(normalize_dialog_path(&primary));
    }

    let fallback = storage.exported_covers_dir();
    fs::create_dir_all(&fallback).map_err(|e| format!("无法创建封面导出目录: {e}"))?;
    Ok(normalize_dialog_path(&fallback))
}

fn ensure_writable_dir(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(format!(".encore-write-probe-{}", std::process::id()));
    match fs::File::create(&probe) {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

pub fn normalize_dialog_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
    }
    path.to_path_buf()
}

pub async fn export_album_cover(
    storage: &Storage,
    local_library: &LocalLibrary,
    cover_url: &str,
    album_name: &str,
    artist_name: Option<&str>,
    dialog_title: Option<&str>,
) -> Result<Option<ExportCoverResult>, String> {
    let (bytes, ext) = load_cover_bytes(storage, local_library, cover_url).await?;
    let default_dir = resolve_exported_covers_dir(storage)?;
    let default_name = build_default_filename(album_name, artist_name.unwrap_or(""), ext);
    let title = dialog_title
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("导出专辑封面")
        .to_string();
    let (filter_label, filter_exts) = filter_spec_for_ext(ext);

    let chosen = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title(title)
            .set_directory(&default_dir)
            .set_file_name(&default_name)
            .add_filter(filter_label, filter_exts)
            .save_file()
    })
    .await
    .map_err(|err| format!("打开保存对话框失败: {err}"))?;

    let Some(mut target_path) = chosen else {
        return Ok(None);
    };

    if target_path.extension().is_none() {
        target_path.set_extension(ext);
    }

    let write_path = target_path.clone();
    tokio::task::spawn_blocking(move || write_file_atomic(&write_path, &bytes))
        .await
        .map_err(|err| format!("保存封面失败: {err}"))??;

    let display_path = normalize_dialog_path(&target_path);
    let file_name = display_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| format!("album-cover.{ext}"));

    Ok(Some(ExportCoverResult {
        path: display_path.to_string_lossy().into_owned(),
        file_name,
    }))
}

pub fn open_exported_covers_dir(storage: &Storage) -> Result<String, String> {
    let dir = resolve_exported_covers_dir(storage)?;
    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("打开封面导出目录失败: {e}"))?;
        Ok(dir.to_string_lossy().into_owned())
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        Err("当前平台暂不支持".to_string())
    }
}

async fn load_cover_bytes(
    storage: &Storage,
    local_library: &LocalLibrary,
    raw_url: &str,
) -> Result<(Vec<u8>, &'static str), String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("该专辑没有可导出的封面".to_string());
    }

    if let Some(album_id) = parse_local_scheme_id(trimmed, "local://custom-cover/") {
        return read_custom_cover_file(&storage.custom_covers_dir(), album_id).await;
    }

    if let Some(track_id) = parse_local_scheme_id(trimmed, "local://local-cover/") {
        return read_local_track_cover_file(local_library, track_id).await;
    }

    let candidates = build_high_res_cover_urls(trimmed);
    if candidates.is_empty() {
        return Err("不支持的封面地址".to_string());
    }

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(25))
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
        .map_err(|e| format!("初始化封面下载客户端失败: {e}"))?;

    let mut last_err = "封面下载失败".to_string();
    for url in candidates {
        match download_cover_url(&client, &url).await {
            Ok(result) => return Ok(result),
            Err(err) => last_err = err,
        }
    }

    Err(last_err)
}

async fn read_custom_cover_file(
    custom_covers_dir: &Path,
    album_id: u64,
) -> Result<(Vec<u8>, &'static str), String> {
    for ext in ["jpg", "jpeg", "png", "webp"] {
        let path = custom_covers_dir.join(format!("{album_id}.{ext}"));
        let Ok(bytes) = tokio::fs::read(&path).await else {
            continue;
        };
        if bytes.is_empty() {
            continue;
        }
        if bytes.len() > MAX_EXPORT_COVER_BYTES {
            return Err("封面文件体积超过上限".to_string());
        }
        let detected = detect_image_ext(&bytes).unwrap_or(if ext == "jpeg" { "jpg" } else { ext });
        return Ok((bytes, detected));
    }
    Err("未找到自定义封面文件".to_string())
}

async fn read_local_track_cover_file(
    local_library: &LocalLibrary,
    track_id: u64,
) -> Result<(Vec<u8>, &'static str), String> {
    let Some(entry) = local_library.resolve(track_id) else {
        return Err("未找到对应的本地曲目".to_string());
    };
    let Some(cover_path) = entry.cover_path else {
        return Err("该本地专辑没有可导出的内嵌或文件夹封面".to_string());
    };
    let bytes = tokio::fs::read(&cover_path)
        .await
        .map_err(|e| format!("读取本地封面失败: {e}"))?;
    if bytes.is_empty() {
        return Err("本地封面文件为空".to_string());
    }
    if bytes.len() > MAX_EXPORT_COVER_BYTES {
        return Err("封面文件体积超过上限".to_string());
    }
    let ext = detect_image_ext(&bytes)
        .or_else(|| ext_from_path(&cover_path))
        .ok_or_else(|| "不支持的本地封面图片格式".to_string())?;
    Ok((bytes, ext))
}

async fn download_cover_url(
    client: &reqwest::Client,
    url: &reqwest::Url,
) -> Result<(Vec<u8>, &'static str), String> {
    let mut request = client.get(url.clone());
    if let Some(referer) = cover_referer_for_url(url.as_str()) {
        request = request.header("Referer", referer);
    }
    let mut resp = request
        .send()
        .await
        .map_err(|e| format!("下载封面失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("封面服务器返回状态 {}", resp.status().as_u16()));
    }
    if resp
        .content_length()
        .is_some_and(|len| len > MAX_EXPORT_COVER_BYTES as u64)
    {
        return Err("封面文件体积超过上限".to_string());
    }

    let mut bytes = Vec::with_capacity(
        resp.content_length()
            .map(|l| (l as usize).min(MAX_EXPORT_COVER_BYTES))
            .unwrap_or(128 * 1024),
    );
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("读取封面数据失败: {e}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_EXPORT_COVER_BYTES {
            return Err("封面文件体积超过上限".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }

    let ext = detect_image_ext(&bytes).ok_or_else(|| "下载的内容不是有效图片".to_string())?;
    Ok((bytes, ext))
}

fn parse_local_scheme_id(raw: &str, prefix: &str) -> Option<u64> {
    let rest = raw.trim().strip_prefix(prefix)?;
    let id_part = rest.split(|ch| ch == '?' || ch == '#' || ch == '/').next()?;
    id_part.parse::<u64>().ok().filter(|id| *id > 0)
}

/// Build an ordered list of candidate URLs preferring the highest resolution master cover,
/// always keeping the original allowed URL as final fallback.
fn build_high_res_cover_urls(raw: &str) -> Vec<reqwest::Url> {
    let normalized = normalize_http_scheme(raw.trim());
    let Some(base) = is_allowed_cover_url(&normalized) else {
        return Vec::new();
    };
    let host = base
        .host_str()
        .map(|h| h.to_ascii_lowercase())
        .unwrap_or_default();

    let mut out: Vec<reqwest::Url> = Vec::new();
    let mut push_unique = |candidate: reqwest::Url| {
        if !out.iter().any(|u| u.as_str() == candidate.as_str()) {
            out.push(candidate);
        }
    };

    if host_matches_domain(&host, "126.net") || host_matches_domain(&host, "163.com") {
        let mut stripped = base.clone();
        let kept_pairs: Vec<(String, String)> = stripped
            .query_pairs()
            .filter(|(k, _)| !k.eq_ignore_ascii_case("param"))
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        if kept_pairs.is_empty() {
            stripped.set_query(None);
        } else {
            stripped.query_pairs_mut().clear().extend_pairs(kept_pairs);
        }
        push_unique(stripped);
        push_unique(base);
        return out;
    }

    if host_matches_domain(&host, "mzstatic.com") {
        let raw_str = base.as_str();
        for size in [3000u32, 1400u32] {
            if let Some(upgraded) = upgrade_mzstatic_url(raw_str, size) {
                if let Some(parsed) = is_allowed_cover_url(&upgraded) {
                    push_unique(parsed);
                }
            }
        }
        push_unique(base);
        return out;
    }

    if host_matches_domain(&host, "gtimg.cn") {
        if let Some(upgraded) = upgrade_qq_cover_url(base.as_str(), 800) {
            if let Some(parsed) = is_allowed_cover_url(&upgraded) {
                push_unique(parsed);
            }
        }
        push_unique(base);
        return out;
    }

    if host_matches_domain(&host, "dzcdn.net") {
        if let Some(upgraded) = upgrade_deezer_cover_url(base.as_str(), 1000) {
            if let Some(parsed) = is_allowed_cover_url(&upgraded) {
                push_unique(parsed);
            }
        }
        push_unique(base);
        return out;
    }

    if host_matches_domain(&host, "kugou.com") {
        if let Some(upgraded) = upgrade_kugou_cover_url(base.as_str(), 400) {
            if let Some(parsed) = is_allowed_cover_url(&upgraded) {
                push_unique(parsed);
            }
        }
        push_unique(base);
        return out;
    }

    push_unique(base);
    out
}

fn normalize_http_scheme(raw: &str) -> String {
    if let Some(rest) = raw.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        raw.to_string()
    }
}

fn upgrade_mzstatic_url(url: &str, size: u32) -> Option<String> {
    if url.contains("{w}") || url.contains("{h}") {
        return Some(crate::am::format_artwork_url(url, size));
    }
    let slash = url.rfind('/')?;
    let (prefix, last) = url.split_at(slash + 1);
    let dot = last.rfind('.')?;
    let (stem, ext) = last.split_at(dot);
    let dims = stem.strip_suffix("bb")?;
    let (w, h) = dims.split_once('x')?;
    if !w.is_empty()
        && !h.is_empty()
        && w.chars().all(|c| c.is_ascii_digit())
        && h.chars().all(|c| c.is_ascii_digit())
    {
        return Some(format!("{prefix}{size}x{size}bb{ext}"));
    }
    None
}

fn upgrade_qq_cover_url(url: &str, size: u32) -> Option<String> {
    let idx = url.find("T002R")?;
    let after_r = idx + 5;
    let m_rel = url[after_r..].find("M000")?;
    let dims = &url[after_r..after_r + m_rel];
    let (w, h) = dims.split_once('x')?;
    if !w.is_empty()
        && !h.is_empty()
        && w.chars().all(|c| c.is_ascii_digit())
        && h.chars().all(|c| c.is_ascii_digit())
    {
        let mut out = String::with_capacity(url.len() + 4);
        out.push_str(&url[..after_r]);
        out.push_str(&format!("{size}x{size}"));
        out.push_str(&url[after_r + m_rel..]);
        return Some(out);
    }
    None
}

fn upgrade_deezer_cover_url(url: &str, size: u32) -> Option<String> {
    let slash = url.rfind('/')?;
    let (prefix, last) = url.split_at(slash + 1);
    let dash = last.find('-')?;
    let dims = &last[..dash];
    let (w, h) = dims.split_once('x')?;
    if !w.is_empty()
        && !h.is_empty()
        && w.chars().all(|c| c.is_ascii_digit())
        && h.chars().all(|c| c.is_ascii_digit())
    {
        return Some(format!("{prefix}{size}x{size}{}", &last[dash..]));
    }
    None
}

fn upgrade_kugou_cover_url(url: &str, size: u32) -> Option<String> {
    let marker = "/stdmusic/";
    let idx = url.find(marker)?;
    let start = idx + marker.len();
    let next_slash = url[start..].find('/')?;
    let seg = &url[start..start + next_slash];
    if seg == "{size}" || (!seg.is_empty() && seg.chars().all(|c| c.is_ascii_digit())) {
        let mut out = String::with_capacity(url.len() + 4);
        out.push_str(&url[..start]);
        out.push_str(&size.to_string());
        out.push_str(&url[start + next_slash..]);
        return Some(out);
    }
    None
}

pub fn detect_image_ext(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        Some("jpg")
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]) {
        Some("png")
    } else if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        Some("webp")
    } else if bytes.len() >= 6 && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        Some("gif")
    } else if bytes.len() >= 2 && bytes[0] == b'B' && bytes[1] == b'M' {
        Some("bmp")
    } else {
        None
    }
}

fn ext_from_path(path: &Path) -> Option<&'static str> {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("jpg" | "jpeg") => Some("jpg"),
        Some("png") => Some("png"),
        Some("webp") => Some("webp"),
        Some("gif") => Some("gif"),
        Some("bmp") => Some("bmp"),
        _ => None,
    }
}

fn filter_spec_for_ext(ext: &str) -> (&'static str, &'static [&'static str]) {
    match ext {
        "png" => ("PNG", &["png"]),
        "webp" => ("WebP", &["webp"]),
        "gif" => ("GIF", &["gif"]),
        "bmp" => ("BMP", &["bmp"]),
        _ => ("JPEG", &["jpg", "jpeg"]),
    }
}

pub fn build_default_filename(album_name: &str, artist_name: &str, ext: &str) -> String {
    let album = sanitize_filename_component(album_name);
    let artist = sanitize_filename_component(artist_name);
    let raw_stem = match (album.is_empty(), artist.is_empty()) {
        (false, false) => format!("{album} - {artist}"),
        (false, true) => album,
        (true, false) => artist,
        (true, true) => "album-cover".to_string(),
    };
    let mut stem = truncate_chars(&raw_stem, 120)
        .trim_end_matches([' ', '.'])
        .to_string();
    if stem.is_empty() {
        stem = "album-cover".to_string();
    }
    if is_windows_reserved_name(&stem) {
        stem.push_str("_cover");
    }
    format!("{stem}.{ext}")
}

fn sanitize_filename_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = false;
    for ch in input.chars() {
        let mapped = if ch.is_control()
            || matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        {
            ' '
        } else {
            ch
        };
        if mapped.is_whitespace() {
            if !prev_space && !out.is_empty() {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(mapped);
            prev_space = false;
        }
    }
    out.trim_matches([' ', '.']).to_string()
}

fn truncate_chars(input: &str, max_chars: usize) -> &str {
    match input.char_indices().nth(max_chars) {
        Some((idx, _)) => &input[..idx],
        None => input,
    }
}

fn is_windows_reserved_name(stem: &str) -> bool {
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_high_res_cover_candidates_for_all_platforms() {
        let ncm = build_high_res_cover_urls(
            "http://p1.music.126.net/abc/123.jpg?param=500y500",
        );
        assert_eq!(ncm[0].as_str(), "https://p1.music.126.net/abc/123.jpg");
        assert_eq!(
            ncm[1].as_str(),
            "https://p1.music.126.net/abc/123.jpg?param=500y500"
        );

        let am = build_high_res_cover_urls(
            "https://is1-ssl.mzstatic.com/image/thumb/Music125/600x600bb.jpg",
        );
        assert_eq!(
            am[0].as_str(),
            "https://is1-ssl.mzstatic.com/image/thumb/Music125/3000x3000bb.jpg"
        );
        assert_eq!(
            am[1].as_str(),
            "https://is1-ssl.mzstatic.com/image/thumb/Music125/1400x1400bb.jpg"
        );
        assert_eq!(
            am[2].as_str(),
            "https://is1-ssl.mzstatic.com/image/thumb/Music125/600x600bb.jpg"
        );

        let qq = build_high_res_cover_urls(
            "https://y.gtimg.cn/music/photo_new/T002R300x300M000001abc.jpg",
        );
        assert_eq!(
            qq[0].as_str(),
            "https://y.gtimg.cn/music/photo_new/T002R800x800M000001abc.jpg"
        );

        let dz = build_high_res_cover_urls(
            "https://e-cdns-images.dzcdn.net/images/cover/abc/500x500-000000-80-0-0.jpg",
        );
        assert_eq!(
            dz[0].as_str(),
            "https://e-cdns-images.dzcdn.net/images/cover/abc/1000x1000-000000-80-0-0.jpg"
        );

        assert!(build_high_res_cover_urls("https://evil.example.com/a.jpg").is_empty());
    }

    #[test]
    fn sanitizes_exported_cover_filenames_for_windows() {
        assert_eq!(
            build_default_filename("OK Computer: Remastered?", "Radiohead / Live", "jpg"),
            "OK Computer Remastered - Radiohead Live.jpg"
        );
        assert_eq!(build_default_filename("CON", "", "png"), "CON_cover.png");
        assert_eq!(build_default_filename("...", "   ", "webp"), "album-cover.webp");
        assert_eq!(
            build_default_filename("范特西", "周杰伦", "jpg"),
            "范特西 - 周杰伦.jpg"
        );
    }

    #[test]
    fn detects_common_image_magic_bytes() {
        assert_eq!(detect_image_ext(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("jpg"));
        assert_eq!(
            detect_image_ext(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
            Some("png")
        );
        assert_eq!(detect_image_ext(b"RIFF1234WEBP"), Some("webp"));
        assert_eq!(detect_image_ext(b"<svg></svg>"), None);
    }
}
