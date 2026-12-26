//! Offline callsign books. Each user downloads the public RadioID export
//! or a public mirror of it straight from its publisher. Nothing is redistributed.
//! DMR and P25 share one ID space, NXDN has its own. Protocols that carry the
//! callsign on air (YSF, FCS, M17, D-STAR) look up the name by callsign.
use super::RadioIdentity;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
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

/// A place to download from. `names_only` lists carry no town.
#[derive(Clone, Debug, PartialEq)]
struct Source { name: &'static str, url: String, names_only: bool }

fn builtin(name: &str, kind: Kind) -> Vec<Source> {
    let make = |name, base: &str| Source { name, url: format!("{base}{}", kind.remote()), names_only: false };
    match name {
        "radioid" => OFFICIAL.iter().map(|base| make("RadioID.net", base)).collect(),
        "cdn" => vec![
            make("jsDelivr 镜像", "https://cdn.jsdelivr.net/gh/DMR-Database/dmr-database-appdata@main/"),
            make("jsDelivr 镜像 2", "https://fastly.jsdelivr.net/gh/DMR-Database/dmr-database-appdata@main/"),
        ],
        "github" => vec![make("GitHub 镜像", "https://raw.githubusercontent.com/DMR-Database/dmr-database-appdata/main/")],
        "pistar" => vec![Source { name: "Pi-Star", names_only: true, url: match kind {
            Kind::Dmr => "http://www.pistar.uk/downloads/DMRIds.dat",
            Kind::Nxdn => "http://www.pistar.uk/downloads/NXDN.csv",
        }.into() }],
        _ => vec![],
    }
}
fn sources(kind: Kind, choice: &str, custom: Option<&str>) -> Result<Vec<Source>, String> {
    if choice == "auto" {
        return Ok(["radioid", "cdn", "github", "pistar"].iter().flat_map(|name| builtin(name, kind)).collect());
    }
    if choice != "custom" {
        let list = builtin(choice, kind);
        return if list.is_empty() { Err("未知呼号库来源".into()) } else { Ok(list) };
    }
    let base = custom.map(str::trim).filter(|v| !v.is_empty()).ok_or("请填写自定义呼号库地址")?;
    let url = reqwest::Url::parse(&format!("{}/{}", base.trim_end_matches('/'), kind.remote()))
        .map_err(|_| "呼号库地址无效")?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none()
        || !url.username().is_empty() || url.password().is_some() {
        return Err("呼号库地址必须为 HTTP 或 HTTPS，且不能包含账号密码".into());
    }
    Ok(vec![Source { name: "自定义来源", url: url.to_string(), names_only: false }])
}

#[derive(Default, Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changes { added: usize, changed: usize, removed: usize }
/// Both texts are sorted by ID.
fn compare(old: &str, new: &str) -> Changes {
    let id = |row: &str| row.split('\t').next().and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
    let (mut a, mut b) = (old.lines().peekable(), new.lines().peekable());
    let mut out = Changes::default();
    loop {
        match (a.peek(), b.peek()) {
            (None, None) => return out,
            (Some(_), None) => { out.removed += 1; a.next(); }
            (None, Some(_)) => { out.added += 1; b.next(); }
            (Some(x), Some(y)) => match id(x).cmp(&id(y)) {
                std::cmp::Ordering::Less => { out.removed += 1; a.next(); }
                std::cmp::Ordering::Greater => { out.added += 1; b.next(); }
                std::cmp::Ordering::Equal => { out.changed += (x != y) as usize; a.next(); b.next(); }
            },
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    #[serde(flatten)]
    info: Info,
    #[serde(flatten)]
    changes: Changes,
    unchanged: bool,
    source_name: &'static str,
}
type Report<'a> = &'a (dyn Fn(serde_json::Value) + Send + Sync);
static CANCEL: AtomicBool = AtomicBool::new(false);
const CANCELLED: &str = "已取消";

enum Reply {
    Unchanged,
    Body { text: String, etag: String, modified: String },
}
/// Average over the last seconds, steady enough to read.
struct Speed(std::collections::VecDeque<(Instant, usize)>);
impl Speed {
    fn at(&mut self, now: Instant, bytes: usize) -> f64 {
        self.0.push_back((now, bytes));
        while self.0.len() > 2 && now - self.0[0].0 > Duration::from_secs(5) { self.0.pop_front(); }
        let (t, n) = self.0[0];
        let s = (now - t).as_secs_f64();
        if s < 0.2 { 0. } else { (bytes - n) as f64 / s }
    }
}
/// A source is given up when it would take minutes and another one is left.
fn too_slow(elapsed: Duration, speed: f64, done: usize, total: usize) -> bool {
    let left = if total > done { (total - done) as f64 } else { 4e6 };
    elapsed > Duration::from_secs(15) && left / speed.max(1.) > 150.
}
async fn fetch(source: &Source, old: &Info, token: Option<&str>, last: bool, report: Report<'_>) -> Result<Reply, String> {
    use reqwest::header::{ETAG, IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED, USER_AGENT};
    let url = source.url.as_str();
    let client = crate::proxy::client().await?
        .https_only(url.starts_with("https://"))
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(900))
        .build().map_err(|e| e.to_string())?;
    let mut request = client.get(url).header(USER_AGENT, "WavePilot/26.12 (contact: https://daishenghui.club)");
    if let Some(token) = token.filter(|_| OFFICIAL.iter().any(|base| url.starts_with(base))) {
        request = request.header("X-API-Token", token.trim());
    }
    // Ask for the file again only if the publisher has changed it.
    if old.count > 0 && old.source == url {
        if !old.etag.is_empty() { request = request.header(IF_NONE_MATCH, &old.etag); }
        if !old.modified.is_empty() { request = request.header(IF_MODIFIED_SINCE, &old.modified); }
    }
    let send = request.send();
    tokio::pin!(send);
    let begin = Instant::now();
    let mut response = loop {
        match tokio::time::timeout(Duration::from_millis(250), &mut send).await {
            Ok(r) => break r.map_err(|e| if e.is_timeout() || e.is_connect() { "无法连接".to_owned() } else { e.to_string() })?,
            Err(_) if CANCEL.load(Ordering::Acquire) => return Err(CANCELLED.into()),
            Err(_) if begin.elapsed() > Duration::from_secs(25) => return Err("服务器没有响应".into()),
            Err(_) => {}
        }
    };
    if response.status() == reqwest::StatusCode::NOT_MODIFIED { return Ok(Reply::Unchanged); }
    if !response.status().is_success() { return Err(format!("HTTP {}", response.status())); }
    let header = |name| response.headers().get(name).and_then(|v| v.to_str().ok()).unwrap_or("").to_owned();
    let (etag, modified) = (header(ETAG), header(LAST_MODIFIED));
    let total = response.content_length().unwrap_or(0) as usize;
    if total > MAX_BYTES { return Err("文件超过大小限制".into()); }
    let mut data = Vec::with_capacity(total);
    let (begin, mut heard, mut shown) = (Instant::now(), Instant::now(), None::<Instant>);
    let (mut rows, mut speed) = (0, Speed(Default::default()));
    speed.at(begin, 0);
    loop {
        let part = tokio::time::timeout(Duration::from_millis(250), response.chunk()).await;
        if CANCEL.load(Ordering::Acquire) { return Err(CANCELLED.into()); }
        let now = Instant::now();
        let ended = match part {
            Ok(Ok(Some(chunk))) => {
                if data.len() + chunk.len() > MAX_BYTES { return Err("文件超过大小限制".into()); }
                rows += chunk.iter().filter(|b| **b == b'\n').count();
                data.extend_from_slice(&chunk);
                heard = now;
                false
            }
            Ok(Ok(None)) => true,
            Ok(Err(_)) => return Err("下载中断".into()),
            Err(_) if now - heard > Duration::from_secs(20) => return Err("下载停滞".into()),
            Err(_) => false,
        };
        if ended || shown.is_none_or(|t| now - t >= Duration::from_millis(250)) {
            shown = Some(now);
            let rate = speed.at(now, data.len());
            // The number of records is known only at the end. Until then project it.
            let expected = if total > 0 && data.len() > 20_000 { (rows as f64 * total as f64 / data.len() as f64) as usize } else { 0 };
            report(serde_json::json!({"stage":"download","source":source.name,"bytes":data.len(),"totalBytes":total,
                "speed":rate as u64,"rows":rows,"totalRows":expected}));
            if !ended && !last && too_slow(now - begin, rate, data.len(), total) { return Err("速度过慢".into()); }
        }
        if ended { break; }
    }
    if total > 0 && data.len() < total { return Err("下载不完整".into()); }
    Ok(Reply::Body { text: String::from_utf8_lossy(&data).into_owned(), etag, modified })
}
async fn update(dir: PathBuf, kind: Kind, choice: &str, custom: Option<String>, token: Option<String>, report: Report<'_>) -> Result<Outcome, String> {
    let _one_at_a_time = UPDATING.lock().await;
    let mut list = sources(kind, choice, custom.as_deref())?;
    let old = read_info(&dir, kind);
    // Never trade towns for a list that has names only, unless asked to.
    if choice == "auto" && old.count > 0 { list.retain(|s| !s.names_only); }
    let mut failed: Vec<String> = vec![];
    for (i, source) in list.iter().enumerate() {
        if CANCEL.load(Ordering::Acquire) { return Err(CANCELLED.into()); }
        report(serde_json::json!({"stage":"connect","source":source.name,"failed":failed.last()}));
        let result = match fetch(source, &old, token.as_deref(), i + 1 == list.len(), report).await {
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
                    Ok::<_, String>((info, Changes::default(), true))
                }).await.map_err(|_| "呼号库任务异常".to_owned())?
            }
            Ok(Reply::Body { text, etag, modified }) => {
                report(serde_json::json!({"stage":"install","source":source.name}));
                let info = Info { count: 0, updated_at: now_ms(), source: source.url.clone(), etag, modified };
                let (dir, own) = (dir.clone(), choice == "custom");
                tauri::async_runtime::spawn_blocking(move || {
                    let before = load(&dir, kind);
                    let info = install(&dir, kind, &text, info, own)?;
                    let after = load(&dir, kind).ok_or("呼号库读取失败")?;
                    let body = |b: &Book| b.text.split_once('\n').map(|v| v.1.to_owned()).unwrap_or_default();
                    let changes = compare(&before.map(|b| body(&b)).unwrap_or_default(), &body(&after));
                    Ok((info, changes, false))
                }).await.map_err(|_| "呼号库任务异常".to_owned())?
            }
            Err(e) => Err(e),
        };
        match result {
            Ok((info, changes, unchanged)) => return Ok(Outcome { info, changes, unchanged, source_name: source.name }),
            Err(e) if e == CANCELLED => return Err(e),
            Err(e) => failed.push(format!("{} {e}", source.name)),
        }
    }
    Err(failed.join("；"))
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
pub async fn callbook_update(app: tauri::AppHandle, kind: String, source: String, custom_url: Option<String>) -> Result<Outcome, String> {
    use tauri::Emitter;
    let book = Kind::parse(&kind)?;
    CANCEL.store(false, Ordering::Release);
    // Members get their own allowance at RadioID. The key goes nowhere else.
    let token = crate::storage::credential("radioid").await.ok().flatten();
    let dir = folder(&app)?;
    let report = move |mut v: serde_json::Value| { v["kind"] = kind.clone().into(); let _ = app.emit_to("main", "callbook-progress", v); };
    update(dir, book, &source, custom_url, token, &report).await
}
#[tauri::command]
pub fn callbook_cancel() { CANCEL.store(true, Ordering::Release); }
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
                assert!(!request.contains("secret"), "the RadioID key stays with RadioID");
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
        let seen_by_page = Mutex::new(vec![]);
        let run = || tauri::async_runtime::block_on(update(dir.clone(), Kind::Dmr, "custom", Some(base.clone()), Some("secret".into()), &|v| seen_by_page.lock().unwrap().push(v)));
        let first = run().unwrap();
        assert_eq!((first.info.count, first.changes, first.unchanged), (3, Changes { added: 3, changed: 0, removed: 0 }, false));
        {
            let seen = seen_by_page.lock().unwrap();
            let stages: Vec<_> = seen.iter().map(|v| v["stage"].as_str().unwrap()).collect();
            assert!(stages[0] == "connect" && *stages.last().unwrap() == "install");
            let done = seen.iter().rfind(|v| v["stage"] == "download").unwrap();
            assert_eq!((done["bytes"].as_u64(), done["totalBytes"].as_u64()), (Some(CSV.len() as u64), Some(CSV.len() as u64)));
        }
        let second = run().unwrap();
        assert!(second.info.count == 3 && second.unchanged && second.info.updated_at >= first.info.updated_at);
        assert!(run().unwrap_err().contains("503"));
        assert_eq!(load(&dir, Kind::Dmr).unwrap().by_id(4615910).unwrap().callsign, "BG5WLW");
        assert_eq!(read_info(&dir, Kind::Dmr).count, 3);
        assert!(worker.join().unwrap().iter().all(|l| l == "get /user.csv http/1.1"));
        fs::remove_dir_all(&dir).unwrap();
    }
    #[test]
    fn sources_are_checked() {
        assert!(sources(Kind::Dmr, "custom", Some("ftp://x")).is_err());
        assert!(sources(Kind::Dmr, "custom", Some("https://a:b@example.org")).is_err());
        assert!(sources(Kind::Dmr, "custom", Some(" ")).is_err() && sources(Kind::Dmr, "other", None).is_err());
        assert_eq!(sources(Kind::Nxdn, "custom", Some("https://example.org/ids/")).unwrap()[0].url, "https://example.org/ids/nxdn.csv");
        for kind in [Kind::Dmr, Kind::Nxdn] {
            let all = sources(kind, "auto", None).unwrap();
            assert!(all.len() == 6 && all.last().unwrap().names_only && all.iter().all(|s| reqwest::Url::parse(&s.url).is_ok()));
        }
    }
    #[test]
    fn changes_are_counted() {
        assert_eq!(compare("1\tA\n2\tB\n5\tE\n", "2\tB\n3\tC\n5\tX\n9\tZ\n"), Changes { added: 2, changed: 1, removed: 1 });
        assert_eq!(compare("", "1\tA\n"), Changes { added: 1, changed: 0, removed: 0 });
    }
    #[test]
    fn slow_sources_are_left_early() {
        let s = Duration::from_secs;
        assert!(too_slow(s(16), 20e3, 300_000, 17_000_000));
        assert!(!too_slow(s(10), 20e3, 300_000, 17_000_000) && !too_slow(s(60), 20e3, 15_000_000, 17_000_000));
        assert!(!too_slow(s(20), 200e3, 4_000_000, 17_000_000) && too_slow(s(20), 0., 0, 0));
    }
    #[test]
    fn mirror_formats() {
        // Headerless DMR export and headed NXDN export of the public mirror.
        assert_eq!(book("1023007,VA3BOC,Hans,,Cornwall,Ontario,Canada\n1023008,VE3JMR,Mark,,Niagara Falls,Ontario,Canada\n").by_id(1023007).unwrap().qth, "Cornwall · Ontario · Canada");
        assert_eq!(book("RADIO_ID,CALLSIGN,FIRST_NAME,CITY,STATE,COUNTRY\n10211,WP3ZK,Miguel,Virginia Beach,Virginia,United States\n").by_id(10211).unwrap().city, "Virginia Beach");
    }
    /// Real files, only where they have been fetched beforehand.
    #[test]
    #[ignore]
    fn real_mirror_files() {
        let dir = std::env::var("CALLBOOKS").unwrap();
        for (file, least) in [("user.csv", 300_000), ("nxdn.csv", 20_000), ("DMRIds.dat", 300_000)] {
            let b = book(&String::from_utf8_lossy(&fs::read(format!("{dir}/{file}")).unwrap()));
            println!("{file} {} {:?}", b.info.count, b.by_call("BI8SGG").map(|v| (v.dmr_id, v.name, v.qth)));
            assert!(b.info.count >= least);
        }
    }
}
