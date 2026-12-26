use super::*;
fn config() -> Config { super::super::super::tests::setup("DMR").1 }
const LC: [u8; 9] = [0, 0, 0, 0, 0xb3, 0xb1, 0x12, 0xd6, 0x87];

/// What another handheld would transmit, in packets of the network protocol.
fn network(frames: usize) -> Vec<Vec<u8>> {
    let mut s = Stream::new(&config(), 2, false);
    let mut v = vec![s.boundary(false)];
    for i in 0..frames { v.push(s.speech(&(0..480).map(|t| ((t * (i + 3)) as f32 * 0.03).sin() as i16 * 5000).collect::<Vec<_>>()).unwrap()); }
    v.push(s.boundary(true));
    v
}
fn middle(f: &Frame) -> u64 { unpack(f)[108..156].iter().fold(0, |a, b| (a << 1) | *b as u64) }
fn speech_bits(f: &[u8]) -> Vec<u8> { let mut b = unpack(f); b.drain(108..156); b }

#[test]
fn link_control_survives_bit_errors_and_rejects_noise() {
    for end in [false, true] {
        let clean: Frame = control(&LC, 5, end).try_into().unwrap();
        assert_eq!(full_lc(&clean, end), Some(LC));
        assert_eq!(full_lc(&clean, !end), None);
        for bit in (0..264).filter(|b| !(98..166).contains(b)) {
            let mut bad = clean;
            bad[bit / 8] ^= 128 >> (bit % 8);
            assert_eq!(full_lc(&bad, end), Some(LC), "bit {bit}");
        }
        let mut bad = clean;
        for bit in [3, 40, 77, 181, 222, 250] { bad[bit / 8] ^= 128 >> (bit % 8); }
        assert_eq!(full_lc(&bad, end), Some(LC));
    }
    assert_eq!(full_lc(&[0x5a; 33], false), None);
}
#[test]
fn handheld_call_reaches_the_network_with_its_own_group_and_voice() {
    let (c, now) = (config(), Instant::now());
    let limit = Duration::from_secs(180);
    let mut up = Uplink::default();
    let header: Frame = control(&LC, 1, false).try_into().unwrap();
    let mut sent = vec![];
    for _ in 0..3 { sent.extend(up.burst(Burst::Air(HEADER, header), &c, 2, limit, now)); }
    assert_eq!(sent.len(), 1, "a repeated header starts one call");
    let source = network(12);
    for p in &source[1..13] {
        let n = (p[15] & 15) as usize;
        let f: Frame = p[20..53].try_into().unwrap();
        let f = if n == 0 { with_middle(&f, MS_VOICE) } else { f };
        sent.extend(up.burst(Burst::Air(if n == 0 { VOICE_SYNC } else { n as u8 }, f), &c, 2, limit, now));
    }
    for _ in 0..3 { sent.extend(up.burst(Burst::Air(TERMINATOR, control(&LC, 1, true).try_into().unwrap()), &c, 2, limit, now)); }
    assert_eq!(sent.len(), 14);
    let packets: Vec<Vec<u8>> = sent.into_iter().map(|s| match s { Sent::Report(_) => panic!(), Sent::Start(p) | Sent::End(p) => p,
        Sent::Voice(p, pcm) => { assert_eq!(pcm.len(), 480); p } }).collect();
    for (i, p) in packets.iter().enumerate() {
        assert_eq!((p.len(), p[4] as usize), (55, i));
        assert_eq!(p[5..11], [0x12, 0xd6, 0x87, 0, 0xb3, 0xb1]);
        assert_eq!(p[11..15], c.peer());
        assert_eq!(p[15] & 0xc0, 0x80, "slot 2, group");
        assert_eq!(p[16..20], packets[0][16..20]);
    }
    assert_eq!((packets[0][15] & 63, packets[1][15] & 63, packets[2][15] & 63, packets[13][15] & 63), (0x21, 0x10, 1, 0x22));
    for (a, b) in packets[1..13].iter().zip(&source[1..13]) { assert_eq!(a[20..53], b[20..53], "voice is untouched"); }
}
#[test]
fn late_entry_interrupt_limit_and_lost_signal() {
    let (c, t) = (config(), Instant::now());
    let limit = Duration::from_secs(10);
    let source = network(30);
    let burst = |i: usize| { let p = &source[1 + i]; let n = p[15] & 15; Burst::Air(if n == 0 { VOICE_SYNC } else { n }, p[20..53].try_into().unwrap()) };
    let mut up = Uplink::default();
    let kinds: Vec<usize> = (0..12).map(|i| up.burst(burst(i), &c, 1, limit, t).len()).collect();
    assert_eq!(kinds, [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1], "starts as soon as the embedded address is complete");
    assert!(matches!(up.interrupt(&c), Some(Sent::End(_))));
    assert!((12..18).all(|i| up.burst(burst(i), &c, 1, limit, t).is_empty()), "stays quiet until released");
    assert!(up.burst(Burst::Lost, &c, 1, limit, t).is_empty());
    assert!((18..24).flat_map(|i| up.burst(burst(i), &c, 1, limit, t)).any(|s| matches!(s, Sent::Start(_))));
    assert!(matches!(up.burst(burst(24), &c, 1, limit, t + limit)[..], [Sent::End(_)]));
    assert!(up.burst(burst(25), &c, 1, limit, t + limit).is_empty());
    let mut up = Uplink::default();
    up.burst(Burst::Air(HEADER, control(&LC, 1, false).try_into().unwrap()), &c, 2, limit, t);
    assert!(up.idle(&c, t + Duration::from_millis(400)).is_none());
    assert!(matches!(up.idle(&c, t + Duration::from_millis(501)), Some(Sent::End(_))));
}
#[test]
fn network_call_is_complete_and_in_the_local_colour() {
    let t = Instant::now();
    let source = network(12);
    let mut d = Downlink::new(7, Duration::from_secs(60));
    let mut air = vec![];
    // Burst 4 is lost, 7 and 8 swap places, 9 comes twice.
    for (i, k) in [0, 1, 2, 3, 5, 6, 8, 7, 9, 9, 10, 11, 12, 13].into_iter().enumerate() {
        let now = t + Duration::from_millis(60 * i as u64);
        air.extend(d.push(&source[k], now));
        air.extend(d.poll(now));
    }
    let later = t + Duration::from_millis(900);
    air.extend(d.poll(later));
    assert!(!d.active());
    assert!(air[..8].iter().all(|f| f.0 == HEADER && middle(&f.1) == MS_DATA && full_lc(&f.1, false).is_some()));
    assert_eq!(air.iter().skip(8).map(|f| f.0).collect::<Vec<_>>(), [0x20, 1, 2, 3, 4, 5, 0x20, 1, 2, 3, 4, 5, 0x42, 0x42, 0x42]);
    for (i, (n, f)) in air[8..20].iter().enumerate() {
        if *n == VOICE_SYNC { assert_eq!(middle(f), MS_VOICE); } else {
            let b = unpack(f);
            assert_eq!([&b[108..116], &b[148..156]].concat(), quality(*n as usize, 7));
        }
        assert_eq!(speech_bits(f) == speech_bits(&source[i + 1][20..53]), i != 3);
    }
    assert!(d.push(&source[12], later).is_empty(), "a finished call does not restart");
}
#[test]
fn network_gaps_time_limit_and_second_call() {
    let t = Instant::now();
    let source = network(6);
    let mut d = Downlink::new(1, Duration::from_secs(3));
    d.push(&source[0], t);
    d.push(&source[1], t);
    assert_eq!(d.poll(t).len(), 1);
    let mut other = source[0].clone();
    other[16] ^= 1;
    assert!(d.push(&other, t).is_empty(), "one call at a time");
    assert!(d.poll(t + Duration::from_millis(300)).is_empty(), "waits while the buffer lasts");
    assert_eq!(d.poll(t + Duration::from_millis(430)).len(), 1);
    let rest = d.poll(t + Duration::from_millis(2000));
    assert_eq!(rest.iter().filter(|f| f.0 == TERMINATOR).count(), 3);
    assert!(!d.active());
    assert_eq!(d.push(&source[4], t).len(), 8, "the same call may resume after a gap");
    d.poll(t + Duration::from_secs(3));
    assert!(!d.active() && d.push(&source[5], t).is_empty(), "over the limit nothing more is sent");
}
/// The sync and slot type bytes written into the OpenGD77 firmware for colour code 1.
#[test]
fn control_bursts_match_the_handheld_firmware() {
    for (end, want) in [(false, [0x04, 0x6d, 0x5d, 0x7f, 0x77, 0xfd, 0x75, 0x7e, 0x30]), (true, [0x04, 0xad, 0x5d, 0x7f, 0x77, 0xfd, 0x75, 0x79, 0x60])] {
        let mut b = with_middle(&control(&LC, 1, end), MS_DATA)[12..21].to_vec();
        b[0] &= 0x0f;
        b[8] &= 0xf0;
        assert_eq!(b, want);
    }
}

/// What other stations read out of a call of `rounds` superframes.
fn heard(up: &mut Uplink, src: u32, own_gps: bool, rounds: usize) -> (Vec<Value>, Vec<Value>) {
    let (mut c, t) = (config(), Instant::now());
    c.alias = "T3STE WavePilot".into();
    let mut lc = LC;
    lc[6..].copy_from_slice(&src.to_be_bytes()[1..]);
    let far = gps_lc([10., 20., 5.]).unwrap();
    let voice = network(rounds * 6);
    let mut sent = up.burst(Burst::Air(HEADER, control(&lc, 1, false).try_into().unwrap()), &c, 2, Duration::from_secs(180), t);
    for (i, p) in voice[1..=rounds * 6].iter().enumerate() {
        let n = i % 6;
        let mut b = unpack(&p[20..53]);
        if n > 0 {
            let mut frag = embedded(if own_gps && i / 6 % 2 == 1 { &far } else { &lc });
            frag.resize(160, 0);
            b[116..148].copy_from_slice(&frag[32 * (n - 1)..32 * n]);
        }
        sent.extend(up.burst(Burst::Air(if n == 0 { VOICE_SYNC } else { n as u8 }, bytes(&b).try_into().unwrap()), &c, 2, Duration::from_secs(180), t));
    }
    sent.extend(up.end(&c));
    let (mut reader, mut read, mut reports) = (GpsReader::default(), vec![], vec![]);
    for s in sent {
        match s { Sent::Voice(p, _) => read.extend(reader.read(&p)), Sent::Report(v) => reports.push(v), _ => {} }
    }
    (read, reports)
}
#[test]
fn position_comes_from_the_chosen_source() {
    let (own, guest) = (1234567, 4600031);
    let here = Some([24.7, 117.6, 50.]);
    let lat = |v: &[Value]| v.iter().filter_map(|v| v["lat"].as_f64()).map(|x| x.round() as i32).collect::<Vec<_>>();
    let up = |locate, position| Uplink { locate, position, ..Default::default() };
    // A handheld without GPS: the computer fills in.
    let (read, reports) = heard(&mut up(Locate::Auto, here), own, false, 6);
    assert_eq!(lat(&read), [25, 25]);
    assert!(reports.iter().all(|r| r["source"] == "system") && reports.len() == 2);
    // A handheld with GPS keeps its own, also from the start of the next call.
    let mut u = up(Locate::Auto, here);
    heard(&mut u, own, true, 4);
    let (read, reports) = heard(&mut u, own, true, 6);
    assert_eq!(lat(&read), [10, 10, 10]);
    assert!(reports.iter().all(|r| r["source"] == "handheld"));
    assert_eq!(lat(&heard(&mut up(Locate::Handheld, here), own, false, 6).0), [0; 0]);
    let read = heard(&mut up(Locate::System, here), own, true, 12).0;
    assert!(!lat(&read).is_empty() && lat(&read).iter().all(|x| *x == 25));
    assert!(read.iter().any(|v| v["talkerAlias"] == "T3STE WavePilot"));
    assert_eq!(lat(&heard(&mut up(Locate::Off, here), own, true, 12).0), [0; 0], "nothing leaks when sharing is off");
    assert_eq!(lat(&heard(&mut up(Locate::Auto, None), own, false, 6).0), [0; 0]);
    // Never this computer's position under another operator's ID.
    assert_eq!(lat(&heard(&mut up(Locate::System, here), guest, false, 6).0), [0; 0]);
    assert_eq!(lat(&heard(&mut up(Locate::Auto, here), guest, true, 6).0), [10, 10, 10]);
}
