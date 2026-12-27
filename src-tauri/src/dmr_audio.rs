// ETSI TS 102 361: group/private voice, 3 x 20 ms frames per DMRD packet.
use super::*;
#[path = "relay.rs"]
pub mod relay;

// Restore order before decoding: the vocoder carries state across DMR bursts.
#[derive(Default)]
pub struct Playout {
    next: Option<u8>,
    pending: Vec<(Instant, Vec<u8>)>,
}
impl Playout {
    pub fn push(&mut self, packet: &[u8], now: Instant) {
        if packet.len() < 53 || packet[15] & 32 != 0 { return; }
        let seq = packet[4];
        if seq.wrapping_sub(*self.next.get_or_insert(seq)) < 128
            && !self.pending.iter().any(|(_, p)| p[4] == seq)
        {
            self.pending.push((now, packet.to_vec()));
        }
    }
    pub fn pop(&mut self, now: Instant, flush: bool) -> Option<Vec<u8>> {
        let next = self.next?;
        let (index, (_, packet)) = self.pending.iter().enumerate()
            .min_by_key(|(_, (_, p))| p[4].wrapping_sub(next))?;
        if !flush && packet[4] != next && self.pending.len() < 3
            && self.pending.iter().all(|(ts, _)| now.duration_since(*ts) < Duration::from_millis(85))
        {
            return None;
        }
        self.next = Some(packet[4].wrapping_add(1));
        Some(self.pending.swap_remove(index).1)
    }
}
#[test]
fn reorder_wrap_loss_and_end() {
    let mut q = Playout::default();
    let packet = |seq| {let mut b=[0u8;55];b[4]=seq;b};
    let now = Instant::now();
    q.push(&packet(254), now);
    assert_eq!(q.pop(now, false).unwrap()[4], 254);
    q.push(&packet(0), now);
    q.push(&packet(0), now);
    assert!(q.pop(now, false).is_none());
    q.push(&packet(255), now);
    assert_eq!(q.pop(now, false).unwrap()[4], 255);
    assert_eq!(q.pop(now, false).unwrap()[4], 0);
    q.push(&packet(0), now);
    q.push(&packet(2), now);
    assert!(q.pop(now, false).is_none());
    assert_eq!(q.pop(now + Duration::from_millis(86), false).unwrap()[4], 2);
    q.push(&packet(4), now);
    assert_eq!(q.pop(now, true).unwrap()[4], 4);
    assert!(q.pop(now, true).is_none());
}
use blip25_vocoder::{
    halfrate::frame::{decode_code_vectors, encode_code_vectors},
    vocoder::{FrameStatus, Rate, Vocoder},
};
use std::{collections::VecDeque, sync::Mutex};
#[derive(Default)]
pub struct Input {
    pub position: Option<[f64; 3]>,
    /// Set while a radio modem is attached.
    pub relay: Option<relay::Relay>,
    queue: VecDeque<Vec<i16>>,
    pub slot: u8,
    pub private: bool,
    last: Option<Instant>,
    /// Frames at the end of the queue that have not been reported for recording.
    fresh: usize,
    /// The key was released. What is queued is still spoken.
    closing: bool,
    /// Keyed again before that was over.
    again: bool,
}
impl Input {
    fn clear(&mut self) {
        self.queue.clear();
        self.last = None;
        self.fresh = 0;
        self.closing = false;
    }
    pub fn push(&mut self, pcm: Vec<i16>, slot: u8, private: bool) -> Result<(), String> {
        if pcm.is_empty() {
            if self.queue.is_empty() {
                self.clear();
            } else {
                self.closing = true;
            }
            return Ok(());
        }
        if pcm.len() != 480 || !(1..=2).contains(&slot) {
            return Err("语音帧格式无效".into());
        }
        if self.closing {
            self.clear();
            self.again = true;
        }
        // Frames come late and then all at once when the computer is busy.
        if self.queue.len() >= 16 {
            self.queue.pop_front();
        }
        self.queue.push_back(pcm);
        self.fresh = (self.fresh + 1).min(self.queue.len());
        self.slot = slot;
        self.private = private;
        self.last = Some(Instant::now());
        Ok(())
    }
}
fn bits(num: u64, n: usize) -> Vec<u8> {
    (0..n).rev().map(|i| ((num >> i) & 1) as u8).collect()
}
fn bytes(b: &[u8]) -> Vec<u8> {
    b.chunks_exact(8)
        .map(|chunk| chunk.iter().fold(0, |x, y| (x << 1) | y))
        .collect()
}
fn unpack(b: &[u8]) -> Vec<u8> {
    b.iter().flat_map(|&x| bits(x as u64, 8)).collect()
}
fn codec() -> Vocoder {
    Vocoder::new(Rate::HalfRate3600x2450)
}
fn encode(v: &mut Vocoder, pcm: &[i16]) -> Result<Vec<u8>, String> {
    let info: [u16; 4] = v
        .encode_info(pcm)
        .map_err(|_| "语音编码失败")?
        .try_into()
        .map_err(|_| "参数长度错误")?;
    let mut linear = Vec::new();
    for (n, w) in encode_code_vectors(&info).into_iter().zip([24, 23, 11, 14]) {
        linear.extend(bits(n as u64, w));
    }
    Ok((0..72).map(|i| linear[i / 4 + 18 * (i % 4)]).collect())
}
fn decode(v: &mut Vocoder, air: &[u8]) -> Option<Vec<i16>> {
    let mut linear = [0u8; 72];
    for i in 0..72 {
        linear[i / 4 + 18 * (i % 4)] = air[i];
    }
    let mut i = 0;
    let words = [24, 23, 11, 14].map(|w| {
        let mut n = 0;
        for _ in 0..w {
            n = (n << 1) | linear[i] as u32;
            i += 1;
        }
        n
    });
    let f = decode_code_vectors(words);
    Some(
        v.decode_info(&f.info, FrameStatus::new(f.error_total() as u32, false))
            .ok()?
            .to_vec(),
    )
}
/// What the other side hears: speech through the air format and back.
pub fn heard(pcm: &[i16]) -> Result<Vec<i16>, String> {
    if pcm.len() > 80_000 {
        return Err("试听录音过长".into());
    }
    let (mut tx, mut rx) = (codec(), codec());
    let mut out = Vec::with_capacity(pcm.len());
    for frame in pcm.chunks_exact(160) {
        let air = encode(&mut tx, frame)?;
        out.extend(decode(&mut rx, &air).ok_or("语音解码失败")?);
    }
    Ok(out)
}
pub fn selftest() -> bool {
    let mut v = codec();
    let Ok(b) = encode(&mut v, &[0; 160]) else {
        return false;
    };
    decode(&mut codec(), &b).is_some_and(|x| x.len() == 160)
}
fn gf(mut a: u8, mut b: u8) -> u8 {
    let mut c = 0;
    while b > 0 {
        if b & 1 != 0 {
            c ^= a;
        }
        b >>= 1;
        a = (a << 1) ^ if a & 128 != 0 { 0x1d } else { 0 };
    }
    c
}
fn parity(data: &[u8], masks: &[u16]) -> Vec<u8> {
    let word = data.iter().fold(0u16, |x, y| (x << 1) | *y as u16);
    masks
        .iter()
        .map(|m| ((word & m).count_ones() % 2) as u8)
        .collect()
}
const H15: [u16; 4] = [0b11110101100, 0b01111010110, 0b00111101011, 0b11101011001];
fn linear(n: u8, rows: &[u32]) -> u64 {
    rows.iter()
        .enumerate()
        .filter(|(i, _)| n & (1 << i) != 0)
        .fold(0, |a, (_, b)| a ^ *b as u64)
}
const H13: [u16; 4] = [0b110101100, 0b111010110, 0b111101011, 0b101011001];
fn checksum(lc: &[u8]) -> [u8; 3] {
    let mut rs = [0; 3];
    for &b in lc {
        let f = b ^ rs[0];
        rs = [rs[1] ^ gf(f, 14), rs[2] ^ gf(f, 56), gf(f, 64)];
    }
    rs
}
// Colour code and fragment position around the embedded data of burst n.
fn quality(n: usize, cc: u8) -> Vec<u8> {
    bits(
        linear(
            cc * 8 + [0, 1, 3, 3, 2, 0][n],
            &[0x273, 0x4e5, 0x9c9, 0x11e2, 0x21b7, 0x411e, 0x804f],
        ),
        16,
    )
}
fn control(lc: &[u8], cc: u8, end: bool) -> Vec<u8> {
    let rs = checksum(lc);
    let mut raw = vec![0; 3];
    raw.extend(unpack(lc));
    raw.extend(unpack(&rs.map(|x| x ^ if end { 0x99 } else { 0x96 })));
    let mut matrix = vec![0];
    for row in raw.chunks_exact(11) {
        matrix.extend_from_slice(row);
        matrix.extend(parity(row, &H15));
    }
    matrix.resize(196, 0);
    for col in 1..=15 {
        let column: Vec<_> = (0..9).map(|r| matrix[col + r * 15]).collect();
        for (j, p) in parity(&column, &H13).into_iter().enumerate() {
            matrix[col + 15 * (9 + j)] = p;
        }
    }
    let mut coded = vec![0; 196];
    for (i, b) in matrix.into_iter().enumerate() {
        coded[(i * 181) % 196] = b;
    }
    let slot = bits(
        linear(
            cc * 16 + if end { 2 } else { 1 },
            &[
                0x18eb, 0x293e, 0x4a97, 0x8dc6, 0x10367, 0x206cd, 0x40d99, 0x803da,
            ],
        ),
        20,
    );
    coded.splice(
        98..98,
        [&slot[..10], &bits(0xdff57d75df5d, 48), &slot[10..]].concat(),
    );
    bytes(&coded)
}
fn embedded(lc: &[u8]) -> Vec<u8> {
    let mut raw = unpack(lc);
    for (i, b) in bits(lc.iter().map(|&x| x as u64).sum::<u64>() % 31, 5)
        .into_iter()
        .enumerate()
    {
        raw.insert(32 + i * 11, b);
    }
    let mut table = vec![];
    for row in raw.chunks_exact(11) {
        table.extend_from_slice(row);
        table.extend(parity(row, &H15));
        table.push(table[table.len() - 15..].iter().fold(0, |x, y| x ^ y));
    }
    for i in 0..16 {
        table.push((0..7).fold(0, |x, j| x ^ table[i + 16 * j]));
    }
    (0..128).map(|i| table[i % 8 * 16 + i / 8]).collect()
}
// Decode an embedded LC with the error correction it was sent with. A radio link
// flips bits and the Internet loses packets. Either used to discard the block.
// One missing fragment removes four adjacent columns. Every row is a codeword of
// the extended Hamming (16,11,4) code, which determines them. The remaining row
// check, the column parity and the checksum then reject a wrong reconstruction.
fn recover(parts: &[Option<Vec<u8>>; 4]) -> Option<Vec<u8>> {
    let lost: Vec<usize> = (0..4).filter(|&i| parts[i].is_none()).collect();
    if lost.len() > 1 {
        return None;
    }
    let mut table = [[0u8; 16]; 8];
    for (i, part) in parts.iter().enumerate() {
        for (k, bit) in part.iter().flatten().enumerate() {
            let at = i * 32 + k;
            table[at % 8][at / 8] = *bit;
        }
    }
    let valid = |row: &[u8; 16]| {
        parity(&row[..11], &H15) == row[11..15] && row.iter().fold(0, |x, y| x ^ y) == 0
    };
    let mut broken = vec![];
    for (r, row) in table[..7].iter_mut().enumerate() {
        if let Some(&part) = lost.first() {
            let received = *row;
            let mut fits = (0..16u8).filter_map(|v| {
                let mut trial = received;
                for k in 0..4 {
                    trial[part * 4 + k] = (v >> k) & 1;
                }
                valid(&trial).then_some(trial)
            });
            *row = fits.next()?;
            if fits.next().is_some() {
                return None;
            }
        } else if !valid(row) {
            // Distance four: at most one position can repair a single error.
            match (0..16).find(|&i| {
                let mut trial = *row;
                trial[i] ^= 1;
                valid(&trial)
            }) {
                Some(i) => row[i] ^= 1,
                None => broken.push(r),
            }
        }
    }
    let columns: Vec<u8> = (0..16)
        .map(|c| table[..7].iter().fold(0, |x, row| x ^ row[c]))
        .collect();
    let known = |c: usize| lost.first().is_none_or(|part| c / 4 != *part);
    match broken[..] {
        [] => {
            // The parity row may carry errors of its own. With a fragment missing
            // there is too little redundancy left to allow any.
            let allowed = if lost.is_empty() { 2 } else { 0 };
            if (0..16).filter(|&c| known(c) && columns[c] != table[7][c]).count() > allowed {
                return None;
            }
        }
        // Two errors in one row are located by the columns.
        [r] => {
            if (0..16).filter(|&c| columns[c] != table[7][c]).count() != 2 {
                return None;
            }
            for c in 0..16 {
                table[r][c] ^= columns[c] ^ table[7][c];
            }
            if !valid(&table[r]) {
                return None;
            }
        }
        _ => return None,
    }
    let mut raw: Vec<u8> = table[..7].iter().flat_map(|row| row[..11].to_vec()).collect();
    let mut sum = 0;
    for i in (0..5).rev() {
        sum |= (raw.remove(32 + i * 11) as u64) << (4 - i);
    }
    let lc = bytes(&raw);
    (lc.iter().map(|&x| x as u64).sum::<u64>() % 31 == sum).then_some(lc)
}
// ETSI TS 102 361-2 GPS Info LC. One complete block per superframe.
fn gps_lc([lat, lon, accuracy]: [f64; 3]) -> Option<[u8; 9]> {
    if !(-90.0..90.0).contains(&lat)
        || !(-180.0..180.0).contains(&lon)
        || !(accuracy > 0. && accuracy <= 200000.)
    {
        return None;
    }
    let scale = 16777216. / 180.;
    let x = ((lon * scale) as i32 as u64) & 0x1ffffff;
    let y = ((lat * scale) as i32 as u64) & 0xffffff;
    let error = [2., 20., 200., 2000., 20000., 200001.].iter().position(|&v| accuracy < v)? as u64;
    let mut lc = [0u8; 9];
    lc[0] = 8;
    lc[1..].copy_from_slice(&((error << 49) | (x << 24) | y).to_be_bytes());
    Some(lc)
}
// Talker Alias blocks for the transmitter (FLCO 4..=7). Plain ASCII uses the
// ISO 8-bit format understood by most radios, anything else uses UTF-8.
// Both carry at most 27 bytes. Never cut a character in half.
fn alias_lc(text: &str) -> Vec<[u8; 9]> {
    let mut clean = String::new();
    for c in text.trim().chars().filter(|c| !c.is_control()) {
        if clean.len() + c.len_utf8() > 27 {
            break;
        }
        clean.push(c);
    }
    let clean = clean.trim_end();
    if clean.is_empty() {
        return Vec::new();
    }
    let format = if clean.is_ascii() { 1u8 } else { 2 };
    let mut body = vec![(format << 6) | ((clean.len() as u8) << 1)];
    body.extend_from_slice(clean.as_bytes());
    body.chunks(7)
        .enumerate()
        .map(|(i, part)| {
            let mut lc = [0u8; 9];
            lc[0] = 4 + i as u8;
            lc[2..2 + part.len()].copy_from_slice(part);
            lc
        })
        .collect()
}
fn alias_text(blocks: &[[u8; 9]]) -> Option<String> {
    let mut reader = TalkerAlias::default();
    blocks.iter().find_map(|lc| reader.accept(lc))
}
#[derive(Clone, Copy, PartialEq, Debug)]
enum Embedded {
    Voice,
    Position,
    Alias(usize),
}
// One complete embedded LC per 360 ms superframe. The voice LC comes back
// regularly so that receivers can still join late.
fn schedule(alias_blocks: usize) -> Vec<Embedded> {
    let mut plan = vec![Embedded::Voice, Embedded::Position];
    for i in 0..alias_blocks {
        if i == 2 {
            plan.push(Embedded::Voice);
        }
        plan.push(Embedded::Alias(i));
    }
    while plan.len() < 8 {
        plan.push(Embedded::Voice);
    }
    // A second position per round halves the wait after a lost one.
    let spare = if plan[5] == Embedded::Voice { 5 } else { 7 };
    plan[spare] = Embedded::Position;
    plan
}
#[derive(Default)]
pub struct GpsReader {
    alias: TalkerAlias,
    key: Vec<u8>,
    last: usize,
    parts: [Option<Vec<u8>>; 4],
}
// ETSI TS 102 361-2 §7.2.18/19. Length is in code units, not display characters.
// The header has 49 payload bits. Up to three continuation blocks add 56 each.
#[derive(Default)]
struct TalkerAlias {
    blocks: [Option<[u8; 7]>; 4],
}
impl TalkerAlias {
    // Blocks repeat for the whole call. Keep what has arrived, so that one lost
    // block is filled in by the next round.
    fn accept(&mut self, lc: &[u8]) -> Option<String> {
        let i = (lc[0] as usize).checked_sub(4).filter(|i| *i < 4)?;
        let block: [u8; 7] = lc[2..9].try_into().ok()?;
        if self.blocks[i].is_some_and(|old| old != block) {
            self.blocks = Default::default();
        }
        self.blocks[i] = Some(block);
        let head = self.blocks[0]?;
        let format = head[0] >> 6;
        let units = (head[0] as usize >> 1) & 31;
        let width = [7, 8, 8, 16][format as usize];
        let start = if format == 0 { 7 } else { 8 };
        let needed = (start + width * units).div_ceil(56);
        if units == 0 || needed > 4 {
            return None;
        }
        let mut body = Vec::with_capacity(28);
        for part in &self.blocks[..needed] {
            body.extend_from_slice(part.as_ref()?);
        }
        self.blocks = Default::default();
        let text: String = match format {
            0 => unpack(&body)[7..7 + 7 * units].chunks_exact(7)
                .map(|bits| bits.iter().fold(0u8, |v, bit| (v << 1) | *bit) as char).collect(),
            1 => body[1..1 + units].iter().map(|b| char::from(*b)).collect(),
            2 => std::str::from_utf8(&body[1..1 + units]).ok()?.to_string(),
            _ => String::from_utf16(&body[1..1 + 2 * units].chunks_exact(2)
                .map(|pair| u16::from_be_bytes([pair[0], pair[1]])).collect::<Vec<_>>()).ok()?,
        };
        let clean = text.trim_matches(char::from(0)).trim();
        (!clean.is_empty() && !clean.chars().any(char::is_control)).then(|| clean.to_owned())
    }
}
impl GpsReader {
    fn finish(&mut self) -> Option<Vec<u8>> {
        recover(&std::mem::take(&mut self.parts))
    }
    pub fn read(&mut self, b: &[u8]) -> Option<Value> {
        if b.len() < 53 || !b.starts_with(b"DMRD") {
            return None;
        }
        let n = (b[15] & 63) as usize;
        let key = [&b[5..15], &b[16..20]].concat();
        if self.key != key {
            *self = Self { key, ..Default::default() };
        }
        // The four fragments sit in bursts 1..=4. Burst 4 completes the set. If it
        // was lost, any later burst does.
        let mut lc = None;
        if !(1..=4).contains(&n) || n <= self.last {
            lc = self.finish();
        }
        self.last = 0;
        if (1..=4).contains(&n) {
            self.parts[n - 1] = Some(unpack(&b[20..53])[116..148].to_vec());
            self.last = n;
            if n == 4 {
                lc = self.finish();
            }
        }
        let lc = lc.filter(|lc| lc[1] == 0)?;
        if (4..=7).contains(&lc[0]) {
            let alias = self.alias.accept(&lc)?;
            return Some(json!({"sourceId":id24(&b[5..8]),
                "streamId":u32::from_be_bytes(b[16..20].try_into().ok()?).to_string(),
                "talkerAlias":alias}));
        }
        if lc[0] != 8 {
            return None;
        }
        let d = u64::from_be_bytes(lc[1..].try_into().ok()?);
        let scale = 180. / 16777216.;
        let lon = (((d << 15) as i64) >> 39) as f64 * scale;
        let lat = (((d << 40) as i64) >> 40) as f64 * scale;
        // A number of radios transmit an empty fix before acquiring a lock.
        // A single zero axis (equator or prime meridian) is valid.
        if lat == 0. && lon == 0. {
            return None;
        }
        let acc = [2, 20, 200, 2000, 20000, 200000]
            .get(((d >> 49) & 7) as usize)
            .copied();
        Some(
            json!({"sourceId":id24(&b[5..8]),"streamId":u32::from_be_bytes(b[16..20].try_into().ok()?).to_string(),"lat":lat,"lon":lon,"accuracyMeters":acc}),
        )
    }
}
struct Stream {
    // Embedded LC of the current superframe. None repeats the voice LC.
    extra: Option<[u8; 9]>,
    carries: Embedded,
    alias: Vec<[u8; 9]>,
    plan: Vec<Embedded>,
    cycle: usize,
    header: [u8; 20],
    lc: [u8; 9],
    cc: u8,
    seq: u8,
    phase: usize,
    encoder: Vocoder,
}
impl Stream {
    fn new(c: &Config, slot: u8, private: bool) -> Self {
        let mut header = [0; 20];
        header[..4].copy_from_slice(b"DMRD");
        header[5..8].copy_from_slice(&c.dmr_id.parse::<u32>().unwrap().to_be_bytes()[1..]);
        header[8..11].copy_from_slice(&c.target.parse::<u32>().unwrap().to_be_bytes()[1..]);
        header[11..15].copy_from_slice(&c.peer());
        header[15] = ((slot - 1) << 7) | ((private as u8) << 6);
        let id = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u32;
        header[16..].copy_from_slice(&id.max(1).to_be_bytes());
        let mut lc = [0; 9];
        lc[0] = if private { 3 } else { 0 };
        lc[3..6].copy_from_slice(&header[8..11]);
        lc[6..].copy_from_slice(&header[5..8]);
        let alias = alias_lc(&c.alias);
        Self {
            header,
            extra: None,
            carries: Embedded::Voice,
            plan: schedule(alias.len()),
            alias,
            cycle: 0,
            lc,
            cc: c.cc,
            seq: 0,
            phase: 0,
            encoder: codec(),
        }
    }
    fn superframe(&mut self, position: Option<[f64; 3]>) {
        let item = self.plan[self.cycle];
        self.cycle = (self.cycle + 1) % self.plan.len();
        self.extra = match item {
            Embedded::Voice => None,
            Embedded::Position => position.and_then(gps_lc),
            Embedded::Alias(i) => Some(self.alias[i]),
        };
        self.carries = if self.extra.is_some() { item } else { Embedded::Voice };
    }
    fn packet(&mut self, flags: u8, data: Vec<u8>) -> Vec<u8> {
        let mut h = self.header;
        h[4] = self.seq;
        self.seq = self.seq.wrapping_add(1);
        h[15] |= flags;
        [&h[..], &data, &[0, 0]].concat()
    }
    fn boundary(&mut self, end: bool) -> Vec<u8> {
        self.packet(
            if end { 0x22 } else { 0x21 },
            control(&self.lc, self.cc, end),
        )
    }
    fn speech(&mut self, pcm: &[i16]) -> Result<Vec<u8>, String> {
        let mut data = vec![];
        for frame in pcm.chunks_exact(160) {
            data.extend(encode(&mut self.encoder, frame)?);
        }
        let n = self.phase;
        self.phase = (n + 1) % 6;
        let middle = if n == 0 {
            bits(0x755fd7df75f7, 48)
        } else {
            let qr = quality(n, self.cc);
            let mut frag = embedded(self.extra.as_ref().unwrap_or(&self.lc));
            frag.resize(160, 0);
            [&qr[..8], &frag[32 * (n - 1)..32 * n], &qr[8..]].concat()
        };
        data.splice(108..108, middle);
        Ok(self.packet(if n == 0 { 16 } else { n as u8 }, bytes(&data)))
    }
}
fn quiet(pcm: &[i16]) -> bool {
    pcm.iter().map(|&v| (v as i64).pow(2)).sum::<i64>() < 200 * 200 * pcm.len() as i64
}
pub struct Audio {
    tx: Option<Stream>,
    next: Instant,
    /// Frames to collect before speech starts, so that a stall is not heard.
    cushion: usize,
    /// When to start at the latest. None once speech is on the air.
    lead: Option<Instant>,
    rx: Option<(u32, Vocoder, u8)>,
    up: relay::Uplink,
    other: relay::modes::Uplink,
}
impl Audio {
    pub fn new() -> Self {
        Self {
            tx: None,
            next: Instant::now(),
            cushion: 3,
            lead: None,
            rx: None,
            up: Default::default(),
            other: Default::default(),
        }
    }
    /// Closes whatever is on the air when the link goes down.
    pub fn finish(&mut self, s: &UdpSocket, c: &Config) -> Result<(), String> {
        if let Some(relay::Sent::End(p)) = self.up.end(c) {
            send(s, &p)?;
        }
        for step in self.other.end(c) {
            if let relay::modes::Step::Send(p) = step { send(s, &p)?; }
        }
        self.stop(s)
    }
    /// The same for C4FM and D-STAR, where only a modem can talk.
    pub fn relay_other(&mut self, s: &UdpSocket, c: &Config, input: &Mutex<Input>, emit: &mut impl FnMut(&str, Value)) -> Result<(), String> {
        use relay::modes::Step;
        let now = Instant::now();
        let mut steps = vec![];
        match input.lock().map_err(|_| "音频队列异常")?.relay.as_mut() {
            None => steps.extend(self.other.end(c)),
            Some(r) => {
                let bursts = std::mem::take(&mut r.up);
                if std::mem::take(&mut r.interrupt) || (!r.transmit && self.other.active()) { steps.extend(self.other.interrupt(c)); }
                if r.transmit {
                    for b in bursts {
                        if let relay::Burst::Other(command, data) = b { steps.extend(self.other.frame(command, &data, c, r.limit, now)); }
                    }
                }
                steps.extend(self.other.idle(c, now));
            }
        }
        for step in steps {
            match step {
                Step::Start(meta) => emit("tx", meta),
                Step::Send(p) => send(s, &p)?,
                Step::End => emit("tx-end", json!({})),
            }
        }
        Ok(())
    }
    /// Forwards what the handheld sent through the modem.
    pub fn relay(
        &mut self,
        s: &UdpSocket,
        c: &Config,
        input: &Mutex<Input>,
        emit: &mut impl FnMut(&str, Value),
    ) -> Result<(), String> {
        let now = Instant::now();
        let mut out = vec![];
        {
            let mut guard = input.lock().map_err(|_| "音频队列异常")?;
            match guard.relay.as_mut() {
                None => out.extend(self.up.end(c)),
                Some(r) => {
                    let bursts = std::mem::take(&mut r.up);
                    let (slot, limit) = (r.slot, r.limit);
                    (self.up.locate, self.up.position) = (r.locate, r.position);
                    if std::mem::take(&mut r.interrupt) || (!r.transmit && self.up.active()) {
                        out.extend(self.up.interrupt(c));
                    }
                    // The PC microphone has priority once it is on the air.
                    if r.transmit && self.tx.is_none() {
                        for b in bursts { out.extend(self.up.burst(b, c, slot, limit, now)); }
                    }
                    out.extend(self.up.idle(c, now));
                }
            }
        }
        for sent in out {
            match sent {
                relay::Sent::Start(p) => {
                    send(s, &p)?;
                    let mut meta = voice("DMR", &p).unwrap().0;
                    meta["rf"] = json!(true);
                    emit("tx", meta);
                }
                relay::Sent::Voice(p, pcm) => {
                    send(s, &p)?;
                    emit("tx-pcm", json!({"samples":pcm}));
                }
                relay::Sent::End(p) => {
                    send(s, &p)?;
                    emit("tx-end", json!({}));
                }
                relay::Sent::Report(info) => emit("tx-report", info),
            }
        }
        Ok(())
    }
    pub fn stop(&mut self, s: &UdpSocket) -> Result<(), String> {
        if let Some(mut tx) = self.tx.take() {
            send(s, &tx.boundary(true))?;
        }
        Ok(())
    }
    pub fn pump(
        &mut self,
        s: &UdpSocket,
        c: &Config,
        input: &Mutex<Input>,
        emit: &mut impl FnMut(&str, Value),
    ) -> Result<(), String> {
        let mut guard = input.lock().map_err(|_| "音频队列异常")?;
        if self.up.active() {
            guard.clear();
            return Ok(());
        }
        let now = Instant::now();
        let again = std::mem::take(&mut guard.again) && self.tx.is_some();
        let over = guard.last.is_none_or(|t| t.elapsed() >= Duration::from_millis(1200));
        if over || again || (guard.closing && guard.queue.is_empty() && now >= self.next) {
            if !again {
                guard.clear();
            }
            drop(guard);
            if self.tx.is_some() {
                self.stop(s)?;
                emit("tx-end", json!({}));
            }
            return Ok(());
        }
        // Encoding, network I/O and frontend events can block. Producers
        // need the queue lock only for handing over one frame.
        let (slot, private, position) = (guard.slot, guard.private, guard.position);
        let (mut pcm, mut taken) = (None, vec![]);
        if self.tx.is_some() {
            // Recorded as it is spoken, not when it leaves.
            let from = guard.queue.len() - guard.fresh.min(guard.queue.len());
            taken.extend(guard.queue.range(from..).cloned());
            guard.fresh = 0;
            if self.lead.is_some_and(|t| guard.queue.len() >= self.cushion || guard.closing || now >= t) {
                self.lead = None;
            }
            if self.lead.is_none() && now >= self.next {
                // Make up for an earlier stall where nobody notices, in a pause.
                while guard.queue.len() > self.cushion + 1 && guard.queue.front().is_some_and(|f| quiet(f)) {
                    guard.queue.pop_front();
                }
                // Without speech the call goes on in silence. A missing packet
                // would make the other radios lose the signal.
                pcm = Some(guard.queue.pop_front().unwrap_or_else(|| vec![0; 480]));
            }
        }
        drop(guard);
        for samples in taken {
            emit("tx-pcm", json!({"samples":samples}));
        }
        if self.tx.is_none() {
            let mut tx = Stream::new(c, slot, private);
            let h = tx.boundary(false);
            send(s, &h)?;
            self.tx = Some(tx);
            self.next = now + Duration::from_millis(60);
            self.lead = Some(now + Duration::from_millis(300));
            emit("tx", voice("DMR", &h).unwrap().0);
        } else if let Some(pcm) = pcm {
            let tx = self.tx.as_mut().unwrap();
            if tx.phase == 0 {
                tx.superframe(position);
            }
            let burst = tx.phase;
            let pkt = tx.speech(&pcm)?;
            send(s, &pkt)?;
            // Report only what has actually left the socket. Burst 4 carries the
            // last fragment of an embedded LC.
            if burst == 4 {
                match tx.carries {
                    Embedded::Position => emit("tx-report", json!({"position":true})),
                    Embedded::Alias(i) if i + 1 == tx.alias.len() => {
                        emit("tx-report", json!({"talkerAlias":alias_text(&tx.alias)}))
                    }
                    _ => {}
                }
            }
            // A steady beat of 60 ms, whenever the frames came in.
            self.next = (self.next + Duration::from_millis(60)).max(now + Duration::from_millis(20));
        }
        Ok(())
    }
    pub fn reset_rx(&mut self) {
        self.rx = None;
    }
    /// Speech in blocks of 60 ms. A lost packet is bridged by the vocoder, otherwise
    /// the sound would jump there.
    pub fn listen(&mut self, b: &[u8]) -> Option<Vec<Vec<i16>>> {
        if b.len() < 53 || !b.starts_with(b"DMRD") || b[15] & 32 != 0 || self.tx.is_some() || self.up.active() {
            return None;
        }
        let stream = u32::from_be_bytes(b[16..20].try_into().ok()?);
        if self.rx.as_ref().map(|r| r.0) != Some(stream) {
            self.rx = Some((stream, codec(), b[4].wrapping_sub(1)));
        }
        let (_, v, last) = self.rx.as_mut()?;
        let lost = b[4].wrapping_sub(*last).wrapping_sub(1);
        *last = b[4];
        let mut blocks = vec![];
        for _ in 0..if lost <= 4 { lost } else { 0 } {
            blocks.push((0..3).filter_map(|_| v.decode_info(&[0; 4], FrameStatus::LOST).ok()).flatten().collect());
        }
        let mut linear = unpack(&b[20..53]);
        linear.drain(108..156);
        let mut audio = vec![];
        for frame in linear.chunks_exact(72) {
            audio.extend(decode(v, frame)?);
        }
        blocks.push(audio);
        Some(blocks)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_colour_codes_survive_header_voice_and_terminator() {
        let (_, mut c) = super::super::tests::setup("DMR");
        for cc in 0..=15 {
            c.cc = cc;
            let mut stream = Stream::new(&c, 2, false);
            let header = stream.boundary(false);
            let _sync = stream.speech(&[0; 480]).unwrap();
            let audio = stream.speech(&[0; 480]).unwrap();
            let end = stream.boundary(true);
            for (packet, offset) in [(&header, 98), (&audio, 108), (&end, 98)] {
                let data = unpack(&packet[20..53]);
                let field = data[offset..offset + 4].iter().fold(0, |n, bit| 2 * n + *bit);
                assert_eq!(field, cc);
            }
        }
    }

    #[test]
    fn lost_packet_is_bridged_without_a_hole() {
        let (_, c) = super::super::tests::setup("DMR");
        let mut stream = Stream::new(&c, 2, false);
        let packets: Vec<_> = (0..12).map(|n| stream.speech(&(0..480).map(|i| (((i + 480 * n) as f32 * 0.12).sin() * 9000.) as i16).collect::<Vec<_>>()).unwrap()).collect();
        let mut rx = Audio::new();
        let blocks: Vec<_> = packets.iter().enumerate().filter(|(i, _)| *i != 7).map(|(_, p)| rx.listen(p).unwrap()).collect();
        assert_eq!(blocks.iter().map(Vec::len).collect::<Vec<_>>(), [1, 1, 1, 1, 1, 1, 1, 2, 1, 1, 1]);
        assert!(blocks.iter().flatten().all(|b| b.len() == 480));
        let level = |b: &[i16]| b.iter().map(|v| (*v as f64).powi(2)).sum::<f64>().sqrt();
        assert!(level(&blocks[7][0][..160]) > level(&blocks[6][0]) / 8.);
    }

    #[test]
    fn embedded_gps() {
        let (_, c) = super::super::tests::setup("DMR");
        let mut stream = Stream::new(&c, 2, false);
        stream.extra = gps_lc([25.128, -118.5, 12.]);
        let mut reader = GpsReader::default();
        for n in 0..5 {
            let packet = stream.speech(&[0; 480]).unwrap();
            let p = reader.read(&packet);
            if n == 4 {
                let p = p.unwrap();
                assert!((p["lat"].as_f64().unwrap() - 25.128).abs() < 0.00002);
                assert!((p["lon"].as_f64().unwrap() + 118.5).abs() < 0.00002);
                assert_eq!(p["accuracyMeters"], 20);
            } else {
                assert!(p.is_none());
            }
        }
    }
    #[test]
    fn transmitted_alias_and_position_reach_the_other_client() {
        for (alias, heard) in [
            ("BG5WLW 应急通信 Stephen", "BG5WLW 应急通信 Stephen"),
            ("BG5WLW Stephen", "BG5WLW Stephen"),
            ("BG5WLW 戴戴", "BG5WLW 戴戴"),
            // 27 bytes at most, without half a character.
            ("BG5WLW 福建省漳州市芗城区电台", "BG5WLW 福建省漳州市"),
            ("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123", "ABCDEFGHIJKLMNOPQRSTUVWXYZ0"),
            ("A", "A"),
            ("", ""),
        ] {
            let (_, mut c) = super::super::tests::setup("DMR");
            c.alias = alias.into();
            let mut tx = Stream::new(&c, 2, false);
            let mut reader = GpsReader::default();
            let (mut names, mut fixes, mut voice) = (vec![], 0, 0);
            for _ in 0..tx.plan.len() {
                tx.superframe(Some([24.51, 117.65, 85.]));
                voice += (tx.carries == Embedded::Voice) as usize;
                for _ in 0..6 {
                    let packet = tx.speech(&[0; 480]).unwrap();
                    if let Some(v) = reader.read(&packet) {
                        if let Some(name) = v["talkerAlias"].as_str() {
                            names.push(name.to_owned());
                        } else {
                            assert!((v["lat"].as_f64().unwrap() - 24.51).abs() < 0.00002);
                            assert!((v["lon"].as_f64().unwrap() - 117.65).abs() < 0.00002);
                            fixes += 1;
                        }
                    }
                }
            }
            assert_eq!(fixes, 2);
            assert!(voice >= 2, "late entry needs the voice LC");
            if heard.is_empty() {
                assert!(names.is_empty());
            } else {
                assert_eq!(names, [heard]);
                assert_eq!(alias_text(&tx.alias).as_deref(), Some(heard));
            }
        }
        // Coarse fixes keep their error class, so receivers can label them.
        for (accuracy, class) in [(1., 2), (600., 2000), (15000., 20000), (200000., 200000)] {
            let (_, c) = super::super::tests::setup("DMR");
            let mut tx = Stream::new(&c, 1, false);
            tx.extra = gps_lc([24.5, 117.6, accuracy]);
            let mut reader = GpsReader::default();
            let fix = (0..6).filter_map(|_| reader.read(&tx.speech(&[0; 480]).unwrap())).next().unwrap();
            assert_eq!(fix["accuracyMeters"], class);
        }
        assert!(gps_lc([24.5, 117.6, 300000.]).is_none());
    }
    #[test]
    fn reports_follow_the_packets_that_were_sent() {
        let (server, mut c) = super::super::tests::setup("DMR");
        c.alias = "T3STE Tester".into();
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket.connect(server.local_addr().unwrap()).unwrap();
        let mic = Mutex::new(Input::default());
        let mut tx = Audio::new();
        tx.cushion = 1;
        let mut reports = vec![];
        let mut run = |frames: usize, position: Option<[f64; 3]>| {
            reports.clear();
            for n in 0..=frames {
                let mut input = mic.lock().unwrap();
                input.position = position;
                input.push(vec![0; 480], 2, false).unwrap();
                drop(input);
                tx.next = Instant::now();
                tx.pump(&socket, &c, &mic, &mut |name, v| {
                    if name == "tx-report" { reports.push((n, v)); }
                }).unwrap();
            }
            mic.lock().unwrap().push(vec![], 2, false).unwrap();
            tx.pump(&socket, &c, &mic, &mut |_, _| {}).unwrap();
            reports.clone()
        };
        let sent = run(26, Some([24.5, 117.6, 50.]));
        assert_eq!(sent.len(), 2);
        assert_eq!(sent[0].1, json!({"position":true}));
        assert_eq!(sent[1].1, json!({"talkerAlias":"T3STE Tester"}));
        // No fix, no claim. A call shorter than the alias does not claim it either.
        assert!(run(14, None).is_empty());
    }
    #[test]
    fn embedded_reports_survive_bit_errors_and_a_lost_packet() {
        let lc = gps_lc([24.51, 117.65, 85.]).unwrap();
        let coded = embedded(&lc);
        let split = |c: &[u8]| -> [Option<Vec<u8>>; 4] { std::array::from_fn(|i| Some(c[i * 32..][..32].to_vec())) };
        assert_eq!(recover(&split(&coded)).unwrap(), lc);
        for a in 0..128 {
            for b in 0..128 {
                let mut c = coded.clone();
                c[a] ^= 1;
                if a != b { c[b] ^= 1; }
                assert_eq!(recover(&split(&c)).as_deref(), Some(&lc[..]), "{a} {b}");
            }
        }
        for lost in 0..4 {
            let mut parts = split(&coded);
            parts[lost] = None;
            assert_eq!(recover(&parts).as_deref(), Some(&lc[..]), "lost {lost}");
            parts[(lost + 1) % 4] = None;
            assert!(recover(&parts).is_none());
        }
        // Noise must not turn into a position.
        let mut seed = 0x9e3779b97f4a7c15u64;
        let mut bit = || { seed ^= seed << 13; seed ^= seed >> 7; seed ^= seed << 17; (seed >> 40) as u8 & 1 };
        let mut wrong = 0;
        for i in 0..200_000 {
            let mut parts: [Option<Vec<u8>>; 4] = std::array::from_fn(|_| Some((0..32).map(|_| bit()).collect()));
            if i % 2 == 0 { parts[i / 2 % 4] = None; }
            wrong += recover(&parts).is_some() as usize;
        }
        assert!(wrong == 0, "{wrong} false reports");
    }
    #[test]
    fn one_lost_packet_per_round_still_reports() {
        let (_, mut c) = super::super::tests::setup("DMR");
        c.alias = "T3STE Tester".into();
        for lost in 0..6 {
            let mut tx = Stream::new(&c, 2, false);
            let mut reader = GpsReader::default();
            let (mut fixes, mut names) = (0, 0);
            for _ in 0..8 {
                tx.superframe(Some([24.51, 117.65, 85.]));
                for burst in 0..6 {
                    let packet = tx.speech(&[0; 480]).unwrap();
                    if burst == lost { continue; }
                    match reader.read(&packet) {
                        Some(v) if v.get("talkerAlias").is_some() => names += 1,
                        Some(_) => fixes += 1,
                        None => {}
                    }
                }
            }
            assert!(fixes >= 1 && names == 1, "burst {lost}: {fixes} fixes, {names} names");
        }
    }
    #[test]
    fn preview_sounds_like_the_air_format() {
        let pcm: Vec<i16> = (0..4850).map(|i| (6000. * (i as f32 * 0.1).sin()) as i16).collect();
        let out = heard(&pcm).unwrap();
        assert_eq!(out.len(), 4800);
        assert!(out[1600..].iter().any(|v| v.abs() > 1000) && out != pcm[..4800]);
        assert!(heard(&vec![0; 80_001]).is_err() && heard(&[]).unwrap().is_empty());
    }
    #[test]
    fn alias_blocks_are_ordered_and_isolated_by_stream() {
        let mut reader = GpsReader::default();
        let mut read = |lc: [u8; 9], stream| {
            let mut result = None;
            for (i, part) in embedded(&lc).chunks_exact(32).enumerate() {
                let mut packet = [0; 55];
                packet[..4].copy_from_slice(b"DMRD");
                packet[15] = 1 + i as u8;
                packet[19] = stream;
                let mut payload = vec![0; 264];
                payload[116..148].copy_from_slice(part);
                packet[20..53].copy_from_slice(&bytes(&payload));
                result = reader.read(&packet);
            }
            result
        };
        let first = [4,0,0x80 | (10<<1), b'B',b'V',b'1',b'A',b'B',b'C'];
        let last = [5,0,b' ',b'T',b'o',b'm',0,0,0];
        assert!(read(first, 1).is_none());
        assert!(read(last, 2).is_none());
        // The second block of this stream has already been heard.
        assert_eq!(read(first, 2).unwrap()["talkerAlias"], "BV1ABC Tom");
        assert!(read(first, 2).is_none());
        assert_eq!(read(last, 2).unwrap()["talkerAlias"], "BV1ABC Tom");
        assert!(read(last, 2).is_none());
        assert_eq!(read([4,0,0xc4,0x4e,0x2d,0x65,0x87,0,0], 2).unwrap()["talkerAlias"], "中文");
        assert_eq!(read([4,0,3,4,0,0,0,0,0], 2).unwrap()["talkerAlias"], "A");
    }
    #[test]
    fn gps_info_signed_fields_and_invalid_frames() {
        // Raw GPS Info LC octets, independent of the transmitter's gps_lc().
        let read = |lc: [u8; 9], corrupt: bool| {
            let mut reader = GpsReader::default();
            let mut coded = embedded(&lc);
            // Two errors in each of two rows are beyond the code.
            if corrupt { for i in [0, 8, 1, 9] { coded[i] ^= 1; } }
            let mut result = None;
            for (i, part) in coded.chunks_exact(32).enumerate() {
                let mut packet = [0; 55];
                packet[..4].copy_from_slice(b"DMRD");
                packet[15] = 1 + i as u8;
                let mut payload = vec![0; 264];
                payload[116..148].copy_from_slice(part);
                packet[20..53].copy_from_slice(&bytes(&payload));
                result = reader.read(&packet);
            }
            result
        };
        let south = [8, 0, 2, 0xa0, 0, 0, 0xe0, 0, 0];
        let p = read(south, false).unwrap();
        assert_eq!((p["lon"].as_f64(), p["lat"].as_f64()), (Some(112.5), Some(-22.5)));
        assert!(p.get("liveQth").is_none());
        assert!(read(south, true).is_none());
        assert!(read([8, 0, 0, 0, 0, 0, 0, 0, 0], false).is_none());
        let p = read([8, 0, 0x0f, 0x60, 0, 0, 0, 0, 0], false).unwrap();
        assert_eq!((p["lon"].as_f64(), p["lat"].as_f64()), (Some(-112.5), Some(0.0)));
    }
    #[test]
    fn simultaneous_receivers_are_addressed_by_peer_not_colour() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let (master, mut source) = super::super::tests::setup("DMR");
        let port = master.local_addr().unwrap().port();
        let receiver = move |suffix: &str, cc: u8| {
            let (_, mut c) = super::super::tests::setup("DMR");
            c.essid = suffix.into();
            c.cc = cc;
            c.port = port;
            std::thread::spawn(move || {
                let stop = AtomicBool::new(false);
                let mic = Mutex::new(Input::default());
                let mut received = 0;
                let mut audible = false;
                run_audio(&c, "test-key", &stop, Some(&mic), |event, v| {
                    if event == "pcm" {
                        let block = v["samples"].as_array().unwrap();
                        received += block.len();
                        audible |= block.iter().any(|v| v.as_i64().unwrap() != 0);
                    }
                    if event == "end" {
                        stop.store(true, Ordering::Release);
                    }
                })
                .unwrap();
                assert_eq!(received, 4800);
                assert!(audible);
            })
        };
        let a = receiver("01", 1);
        let b = receiver("02", 5);
        let mut peers = std::collections::HashMap::new();
        let mut online = std::collections::HashMap::new();
        let mut buf = [0u8; 512];
        while online.len() < 2 {
            let (n, addr) = master.recv_from(&mut buf).unwrap();
            let peer = u32::from_be_bytes(buf[4..8].try_into().unwrap());
            assert!(matches!(peer, 123456701 | 123456702));
            let ack = [&b"RPTACK"[..], &buf[4..8]].concat();
            match &buf[..4] {
                b"RPTL" => {
                    assert_eq!(n, 8);
                    peers.insert(addr, peer);
                    master.send_to(b"RPTACKabcd", addr).unwrap();
                }
                b"RPTK" => {
                    assert_eq!(n, 40);
                    assert_eq!(peers[&addr], peer);
                    master.send_to(&ack, addr).unwrap();
                }
                b"RPTC" => {
                    assert_eq!(n, 302);
                    assert_eq!(peers[&addr], peer);
                    assert_eq!(&buf[36..38], if peer == 123456701 { b"01" } else { b"05" });
                    master.send_to(&ack, addr).unwrap();
                    online.insert(peer, addr);
                }
                _ => panic!("unexpected login packet"),
            }
        }
        source.cc = 3;
        source.dmr_id = "4613253".into();
        let mut stream = Stream::new(&source, 2, false);
        let send = |packet: Vec<u8>| {
            for addr in online.values() {
                master.send_to(&packet, addr).unwrap();
            }
        };
        send(stream.boundary(false));
        for n in 0..10 {
            let samples: Vec<i16> = (0..480)
                .map(|i| (((n * 480 + i) as f32 * 0.345575).sin() * 8000.) as i16)
                .collect();
            send(stream.speech(&samples).unwrap());
            std::thread::sleep(Duration::from_millis(60));
        }
        send(stream.boundary(true));
        a.join().unwrap();
        b.join().unwrap();
    }
    // The microphone delivers 60 ms frames, and now and then the window stalls.
    // What counts is the longest silence between two packets at the receiver.
    fn on_air(stalls: &[(usize, u64)], frames: usize) -> (Vec<Duration>, usize) {
        use std::sync::{atomic::{AtomicBool, Ordering}, Arc};
        let (server, c) = super::super::tests::setup("DMR");
        server.set_read_timeout(Some(Duration::from_millis(1500))).unwrap();
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket.connect(server.local_addr().unwrap()).unwrap();
        let mic = Arc::new(Mutex::new(Input::default()));
        let done = Arc::new(AtomicBool::new(false));
        let (from, over) = (mic.clone(), done.clone());
        let stalls = stalls.to_vec();
        let source = std::thread::spawn(move || {
            let start = Instant::now();
            let mut held = Duration::ZERO;
            for n in 0..frames {
                let due = start + Duration::from_millis(60 * n as u64);
                if let Some((_, ms)) = stalls.iter().find(|(at, _)| *at == n) { held = due + Duration::from_millis(*ms) - start; }
                std::thread::sleep(due.max(start + held).saturating_duration_since(Instant::now()));
                let pcm = (0..480).map(|i| (((i + 480 * n) as f32 * 0.35).sin() * 8000.) as i16).collect();
                from.lock().unwrap().push(pcm, 2, false).unwrap();
            }
            from.lock().unwrap().push(vec![], 2, false).unwrap();
            std::thread::sleep(Duration::from_millis(900));
            over.store(true, Ordering::Release);
        });
        let sender = std::thread::spawn(move || {
            let mut tx = Audio::new();
            while !done.load(Ordering::Acquire) {
                tx.pump(&socket, &c, &mic, &mut |_, _| {}).unwrap();
                std::thread::sleep(Duration::from_millis(5));
            }
        });
        let (mut gaps, mut speech, mut last) = (vec![], 0, None::<Instant>);
        let mut b = [0; 64];
        while server.recv(&mut b).is_ok() {
            let now = Instant::now();
            if b[15] & 0x20 == 0 || b[15] & 15 == 0 { speech += 1; if let Some(t) = last { gaps.push(now - t); } last = Some(now); }
            if b[15] & 0x2f == 0x22 { break; }
        }
        source.join().unwrap();
        sender.join().unwrap();
        (gaps, speech)
    }
    #[test]
    fn a_busy_computer_leaves_no_hole_on_the_air() {
        for stall in [90, 150, 400] {
            let (gaps, speech) = on_air(&[(12, stall), (30, stall)], 45);
            let worst = gaps.iter().max().unwrap();
            println!("stall {stall} ms: longest gap {worst:?}, {speech} of 45 frames");
            assert!(*worst < Duration::from_millis(95), "{worst:?}");
            assert!(speech >= 45, "{speech}");
        }
    }
    #[test]
    fn voice_loopback() {
        let (server, c) = super::super::tests::setup("DMR");
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket.connect(server.local_addr().unwrap()).unwrap();
        let mic = Mutex::new(Input::default());
        let mut tx = Audio::new();
        tx.cushion = 1;
        let mut rx = Audio::new();
        let mut emit = |_: &str, _: Value| {};
        let mut b = [0; 64];
        let mut peak = 0;
        for n in 0..6 {
            mic.lock()
                .unwrap()
                .push(
                    (0..480)
                        .map(|i| (((i + 480 * n) as f32 * 0.345575).sin() * 8000.) as i16)
                        .collect(),
                    2,
                    false,
                )
                .unwrap();
            if n == 0 {
                tx.pump(&socket, &c, &mic, &mut emit).unwrap();
                assert_eq!(server.recv(&mut b).unwrap(), 55);
                assert_eq!(b[15], 0xa1);
            }
            tx.next = Instant::now();
            tx.pump(&socket, &c, &mic, &mut emit).unwrap();
            assert_eq!(server.recv(&mut b).unwrap(), 55);
            let pcm = rx.listen(&b[..55]).unwrap().concat();
            assert_eq!(pcm.len(), 480);
            peak = peak.max(pcm.iter().map(|s| s.unsigned_abs()).max().unwrap());
        }
        assert!(peak > 0);
        mic.lock().unwrap().push(vec![], 2, false).unwrap();
        tx.pump(&socket, &c, &mic, &mut emit).unwrap();
        assert_eq!(server.recv(&mut b).unwrap(), 55);
        assert_eq!(b[15], 0xa2);
    }
    #[test]
    fn framing() {
        let lc = [0, 0, 0, 0, 0xb3, 0xb1, 0, 0, 123];
        let hex = |v: Vec<u8>| v.iter().map(|b| format!("{b:02x}")).collect::<String>();
        assert_eq!(
            hex(control(&lc, 3, false)),
            "00f71086322c3248a790d9e10c7dff57d75df5d50798020048509c6122837d8051"
        );
        assert_eq!(
            hex(control(&lc, 3, true)),
            "00981052329c3230a7e0d9410cbdff57d75df5d2528c01384f3090212a83648062"
        );
        assert_eq!(
            hex(bytes(&embedded(&lc))),
            "18091112030a121112031d1b0a051d1d"
        );
        assert!(selftest());
    }
}
