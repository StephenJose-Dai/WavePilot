//! C4FM (YSF, FCS) and D-STAR (REF, XRF, DCS) through an MMDVM modem. The bursts
//! stay as the radio sent them, only the network envelope changes.
use super::*;

pub const DSTAR_HEADER: u8 = 0x10;
pub const DSTAR_DATA: u8 = 0x11;
pub const DSTAR_LOST: u8 = 0x12;
pub const DSTAR_END: u8 = 0x13;
pub const YSF_DATA: u8 = 0x20;
pub const YSF_LOST: u8 = 0x21;
const SYNC: [u8; 3] = [0x55, 0x2d, 0x16];
// A frame of silence, with and without the marker that opens every 21 frames.
const QUIET: [u8; 9] = [0x9e, 0x8d, 0x32, 0x88, 0x26, 0x1a, 0x3f, 0x61, 0xe8];
const NO_DATA: [u8; 3] = [0x16, 0x29, 0xf5];

pub fn supported(mode: &str) -> bool { matches!(mode, "YSF" | "FCS" | "REF" | "XRF" | "DCS") }
fn fusion(mode: &str) -> bool { matches!(mode, "YSF" | "FCS") }

/// 0 header, 1 voice, 2 terminator. None if the frame information is damaged.
pub fn fusion_kind(frame: &[u8]) -> Option<u8> {
    let air = unpack(frame.get(5..30)?);
    // Rate 1/2 code with 16 states. Keep the best path into every state.
    let mut paths: Vec<(u32, u128)> = (0..16).map(|s| (if s == 0 { 0 } else { 1000 }, 0)).collect();
    for i in 0..100 {
        let n = 2 * (i / 5) + 40 * (i % 5);
        let mut next = vec![(u32::MAX, 0u128); 16];
        for (state, (cost, bits)) in paths.iter().enumerate() {
            let d = |k: usize| (state >> (k - 1)) as u8 & 1;
            for b in 0..2u8 {
                let wrong = (air[n] ^ b ^ d(3) ^ d(4)) as u32 + (air[n + 1] ^ b ^ d(1) ^ d(2) ^ d(4)) as u32;
                let to = (state << 1 | b as usize) & 15;
                if cost + wrong < next[to].0 { next[to] = (cost + wrong, bits << 1 | b as u128); }
            }
        }
        paths = next;
    }
    let word = paths.iter().min_by_key(|p| p.0)?.1 >> 4; // 4 x 24 bits after the tail
    let info = (0..4).fold(0u64, |a, i| a << 12 | (word >> (84 - 24 * i)) as u64 & 0xfff);
    let sum = !(16..48).rev().fold(0u16, |c, i| {
        let top = (c >> 15) as u64 ^ (info >> i & 1);
        c << 1 ^ if top != 0 { 0x1021 } else { 0 }
    });
    (sum == info as u16).then_some((info >> 46) as u8)
}
fn crc(b: &[u8]) -> [u8; 2] {
    (!b.iter().fold(0xffffu16, |c, x| (0..8).fold(c ^ *x as u16, |c, _| if c & 1 != 0 { c >> 1 ^ 0x8408 } else { c >> 1 }))).to_le_bytes()
}
fn dstar_header(rpt2: &[u8], rpt1: &[u8], names: &[u8]) -> [u8; 41] {
    let mut h = [0; 41];
    h[3..11].copy_from_slice(&rpt2[..8]);
    h[11..19].copy_from_slice(&rpt1[..8]);
    h[19..39].copy_from_slice(&names[..20]);
    let sum = crc(&h[..39]);
    h[39..].copy_from_slice(&sum);
    h
}
/// Own node with its module, as used at login.
fn node(c: &Config, module: u8) -> Vec<u8> { let mut v = field(&c.callsign, 8); v[7] = module; v }

pub enum Step { Start(Value), Send(Vec<u8>), End }
struct Call { id: u16, count: u32, header: [u8; 41], started: Instant }
#[derive(Default)]
pub struct Uplink { call: Option<Call>, last: Option<Instant>, blocked: bool }
impl Uplink {
    pub fn active(&self) -> bool { self.call.is_some() }
    fn ambe(c: &Config, call: &mut Call, data: &[u8], end: bool) -> Vec<u8> {
        let seq = (call.count % 21) as u8 | if end { 0x40 } else { 0 };
        let id = call.id.to_be_bytes();
        let n = call.count;
        call.count += 1;
        if c.mode == "DCS" {
            let mut p = [&b"0001"[..], &call.header[..39], &id, &[seq], data].concat();
            if end { p[55..58].copy_from_slice(&[0x55; 3]); }
            p.extend(&n.to_le_bytes()[..3]);
            p.extend([1, 0, 0x21]);
            p.resize(100, 0);
            return p;
        }
        let mut p = [&b"DSVT\x20\0\0\0\x20\0\x02\x01"[..], &id, &[seq], data].concat();
        if c.mode == "REF" {
            if end { p.truncate(24); p.extend([0x55, 0x55, 0x55, 0x55, 0xc8, 0x7a]); }
            p = [&[p.len() as u8 + 2, 0x80][..], &p].concat();
        }
        p
    }
    pub fn end(&mut self, c: &Config) -> Vec<Step> {
        let Some(mut call) = self.call.take() else { return vec![] };
        if fusion(&c.mode) { return vec![Step::End]; }
        let last = [&QUIET[..], &if call.count % 21 == 0 { SYNC } else { NO_DATA }].concat();
        vec![Step::Send(Self::ambe(c, &mut call, &last, true)), Step::End]
    }
    pub fn interrupt(&mut self, c: &Config) -> Vec<Step> { self.blocked = self.active(); self.end(c) }
    pub fn idle(&mut self, c: &Config, now: Instant) -> Vec<Step> {
        if self.last.is_some_and(|t| now - t > Duration::from_millis(600)) {
            self.last = None;
            self.blocked = false;
            return self.end(c);
        }
        vec![]
    }
    fn begin(&mut self, header: [u8; 41], now: Instant) -> u16 {
        let id = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_micros() as u16 | 1;
        self.call = Some(Call { id, count: 0, header, started: now });
        id
    }
    pub fn frame(&mut self, command: u8, data: &[u8], c: &Config, limit: Duration, now: Instant) -> Vec<Step> {
        let mut out = vec![];
        if matches!(command, DSTAR_LOST | DSTAR_END | YSF_LOST) { self.blocked = false; return self.end(c); }
        self.last = Some(now);
        if self.blocked { return out; }
        if self.call.as_ref().is_some_and(|x| now - x.started >= limit) { self.blocked = true; return self.end(c); }
        match command {
            YSF_DATA if fusion(&c.mode) && data.len() >= 121 => {
                let f = &data[1..121];
                let kind = fusion_kind(f);
                if self.call.is_none() {
                    // A stray terminator or noise does not open the network.
                    if !matches!(kind, Some(0 | 1)) { return out; }
                    let id = self.begin([0; 41], now);
                    out.push(Step::Start(json!({"callsign":c.callsign,"destinationId":"ALL","streamId":id.to_string(),"info":c.mode,"rf":true})));
                }
                let end = kind == Some(2);
                let call = self.call.as_mut().unwrap();
                let p = if c.mode == "YSF" {
                    let flags = (call.count as u8 & 0x7f) << 1 | end as u8;
                    [&b"YSFD"[..], &field(&c.callsign, 10), &field(&c.callsign, 10), &field("ALL", 10), &[flags], f].concat()
                } else {
                    let mut p = f.to_vec();
                    p.push(b' ');
                    p.extend(field(c.name.split_whitespace().next().unwrap_or(""), 8));
                    p.push(b' ');
                    p
                };
                call.count += 1;
                out.push(Step::Send(p));
                if end { out.extend(self.end(c)); }
            }
            DSTAR_HEADER if !fusion(&c.mode) && data.len() >= 41 => {
                if crc(&data[..39]) != data[39..41] { return out; }
                out.extend(self.end(c));
                let mut reflector = field(&c.name, 8);
                reflector[7] = c.module.as_bytes()[0];
                // Reflectors carry conversations only. Commands such as "       E" stay local.
                let names = [&b"CQCQCQ  "[..], &data[27..39]].concat();
                let h = dstar_header(&reflector, &node(c, b'D'), &names);
                let id = self.begin(h, now);
                out.push(Step::Start(json!({"callsign":call(&data[27..35]),"destinationId":call(&reflector),"streamId":id.to_string(),"info":c.mode,"rf":true})));
                if c.mode != "DCS" {
                    let mut p = [&b"DSVT\x10\0\0\0\x20\0\x02\x01"[..], &id.to_be_bytes(), &[0x80], &h].concat();
                    if c.mode == "REF" { p = [&[58, 0x80][..], &p].concat(); }
                    out.push(Step::Send(p));
                }
            }
            DSTAR_DATA if !fusion(&c.mode) && data.len() >= 12 => {
                let Some(x) = &mut self.call else { return out };
                // The receiver marks the start of each group itself.
                if data[9..12] == SYNC { x.count = x.count.div_ceil(21) * 21; }
                out.push(Step::Send(Self::ambe(c, x, &data[..12], false)));
            }
            _ => {}
        }
        out
    }
}

struct Play { id: [u8; 3], next: u8, started: Instant, wait: VecDeque<(u8, Vec<u8>)>, last: Instant, ended: bool }
/// Network to radio. Frames wait briefly, so that a late packet does not break the transmission.
pub struct Downlink { mode: String, own: Vec<u8>, gateway: Vec<u8>, limit: Duration, play: Option<Play>, done: Option<[u8; 3]> }
impl Downlink {
    pub fn new(c_mode: &str, callsign: &str, limit: Duration) -> Self {
        let mut own = field(callsign, 8);
        let mut gateway = own.clone();
        own[7] = b'D';
        gateway[7] = b'G';
        Self { mode: c_mode.into(), own, gateway, limit, play: None, done: None }
    }
    fn lead(&self) -> Duration { Duration::from_millis(if fusion(&self.mode) { 300 } else { 200 }) }
    fn header(&self, names: &[u8]) -> (u8, Vec<u8>) {
        (DSTAR_HEADER, dstar_header(&self.own, &self.gateway, names).to_vec())
    }
    pub fn push(&mut self, b: &[u8], now: Instant) -> Vec<(u8, Vec<u8>)> {
        // id, sequence, end, frame, station fields of a D-STAR header
        let (id, seq, end, frame, names): ([u8; 3], u8, bool, Option<&[u8]>, Option<&[u8]>) = match self.mode.as_str() {
            "YSF" if b.starts_with(b"YSFD") && b.len() == 155 =>
                (crc(&b[4..24])[..].iter().copied().chain([1]).collect::<Vec<_>>().try_into().unwrap(), b[34] >> 1, b[34] & 1 != 0, Some(&b[35..]), None),
            "FCS" if b.len() == 130 => {
                let next = self.play.as_ref().map_or(0, |p| p.wait.back().map_or(p.next, |w| w.0.wrapping_add(1) % 128));
                ([1, 1, 1], next, fusion_kind(b) == Some(2), Some(&b[..120]), None)
            }
            "DCS" if b.starts_with(b"0001") && b.len() >= 100 =>
                ([b[43], b[44], 2], b[45] & 0x1f, b[45] & 0x40 != 0, Some(&b[46..58]), Some(&b[23..43])),
            "REF" | "XRF" => {
                let d = if self.mode == "REF" { b.get(2..).unwrap_or_default() } else { b };
                if !d.starts_with(b"DSVT") || d.len() < 27 { return vec![]; }
                let id = [d[12], d[13], 2];
                if d[4] == 0x10 && d.len() >= 56 { (id, 0, false, None, Some(&d[34..54])) }
                else if d[4] == 0x20 { (id, d[14] & 0x1f, d[14] & 0x40 != 0, Some(&d[15..27]), None) }
                else { return vec![] }
            }
            _ => return vec![],
        };
        let mut out = vec![];
        let dstar = !fusion(&self.mode);
        if self.play.as_ref().is_some_and(|p| p.id != id) || dstar && self.done == Some(id) { return out; }
        if self.play.is_none() {
            // D-STAR needs a header with callsigns. DCS repeats it in every packet.
            if end || dstar && names.is_none() { return out; }
            if let Some(names) = names { out.push(self.header(names)); }
            self.play = Some(Play { id, next: seq, started: now, wait: VecDeque::new(), last: now, ended: false });
            self.done = None;
        }
        let p = self.play.as_mut().unwrap();
        p.last = now;
        p.ended |= end;
        if let Some(f) = frame.filter(|_| !(end && dstar)) { p.wait.push_back((seq, f.to_vec())); }
        out
    }
    pub fn poll(&mut self, now: Instant) -> Vec<(u8, Vec<u8>)> {
        let mut out = vec![];
        let lead = self.lead();
        let dstar = !fusion(&self.mode);
        let (cycle, window) = if dstar { (21, 10) } else { (128, 64) };
        let Some(p) = &mut self.play else { return out };
        if now - p.started < lead && !p.ended { return out; }
        while let Some(best) = (0..p.wait.len()).min_by_key(|&i| (p.wait[i].0 + cycle - p.next % cycle) % cycle) {
            let gap = (p.wait[best].0 % cycle + cycle - p.next % cycle) % cycle;
            if gap >= window { p.wait.remove(best); continue; } // came too late
            // Give a swapped or delayed packet a moment before filling the hole.
            if gap > 0 && !p.ended && p.wait.len() < 3 { break; }
            if gap > 0 && dstar {
                out.push((DSTAR_DATA, [&QUIET[..], &if p.next % 21 == 0 { SYNC } else { NO_DATA }].concat()));
                p.next = (p.next + 1) % cycle;
                continue;
            }
            // C4FM has no universal silence. The radio bridges a missing frame.
            let (seq, f) = p.wait.remove(best).unwrap();
            p.next = (seq + 1) % cycle;
            out.push(if dstar { (DSTAR_DATA, f) } else { (YSF_DATA, [&[0][..], &f].concat()) });
        }
        let silent = now - p.last > Duration::from_millis(if dstar { 500 } else { 800 });
        if p.ended || silent || now - p.started >= self.limit {
            self.done = Some(p.id);
            self.play = None;
            if dstar { out.push((DSTAR_END, vec![])); }
        }
        out
    }
    pub fn clear(&mut self) { self.play = None; }
}

#[cfg(test)]
#[path = "modes_tests.rs"]
mod tests;
