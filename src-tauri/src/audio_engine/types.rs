use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Specification identifying a track to load or preload into the native audio engine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackSpec {
    pub track_id: u64,
    pub track_nonce: u64,
    pub is_local: bool,
    pub audio_level: String,
    pub duration_ms: u64,
    #[serde(default)]
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_mid: Option<String>,
}

impl TrackSpec {
    pub fn effective_source(&self) -> &str {
        if self.is_local || self.source == "local" {
            "local"
        } else if self.source == "qq" {
            "qq"
        } else {
            "ncm"
        }
    }

    /// Returns the content identity without `track_nonce` (used to detect whether two specs
    /// point to the same underlying audio file / stream).
    pub fn source_key(&self) -> (u64, &str, &str) {
        (
            self.track_id,
            self.effective_source(),
            self.audio_level.as_str(),
        )
    }

    /// Returns the full queue-slot identity including `track_nonce` (distinguishes duplicate
    /// tracks stacked in the queue or `loop-one` self-transitions).
    pub fn slot_fingerprint(&self) -> (u64, u64, &str, &str) {
        (
            self.track_id,
            self.track_nonce,
            self.effective_source(),
            self.audio_level.as_str(),
        )
    }
}

/// Periodic or immediate playback clock snapshot emitted on `audio:clock`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockSnapshot {
    pub track_nonce: u64,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub is_playing: bool,
}

/// Reason why the active track ended or transitioned.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransitionReason {
    Gapless,
    Ended,
}

/// Hardware-clock-accurate transition event emitted on `audio:track-transition`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransitionEvent {
    pub from_track_nonce: u64,
    pub to_track_nonce: u64,
    pub reason: TransitionReason,
    pub duration_sec: f64,
}

/// Buffering / error / device-state notification emitted on `audio:state`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStateEvent {
    pub track_nonce: u64,
    pub buffering: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Decoded audio stream properties discovered during container/codec probing.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DecodedTrackInfo {
    pub sample_rate: u32,
    pub channels: usize,
    pub duration_sec: f64,
    pub total_valid_frames: Option<u64>,
}

/// Lock-free boundary marker passed from the decoder thread to the WASAPI render thread.
/// Triggered when `dac_played_frames >= device_frame_index`.
#[derive(Debug, Clone, Copy, Default)]
pub struct BoundaryMarker {
    pub device_frame_index: u64,
    pub from_track_nonce: u64,
    pub to_track_nonce: u64,
    pub to_duration_sec: f64,
    pub to_sample_rate: u32,
    pub is_end_of_stream: bool,
}

#[derive(Debug, Error)]
pub enum EngineError {
    #[error("无法打开音频源: {0}")]
    Io(String),

    #[error("不支持的音频格式: {0}")]
    UnsupportedFormat(String),

    #[error("音频容器或解码失败: {0}")]
    Decode(String),

    #[error("音频定位失败: {0}")]
    Seek(String),

    #[error("找不到可用音源: {0}")]
    SourceUnavailable(String),

    #[error("网络请求失败: {0}")]
    Network(String),

    #[error("音频输出设备错误: {0}")]
    AudioOutput(String),

    #[error("操作已取消")]
    Cancelled,
}

impl From<std::io::Error> for EngineError {
    fn from(err: std::io::Error) -> Self {
        Self::Io(err.to_string())
    }
}
