use crate::native_language::tr;
use tauri::Url;

/// The headers a `mailto:` link may carry. Anything else (`attach`, `from`, …) is refused: a link
/// must not be able to attach a local file or forge a sender.
const MAILTO_HEADERS: [&str; 5] = ["subject", "body", "cc", "bcc", "to"];

fn mailbox(address: &str) -> bool {
    let Some((local, domain)) = address.split_once('@') else {
        return false;
    };
    let local_ok = !local.is_empty()
        && local.len() <= 64
        && local
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".!#$&'*+/=?^_`{|}~-".contains(&byte));
    let domain_ok = !domain.is_empty()
        && domain.len() <= 253
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        });
    local_ok && domain_ok
}

fn mailboxes(list: &str) -> bool {
    list.split(',').all(|address| mailbox(address.trim()))
}

/// `mailto:` (BLIND-05): one or more plain addresses, and only the ordinary headers.
fn valid_mailto(url: &Url) -> bool {
    let addresses = url.path();
    let has_to = url
        .query_pairs()
        .any(|(key, _)| key.eq_ignore_ascii_case("to"));
    (!addresses.is_empty() || has_to)
        && (addresses.is_empty() || mailboxes(addresses))
        && url.host_str().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
        && url.query_pairs().all(|(key, value)| {
            let key = key.to_ascii_lowercase();
            MAILTO_HEADERS.contains(&key.as_str())
                && (!matches!(key.as_str(), "to" | "cc" | "bcc") || mailboxes(&value))
        })
}

fn validated_external_url(value: &str) -> Result<Url, String> {
    if value.len() > 4096 {
        return Err(tr(
            "链接太长，无法打开。",
            "This link is too long to open.",
            "URL が長すぎるため開けません。",
        )
        .into());
    }
    let url = Url::parse(value).map_err(|_| {
        tr(
            "链接格式无效，无法打开。",
            "This link isn’t valid.",
            "無効な URL です。",
        )
    })?;
    let web = matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none();
    let mail = url.scheme() == "mailto" && valid_mailto(&url);
    if !web && !mail {
        return Err(tr(
            "只能打开不含账号密码的 HTTP、HTTPS 网页链接或邮件地址链接。",
            "Only HTTP or HTTPS links without embedded credentials, or email links, can be opened.",
            "認証情報を含まない HTTP・HTTPS のリンク、またはメールのリンクのみ開けます。",
        )
        .into());
    }
    Ok(url)
}

/// Hands the link to the system (the default browser or mail app) and returns at once: the opener
/// runs on its own and is reaped off the caller's thread, so neither IPC nor the UI waits on it.
fn launch_external_browser(url: &Url) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let opener = "/usr/bin/open";
    #[cfg(not(target_os = "macos"))]
    let opener = "xdg-open";
    let mut child = std::process::Command::new(opener)
        .arg(url.as_str())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|error| {
            eprintln!("open_external_url spawn error: {error}");
            tr(
                "没能打开系统浏览器，请稍后再试。",
                "Couldn’t open your default browser. Please try again.",
                "既定のブラウザーを開けませんでした。もう一度お試しください。",
            )
            .to_string()
        })?;
    let _ = std::thread::Builder::new()
        .name("molis-open-external-wait".into())
        .spawn(move || {
            let _ = child.wait();
        });
    Ok(())
}

pub(crate) fn new_window_target(url: &Url) -> Option<Url> {
    validated_external_url(url.as_str()).ok()
}

/// Handles `window.open` / `target="_blank"` from the main WebView: opens safe HTTP(S) and
/// `mailto:` links with the system off the UI thread while the caller returns
/// `NewWindowResponse::Deny`.
pub(crate) fn handle_new_window_request(url: &Url) {
    let Some(safe) = new_window_target(url) else {
        return;
    };
    let _ = std::thread::Builder::new()
        .name("molis-open-external".into())
        .spawn(move || {
            if let Err(error) = launch_external_browser(&safe) {
                eprintln!("on_new_window open browser error: {error}");
            }
        });
}

/// The main-window capability permits this command only from Molis Work's local host.
#[tauri::command]
pub fn open_external_url(url: String) -> Result<(), String> {
    let url = validated_external_url(&url)?;
    launch_external_browser(&url)
}

#[cfg(test)]
mod tests {
    use super::{new_window_target, validated_external_url};
    use tauri::Url;

    #[test]
    fn web_links_preserve_paths_query_and_fragments() {
        let url = "https://example.com/docs?a=1&b=2#section";
        assert_eq!(validated_external_url(url).unwrap().as_str(), url);
        assert!(validated_external_url("http://127.0.0.1:4173/projects/demo/").is_ok());
    }

    // BLIND-05: plain mail links open in the mail app, as the workbench's plugin frames allow.
    #[test]
    fn blind05_plain_mailto_links_are_allowed() {
        for url in [
            "mailto:person@example.com",
            "mailto:a@example.com,b.c+tag@mail.example.org",
            "mailto:person@example.com?subject=Hello%20there&body=Line%0Atwo",
            "mailto:?to=person@example.com&cc=other@example.com",
        ] {
            assert!(validated_external_url(url).is_ok(), "refused {url}");
        }
    }

    // C-03 / S-14: script, file, data and credentialed targets stay refused; a mail link can
    // neither attach a file, forge headers nor hide anything that is not an address.
    #[test]
    fn rejects_executable_file_credential_and_malformed_targets() {
        for url in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,hello",
            "https://user:secret@example.com/",
            "https://user@example.com/",
            "https://",
            "--args /bin/sh",
            "mailto:",
            "mailto:person",
            "mailto:javascript:alert(1)",
            "mailto:person@example.com?attach=/etc/passwd",
            "mailto:person@example.com?attachment=file:///etc/passwd",
            "mailto:person@example.com?from=boss@example.com",
            "mailto:person@example.com?cc=javascript:alert(1)",
            "mailto:person@example.com#fragment",
            "mailto:person@-bad-.example",
            "mailto:per%0Ason@example.com",
            "mailto://user:secret@example.com",
        ] {
            assert!(validated_external_url(url).is_err(), "accepted {url}");
        }
        assert!(
            validated_external_url(&format!("https://example.com/{}", "x".repeat(4096))).is_err()
        );
    }

    #[test]
    fn new_window_target_allows_only_safe_web_and_mail_urls() {
        let oauth = Url::parse("https://accounts.example.com/oauth?state=abc&redirect=1").unwrap();
        assert_eq!(new_window_target(&oauth), Some(oauth));
        let local = Url::parse("http://127.0.0.1:4173/projects/demo").unwrap();
        assert_eq!(new_window_target(&local), Some(local));
        let mail = Url::parse("mailto:person@example.com").unwrap();
        assert_eq!(new_window_target(&mail), Some(mail));
        for blocked in [
            "javascript:alert(1)",
            "file:///etc/passwd",
            "data:text/html,<script>alert(1)</script>",
            "about:blank",
            "mailto:person@example.com?attach=/etc/passwd",
            "https://user:secret@example.com/oauth",
        ] {
            let parsed = Url::parse(blocked).unwrap();
            assert_eq!(new_window_target(&parsed), None, "accepted {blocked}");
        }
    }
}
