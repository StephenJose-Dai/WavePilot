//! Windows endpoint fallback for sessions where WebView2 exposes no local input.
//! Enumeration never opens a stream. Each PTT has a unique ID. A missing read
//! request, window teardown or disconnect releases the endpoint on its COM thread.
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Mutex,
    },
    time::{Duration, Instant},
};
use windows::{
    core::Result as WinResult,
    Win32::{
        Devices::FunctionDiscovery::PKEY_Device_FriendlyName,
        Media::Audio::*,
        System::Com::{
            StructuredStorage::{PropVariantClear, PropVariantToString},
            *,
        },
    },
};

struct Apartment;
impl Apartment {
    fn init() -> WinResult<Self> {
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        }
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

fn endpoints() -> WinResult<IMMDeviceCollection> {
    unsafe {
        let api: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        api.EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE)
    }
}
fn identity(d: &IMMDevice) -> WinResult<(String, String)> {
    unsafe {
        let ptr = d.GetId()?;
        let id = ptr.to_string();
        CoTaskMemFree(Some(ptr.0.cast()));
        let mut value = d
            .OpenPropertyStore(STGM_READ)?
            .GetValue(&PKEY_Device_FriendlyName)?;
        let mut buf = [0u16; 512];
        let converted = PropVariantToString(&value, &mut buf);
        PropVariantClear(&mut value)?;
        converted?;
        Ok((
            id?,
            String::from_utf16_lossy(&buf[..buf.iter().position(|v| *v == 0).unwrap_or(buf.len())]),
        ))
    }
}
fn enumerate() -> WinResult<serde_json::Value> {
    let _com = Apartment::init()?;
    let devices = endpoints()?;
    let mut items = vec![];
    for i in 0..unsafe { devices.GetCount()? } {
        if let Ok((id, label)) = unsafe { devices.Item(i) }.and_then(|d| identity(&d)) {
            items.push(serde_json::json!({"deviceId":format!("wasapi:{id}"),"label":label}));
        }
    }
    Ok(serde_json::Value::Array(items))
}

/// Prepares the default capture endpoint without starting it, so no sound is
/// read. Windows applies the microphone privacy setting at this point, for the
/// executable that is actually running, wherever it has been unpacked.
pub fn probe() -> &'static str {
    fn open() -> WinResult<()> {
        let _com = Apartment::init()?;
        unsafe {
            let api: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let device = api.GetDefaultAudioEndpoint(eCapture, eConsole)?;
            let audio: IAudioClient = device.Activate(CLSCTX_ALL, None)?;
            let format = audio.GetMixFormat()?;
            let ready = audio.Initialize(AUDCLNT_SHAREMODE_SHARED, 0, 2_000_000, 0, format, None);
            CoTaskMemFree(Some(format.cast()));
            ready
        }
    }
    let (tx, rx) = mpsc::channel();
    // A per-app system prompt may hold the call until the user answers.
    std::thread::spawn(move || tx.send(open()));
    match rx.recv_timeout(Duration::from_secs(90)) {
        Ok(Ok(())) => "granted",
        Ok(Err(e)) => match e.code().0 as u32 {
            0x80070005 => "denied",
            0x80070490 => "nodevice", // ERROR_NOT_FOUND: no capture endpoint
            _ => "unknown",
        },
        Err(_) => "unknown",
    }
}

type Reply = mpsc::Sender<Result<Vec<i16>, String>>;
struct Active {
    id: String,
    request: mpsc::Sender<Reply>,
    cancelled: Arc<AtomicBool>,
}
impl Drop for Active {
    fn drop(&mut self) {
        self.cancelled.store(true, Ordering::Release);
    }
}
static ACTIVE: Mutex<Option<Active>> = Mutex::new(None);

pub fn stop(id: Option<&str>) {
    if let Ok(mut active) = ACTIVE.lock() {
        if id.is_none() || active.as_ref().map(|a| a.id.as_str()) == id {
            *active = None;
        }
    }
}

struct Stream {
    audio: IAudioClient,
    source: IAudioCaptureClient,
    data: VecDeque<i16>,
}
impl Drop for Stream {
    fn drop(&mut self) {
        unsafe {
            let _ = self.audio.Stop();
        }
    }
}
impl Stream {
    fn open(device: &str, cancelled: &AtomicBool) -> WinResult<Self> {
        // Resolve only an active capture endpoint; no default alias or loopback.
        let devices = endpoints()?;
        unsafe {
            let mut chosen = None;
            for i in 0..devices.GetCount()? {
                if let Ok(d) = devices.Item(i) {
                    if identity(&d).is_ok_and(|(key, _)| key == device) {
                        chosen = Some(d);
                        break;
                    }
                }
            }
            let d = chosen.ok_or_else(|| {
                windows::core::Error::new(
                    windows::Win32::Foundation::E_INVALIDARG,
                    "主机输入设备已移除，请刷新",
                )
            })?;
            let audio: IAudioClient = d.Activate(CLSCTX_ALL, None)?;
            let format = WAVEFORMATEX {
                wFormatTag: 1,
                nChannels: 1,
                nSamplesPerSec: 8000,
                nAvgBytesPerSec: 16000,
                nBlockAlign: 2,
                wBitsPerSample: 16,
                cbSize: 0,
            };
            audio.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                2_000_000,
                0,
                &format,
                None,
            )?;
            let source = audio.GetService()?;
            if cancelled.load(Ordering::Acquire) {
                return Err(windows::Win32::Foundation::E_ABORT.into());
            }
            audio.Start()?;
            Ok(Self {
                audio,
                source,
                data: VecDeque::with_capacity(2048),
            })
        }
    }
    fn frame(&mut self, cancelled: &AtomicBool) -> WinResult<Vec<i16>> {
        let start = Instant::now();
        while self.data.len() < 480 {
            if cancelled.load(Ordering::Acquire) {
                return Err(windows::Win32::Foundation::E_ABORT.into());
            }
            if start.elapsed() > Duration::from_millis(750) {
                return Err(windows::core::Error::new(
                    windows::Win32::Foundation::E_FAIL,
                    "主机麦克风未返回音频",
                ));
            }
            unsafe {
                if self.source.GetNextPacketSize()? == 0 {
                    std::thread::sleep(Duration::from_millis(4));
                    continue;
                }
                let (mut data, mut frames, mut flags) = (std::ptr::null_mut(), 0u32, 0u32);
                self.source
                    .GetBuffer(&mut data, &mut frames, &mut flags, None, None)?;
                // Shared mono PCM16. A silent packet need not have a data pointer.
                if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 || data.is_null() {
                    self.data.resize(self.data.len() + frames as usize, 0);
                } else {
                    let bytes = std::slice::from_raw_parts(data.cast_const(), frames as usize * 2);
                    self.data.extend(
                        bytes
                            .chunks_exact(2)
                            .map(|b| i16::from_le_bytes([b[0], b[1]])),
                    );
                }
                self.source.ReleaseBuffer(frames)?;
            }
        }
        Ok(self.data.drain(..480).collect())
    }
}
fn worker(device: String, requests: mpsc::Receiver<Reply>, cancelled: Arc<AtomicBool>) {
    let Ok(first) = requests.recv() else { return };
    let _com = match Apartment::init() {
        Ok(a) => a,
        Err(e) => {
            let _ = first.send(Err(e.to_string()));
            return;
        }
    };
    let mut mic = match Stream::open(&device, &cancelled) {
        Ok(s) => s,
        Err(e) => {
            let _ = first.send(Err(e.to_string()));
            return;
        }
    };
    let mut reply = first;
    loop {
        let result = mic.frame(&cancelled).map_err(|e| e.to_string());
        let failed = result.is_err();
        if reply.send(result).is_err() || failed {
            break;
        }
        match requests.recv_timeout(Duration::from_millis(750)) {
            Ok(next) => reply = next,
            Err(_) => break,
        }
    }
}
pub fn action(op: String, id: String, device: String) -> Result<serde_json::Value, String> {
    if op == "list" {
        return std::thread::spawn(enumerate)
            .join()
            .map_err(|_| "输入设备检测失败")?
            .map_err(|e| e.to_string());
    }
    if id.is_empty() || id.len() > 128 {
        return Err("无效采音会话".into());
    }
    if op == "stop" {
        stop(Some(&id));
        return Ok(serde_json::Value::Null);
    }
    let (tx, rx) = mpsc::channel();
    {
        let mut active = ACTIVE.lock().map_err(|_| "输入设备繁忙")?;
        if op == "start" {
            let device = device.strip_prefix("wasapi:").ok_or("无效设备")?.to_owned();
            let (request, requests) = mpsc::channel();
            let cancelled = Arc::new(AtomicBool::new(false));
            let signal = cancelled.clone();
            std::thread::Builder::new()
                .name("WavePilot WASAPI".into())
                .spawn(move || worker(device, requests, signal))
                .map_err(|e| e.to_string())?;
            *active = Some(Active {
                id: id.clone(),
                request,
                cancelled,
            });
        } else if op != "read" {
            return Err("无效录音操作".into());
        }
        active
            .as_ref()
            .filter(|x| x.id == id)
            .ok_or("输入设备已关闭")?
            .request
            .send(tx)
            .map_err(|_| "录音流已结束")?;
    }
    let samples = rx
        .recv_timeout(Duration::from_secs(3))
        .map_err(|_| "主机麦克风未就绪")??;
    Ok(serde_json::json!(samples))
}
