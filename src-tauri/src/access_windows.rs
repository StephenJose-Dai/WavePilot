use windows::{
    core::HSTRING,
    Devices::{
        Enumeration::{DeviceAccessInformation, DeviceAccessStatus, DeviceClass},
        Geolocation::{
            Geocoordinate, GeolocationAccessStatus, Geolocator, PositionAccuracy,
            PositionChangedEventArgs, PositionSource,
        },
    },
    Foundation::{IReference, PropertyValue, TimeSpan, TypedEventHandler},
    Security::Authorization::AppCapabilityAccess::{
        AppCapability, AppCapabilityAccessStatus as Access,
    },
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};

// A remote session is not evidence that an individual fix was redirected.
// On older Windows builds IsRemoteSource may be unavailable. Fail closed in RDP.
pub fn remote_session() -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_REMOTESESSION};
    use windows::{
        core::PWSTR,
        Win32::System::RemoteDesktop::{
            WTSClientProtocolType, WTSFreeMemory, WTSQuerySessionInformationW, WTS_CURRENT_SESSION,
        },
    };
    // RemoteFX and a console reconnected via RDP can confuse SM_REMOTESESSION.
    // Ask for the protocol of this session, not the active console user's session.
    unsafe {
        let mut data = PWSTR::null();
        let mut bytes = 0;
        if WTSQuerySessionInformationW(
            None,
            WTS_CURRENT_SESSION,
            WTSClientProtocolType,
            &mut data,
            &mut bytes,
        )
        .is_ok()
            && !data.is_null()
        {
            let remote = bytes >= 2 && data.0.read_unaligned() != 0;
            WTSFreeMemory(data.0.cast());
            if remote {
                return true;
            }
        }
        GetSystemMetrics(SM_REMOTESESSION) != 0
    }
}

fn local_source(remote: Option<bool>, session: bool) -> bool {
    match remote {
        Some(value) => !value,
        None => !session,
    }
}

// Begin system prompts on the foreground UI thread. Only the worker waits.
pub type Pending = Box<dyn FnOnce() -> Result<serde_json::Value, String> + Send>;

pub fn begin(kind: &str, request: bool) -> Pending {
    if kind == "location" {
        let op = request.then(Geolocator::RequestAccessAsync);
        return Box::new(move || {
            if let Some(pending) = op {
                match pending.and_then(|p| p.join()) {
                    Ok(GeolocationAccessStatus::Allowed) => (),
                    Ok(_) => return Err("denied".into()),
                    Err(e) => return Err(classify(e)),
                }
            }
            match position() {
                Ok(v) => Ok(v),
                Err(e) if remote_session() && classify(e.clone()) != "denied" && request => {
                    Ok(serde_json::json!({"hostStatus":"unavailable","remoteSession":true}))
                }
                Err(e) => Err(classify(e)),
            }
        });
    }
    let cap = AppCapability::Create(&HSTRING::from("microphone")).ok();
    let state = cap.as_ref().and_then(|c| c.CheckAccess().ok());
    let op = if request && state == Some(Access::UserPromptRequired) {
        cap.and_then(|c| c.RequestAccessAsync().ok())
    } else {
        None
    };
    Box::new(move || {
        let access = op.and_then(|op| op.join().ok()).or(state);
        let device = DeviceAccessInformation::CreateFromDeviceClass(DeviceClass::AudioCapture)
            .and_then(|d| d.CurrentStatus())
            .ok();
        let status = match (access, device) {
            (Some(Access::DeniedByUser | Access::DeniedBySystem), _)
            | (_, Some(DeviceAccessStatus::DeniedByUser | DeviceAccessStatus::DeniedBySystem)) => {
                "denied"
            }
            (Some(Access::UserPromptRequired), _) => "prompt",
            (Some(Access::Allowed), _) | (_, Some(DeviceAccessStatus::Allowed)) => "granted",
            _ => "unknown",
        };
        Ok(serde_json::json!(status))
    })
}
pub fn finish(work: Pending) -> Result<serde_json::Value, String> {
    let initialized = unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.is_ok();
    let result = work();
    if initialized {
        unsafe { RoUninitialize() };
    }
    result
}
fn classify(e: windows::core::Error) -> String {
    if e.code().0 as u32 == 0x80070005 {
        "denied"
    } else {
        "unavailable"
    }
    .into()
}
fn position() -> windows::core::Result<serde_json::Value> {
    let locator = Geolocator::new()?;
    locator.SetDesiredAccuracy(PositionAccuracy::High)?;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
    use windows::core::Interface;
    if let Ok(meters) = PropertyValue::CreateUInt32(30).and_then(|v| v.cast::<IReference<u32>>()) {
        let _ = locator.SetDesiredAccuracyInMeters(&meters);
    }
    let _ = locator.SetReportInterval(1000);
    let (tx, rx) = std::sync::mpsc::sync_channel(16);
    let handler = TypedEventHandler::<Geolocator, PositionChangedEventArgs>::new(move |_, args| {
        let _ = tx.try_send(snapshot(args.ok()?.Position()?.Coordinate()?)?);
        Ok(())
    });
    let subscription = locator.PositionChanged(&handler).ok();
    let deadline = Instant::now() + Duration::from_secs(12);
    let first = (|| {
        snapshot(
            locator
                .GetGeopositionAsyncWithAgeAndTimeout(
                    TimeSpan { Duration: 0 },
                    TimeSpan {
                        Duration: 120_000_000,
                    },
                )?
                .join()?
                .Coordinate()?,
        )
    })();
    let result = (|| {
        if first
            .as_ref()
            .is_err_and(|e| e.code().0 as u32 == 0x80070005)
        {
            return first;
        }
        let rank = |v: &serde_json::Value| {
            if v.get("hostStatus").is_some() {
                return f64::INFINITY;
            }
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64;
            let age = now.saturating_sub(v["timestamp"].as_i64().unwrap_or_default());
            let meters = v["coords"]["accuracy"].as_f64().unwrap_or_default();
            if !(-5000..=30000).contains(&age) || meters <= 0. {
                f64::INFINITY
            } else if v["source"] == "Windows IP" {
                1e8 + meters
            } else {
                meters
            }
        };
        let mut best = first;
        let until = deadline.min(Instant::now() + Duration::from_secs(7));
        while subscription.is_some() && best.as_ref().map(&rank).unwrap_or(f64::INFINITY) > 50.0 {
            let Ok(v) = rx.recv_timeout(until.saturating_duration_since(Instant::now())) else {
                break;
            };
            if (v.get("hostStatus").is_some()
                && best
                    .as_ref()
                    .map(&rank)
                    .unwrap_or(f64::INFINITY)
                    .is_infinite())
                || rank(&v) < best.as_ref().map(&rank).unwrap_or(f64::INFINITY)
            {
                best = Ok(v);
            }
        }
        best
    })();
    if let Some(cookie) = subscription {
        let _ = locator.RemovePositionChanged(cookie);
    }
    result
}
fn snapshot(fix: Geocoordinate) -> windows::core::Result<serde_json::Value> {
    let remote = fix.IsRemoteSource().ok();
    let session = remote_session();
    if !local_source(remote, session) {
        // Never expose redirected coordinates to UI, reverse geocoding, logs or radio.
        return Ok(serde_json::json!({
            "remoteSession":session,"remoteSource":remote,
            "hostStatus":if remote == Some(true) {"redirected"} else {"unverified"}
        }));
    }
    let point = fix.Point()?.Position()?;
    let source = match fix.PositionSource()? {
        PositionSource::WiFi => "Windows Wi-Fi",
        PositionSource::Satellite => "Windows GNSS",
        PositionSource::Cellular => "Windows 基站",
        PositionSource::IPAddress => "Windows IP",
        _ => "Windows 系统",
    };
    Ok(
        serde_json::json!({"coords":{"latitude":point.Latitude,"longitude":point.Longitude,
        "accuracy":fix.Accuracy()?},"timestamp":fix.Timestamp()?.UniversalTime/10_000-11_644_473_600_000i64,
        "source":source,"remoteSession":session,"remoteSource":remote}),
    )
}
pub fn browser_settings(
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
) -> windows::core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows::core::Interface;
    unsafe {
        let settings = controller.CoreWebView2()?.Settings()?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings.SetIsZoomControlEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings3>()?
            .SetAreBrowserAcceleratorKeysEnabled(false)
    }
}

// Only invoked by the main window after a separate, affirmative user action.
// Set a permission on the packaged app origin, never on a map or a remote URL.
pub async fn allow_web_mic(view: tauri::WebviewWindow) -> Result<serde_json::Value, String> {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, SetPermissionStateCompletedHandler};
    use windows::core::Interface;
    let origin = view
        .url()
        .map_err(|_| "origin")?
        .origin()
        .ascii_serialization();
    if view.label() != "main"
        || !matches!(
            origin.as_str(),
            "http://tauri.localhost" | "https://tauri.localhost"
        )
    {
        return Err("origin".into());
    }
    let (tx, rx) = std::sync::mpsc::channel::<bool>();
    view.with_webview(move |wv| {
        let done = tx.clone();
        let callback = SetPermissionStateCompletedHandler::create(Box::new(move |result| {
            let _ = done.send(result.is_ok());
            Ok(())
        }));
        let update = || -> windows::core::Result<()> {
            unsafe {
                let profile = wv
                    .controller()
                    .CoreWebView2()?
                    .cast::<ICoreWebView2_13>()?
                    .Profile()?
                    .cast::<ICoreWebView2Profile4>()?;
                profile.SetPermissionState(
                    COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
                    &HSTRING::from(origin),
                    COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                    &callback,
                )
            }
        };
        if update().is_err() {
            let _ = tx.send(false);
        }
    })
    .map_err(|_| "webview")?;
    tauri::async_runtime::spawn_blocking(move || {
        match rx.recv_timeout(std::time::Duration::from_secs(8)) {
            Ok(true) => Ok(serde_json::json!("granted")),
            _ => Err("webview".to_string()),
        }
    })
    .await
    .map_err(|_| "webview")?
}

#[cfg(test)]
mod tests {
    #[test]
    fn origin_not_accuracy_decides_host_eligibility() {
        use super::local_source;
        for session in [true, false] {
            assert!(local_source(Some(false), session));
            assert!(!local_source(Some(true), session));
        }
        assert!(!local_source(None, true));
        assert!(local_source(None, false));
    }
}
