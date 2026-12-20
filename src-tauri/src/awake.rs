// Keep the CPU awake only during the lifetime of a link. Permit screen lock,
// manual sleep and explicit shutdown. No daemon survives the client.
#[cfg(windows)]
#[link(name = "kernel32")]
extern "system" {
    fn SetThreadExecutionState(es: u32) -> u32;
}
pub struct Awake {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    child: Option<std::process::Child>,
}
impl Awake {
    pub fn new() -> Self {
        #[cfg(windows)]
        unsafe {
            SetThreadExecutionState(0x80000001);
        }
        #[cfg(target_os = "macos")]
        let child = std::process::Command::new("/usr/bin/caffeinate")
            .args(["-i", "-w", &std::process::id().to_string()])
            .spawn()
            .ok();
        #[cfg(target_os = "linux")]
        let child = std::process::Command::new("/usr/bin/systemd-inhibit")
            .args([
                "--what=idle",
                "--who=WavePilot",
                "--why=Radio reception",
                "--mode=block",
                "/bin/cat",
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .spawn()
            .ok();
        #[cfg(target_os = "ios")]
        crate::access_apple::playback(true);
        Self {
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            child,
        }
    }
}
impl Drop for Awake {
    fn drop(&mut self) {
        #[cfg(windows)]
        unsafe {
            SetThreadExecutionState(0x80000000);
        }
        #[cfg(target_os = "macos")]
        if let Some(child) = self.child.as_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        #[cfg(target_os = "linux")]
        if let Some(child) = self.child.as_mut() {
            child.stdin.take();
            let _ = child.wait();
        }
        #[cfg(target_os = "ios")]
        crate::access_apple::playback(false);
    }
}
