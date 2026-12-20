#[path = "../../../src-tauri/src/update_file.rs"]
mod update_file;
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf};
use update_file::{export_package, verify_file, Download};

struct Temp(PathBuf);
impl Temp {
    fn new(id: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "wp-{}-{id}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn verified_stream_export_and_tamper() {
    let tmp = Temp::new("stream");
    let dest = tmp.0.join("wp-7-WavePilot-x64.exe");
    let body = vec![42; 1024 * 1024 + 1];
    let digest = format!("{:x}", Sha256::digest(&body));
    let mut d = Download::new(&dest, Some(body.len() as u64), None).unwrap();
    for data in body.chunks(2137) {
        d.append(data).unwrap();
    }
    assert!(!dest.exists());
    d.finish(&digest, |p| {
        assert_eq!(fs::read(p).unwrap(), body);
        Ok(())
    })
    .unwrap();
    verify_file(&dest, &digest).unwrap();
    let saved = export_package(&tmp.0, &dest, &digest).unwrap();
    assert_eq!(saved, tmp.0.join("WavePilot-x64.exe"));
    let second = export_package(&tmp.0, &dest, &digest).unwrap();
    assert_ne!(saved, second);
    fs::write(&dest, b"edited").unwrap();
    assert!(verify_file(&dest, &digest).is_err());
    assert!(export_package(&tmp.0, &dest, &digest).is_err());
    assert!(!tmp.0.join("2-WavePilot-x64.exe").exists());
    assert_eq!(fs::read(&saved).unwrap(), body);
}
#[test]
fn cancelled_short_oversize_corrupt_and_untrusted_are_never_published() {
    let tmp = Temp::new("errors");
    let dest = tmp.0.join("wp-1-WavePilot.apk");
    let digest = format!("{:x}", Sha256::digest(b"abc"));
    assert!(Download::new(&dest, Some(3), Some(4)).is_err());
    for case in 0..5 {
        let mut d = Download::new(&dest, Some(3), None).unwrap();
        d.append(b"a").unwrap();
        match case {
            0 => drop(d),
            1 => assert!(d.finish(&digest, |_| Ok(())).is_err()),
            2 => {
                assert!(d.append(b"bcd").is_err());
                drop(d);
            }
            3 => {
                d.append(b"bb").unwrap();
                assert!(d.finish(&digest, |_| Ok(())).is_err());
            }
            _ => {
                d.append(b"bc").unwrap();
                assert!(d.finish(&digest, |_| Err("signature".into())).is_err());
            }
        }
        assert!(!dest.exists() && !dest.with_extension("part").exists());
    }
}
