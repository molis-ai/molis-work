//! The one HTTP/1.1 client the desktop uses for this Home's Host on loopback (BLIND-08).
//!
//! Every request goes over a socket whose peer has first proved it holds this Home's control key
//! (`web_identity::authenticate`, S-14 / SYS-14): nothing but the challenge is written before that
//! proof, and the request then goes over that same socket. The account bridge, Shelf, the
//! context-directory upload and the system's banners all use it; only `web_identity` itself speaks `/health`.
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

const MAX_HEAD: usize = 8192;

/// Why an exchange did not produce a response. Each caller says it in its own words.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Failure {
    /// No socket, or the socket broke while the request was written or read.
    Unreachable,
    /// The peer did not prove this Home's control key (the message is `web_identity`'s).
    Refused(String),
    /// The response ended early or is not HTTP/1.x this client reads.
    Incomplete,
    /// The body is larger than the caller takes.
    TooLarge,
    /// A part of the request line or a header carries CR or LF; nothing was sent.
    Invalid,
}

/// A call the shell makes for itself: Shelf, a page's files, onboarding uploads, the person's notifications. The account bridge
/// (`personal_session`) makes the window's account calls and keeps its own rule for its reads.
pub(crate) struct ShellCall<'a> {
    pub method: &'a str,
    pub target: &'a str,
    pub content_type: Option<&'a str>,
    pub content_length: Option<u64>,
    /// Extra `(name, value)` pairs; the caller has already checked their values.
    pub headers: &'a [(&'a str, &'a str)],
}

/// The one place such a call gets its credentials: the control token and the native session
/// together, which is how the Host knows the desktop shell and gives it the signed-in person's
/// space. `send` gets the control token to prove the peer with, and the head to write to it.
pub(crate) fn shell_call<T>(
    call: &ShellCall<'_>,
    send: impl FnOnce(&str, &Head<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let control = crate::web_identity::control_token()?;
    let native = crate::personal_session::native_session()?;
    shell_call_as(call, &control, &native, send)
}

fn shell_call_as<T>(
    call: &ShellCall<'_>,
    control: &str,
    native: &str,
    send: impl FnOnce(&str, &Head<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let key = match call.method {
        "GET" => None,
        _ => Some(crate::personal_session::idempotency_key()?),
    };
    let mut headers = vec![
        ("x-molis-work-control-token", control),
        ("x-molis-work-native-session", native),
    ];
    headers.extend(
        key.as_deref()
            .map(|key| ("x-molis-work-idempotency-key", key)),
    );
    headers.extend_from_slice(call.headers);
    let (host, origin) = (crate::host_port::host(), crate::host_port::origin());
    send(
        control,
        &Head {
            method: call.method,
            target: call.target,
            host: &host,
            origin: &origin,
            content_type: call.content_type,
            content_length: call.content_length,
            headers: &headers,
        },
    )
}

/// The request line and headers. `headers` are extra `(name, value)` pairs; `Connection: close` is
/// always sent, so the response ends at EOF. A CR or LF anywhere in them refuses the request
/// before anything is written (no header can be smuggled in by a value).
pub(crate) struct Head<'a> {
    pub method: &'a str,
    pub target: &'a str,
    pub host: &'a str,
    pub origin: &'a str,
    pub content_type: Option<&'a str>,
    pub content_length: Option<u64>,
    pub headers: &'a [(&'a str, &'a str)],
}

impl Head<'_> {
    pub(crate) fn wire(&self) -> Result<String, Failure> {
        let parts = [self.method, self.target, self.host, self.origin]
            .into_iter()
            .chain(self.content_type)
            .chain(
                self.headers
                    .iter()
                    .flat_map(|(name, value)| [*name, *value]),
            );
        if parts.into_iter().any(|part| part.contains(['\r', '\n'])) {
            return Err(Failure::Invalid);
        }
        let mut wire = format!(
            "{} {} HTTP/1.1\r\nHost: {}\r\nOrigin: {}\r\nConnection: close\r\n",
            self.method, self.target, self.host, self.origin
        );
        if let Some(content_type) = self.content_type {
            wire.push_str(&format!("Content-Type: {content_type}\r\n"));
        }
        if let Some(length) = self.content_length {
            wire.push_str(&format!("Content-Length: {length}\r\n"));
        }
        for (name, value) in self.headers {
            wire.push_str(&format!("{name}: {value}\r\n"));
        }
        wire.push_str("\r\n");
        Ok(wire)
    }
}

#[derive(Debug)]
pub(crate) struct Response {
    pub status: u16,
    pub body: Vec<u8>,
}

impl Response {
    pub(crate) fn success(&self) -> bool {
        (200..300).contains(&self.status)
    }
}

/// A socket to `address` whose peer has proved this Home's control key; nothing else is sent yet.
pub(crate) fn open(
    address: SocketAddr,
    control: &str,
    connect: Duration,
) -> Result<TcpStream, Failure> {
    let mut stream = TcpStream::connect_timeout(&address, connect).map_err(|error| {
        eprintln!("loopback http connect error: {error}");
        Failure::Unreachable
    })?;
    crate::web_identity::authenticate(&mut stream, control).map_err(Failure::Refused)?;
    Ok(stream)
}

/// Writes `bytes` before `deadline`.
pub(crate) fn write_until(
    stream: &mut TcpStream,
    bytes: &[u8],
    deadline: Instant,
) -> Result<(), Failure> {
    let remaining = deadline.saturating_duration_since(Instant::now());
    if remaining.is_zero() {
        return Err(Failure::Unreachable);
    }
    stream
        .set_write_timeout(Some(remaining))
        .map_err(|_| Failure::Unreachable)?;
    stream.write_all(bytes).map_err(|error| {
        eprintln!("loopback http write error: {error}");
        Failure::Unreachable
    })
}

/// Reads the whole response (the request said `Connection: close`) before `deadline`, refreshing
/// the read timeout before every read so a slow peer cannot stretch it. `max_body`, when given, is
/// the largest decoded body the caller takes.
pub(crate) fn read_until(
    stream: &mut TcpStream,
    deadline: Instant,
    max_body: Option<usize>,
) -> Result<Response, Failure> {
    let mut raw = Vec::new();
    let mut buffer = [0_u8; 8192];
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(Failure::Incomplete);
        }
        stream
            .set_read_timeout(Some(remaining))
            .map_err(|_| Failure::Incomplete)?;
        match stream.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                raw.extend_from_slice(&buffer[..read]);
                match split(&raw) {
                    None if raw.len() > MAX_HEAD => return Err(Failure::Incomplete),
                    // A chunked body carries its sizes too; the decoded body is checked in `parse`.
                    Some((_, body))
                        if max_body.is_some_and(|limit| body.len() > limit + MAX_HEAD) =>
                    {
                        return Err(Failure::TooLarge)
                    }
                    _ => {}
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(Failure::Incomplete),
        }
    }
    parse(&raw, max_body)
}

/// One request with a body already in memory: open, write, read.
pub(crate) fn exchange(
    address: SocketAddr,
    control: &str,
    head: &Head<'_>,
    body: &[u8],
    connect: Duration,
    total: Duration,
    max_body: Option<usize>,
) -> Result<Response, Failure> {
    let deadline = Instant::now() + total;
    let mut stream = open(address, control, connect.min(total))?;
    let mut wire = head.wire()?.into_bytes();
    wire.extend_from_slice(body);
    write_until(&mut stream, &wire, deadline)?;
    read_until(&mut stream, deadline, max_body)
}

/// The Host's event stream, a line at a time for as long as it lasts. Answers its status; what a refusal says is not read.
pub(crate) fn follow(
    address: SocketAddr,
    control: &str,
    head: &Head<'_>,
    line: impl FnMut(&str),
) -> Result<u16, Failure> {
    let wait = Duration::from_secs(10);
    let mut stream = open(address, control, Duration::from_millis(800))?;
    write_until(&mut stream, head.wire()?.as_bytes(), Instant::now() + wait)?;
    // Silence is no fault of a stream: only its end, or that of the Host, is.
    stream
        .set_read_timeout(None)
        .map_err(|_| Failure::Unreachable)?;
    read_lines(BufReader::new(stream), line)
}

/// The Host writes each event whole, so the sizes of a chunked body stand on lines of their own and are none that `line` looks for.
fn read_lines(mut from: impl BufRead, mut line: impl FnMut(&str)) -> Result<u16, Failure> {
    let mut raw = Vec::new();
    let mut next = |raw: &mut Vec<u8>| {
        raw.clear();
        from.read_until(b'\n', raw)
            .map(|read| read > 0)
            .map_err(|_| Failure::Incomplete)
    };
    next(&mut raw)?;
    let status = std::str::from_utf8(&raw)
        .ok()
        .and_then(status_of)
        .ok_or(Failure::Incomplete)?;
    while (200..300).contains(&status) && next(&mut raw)? {
        if let Ok(text) = std::str::from_utf8(&raw) {
            line(text.trim_end_matches(['\r', '\n']));
        }
    }
    Ok(status)
}

fn split(raw: &[u8]) -> Option<(&[u8], &[u8])> {
    let position = raw.windows(4).position(|window| window == b"\r\n\r\n")?;
    Some((&raw[..position], &raw[position + 4..]))
}

fn status_of(line: &str) -> Option<u16> {
    let rest = line
        .strip_prefix("HTTP/1.1 ")
        .or_else(|| line.strip_prefix("HTTP/1.0 "))?;
    let code = rest.split_whitespace().next()?;
    (code.len() == 3 && code.bytes().all(|byte| byte.is_ascii_digit()))
        .then(|| code.parse().ok())
        .flatten()
}

/// A complete response as read off the socket: status, and the body after `Content-Length` or
/// chunked decoding.
pub(crate) fn parse(raw: &[u8], max_body: Option<usize>) -> Result<Response, Failure> {
    let (head, body) = split(raw).ok_or(Failure::Incomplete)?;
    if head.len() > MAX_HEAD {
        return Err(Failure::Incomplete);
    }
    let head = std::str::from_utf8(head).map_err(|_| Failure::Incomplete)?;
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(status_of)
        .ok_or(Failure::Incomplete)?;
    let mut length = None;
    let mut chunked = false;
    for line in lines.filter(|line| !line.is_empty()) {
        let (name, value) = line.split_once(':').ok_or(Failure::Incomplete)?;
        if name.trim().eq_ignore_ascii_case("content-length") {
            length = Some(
                value
                    .trim()
                    .parse::<usize>()
                    .map_err(|_| Failure::Incomplete)?,
            );
        } else if name.trim().eq_ignore_ascii_case("transfer-encoding") {
            chunked = value.to_ascii_lowercase().contains("chunked");
        }
    }
    let body = if chunked {
        decode_chunked(body).ok_or(Failure::Incomplete)?
    } else if let Some(expected) = length {
        if body.len() < expected {
            return Err(Failure::Incomplete);
        }
        body[..expected].to_vec()
    } else {
        body.to_vec()
    };
    if max_body.is_some_and(|limit| body.len() > limit) {
        return Err(Failure::TooLarge);
    }
    Ok(Response { status, body })
}

/// A chunked HTTP body put back together; None when it is cut short, overflows, lacks an explicit terminal chunk, or a chunk size cannot be read.
fn decode_chunked(body: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut index = 0;
    while index < body.len() {
        let line_end = body[index..]
            .windows(2)
            .position(|window| window == b"\r\n")
            .and_then(|offset| index.checked_add(offset))?;
        let size_line = std::str::from_utf8(&body[index..line_end]).ok()?;
        let size =
            usize::from_str_radix(size_line.split(';').next().unwrap_or("").trim(), 16).ok()?;
        index = line_end.checked_add(2)?;
        if size == 0 {
            let rest = body.get(index..)?;
            if rest.starts_with(b"\r\n") || rest.windows(4).any(|window| window == b"\r\n\r\n") {
                return Some(out);
            }
            return None;
        }
        let end = index.checked_add(size)?;
        if end > body.len() {
            return None;
        }
        out.extend_from_slice(&body[index..end]);
        let after = end.checked_add(2)?;
        if body.get(end..after) != Some(b"\r\n".as_ref()) {
            return None;
        }
        index = after;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stream_is_read_line_by_line_and_a_refusal_is_not() {
        let heard = |raw: &str| {
            let mut lines = Vec::new();
            let status = read_lines(raw.as_bytes(), |line| lines.push(line.to_string()));
            (status, lines)
        };
        let (status, lines) = heard(
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2b\r\nid: a:1\nevent: attention\ndata: {\"seq\":1}\n\n\r\n0\r\n\r\n",
        );
        assert_eq!(status, Ok(200));
        assert_eq!(
            lines
                .iter()
                .filter(|line| *line == "event: attention")
                .count(),
            1
        );
        assert_eq!(
            heard("HTTP/1.1 401 Unauthorized\r\n\r\nevent: attention\n"),
            (Ok(401), vec![])
        );
        assert_eq!(heard("nonsense\n").0, Err(Failure::Incomplete));
        assert_eq!(heard("").0, Err(Failure::Incomplete));
    }

    #[test]
    fn blind08_reads_identity_chunked_and_short_bodies() {
        let identity = b"HTTP/1.1 201 Created\r\nContent-Length: 2\r\n\r\n{}extra";
        let response = parse(identity, None).unwrap();
        assert_eq!(
            (response.status, response.body.as_slice()),
            (201, &b"{}"[..])
        );
        assert!(response.success());

        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{\"\r\n4\r\na\":1\r\n1\r\n}\r\n0\r\n\r\n";
        assert_eq!(parse(chunked, None).unwrap().body, br#"{"a":1}"#.to_vec());

        assert_eq!(
            parse(b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\n{}", None).unwrap_err(),
            Failure::Incomplete
        );
        assert_eq!(
            parse(
                b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\nff\r\nab",
                None
            )
            .unwrap_err(),
            Failure::Incomplete
        );
        assert_eq!(
            parse(b"SSH-2.0\r\n\r\n", None).unwrap_err(),
            Failure::Incomplete
        );
        assert_eq!(
            parse(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nabcd", Some(3)).unwrap_err(),
            Failure::TooLarge
        );
        assert!(!parse(b"HTTP/1.1 503 Service Unavailable\r\n\r\n", None)
            .unwrap()
            .success());
    }

    #[test]
    fn decode_chunked_rejects_overflow_and_premature_eof_without_terminal_chunk() {
        assert_eq!(decode_chunked(b"ffffffffffffffff\r\nabc\r\n"), None);
        assert_eq!(decode_chunked(b"4\r\nbody\r\n"), None);
        assert_eq!(decode_chunked(b"4\r\nbody\r\n0\r\n"), None);
        assert_eq!(decode_chunked(b""), None);
        assert_eq!(
            decode_chunked(b"4\r\nbody\r\n0\r\n\r\n"),
            Some(b"body".to_vec())
        );
        assert_eq!(
            decode_chunked(b"4\r\nbody\r\n0\r\nX-Trailer: ok\r\n\r\n"),
            Some(b"body".to_vec())
        );
        assert_eq!(
            parse(
                b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nbody\r\n",
                None
            )
            .unwrap_err(),
            Failure::Incomplete
        );
    }

    #[test]
    fn shell_calls_carry_both_credentials_and_a_new_key_for_every_write() {
        let wire = |method: &str, headers: &[(&str, &str)]| {
            let call = ShellCall {
                method,
                target: "/api/platform/shelf/items",
                content_type: None,
                content_length: None,
                headers,
            };
            shell_call_as(&call, "control", "native", |control, head| {
                assert_eq!(control, "control");
                head.wire().map_err(|_| "refused".to_string())
            })
        };
        let read = wire("GET", &[]).unwrap();
        assert!(read.contains("x-molis-work-control-token: control\r\n"));
        assert!(read.contains("x-molis-work-native-session: native\r\n"));
        assert!(!read.contains("x-molis-work-idempotency-key"));
        let key = |wire: &str| {
            wire.lines()
                .find_map(|line| line.strip_prefix("x-molis-work-idempotency-key: "))
                .map(str::to_string)
                .unwrap()
        };
        let write = wire("POST", &[("x-molis-plugin-page", "page")]).unwrap();
        assert!(write.contains("x-molis-work-native-session: native\r\n"));
        assert!(write.contains("x-molis-plugin-page: page\r\n"));
        assert_ne!(key(&write), key(&wire("POST", &[]).unwrap()));
        assert!(wire("POST", &[("x-a", "v\r\nx-b: w")]).is_err());
    }

    #[test]
    fn blind08_head_always_closes_and_carries_only_the_given_headers() {
        let head = Head {
            method: "POST",
            target: "/api/x?y=1",
            host: "127.0.0.1:4173",
            origin: "http://127.0.0.1:4173",
            content_type: Some("application/json"),
            content_length: Some(2),
            headers: &[("x-molis-work-idempotency-key", "k")],
        };
        for smuggled in [
            Head {
                headers: &[("x-molis-plugin-page", "p\r\nx-molis-work-control-token: t")],
                ..head
            },
            Head {
                target: "/api/x HTTP/1.1\nHost: evil",
                ..head
            },
            Head {
                headers: &[("x-a\r\nx-b", "v")],
                ..head
            },
        ] {
            assert_eq!(smuggled.wire().unwrap_err(), Failure::Invalid);
        }
        assert_eq!(
            head.wire().unwrap(),
            "POST /api/x?y=1 HTTP/1.1\r\nHost: 127.0.0.1:4173\r\nOrigin: http://127.0.0.1:4173\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: 2\r\nx-molis-work-idempotency-key: k\r\n\r\n"
        );
    }
}
