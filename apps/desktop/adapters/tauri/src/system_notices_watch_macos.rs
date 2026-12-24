//! What the system shows of the person's notifications (125-3b): banners, and the number on the Dock. The Host says which ones, in whose
//! words and how many (`GET /api/notifications/system`). The shell reads that again whenever something changed, whether or not a window is
//! open. Do Not Disturb is the system's own: it holds back what is posted here and leaves the number alone.

use crate::loopback_http::{self, ShellCall};
use crate::native_card_macos::{self, Card};
use crate::native_language::{text, words};
use crate::shelf_http::{get_json, post_json};
use crate::system_notices::Delivery;
use crate::system_notices_macos as system;
use crate::{host_port, web_service::WebServiceState};
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const EVENTS: &str = "/api/events";
const CHANGES: &str = "/api/notifications";
const SHOWN: &str = "/api/notifications/system";
/// Changes come in bursts while work is under way: one read answers for all of them.
const SETTLE: Duration = Duration::from_millis(1500);
/// What stops being news only by its age is noticed this late.
const LOOK_AGAIN: Duration = Duration::from_secs(600);
const RECONNECT: Duration = Duration::from_secs(3);

#[derive(Debug, Default, Deserialize)]
struct Shown {
    badge: i64,
    standing: Vec<String>,
    banners: Vec<Banner>,
    again_ms: Option<u64>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Banner {
    pub notification_id: String,
    /// The space it was said in; what one space says stays together.
    pub partition_id: Option<String>,
    pub title: String,
    pub subtitle: String,
    pub body: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Heard {
    Changed,
    /// Nobody is signed in: there is nobody to tell.
    SignedOut,
}

static HEARD: Mutex<Option<Sender<Heard>>> = Mutex::new(None);
static ASKED: AtomicBool = AtomicBool::new(false);

pub(crate) fn install(app: &AppHandle) {
    system::install(app.clone());
    let (heard, said) = std::sync::mpsc::channel();
    if let Ok(mut kept) = HEARD.lock() {
        *kept = Some(heard.clone());
    }
    let listening = app.clone();
    thread::spawn(move || listen(&listening, &heard));
    let showing = app.clone();
    thread::spawn(move || watch(&showing, &said));
}

/// Hears from the Host when something changed, over the pages' own event stream; a stream starts by saying so.
fn listen(app: &AppHandle, heard: &Sender<Heard>) {
    loop {
        let call = ShellCall {
            method: "GET",
            target: EVENTS,
            content_type: None,
            content_length: None,
            headers: &[("accept", "text/event-stream")],
        };
        let answered = loopback_http::shell_call(&call, |control, head| {
            loopback_http::follow(host_port::address(), control, head, |line| {
                if tells_of_a_change(line) {
                    let _ = heard.send(Heard::Changed);
                }
            })
            .map_err(|failure| format!("{failure:?}"))
        });
        if matches!(answered, Ok(401 | 403)) {
            let _ = heard.send(Heard::SignedOut);
        }
        if crate::sleep_unless_shutting_down(app.state::<WebServiceState>().inner(), RECONNECT) {
            return;
        }
    }
}

fn tells_of_a_change(line: &str) -> bool {
    matches!(line, "event: attention" | "event: reset")
}

fn watch(app: &AppHandle, heard: &Receiver<Heard>) {
    let mut standing = None;
    let mut wait = LOOK_AGAIN;
    loop {
        let last = match heard.recv_timeout(wait) {
            Ok(first) => {
                thread::sleep(SETTLE);
                heard.try_iter().last().unwrap_or(first)
            }
            Err(RecvTimeoutError::Timeout) => Heard::Changed,
            Err(RecvTimeoutError::Disconnected) => return,
        };
        let shown = match last {
            Heard::SignedOut => Shown::default(),
            Heard::Changed => match read() {
                Ok(shown) => shown,
                // It stays as it was: the stream tells when the Host is back.
                Err(error) => {
                    eprintln!("system notices not read: {error}");
                    wait = LOOK_AGAIN;
                    continue;
                }
            },
        };
        show_badge(app, shown.badge);
        if !shown.banners.is_empty() {
            show_banners(&shown.banners);
        }
        if standing.as_ref() != Some(&shown.standing) {
            system::take_down_all_but(shown.standing.clone());
            standing = Some(shown.standing);
        }
        wait = shown.again_ms.map_or(LOOK_AGAIN, Duration::from_millis);
    }
}

fn read() -> Result<Shown, String> {
    serde_json::from_str(&get_json(SHOWN)?).map_err(|error| error.to_string())
}

fn show_badge(app: &AppHandle, count: i64) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_badge_count((count > 0).then_some(count));
    }
}

/// Each banner is shown by whoever claims it first, a window or the system. While the system would not show it, it is left to the windows.
fn show_banners(due: &[Banner]) {
    match system::delivery() {
        Delivery::On => match claim(due) {
            Ok(claimed) => due
                .iter()
                .filter(|banner| claimed.contains(&banner.notification_id))
                .for_each(system::post),
            Err(error) => eprintln!("system notices not claimed: {error}"),
        },
        Delivery::Unasked if !ASKED.swap(true, Ordering::AcqRel) => system::ask(|granted| {
            if granted {
                say_changed();
            }
        }),
        Delivery::Unasked | Delivery::Off | Delivery::None => {}
    }
}

fn say_changed() {
    if let Ok(heard) = HEARD.lock() {
        if let Some(heard) = heard.as_ref() {
            let _ = heard.send(Heard::Changed);
        }
    }
}

#[derive(Deserialize)]
struct Claimed {
    banners: Vec<String>,
}

fn claim(due: &[Banner]) -> Result<Vec<String>, String> {
    let ids: Vec<&str> = due
        .iter()
        .map(|banner| banner.notification_id.as_str())
        .collect();
    let answer = post_json(CHANGES, &serde_json::json!({ "banners": ids }))?;
    serde_json::from_str::<Claimed>(&answer)
        .map(|claimed| claimed.banners)
        .map_err(|error| error.to_string())
}

/// 「一小时后再说」 on a banner: done without a window. When it could not be kept the person is told, and it is still in their list.
pub(crate) fn later(app: &AppHandle, notification_id: String, partition_id: Option<String>) {
    let app = app.clone();
    thread::spawn(move || {
        let body = serde_json::json!({ "until": system::in_an_hour(), "notification_id": notification_id, "partition_id": partition_id });
        let Err(error) = post_json(CHANGES, &body) else {
            return;
        };
        eprintln!("notice not put off: {error}");
        let _ = app.run_on_main_thread(|| {
            native_card_macos::show(Card {
                title: text(words::NOTICE_LATER_FAILED).into(),
                body: String::new(),
                buttons: Vec::new(),
                passing: true,
            });
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_waits_for_the_person_has_the_shell_read_again() {
        for line in ["event: attention", "event: reset"] {
            assert!(tells_of_a_change(line), "{line}");
        }
        for line in [
            "",
            "id: a:1",
            "event: invalidate",
            "data: {\"kind\":\"attention\"}",
            "event: attention2",
        ] {
            assert!(!tells_of_a_change(line), "{line}");
        }
    }

    #[test]
    fn the_answer_of_the_host_is_read_with_and_without_what_comes_next() {
        let shown: Shown = serde_json::from_str(
            r#"{"badge":2,"standing":["a"],"banners":[{"notification_id":"a","partition_id":null,"title":"T","subtitle":"S","body":""}],"again_ms":900}"#,
        )
        .unwrap();
        assert_eq!((shown.badge, shown.again_ms), (2, Some(900)));
        assert_eq!(shown.banners[0].partition_id, None);
        let quiet: Shown =
            serde_json::from_str(r#"{"badge":0,"standing":[],"banners":[]}"#).unwrap();
        assert_eq!(quiet.again_ms, None);
    }
}
