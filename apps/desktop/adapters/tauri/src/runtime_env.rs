//! The environment the desktop hands the local service it starts (BLIND-02, C-06).
//!
//! The desktop clears the environment it starts the service with and sets only the names in
//! `ALLOWED`: what the Host needs to run and to start the person's terminals, the proxy and CA
//! settings D-19 follows, where the external AI tools keep their data, and two of Molis Work's
//! own switches. Nothing else the App was started with reaches the service: no key (`*_API_KEY`,
//! `*_SECRET`, `*_TOKEN`), nothing that makes a runtime load code (`NODE_OPTIONS`, `DYLD_*`,
//! `LD_*`), no other `MOLIS_WORK_*`.
//!
//! The service itself then reads the person's login shell and the system proxy
//! (`completeServiceEnvironment`, horizontal/runtime-host), as it does whoever starts it.
use std::ffi::OsString;
use std::process::Command;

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

/// Gives `command` the service's environment and nothing else: the environment is cleared and the
/// allowed names of the desktop's own environment are set. `PATH` is scrubbed to absolute
/// directories only (`C-06`).
pub(crate) fn set_service_environment(command: &mut Command) -> &mut Command {
    set_allowed(command, std::env::vars_os())
}

fn set_allowed(
    command: &mut Command,
    given: impl Iterator<Item = (OsString, OsString)>,
) -> &mut Command {
    let own: Vec<(OsString, OsString)> = given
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
    command.env_clear().envs(own)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    /// The App's own environment, with these over it.
    fn started_with(more: BTreeMap<String, String>) -> impl Iterator<Item = (OsString, OsString)> {
        std::env::vars_os().chain(
            more.into_iter()
                .map(|(name, value)| (OsString::from(name), OsString::from(value))),
        )
    }

    #[test]
    fn s_desktop_host_environment_c06_the_service_gets_only_the_allowed_names() {
        // Names no other test of this binary reads, so setting them here changes nothing else.
        std::env::set_var("MW_C06_PROBE_API_KEY", "sk-test-not-a-key");
        std::env::set_var("MW_C06_PROBE_OPTIONS", "--require=/tmp/x.js");
        std::env::set_var("MOLIS_WORK_C06_PROBE_API_KEY", "sk-test-not-a-key");
        std::env::set_var("LC_C06_PROBE_TOKEN", "not-a-token");
        std::env::set_var("LC_C06_PROBE", "C.UTF-8");
        let more = BTreeMap::from([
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
        let output = set_allowed(&mut command, started_with(more))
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
            "nor one handed in with the rest"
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
    fn blind02_c06_only_the_listed_names_are_allowed() {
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

        let more = BTreeMap::from([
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
        let output = set_allowed(&mut command, started_with(more))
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
