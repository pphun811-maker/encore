use std::collections::HashMap;
use std::sync::Arc;

use tokio::sync::RwLock;

use crate::audio_proxy::cache::AudioCache;
use crate::karaoke::KaraokeManager;
use crate::local::LocalLibrary;
use crate::ncm::NcmClient;
use crate::storage::{AppSettings, Storage};

pub struct AppState {
    pub ncm: NcmClient,
    pub cache: Arc<AudioCache>,
    pub local_library: Arc<LocalLibrary>,
    pub karaoke: Arc<KaraokeManager>,
    pub proxy_port: u16,
    pub storage: Arc<Storage>,
    pub settings: RwLock<AppSettings>,
    pub bpm_cache: RwLock<HashMap<u64, u16>>,
}
