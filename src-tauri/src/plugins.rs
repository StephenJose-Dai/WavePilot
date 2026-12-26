// External artifacts are inert backups. Never load a downloaded shared library.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    env::consts::{ARCH, OS},
    time::Duration,
};
use tauri::Manager;
fn compatible(b: &[u8]) -> bool {
    if b.len() < 1024 {
        return false;
    }
    let word = |n: usize| u16::from_le_bytes([b[n], b[n + 1]]);
    match OS {
        "windows" if b.starts_with(b"MZ") => {
            let p = u32::from_le_bytes(b[60..64].try_into().unwrap()) as usize;
            p <= b.len() - 24
                && &b[p..p + 4] == b"PE\0\0"
                && word(p + 22) & 0x2000 != 0
                && matches!(
                    (ARCH, word(p + 4)),
                    ("x86", 332) | ("x86_64", 34404) | ("aarch64", 43620)
                )
        }
        "linux" | "android" => {
            b.starts_with(b"\x7fELF")
                && b[5] == 1
                && word(16) == 3
                && matches!(
                    (ARCH, b[4], word(18)),
                    ("aarch64", 2, 183) | ("arm", 1, 40) | ("x86_64", 2, 62) | ("x86", 1, 3)
                )
        }
        "macos" => {
            b.starts_with(&[207, 250, 237, 254])
                && matches!((ARCH, b[4]), ("x86_64", 7) | ("aarch64", 12))
                && matches!(b[12], 6 | 8)
        }
        _ => false,
    }
}
async fn fetch(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, String> {
    let mut response = client.get(url).send().await.map_err(|_| "HTTPS 连接失败")?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| "下载中断")? {
        if bytes.len() + chunk.len() > 16 * 1024 * 1024 {
            return Err("文件超出 16 MiB".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if !compatible(&bytes) {
        return Err("文件格式或架构不匹配".into());
    }
    Ok(bytes)
}
#[tauri::command]
pub async fn plugin_backup(
    app: tauri::AppHandle,
    source: String,
    custom: String,
) -> Result<Value, String> {
    let os = match OS {
        "windows" => "winnt",
        "macos" => "darwin",
        "linux" | "android" => OS,
        _ => return Err("此系统仅支持内置声码器".into()),
    };
    let arch = match ARCH {
        "x86" => "i386",
        "aarch64" => "arm64",
        _ => ARCH,
    };
    let asset = format!("vocoder_plugin.{os}.{arch}");
    let catalog: Value = serde_json::from_str(include_str!("../../plugins/sources.json"))
        .map_err(|_| "插件目录损坏")?;
    let mut urls = vec![];
    if source == "custom" {
        let u = reqwest::Url::parse(custom.trim())
            .map_err(|_| "请填写完整 HTTPS 文件地址，目录请以 / 结尾")?;
        if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() {
            return Err("仅接受无账号密码的 HTTPS 地址".into());
        }
        urls.push(if u.path().ends_with('/') {
            u.join(&asset).map_err(|_| "目录无效")?.to_string()
        } else {
            u.to_string()
        });
    } else {
        let mut keys = vec![source.as_str()];
        if source == "pizzanbeer" {
            keys.extend(
                catalog["fallbackOrder"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str),
            );
        }
        for k in keys {
            let entry = &catalog["sources"][k];
            if let Some(files) = entry["directFiles"].as_array() {
                if !files.iter().any(|f| f.as_str() == Some(&asset)) {
                    continue;
                }
            }
            for base in entry["directoryCandidates"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                urls.push(format!(
                    "{}{asset}",
                    base.replacen("http://", "https://", 1)
                ));
            }
        }
    }
    let client = crate::proxy::client().await?
        .https_only(true)
        .timeout(Duration::from_secs(8))
        .user_agent("WavePilot")
        .build()
        .map_err(|_| "HTTPS 初始化失败")?;
    let mut errors = vec![];
    for url in urls {
        match fetch(&client, &url).await {
            Ok(bytes) => {
                let hash = format!("{:x}", Sha256::digest(&bytes));
                let dir = app
                    .path()
                    .app_local_data_dir()
                    .map_err(|_| "无法获取目录")?
                    .join("PluginBackups");
                std::fs::create_dir_all(&dir).map_err(|_| "无法创建备份目录")?;
                let path = dir.join(format!("{asset}-{hash}.bin"));
                use std::io::Write;
                match std::fs::File::create_new(&path) {
                    Ok(mut f) => {
                        if f.write_all(&bytes).and_then(|_| f.sync_all()).is_err() {
                            drop(f);
                            let _ = std::fs::remove_file(&path);
                            return Err("写入失败".into());
                        }
                    }
                    Err(e)
                        if e.kind() == std::io::ErrorKind::AlreadyExists
                            && std::fs::read(&path).is_ok_and(|b| b == bytes) => {}
                    Err(_) => return Err("备份文件冲突或无写入权限".into()),
                }
                return Ok(json!({"path":path,"sha256":hash}));
            }
            Err(e) => errors.push(e),
        }
    }
    Err(format!(
        "{asset} 没有可用的 HTTPS 备份（尝试 {} 次，{}），内置语音不受影响",
        errors.len(),
        errors.last().map(String::as_str).unwrap_or("无匹配来源")
    ))
}
