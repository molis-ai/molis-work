use crate::native_language::{text, words};
use tauri::Url;

/// One `mailto:` address: a local part of `[A-Za-z0-9._+-]`, `@`, and a host name.
fn plain_address(address: &str) -> bool {
    let Some((local, domain)) = address.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && local
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'+' | b'-'))
        && !domain.is_empty()
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}

fn plain_addresses(list: &str) -> bool {
    !list.is_empty() && list.split(',').all(plain_address)
}

/// A `mailto:` link the mail app may take (BLIND-05), rebuilt from what it is allowed to say: one
/// or more plain addresses, and only the `subject`, `body` and `cc` fields (a `cc` only of plain
/// addresses). Every other field, `attach` and `bcc` among them, is dropped: some mail clients
/// attach a local file named by `attach=`, and a page must not be able to make the person send one.
fn rebuilt_mailto(url: &Url) -> Option<Url> {
    if url.scheme() != "mailto" || url.host_str().is_some() || !plain_addresses(url.path()) {
        return None;
    }
    // The fields are kept as written (the parser has already percent-encoded them), so a literal
    // `+` stays a plus and nothing is decoded and encoded again.
    let fields: Vec<&str> = url
        .query()
        .unwrap_or("")
        .split('&')
        .filter(|field| match field.split_once('=') {
            Some(("subject" | "body", _)) => true,
            Some(("cc", list)) => plain_addresses(list),
            _ => false,
        })
        .collect();
    let mut rebuilt = format!("mailto:{}", url.path());
    if !fields.is_empty() {
        rebuilt.push('?');
        rebuilt.push_str(&fields.join("&"));
    }
    Url::parse(&rebuilt).ok()
}

fn validated_external_url(value: &str) -> Result<Url, String> {
    if value.len() > 4096 {
        return Err(text(words::LINKS_LINK_TOO_LONG_OPEN).into());
    }
    let url = Url::parse(value).map_err(|_| text(words::LINKS_LINK_ISNT_VALID))?;
    let web = matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none();
    if web {
        return Ok(url);
    }
    rebuilt_mailto(&url).ok_or_else(|| text(words::LINKS_ONLY_WEB_LINKS_WITHOUT_EMBEDDED).into())
}

/// The system's own opener for a link or a folder, by absolute path and given its single argument
/// directly (no shell, `C-06`): `open` on macOS, `xdg-open` on Linux and other Unix desktops. The
/// desktop builds only for Unix.
fn system_opener() -> &'static str {
    if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else {
        "/usr/bin/xdg-open"
    }
}

fn spawn_opener(target: std::ffi::OsString) -> std::io::Result<std::process::Child> {
    std::process::Command::new(system_opener())
        .arg(target)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
}

#[cfg(any(target_os = "macos", test))]
const MACOS_OPENER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
#[cfg(any(not(target_os = "macos"), test))]
const XDG_OPEN_STARTUP_POLL: std::time::Duration = std::time::Duration::from_millis(500);

fn reap_in_background(mut child: std::process::Child) {
    let _ = std::thread::Builder::new()
        .name("molis-open-external".into())
        .spawn(move || match child.wait() {
            Ok(status) if !status.success() => {
                eprintln!("system opener exited with {status}")
            }
            Ok(_) => {}
            Err(error) => eprintln!("system opener wait error: {error}"),
        });
}

/// Only workers call this. A successful spawn alone does not mean the system accepted the target.
///
/// On macOS, `/usr/bin/open` only submits a LaunchServices request and exits, so we wait with a
/// finite timeout and kill/reap a stalled helper. On Linux, `xdg-open` may stay alive as long as
/// the launched browser remains open, so we poll briefly for immediate startup failure and then
/// hand off reaping to a background thread.
pub(crate) fn confirmed_open(target: std::ffi::OsString) -> bool {
    let child = match spawn_opener(target) {
        Ok(child) => child,
        Err(error) => {
            eprintln!("system opener spawn error: {error}");
            return false;
        }
    };
    #[cfg(target_os = "macos")]
    {
        wait_bounded_confirmed(child, MACOS_OPENER_TIMEOUT)
    }
    #[cfg(not(target_os = "macos"))]
    {
        wait_startup_then_detach(child, XDG_OPEN_STARTUP_POLL)
    }
}

#[cfg(any(target_os = "macos", test))]
fn wait_bounded_confirmed(mut child: std::process::Child, timeout: std::time::Duration) -> bool {
    wait_bounded(&mut child, timeout).is_ok_and(|status| status.success())
}

/// macOS `open` only submits a request. Bound that helper, never Finder or a program
/// launched by xdg-open (which may run for as long as its window is open).
pub(crate) fn open_folder(target: std::ffi::OsString) -> std::io::Result<()> {
    let child = spawn_opener(target)?;
    #[cfg(target_os = "macos")]
    {
        let mut child = child;
        let status = wait_bounded(&mut child, MACOS_OPENER_TIMEOUT)?;
        if status.success() {
            Ok(())
        } else {
            Err(std::io::Error::other("system folder opener failed"))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        if wait_startup_then_detach(child, XDG_OPEN_STARTUP_POLL) {
            Ok(())
        } else {
            Err(std::io::Error::other("system folder opener failed"))
        }
    }
}

#[cfg(any(target_os = "macos", test))]
fn wait_bounded(
    child: &mut std::process::Child,
    timeout: std::time::Duration,
) -> std::io::Result<std::process::ExitStatus> {
    let start = std::time::Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        let remaining = timeout.saturating_sub(start.elapsed());
        if remaining.is_zero() {
            // A race with an accepted request is possible. Never retry it automatically.
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::ErrorKind::TimedOut.into());
        }
        std::thread::sleep(remaining.min(std::time::Duration::from_millis(40)));
    }
}

#[cfg(any(not(target_os = "macos"), test))]
fn wait_startup_then_detach(
    mut child: std::process::Child,
    startup_window: std::time::Duration,
) -> bool {
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) => {}
            Err(error) => {
                eprintln!("system opener poll error: {error}");
                reap_in_background(child);
                return false;
            }
        }
        let remaining = startup_window.saturating_sub(start.elapsed());
        if remaining.is_zero() {
            reap_in_background(child);
            return true;
        }
        std::thread::sleep(remaining.min(std::time::Duration::from_millis(40)));
    }
}

/// Hands `target` to the system opener and returns at once; a thread of its own waits for the
/// opener to finish so no IPC call or window event waits on it (BLIND-05). False only when the
/// opener could not be started.
pub(crate) fn open_with_system(target: std::ffi::OsString) -> bool {
    match spawn_opener(target) {
        Ok(child) => {
            reap_in_background(child);
            true
        }
        Err(error) => {
            eprintln!("system opener spawn error: {error}");
            false
        }
    }
}

pub(crate) fn new_window_target(url: &Url) -> Option<Url> {
    validated_external_url(url.as_str()).ok()
}

/// Handles `window.open` / `target="_blank"` from the main WebView: opens safe web and `mailto:`
/// links with the system while the caller returns `NewWindowResponse::Deny`.
pub(crate) fn handle_new_window_request(url: &Url) {
    if let Some(safe) = new_window_target(url) {
        open_with_system(safe.as_str().into());
    }
}

/// The main-window capability permits this command only from Molis Work's local host.
#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    let url = validated_external_url(&url)?;
    if tauri::async_runtime::spawn_blocking(move || confirmed_open(url.as_str().into()))
        .await
        .unwrap_or(false)
    {
        Ok(())
    } else {
        Err(text(words::LINKS_COULDNT_OPEN_LINK_PLEASE_TRY).into())
    }
}

#[cfg(test)]
mod tests {
    use super::{new_window_target, validated_external_url};
    use tauri::Url;

    #[test]
    fn opener_wait_bounds_are_finite() {
        use std::time::Duration;
        assert!(super::MACOS_OPENER_TIMEOUT > Duration::ZERO);
        assert!(super::MACOS_OPENER_TIMEOUT <= Duration::from_secs(15));
        assert!(super::XDG_OPEN_STARTUP_POLL > Duration::ZERO);
        assert!(super::XDG_OPEN_STARTUP_POLL <= Duration::from_secs(1));
    }

    #[test]
    fn bounded_opener_observes_failure_and_reaps_a_stalled_helper() {
        use std::process::Command;
        use std::time::Duration;

        for (program, success) in [("/usr/bin/true", true), ("/usr/bin/false", false)] {
            let mut child = Command::new(program).spawn().unwrap();
            let status = super::wait_bounded(&mut child, Duration::from_secs(5)).unwrap();
            assert_eq!(status.success(), success);
            let child = Command::new(program).spawn().unwrap();
            assert_eq!(
                super::wait_bounded_confirmed(child, Duration::from_secs(5)),
                success
            );
        }
        let mut stalled = Command::new("/bin/cat")
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let error = super::wait_bounded(&mut stalled, Duration::ZERO).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::TimedOut);
        assert!(stalled.try_wait().unwrap().is_some());

        let stalled_confirmed = Command::new("/bin/cat")
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        assert!(!super::wait_bounded_confirmed(
            stalled_confirmed,
            Duration::from_millis(50)
        ));
    }

    #[test]
    fn startup_poll_detects_immediate_failure_and_detaches_long_running_helper() {
        use std::io::Write;
        use std::process::Command;
        use std::time::{Duration, Instant};

        let ok_child = Command::new("/usr/bin/true").spawn().unwrap();
        assert!(super::wait_startup_then_detach(
            ok_child,
            Duration::from_secs(5)
        ));

        let fail_child = Command::new("/usr/bin/false").spawn().unwrap();
        assert!(!super::wait_startup_then_detach(
            fail_child,
            Duration::from_secs(5)
        ));

        // Simulate `xdg-open` staying alive with the browser window: must return true promptly
        // without killing the child, and hand reaping to the background thread.
        let mut long_lived = Command::new("/bin/cat")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .spawn()
            .unwrap();
        let mut stdin = long_lived.stdin.take().unwrap();
        let started = Instant::now();
        assert!(super::wait_startup_then_detach(
            long_lived,
            Duration::from_millis(50)
        ));
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "long-lived opener must not block past startup poll window"
        );
        // The child stays alive (not killed) until its stream closes, then the reaper thread reaps it.
        stdin.write_all(b"alive\n").unwrap();
        drop(stdin);
    }

    #[test]
    fn web_links_preserve_paths_query_and_fragments() {
        let url = "https://example.com/docs?a=1&b=2#section";
        assert_eq!(validated_external_url(url).unwrap().as_str(), url);
        assert!(validated_external_url("http://127.0.0.1:4173/projects/demo/").is_ok());
    }

    #[test]
    fn blind05_plain_mailto_links_open_with_their_fields() {
        for url in [
            "mailto:person@example.com",
            "mailto:a.b+tag@mail.example.co.jp,second@example.org",
            "mailto:person@example.com?subject=Hello%20there&body=Line%201",
        ] {
            assert_eq!(validated_external_url(url).unwrap().as_str(), url);
            assert!(
                new_window_target(&Url::parse(url).unwrap()).is_some(),
                "{url}"
            );
        }
    }

    #[test]
    fn blind05_mailto_keeps_only_subject_body_and_plain_cc_and_drops_attach_and_bcc() {
        for (given, opened) in [
            (
                "mailto:a@b.co?attach=/home/u/.ssh/id_rsa&bcc=x@evil.test",
                "mailto:a@b.co",
            ),
            (
                "mailto:a@b.co?subject=Hi&Attach=%2Fetc%2Fpasswd&attachment=x&bcc=x@evil.test&body=See%20you",
                "mailto:a@b.co?subject=Hi&body=See%20you",
            ),
            (
                "mailto:a@b.co?cc=c@d.co&cc=x@evil.test%0Abcc:y@evil.test&%61ttach=x",
                "mailto:a@b.co?cc=c@d.co",
            ),
            ("mailto:a@b.co?body=1+1", "mailto:a@b.co?body=1+1"),
        ] {
            let url = validated_external_url(given).unwrap();
            assert_eq!(url.as_str(), opened, "{given}");
            assert!(!url.as_str().to_ascii_lowercase().contains("attach"));
            assert!(!url.as_str().contains("bcc"));
            assert_eq!(
                new_window_target(&Url::parse(given).unwrap()).map(|url| url.to_string()),
                Some(opened.to_string()),
                "a page's window.open gets the same rebuilt link"
            );
        }
    }

    #[test]
    fn rejects_executable_file_credential_and_malformed_targets() {
        for url in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,hello",
            "mailto:",
            "mailto:?subject=no-address",
            "mailto:not-an-address",
            "mailto:person@",
            "mailto:per son@example.com",
            "mailto:person@exa_mple.com",
            "mailto:person@example..com",
            "mailto://person@example.com",
            "mailto:%22quoted%22@example.com",
            "mailto:a!b@example.com",
            "mailto:a/b@example.com",
            "https://user:secret@example.com/",
            "https://user@example.com/",
            "https://",
            "--args /bin/sh",
        ] {
            assert!(validated_external_url(url).is_err(), "accepted {url}");
        }
        assert!(
            validated_external_url(&format!("https://example.com/{}", "x".repeat(4096))).is_err()
        );
    }

    #[test]
    fn new_window_target_allows_only_safe_web_and_mailto_urls() {
        let oauth = Url::parse("https://accounts.example.com/oauth?state=abc&redirect=1").unwrap();
        assert_eq!(new_window_target(&oauth), Some(oauth));
        let local = Url::parse("http://127.0.0.1:4173/projects/demo").unwrap();
        assert_eq!(new_window_target(&local), Some(local));
        for blocked in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<script>alert(1)</script>",
            "about:blank",
            "mailto:javascript:alert(1)",
            "https://user:secret@example.com/oauth",
        ] {
            let parsed = Url::parse(blocked).unwrap();
            assert_eq!(new_window_target(&parsed), None, "accepted {blocked}");
        }
    }
}
