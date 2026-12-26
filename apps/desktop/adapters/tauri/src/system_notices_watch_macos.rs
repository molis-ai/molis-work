//! What the system shows of the person's notifications (125-3b): banners, and the number on the Dock. The Host says which ones, in whose
//! words and how many (`GET /api/notifications/system`). The shell reads that again whenever something changed, whether or not a window is
//! open. Do Not Disturb is the system's own: it holds back what is posted here and leaves the number alone.

use crate::host_port;
use crate::loopback_http::{self, ShellCall};
use crate::native_card_macos::{self, Card};
use crate::native_language::{text, words};
use crate::personal_session::signed_in;
use crate::shelf_http::{get_json, post_json};
use crate::system_notices::{self, Delivery};
use crate::system_notices_macos as system;
use crate::web_service::WebServiceState;
use serde::Deserialize;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const EVENTS: &str = "/api/events";
const CHANGES: &str = "/api/notifications";
const SHOWN: &str = "/api/notifications/system";
/// Changes come in bursts while work is under way: one read answers for all of them.
const SETTLE: Duration = Duration::from_millis(1500);
/// While work is under way changes do not stop: the shell reads no more often than this.
const READ_GAP: Duration = Duration::from_secs(5);
/// What did not get through is tried again, for the minute a banner waits to be claimed (`BANNER_MS` in `horizontal/notifications`).
const RETRY: Duration = Duration::from_secs(5);
const RETRIES: u32 = 12;
/// The press of a button may have started the app, and its Host needs a while then.
const HOST_WAIT: Duration = Duration::from_secs(25);
/// What stops being news only by its age is noticed this late.
const LOOK_AGAIN: Duration = Duration::from_secs(600);
const RECONNECT: Duration = Duration::from_secs(3);
const SIGNED_OUT_RECONNECT_MAX: Duration = Duration::from_secs(30);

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
    let mut signed_out_streak: u32 = 0;
    loop {
        let mut active = false;
        let call = ShellCall {
            method: "GET",
            target: EVENTS,
            content_type: None,
            content_length: None,
            headers: &[("accept", "text/event-stream")],
        };
        let answered = loopback_http::shell_call(&call, |control, head| {
            loopback_http::follow(host_port::address(), control, head, |line| {
                active = true;
                if tells_of_a_change(line) {
                    let _ = heard.send(Heard::Changed);
                }
            })
            .map_err(|failure| format!("{failure:?}"))
        });
        if active {
            signed_out_streak = 0;
        }
        // A Host that has just started refuses too: what it showed before stands until it says that there is nobody.
        // When the person signs out mid-stream, the Host closes the 200 stream cleanly before refusing later calls.
        if should_check_signed_out(&answered) && signed_in() == Ok(false) {
            if signed_out_streak == 0 {
                let _ = heard.send(Heard::SignedOut);
            }
            signed_out_streak = signed_out_streak.saturating_add(1);
        } else {
            signed_out_streak = 0;
        }
        if crate::sleep_unless_shutting_down(
            app.state::<WebServiceState>().inner(),
            reconnect_wait(signed_out_streak),
        ) {
            return;
        }
    }
}

fn should_check_signed_out(answered: &Result<u16, String>) -> bool {
    matches!(answered, Ok(200 | 401 | 403))
}

fn reconnect_wait(signed_out_streak: u32) -> Duration {
    if signed_out_streak == 0 {
        return RECONNECT;
    }
    RECONNECT
        .saturating_mul(1u32 << signed_out_streak.min(4))
        .min(SIGNED_OUT_RECONNECT_MAX)
}

fn tells_of_a_change(line: &str) -> bool {
    matches!(line, "event: attention" | "event: reset")
}

fn watch(app: &AppHandle, heard: &Receiver<Heard>) {
    let mut standing = None;
    let mut wait = LOOK_AGAIN;
    let mut failed = 0;
    let mut looked: Option<Instant> = None;
    let mut signed_out = false;
    loop {
        let Some((last, from_event)) = next_heard(
            heard,
            (!signed_out).then_some(wait),
            settle(looked.map(|at| at.elapsed())),
        ) else {
            return;
        };
        if from_event {
            failed = 0;
        }
        signed_out = last == Heard::SignedOut;
        let answer = match last {
            Heard::SignedOut => Ok(Shown::default()),
            Heard::Changed => read(),
        }
        .and_then(|shown| show(app, shown, &mut standing));
        looked = Some(Instant::now());
        if let Err(error) = &answer {
            eprintln!("system notices not shown: {error}");
        }
        wait = next_look(answer.map_err(|_| ()), &mut failed);
    }
}

fn next_heard(
    heard: &Receiver<Heard>,
    wait: Option<Duration>,
    settle_for: Duration,
) -> Option<(Heard, bool)> {
    let first = match wait {
        Some(limit) => match heard.recv_timeout(limit) {
            Ok(first) => first,
            Err(RecvTimeoutError::Timeout) => return Some((Heard::Changed, false)),
            Err(RecvTimeoutError::Disconnected) => return None,
        },
        None => heard.recv().ok()?,
    };
    if first == Heard::SignedOut {
        return Some((heard.try_iter().last().unwrap_or(first), true));
    }
    let deadline = Instant::now() + settle_for;
    let mut last = first;
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Some((last, true));
        }
        match heard.recv_timeout(remaining) {
            Ok(Heard::SignedOut) => {
                return Some((heard.try_iter().last().unwrap_or(Heard::SignedOut), true));
            }
            Ok(next) => last = next,
            Err(RecvTimeoutError::Timeout) => return Some((last, true)),
            Err(RecvTimeoutError::Disconnected) => return None,
        }
    }
}

/// How long a change waits for those that come with it.
fn settle(since_last_read: Option<Duration>) -> Duration {
    since_last_read.map_or(SETTLE, |since| SETTLE.max(READ_GAP.saturating_sub(since)))
}

/// How long until the shell looks again with no word from the Host. A Host too busy to answer is still there, and its stream says nothing.
fn next_look(answer: Result<Option<u64>, ()>, failed: &mut u32) -> Duration {
    match answer {
        Ok(again_ms) => {
            *failed = 0;
            again_ms.map_or(LOOK_AGAIN, Duration::from_millis)
        }
        Err(()) if *failed < RETRIES => {
            *failed += 1;
            RETRY
        }
        Err(()) => LOOK_AGAIN,
    }
}

/// Answers when a banner that has only just arrived may be asked for.
fn show(
    app: &AppHandle,
    shown: Shown,
    standing: &mut Option<Vec<String>>,
) -> Result<Option<u64>, String> {
    show_badge(app, shown.badge);
    if standing.as_ref() != Some(&shown.standing) {
        system::take_down_all_but(shown.standing.clone());
        *standing = Some(shown.standing);
    }
    if !shown.banners.is_empty() {
        show_banners(&shown.banners)?;
    }
    Ok(shown.again_ms)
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
fn show_banners(due: &[Banner]) -> Result<(), String> {
    match system_notices::delivery()? {
        Delivery::On => {
            let claimed = claim(due)?;
            due.iter()
                .filter(|banner| claimed.contains(&banner.notification_id))
                .for_each(system::post);
        }
        Delivery::Unasked => system_notices::ask(|granted| {
            if granted {
                say_changed();
            }
        }),
        Delivery::Waiting | Delivery::Off | Delivery::None => {}
    }
    Ok(())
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
        let Err(error) = until_it_works(HOST_WAIT, || {
            // Asking who is signed in brings the session back when the app has just started. What it says decides nothing: the Host does.
            let _ = signed_in();
            post_json(CHANGES, &body)
        }) else {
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

/// Tries until `wait` has passed, and answers with the last failure.
fn until_it_works<T>(
    wait: Duration,
    mut attempt: impl FnMut() -> Result<T, String>,
) -> Result<T, String> {
    let begun = Instant::now();
    loop {
        match attempt() {
            Err(_) if begun.elapsed() < wait => thread::sleep(Duration::from_millis(500)),
            answer => return answer,
        }
    }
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
    fn changes_that_do_not_stop_are_read_at_most_every_few_seconds() {
        assert_eq!(settle(None), SETTLE);
        assert_eq!(settle(Some(Duration::from_secs(60))), SETTLE);
        assert_eq!(settle(Some(Duration::from_secs(1))), Duration::from_secs(4));
    }

    #[test]
    fn what_did_not_get_through_is_tried_again_while_a_banner_waits() {
        let mut failed = 0;
        assert_eq!(
            next_look(Ok(Some(900)), &mut failed),
            Duration::from_millis(900)
        );
        for _ in 0..RETRIES {
            assert_eq!(next_look(Err(()), &mut failed), RETRY);
        }
        assert_eq!(next_look(Err(()), &mut failed), LOOK_AGAIN);
        assert_eq!(next_look(Ok(None), &mut failed), LOOK_AGAIN);
        assert_eq!(
            next_look(Err(()), &mut failed),
            RETRY,
            "a later failure starts over"
        );
    }

    #[test]
    fn what_a_starting_host_refuses_is_tried_again_and_not_for_ever() {
        let mut tries = 0;
        let worked = until_it_works(Duration::from_secs(5), || {
            tries += 1;
            if tries < 2 {
                Err("starting".into())
            } else {
                Ok(tries)
            }
        });
        assert_eq!(worked, Ok(2));
        let refused = until_it_works(Duration::ZERO, || Err::<(), _>("refused".to_string()));
        assert_eq!(refused, Err("refused".into()));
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

    #[test]
    fn sign_out_is_checked_on_closed_streams_and_backs_off_while_signed_out() {
        for status in [200, 401, 403] {
            assert!(should_check_signed_out(&Ok(status)), "{status}");
        }
        assert!(!should_check_signed_out(&Ok(503)));
        assert!(!should_check_signed_out(&Err("Unreachable".into())));

        assert_eq!(reconnect_wait(0), RECONNECT);
        assert_eq!(reconnect_wait(1), Duration::from_secs(6));
        assert_eq!(reconnect_wait(2), Duration::from_secs(12));
        assert_eq!(reconnect_wait(3), Duration::from_secs(24));
        assert_eq!(reconnect_wait(4), SIGNED_OUT_RECONNECT_MAX);
        assert_eq!(reconnect_wait(10), SIGNED_OUT_RECONNECT_MAX);
    }

    #[test]
    fn sign_out_bypasses_settle_both_immediately_and_mid_settle() {
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(Heard::SignedOut).unwrap();
        let started = Instant::now();
        assert_eq!(
            next_heard(&rx, Some(Duration::from_secs(5)), Duration::from_secs(5)),
            Some((Heard::SignedOut, true))
        );
        assert!(started.elapsed() < Duration::from_millis(200));

        tx.send(Heard::Changed).unwrap();
        let sender = tx.clone();
        let trigger = thread::spawn(move || {
            thread::sleep(Duration::from_millis(20));
            sender.send(Heard::SignedOut).unwrap();
        });
        let started = Instant::now();
        assert_eq!(
            next_heard(&rx, Some(Duration::from_secs(5)), Duration::from_secs(5)),
            Some((Heard::SignedOut, true))
        );
        assert!(started.elapsed() < Duration::from_millis(300));
        trigger.join().unwrap();
    }
}
