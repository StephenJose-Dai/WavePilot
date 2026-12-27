use reqwest::Client;
use serde_json::{json, Value};
use std::{sync::OnceLock, time::Duration};
fn client(key: &str) -> Result<&'static Client, String> {
    if !cfg!(wp_tdt) {
        return Err("disabled".into());
    }
    if key.is_empty()
        || key.len() > 256
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("key".into());
    }
    static HTTP: OnceLock<Option<Client>> = OnceLock::new();
    HTTP.get_or_init(|| {
        Client::builder()
            .user_agent(concat!("WavePilot/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .ok()
    })
    .as_ref()
    .ok_or_else(|| "service".into())
}
async fn read(req: reqwest::RequestBuilder) -> Result<Vec<u8>, String> {
    let mut res = req.send().await.map_err(|e| if e.is_timeout() { "timeout" } else { "network" })?;
    if !res.status().is_success() {
        return Err(format!("HTTP {}", res.status().as_u16()));
    }
    let mut bytes = Vec::new();
    while let Some(part) = res.chunk().await.map_err(|_| "network")? {
        if bytes.len() + part.len() > 2097152 {
            return Err("size".into());
        }
        bytes.extend_from_slice(&part);
    }
    Ok(bytes)
}
#[tauri::command]
pub async fn tdt_tile(
    key: String,
    layer: String,
    x: u32,
    y: u32,
    z: u8,
) -> Result<tauri::ipc::Response, String> {
    if !matches!(layer.as_str(), "vec" | "cva")
        && !(cfg!(wp_tdt_sat) && matches!(layer.as_str(), "img" | "cia"))
    {
        return Err("layer".into());
    }
    if !(1..=18).contains(&z) || x >= 1 << z || y >= 1 << z {
        return Err("tile".into());
    }
    let http = client(&key)?;
    let get = |host: u32| {
        let url = format!("https://t{host}.tianditu.gov.cn/{layer}_w/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER={layer}&STYLE=default&TILEMATRIXSET=w&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}");
        read(http.get(url).timeout(Duration::from_secs(5))
            .header("Accept", "image/png,image/jpeg,image/webp,image/gif,*/*;q=0.5")
            .query(&[("tk", key.as_str())]))
    };
    // Adjacent rows and annotation layers should not all wait on the same host.
    let host = (x + 3 * y + if layer.starts_with('c') { 4 } else { 0 }) % 8;
    let b = match get(host).await {
        Err(e) if matches!(e.as_str(), "timeout" | "network" | "HTTP 502" | "HTTP 503" | "HTTP 504") =>
            get((host + 1) % 8).await?,
        result => result?,
    };
    if b.starts_with(b"\x89PNG\r\n\x1a\n")
        || b.starts_with(&[255, 216, 255])
        || b.starts_with(b"GIF8")
        || b.get(8..12) == Some(b"WEBP")
    {
        return Ok(tauri::ipc::Response::new(b));
    }
    let msg = String::from_utf8_lossy(&b).to_ascii_lowercase();
    let kind = if msg.contains("配额") || msg.contains("频率") || msg.contains("上限") {
        "quota"
    } else if msg.contains("权限") || msg.contains("白名单") || msg.contains("referer") {
        "scope"
    } else if msg.contains("密钥") || msg.contains("token") || msg.contains("key无效") {
        "key"
    } else if msg.contains("exceptionreport") { "wmts" } else { "tile" };
    Err(kind.into())
}
async fn lookup(key: &str, params: &[(&str, String)]) -> Result<Value, String> {
    let data = read(
        client(key)?
            .get("https://api.tianditu.gov.cn/geocoder")
            .query(params)
            .query(&[("tk", key)]),
    )
    .await?;
    serde_json::from_slice(&data).map_err(|_| "service".into())
}
#[tauri::command]
pub async fn tdt_region(key: String, lon: f64, lat: f64) -> Result<Vec<String>, String> {
    if !(-180.0..=180.0).contains(&lon) || !(-90.0..=90.0).contains(&lat) {
        return Err("position".into());
    }
    let data = lookup(
        &key,
        &[
            ("type", "geocode".into()),
            ("postStr", json!({"lon":lon,"lat":lat,"ver":1}).to_string()),
        ],
    )
    .await?;
    let c = &data["result"]["addressComponent"];
    let country = if c["nation"].as_str().is_some_and(|s| !s.trim().is_empty()) {
        "nation"
    } else {
        "country"
    };
    let parts: Vec<_> = [country, "province", "city", "county", "district"]
        .iter()
        .filter_map(|&k| c[k].as_str())
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .collect();
    if parts.is_empty() {
        return Err("empty".into());
    }
    Ok(parts)
}
#[tauri::command]
pub async fn tdt_registered(key: String, address: String) -> Result<[f64; 2], String> {
    if address.trim().is_empty() || address.len() > 384 {
        return Err("address".into());
    }
    let data = lookup(&key, &[("ds", json!({"keyWord":address}).to_string())]).await?;
    // Only a province or country is not a place.
    if matches!(data["location"]["level"].as_str(), Some("国家" | "省")) {
        return Err("ambiguous".into());
    }
    let coord = |field: &str| {
        let v = &data["location"][field];
        v.as_f64()
            .or_else(|| v.as_str()?.parse().ok())
            .ok_or("empty")
    };
    let (lon, lat) = (coord("lon")?, coord("lat")?);
    if !(-180.0..=180.0).contains(&lon) || !(-90.0..=90.0).contains(&lat) {
        return Err("position".into());
    }
    Ok([lon, lat])
}
