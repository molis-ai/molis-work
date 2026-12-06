use crate::native_language::tr;
use tauri::Url;

/// One `mailto:` address: the plain characters of an address's local part, `@`, and a host name.
fn plain_address(address: &str) -> bool {
    let Some((local, domain)) = address.split_once('@') else {
        return false;
    };
    !local.is_empty()
        && local
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b".!#$&'*+/=?^_`{|}~-".contains(&byte))
        && !domain.is_empty()
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}

/// A `mailto:` link the mail app may take (BLIND-05): one or more plain addresses separated by
/// commas, and optionally the usual `?subject=…&body=…` fields, which the URL parser has already
/// percent-encoded.
fn valid_mailto(url: &Url) -> bool {
    url.scheme() == "mailto"
        && url.host_str().is_none()
        && !url.path().is_empty()
        && url.path().split(',').all(plain_address)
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
    if !web && !valid_mailto(&url) {
        return Err(tr(
            "只能打开不含账号密码的网页链接或邮件地址。",
            "Only web links without embedded credentials, or email addresses, can be opened.",
            "認証情報を含まない Web リンクまたはメールアドレスのみ開けます。",
        )
        .into());
    }
    Ok(url)
}

/// The system's own opener for a link or a folder, given its single argument directly (no shell,
/// `C-06`): `open` on macOS, `xdg-open` on Linux and other Unix desktops, Explorer on Windows.
fn system_opener() -> &'static str {
    if cfg!(target_os = "macos") {
        "/usr/bin/open"
    } else if cfg!(target_os = "windows") {
        "explorer.exe"
    } else {
        "xdg-open"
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
