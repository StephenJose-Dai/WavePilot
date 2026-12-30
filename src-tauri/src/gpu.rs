// The graphics cards of a Windows computer, and Windows' choice between them for
// this program: Settings > System > Display > Graphics.
use serde_json::{json, Value};

pub struct Card {
    /// As DXGI counts in this process, which is how DirectML counts. The setting
    /// below changes the order for processes that start after it: never pass this on.
    #[allow(dead_code)]
    pub index: i32,
    pub name: String,
    pub vendor: u32,
    pub memory: u64,
}
const NVIDIA: u32 = 0x10de;
impl Card {
    /// Others are told from graphics inside the processor by their own memory. A
    /// wrong guess does no harm: Windows then takes the fastest one there is.
    fn discrete(&self) -> bool {
        self.vendor == NVIDIA || matches!(self.vendor, 0x1002 | 0x8086) && self.memory >= 3 << 30
    }
}
#[cfg(windows)]
fn cards() -> Vec<Card> {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
    const SOFTWARE: u32 = 2;
    let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else { return vec![] };
    (0..32)
        .map_while(|i| unsafe { factory.EnumAdapters1(i) }.ok().map(|a| (i, a)))
        .filter_map(|(i, a)| Some((i, unsafe { a.GetDesc1() }.ok()?)))
        .filter(|(_, d)| d.Flags & SOFTWARE == 0)
        .map(|(i, d)| Card {
            index: i as i32,
            name: String::from_utf16_lossy(&d.Description).trim_end_matches('\0').trim().to_owned(),
            vendor: d.VendorId,
            memory: d.DedicatedVideoMemory as u64,
        })
        .collect()
}
#[cfg(not(windows))]
fn cards() -> Vec<Card> {
    vec![]
}
fn best(cards: Vec<Card>, fits: impl Fn(&Card) -> bool) -> Option<Card> {
    cards.into_iter().filter(fits).max_by_key(|c| (c.vendor == NVIDIA, c.memory))
}
pub fn nvidia() -> Option<Card> {
    best(cards(), |c| c.vendor == NVIDIA)
}

/// The setting with high performance and optimizations for windowed games. None
/// if there is a choice of graphics card already: that one stays.
#[cfg_attr(not(windows), allow(dead_code))]
fn preferring(now: &str) -> Option<String> {
    let has = |key: &str| now.split(';').any(|p| p.split('=').next().is_some_and(|k| k.trim().eq_ignore_ascii_case(key)));
    if has("GpuPreference") {
        return None;
    }
    let mut all: Vec<&str> = now.split(';').map(str::trim).filter(|p| !p.is_empty()).collect();
    if !has("SwapEffectUpgradeEnable") {
        all.push("SwapEffectUpgradeEnable=1");
    }
    all.push("GpuPreference=2");
    Some(all.join(";") + ";")
}
/// Makes Windows prefer the discrete card for this program. Once at every start.
/// Tells the name of the card and whether the setting is new.
pub fn prefer() -> Value {
    let Some(card) = best(cards(), Card::discrete) else { return Value::Null };
    #[cfg(windows)]
    let set = (|| {
        use winreg::{enums::HKEY_CURRENT_USER, RegKey};
        let program = std::env::current_exe().ok()?;
        // Windows compares with the ordinary path.
        let program = program.to_str()?.trim_start_matches(r"\\?\").to_owned();
        let (key, _) = RegKey::predef(HKEY_CURRENT_USER).create_subkey(r"Software\Microsoft\DirectX\UserGpuPreferences").ok()?;
        let new = preferring(&key.get_value::<String, _>(&program).unwrap_or_default())?;
        key.set_value(&program, &new).ok()
    })()
    .is_some();
    #[cfg(not(windows))]
    let set = false;
    json!({"name": card.name, "set": set})
}

#[cfg(test)]
mod tests {
    use super::*;
    fn card(index: i32, vendor: u32, gb: u64) -> Card {
        Card { index, name: String::new(), vendor, memory: gb << 30 }
    }
    #[test]
    fn a_choice_that_was_made_stays() {
        let both = "SwapEffectUpgradeEnable=1;GpuPreference=2;";
        assert_eq!(preferring("").as_deref(), Some(both));
        assert_eq!(preferring("SwapEffectUpgradeEnable=1;").as_deref(), Some(both));
        assert_eq!(preferring("AutoHDREnable=0;SwapEffectUpgradeEnable=0").as_deref(), Some("AutoHDREnable=0;SwapEffectUpgradeEnable=0;GpuPreference=2;"));
        for own in [both, "GpuPreference=1;", "GpuPreference=0;", "SwapEffectUpgradeEnable=0;gpupreference=1"] {
            assert_eq!(preferring(own), None, "{own}");
        }
    }
    #[test]
    fn the_discrete_card_is_found_in_any_order() {
        let laptop = |a: i32, b: i32| vec![card(a, 0x8086, 0), card(b, NVIDIA, 6)];
        for (a, b) in [(0, 1), (1, 0)] {
            assert_eq!(best(laptop(a, b), Card::discrete).unwrap().index, b);
        }
        assert_eq!(best(vec![card(0, 0x1002, 16), card(1, NVIDIA, 6)], Card::discrete).unwrap().index, 1);
        assert_eq!(best(vec![card(0, 0x8086, 0), card(1, 0x1002, 8)], Card::discrete).unwrap().index, 1);
        for none in [vec![], vec![card(0, 0x8086, 0)], vec![card(0, 0x1002, 0)]] {
            assert!(best(none, Card::discrete).is_none());
        }
        assert!(best(vec![card(0, 0x1002, 16)], |c| c.vendor == NVIDIA).is_none());
    }
}
