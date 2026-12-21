use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use windows::core::{implement, w, GUID, PCWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, PROPERTYKEY, WAIT_OBJECT_0, WAIT_TIMEOUT};
use windows::Win32::Media::Audio::{
    eConsole, eRender, EDataFlow, ERole, IAudioClient, IAudioRenderClient, IMMDevice,
    IMMDeviceEnumerator, IMMNotificationClient, IMMNotificationClient_Impl, MMDeviceEnumerator,
    AUDCLNT_E_DEVICE_INVALIDATED, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
    DEVICE_STATE, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
    COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    AvRevertMmThreadCharacteristics, AvSetMmThreadCharacteristicsW, CreateEventW, SetEvent,
    WaitForMultipleObjects, WaitForSingleObject, INFINITE,
};

use crate::audio_engine::spsc::{AudioRingBuffer, BoundaryRing};
use crate::audio_engine::types::{BoundaryMarker, EngineError};

const WAVE_FORMAT_PCM_TAG: u16 = 1;
const WAVE_FORMAT_IEEE_FLOAT_TAG: u16 = 3;
const WAVE_FORMAT_EXTENSIBLE_TAG: u16 = 0xFFFE;

/// `00000003-0000-0010-8000-00aa00389b71`
const KSDATAFORMAT_SUBTYPE_IEEE_FLOAT: GUID =
    GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
/// `00000001-0000-0010-8000-00aa00389b71`
const KSDATAFORMAT_SUBTYPE_PCM: GUID = GUID::from_u128(0x00000001_0000_0010_8000_00aa00389b71);

/// Release WASAPI device handles after 5 seconds of continuous pause so USB DACs can sleep.
const PAUSE_DEVICE_RELEASE_DELAY: Duration = Duration::from_secs(5);
/// Ramp duration for manual pause fade-out / resume fade-in / volume changes (12 ms).
/// NEVER applied at natural gapless track boundaries!
const GAIN_RAMP_MS: u32 = 12;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SampleLayout {
    F32,
    I16,
    I24Packed,
    I32 { valid_bits: u16 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DeviceMixInfo {
    pub sample_rate: u32,
    pub channels: usize,
    pub bits_per_sample: u16,
    pub block_align: usize,
    pub layout: SampleLayout,
}

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RenderTargetState {
    Stopped = 0,
    Playing = 1,
    Paused = 2,
    Quit = 3,
    /// Device is open, stopped, and reset — waiting for `Playing` during load/seek/reopen.
    Ready = 4,
}

impl RenderTargetState {
    fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Playing,
            2 => Self::Paused,
            3 => Self::Quit,
            4 => Self::Ready,
            _ => Self::Stopped,
        }
    }
}

/// Callback invoked off-render-thread (via lightweight atomic/channel) or fast non-blocking signal.
pub trait RenderNotify: Send + Sync + 'static {
    /// Called by the render thread when a `BoundaryMarker` is crossed by the hardware DAC clock.
    /// MUST be non-blocking, lock-free or minimal (just pushes to a channel & wakes clock thread).
    fn on_boundary_crossed(&self, marker: BoundaryMarker);

    /// Called when the SPSC ring drops below the refill threshold so the decoder wakes up.
    fn wake_decoder(&self);

    /// Called when the WASAPI device is released after >5s idle pause or invalidated.
    /// `last_dac_played` is the last valid hardware DAC frame count before teardown.
    fn on_device_released(&self, last_dac_played: u64, invalidated_error: Option<String>);

    /// Called when the Windows default render output endpoint changes while a device is open.
    /// The old WASAPI device has already been stopped and dropped; if `was_playing` is true,
    /// the engine seamlessly reopens the new default device and resumes at the exact position.
    fn on_default_device_changed(&self, _last_dac_played: u64, _was_playing: bool) {}
}

struct SharedRenderState {
    target_state: AtomicU8,
    /// Target master gain (`f32::to_bits`, 0.0 when muted).
    target_gain_bits: AtomicU32,
    /// Hardware-exact DAC played frames since the current WASAPI stream was opened/reset.
    dac_played_frames: AtomicU64,
    /// Total frames written into the current WASAPI stream.
    total_written_frames: AtomicU64,
    /// Active WASAPI mix sample rate (0 when no device is currently open).
    active_sample_rate: AtomicU32,
    /// True when `IAudioClient` is currently instantiated and owned by the render thread.
    device_open: AtomicBool,
    /// True while the render thread is actively running `IAudioClient::Start()`.
    stream_running: AtomicBool,
    /// Set by `IMMNotificationClient::OnDefaultDeviceChanged` to trigger immediate endpoint swap.
    default_device_changed: Arc<AtomicBool>,
    /// Diagnostic counters for Phase B verification.
    underrun_count: AtomicU64,
    boundary_gap_samples: AtomicU64,
    /// Sync request to ensure the WASAPI device is open (and report its current `DeviceMixInfo`)
    /// before the decoder starts pre-filling the SPSC.
    open_req_seq: AtomicU64,
    open_ack_seq: AtomicU64,
    open_result: Mutex<Option<Result<DeviceMixInfo, String>>>,
    open_cvar: Condvar,
    /// Sync request to flush/park WASAPI immediately before Seek or track reload.
    park_req_seq: AtomicU64,
    park_ack_seq: AtomicU64,
    park_cvar: Condvar,
    /// Swap-in SPSC ring pointer protected by a Mutex ONLY read when stream is parked/reopening.
    ring_slot: Mutex<Arc<AudioRingBuffer>>,
    /// Monotonically incremented whenever `ring_slot` is replaced so the render thread always
    /// adopts the latest ring even without an explicit park/open handshake.
    ring_gen: AtomicU64,
    /// Set to true if the WASAPI render thread exits (e.g. COM init failure) so callers never
    /// deadlock waiting on `park_cvar` / `open_cvar`.
    render_dead: AtomicBool,
    boundary_ring: Arc<BoundaryRing>,
}

/// Event-driven Windows WASAPI Shared Mode output renderer running on a dedicated MMCSS
/// `"Pro Audio"` thread.
pub struct WasapiOutput {
    shared: Arc<SharedRenderState>,
    wake_event_raw: usize,
    thread: Option<JoinHandle<()>>,
}

impl WasapiOutput {
    pub fn spawn(
        initial_ring: Arc<AudioRingBuffer>,
        boundary_ring: Arc<BoundaryRing>,
        notify: Arc<dyn RenderNotify>,
    ) -> Result<Self, EngineError> {
        let wake_event = unsafe { CreateEventW(None, false, false, None) }
            .map_err(|err| EngineError::AudioOutput(format!("创建 WASAPI 唤醒事件失败: {err}")))?;
        let wake_event_raw = wake_event.0 as usize;

        let shared = Arc::new(SharedRenderState {
            target_state: AtomicU8::new(RenderTargetState::Stopped as u8),
            target_gain_bits: AtomicU32::new(1.0f32.to_bits()),
            dac_played_frames: AtomicU64::new(0),
            total_written_frames: AtomicU64::new(0),
            active_sample_rate: AtomicU32::new(0),
            device_open: AtomicBool::new(false),
            stream_running: AtomicBool::new(false),
            default_device_changed: Arc::new(AtomicBool::new(false)),
            underrun_count: AtomicU64::new(0),
            boundary_gap_samples: AtomicU64::new(0),
            open_req_seq: AtomicU64::new(0),
            open_ack_seq: AtomicU64::new(0),
            open_result: Mutex::new(None),
            open_cvar: Condvar::new(),
            park_req_seq: AtomicU64::new(0),
            park_ack_seq: AtomicU64::new(0),
            park_cvar: Condvar::new(),
            ring_slot: Mutex::new(initial_ring),
            ring_gen: AtomicU64::new(0),
            render_dead: AtomicBool::new(false),
            boundary_ring,
        });

        let thread_shared = shared.clone();
        let thread = thread::Builder::new()
            .name("encore-wasapi-render".to_string())
            .spawn(move || {
                render_thread_main(thread_shared, HANDLE(wake_event_raw as *mut c_void), notify);
            })
            .map_err(|err| EngineError::AudioOutput(format!("启动 WASAPI 渲染线程失败: {err}")))?;

        Ok(Self {
            shared,
            wake_event_raw,
            thread: Some(thread),
        })
    }

    fn signal_wake(&self) {
        unsafe {
            let _ = SetEvent(HANDLE(self.wake_event_raw as *mut c_void));
        }
    }

    /// Probes the current system default render endpoint's mix format without leaving an
    /// `IAudioClient` open. Useful for pre-allocating SPSC & resampler before playback starts.
    pub fn probe_default_mix_format() -> Result<DeviceMixInfo, EngineError> {
        unsafe {
            let _com = ComGuard::init_mta()?;
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|err| {
                    EngineError::AudioOutput(format!("创建 IMMDeviceEnumerator 失败: {err}"))
                })?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|err| {
                    EngineError::AudioOutput(format!("获取默认音频输出设备失败: {err}"))
                })?;
            let client: IAudioClient = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|err| EngineError::AudioOutput(format!("激活 IAudioClient 失败: {err}")))?;
            let wfx_ptr = client
                .GetMixFormat()
                .map_err(|err| EngineError::AudioOutput(format!("获取设备混音格式失败: {err}")))?;
            let parsed = parse_wave_format(wfx_ptr);
            CoTaskMemFree(Some(wfx_ptr as *const c_void));
            parsed
        }
    }

    /// Parks (stops) the WASAPI render stream synchronously so the caller can safely reset the
    /// SPSC ring, boundary ring, and decoder position (e.g., before Seek or track load).
    /// Keeps any open device handle alive in `Ready` state until `play()` or `stop()`.
    pub fn park_and_reset_stream(&self) {
        self.shared
            .target_state
            .store(RenderTargetState::Ready as u8, Ordering::Release);
        let req = self.shared.park_req_seq.fetch_add(1, Ordering::AcqRel) + 1;
        self.signal_wake();

        let mut guard = self.shared.open_result.lock().unwrap_or_else(|e| e.into_inner());
        while self.shared.park_ack_seq.load(Ordering::Acquire) < req
            && !self.shared.render_dead.load(Ordering::Acquire)
        {
            let (g, _) = self
                .shared
                .park_cvar
                .wait_timeout(guard, Duration::from_millis(50))
                .unwrap_or_else(|e| e.into_inner());
            guard = g;
        }
    }

    /// Replaces the SPSC ring buffer (must be called while parked!).
    pub fn set_ring(&self, ring: Arc<AudioRingBuffer>) {
        if let Ok(mut guard) = self.shared.ring_slot.lock() {
            *guard = ring;
        }
        self.shared.ring_gen.fetch_add(1, Ordering::Release);
        self.signal_wake();
    }

    /// Ensures the WASAPI device is initialized on the current system default endpoint and
    /// returns its exact `DeviceMixInfo` (`sample_rate`, `channels`, `layout`).
    pub fn ensure_device_open(&self) -> Result<DeviceMixInfo, EngineError> {
        if self.shared.render_dead.load(Ordering::Acquire) {
            return Err(EngineError::AudioOutput(
                "WASAPI 渲染线程已停止运行".to_string(),
            ));
        }
        // Ensure render thread stays in `Ready` (not `Stopped`) so it won't drop the new handle.
        if self.shared.target_state.load(Ordering::Acquire) == RenderTargetState::Stopped as u8 {
            self.shared
                .target_state
                .store(RenderTargetState::Ready as u8, Ordering::Release);
        }
        let req = self.shared.open_req_seq.fetch_add(1, Ordering::AcqRel) + 1;
        self.signal_wake();

        let mut guard = self
            .shared
            .open_result
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        while self.shared.open_ack_seq.load(Ordering::Acquire) < req {
            if self.shared.render_dead.load(Ordering::Acquire) {
                return Err(EngineError::AudioOutput(
                    "WASAPI 渲染线程意外退出".to_string(),
                ));
            }
            let (g, _) = self
                .shared
                .open_cvar
                .wait_timeout(guard, Duration::from_millis(50))
                .unwrap_or_else(|e| e.into_inner());
            guard = g;
        }
        match guard.clone() {
            Some(Ok(info)) => Ok(info),
            Some(Err(msg)) => Err(EngineError::AudioOutput(msg)),
            None => Err(EngineError::AudioOutput(
                "WASAPI 设备初始化未返回结果".to_string(),
            )),
        }
    }

    pub fn play(&self) {
        self.shared
            .target_state
            .store(RenderTargetState::Playing as u8, Ordering::Release);
        self.signal_wake();
    }

    pub fn pause(&self) {
        self.shared
            .target_state
            .store(RenderTargetState::Paused as u8, Ordering::Release);
        self.signal_wake();
    }

    pub fn stop(&self) {
        self.shared
            .target_state
            .store(RenderTargetState::Stopped as u8, Ordering::Release);
        self.signal_wake();
    }

    pub fn set_volume(&self, volume: f32, muted: bool) {
        let gain = if muted {
            0.0f32
        } else {
            volume.clamp(0.0, 1.0)
        };
        self.shared
            .target_gain_bits
            .store(gain.to_bits(), Ordering::Release);
    }

    #[inline]
    pub fn dac_played_frames(&self) -> u64 {
        self.shared.dac_played_frames.load(Ordering::Acquire)
    }

    #[inline]
    pub fn total_written_frames(&self) -> u64 {
        self.shared.total_written_frames.load(Ordering::Acquire)
    }

    #[inline]
    pub fn active_sample_rate(&self) -> u32 {
        self.shared.active_sample_rate.load(Ordering::Acquire)
    }

    #[inline]
    pub fn is_device_open(&self) -> bool {
        self.shared.device_open.load(Ordering::Acquire)
    }

    #[inline]
    pub fn is_stream_running(&self) -> bool {
        self.shared.stream_running.load(Ordering::Acquire)
    }

    #[inline]
    pub fn underrun_count(&self) -> u64 {
        self.shared.underrun_count.load(Ordering::Acquire)
    }

    #[inline]
    pub fn boundary_gap_samples(&self) -> u64 {
        self.shared.boundary_gap_samples.load(Ordering::Acquire)
    }

    pub fn reset_diagnostics(&self) {
        self.shared.underrun_count.store(0, Ordering::Release);
        self.shared.boundary_gap_samples.store(0, Ordering::Release);
    }
}

impl Drop for WasapiOutput {
    fn drop(&mut self) {
        self.shared
            .target_state
            .store(RenderTargetState::Quit as u8, Ordering::Release);
        self.signal_wake();
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
        unsafe {
            let _ = CloseHandle(HANDLE(self.wake_event_raw as *mut c_void));
        }
    }
}

struct ComGuard {
    should_uninit: bool,
}

impl ComGuard {
    fn init_mta() -> Result<Self, EngineError> {
        let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if hr.is_ok() {
            Ok(Self {
                should_uninit: true,
            })
        } else if hr.0 == 0x80010106_u32 as i32 {
            // RPC_E_CHANGED_MODE: COM already initialized on this thread with another apartment.
            Ok(Self {
                should_uninit: false,
            })
        } else {
            Err(EngineError::AudioOutput(format!(
                "CoInitializeEx 失败: {hr:?}"
            )))
        }
    }
}

impl Drop for ComGuard {
    fn drop(&mut self) {
        if self.should_uninit {
            unsafe { CoUninitialize() };
        }
    }
}

#[implement(IMMNotificationClient)]
struct DefaultDeviceNotifier {
    changed_flag: Arc<AtomicBool>,
    wake_event_raw: usize,
}

impl IMMNotificationClient_Impl for DefaultDeviceNotifier_Impl {
    fn OnDeviceStateChanged(
        &self,
        _pwstrdeviceid: &PCWSTR,
        _dwnewstate: DEVICE_STATE,
    ) -> windows::core::Result<()> {
        Ok(())
    }

    fn OnDeviceAdded(&self, _pwstrdeviceid: &PCWSTR) -> windows::core::Result<()> {
        Ok(())
    }

    fn OnDeviceRemoved(&self, _pwstrdeviceid: &PCWSTR) -> windows::core::Result<()> {
        Ok(())
    }

    fn OnDefaultDeviceChanged(
        &self,
        flow: EDataFlow,
        role: ERole,
        _pwstrdefaultdeviceid: &PCWSTR,
    ) -> windows::core::Result<()> {
        if flow == eRender && role == eConsole {
            self.changed_flag.store(true, Ordering::Release);
            unsafe {
                let _ = SetEvent(HANDLE(self.wake_event_raw as *mut c_void));
            }
        }
        Ok(())
    }

    fn OnPropertyValueChanged(
        &self,
        _pwstrdeviceid: &PCWSTR,
        _key: &PROPERTYKEY,
    ) -> windows::core::Result<()> {
        Ok(())
    }
}

fn read_device_id(device: &IMMDevice) -> String {
    unsafe {
        match device.GetId() {
            Ok(pwstr) => {
                let id = pwstr.to_string().unwrap_or_default();
                CoTaskMemFree(Some(pwstr.0 as *const c_void));
                id
            }
            Err(_) => String::new(),
        }
    }
}

fn probe_default_endpoint_id() -> Option<String> {
    unsafe {
        let enumerator: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).ok()?;
        let device = enumerator.GetDefaultAudioEndpoint(eRender, eConsole).ok()?;
        let id = read_device_id(&device);
        if id.is_empty() {
            None
        } else {
            Some(id)
        }
    }
}

struct ActiveWasapiDevice {
    endpoint_id: String,
    client: IAudioClient,
    render: IAudioRenderClient,
    audio_event: HANDLE,
    mix: DeviceMixInfo,
    buffer_frames: u32,
    started: bool,
}

impl ActiveWasapiDevice {
    fn open_default() -> Result<Self, String> {
        unsafe {
            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("创建 IMMDeviceEnumerator 失败: {e}"))?;
            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|e| format!("获取默认音频输出设备失败: {e}"))?;
            let endpoint_id = read_device_id(&device);
            let client: IAudioClient = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("激活 IAudioClient 失败: {e}"))?;

            let wfx_ptr = client
                .GetMixFormat()
                .map_err(|e| format!("获取设备 MixFormat 失败: {e}"))?;
            let mix_res = parse_wave_format(wfx_ptr).map_err(|e| e.to_string());

            let mut default_period: i64 = 100_000; // 10 ms fallback (100ns units)
            let mut min_period: i64 = 0;
            let _ = client.GetDevicePeriod(Some(&mut default_period), Some(&mut min_period));
            let buffer_duration = (default_period.saturating_mul(2)).max(200_000);

            let init_res = client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_EVENTCALLBACK,
                buffer_duration,
                0,
                wfx_ptr,
                None,
            );
            CoTaskMemFree(Some(wfx_ptr as *const c_void));

            let mix = mix_res?;
            init_res.map_err(|e| format!("IAudioClient::Initialize 失败: {e}"))?;

            let audio_event = CreateEventW(None, false, false, None)
                .map_err(|e| format!("创建 WASAPI 音频回调事件失败: {e}"))?;
            if let Err(e) = client.SetEventHandle(audio_event) {
                let _ = CloseHandle(audio_event);
                return Err(format!("IAudioClient::SetEventHandle 失败: {e}"));
            }

            let buffer_frames = match client.GetBufferSize() {
                Ok(n) if n > 0 => n,
                Ok(_) => {
                    let _ = CloseHandle(audio_event);
                    return Err("WASAPI 缓冲区大小为 0".to_string());
                }
                Err(e) => {
                    let _ = CloseHandle(audio_event);
                    return Err(format!("IAudioClient::GetBufferSize 失败: {e}"));
                }
            };

            let render: IAudioRenderClient = match client.GetService() {
                Ok(r) => r,
                Err(e) => {
                    let _ = CloseHandle(audio_event);
                    return Err(format!("获取 IAudioRenderClient 失败: {e}"));
                }
            };

            Ok(Self {
                endpoint_id,
                client,
                render,
                audio_event,
                mix,
                buffer_frames,
                started: false,
            })
        }
    }

    fn stop_and_reset(&mut self) {
        if self.started {
            unsafe {
                let _ = self.client.Stop();
            }
            self.started = false;
        }
        unsafe {
            let _ = self.client.Reset();
        }
    }
}

impl Drop for ActiveWasapiDevice {
    fn drop(&mut self) {
        if self.started {
            unsafe {
                let _ = self.client.Stop();
            }
            self.started = false;
        }
        unsafe {
            let _ = CloseHandle(self.audio_event);
        }
    }
}

struct RenderExitGuard {
    shared: Arc<SharedRenderState>,
}

impl Drop for RenderExitGuard {
    fn drop(&mut self) {
        self.shared.render_dead.store(true, Ordering::Release);
        let _g = self
            .shared
            .open_result
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        self.shared.park_cvar.notify_all();
        self.shared.open_cvar.notify_all();
    }
}

fn render_thread_main(
    shared: Arc<SharedRenderState>,
    wake_event: HANDLE,
    notify: Arc<dyn RenderNotify>,
) {
    let _exit_guard = RenderExitGuard {
        shared: shared.clone(),
    };

    let _com = match ComGuard::init_mta() {
        Ok(g) => g,
        Err(err) => {
            tracing::error!("WASAPI render thread COM init failed: {err}");
            return;
        }
    };

    // Elevate thread priority via MMCSS "Pro Audio" for glitch-free audio rendering.
    let mut task_index: u32 = 0;
    let mmcss_handle = unsafe { AvSetMmThreadCharacteristicsW(w!("Pro Audio"), &mut task_index).ok() };

    // Subscribe to Windows default audio output device changes so switching speakers/headphones
    // in the taskbar immediately stops the old endpoint and hands off to the new default device.
    let device_notifier_reg: Option<(IMMDeviceEnumerator, IMMNotificationClient)> = unsafe {
        CoCreateInstance::<_, IMMDeviceEnumerator>(&MMDeviceEnumerator, None, CLSCTX_ALL)
            .ok()
            .and_then(|enumerator| {
                let client: IMMNotificationClient = DefaultDeviceNotifier {
                    changed_flag: shared.default_device_changed.clone(),
                    wake_event_raw: wake_event.0 as usize,
                }
                .into();
                if enumerator.RegisterEndpointNotificationCallback(&client).is_ok() {
                    Some((enumerator, client))
                } else {
                    None
                }
            })
    };

    let mut device: Option<ActiveWasapiDevice> = None;
    let mut local_ring_gen = shared.ring_gen.load(Ordering::Acquire);
    let mut ring: Arc<AudioRingBuffer> = shared
        .ring_slot
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    // Pre-allocated scratch buffer for zero allocations in the real-time loop.
    let mut scratch: Vec<[f32; 2]> = vec![[0.0f32; 2]; 8192];

    let mut current_gain: f32 = 0.0;
    let mut fading_to_pause = false;
    let mut paused_since: Option<Instant> = None;
    let mut eos_reached = false;
    let mut total_written: u64 = 0;

    loop {
        // 1. Handle synchronous park/reset requests (Seek / Track Load / Stop).
        let park_req = shared.park_req_seq.load(Ordering::Acquire);
        if shared.park_ack_seq.load(Ordering::Acquire) < park_req {
            if let Some(ref mut dev) = device {
                dev.stop_and_reset();
            }
            shared.stream_running.store(false, Ordering::Release);
            total_written = 0;
            shared.total_written_frames.store(0, Ordering::Release);
            shared.dac_played_frames.store(0, Ordering::Release);
            current_gain = 0.0;
            fading_to_pause = false;
            eos_reached = false;
            paused_since = None;
            local_ring_gen = shared.ring_gen.load(Ordering::Acquire);
            ring = shared
                .ring_slot
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();

            {
                let _g = shared.open_result.lock().unwrap_or_else(|e| e.into_inner());
                shared.park_ack_seq.store(park_req, Ordering::Release);
                shared.park_cvar.notify_all();
            }
        }

        // 2. Handle synchronous open/reopen requests (ensuring fresh default endpoint).
        let open_req = shared.open_req_seq.load(Ordering::Acquire);
        if shared.open_ack_seq.load(Ordering::Acquire) < open_req {
            if device.is_none() {
                match ActiveWasapiDevice::open_default() {
                    Ok(dev) => {
                        let mix = dev.mix;
                        if scratch.len() < dev.buffer_frames as usize {
                            scratch.resize(dev.buffer_frames as usize, [0.0f32; 2]);
                        }
                        shared
                            .active_sample_rate
                            .store(mix.sample_rate, Ordering::Release);
                        shared.device_open.store(true, Ordering::Release);
                        device = Some(dev);
                        let mut res = shared.open_result.lock().unwrap_or_else(|e| e.into_inner());
                        *res = Some(Ok(mix));
                    }
                    Err(msg) => {
                        shared.device_open.store(false, Ordering::Release);
                        let mut res = shared.open_result.lock().unwrap_or_else(|e| e.into_inner());
                        *res = Some(Err(msg));
                    }
                }
            } else if let Some(ref dev) = device {
                let mut res = shared.open_result.lock().unwrap_or_else(|e| e.into_inner());
                *res = Some(Ok(dev.mix));
            }

            local_ring_gen = shared.ring_gen.load(Ordering::Acquire);
            ring = shared
                .ring_slot
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            {
                let _g = shared.open_result.lock().unwrap_or_else(|e| e.into_inner());
                shared.open_ack_seq.store(open_req, Ordering::Release);
                shared.open_cvar.notify_all();
            }
        }

        // Always adopt a swapped ring buffer (e.g., sample rate change after `ensure_device_open`)
        // before touching playback or wait loops.
        let cur_ring_gen = shared.ring_gen.load(Ordering::Acquire);
        if cur_ring_gen != local_ring_gen {
            ring = shared
                .ring_slot
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            local_ring_gen = cur_ring_gen;
        }

        let target = RenderTargetState::from_u8(shared.target_state.load(Ordering::Acquire));
        if target == RenderTargetState::Quit {
            break;
        }

        // 3. Handle Windows default render endpoint switch (e.g. USB DAC -> system speakers).
        if shared.default_device_changed.swap(false, Ordering::AcqRel) {
            let switched = match device.as_ref() {
                Some(dev) => probe_default_endpoint_id().as_deref() != Some(dev.endpoint_id.as_str()),
                None => false,
            };
            if switched {
                let last_dac = shared.dac_played_frames.load(Ordering::Acquire);
                let was_playing = target == RenderTargetState::Playing;
                tracing::info!(
                    was_playing,
                    last_dac,
                    "WASAPI default render device changed; closing old endpoint for handoff"
                );
                // Immediately stop & drop the old endpoint so the previous speaker stops at once.
                device = None;
                shared.device_open.store(false, Ordering::Release);
                shared.stream_running.store(false, Ordering::Release);
                shared.active_sample_rate.store(0, Ordering::Release);
                total_written = 0;
                shared.total_written_frames.store(0, Ordering::Release);
                shared.dac_played_frames.store(0, Ordering::Release);
                current_gain = 0.0;
                fading_to_pause = false;
                paused_since = None;
                shared
                    .target_state
                    .store(RenderTargetState::Ready as u8, Ordering::Release);
                notify.on_default_device_changed(last_dac, was_playing);
                continue;
            }
        }

        match target {
            RenderTargetState::Stopped => {
                if let Some(dev) = device.take() {
                    drop(dev);
                    shared.device_open.store(false, Ordering::Release);
                    shared.stream_running.store(false, Ordering::Release);
                    shared.active_sample_rate.store(0, Ordering::Release);
                }
                total_written = 0;
                shared.total_written_frames.store(0, Ordering::Release);
                shared.dac_played_frames.store(0, Ordering::Release);
                current_gain = 0.0;
                fading_to_pause = false;
                eos_reached = false;
                paused_since = None;

                // 0% CPU park until woken by control command.
                unsafe {
                    let _ = WaitForSingleObject(wake_event, INFINITE);
                }
            }

            RenderTargetState::Ready => {
                // Device handle (if open) remains initialized and reset, parked at 0% CPU.
                unsafe {
                    let _ = WaitForSingleObject(wake_event, INFINITE);
                }
            }

            RenderTargetState::Paused => {
                if let Some(ref mut dev) = device {
                    if dev.started && !fading_to_pause && current_gain > 0.001 {
                        // Perform smooth 12–15ms fade-out before stopping `IAudioClient`.
                        fading_to_pause = true;
                        let render_err = render_one_period(
                            dev,
                            &ring,
                            &shared,
                            &mut scratch,
                            &mut total_written,
                            &mut current_gain,
                            0.0,
                            &mut eos_reached,
                            &notify,
                        );
                        if let Err(err) = render_err {
                            handle_device_error(
                                err,
                                &mut device,
                                &shared,
                                &mut total_written,
                                &mut current_gain,
                                &mut fading_to_pause,
                                &mut paused_since,
                                &notify,
                            );
                            continue;
                        }
                        if current_gain > 0.0005 {
                            let handles = [dev.audio_event, wake_event];
                            unsafe {
                                let _ = WaitForMultipleObjects(&handles, false, 50);
                            }
                            continue;
                        }
                    }

                    // Fade-out complete: stop IAudioClient and enter idle pause timer.
                    fading_to_pause = false;
                    if dev.started {
                        unsafe {
                            let _ = dev.client.Stop();
                        }
                        dev.started = false;
                        shared.stream_running.store(false, Ordering::Release);
                    }

                    let started_pause = *paused_since.get_or_insert_with(Instant::now);
                    let elapsed = started_pause.elapsed();
                    if elapsed >= PAUSE_DEVICE_RELEASE_DELAY {
                        // Release IAudioClient handles after >5s pause so USB DAC can sleep.
                        let last_dac = shared.dac_played_frames.load(Ordering::Acquire);
                        device = None;
                        shared.device_open.store(false, Ordering::Release);
                        shared.stream_running.store(false, Ordering::Release);
                        shared.active_sample_rate.store(0, Ordering::Release);
                        total_written = 0;
                        shared.total_written_frames.store(0, Ordering::Release);
                        shared.dac_played_frames.store(0, Ordering::Release);
                        paused_since = None;
                        notify.on_device_released(last_dac, None);
                        continue;
                    }

                    let remain_ms = (PAUSE_DEVICE_RELEASE_DELAY - elapsed)
                        .as_millis()
                        .clamp(1, 5000) as u32;
                    unsafe {
                        let _ = WaitForSingleObject(wake_event, remain_ms);
                    }
                } else {
                    // Device already released while paused -> infinite 0% CPU sleep.
                    fading_to_pause = false;
                    paused_since = None;
                    unsafe {
                        let _ = WaitForSingleObject(wake_event, INFINITE);
                    }
                }
            }

            RenderTargetState::Playing => {
                fading_to_pause = false;
                paused_since = None;

                if device.is_none() {
                    match ActiveWasapiDevice::open_default() {
                        Ok(dev) => {
                            if scratch.len() < dev.buffer_frames as usize {
                                scratch.resize(dev.buffer_frames as usize, [0.0f32; 2]);
                            }
                            shared
                                .active_sample_rate
                                .store(dev.mix.sample_rate, Ordering::Release);
                            shared.device_open.store(true, Ordering::Release);
                            device = Some(dev);
                        }
                        Err(msg) => {
                            let last_dac = shared.dac_played_frames.load(Ordering::Acquire);
                            shared
                                .target_state
                                .store(RenderTargetState::Paused as u8, Ordering::Release);
                            notify.on_device_released(last_dac, Some(msg));
                            continue;
                        }
                    }
                }

                let dev = device.as_mut().unwrap();
                let target_gain = f32::from_bits(shared.target_gain_bits.load(Ordering::Acquire));

                if !dev.started {
                    // Pre-fill initial buffer before `Start()` so frame 0 has no initial underrun.
                    if let Err(err) = render_one_period(
                        dev,
                        &ring,
                        &shared,
                        &mut scratch,
                        &mut total_written,
                        &mut current_gain,
                        target_gain,
                        &mut eos_reached,
                        &notify,
                    ) {
                        handle_device_error(
                            err,
                            &mut device,
                            &shared,
                            &mut total_written,
                            &mut current_gain,
                            &mut fading_to_pause,
                            &mut paused_since,
                            &notify,
                        );
                        continue;
                    }
                    if let Err(err) = unsafe { dev.client.Start() } {
                        handle_device_error(
                            err,
                            &mut device,
                            &shared,
                            &mut total_written,
                            &mut current_gain,
                            &mut fading_to_pause,
                            &mut paused_since,
                            &notify,
                        );
                        continue;
                    }
                    dev.started = true;
                    shared.stream_running.store(true, Ordering::Release);
                }

                let handles = [dev.audio_event, wake_event];
                let wait_res = unsafe { WaitForMultipleObjects(&handles, false, 200) };
                if wait_res == WAIT_OBJECT_0 || wait_res == WAIT_TIMEOUT {
                    let latest_target =
                        RenderTargetState::from_u8(shared.target_state.load(Ordering::Acquire));
                    if latest_target != RenderTargetState::Playing {
                        continue;
                    }
                    let target_gain =
                        f32::from_bits(shared.target_gain_bits.load(Ordering::Acquire));
                    if let Err(err) = render_one_period(
                        dev,
                        &ring,
                        &shared,
                        &mut scratch,
                        &mut total_written,
                        &mut current_gain,
                        target_gain,
                        &mut eos_reached,
                        &notify,
                    ) {
                        handle_device_error(
                            err,
                            &mut device,
                            &shared,
                            &mut total_written,
                            &mut current_gain,
                            &mut fading_to_pause,
                            &mut paused_since,
                            &notify,
                        );
                        continue;
                    }
                }
            }

            RenderTargetState::Quit => break,
        }
    }

    drop(device);
    if let Some((enumerator, client)) = device_notifier_reg {
        unsafe {
            let _ = enumerator.UnregisterEndpointNotificationCallback(&client);
        }
    }
    shared.device_open.store(false, Ordering::Release);
    shared.stream_running.store(false, Ordering::Release);
    if let Some(h) = mmcss_handle {
        unsafe {
            let _ = AvRevertMmThreadCharacteristics(h);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn render_one_period(
    dev: &ActiveWasapiDevice,
    ring: &AudioRingBuffer,
    shared: &SharedRenderState,
    scratch: &mut [[f32; 2]],
    total_written: &mut u64,
    current_gain: &mut f32,
    target_gain: f32,
    eos_reached: &mut bool,
    notify: &Arc<dyn RenderNotify>,
) -> windows::core::Result<()> {
    let padding = unsafe { dev.client.GetCurrentPadding()? };
    let dac_played = total_written.saturating_sub(padding as u64);
    shared.dac_played_frames.store(dac_played, Ordering::Release);

    // Check hardware-accurate track boundary crossings!
    let mut crossed_boundary_this_period = false;
    while let Some(marker) = shared.boundary_ring.peek() {
        if dac_played >= marker.device_frame_index {
            let _ = shared.boundary_ring.pop();
            crossed_boundary_this_period = true;
            if marker.is_end_of_stream {
                *eos_reached = true;
            }
            notify.on_boundary_crossed(marker);
        } else {
            break;
        }
    }

    let frames_avail = dev.buffer_frames.saturating_sub(padding) as usize;
    if frames_avail == 0 {
        return Ok(());
    }

    let to_render = frames_avail.min(scratch.len());
    let popped = ring.pop_slice(&mut scratch[..to_render]);
    if popped < to_render {
        for frame in &mut scratch[popped..to_render] {
            *frame = [0.0, 0.0];
        }
        // Only count underruns when we're actively playing audio (not after natural EOS silence).
        let eos_pending = shared
            .boundary_ring
            .peek()
            .is_some_and(|m| m.is_end_of_stream);
        if !*eos_reached && !eos_pending && dev.started {
            let missing = (to_render - popped) as u64;
            shared.underrun_count.fetch_add(1, Ordering::Relaxed);
            if crossed_boundary_this_period {
                shared
                    .boundary_gap_samples
                    .fetch_add(missing, Ordering::Relaxed);
            }
        }
    }

    // Wake decoder whenever ring falls below ~65% capacity (~160ms).
    if ring.available_read() * 3 < ring.capacity() * 2 {
        notify.wake_decoder();
    }

    // Apply smooth master gain ramp (ONLY changes on volume/mute/pause/resume, never on gapless boundary).
    let ramp_frames = ((dev.mix.sample_rate as u64 * GAIN_RAMP_MS as u64) / 1000).max(1) as f32;
    let max_step = 1.0f32 / ramp_frames;
    let mut g = *current_gain;
    if (g - target_gain).abs() > 1e-5 {
        for frame in &mut scratch[..to_render] {
            let diff = target_gain - g;
            if diff.abs() <= max_step {
                g = target_gain;
            } else {
                g += diff.signum() * max_step;
            }
            frame[0] *= g;
            frame[1] *= g;
        }
        *current_gain = g;
    } else {
        *current_gain = target_gain;
        if (target_gain - 1.0).abs() > 1e-5 {
            for frame in &mut scratch[..to_render] {
                frame[0] *= target_gain;
                frame[1] *= target_gain;
            }
        }
    }

    // Write directly into WASAPI render buffer using the device's exact native mix format.
    unsafe {
        let data_ptr = dev.render.GetBuffer(to_render as u32)?;
        let out_bytes =
            std::slice::from_raw_parts_mut(data_ptr, to_render * dev.mix.block_align);
        write_stereo_to_device_buffer(&scratch[..to_render], dev.mix, out_bytes);
        dev.render.ReleaseBuffer(to_render as u32, 0)?;
    }

    *total_written = total_written.saturating_add(to_render as u64);
    shared
        .total_written_frames
        .store(*total_written, Ordering::Release);
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn handle_device_error(
    err: windows::core::Error,
    device: &mut Option<ActiveWasapiDevice>,
    shared: &SharedRenderState,
    total_written: &mut u64,
    current_gain: &mut f32,
    fading_to_pause: &mut bool,
    paused_since: &mut Option<Instant>,
    notify: &Arc<dyn RenderNotify>,
) {
    let msg = if err.code() == AUDCLNT_E_DEVICE_INVALIDATED {
        "音频输出设备已切换或断开，已自动暂停，请点击播放恢复".to_string()
    } else {
        format!("WASAPI 音频输出异常（已自动暂停）: {err}")
    };
    tracing::warn!("{msg}");

    let last_dac = shared.dac_played_frames.load(Ordering::Acquire);
    *device = None;
    shared.device_open.store(false, Ordering::Release);
    shared.stream_running.store(false, Ordering::Release);
    shared.active_sample_rate.store(0, Ordering::Release);
    *total_written = 0;
    shared.total_written_frames.store(0, Ordering::Release);
    shared.dac_played_frames.store(0, Ordering::Release);
    *current_gain = 0.0;
    *fading_to_pause = false;
    *paused_since = None;
    shared
        .target_state
        .store(RenderTargetState::Paused as u8, Ordering::Release);
    notify.on_device_released(last_dac, Some(msg));
}

unsafe fn parse_wave_format(wfx_ptr: *const WAVEFORMATEX) -> Result<DeviceMixInfo, EngineError> {
    if wfx_ptr.is_null() {
        return Err(EngineError::AudioOutput("GetMixFormat 返回空指针".to_string()));
    }
    let wfx = ptr::read_unaligned(wfx_ptr);
    let sample_rate = wfx.nSamplesPerSec;
    let channels = wfx.nChannels as usize;
    let bits = wfx.wBitsPerSample;
    let block_align = wfx.nBlockAlign as usize;

    if sample_rate == 0 || channels == 0 || block_align == 0 {
        return Err(EngineError::AudioOutput(format!(
            "无效设备混音格式: sr={sample_rate} ch={channels} align={block_align}"
        )));
    }

    let layout = match wfx.wFormatTag {
        WAVE_FORMAT_IEEE_FLOAT_TAG if bits == 32 => SampleLayout::F32,
        WAVE_FORMAT_PCM_TAG => match bits {
            16 => SampleLayout::I16,
            24 => SampleLayout::I24Packed,
            32 => SampleLayout::I32 { valid_bits: 32 },
            other => {
                return Err(EngineError::AudioOutput(format!(
                    "不支持的 PCM 位深: {other}-bit"
                )));
            }
        },
        WAVE_FORMAT_EXTENSIBLE_TAG => {
            let ext = ptr::read_unaligned(wfx_ptr as *const WAVEFORMATEXTENSIBLE);
            let sub = ext.SubFormat;
            let valid_bits = ext.Samples.wValidBitsPerSample;
            if sub == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT && bits == 32 {
                SampleLayout::F32
            } else if sub == KSDATAFORMAT_SUBTYPE_PCM {
                match bits {
                    16 => SampleLayout::I16,
                    24 => SampleLayout::I24Packed,
                    32 => SampleLayout::I32 {
                        valid_bits: if valid_bits > 0 && valid_bits <= 32 {
                            valid_bits
                        } else {
                            32
                        },
                    },
                    other => {
                        return Err(EngineError::AudioOutput(format!(
                            "不支持的 EXTENSIBLE PCM 位深: {other}-bit"
                        )));
                    }
                }
            } else {
                return Err(EngineError::AudioOutput(format!(
                    "不支持的 WASAPI SubFormat: {sub:?} ({bits}-bit)"
                )));
            }
        }
        other => {
            return Err(EngineError::AudioOutput(format!(
                "不支持的 WAVEFORMATEX wFormatTag: {other:#x}"
            )));
        }
    };

    Ok(DeviceMixInfo {
        sample_rate,
        channels,
        bits_per_sample: bits,
        block_align,
        layout,
    })
}

/// Converts stereo `f32` frames into the WASAPI device's exact native mix format (`F32` / `I16` /
/// `I24Packed` / `I32`) and channel layout (`1ch` downmix, `2ch` stereo, or `>2ch` FL/FR + zero
/// fill on remaining channels). Zero allocations, zero branches per channel in common stereo path.
pub fn write_stereo_to_device_buffer(
    frames: &[[f32; 2]],
    mix: DeviceMixInfo,
    out_bytes: &mut [u8],
) {
    let ch = mix.channels;
    match mix.layout {
        SampleLayout::F32 => {
            let bytes_per_sample = 4usize;
            for (i, &[l, r]) in frames.iter().enumerate() {
                let base = i * mix.block_align;
                if ch == 2 {
                    out_bytes[base..base + 4].copy_from_slice(&l.to_le_bytes());
                    out_bytes[base + 4..base + 8].copy_from_slice(&r.to_le_bytes());
                } else if ch == 1 {
                    let mono = (l + r) * 0.5;
                    out_bytes[base..base + 4].copy_from_slice(&mono.to_le_bytes());
                } else {
                    out_bytes[base..base + 4].copy_from_slice(&l.to_le_bytes());
                    out_bytes[base + 4..base + 8].copy_from_slice(&r.to_le_bytes());
                    let zero_start = base + 2 * bytes_per_sample;
                    let zero_end = base + mix.block_align;
                    out_bytes[zero_start..zero_end].fill(0);
                }
            }
        }
        SampleLayout::I16 => {
            for (i, &[l, r]) in frames.iter().enumerate() {
                let base = i * mix.block_align;
                if ch == 1 {
                    let m = quantize_i16((l + r) * 0.5);
                    out_bytes[base..base + 2].copy_from_slice(&m.to_le_bytes());
                } else {
                    let li = quantize_i16(l);
                    let ri = quantize_i16(r);
                    out_bytes[base..base + 2].copy_from_slice(&li.to_le_bytes());
                    out_bytes[base + 2..base + 4].copy_from_slice(&ri.to_le_bytes());
                    if ch > 2 {
                        out_bytes[base + 4..base + mix.block_align].fill(0);
                    }
                }
            }
        }
        SampleLayout::I24Packed => {
            for (i, &[l, r]) in frames.iter().enumerate() {
                let base = i * mix.block_align;
                if ch == 1 {
                    let b = quantize_i24_le((l + r) * 0.5);
                    out_bytes[base..base + 3].copy_from_slice(&b);
                } else {
                    let lb = quantize_i24_le(l);
                    let rb = quantize_i24_le(r);
                    out_bytes[base..base + 3].copy_from_slice(&lb);
                    out_bytes[base + 3..base + 6].copy_from_slice(&rb);
                    if ch > 2 {
                        out_bytes[base + 6..base + mix.block_align].fill(0);
                    }
                }
            }
        }
        SampleLayout::I32 { valid_bits } => {
            for (i, &[l, r]) in frames.iter().enumerate() {
                let base = i * mix.block_align;
                if ch == 1 {
                    let m = quantize_i32((l + r) * 0.5, valid_bits);
                    out_bytes[base..base + 4].copy_from_slice(&m.to_le_bytes());
                } else {
                    let li = quantize_i32(l, valid_bits);
                    let ri = quantize_i32(r, valid_bits);
                    out_bytes[base..base + 4].copy_from_slice(&li.to_le_bytes());
                    out_bytes[base + 4..base + 8].copy_from_slice(&ri.to_le_bytes());
                    if ch > 2 {
                        out_bytes[base + 8..base + mix.block_align].fill(0);
                    }
                }
            }
        }
    }
}

#[inline]
fn quantize_i16(s: f32) -> i16 {
    (s.clamp(-1.0, 1.0) * 32767.0).round() as i16
}

#[inline]
fn quantize_i24_le(s: f32) -> [u8; 3] {
    let v = (s.clamp(-1.0, 1.0) * 8_388_607.0).round() as i32;
    let bytes = v.to_le_bytes();
    [bytes[0], bytes[1], bytes[2]]
}

#[inline]
fn quantize_i32(s: f32, valid_bits: u16) -> i32 {
    if valid_bits <= 24 {
        let v24 = (s.clamp(-1.0, 1.0) * 8_388_607.0).round() as i32;
        v24 << 8
    } else {
        (s.clamp(-1.0, 1.0) as f64 * 2_147_483_647.0).round() as i32
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_wasapi_format_conversion_and_multichannel_mapping() {
        let frames = [[0.5f32, -0.5f32], [1.5f32, -1.5f32]];

        // 5.1 (6-channel) IEEE Float: FL/FR populated, C/LFE/SL/SR strictly zeroed.
        let mix_51 = DeviceMixInfo {
            sample_rate: 48_000,
            channels: 6,
            bits_per_sample: 32,
            block_align: 24,
            layout: SampleLayout::F32,
        };
        let mut out_51 = vec![0xAAu8; frames.len() * mix_51.block_align];
        write_stereo_to_device_buffer(&frames, mix_51, &mut out_51);
        assert_eq!(f32::from_le_bytes(out_51[0..4].try_into().unwrap()), 0.5);
        assert_eq!(f32::from_le_bytes(out_51[4..8].try_into().unwrap()), -0.5);
        assert!(out_51[8..24].iter().all(|&b| b == 0), "surround channels must be zeroed");

        // 24-bit in 32-bit PCM container (common on USB DACs): clamping + MSB alignment.
        let mix_24in32 = DeviceMixInfo {
            sample_rate: 96_000,
            channels: 2,
            bits_per_sample: 32,
            block_align: 8,
            layout: SampleLayout::I32 { valid_bits: 24 },
        };
        let mut out_32 = vec![0u8; frames.len() * mix_24in32.block_align];
        write_stereo_to_device_buffer(&frames, mix_24in32, &mut out_32);
        let l1 = i32::from_le_bytes(out_32[8..12].try_into().unwrap());
        let r1 = i32::from_le_bytes(out_32[12..16].try_into().unwrap());
        assert_eq!(l1, 8_388_607 << 8);
        assert_eq!(r1, (-8_388_607) << 8);
        assert_eq!(l1 & 0xFF, 0, "low 8 bits must be zero for 24-in-32 PCM");

        // 16-bit PCM stereo.
        let mix_16 = DeviceMixInfo {
            sample_rate: 44_100,
            channels: 2,
            bits_per_sample: 16,
            block_align: 4,
            layout: SampleLayout::I16,
        };
        let mut out_16 = vec![0u8; frames.len() * mix_16.block_align];
        write_stereo_to_device_buffer(&frames, mix_16, &mut out_16);
        assert_eq!(i16::from_le_bytes(out_16[4..6].try_into().unwrap()), 32767);
        assert_eq!(i16::from_le_bytes(out_16[6..8].try_into().unwrap()), -32767);
    }
}
