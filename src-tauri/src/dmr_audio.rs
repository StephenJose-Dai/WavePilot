// ETSI TS 102 361: group/private voice, 3 x 20 ms frames per DMRD packet.
use super::*;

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
    queue: VecDeque<Vec<i16>>,
    pub slot: u8,
    pub private: bool,
    last: Option<Instant>,
}
impl Input {
    pub fn push(&mut self, pcm: Vec<i16>, slot: u8, private: bool) -> Result<(), String> {
        if pcm.is_empty() {
            self.queue.clear();
            self.last = None;
            return Ok(());
        }
        if pcm.len() != 480 || !(1..=2).contains(&slot) {
            return Err("语音帧格式无效".into());
        }
        if self.queue.len() >= 4 {
            self.queue.pop_front();
        }
        self.queue.push_back(pcm);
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
fn control(lc: &[u8], cc: u8, end: bool) -> Vec<u8> {
    let mut rs = [0; 3];
    for &b in lc {
        let f = b ^ rs[0];
        rs = [rs[1] ^ gf(f, 14), rs[2] ^ gf(f, 56), gf(f, 64)];
    }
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
        for (j, p) in parity(
            &column,
            &[0b110101100, 0b111010110, 0b111101011, 0b101011001],
        )
        .into_iter()
        .enumerate()
        {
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
// ETSI TS 102 361-2 GPS Info LC. One complete block per superframe.
fn gps_lc([lat, lon, accuracy]: [f64; 3]) -> Option<[u8; 9]> {
    if !(-90.0..90.0).contains(&lat)
        || !(-180.0..180.0).contains(&lon)
        || !(accuracy > 0. && accuracy <= 1000.)
    {
        return None;
    }
    let scale = 16777216. / 180.;
    let x = ((lon * scale) as i32 as u64) & 0x1ffffff;
    let y = ((lat * scale) as i32 as u64) & 0xffffff;
    let error = [2., 20., 200., 2000.].iter().position(|&v| accuracy < v)? as u64;
    let mut lc = [0u8; 9];
    lc[0] = 8;
    lc[1..].copy_from_slice(&((error << 49) | (x << 24) | y).to_be_bytes());
    Some(lc)
}
#[derive(Default)]
pub struct GpsReader {
    alias: TalkerAlias,
    key: Vec<u8>,
    parts: Vec<u8>,
}
// ETSI TS 102 361-2 §7.2.18/19. Length is in code units, not display characters.
// The header has 49 payload bits. Up to three continuation blocks add 56 each.
#[derive(Default)]
struct TalkerAlias {
    body: Vec<u8>,
}
impl TalkerAlias {
    fn accept(&mut self, lc: &[u8]) -> Option<String> {
        if lc[0] == 4 {
            self.body.clear();
        } else if !(5..=7).contains(&lc[0]) || self.body.len() != (lc[0] - 4) as usize * 7 {
            self.body.clear();
            return None;
        }
        self.body.extend_from_slice(&lc[2..9]);
        let format = self.body[0] >> 6;
        let units = (self.body[0] as usize >> 1) & 31;
        let width = [7, 8, 8, 16][format as usize];
        let start = if format == 0 { 7 } else { 8 };
        if units == 0 || start + width * units > self.body.len() * 8 {
            return None;
        }
        let body = std::mem::take(&mut self.body);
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
    pub fn read(&mut self, b: &[u8]) -> Option<Value> {
        if b.len() < 53 || !b.starts_with(b"DMRD") {
            return None;
        }
        let n = (b[15] & 63) as usize;
        if n == 1 {
            let key = [&b[5..15], &b[16..20]].concat();
            if self.key != key { self.alias.body.clear(); }
            self.key = key;
            self.parts.clear();
        }
        if !(1..=4).contains(&n)
            || self.parts.len() != (n - 1) * 32
            || !self.key.starts_with(&b[5..15])
            || !self.key.ends_with(&b[16..20])
        {
            return None;
        }
        self.parts.extend_from_slice(&unpack(&b[20..53])[116..148]);
        if n != 4 {
            return None;
        }
        let mut raw: Vec<u8> = (0..7)
            .flat_map(|row| (0..11).map(move |col| row + col * 8))
            .map(|i| self.parts[i])
            .collect();
        for i in (0..5).rev() {
            raw.remove(32 + i * 11);
        }
        let lc = bytes(&raw);
        if lc[1] != 0 || embedded(&lc) != self.parts {
            self.alias.body.clear();
            return None;
        }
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
    position: Option<[u8; 9]>,
    cycle: u8,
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
        Self {
            header,
            position: None,
            cycle: 0,
            lc,
            cc: c.cc,
            seq: 0,
            phase: 0,
            encoder: codec(),
        }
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
            let qr = bits(
                linear(
                    self.cc * 8 + [0, 1, 3, 3, 2, 0][n],
                    &[0x273, 0x4e5, 0x9c9, 0x11e2, 0x21b7, 0x411e, 0x804f],
                ),
                16,
            );
            let mut frag = embedded(self.position.as_ref().unwrap_or(&self.lc));
            frag.resize(160, 0);
            [&qr[..8], &frag[32 * (n - 1)..32 * n], &qr[8..]].concat()
        };
        data.splice(108..108, middle);
        Ok(self.packet(if n == 0 { 16 } else { n as u8 }, bytes(&data)))
    }
}
pub struct Audio {
    tx: Option<Stream>,
    next: Instant,
    rx: Option<(u32, Vocoder)>,
}
impl Audio {
    pub fn new() -> Self {
        Self {
            tx: None,
            next: Instant::now(),
            rx: None,
        }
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
        if !guard
            .last
            .is_some_and(|t| t.elapsed() < Duration::from_millis(650))
        {
            guard.queue.clear();
            guard.last = None;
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
        let pcm = if self.tx.is_some() && Instant::now() >= self.next {
            guard.queue.pop_front()
        } else {
            None
        };
        drop(guard);
        if self.tx.is_none() {
            let mut tx = Stream::new(c, slot, private);
            let h = tx.boundary(false);
            send(s, &h)?;
            self.tx = Some(tx);
            self.next = Instant::now() + Duration::from_millis(60);
            emit("tx", voice("DMR", &h).unwrap().0);
        } else if let Some(pcm) = pcm {
            let tx = self.tx.as_mut().unwrap();
            if tx.phase == 0 {
                tx.position = if tx.cycle == 1 {
                    position.and_then(gps_lc)
                } else {
                    None
                };
                tx.cycle = (tx.cycle + 1) % 8;
            }
            let pkt = tx.speech(&pcm)?;
            send(s, &pkt)?;
            emit("tx-pcm",json!({"samples":pcm}));
            self.next = (self.next + Duration::from_millis(60))
                .max(Instant::now() + Duration::from_millis(45));
        }
        Ok(())
    }
    pub fn reset_rx(&mut self) {
        self.rx = None;
    }
    pub fn listen(&mut self, b: &[u8]) -> Option<Vec<i16>> {
        if b.len() < 53 || !b.starts_with(b"DMRD") || b[15] & 32 != 0 || self.tx.is_some() {
            return None;
        }
        let stream = u32::from_be_bytes(b[16..20].try_into().ok()?);
        if self.rx.as_ref().map(|r| r.0) != Some(stream) {
            self.rx = Some((stream, codec()));
        }
        let v = &mut self.rx.as_mut()?.1;
        let mut linear = unpack(&b[20..53]);
        linear.drain(108..156);
        let mut audio = vec![];
        for frame in linear.chunks_exact(72) {
            audio.extend(decode(v, frame)?);
        }
        Some(audio)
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
    fn embedded_gps() {
        let (_, c) = super::super::tests::setup("DMR");
        let mut stream = Stream::new(&c, 2, false);
        stream.position = gps_lc([25.128, -118.5, 12.]);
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
            if corrupt { coded[17] ^= 1; }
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
    #[test]
    fn voice_loopback() {
        let (server, c) = super::super::tests::setup("DMR");
        let socket = UdpSocket::bind("127.0.0.1:0").unwrap();
        socket.connect(server.local_addr().unwrap()).unwrap();
        let mic = Mutex::new(Input::default());
        let mut tx = Audio::new();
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
            let pcm = rx.listen(&b[..55]).unwrap();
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
