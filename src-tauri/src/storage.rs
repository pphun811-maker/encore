use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::ncm::models::Track;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_audio_level")]
    pub audio_level: String,
    #[serde(default = "default_max_cache_mb")]
    pub max_cache_mb: u64,
    #[serde(default = "default_true")]
    pub close_to_tray: bool,
    #[serde(default = "default_true")]
    pub show_lyric_translation: bool,
    #[serde(default = "default_true")]
    pub dynamic_background: bool,
}

fn default_theme() -> String {
    "system".to_string()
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

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            audio_level: default_audio_level(),
            max_cache_mb: default_max_cache_mb(),
            close_to_tray: true,
            show_lyric_translation: true,
            dynamic_background: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedPlaybackState {
    #[serde(default)]
    pub queue: Vec<Track>,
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
            current_index: 0,
            current_time: 0.0,
            volume: default_volume(),
            play_mode: default_play_mode(),
            fm_mode: false,
        }
    }
}

pub struct Storage {
    base_dir: PathBuf,
}

impl Storage {
    pub fn new(base_dir: PathBuf) -> Self {
        let _ = fs::create_dir_all(&base_dir);
        Self { base_dir }
    }

    pub fn audio_cache_dir(&self) -> PathBuf {
        self.base_dir.join("audio-cache")
    }

    pub fn local_library_path(&self) -> PathBuf {
        self.base_dir.join("local-library.json")
    }

    pub fn local_cover_dir(&self) -> PathBuf {
        self.base_dir.join("local-covers")
    }

    fn cookies_path(&self) -> PathBuf {
        self.base_dir.join("cookies.json")
    }

    fn settings_path(&self) -> PathBuf {
        self.base_dir.join("settings.json")
    }

    fn playback_path(&self) -> PathBuf {
        self.base_dir.join("playback.json")
    }

    pub fn load_cookies(&self) -> HashMap<String, String> {
        fs::read_to_string(self.cookies_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_cookies(&self, cookies: &HashMap<String, String>) -> Result<(), String> {
        let json = serde_json::to_string_pretty(cookies).map_err(|e| e.to_string())?;
        fs::write(self.cookies_path(), json).map_err(|e| e.to_string())
    }

    pub fn load_settings(&self) -> AppSettings {
        fs::read_to_string(self.settings_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        fs::write(self.settings_path(), json).map_err(|e| e.to_string())
    }

    pub fn load_playback(&self) -> PersistedPlaybackState {
        fs::read_to_string(self.playback_path())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save_playback(&self, state: &PersistedPlaybackState) -> Result<(), String> {
        let json = serde_json::to_string(state).map_err(|e| e.to_string())?;
        fs::write(self.playback_path(), json).map_err(|e| e.to_string())
    }
}
