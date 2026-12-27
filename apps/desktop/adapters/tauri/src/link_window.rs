//! The Work shell owns only this window. The Link controller owns all of its content,
//! on a separate localhost origin with no entry in Work's main-window capabilities.
use crate::loopback_http;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindowBuilder};

fn target(url: &Url) -> Option<&'static str> {
    if url.scheme() != "http"
        || url.host_str() != Some("localhost")
        || url
            .port()
            .is_none_or(|port| port == 0 || port == crate::host_port::port())
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/controller/app"
        || url.fragment().is_some()
    {
        return None;
    }
    match url.query()? {
        "tool=remote" => Some("remote"),
        "tool=transfer" => Some("transfer"),
        "tool=meeting" => Some("meeting"),
        _ => None,
    }
}

#[derive(serde::Deserialize)]
struct Running {
    origin: String,
    #[serde(rename = "serviceOrigin")]
    service_origin: String,
}

/// Ask this Home over the existing verified socket. A web link never decides which port or meeting site to trust.
fn running_service(entry: &Url) -> Option<Url> {
    let call = loopback_http::ShellCall {
        method: "POST",
        target: "/api/link-kit/active",
        content_type: Some("application/json"),
        content_length: Some(2),
        headers: &[],
    };
    let response = loopback_http::shell_call(&call, |control, head| {
        loopback_http::exchange(
            crate::host_port::address(),
            control,
            head,
            b"{}",
            Duration::from_secs(1),
            Duration::from_secs(3),
            Some(4096),
        )
        .map_err(|_| String::from("Link controller check failed"))
    })
    .ok()?;
    if !response.success() {
        return None;
    }
    let active: Running = serde_json::from_slice(&response.body).ok()?;
    if active.origin != entry.origin().ascii_serialization() {
        return None;
    }
    let service = Url::parse(&active.service_origin).ok()?;
    (service.scheme() == "https" && matches!(service.path(), "/" | "/test")).then_some(service)
}

fn allowed(entry: &Url, service: &Url, next: &Url) -> bool {
    if !next.username().is_empty() || next.password().is_some() {
        return false;
    }
    if entry.origin() == next.origin() {
        if next.path() == "/controller/app" {
            return next == entry;
        }
        return next.path().starts_with("/controller/");
    }
    if target(entry) != Some("meeting")
        || next.origin() != service.origin()
        || next.query().is_some()
    {
        return false;
    }
    let prefix = format!("{}/meeting/room/", service.path().trim_end_matches('/'));
    next.path()
        .strip_prefix(&prefix)
        .is_some_and(|room| room.len() == 11 && room.bytes().all(|byte| byte.is_ascii_digit()))
}

/// Link returns to its own workbench on cancel, leave or end. Never load that public app in Work.
fn returns_to_form(entry: &Url, service: &Url, next: &Url) -> bool {
    target(entry) == Some("meeting")
        && next.as_str() == format!("{}/app", service.as_str().trim_end_matches('/'))
}

/// Never turn a failed internal launch into a handoff to an external browser.
/// A second request for a live tool focuses its existing connection.
pub(crate) fn open(app: &AppHandle, url: &Url) -> bool {
    let Some(tool) = target(url) else {
        return false;
    };
    if !app
        .get_webview_window("main")
        .and_then(|window| window.url().ok())
        .is_some_and(|address| crate::host_port::is_host_url(&address))
    {
        return true;
    }
    let (app, entry) = (app.clone(), url.clone());
    // Socket verification and window creation must not hold the main WebView's navigation callback.
    std::thread::spawn(move || {
        if let Some(service) = running_service(&entry) {
            show(&app, &entry, service, tool);
        }
    });
    true
}

fn show(app: &AppHandle, url: &Url, service: Url, tool: &str) {
    let label = format!("link-{tool}-{}", url.port().unwrap());
    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return;
    }
    let entry = url.clone();
    let shell = app.clone();
    let in_room = AtomicBool::new(false);
    let opened = WebviewWindowBuilder::new(app, label.clone(), WebviewUrl::External(url.clone()))
        .title("Molis Work")
        .inner_size(1100.0, 760.0)
        .incognito(true)
        .disable_drag_drop_handler()
        .on_navigation(move |next| {
            if allowed(&entry, &service, next) {
                in_room.store(next.origin() == service.origin(), Ordering::Relaxed);
                return true;
            }
            if returns_to_form(&entry, &service, next) && in_room.swap(false, Ordering::Relaxed) {
                let (shell, label, form) = (shell.clone(), label.clone(), entry.clone());
                std::thread::spawn(move || {
                    if let Some(window) = shell.get_webview_window(&label) {
                        if window.navigate(form).is_err() {
                            let _ = window.close();
                        }
                    }
                });
            }
            false
        })
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build();
    if opened.is_err() {
        eprintln!("Could not create the Link tool window");
    }
}

#[cfg(test)]
mod tests {
    use super::{allowed, returns_to_form, target, Url};

    #[test]
    fn only_the_selected_service_can_return_a_meeting_to_the_local_form() {
        // LKT-10
        let parse = |s: &str| Url::parse(s).unwrap();
        let entry = parse("http://localhost:52781/controller/app?tool=meeting");
        let other = parse("http://localhost:52781/controller/app?tool=remote");
        for prefix in ["", "/test"] {
            let service = parse(&format!("https://link.example.org{prefix}"));
            let back = parse(&format!("https://link.example.org{prefix}/app"));
            assert!(returns_to_form(&entry, &service, &back));
            assert!(!allowed(&entry, &service, &back));
            assert!(!returns_to_form(&other, &service, &back));
            for suffix in ["/", "?go=1", "#other"] {
                assert!(!returns_to_form(
                    &entry,
                    &service,
                    &parse(&format!("{back}{suffix}"))
                ));
            }
            assert!(!returns_to_form(
                &entry,
                &service,
                &parse("https://other.example.org/app")
            ));
        }
    }

    #[test]
    fn only_the_three_isolated_controller_entries_open_a_tool_window() {
        let parse = |s: &str| Url::parse(s).unwrap();
        let base = "http://localhost:52781/controller/app?tool=";
        for tool in ["remote", "transfer", "meeting"] {
            assert_eq!(target(&parse(&format!("{base}{tool}"))), Some(tool));
        }
        for bad in [
            "http://127.0.0.1:52781/controller/app?tool=remote",
            "https://localhost:52781/controller/app?tool=meeting",
            "http://localhost:52781/controller/app?tool=remote&auto=1",
            "http://localhost:52781/controller/app?tool=transfer#auto",
            "http://localhost:52781/controller/app?tool=other",
            "http://localhost:52781/app?tool=meeting",
        ] {
            assert!(target(&parse(bad)).is_none());
        }
        let entry = parse(&format!("{base}transfer"));
        let meeting = parse(&format!("{base}meeting"));
        let service = parse("https://link.example.org/test");
        let room = parse("https://link.example.org/test/meeting/room/12345678901");
        assert!(allowed(
            &entry,
            &service,
            &parse("http://localhost:52781/controller/connect")
        ));
        for tool in ["remote", "transfer", "meeting"] {
            let current = parse(&format!("{base}{tool}"));
            for destination in ["remote", "transfer", "meeting"] {
                let next = parse(&format!("{base}{destination}"));
                assert_eq!(allowed(&current, &service, &next), tool == destination);
            }
        }
        assert!(allowed(&meeting, &service, &room));
        assert!(!allowed(&entry, &service, &room));
        for bad in [
            "http://localhost:52781/api/",
            "http://localhost:52782/controller/app",
            "http://localhost:52781/controller/app",
            "http://localhost:52781/controller/app?tool=meeting&other=1",
            "http://localhost:52781/controller/app?tool=meeting#other",
            "https://example.org/controller/app",
            "https://link.example.org/meeting/room/12345678901",
            "https://link.example.org/test/meeting/room/123",
            "https://link.example.org/test/meeting/room/12345678901?other",
            "https://other.example.org/test/meeting/room/12345678901",
        ] {
            assert!(!allowed(&meeting, &service, &parse(bad)));
        }
    }
}
