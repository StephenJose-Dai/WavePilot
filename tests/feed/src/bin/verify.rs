//! Exercise the client on every release asset before granting the release step a token.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use sha2::{Digest, Sha256};
use serde_json::Value;
use std::{collections::BTreeSet, env, fs, path::Path};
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
    // Check identities, including compatibility packages. One universal DMG
    // serves two update targets, so counting files is insufficient.
    let enabled = |name: &str, default: bool| env::var(name).map_or(default, |v| v == "true");
    let mut expected: BTreeSet<String> = [
        "windows-i686",
        "windows-x86_64",
        "windows-aarch64",
        "darwin-x86_64",
        "darwin-aarch64",
        "portable-x86",
        "portable-x64",
        "portable-arm64",
        "harmony-phone",
        "harmony-pad",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    for kind in ["android", "androidpad"] {
        for abi in ["armeabi-v7a", "arm64-v8a", "x86", "x86_64", "universal"] {
            expected.insert(format!("{kind}-{abi}"));
        }
    }
    for kind in ["ipad", "iphone"] {
        if enabled(&format!("INCLUDE_{}", kind.to_uppercase()), false) {
            expected.insert(format!("{kind}-arm64"));
        }
    }
    if enabled("INCLUDE_LINUX", true) {
        for arch in ["x86", "x64", "armv7", "arm64"] {
            for ext in ["deb", "rpm", "appimage", "uab"] {
                if ext == "appimage" && !enabled("INCLUDE_APPIMAGE", true) {
                    continue;
                }
                if ext == "uab"
                    && (!matches!(arch, "x64" | "arm64") || !enabled("INCLUDE_LINGLONG", true))
                {
                    continue;
                }
                expected.insert(format!("linux-{arch}-{ext}"));
            }
        }
    }
    let actual: BTreeSet<_> = downloads.keys().cloned().collect();
    assert_eq!(
        actual, expected,
        "release download targets do not match the selected platforms"
    );
    let adhoc = env::var("IOS_SIGNED").as_deref() == Ok("true");
    assert_eq!(
        manifest["appleSigning"],
        if adhoc { "ad-hoc" } else { "unsigned" }
    );
    for (name, meta) in manifest["artifacts"].as_object().expect("no file checksums") {
        let path = dir.join(name);
        assert_eq!(path.parent(), Some(dir));
        let mut package = fs::File::open(&path).unwrap();
        assert_eq!(meta["size"], package.metadata().unwrap().len());
        let mut hash = Sha256::new();
        std::io::copy(&mut package, &mut hash).unwrap();
        assert_eq!(meta["sha256"], format!("{:x}", hash.finalize()));
    }
    for (target, file) in downloads {
        assert!(manifest["artifacts"][file.as_str().unwrap()].is_object());
        let offer = evaluate(
            &manifest,
            &repo,
            target,
            &Version::new(0, 0, 0),
            public.is_some(),
        )
        .expect("client rejected manifest");
        assert_eq!(offer["status"], "new");
        assert!(offer["size"].is_u64() && offer["sha256"].is_string());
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
        // Check the interactive DMG with the same trust root as the legacy archive.
        if let Some(key) = public.as_ref().filter(|_| target.starts_with("darwin-")) {
            let mut interactive = manifest.clone();
            interactive["platforms"][target] = manifest["macInstaller"].clone();
            let offer = evaluate(&interactive, &repo, target, &Version::new(0, 0, 0), true)
                .expect("client rejected signed DMG");
            let name = file.as_str().unwrap();
            assert!(offer["url"].as_str().unwrap().ends_with(&format!("/{name}")));
            let sig = Signature::decode(&decode(manifest["macInstaller"]["signature"].as_str().unwrap()))
                .expect("invalid DMG signature");
            key.verify(&fs::read(dir.join(name)).unwrap(), &sig, true)
                .expect("DMG signature mismatch");
            assert!(sig.trusted_comment().ends_with(&format!("\tversion:{version}")));
        }
        println!("Validated {target} for {version}");
    }
}
