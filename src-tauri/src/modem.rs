#![cfg_attr(not(any(windows, target_os = "macos", target_os = "linux")), allow(dead_code))]
//! A DMR handheld on its USB cable (OpenGD77 and similar firmware) or an MMDVM
//! board, used as the radio side. Both speak the MMDVM modem protocol.
//! A board also carries C4FM and D-STAR. The mode follows the connected server.
use crate::protocol::dmr_audio::{relay::{modes, Burst, Downlink, Locate, Relay}, Input};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::VecDeque, io::{Read, Write}, sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex, MutexGuard}, time::{Duration, Instant}};

const VERSION: u8 = 0x00;
const STATUS: u8 = 0x01;
const CONFIG: u8 = 0x02;
const MODE: u8 = 0x03;
const FREQUENCY: u8 = 0x04;
const DATA1: u8 = 0x18;
const LOST1: u8 = 0x19;
const DATA2: u8 = 0x1a;
const LOST2: u8 = 0x1b;
const ACK: u8 = 0x70;
const NAK: u8 = 0x7f;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    pub port: String,
    pub baud: u32,
    pub frequency: u32, // Hz
    pub rx_offset: i32,
    pub tx_offset: i32,
    pub power: u8, // percent
    pub rx_level: u8,
    pub tx_level: u8,
    pub tx_delay: u8, // ms
    pub tx_invert: bool,
    pub cc: u8,
    pub limit: u64, // s
    #[serde(flatten)]
    pub live: Live,
}
/// What may change while the modem runs.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Live {
    pub slot: u8,
    pub transmit: bool,
    pub locate: Locate,
    pub position: Option<[f64; 3]>,
}
impl Setup {
    fn check(&self) -> Result<(), String> {
        if self.port.is_empty() { return Err("请选择手台或热点板的串口".into()); }
        let f = self.frequency;
        let ok = matches!(f, 144_000_000..=148_000_000 | 222_000_000..=225_000_000 | 420_000_000..=450_000_000);
        if !ok { return Err("频率须在业余频段内，例如 438.800".into()); }
        // Satellite segments. The common firmware refuses them as well.
        if matches!(f, 145_800_000..=146_000_000 | 435_000_000..=438_000_000) {
            return Err("145.8–146 MHz 和 435–438 MHz 为业余卫星频段，不能用作热点".into());
        }
        let ok = matches!(self.baud, 9600..=921_600) && self.rx_offset.abs() <= 10_000 && self.tx_offset.abs() <= 10_000
            && self.power <= 100 && self.rx_level <= 100 && self.tx_level <= 100 && self.cc <= 15
            && (10..=600).contains(&self.limit) && matches!(self.live.slot, 1 | 2);
        ok.then_some(()).ok_or_else(|| "热点参数无效".into())
    }
}

#[derive(Default)]
struct Parser(Vec<u8>);
impl Parser {
    fn feed(&mut self, b: &[u8]) { self.0.extend_from_slice(b); }
    fn next(&mut self) -> Option<Vec<u8>> {
        loop {
            let start = self.0.iter().position(|&b| b == 0xe0).unwrap_or(self.0.len());
            self.0.drain(..start);
            let n = *self.0.get(1)? as usize;
            if n < 3 { self.0.drain(..1); continue; }
            if self.0.len() < n { return None; }
            return Some(self.0.drain(..n).collect());
        }
    }
}
fn frame(command: u8, data: &[u8]) -> Vec<u8> { [&[0xe0, data.len() as u8 + 3, command], data].concat() }
fn level(percent: u8) -> u8 { (percent as f32 * 2.55 + 0.5) as u8 }
fn frequency(s: &Setup, description: &str) -> Vec<u8> {
    let at = |offset: i32| ((s.frequency as i64 + offset as i64) as u32).to_le_bytes();
    let mut d = [&[0][..], &at(s.rx_offset), &at(s.tx_offset)].concat();
    // DV-Mega knows only the two frequencies.
    if !description.starts_with("DVMEGA") { d.extend([level(s.power), 0, 0, 0, 0]); }
    frame(FREQUENCY, &d)
}
/// Radio mode, its enable bit and the place of its free buffer in the status frame.
fn radio(mode: &str) -> Option<(u8, u8, usize)> {
    match mode {
        "REF" | "XRF" | "DCS" => Some((1, 1, 6)),
        "DMR" => Some((2, 2, 8)),
        "YSF" | "FCS" => Some((3, 4, 9)),
        _ => None,
    }
}
fn configuration(s: &Setup, protocol: u8, enable: u8) -> Vec<u8> {
    let (flags, delay, rx, tx) = (0x80 | (s.tx_invert as u8) << 1, s.tx_delay / 10, level(s.rx_level), level(s.tx_level));
    if protocol == 1 {
        let mut d = [0; 23];
        d[..11].copy_from_slice(&[flags, enable, delay, 0, rx, tx, s.cc, 0, 128, tx, tx]);
        d[11] = tx;
        d[13] = 128;
        d[14] = 128;
        return frame(CONFIG, &d);
    }
    let mut d = [0; 37];
    d[..11].copy_from_slice(&[flags, enable, 0, delay, 0, 128, 128, rx, tx, tx, tx]);
    d[11] = tx;
    d[26] = s.cc;
    d[28] = 128;
    frame(CONFIG, &d)
}
fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

struct Wire<'a, P> { port: &'a mut P, parser: Parser, stop: &'a AtomicBool }
impl<P: Read + Write> Wire<'_, P> {
    fn send(&mut self, b: &[u8]) -> Result<(), String> {
        self.port.write_all(b).map_err(|e| format!("设备已断开，请检查数据线：{e}"))
    }
    fn receive(&mut self) -> Result<Option<Vec<u8>>, String> {
        if let Some(f) = self.parser.next() { return Ok(Some(f)); }
        let mut b = [0; 512];
        match self.port.read(&mut b) {
            Ok(n) => self.parser.feed(&b[..n]),
            Err(e) if matches!(e.kind(), std::io::ErrorKind::TimedOut | std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted) => {}
            Err(e) => return Err(format!("设备已断开，请检查数据线：{e}")),
        }
        Ok(self.parser.next())
    }
    /// None after the timeout or when stopped.
    fn wait(&mut self, time: Duration, want: impl Fn(&[u8]) -> bool) -> Result<Option<Vec<u8>>, String> {
        let from = Instant::now();
        while from.elapsed() < time && !self.stop.load(Ordering::Acquire) {
            if let Some(f) = self.receive()?.filter(|f| want(f)) { return Ok(Some(f)); }
        }
        Ok(None)
    }
    fn ask(&mut self, b: &[u8], refused: &str) -> Result<(), String> {
        self.send(b)?;
        let command = b[2];
        // An answer may name its command. Some firmware leaves it out.
        match self.wait(Duration::from_secs(2), |f| matches!(f[2], ACK | NAK) && f.get(3).is_none_or(|c| *c == command))? {
            Some(f) if f[2] == ACK => Ok(()),
            Some(_) => Err(refused.into()),
            None => Err("设备没有响应设置，请重新插拔后再试".into()),
        }
    }
}

pub struct Shared { stop: AtomicBool, live: Mutex<Live>, interrupt: AtomicBool }
impl Shared {
    fn new(s: &Setup) -> Self {
        Self { stop: AtomicBool::new(false), live: Mutex::new(s.live.clone()), interrupt: AtomicBool::new(false) }
    }
}
#[derive(Clone)]
struct Link { input: Arc<Mutex<Input>>, mode: String, callsign: String }
static LINK: Mutex<Option<Link>> = Mutex::new(None);
pub fn online(input: Arc<Mutex<Input>>, mode: &str, callsign: &str) {
    *lock(&LINK) = Some(Link { input, mode: mode.into(), callsign: callsign.into() });
}
enum Down { Dmr(Downlink), Other(modes::Downlink) }
pub fn offline(link: &Arc<Mutex<Input>>) {
    let mut l = lock(&LINK);
    if l.as_ref().is_some_and(|l| Arc::ptr_eq(&l.input, link)) { *l = None; }
}
struct Detach;
impl Drop for Detach {
    fn drop(&mut self) {
        if let Some(l) = lock(&LINK).as_ref() { lock(&l.input).relay = None; }
    }
}

fn work<P: Read + Write>(port: &mut P, s: &Setup, shared: &Shared, ready: impl FnOnce(), emit: &dyn Fn(Value)) -> Result<(), String> {
    let mut w = Wire { port, parser: Parser::default(), stop: &shared.stop };
    // Some boards restart when the port is opened and need a few seconds.
    let mut version = None;
    for _ in 0..6 {
        w.send(&frame(VERSION, &[]))?;
        version = w.wait(Duration::from_millis(1200), |f| f[2] == VERSION && f.len() > 4)?;
        if version.is_some() || shared.stop.load(Ordering::Acquire) { break; }
    }
    if shared.stop.load(Ordering::Acquire) { return Ok(()); }
    let version = version.ok_or("设备没有回应 MMDVM 协议。请确认手台已刷 OpenGD77 等支持热点的固件，热点模式设为 MMDVM，并选对串口")?;
    let protocol = version[3];
    let text = match protocol {
        1 => &version[4..],
        2 => version.get(23..).unwrap_or_default(),
        n => return Err(format!("不支持的 MMDVM 协议版本 {n}")),
    };
    let description: String = String::from_utf8_lossy(text).split('\0').next().unwrap_or("").chars().filter(|c| !c.is_control()).collect();
    // Handheld firmware knows DMR only. Old boards do not say, but refuse what they lack.
    let able = if protocol == 2 { version[4] } else if ["OpenGD77", "RadioFoundry"].iter().any(|n| description.contains(n)) { 2 } else { 7 };
    let start = lock(&LINK).as_ref().map(|l| l.mode.clone()).filter(|m| radio(m).is_some_and(|r| r.1 & able != 0));
    let mut mode = start.unwrap_or_else(|| if able & 2 != 0 { "DMR" } else if able & 4 != 0 { "YSF" } else { "REF" }.into());
    let mut tuned = radio(&mode).unwrap();
    w.ask(&frequency(s, &description), "设备不接受该频率，请检查是否在手台频率范围内")?;
    w.ask(&configuration(s, protocol, tuned.1), "设备不接受热点参数")?;
    w.ask(&frame(MODE, &[tuned.0]), "设备无法进入所需的数字模式")?;
    ready();
    let usable: Vec<&str> = ["REF", "XRF", "DCS", "DMR", "YSF", "FCS"].into_iter().filter(|m| radio(m).unwrap().1 & able != 0).collect();
    emit(json!({"ready":true,"description":description,"protocol":protocol,"modes":usable}));

    let _detach = Detach;
    let limit = Duration::from_secs(s.limit);
    let mut down = Down::Dmr(Downlink::new(s.cc, limit));
    let mut linked: Option<Link> = None;
    let mut queue: VecDeque<(u8, Vec<u8>)> = VecDeque::new();
    let mut bursts = vec![];
    let (mut space, mut asked, mut answered) = (0u8, None::<Instant>, Instant::now());
    let (mut on_air, mut shown, mut heard) = (false, None, None::<Instant>);
    while !shared.stop.load(Ordering::Acquire) {
        let now = Instant::now();
        let period = if queue.is_empty() { 250 } else { 100 };
        if asked.is_none_or(|t| now - t >= Duration::from_millis(period)) {
            asked = Some(now);
            w.send(&frame(STATUS, &[]))?;
        }
        while let Some(f) = w.receive()? {
            match f[2] {
                STATUS if f.len() >= 9 => {
                    on_air = f[if protocol == 1 { 5 } else { 4 }] & 1 != 0;
                    space = f.get(tuned.2).copied().unwrap_or(0);
                    answered = now;
                }
                DATA1 | DATA2 if f.len() >= 37 => {
                    if matches!(f[3], 0x41 | 0x20 | 1..=5) { heard = Some(now); }
                    bursts.push(Burst::Air(f[3], f[4..37].try_into().unwrap()));
                }
                LOST1 | LOST2 => bursts.push(Burst::Lost),
                c @ (modes::DSTAR_HEADER..=modes::DSTAR_END | modes::YSF_DATA | modes::YSF_LOST) => {
                    if !matches!(c, modes::DSTAR_LOST | modes::DSTAR_END | modes::YSF_LOST) { heard = Some(now); }
                    bursts.push(Burst::Other(c, f[3..].to_vec()));
                }
                _ => {}
            }
        }
        if now - answered > Duration::from_secs(4) { return Err("设备没有响应，请检查手台电量和数据线".into()); }

        let link = lock(&LINK).clone();
        let mut packets = VecDeque::new();
        if let Some(link) = link.as_ref().filter(|l| linked.as_ref().is_none_or(|old| !Arc::ptr_eq(&old.input, &l.input))) {
            linked = Some(link.clone());
            queue.clear();
            bursts.clear();
            match radio(&link.mode).filter(|r| r.1 & able != 0) {
                None => emit(json!({"unsupported":link.mode})),
                Some(next) => {
                    if next != tuned {
                        w.ask(&frame(MODE, &[0]), "设备无法切换数字模式")?;
                        w.ask(&configuration(s, protocol, next.1), "设备不支持当前协议")?;
                        w.ask(&frame(MODE, &[next.0]), "设备不支持当前协议")?;
                        (tuned, space, answered) = (next, 0, Instant::now());
                    }
                    mode = link.mode.clone();
                    down = if mode == "DMR" { Down::Dmr(Downlink::new(s.cc, limit)) } else { Down::Other(modes::Downlink::new(&mode, &link.callsign, limit)) };
                    emit(json!({"mode":mode}));
                }
            }
        }
        if let Some(link) = link.as_ref().filter(|l| l.mode == mode) {
            let mut input = lock(&link.input);
            let relay = input.relay.get_or_insert_with(|| Relay::new(limit));
            let live = lock(&shared.live).clone();
            (relay.slot, relay.transmit, relay.locate, relay.position) = (live.slot, live.transmit, live.locate, live.position);
            relay.interrupt |= shared.interrupt.swap(false, Ordering::AcqRel);
            relay.up.extend(bursts.drain(..));
            packets = std::mem::take(&mut relay.down);
        } else {
            bursts.clear();
            shared.interrupt.store(false, Ordering::Release);
        }
        let mut add = |list: Vec<(u8, Vec<u8>)>| queue.extend(list);
        match &mut down {
            // The control byte is zero in this direction. The burst itself tells its type.
            Down::Dmr(d) => {
                for p in packets { add(d.push(&p, now).into_iter().map(|(_, f)| (DATA2, [&[0][..], &f].concat())).collect()); }
                add(d.poll(now).into_iter().map(|(_, f)| (DATA2, [&[0][..], &f].concat())).collect());
            }
            Down::Other(d) => {
                for p in packets { add(d.push(&p, now)); }
                add(d.poll(now));
            }
        }
        // A handheld that never drains its buffer must not build up minutes of delay.
        if queue.len() > 300 {
            queue.clear();
            match &mut down { Down::Dmr(d) => d.clear(), Down::Other(d) => d.clear() }
        }
        while let Some((command, _)) = queue.front() {
            let need = if *command == modes::DSTAR_HEADER { 4 } else { 1 };
            if space <= need { break; }
            let (command, data) = queue.pop_front().unwrap();
            w.send(&frame(command, &data))?;
            space -= need;
        }
        let talking = heard.is_some_and(|t| now - t < Duration::from_millis(500));
        if shown != Some((talking, on_air)) {
            shown = Some((talking, on_air));
            emit(json!({"talking":talking,"transmitting":on_air}));
        }
    }
    // Leave the handheld in receive.
    let _ = w.send(&frame(MODE, &[0]));
    Ok(())
}

#[cfg(any(windows, target_os = "macos", target_os = "linux"))]
mod device {
    use super::*;
    struct Running { shared: Arc<Shared>, thread: std::thread::JoinHandle<()> }
    static RUNNING: Mutex<Option<Running>> = Mutex::new(None);
    pub fn ports() -> Value { json!({"ports":crate::rig::ports()}) }
    pub fn start(setup: Setup, emit: impl Fn(Value) + Send + 'static) -> Result<(), String> {
        setup.check()?;
        stop();
        crate::rig::stop();
        let shared = Arc::new(Shared::new(&setup));
        let (tx, rx) = std::sync::mpsc::channel();
        let own = shared.clone();
        let thread = std::thread::Builder::new().name("WavePilot modem".into()).spawn(move || {
            let opened = tx.clone();
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let mut port = serialport::new(&setup.port, setup.baud).dtr_on_open(false).timeout(Duration::from_millis(5)).open()
                    .map_err(|e| crate::rig::port_failure(&setup.port, &e))?;
                // Boards that restart on DTR stay up. USB serial of a handheld ignores both lines.
                let _ = port.write_data_terminal_ready(false);
                let _ = port.write_request_to_send(false);
                work(&mut port, &setup, &own, || { let _ = opened.send(Ok(())); }, &emit)
            })).unwrap_or_else(|_| Err("数字手台热点异常停止".into()));
            let _ = tx.send(result.clone().and(Err("已取消".into())));
            emit(json!({"stopped":true,"error":result.err()}));
        }).map_err(|e| e.to_string())?;
        *lock(&RUNNING) = Some(Running { shared: shared.clone(), thread });
        let answer = rx.recv_timeout(Duration::from_secs(20)).unwrap_or_else(|_| Err("设备没有响应".into()));
        if answer.is_err() { shared.stop.store(true, Ordering::Release); }
        answer
    }
    pub fn stop() {
        let old = lock(&RUNNING).take();
        if let Some(r) = old {
            r.shared.stop.store(true, Ordering::Release);
            let _ = r.thread.join();
        }
    }
    fn active(f: impl FnOnce(&Shared)) -> Result<(), String> {
        lock(&RUNNING).as_ref().filter(|r| !r.thread.is_finished()).map(|r| f(&r.shared)).ok_or_else(|| "数字手台热点未运行".into())
    }
    pub fn update(live: Live) -> Result<(), String> {
        if !matches!(live.slot, 1 | 2) { return Err("时隙无效".into()); }
        active(|s| *lock(&s.live) = live)
    }
    pub fn interrupt() -> Result<(), String> { active(|s| s.interrupt.store(true, Ordering::Release)) }
}
#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
mod device {
    use super::*;
    const NO: &str = "此平台暂不支持 数字手台热点";
    pub fn ports() -> Value { json!({"unsupported":true}) }
    pub fn start(_: Setup, _: impl Fn(Value) + Send + 'static) -> Result<(), String> { Err(NO.into()) }
    pub fn stop() {}
    pub fn update(_: Live) -> Result<(), String> { Err(NO.into()) }
    pub fn interrupt() -> Result<(), String> { Err(NO.into()) }
}
pub use device::stop;

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "数字手台热点任务异常".into())
}
#[tauri::command]
pub async fn modem_ports() -> Result<Value, String> { blocking(device::ports).await }
#[tauri::command]
pub async fn modem_start(app: tauri::AppHandle, setup: Setup) -> Result<(), String> {
    use tauri::Emitter;
    blocking(move || device::start(setup, move |v| { let _ = app.emit_to("main", "modem", v); })).await?
}
#[tauri::command]
pub async fn modem_stop() -> Result<(), String> { blocking(device::stop).await }
#[tauri::command]
pub fn modem_update(live: Live) -> Result<(), String> { device::update(live) }
#[tauri::command]
pub fn modem_interrupt() -> Result<(), String> { device::interrupt() }

#[cfg(test)]
#[path = "modem_tests.rs"]
mod tests;
