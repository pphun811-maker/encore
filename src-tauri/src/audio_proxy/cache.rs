use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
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
}

#[derive(Debug, Clone)]
pub struct CachedFile {
    pub path: PathBuf,
    pub content_type: &'static str,
    pub size: u64,
}

pub struct AudioCache {
    dir: PathBuf,
    max_bytes: AtomicU64,
}

impl AudioCache {
    pub fn new(dir: PathBuf, max_mb: u64) -> Self {
        let _ = fs::create_dir_all(&dir);
        Self {
            dir,
            max_bytes: AtomicU64::new(max_mb.saturating_mul(1024 * 1024)),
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
        self.dir.join(format!("{clean_key}_kara3_{clean_stem}.wav"))
    }

    pub fn karaoke_temp_path(&self, stem_key: &str, stem: &str) -> PathBuf {
        let clean_key = sanitize_stem_key(stem_key);
        let clean_stem = sanitize_stem_name(stem);
        self.dir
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
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };

        let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
        let mut total: u64 = 0;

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
        let mut used_bytes: u64 = 0;
        let mut file_count: usize = 0;

        if let Ok(entries) = fs::read_dir(&self.dir) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                if name.to_string_lossy().starts_with(".tmp_") {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        used_bytes = used_bytes.saturating_add(meta.len());
                        file_count += 1;
                    }
                }
            }
        }

        CacheStats {
            used_bytes,
            file_count,
            max_bytes: self.max_bytes(),
            cache_dir: self.dir.to_string_lossy().to_string(),
        }
    }

    pub fn clear_all(&self) -> CacheStats {
        if let Ok(entries) = fs::read_dir(&self.dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    let _ = fs::remove_file(path);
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
