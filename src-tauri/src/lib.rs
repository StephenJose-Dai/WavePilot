use serde::Serialize;
use std::{collections::BTreeMap, net::{IpAddr, Ipv4Addr, Ipv6Addr, ToSocketAddrs, UdpSocket}, path::Path, time::Duration};
use sysinfo::{Disks, System};
use tauri::Manager;
const OFFICIAL: &str = "http://www.dudetronics.com/ar-dns";
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
struct Host { name: String, address: String, port: u16 }
fn parse(mode: &str, text: &str) -> Vec<Host> {
    let mut hosts = BTreeMap::new();
    for line in text.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') { continue; }
        let w: Vec<&str> = line.split_whitespace().collect();
        let semi: Vec<&str> = line.split(';').map(str::trim).collect();
        let csv: Vec<&str> = line.split(',').map(str::trim).collect();
        let candidate = match mode {
            "REF" | "XRF" | "DCS" if w.len() >= 2 => Some((w[0].to_string(), w[1].to_string(), match mode { "REF"=>20001,"XRF"=>30001,_=>30051 })),
            "DMR" if w.len()>=5 && !["DMRGateway","DMR2YSF","DMR2NXDN"].contains(&w[0]) => w[4].parse().ok().map(|p| (w[0].into(),w[2].into(),p)),
            "YSF" if semi.len()>=5 => semi[4].parse().ok().map(|p| (semi[1].into(),semi[3].into(),p)),
            "FCS" if semi.len()>=5 && semi[1]!="nn" && semi[2].is_ascii() && semi[2].len()>=6 => Some((format!("{} - {}",semi[0],semi[1]),format!("{}.xreflector.net",semi[2][..6].to_ascii_lowercase()),62500)),
            "M17" if csv.len()>=5 => csv[4].parse().ok().map(|p| (csv[0].into(),csv[2].into(),p)),
            "P25" | "NXDN" if w.len()>=3 => w[2].parse().ok().map(|p| (w[0].into(),w[1].into(),p)),
            _ => None,
        };
        if let Some((name,address,port)) = candidate {
            if !name.is_empty() && !address.is_empty() && port != 0 && !address.chars().any(char::is_whitespace) {
                hosts.insert(name.clone(), Host{name,address,port});
            }
        }
    }
    hosts.into_values().collect()
}
fn filename(mode: &str) -> Option<&'static str> { Some(match mode { "REF"=>"dplus.txt", "XRF"=>"dextra.txt", "DCS"=>"dcs.txt", "DMR"=>"DMRHosts.txt", "YSF"=>"YSFHosts.txt", "FCS"=>"FCSHosts.txt", "M17"=>"M17Hosts-full.csv", "P25"=>"P25Hosts.txt", "NXDN"=>"NXDNHosts.txt", _=>return None }) }
#[derive(Serialize)]
struct Catalog { hosts: Vec<Host>, cached: bool, source: String }
#[tauri::command]
async fn sync_hosts(app: tauri::AppHandle, mode: String, custom_url: Option<String>) -> Result<Catalog,String> {
    let file=filename(&mode).ok_or("该协议需要手动添加节点")?;
    let source=match custom_url.as_deref() { Some(v) if !v.trim().is_empty()=>v.trim(), _=>OFFICIAL };
    let url=reqwest::Url::parse(&format!("{}/{}",source.trim_end_matches('/'),file)).map_err(|e|e.to_string())?;
    if !matches!(url.scheme(),"http"|"https") || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() {return Err("目录地址必须为 HTTP 或 HTTPS，且不能包含账号密码".into());}
    let dir=app.path().app_cache_dir().map_err(|e|e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e|e.to_string())?;
    // Cache by exact source URL, including scheme and path.
    use std::hash::{Hash,Hasher};
    let mut hasher=std::collections::hash_map::DefaultHasher::new(); url.as_str().hash(&mut hasher);
    let cache=dir.join(format!("{:016x}-{}",hasher.finish(),file));
    let request=async {
        let client=reqwest::Client::builder().timeout(Duration::from_secs(20)).build().map_err(|e|e.to_string())?;
        let mut response=client.get(url.clone()).send().await.map_err(|e|e.to_string())?.error_for_status().map_err(|e|e.to_string())?;
        let mut data=Vec::new();
        while let Some(chunk)=response.chunk().await.map_err(|e|e.to_string())? { if data.len()+chunk.len()>8*1024*1024 {return Err("目录超过大小限制".into());} data.extend_from_slice(&chunk); }
        let text=String::from_utf8_lossy(&data).into_owned();
        let hosts=parse(&mode,&text); if hosts.is_empty(){return Err("目录没有可识别的服务器".into());}
        Ok::<_,String>((text,hosts))
    }.await;
    match request {
        Ok((text,hosts))=>{ let _=std::fs::write(&cache,text); Ok(Catalog{hosts,cached:false,source:url.to_string()}) },
        Err(e)=>{ if let Ok(text)=std::fs::read_to_string(&cache){let hosts=parse(&mode,&text); if !hosts.is_empty(){return Ok(Catalog{hosts,cached:true,source:url.to_string()});}} Err(format!("目录同步失败：{e}")) }
    }
}




#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct RadioIdentity {
    callsign: String,
    dmr_id: String,
    name: String,
    city: String,
    state: String,
    country: String,
    qth: String,
    source: String,
    source_url: String,
}

fn json_value_string(value: &serde_json::Value, keys: &[&str]) -> String {
    let Some(object) = value.as_object() else { return String::new(); };
    for wanted in keys {
        if let Some((_, found)) = object.iter().find(|(key, _)| key.eq_ignore_ascii_case(wanted)) {
            let text = match found {
                serde_json::Value::String(v) => v.trim().to_string(),
                serde_json::Value::Number(v) => v.to_string(),
                serde_json::Value::Bool(v) => v.to_string(),
                _ => String::new(),
            };
            if !text.is_empty() && !text.eq_ignore_ascii_case("null") { return text; }
        }
    }
    String::new()
}

fn parse_radioid_record(root: &serde_json::Value, query: &str) -> Option<RadioIdentity> {
    let rows = root.get("results").and_then(|v| v.as_array())
        .or_else(|| root.get("data").and_then(|v| v.as_array()));
    let candidates: Vec<&serde_json::Value> = if let Some(rows) = rows {
        rows.iter().collect()
    } else if let Some(rows) = root.as_array() {
        rows.iter().collect()
    } else {
        vec![root]
    };
    let numeric = query.chars().all(|c| c.is_ascii_digit());
    let row = candidates.into_iter().find(|row| {
        if numeric {
            json_value_string(row, &["id", "radio_id", "radioid", "dmr_id", "RADIO_ID"]) == query
        } else {
            json_value_string(row, &["callsign", "call", "CALLSIGN"]).eq_ignore_ascii_case(query)
        }
    })?;
    let callsign = json_value_string(row, &["callsign", "call", "CALLSIGN"]);
    let dmr_id = json_value_string(row, &["id", "radio_id", "radioid", "dmr_id", "RADIO_ID"]);
    if callsign.is_empty() || dmr_id.is_empty() { return None; }
    let first = json_value_string(row, &["fname", "first_name", "firstname", "FIRST_NAME"]);
    let last = json_value_string(row, &["surname", "last_name", "lastname", "LAST_NAME"]);
    let name = json_value_string(row, &["full_name", "display_name", "name", "NAME"]);
    let name = if !name.is_empty() { name } else { [first, last].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ") };
    let city = json_value_string(row, &["city", "CITY"]);
    let state = json_value_string(row, &["state", "province", "region", "STATE"]);
    let country = json_value_string(row, &["country", "COUNTRY"]);
    let qth = [city.clone(), state.clone(), country.clone()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" · ");
    Some(RadioIdentity { callsign, dmr_id, name, city, state, country, qth, source: "RadioID.net".into(), source_url: "https://database.radioid.net/api/dmr/user/".into() })
}

#[tauri::command]
async fn lookup_radioid_user(query: String, api_token: Option<String>) -> Result<RadioIdentity, String> {
    let query = query.trim().to_ascii_uppercase();
    if query.len() < 2 || query.len() > 20 || !query.chars().all(|c| c.is_ascii_alphanumeric() || c == '/' || c == '-') {
        return Err("请输入有效的呼号或 DMR ID。".into());
    }
    let numeric = query.chars().all(|c| c.is_ascii_digit());
    let mut params = vec![("page", "1".to_string()), ("per_page", "10".to_string())];
    if numeric { params.push(("id", query.clone())); params.push(("id_sel", "=".into())); }
    else { params.push(("callsign", query.clone())); params.push(("callsign_sel", "=".into())); }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(15)).build().map_err(|e| format!("创建 RadioID 请求失败：{e}"))?;
    let mut request = client.get("https://database.radioid.net/api/dmr/user/")
        .query(&params)
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, "WavePilot/26.12 (contact: https://daishenghui.club)");
    if let Some(token) = api_token.filter(|v| !v.trim().is_empty()) {
        request = request.header("X-API-Token", token.trim());
    }
    let response = request.send().await.map_err(|e| format!("RadioID.net 请求失败：{e}"))?;
    let status = response.status();
    if !status.is_success() { return Err(format!("RadioID.net 返回 HTTP {status}；请检查网络、API Token 或服务状态。")); }
    let body: serde_json::Value = response.json().await.map_err(|e| format!("RadioID.net 返回内容无法解析：{e}"))?;
    parse_radioid_record(&body, &query).ok_or_else(|| "RadioID.net 没有返回与输入呼号 / DMR ID 完全匹配的登记记录；不会使用近似结果代填。".into())
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct BrandMeisterDevice {
    id: String,
    callsign: String,
    name: String,
    qth: String,
    last_seen: String,
}

fn parse_brandmeister_devices(root: &serde_json::Value, expected_callsign: &str) -> Vec<BrandMeisterDevice> {
    let rows = root.as_array()
        .or_else(|| root.get("devices").and_then(|v| v.as_array()))
        .or_else(|| root.get("results").and_then(|v| v.as_array()));
    let Some(rows) = rows else { return Vec::new(); };
    rows.iter().filter_map(|row| {
        let call = json_value_string(row, &["callsign", "call", "Call"]);
        if !call.is_empty() && !call.eq_ignore_ascii_case(expected_callsign) { return None; }
        let id = json_value_string(row, &["id", "device_id", "repeater_id"]);
        let name = json_value_string(row, &["name", "description", "callsign"]);
        let city = json_value_string(row, &["city"]);
        let state = json_value_string(row, &["state", "province", "region"]);
        let country = json_value_string(row, &["country"]);
        let qth = [city, state, country].into_iter().filter(|v| !v.is_empty()).collect::<Vec<_>>().join(" · ");
        let last_seen = json_value_string(row, &["last_seen", "lastSeen"]);
        if id.is_empty() && name.is_empty() && qth.is_empty() { return None; }
        Some(BrandMeisterDevice { id, callsign: if call.is_empty() { expected_callsign.into() } else { call }, name, qth, last_seen })
    }).take(10).collect()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct BrandMeisterProfile {
    callsign: String,
    username: String,
    name: String,
    is_active: Option<bool>,
    is_enabled: Option<bool>,
    hotspot_id: String,
    devices: Vec<BrandMeisterDevice>,
    static_talkgroups: Vec<String>,
    dynamic_talkgroups: Vec<String>,
    account_found: bool,
    profile_loaded: bool,
    source: String,
}

fn extract_talkgroups(value: &serde_json::Value, key: &str) -> Vec<String> {
    value.get(key).and_then(|v| v.as_array()).map(|rows| rows.iter().filter_map(|row| {
        let tg = json_value_string(row, &["talkgroup", "group", "id"]);
        if tg.is_empty() { None } else { Some(tg) }
    }).collect()).unwrap_or_default()
}

#[tauri::command]
async fn lookup_brandmeister_profile(callsign: String, dmr_id: Option<String>, essid: Option<String>, api_key: Option<String>) -> Result<BrandMeisterProfile, String> {
    let callsign = callsign.trim().to_ascii_uppercase();
    if callsign.is_empty() { return Err("RadioID 尚未提供呼号，无法查询 BrandMeister。".into()); }
    let client = reqwest::Client::builder().timeout(Duration::from_secs(12)).build().map_err(|e| format!("创建 BrandMeister 请求失败：{e}"))?;
    let mut request = client.get(format!("https://api.brandmeister.network/v2/user/byCall/{}", callsign.to_ascii_lowercase()))
        .header(reqwest::header::ACCEPT, "application/json")
        .header(reqwest::header::USER_AGENT, "WavePilot/26.12 (contact: https://daishenghui.club)");
    let key = api_key.filter(|v| !v.trim().is_empty());
    if let Some(token) = key.as_deref() { request = request.bearer_auth(token.trim()); }
    let response = request.send().await.map_err(|e| format!("BrandMeister 账户查询失败：{e}"))?;
    let status = response.status();
    let account: serde_json::Value = if status.is_success() {
        response.json().await.map_err(|e| format!("BrandMeister 返回内容无法解析：{e}"))?
    } else if status == reqwest::StatusCode::NOT_FOUND {
        serde_json::Value::Null
    } else {
        return Err(format!("BrandMeister 返回 HTTP {status}；RadioID 登记资料不受影响。"));
    };
    let username = json_value_string(&account, &["username", "callsign", "call"]);
    let name = json_value_string(&account, &["name", "displayName", "fullname"]);
    let device_url = "https://api.brandmeister.network/v2/device/byCall";
    let mut device_request = client.get(device_url).query(&[("callsign", callsign.as_str())]).header(reqwest::header::ACCEPT, "application/json").header(reqwest::header::USER_AGENT, "WavePilot/26.12 (contact: https://daishenghui.club)");
    if let Some(token) = key.as_deref() { device_request = device_request.bearer_auth(token.trim()); }
    let devices = match device_request.send().await {
        Ok(response) if response.status().is_success() => match response.json::<serde_json::Value>().await {
            Ok(value) => parse_brandmeister_devices(&value, &callsign),
            Err(_) => Vec::new(),
        },
        _ => Vec::new(),
    };
    let account_found = !username.is_empty() || !name.is_empty() || account.get("isActive").is_some() || account.get("isEnabled").is_some() || !devices.is_empty();
    let mut static_talkgroups = Vec::new();
    let mut dynamic_talkgroups = Vec::new();
    let mut hotspot_id = String::new();
    let mut profile_loaded = false;
    if let (Some(token), Some(id)) = (key.as_deref(), dmr_id) {
        let base_id = id.trim();
        let suffix = essid.unwrap_or_else(|| "01".into());
        if base_id.chars().all(|c| c.is_ascii_digit()) && (base_id.len() == 7 || base_id.len() == 9) {
            hotspot_id = if base_id.len() == 7 && suffix.chars().all(|c| c.is_ascii_digit()) && suffix.len() == 2 { format!("{base_id}{suffix}") } else { base_id.to_string() };
            let profile_url = format!("https://api.brandmeister.network/v2/device/{hotspot_id}/profile");
            if let Ok(profile_response) = client.get(profile_url).bearer_auth(token.trim()).header(reqwest::header::ACCEPT, "application/json").header(reqwest::header::USER_AGENT, "WavePilot/26.12 (contact: https://daishenghui.club)").send().await {
                if profile_response.status().is_success() {
                    if let Ok(profile) = profile_response.json::<serde_json::Value>().await {
                        static_talkgroups = extract_talkgroups(&profile, "staticSubscriptions");
                        dynamic_talkgroups = extract_talkgroups(&profile, "dynamicSubscriptions");
                        profile_loaded = true;
                    }
                }
            }
        }
    }
    Ok(BrandMeisterProfile {
        callsign: callsign.clone(),
        username: if username.is_empty() { callsign.clone() } else { username },
        name,
        is_active: account.get("isActive").and_then(|v| v.as_bool()),
        is_enabled: account.get("isEnabled").and_then(|v| v.as_bool()),
        hotspot_id,
        devices,
        static_talkgroups,
        dynamic_talkgroups,
        account_found,
        profile_loaded,
        source: "BrandMeister API v2（只读 GET）".into(),
    })
}


#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceResources {
    model: String,
    os: String,
    os_version: String,
    arch: String,
    ram_total: String,
    ram_available: String,
    ram_available_note: String,
    storage_total: String,
    storage_used: String,
    storage_available: String,
    status: String,
    note: String,
}

fn format_gib(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1_073_741_824.0)
}

fn architecture_label() -> String {
    #[cfg(target_arch = "aarch64")]
    { "ARM64 / AArch64（ARMv8-A 及更新架构）".into() }

    #[cfg(all(target_arch = "arm", target_feature = "v7"))]
    { "ARMv7（32 位）".into() }

    #[cfg(all(target_arch = "arm", not(target_feature = "v7")))]
    { "ARM32（未能确认 ARMv7；不冒充 ARMv7）".into() }

    #[cfg(not(any(target_arch = "aarch64", target_arch = "arm")))]
    {
        match std::env::consts::ARCH {
            "x86_64" => "x86_64（64 位）".into(),
            "x86" | "i386" | "i586" | "i686" => "x86（32 位）".into(),
            "riscv64" => "RISC-V 64 位".into(),
            other => format!("{other}（系统架构）"),
        }
    }
}

#[cfg(target_os = "linux")]
fn read_first_nonempty(paths: &[&str]) -> Option<String> {
    paths.iter().find_map(|path| {
        let value = std::fs::read_to_string(path).ok()?;
        let value = value.trim_matches(|c: char| c == '\0' || c.is_whitespace()).to_string();
        if value.is_empty() || value.eq_ignore_ascii_case("to be filled by o.e.m.") {
            None
        } else {
            Some(value)
        }
    })
}

#[cfg(target_os = "windows")]
fn native_device_model() -> Option<String> {
    use winreg::{enums::HKEY_LOCAL_MACHINE, RegKey};
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let bios = hklm.open_subkey("HARDWARE\\DESCRIPTION\\System\\BIOS").ok()?;
    let product: String = bios.get_value("SystemProductName").ok()?;
    let maker: String = bios.get_value("SystemManufacturer").unwrap_or_default();
    let product = product.trim();
    if product.is_empty() { return None; }
    Some(if maker.trim().is_empty() { product.to_string() } else { format!("{} {}", maker.trim(), product) })
}

#[cfg(target_os = "macos")]
fn native_device_model() -> Option<String> {
    use std::ffi::CString;
    let name = CString::new("hw.model").ok()?;
    let mut size: libc::size_t = 0;
    let first = unsafe { libc::sysctlbyname(name.as_ptr(), std::ptr::null_mut(), &mut size, std::ptr::null_mut(), 0) };
    if first != 0 || size == 0 || size > 256 { return None; }
    let mut buffer = vec![0u8; size];
    let second = unsafe { libc::sysctlbyname(name.as_ptr(), buffer.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) };
    if second != 0 { return None; }
    let value = String::from_utf8_lossy(&buffer).trim_matches(char::from(0)).trim().to_string();
    if value.is_empty() { None } else { Some(value) }
}

#[cfg(target_os = "ios")]
fn native_device_model() -> Option<String> {
    use std::ffi::CString;
    let name = CString::new("hw.machine").ok()?;
    let mut size: libc::size_t = 0;
    let first = unsafe { libc::sysctlbyname(name.as_ptr(), std::ptr::null_mut(), &mut size, std::ptr::null_mut(), 0) };
    if first != 0 || size == 0 || size > 256 { return None; }
    let mut buffer = vec![0u8; size];
    let second = unsafe { libc::sysctlbyname(name.as_ptr(), buffer.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) };
    if second != 0 { return None; }
    let identifier = String::from_utf8_lossy(&buffer).trim_matches(char::from(0)).trim().to_string();
    if identifier.is_empty() { None } else { Some(format!("Apple 移动设备（型号标识 {identifier}）")) }
}

#[cfg(target_os = "linux")]
fn native_device_model() -> Option<String> {
    read_first_nonempty(&[
        "/sys/firmware/devicetree/base/model",
        "/sys/devices/virtual/dmi/id/product_name",
        "/sys/firmware/devicetree/model",
    ])
}

#[cfg(target_os = "android")]
fn native_device_model() -> Option<String> {
    use std::process::Command;
    let getprop = |key: &str| -> Option<String> {
        let output = Command::new("getprop").arg(key).output().ok()?;
        if !output.status.success() { return None; }
        let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
        if value.is_empty() { None } else { Some(value) }
    };
    let maker = getprop("ro.product.manufacturer");
    let model = getprop("ro.product.model").or_else(|| getprop("ro.product.device"))?;
    Some(match maker {
        Some(maker) if !model.to_lowercase().starts_with(&maker.to_lowercase()) => format!("{maker} {model}"),
        _ => model,
    })
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "ios", target_os = "linux", target_os = "android")))]
fn native_device_model() -> Option<String> { None }

fn os_display_name() -> String {
    System::long_os_version()
        .or_else(System::name)
        .unwrap_or_else(|| std::env::consts::OS.to_string())
}

fn select_primary_disk<'a>(disks: &'a Disks, anchor: Option<&Path>) -> Option<&'a sysinfo::Disk> {
    if let Some(path) = anchor {
        if let Some(disk) = disks.list().iter()
            .filter(|disk| path.starts_with(disk.mount_point()))
            .max_by_key(|disk| disk.mount_point().to_string_lossy().len()) {
            return Some(disk);
        }
    }
    disks.list().iter().max_by_key(|disk| disk.total_space())
}

#[tauri::command]
fn get_device_resources(app: tauri::AppHandle) -> DeviceResources {
    let mut system = System::new();
    system.refresh_memory();

    let total_memory = system.total_memory();
    let available_memory = system.available_memory();

    let disks = Disks::new_with_refreshed_list();
    let executable = std::env::current_exe().ok();
    let app_data = app.path().app_data_dir().ok();
    let anchor = app_data.as_deref().or(executable.as_deref());
    let disk = select_primary_disk(&disks, anchor);

    let (storage_total, storage_used, storage_available) = match disk {
        Some(disk) => {
            let total = disk.total_space();
            let available = disk.available_space().min(total);
            (format_gib(total), format_gib(total.saturating_sub(available)), format!("可用 {}", format_gib(available)))
        }
        None => ("系统未开放".into(), "系统未开放".into(), "系统未开放".into()),
    };

    let model = native_device_model().unwrap_or_else(|| "系统未开放型号信息".into());
    let ram_total = if total_memory > 0 { format_gib(total_memory) } else { "系统未开放".into() };
    let ram_available = if total_memory > 0 { format_gib(available_memory.min(total_memory)) } else { "系统未开放".into() };
    let status = if total_memory > 0 && disk.is_some() { "已读取".into() } else { "部分信息不可用".into() };

    DeviceResources {
        model,
        os: os_display_name(),
        os_version: System::os_version().unwrap_or_else(|| "系统未开放".into()),
        arch: architecture_label(),
        ram_total,
        ram_available,
        ram_available_note: "操作系统报告的当前可用内存；数值会随运行状态变化".into(),
        storage_total,
        storage_used,
        storage_available,
        status,
        note: "数据由本机原生系统接口读取，不上传到开发者服务器。存储容量显示应用所在的主要卷；受系统沙盒或权限限制时会如实显示系统未开放。".into(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct NetworkInfo {
    local_ipv4: Option<String>,
    local_ipv6: Option<String>,
    server_ips: Vec<String>,
    remote_peer_ip: Option<String>,
}
fn routed_local_ip_v4() -> Option<String> {
    let socket = UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0)).ok()?;
    // UDP connect selects the outbound interface; it does not send an application payload.
    socket.connect((Ipv4Addr::new(1, 1, 1, 1), 53)).ok()?;
    match socket.local_addr().ok()?.ip() { IpAddr::V4(ip) if !ip.is_unspecified() => Some(ip.to_string()), _ => None }
}
fn routed_local_ip_v6() -> Option<String> {
    let socket = UdpSocket::bind((Ipv6Addr::UNSPECIFIED, 0)).ok()?;
    socket.connect(("2606:4700:4700::1111", 53)).ok()?;
    match socket.local_addr().ok()?.ip() { IpAddr::V6(ip) if !ip.is_unspecified() => Some(ip.to_string()), _ => None }
}
#[tauri::command]
fn get_network_info(host: Option<String>, port: Option<u16>) -> NetworkInfo {
    let server_ips = host.as_deref().filter(|h| !h.trim().is_empty()).map(|h| {
        (h, port.unwrap_or(62031)).to_socket_addrs().map(|it| it.map(|a| a.ip().to_string()).collect::<Vec<_>>()).unwrap_or_default()
    }).unwrap_or_default();
    NetworkInfo { local_ipv4: routed_local_ip_v4(), local_ipv6: routed_local_ip_v6(), server_ips, remote_peer_ip: None }
}

mod release_feed;
mod updates;
mod shell;
mod link;
mod protocol;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = shell::install(builder);
    #[cfg(any(windows,target_os="macos"))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    builder.plugin(tauri_plugin_opener::init())
        .manage(updates::Updates::default())
        .manage(link::Session::default())
        .invoke_handler(tauri::generate_handler![
            updates::app_update_info, updates::check_app_update, updates::prepare_app_update, updates::install_app_update,
            sync_hosts, get_network_info, get_device_resources,
            lookup_radioid_user, lookup_brandmeister_profile,
            shell::shell_state, shell::set_autostart, shell::shell_action, shell::set_window_pinned,
            link::start_link, link::stop_link, link::store_secret
        ])
        .run(tauri::generate_context!()).expect("启动失败");
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn dmr(){assert_eq!(parse("DMR","# comment\nBM_Test 1 example.org pass 62031\nmalformed\n")[0].port,62031);}
    #[test] fn ysf(){assert_eq!(parse("YSF","1;TEST;desc;example.org;42000")[0].address,"example.org");}
    #[test] fn invalid(){assert!(parse("M17","bad,entry\nfoo,1,x,1,0").is_empty());}
    #[test] fn radioid_exact_record_parses() {
        let v: serde_json::Value = serde_json::json!({"results":[{"id":1234567,"callsign":"W1ABC","fname":"Jane","surname":"Doe","city":"Boston","state":"MA","country":"United States"}]});
        let p = parse_radioid_record(&v, "W1ABC").unwrap();
        assert_eq!(p.dmr_id, "1234567");
        assert_eq!(p.name, "Jane Doe");
        assert_eq!(p.qth, "Boston · MA · United States");
    }
    #[test] fn brandmeister_devices_parse_qth_without_using_gps() {
        let v: serde_json::Value = serde_json::json!([{"id":123456701,"callsign":"W1ABC","name":"W1ABC Hotspot","city":"Boston","state":"MA","country":"United States","lat":42.3,"lng":-71.0}]);
        let devices = parse_brandmeister_devices(&v, "W1ABC");
        assert_eq!(devices.len(), 1);
        assert_eq!(devices[0].qth, "Boston · MA · United States");
        assert!(!devices[0].qth.contains("42.3"));
    }
    #[test] fn radioid_refuses_near_match() {
        let v: serde_json::Value = serde_json::json!({"results":[{"id":1234567,"callsign":"W1ABCD"}]});
        assert!(parse_radioid_record(&v, "W1ABC").is_none());
    }
    #[test] fn bytes_are_gib(){assert_eq!(format_gib(1_073_741_824),"1.0 GB");}
    #[test] fn architecture_is_not_blank(){assert!(!architecture_label().trim().is_empty());}
}
