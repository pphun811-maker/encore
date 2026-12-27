use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use rand::Rng;
use serde::{Deserialize, Serialize};

use crate::ncm::models::{ArtistBrief, NcmSubAlbum, Track};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AmSessionData {
    pub media_user_token: String,
    pub storefront: String,
    pub dev_token: String,
    pub dev_token_fetched_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_accent_color")]
    pub accent_color: String,
    #[serde(default = "default_audio_level")]
    pub audio_level: String,
    #[serde(default = "default_max_cache_mb")]
    pub max_cache_mb: u64,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default = "default_true")]
    pub keyboard_mode: bool,
    #[serde(default = "default_true")]
    pub show_lyric_translation: bool,
    #[serde(default = "default_true")]
    pub show_lyric_romaji: bool,
    #[serde(default = "default_true")]
    pub dynamic_background: bool,
    #[serde(default = "default_dynamic_bg_style")]
    pub dynamic_bg_style: u8,
    #[serde(default = "default_dynamic_bg_speed")]
    pub dynamic_bg_speed: u8,
    #[serde(default = "default_true")]
    pub dynamic_bg_bpm_sync: bool,
    #[serde(default = "default_static_bg_style")]
    pub static_bg_style: String,
    #[serde(default)]
    pub static_bg_scroll: bool,
    #[serde(default)]
    pub static_bg_blur: bool,
    #[serde(default = "default_static_bg_brightness")]
    pub static_bg_brightness: f64,
    #[serde(default)]
    pub static_bg_hide_cover: bool,
    #[serde(default)]
    pub static_bg_compact_controls: bool,
    #[serde(default)]
    pub static_bg_corner_lyrics: bool,
    #[serde(default = "default_true")]
    pub per_track_immersive_style: bool,
    #[serde(default = "default_immersive_margin_mode")]
    pub immersive_margin_mode: String,
    #[serde(default = "default_immersive_dock_mode")]
    pub immersive_dock_mode: String,
    #[serde(default = "default_playlist_hero_style")]
    pub playlist_hero_style: String,
    #[serde(default = "default_artist_hero_style")]
    pub artist_hero_style: String,
    #[serde(default = "default_playlist_sort_mode")]
    pub playlist_sort_mode: String,
    #[serde(default = "default_karaoke_quality")]
    pub karaoke_quality: String,
    #[serde(default)]
    pub karaoke_pre_render_next: bool,
    /// 自定义伴奏模型/运行时目录；空字符串表示使用默认的 app_data_dir/karaoke-runtime。
    #[serde(default)]
    pub karaoke_model_dir: String,
    #[serde(default = "default_cover_enrich_mode")]
    pub cover_enrich_mode: String,
}

fn default_theme() -> String {
    "system".to_string()
}
fn default_accent_color() -> String {
    "red".to_string()
}
fn default_audio_level() -> String {
    "lossless".to_string()
}
fn default_max_cache_mb() -> u64 {
    2048
}
fn default_true() -> bool {
    true
}
fn default_dynamic_bg_style() -> u8 {
    1
}
fn default_dynamic_bg_speed() -> u8 {
    2
}
fn default_static_bg_style() -> String {
    "normal".to_string()
}
fn default_static_bg_brightness() -> f64 {
    1.0
}
fn default_immersive_margin_mode() -> String {
    "balanced".to_string()
}
fn default_immersive_dock_mode() -> String {
    "dynamic".to_string()
}
fn default_playlist_hero_style() -> String {
    "full".to_string()
}
fn default_artist_hero_style() -> String {
    "classic".to_string()
}
fn default_playlist_sort_mode() -> String {
    "netease".to_string()
}
fn default_karaoke_quality() -> String {
    "standard".to_string()
}
fn default_cover_enrich_mode() -> String {
    "smart".to_string()
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            accent_color: default_accent_color(),
            audio_level: default_audio_level(),
            max_cache_mb: default_max_cache_mb(),
            close_to_tray: true,
            keyboard_mode: true,
            show_lyric_translation: true,
            show_lyric_romaji: true,
            dynamic_background: true,
            dynamic_bg_style: default_dynamic_bg_style(),
            dynamic_bg_speed: default_dynamic_bg_speed(),
            dynamic_bg_bpm_sync: true,
            static_bg_style: default_static_bg_style(),
            static_bg_scroll: false,
            static_bg_blur: false,
            static_bg_brightness: default_static_bg_brightness(),
            static_bg_hide_cover: false,
            static_bg_compact_controls: false,
            static_bg_corner_lyrics: false,
            per_track_immersive_style: true,
            immersive_margin_mode: default_immersive_margin_mode(),
            immersive_dock_mode: default_immersive_dock_mode(),
            playlist_hero_style: default_playlist_hero_style(),
            artist_hero_style: default_artist_hero_style(),
            playlist_sort_mode: default_playlist_sort_mode(),
            karaoke_quality: default_karaoke_quality(),
            karaoke_pre_render_next: false,
            karaoke_model_dir: String::new(),
            cover_enrich_mode: default_cover_enrich_mode(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedPlaybackState {
    #[serde(default)]
    pub queue: Vec<Track>,
    #[serde(default)]
    pub ordered_queue: Vec<Track>,
    #[serde(default)]
    pub history: Vec<Track>,
    #[serde(default)]
    pub current_index: usize,
    #[serde(default)]
    pub current_time: f64,
    #[serde(default = "default_volume")]
    pub volume: f64,
    #[serde(default = "default_play_mode")]
    pub play_mode: String,
    #[serde(default)]
    pub fm_mode: bool,
    #[serde(default)]
    pub source_type: Option<String>,
    #[serde(default)]
    pub source_id: Option<u64>,
}

fn default_volume() -> f64 {
    0.85
}
fn default_play_mode() -> String {
    "order".to_string()
}

impl Default for PersistedPlaybackState {
    fn default() -> Self {
        Self {
            queue: Vec::new(),
            ordered_queue: Vec::new(),
            history: Vec::new(),
            current_index: 0,
            current_time: 0.0,
            volume: default_volume(),
            play_mode: default_play_mode(),
            fm_mode: false,
            source_type: None,
            source_id: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManualWallAlbum {
    pub id: u64,
    pub name: String,
    pub pic_url: String,
    pub artists: Vec<ArtistBrief>,
    pub size: u64,
    pub added_at: i64,
    #[serde(default)]
    pub publish_time: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mid: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumMetaCacheEntry {
    #[serde(default)]
    pub publish_time: Option<i64>,
    #[serde(default)]
    pub album_type: Option<String>,
    #[serde(default)]
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumColorCacheEntry {
    #[serde(default)]
    pub hue: Option<f32>,
    #[serde(default)]
    pub lightness: f32,
    #[serde(default)]
    pub saturation: f32,
}

fn default_wall_schema_version() -> u8 {
    1
}

fn default_wall_density() -> u8 {
    8
}

fn default_wall_sort_by() -> String {
    "added".to_string()
}

fn default_wall_sort_dir() -> String {
    "desc".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumWallState {
    #[serde(default = "default_wall_schema_version")]
    pub schema_version: u8,
    #[serde(default = "default_true")]
    pub show_local_albums: bool,
    #[serde(default)]
    pub picked_local_keys: Vec<String>,
    #[serde(default)]
    pub custom_titles: HashMap<String, String>,
    #[serde(default)]
    pub manual_albums: Vec<ManualWallAlbum>,
    #[serde(default)]
    pub ncm_synced_albums: Vec<NcmSubAlbum>,
    #[serde(default)]
    pub ncm_synced_user_id: Option<u64>,
    #[serde(default)]
    pub ncm_sync_count: Option<u64>,
    #[serde(default)]
    pub ncm_sync_paid_count: Option<u64>,
    #[serde(default)]
    pub ncm_sync_head_id: Option<u64>,
    #[serde(default)]
    pub ncm_sync_head_sub_time: Option<i64>,
    #[serde(default)]
    pub ncm_synced_at: i64,
    #[serde(default)]
    pub hidden_keys: Vec<String>,
    #[serde(default)]
    pub pinned_keys: Vec<String>,
    #[serde(default)]
    pub custom_order: Vec<String>,
    #[serde(default)]
    pub meta_cache: HashMap<String, AlbumMetaCacheEntry>,
    #[serde(default)]
    pub color_cache: HashMap<String, AlbumColorCacheEntry>,
    #[serde(default = "default_wall_density")]
    pub density: u8,
    #[serde(default)]
    pub cover_only: bool,
    #[serde(default = "default_wall_sort_by")]
    pub sort_by: String,
    #[serde(default = "default_wall_sort_dir")]
    pub sort_dir: String,
    #[serde(default = "default_true")]
    pub only_collected_albums: bool,
}

impl Default for AlbumWallState {
    fn default() -> Self {
        Self {
            schema_version: 7,
            show_local_albums: true,
            picked_local_keys: Vec::new(),
            custom_titles: HashMap::new(),
            manual_albums: Vec::new(),
            ncm_synced_albums: Vec::new(),
            ncm_synced_user_id: None,
            ncm_sync_count: None,
            ncm_sync_paid_count: None,
            ncm_sync_head_id: None,
            ncm_sync_head_sub_time: None,
            ncm_synced_at: 0,
            hidden_keys: Vec::new(),
            pinned_keys: Vec::new(),
            custom_order: Vec::new(),
            meta_cache: HashMap::new(),
            color_cache: HashMap::new(),
            density: default_wall_density(),
            cover_only: false,
            sort_by: default_wall_sort_by(),
            sort_dir: default_wall_sort_dir(),
            only_collected_albums: true,
        }
    }
}

const LEGACY_APP_DIR_NAME: &str = "com.musiclite.app";

pub struct Storage {
    base_dir: PathBuf,
}

fn migrate_legacy_data_dir(base_dir: &Path) {
    let has_existing_state = [
        "cookies.json",
        "settings.json",
        "playback.json",
        "local-library.json",
        "audio-cache",
    ]
    .iter()
    .any(|name| base_dir.join(name).exists());
    if has_existing_state {
        return;
    }

    let Some(parent) = base_dir.parent() else {
        return;
    };
    let legacy_dir = parent.join(LEGACY_APP_DIR_NAME);
    if legacy_dir == base_dir || !legacy_dir.is_dir() {
        return;
    }

    for file_name in [
        "cookies.json",
        "settings.json",
        "playback.json",
        "local-library.json",
    ] {
        let src = legacy_dir.join(file_name);
        let dst = base_dir.join(file_name);
        if src.is_file() && !dst.exists() {
            let _ = fs::copy(&src, &dst);
        }
    }

    let legacy_covers = legacy_dir.join("local-covers");
    let dst_covers = base_dir.join("local-covers");
    if legacy_covers.is_dir() && fs::create_dir_all(&dst_covers).is_ok() {
        if let Ok(entries) = fs::read_dir(&legacy_covers) {
            for entry in entries.flatten() {
                let src = entry.path();
                if src.is_file() {
                    let dst = dst_covers.join(entry.file_name());
                    if !dst.exists() {
                        let _ = fs::copy(&src, &dst);
                    }
                }
            }
        }
    }

    let legacy_cache = legacy_dir.join("audio-cache");
    let dst_cache = base_dir.join("audio-cache");
    if legacy_cache.is_dir() && !dst_cache.exists() {
        let _ = fs::rename(&legacy_cache, &dst_cache);
    }
}

impl Storage {
    pub fn new(base_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&base_dir);
        migrate_legacy_data_dir(&base_dir);
        Self { base_dir }
    }

    pub fn audio_cache_dir(&self) -> PathBuf {
        self.base_dir.join("audio-cache")
    }

    pub fn karaoke_runtime_dir(&self) -> PathBuf {
        self.base_dir.join("karaoke-runtime")
    }

    /// 解析实际使用的伴奏模型目录：自定义路径为空时回退默认目录。
    pub fn resolve_karaoke_runtime_dir(&self, custom: &str) -> PathBuf {
        let trimmed = custom.trim();
        if trimmed.is_empty() {
            self.karaoke_runtime_dir()
        } else {
            PathBuf::from(trimmed)
        }
    }

    pub fn local_library_path(&self) -> PathBuf {
        self.base_dir.join("local-library.json")
    }

    pub fn local_cover_dir(&self) -> PathBuf {
        self.base_dir.join("local-covers")
    }

    pub fn custom_covers_dir(&self) -> PathBuf {
        self.base_dir.join("custom-covers")
    }

    pub fn exported_covers_dir(&self) -> PathBuf {
        self.base_dir.join("exported-covers")
    }

    fn cookies_path(&self) -> PathBuf {
        self.base_dir.join("cookies.json")
    }

    fn qq_cookies_path(&self) -> PathBuf {
        self.base_dir.join("qq-cookies.json")
    }

    fn am_session_path(&self) -> PathBuf {
        self.base_dir.join("am-session.json")
    }

    fn settings_path(&self) -> PathBuf {
        self.base_dir.join("settings.json")
    }

    fn playback_path(&self) -> PathBuf {
        self.base_dir.join("playback.json")
    }

    fn bpm_cache_path(&self) -> PathBuf {
        self.base_dir.join("bpm-cache.json")
    }

    fn album_wall_path(&self) -> PathBuf {
        self.base_dir.join("album-wall.json")
    }

    fn device_id_path(&self) -> PathBuf {
        self.base_dir.join("device-id.txt")
    }

    /// Return a stable 52-char uppercase hex device ID persisted in `device-id.txt`,
    /// preferring any existing `deviceId` already present in cookies.
    pub fn load_or_create_device_id(&self, cookie_device_id: Option<&str>) -> String {
        if let Some(id) = cookie_device_id.map(str::trim).filter(|s| !s.is_empty()) {
            let path = self.device_id_path();
            if !path.exists() {
                let _ = fs::write(&path, id);
            }
            return id.to_string();
        }

        let path = self.device_id_path();
        if let Ok(existing) = fs::read_to_string(&path) {
            let trimmed = existing.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }

        const HEX: &[u8] = b"0123456789ABCDEF";
        let mut rng = rand::thread_rng();
        let generated: String = (0..52)
            .map(|_| HEX[rng.gen_range(0..HEX.len())] as char)
            .collect();
        let _ = fs::write(&path, &generated);
        generated
    }

    pub fn load_cookies(&self) -> HashMap<String, String> {
        fs::read_to_string(self.cookies_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_cookies(&self, cookies: &HashMap<String, String>) -> Result<(), String> {
        let json = serde_json::to_string_pretty(cookies).map_err(|e| e.to_string())?;
        atomic_write_string(&self.cookies_path(), &json)
    }

    pub fn load_qq_cookies(&self) -> HashMap<String, String> {
        fs::read_to_string(self.qq_cookies_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_qq_cookies(&self, cookies: &HashMap<String, String>) -> Result<(), String> {
        let json = serde_json::to_string_pretty(cookies).map_err(|e| e.to_string())?;
        atomic_write_string(&self.qq_cookies_path(), &json)
    }

    pub fn load_am_session(&self) -> AmSessionData {
        fs::read_to_string(self.am_session_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_am_session(&self, session: &AmSessionData) -> Result<(), String> {
        let json = serde_json::to_string_pretty(session).map_err(|e| e.to_string())?;
        atomic_write_string(&self.am_session_path(), &json)
    }

    pub fn clear_am_session(&self) -> Result<(), String> {
        let path = self.am_session_path();
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err.to_string()),
        }
    }

    pub fn load_settings(&self) -> AppSettings {
        let mut settings: AppSettings = fs::read_to_string(self.settings_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        let normalized_mode = match settings.cover_enrich_mode.trim() {
            "off" => "off",
            _ => "smart",
        };
        if settings.cover_enrich_mode != normalized_mode {
            settings.cover_enrich_mode = normalized_mode.to_string();
            let _ = self.save_settings(&settings);
        }
        settings
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        atomic_write_string(&self.settings_path(), &json)
    }

    pub fn load_playback(&self) -> PersistedPlaybackState {
        fs::read_to_string(self.playback_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_playback(&self, state: &PersistedPlaybackState) -> Result<(), String> {
        let json = serde_json::to_string(state).map_err(|e| e.to_string())?;
        atomic_write_string(&self.playback_path(), &json)
    }

    pub fn load_bpm_cache(&self) -> HashMap<u64, u16> {
        fs::read_to_string(self.bpm_cache_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_bpm_cache(&self, map: &HashMap<u64, u16>) -> Result<(), String> {
        let json = serde_json::to_string(map).map_err(|e| e.to_string())?;
        atomic_write_string(&self.bpm_cache_path(), &json)
    }

    pub fn load_album_wall(&self) -> AlbumWallState {
        fs::read_to_string(self.album_wall_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_album_wall(&self, state: &AlbumWallState) -> Result<(), String> {
        let json = serde_json::to_string(state).map_err(|e| e.to_string())?;
        atomic_write_string(&self.album_wall_path(), &json)
    }

    pub fn load_cover_overrides(&self) -> crate::cover_enrich::CoverOverridesFile {
        let mut data: crate::cover_enrich::CoverOverridesFile =
            fs::read_to_string(self.base_dir.join("cover-overrides.json"))
                .ok()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
        if data.schema_version < crate::cover_enrich::COVER_OVERRIDES_SCHEMA_VERSION {
            if data.schema_version < 3 {
                // Schema v3 removes the blind-overwrite `prefer-original` mode; purge
                // previously auto-generated overrides while keeping manual & pinned.
                data.entries.retain(|_, entry| entry.kind != "auto");
            }
            // Clear negative cache so albums probed before blur/blank detection re-check.
            data.negative_cache.clear();
            data.schema_version = crate::cover_enrich::COVER_OVERRIDES_SCHEMA_VERSION;
            let _ = self.save_cover_overrides(&data);
        }
        data
    }

    pub fn save_cover_overrides(
        &self,
        data: &crate::cover_enrich::CoverOverridesFile,
    ) -> Result<(), String> {
        let json = serde_json::to_vec_pretty(data).map_err(|e| e.to_string())?;
        write_file_atomic(&self.base_dir.join("cover-overrides.json"), &json)
    }
}

/// Atomically writes bytes to `path` via a sibling `.tmp` file + `sync_all` + rename,
/// preventing truncated/zero-byte JSON files on crash or forced shutdown.
pub fn write_file_atomic(path: &Path, content: &[u8]) -> Result<(), String> {
    use std::io::Write as _;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".to_string());
    let tmp = path.with_file_name(format!(".{file_name}.{pid}.{seq}.tmp"));

    let write_res = (|| -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(content)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }

    if let Err(rename_err) = fs::rename(&tmp, path) {
        // Windows `MoveFile` may fail if destination exists; replace cleanly.
        let _ = fs::remove_file(path);
        if let Err(err2) = fs::rename(&tmp, path) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("{rename_err}; retry: {err2}"));
        }
    }
    Ok(())
}

pub fn atomic_write_string(path: &Path, content: &str) -> Result<(), String> {
    write_file_atomic(path, content.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn migrates_legacy_musiclite_data_once() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("encore-migrate-test-{stamp}"));
        let legacy = root.join(LEGACY_APP_DIR_NAME);
        let current = root.join("com.encore.app");

        fs::create_dir_all(legacy.join("local-covers")).unwrap();
        fs::create_dir_all(legacy.join("audio-cache")).unwrap();
        fs::write(legacy.join("settings.json"), r#"{"maxCacheMb":5120}"#).unwrap();
        fs::write(legacy.join("local-covers").join("42.jpg"), b"img").unwrap();
        fs::write(legacy.join("audio-cache").join("sample.wav"), b"wav").unwrap();

        let storage = Storage::new(current.clone());
        assert_eq!(storage.load_settings().max_cache_mb, 5120);
        assert_eq!(
            fs::read(current.join("local-covers").join("42.jpg")).unwrap(),
            b"img"
        );
        assert_eq!(
            fs::read(current.join("audio-cache").join("sample.wav")).unwrap(),
            b"wav"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn loads_legacy_settings_with_dynamic_bg_defaults() {
        let parsed: AppSettings = serde_json::from_str(
            r#"{"theme":"dark","dynamicBackground":true}"#,
        )
        .unwrap();
        assert_eq!(parsed.theme, "dark");
        assert_eq!(parsed.accent_color, "red");
        assert!(parsed.dynamic_background);
        assert_eq!(parsed.dynamic_bg_style, 1);
        assert_eq!(parsed.dynamic_bg_speed, 2);
        assert!(parsed.dynamic_bg_bpm_sync);
        assert_eq!(parsed.immersive_margin_mode, "balanced");
        assert_eq!(parsed.immersive_dock_mode, "dynamic");
        assert_eq!(parsed.playlist_hero_style, "full");
        assert_eq!(parsed.artist_hero_style, "classic");
        assert_eq!(parsed.playlist_sort_mode, "netease");
        assert!(!parsed.karaoke_pre_render_next);
        assert_eq!(parsed.cover_enrich_mode, "smart");
        assert_eq!(AppSettings::default().cover_enrich_mode, "smart");
    }

    #[test]
    fn album_wall_defaults_to_collected_only() {
        let parsed: AlbumWallState = serde_json::from_str(
            r#"{"schemaVersion":7,"onlyCollectedAlbums":false}"#,
        )
        .unwrap();
        assert_eq!(parsed.schema_version, 7);
        assert!(!parsed.only_collected_albums);
        let serialized = serde_json::to_value(&parsed).unwrap();
        assert!(serialized.get("readPlaylistTracks").is_none());

        let defaults = AlbumWallState::default();
        assert_eq!(defaults.schema_version, 7);
        assert!(defaults.only_collected_albums);
    }

    #[test]
    fn persists_stable_device_id_across_loads() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("encore-device-id-test-{stamp}"));
        let storage = Storage::new(dir.clone());

        let first = storage.load_or_create_device_id(None);
        assert_eq!(first.len(), 52);
        let second = storage.load_or_create_device_id(None);
        assert_eq!(first, second);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn loads_legacy_playback_state_without_source_fields() {
        let parsed: PersistedPlaybackState = serde_json::from_str(
            r#"{"queue":[],"currentIndex":0,"currentTime":12.5,"volume":0.8,"playMode":"shuffle","fmMode":false}"#,
        )
        .unwrap();
        assert_eq!(parsed.source_type, None);
        assert_eq!(parsed.source_id, None);
        assert_eq!(parsed.play_mode, "shuffle");
    }

    #[test]
    fn round_trips_per_track_origin_and_keeps_distinct_origins_for_same_track_id() {
        let raw = r#"{
            "queue": [
                {
                    "id": 1001,
                    "name": "Same Song",
                    "artists": [],
                    "album": { "id": 10, "name": "Alb", "picUrl": "" },
                    "durationMs": 200000,
                    "fee": 0,
                    "origin": { "kind": "playlist", "id": 888, "source": "ncm" }
                },
                {
                    "id": 1001,
                    "name": "Same Song",
                    "artists": [],
                    "album": { "id": 10, "name": "Alb", "picUrl": "" },
                    "durationMs": 200000,
                    "fee": 0,
                    "origin": { "kind": "search", "keyword": "Same Song", "searchSource": "qq", "searchTab": "songs" }
                },
                {
                    "id": 1002,
                    "name": "Legacy Song",
                    "artists": [],
                    "album": { "id": 11, "name": "Legacy", "picUrl": "" },
                    "durationMs": 180000,
                    "fee": 0
                }
            ],
            "currentIndex": 0,
            "currentTime": 0.0,
            "volume": 0.85,
            "playMode": "order",
            "fmMode": false
        }"#;
        let parsed: PersistedPlaybackState = serde_json::from_str(raw).unwrap();
        assert_eq!(parsed.queue.len(), 3);
        assert_eq!(
            parsed.queue[0].origin,
            Some(serde_json::json!({ "kind": "playlist", "id": 888, "source": "ncm" }))
        );
        assert_eq!(
            parsed.queue[1].origin,
            Some(serde_json::json!({ "kind": "search", "keyword": "Same Song", "searchSource": "qq", "searchTab": "songs" }))
        );
        assert_eq!(parsed.queue[2].origin, None);

        let reserialized = serde_json::to_string(&parsed).unwrap();
        let reparsed: PersistedPlaybackState = serde_json::from_str(&reserialized).unwrap();
        assert_eq!(reparsed.queue[0].origin, parsed.queue[0].origin);
        assert_eq!(reparsed.queue[1].origin, parsed.queue[1].origin);
        assert_eq!(reparsed.queue[2].origin, None);
    }

    #[test]
    fn migrates_legacy_cover_overrides_purging_auto_while_preserving_manual_and_pinned() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("encore-cover-schema-test-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        let legacy = serde_json::json!({
            "schemaVersion": 2,
            "entries": {
                "42": {
                    "albumId": 42,
                    "coverUrl": "https://is1-ssl.mzstatic.com/a/600x600bb.jpg",
                    "source": "itunes",
                    "kind": "auto",
                    "confidence": 90,
                    "updatedAt": 123
                },
                "43": {
                    "albumId": 43,
                    "coverUrl": "https://is1-ssl.mzstatic.com/m/600x600bb.jpg",
                    "source": "itunes",
                    "kind": "manual",
                    "confidence": 100,
                    "updatedAt": 124
                },
                "44": {
                    "albumId": 44,
                    "coverUrl": "",
                    "source": "original",
                    "kind": "pinned-original",
                    "confidence": 100,
                    "updatedAt": 125
                }
            },
            "negativeCache": {
                "281067": {
                    "checkedAt": 123,
                    "mode": "prefer-original"
                }
            }
        });
        fs::write(
            dir.join("cover-overrides.json"),
            serde_json::to_string_pretty(&legacy).unwrap(),
        )
        .unwrap();

        let storage = Storage::new(dir.clone());
        let loaded = storage.load_cover_overrides();
        assert_eq!(loaded.schema_version, crate::cover_enrich::COVER_OVERRIDES_SCHEMA_VERSION);
        assert!(loaded.negative_cache.is_empty());
        assert!(!loaded.entries.contains_key(&42));
        assert_eq!(
            loaded.entries[&43].cover_url,
            "https://is1-ssl.mzstatic.com/m/600x600bb.jpg"
        );
        assert_eq!(loaded.entries[&44].kind, "pinned-original");

        let persisted = storage.load_cover_overrides();
        assert_eq!(persisted.schema_version, crate::cover_enrich::COVER_OVERRIDES_SCHEMA_VERSION);
        assert!(persisted.negative_cache.is_empty());
        assert_eq!(persisted.entries.len(), 2);

        // Legacy prefer-original setting also migrates cleanly to smart
        fs::write(
            dir.join("settings.json"),
            r#"{"theme":"dark","coverEnrichMode":"prefer-original"}"#,
        )
        .unwrap();
        let migrated_settings = storage.load_settings();
        assert_eq!(migrated_settings.cover_enrich_mode, "smart");
        let persisted_raw = fs::read_to_string(dir.join("settings.json")).unwrap();
        assert!(persisted_raw.contains(r#""coverEnrichMode": "smart""#));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn persists_and_clears_am_session_atomically() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("encore-am-session-test-{stamp}"));
        let storage = Storage::new(dir.clone());

        let initial = storage.load_am_session();
        assert!(initial.media_user_token.is_empty());
        assert!(initial.dev_token.is_empty());

        let session = AmSessionData {
            media_user_token: "test+token/123==".to_string(),
            storefront: "us".to_string(),
            dev_token: "jwt.token.here".to_string(),
            dev_token_fetched_at: 1_700_000_000,
        };
        storage.save_am_session(&session).unwrap();
        let reloaded = storage.load_am_session();
        assert_eq!(reloaded.media_user_token, "test+token/123==");
        assert_eq!(reloaded.storefront, "us");
        assert_eq!(reloaded.dev_token, "jwt.token.here");
        assert_eq!(reloaded.dev_token_fetched_at, 1_700_000_000);

        storage.clear_am_session().unwrap();
        let after_clear = storage.load_am_session();
        assert!(after_clear.media_user_token.is_empty());
        assert!(after_clear.dev_token.is_empty());
        // Clearing when already missing is a no-op.
        storage.clear_am_session().unwrap();

        let _ = fs::remove_dir_all(&dir);
    }
}
