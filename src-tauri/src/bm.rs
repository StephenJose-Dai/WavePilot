//! Access path of the station that is talking, from BrandMeister's public
//! "last heard" stream. DMR itself carries no radio model, repeater name or IP
//! address. The stream is network wide and has no server-side filter, so the
//! connection only exists while the interface keeps asking about a caller.
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    net::{TcpStream, ToSocketAddrs},
    sync::Mutex,
    time::{Duration, Instant},
};
use tungstenite::{client::IntoClientRequest, stream::MaybeTlsStream, Message};

const FEED: &str = "wss://api.brandmeister.network/lh/socket.io/?EIO=4&transport=websocket";
// Outlives the pauses of a conversation: the network announces a call when it
// starts, so a connection opened for each call would miss that report.
const IDLE: Duration = Duration::from_secs(180);
const KEEP: Duration = Duration::from_secs(120);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Access {
    context_id: u64,
    link_name: String,
    link_call: String,
}
/// `failed` tells "no answer from the network" from "network not reached".
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Answer { state: &'static str, access: Option<Access> }
#[derive(Default)]
struct State {
    running: bool,
    open: bool,
    asked: Option<Instant>,
    retry: Option<Instant>,
    targets: HashSet<u64>,
    heard: HashMap<(u64, u64), (Instant, Access)>,
}
static STATE: Mutex<Option<State>> = Mutex::new(None);

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or("").chars().filter(|c| !c.is_control()).take(60).collect::<String>().trim().to_owned()
}
/// `42["mqtt",{"topic":"LH","payload":"{…}"}]`
fn session(packet: &str) -> Option<(u64, u64, Access)> {
    let event: Value = serde_json::from_str(packet.strip_prefix("42")?).ok()?;
    if event[0] != "mqtt" { return None; }
    let payload = &event[1]["payload"];
    let v = match payload.as_str() {
        Some(raw) => serde_json::from_str(raw).ok()?,
        None => payload.clone(),
    };
    let context_id = v["ContextID"].as_u64().filter(|id| *id > 0)?;
    Some((v["SourceID"].as_u64()?, v["DestinationID"].as_u64()?,
        Access { context_id, link_name: text(&v, "LinkName"), link_call: text(&v, "LinkCall") }))
}
fn store(packet: &str) {
    let Some((source, target, access)) = session(packet) else { return };
    let mut state = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let Some(state) = state.as_mut().filter(|s| s.targets.contains(&target)) else { return };
    let now = Instant::now();
    state.heard.retain(|_, (at, _)| now.duration_since(*at) < KEEP);
    state.heard.insert((source, target), (now, access));
}
fn idle() -> bool {
    STATE.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        .and_then(|s| s.asked).is_none_or(|at| at.elapsed() > IDLE)
}
fn opened() {
    if let Some(s) = STATE.lock().unwrap_or_else(|e| e.into_inner()).as_mut() { s.open = true; }
}
fn listen(url: &str) -> Result<(), String> {
    let request = url.into_client_request().map_err(|e| e.to_string())?;
    let host = request.uri().host().ok_or("host")?.to_owned();
    let port = request.uri().port_u16().unwrap_or(if url.starts_with("wss") { 443 } else { 80 });
    let mut tcp = Err("无法解析地址".to_owned());
    for addr in (host.as_str(), port).to_socket_addrs().map_err(|e| e.to_string())? {
        tcp = TcpStream::connect_timeout(&addr, Duration::from_secs(6)).map_err(|e| e.to_string());
        if tcp.is_ok() { break; }
    }
    let tcp = tcp?;
    tcp.set_read_timeout(Some(Duration::from_secs(10))).map_err(|e| e.to_string())?;
    tcp.set_write_timeout(Some(Duration::from_secs(10))).map_err(|e| e.to_string())?;
    let (mut ws, _) = tungstenite::client_tls(request, tcp).map_err(|e| e.to_string())?;
    let stream = match ws.get_ref() {
        MaybeTlsStream::Plain(s) => s,
        MaybeTlsStream::Rustls(s) => s.get_ref(),
        _ => return Err("stream".into()),
    };
    // Short reads let the thread notice that nobody is asking any more.
    stream.set_read_timeout(Some(Duration::from_secs(1))).map_err(|e| e.to_string())?;
    let mut alive = Instant::now();
    while !idle() {
        match ws.read() {
            Ok(Message::Text(packet)) => {
                alive = Instant::now();
                match packet.as_str() {
                    p if p.starts_with('0') => ws.send(Message::text("40")),
                    p if p.starts_with("40") => { opened(); Ok(()) }
                    "2" => ws.send(Message::text("3")),
                    p => { store(p); Ok(()) }
                }.map_err(|e| e.to_string())?;
            }
            Ok(Message::Close(_)) => return Err("连接已关闭".into()),
            Ok(_) => {}
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {
                if alive.elapsed() > Duration::from_secs(60) { return Err("没有数据".into()); }
            }
            Err(e) => return Err(e.to_string()),
        }
    }
    let _ = ws.close(None);
    let _ = ws.flush();
    Ok(())
}
fn ask(url: &'static str, source: u64, target: u64) -> Answer {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    let state = guard.get_or_insert_with(State::default);
    let now = Instant::now();
    state.asked = Some(now);
    if state.targets.len() > 32 { state.targets.clear(); }
    state.targets.insert(target);
    if !state.running && state.retry.is_none_or(|at| now >= at) {
        state.running = true;
        std::thread::spawn(move || {
            let result = std::panic::catch_unwind(|| listen(url));
            let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
            let state = guard.get_or_insert_with(State::default);
            state.running = false;
            state.open = false;
            state.retry = (!matches!(result, Ok(Ok(())))).then(|| Instant::now() + Duration::from_secs(30));
        });
    }
    Answer {
        state: if state.open { "listening" } else if state.running { "connecting" } else { "failed" },
        access: state.heard.get(&(source, target)).filter(|(at, _)| now.duration_since(*at) < KEEP).map(|(_, a)| a.clone()),
    }
}

#[tauri::command]
pub fn bm_access(source_id: u64, destination_id: u64) -> Answer {
    ask(FEED, source_id, destination_id)
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Device { callsign: String, hardware: String, firmware: String, city: String }
fn device(v: &Value) -> Device {
    Device { callsign: text(v, "callsign"), hardware: text(v, "hardware"), firmware: text(v, "firmware"), city: text(v, "city") }
}
/// Public record of one repeater or hotspot.
#[tauri::command]
pub async fn bm_device(id: u64) -> Result<Device, String> {
    let response = reqwest::Client::builder().timeout(Duration::from_secs(12)).build().map_err(|e| e.to_string())?
        .get(format!("https://api.brandmeister.network/v2/device/{id}"))
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, "WavePilot/26.12 (contact: https://daishenghui.club)")
        .send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() { return Err(format!("HTTP {}", response.status())); }
    Ok(device(&response.json().await.map_err(|e| e.to_string())?))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn wire(source: u64, target: u64, context: u64) -> String {
        let payload = serde_json::json!({"LinkName":"MMDVM Host","LinkCall":"BG5WLW","ContextID":context,
            "SourceID":source,"DestinationID":target,"Event":"Session-Start"}).to_string();
        format!("42{}", serde_json::json!(["mqtt", {"topic":"LH","payload":payload}]))
    }
    #[test]
    fn sessions_and_devices_parse() {
        let (s, d, a) = session(&wire(4615910, 46001, 461591002)).unwrap();
        assert_eq!((s, d, a.context_id, a.link_name.as_str(), a.link_call.as_str()), (4615910, 46001, 461591002, "MMDVM Host", "BG5WLW"));
        for bad in ["2", "42", "42[]", "42[\"mqtt\",{}]", "42[\"mqtt\",{\"payload\":\"x\"}]", &wire(1, 2, 0)] {
            assert!(session(bad).is_none());
        }
        let d = device(&serde_json::json!({"id":313051,"callsign":"KD9CFO","hardware":"MMDVM","firmware":"20251120_WPSD","city":"Rochelle, IL","lat":41.8}));
        assert_eq!((d.callsign.as_str(), d.firmware.as_str()), ("KD9CFO", "20251120_WPSD"));
        assert_eq!(device(&Value::Null).hardware, "");
    }
    #[test]
    fn feed_handshake_ping_and_lookup() {
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url: &'static str = Box::leak(format!("ws://{}/lh/socket.io/?EIO=4&transport=websocket", server.local_addr().unwrap()).into_boxed_str());
        let worker = std::thread::spawn(move || {
            let mut ws = tungstenite::accept(server.accept().unwrap().0).unwrap();
            ws.send(Message::text(r#"0{"sid":"a","pingInterval":25000,"pingTimeout":20000}"#)).unwrap();
            assert_eq!(ws.read().unwrap().to_text().unwrap(), "40");
            ws.send(Message::text(r#"40{"sid":"b"}"#)).unwrap();
            ws.send(Message::text("2")).unwrap();
            assert_eq!(ws.read().unwrap().to_text().unwrap(), "3");
            ws.send(Message::text(wire(7, 91, 999999))).unwrap(); // another talkgroup
            ws.send(Message::text(wire(4615910, 46001, 460501))).unwrap();
            ws
        });
        assert_eq!(ask(url, 4615910, 46001), Answer { state: "connecting", access: None });
        let ws = worker.join().unwrap();
        let found = (0..100).find_map(|_| { std::thread::sleep(Duration::from_millis(20)); ask(url, 4615910, 46001).access }).unwrap();
        assert_eq!(found.context_id, 460501);
        assert_eq!(ask(url, 7, 91), Answer { state: "listening", access: None });
        drop(ws);
        // A lost connection is reported, not shown as an endless search.
        assert!((0..100).any(|_| { std::thread::sleep(Duration::from_millis(20)); ask(url, 7, 91).state == "failed" }));
    }
    #[test]
    fn tls_configuration_is_available() {
        // Reaches the TLS handshake and must fail there, not panic in its setup.
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        let worker = std::thread::spawn(move || drop(server.accept().unwrap()));
        let request = format!("wss://localhost:{}/", addr.port()).into_client_request().unwrap();
        assert!(tungstenite::client_tls(request, TcpStream::connect(addr).unwrap()).is_err());
        worker.join().unwrap();
    }
}
