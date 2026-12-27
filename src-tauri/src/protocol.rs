#[path = "dmr_audio.rs"]
pub mod dmr_audio;
// No voice encoder, location, or password is included in the station profile.
#[path = "iax.rs"]
mod iax;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::ErrorKind,
    net::{ToSocketAddrs, UdpSocket},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub mode: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub callsign: String,
    pub dmr_id: String,
    pub essid: String,
    pub module: String,
    pub cc: u8,
    pub target: String,
    pub ipv6: bool,
    pub auth: String,
    #[serde(default)]
    pub iax_user: String,
    #[serde(default)]
    pub profile_url: String,
    // DMR Talker Alias sent with each transmission. Empty disables it.
    #[serde(default)]
    pub alias: String,
}

fn field(text: &str, n: usize) -> Vec<u8> {
    let mut out = vec![b' '; n];
    for (d, s) in out.iter_mut().zip(text.bytes()) {
        if s.is_ascii_graphic() {
            *d = s;
        }
    }
    out
}
fn call(data: &[u8]) -> String {
    String::from_utf8_lossy(data)
        .trim_matches([' ', '\0'])
        .to_string()
}
const M17: &[u8] = b" ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-/.";
fn encode17(text: &str) -> Result<[u8; 6], String> {
    let mut x = 0u64;
    for c in text.bytes().rev() {
        x = x * 40 + M17.iter().position(|&b| b == c).ok_or("无效 M17 呼号")? as u64;
    }
    Ok(x.to_be_bytes()[2..].try_into().unwrap())
}
fn decode17(data: &[u8]) -> String {
    let mut n = data.iter().fold(0u64, |n, &b| n * 256 + b as u64);
    if n == 0xffffffffffff {
        return "ALL".into();
    }
    let mut s = String::new();
    while n > 0 {
        s.push(M17[(n % 40) as usize] as char);
        n /= 40;
    }
    s.trim().into()
}
fn id24(b: &[u8]) -> u32 {
    u32::from_be_bytes([0, b[0], b[1], b[2]])
}
impl Config {
    pub fn validate(&self) -> Result<(), String> {
        if self.host.is_empty()
            || self.port == 0
            || self.host.len() > 253
            || self.host.contains(['/', '@', ' ', '\\'])
        {
            return Err("服务器地址或端口无效".into());
        }
        if self.callsign.len() < 3
            || self.callsign.len() > 9
            || !self
                .callsign
                .bytes()
                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == b'/')
            || matches!(self.callsign.as_str(), "N0CALL" | "DEMO1")
        {
            return Err("请先同步有效的登记呼号".into());
        }
        if self.module.len() != 1 || !self.module.as_bytes()[0].is_ascii_uppercase() {
            return Err("模块无效".into());
        }
        match self.mode.as_str() {
            "IAX" => {
                if self.iax_user.is_empty()
                    || self.iax_user.len() > 64
                    || self.iax_user.chars().any(char::is_control)
                    || self.auth != "iax"
                {
                    return Err("请填写 IAX2 节点注册用户名".into());
                }
            }
            "DMR" => {
                if self.cc > 15
                    || self.callsign.len() > 8
                    || !matches!(self.dmr_id.parse::<u32>(), Ok(1..=16777215))
                    || !matches!(self.target.parse::<u32>(), Ok(1..=16777215))
                {
                    return Err("请检查 DMR ID、呼号、TGID 和色码".into());
                }
                if self.essid != "None"
                    && (self.essid.len() != 2 || !self.essid.bytes().all(|c| c.is_ascii_digit()))
                {
                    return Err("ESSID 无效".into());
                }
                if !matches!(self.auth.as_str(), "none" | "bm" | "adn" | "tgif" | "dmr") {
                    return Err("请选择 DMR 网络凭据".into());
                }
            }
            "NXDN" if !matches!(self.target.parse::<u16>(), Ok(1..=65535)) => {
                return Err("NXDN 目标无效".into())
            }
            "REF" | "XRF" | "DCS" if self.callsign.len() > 8 => {
                return Err("D-STAR 呼号过长".into())
            }
            "M17" | "P25" | "NXDN" | "YSF" | "FCS" | "REF" | "XRF" | "DCS" => {}
            _ => return Err("该协议尚未接入原生登录服务".into()),
        }
        Ok(())
    }
    fn peer(&self) -> [u8; 4] {
        let id = self.dmr_id.parse::<u32>().unwrap_or(0);
        self.essid
            .parse::<u32>()
            .map(|ss| id * 100 + ss)
            .unwrap_or(id)
            .to_be_bytes()
    }
    fn profile(&self) -> Vec<u8> {
        let mut p = [&b"RPTC"[..], &self.peer()].concat();
        // The homebrew profile is public. Keep account secrets, local hardware
        // identifiers, query strings and private location data out of this frame.
        let url = self.profile_url.trim();
        let url = if url.len() <= 124
            && (url.starts_with("https://") || url.starts_with("http://"))
            && url
                .bytes()
                .all(|c| c.is_ascii_graphic() && !matches!(c, b'@' | b'?' | b'#'))
        {
            url
        } else {
            ""
        };
        // RPTC bytes 36..38 carry two ASCII digits. Use the same CC as
        // the slot type in the voice header, embedded signalling and EOT.
        let color_code = format!("{:02}", self.cc);
        for (s, len) in [
            (&self.callsign[..], 8),
            ("438800000", 9),
            ("438800000", 9),
            ("01", 2),
            (color_code.as_str(), 2),
            ("0.000000", 8),
            (" 0.000000", 9),
            ("000", 3),
            ("", 20),
            ("WavePilot", 19),
            ("4", 1), // Homebrew simplex software terminal, independent of the selected TS.
            (url, 124),
            ("20261213", 40),
            ("MMDVM_WavePilot", 40),
        ] {
            p.extend(field(s, len));
        }
        debug_assert_eq!(p.len(), 302);
        p
    }
}

struct Packets {
    hello: Vec<u8>,
    ping: Vec<u8>,
    bye: Vec<u8>,
}
impl Packets {
    fn new(c: &Config) -> Result<Self, String> {
        let cs = &c.callsign;
        let (hello, ping, bye) = match c.mode.as_str() {
            "DMR" => (
                [&b"RPTL"[..], &c.peer()].concat(),
                [&b"RPTPING"[..], &c.peer()].concat(),
                [&b"RPTCL"[..], &c.peer()].concat(),
            ),
            "M17" => {
                let id = encode17(&if cs.len() <= 7 {
                    format!("{cs:<8}D")
                } else {
                    cs.clone()
                })?;
                (
                    [&b"CONN"[..], &id, c.module.as_bytes()].concat(),
                    [&b"PONG"[..], &id].concat(),
                    [&b"DISC"[..], &id].concat(),
                )
            }
            "YSF" => {
                let p = format!("YSFP{cs:<10}").into_bytes();
                (p.clone(), p, format!("YSFU{cs:<10}").into_bytes())
            }
            "P25" => {
                let mut p = vec![0xf0];
                p.extend(field(cs, 10));
                let mut b = p.clone();
                b[0] = 0xf1;
                (p.clone(), p, b)
            }
            "NXDN" => {
                let mut p = format!("NXDNP{cs:<10}").into_bytes();
                p.extend(
                    c.target
                        .parse::<u16>()
                        .map_err(|_| "目标无效")?
                        .to_be_bytes(),
                );
                let mut b = p.clone();
                b[4] = b'U';
                (p.clone(), p, b)
            }
            "FCS" => {
                let room = c.name.split_whitespace().next().unwrap_or("");
                if !room.starts_with("FCS")
                    || room.len() != 8
                    || !room[3..].bytes().all(|b| b.is_ascii_digit())
                    || cs.len() > 6
                {
                    return Err("需要 6 位以内呼号与 FCS00101 格式的房间名".into());
                }
                let mut p = b"PING".to_vec();
                p.extend(field(cs, 6));
                p.extend(room.as_bytes());
                p.resize(25, 0);
                (p.clone(), p, b"CLOSE      ".to_vec())
            }
            "REF" => (vec![5, 0, 24, 0, 1], vec![3, 96, 0], vec![5, 0, 24, 0, 0]),
            "XRF" | "DCS" => {
                let mut p = format!("{cs:<8}D{}\0", c.module).into_bytes();
                let mut b = p.clone();
                b[9] = 32;
                let mut k = format!("{cs:<8}\0").into_bytes();
                if c.mode == "DCS" {
                    let reflector = field(&c.name, 8);
                    p.extend(&reflector);
                    p.resize(519, 0);
                    b.extend(&reflector);
                    k[7] = b'D';
                    k.extend(&reflector);
                    k[16] = c.module.as_bytes()[0];
                }
                (p, k, b)
            }
            _ => return Err("协议未接入".into()),
        };
        Ok(Self { hello, ping, bye })
    }
}
fn ack(mode: &str, b: &[u8]) -> bool {
    match mode {
        "M17" => b.starts_with(b"ACKN"),
        "YSF" => b.len() == 14 && b.starts_with(b"YSFP"),
        "P25" => b.len() == 11 && b[0] == 0xf0,
        "NXDN" => b.len() == 17 && b.starts_with(b"NXDNP"),
        "FCS" => matches!(b.len(), 7 | 10) && !b.starts_with(b"NAK"),
        "XRF" | "DCS" => b.get(10..13) == Some(b"ACK"),
        _ => false,
    }
}

fn send(s: &UdpSocket, b: &[u8]) -> Result<(), String> {
    let mut tries = 0;
    loop {
        match s.send(b) {
            // Only possible while the socket is polled, and over in a moment.
            Err(e) if e.kind() == ErrorKind::WouldBlock && tries < 5 => {
                tries += 1;
                std::thread::sleep(Duration::from_millis(1));
            }
            Err(e) => return Err(format!("发送控制帧失败：{e}")),
            Ok(_) => return Ok(()),
        }
    }
}
/// Windows may round a short receive timeout up by far more than one voice
/// packet. There the loop polls and sleeps by itself, to keep the beat of 60 ms.
const POLLED: bool = cfg!(windows) || cfg!(test);
fn receive(s: &UdpSocket, buf: &mut [u8]) -> Result<usize, String> {
    read_datagram(s, buf).map_err(|e| format!("接收失败：{e}"))
}
fn read_datagram(s: &UdpSocket, buf: &mut [u8]) -> std::io::Result<usize> {
    match s.recv(buf) {
        Err(e) if matches!(e.kind(), ErrorKind::TimedOut | ErrorKind::WouldBlock | ErrorKind::Interrupted) => Ok(0),
        other => other,
    }
}
// A brief route change (e.g. Wi-Fi handover) need not end an established
// session. Never replay speech, retry an explicit NAK or extend the heartbeat.
fn route_changed(e: &std::io::Error) -> bool {
    matches!(e.kind(), ErrorKind::NetworkUnreachable | ErrorKind::HostUnreachable |
        ErrorKind::NetworkDown | ErrorKind::AddrNotAvailable)
}
fn dmr_rejection(c: &Config, stage: usize) -> String {
    let peer = u32::from_be_bytes(c.peer());
    let detail = match stage {
        0 => "RPTL 身份登记被拒绝，尚未发送密码校验。请核对节点、DMR ID 和 ESSID，确认没有其他客户端占用相同身份",
        1 if c.auth == "bm" => "RPTK 密码校验被拒绝。请核对当前节点的 Hotspot Security 热点密码及账号状态，勿填网站密码或 API Key",
        1 => "RPTK 密码校验被拒绝，请核对节点专用密码和账号状态",
        _ => return format!("DMR {peer} · {} · RPTC 被拒绝，RPTK 已确认。终端 MMDVM_WavePilot，软件 ID 20261213。请向节点管理员核对接入记录。",c.name),
    };
    format!("DMR {peer} · {detail}")
}

// Sort order already reflects the user's preferred IP family. Alternate
// distinct addresses so a silent family cannot consume the entire budget.
fn dmr_candidates(
    addresses: Vec<std::net::SocketAddr>,
) -> std::collections::VecDeque<std::net::SocketAddr> {
    let v6_first = addresses.first().is_some_and(|addr| addr.is_ipv6());
    let mut seen = std::collections::HashSet::new();
    let (first, other): (Vec<_>, Vec<_>) = addresses
        .into_iter()
        .filter(|addr| seen.insert(*addr))
        .partition(|addr| addr.is_ipv6() == v6_first);
    let mut queue = std::collections::VecDeque::new();
    for i in 0..first.len().max(other.len()) {
        if let Some(addr) = first.get(i) {
            queue.push_back(*addr);
        }
        if let Some(addr) = other.get(i) {
            queue.push_back(*addr);
        }
    }
    queue
}

// RPTL alone can be repeated before a challenge arrives. RPTK and RPTC
// acknowledgements are indistinguishable, so after a challenge every retry
// starts a fresh handshake on a different local port.
fn dmr_connect(
    c: &Config,
    hello: &[u8],
    password: &str,
    cancel: &AtomicBool,
    addresses: Vec<std::net::SocketAddr>,
    wait: Duration,
    emit: &mut impl FnMut(&str, Value),
) -> Result<UdpSocket, String> {
    let mut queue = dmr_candidates(addresses);
    if queue.is_empty() {
        return Err("服务器地址不可达".into());
    }
    let limit = if queue.len() == 1 { 3 } else { 4 };
    let mut retired = Vec::new();
    let started = Instant::now();
    let budget = Duration::from_secs(24);
    let mut last = String::new();
    let mut buf = [0; 1024];
    let mut route_failures = 0;
    let mut route_loss;
    let mut retried_confirmed = false;
    for attempt in 1..=limit {
        if cancel.load(Ordering::Acquire) {
            return Err("连接已取消".into());
        }
        if started.elapsed() >= budget {
            break;
        }
        let address = queue.pop_front().unwrap();
        let family = if address.is_ipv6() { "IPv6" } else { "IPv4" };
        if attempt > 1 {
            emit(
                "retry",
                json!({"reason":last,"attempt":attempt,"total":limit,
                "family":family,"endpoint":address.to_string()}),
            );
            // If every candidate just had a route error, allow the OS to
            // finish a handover. Never delay the first alternate route.
            if route_failures > queue.len() {
                for _ in 0..(attempt * 3) {
                    if cancel.load(Ordering::Acquire) {
                        return Err("连接已取消".into());
                    }
                    if started.elapsed() >= budget {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
            }
            if cancel.load(Ordering::Acquire) {
                return Err("连接已取消".into());
            }
            if started.elapsed() >= budget {
                break;
            }
        }
        route_loss = false;
        let socket = UdpSocket::bind(if address.is_ipv6() {
            "[::]:0"
        } else {
            "0.0.0.0:0"
        })
        .and_then(|s| {
            s.connect(address)?;
            s.set_read_timeout(Some(Duration::from_millis(100)))?;
            Ok(s)
        });
        let s = match socket {
            Ok(s) => s,
            Err(e) => {
                last = format!("DMR {family} · UDP {address} 地址不可达 · {e}");
                if route_changed(&e) {
                    route_failures += 1;
                } else {
                    route_failures = 0;
                }
                // Do not waste the last attempts on an unsupported family.
                if queue.is_empty()
                    || !matches!(
                        e.kind(),
                        ErrorKind::Unsupported | ErrorKind::AddrNotAvailable
                    )
                {
                    queue.push_back(address);
                }
                continue;
            }
        };
        let mut stage = 0;
        let mut frame = hello.to_vec();
        let mut sent = Instant::now();
        let mut pending = true;
        let mut repeats = 0;
        let mut ignored = 0u32;
        let mut wrong_peer = 0u32;
        loop {
            if cancel.load(Ordering::Acquire) {
                return Err("连接已取消".into());
            }
            let step = ["RPTL", "RPTK", "RPTC"][stage];
            let elapsed = sent.elapsed();
            let window = if stage == 0 { wait + wait / 2 } else { wait };
            if started.elapsed() >= budget || elapsed >= window {
                let detail = if wrong_peer > 0 {
                    format!("收到 {wrong_peer} 个身份不符的应答，请核对 DMR ID 和 ESSID")
                } else if ignored > 0 {
                    format!("收到 {ignored} 个非预期数据包，请核对节点协议和端口")
                } else if stage == 0 {
                    format!("已发 {} 次登记，未收到节点回包，尚未进入鉴权", 1 + repeats)
                } else {
                    "前一步已确认，本步未收到回包".to_string()
                };
                last = format!(
                    "DMR {step} 登录超时 · {family} · UDP {address} · 等待 {} ms · {detail}",
                    elapsed.as_millis()
                );
                break;
            }
            let repeat = stage == 0 && !pending && repeats == 0 && elapsed >= wait / 2;
            if pending || repeat {
                if let Err(e) = s.send(&frame) {
                    last = format!("DMR {step} · {family} · UDP {address} · 发送控制帧失败：{e}");
                    route_loss = route_changed(&e);
                    break;
                }
                if repeat {
                    repeats += 1;
                    emit(
                        "rptl_repeat",
                        json!({"family":family,"endpoint":address.to_string(),
                        "attempt":attempt,"total":limit,"elapsedMs":elapsed.as_millis() as u64}),
                    );
                } else {
                    pending = false;
                    sent = Instant::now();
                }
            }
            let n = match read_datagram(&s, &mut buf) {
                Ok(0) => continue,
                Ok(n) => n,
                Err(e) => {
                    last = format!("DMR {step} · {family} · UDP {address} · 接收失败：{e}");
                    route_loss = route_changed(&e);
                    break;
                }
            };
            let b = &buf[..n];
            if b.starts_with(b"MSTNAK") || b.starts_with(b"NACK") {
                return Err(dmr_rejection(c, stage));
            }
            if n < 10 || !(b.starts_with(b"RPTACK") || b.starts_with(b"MSTACK")) {
                ignored = ignored.saturating_add(1);
                continue;
            }
            match stage {
                0 => {
                    frame = [&b"RPTK"[..], &c.peer()].concat();
                    frame.extend(
                        Sha256::new()
                            .chain_update(&b[6..10])
                            .chain_update(password.as_bytes())
                            .finalize(),
                    );
                }
                _ if b[6..10] != c.peer() => {
                    wrong_peer = wrong_peer.saturating_add(1);
                    continue;
                }
                1 => frame = c.profile().to_vec(),
                _ => return Ok(s),
            }
            stage += 1;
            ignored = 0;
            wrong_peer = 0;
            pending = true;
            sent = Instant::now();
        }
        // If registration worked, give the confirmed endpoint one fresh
        // handshake before switching to a potentially unreachable address.
        if stage > 0 && !retried_confirmed && !route_loss {
            retried_confirmed = true;
            queue.push_front(address);
        } else {
            queue.push_back(address);
        }
        if route_loss {
            route_failures += 1;
        } else {
            route_failures = 0;
        }
        retired.push(s);
    }
    Err(format!("{last} · 已停止重试"))
}

fn login(s: &UdpSocket, c: &Config, p: &Packets, cancel: &AtomicBool) -> Result<(), String> {
    let mut buf = [0; 1024];
    let mut stage = 0;
    send(s, &p.hello)?;
    let mut start = Instant::now();
    while !cancel.load(Ordering::Acquire) {
        if start.elapsed() > Duration::from_secs(7) {
            return Err("登录超时，服务器未确认连接".into());
        }
        let n = receive(s, &mut buf)?;
        let b = &buf[..n];
        if n == 0 {
            continue;
        }
        if b.starts_with(b"MSTNAK")
            || b.starts_with(b"NACK")
            || b.get(10..13) == Some(b"NAK")
            || b.get(4..8) == Some(b"BUSY")
            || b.get(4..8) == Some(b"FAIL")
        {
            return Err("服务器拒绝登录，请检查账号、网络专用密码和节点".into());
        }
        if c.mode == "REF" {
            if stage == 0 && b == p.hello {
                let mut data = vec![28, 192, 4, 0];
                data.extend(c.callsign.as_bytes());
                data.resize(20, 0);
                data.extend(b"DV019999");
                send(s, &data)?;
                stage = 1;
                start = Instant::now();
            } else if stage == 1 && b.get(4..6) == Some(b"OK") {
                return Ok(());
            }
        } else if ack(&c.mode, b) {
            return Ok(());
        }
    }
    Err("连接已取消".into())
}

fn voice(mode: &str, b: &[u8]) -> Option<(Value, bool)> {
    match mode {
        "DMR" if b.starts_with(b"DMRD") && b.len() >= 53 => {
            let flags = b[15];
            let kind = (flags >> 4) & 3;
            let sub = flags & 15;
            if kind == 3 || (kind == 2 && !matches!(sub, 1 | 2)) {
                return None;
            }
            let slot = 1 + (flags >> 7);
            let traffic = if flags & 64 == 0 { "Group" } else { "Private" };
            let src = id24(&b[5..8]);
            let dst = id24(&b[8..11]);
            let gw = u32::from_be_bytes(b[11..15].try_into().ok()?);
            let stream = u32::from_be_bytes(b[16..20].try_into().ok()?);
            Some((
                json!({"sourceId":src,"destinationId":dst,"gatewayId":gw,"streamId":stream.to_string(),"slot":slot,"callType":traffic,"frameNumber":b[4],"info":format!("Slot{slot} {traffic} {:02x}", b[4])}),
                kind == 2 && sub == 2,
            ))
        }
        "M17" if b.starts_with(b"M17 ") && b.len() == 54 => Some((
            json!({"callsign":decode17(&b[12..18]),"destinationId":decode17(&b[6..12]),"streamId":u16::from_be_bytes([b[4],b[5]]).to_string(),"info":"M17"}),
            b[34] & 128 != 0,
        )),
        "YSF" if b.starts_with(b"YSFD") && b.len() == 155 => Some((
            json!({"callsign":call(&b[14..24]),"destinationId":call(&b[24..34]),"gatewayId":call(&b[4..14]),"info":"YSF"}),
            b[34] & 1 != 0,
        )),
        "NXDN" if b.starts_with(b"NXDND") && b.len() == 43 => Some((
            json!({"sourceId":u16::from_be_bytes([b[5],b[6]]),"destinationId":u16::from_be_bytes([b[7],b[8]]),"info":"NXDN"}),
            b[9] & 8 != 0,
        )),
        "DCS" if b.starts_with(b"0001") && b.len() >= 100 => Some((
            json!({"callsign":call(&b[31..39]),"destinationId":call(&b[23..31]),"gatewayId":call(&b[7..15]),"streamId":format!("{:02x}{:02x}",b[43],b[44]),"info":"DCS"}),
            b[45] & 64 != 0,
        )),
        _ => None,
    }
}

// D-STAR and P25 carry addressing in separate frames. Never substitute
// the locally configured talkgroup for a missing on-air destination.
#[derive(Default)]
struct HeaderState {
    p25_dest: Option<u32>,
    dest_seen: Option<Instant>,
}
impl HeaderState {
    fn read(&mut self, mode: &str, raw: &[u8], current: Option<&Value>) -> Option<(Value, bool)> {
        if mode == "P25" && !raw.is_empty() {
            match raw[0] {
                0x65 if raw.len() >= 4 => {
                    self.p25_dest = Some(id24(&raw[1..4]));
                    self.dest_seen = Some(Instant::now());
                }
                0x66 if raw.len() >= 4 => {
                    let src = id24(&raw[1..4]);
                    let mut meta = json!({"sourceId":src,"info":"P25"});
                    if self
                        .dest_seen
                        .take()
                        .is_some_and(|t| t.elapsed() < Duration::from_millis(500))
                    {
                        if let Some(dest) = self.p25_dest.take() {
                            meta["destinationId"] = json!(dest);
                        }
                    } else if let Some(prev) = current.filter(|x| x["sourceId"] == src) {
                        return Some((prev.clone(), false));
                    }
                    return Some((meta, false));
                }
                0x80 => {
                    self.p25_dest = None;
                    return current.cloned().map(|v| (v, true));
                }
                0x62..=0x73 if raw.len() >= 12 => return current.cloned().map(|v| (v, false)),
                _ => {}
            }
            return None;
        }
        if matches!(mode, "XRF" | "REF") {
            let b = if mode == "REF" { raw.get(2..)? } else { raw };
            if !b.starts_with(b"DSVT") || b.len() < 15 {
                return None;
            }
            let stream = u16::from_be_bytes([b[12], b[13]]).to_string();
            if b[4] == 0x10 && b.len() >= 56 {
                return Some((
                    json!({"callsign":call(&b[42..50]),"destinationId":call(&b[34..42]),"gatewayId":call(&b[18..26]),"streamId":stream,"info":mode}),
                    false,
                ));
            }
            if b[4] == 0x20 && b.len() >= 27 {
                return current
                    .filter(|v| v["streamId"] == stream)
                    .cloned()
                    .map(|v| (v, b[14] & 64 != 0));
            }
        }
        voice(mode, raw)
    }
}

#[cfg(test)]
pub fn run(
    c: &Config,
    password: &str,
    cancel: &AtomicBool,
    emit: impl FnMut(&str, Value),
) -> Result<(), String> {
    run_audio(c, password, cancel, None, emit)
}
pub fn run_audio(
    c: &Config,
    password: &str,
    cancel: &AtomicBool,
    input: Option<&std::sync::Mutex<dmr_audio::Input>>,
    mut emit: impl FnMut(&str, Value),
) -> Result<(), String> {
    c.validate()?;

    let mut addresses = (c.host.as_str(), c.port)
        .to_socket_addrs()
        .map_err(|e| format!("域名解析失败：{e}"))?
        .collect::<Vec<_>>();
    addresses.sort_by_key(|a| a.is_ipv6() != c.ipv6);
    let login_started = Instant::now();
    let (s, p) = if c.mode == "DMR" {
        let p = Packets::new(c)?;
        let s = dmr_connect(
            c,
            &p.hello,
            password,
            cancel,
            addresses,
            Duration::from_secs(4),
            &mut emit,
        )?;
        (s, p)
    } else {
        let mut socket = None;
        for address in addresses {
            if cancel.load(Ordering::Acquire) {
                return Ok(());
            }
            let Ok(s) = UdpSocket::bind(if address.is_ipv6() {
                "[::]:0"
            } else {
                "0.0.0.0:0"
            }) else {
                continue;
            };
            if s.connect(address).is_ok() {
                socket = Some(s);
                break;
            }
        }
        let s = socket.ok_or("服务器地址不可达")?;
        s.set_read_timeout(Some(Duration::from_millis(180)))
            .map_err(|e| e.to_string())?;
        if c.mode == "IAX" {
            return iax::run(&s, c, password, cancel, || emit("online", json!({})));
        }
        let p = Packets::new(c)?;
        login(&s, c, &p, cancel)?;
        (s, p)
    };
    let live = c.mode == "DMR" && input.is_some();
    let relayed = dmr_audio::relay::modes::supported(&c.mode) && input.is_some();
    if live || relayed {
        if POLLED {
            s.set_nonblocking(true)
        } else {
            s.set_read_timeout(Some(Duration::from_millis(10)))
        }
        .map_err(|e| e.to_string())?;
    }
    let mut audio = dmr_audio::Audio::new();
    let mut gps = dmr_audio::GpsReader::default();
    let mut play_audio = false;
    let mut playout = dmr_audio::Playout::default();
    macro_rules! drain_speech {
        ($finish:expr) => {{
            while let Some(packet) = playout.pop(Instant::now(), $finish) {
                if let Some(info) = gps.read(&packet) {
                    emit(if info.get("talkerAlias").is_some() { "alias" } else { "position" }, info);
                }
                if play_audio {
                    for pcm in audio.listen(&packet).unwrap_or_default() { emit("pcm", json!({"samples":pcm})); }
                }
            }
            if $finish {
                playout = dmr_audio::Playout::default();
                gps = dmr_audio::GpsReader::default();
                audio.reset_rx();
            }
        }};
    }
    let mut status = json!({"dmrAudio": live, "relay": live || relayed});
    if c.mode == "DMR" {
        if let Ok(addr) = s.peer_addr() {
            status["endpoint"] = json!(addr.to_string());
            status["family"] = json!(if addr.is_ipv6() { "IPv6" } else { "IPv4" });
            status["elapsedMs"] = json!(login_started.elapsed().as_millis() as u64);
        }
    }
    emit("online", status);
    let mut buf = [0; 2048];
    let mut last = Instant::now();
    let mut route_loss = None::<Instant>;
    let mut ping = last;
    let mut heard = last;
    let mut active = None::<Value>;
    let mut headers = HeaderState::default();
    let result = (|| {
        while !cancel.load(Ordering::Acquire) {
            if last.elapsed() > Duration::from_secs(35) {
                return Err("服务器心跳超时".into());
            }
            let ping_period = if route_loss.is_some() {
                Duration::from_millis(500)
            } else {
                Duration::from_secs(5)
            };
            if c.mode != "M17" && ping.elapsed() >= ping_period {
                if let Err(e) = s.send(&p.ping) {
                    if route_changed(&e) && route_loss.get_or_insert_with(Instant::now).elapsed() < Duration::from_secs(2) {
                        std::thread::sleep(Duration::from_millis(80));
                        continue;
                    }
                    return Err(format!("发送控制帧失败：{e}"));
                }
                ping = Instant::now();
            }
            if live {
                audio.pump(&s, c, input.unwrap(), &mut emit)?;
                audio.relay(&s, c, input.unwrap(), &mut emit)?;
            }
            if relayed {
                audio.relay_other(&s, c, input.unwrap(), &mut emit)?;
            }
            let n = match read_datagram(&s, &mut buf) {
                Ok(n) => n,
                Err(e) if route_changed(&e) && route_loss.get_or_insert_with(Instant::now).elapsed() < Duration::from_secs(2) => {
                    std::thread::sleep(Duration::from_millis(80));
                    0
                }
                Err(e) => return Err(format!("接收失败：{e}")),
            };
            if n > 0 {
                route_loss = None;
            } else if c.mode != "M17" && route_loss.is_some_and(|start| start.elapsed() >= Duration::from_secs(2)) {
                return Err("网络不可达，请检查当前路由".into());
            }
            let b = &buf[..n];
            if c.mode == "DMR" { drain_speech!(false); }
            if active.is_some() && heard.elapsed() > Duration::from_millis(1500) {
                drain_speech!(true);
                emit("end", active.take().unwrap());
            }
            if n == 0 {
                if POLLED && (live || relayed) {
                    std::thread::sleep(Duration::from_millis(5));
                }
                continue;
            }
            if b.starts_with(b"MSTCL")
                || b.starts_with(b"MSTNAK")
                || b.starts_with(b"DISC")
                || b == p.bye
            {
                return Err("服务器已断开连接".into());
            }
            if relayed {
                if let Some(r) = input.unwrap().lock().map_err(|_| "音频队列异常")?.relay.as_mut() { r.network(b); }
            }
            if let Some((meta, end)) = headers.read(&c.mode, b, active.as_ref()) {
                last = Instant::now();
                if live {
                    // The handheld selects by talkgroup itself, as with any hotspot.
                    if let Some(r) = input.unwrap().lock().map_err(|_| "音频队列异常")?.relay.as_mut() { r.network(b); }
                }
                let play=live && (meta["destinationId"].as_u64()==c.target.parse::<u64>().ok() ||
                    (meta["callType"]=="Private" && meta["destinationId"].as_u64()==c.dmr_id.parse::<u64>().ok()));
                // A DMR sequence counter changes on every packet, even within one talkspurt.
                let same = active.as_ref().is_some_and(|a| {
                    if c.mode == "DMR" {
                        [
                            "sourceId",
                            "destinationId",
                            "gatewayId",
                            "streamId",
                            "slot",
                            "callType",
                        ]
                        .iter()
                        .all(|&key| a[key] == meta[key])
                    } else {
                        a == &meta
                    }
                });
                if end {
                    if same {
                        drain_speech!(true);
                        // Keep the last speech frame, not the sequence of the terminator.
                        emit("end", active.take().unwrap());
                    }
                } else {
                    if !same {
                        drain_speech!(true);
                        if let Some(old) = active.take() {
                            emit("end", old);
                        }
                        emit("rx", meta.clone());
                        active = Some(meta);
                    } else if c.mode == "DMR" && active.as_ref() != Some(&meta) {
                        emit("frame", meta.clone());
                        active = Some(meta);
                    }
                    // Embedded LC belongs to the received station even if this
                    // stream is metadata-only. Keep the audio destination filter.
                    if c.mode == "DMR" {
                        play_audio = play;
                        playout.push(b, Instant::now());
                        drain_speech!(false);
                    }
                    heard = last;
                }
            } else if c.mode == "M17" && b.starts_with(b"PING") {
                send(&s, &p.ping)?;
                last = Instant::now();
            } else if ack(&c.mode, b)
                || (c.mode == "DMR"
                    && b.starts_with(b"MSTPONG")
                    && b.get(7..11) == Some(c.peer().as_slice()))
                || matches!(
                    (c.mode.as_str(), n),
                    ("REF", 3) | ("DCS", 17 | 22) | ("XRF", 9) | ("FCS", 130)
                )
            {
                last = Instant::now();
            }
        }
        Ok(())
    })();
    if let Some(old) = active {
        emit("end", old);
    }
    let _ = audio.finish(&s, c);
    let _ = send(&s, &p.bye);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn setup(mode: &str) -> (UdpSocket, Config) {
        let server = UdpSocket::bind("127.0.0.1:0").unwrap();
        server
            .set_read_timeout(Some(Duration::from_secs(8)))
            .unwrap();
        let c = Config {
            name: if mode == "FCS" { "FCS00101" } else { "LOCAL" }.into(),
            mode: mode.into(),
            host: "127.0.0.1".into(),
            port: server.local_addr().unwrap().port(),
            callsign: "T3STE".into(),
            dmr_id: "1234567".into(),
            essid: "02".into(),
            target: "46001".into(),
            module: "B".into(),
            cc: 1,
            ipv6: false,
            auth: "bm".into(),
            iax_user: "test".into(),
            profile_url: "https://www.qrz.com".into(),
            alias: String::new(),
        };
        (server, c)
    }
    fn frame(flags: u8) -> [u8; 55] {
        let mut data = [0; 55];
        data[..4].copy_from_slice(b"DMRD");
        data[4] = 0x33;
        data[5..8].copy_from_slice(&4613253u32.to_be_bytes()[1..]);
        data[8..11].copy_from_slice(&46001u32.to_be_bytes()[1..]);
        data[11..15].copy_from_slice(&123456702u32.to_be_bytes());
        data[15] = flags;
        data[16..20].copy_from_slice(&77u32.to_be_bytes());
        data
    }
    #[test]
    fn no_short_or_data_packets() {
        for n in 0..53 {
            assert!(voice("DMR", &frame(0)[..n]).is_none());
        }
        assert!(voice("DMR", &frame(0xa7)).is_none());
        assert_eq!(
            voice("DMR", &frame(0x40)).unwrap().0["info"],
            "Slot1 Private 33"
        );
    }
    #[test]
    fn dmr_info_frame_number() {
        for (number, label) in [
            (0, "00"),
            (0x06, "06"),
            (0x33, "33"),
            (0x9f, "9f"),
            (255, "ff"),
        ] {
            let mut packet = frame(0x80);
            packet[4] = number;
            let meta = voice("DMR", &packet).unwrap().0;
            assert_eq!(meta["info"], format!("Slot2 Group {label}"));
            assert_eq!(meta["destinationId"], 46001);
        }
    }
    #[test]
    fn split_headers() {
        let mut h = HeaderState::default();
        h.read("P25", &[0x65, 0, 0, 91], None);
        let mut meta = h.read("P25", &[0x66, 0, 1, 1], None).unwrap().0;
        assert_eq!(meta["sourceId"], 257);
        assert_eq!(meta["destinationId"], 91);
        assert!(h.read("P25", &[0x80], Some(&meta)).unwrap().1);
        let mut header = [32; 56];
        header[..4].copy_from_slice(b"DSVT");
        header[4] = 16;
        header[42..47].copy_from_slice(b"T3STE");
        header[18..24].copy_from_slice(b"XRF001");
        meta = h.read("XRF", &header, None).unwrap().0;
        assert_eq!(meta["gatewayId"], "XRF001");
        assert_eq!(meta["callsign"], "T3STE");
        header[4] = 32;
        header[14] = 64;
        assert!(h.read("XRF", &header[..27], Some(&meta)).unwrap().1);
        header[13] = 9;
        assert!(h.read("XRF", &header[..27], Some(&meta)).is_none());
    }
    #[test]
    fn reject_invalid_account() {
        let (_, mut c) = setup("DMR");
        c.callsign = "N0CALL".into();
        assert!(c.validate().is_err());
        c.callsign = "T3STE".into();
        c.dmr_id = "".into();
        assert!(c.validate().is_err());
        c.dmr_id = "1234567".into();
        c.target = "0".into();
        assert!(c.validate().is_err());
    }
    #[test]
    fn dmr_alternate_unique_endpoints_in_preference_order() {
        use std::net::SocketAddr;
        let a: SocketAddr = "[::1]:30001".parse().unwrap();
        let b: SocketAddr = "[::1]:30002".parse().unwrap();
        let c: SocketAddr = "127.0.0.1:30003".parse().unwrap();
        let d: SocketAddr = "127.0.0.1:30004".parse().unwrap();
        assert_eq!(dmr_candidates(vec![a, b, a, c, d, c]), [a, c, b, d]);
        assert_eq!(dmr_candidates(vec![c, d, d, a, b, a]), [c, a, d, b]);
    }

    #[test]
    fn dmr_delayed_registration_and_duplicate_challenge() {
        let (s, c) = setup("DMR");
        let good = s.local_addr().unwrap();
        let peer = c.peer();
        let master = std::thread::spawn(move || {
            let mut b = [0; 512];
            let (n, addr) = s.recv_from(&mut b).unwrap();
            assert_eq!(n, 8);
            // Reply after the old timeout, then simulate a second delayed
            // copy. Neither a duplicate challenge nor unrelated traffic
            // should move the state machine to the configuration stage.
            std::thread::sleep(Duration::from_millis(770));
            assert_eq!(s.recv_from(&mut b).unwrap(), (8, addr));
            s.send_to(b"RPTACKtest", addr).unwrap();
            assert_eq!(s.recv_from(&mut b).unwrap(), (40, addr));
            s.send_to(b"RPTACKtest", addr).unwrap();
            s.send_to(b"DMRDignored", addr).unwrap();
            let ack = [&b"RPTACK"[..], &peer].concat();
            s.send_to(&ack, addr).unwrap();
            assert_eq!(s.recv_from(&mut b).unwrap(), (302, addr));
            s.send_to(&ack, addr).unwrap();
        });
        let result = dmr_connect(
            &c,
            &Packets::new(&c).unwrap().hello,
            "test-key",
            &AtomicBool::new(false),
            vec![good],
            Duration::from_millis(700),
            &mut |name, _| assert_eq!(name, "rptl_repeat"),
        );
        master.join().unwrap();
        assert!(result.is_ok(), "{result:?}");
    }

    #[test]
    fn dmr_no_reply_distinct_from_wrong_protocol() {
        for noise in [false, true] {
            let (s, c) = setup("DMR");
            let addr = s.local_addr().unwrap();
            let master = std::thread::spawn(move || {
                let mut b = [0; 512];
                let mut peers = std::collections::HashSet::new();
                for _ in 0..3 {
                    let (n, peer) = s.recv_from(&mut b).unwrap();
                    assert_eq!(n, 8);
                    assert!(peers.insert(peer));
                    if noise {
                        s.send_to(b"unrelated", peer).unwrap();
                    }
                    assert_eq!(s.recv_from(&mut b).unwrap(), (8, peer));
                }
            });
            let mut events = Vec::new();
            let err = dmr_connect(
                &c,
                &Packets::new(&c).unwrap().hello,
                "test-secret",
                &AtomicBool::new(false),
                vec![addr],
                Duration::from_millis(220),
                &mut |name, value| {
                    assert_eq!(value["endpoint"], addr.to_string());
                    assert_eq!(value["total"], 3);
                    assert!(!value.to_string().contains("test-secret"));
                    events.push(name.to_owned());
                },
            )
            .unwrap_err();
            master.join().unwrap();
            assert!(err.contains("RPTL") && err.contains("IPv4") && err.contains("已停止重试"));
            assert!(err.contains(if noise {
                "非预期数据包"
            } else {
                "未收到节点回包"
            }));
            assert!(!err.contains("test-secret"));
            assert_eq!(
                events,
                [
                    "rptl_repeat",
                    "retry",
                    "rptl_repeat",
                    "retry",
                    "rptl_repeat"
                ]
            );
        }
    }

    #[test]
    fn dmr_immediate_cancel_never_resends() {
        let (s, c) = setup("DMR");
        let addr = s.local_addr().unwrap();
        let stop = std::sync::Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let master = std::thread::spawn(move || {
            let mut buf = [0; 512];
            assert_eq!(s.recv(&mut buf).unwrap(), 8);
            flag.store(true, Ordering::Release);
            s.set_read_timeout(Some(Duration::from_millis(480)))
                .unwrap();
            assert_eq!(read_datagram(&s, &mut buf).unwrap(), 0);
        });
        let err = dmr_connect(
            &c,
            &Packets::new(&c).unwrap().hello,
            "test",
            &stop,
            vec![addr],
            Duration::from_millis(500),
            &mut |_, _| panic!(),
        )
        .unwrap_err();
        master.join().unwrap();
        assert!(err.contains("取消"));
    }

    #[test]
    fn dmr_silent_preferred_family_uses_other_udp_family() {
        for prefer_v6 in [true, false] {
            let (v4, c) = setup("DMR");
            // Some CI kernels disable IPv6 even on loopback.
            let Ok(v6) = UdpSocket::bind("[::1]:0") else {
                eprintln!("IPv6 loopback unavailable");
                return;
            };
            v6.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let (silent, master) = if prefer_v6 { (v6, v4) } else { (v4, v6) };
            let first = silent.local_addr().unwrap();
            let good = master.local_addr().unwrap();
            let peer = c.peer();
            let worker = std::thread::spawn(move || {
                let mut b = [0; 512];
                let (n, addr) = master.recv_from(&mut b).unwrap();
                assert_eq!(&b[..n], [&b"RPTL"[..], &peer].concat());
                master.send_to(b"RPTACK1234", addr).unwrap();
                assert_eq!(master.recv_from(&mut b).unwrap(), (40, addr));
                let ack = [&b"RPTACK"[..], &peer].concat();
                master.send_to(&ack, addr).unwrap();
                assert_eq!(master.recv_from(&mut b).unwrap(), (302, addr));
                master.send_to(&ack, addr).unwrap();
            });
            let mut switches = 0;
            let result = dmr_connect(
                &c,
                &Packets::new(&c).unwrap().hello,
                "test-key",
                &AtomicBool::new(false),
                vec![first, first, good],
                Duration::from_millis(350),
                &mut |event, data| {
                    if event == "retry" {
                        switches += 1;
                        assert_eq!(data["endpoint"], good.to_string());
                        assert_eq!(data["family"], if prefer_v6 { "IPv4" } else { "IPv6" });
                        assert_eq!(data["total"], 4);
                        assert!(data["reason"].as_str().unwrap().contains(&first.to_string()));
                    }
                },
            ).unwrap();
            worker.join().unwrap();
            assert_eq!(switches, 1);
            assert_eq!(result.peer_addr().unwrap(), good);
        }
    }

    #[test]
    fn dmr_first_login_loss_keeps_local_port() {
        // This endpoint can only answer the second registration from the
        // same UDP address, e.g. if the first response never reached us.
        let (s, c) = setup("DMR");
        let good = s.local_addr().unwrap();
        let peer = c.peer();
        let master = std::thread::spawn(move || {
            let mut b = [0; 512];
            let (n, addr) = s.recv_from(&mut b).unwrap();
            assert_eq!(&b[..n], [&b"RPTL"[..], &peer].concat());
            let (n, again) = s.recv_from(&mut b).unwrap();
            assert_eq!(
                again, addr,
                "switched source ports after one lost registration"
            );
            assert_eq!(&b[..n], [&b"RPTL"[..], &peer].concat());
            s.send_to(b"RPTACKabcd", addr).unwrap();
            assert_eq!(s.recv_from(&mut b).unwrap(), (40, addr));
            let ack = [&b"RPTACK"[..], &peer].concat();
            s.send_to(&ack, addr).unwrap();
            assert_eq!(s.recv_from(&mut b).unwrap(), (302, addr));
            s.send_to(&ack, addr).unwrap();
        });
        let mut events = Vec::new();
        let result = dmr_connect(
            &c,
            &Packets::new(&c).unwrap().hello,
            "test-key",
            &AtomicBool::new(false),
            vec![good],
            Duration::from_millis(390),
            &mut |name, _| events.push(name.to_owned()),
        );
        master.join().unwrap();
        assert!(result.is_ok(), "{result:?}");
        assert_eq!(events, ["rptl_repeat"]);
    }
    #[test]
    fn dmr_lost_ack_or_silent_address_restarts_handshake() {
        for lost in 1..4 {
            let (s, c) = setup("DMR");
            let (silent, _) = setup("DMR");
            let good = s.local_addr().unwrap();
            let first = if lost == 3 {
                silent.local_addr().unwrap()
            } else {
                good
            };
            let peer = c.peer();
            let master = std::thread::spawn(move || {
                let mut b = [0; 512];
                let mut old = None;
                for round in (if lost == 3 { 1 } else { 0 })..2 {
                    let (n, addr) = s.recv_from(&mut b).unwrap();
                    assert_eq!(&b[..n], [&b"RPTL"[..], &peer].concat());
                    assert_ne!(old, Some(addr));
                    old = Some(addr);
                    let salt = [round as u8; 4];
                    s.send_to(&[&b"RPTACK"[..], &salt].concat(), addr).unwrap();
                    assert_eq!(s.recv_from(&mut b).unwrap(), (40, addr));
                    assert_eq!(&b[8..40], &Sha256::digest([&salt[..], b"key"].concat())[..]);
                    if round == 0 && lost == 1 {
                        continue;
                    }
                    let ack = [&b"RPTACK"[..], &peer].concat();
                    s.send_to(&ack, addr).unwrap();
                    assert_eq!(s.recv_from(&mut b).unwrap(), (302, addr));
                    if round == 1 {
                        s.send_to(&ack, addr).unwrap();
                    }
                }
            });
            let mut count = 0;
            dmr_connect(
                &c,
                &Packets::new(&c).unwrap().hello,
                "key",
                &AtomicBool::new(false),
                vec![first, good],
                Duration::from_millis(280),
                &mut |event, _| {
                    if event == "retry" {
                        count += 1;
                    }
                },
            )
            .unwrap();
            assert_eq!(count, 1);
            master.join().unwrap();
        }
    }
    #[test]
    fn dmr_cancel_does_not_contact_another_address() {
        let (server, c) = setup("DMR");
        let (other, _) = setup("DMR");
        let cancel = AtomicBool::new(false);
        let result = dmr_connect(
            &c,
            &Packets::new(&c).unwrap().hello,
            "test",
            &cancel,
            vec![server.local_addr().unwrap(), other.local_addr().unwrap()],
            Duration::from_millis(100),
            &mut |event, _| {
                if event == "retry" {
                    cancel.store(true, Ordering::Release);
                }
            },
        );
        assert!(result.unwrap_err().contains("取消"));
        other.set_nonblocking(true).unwrap();
        assert_eq!(
            other.recv_from(&mut [0; 512]).unwrap_err().kind(),
            ErrorKind::WouldBlock
        );
    }

    #[test]
    fn dmr_rejection_stages() {
        for (step, label) in ["RPTL", "RPTK", "RPTC"].into_iter().enumerate() {
            let (s, mut c) = setup("DMR");
            c.auth = "bm".into();
            c.essid = "03".into();
            let peer = c.peer();
            let master = std::thread::spawn(move || {
                let mut b = [0; 512];
                let (_, addr) = s.recv_from(&mut b).unwrap();
                s.connect(addr).unwrap();
                if step > 0 {
                    s.send(b"RPTACKabcd").unwrap();
                    assert_eq!(s.recv(&mut b).unwrap(), 40);
                }
                if step > 1 {
                    s.send(&[&b"RPTACK"[..], &peer].concat()).unwrap();
                    assert_eq!(s.recv(&mut b).unwrap(), 302);
                }
                s.send(&[&b"MSTNAK"[..], &peer].concat()).unwrap();
            });
            let error =
                run(&c, "dummy-secret", &AtomicBool::new(false), |_, _| panic!()).unwrap_err();
            assert!(
                error.contains(label)
                    && error.contains("123456703")
                    && !error.contains("dummy-secret")
            );
            master.join().unwrap();
        }
    }
    #[test]
    fn dmr_rejected_never_online() {
        let (s, c) = setup("DMR");
        let master = std::thread::spawn(move || {
            let mut b = [0; 64];
            let (_, addr) = s.recv_from(&mut b).unwrap();
            s.send_to(b"MSTNAK0000", addr).unwrap();
        });
        let result = run(&c, "invalid", &AtomicBool::new(false), |_, _| {
            panic!("unexpected online event")
        });
        assert!(result.unwrap_err().contains("拒绝"));
        master.join().unwrap();
    }
    #[test]
    fn dmr_profile_fields() {
        let (_, mut c) = setup("DMR");
        c.essid = "03".into();
        let b = c.profile();
        assert_eq!(b.len(), 302);
        assert_eq!(&b[4..8], &123456703u32.to_be_bytes());
        for cc in 0..=15 {
            c.cc = cc;
            let profile = c.profile();
            assert_eq!(&profile[36..38], format!("{cc:02}").as_bytes());
            assert_eq!(&profile[..36], &b[..36]);
            assert_eq!(&profile[38..], &b[38..]);
        }
        assert_eq!(&b[78..97], field("WavePilot", 19));
        assert_eq!(&b[98..222], field("https://www.qrz.com", 124));
        assert_eq!(&b[262..], field("MMDVM_WavePilot", 40));
        c.profile_url = "https://example.org/?token=secret".into();
        assert!(c.profile()[98..222].iter().all(|c| *c == b' '));
    }
    #[test]
    fn dmr_link_flow() {
        let (s, c) = setup("DMR");
        let master = std::thread::spawn(move || {
            let mut b = [0; 1024];
            let (n, addr) = s.recv_from(&mut b).unwrap();
            s.connect(addr).unwrap();
            assert_eq!(n, 8);
            assert_eq!(&b[..4], b"RPTL");
            let peer = 123456702u32.to_be_bytes();
            assert_eq!(b[4..8], peer);
            s.send(b"RPTACKabcd").unwrap();
            let n = s.recv(&mut b).unwrap();
            assert_eq!(n, 40);
            assert_eq!(&b[..4], b"RPTK");
            assert_eq!(&b[8..40], &Sha256::digest(b"abcdtest-key")[..]);
            let ok = [&b"RPTACK"[..], &peer].concat();
            s.send(&ok).unwrap();
            let n = s.recv(&mut b).unwrap();
            assert_eq!(n, 302);
            assert_eq!(&b[..4], b"RPTC");
            assert_eq!(&b[8..16], b"T3STE   ");
            assert_eq!(&b[16..38], b"4388000004388000000101");
            assert_eq!(&b[222..230], b"20261213");
            assert_eq!(b[97], b'4');
            assert!(b[262..].starts_with(b"MMDVM_WavePilot"));
            s.send(&ok).unwrap();
            // Metadata-only receiver: GPS Info at 112.5 E, 22.5 N, with two
            // fragments arriving out of order. No PCM should be emitted.
            let parts = [0x21002100u32, 0xa0000000, 0x09002109, 0x88a08128];
            s.send(&frame(0xa1)).unwrap();
            for n in [1, 3, 2, 4] {
                let mut packet = frame(0x80 | n);
                packet[4] = 0x33 + n;
                let payload = (parts[n as usize - 1] as u64) << 4;
                packet[34..39].copy_from_slice(&payload.to_be_bytes()[3..]);
                s.send(&packet).unwrap();
            }
            s.send(&frame(0xa2)).unwrap();
            let n = s.recv(&mut b).unwrap();
            assert_eq!(&b[..n], [&b"RPTPING"[..], &peer].concat());
            s.send(&[&b"MSTPONG"[..], &peer].concat()).unwrap();
            s.send(&frame(0xc0)).unwrap();
            let n = s.recv(&mut b).unwrap();
            assert_eq!(&b[..n], [&b"RPTCL"[..], &peer].concat());
        });
        let stop = AtomicBool::new(false);
        let mut events = vec![];
        run(&c, "test-key", &stop, |event, v| {
            if event == "rx" && v["info"] == "Slot2 Private 33" {
                stop.store(true, Ordering::Release);
            }
            events.push((event.to_owned(), v));
        })
        .unwrap();
        master.join().unwrap();
        assert_eq!(
            events.iter().map(|e| &e.0[..]).collect::<Vec<_>>(),
            ["online", "rx", "frame", "frame", "frame", "frame", "position", "end", "rx", "end"]
        );
        let meta = &events[1].1;
        assert_eq!(meta["sourceId"], 4613253);
        assert_eq!(meta["destinationId"], 46001);
        assert_eq!(meta["gatewayId"], 123456702);
        assert_eq!(meta["info"], "Slot2 Group 33");
        assert_eq!(events[6].1["sourceId"], meta["sourceId"]);
        assert_eq!(events[6].1["streamId"], meta["streamId"]);
        assert_eq!(events[6].1["lon"], 112.5);
        assert_eq!(events[6].1["lat"], 22.5);
        assert_eq!(events[7].1["info"], "Slot2 Group 37");
    }
    #[test]
    fn iax_registration() {
        let (s, mut c) = setup("IAX");
        c.auth = "iax".into();
        let master = std::thread::spawn(move || {
            let mut b = [0; 1024];
            let (n, addr) = s.recv_from(&mut b).unwrap();
            s.connect(addr).unwrap();
            assert_eq!(b[11], 13);
            assert_eq!(&b[14..18], b"test");
            assert_eq!(n, 22);
            let mut res = vec![
                128,
                4,
                b[0] & 127,
                b[1],
                0,
                0,
                0,
                1,
                0,
                1,
                6,
                14,
                14,
                2,
                0,
                2,
                15,
                3,
                97,
                98,
                99,
            ];
            s.send(&res).unwrap();
            let n = s.recv(&mut b).unwrap();
            assert_eq!(&b[n - 32..n], b"e80b5017098950fc58aad83c8c14978e");
            res.truncate(12);
            res[8] = 1;
            res[9] = 2;
            res[11] = 15;
            s.send(&res).unwrap();
            s.recv(&mut b).unwrap();
            assert_eq!(b[11], 4);
            s.recv(&mut b).unwrap();
            assert_eq!(b[11], 17);
            res[2] = b[0] & 127;
            res[3] = b[1];
            s.send(&res).unwrap();
        });
        let stop = AtomicBool::new(false);
        run(&c, "def", &stop, |event, _| {
            assert_eq!(event, "online");
            stop.store(true, Ordering::Release);
        })
        .unwrap();
        master.join().unwrap();
    }
    #[test]
    fn reflector_logins() {
        for (mode, length, response) in [
            ("M17", 11, &b"ACKN"[..]),
            ("YSF", 14, b"YSFPLOCAL     "),
            ("NXDN", 17, b"NXDNPLOCAL     12"),
            ("P25", 11, b"\xf0LOCAL     "),
            ("FCS", 25, b"ACK    "),
            ("REF", 5, b"\x08\xc0\x04\x00OKRW"),
            ("XRF", 11, b"T3STE   DBACK\0"),
            ("DCS", 519, b"T3STE   DBACK\0"),
        ] {
            let (s, c) = setup(mode);
            let master = std::thread::spawn(move || {
                let mut b = [0; 1024];
                let (n, addr) = s.recv_from(&mut b).unwrap();
                s.connect(addr).unwrap();
                assert_eq!(n, length);
                if mode == "REF" {
                    s.send(&b[..n]).unwrap();
                    assert_eq!(s.recv(&mut b).unwrap(), 28);
                }
                s.send(response).unwrap();
                assert!(s.recv(&mut b).unwrap() > 0);
            });
            let stop = AtomicBool::new(false);
            run(&c, "", &stop, |event, _| {
                assert_eq!(event, "online");
                stop.store(true, Ordering::Release);
            })
            .unwrap();
            master.join().unwrap();
        }
    }
}
