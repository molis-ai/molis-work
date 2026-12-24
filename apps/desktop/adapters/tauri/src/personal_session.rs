use crate::loopback_http;
use crate::native_language::{text, words};
use serde::Serialize;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::Url;

const LOGIN_ENTRY: &str = "/api/personal/login?entry=1";
static SEQUENCE: AtomicU64 = AtomicU64::new(0);
const MAX_BODY_BYTES: usize = 65536;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(35);

fn account_url(path: &str, method: &str) -> Result<Url, String> {
    let unsupported = || text(words::SESSION_ACCOUNT_REQUEST_ISNT_SUPPORTED).to_string();
    if path.len() > 8192
        || !path.starts_with("/api/personal/")
        || path.contains(['\r', '\n', '\\', '#'])
    {
        return Err(unsupported());
    }
    let url = Url::parse(&format!("{}{path}", crate::host_port::origin()))
        .map_err(|_| text(words::SESSION_ACCOUNT_SERVICE_ADDRESS_ISNT_VALID))?;
    let allowed = match method {
        "GET" => url.path() == "/api/personal/status" || path == LOGIN_ENTRY,
        "POST" => matches!(
            url.path(),
            "/api/personal/login"
                | "/api/personal/login-cancel"
                | "/api/personal/switch"
                | "/api/personal/logout"
                | "/api/personal/space"
                | "/api/personal/prepare"
        ),
        _ => false,
    };
    if !allowed || url.origin().ascii_serialization() != crate::host_port::origin() {
        return Err(unsupported());
    }
    Ok(url)
}

fn read_token(name: &str) -> Result<String, String> {
    let value = std::fs::read_to_string(
        crate::web_service::molis_work_home()
            .join("config")
            .join(name),
    )
    .map_err(|_| text(words::SESSION_COULDNT_READ_LOCAL_ACCOUNT_CREDENTIALS))?;
    let value = value.trim();
    if !(32..=512).contains(&value.len())
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(text(words::SESSION_LOCAL_ACCOUNT_CREDENTIALS_ARENT_VALID).into());
    }
    Ok(value.to_owned())
}

#[derive(Debug, Serialize)]
pub(crate) struct AccountResponse {
    status: u16,
    body: serde_json::Value,
}

struct PersonalHttpRequest<'a> {
    address: SocketAddr,
    host: &'a str,
    origin: &'a str,
    method: &'a str,
    target: &'a str,
    login_nonce: Option<&'a str>,
    native: &'a str,
    control: &'a str,
    timeout: Duration,
}

fn unreachable_message() -> String {
    text(words::SESSION_CANT_REACH_LOCAL_ACCOUNT_SERVICE).to_string()
}

fn incomplete_message() -> String {
    text(words::SESSION_ACCOUNT_RESPONSE_WAS_INCOMPLETE_PLEASE).to_string()
}

fn too_large_message() -> String {
    text(words::SESSION_ACCOUNT_RESPONSE_TOO_LARGE).to_string()
}

fn invalid_format_message() -> String {
    text(words::SESSION_ACCOUNT_RESPONSE_FORMAT_ISNT_VALID).to_string()
}

fn format_request_target(url: &Url) -> String {
    match url.query() {
        Some(query) => format!("{}?{query}", url.path()),
        None => url.path().to_string(),
    }
}

fn login_header<'a>(req: &PersonalHttpRequest<'a>) -> Result<Option<&'a str>, String> {
    match req.login_nonce {
        None => Ok(None),
        Some(nonce)
            if req.method == "POST"
                && req.target == LOGIN_ENTRY
                && nonce.len() == 43
                && nonce
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-')) =>
        {
            Ok(Some(nonce))
        }
        Some(_) => Err(invalid_format_message()),
    }
}

/// This Home's native session credential, which the Host made for the desktop shell alone.
pub(crate) fn native_session() -> Result<String, String> {
    read_token("native-session-token")
}

pub(crate) fn idempotency_key() -> Result<String, String> {
    let time = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| text(words::FOLDER_FILES_SYSTEM_CLOCK_ISNT_VALID).to_string())?
        .as_nanos();
    Ok(format!(
        "native-account-{time}-{}",
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ))
}

/// GET /api/personal/status authenticates the peer via the same-connection HMAC challenge and
/// carries no `x-molis-work-control-token`; a POST carries it with an idempotency key and `{}`.
fn send_authenticated_request(req: &PersonalHttpRequest<'_>) -> Result<AccountResponse, String> {
    let key = if req.method == "GET" {
        None
    } else {
        Some(idempotency_key()?)
    };
    let mut headers = vec![("x-molis-work-native-session", req.native)];
    if let Some(nonce) = login_header(req)? {
        headers.push(("x-molis-account-login", nonce));
    }
    if let Some(key) = key.as_deref() {
        headers.push(("x-molis-work-control-token", req.control));
        headers.push(("x-molis-work-idempotency-key", key));
    }
    let body: &[u8] = if key.is_some() { b"{}" } else { b"" };
    let head = loopback_http::Head {
        method: req.method,
        target: req.target,
        host: req.host,
        origin: req.origin,
        content_type: key.is_some().then_some("application/json"),
        content_length: key.is_some().then_some(body.len() as u64),
        headers: &headers,
    };
    let response = loopback_http::exchange(
        req.address,
        req.control,
        &head,
        body,
        CONNECT_TIMEOUT,
        req.timeout,
        Some(MAX_BODY_BYTES),
    )
    .map_err(|failure| match failure {
        loopback_http::Failure::Unreachable | loopback_http::Failure::Invalid => {
            unreachable_message()
        }
        loopback_http::Failure::Refused(message) => message,
        loopback_http::Failure::Incomplete => incomplete_message(),
        loopback_http::Failure::TooLarge => too_large_message(),
    })?;
    let body = serde_json::from_slice(&response.body).map_err(|_| invalid_format_message())?;
    Ok(AccountResponse {
        status: response.status,
        body,
    })
}

// Tauri capability grants only the main loopback WebView access. No arbitrary
// destination, headers or body are accepted; no native credential reaches JS.
#[tauri::command]
pub(crate) async fn personal_account_request(
    path: String,
    method: String,
    login_nonce: Option<String>,
) -> Result<AccountResponse, String> {
    let url = account_url(&path, &method)?;
    tauri::async_runtime::spawn_blocking(move || {
        request_account(&url, &method, login_nonce.as_deref())
    })
    .await
    .map_err(|_| unreachable_message())?
}

fn request_account(
    url: &Url,
    method: &str,
    login_nonce: Option<&str>,
) -> Result<AccountResponse, String> {
    let native = native_session()?;
    let control = read_token("web-control-token")?;
    send_authenticated_request(&PersonalHttpRequest {
        address: crate::host_port::address(),
        host: &crate::host_port::host(),
        origin: &crate::host_port::origin(),
        method,
        target: &format_request_target(url),
        login_nonce,
        native: &native,
        control: &control,
        timeout: REQUEST_TIMEOUT,
    })
}

/// Whether somebody is signed in. A Host that has just started takes up the kept sign-in with this question, and refuses the shell's other
/// calls until somebody has asked it.
#[cfg(target_os = "macos")]
pub(crate) fn signed_in() -> Result<bool, String> {
    let url = account_url("/api/personal/status", "GET")?;
    let answer = request_account(&url, "GET", None)?;
    says_who(&answer).ok_or_else(invalid_format_message)
}

/// None when the answer says nothing about the person.
#[cfg(target_os = "macos")]
fn says_who(answer: &AccountResponse) -> Option<bool> {
    let identity = answer
        .body
        .get("identity")
        .filter(|_| answer.status == 200)?;
    Some(!identity.is_null())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::thread;

    #[cfg(target_os = "macos")]
    #[test]
    fn only_an_answer_without_a_person_says_that_nobody_is_signed_in() {
        let said = |status, body| says_who(&AccountResponse { status, body });
        assert_eq!(
            said(200, serde_json::json!({ "identity": null })),
            Some(false)
        );
        assert_eq!(
            said(200, serde_json::json!({ "identity": { "userId": "a" } })),
            Some(true)
        );
        assert_eq!(said(503, serde_json::json!({ "identity": null })), None);
        assert_eq!(said(200, serde_json::json!({})), None);
    }

    const TEST_CONTROL: &str = "personal-session-test-control-key-0123456789";
    const TEST_NONCE: &str = "abcdefghijklmnopqrstuvwxyz0123456789_-ABCDE";
    const TEST_NATIVE: &str = "personal-session-test-native-key-0123456789";
    const HEALTH_BODY: &str = r#"{"status":"ok","desktop_tui":true}"#;

    fn signed_health(challenge: &str, key: &str) -> String {
        let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).unwrap();
        mac.update(challenge.as_bytes());
        mac.update(b"\n");
        mac.update(HEALTH_BODY.as_bytes());
        let proof = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
        format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nx-molis-work-proof: {proof}\r\n\r\n{HEALTH_BODY}",
            HEALTH_BODY.len()
        )
    }

    fn read_http_head(reader: &mut BufReader<TcpStream>) -> String {
        let mut head = String::new();
        loop {
            let mut line = String::new();
            let read = reader.read_line(&mut line).unwrap_or(0);
            if read == 0 {
                break;
            }
            head.push_str(&line);
            if line == "\r\n" {
                break;
            }
        }
        head
    }

    #[test]
    fn native_bridge_only_targets_fixed_account_routes() {
        assert_eq!(
            account_url("/api/personal/status?attempt=test", "GET")
                .unwrap()
                .host_str(),
            Some("127.0.0.1")
        );
        assert!(account_url("/api/personal/login?returnTo=%2F", "POST").is_ok());
        assert!(account_url("/api/personal/login-cancel?attempt=attempt", "POST").is_ok());
        assert!(account_url("/api/personal/space?kind=personal", "POST").is_ok());
        assert!(account_url(
            "/api/personal/prepare?action=ack&page=page&id=preparation",
            "POST"
        )
        .is_ok());
        for path in [
            "https://evil.test/",
            "//127.0.0.1:9999/",
            "/api/personal/../pages",
            "/api/personal/native-attach",
            "/api/personal/local",
            "/account/callback",
            "/api/personal/login\r\nHeader:x",
        ] {
            assert!(account_url(path, "POST").is_err());
        }
        assert_eq!(
            format_request_target(&account_url(LOGIN_ENTRY, "GET").unwrap()),
            LOGIN_ENTRY
        );
        assert!(account_url("/api/personal/login", "GET").is_err());
        assert!(account_url("/api/personal/login?entry=0", "GET").is_err());
        assert!(account_url("/api/personal/login?entry=1&extra=1", "GET").is_err());
        assert!(account_url("/api/personal/status", "DELETE").is_err());
    }

    #[test]
    fn login_retry_only_forwards_the_owning_attempt_to_the_entry_post() {
        let nonce = "a".repeat(43);
        let mut req = PersonalHttpRequest {
            address: crate::host_port::address(),
            host: "127.0.0.1:4173",
            origin: "http://127.0.0.1:4173",
            method: "POST",
            target: LOGIN_ENTRY,
            login_nonce: Some(&nonce),
            native: TEST_NATIVE,
            control: TEST_CONTROL,
            timeout: REQUEST_TIMEOUT,
        };
        assert_eq!(login_header(&req).unwrap(), Some(nonce.as_str()));
        req.method = "GET";
        assert!(login_header(&req).is_err());
        req.method = "POST";
        req.target = "/api/personal/logout";
        assert!(login_header(&req).is_err());
        req.target = LOGIN_ENTRY;
        let malformed = format!("{}\r\nX:1", "a".repeat(38));
        req.login_nonce = Some(&malformed);
        assert!(login_header(&req).is_err());
    }

    #[test]
    fn sys14_personal_request_refuses_unverified_peer_without_sending_any_secret() {
        for (method, target) in [
            ("GET", "/api/personal/status"),
            ("GET", LOGIN_ENTRY),
            ("POST", "/api/personal/login"),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let first = read_http_head(&mut reader);
                assert!(!first.contains(TEST_CONTROL));
                assert!(!first.contains(TEST_NATIVE));
                let challenge = first
                    .split("challenge=")
                    .nth(1)
                    .unwrap()
                    .split(' ')
                    .next()
                    .unwrap();
                let forged = signed_health(challenge, "wrong-home-control-key");
                socket.write_all(forged.as_bytes()).unwrap();
                let mut follow_up = String::new();
                let _ = reader.read_to_string(&mut follow_up);
                assert!(
                    follow_up.is_empty(),
                    "must not send any follow-up bytes after failed HMAC auth: {follow_up:?}"
                );
            });
            let host = address.to_string();
            let origin = format!("http://{host}");
            let req = PersonalHttpRequest {
                address,
                host: &host,
                origin: &origin,
                method,
                target,
                login_nonce: None,
                native: TEST_NATIVE,
                control: TEST_CONTROL,
                timeout: Duration::from_secs(5),
            };
            assert!(send_authenticated_request(&req).is_err());
            server.join().unwrap();
        }
    }

    #[test]
    fn sys14_personal_request_reuses_authenticated_socket_and_omits_control_token_on_get() {
        for (method, target, expect_control) in [
            ("GET", "/api/personal/status?attempt=1", false),
            ("GET", LOGIN_ENTRY, false),
            ("POST", "/api/personal/login", true),
            ("POST", LOGIN_ENTRY, true),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let address = listener.local_addr().unwrap();
            let server = thread::spawn(move || {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut reader = BufReader::new(socket.try_clone().unwrap());
                let first = read_http_head(&mut reader);
                assert!(!first.contains(TEST_CONTROL));
                assert!(!first.contains(TEST_NATIVE));
                let challenge = first
                    .split("challenge=")
                    .nth(1)
                    .unwrap()
                    .split(' ')
                    .next()
                    .unwrap();
                let answer = signed_health(challenge, TEST_CONTROL);
                socket.write_all(answer.as_bytes()).unwrap();

                let second = read_http_head(&mut reader);
                assert!(second.contains(&format!("x-molis-work-native-session: {TEST_NATIVE}")));
                assert_eq!(
                    second.contains("x-molis-work-control-token:"),
                    expect_control,
                    "{method} request control token header mismatch: {second}"
                );
                assert_eq!(
                    second.contains(&format!("x-molis-account-login: {TEST_NONCE}\r\n")),
                    target == LOGIN_ENTRY && method == "POST"
                );
                if expect_control {
                    let expected_control = format!("x-molis-work-control-token: {TEST_CONTROL}");
                    assert!(second.contains(&expected_control));
                    assert!(second.contains("x-molis-work-idempotency-key: native-account-"));
                    let mut body = [0_u8; 2];
                    reader.read_exact(&mut body).unwrap();
                    assert_eq!(&body, b"{}");
                }
                let payload = r#"{"ok":true}"#;
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{payload}",
                    payload.len()
                );
                socket.write_all(response.as_bytes()).unwrap();
            });
            let host = address.to_string();
            let origin = format!("http://{host}");
            let req = PersonalHttpRequest {
                address,
                host: &host,
                origin: &origin,
                method,
                target,
                login_nonce: (target == LOGIN_ENTRY && method == "POST").then_some(TEST_NONCE),
                native: TEST_NATIVE,
                control: TEST_CONTROL,
                timeout: Duration::from_secs(5),
            };
            let result = send_authenticated_request(&req).unwrap();
            assert_eq!(result.status, 200);
            assert_eq!(result.body, serde_json::json!({ "ok": true }));
            server.join().unwrap();
        }
    }
}
