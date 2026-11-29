//! The environment the desktop hands the Host it starts. An App opened from the Finder gets almost
//! nothing from the person's shell, so `PATH` and a fixed allow-list of network settings (proxies,
//! extra CA files, the Ollama address) are read once from a login shell (BLIND-02). Nothing outside
//! the allow-list is ever read or passed on: no `LD_*`, `DYLD_*`, `NODE_OPTIONS`, `*_SECRET` or
//! `*_TOKEN` (C-06). Without a proxy in the shell, macOS's own proxy settings are the fallback.
use std::process::Command;

/// The network settings passed on from the login shell, in the order the shell prints them.
pub(crate) const PASSED_NAMES: [&str; 11] = [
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
    "OLLAMA_HOST",
];

const PROXY_NAMES: [&str; 6] = [
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
];

const LOOPBACK_EXCEPTIONS: [&str; 3] = ["localhost", "127.0.0.1", "::1"];
const MAX_VALUE: usize = 4096;

/// What a start passes to the Host besides its Home: the `PATH`, and each allow-listed setting.
#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct LoginEnv {
    pub(crate) path: String,
    pub(crate) passed: Vec<(String, String)>,
}

/// Only an allow-listed name, and never one of the refused families even if it were listed.
pub(crate) fn passable_name(name: &str) -> bool {
    let upper = name.to_ascii_uppercase();
    let refused = upper.starts_with("LD_")
        || upper.starts_with("DYLD_")
        || upper == "NODE_OPTIONS"
        || upper.ends_with("_SECRET")
        || upper.ends_with("_TOKEN");
    !refused && PASSED_NAMES.contains(&name)
}

fn passable_value(name: &str, value: &str) -> bool {
    if value.is_empty() || value.len() > MAX_VALUE || value.chars().any(char::is_control) {
        return false;
    }
    match name {
        // A CA bundle is a file the person named: a full path, nothing to expand.
        "NODE_EXTRA_CA_CERTS" | "SSL_CERT_FILE" => value.starts_with('/'),
        _ => true,
    }
}

/// `PATH` and the allow-listed settings, from one login shell. The script is a fixed literal: it
/// prints each value NUL-terminated in a known order and nothing else.
pub(crate) fn login_shell_env() -> LoginEnv {
    let mut script = String::from(r#"printf '%s\0' "$PATH""#);
    for name in PASSED_NAMES {
        script.push_str(&format!(r#" "${{{name}:-}}""#));
    }
    let output = Command::new("/bin/zsh")
        .args(["-l", "-c", &script])
        .output();
    let printed = output
        .ok()
        .filter(|result| result.status.success())
        .map(|result| result.stdout);
    let fallback = std::env::var("PATH").unwrap_or_default();
    let mut env = parse_login_output(printed.as_deref(), &fallback, |name| {
        std::env::var_os(name).is_some()
    });
    if !env
        .passed
        .iter()
        .any(|(name, _)| PROXY_NAMES.contains(&name.as_str()))
        && !PROXY_NAMES
            .iter()
            .any(|name| std::env::var_os(name).is_some())
    {
        env.passed.extend(system_proxy());
    }
    with_loopback_exceptions(&mut env.passed);
    env
}

/// The shell's NUL-separated answer: `PATH` first, then `PASSED_NAMES` in order. A setting the
/// desktop already has in its own environment is left to that (an explicit launch wins).
fn parse_login_output(
    output: Option<&[u8]>,
    fallback_path: &str,
    already_set: impl Fn(&str) -> bool,
) -> LoginEnv {
    let text = output.map(String::from_utf8_lossy);
    let mut fields = text.as_deref().unwrap_or("").split('\0');
    let path = selected_path(fields.next().map(str::as_bytes), fallback_path);
    let passed = PASSED_NAMES
        .iter()
        .zip(fields)
        .filter(|(name, value)| {
            passable_name(name) && passable_value(name, value.trim()) && !already_set(name)
        })
        .map(|(name, value)| (name.to_string(), value.trim().to_string()))
        .collect();
    LoginEnv { path, passed }
}

fn selected_path(output: Option<&[u8]>, fallback: &str) -> String {
    let value = output.map(String::from_utf8_lossy);
    match value.as_deref().map(str::trim) {
        Some(path) if !path.is_empty() => path.to_string(),
        _ => fallback.to_string(),
    }
}

/// When a proxy is passed on, the Host's own loopback calls must not go through it: the loopback
/// names are added to `NO_PROXY` (and `no_proxy` when that one is what was passed).
fn with_loopback_exceptions(passed: &mut Vec<(String, String)>) {
    if !passed
        .iter()
        .any(|(name, _)| PROXY_NAMES.contains(&name.as_str()))
    {
        return;
    }
    let mut touched = false;
    for (name, value) in passed.iter_mut() {
        if name == "NO_PROXY" || name == "no_proxy" {
            *value = merged_exceptions(value);
            touched = true;
        }
    }
    if !touched {
        passed.push(("NO_PROXY".into(), merged_exceptions("")));
    }
}

fn merged_exceptions(value: &str) -> String {
    let mut entries: Vec<String> = value
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(str::to_string)
        .collect();
    for loopback in LOOPBACK_EXCEPTIONS {
        if !entries.iter().any(|entry| entry == loopback) {
            entries.push(loopback.to_string());
        }
    }
    entries.join(",")
}

/// macOS's own HTTP and HTTPS proxies (System Settings › Network), from `scutil --proxy`: a fixed
/// program with a fixed argument and no shell.
#[cfg(target_os = "macos")]
fn system_proxy() -> Vec<(String, String)> {
    Command::new("/usr/sbin/scutil")
        .arg("--proxy")
        .output()
        .ok()
        .filter(|result| result.status.success())
        .map(|result| parse_scutil_proxy(&String::from_utf8_lossy(&result.stdout)))
        .unwrap_or_default()
}

#[cfg(not(target_os = "macos"))]
fn system_proxy() -> Vec<(String, String)> {
    Vec::new()
}

fn proxy_host(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 253
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b':'))
}

fn exception_entry(value: &str) -> Option<String> {
    let entry = value.trim().trim_start_matches('*');
    let valid = !entry.is_empty()
        && entry.len() <= 253
        && entry
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b':' | b'/'));
    valid.then(|| entry.to_string())
}

/// Reads the `HTTP*`/`HTTPS*` keys and `ExceptionsList` of `scutil --proxy`. A proxy is taken only
/// when it is enabled and its host and port are plain; SOCKS and automatic configuration are left
/// alone.
fn parse_scutil_proxy(text: &str) -> Vec<(String, String)> {
    let mut keys = std::collections::BTreeMap::new();
    let mut exceptions = Vec::new();
    let mut in_exceptions = false;
    for line in text.lines() {
        let line = line.trim();
        if in_exceptions {
            if line == "}" {
                in_exceptions = false;
            } else if let Some((_, value)) = line.split_once(" : ") {
                exceptions.extend(exception_entry(value));
            }
            continue;
        }
        let Some((key, value)) = line.split_once(" : ") else {
            continue;
        };
        if key == "ExceptionsList" {
            in_exceptions = value.trim().starts_with("<array>");
            continue;
        }
        keys.insert(key.trim().to_string(), value.trim().to_string());
    }
    let proxy = |prefix: &str| -> Option<String> {
        let enabled = keys.get(&format!("{prefix}Enable")).map(String::as_str) == Some("1");
        let host = keys.get(&format!("{prefix}Proxy"))?;
        let port = keys.get(&format!("{prefix}Port"))?.parse::<u16>().ok()?;
        (enabled && proxy_host(host) && port > 0).then(|| format!("http://{host}:{port}"))
    };
    let mut passed = Vec::new();
    if let Some(value) = proxy("HTTP") {
        passed.push(("HTTP_PROXY".to_string(), value));
    }
    if let Some(value) = proxy("HTTPS") {
        passed.push(("HTTPS_PROXY".to_string(), value));
    }
    if !passed.is_empty() && !exceptions.is_empty() {
        passed.push(("NO_PROXY".to_string(), exceptions.join(",")));
    }
    passed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn printed(path: &str, values: &[(&str, &str)]) -> Vec<u8> {
        let mut out = format!("{path}\0");
        for name in PASSED_NAMES {
            let value = values
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| *value)
                .unwrap_or("");
            out.push_str(value);
            out.push('\0');
        }
        out.into_bytes()
    }

    #[test]
    fn d0061_login_path_uses_successful_output_and_falls_back_on_empty_or_failure() {
        assert_eq!(
            selected_path(Some(b" /custom/bin:/usr/bin\n"), "/fallback"),
            "/custom/bin:/usr/bin"
        );
        assert_eq!(selected_path(Some(b" \n"), "/fallback"), "/fallback");
        assert_eq!(selected_path(None, "/fallback"), "/fallback");
        assert_eq!(
            parse_login_output(None, "/fallback", |_| false),
            LoginEnv {
                path: "/fallback".into(),
                passed: Vec::new()
            }
        );
    }

    // BLIND-02: proxies, CA files and the Ollama address reach the Host from a Finder launch.
    #[test]
    fn blind02_allow_listed_network_settings_are_passed_on() {
        let output = printed(
            "/opt/homebrew/bin:/usr/bin",
            &[
                ("HTTPS_PROXY", "http://proxy.corp.example:8080"),
                ("no_proxy", ".corp.example"),
                ("NODE_EXTRA_CA_CERTS", "/Users/me/corp-ca.pem"),
                ("OLLAMA_HOST", "http://127.0.0.1:11434"),
            ],
        );
        let env = parse_login_output(Some(&output), "/fallback", |_| false);
        assert_eq!(env.path, "/opt/homebrew/bin:/usr/bin");
        assert_eq!(
            env.passed,
            vec![
                (
                    "HTTPS_PROXY".to_string(),
                    "http://proxy.corp.example:8080".to_string()
                ),
                ("no_proxy".to_string(), ".corp.example".to_string()),
                (
                    "NODE_EXTRA_CA_CERTS".to_string(),
                    "/Users/me/corp-ca.pem".to_string()
                ),
                (
                    "OLLAMA_HOST".to_string(),
                    "http://127.0.0.1:11434".to_string()
                ),
            ]
        );
        let explicit = parse_login_output(Some(&output), "/fallback", |name| name == "OLLAMA_HOST");
        assert!(!explicit
            .passed
            .iter()
            .any(|(name, _)| name == "OLLAMA_HOST"));
    }

    // C-06 / BLIND-02: nothing outside the allow-list is passed, and the refused families stay
    // refused even if someone adds them to the list.
    #[test]
    fn blind02_c06_loader_node_option_and_secret_names_are_never_passed() {
        for refused in [
            "LD_PRELOAD",
            "LD_LIBRARY_PATH",
            "DYLD_INSERT_LIBRARIES",
            "dyld_library_path",
            "NODE_OPTIONS",
            "OPENAI_API_SECRET",
            "GITHUB_TOKEN",
            "proxy_token",
            "PATH",
            "HOME",
        ] {
            assert!(!passable_name(refused), "{refused}");
        }
        for name in PASSED_NAMES {
            assert!(passable_name(name), "{name}");
        }
        let output = printed(
            "/usr/bin",
            &[
                ("HTTP_PROXY", "http://proxy\n--inject"),
                ("SSL_CERT_FILE", "~/ca.pem"),
                ("NODE_EXTRA_CA_CERTS", "relative/ca.pem"),
            ],
        );
        let env = parse_login_output(Some(&output), "/fallback", |_| false);
        assert!(env.passed.is_empty(), "{:?}", env.passed);
        let long = "x".repeat(MAX_VALUE + 1);
        let output = printed("/usr/bin", &[("OLLAMA_HOST", &long)]);
        assert!(parse_login_output(Some(&output), "/f", |_| false)
            .passed
            .is_empty());
    }

    #[test]
    fn blind02_a_passed_proxy_never_carries_the_hosts_own_loopback_calls() {
        let mut passed = vec![("HTTP_PROXY".to_string(), "http://p:3128".to_string())];
        with_loopback_exceptions(&mut passed);
        assert_eq!(
            passed[1],
            (
                "NO_PROXY".to_string(),
                "localhost,127.0.0.1,::1".to_string()
            )
        );
        let mut passed = vec![
            ("https_proxy".to_string(), "http://p:3128".to_string()),
            ("no_proxy".to_string(), ".corp, localhost".to_string()),
        ];
        with_loopback_exceptions(&mut passed);
        assert_eq!(passed[1].1, ".corp,localhost,127.0.0.1,::1");
        let mut none = vec![("OLLAMA_HOST".to_string(), "http://h:1".to_string())];
        with_loopback_exceptions(&mut none);
        assert_eq!(none.len(), 1, "no proxy, nothing added");
    }

    #[test]
    fn blind02_macos_system_proxy_is_read_only_when_enabled_and_plain() {
        let text = "<dictionary> {
  ExceptionsList : <array> {
    0 : *.local
    1 : 169.254/16
    2 : bad entry;rm
  }
  FTPPassive : 1
  HTTPEnable : 1
  HTTPPort : 8080
  HTTPProxy : proxy.corp.example
  HTTPSEnable : 0
  HTTPSPort : 8443
  HTTPSProxy : other.example
  SOCKSEnable : 1
  SOCKSPort : 1080
  SOCKSProxy : socks.example
}";
        assert_eq!(
            parse_scutil_proxy(text),
            vec![
                (
                    "HTTP_PROXY".to_string(),
                    "http://proxy.corp.example:8080".to_string()
                ),
                ("NO_PROXY".to_string(), ".local,169.254/16".to_string()),
            ]
        );
        let forged = "<dictionary> {
  HTTPSEnable : 1
  HTTPSPort : 443
  HTTPSProxy : evil.example/@x
}";
        assert!(parse_scutil_proxy(forged).is_empty());
        assert!(parse_scutil_proxy("<dictionary> {\n  HTTPEnable : 0\n}").is_empty());
    }
}
