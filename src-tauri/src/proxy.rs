//! Network route of everything the app downloads to update itself: callsign
//! books, server lists, vocoder and plugin backups, place data and releases.
//! Radio links, maps and directory lookups are not affected.
use serde::{Deserialize, Serialize};
use std::{sync::Mutex, time::{Duration, Instant}};

#[derive(Clone, Default, Deserialize)]
pub struct Route {
    mode: String,
    #[serde(default)]
    host: String,
    #[serde(default)]
    port: u16,
    #[serde(default)]
    user: String,
}
static ROUTE: Mutex<Option<Route>> = Mutex::new(None);

impl Route {
    fn custom(&self) -> bool { !matches!(self.mode.as_str(), "" | "direct" | "system") }
    /// The names of blocked hosts often resolve to nonsense at home, so the
    /// proxy resolves them. Plain SOCKS4 has no way to ask for that.
    fn url(&self, password: Option<&str>) -> Result<reqwest::Url, String> {
        let scheme = match self.mode.as_str() {
            "http" | "https" | "socks4" | "socks4a" => self.mode.as_str(),
            "socks5" => "socks5h",
            _ => return Err("代理类型无效".into()),
        };
        let host = self.host.trim().trim_start_matches('[').trim_end_matches(']');
        if host.is_empty() || host.chars().any(|c| c.is_whitespace() || c.is_control() || "/@?#\\%".contains(c)) || self.port == 0 {
            return Err("请填写代理地址和端口".into());
        }
        let host = if host.contains(':') { format!("[{host}]") } else { host.to_owned() };
        let mut url = reqwest::Url::parse(&format!("{scheme}://{host}:{}", self.port)).map_err(|_| "代理地址无效")?;
        if !self.user.is_empty() {
            url.set_username(&self.user).map_err(|_| "代理用户名无效")?;
            // SOCKS4 knows a user but no password.
            if !scheme.starts_with("socks4") { url.set_password(password).map_err(|_| "代理密码无效")?; }
        }
        Ok(url)
    }
    fn builder(&self, password: Option<&str>) -> Result<reqwest::ClientBuilder, String> {
        let builder = reqwest::Client::builder();
        Ok(match self.mode.as_str() {
            "" | "direct" => builder.no_proxy(),
            "system" => builder,
            _ => builder.no_proxy().proxy(reqwest::Proxy::all(self.url(password)?).map_err(|_| "代理地址无效")?),
        })
    }
}
fn current() -> Route { ROUTE.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or_default() }

/// Every update download starts from this builder.
pub async fn client() -> Result<reqwest::ClientBuilder, String> {
    let route = current();
    let password = if route.custom() && !route.user.is_empty() { crate::storage::credential("proxy").await? } else { None };
    route.builder(password.as_deref())
}

// Not async: calls from the page keep their order, so the route is in place
// before the first update asks for it.
#[tauri::command]
pub fn update_proxy(route: Route) -> Result<(), String> {
    if route.custom() { route.url(None)?; }
    *ROUTE.lock().unwrap_or_else(|e| e.into_inner()) = Some(route);
    Ok(())
}

#[derive(Serialize)]
pub struct Probe { name: &'static str, ms: Option<u64>, error: Option<&'static str> }
/// Reaches the update servers themselves. Any HTTP answer proves the route.
#[tauri::command]
pub async fn update_proxy_test() -> Result<Vec<Probe>, String> {
    let client = client().await?.connect_timeout(Duration::from_secs(8)).timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none()).user_agent("WavePilot").build().map_err(|e| e.to_string())?;
    let jobs: Vec<_> = [("RadioID", "https://radioid.net/"), ("jsDelivr", "https://cdn.jsdelivr.net/"), ("GitHub", "https://github.com/")]
        .into_iter().map(|(name, url)| {
            let request = client.head(url);
            (name, tauri::async_runtime::spawn(async move {
                let begin = Instant::now();
                request.send().await.map(|r| (begin.elapsed().as_millis() as u64, r.status().as_u16()))
                    .map_err(|e| if e.is_timeout() { "超时" } else { "连接失败" })
            }))
        }).collect();
    let mut out = vec![];
    for (name, job) in jobs {
        out.push(match job.await.unwrap_or(Err("连接失败")) {
            // With plain HTTP the proxy itself could answer. These are all HTTPS.
            Ok((ms, _)) => Probe { name, ms: Some(ms), error: None },
            Err(error) => Probe { name, ms: None, error: Some(error) },
        });
    }
    Ok(out)
}

/// Place data is normally read by the page, which cannot use a chosen proxy.
#[tauri::command]
pub async fn update_places(name: String, limit: usize) -> Result<String, String> {
    let stem = name.strip_suffix(".json").unwrap_or("");
    if !(matches!(stem, "manifest" | "base") || (1..=3).contains(&stem.len()) && stem.bytes().all(|b| b.is_ascii_digit())) || limit > 7_340_032 {
        return Err("地名库文件无效".into());
    }
    let client = client().await?.https_only(true).connect_timeout(Duration::from_secs(10)).timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::none()).build().map_err(|e| e.to_string())?;
    let mut response = client.get(format!("https://stephenjose-dai.github.io/WavePilot/geo-data/{name}")).send().await.map_err(|_| "地名库连接失败")?;
    if response.status() != 200 { return Err(format!("HTTP {}", response.status().as_u16())); }
    let mut data = vec![];
    while let Some(part) = response.chunk().await.map_err(|_| "下载中断")? {
        if data.len() + part.len() > limit { return Err("地名库文件过大".into()); }
        data.extend_from_slice(&part);
    }
    String::from_utf8(data).map_err(|_| "地名库文件损坏".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::{Read, Write}, net::{TcpListener, TcpStream}};
    fn route(mode: &str, port: u16, user: &str) -> Route { Route { mode: mode.into(), host: "127.0.0.1".into(), port, user: user.into() } }
    fn take(s: &mut TcpStream, n: usize) -> Vec<u8> { let mut b = vec![0; n]; s.read_exact(&mut b).unwrap(); b }
    fn line0(s: &mut TcpStream) -> String { let mut out = vec![]; loop { let b = take(s, 1)[0]; if b == 0 { break; } out.push(b); } String::from_utf8(out).unwrap() }
    fn head(s: &mut TcpStream) -> String { let mut out = vec![]; while !out.ends_with(b"\r\n\r\n") { out.extend(take(s, 1)); } String::from_utf8(out).unwrap() }
    /// A proxy for one connection. Returns what it was asked for.
    fn serve(mode: &'static str) -> (u16, std::thread::JoinHandle<String>) {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        (port, std::thread::spawn(move || {
            let (mut s, _) = server.accept().unwrap();
            let mut asked = String::new();
            if mode == "socks5" {
                let n = take(&mut s, 2)[1] as usize;
                assert!(take(&mut s, n).contains(&2));
                s.write_all(&[5, 2]).unwrap();
                let n = take(&mut s, 2)[1] as usize;
                asked += &String::from_utf8(take(&mut s, n)).unwrap();
                let n = take(&mut s, 1)[0] as usize;
                asked += &format!(":{} ", String::from_utf8(take(&mut s, n)).unwrap());
                s.write_all(&[1, 0]).unwrap();
                assert_eq!(take(&mut s, 4), [5, 1, 0, 3], "the proxy resolves the name");
                let n = take(&mut s, 1)[0] as usize;
                asked += &String::from_utf8(take(&mut s, n)).unwrap();
                take(&mut s, 2);
                s.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).unwrap();
            } else if mode.starts_with("socks4") {
                let h = take(&mut s, 8);
                assert_eq!(h[..4], [4, 1, 0, 80]);
                line0(&mut s);
                asked = if mode == "socks4a" { assert_eq!(h[4..7], [0, 0, 0]); line0(&mut s) } else { format!("{}.{}.{}.{}", h[4], h[5], h[6], h[7]) };
                s.write_all(&[0, 90, 0, 0, 0, 0, 0, 0]).unwrap();
            }
            let request = head(&mut s);
            if mode == "http" { asked = request; }
            s.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").unwrap();
            asked
        }))
    }
    fn get(r: Route, password: Option<&str>, url: &str) -> Result<String, String> {
        let client = r.builder(password)?.timeout(Duration::from_secs(5)).build().unwrap();
        tauri::async_runtime::block_on(async { client.get(url).send().await.map_err(|e| e.to_string())?.text().await.map_err(|e| e.to_string()) })
    }
    #[test]
    fn every_kind_of_proxy_is_used() {
        // The name does not exist, so an answer can only come from the proxy.
        let url = "http://update.invalid/user.csv";
        let (port, job) = serve("http");
        assert_eq!(get(route("http", port, "me@x"), Some("p:w/1"), url).unwrap(), "ok");
        let asked = job.join().unwrap();
        assert!(asked.starts_with("GET http://update.invalid/user.csv ") && asked.to_ascii_lowercase().contains("proxy-authorization: basic "));
        use base64::Engine;
        assert!(asked.contains(&base64::engine::general_purpose::STANDARD.encode("me@x:p:w/1")));
        let (port, job) = serve("socks5");
        assert_eq!(get(route("socks5", port, "me@x"), Some("p:w/1"), url).unwrap(), "ok");
        assert_eq!(job.join().unwrap(), "me@x:p:w/1 update.invalid");
        let (port, job) = serve("socks4a");
        assert_eq!(get(route("socks4a", port, ""), None, url).unwrap(), "ok");
        assert_eq!(job.join().unwrap(), "update.invalid");
        let (port, job) = serve("socks4");
        assert_eq!(get(route("socks4", port, ""), None, "http://192.0.2.7/user.csv").unwrap(), "ok");
        assert_eq!(job.join().unwrap(), "192.0.2.7");
    }
    #[test]
    fn https_goes_through_a_tunnel_and_a_dead_proxy_is_not_bypassed() {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let job = std::thread::spawn(move || { let (mut s, _) = server.accept().unwrap(); head(&mut s) });
        assert!(get(route("http", port, ""), None, "https://update.invalid/").is_err());
        assert!(job.join().unwrap().starts_with("CONNECT update.invalid:443 "));
        // A secure proxy gets a TLS greeting first.
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let job = std::thread::spawn(move || take(&mut server.accept().unwrap().0, 1)[0]);
        assert!(get(route("https", port, ""), None, "https://update.invalid/").is_err());
        assert_eq!(job.join().unwrap(), 22);
        // The server is there, the proxy is not.
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/", server.local_addr().unwrap());
        assert!(get(route("socks5", 1, ""), None, &url).is_err());
        server.set_nonblocking(true).unwrap();
        assert!(server.accept().is_err(), "no direct connection behind the user's back");
    }
    #[test]
    fn addresses_are_checked() {
        assert!(Route::default().builder(None).is_ok() && route("system", 0, "").builder(None).is_ok());
        for (host, port) in [("", 1080), ("a b", 1080), ("x/y", 1080), ("a@b", 80), ("host", 0)] {
            assert!(Route { mode: "http".into(), host: host.into(), port, user: String::new() }.url(None).is_err());
        }
        assert!(route("ftp", 21, "").url(None).is_err());
        let v6 = Route { mode: "socks5".into(), host: "::1".into(), port: 1080, user: String::new() };
        assert_eq!(v6.url(None).unwrap().as_str(), "socks5h://[::1]:1080");
    }
}
