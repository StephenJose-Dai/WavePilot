use std::collections::HashMap;

// A volume can have several mount points. Never deduplicate by label or size.
#[cfg(windows)]
fn identity(d: &sysinfo::Disk) -> Option<String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
        fn GetVolumeNameForVolumeMountPointW(root: *const u16, name: *mut u16, size: u32) -> i32;
    }
    let mut root: Vec<u16> = d.mount_point().as_os_str().encode_wide().collect();
    if root.last() != Some(&92) {
        root.push(92);
    }
    root.push(0);
    let mut name = [0u16; 64];
    // The root is NUL-terminated and the output capacity is in wide characters.
    unsafe {
        if !matches!(GetDriveTypeW(root.as_ptr()), 2 | 3) {
            return None;
        }
        if GetVolumeNameForVolumeMountPointW(root.as_ptr(), name.as_mut_ptr(), 64) != 0 {
            return Some(String::from_utf16_lossy(&name));
        }
    }
    Some(d.mount_point().display().to_string())
}
#[cfg(unix)]
fn identity(d: &sysinfo::Disk) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let path = d.mount_point();
    let fs = d.file_system().to_string_lossy().to_ascii_lowercase();
    if matches!(
        fs.as_str(),
        "smbfs"
            | "cifs"
            | "nfs"
            | "nfs4"
            | "webdav"
            | "afpfs"
            | "tmpfs"
            | "devfs"
            | "ramfs"
            | "fuse.sshfs"
    ) {
        return None;
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    if fs == "apfs" {
        // APFS volume names disk3s1 and disk3s5s1 share container disk3.
        use std::os::unix::ffi::OsStrExt;
        let mount = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
        // statfs exposes the BSD source device, unlike a user-chosen volume label.
        let mut stats = std::mem::MaybeUninit::<libc::statfs>::uninit();
        let name = unsafe {
            if libc::statfs(mount.as_ptr(), stats.as_mut_ptr()) == 0 {
                let data = stats.assume_init();
                std::ffi::CStr::from_ptr(data.f_mntfromname.as_ptr())
                    .to_string_lossy()
                    .into_owned()
            } else {
                String::new()
            }
        };
        if let Some(dev) = name.rsplit('/').next().and_then(|s| s.strip_prefix("disk")) {
            let digits: String = dev.chars().take_while(char::is_ascii_digit).collect();
            if !digits.is_empty() {
                return Some(format!("apfs:{digits}"));
            }
        }
        if path.starts_with("/System/Volumes") {
            return Some("mount:/".into());
        }
        if path == std::path::Path::new("/") {
            return Some("mount:/".into());
        }
    }
    Some(
        std::fs::metadata(path)
            .map(|m| format!("dev:{}", m.dev()))
            .unwrap_or_else(|_| path.display().to_string()),
    )
}
fn aggregate(rows: impl Iterator<Item = (String, u64, u64)>) -> (u64, u64, usize) {
    let mut unique = HashMap::<String, (u64, u64)>::new();
    for (key, total, free) in rows {
        if total == 0 {
            continue;
        }
        let e = unique.entry(key).or_insert((total, free));
        e.0 = e.0.max(total);
        e.1 = e.1.min(free);
    }
    unique
        .values()
        .fold((0u64, 0u64, 0), |(t, f, n), &(size, free)| {
            (
                t.saturating_add(size),
                f.saturating_add(free.min(size)),
                n + 1,
            )
        })
}
pub fn summarize(disks: &sysinfo::Disks) -> (u64, u64, usize) {
    aggregate(
        disks
            .list()
            .iter()
            .filter_map(|d| Some((identity(d)?, d.total_space(), d.available_space()))),
    )
}
#[test]
fn separate_partitions_and_aliases() {
    assert_eq!(
        aggregate(
            [
                ("ssd".into(), 100, 30),
                ("hdd-a".into(), 500, 60),
                ("hdd-b".into(), 500, 60),
                ("ssd".into(), 100, 30)
            ]
            .into_iter()
        ),
        (1100, 150, 3)
    );
}
