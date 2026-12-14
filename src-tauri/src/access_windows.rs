use windows::{
    core::HSTRING,
    Devices::{
        Enumeration::{DeviceAccessInformation, DeviceAccessStatus, DeviceClass},
        Geolocation::{GeolocationAccessStatus, Geolocator, PositionAccuracy, PositionSource},
    },
    Foundation::TimeSpan,
    Security::Authorization::AppCapabilityAccess::{
        AppCapability, AppCapabilityAccessStatus as Access,
    },
    Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED},
};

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
            position().map_err(classify)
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
    let fix = locator
        .GetGeopositionAsyncWithAgeAndTimeout(
            TimeSpan { Duration: 0 },
            TimeSpan {
                Duration: 120_000_000,
            },
        )?
        .join()?
        .Coordinate()?;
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
        "source":source}),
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
