use super::*;
fn config(mode: &str, name: &str) -> Config {
    let mut c = super::super::super::super::tests::setup(mode).1;
    c.name = name.into();
    c
}
/// A C4FM frame as a radio builds it: sync, frame information, payload.
fn fusion_frame(kind: u8, fill: u8) -> Vec<u8> {
    let mut info = (kind as u64) << 46 | 0x0123_4567 << 16;
    let sum = !(16..48).rev().fold(0u16, |c, i| c << 1 ^ if (c >> 15) as u64 ^ (info >> i & 1) != 0 { 0x1021 } else { 0 });
    info |= sum as u64;
    let mut word: Vec<u8> = (0..4).flat_map(|i| bits(blip25_vocoder::fec::golay_24_12_encode((info >> (36 - 12 * i)) as u16 & 0xfff) as u64, 24)).collect();
    word.extend([0; 4]);
    let mut air = [0; 200];
    let mut d = [0; 4];
    for (i, b) in word.into_iter().enumerate() {
        let n = 2 * (i / 5) + 40 * (i % 5);
        air[n] = b ^ d[2] ^ d[3];
        air[n + 1] = b ^ d[0] ^ d[1] ^ d[3];
        d = [b, d[0], d[1], d[2]];
    }
    [&[0xd4, 0x71, 0xc9, 0x63, 0x4d][..], &bytes(&air), &[fill; 90]].concat()
}
fn sends(steps: &[Step]) -> Vec<&Vec<u8>> { steps.iter().filter_map(|s| match s { Step::Send(p) => Some(p), _ => None }).collect() }
const LIMIT: Duration = Duration::from_secs(180);

#[test]
fn fusion_frame_type_survives_bit_errors() {
    for kind in 0..3 {
        let mut f = fusion_frame(kind, 9);
        assert_eq!(fusion_kind(&f), Some(kind));
        for bit in [44, 90, 131, 187, 230] { f[bit / 8] ^= 128 >> (bit % 8); }
        assert_eq!(fusion_kind(&f), Some(kind));
    }
    assert_eq!(fusion_kind(&[0x5a; 120]), None);
    assert_eq!(fusion_kind(&[0; 4]), None);
}
#[test]
fn fusion_radio_to_network_and_back() {
    let t = Instant::now();
    for (mode, name, len) in [("YSF", "LOCAL", 155), ("FCS", "FCS00101 room", 130)] {
        let c = config(mode, name);
        let mut up = Uplink::default();
        let mut sent = vec![];
        for (i, kind) in [2, 0, 1, 1, 1, 2, 2].into_iter().enumerate() {
            sent.extend(up.frame(YSF_DATA, &[&[1][..], &fusion_frame(kind, i as u8), &[0, 70]].concat(), &c, LIMIT, t));
        }
        assert!(matches!((&sent[0], sent.last().unwrap()), (Step::Start(m), Step::End) if m["rf"] == true && m["callsign"] == "T3STE"));
        let packets = sends(&sent);
        assert_eq!(packets.len(), 5, "strays before and after are dropped");
        assert!(packets.iter().all(|p| p.len() == len));
        if mode == "YSF" {
            assert_eq!(packets.iter().map(|p| p[34]).collect::<Vec<_>>(), [0, 2, 4, 6, 9]);
            let (meta, end) = voice("YSF", packets[4]).unwrap();
            assert!(end && meta["callsign"] == "T3STE");
        } else { assert_eq!(&packets[0][120..], b" FCS00101 "); }
        let mut down = Downlink::new(mode, "T3STE", LIMIT);
        let mut air = vec![];
        for (i, p) in packets.iter().enumerate() {
            let now = t + Duration::from_millis(100 * i as u64);
            air.extend(down.push(p, now));
            air.extend(down.poll(now));
            if i == 1 { assert!(air.is_empty(), "short buffer first"); }
        }
        assert_eq!(air.len(), 5);
        for (i, (command, data)) in air.iter().enumerate() {
            assert_eq!((*command, data.len(), data[0], data[120]), (YSF_DATA, 121, 0, i as u8 + 1));
        }
    }
}
fn radio_header() -> Vec<u8> { dstar_header(b"DIRECT  ", b"DIRECT  ", b"CQCQCQ  BG5WLW  ID52").to_vec() }
#[test]
fn dstar_radio_to_network_and_back() {
    let t = Instant::now();
    // Check value of the X.25 sum used by D-STAR.
    assert_eq!(crc(b"123456789"), 0x906eu16.to_le_bytes());
    for (mode, name) in [("REF", "REF001"), ("XRF", "XRF012"), ("DCS", "DCS001")] {
        let c = config(mode, name);
        let mut up = Uplink::default();
        let mut bad = radio_header();
        bad[30] ^= 1;
        assert!(up.frame(DSTAR_HEADER, &bad, &c, LIMIT, t).is_empty());
        let mut sent = up.frame(DSTAR_HEADER, &radio_header(), &c, LIMIT, t);
        for i in 0..45u8 { sent.extend(up.frame(DSTAR_DATA, &[&[i; 9][..], &if i % 21 == 0 { SYNC } else { [i; 3] }].concat(), &c, LIMIT, t)); }
        sent.extend(up.frame(DSTAR_END, &[], &c, LIMIT, t));
        assert!(matches!((&sent[0], sent.last().unwrap()), (Step::Start(m), Step::End) if m["callsign"] == "BG5WLW" && m["destinationId"] == format!("{name} B")));
        let packets = sends(&sent);
        let first = if mode == "DCS" { 0 } else { 1 };
        assert_eq!(packets.len(), 46 + first);
        // The receiving side of this program understands its own packets.
        let mut state = HeaderState::default();
        let mut now_on = None;
        for (i, p) in packets.iter().enumerate() {
            let (meta, end) = state.read(mode, p, now_on.as_ref()).unwrap();
            assert_eq!((meta["callsign"].as_str().unwrap(), end), ("BG5WLW", i == packets.len() - 1));
            now_on = Some(meta);
        }
        match mode {
            "REF" => assert_eq!((packets[0].len(), packets[1].len(), packets[46].len(), packets[0][..2].to_vec(), packets[1][..2].to_vec(), packets[46][..2].to_vec()),
                (58, 29, 32, vec![0x3a, 0x80], vec![0x1d, 0x80], vec![0x20, 0x80])),
            "XRF" => assert_eq!((packets[0].len(), packets[1].len(), packets[46].len()), (56, 27, 27)),
            _ => assert!(packets.iter().all(|p| p.len() == 100)),
        }
        // Back again, with packet 10 lost and 20, 21 swapped.
        let mut order: Vec<usize> = (0..packets.len()).filter(|i| *i != 10 + first).collect();
        order.swap(19 + first, 20 + first);
        let mut down = Downlink::new(mode, "T3STE", LIMIT);
        let mut air = vec![];
        for (k, i) in order.into_iter().enumerate() {
            let now = t + Duration::from_millis(20 * k as u64);
            air.extend(down.push(packets[i], now));
            air.extend(down.poll(now));
        }
        assert_eq!((air.len(), air[0].0, air[46].0), (47, DSTAR_HEADER, DSTAR_END));
        assert_eq!((&air[0].1[3..11], &air[0].1[11..19], &air[0].1[27..35]), (&b"T3STE  D"[..], &b"T3STE  G"[..], &b"BG5WLW  "[..]));
        assert_eq!(crc(&air[0].1[..39]), air[0].1[39..41]);
        for (i, (command, data)) in air[1..46].iter().enumerate() {
            assert_eq!((*command, data.len()), (DSTAR_DATA, 12));
            assert_eq!(data[0], if i == 10 { QUIET[0] } else { i as u8 });
            assert_eq!(data[9..] == SYNC, i % 21 == 0);
        }
        assert!(down.push(packets[5 + first], t).is_empty(), "a finished call does not restart");
    }
}
#[test]
fn other_modes_respect_interrupt_limit_and_silence() {
    let (c, t) = (config("XRF", "XRF012"), Instant::now());
    let mut up = Uplink::default();
    let data = [7; 12];
    assert!(up.frame(DSTAR_DATA, &data, &c, LIMIT, t).is_empty(), "no header, no call");
    up.frame(DSTAR_HEADER, &radio_header(), &c, LIMIT, t);
    assert_eq!(sends(&up.interrupt(&c)).len(), 1);
    assert!(up.frame(DSTAR_DATA, &data, &c, LIMIT, t).is_empty());
    up.frame(DSTAR_END, &[], &c, LIMIT, t);
    assert!(!up.frame(DSTAR_HEADER, &radio_header(), &c, LIMIT, t).is_empty());
    assert!(matches!(up.frame(DSTAR_DATA, &data, &c, LIMIT, t + LIMIT)[..], [Step::Send(_), Step::End]));
    let mut up = Uplink::default();
    up.frame(DSTAR_HEADER, &radio_header(), &c, LIMIT, t);
    assert!(up.idle(&c, t + Duration::from_millis(500)).is_empty());
    assert!(!up.idle(&c, t + Duration::from_millis(700)).is_empty() && !up.active());
    let mut d = Downlink::new("XRF", "T3STE", LIMIT);
    let steps = Uplink::default().frame(DSTAR_HEADER, &radio_header(), &c, LIMIT, t);
    assert_eq!(d.push(sends(&steps)[0], t).len(), 1);
    assert_eq!(d.poll(t + Duration::from_millis(600)).last().unwrap().0, DSTAR_END);
}
