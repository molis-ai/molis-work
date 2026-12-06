//! The environment the desktop hands the local service it starts (BLIND-02).
//!
//! An App opened from the Finder or the Dock gets launchd's bare environment: no login `PATH`, no
//! proxy, no company CA, no `OLLAMA_HOST`. The desktop reads a fixed list of names from the
//! person's login shell, then from its own environment, and when no proxy is set anywhere it
//! takes the system proxy (`scutil --proxy`). Only the names in `CARRIED` are read from the login
//! shell and set this way: nothing that makes a runtime load code (`LD_*`, `DYLD_*`,
//! `NODE_OPTIONS`) and no secret (`*_SECRET`) is taken from the login shell (`C-06`).
//!
//! These names are set on top of the environment the service inherits from the desktop process
//! itself; the desktop does not clear that environment, so whatever the App was started with
//! (`NODE_OPTIONS`, `DYLD_*`, keys) still reaches the service as it did before this list existed.
use std::collections::BTreeMap;
use std::process::Command;

/// The names carried to the service, and only these.
pub(crate) const CARRIED: [&str; 13] = [
    "PATH",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "OLLAMA_HOST",
];

const PROXY_NAMES: [&str; 8] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
];

/// The carried names and their values, for `Command::envs`.
pub(crate) fn service_environment() -> BTreeMap<String, String> {
    let login = Command::new("/bin/zsh")
        .args(["-l", "-c", &login_script()])
        .output()
        .ok()
        .filter(|result| result.status.success())
        .map(|result| result.stdout)
        .unwrap_or_default();
    let system_proxy = || {
        Command::new("/usr/sbin/scutil")
            .arg("--proxy")
            .output()
            .ok()
            .filter(|result| result.status.success())
            .map(|result| String::from_utf8_lossy(&result.stdout).into_owned())
            .map(|text| system_proxy_environment(&text))
            .unwrap_or_default()
    };
    merged(
        &parse_login(&login),
        |name| std::env::var(name).ok(),
        system_proxy,
    )
}

/// Prints `name\0value\0` for each carried name the login shell sets.
fn login_script() -> String {
    format!(
        r#"for n in {}; do if [[ -n "${{(P)n}}" ]]; then printf '%s\0%s\0' "$n" "${{(P)n}}"; fi; done"#,
        CARRIED.join(" ")
    )
}

fn parse_login(output: &[u8]) -> BTreeMap<String, String> {
    let mut found = BTreeMap::new();
    let mut fields = output.split(|byte| *byte == 0);
    while let (Some(name), Some(value)) = (fields.next(), fields.next()) {
        let (Ok(name), Ok(value)) = (std::str::from_utf8(name), std::str::from_utf8(value)) else {
            continue;
        };
        if CARRIED.contains(&name) && !value.trim().is_empty() {
            found.insert(name.to_string(), value.trim().to_string());
        }
    }
    found
}

/// The login shell's value first, then the App's own; the system proxy only when no proxy name has
/// a value from either.
fn merged(
    login: &BTreeMap<String, String>,
    own: impl Fn(&str) -> Option<String>,
    system_proxy: impl FnOnce() -> BTreeMap<String, String>,
) -> BTreeMap<String, String> {
    let mut environment = BTreeMap::new();
    for name in CARRIED {
        let value = login
            .get(name)
            .cloned()
            .or_else(|| own(name).filter(|value| !value.trim().is_empty()));
        if let Some(value) = value {
            environment.insert(name.to_string(), value);
        }
    }
    if !PROXY_NAMES
        .iter()
        .any(|name| environment.contains_key(*name))
    {
        environment.extend(system_proxy());
    }
    environment
}

/// The proxies System Settings has turned on, as the variables the Host's HTTP clients read.
fn system_proxy_environment(scutil: &str) -> BTreeMap<String, String> {
    let mut values = BTreeMap::new();
    let mut exceptions = Vec::new();
    let mut in_exceptions = false;
    for line in scutil.lines().map(str::trim) {
        if in_exceptions {
            if line == "}" {
                in_exceptions = false;
            } else if let Some((_, host)) = line.split_once(" : ") {
                exceptions.push(host.trim().to_string());
            }
            continue;
        }
        if line.starts_with("ExceptionsList : <array>") {
            in_exceptions = true;
        } else if let Some((key, value)) = line.split_once(" : ") {
            values.insert(key.trim().to_string(), value.trim().to_string());
        }
    }
    let proxy = |kind: &str, scheme: &str| -> Option<String> {
        let enabled = values.get(&format!("{kind}Enable")).map(String::as_str) == Some("1");
        let host = values.get(&format!("{kind}Proxy"))?;
        let port = values.get(&format!("{kind}Port"))?.parse::<u16>().ok()?;
        let plain = |byte: u8| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b':' | b'[' | b']')
        };
        (enabled && !host.is_empty() && host.bytes().all(plain))
            .then(|| format!("{scheme}://{host}:{port}"))
    };
    let mut environment = BTreeMap::new();
    if let Some(http) = proxy("HTTP", "http") {
        environment.insert("HTTP_PROXY".to_string(), http);
    }
    if let Some(https) = proxy("HTTPS", "http") {
        environment.insert("HTTPS_PROXY".to_string(), https);
    }
    // A SOCKS proxy is not passed on: the Host's HTTP clients cannot use one and would refuse every
    // fetch instead of connecting directly as they do without a proxy.
    if !environment.is_empty() {
        // The system never sends loopback through its proxy; neither does the service.
        let mut bypass = vec![
            "localhost".to_string(),
            "127.0.0.1".to_string(),
            "::1".to_string(),
        ];
        bypass.extend(
            exceptions
                .into_iter()
                .filter(|host| !host.is_empty() && !host.contains([',', ' '])),
        );
        environment.insert("NO_PROXY".to_string(), bypass.join(","));
    }
    environment
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn d0061_blind02_login_values_win_then_the_apps_own() {
        let login = parse_login(
            b"PATH\0/custom/bin:/usr/bin\0HTTPS_PROXY\0http://corp:3128\0DYLD_INSERT_LIBRARIES\0/evil.dylib\0NODE_OPTIONS\0--require=/x.js\0OLLAMA_HOST\0 \0",
        );
        assert_eq!(
            login.get("PATH").map(String::as_str),
            Some("/custom/bin:/usr/bin")
        );
        assert!(!login.contains_key("DYLD_INSERT_LIBRARIES"));
        assert!(!login.contains_key("NODE_OPTIONS"));
        assert!(!login.contains_key("OLLAMA_HOST"), "an empty value is none");
        let own = |name: &str| match name {
            "PATH" => Some("/usr/bin".to_string()),
            "NODE_EXTRA_CA_CERTS" => Some("/etc/corp-ca.pem".to_string()),
            "OLLAMA_HOST" => Some("http://10.0.0.5:11434".to_string()),
            "API_SECRET" | "LD_PRELOAD" => Some("never".to_string()),
            _ => None,
        };
        let environment = merged(&login, own, || panic!("a proxy is already set"));
        assert_eq!(environment["PATH"], "/custom/bin:/usr/bin");
        assert_eq!(environment["HTTPS_PROXY"], "http://corp:3128");
        assert_eq!(environment["NODE_EXTRA_CA_CERTS"], "/etc/corp-ca.pem");
        assert_eq!(environment["OLLAMA_HOST"], "http://10.0.0.5:11434");
        for name in environment.keys() {
            assert!(CARRIED.contains(&name.as_str()), "{name}");
        }
        assert!(!environment.contains_key("API_SECRET"));
        assert!(!environment.contains_key("LD_PRELOAD"));
    }

    #[test]
    fn blind02_c06_only_the_listed_names_are_carried() {
        for name in CARRIED {
            assert!(
                !name.starts_with("LD_") && !name.starts_with("DYLD_"),
                "{name}"
            );
            assert!(
                !name.ends_with("_SECRET") && name != "NODE_OPTIONS",
                "{name}"
            );
        }
        let script = login_script();
        assert!(!script.contains("DYLD") && !script.contains("NODE_OPTIONS"));
    }

    const SCUTIL: &str = "<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
    2 : intranet.corp
  }
  FTPPassive : 1
  HTTPEnable : 1
  HTTPPort : 8080
  HTTPProxy : proxy.corp
  HTTPSEnable : 1
  HTTPSPort : 8443
  HTTPSProxy : proxy.corp
  SOCKSEnable : 0
  SOCKSPort : 1080
  SOCKSProxy : socks.corp
}";

    #[test]
    fn blind02_the_system_proxy_is_used_only_when_none_is_set() {
        let environment = merged(
            &BTreeMap::new(),
            |_| None,
            || system_proxy_environment(SCUTIL),
        );
        assert_eq!(environment["HTTP_PROXY"], "http://proxy.corp:8080");
        assert_eq!(environment["HTTPS_PROXY"], "http://proxy.corp:8443");
        assert!(!environment.contains_key("ALL_PROXY"));
        assert_eq!(
            environment["NO_PROXY"],
            "localhost,127.0.0.1,::1,*.local,169.254/16,intranet.corp"
        );
        let own = |name: &str| (name == "no_proxy").then(|| "example.org".to_string());
        let environment = merged(&BTreeMap::new(), own, || panic!("no_proxy is set"));
        assert!(!environment.contains_key("HTTP_PROXY"));
        assert!(system_proxy_environment("<dictionary> {\n  HTTPEnable : 0\n}").is_empty());
        assert!(
            system_proxy_environment(
                "<dictionary> {\n  SOCKSEnable : 1\n  SOCKSPort : 1080\n  SOCKSProxy : socks.corp\n}"
            )
            .is_empty(),
            "a SOCKS-only system proxy is not passed on, so fetches still connect directly"
        );
        assert!(system_proxy_environment(
            "<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 80\n  HTTPProxy : bad host;rm\n}"
        )
        .is_empty());
    }
}
