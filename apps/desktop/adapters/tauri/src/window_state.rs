//! The main window comes back where the person left it, at the zoom they chose (BLIND-03).
//!
//! Zoom is the WebView's own page zoom, driven by the View menu's `⌘+`/`⌘-`/`⌘0` in the shell: no
//! script is put into any page and no page is granted a zoom command (S-14). The window's place,
//! size, maximized state and zoom are kept in the Home's `config/desktop.json` (`runtime.rs`); a
//! place that is no longer on any screen falls back to the default size and position.
use crate::native_language::tr;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Manager, WebviewWindow};

pub(crate) const ZOOM_IN: &str = "molis_zoom_in";
pub(crate) const ZOOM_OUT: &str = "molis_zoom_out";
pub(crate) const ZOOM_RESET: &str = "molis_zoom_reset";

const ZOOM_STEPS: [f64; 13] = [
    0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0,
];
const MIN_WIDTH: f64 = 460.0;
const MIN_HEIGHT: f64 = 560.0;
const MAX_SIDE: f64 = 16384.0;
/// How much of the window's top edge must be on a screen for the place to count as visible.
const VISIBLE_STRIP: f64 = 40.0;
const VISIBLE_WIDTH: f64 = 120.0;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct WindowPlace {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
    pub(crate) maximized: bool,
    pub(crate) zoom: f64,
}

/// A screen's area in logical points.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Screen {
    pub(crate) x: f64,
    pub(crate) y: f64,
    pub(crate) width: f64,
    pub(crate) height: f64,
}

/// The zoom in use and the last place recorded, for this run.
#[derive(Default)]
pub(crate) struct WindowState {
    zoom: Mutex<Option<f64>>,
    place: Mutex<Option<WindowPlace>>,
}

pub(crate) struct ZoomMenuItems {
    zoom_in: MenuItem<tauri::Wry>,
    zoom_out: MenuItem<tauri::Wry>,
    reset: MenuItem<tauri::Wry>,
}

fn sane_zoom(zoom: f64) -> f64 {
    if zoom.is_finite() {
        zoom.clamp(ZOOM_STEPS[0], ZOOM_STEPS[ZOOM_STEPS.len() - 1])
    } else {
        1.0
    }
}

/// The next step up or down from the current zoom.
pub(crate) fn stepped_zoom(current: f64, up: bool) -> f64 {
    let current = sane_zoom(current);
    let next = if up {
        ZOOM_STEPS
            .iter()
            .copied()
            .find(|step| *step > current + 0.001)
    } else {
        ZOOM_STEPS
            .iter()
            .rev()
            .copied()
            .find(|step| *step < current - 0.001)
    };
    next.unwrap_or(current)
}

/// A recorded place, if it is one: finite numbers, at least the window's minimum size, a zoom in
/// range. Anything else is as if nothing were recorded.
pub(crate) fn readable_place(value: &serde_json::Value) -> Option<WindowPlace> {
    let place = serde_json::from_value::<WindowPlace>(value.clone()).ok()?;
    let finite = [place.x, place.y, place.width, place.height, place.zoom]
        .iter()
        .all(|value| value.is_finite());
    if !finite || place.width > MAX_SIDE || place.height > MAX_SIDE {
        return None;
    }
    Some(WindowPlace {
        width: place.width.max(MIN_WIDTH),
        height: place.height.max(MIN_HEIGHT),
        zoom: sane_zoom(place.zoom),
        ..place
    })
}

/// Whether enough of the window's top edge (where it is dragged from) is on one of the screens.
pub(crate) fn on_a_screen(place: &WindowPlace, screens: &[Screen]) -> bool {
    screens.iter().any(|screen| {
        let left = place.x.max(screen.x);
        let right = (place.x + place.width).min(screen.x + screen.width);
        let overlap = right - left;
        overlap >= VISIBLE_WIDTH.min(place.width)
            && place.y >= screen.y
            && place.y + VISIBLE_STRIP <= screen.y + screen.height
    })
}

fn screens(app: &tauri::AppHandle) -> Vec<Screen> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let position = monitor.position().to_logical::<f64>(scale);
            let size = monitor.size().to_logical::<f64>(scale);
            Screen {
                x: position.x,
                y: position.y,
                width: size.width,
                height: size.height,
            }
        })
        .collect()
}

/// What the main window opens with: the recorded place when it is still on a screen (else `None`,
/// the default), and the recorded zoom either way.
pub(crate) fn opening(app: &tauri::AppHandle, home: &Path) -> (Option<WindowPlace>, f64) {
    let Some(place) = crate::runtime::saved_window(home)
        .as_ref()
        .and_then(readable_place)
    else {
        return (None, 1.0);
    };
    let state = app.state::<WindowState>();
    if let Ok(mut zoom) = state.zoom.lock() {
        *zoom = Some(place.zoom);
    }
    if let Ok(mut recorded) = state.place.lock() {
        *recorded = Some(place);
    }
    let shown = on_a_screen(&place, &screens(app)).then_some(place);
    (shown, place.zoom)
}

pub(crate) fn current_zoom(app: &tauri::AppHandle) -> f64 {
    app.state::<WindowState>()
        .zoom
        .lock()
        .ok()
        .and_then(|zoom| *zoom)
        .unwrap_or(1.0)
}

/// The window's place now. A full-screen or minimized window keeps the last ordinary place; a
/// maximized one keeps the size it goes back to and is marked maximized.
fn captured(
    window: &WebviewWindow,
    zoom: f64,
    previous: Option<WindowPlace>,
) -> Option<WindowPlace> {
    if window.is_fullscreen().unwrap_or(false) || window.is_minimized().unwrap_or(false) {
        return previous.map(|place| WindowPlace { zoom, ..place });
    }
    let maximized = window.is_maximized().unwrap_or(false);
    if maximized {
        if let Some(place) = previous {
            return Some(WindowPlace {
                maximized,
                zoom,
                ..place
            });
        }
    }
    let scale = window.scale_factor().ok()?;
    let position = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    Some(WindowPlace {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
        maximized,
        zoom,
    })
}

/// Records the main window's place and zoom in `config/desktop.json`. Failures are ignored: a
/// window that cannot be remembered still closes.
pub(crate) fn remember(window: &WebviewWindow) {
    let app = window.app_handle();
    let state = app.state::<WindowState>();
    let zoom = current_zoom(app);
    let previous = state.place.lock().ok().and_then(|place| *place);
    let Some(place) = captured(window, zoom, previous) else {
        return;
    };
    if let Ok(mut recorded) = state.place.lock() {
        *recorded = Some(place);
    }
    if let Ok(value) = serde_json::to_value(place) {
        let _ = crate::runtime::write_window(&crate::web_service::molis_work_home(), value);
    }
}

/// `⌘+`, `⌘-` and `⌘0` from the View menu: the main WebView's page zoom, then remembered.
pub(crate) fn handle_menu(app: &tauri::AppHandle, id: &str) -> bool {
    let current = current_zoom(app);
    let zoom = match id {
        ZOOM_IN => stepped_zoom(current, true),
        ZOOM_OUT => stepped_zoom(current, false),
        ZOOM_RESET => 1.0,
        _ => return false,
    };
    if let Ok(mut state) = app.state::<WindowState>().zoom.lock() {
        *state = Some(zoom);
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_zoom(zoom);
        remember(&window);
    }
    true
}

fn zoom_labels() -> (&'static str, &'static str, &'static str) {
    (
        tr("放大", "Zoom In", "拡大"),
        tr("缩小", "Zoom Out", "縮小"),
        tr("实际大小", "Actual Size", "実際のサイズ"),
    )
}

/// The app menu: the system's default menu with the three zoom items added to its View menu.
pub(crate) fn app_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    let (zoom_in_label, zoom_out_label, reset_label) = zoom_labels();
    let zoom_in = MenuItem::with_id(app, ZOOM_IN, zoom_in_label, true, Some("CmdOrCtrl+="))?;
    let zoom_out = MenuItem::with_id(app, ZOOM_OUT, zoom_out_label, true, Some("CmdOrCtrl+-"))?;
    let reset = MenuItem::with_id(app, ZOOM_RESET, reset_label, true, Some("CmdOrCtrl+0"))?;
    let view = menu
        .items()?
        .into_iter()
        .filter_map(|item| item.as_submenu().cloned())
        .find(|submenu| submenu.text().is_ok_and(|text| text == "View"));
    match view {
        Some(view) => {
            view.append(&PredefinedMenuItem::separator(app)?)?;
            view.append_items(&[&zoom_in, &zoom_out, &reset])?;
        }
        None => {
            let view = Submenu::with_items(app, "View", true, &[&zoom_in, &zoom_out, &reset])?;
            menu.append(&view)?;
        }
    }
    app.manage(ZoomMenuItems {
        zoom_in,
        zoom_out,
        reset,
    });
    Ok(menu)
}

/// The zoom items follow the interface language the main window publishes.
pub(crate) fn refresh_menu_labels(app: &tauri::AppHandle) {
    let Some(items) = app.try_state::<ZoomMenuItems>() else {
        return;
    };
    let (zoom_in, zoom_out, reset) = zoom_labels();
    let _ = items.zoom_in.set_text(zoom_in);
    let _ = items.zoom_out.set_text(zoom_out);
    let _ = items.reset.set_text(reset);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place(x: f64, y: f64) -> WindowPlace {
        WindowPlace {
            x,
            y,
            width: 1180.0,
            height: 760.0,
            maximized: false,
            zoom: 1.0,
        }
    }

    const LAPTOP: Screen = Screen {
        x: 0.0,
        y: 0.0,
        width: 1512.0,
        height: 982.0,
    };
    const LEFT_MONITOR: Screen = Screen {
        x: -1920.0,
        y: -200.0,
        width: 1920.0,
        height: 1080.0,
    };

    // BLIND-03: ⌘+ / ⌘- walk the steps and stop at the ends; ⌘0 is 100%.
    #[test]
    fn blind03_zoom_steps_up_and_down_within_range() {
        assert_eq!(stepped_zoom(1.0, true), 1.1);
        assert_eq!(stepped_zoom(1.0, false), 0.9);
        assert_eq!(stepped_zoom(3.0, true), 3.0);
        assert_eq!(stepped_zoom(0.5, false), 0.5);
        assert_eq!(stepped_zoom(1.17, true), 1.25);
        assert_eq!(stepped_zoom(f64::NAN, true), 1.1);
        assert_eq!(stepped_zoom(40.0, false), 2.5);
    }

    // BLIND-03: a place counts only while its top edge is on a screen, the second monitor included.
    #[test]
    fn blind03_a_place_off_every_screen_falls_back_to_the_default() {
        assert!(on_a_screen(&place(100.0, 40.0), &[LAPTOP]));
        assert!(on_a_screen(&place(-1500.0, 0.0), &[LAPTOP, LEFT_MONITOR]));
        assert!(
            !on_a_screen(&place(-1500.0, 0.0), &[LAPTOP]),
            "monitor unplugged"
        );
        assert!(
            !on_a_screen(&place(1450.0, 40.0), &[LAPTOP]),
            "only a sliver shows"
        );
        assert!(
            !on_a_screen(&place(100.0, -30.0), &[LAPTOP]),
            "title bar above the screen"
        );
        assert!(
            !on_a_screen(&place(100.0, 960.0), &[LAPTOP]),
            "title bar below the screen"
        );
        assert!(!on_a_screen(&place(100.0, 40.0), &[]));
    }

    #[test]
    fn blind03_only_a_readable_place_is_used() {
        let saved = serde_json::json!({
            "x": 10.0, "y": 20.0, "width": 300.0, "height": 2000.0,
            "maximized": true, "zoom": 9.0
        });
        let read = readable_place(&saved).unwrap();
        assert_eq!((read.width, read.height), (MIN_WIDTH, 2000.0));
        assert_eq!(read.zoom, 3.0);
        assert!(read.maximized);
        for unreadable in [
            serde_json::json!({ "x": 1.0 }),
            serde_json::json!("place"),
            serde_json::json!({
                "x": 0.0, "y": 0.0, "width": 1e9, "height": 800.0,
                "maximized": false, "zoom": 1.0
            }),
        ] {
            assert!(readable_place(&unreadable).is_none(), "{unreadable}");
        }
    }
}
