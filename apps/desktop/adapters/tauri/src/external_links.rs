use crate::native_language::tr;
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
    if web {
        return Ok(url);
    }
    rebuilt_mailto(&url).ok_or_else(|| {
        tr(
            "只能打开不含账号密码的网页链接或邮件地址。",
            "Only web links without embedded credentials, or email addresses, can be opened.",
            "認証情報を含まない Web リンクまたはメールアドレスのみ開けます。",
        )
        .into()
    })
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

/// Hands `target` to the system opener and returns at once; a thread of its own waits for the
/// opener to finish so no IPC call or window event waits on it (BLIND-05). False only when the
/// opener could not be started.
pub(crate) fn open_with_system(target: std::ffi::OsString) -> bool {
    match std::process::Command::new(system_opener())
        .arg(target)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    {
        Ok(mut child) => {
            let _ = std::thread::Builder::new()
                .name("molis-open-external".into())
                .spawn(move || match child.wait() {
                    Ok(status) if !status.success() => {
                        eprintln!("system opener exited with {status}")
                    }
                    Ok(_) => {}
                    Err(error) => eprintln!("system opener wait error: {error}"),
                });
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
pub fn open_external_url(url: String) -> Result<(), String> {
    let url = validated_external_url(&url)?;
    if open_with_system(url.as_str().into()) {
        Ok(())
    } else {
        Err(tr(
            "没能打开这个链接，请稍后再试。",
            "Couldn’t open this link. Please try again.",
            "このリンクを開けませんでした。もう一度お試しください。",
        )
        .into())
    }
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
