//! DMR bursts between a radio modem and the network link. The voice stays
//! encoded all the way, so the handheld decides on quality, alias and position.
use super::*;
#[path = "modes.rs"]
pub mod modes;

const BS_VOICE: u64 = 0x755fd7df75f7;
const MS_VOICE: u64 = 0x7f7d5dd57dfd;
const MS_DATA: u64 = 0xd5d7f77fd757;
pub const HEADER: u8 = 0x41;
pub const TERMINATOR: u8 = 0x42;
pub const VOICE_SYNC: u8 = 0x20;
pub type Frame = [u8; 33];

pub enum Burst {
    Air(u8, Frame),
    Lost,
    /// Another mode: modem command and its data.
    Other(u8, Vec<u8>),
}
/// Where the position of the own station comes from.
#[derive(Clone, Copy, Default, PartialEq, Debug, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Locate {
    /// The handheld if it sends one, otherwise this computer.
    #[default]
    Auto,
    Handheld,
    System,
    Off,
}
/// Shared by the network thread and the modem thread. Exists while a modem runs.
pub struct Relay {
    pub up: VecDeque<Burst>,
    pub down: VecDeque<Vec<u8>>,
    pub slot: u8,
    pub transmit: bool,
    pub interrupt: bool,
    pub limit: Duration,
    pub locate: Locate,
    pub position: Option<[f64; 3]>,
}
impl Relay {
    pub fn new(limit: Duration) -> Self {
        Self { up: VecDeque::new(), down: VecDeque::new(), slot: 2, transmit: false, interrupt: false, limit, locate: Locate::Auto, position: None }
    }
    pub fn network(&mut self, packet: &[u8]) {
        if self.down.len() < 200 { self.down.push_back(packet.to_vec()); }
    }
}

/// Single error correction of a systematic Hamming word.
fn fix(word: &mut [u8], k: usize, masks: &[u16; 4]) {
    let syndrome: Vec<u8> = parity(&word[..k], masks).iter().zip(&word[k..]).map(|(a, b)| a ^ b).collect();
    if syndrome.iter().all(|&b| b == 0) { return; }
    let hit = (0..k).find(|i| (0..4).all(|j| (masks[j] >> (k - 1 - i)) as u8 & 1 == syndrome[j]))
        .or_else(|| (syndrome.iter().sum::<u8>() == 1).then(|| k + syndrome.iter().position(|&b| b == 1).unwrap()));
    if let Some(i) = hit { word[i] ^= 1; }
}
/// Link control of a voice header or terminator, checked by its RS(12,9) sum.
pub fn full_lc(data: &Frame, end: bool) -> Option<[u8; 9]> {
    let mut air = unpack(data);
    air.drain(98..166);
    let mut m: Vec<u8> = (0..196).map(|i| air[(i * 181) % 196]).collect();
    for _ in 0..3 {
        for col in 1..=15 {
            let mut word: Vec<u8> = (0..13).map(|r| m[col + r * 15]).collect();
            fix(&mut word, 9, &H13);
            for (r, b) in word.into_iter().enumerate() { m[col + r * 15] = b; }
        }
        for row in 0..9 { fix(&mut m[1 + row * 15..16 + row * 15], 11, &H15); }
    }
    let raw: Vec<u8> = (0..9).flat_map(|r| m[1 + r * 15..12 + r * 15].to_vec()).skip(3).collect();
    let all = bytes(&raw);
    let lc: [u8; 9] = all[..9].try_into().ok()?;
    let sum = checksum(&lc).map(|x| x ^ if end { 0x99 } else { 0x96 });
    (all[9..12] == sum).then_some(lc)
}
fn talk(lc: &[u8]) -> bool {
    matches!(lc[0] & 0x3f, 0 | 3) && lc[1] == 0 && lc[6..9] != [0; 3] && lc[3..6] != [0; 3]
}
fn with_middle(data: &[u8], middle: u64) -> Frame {
    let mut b = unpack(data);
    b.splice(108..156, bits(middle, 48));
    bytes(&b).try_into().unwrap()
}
/// Sync or colour code for the local side. The embedded data stays.
fn dress(data: &[u8], n: usize, cc: u8, sync: u64) -> Frame {
    if n == 0 { return with_middle(data, sync); }
    let mut b = unpack(data);
    let q = quality(n, cc);
    b[108..116].copy_from_slice(&q[..8]);
    b[148..156].copy_from_slice(&q[8..]);
    bytes(&b).try_into().unwrap()
}

struct Call { header: [u8; 20], lc: [u8; 9], seq: u8, started: Instant, voice: Vocoder,
    own: bool, rounds: usize, plan: Vec<Embedded>, alias: Vec<[u8; 9]>, extra: Option<[u8; 9]>, heard: GpsReader }
/// From the handheld to the network.
#[derive(Default)]
pub struct Uplink {
    call: Option<Call>,
    parts: [Option<Vec<u8>>; 4],
    last: Option<Instant>,
    blocked: bool, // interrupted or over the time limit, until the handheld stops
    located: bool, // this handheld has a GPS receiver of its own
    pub locate: Locate,
    pub position: Option<[f64; 3]>,
}
pub enum Sent { Start(Vec<u8>), Voice(Vec<u8>, Vec<i16>), End(Vec<u8>), Report(Value) }
impl Uplink {
    pub fn active(&self) -> bool { self.call.is_some() }
    fn packet(call: &mut Call, flags: u8, data: &[u8]) -> Vec<u8> {
        let mut h = call.header;
        h[4] = call.seq;
        call.seq = call.seq.wrapping_add(1);
        h[15] |= flags;
        [&h[..], data, &[0, 0]].concat()
    }
    fn start(&mut self, lc: [u8; 9], c: &Config, slot: u8, now: Instant) -> Sent {
        // The talkgroup and ID are the ones programmed into the handheld.
        let mut header = Stream::new(c, slot, lc[0] & 0x3f == 3).header;
        header[5..8].copy_from_slice(&lc[6..9]);
        header[8..11].copy_from_slice(&lc[3..6]);
        let mut call = Call { header, lc, seq: 0, started: now, voice: codec(),
            own: c.dmr_id.parse() == Ok(id24(&lc[6..9])), rounds: 0, plan: vec![], alias: alias_lc(&c.alias), extra: None, heard: GpsReader::default() };
        call.plan = schedule(call.alias.len());
        let first = Self::packet(&mut call, 0x21, &control(&lc, c.cc, false));
        self.call = Some(call);
        Sent::Start(first)
    }
    pub fn end(&mut self, c: &Config) -> Option<Sent> {
        self.parts = Default::default();
        self.call.take().map(|mut call| { let lc = call.lc; Sent::End(Self::packet(&mut call, 0x22, &control(&lc, c.cc, true))) })
    }
    pub fn interrupt(&mut self, c: &Config) -> Option<Sent> {
        self.blocked = self.active();
        self.end(c)
    }
    pub fn burst(&mut self, b: Burst, c: &Config, slot: u8, limit: Duration, now: Instant) -> Vec<Sent> {
        let Burst::Air(kind, data) = b else { self.blocked = false; return self.end(c).into_iter().collect(); };
        let mut out = vec![];
        let begins = kind == HEADER || kind == VOICE_SYNC || (1..=5).contains(&kind);
        if kind == TERMINATOR { self.blocked = false; return self.end(c).into_iter().collect(); }
        if !begins { return out; } // text messages and control blocks
        self.last = Some(now);
        if self.blocked { return out; }
        if kind == HEADER {
            if let Some(lc) = full_lc(&data, false).filter(|lc| talk(lc)) {
                if self.call.as_ref().is_none_or(|x| x.lc != lc) {
                    out.extend(self.end(c));
                    out.push(self.start(lc, c, slot, now));
                }
            }
            return out;
        }
        let n = if kind == VOICE_SYNC { 0 } else { kind as usize };
        if let Some(call) = &mut self.call {
            if now - call.started >= limit { self.blocked = true; return self.end(c).into_iter().collect(); }
            let mut air = dress(&data, n, c.cc, BS_VOICE);
            // Reads what the handheld itself says about position and alias.
            let mut probe = call.header;
            probe[15] |= n as u8;
            if let Some(info) = call.heard.read(&[&probe[..], &air].concat()) {
                if info.get("lat").is_some() {
                    self.located |= call.own;
                    if !call.own || matches!(self.locate, Locate::Auto | Locate::Handheld) {
                        out.push(Sent::Report(json!({"position":true,"source":"handheld","lat":info["lat"],"lon":info["lon"]})));
                    }
                } else if !call.own || matches!(self.locate, Locate::Auto | Locate::Handheld) { out.push(Sent::Report(json!({"talkerAlias":info["talkerAlias"]}))); }
            }
            if n == 0 {
                let round = call.rounds;
                call.rounds += 1;
                call.extra = match self.locate {
                    // Somebody else's handheld is not where this computer is known to be.
                    _ if !call.own => None,
                    Locate::Handheld => None,
                    Locate::Auto => (!self.located && round % 3 == 1).then(|| self.position.and_then(gps_lc)).flatten(),
                    // Replaces everything, so that nothing of the handheld's position gets out.
                    _ => Some(match call.plan[round % call.plan.len()] {
                        Embedded::Alias(i) => call.alias[i],
                        Embedded::Position if self.locate == Locate::System => self.position.and_then(gps_lc).unwrap_or(call.lc),
                        _ => call.lc,
                    }),
                };
            } else if let Some(lc) = &call.extra {
                let mut frag = embedded(lc);
                frag.resize(160, 0);
                let mut b = unpack(&air);
                b[116..148].copy_from_slice(&frag[32 * (n - 1)..32 * n]);
                air = bytes(&b).try_into().unwrap();
                if n == 4 && lc[0] == 8 { out.push(Sent::Report(json!({"position":true,"source":"system"}))); }
                if n == 4 && call.alias.last() == Some(lc) { out.push(Sent::Report(json!({"talkerAlias":alias_text(&call.alias)}))); }
            }
            let mut linear = unpack(&air);
            linear.drain(108..156);
            let pcm = linear.chunks_exact(72).flat_map(|f| decode(&mut call.voice, f).unwrap_or(vec![0; 160])).collect();
            out.push(Sent::Voice(Self::packet(call, if n == 0 { 16 } else { n as u8 }, &air), pcm));
            return out;
        }
        // The header was missed. The same data is spread over bursts B to E.
        if n == 0 { self.parts = Default::default(); }
        if (1..=4).contains(&n) { self.parts[n - 1] = Some(unpack(&data)[116..148].to_vec()); }
        if n == 4 {
            let lc = recover(&std::mem::take(&mut self.parts)).and_then(|lc| <[u8; 9]>::try_from(lc).ok());
            if let Some(lc) = lc.filter(|lc| talk(lc)) { out.push(self.start(lc, c, slot, now)); }
        }
        out
    }
    /// The handheld went out of range without a terminator.
    pub fn idle(&mut self, c: &Config, now: Instant) -> Option<Sent> {
        if self.last.is_some_and(|t| now - t > Duration::from_millis(500)) {
            self.last = None;
            self.blocked = false;
            return self.end(c);
        }
        None
    }
}

struct Play { stream: u32, lc: [u8; 9], next: u8, phase: usize, started: Instant, sent: u32, missing: u8,
    wait: Vec<(u8, usize, Frame)>, end: Option<u8>, voiced: bool }
/// From the network to the handheld: in order, without gaps, in the local colour code.
pub struct Downlink { cc: u8, limit: Duration, play: Option<Play>, done: Option<u32>, silence: Vec<u8> }
impl Downlink {
    pub fn new(cc: u8, limit: Duration) -> Self {
        let mut v = codec();
        let mut silence: Vec<u8> = (0..3).flat_map(|_| encode(&mut v, &[0; 160]).unwrap_or(vec![0; 72])).collect();
        silence.splice(108..108, [0; 48]);
        Self { cc, limit, play: None, done: None, silence: bytes(&silence) }
    }
    #[cfg(test)]
    pub fn active(&self) -> bool { self.play.is_some() }
    pub fn clear(&mut self) { self.play = None; }
    pub fn push(&mut self, b: &[u8], now: Instant) -> Vec<(u8, Frame)> {
        let mut out = vec![];
        if b.len() < 53 || !b.starts_with(b"DMRD") { return out; }
        let (seq, flags) = (b[4], b[15] & 63);
        let stream = u32::from_be_bytes(b[16..20].try_into().unwrap());
        let voice = flags & 32 == 0;
        if !voice && flags != 0x21 && flags != 0x22 { return out; }
        if self.done == Some(stream) { return out; }
        if self.play.is_none() && flags != 0x22 {
            let mut lc = [0; 9];
            lc[0] = if b[15] & 64 != 0 { 3 } else { 0 };
            lc[3..6].copy_from_slice(&b[8..11]);
            lc[6..].copy_from_slice(&b[5..8]);
            let n = (flags & 15) as usize % 6;
            self.play = Some(Play { stream, lc, next: if voice { seq } else { seq.wrapping_add(1) }, phase: if voice { n } else { 0 },
                started: now, sent: 0, missing: 0, wait: vec![], end: None, voiced: false });
            // The repeated header fills the transmit buffer and absorbs network jitter.
            out.extend([(HEADER, with_middle(&control(&lc, self.cc, false), MS_DATA)); 8]);
        }
        let Some(p) = self.play.as_mut().filter(|p| p.stream == stream) else { return out };
        if voice {
            p.voiced = true;
            if seq.wrapping_sub(p.next) < 128 && !p.wait.iter().any(|w| w.0 == seq) {
                p.wait.push((seq, (flags & 15) as usize % 6, b[20..53].try_into().unwrap()));
            }
        } else if flags == 0x22 {
            p.end.get_or_insert(seq);
        } else if !p.voiced {
            p.next = seq.wrapping_add(1);
        }
        out
    }
    fn finish(&mut self) -> Vec<(u8, Frame)> {
        let Some(p) = self.play.take() else { return vec![] };
        vec![(TERMINATOR, with_middle(&control(&p.lc, self.cc, true), MS_DATA)); 3]
    }
    pub fn poll(&mut self, now: Instant) -> Vec<(u8, Frame)> {
        let mut out = vec![];
        while let Some(p) = &mut self.play {
            let next = p.next;
            p.wait.retain(|w| w.0.wrapping_sub(next) < 128);
            let ready = p.wait.iter().position(|w| w.0 == next);
            let over = p.end.is_some_and(|e| e.wrapping_sub(next) == 0 || e.wrapping_sub(next) >= 128);
            let (n, data) = if now - p.started >= self.limit {
                // Protects the radio. The rest of this call is not sent.
                self.done = Some(p.stream);
                out.extend(self.finish());
                break;
            } else if let Some(i) = ready {
                let (_, n, data) = p.wait.swap_remove(i);
                p.missing = 0;
                (n, dress(&data, n, self.cc, MS_VOICE))
            } else if over || p.missing >= 10 {
                // Only a terminator is final. After a gap the call may go on.
                if over { self.done = Some(p.stream); }
                out.extend(self.finish());
                break;
            } else if p.wait.len() >= 2 || p.end.is_some() || now - p.started >= Duration::from_millis(360 + 60 * p.sent as u64) {
                p.missing += 1;
                let mut b = unpack(&self.silence);
                let n = p.phase;
                if n > 0 {
                    let mut frag = embedded(&p.lc);
                    frag.resize(160, 0);
                    b[116..148].copy_from_slice(&frag[32 * (n - 1)..32 * n]);
                }
                (n, dress(&bytes(&b), n, self.cc, MS_VOICE))
            } else { break };
            p.next = next.wrapping_add(1);
            p.phase = (n + 1) % 6;
            p.sent += 1;
            out.push((if n == 0 { VOICE_SYNC } else { n as u8 }, data));
        }
        out
    }
}

/// A short call as a handheld transmits it.
#[cfg(test)]
pub fn sample(lc: &[u8; 9], cc: u8, frames: usize) -> Vec<(u8, Frame)> {
    let mut v = codec();
    let mut out = vec![(HEADER, with_middle(&control(lc, cc, false), MS_DATA)); 2];
    for i in 0..frames {
        let mut b: Vec<u8> = (0..3).flat_map(|k| encode(&mut v, &std::array::from_fn::<i16, 160, _>(|t| ((t * (i + k + 2)) as f32 * 0.02).sin() as i16 * 4000)).unwrap()).collect();
        let n = i % 6;
        let mut frag = embedded(lc);
        frag.resize(160, 0);
        b.splice(108..108, if n == 0 { bits(MS_VOICE, 48) } else { let q = quality(n, cc); [&q[..8], &frag[32 * (n - 1)..32 * n], &q[8..]].concat() });
        out.push((if n == 0 { VOICE_SYNC } else { n as u8 }, bytes(&b).try_into().unwrap()));
    }
    out.extend([(TERMINATOR, with_middle(&control(lc, cc, true), MS_DATA)); 2]);
    out
}

#[cfg(test)]
#[path = "relay_tests.rs"]
mod tests;
