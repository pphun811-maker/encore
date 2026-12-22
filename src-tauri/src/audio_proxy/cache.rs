use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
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
    /// 伴奏双轨缓存目录（默认位于可执行文件旁，与歌曲缓存完全分离）。
    karaoke_dir: PathBuf,
    max_bytes: AtomicU64,
    evict_lock: StdMutex<()>,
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
        if let Err(err) = fs::create_dir_all(&dir) {
            tracing::warn!(%err, path = %dir.display(), "failed to create audio cache dir");
        }
        if let Err(err) = fs::create_dir_all(&karaoke_dir) {
            tracing::warn!(
                %err,
                path = %karaoke_dir.display(),
                "failed to create karaoke cache dir"
            );
        }
        let cache = Self {
            dir,
            karaoke_dir,
            max_bytes: AtomicU64::new(max_mb.saturating_mul(1024 * 1024)),
            evict_lock: StdMutex::new(()),
        };
        cache.migrate_karaoke_stems_from(&cache.dir);
        cache
    }

    pub fn karaoke_dir(&self) -> PathBuf {
        self.karaoke_dir.clone()
    }

    /// 将旧缓存目录中遗留的伴奏双轨 WAV 迁移到当前伴奏缓存目录。
    pub fn migrate_karaoke_stems_from(&self, source_dir: &Path) {
        let karaoke_dir = self.karaoke_dir();
        if karaoke_dir.as_path() == source_dir {
            return;
        }
        let Ok(entries) = fs::read_dir(source_dir) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if name_str.starts_with(".tmp_")
                || !name_str.contains("_kara3_")
                || !name_str.ends_with(".wav")
            {
                continue;
            }
            let dst = karaoke_dir.join(&name);
            if dst.exists() {
                continue;
            }
            let src = entry.path();
            if fs::rename(&src, &dst).is_err() {
                let expected_len = fs::metadata(&src).map(|m| m.len()).ok();
                if fs::copy(&src, &dst).is_ok()
                    && fs::metadata(&dst).map(|m| m.len()).ok() == expected_len
                {
                    let _ = fs::remove_file(&src);
                } else {
                    let _ = fs::remove_file(&dst);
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
        self.lookup_for("ncm", song_id, level)
    }

    pub fn lookup_for(&self, source: &str, song_id: u64, level: &str) -> Option<CachedFile> {
        let exts = [
            ("flac", "audio/flac"),
            ("mp3", "audio/mpeg"),
            ("m4a", "audio/mp4"),
            ("aac", "audio/aac"),
            ("ogg", "audio/ogg"),
            ("wav", "audio/wav"),
        ];
        for (ext, mime) in exts {
            let path = self.file_path_for(source, song_id, level, ext);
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
        self.file_path_for("ncm", song_id, level, ext)
    }

    pub fn file_path_for(&self, source: &str, song_id: u64, level: &str, ext: &str) -> PathBuf {
        let clean_ext = sanitize_ext(ext);
        let clean_level = sanitize_level(level);
        if source == "qq" {
            self.dir
                .join(format!("qq_{song_id}_{clean_level}.{clean_ext}"))
        } else {
            self.dir
                .join(format!("{song_id}_{clean_level}.{clean_ext}"))
        }
    }

    pub fn temp_path(&self, song_id: u64, level: &str) -> PathBuf {
        let clean_level = sanitize_level(level);
        self.dir.join(format!(".tmp_{song_id}_{clean_level}"))
    }

    pub fn temp_path_with_nonce(&self, song_id: u64, level: &str, nonce: u64) -> PathBuf {
        self.temp_path_with_nonce_for("ncm", song_id, level, nonce)
    }

    pub fn temp_path_with_nonce_for(
        &self,
        source: &str,
        song_id: u64,
        level: &str,
        nonce: u64,
    ) -> PathBuf {
        let clean_level = sanitize_level(level);
        if source == "qq" {
            self.dir
                .join(format!(".tmp_qq_{song_id}_{clean_level}_{nonce}"))
        } else {
            self.dir
                .join(format!(".tmp_{song_id}_{clean_level}_{nonce}"))
        }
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
        let _evict_guard = self
            .evict_lock
            .lock()
            .unwrap_or_else(|e| e.into_inner());

        let karaoke_dir = self.karaoke_dir();
        let mut dirs = vec![self.dir.clone()];
        if karaoke_dir != self.dir {
            dirs.push(karaoke_dir);
        }

        // Group karaoke dual-stem pairs (`*_kara3_inst.wav` + `*_kara3_vocal.wav`) into a single
        // eviction unit so LRU eviction never splits a stem pair and leaves an orphan half.
        struct EvictGroup {
            paths: Vec<PathBuf>,
            bytes: u64,
            mtime: SystemTime,
            protected: bool,
        }

        let mut groups_map: HashMap<String, EvictGroup> = HashMap::new();
        let mut total: u64 = 0;

        for dir in &dirs {
            let Ok(entries) = fs::read_dir(dir) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                let name = entry.file_name();
                let name_str = name.to_string_lossy();
                if name_str.starts_with(".tmp_") {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        let len = meta.len();
                        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                        let is_protected = protect.iter().any(|p| *p == path.as_path());
                        total = total.saturating_add(len);

                        let group_key = if let Some(prefix) = name_str.strip_suffix("_kara3_inst.wav") {
                            format!("kara3:{}::{prefix}", dir.display())
                        } else if let Some(prefix) = name_str.strip_suffix("_kara3_vocal.wav") {
                            format!("kara3:{}::{prefix}", dir.display())
                        } else {
                            format!("file:{}", path.display())
                        };

                        groups_map
                            .entry(group_key)
                            .and_modify(|g| {
                                g.paths.push(path.clone());
                                g.bytes = g.bytes.saturating_add(len);
                                if mtime > g.mtime {
                                    g.mtime = mtime;
                                }
                                g.protected |= is_protected;
                            })
                            .or_insert_with(|| EvictGroup {
                                paths: vec![path],
                                bytes: len,
                                mtime,
                                protected: is_protected,
                            });
                    }
                }
            }
        }

        if total <= max_bytes {
            return;
        }

        let mut groups: Vec<EvictGroup> = groups_map.into_values().collect();
        // Oldest mtime first (LRU)
        groups.sort_by_key(|g| g.mtime);

        for group in groups {
            if total <= max_bytes {
                break;
            }
            if group.protected {
                continue;
            }
            for path in group.paths {
                let file_len = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                if fs::remove_file(&path).is_ok() {
                    total = total.saturating_sub(file_len);
                }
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_test_dir(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "encore-cache-{label}-{}-{stamp}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn separate_karaoke_cache_migrates_and_clears_independently() {
        let root = unique_test_dir("separate");
        let song_dir = root.join("audio-cache");
        let karaoke_dir = root.join("karaoke-cache");
        fs::create_dir_all(&song_dir).unwrap();

        let song_file = song_dir.join("42_lossless.flac");
        fs::write(&song_file, b"song").unwrap();
        let legacy_inst = song_dir.join("ncm_42_kara3_inst.wav");
        fs::write(&legacy_inst, b"inst-wav").unwrap();
        let tmp_file = song_dir.join(".tmp_ncm_42_kara3_vocal.wav");
        fs::write(&tmp_file, b"partial").unwrap();

        let cache = AudioCache::new_with_karaoke_dir(song_dir.clone(), karaoke_dir.clone(), 8);
        assert!(karaoke_dir.join("ncm_42_kara3_inst.wav").is_file());
        assert!(!legacy_inst.exists());
        assert!(tmp_file.is_file(), "temporary karaoke files must not be migrated");

        let stats = cache.stats();
        assert_eq!(stats.audio_file_count, 1);
        assert_eq!(stats.karaoke_file_count, 1);
        assert_eq!(stats.audio_used_bytes, 4);
        assert_eq!(stats.karaoke_used_bytes, b"inst-wav".len() as u64);
        assert_eq!(stats.cache_dir, song_dir.to_string_lossy());

        let legacy_dir = root.join("legacy-runtime").join("karaoke-cache");
        fs::create_dir_all(&legacy_dir).unwrap();
        fs::write(legacy_dir.join("ncm_43_kara3_vocal.wav"), b"vocal").unwrap();
        cache.migrate_karaoke_stems_from(&legacy_dir);
        assert!(karaoke_dir.join("ncm_43_kara3_vocal.wav").is_file());
        assert!(!legacy_dir.join("ncm_43_kara3_vocal.wav").exists());

        let cleared = cache.clear_all();
        assert_eq!(cleared.file_count, 0);
        assert_eq!(cleared.used_bytes, 0);
        assert!(!song_file.exists());
        assert!(!karaoke_dir.join("ncm_42_kara3_inst.wav").exists());

        let _ = fs::remove_dir_all(&root);
    }
}
