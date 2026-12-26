// The gateway is compiled out on platforms without cable support; only the commands remain.
#![cfg_attr(not(any(windows, target_os = "macos", target_os = "linux")), allow(dead_code))]
//! Handheld on an audio cable, used as a radio hotspot.
//!
//! Received audio from the cabled radio is sent to the connected DMR talkgroup,
//! network speech is played into the radio while its PTT is held. The gateway
//! runs on its own thread and not in the web view, which the system slows down
//! or suspends once the window is minimised.
use serde::{Deserialize, Serialize};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const FRAME: usize = 480; // 60 ms at 8 kHz
const HOLD: Duration = Duration::from_millis(600);

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Params {
    pub threshold: f32, // dBFS
    pub hang: u64,      // ms
    pub lead: u64,
    pub tail: u64,
    pub limit: u64, // s
    pub input_gain: f32,
    pub output_gain: f32,
    pub slot: u8,
    pub private: bool,
    pub transmit: bool,
    pub position: Option<[f64; 3]>,
}
impl Params {
    fn check(&self) -> Result<(), String> {
        let ok = (-80. ..=0.).contains(&self.threshold)
            && (200..=5000).contains(&self.hang)
            && self.lead <= 2000
            && self.tail <= 2000
            && (10..=600).contains(&self.limit)
            && (0. ..=8.).contains(&self.input_gain)
            && (0. ..=8.).contains(&self.output_gain)
            && (1..=2).contains(&self.slot);
        ok.then_some(()).ok_or_else(|| "手台热点参数超出范围".into())
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Idle,
    /// The radio is receiving somebody. Its audio goes to the network.
    Uplink,
    /// Network speech is going out over the radio.
    Downlink,
}
#[derive(Debug, PartialEq)]
pub enum Event {
    Open,
    Close(&'static str),
}

fn level(pcm: &[i16]) -> f32 {
    let power = pcm.iter().map(|&s| (s as f64).powi(2)).sum::<f64>() / pcm.len().max(1) as f64;
    (10. * (power / 32768f64.powi(2)).max(1e-9).log10()) as f32
}
fn scale(sample: i16, gain: f32) -> i16 {
    (sample as f32 * gain).clamp(-32768., 32767.) as i16
}

/// Half-duplex control without any device access.
pub struct Core {
    pub mode: Mode,
    pub level: f32,
    pub open: bool,
    before: VecDeque<Vec<i16>>,
    since: Instant,
    loud: Instant,
    hold: Option<Instant>,
    locked: bool, // wait for the carrier to drop
    queue: VecDeque<i16>,
    heard: Option<Instant>,
    tail: Option<Instant>,
    silenced: bool, // time limit reached, wait for the network call to end
}
impl Core {
    pub fn new(now: Instant) -> Self {
        Self { mode: Mode::Idle, level: -90., open: false, before: VecDeque::new(), since: now, loud: now,
            hold: None, locked: false, queue: VecDeque::new(), heard: None, tail: None, silenced: false }
    }
    pub fn ptt(&self) -> bool {
        self.mode == Mode::Downlink
    }
    /// One 60 ms block from the radio. `carrier` is the squelch line, if wired.
    /// `busy` blocks the uplink: not connected, or the PC microphone is in use.
    pub fn capture(&mut self, pcm: &[i16], carrier: Option<bool>, busy: bool, p: &Params, now: Instant)
        -> (Vec<Vec<i16>>, Option<Event>) {
        self.level = level(pcm);
        let quiet_before = !self.open;
        self.open = carrier.unwrap_or(self.level >= p.threshold);
        let none = (vec![], None);
        if self.mode == Mode::Downlink || self.hold.is_some_and(|t| now < t) {
            // Our own transmission and its squelch tail.
            self.before.clear();
            return none;
        }
        self.hold = None;
        if self.locked {
            self.locked = self.open;
            self.before.clear();
            return none;
        }
        let pcm: Vec<i16> = pcm.iter().map(|&s| scale(s, p.input_gain)).collect();
        if self.mode == Mode::Uplink {
            if self.open { self.loud = now; }
            let reason = if busy || !p.transmit { "发射已被占用或关闭" }
                else if now - self.since >= Duration::from_secs(p.limit) { "达到单次发射时限" }
                else if now - self.loud > Duration::from_millis(p.hang) { "" }
                else { return (vec![pcm], None) };
            self.mode = Mode::Idle;
            self.locked = self.open;
            return (vec![], Some(Event::Close(reason)));
        }
        if self.before.len() == 3 { self.before.pop_front(); }
        self.before.push_back(pcm);
        // A click fills one block. Voice detection wants two in a row.
        // A squelch line is definite. The buffered start is not lost either way.
        if self.open && (carrier.is_some() || !quiet_before) && !busy && p.transmit {
            self.mode = Mode::Uplink;
            self.since = now;
            self.loud = now;
            return (self.before.drain(..).collect(), Some(Event::Open));
        }
        none
    }
    /// End the current uplink. It stays closed until the carrier has dropped.
    pub fn interrupt(&mut self) -> Option<Event> {
        (self.mode == Mode::Uplink).then(|| {
            self.mode = Mode::Idle;
            self.locked = true;
            Event::Close("已手动结束")
        })
    }
    pub fn network(&mut self, pcm: &[i16], p: &Params, now: Instant) {
        self.heard = Some(now);
        if self.mode == Mode::Uplink || self.silenced { return; }
        self.queue.extend(pcm.iter().map(|&s| scale(s, p.output_gain)));
        // A stall must not turn into a growing delay.
        while self.queue.len() > 16000 { self.queue.pop_front(); }
        if self.mode == Mode::Idle {
            self.mode = Mode::Downlink;
            self.since = now;
        }
        self.tail = None;
    }
    /// Samples to hand to the output device. `pending` is what it still holds.
    pub fn play(&mut self, room: usize, pending: usize, p: &Params, now: Instant) -> Vec<i16> {
        if self.silenced && self.heard.is_none_or(|t| now - t > Duration::from_secs(1)) {
            self.silenced = false;
        }
        if self.mode != Mode::Downlink { return vec![]; }
        if now - self.since >= Duration::from_secs(p.limit) {
            // Protects the handheld, whatever the network does.
            self.queue.clear();
            self.silenced = true;
            self.release(now);
            return vec![];
        }
        if now - self.since < Duration::from_millis(p.lead) { return vec![]; }
        let n = room.min(self.queue.len());
        let out: Vec<i16> = self.queue.drain(..n).collect();
        if out.is_empty() && pending == 0 && self.heard.is_none_or(|t| now - t > Duration::from_millis(400)) {
            let from = *self.tail.get_or_insert(now);
            if now - from >= Duration::from_millis(p.tail) { self.release(now); }
        }
        out
    }
    fn release(&mut self, now: Instant) {
        self.mode = Mode::Idle;
        self.tail = None;
        self.before.clear();
        self.hold = Some(now + HOLD);
    }
}

/// Sound cards run at 44.1 or 48 kHz. The filter removes what 8 kHz cannot carry.
/// Low-pass weights around a point `offset` samples after the middle tap.
fn kernel(half: usize, cut: f32, offset: f32) -> Vec<f32> {
    use std::f32::consts::PI;
    let k: Vec<f32> = (0..2 * half).map(|i| {
        let x = i as f32 - half as f32 + 1. - offset;
        if x.abs() >= half as f32 { return 0.; }
        let sinc = if x.abs() < 1e-6 { cut } else { (PI * cut * x).sin() / (PI * x) };
        sinc * (0.5 + 0.5 * (PI * x / half as f32).cos())
    }).collect();
    let sum: f32 = k.iter().sum();
    k.into_iter().map(|v| v / sum).collect()
}
pub struct Down { rate: u32, phase: u32, kernels: Vec<Vec<f32>>, seen: VecDeque<f32> }
impl Down {
    pub fn new(rate: u32) -> Self {
        let half = (12 * rate.max(8000)).div_ceil(8000) as usize;
        let cut = (7300. / rate as f32).min(1.);
        Self { rate, phase: 0, kernels: (0..=32).map(|p| kernel(half, cut, p as f32 / 32.)).collect(), seen: vec![0.; 2 * half].into() }
    }
    pub fn push(&mut self, sample: f32) -> Option<i16> {
        self.seen.pop_front();
        self.seen.push_back(sample);
        self.phase += 8000;
        if self.phase < self.rate { return None; }
        self.phase -= self.rate;
        // The output falls between two inputs, `phase` after the wanted instant.
        let late = self.phase as f32 / 8000.;
        let k = &self.kernels[((1. - late.min(1.)) * 32.).round() as usize];
        let v: f32 = self.seen.iter().zip(k).map(|(a, b)| a * b).sum();
        Some((v * 32767.).clamp(-32768., 32767.) as i16)
    }
}
pub struct Up { rate: u32, phase: u32, kernels: Vec<Vec<f32>>, seen: VecDeque<f32> }
impl Up {
    pub fn new(rate: u32) -> Self {
        Self { rate, phase: 0, kernels: (0..=64).map(|p| kernel(8, 0.94, p as f32 / 64.)).collect(), seen: vec![0.; 16].into() }
    }
    pub fn pull(&mut self, mut next: impl FnMut() -> Option<i16>) -> f32 {
        self.phase += 8000;
        while self.phase >= self.rate {
            self.phase -= self.rate;
            self.seen.pop_front();
            self.seen.push_back(next().unwrap_or(0) as f32 / 32768.);
        }
        let at = self.phase as f32 / self.rate as f32 * 64.;
        let (p, f) = (at as usize, at.fract());
        self.seen.iter().zip(self.kernels[p].iter().zip(&self.kernels[p + 1])).map(|(x, (a, b))| x * (a + (b - a) * f)).sum()
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Setup {
    pub input: String,
    pub output: String,
    pub port: String,
    pub key: String,     // dtr, rts or vox
    pub squelch: String, // vox, cts, dsr or cd
    pub params: Params,
}

/// Names and permissions that only matter on Linux.
#[cfg(target_os = "linux")]
mod linux {
    /// Keeps one entry per sound card out of the dozens ALSA offers and names it by
    /// card, since the number changes when the cable is plugged in again.
    pub fn card_id(id: &str, card: impl Fn(&str) -> Option<String>) -> Option<String> {
        const UNUSED: [&str; 11] = ["null", "lavrate", "samplerate", "speexrate", "speex", "jack", "oss", "upmix", "vdownmix", "usbstream", "sysdefault"];
        let pcm = id.strip_prefix("alsa:")?;
        if let Some((number, device)) = pcm.strip_prefix("plughw:CARD=").and_then(|r| r.split_once(",DEV=")) {
            // The named twin is skipped, it does not tell inputs from outputs.
            if number.parse::<u32>().is_err() { return None; }
            let name = card(number).map(|n| n.trim().to_owned()).filter(|n| !n.is_empty()).unwrap_or(number.to_owned());
            return Some(format!("alsa:plughw:CARD={name},DEV={device}"));
        }
        (!pcm.contains("CARD=") && !UNUSED.contains(&pcm)).then(|| id.to_owned())
    }
    /// The /dev/serial/by-id link stays the same, ttyACM0 may become ttyACM1.
    pub fn stable_port(links: &str, port: &str) -> String {
        let target = std::fs::canonicalize(port).ok();
        std::fs::read_dir(links).into_iter().flatten().flatten().map(|e| e.path())
            .find(|p| target.is_some() && std::fs::canonicalize(p).ok() == target)
            .map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| port.to_owned())
    }
    pub fn group(gid: u32, table: &str) -> Option<&str> {
        table.lines().find_map(|l| {
            let mut f = l.split(':');
            let name = f.next()?;
            (f.nth(1)?.parse() == Ok(gid)).then_some(name)
        })
    }
    pub fn port_denied(port: &str) -> String {
        use std::os::unix::fs::MetadataExt;
        let table = std::fs::read_to_string("/etc/group").unwrap_or_default();
        // dialout on Debian and Fedora, uucp on Arch.
        let owner = std::fs::metadata(port).ok().and_then(|m| group(m.gid(), &table)).filter(|g| *g != "root");
        match owner {
            Some(g) => format!("当前用户无权使用串口。请在终端执行 sudo usermod -aG {g} $USER，然后注销并重新登录"),
            None => format!("当前用户无权使用串口 {port}，请检查该设备的权限"),
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn one_stable_entry_per_sound_card() {
            let card = |n: &str| (n == "1").then(|| "AllInOneCable\n".to_owned());
            assert_eq!(card_id("alsa:plughw:CARD=1,DEV=0", card).unwrap(), "alsa:plughw:CARD=AllInOneCable,DEV=0");
            assert_eq!(card_id("alsa:plughw:CARD=7,DEV=0", card).unwrap(), "alsa:plughw:CARD=7,DEV=0");
            for id in ["alsa:default", "alsa:pipewire", "alsa:pulse", "alsa:myradio"] { assert_eq!(card_id(id, card).unwrap(), id); }
            for id in ["alsa:null", "alsa:upmix", "alsa:hw:CARD=1,DEV=0", "alsa:plughw:CARD=AllInOneCable,DEV=0",
                "alsa:sysdefault:CARD=PCH", "alsa:front:CARD=PCH,DEV=0", "alsa:hdmi:CARD=PCH,DEV=1"] { assert_eq!(card_id(id, card), None, "{id}"); }
        }
        #[test]
        fn serial_ports_keep_their_name_and_explain_denied_access() {
            let dir = std::env::temp_dir().join(format!("wp-ports-{}", std::process::id()));
            let links = dir.join("by-id");
            std::fs::create_dir_all(&links).unwrap();
            let port = dir.join("ttyACM0");
            std::fs::write(&port, "").unwrap();
            let link = links.join("usb-AIOC_All-In-One-Cable-if04");
            std::os::unix::fs::symlink(&port, &link).unwrap();
            assert_eq!(stable_port(links.to_str().unwrap(), port.to_str().unwrap()), link.to_str().unwrap());
            assert_eq!(stable_port("/nonexistent", "/dev/ttyS0"), "/dev/ttyS0");
            std::fs::remove_dir_all(dir).unwrap();
            let table = "root:x:0:\ndialout:x:20:me\nuucp:x:986:\n";
            assert_eq!(group(20, table), Some("dialout"));
            assert_eq!(group(986, table), Some("uucp"));
            assert_eq!(group(5, table), None);
        }
    }
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod device {
    use super::*;
    use crate::protocol::dmr_audio::Input;
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use serde_json::{json, Value};
    use std::sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex, MutexGuard};

    fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
        m.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub struct Shared {
        params: Mutex<Params>,
        stop: AtomicBool,
        interrupt: AtomicBool,
        test: AtomicBool,
    }
    struct Running { shared: Arc<Shared>, thread: std::thread::JoinHandle<()> }
    #[derive(Default)]
    struct Network { link: Option<Arc<Mutex<Input>>>, speech: Vec<Vec<i16>>, microphone: Option<Instant> }
    static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
    static NETWORK: Mutex<Network> = Mutex::new(Network { link: None, speech: vec![], microphone: None });

    pub fn online(link: Arc<Mutex<Input>>) { lock(&NETWORK).link = Some(link); }
    pub fn offline(link: &Arc<Mutex<Input>>) {
        let mut n = lock(&NETWORK);
        if n.link.as_ref().is_some_and(|l| Arc::ptr_eq(l, link)) { n.link = None; }
    }
    pub fn speech(samples: &Value) {
        if lock(&RUNNING).is_none() { return; }
        let Some(list) = samples.as_array() else { return };
        let pcm = list.iter().map(|v| v.as_i64().unwrap_or(0) as i16).collect();
        let mut n = lock(&NETWORK);
        if n.speech.len() < 40 { n.speech.push(pcm); }
    }
    pub fn microphone() { lock(&NETWORK).microphone = Some(Instant::now()); }

    #[cfg(not(target_os = "linux"))]
    fn device_id(d: &cpal::Device) -> Option<String> { Some(d.id().ok()?.to_string()) }
    #[cfg(target_os = "linux")]
    fn device_id(d: &cpal::Device) -> Option<String> {
        super::linux::card_id(&d.id().ok()?.to_string(), |n| std::fs::read_to_string(format!("/sys/class/sound/card{n}/id")).ok())
    }
    fn name(d: &cpal::Device) -> Option<(String, String)> {
        Some((device_id(d)?, d.description().ok()?.name().to_owned()))
    }
    pub fn ports() -> Vec<Value> {
        // The library panics where a sandbox hides this folder.
        let visible = !cfg!(target_os = "linux") || std::path::Path::new("/sys/class/tty").is_dir();
        let mut found = if visible { serialport::available_ports().unwrap_or_default() } else { vec![] };
        // Cables first, built-in ports of the mainboard last.
        found.sort_by_key(|p| !matches!(p.port_type, serialport::SerialPortType::UsbPort(_)));
        found.into_iter().map(|p| {
            let label = match &p.port_type {
                serialport::SerialPortType::UsbPort(u) => u.product.clone().unwrap_or_else(|| "USB".into()),
                serialport::SerialPortType::BluetoothPort => "蓝牙".into(),
                _ => String::new(),
            };
            #[cfg(target_os = "linux")]
            return json!({"id":super::linux::stable_port("/dev/serial/by-id", &p.port_name),"name":p.port_name,"label":label});
            #[cfg(not(target_os = "linux"))]
            json!({"id":p.port_name,"label":label})
        }).collect()
    }
    pub fn list() -> Value {
        let host = cpal::default_host();
        let rows = |it: Vec<cpal::Device>| it.iter().filter_map(name)
            .map(|(id, label)| json!({"id":id,"label":label})).collect::<Vec<_>>();
        let inputs = host.input_devices().map(|d| rows(d.collect())).unwrap_or_default();
        let outputs = host.output_devices().map(|d| rows(d.collect())).unwrap_or_default();
        json!({"inputs":inputs,"outputs":outputs,"ports":ports()})
    }
    fn find(devices: impl Iterator<Item = cpal::Device>, id: &str, what: &str) -> Result<cpal::Device, String> {
        devices.into_iter().find(|d| device_id(d).as_deref() == Some(id))
            .ok_or_else(|| format!("找不到所选的{what}，请重新插好数据线并刷新"))
    }
    fn failure(e: &cpal::Error) -> Option<String> {
        use cpal::ErrorKind::*;
        match e.kind() {
            DeviceChanged | Xrun | RealtimeDenied => None,
            #[cfg(target_os = "linux")]
            PermissionDenied => Some("系统拒绝访问声卡，请把当前用户加入 audio 组后重新登录".into()),
            #[cfg(target_os = "linux")]
            DeviceBusy => Some("声卡正被其他程序占用。请在系统声音设置中换用其他默认设备，或把这块声卡的配置设为「关」".into()),
            #[cfg(not(target_os = "linux"))]
            PermissionDenied => Some("系统拒绝了录音请求，请在系统隐私设置中允许 WavePilot 使用麦克风".into()),
            DeviceNotAvailable | StreamInvalidated => Some("音频设备已断开，请检查数据线".into()),
            #[cfg(not(target_os = "linux"))]
            DeviceBusy => Some("音频设备正被其他程序占用".into()),
            _ => Some(format!("音频设备异常：{e}")),
        }
    }
    type Ring = Arc<Mutex<VecDeque<i16>>>;
    type Fault = Arc<Mutex<Option<String>>>;
    macro_rules! by_format {
        ($format:expr, $build:ident ( $($arg:expr),* )) => {
            match $format {
                cpal::SampleFormat::F32 => $build::<f32>($($arg),*),
                cpal::SampleFormat::I16 => $build::<i16>($($arg),*),
                cpal::SampleFormat::U16 => $build::<u16>($($arg),*),
                cpal::SampleFormat::I32 => $build::<i32>($($arg),*),
                other => Err(format!("不支持的音频格式 {other}")),
            }
        };
    }
    fn on_error(fault: Fault) -> impl FnMut(cpal::Error) + Send + 'static {
        move |e| if let Some(text) = failure(&e) { lock(&fault).get_or_insert(text); }
    }
    fn input<T: cpal::SizedSample>(d: &cpal::Device, c: cpal::StreamConfig, ring: Ring, fault: Fault) -> Result<cpal::Stream, String>
    where f32: cpal::FromSample<T> {
        let (channels, mut down) = (c.channels.max(1) as usize, Down::new(c.sample_rate));
        d.build_input_stream(c, move |data: &[T], _: &_| {
            let mut ring = lock(&ring);
            for frame in data.chunks(channels) {
                // Cables often feed only one side of a stereo device. Adding keeps
                // the level, averaging would halve it.
                let sum: f32 = frame.iter().map(|&s| <f32 as cpal::FromSample<T>>::from_sample_(s)).sum();
                if let Some(v) = down.push(sum) { ring.push_back(v); }
            }
            while ring.len() > 8000 { ring.pop_front(); }
        }, on_error(fault), None).map_err(|e| failure(&e).unwrap_or_else(|| e.to_string()))
    }
    fn output<T: cpal::SizedSample + cpal::FromSample<f32>>(d: &cpal::Device, c: cpal::StreamConfig, ring: Ring, fault: Fault) -> Result<cpal::Stream, String> {
        let (channels, mut up) = (c.channels.max(1) as usize, Up::new(c.sample_rate));
        d.build_output_stream(c, move |data: &mut [T], _: &_| {
            let mut ring = lock(&ring);
            for frame in data.chunks_mut(channels) {
                frame.fill(T::from_sample_(up.pull(|| ring.pop_front())));
            }
        }, on_error(fault), None).map_err(|e| failure(&e).unwrap_or_else(|| e.to_string()))
    }

    pub fn port_failure(port: &str, e: &serialport::Error) -> String {
        #[cfg(target_os = "linux")]
        if matches!(e.kind(), serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied)) {
            return super::linux::port_denied(port);
        }
        format!("无法打开串口 {port}：{e}")
    }

    /// The format to open. ALSA reports no default, only everything it can convert to.
    #[cfg(not(target_os = "linux"))]
    fn config(d: &cpal::Device, capture: bool) -> Result<cpal::SupportedStreamConfig, cpal::Error> {
        if capture { d.default_input_config() } else { d.default_output_config() }
    }
    #[cfg(target_os = "linux")]
    fn config(d: &cpal::Device, capture: bool) -> Result<cpal::SupportedStreamConfig, cpal::Error> {
        let ranges = |d: &cpal::Device| -> Result<Vec<cpal::SupportedStreamConfigRange>, cpal::Error> {
            Ok(if capture { d.supported_input_configs()?.collect() } else { d.supported_output_configs()?.collect() })
        };
        let all = ranges(d)?;
        // A mono cable opened in stereo arrives twice, and adding the sides would
        // double its level. Ask the hardware how many channels it really has.
        let id = d.id()?.to_string();
        let native = id.strip_prefix("alsa:plughw:").and_then(|rest| {
            let hardware = format!("alsa:hw:{rest}");
            let raw = cpal::default_host().devices().ok()?.find(|d| d.id().is_ok_and(|v| v.to_string() == hardware))?;
            ranges(&raw).ok()?.iter().map(|r| r.channels()).min()
        }).unwrap_or(1);
        let mut picked: Option<cpal::SupportedStreamConfig> = None;
        for r in all.iter().filter(|r| r.channels() == native) {
            let rate = 48000.clamp(r.min_sample_rate(), r.max_sample_rate());
            let known = [cpal::SampleFormat::I16, cpal::SampleFormat::F32, cpal::SampleFormat::I32];
            let rank = |f| known.iter().position(|k| *k == f).unwrap_or(9);
            if picked.as_ref().is_none_or(|p| rank(r.sample_format()) < rank(p.sample_format())) {
                picked = r.try_with_sample_rate(rate);
            }
        }
        match picked {
            Some(p) => Ok(p),
            None if capture => d.default_input_config(),
            None => d.default_output_config(),
        }
    }
    /// ALSA may otherwise buffer more than a second and the PTT would drop too early.
    fn stream(c: &cpal::SupportedStreamConfig) -> cpal::StreamConfig {
        #[allow(unused_mut)]
        let mut s = c.config();
        #[cfg(target_os = "linux")]
        if let cpal::SupportedBufferSize::Range { min, max } = c.buffer_size() {
            s.buffer_size = cpal::BufferSize::Fixed((c.sample_rate() / 25).clamp(*min, *max));
        }
        s
    }

    /// Both lines low is idle. AIOC wants DTR high with RTS low, most other
    /// cables use a single line. Dropping it always releases the radio.
    struct Line { port: Option<Box<dyn serialport::SerialPort>>, key: String, squelch: String, on: bool }
    impl Line {
        fn open(s: &Setup) -> Result<Self, String> {
            let wired = s.key != "vox" || s.squelch != "vox";
            let port = if wired {
                if s.port.is_empty() { return Err("请选择数据线的串口".into()); }
                let mut p = serialport::new(&s.port, 9600).dtr_on_open(false).timeout(Duration::from_millis(50)).open()
                    .map_err(|e| port_failure(&s.port, &e))?;
                p.write_data_terminal_ready(false).and_then(|_| p.write_request_to_send(false))
                    .map_err(|e| format!("无法控制串口 {}：{e}", s.port))?;
                Some(p)
            } else { None };
            Ok(Self { port, key: s.key.clone(), squelch: s.squelch.clone(), on: false })
        }
        fn set(&mut self, on: bool) -> Result<(), String> {
            if self.on == on { return Ok(()); }
            if let Some(p) = &mut self.port {
                match self.key.as_str() {
                    "dtr" => p.write_data_terminal_ready(on),
                    "rts" => p.write_request_to_send(on),
                    _ => Ok(()),
                }.map_err(|e| format!("PTT 控制失败，请检查数据线：{e}"))?;
            }
            self.on = on;
            Ok(())
        }
        fn carrier(&mut self) -> Result<Option<bool>, String> {
            let Some(p) = &mut self.port else { return Ok(None) };
            match self.squelch.as_str() {
                "cts" => p.read_clear_to_send().map(Some),
                "dsr" => p.read_data_set_ready().map(Some),
                "cd" => p.read_carrier_detect().map(Some),
                _ => Ok(None),
            }.map_err(|e| format!("无法读取静噪信号，请检查数据线：{e}"))
        }
    }
    impl Drop for Line {
        fn drop(&mut self) {
            if let Some(p) = &mut self.port {
                let _ = p.write_data_terminal_ready(false);
                let _ = p.write_request_to_send(false);
            }
        }
    }

    pub fn work(s: &Setup, shared: &Shared, ready: impl FnOnce(), emit: &dyn Fn(Value)) -> Result<(), String> {
        let host = cpal::default_host();
        let source = find(host.input_devices().map_err(|e| e.to_string())?, &s.input, "电台输入设备")?;
        let sink = find(host.output_devices().map_err(|e| e.to_string())?, &s.output, "电台输出设备")?;
        let mut line = Line::open(s)?;
        let (captured, playing) = (Ring::default(), Ring::default());
        let fault = Fault::default();
        let ic = config(&source, true).map_err(|e| failure(&e).unwrap_or_else(|| e.to_string()))?;
        let oc = config(&sink, false).map_err(|e| failure(&e).unwrap_or_else(|| e.to_string()))?;
        let instream = by_format!(ic.sample_format(), input(&source, stream(&ic), captured.clone(), fault.clone()))?;
        let outstream = by_format!(oc.sample_format(), output(&sink, stream(&oc), playing.clone(), fault.clone()))?;
        instream.play().map_err(|e| e.to_string())?;
        outstream.play().map_err(|e| e.to_string())?;
        ready();
        lock(&NETWORK).speech.clear();
        let mut core = Core::new(Instant::now());
        let (mut painted, mut arrived) = (None::<Instant>, Instant::now());
        while !shared.stop.load(Ordering::Acquire) {
            let now = Instant::now();
            if let Some(text) = lock(&fault).take() { return Err(text); }
            let p = lock(&shared.params).clone();
            if shared.interrupt.swap(false, Ordering::AcqRel) {
                if let Some(Event::Close(reason)) = core.interrupt() { emit(json!({"uplink":false,"reason":reason})); }
            }
            let (link, speech, busy) = {
                let mut n = lock(&NETWORK);
                (n.link.clone(), std::mem::take(&mut n.speech),
                    n.microphone.is_some_and(|t| now - t < Duration::from_millis(400)))
            };
            for pcm in speech { core.network(&pcm, &p, now); }
            if shared.test.swap(false, Ordering::AcqRel) {
                let tone: Vec<i16> = (0..16000).map(|i| ((i as f32 * std::f32::consts::TAU / 8.).sin() * 9000.) as i16).collect();
                core.network(&tone, &p, now);
            }
            let carrier = line.carrier()?;
            loop {
                let pcm: Vec<i16> = {
                    let mut ring = lock(&captured);
                    if ring.len() < FRAME { break; }
                    ring.drain(..FRAME).collect()
                };
                arrived = now;
                let (send, event) = core.capture(&pcm, carrier, busy || link.is_none(), &p, now);
                match event {
                    // The page must know before the first packet leaves.
                    Some(Event::Open) => emit(json!({"uplink":true})),
                    Some(Event::Close(reason)) => emit(json!({"uplink":false,"reason":reason})),
                    None => {}
                }
                if let (Some(link), false) = (&link, send.is_empty()) {
                    let mut link = lock(link);
                    link.position = p.position;
                    for pcm in send { link.push(pcm, p.slot, p.private)?; }
                }
            }
            if now - arrived > Duration::from_secs(4) { return Err("电台输入设备没有音频数据，请检查数据线".into()); }
            let pending = lock(&playing).len();
            let out = core.play(1200usize.saturating_sub(pending), pending, &p, now);
            // Key first, then speak. Release only after the last sample.
            line.set(core.ptt())?;
            lock(&playing).extend(out);
            if painted.is_none_or(|t| now - t > Duration::from_millis(200)) {
                painted = Some(now);
                emit(json!({"mode":core.mode,"level":core.level,"open":core.open,"ptt":core.ptt()}));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        line.set(false)
    }
    pub fn start(setup: Setup, emit: impl Fn(Value) + Send + 'static) -> Result<(), String> {
        setup.params.check()?;
        if !matches!(setup.key.as_str(), "dtr" | "rts" | "vox") || !matches!(setup.squelch.as_str(), "vox" | "cts" | "dsr" | "cd") {
            return Err("手台热点设置无效".into());
        }
        stop();
        crate::modem::stop();
        let shared = Arc::new(Shared { params: Mutex::new(setup.params.clone()), stop: AtomicBool::new(false),
            interrupt: AtomicBool::new(false), test: AtomicBool::new(false) });
        let (tx, rx) = std::sync::mpsc::channel();
        let own = shared.clone();
        let thread = std::thread::Builder::new().name("WavePilot rig".into()).spawn(move || {
            // Streams stay on this thread. A panic must release the PTT as well.
            let opened = tx.clone();
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(||
                work(&setup, &own, || { let _ = opened.send(Ok(())); }, &emit)))
                .unwrap_or_else(|_| Err("手台热点异常停止".into()));
            if let Err(e) = &result { let _ = tx.send(Err(e.clone())); }
            emit(json!({"stopped":true,"error":result.err()}));
        }).map_err(|e| e.to_string())?;
        // The first use may wait for the answer to a system permission prompt.
        let answer = rx.recv_timeout(Duration::from_secs(60)).unwrap_or_else(|_| Err("音频设备没有响应".into()));
        if answer.is_err() { shared.stop.store(true, Ordering::Release); return answer; }
        *lock(&RUNNING) = Some(Running { shared, thread });
        Ok(())
    }
    pub fn stop() {
        let old = lock(&RUNNING).take();
        if let Some(r) = old {
            r.shared.stop.store(true, Ordering::Release);
            let _ = r.thread.join();
        }
    }
    fn active(f: impl FnOnce(&Shared)) -> Result<(), String> {
        lock(&RUNNING).as_ref().filter(|r| !r.thread.is_finished()).map(|r| f(&r.shared)).ok_or_else(|| "手台热点未运行".into())
    }
    pub fn update(p: Params) -> Result<(), String> { p.check()?; active(|s| *lock(&s.params) = p) }
    pub fn interrupt() -> Result<(), String> { active(|s| s.interrupt.store(true, Ordering::Release)) }
    pub fn test() -> Result<(), String> { active(|s| s.test.store(true, Ordering::Release)) }

    #[cfg(test)]
    mod tests {
        use super::*;
        /// ALSA null and file plugins stand in for the cable. See tests/rig.sh.
        #[test]
        #[ignore = "needs the ALSA fixture"]
        fn audio_devices_carry_both_directions() {
            let list = list();
            let id = |key: &str, want: &str| list[key].as_array().unwrap().iter()
                .find(|d| d["id"].as_str().unwrap().ends_with(want)).unwrap_or_else(|| panic!("{list}"))["id"].as_str().unwrap().to_owned();
            let link = Arc::new(Mutex::new(Input::default()));
            online(link.clone());
            let seen = Arc::new(Mutex::new(vec![]));
            let log = seen.clone();
            let params = Params { threshold: -30., hang: 300, lead: 200, tail: 100, limit: 60, input_gain: 1., output_gain: 1.,
                slot: 2, private: false, transmit: true, position: Some([24.5, 117.6, 50.]) };
            start(Setup { input: id("inputs", "wpradio"), output: id("outputs", "wpradio"), port: String::new(),
                key: "vox".into(), squelch: "vox".into(), params }, move |v| lock(&log).push(v)).unwrap();
            std::thread::sleep(Duration::from_millis(900));
            assert!(lock(&seen).iter().any(|v| v["uplink"] == true), "{:?}", lock(&seen));
            assert_eq!(lock(&link).position, Some([24.5, 117.6, 50.]));
            interrupt().unwrap();
            std::thread::sleep(Duration::from_millis(100));
            test().unwrap();
            std::thread::sleep(Duration::from_millis(500));
            assert!(lock(&seen).iter().any(|v| v["ptt"] == true));
            offline(&link);
            stop();
            assert_eq!(lock(&seen).last().unwrap()["stopped"], true);
            assert!(test().is_err());
        }
    }
}
#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod device {
    use super::*;
    use crate::protocol::dmr_audio::Input;
    use std::sync::{Arc, Mutex};
    const NO: &str = "此平台暂不支持手台热点";
    pub fn online(_: Arc<Mutex<Input>>) {}
    pub fn offline(_: &Arc<Mutex<Input>>) {}
    pub fn speech(_: &serde_json::Value) {}
    pub fn microphone() {}
    pub fn list() -> serde_json::Value { serde_json::json!({"unsupported":true}) }
    pub fn start(_: Setup, _: impl Fn(serde_json::Value) + Send + 'static) -> Result<(), String> { Err(NO.into()) }
    pub fn stop() {}
    pub fn update(_: Params) -> Result<(), String> { Err(NO.into()) }
    pub fn interrupt() -> Result<(), String> { Err(NO.into()) }
    pub fn test() -> Result<(), String> { Err(NO.into()) }
}
pub use device::{microphone, offline, online, speech, stop};
#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
pub use device::{port_failure, ports};

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "手台热点任务异常".into())
}
#[tauri::command]
pub async fn rig_devices() -> Result<serde_json::Value, String> {
    blocking(device::list).await
}
#[tauri::command]
pub async fn rig_start(app: tauri::AppHandle, setup: Setup) -> Result<(), String> {
    use tauri::Emitter;
    blocking(move || device::start(setup, move |v| { let _ = app.emit_to("main", "rig", v); })).await?
}
#[tauri::command]
pub async fn rig_stop() -> Result<(), String> {
    blocking(device::stop).await
}
#[tauri::command]
pub fn rig_update(params: Params) -> Result<(), String> {
    device::update(params)
}
#[tauri::command]
pub fn rig_action(op: String) -> Result<(), String> {
    match op.as_str() {
        "interrupt" => device::interrupt(),
        "test" => device::test(),
        _ => Err("无效操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn params() -> Params {
        Params { threshold: -40., hang: 600, lead: 300, tail: 200, limit: 60, input_gain: 1., output_gain: 1.,
            slot: 2, private: false, transmit: true, position: None }
    }
    struct Bench { core: Core, now: Instant, p: Params, sent: usize, events: Vec<Event> }
    impl Bench {
        fn new() -> Self {
            let now = Instant::now();
            Self { core: Core::new(now), now, p: params(), sent: 0, events: vec![] }
        }
        fn frame(&mut self, amplitude: i16, carrier: Option<bool>, busy: bool) {
            self.now += Duration::from_millis(60);
            let (send, event) = self.core.capture(&vec![amplitude; FRAME], carrier, busy, &self.p, self.now);
            self.sent += send.len();
            self.events.extend(event);
        }
        fn play(&mut self) -> usize { self.core.play(1200, 0, &self.p, self.now).len() }
    }
    #[test]
    fn voice_opens_with_its_first_syllable_and_closes_after_the_hang_time() {
        let mut b = Bench::new();
        b.frame(0, None, false);
        b.frame(5000, None, false); // a click
        b.frame(0, None, false);
        assert!(b.events.is_empty());
        for _ in 0..2 { b.frame(5000, None, false); }
        assert_eq!((b.sent, b.events.as_slice()), (3, &[Event::Open][..]));
        for _ in 0..8 { b.frame(0, None, false); } // a pause for breath
        b.frame(5000, None, false);
        assert_eq!(b.core.mode, Mode::Uplink);
        for _ in 0..11 { b.frame(0, None, false); }
        assert_eq!(b.events.last(), Some(&Event::Close("")));
        assert_eq!(b.core.mode, Mode::Idle);
    }
    #[test]
    fn squelch_line_beats_noise() {
        let mut b = Bench::new();
        for _ in 0..5 { b.frame(20000, Some(false), false); }
        assert!(b.events.is_empty());
        b.frame(0, Some(true), false);
        assert_eq!(b.events, [Event::Open]);
    }
    #[test]
    fn uplink_needs_a_link_and_permission_and_ends_at_the_limit() {
        let mut b = Bench::new();
        for _ in 0..5 { b.frame(5000, None, true); }
        b.p.transmit = false;
        for _ in 0..5 { b.frame(5000, None, false); }
        assert_eq!(b.sent, 0);
        b.p.transmit = true;
        b.p.limit = 10;
        for _ in 0..400 { b.frame(5000, None, false); }
        // A stuck carrier is sent once and not again until it has dropped.
        assert_eq!(b.events, [Event::Open, Event::Close("达到单次发射时限")]);
        b.frame(0, None, false);
        for _ in 0..3 { b.frame(5000, None, false); }
        assert_eq!(b.events.last(), Some(&Event::Open));
        assert!(b.core.interrupt().is_some());
        for _ in 0..5 { b.frame(5000, None, false); }
        assert_eq!(b.core.mode, Mode::Idle);
    }
    #[test]
    fn downlink_keys_before_audio_and_ignores_its_own_echo() {
        let mut b = Bench::new();
        let (mut played, mut early) = (0, 0);
        for i in 0..20 {
            b.frame(20000, None, false);
            b.core.network(&[1000; FRAME], &b.p, b.now);
            assert!(b.core.ptt());
            let n = b.play();
            if i < 4 { early += n; }
            played += n;
        }
        assert_eq!(early, 0, "lead time");
        while b.core.ptt() { b.frame(20000, None, false); played += b.play(); }
        assert_eq!(played, 20 * FRAME, "nothing is cut off");
        for _ in 0..8 { b.frame(20000, None, false); } // squelch tail
        assert!(b.events.is_empty() && b.sent == 0);
        for _ in 0..4 { b.frame(5000, None, false); }
        assert_eq!(b.events, [Event::Open], "a waiting operator gets through afterwards");
        b.core.network(&[1000; FRAME], &b.p, b.now);
        assert!(!b.core.ptt(), "never keyed while the radio receives");
    }
    #[test]
    fn downlink_limit_protects_the_radio() {
        let mut b = Bench::new();
        b.p.limit = 10;
        let mut keyed = 0;
        for _ in 0..500 {
            b.now += Duration::from_millis(60);
            b.core.network(&[1000; FRAME], &b.p, b.now);
            b.play();
            keyed += b.core.ptt() as usize;
        }
        assert!((160..=168).contains(&keyed), "{keyed}");
        b.now += Duration::from_secs(2);
        b.play();
        b.core.network(&[1000; FRAME], &b.p, b.now);
        assert!(b.core.ptt(), "next call works again");
    }
    #[test]
    fn resampling_adds_no_false_tones() {
        let level = |v: &[f32]| (v.iter().map(|x| x * x).sum::<f32>() / v.len() as f32).sqrt();
        let tone = |f: f32, rate: u32| (0..rate).map(move |i| (i as f32 * f * std::f32::consts::TAU / rate as f32).sin() * 0.5);
        for rate in [44100, 48000] {
            for (f, low, high) in [(1000., 0.34, 0.36), (3000., 0.33, 0.36), (4700., 0., 0.004), (6500., 0., 0.004)] {
                let mut d = Down::new(rate);
                let out: Vec<f32> = tone(f, rate).filter_map(|v| d.push(v)).map(|v| v as f32 / 32768.).collect();
                assert!((low..high).contains(&level(&out[100..])), "{rate} {f} {}", level(&out[100..]));
            }
            // What remains after removing the wanted tone is the metallic image.
            let mut source = tone(2500., 8000).map(|v| (v * 32767.) as i16);
            let mut u = Up::new(rate);
            let out: Vec<f32> = (0..rate).map(|_| u.pull(|| source.next())).skip(1000).take(rate as usize / 2).collect();
            let part = |f: f32| {
                let (s, c) = out.iter().enumerate().fold((0., 0.), |(s, c), (i, v)| { let a = i as f64 * f as f64 * std::f64::consts::TAU / rate as f64; (s + *v as f64 * a.sin(), c + *v as f64 * a.cos()) });
                (s * s + c * c).sqrt() * 2. / out.len() as f64
            };
            assert!(part(2500.) > 0.47 && part(5500.) < 0.01, "{} {}", part(2500.), part(5500.));
        }
    }
    #[test]
    fn resampling_keeps_rate_and_level() {
        for rate in [44100, 48000, 16000, 8000] {
            let mut down = Down::new(rate);
            let out: Vec<i16> = (0..rate).filter_map(|i| down.push((i as f32 * 500. * std::f32::consts::TAU / rate as f32).sin() * 0.5)).collect();
            assert_eq!(out.len(), 8000);
            assert!((level(&out) + 9.).abs() < 0.3, "{}", level(&out));
            let (mut up, mut source) = (Up::new(rate), out.iter().copied());
            let back: Vec<i16> = (0..rate).map(|_| (up.pull(|| source.next()) * 32767.) as i16).collect();
            assert!((level(&back) + 9.).abs() < 0.4 && source.next().is_none());
        }
    }
    #[test]
    fn parameters_are_bounded() {
        assert!(params().check().is_ok());
        for bad in [Params { threshold: 3., ..params() }, Params { threshold: f32::NAN, ..params() }, Params { hang: 10, ..params() },
            Params { limit: 9999, ..params() }, Params { slot: 3, ..params() }, Params { output_gain: 99., ..params() }] {
            assert!(bad.check().is_err());
        }
    }
}
