use semver::Version;
use serde_json::{json, Value};

pub fn normalize(label: &str) -> Result<Version, String> {
    let text = label
        .strip_prefix('v')
        .or_else(|| label.strip_prefix('V'))
        .unwrap_or(label);
    let parts: Vec<_> = text.split('.').collect();
    let err = || "无效的发行版本号".to_string();
    if parts.len() == 4 {
        if !parts
            .iter()
            .zip([2, 2, 2, 4])
            .all(|(v, len)| v.len() == len && v.bytes().all(|b| b.is_ascii_digit()))
        {
            return Err(err());
        }
        let a: Vec<u64> = parts.iter().map(|v| v.parse().unwrap()).collect();
        let max = match a[1] {
            1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
            4 | 6 | 9 | 11 => 30,
            2 if a[0] % 4 == 0 => 29,
            2 => 28,
            _ => 0,
        };
        if a[2] == 0 || a[2] > max || a[3] / 100 > 23 || a[3] % 100 > 59 {
            return Err(err());
        }
        return Ok(Version::new(a[0], a[1] * 100 + a[2], a[3]));
    }
    let v = Version::parse(text).map_err(|_| err())?;
    if v == Version::new(0, 0, 0)
        || !v.pre.is_empty()
        || !v.build.is_empty()
        || v.major > 99
        || v.minor >= 2000
        || v.patch >= 10000
    {
        return Err(err());
    }
    Ok(v)
}

pub fn platform(os: &str, arch: &str, variant: &str) -> String {
    let abi = match arch {
        "arm" => "armeabi-v7a",
        "aarch64" => "arm64-v8a",
        v => v,
    };
    let cpu = match arch {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "arm" => "armv7",
        other => other,
    };
    match os {
        "windows" if variant == "portable" => format!("portable-{cpu}"),
        "linux" => format!(
            "linux-{cpu}-{}",
            match variant {
                "rpm" | "appimage" | "uab" => variant,
                _ => "deb",
            }
        ),
        "windows" => format!("windows-{}", if arch == "x86" { "i686" } else { arch }),
        "macos" => format!("darwin-{arch}"),
        "ios" => {
            if variant == "ipad" {
                "ipad-arm64".into()
            } else {
                "iphone-arm64".into()
            }
        }
        "android" => format!(
            "{}-{abi}",
            if variant == "androidpad" {
                "androidpad"
            } else {
                "android"
            }
        ),
        _ => "other".into(),
    }
}
pub fn validate_repo(s: &str) -> bool {
    let parts: Vec<_> = s.split('/').collect();
    parts.len() == 2
        && parts.iter().all(|p| {
            !p.is_empty()
                && p.len() <= 100
                && *p != "."
                && *p != ".."
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
}
pub fn evaluate(
    data: &Value,
    repo: &str,
    key: &str,
    current: &Version,
    signed: bool,
) -> Result<Value, String> {
    if !validate_repo(repo) {
        return Err("未配置 GitHub 仓库".into());
    }
    let manual = data.get("tag_name").is_some();
    let label = if manual {
        if data["draft"] != false || data["prerelease"] != false {
            return Err("此条目不适用于自动更新".into());
        }
        data["tag_name"].as_str().unwrap_or("")
    } else {
        if data["schema"] != 1 || data["repository"] != repo {
            return Err("更新源与当前仓库不匹配".into());
        }
        data["displayVersion"].as_str().unwrap_or("")
    };
    let v = normalize(label)?;
    if !manual && data["version"] != v.to_string() {
        return Err("更新清单版本不一致".into());
    }
    if &v <= current {
        return Ok(json!({"status":"current","latest":label}));
    }
    let notes = data[if manual { "body" } else { "notes" }]
        .as_str()
        .unwrap_or("")
        .chars()
        .take(1600)
        .collect::<String>();
    let tag = if manual {
        label.to_owned()
    } else {
        format!("v{label}")
    };
    let base = format!("https://github.com/{repo}/releases");
    let label = label.strip_prefix(['v', 'V']).unwrap_or(label);
    let assets = data["assets"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut apple = data["appleSigning"].clone();
    if manual && matches!(key, "ipad-arm64" | "iphone-arm64") {
        apple = json!(if assets.iter().any(|a| a["name"]
            .as_str()
            .is_some_and(|n| n.ends_with(&format!("-Unsigned-{label}.ipa"))))
        {
            "unsigned"
        } else {
            "ad-hoc"
        });
    }
    let expected_file = match key {
        "portable-x64" | "portable-x86" | "portable-arm64" => {
            format!("WavePilot-Windows-Portable-{}-{label}.zip", &key[9..])
        }
        name if name.starts_with("linux-") => {
            let (cpu, ext) = name[6..].split_once('-').ok_or("未知 Linux 软件包")?;
            if !matches!(cpu, "x64" | "x86" | "armv7" | "arm64")
                || !matches!(ext, "deb" | "rpm" | "appimage" | "uab")
                || (ext == "uab" && !matches!(cpu, "x64" | "arm64"))
            {
                return Err("未知 Linux 软件包".into());
            }
            let ext = if ext == "appimage" { "AppImage" } else { ext };
            format!("WavePilot-Linux-{cpu}-{label}.{ext}")
        }
        "harmony-phone" => format!("WavePilot-HarmonyOS-APKCompat-Phone-{label}.apk"),
        "harmony-pad" => format!("WavePilot-HarmonyOS-APKCompat-Pad-{label}.apk"),
        "windows-i686" => format!("WavePilot-Windows-x86-{label}.exe"),
        "windows-x86_64" => format!("WavePilot-Windows-x64-{label}.exe"),
        "windows-aarch64" => format!("WavePilot-Windows-arm64-{label}.exe"),
        "darwin-x86_64" | "darwin-aarch64" => format!("WavePilot-macOS-universal-{label}.dmg"),
        "ipad-arm64" | "iphone-arm64" => {
            let name = if key == "ipad-arm64" {
                "iPad"
            } else {
                "iPhone"
            };
            let marker = match apple.as_str() {
                Some("unsigned") => "-Unsigned",
                Some("ad-hoc") | None => "",
                _ => return Err("未知的 Apple 签名类型".into()),
            };
            format!("WavePilot-{name}-arm64{marker}-{label}.ipa")
        }
        _ => {
            let (flavor, abi) = key.split_once('-').ok_or("未知设备")?;
            let product = match flavor {
                "android" => "Android",
                "androidpad" => "AndroidPad",
                _ => return Err("未知设备".into()),
            };
            if !matches!(
                abi,
                "x86" | "x86_64" | "arm64-v8a" | "armeabi-v7a" | "universal"
            ) {
                return Err("未知架构".into());
            }
            format!("WavePilot-{product}-{abi}-{label}.apk")
        }
    };
    let mut name = expected_file;
    let mut action = "download";
    let mut size = Value::Null;
    let mut sha = Value::Null;
    if manual {
        let Some(asset) = assets.iter().find(|a| a["name"] == name) else {
            return Ok(json!({"status":"unavailable","latest":label}));
        };
        size = asset["size"].clone();
        if let Some(hex) = asset["digest"]
            .as_str()
            .and_then(|s| s.strip_prefix("sha256:"))
        {
            sha = json!(hex);
        }
    } else {
        let Some(file) = data["downloads"][key].as_str() else {
            return Ok(json!({"status":"unavailable","latest":label}));
        };
        if file != name {
            return Err("更新包与平台、架构或版本不匹配".into());
        }
    }
    if signed && (key.starts_with("windows-") || key.starts_with("darwin-")) {
        let target = &data["platforms"][key];
        if let Some(stem) = name.strip_suffix(".dmg") {
            if target["url"] != format!("{base}/download/{tag}/{name}") {
                name = format!("{stem}.app.tar.gz");
            }
        }
        if manual
            || target["url"] != format!("{base}/download/{tag}/{name}")
            || target["signature"].as_str().unwrap_or("").trim().is_empty()
        {
            return Err("新版缺少对应平台的有效签名清单，已停止更新".into());
        }
        action = "install";
    }
    if !manual {
        let asset = &data["artifacts"][&name];
        size = asset["size"].clone();
        sha = asset["sha256"].clone();
    }
    if !sha.is_null() && !sha.as_str().is_some_and(valid_digest) {
        return Err("更新包校验信息无效".into());
    }
    if !size.is_null() && !size.as_u64().is_some_and(|n| n > 0 && n < 1 << 31) {
        return Err("更新包大小无效".into());
    }
    let url = format!("{base}/download/{tag}/{name}");
    Ok(
        json!({"status":"new","latest":label,"version":v.to_string(),"action":action,
        "file":name,"url":url,"notes":notes,"platform":key,"appleSigning":apple,"size":size,"sha256":sha}),
    )
}
fn valid_digest(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit())
}
pub fn digest_for(sums: &str, file: &str) -> Result<String, String> {
    let mut matches = sums
        .lines()
        .filter_map(|line| line.split_once("  "))
        .filter(|(hash, name)| *name == file && valid_digest(hash));
    let (hash, _) = matches.next().ok_or("更新包缺少 SHA-256 校验值")?;
    if matches.next().is_some() {
        return Err("存在重复的更新包校验值".into());
    }
    Ok(hash.to_ascii_lowercase())
}
#[cfg(test)]
mod tests {
    use super::*;
    const REPO: &str = "example/WavePilot";
    fn sample() -> Value {
        json!({"schema":1,"repository":REPO,"displayVersion":"26.12.13.0001",
          "version":"26.1213.1","downloads":{"windows-i686":"WavePilot-Windows-x86-26.12.13.0001.exe",
          "androidpad-x86_64":"WavePilot-AndroidPad-x86_64-26.12.13.0001.apk",
          "ipad-arm64":"WavePilot-iPad-arm64-26.12.13.0001.ipa"}})
    }
    #[test]
    fn calendar_and_semver() {
        assert!(normalize("26.12.13.0001").unwrap() > normalize("26.12.12.2359").unwrap());
        assert!(normalize("v1.10.0").unwrap() > normalize("1.9.9").unwrap());
        for s in [
            "v1.0.0-rc",
            "26.02.29.1315",
            "26.13.01.0000",
            "26.12.31.2360",
            "xyz",
            "../1.2",
        ] {
            assert!(normalize(s).is_err());
        }
    }
    #[test]
    fn routing() {
        assert_eq!(platform("linux", "aarch64", "uab"), "linux-arm64-uab");
        assert_eq!(platform("linux", "arm", "appimage"), "linux-armv7-appimage");
        assert_eq!(platform("windows", "x86", "desktop"), "windows-i686");
        assert_eq!(platform("macos", "aarch64", "desktop"), "darwin-aarch64");
        assert_eq!(platform("android", "arm", "android"), "android-armeabi-v7a");
        assert_eq!(
            platform("android", "x86_64", "androidpad"),
            "androidpad-x86_64"
        );
        let current = normalize("26.12.12.2231").unwrap();
        let check = |k| evaluate(&sample(), REPO, k, &current, false).unwrap();
        assert_eq!(check("androidpad-x86_64")["action"], "download");
        assert_eq!(check("ipad-arm64")["action"], "download");
        assert_eq!(check("android-x86")["status"], "unavailable");
    }
    #[test]
    fn apple_device_and_signing() {
        assert_eq!(platform("ios", "aarch64", "iphone"), "iphone-arm64");
        assert_eq!(platform("ios", "aarch64", "ipad"), "ipad-arm64");
        let mut data = sample();
        data["appleSigning"] = json!("unsigned");
        let current = Version::new(1, 0, 0);
        assert!(evaluate(&data, REPO, "ipad-arm64", &current, false).is_err());
        data["downloads"]["iphone-arm64"] =
            json!("WavePilot-iPhone-arm64-Unsigned-26.12.13.0001.ipa");
        let offer = evaluate(&data, REPO, "iphone-arm64", &current, false).unwrap();
        assert_eq!(offer["action"], "download");
        assert_eq!(offer["appleSigning"], "unsigned");
        assert!(offer["url"].as_str().unwrap().ends_with(
            "/download/v26.12.13.0001/WavePilot-iPhone-arm64-Unsigned-26.12.13.0001.ipa"
        ));
    }
    #[test]
    fn signed_macos_interactive_and_legacy_packages() {
        let current = normalize("26.12.12.2231").unwrap();
        for target in ["darwin-x86_64", "darwin-aarch64"] {
            let mut data = sample();
            let stem = "WavePilot-macOS-universal-26.12.13.0001";
            data["downloads"][target] = json!(format!("{stem}.dmg"));
            for ext in ["dmg", "app.tar.gz"] {
                let name = format!("{stem}.{ext}");
                let url = format!("https://github.com/{REPO}/releases/download/v26.12.13.0001/{name}");
                data["platforms"][target] = json!({"url":url,"signature":"placeholder"});
                let offer = evaluate(&data, REPO, target, &current, true).unwrap();
                assert_eq!(offer["url"], url);
                assert_eq!(offer["action"], "install");
                data["platforms"][target]["signature"] = json!("");
                assert!(evaluate(&data, REPO, target, &current, true).is_err());
            }
        }
    }
    #[test]
    fn verification() {
        let mut data = sample();
        let key = "windows-i686";
        let current = normalize("26.12.12.2231").unwrap();
        assert!(evaluate(&data, REPO, key, &current, true).is_err());
        let link = evaluate(&data, REPO, key, &current, false).unwrap();
        data["platforms"][key] = json!({"url":link["url"],"signature":"placeholder"});
        assert_eq!(
            evaluate(&data, REPO, key, &current, true).unwrap()["action"],
            "install"
        );
        data["platforms"][key]["url"] = json!("https://example.org/replaced.exe");
        assert!(evaluate(&data, REPO, key, &current, true).is_err());
        data["downloads"][key] = json!("WavePilot-Windows-x64-26.12.13.0001.exe");
        assert!(evaluate(&data, REPO, key, &current, false).is_err());
        data["downloads"][key] = json!("../a.exe");
        assert!(evaluate(&data, REPO, key, &current, false).is_err());
        assert!(evaluate(&sample(), "other/repo", key, &current, false).is_err());
    }
    #[test]
    fn stable_only() {
        for label in ["26.12.13.0001", "26.12.14.0001"] {
            assert_eq!(
                evaluate(
                    &sample(),
                    REPO,
                    "windows-i686",
                    &normalize(label).unwrap(),
                    true
                )
                .unwrap()["status"],
                "current"
            );
        }
        let mut manual = json!({"tag_name":"v2.0.0","draft":false,"prerelease":false});
        let old = Version::new(1, 0, 0);
        assert_eq!(
            evaluate(&manual, REPO, "windows-i686", &old, true).unwrap()["status"],
            "unavailable"
        );
        manual["prerelease"] = json!(true);
        assert!(evaluate(&manual, REPO, "windows-i686", &old, true).is_err());
    }
}

#[cfg(test)]
mod artifacts {
    use super::*;
    #[test]
    fn exact_artifact_only() {
        let file = "WavePilot-Windows-x64-27.01.01.0102.exe";
        let hash = "ab".repeat(32);
        let manual = json!({"tag_name":"v27.01.01.0102","draft":false,"prerelease":false,"assets":[
            {"name":file,"browser_download_url":"https://example.invalid/other.exe","digest":format!("sha256:{hash}"),"size":123}]});
        let v = Version::new(1, 0, 0);
        let check = |k, sign| evaluate(&manual, "owner/repo", k, &v, sign);
        let item = check("windows-x86_64", false).unwrap();
        assert_eq!(
            item["url"],
            format!("https://github.com/owner/repo/releases/download/v27.01.01.0102/{file}")
        );
        assert_eq!(item["size"], 123);
        assert_eq!(item["sha256"], hash);
        assert!(check("windows-x86_64", true).is_err());
        assert_eq!(
            check("windows-aarch64", false).unwrap()["status"],
            "unavailable"
        );
        let line = format!("{hash}  {file}\n");
        assert_eq!(digest_for(&line, file).unwrap(), hash);
        assert!(digest_for(&line.repeat(2), file).is_err());
        assert!(digest_for(&line, "unrelated.exe").is_err());
    }
}
