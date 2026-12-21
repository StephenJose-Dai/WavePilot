use serde_json::Value;
use std::time::Duration;

// Expose fixed AMap endpoints, never URLs or service error bodies to the UI.
fn reason(data: &Value) -> String {
    match data["infocode"].as_str().unwrap_or_default() {
        "10001" | "10013" => "restKey",
        "10009" => "restType",
        "10005" | "10006" => "origin",
        "10003" | "10004" | "10010" | "10014" | "10044" => "quota",
        "10007" => "code",
        "10012" => "scope",
        _ => "service",
    }
    .into()
}
fn request(
    endpoint: &str,
    key: &str,
    lon: f64,
    lat: f64,
) -> Result<reqwest::RequestBuilder, String> {
    if !cfg!(wp_amap) {return Err("disabled".into());}
    if !(-180.0..=180.0).contains(&lon)
        || !(-90.0..=90.0).contains(&lat)
        || key.is_empty()
        || key.len() > 256
        || !key
            .bytes()
            .all(|v| v.is_ascii_alphanumeric() || v == b'_' || v == b'-')
    {
        return Err("auth".into());
    }
    let client = reqwest::Client::builder()
        .user_agent(concat!("WavePilot/", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(9))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "service")?;
    let location = format!("{lon:.6},{lat:.6}");
    Ok(client
        .get(format!("https://restapi.amap.com/v3/{endpoint}"))
        .query(&[("key", key), ("location", location.as_str())]))
}
fn failure(e: reqwest::Error) -> String {
    if e.is_timeout() { "timeout" } else if e.is_connect() { "network" } else { "service" }.into()
}

#[tauri::command]
pub async fn amap_region(key: String, lon: f64, lat: f64) -> Result<Vec<String>, String> {
    let body: Value = request("geocode/regeo", &key, lon, lat)?
        .query(&[("extensions", "base")])
        .send()
        .await
        .map_err(failure)?
        .json()
        .await
        .map_err(failure)?;
    if body["status"] != "1" {
        return Err(reason(&body));
    }
    let a = &body["regeocode"]["addressComponent"];
    let parts: Vec<String> = ["country", "province", "city", "district"]
        .iter()
        .filter_map(|k| a[*k].as_str())
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .collect();
    if parts.is_empty() {
        return Err("empty".into());
    }
    Ok(parts)
}
#[tauri::command]
pub async fn amap_static(
    key: String,
    lon: f64,
    lat: f64,
    zoom: u8,
    width: u16,
    height: u16,
) -> Result<tauri::ipc::Response, String> {
    if !(1..=1024).contains(&width) || !(1..=1024).contains(&height) || !(1..=17).contains(&zoom) {
        return Err("size".into());
    }
    let mut res = request("staticmap", &key, lon, lat)?
        .header("Accept", "image/png,image/jpeg,image/webp,image/gif,*/*;q=0.5")
        .query(&[
            ("zoom", zoom.to_string()),
            ("size", format!("{width}*{height}")),
        ])
        .send()
        .await
        .map_err(failure)?;
    let mut image = Vec::new();
    while let Some(chunk) = res.chunk().await.map_err(failure)? {
        if image.len() + chunk.len() > 6 * 1024 * 1024 {
            return Err("size".into());
        }
        image.extend_from_slice(&chunk);
    }
    if res.status().is_success()
        && (image.starts_with(b"\x89PNG\r\n\x1a\n") || image.starts_with(&[255, 216, 255])
            || image.starts_with(b"GIF8") || image.get(8..12) == Some(b"WEBP"))
    {
        return Ok(tauri::ipc::Response::new(image));
    }
    let kind = reason(&serde_json::from_slice(&image).unwrap_or(Value::Null));
    if kind != "service" { return Err(kind); }
    if !res.status().is_success() { return Err(format!("HTTP {}", res.status().as_u16())); }
    Err("tile".into())
}

#[tauri::command]
pub async fn amap_registered(key: String, address: String) -> Result<[f64; 2], String> {
    if !cfg!(wp_amap) {return Err("disabled".into());}
    let q = address.trim();
    if q.is_empty() || q.len() > 384 || key.is_empty() || key.len() > 256 {
        return Err("empty".into());
    }
    let data: Value = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "service")?
        .get("https://restapi.amap.com/v3/geocode/geo")
        .query(&[("key", key.as_str()), ("address", q)])
        .send()
        .await
        .map_err(failure)?
        .json()
        .await
        .map_err(failure)?;
    if data["status"] != "1" {
        return Err(reason(&data));
    }
    let list = data["geocodes"].as_array().ok_or("empty")?;
    if list.len() != 1
        || matches!(
            list[0]["level"].as_str(),
            Some("国家" | "省" | "未知") | None
        )
    {
        return Err("ambiguous".into());
    }
    let (x, y) = list[0]["location"]
        .as_str()
        .and_then(|s| s.split_once(','))
        .ok_or("empty")?;
    let lon = x.parse::<f64>().map_err(|_| "empty")?;
    let lat = y.parse::<f64>().map_err(|_| "empty")?;
    if !cfg!(wp_amap) {return Err("disabled".into());}
    if !(-180.0..=180.0).contains(&lon) || !(-90.0..=90.0).contains(&lat) {
        return Err("empty".into());
    }
    Ok([lon, lat])
}
