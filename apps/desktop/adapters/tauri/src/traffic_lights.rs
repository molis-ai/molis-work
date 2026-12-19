//! The workbench, narrow window and project chooser have different titlebar
//! heights. Measure the rendered drag header so AppKit follows the same row.

use crate::desktop_config::{ZOOM_MAX, ZOOM_MIN};
#[cfg(target_os = "macos")]
use objc2_app_kit::{NSView, NSWindow, NSWindowButton};
#[cfg(target_os = "macos")]
use objc2_foundation::NSPoint;
use tauri::{Manager, WebviewWindow};

const DEFAULT_BUTTON_GAP: f64 = 20.0;

#[cfg(target_os = "macos")]
pub fn install(window: &WebviewWindow) {
    use tauri::Listener;
    pin_macos(window, None);
    let handle = window.app_handle().clone();
    window.listen("molis:titlebar-resized", move |_| pin_from_handle(&handle));
}

pub fn pin_from_handle(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        pin_main_traffic_lights(&window, None);
    }
}

pub fn pin_main_traffic_lights(window: &WebviewWindow, zoom: Option<f64>) {
    if window.label() != "main" {
        return;
    }
    #[cfg(target_os = "macos")]
    {
        let main = window.clone();
        // Publish page zoom even in full screen. On exit the page needs to
        // restore the correct inset before AppKit shows the buttons again.
        let zoom = zoom.map(|value| value.to_string()).unwrap_or_default();
        let _ = window.eval_with_callback(
            format!("globalThis.molisWorkMeasureTitlebar?.({zoom})"),
            move |value| {
                let Ok([height, zoom]) = serde_json::from_str::<[f64; 2]>(&value) else {
                    return;
                };
                let Some(center) = titlebar_center(height, zoom) else {
                    return;
                };
                let window = main.clone();
                let _ = main.run_on_main_thread(move || pin_macos(&window, Some(center)));
            },
        );
    }
}

#[cfg(target_os = "macos")]
fn pin_macos(window: &WebviewWindow, center: Option<f64>) {
    if window.is_fullscreen().unwrap_or(true) {
        return;
    }
    let Ok(ptr) = window.ns_window() else {
        return;
    };
    if ptr.is_null() {
        return;
    }
    let Some(inset) = window
        .config()
        .app
        .windows
        .iter()
        .find(|config| config.label == window.label())
        .and_then(|config| config.traffic_light_position.as_ref())
    else {
        return;
    };
    let ns_window = unsafe { &*(ptr as *const NSWindow) };
    pin_inset(ns_window, inset, center);
}

// Only accept a visible, single-row header from the page. AppKit uses logical
// points, so the page zoom applies once and the display scale never does.
fn titlebar_center(height: f64, zoom: f64) -> Option<f64> {
    if !(32.0..=64.0).contains(&height) || !(ZOOM_MIN..=ZOOM_MAX).contains(&zoom) {
        return None;
    }
    Some((height * zoom / 2.0).round())
}

#[cfg(target_os = "macos")]
fn pin_inset(
    ns_window: &NSWindow,
    inset: &tauri::utils::config::LogicalPosition,
    center: Option<f64>,
) {
    let Some(close) = ns_window.standardWindowButton(NSWindowButton::CloseButton) else {
        return;
    };
    let Some(miniaturize) = ns_window.standardWindowButton(NSWindowButton::MiniaturizeButton)
    else {
        return;
    };
    let zoom = ns_window.standardWindowButton(NSWindowButton::ZoomButton);
    let Some(close_row) = (unsafe { close.superview() }) else {
        return;
    };
    let Some(title_bar) = (unsafe { close_row.superview() }) else {
        return;
    };
    let close_rect = NSView::frame(close.as_ref());
    let gap = button_gap(
        close_rect.origin.x,
        NSView::frame(miniaturize.as_ref()).origin.x,
    );
    // AppKit measures button origins from the container's bottom. The
    // button sits at y=0, so that edge is half a button below the center.
    let title_bar_height = match center {
        Some(y) => y + close_rect.size.height / 2.0,
        None => inset.y + close_rect.size.height,
    };
    let mut title_bar_rect = NSView::frame(title_bar.as_ref());
    title_bar_rect.size.height = title_bar_height;
    title_bar_rect.origin.y = ns_window.frame().size.height - title_bar_height;
    NSView::setFrame(title_bar.as_ref(), title_bar_rect);
    for (index, button) in [Some(close), Some(miniaturize), zoom]
        .into_iter()
        .flatten()
        .enumerate()
    {
        NSView::setFrameOrigin(
            button.as_ref(),
            NSPoint::new(inset.x + index as f64 * gap, 0.0),
        );
    }
}

fn button_gap(close: f64, miniaturize: f64) -> f64 {
    let delta = miniaturize - close;
    if delta.is_finite() && delta > 1.0 {
        delta
    } else {
        DEFAULT_BUTTON_GAP
    }
}

#[cfg(test)]
mod tests {
    use super::{button_gap, titlebar_center};

    #[test]
    fn window_buttons_follow_the_rendered_row_and_page_zoom() {
        assert_eq!(titlebar_center(52.0, 1.0), Some(26.0));
        assert_eq!(titlebar_center(48.0, 1.0), Some(24.0));
        assert_eq!(titlebar_center(44.0, 1.0), Some(22.0));
        assert_eq!(titlebar_center(48.0, 1.25), Some(30.0));
        assert_eq!(titlebar_center(52.0, 0.75), Some(20.0));
        assert_eq!(titlebar_center(0.0, 1.0), None);
        assert_eq!(titlebar_center(660.0, 1.0), None);
        assert_eq!(titlebar_center(52.0, f64::NAN), None);
    }

    #[test]
    fn d0061_traffic_lights_reject_missing_reversed_and_nonfinite_spacing() {
        assert_eq!(button_gap(10.0, 34.0), 24.0);
        assert_eq!(button_gap(10.0, 10.0), 20.0);
        assert_eq!(button_gap(20.0, 10.0), 20.0);
        assert_eq!(button_gap(f64::NAN, 10.0), 20.0);
        assert_eq!(button_gap(10.0, f64::INFINITY), 20.0);
    }
}
