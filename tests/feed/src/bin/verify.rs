//! Exercise the client on every release asset before granting the release step a token.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde_json::Value;
use std::{env, fs, path::Path};
use wavepilot_feed_tests::{evaluate, normalize};

fn decode(s: &str) -> String {
    String::from_utf8(STANDARD.decode(s.trim()).expect("bad base64")).expect("invalid text")
}
fn main() {
    let dir = Path::new("out");
    let manifest: Value =
        serde_json::from_slice(&fs::read(dir.join("latest.json")).unwrap()).unwrap();
    let repo = env::var("GITHUB_REPOSITORY").unwrap();
    let display = env::var("WP_VERSION").unwrap();
    let version = normalize(&display).unwrap();
    assert_eq!(manifest["displayVersion"], display);
    let key = env::var("WP_PUBLIC_KEY").unwrap_or_default();
    let public = (!key.trim().is_empty())
        .then(|| PublicKey::decode(&decode(&key)).expect("invalid public key"));
    let downloads = manifest["downloads"].as_object().unwrap();
    let ipad = env::var("INCLUDE_IPAD").as_deref() == Ok("true");
    let iphone = env::var("INCLUDE_IPHONE").as_deref() == Ok("true");
    assert_eq!(
        downloads.len(),
        18 + (if std::env::var("INCLUDE_LINUX").as_deref() == Ok("false") {
            0
        } else {
            8 + 4 * usize::from(env::var("INCLUDE_APPIMAGE").as_deref() != Ok("false"))
                + 2 * usize::from(env::var("INCLUDE_LINGLONG").as_deref() != Ok("false"))
        }) + usize::from(ipad)
            + usize::from(iphone)
    );
    assert_eq!(downloads.contains_key("iphone-arm64"), iphone);
    let adhoc = env::var("IOS_SIGNED").as_deref() == Ok("true");
    assert_eq!(
        manifest["appleSigning"],
        if adhoc { "ad-hoc" } else { "unsigned" }
    );
    assert_eq!(downloads.contains_key("ipad-arm64"), ipad);
    for (target, file) in downloads {
        let offer = evaluate(
            &manifest,
            &repo,
            target,
            &Version::new(0, 0, 0),
            public.is_some(),
        )
        .expect("client rejected manifest");
        assert_eq!(offer["status"], "new");
        assert_eq!(offer["version"], version.to_string());
        assert!(dir.join(file.as_str().unwrap()).is_file());
        let current = evaluate(&manifest, &repo, target, &version, public.is_some()).unwrap();
        assert_eq!(current["status"], "current");
        if let Some(key) = &public {
            if target.starts_with("darwin-") || target.starts_with("windows-") {
                assert_eq!(offer["action"], "install");
                let sig = Signature::decode(&decode(
                    manifest["platforms"][target]["signature"].as_str().unwrap(),
                ))
                .unwrap();
                let name = offer["url"].as_str().unwrap().rsplit('/').next().unwrap();
                let package = fs::read(dir.join(name)).unwrap();
                key.verify(&package, &sig, true)
                    .expect("updater signature mismatch");
                assert!(sig
                    .trusted_comment()
                    .ends_with(&format!("\tversion:{version}")));
            }
        }
        println!("Validated {target} for {version}");
    }
}
