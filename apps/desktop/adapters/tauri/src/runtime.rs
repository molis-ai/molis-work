//! What runs on its own here, in the desktop (specs/proactive-assistant/resident-runtime-design.md §5).
//!
//! 设置 › 运行 reads and changes its two switches here, only from that page in the main window (S-14's
//! rule). The menu-bar popover that showed what runs, missed runs and the quit confirmation was removed
//! with the capsule (batch 44, PEQ-13); it comes back with the capsule's redo (BL-capsule-redo).
use crate::desktop_config::keep_running;
use crate::host_port;
use crate::native_language::tr;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU32};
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
    launch_at_login: bool,
    keep_running: bool,
}

fn running_settings(app: &tauri::AppHandle) -> RunningSettings {
    RunningSettings {
        // The system's own answer, read each time (the person may have changed it in System Settings).
        launch_at_login: app.autolaunch().is_enabled().unwrap_or(false),
        keep_running: keep_running(&crate::web_service::molis_work_home()),
    }
}

/// What a runtime command does, run only for 设置 › 运行与更新 in the main window (RES-11): the check comes
/// first, and a refused call runs nothing of `act`.
fn from_running_settings<T>(
    label: &str,
    url: Option<&Url>,
    act: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    if !running_settings_source(label, url) {
        return Err(tr(
            "当前页面没有权限修改这项设置。",
            "This page isn’t allowed to change this setting.",
            "このページではこの設定を変更できません。",
        )
        .into());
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
                tr(
                    "系统没能更新登录启动设置，请稍后再试。",
                    "The system couldn’t update launch-at-login. Please try again.",
                    "ログイン時の起動設定を変更できませんでした。もう一度お試しください。",
                )
                .to_string()
            })?;
        }
        "keep_running" => crate::desktop_config::write_key(
            &crate::web_service::molis_work_home(),
            "keep_running",
            value.into(),
        )?,
        _ => {
            return Err(tr(
                "没有这项设置。",
                "Unknown setting.",
                "その設定は見つかりません。",
            )
            .into())
        }
    }
    Ok(running_settings(app))
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let settings = Url::parse("http://127.0.0.1:4173/settings/update?desktop=1").unwrap();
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
