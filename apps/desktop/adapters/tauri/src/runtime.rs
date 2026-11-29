//! What runs on its own here, in the desktop (specs/proactive-assistant/resident-runtime-design.md §5).
//!
//! 设置 › 运行 reads and changes its two switches here, only from that page in the main window (S-14's
//! rule). The menu-bar popover that showed what runs, missed runs and the quit confirmation was removed
//! with the capsule (batch 44, PEQ-13); it comes back with the capsule's redo (BL-capsule-redo).
use crate::host_port;
use crate::native_language::{active_builtin, tr, BuiltinLocale};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU32};
use tauri::Url;
use tauri_plugin_autostart::ManagerExt;

const DESKTOP_CONFIG_VERSION: u32 = 1;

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

#[derive(Deserialize, Serialize)]
struct DesktopConfig {
    schema_version: u32,
    keep_running: bool,
    /// Where the main window was and how far it was zoomed (BLIND-03, `window_state.rs`). Kept raw
    /// here so a window entry this version cannot read never costs the person their switch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    window: Option<serde_json::Value>,
}

fn read_desktop_config(home: &Path) -> Option<DesktopConfig> {
    std::fs::read(home.join("config").join("desktop.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<DesktopConfig>(&bytes).ok())
        .filter(|config| config.schema_version == DESKTOP_CONFIG_VERSION)
}

/// 「关掉窗口后继续运行」, from `config/desktop.json` (the desktop's own file). On unless the file says off; a file
/// this version did not write counts as none.
pub(crate) fn keep_running(home: &Path) -> bool {
    read_desktop_config(home).is_none_or(|config| config.keep_running)
}

/// The main window's last place in `config/desktop.json`, as it was written (BLIND-03).
pub(crate) fn saved_window(home: &Path) -> Option<serde_json::Value> {
    read_desktop_config(home).and_then(|config| config.window)
}

/// Records the main window's place, keeping the person's switch as it is.
pub(crate) fn write_window(home: &Path, window: serde_json::Value) -> Result<(), String> {
    update_desktop_config(home, |config| config.window = Some(window))
}

/// The version a `config/desktop.json` says it is in, when it says one.
#[derive(Deserialize)]
struct VersionOnly {
    schema_version: u32,
}

fn write_keep_running(home: &Path, keep_running: bool) -> Result<(), String> {
    update_desktop_config(home, |config| config.keep_running = keep_running)
}

fn update_desktop_config(
    home: &Path,
    change: impl FnOnce(&mut DesktopConfig),
) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let directory = home.join("config");
    let save_err = || {
        tr(
            "没能保存这项设置，请稍后再试。",
            "Couldn’t save this setting. Please try again.",
            "この設定を保存できませんでした。もう一度お試しください。",
        )
        .to_string()
    };
    // A newer version's file is that version's to change: refused before anything is made or written
    // (upgrade-chain-design §2.6). A file that is not one at all is replaced.
    if let Some(found) = std::fs::read(directory.join("desktop.json"))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<VersionOnly>(&bytes).ok())
        .map(|file| file.schema_version)
        .filter(|version| *version != DESKTOP_CONFIG_VERSION)
    {
        return Err(match active_builtin() {
            BuiltinLocale::Zh => format!(
                "这项设置由其他版本的 Molis Work 保存（格式第 {found} 版），当前版本不会改动它。"
            ),
            BuiltinLocale::En => format!(
                "This setting was saved by another version of Molis Work (format v{found}), so this version won’t change it."
            ),
            BuiltinLocale::Ja => format!(
                "この設定は別バージョンの Molis Work（形式 v{found}）で保存されているため、現在のバージョンでは変更しません。"
            ),
        });
    }
    std::fs::create_dir_all(&directory).map_err(|error| {
        eprintln!("runtime desktop.json mkdir error: {error}");
        save_err()
    })?;
    let mut config = read_desktop_config(home).unwrap_or(DesktopConfig {
        schema_version: DESKTOP_CONFIG_VERSION,
        keep_running: true,
        window: None,
    });
    change(&mut config);
    let text = serde_json::to_string(&config).map_err(|error| {
        eprintln!("runtime desktop.json serialize error: {error}");
        save_err()
    })?;
    let partial = directory.join(format!("desktop.json.{}.tmp", std::process::id()));
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&partial)
        .map_err(|error| {
            eprintln!("runtime desktop.json open error: {error}");
            save_err()
        })?;
    file.write_all(format!("{text}\n").as_bytes())
        .and_then(|()| file.sync_all())
        .map_err(|error| {
            eprintln!("runtime desktop.json write error: {error}");
            save_err()
        })?;
    std::fs::rename(&partial, directory.join("desktop.json")).map_err(|error| {
        eprintln!("runtime desktop.json rename error: {error}");
        save_err()
    })
}

fn running_settings(app: &tauri::AppHandle) -> RunningSettings {
    RunningSettings {
        // The system's own answer, read each time (the person may have changed it in System Settings).
        launch_at_login: app.autolaunch().is_enabled().unwrap_or(false),
        keep_running: keep_running(&crate::web_service::molis_work_home()),
    }
}

fn from_running_settings(window: &tauri::WebviewWindow) -> Result<(), String> {
    if running_settings_source(window.label(), window.url().ok().as_ref()) {
        Ok(())
    } else {
        Err(tr(
            "当前页面没有权限修改这项设置。",
            "This page isn’t allowed to change this setting.",
            "このページではこの設定を変更できません。",
        )
        .into())
    }
}

#[tauri::command]
pub(crate) fn runtime_settings_get(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<RunningSettings, String> {
    from_running_settings(&window)?;
    Ok(running_settings(&app))
}

#[tauri::command]
pub(crate) fn runtime_settings_set(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    key: String,
    value: bool,
) -> Result<RunningSettings, String> {
    from_running_settings(&window)?;
    match key.as_str() {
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
        "keep_running" => write_keep_running(&crate::web_service::molis_work_home(), value)?,
        _ => {
            return Err(tr(
                "没有这项设置。",
                "Unknown setting.",
                "その設定は見つかりません。",
            )
            .into())
        }
    }
    Ok(running_settings(&app))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home() -> std::path::PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "molis-desktop-config-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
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

    #[test]
    fn res11_keep_running_is_on_until_the_desktop_file_says_off() {
        let home = home();
        assert!(keep_running(&home), "no file: on");
        write_keep_running(&home, false).unwrap();
        assert!(!keep_running(&home));
        let written = std::fs::read_to_string(home.join("config").join("desktop.json")).unwrap();
        assert_eq!(written, "{\"schema_version\":1,\"keep_running\":false}\n");
        std::fs::write(
            home.join("config").join("desktop.json"),
            "{\"schema_version\":2,\"keep_running\":false}",
        )
        .unwrap();
        assert!(
            keep_running(&home),
            "a shape this version did not write is none"
        );
        assert!(
            write_keep_running(&home, true).is_err(),
            "another version's file is not overwritten"
        );
        assert_eq!(
            std::fs::read_to_string(home.join("config").join("desktop.json")).unwrap(),
            "{\"schema_version\":2,\"keep_running\":false}"
        );
        std::fs::write(home.join("config").join("desktop.json"), "not json").unwrap();
        write_keep_running(&home, true).unwrap();
        assert!(keep_running(&home), "a file that is not one is replaced");
        std::fs::remove_dir_all(&home).unwrap();
    }

    // BLIND-03: the window's place and the switch share the file without overwriting each other.
    #[test]
    fn blind03_window_place_and_keep_running_share_desktop_json() {
        let home = home();
        assert_eq!(saved_window(&home), None);
        write_window(&home, serde_json::json!({ "width": 900.0 })).unwrap();
        assert!(
            keep_running(&home),
            "writing the place keeps the default switch"
        );
        write_keep_running(&home, false).unwrap();
        assert_eq!(
            saved_window(&home),
            Some(serde_json::json!({ "width": 900.0 }))
        );
        write_window(&home, serde_json::json!("not a place")).unwrap();
        assert!(
            !keep_running(&home),
            "an unreadable place never costs the switch"
        );
        std::fs::remove_dir_all(&home).unwrap();
    }
}
