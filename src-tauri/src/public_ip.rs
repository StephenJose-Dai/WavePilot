//! Only accept the expected family of public unicast addresses from an echo service.
use std::{net::IpAddr, time::Duration};

fn public_address(value: &str, v6: bool) -> Option<String> {
    let ip: IpAddr = value.trim().parse().ok()?;
    if ip.is_ipv6() != v6 {
        return None;
    }
    let routable = match ip {
        IpAddr::V4(v) => {
            let [a, b, c, _] = v.octets();
            a != 0 && a < 224 && !v.is_loopback() && !v.is_private()
                && !v.is_link_local() && !v.is_documentation()
                && !matches!((a, b, c),
                    (100, 64..=127, _) | (192, 0, 0) | (192, 88, 99) | (198, 18..=19, _))
        }
        IpAddr::V6(v) => {
            let [a, b, ..] = v.segments();
            (0x2000..=0x3fff).contains(&a)
                && !matches!((a,b), (0x2001, 0..=0x1ff | 0xdb8) | (0x2002, _) | (0x3fff, 0..=0xfff))
        }
    };
    routable.then(|| ip.to_string())
}

async fn lookup(client: &reqwest::Client, url: &str, v6: bool) -> Option<String> {
    let mut response = client.get(url).header("Accept", "text/plain")
        .header("Cache-Control", "no-cache").send().await.ok()?.error_for_status().ok()?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if bytes.len() + chunk.len() > 80 { return None; }
        bytes.extend_from_slice(&chunk);
    }
    public_address(std::str::from_utf8(&bytes).ok()?, v6)
}

// No station identifiers, account credentials or coordinates are sent.
#[tauri::command]
pub async fn get_public_ip(ipv6: bool, direct: Option<bool>) -> Option<String> {
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(3))
        .timeout(Duration::from_secs(5));
    // Only on an explicit one-shot request in the device panel.
    if ipv6 && direct == Some(true) {
        builder = builder.no_proxy().local_address(IpAddr::V6(std::net::Ipv6Addr::UNSPECIFIED));
    }
    let client = builder.build().ok()?;
    let sources = if ipv6 {
        ["https://api6.ipify.org/", "https://ipv6.icanhazip.com/", "https://v6.ident.me/"]
    } else {
        ["https://api.ipify.org/", "https://ipv4.icanhazip.com/", "https://v4.ident.me/"]
    };
    for url in sources {
        if let Some(ip) = lookup(&client, url, ipv6).await { return Some(ip); }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::public_address;

    #[test]
    fn rejects_private_or_invalid_echoes() {
        for ip in ["", "0.0.0.0", "192.168.200.102", "172.16.10.11", "10.1.1.1",
                   "100.64.1.1", "100.127.1.5", "127.0.0.1", "169.254.1.2",
                   "192.0.2.5", "198.18.1.2", "203.0.113.2", "224.0.0.1", "255.255.255.255",
                   "::", "::1", "::ffff:192.168.1.1", "fd00::5", "fe80::1", "2001:db8::1",
                   "3fff::9", "ff02::1", "<html>1.1.1.1</html>", "1.1.1.1\n8.8.8.8"] {
            assert_eq!(public_address(ip, ip.contains(':')), None, "{ip}");
        }
    }
    #[test]
    fn checks_the_requested_family() {
        assert_eq!(public_address("1.1.1.1\n", false).as_deref(), Some("1.1.1.1"));
        assert_eq!(public_address("2400:3200::1", true).as_deref(), Some("2400:3200::1"));
        assert_eq!(public_address("1.1.1.1", true), None);
        assert_eq!(public_address("2400:3200::1", false), None);
    }
}
