use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use tokio::sync::RwLock;

use crate::am::player::AmPlayerBridge;
use crate::am::AmClient;
use crate::audio_engine::AudioEngine;
use crate::audio_proxy::cache::{AudioCache, InFlightDownloads};
use crate::cover_enrich::CoverEnrichService;
use crate::karaoke::KaraokeManager;
use crate::local::LocalLibrary;
use crate::ncm::NcmClient;
use crate::qq::QqClient;
use crate::smtc::SmtcController;
use crate::storage::{AppSettings, Storage};

pub struct AppState {
    pub ncm: NcmClient,
    pub qq: QqClient,
    pub am: AmClient,
    pub am_player: Arc<AmPlayerBridge>,
    pub cache: Arc<AudioCache>,
    pub in_flight: InFlightDownloads,
    pub local_library: Arc<LocalLibrary>,
    pub karaoke: Arc<KaraokeManager>,
    pub cover_enrich: Arc<CoverEnrichService>,
    pub audio_engine: Arc<AudioEngine>,
    pub smtc: Arc<SmtcController>,
    pub proxy_port: u16,
    pub proxy_token: String,
    pub storage: Arc<Storage>,
    pub settings: RwLock<AppSettings>,
    /// Lock-free mirror of `settings.close_to_tray` for synchronous Win32 `CloseRequested` checks.
    pub close_to_tray: AtomicBool,
    pub bpm_cache: RwLock<HashMap<u64, u16>>,
    pub quitting: AtomicBool,
}
