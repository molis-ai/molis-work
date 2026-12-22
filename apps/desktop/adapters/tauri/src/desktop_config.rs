//! `config/desktop.json`, the desktop's own settings in its Home: whether it keeps running after
//! the window closes, where the main window was and how large, the page zoom (BLIND-03), and whether the files shortcut
//! has said that it needs Accessibility.
//!
//! Each value is read on its own and a missing or unreadable one is its default; a write changes
//! only its own key and keeps every other one, so no format number gates the file (BLIND-08).
use crate::native_language::{text, words};
use serde::{Deserialize, Serialize};
use std::path::Path;

pub(crate) const ZOOM_MIN: f64 = 0.5;
pub(crate) const ZOOM_MAX: f64 = 3.0;

/// The main window as it was last left, in logical points of the screen space.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct WindowPlacement {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub maximized: bool,
}

#[cfg(target_os = "macos")]
const FILES_PERMISSION_TOLD: &str = "files_permission_told";

fn file(home: &Path) -> std::path::PathBuf {
    home.join("config").join("desktop.json")
}

type Settings = serde_json::Map<String, serde_json::Value>;

// The single desktop can receive window events before the Host has classified
// the first Home. Keep these edits visible without creating temporary files.
static WRITING: std::sync::Mutex<Option<(std::path::PathBuf, Settings)>> =
    std::sync::Mutex::new(None);

pub(crate) fn defer_startup_writes(home: &Path) {
    // A previous Host's control file already rules out a fresh Home. Its mere
    // presence only lets us save settings normally, never authenticate a Host.
    if home.join(crate::web_identity::CONTROL_TOKEN_PATH).is_file() {
        return;
    }
    *WRITING.lock().unwrap_or_else(|e| e.into_inner()) = Some((home.into(), Settings::new()));
}

pub(crate) fn flush_startup_writes() -> Result<(), String> {
    let mut pending = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((home, changes)) = pending.take() {
        if !changes.is_empty() {
            return save(&home, changes);
        }
    }
    Ok(())
}

fn read_object(home: &Path) -> Settings {
    std::fs::read(file(home))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .and_then(|value| match value {
            serde_json::Value::Object(object) => Some(object),
            _ => None,
        })
        .unwrap_or_default()
}

fn read_key<T: for<'de> Deserialize<'de>>(home: &Path, key: &str) -> Option<T> {
    let pending = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, changes)) = pending.as_ref().filter(|(dir, _)| dir == home) {
        if let Some(value) = changes.get(key) {
            return serde_json::from_value(value.clone()).ok();
        }
    }
    read_object(home)
        .remove(key)
        .and_then(|value| serde_json::from_value(value).ok())
}

/// 「关掉窗口后继续运行」: on unless the file says off.
pub(crate) fn keep_running(home: &Path) -> bool {
    read_key::<bool>(home, "keep_running").unwrap_or(true)
}

/// Whether the card about the files shortcut's missing permission has been shown.
#[cfg(target_os = "macos")]
pub(crate) fn files_permission_told(home: &Path) -> bool {
    read_key::<bool>(home, FILES_PERMISSION_TOLD).unwrap_or(false)
}

#[cfg(target_os = "macos")]
pub(crate) fn set_files_permission_told(home: &Path, told: bool) -> Result<(), String> {
    write_key(home, FILES_PERMISSION_TOLD, told.into())
}

pub(crate) fn window_placement(home: &Path) -> Option<WindowPlacement> {
    read_key::<WindowPlacement>(home, "window").filter(|placement| {
        [placement.x, placement.y, placement.width, placement.height]
            .iter()
            .all(|value| value.is_finite())
            && placement.width > 0.0
            && placement.height > 0.0
    })
}

pub(crate) fn zoom(home: &Path) -> f64 {
    clamp_zoom(read_key::<f64>(home, "zoom").unwrap_or(1.0))
}

pub(crate) fn clamp_zoom(zoom: f64) -> f64 {
    if zoom.is_finite() {
        zoom.clamp(ZOOM_MIN, ZOOM_MAX)
    } else {
        1.0
    }
}

/// Sets one key and keeps the rest; written to a private temporary file and renamed into place.
/// Writers in this process take turns, so two keys saved at once both stay.
pub(crate) fn write_key(home: &Path, key: &str, value: serde_json::Value) -> Result<(), String> {
    let mut pending = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((_, changes)) = pending.as_mut().filter(|(dir, _)| dir == home) {
        changes.insert(key.into(), value);
        return Ok(());
    }
    save(home, Settings::from_iter([(key.to_owned(), value)]))
}

fn save(home: &Path, changes: Settings) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let save_err = || text(words::SERVICE_COULDNT_SAVE_SETTING_PLEASE_TRY).to_string();
    let mut object = read_object(home);
    object.extend(changes);
    let directory = home.join("config");
    std::fs::create_dir_all(&directory).map_err(|error| {
        eprintln!("desktop.json mkdir error: {error}");
        save_err()
    })?;
    let text = serde_json::to_string(&object).map_err(|error| {
        eprintln!("desktop.json serialize error: {error}");
        save_err()
    })?;
    let partial = directory.join(format!("desktop.json.{}.tmp", std::process::id()));
    let mut handle = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o600)
        .open(&partial)
        .map_err(|error| {
            eprintln!("desktop.json open error: {error}");
            save_err()
        })?;
    handle
        .write_all(format!("{text}\n").as_bytes())
        .and_then(|()| handle.sync_all())
        .map_err(|error| {
            eprintln!("desktop.json write error: {error}");
            save_err()
        })?;
    std::fs::rename(&partial, file(home)).map_err(|error| {
        eprintln!("desktop.json rename error: {error}");
        save_err()
    })
}

/// A placement is used only while a good part of its title bar lies on a screen that is there
/// now: a window saved on a display since unplugged opens at the default place instead.
pub(crate) fn placement_visible(
    placement: &WindowPlacement,
    screens: &[(f64, f64, f64, f64)],
) -> bool {
    const TITLE_BAR: f64 = 28.0;
    const MIN_VISIBLE: f64 = 80.0;
    screens.iter().any(|(sx, sy, sw, sh)| {
        let left = placement.x.max(*sx);
        let right = (placement.x + placement.width).min(sx + sw);
        let top = placement.y.max(*sy);
        let bottom = (placement.y + TITLE_BAR).min(sy + sh);
        right - left >= MIN_VISIBLE && bottom > top
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // These tests exercise the single desktop's process-wide startup state.
    static STARTUP: std::sync::Mutex<()> = std::sync::Mutex::new(());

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

    #[test]
    fn settings_changed_during_start_are_visible_but_do_not_touch_the_first_install() {
        let _serial = STARTUP.lock().unwrap_or_else(|e| e.into_inner());
        let home = home();
        defer_startup_writes(&home);
        write_key(&home, "zoom", 1.25.into()).unwrap();
        write_key(
            &home,
            "window",
            serde_json::json!({"x":2,"y":3,"width":900,"height":640}),
        )
        .unwrap();
        write_key(&home, "zoom", 1.5.into()).unwrap();
        assert_eq!(zoom(&home), 1.5);
        assert!(!home.join("config").exists());
        std::fs::create_dir(home.join("config")).unwrap();
        std::fs::write(file(&home), r#"{"keep_running":false}"#).unwrap();
        flush_startup_writes().unwrap();
        assert_eq!(zoom(&home), 1.5);
        assert_eq!(window_placement(&home).unwrap().width, 900.0);
        assert!(!keep_running(&home));
        assert_eq!(std::fs::read_dir(home.join("config")).unwrap().count(), 1);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn confirmed_exit_drains_first_window_edits_even_before_startup_returns() {
        let _serial = STARTUP.lock().unwrap_or_else(|e| e.into_inner());
        let home = home();
        defer_startup_writes(&home);
        write_key(&home, "zoom", 1.1.into()).unwrap();
        write_key(&home, "zoom", 1.5.into()).unwrap();
        write_key(
            &home,
            "window",
            serde_json::json!({"x":50,"y":40,"width":1250,"height":900}),
        )
        .unwrap();
        assert!(!file(&home).exists());
        let state = crate::web_service::WebServiceState::default();
        crate::finish_desktop_exit(&state);
        let saved = read_object(&home);
        assert_eq!(saved["zoom"], 1.5);
        assert_eq!(saved["window"]["width"], 1250);
        // A late completion must not reapply an older buffered value.
        write_key(&home, "zoom", 1.75.into()).unwrap();
        flush_startup_writes().unwrap();
        assert_eq!(read_object(&home)["zoom"], 1.75);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn an_existing_desktop_persists_edits_before_the_host_is_ready() {
        let _serial = STARTUP.lock().unwrap_or_else(|e| e.into_inner());
        let home = home();
        write_key(&home, "zoom", 1.1.into()).unwrap();
        write_key(&home, "keep_running", false.into()).unwrap();
        std::fs::write(home.join("config/web-control-token"), []).unwrap();
        defer_startup_writes(&home);
        write_key(&home, "zoom", 1.5.into()).unwrap();
        write_key(
            &home,
            "window",
            serde_json::json!({"x":50,"y":40,"width":1250,"height":900}),
        )
        .unwrap();
        // Read from disk before the service returns. An in-memory read hides a lost edit.
        let saved = read_object(&home);
        flush_startup_writes().unwrap();
        assert_eq!(saved["zoom"], 1.5);
        assert_eq!(saved["window"]["width"], 1250);
        assert_eq!(saved["keep_running"], false);
        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn res11_blind08_keep_running_is_on_until_the_file_says_off_whatever_else_it_holds() {
        let home = home();
        assert!(keep_running(&home), "no file: on");
        write_key(&home, "keep_running", false.into()).unwrap();
        assert!(!keep_running(&home));
        std::fs::write(
            home.join("config").join("desktop.json"),
            "{\"schema_version\":2,\"keep_running\":false,\"later\":1}",
        )
        .unwrap();
        assert!(
            !keep_running(&home),
            "a format number does not hide the value"
        );
        write_key(&home, "keep_running", true.into()).unwrap();
        assert!(keep_running(&home), "and the file can be changed");
        let kept: serde_json::Value = serde_json::from_slice(
            &std::fs::read(home.join("config").join("desktop.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(kept["later"], 1, "other keys are kept");
        std::fs::write(home.join("config").join("desktop.json"), "not json").unwrap();
        assert!(keep_running(&home));
        write_key(&home, "keep_running", false.into()).unwrap();
        assert!(!keep_running(&home), "a file that is not one is replaced");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_files_shortcut_remembers_that_it_said_what_it_needs() {
        let home = home();
        assert!(!files_permission_told(&home), "nothing said yet");
        set_files_permission_told(&home, true).unwrap();
        assert!(files_permission_told(&home));
        assert!(keep_running(&home), "other settings are untouched");
        set_files_permission_told(&home, false).unwrap();
        assert!(
            !files_permission_told(&home),
            "allowed since: a later loss is told"
        );
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn blind03_window_placement_and_zoom_round_trip_and_fall_back() {
        let home = home();
        assert_eq!(window_placement(&home), None);
        assert_eq!(zoom(&home), 1.0);
        let placement = WindowPlacement {
            x: 120.0,
            y: 80.0,
            width: 1300.0,
            height: 820.0,
            maximized: true,
        };
        write_key(&home, "window", serde_json::to_value(placement).unwrap()).unwrap();
        write_key(&home, "zoom", 1.25.into()).unwrap();
        write_key(&home, "keep_running", false.into()).unwrap();
        assert_eq!(window_placement(&home), Some(placement));
        assert_eq!(zoom(&home), 1.25);
        assert!(!keep_running(&home));
        write_key(&home, "zoom", 40.0.into()).unwrap();
        assert_eq!(zoom(&home), ZOOM_MAX);
        write_key(
            &home,
            "window",
            serde_json::json!({"x":0,"y":0,"width":0,"height":10}),
        )
        .unwrap();
        assert_eq!(
            window_placement(&home),
            None,
            "an empty window is no placement"
        );
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn blind03_a_placement_off_every_screen_now_is_not_used() {
        let screens = [(0.0, 0.0, 1440.0, 900.0)];
        let on = WindowPlacement {
            x: 100.0,
            y: 50.0,
            width: 1180.0,
            height: 760.0,
            maximized: false,
        };
        assert!(placement_visible(&on, &screens));
        let unplugged = WindowPlacement { x: 1600.0, ..on };
        assert!(!placement_visible(&unplugged, &screens));
        assert!(placement_visible(
            &unplugged,
            &[(0.0, 0.0, 1440.0, 900.0), (1440.0, 0.0, 1920.0, 1080.0)]
        ));
        let edge = WindowPlacement { x: 1400.0, ..on };
        assert!(
            !placement_visible(&edge, &screens),
            "only 40 points showing"
        );
        let above = WindowPlacement { y: -900.0, ..on };
        assert!(!placement_visible(&above, &screens));
    }
}
