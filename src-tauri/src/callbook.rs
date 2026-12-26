//! Offline callsign books. Each user downloads the public RadioID export
//! straight from the publisher. Nothing is mirrored or redistributed.
//! DMR and P25 share one ID space, NXDN has its own. Protocols that carry the
//! callsign on air (YSF, FCS, M17, D-STAR) look up the name by callsign.
use super::RadioIdentity;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const MAGIC: &str = "#wavepilot-callbook-1";
const MAX_BYTES: usize = 96 * 1024 * 1024;
const OFFICIAL: [&str; 2] = [
    "https://radioid.net/static/",
    "https://database.radioid.net/static/",
];

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Kind {
    Dmr,
    Nxdn,
}
impl Kind {
    fn parse(name: &str) -> Result<Self, String> {
        match name {
            "dmr" => Ok(Self::Dmr),
            "nxdn" => Ok(Self::Nxdn),
            _ => Err("未知呼号库".into()),
        }
    }
    fn for_mode(mode: &str) -> Self {
        if mode == "NXDN" { Self::Nxdn } else { Self::Dmr }
    }
    fn file(self) -> &'static str {
        match self { Self::Dmr => "callbook-dmr.tsv", Self::Nxdn => "callbook-nxdn.tsv" }
    }
    fn remote(self) -> &'static str {
        match self { Self::Dmr => "user.csv", Self::Nxdn => "nxdn.csv" }
    }
    // An error page or a truncated export must never replace a working book.
    fn minimum(self) -> usize {
        match self { Self::Dmr => 10_000, Self::Nxdn => 500 }
    }
}

#[derive(Default, Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    count: usize,
    updated_at: u64,
    source: String,
    #[serde(skip)]
    etag: String,
    #[serde(skip)]
    modified: String,
}

// Rows are kept in one string, sorted by ID. The indexes only hold offsets.
struct Book {
    info: Info,
    text: String,
    ids: Vec<(u32, u32)>,
    calls: Vec<u32>,
}

fn cells(line: &str, separator: char) -> Vec<String> {
    let mut out = vec![String::new()];
    let mut quoted = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' if quoted && chars.peek() == Some(&'"') => {
                chars.next();
                out.last_mut().unwrap().push('"');
            }
            '"' => quoted = !quoted,
            c if c == separator && !quoted => out.push(String::new()),
            c => out.last_mut().unwrap().push(c),
        }
    }
    out
}
fn clean(value: &str) -> String {
    let text = value
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if matches!(text.to_ascii_lowercase().as_str(), "null" | "none" | "n/a") {
        return String::new();
    }
    text.chars().take(80).collect()
}

/// Accepts the RadioID CSV exports and the simple `ID CALL NAME` lists used by
/// hotspots. Returns one `id\tcall\tname\tcity\tstate\tcountry` line per ID.
fn normalize(raw: &str) -> Vec<(u32, String)> {
    let raw = raw.trim_start_matches('\u{feff}');
    let head = raw.lines().find(|l| !l.trim().is_empty()).unwrap_or("");
    let separator = if head.contains(',') { ',' } else if head.contains(';') { ';' } else { '\t' };
    let title: Vec<String> = cells(head, separator)
        .iter()
        .map(|t| t.trim().to_ascii_uppercase().replace(' ', "_"))
        .collect();
    let find = |names: &[&str]| title.iter().position(|t| names.contains(&t.as_str()));
    let named = find(&["RADIO_ID", "ID", "DMR_ID", "NXDN_ID"]);
    // RADIO_ID,CALLSIGN,FIRST_NAME,LAST_NAME,CITY,STATE,COUNTRY
    let column = |names: &[&str], fallback: usize| {
        if named.is_some() { find(names) } else { Some(fallback) }
    };
    let id = named.unwrap_or(0);
    let call = column(&["CALLSIGN", "CALL"], 1);
    let first = column(&["FIRST_NAME", "FNAME", "NAME"], 2);
    let last = column(&["LAST_NAME", "SURNAME"], 3);
    let city = column(&["CITY"], 4);
    let state = column(&["STATE", "PROVINCE"], 5);
    let country = column(&["COUNTRY"], 6);
    let mut rows = HashMap::new();
    for line in raw.lines() {
        let line = line.trim_end();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let row = if separator == '\t' && !line.contains('\t') {
            line.splitn(3, ' ').map(str::to_owned).collect()
        } else {
            cells(line, separator)
        };
        let get = |i: Option<usize>| i.and_then(|i| row.get(i)).map(|v| clean(v)).unwrap_or_default();
        let Ok(number) = get(Some(id)).parse::<u32>() else { continue };
        let sign = get(call).to_ascii_uppercase();
        if number == 0
            || !(3..=10).contains(&sign.len())
            || !sign.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'/' | b'-'))
        {
            continue;
        }
        let name = [get(first), get(last)].iter().filter(|v| !v.is_empty()).cloned().collect::<Vec<_>>().join(" ");
        rows.insert(number, format!("{number}\t{sign}\t{name}\t{}\t{}\t{}\n", get(city), get(state), get(country)));
    }
    let mut rows: Vec<_> = rows.into_iter().collect();
    rows.sort_unstable_by_key(|row| row.0);
    rows
}

impl Book {
    fn header(info: &Info) -> String {
        format!("{MAGIC}\t{}\t{}\t{}\t{}\t{}\n", info.count, info.updated_at,
            clean(&info.source), clean(&info.etag), clean(&info.modified))
    }
    fn parse_header(line: &str) -> Option<Info> {
        let part: Vec<&str> = line.trim_end().split('\t').collect();
        if part.first() != Some(&MAGIC) || part.len() < 4 {
            return None;
        }
        let at = |i: usize| part.get(i).copied().unwrap_or("").to_owned();
        Some(Info { count: part[1].parse().ok()?, updated_at: part[2].parse().ok()?,
            source: at(3), etag: at(4), modified: at(5) })
    }
    fn from_text(text: String) -> Option<Self> {
        let first = text.find('\n')? + 1;
        let info = Self::parse_header(&text[..first])?;
        let mut ids = Vec::with_capacity(info.count);
        let mut start = first;
        for line in text[first..].split_inclusive('\n') {
            // A complete row always ends with a line feed.
            let id = line.strip_suffix('\n')?.split('\t').next()?.parse().ok()?;
            if ids.last().is_some_and(|(prev, _)| *prev >= id) {
                return None;
            }
            ids.push((id, start as u32));
            start += line.len();
        }
        if ids.len() != info.count {
            return None;
        }
        let mut book = Self { info, text, calls: ids.iter().map(|v| v.1).collect(), ids };
        let mut calls = std::mem::take(&mut book.calls);
        // Stable: several IDs of one operator stay in numeric order.
        calls.sort_by(|a, b| book.call(*a).cmp(book.call(*b)));
        book.calls = calls;
        Some(book)
    }
    fn row(&self, offset: u32) -> std::str::Split<'_, char> {
        self.text[offset as usize..].split('\n').next().unwrap_or("").split('\t')
    }
    fn call(&self, offset: u32) -> &str {
        self.row(offset).nth(1).unwrap_or("")
    }
    fn by_id(&self, id: u32) -> Option<RadioIdentity> {
        let i = self.ids.binary_search_by_key(&id, |v| v.0).ok()?;
        self.identity(self.ids[i].1)
    }
    fn by_call(&self, call: &str) -> Option<RadioIdentity> {
        let i = self.calls.partition_point(|&v| self.call(v) < call);
        let offset = *self.calls.get(i)?;
        if self.call(offset) != call { return None; }
        self.identity(offset)
    }
    fn identity(&self, offset: u32) -> Option<RadioIdentity> {
        let v: Vec<&str> = self.row(offset).collect();
        let [id, call, name, city, state, country] = v[..] else { return None };
        let qth = [city, state, country].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
        Some(RadioIdentity {
            callsign: call.into(), dmr_id: id.into(), name: name.into(), city: city.into(),
            state: state.into(), country: country.into(), qth,
            source: "本机呼号库".into(), source_url: self.info.source.clone(),
        })
    }
}

// Portable suffixes and D-STAR module letters are not part of the registration.
fn base_call(value: &str) -> Option<String> {
    let upper = value.trim().to_ascii_uppercase();
    upper
        .split([' ', '/', '-', '.'])
        .filter(|p| (3..=8).contains(&p.len())
            && p.bytes().all(|c| c.is_ascii_alphanumeric())
            && p.bytes().any(|c| c.is_ascii_digit())
            && p.bytes().any(|c| c.is_ascii_alphabetic()))
        // VE3/W1ABC: the prefix of the visited country is the shorter part.
        .max_by_key(|p| p.len())
        .map(str::to_owned)
}

static BOOKS: Mutex<Option<HashMap<Kind, Arc<Book>>>> = Mutex::new(None);
static UPDATING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn load(dir: &Path, kind: Kind) -> Option<Arc<Book>> {
    let mut books = BOOKS.lock().ok()?;
    let books = books.get_or_insert_with(HashMap::new);
    if let Some(book) = books.get(&kind) {
        return Some(book.clone());
    }
    let book = Arc::new(Book::from_text(fs::read_to_string(dir.join(kind.file())).ok()?)?);
    books.insert(kind, book.clone());
    Some(book)
}
fn read_info(dir: &Path, kind: Kind) -> Info {
    use std::io::{BufRead, BufReader, Read};
    let mut line = String::new();
    fs::File::open(dir.join(kind.file())).ok()
        .and_then(|f| BufReader::new(f.take(4096)).read_line(&mut line).ok())
        .and_then(|_| Book::parse_header(&line))
        .unwrap_or_default()
}
fn save(dir: &Path, kind: Kind, text: &str) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let part = dir.join(format!("{}.part", kind.file()));
    let mut file = fs::File::create(&part)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    drop(file);
    fs::rename(&part, dir.join(kind.file()))
}
fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

fn install(dir: &Path, kind: Kind, raw: &str, mut info: Info, custom: bool) -> Result<Info, String> {
    let rows = normalize(raw);
    let old = read_info(dir, kind);
    if rows.len() < if custom { 1 } else { kind.minimum() } {
        return Err("来源返回的内容不是有效的呼号库，已保留原有数据".into());
    }
    if old.source == info.source && rows.len() < old.count / 2 {
        return Err("下载的呼号库明显不完整，已保留原有数据".into());
    }
    info.count = rows.len();
    let mut text = Book::header(&info);
    for (_, row) in rows { text.push_str(&row); }
    let book = Book::from_text(text).ok_or("呼号库校验失败，已保留原有数据")?;
    save(dir, kind, &book.text).map_err(|e| format!("呼号库写入失败：{e}"))?;
    let info = book.info.clone();
    let mut books = BOOKS.lock().map_err(|_| "呼号库繁忙")?;
    books.get_or_insert_with(HashMap::new).insert(kind, Arc::new(book));
    Ok(info)
}

fn source_urls(kind: Kind, custom: Option<&str>) -> Result<Vec<String>, String> {
    let Some(base) = custom.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(OFFICIAL.iter().map(|base| format!("{base}{}", kind.remote())).collect());
    };
    let url = reqwest::Url::parse(&format!("{}/{}", base.trim_end_matches('/'), kind.remote()))
        .map_err(|_| "呼号库地址无效")?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none()
        || !url.username().is_empty() || url.password().is_some() {
        return Err("呼号库地址必须为 HTTP 或 HTTPS，且不能包含账号密码".into());
    }
    Ok(vec![url.to_string()])
}

enum Reply {
    Unchanged,
    Body { text: String, etag: String, modified: String },
}
async fn fetch(url: &str, old: &Info) -> Result<Reply, String> {
    use reqwest::header::{ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED, USER_AGENT};
    let client = reqwest::Client::builder()
        .https_only(url.starts_with("https://"))
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(600))
        .build().map_err(|e| e.to_string())?;
    let mut request = client.get(url).header(USER_AGENT, "WavePilot/26.12 (contact: https://daishenghui.club)");
    // Ask for the file again only if the publisher has changed it.
    if old.count > 0 && old.source == url {
        if !old.etag.is_empty() { request = request.header(IF_NONE_MATCH, &old.etag); }
        if !old.modified.is_empty() { request = request.header(IF_MODIFIED_SINCE, &old.modified); }
    }
    let mut response = request.send().await.map_err(|e| e.to_string())?;
    if response.status() == reqwest::StatusCode::NOT_MODIFIED { return Ok(Reply::Unchanged); }
    if !response.status().is_success() { return Err(format!("HTTP {}", response.status())); }
    let header = |name| response.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_owned();
    let (etag, modified) = (header(ETAG), header(LAST_MODIFIED));
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if data.len() + chunk.len() > MAX_BYTES { return Err("文件超过大小限制".into()); }
        data.extend_from_slice(&chunk);
    }
    Ok(Reply::Body { text: String::from_utf8_lossy(&data).into_owned(), etag, modified })
}
async fn update(dir: PathBuf, kind: Kind, custom: Option<String>) -> Result<Info, String> {
    let _one_at_a_time = UPDATING.lock().await;
    let urls = source_urls(kind, custom.as_deref())?;
    let old = read_info(&dir, kind);
    let mut last = String::new();
    for url in urls {
        let result = match fetch(&url, &old).await {
            Ok(Reply::Unchanged) => {
                let dir = dir.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    let book = load(&dir, kind).ok_or("呼号库读取失败，请重新更新")?;
                    let info = Info { updated_at: now_ms(), ..book.info.clone() };
                    let rows = book.text.split_once('\n').map(|v| v.1).unwrap_or("");
                    let text = Book::header(&info) + rows;
                    save(&dir, kind, &text).map_err(|e| format!("呼号库写入失败：{e}"))?;
                    let fresh = Book::from_text(text).ok_or("呼号库校验失败")?;
                    BOOKS.lock().map_err(|_| "呼号库繁忙")?
                        .get_or_insert_with(HashMap::new).insert(kind, Arc::new(fresh));
                    Ok::<_, String>(info)
                }).await.map_err(|_| "呼号库任务异常".to_owned())?
            }
            Ok(Reply::Body { text, etag, modified }) => {
                let info = Info { count: 0, updated_at: now_ms(), source: url, etag, modified };
                let (dir, own) = (dir.clone(), custom.as_deref().is_some_and(|v| !v.trim().is_empty()));
                tauri::async_runtime::spawn_blocking(move || install(&dir, kind, &text, info, own))
                    .await.map_err(|_| "呼号库任务异常".to_owned())?
            }
            Err(e) => Err(format!("呼号库下载失败：{e}")),
        };
        match result {
            Ok(info) => return Ok(info),
            Err(e) => last = e,
        }
    }
    Err(last)
}

fn folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    Ok(app.path().app_local_data_dir().map_err(|_| "应用数据目录不可用")?.join("Callbook"))
}
#[tauri::command]
pub fn callbook_status(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let dir = folder(&app)?;
    Ok(serde_json::json!({"dmr":read_info(&dir, Kind::Dmr),"nxdn":read_info(&dir, Kind::Nxdn)}))
}
#[tauri::command]
pub async fn callbook_update(app: tauri::AppHandle, kind: String, custom_url: Option<String>) -> Result<Info, String> {
    update(folder(&app)?, Kind::parse(&kind)?, custom_url).await
}
#[tauri::command]
pub async fn callbook_lookup(app: tauri::AppHandle, mode: String, query: String) -> Result<Option<RadioIdentity>, String> {
    let dir = folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let query = query.trim();
        if !query.is_empty() && query.bytes().all(|c| c.is_ascii_digit()) {
            return query.parse().ok().and_then(|id| load(&dir, Kind::for_mode(&mode))?.by_id(id));
        }
        let call = base_call(query)?;
        load(&dir, Kind::Dmr).and_then(|b| b.by_call(&call))
            .or_else(|| load(&dir, Kind::Nxdn)?.by_call(&call))
    }).await.map_err(|_| "呼号库读取异常".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    const CSV: &str = "RADIO_ID,CALLSIGN,FIRST_NAME,LAST_NAME,CITY,STATE,COUNTRY\n\
        4615910,BG5WLW,Stephen,,Zhangzhou,Fujian,China\n\
        1234567,w1abc,\"Jane \"\"J\"\"\",Doe,\"Boston, North\",MA,United States\n\
        1234568,W1ABC,Jane,Doe,Boston,MA,United States\n\
        bad,row,x\n0,W1AAA,,,,,\n7654321,??,,,,,\n";
    fn book(raw: &str) -> Book {
        let rows = normalize(raw);
        let info = Info { count: rows.len(), updated_at: 5, source: "https://example.org/user.csv".into(), ..Default::default() };
        Book::from_text(Book::header(&info) + &rows.into_iter().map(|r| r.1).collect::<String>()).unwrap()
    }
    #[test]
    fn csv_lookup_by_id_and_callsign() {
        let b = book(CSV);
        assert_eq!(b.info.count, 3);
        let me = b.by_id(4615910).unwrap();
        assert_eq!((me.callsign.as_str(), me.name.as_str(), me.qth.as_str()), ("BG5WLW", "Stephen", "Zhangzhou · Fujian · China"));
        let jane = b.by_call("W1ABC").unwrap();
        assert_eq!((jane.dmr_id.as_str(), jane.name.as_str(), jane.city.as_str()), ("1234567", "Jane \"J\" Doe", "Boston, North"));
        assert!(b.by_id(4615911).is_none() && b.by_call("BG5WL").is_none() && b.by_call("ZZ9ZZZ").is_none());
    }
    #[test]
    fn hotspot_list_and_headerless_csv() {
        let b = book("4615910\tBG5WLW\tStephen\n1234567 W1ABC Jane Doe\n");
        assert_eq!(b.by_id(4615910).unwrap().name, "Stephen");
        assert_eq!(b.by_id(1234567).unwrap().name, "Jane Doe");
        assert_eq!(book("100,W1ABC,Jane,Doe,Boston,MA,USA\n").by_id(100).unwrap().qth, "Boston · MA · USA");
    }
    #[test]
    fn suffixes_are_not_part_of_the_registration() {
        for (raw, call) in [("BG5WLW  A", "BG5WLW"), ("BG5WLW/P", "BG5WLW"), ("VE3/W1ABC", "W1ABC"), ("bg5wlw-RPT", "BG5WLW")] {
            assert_eq!(base_call(raw).as_deref(), Some(call));
        }
        assert!(base_call("ALL").is_none() && base_call("12345").is_none());
    }
    #[test]
    fn bad_downloads_keep_the_previous_book() {
        let dir = std::env::temp_dir().join(format!("wp-callbook-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let info = || Info { updated_at: 9, source: "s".into(), ..Default::default() };
        let many: String = (1..=600).map(|n| format!("{n},W{}ABC,Op,{n},,,\n", n % 10)).collect();
        assert_eq!(install(&dir, Kind::Nxdn, &many, info(), false).unwrap().count, 600);
        for bad in ["<!doctype html><title>Checking your browser</title>", CSV, ""] {
            assert!(install(&dir, Kind::Nxdn, bad, info(), false).is_err());
        }
        // Even a custom source may not silently lose most of its rows.
        assert!(install(&dir, Kind::Nxdn, CSV, info(), true).is_err());
        assert_eq!(read_info(&dir, Kind::Nxdn).count, 600);
        let text = fs::read_to_string(dir.join(Kind::Nxdn.file())).unwrap();
        assert!(Book::from_text(text[..text.len() - 9].into()).is_none(), "truncated file is rejected");
        fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn conditional_download_over_http() {
        use std::io::Read;
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", server.local_addr().unwrap());
        let worker = std::thread::spawn(move || {
            let mut seen = vec![];
            for _ in 0..3 {
                let (mut s, _) = server.accept().unwrap();
                let mut buf = [0; 4096];
                let n = s.read(&mut buf).unwrap();
                let request = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
                let reply = if seen.len() == 2 {
                    "HTTP/1.1 503 Busy\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_owned()
                } else if request.contains("if-none-match: \"v1\"") {
                    "HTTP/1.1 304 Not Modified\r\nConnection: close\r\n\r\n".to_owned()
                } else {
                    format!("HTTP/1.1 200 OK\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{CSV}", CSV.len())
                };
                s.write_all(reply.as_bytes()).unwrap();
                seen.push(request.lines().next().unwrap().to_owned());
            }
            seen
        });
        let dir = std::env::temp_dir().join(format!("wp-callbook-http-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let run = || tauri::async_runtime::block_on(update(dir.clone(), Kind::Dmr, Some(base.clone())));
        let first = run().unwrap();
        assert_eq!(first.count, 3);
        let second = run().unwrap();
        assert!(second.count == 3 && second.updated_at >= first.updated_at);
        assert!(run().unwrap_err().contains("503"));
        assert_eq!(load(&dir, Kind::Dmr).unwrap().by_id(4615910).unwrap().callsign, "BG5WLW");
        assert_eq!(read_info(&dir, Kind::Dmr).count, 3);
        assert!(worker.join().unwrap().iter().all(|l| l == "get /user.csv http/1.1"));
        fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn custom_sources_are_checked() {
        assert!(source_urls(Kind::Dmr, Some("ftp://x")).is_err());
        assert!(source_urls(Kind::Dmr, Some("https://a:b@example.org")).is_err());
        assert_eq!(source_urls(Kind::Nxdn, Some("https://example.org/ids/")).unwrap(), ["https://example.org/ids/nxdn.csv"]);
        assert_eq!(source_urls(Kind::Dmr, Some(" ")).unwrap().len(), 2);
    }
}
