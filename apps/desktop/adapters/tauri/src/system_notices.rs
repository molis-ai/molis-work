//! What a page asks about the system's own banners (125-3b): whether they are shown, a sample, their settings, and the notification the
//! person pressed. Which banners there are is `system_notices_watch_macos`'s, showing them `system_notices_macos`'s.

use crate::native_language::{text, words};
#[cfg(target_os = "macos")]
use crate::system_notices_macos as system;
use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::AppHandle;
#[cfg(target_os = "macos")]
use tauri::Emitter;

/// A page that is up this long after the person pressed a banner no longer jumps there.
const PRESSED_KEPT: Duration = Duration::from_secs(300);
#[cfg(target_os = "macos")]
const PRESSED_EVENT: &str = "molis:notice-pressed";

/// Whether the system shows a banner that is given to it.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub(crate) enum Delivery {
    On,
    /// The person turned the app's notifications off in System Settings.
    Off,
    /// The person was never asked.
    Unasked,
    /// Not started as an app: the system takes no notifications from a bare program.
    None,
}

struct Pressed {
    notification_id: String,
    at: Instant,
}

static PRESSED: Mutex<Option<Pressed>> = Mutex::new(None);
/// The other platforms' windows show their own.
#[cfg(not(target_os = "macos"))]
mod system {
    use super::Delivery;
    pub(super) fn delivery() -> Delivery {
        Delivery::None
    }
    pub(super) fn ask(_answered: impl Fn(bool) + 'static) {}
    pub(super) fn post_sample() {}
}

/// The person pressed a banner: the window comes forward and its page goes there. A page that is still loading asks for it when it is up,
/// and so does the first one after the app was started by the press.
#[cfg(target_os = "macos")]
pub(crate) fn pressed(app: &AppHandle, notification_id: String) {
    if let Ok(mut kept) = PRESSED.lock() {
        *kept = Some(Pressed {
            notification_id,
            at: Instant::now(),
        });
    }
    let shown = app.clone();
    let _ = app.run_on_main_thread(move || {
        crate::open_molis_work(&shown);
        let _ = shown.emit_to("main", PRESSED_EVENT, ());
    });
}

fn take_pressed(kept: &mut Option<Pressed>, now: Instant) -> Option<String> {
    kept.take()
        .filter(|pressed| now.duration_since(pressed.at) < PRESSED_KEPT)
        .map(|pressed| pressed.notification_id)
}

/// The notification the person pressed outside the app, once.
#[tauri::command]
pub(crate) fn system_notice_pressed() -> Option<String> {
    take_pressed(&mut *PRESSED.lock().ok()?, Instant::now())
}

#[tauri::command]
pub(crate) async fn system_notices() -> Delivery {
    tauri::async_runtime::spawn_blocking(system::delivery)
        .await
        .unwrap_or(Delivery::None)
}

/// 「试一条」: the words are the shell's own, so no page has the system say something of its choosing. The first one asks the person whether
/// the app may; the page shows the sample itself until then.
#[tauri::command]
pub(crate) async fn system_notices_try() -> Delivery {
    tauri::async_runtime::spawn_blocking(|| {
        let delivery = system::delivery();
        match delivery {
            Delivery::On => system::post_sample(),
            Delivery::Unasked => system::ask(|granted| {
                if granted {
                    system::post_sample();
                }
            }),
            Delivery::Off | Delivery::None => {}
        }
        delivery
    })
    .await
    .unwrap_or(Delivery::None)
}

/// The app's own page of System Settings › Notifications.
#[tauri::command]
pub(crate) fn system_notices_open_settings(app: AppHandle) -> Result<(), String> {
    let address = format!(
        "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={}",
        app.config().identifier
    );
    std::process::Command::new("/usr/bin/open")
        .arg(address)
        .spawn()
        .map(|_| ())
        .map_err(|error| {
            eprintln!("notification settings not opened: {error}");
            text(words::NOTICE_SETTINGS_FAILED).into()
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pressed_notice_is_given_out_once_and_not_after_it_is_old() {
        let at = Instant::now();
        let press = || {
            Some(Pressed {
                notification_id: "a".into(),
                at,
            })
        };
        let mut kept = press();
        assert_eq!(take_pressed(&mut kept, at).as_deref(), Some("a"));
        assert_eq!(take_pressed(&mut kept, at), None);
        assert_eq!(take_pressed(&mut press(), at + PRESSED_KEPT), None);
    }
}
