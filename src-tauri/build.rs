fn main() {
    // The Windows desktop entry is the EXE. MinGW can otherwise try to export
    // every dependency symbol from Tauri's auxiliary cdylib, overflowing PE ordinals.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
        && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu")
    {
        println!("cargo:rustc-cdylib-link-arg=-Wl,--exclude-all-symbols");
    }
    println!("cargo:rerun-if-changed=../map-build.json");
    println!("cargo:rerun-if-changed=../ui/map-config.local.js");
    let policy: serde_json::Value =
        serde_json::from_str(include_str!("../map-build.json")).unwrap();
    let mode = policy["provider"].as_str().unwrap();
    let sat = policy["satellite"].as_str().unwrap();
    assert!(matches!(mode, "amap" | "tianditu" | "both"));
    assert!(matches!(sat, "amap" | "tianditu" | "both" | "none"));
    for (name, on) in [
        ("wp_amap", mode != "tianditu"),
        ("wp_tdt", mode != "amap"),
        (
            "wp_tdt_sat",
            mode != "amap" && matches!(sat, "both" | "tianditu"),
        ),
    ] {
        println!("cargo:rustc-check-cfg=cfg({name})");
        if on {
            println!("cargo:rustc-cfg={name}");
        }
    }
    // Refuse stale credentials even when the CLI is invoked directly after a policy change.
    if let Ok(src) = std::fs::read_to_string("../ui/map-config.local.js") {
        let raw = src
            .trim()
            .strip_prefix("window.WAVEPILOT_MAP_CONFIG = Object.freeze(")
            .and_then(|s| s.strip_suffix(");"))
            .expect("Run node scripts/prepare-map-config.mjs");
        let cfg: serde_json::Value = serde_json::from_str(raw).expect("Invalid map config");
        assert!(
            cfg["provider"] == mode && cfg["satellite"] == sat,
            "Regenerate map config"
        );
        for field in cfg.as_object().unwrap().keys() {
            assert!(
                match field.as_str() {
                    "provider" | "satellite" => true,
                    "tdtKey" | "tdtServiceKey" => mode != "amap",
                    "amapJs" | "amapKey" | "amapServiceKey" | "amapSecurityCode" =>
                        mode != "tianditu",
                    _ => false,
                },
                "Unexpected map credential"
            );
        }
    }
    tauri_build::build()
}
