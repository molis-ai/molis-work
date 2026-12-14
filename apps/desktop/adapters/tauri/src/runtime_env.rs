//! The environment the desktop hands the local service it starts (BLIND-02, C-06).
//!
//! The desktop clears the environment it starts the service with and sets only the names in
//! `ALLOWED`: what the Host needs to run and to start the person's terminals, the proxy and CA
//! settings D-19 follows, where the external AI tools keep their data, and two of Molis Work's
//! own switches. Nothing else the App was started with reaches the service: no key (`*_API_KEY`,
//! `*_SECRET`, `*_TOKEN`), nothing that makes a runtime load code (`NODE_OPTIONS`, `DYLD_*`,
//! `LD_*`), no other `MOLIS_WORK_*`.
//!
//! An App opened from the Finder or the Dock gets launchd's bare environment: no login `PATH`, no
//! proxy, no company CA, no `OLLAMA_HOST`. For the names in `CARRIED` the desktop reads the
//! person's login shell first, then its own environment, and when no proxy is set anywhere it
//! takes the system proxy (`scutil --proxy`). Only those names are read from the login shell.
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io::Read;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

/// Bounded wait when probing the user's login shell for PATH/proxy settings (`native-07`):
/// a stalled or interactive shell profile falls back cleanly to the App's launchd environment.
const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_secs(3);
const LOGIN_SHELL_POLL_INTERVAL: Duration = Duration::from_millis(25);
const LOGIN_SHELL_MAX_STDOUT_BYTES: u64 = 256 * 1024;

/// Every name the service's environment may hold, in one place; an entry ending in `*` takes
/// every name with that prefix. A name that looks like a credential (`*_API_KEY`, `*_SECRET`,
/// `*_TOKEN`) is never one of them, even under a prefix.
pub(crate) const ALLOWED: [&str; 29] = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "LANG",
    "LC_*",
    // The person's ssh-agent, which the terminals the Host starts hand on (`git` over ssh).
    "SSH_AUTH_SOCK",
    // Where the person's Node toolchains are, for the search path of terminals and local tools.
    "NVM_DIR",
    "NVM_BIN",
    // The two switches the person turns on for the Host themselves (developer mode, debug lines).
    // `MOLIS_WORK_HOME` is set by the desktop; no other `MOLIS_WORK_*` is passed on: some are keys
    // (`MOLIS_WORK_TEXT_API_KEY`), some choose a program the Host runs (`MOLIS_WORK_BROWSER_PATH`).
    "MOLIS_WORK_DEVELOPER_MODE",
    "MOLIS_WORK_DEBUG",
    // Where the external AI tools keep their data, for finding their sessions.
    "CODEX_HOME",
    "XDG_CONFIG_HOME",
    "GH_CONFIG_DIR",
    "GH_HOST",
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

/// The names read from the login shell when the App's own environment lacks them.
pub(crate) const CARRIED: [&str; 17] = [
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
    "CODEX_HOME",
    "XDG_CONFIG_HOME",
    "GH_CONFIG_DIR",
    "GH_HOST",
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

fn allowed(name: &str) -> bool {
    let credential = ["_API_KEY", "_SECRET", "_TOKEN"]
        .iter()
        .any(|suffix| name.to_ascii_uppercase().ends_with(suffix));
    !credential
        && ALLOWED.iter().any(|entry| match entry.strip_suffix('*') {
            Some(prefix) => name.starts_with(prefix),
            None => name == *entry,
        })
}

/// `PATH` without `.`, empty or relative entries, matching `absoluteSearchPath` in
/// `packages/contracts/src/platform/local-process.ts` (C-06).
pub(crate) fn sanitize_search_path(raw: &str) -> String {
    raw.split(':')
        .filter(|entry| entry.starts_with('/'))
        .collect::<Vec<_>>()
        .join(":")
}

/// Gives `command` the service's environment and nothing else: the environment is cleared, the
/// allowed names of the desktop's own environment are set, then `carried` over them. `PATH` is
/// scrubbed to absolute directories only (`C-06`).
pub(crate) fn set_service_environment(
    command: &mut Command,
    carried: BTreeMap<String, String>,
) -> &mut Command {
    let own: Vec<(OsString, OsString)> = std::env::vars_os()
        .filter_map(|(name, value)| {
            let key = name.to_str()?;
            if !allowed(key) {
                return None;
            }
            if key == "PATH" {
                let cleaned = sanitize_search_path(&value.to_string_lossy());
                return (!cleaned.is_empty()).then(|| (name, OsString::from(cleaned)));
            }
            Some((name, value))
        })
        .collect();
    let carried = carried.into_iter().filter_map(|(name, value)| {
        if !allowed(&name) {
            return None;
        }
        if name == "PATH" {
            let cleaned = sanitize_search_path(&value);
            return (!cleaned.is_empty()).then_some((name, cleaned));
        }
        Some((name, value))
    });
    command.env_clear().envs(own).envs(carried)
}

fn is_executable_shell_file(path: &Path) -> bool {
    path.is_absolute()
        && path
            .metadata()
            .map(|meta| meta.is_file() && (meta.permissions().mode() & 0o111) != 0)
            .unwrap_or(false)
}

/// Prefer the user's configured `$SHELL` when it names an existing executable file, falling back
/// to `/bin/zsh` or `/bin/sh` (`native-07`).
fn resolve_login_shell(env_shell: Option<&str>) -> PathBuf {
    if let Some(raw) = env_shell.map(str::trim).filter(|value| !value.is_empty()) {
        let candidate = Path::new(raw);
        if is_executable_shell_file(candidate) {
            return candidate.to_path_buf();
        }
    }
    let zsh = Path::new("/bin/zsh");
    if is_executable_shell_file(zsh) {
        return zsh.to_path_buf();
    }
    PathBuf::from("/bin/sh")
}

/// Prints `name\0value\0` for each carried name the login shell sets, matching POSIX shells
/// (`zsh`, `bash`, `sh`, `dash`, `ksh`) and `fish` (`native-07`).
fn login_script_for_shell(shell: &Path) -> String {
    let name = shell
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    if name == "fish" {
        format!(
            r#"for n in {}; if set -q $n; printf '%s\0%s\0' $n (string join : -- $$n); end; end"#,
            CARRIED.join(" ")
        )
    } else {
        format!(
            r#"for n in {}; do eval "v=\${{$n:-}}"; if [ -n "$v" ]; then printf '%s\0%s\0' "$n" "$v"; fi; done"#,
            CARRIED.join(" ")
        )
    }
}

fn read_login_shell_env(shell: &Path, timeout: Duration) -> Vec<u8> {
    let script = login_script_for_shell(shell);
    let Ok(mut child) = Command::new(shell)
        .args(["-l", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
    else {
        return Vec::new();
    };
    let reader = child.stdout.take().map(|stdout| {
        thread::spawn(move || {
            let mut buf = Vec::new();
            let _ = stdout
                .take(LOGIN_SHELL_MAX_STDOUT_BYTES)
                .read_to_end(&mut buf);
            buf
        })
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                let now = Instant::now();
                if now >= deadline {
                    let process_group = format!("-{}", child.id());
                    let _ = Command::new("/bin/kill")
                        .args(["-TERM", process_group.as_str()])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                    let _ = Command::new("/bin/kill")
                        .args(["-KILL", process_group.as_str()])
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status();
                    let _ = child.kill();
                    let _ = child.wait();
                    break None;
                }
                let remaining = deadline.saturating_duration_since(now);
                thread::sleep(remaining.min(LOGIN_SHELL_POLL_INTERVAL));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    // A login script can finish while a background child still owns its stdout.
    // Never wait past the shell deadline for that child to close the pipe.
    let stdout = reader
        .and_then(|handle| {
            while !handle.is_finished() {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return None;
                }
                thread::sleep(remaining.min(LOGIN_SHELL_POLL_INTERVAL));
            }
            handle.join().ok()
        })
        .unwrap_or_default();
    if status.is_some_and(|exit| exit.success()) {
        stdout
    } else {
        Vec::new()
    }
}

/// The `CARRIED` names and their values, for `set_service_environment`.
pub(crate) fn service_environment() -> BTreeMap<String, String> {
    let shell = resolve_login_shell(std::env::var("SHELL").ok().as_deref());
    let login = read_login_shell_env(&shell, LOGIN_SHELL_TIMEOUT);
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
    fn s_desktop_host_environment_c06_the_service_gets_only_the_allowed_names() {
        // Names no other test of this binary reads, so setting them here changes nothing else.
        std::env::set_var("MW_C06_PROBE_API_KEY", "sk-test-not-a-key");
        std::env::set_var("MW_C06_PROBE_OPTIONS", "--require=/tmp/x.js");
        std::env::set_var("MOLIS_WORK_C06_PROBE_API_KEY", "sk-test-not-a-key");
        std::env::set_var("LC_C06_PROBE_TOKEN", "not-a-token");
        std::env::set_var("LC_C06_PROBE", "C.UTF-8");
        let carried = BTreeMap::from([
            (
                "HTTPS_PROXY".to_string(),
                "http://proxy.corp:8443".to_string(),
            ),
            ("API_SECRET".to_string(), "never".to_string()),
            ("CODEX_HOME".to_string(), "/Users/p/.codex".to_string()),
            ("MOLIS_WORK_DEBUG".to_string(), "memory".to_string()),
            (
                "MOLIS_WORK_BROWSER_PATH".to_string(),
                "/tmp/other-browser".to_string(),
            ),
        ]);
        let mut command = Command::new("/usr/bin/env");
        let output = set_service_environment(&mut command, carried)
            .output()
            .unwrap();
        for name in [
            "MW_C06_PROBE_API_KEY",
            "MW_C06_PROBE_OPTIONS",
            "MOLIS_WORK_C06_PROBE_API_KEY",
            "LC_C06_PROBE_TOKEN",
            "LC_C06_PROBE",
        ] {
            std::env::remove_var(name);
        }
        assert!(output.status.success());
        let seen: BTreeMap<String, String> = String::from_utf8(output.stdout)
            .unwrap()
            .lines()
            .filter_map(|line| line.split_once('='))
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        assert!(
            !seen.contains_key("MW_C06_PROBE_API_KEY"),
            "a key the App was started with does not reach the service"
        );
        assert!(!seen.contains_key("MW_C06_PROBE_OPTIONS"));
        assert!(
            !seen.contains_key("API_SECRET"),
            "nor one handed in as carried"
        );
        assert!(
            !seen.contains_key("MOLIS_WORK_BROWSER_PATH"),
            "nor a Molis Work name that chooses a program"
        );
        for name in seen.keys() {
            assert!(allowed(name), "{name} is not on the list");
        }
        assert!(
            !seen.contains_key("MOLIS_WORK_C06_PROBE_API_KEY"),
            "nor a key under Molis Work's own prefix"
        );
        assert!(
            !seen.contains_key("LC_C06_PROBE_TOKEN"),
            "nor one under an allowed prefix"
        );
        assert_eq!(seen["LC_C06_PROBE"], "C.UTF-8");
        assert_eq!(seen["HTTPS_PROXY"], "http://proxy.corp:8443");
        assert_eq!(seen["CODEX_HOME"], "/Users/p/.codex");
        assert_eq!(seen["MOLIS_WORK_DEBUG"], "memory");
        assert_eq!(
            seen.get("PATH").map(String::as_str),
            std::env::var("PATH")
                .ok()
                .map(|value| sanitize_search_path(&value))
                .filter(|value| !value.is_empty())
                .as_deref()
        );
    }

    #[test]
    fn blind02_c06_only_the_listed_names_are_carried() {
        for name in CARRIED {
            assert!(allowed(name), "{name} is read and then dropped");
        }
        for name in ALLOWED {
            assert!(
                !name.starts_with("LD_") && !name.starts_with("DYLD_"),
                "{name}"
            );
            assert!(
                !name.ends_with("_SECRET") && !name.ends_with("_API_KEY") && name != "NODE_OPTIONS",
                "{name}"
            );
        }
        for name in [
            "MOLIS_WORK_TEXT_API_KEY",
            "MOLIS_WORK_ENCRYPTION_KEY",
            "MOLIS_WORK_COMPUTER_HELPER",
            "MOLIS_WORK_BROWSER_PATH",
            "MOLIS_WORK_SECRET_BACKEND",
            "LC_C06_API_KEY",
            "lc_c06_secret",
            "NODE_OPTIONS",
            "DYLD_INSERT_LIBRARIES",
        ] {
            assert!(!allowed(name), "{name}");
        }
        let script = login_script_for_shell(Path::new("/bin/zsh"));
        assert!(!script.contains("DYLD") && !script.contains("NODE_OPTIONS"));
        let fish_script = login_script_for_shell(Path::new("/opt/homebrew/bin/fish"));
        assert!(!fish_script.contains("DYLD") && !fish_script.contains("NODE_OPTIONS"));
        assert!(fish_script.contains("string join"));
    }

    #[test]
    fn native07_resolve_login_shell_prefers_valid_env_shell_and_falls_back() {
        assert_eq!(
            resolve_login_shell(Some("/bin/bash")),
            PathBuf::from("/bin/bash")
        );
        assert_eq!(
            resolve_login_shell(Some("/bin/sh")),
            PathBuf::from("/bin/sh")
        );
        for invalid in [
            None,
            Some(""),
            Some("zsh"),
            Some("/nonexistent/molis-fake-shell-xyz"),
        ] {
            let resolved = resolve_login_shell(invalid);
            assert!(
                resolved == Path::new("/bin/zsh") || resolved == Path::new("/bin/sh"),
                "invalid $SHELL {invalid:?} must fall back to /bin/zsh or /bin/sh, got {resolved:?}"
            );
        }
    }

    #[test]
    fn native07_posix_login_script_reads_carried_vars_under_bash_and_zsh() {
        for candidate in ["/bin/bash", "/bin/zsh"] {
            let shell = Path::new(candidate);
            if !is_executable_shell_file(shell) {
                continue;
            }
            let output = Command::new(shell)
                .args(["-c", &login_script_for_shell(shell)])
                .env_clear()
                // zsh can still find the user's .zshenv through the account
                // database after env_clear(). Test only the supplied fixture.
                .env("ZDOTDIR", "/dev/null")
                .env("PATH", "/custom/molis/bin:/usr/bin")
                .env("OLLAMA_HOST", "http://127.0.0.1:11434")
                .env("NODE_OPTIONS", "--require=/evil.js")
                .output()
                .unwrap();
            assert!(output.status.success(), "{candidate} failed");
            let parsed = parse_login(&output.stdout);
            assert_eq!(
                parsed.get("PATH").map(String::as_str),
                Some("/custom/molis/bin:/usr/bin"),
                "{candidate} PATH"
            );
            assert_eq!(
                parsed.get("OLLAMA_HOST").map(String::as_str),
                Some("http://127.0.0.1:11434"),
                "{candidate} OLLAMA_HOST"
            );
            assert!(!parsed.contains_key("NODE_OPTIONS"));
        }
    }

    #[test]
    fn native07_stalled_login_shell_times_out_and_falls_back_to_launchd_env() {
        use std::fs;
        use std::time::{SystemTime, UNIX_EPOCH};

        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let fake_shell = std::env::temp_dir().join(format!(
            "molis-work-fake-shell-{}-{nanos}.sh",
            std::process::id()
        ));
        fs::write(&fake_shell, "#!/bin/sh\nsleep 60\n").unwrap();
        let mut perms = fs::metadata(&fake_shell).unwrap().permissions();
        perms.set_mode(0o755);
        fs::set_permissions(&fake_shell, perms).unwrap();

        let started = Instant::now();
        let output = read_login_shell_env(&fake_shell, Duration::from_millis(200));
        let elapsed = started.elapsed();
        let _ = fs::remove_file(&fake_shell);

        assert!(
            output.is_empty(),
            "stalled login shell must yield empty login output"
        );
        assert!(
            elapsed < Duration::from_secs(2),
            "stalled login shell must time out promptly instead of hanging startup ({elapsed:?})"
        );
        // Verify fallback still cleanly merges launchd environment + system proxy.
        let env = merged(
            &parse_login(&output),
            |name| (name == "PATH").then(|| "/usr/bin:/bin".to_string()),
            || system_proxy_environment(SCUTIL),
        );
        assert_eq!(env.get("PATH").map(String::as_str), Some("/usr/bin:/bin"));
        assert_eq!(
            env.get("HTTPS_PROXY").map(String::as_str),
            Some("http://proxy.corp:8443")
        );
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

    #[test]
    fn p1_27_c06_sanitize_search_path_and_service_env_strip_relative_path_and_launch_injectors() {
        assert_eq!(
            sanitize_search_path(".:./bin:/usr/bin:relative/dir::/bin:/opt/homebrew/bin"),
            "/usr/bin:/bin:/opt/homebrew/bin"
        );
        assert_eq!(sanitize_search_path(".:./local:rel"), "");

        for forbidden in [
            "LD_PRELOAD",
            "LD_LIBRARY_PATH",
            "DYLD_INSERT_LIBRARIES",
            "DYLD_LIBRARY_PATH",
            "NODE_OPTIONS",
            "RUBYOPT",
            "PERL5OPT",
            "PYTHONPATH",
            "BASH_ENV",
        ] {
            assert!(!allowed(forbidden), "{forbidden} must never be allowed");
        }

        let carried = BTreeMap::from([
            (
                "PATH".to_string(),
                ".:./evil:/usr/bin:rel/bin:/bin".to_string(),
            ),
            ("LD_PRELOAD".to_string(), "/tmp/evil.so".to_string()),
            (
                "DYLD_INSERT_LIBRARIES".to_string(),
                "/tmp/evil.dylib".to_string(),
            ),
            (
                "NODE_OPTIONS".to_string(),
                "--require=/tmp/evil.js".to_string(),
            ),
            ("RUBYOPT".to_string(), "-r/tmp/evil.rb".to_string()),
            ("PERL5OPT".to_string(), "-Mevil".to_string()),
        ]);
        let mut command = Command::new("/usr/bin/env");
        let output = set_service_environment(&mut command, carried)
            .output()
            .unwrap();
        assert!(output.status.success());
        let seen: BTreeMap<String, String> = String::from_utf8(output.stdout)
            .unwrap()
            .lines()
            .filter_map(|line| line.split_once('='))
            .map(|(name, value)| (name.to_string(), value.to_string()))
            .collect();
        assert_eq!(seen.get("PATH").map(String::as_str), Some("/usr/bin:/bin"));
        for forbidden in [
            "LD_PRELOAD",
            "DYLD_INSERT_LIBRARIES",
            "NODE_OPTIONS",
            "RUBYOPT",
            "PERL5OPT",
        ] {
            assert!(
                !seen.contains_key(forbidden),
                "{forbidden} leaked into child env"
            );
        }
    }
}
