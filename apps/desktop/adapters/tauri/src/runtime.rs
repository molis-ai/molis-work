//! What runs on its own here, in the desktop (specs/proactive-assistant/resident-runtime-design.md §5).
//!
//! 设置 › 运行 reads and changes its two switches here, only from that page in the main window (S-14's
//! rule). The menu-bar popover that showed what runs, missed runs and the quit confirmation was removed
//! with the capsule (batch 44, PEQ-13); it comes back with the capsule's redo (BL-capsule-redo).
use crate::desktop_config::keep_running;
use crate::host_port;
use crate::native_language::{text, words};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use tauri::Url;
use tauri_plugin_autostart::ManagerExt;

#[derive(Default)]
pub(crate) struct RuntimeState {
    /// The Host stopped and could not be brought back: the tray's 「打开」 starts it again.
    pub(crate) host_stopped: AtomicBool,
    /// Set once the user confirms quitting (or no confirmation is required) so `ExitRequested` lets exit proceed.
    pub(crate) quit_confirmed: AtomicBool,
    /// Guards against duplicate `⌘Q` / tray Quit clicks while the background active-work probe or NSAlert is active.
    pub(crate) quit_in_progress: AtomicBool,
    /// Verified `process_id` of the Host serving the currently loaded `main` document (`0` when unknown).
    /// Soft reconnect is allowed only when the recovered Host proves the same `process_id` so in-memory
    /// `WebSessions` cookies/proofs remain valid; a restarted Host process triggers a full navigation reload.
    pub(crate) loaded_host_pid: AtomicU32,
    window_request: AtomicU64,
}

impl RuntimeState {
    // Each desktop owns one main window. Full-screen exit and Host startup both finish later.
    pub(crate) fn request_window_visibility(&self) -> u64 {
        self.window_request
            .fetch_add(1, Ordering::Relaxed)
            .wrapping_add(1)
    }

    pub(crate) fn finish_window_visibility(&self, request: u64, apply: impl FnOnce()) {
        if self.window_request.load(Ordering::Relaxed) == request {
            apply();
        }
    }
}

/// 设置 › 运行与更新 (its 运行 section) in the main window, on the proved origin.
pub(crate) fn running_settings_source(label: &str, url: Option<&Url>) -> bool {
    label == "main"
        && url.is_some_and(|url| {
            host_port::is_host_url(url)
                && url.username().is_empty()
                && url.password().is_none()
                && url.path() == "/settings/update"
        })
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct RunningSettings {
    launch_at_login: Option<bool>,
    keep_running: bool,
}

impl RunningSettings {
    fn from_system<E>(launch_at_login: Result<bool, E>, keep_running: bool) -> Self {
        Self {
            // The login item may have changed in System Settings. A failed read leaves its state unknown.
            launch_at_login: launch_at_login.ok(),
            keep_running,
        }
    }
}

fn running_settings(app: &tauri::AppHandle) -> RunningSettings {
    RunningSettings::from_system(
        app.autolaunch().is_enabled(),
        keep_running(&crate::web_service::molis_work_home()),
    )
}

/// What a runtime command does, run only for 设置 › 运行与更新 in the main window (RES-11): the check comes
/// first, and a refused call runs nothing of `act`.
fn from_running_settings<T>(
    label: &str,
    url: Option<&Url>,
    act: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    if !running_settings_source(label, url) {
        return Err(text(words::SERVICE_PAGE_ISNT_ALLOWED_CHANGE_SETTING).into());
    }
    act()
}

#[tauri::command]
pub(crate) fn runtime_settings_get(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<RunningSettings, String> {
    from_running_settings(window.label(), window.url().ok().as_ref(), || {
        Ok(running_settings(&app))
    })
}

#[tauri::command]
pub(crate) fn runtime_settings_set(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    key: String,
    value: bool,
) -> Result<RunningSettings, String> {
    from_running_settings(window.label(), window.url().ok().as_ref(), || {
        change_running_setting(&app, &key, value)
    })
}

fn change_running_setting(
    app: &tauri::AppHandle,
    key: &str,
    value: bool,
) -> Result<RunningSettings, String> {
    match key {
        "launch_at_login" => {
            let launcher = app.autolaunch();
            if value {
                launcher.enable()
            } else {
                launcher.disable()
            }
            .map_err(|error| {
                eprintln!("autolaunch toggle error: {error}");
                text(words::SERVICE_SYSTEM_COULDNT_UPDATE_LAUNCH_AT).to_string()
            })?;
        }
        "keep_running" => crate::desktop_config::write_key(
            &crate::web_service::molis_work_home(),
            "keep_running",
            value.into(),
        )?,
        _ => return Err(text(words::SERVICE_UNKNOWN_SETTING).into()),
    }
    Ok(running_settings(app))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fullscreen_close_can_finish_while_another_desktop_opens() {
        let first = RuntimeState::default();
        let other = RuntimeState::default();
        let close = first.request_window_visibility();
        other.request_window_visibility();
        let mut visible = true;
        first.finish_window_visibility(close, || visible = false);
        assert!(!visible);
    }

    #[test]
    fn reopening_while_leaving_fullscreen_cancels_only_the_old_hide() {
        let desktop = RuntimeState::default();
        let close = desktop.request_window_visibility();
        let open = desktop.request_window_visibility();
        desktop.finish_window_visibility(close, || panic!("hid a reopened window"));
        let mut shown = false;
        desktop.finish_window_visibility(open, || shown = true);
        assert!(shown);
        desktop.request_window_visibility();
        desktop.finish_window_visibility(open, || panic!("late startup took focus back"));
    }

    #[test]
    fn unknown_login_item_does_not_mean_off_or_hide_the_window_setting() {
        for (answer, expected) in [
            (Ok(true), Some(true)),
            (Ok(false), Some(false)),
            (Err(()), None),
        ] {
            let settings = RunningSettings::from_system(answer, true);
            assert_eq!(
                serde_json::to_value(settings).unwrap(),
                serde_json::json!({ "launch_at_login": expected, "keep_running": true })
            );
        }
    }

    // RES-08 / S-14: both commands go through `from_running_settings`; a refused caller runs nothing.
    #[test]
    fn res08_s14_a_refused_runtime_command_runs_nothing() {
        let settings = Url::parse("http://127.0.0.1:4173/settings/update").unwrap();
        let other = Url::parse("http://127.0.0.1:4173/settings/running").unwrap();
        for (label, url) in [
            ("capsule", Some(&settings)),
            ("main", Some(&other)),
            ("main", None),
        ] {
            let mut ran = false;
            assert!(from_running_settings(label, url, || {
                ran = true;
                Ok(())
            })
            .is_err());
            assert!(!ran, "{label} {url:?}");
        }
        let mut ran = false;
        assert!(from_running_settings("main", Some(&settings), || {
            ran = true;
            Ok(())
        })
        .is_ok());
        assert!(ran);
    }

    // RES-08 / S-14: the settings commands answer 设置 › 运行与更新 in the main window only.
    #[test]
    fn res08_s14_runtime_commands_refuse_every_other_window_and_origin() {
        let settings = Url::parse("http://127.0.0.1:4173/settings/update").unwrap();
        assert!(running_settings_source("main", Some(&settings)));
        assert!(!running_settings_source("capsule", Some(&settings)));
        for address in [
            "http://127.0.0.1:4173/settings/running",
            "http://127.0.0.1:4174/settings/update",
            "http://localhost:4173/settings/update",
            "tauri://localhost/index.html",
        ] {
            assert!(
                !running_settings_source("main", Url::parse(address).ok().as_ref()),
                "{address}"
            );
        }
    }
}
