use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::SystemTime;

use serde::{Deserialize, Serialize};

/// Shared in-flight download registry keyed by `(song_id, level)` so `audio_proxy` and
/// `audio_engine` never collide when committing cached audio files on Windows.
pub type InFlightDownloads = Arc<tokio::sync::Mutex<HashSet<(u64, String)>>>;

pub fn new_in_flight_downloads() -> InFlightDownloads {
    Arc::new(tokio::sync::Mutex::new(HashSet::new()))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub used_bytes: u64,
    pub file_count: usize,
    pub max_bytes: u64,
    pub cache_dir: String,
    /// 歌曲（音频）缓存占用与文件数
    pub audio_used_bytes: u64,
    pub audio_file_count: usize,
    /// 伴奏（人声分离双轨）缓存占用与文件数
    pub karaoke_used_bytes: u64,
    pub karaoke_file_count: usize,
}

#[derive(Debug, Clone)]
pub struct CachedFile {
    pub path: PathBuf,
    pub content_type: &'static str,
    pub size: u64,
}

pub struct AudioCache {
    dir: PathBuf,
    /// 伴奏双轨缓存目录（位于伴奏模型目录内部，随模型目录切换而切换）。
    karaoke_dir: RwLock<PathBuf>,
    max_bytes: AtomicU64,
}

impl AudioCache {
    pub fn new(dir: PathBuf, max_mb: u64) -> Self {
        let karaoke_dir = dir.clone();
        Self::new_with_karaoke_dir(dir, karaoke_dir, max_mb)
    }

    pub fn new_with_karaoke_dir(
        dir: PathBuf,
        karaoke_dir: PathBuf,
        max_mb: u64,
    ) -> Self {
        let _ = fs::create_dir_all(&dir);
        let _ = fs::create_dir_all(&karaoke_dir);
        let cache = Self {
            dir,
            karaoke_dir: RwLock::new(karaoke_dir),
            max_bytes: AtomicU64::new(max_mb.saturating_mul(1024 * 1024)),
        };
        cache.migrate_legacy_karaoke_stems();
        cache
    }

    pub fn karaoke_dir(&self) -> PathBuf {
        self.karaoke_dir
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    /// 切换伴奏缓存目录（模型目录变更时调用），并迁移旧音频缓存目录里遗留的伴奏 WAV。
    pub fn set_karaoke_dir(&self, dir: PathBuf) {
        let _ = fs::create_dir_all(&dir);
        {
            let mut guard = self.karaoke_dir.write().unwrap_or_else(|e| e.into_inner());
            if *guard == dir {
                return;
            }
            *guard = dir;
        }
        self.migrate_legacy_karaoke_stems();
    }

    fn migrate_legacy_karaoke_stems(&self) {
        let karaoke_dir = self.karaoke_dir();
        if karaoke_dir == self.dir {
            return;
        }
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if !name_str.contains("_kara3_") || !name_str.ends_with(".wav") {
                continue;
            }
            let dst = karaoke_dir.join(&name);
            if dst.exists() {
                continue;
            }
            let src = entry.path();
            if fs::rename(&src, &dst).is_err() {
                if fs::copy(&src, &dst).is_ok() {
                    let _ = fs::remove_file(&src);
                }
            }
        }
    }

    pub fn set_max_mb(&self, max_mb: u64) {
        self.max_bytes
            .store(max_mb.saturating_mul(1024 * 1024), Ordering::Relaxed);
        self.evict_if_needed(None);
    }

    pub fn max_bytes(&self) -> u64 {
        self.max_bytes.load(Ordering::Relaxed)
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn lookup(&self, song_id: u64, level: &str) -> Option<CachedFile> {
        let exts = [
            ("flac", "audio/flac"),
            ("mp3", "audio/mpeg"),
            ("m4a", "audio/mp4"),
            ("aac", "audio/aac"),
            ("ogg", "audio/ogg"),
            ("wav", "audio/wav"),
        ];
        for (ext, mime) in exts {
            let path = self.file_path(song_id, level, ext);
            if let Ok(meta) = fs::metadata(&path) {
                if meta.is_file() && meta.len() > 0 {
                    // Refresh mtime so LRU retains recently played tracks
                    touch_file(&path);
                    return Some(CachedFile {
                        path,
                        content_type: mime,
                        size: meta.len(),
                    });
                }
            }
        }
        None
    }

    pub fn file_path(&self, song_id: u64, level: &str, ext: &str) -> PathBuf {
        let clean_ext = sanitize_ext(ext);
        let clean_level = sanitize_level(level);
        self.dir
            .join(format!("{song_id}_{clean_level}.{clean_ext}"))
    }

    pub fn temp_path(&self, song_id: u64, level: &str) -> PathBuf {
        let clean_level = sanitize_level(level);
        self.dir.join(format!(".tmp_{song_id}_{clean_level}"))
    }

    pub fn temp_path_with_nonce(&self, song_id: u64, level: &str, nonce: u64) -> PathBuf {
        let clean_level = sanitize_level(level);
        self.dir
            .join(format!(".tmp_{song_id}_{clean_level}_{nonce}"))
    }

    pub fn karaoke_stem_path(&self, stem_key: &str, stem: &str) -> PathBuf {
        let clean_key = sanitize_stem_key(stem_key);
        let clean_stem = sanitize_stem_name(stem);
        self.karaoke_dir()
            .join(format!("{clean_key}_kara3_{clean_stem}.wav"))
    }

    pub fn karaoke_temp_path(&self, stem_key: &str, stem: &str) -> PathBuf {
        let clean_key = sanitize_stem_key(stem_key);
        let clean_stem = sanitize_stem_name(stem);
        self.karaoke_dir()
            .join(format!(".tmp_{clean_key}_kara3_{clean_stem}.wav"))
    }

    pub fn lookup_karaoke_stem(&self, stem_key: &str, stem: &str) -> Option<CachedFile> {
        let path = self.karaoke_stem_path(stem_key, stem);
        let meta = fs::metadata(&path).ok()?;
        if meta.is_file() && meta.len() > 44 {
            touch_file(&path);
            Some(CachedFile {
                path,
                content_type: "audio/wav",
                size: meta.len(),
            })
        } else {
            None
        }
    }

    pub fn lookup_karaoke_stems(&self, stem_key: &str) -> Option<(CachedFile, CachedFile)> {
        let inst = self.lookup_karaoke_stem(stem_key, "inst")?;
        let vocal = self.lookup_karaoke_stem(stem_key, "vocal")?;
        Some((inst, vocal))
    }

    pub fn evict_if_needed(&self, protect: Option<&Path>) {
        match protect {
            Some(path) => self.evict_if_needed_protecting(&[path]),
            None => self.evict_if_needed_protecting(&[]),
        }
    }

    pub fn evict_if_needed_protecting(&self, protect: &[&Path]) {
        let max_bytes = self.max_bytes();
        if max_bytes == 0 {
            return;
        }

        let karaoke_dir = self.karaoke_dir();
        let mut dirs = vec![self.dir.clone()];
        if karaoke_dir != self.dir {
            dirs.push(karaoke_dir);
        }

        let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
        let mut total: u64 = 0;

        for dir in &dirs {
            let Ok(entries) = fs::read_dir(dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name();
                if name.to_string_lossy().starts_with(".tmp_") {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        let len = meta.len();
                        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                        total = total.saturating_add(len);
                        files.push((path, len, mtime));
                    }
                }
            }
        }

        if total <= max_bytes {
            return;
        }

        // Oldest mtime first (LRU)
        files.sort_by_key(|(_, _, mtime)| *mtime);

        for (path, len, _) in files {
            if total <= max_bytes {
                break;
            }
            if protect.iter().any(|p| *p == path.as_path()) {
                continue;
            }
            if fs::remove_file(&path).is_ok() {
                total = total.saturating_sub(len);
            }
        }
    }

    pub fn stats(&self) -> CacheStats {
        let karaoke_dir = self.karaoke_dir();

        let scan = |dir: &Path, skip_karaoke_names: bool| -> (u64, usize) {
            let mut bytes: u64 = 0;
            let mut count: usize = 0;
            if let Ok(entries) = fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let name = entry.file_name();
                    let name_str = name.to_string_lossy();
                    if name_str.starts_with(".tmp_") {
                        continue;
                    }
                    if skip_karaoke_names
                        && karaoke_dir != self.dir
                        && name_str.contains("_kara3_")
                    {
                        continue;
                    }
                    if let Ok(meta) = entry.metadata() {
                        if meta.is_file() {
                            bytes = bytes.saturating_add(meta.len());
                            count += 1;
                        }
                    }
                }
            }
            (bytes, count)
        };

        let counts = if karaoke_dir == self.dir {
            let (bytes, count) = scan(&self.dir, false);
            (bytes, count, 0, 0)
        } else {
            let (abyte, acount) = scan(&self.dir, true);
            let (kbyte, kcount) = scan(&karaoke_dir, false);
            (abyte, acount, kbyte, kcount)
        };
        let (audio_used_bytes, audio_file_count, karaoke_used_bytes, karaoke_file_count) = counts;

        let used_bytes = audio_used_bytes.saturating_add(karaoke_used_bytes);
        let file_count = audio_file_count + karaoke_file_count;

        CacheStats {
            used_bytes,
            file_count,
            max_bytes: self.max_bytes(),
            cache_dir: self.dir.to_string_lossy().to_string(),
            audio_used_bytes,
            audio_file_count,
            karaoke_used_bytes,
            karaoke_file_count,
        }
    }

    pub fn clear_all(&self) -> CacheStats {
        let karaoke_dir = self.karaoke_dir();
        let mut dirs = vec![self.dir.clone()];
        if karaoke_dir != self.dir {
            dirs.push(karaoke_dir);
        }
        for dir in dirs {
            if let Ok(entries) = fs::read_dir(&dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_file() {
                        let _ = fs::remove_file(path);
                    }
                }
            }
        }
        self.stats()
    }
}

pub fn mime_for_ext(ext: &str) -> &'static str {
    match ext.to_lowercase().as_str() {
        "flac" => "audio/flac",
        "m4a" | "mp4" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" => "audio/ogg",
        "opus" => "audio/ogg",
        "wav" => "audio/wav",
        _ => "audio/mpeg",
    }
}

pub fn sanitize_ext(ext: &str) -> &'static str {
    match ext.to_lowercase().as_str() {
        "flac" => "flac",
        "m4a" | "mp4" => "m4a",
        "aac" => "aac",
        "ogg" => "ogg",
        "wav" => "wav",
        _ => "mp3",
    }
}

fn sanitize_level(level: &str) -> &'static str {
    match level {
        "standard" => "standard",
        "higher" => "higher",
        "exhigh" => "exhigh",
        "hires" => "hires",
        _ => "lossless",
    }
}

fn sanitize_stem_key(stem_key: &str) -> String {
    let cleaned: String = stem_key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        "unknown".to_string()
    } else {
        cleaned
    }
}

fn sanitize_stem_name(stem: &str) -> &'static str {
    match stem {
        "vocal" => "vocal",
        _ => "inst",
    }
}

fn touch_file(path: &Path) {
    if let Ok(file) = fs::OpenOptions::new().write(true).open(path) {
        let _ = file.set_modified(SystemTime::now());
    }
}
