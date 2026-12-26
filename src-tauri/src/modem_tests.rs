use super::*;
use crate::protocol::{self, dmr_audio::relay::{self, Frame}};
use std::net::UdpSocket;

fn setup() -> Setup {
    Setup { port: "test".into(), baud: 115200, frequency: 438_800_000, rx_offset: 0, tx_offset: 0, power: 100, rx_level: 50, tx_level: 50,
        tx_delay: 100, tx_invert: true, cc: 1, limit: 180,
        live: Live { slot: 2, transmit: true, locate: Locate::Auto, position: Some([24.7, 117.6, 50.]) } }
}
#[test]
fn frames_match_the_published_layout() {
    let mut s = setup();
    s.rx_offset = -100;
    assert_eq!(frequency(&s, "OpenGD77_HS"), [&[0xe0, 17, 4, 0][..], &438_799_900u32.to_le_bytes(), &438_800_000u32.to_le_bytes(), &[255, 0, 0, 0, 0]].concat());
    assert_eq!(frequency(&s, "DVMEGA HR3.14").len(), 12);
    s.cc = 7;
    let c = configuration(&s, 1, 2);
    assert_eq!((c.len(), c[1], c[3], c[4], c[5], c[6], c[9], c[11], c[16], c[17]), (26, 26, 0x82, 2, 10, 0, 7, 128, 128, 128));
    let c = configuration(&s, 2, 2);
    assert_eq!((c.len(), c[1], c[3], c[4], c[6], c[7], c[8], c[9], c[10], c[13], c[29], c[31]), (40, 40, 0x82, 2, 10, 0, 128, 128, 128, 128, 7, 128));
}
#[test]
fn stream_resynchronises_after_noise() {
    let mut p = Parser::default();
    p.feed(&[1, 2, 0xe0, 0, 0xe0, 4, 0x70]);
    assert_eq!(p.next(), None);
    p.feed(&[4, 0xe0, 3]);
    assert_eq!(p.next(), Some(vec![0xe0, 4, 0x70, 4]));
    assert_eq!(p.next(), None);
    p.feed(&[1]);
    assert_eq!(p.next(), Some(vec![0xe0, 3, 1]));
}
#[test]
fn settings_are_checked() {
    assert!(setup().check().is_ok());
    for bad in [Setup { port: String::new(), ..setup() }, Setup { frequency: 435_500_000, ..setup() }, Setup { frequency: 145_900_000, ..setup() },
        Setup { frequency: 100_000_000, ..setup() }, Setup { cc: 16, ..setup() }, Setup { live: Live { slot: 3, ..setup().live }, ..setup() }, Setup { limit: 9999, ..setup() }] {
        assert!(bad.check().is_err(), "{bad:?}");
    }
}

/// A handheld as the program sees it. It answers commands and drains one burst every 60 ms.
struct Radio { protocol: u8, out: VecDeque<u8>, inbox: Parser, seen: Arc<Mutex<Vec<Vec<u8>>>>, buffered: u8, drained: Instant, say: Arc<Mutex<Vec<Vec<u8>>>>, refuse: Option<u8> }
impl Write for Radio {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.inbox.feed(b);
        while let Some(f) = self.inbox.next() {
            let steps = (self.drained.elapsed().as_millis() / 60) as u32;
            self.drained += Duration::from_millis(60) * steps;
            self.buffered = self.buffered.saturating_sub(steps.min(255) as u8);
            let answer = match f[2] {
                VERSION if self.protocol == 1 => frame(VERSION, b"\x01OpenGD77_HS v0.1.6 (Radio:GD-77, Mode:MMDVM)"),
                VERSION => frame(VERSION, &[&[2, 0x07, 0, 2][..], &[0; 16], b"MMDVM_HS_Hat"].concat()),
                STATUS if self.protocol == 1 => frame(STATUS, &[0x22, 2, (self.buffered > 0) as u8, 0, 10, 16 - self.buffered, 0, 0, 0, 1]),
                STATUS => frame(STATUS, &[2, (self.buffered > 0) as u8, 0, 16 - self.buffered, 10, 16 - self.buffered, 16 - self.buffered]),
                DATA2 | modes::YSF_DATA | modes::DSTAR_DATA => { assert!(self.buffered < 16, "overflow"); self.buffered += 1; vec![] }
                c if self.refuse == Some(c) => frame(NAK, &[c, 4]),
                c => frame(ACK, &[c]),
            };
            if f[2] != STATUS { lock(&self.seen).push(f); }
            self.out.extend(answer);
        }
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}
impl Read for Radio {
    fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
        for f in lock(&self.say).drain(..) { self.out.extend(f); }
        if self.out.is_empty() { std::thread::sleep(Duration::from_millis(3)); return Err(std::io::ErrorKind::TimedOut.into()); }
        let n = b.len().min(7).min(self.out.len()); // arbitrary pieces, as USB delivers them
        for x in &mut b[..n] { *x = self.out.pop_front().unwrap(); }
        Ok(n)
    }
}
fn radio(protocol: u8) -> Radio {
    Radio { protocol, out: VecDeque::new(), inbox: Parser::default(), seen: Default::default(), buffered: 0, drained: Instant::now(), say: Default::default(), refuse: None }
}
#[test]
fn refused_frequency_is_explained() {
    let _one = lock(&LINKED);
    for p in [1, 2] {
        let mut r = radio(p);
        r.refuse = Some(FREQUENCY);
        let e = work(&mut r, &setup(), &Shared::new(&setup()), || panic!("not ready"), &|_| {}).unwrap_err();
        assert!(e.contains("频率"), "{e}");
    }
}
static LINKED: Mutex<()> = Mutex::new(()); // one link at a time, as in the program
/// Handheld, cable, program and DMR server together, both ways.
#[test]
fn handheld_and_server_hear_each_other() {
    let _one = lock(&LINKED);
    let server = UdpSocket::bind("127.0.0.1:0").unwrap();
    server.set_read_timeout(Some(Duration::from_secs(8))).unwrap();
    let config: protocol::Config = serde_json::from_value(json!({"name":"LOCAL","mode":"DMR","host":"127.0.0.1","port":server.local_addr().unwrap().port(),
        "callsign":"T3STE","dmrId":"1234567","essid":"02","target":"46001","module":"B","cc":1,"ipv6":false,"auth":"bm","iaxUser":"","profileUrl":"","alias":""})).unwrap();
    let input = Arc::new(Mutex::new(Input::default()));
    online(input.clone(), "DMR", "T3STE");
    let (seen, say) = (Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(vec![])));
    let shared = Arc::new(Shared::new(&setup()));
    let modem = { let (seen, say, shared) = (seen.clone(), say.clone(), shared.clone()); std::thread::spawn(move || {
        let mut r = radio(1);
        (r.seen, r.say) = (seen, say);
        work(&mut r, &setup(), &shared, || {}, &|_| {})
    }) };
    let stop = Arc::new(AtomicBool::new(false));
    let events = Arc::new(Mutex::new(vec![]));
    let link = { let (stop, input, events) = (stop.clone(), input.clone(), events.clone()); std::thread::spawn(move ||
        protocol::run_audio(&config, "key", &stop, Some(&input), |e, v| lock(&events).push((e.to_owned(), v)))) };
    let peer = 123456702u32.to_be_bytes();
    let mut b = [0; 1024];
    let (_, client) = server.recv_from(&mut b).unwrap();
    server.connect(client).unwrap();
    server.send(b"RPTACKabcd").unwrap();
    for _ in 0..2 { server.recv(&mut b).unwrap(); server.send(&[&b"RPTACK"[..], &peer].concat()).unwrap(); }
    let until = |what: &str, f: &dyn Fn() -> bool| { let t = Instant::now(); while !f() { assert!(t.elapsed() < Duration::from_secs(8), "{what}"); std::thread::sleep(Duration::from_millis(5)); } };
    until("attached", &|| lock(&input).relay.is_some());

    // The handheld calls TG 91. Each burst goes up the cable and out to the server.
    let lc = [0, 0, 0, 0, 0, 91, 0x12, 0xd6, 0x87];
    let voice = relay::sample(&lc, 1, 12);
    for (kind, data) in &voice {
        lock(&say).push(frame(DATA2, &[&[*kind][..], data, &[0, 80]].concat()));
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut packets = vec![];
    while packets.last().is_none_or(|p: &Vec<u8>| p[15] & 63 != 0x22) {
        let n = server.recv(&mut b).unwrap();
        if b.starts_with(b"DMRD") { packets.push(b[..n].to_vec()); }
    }
    assert_eq!(packets.len(), 14);
    assert!(packets.iter().all(|p| p[5..11] == [0x12, 0xd6, 0x87, 0, 0, 91]));
    until("page informed", &|| lock(&events).iter().any(|e| e.0 == "tx-end"));
    assert!(lock(&events).iter().any(|e| e.0 == "tx" && e.1["rf"] == true && e.1["destinationId"] == 91));

    // The server answers with another station.
    lock(&seen).clear();
    for (i, p) in packets.iter().enumerate() {
        let mut p = p.clone();
        p[5..8].copy_from_slice(&[0x46, 0x64, 0x05]);
        p[16..20].copy_from_slice(&[9, 9, 9, 9]);
        server.send(&p).unwrap();
        if i > 0 { std::thread::sleep(Duration::from_millis(60)); }
    }
    let count = |seen: &Mutex<Vec<Vec<u8>>>| lock(seen).iter().filter(|f| f[2] == DATA2).count();
    until("23 bursts", &|| count(&seen) >= 23);
    std::thread::sleep(Duration::from_millis(100));
    let air: Vec<Frame> = lock(&seen).iter().filter(|f| f[2] == DATA2).map(|f| { assert_eq!((f.len(), f[3]), (37, 0)); f[4..].try_into().unwrap() }).collect();
    assert_eq!(air.len(), 8 + 12 + 3);
    assert_eq!(relay::full_lc(&air[0], false).unwrap(), [0, 0, 0, 0, 0, 91, 0x46, 0x64, 0x05]);
    assert_eq!(relay::full_lc(&air[22], true), relay::full_lc(&air[0], false));

    shared.stop.store(true, Ordering::Release);
    modem.join().unwrap().unwrap();
    assert!(lock(&input).relay.is_none());
    assert_eq!(lock(&seen).last().unwrap(), &frame(MODE, &[0]));
    stop.store(true, Ordering::Release);
    link.join().unwrap().unwrap();
    offline(&input);
}

#[test]
fn page_settings_are_understood() {
    let s: Setup = serde_json::from_value(json!({"port":"COM3","baud":115200,"frequency":438800000,"rxOffset":0,"txOffset":0,"power":100,"rxLevel":50,"txLevel":50,
        "txDelay":100,"txInvert":true,"cc":1,"limit":180,"slot":2,"transmit":true,"locate":"system","position":null})).unwrap();
    assert!(s.check().is_ok() && s.live.locate == Locate::System && s.live.position.is_none());
}
/// The board follows the protocol of the server. A DMR handheld says that it cannot.
#[test]
fn modem_follows_the_connected_protocol() {
    let _one = lock(&LINKED);
    let run = |protocol: u8, modes: &[&str]| {
        let (seen, events) = (Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(vec![])));
        let shared = Arc::new(Shared::new(&setup()));
        let input = Arc::new(Mutex::new(Input::default()));
        online(input.clone(), modes[0], "T3STE");
        let t = { let (seen, events, shared) = (seen.clone(), events.clone(), shared.clone()); std::thread::spawn(move || {
            let mut r = radio(protocol);
            r.seen = seen;
            work(&mut r, &setup(), &shared, || {}, &|v| lock(&events).push(v))
        }) };
        let wait = |input: &Arc<Mutex<Input>>, attached: bool| { for _ in 0..600 { if lock(input).relay.is_some() == attached { return true; } std::thread::sleep(Duration::from_millis(5)); } false };
        let mut all = vec![wait(&input, true)];
        for m in &modes[1..] {
            let next = Arc::new(Mutex::new(Input::default()));
            online(next.clone(), m, "T3STE");
            all.push(if protocol == 1 { std::thread::sleep(Duration::from_millis(150)); lock(&next).relay.is_some() } else { wait(&next, true) });
        }
        if protocol == 2 {
            // Speech from a C4FM server reaches the radio in its own frame type.
            let mut p = [&b"YSFD"[..], &[b' '; 30], &[2], &[7; 120]].concat();
            let link = lock(&LINK).clone().unwrap();
            for n in 1..8u8 { p[34] = n << 1; lock(&link.input).relay.as_mut().unwrap().network(&p); }
            for _ in 0..400 { if lock(&seen).iter().filter(|f| f[2] == modes::YSF_DATA && f.len() == 124).count() == 7 { break; } std::thread::sleep(Duration::from_millis(5)); }
        }
        shared.stop.store(true, Ordering::Release);
        t.join().unwrap().unwrap();
        *lock(&LINK) = None;
        let seen = std::mem::take(&mut *lock(&seen));
        let events = std::mem::take(&mut *lock(&events));
        (all, seen, events)
    };
    let (all, seen, _) = run(2, &["XRF", "DMR", "YSF"]);
    assert_eq!(all, [true; 3]);
    let set: Vec<u8> = seen.iter().filter(|f| f[2] == MODE).map(|f| f[3]).collect();
    assert_eq!(set, [1, 0, 2, 0, 3, 0]);
    assert_eq!(seen.iter().filter(|f| f[2] == CONFIG).map(|f| f[4]).collect::<Vec<_>>(), [1, 2, 4]);
    assert_eq!(seen.iter().filter(|f| f[2] == modes::YSF_DATA).count(), 7);
    let (all, seen, events) = run(1, &["DMR", "YSF"]);
    assert_eq!(all, [true, false]);
    assert!(events.iter().any(|e| e["unsupported"] == "YSF") && seen.iter().filter(|f| f[2] == CONFIG).count() == 1);
}
