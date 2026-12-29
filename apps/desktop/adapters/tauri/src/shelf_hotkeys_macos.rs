//! Carbon global hotkeys for Shelf: toggle, capture front page, admit front files.

use crate::drop_wheel_macos;
use crate::native_card_macos::{self, Button, Card};
use crate::native_language::{text, words, ShelfNoticeCode};
use crate::runtime::RuntimeState;
use crate::shelf_hotkeys::{
    self, capture_failure, classify_front, decide_front, files_permission,
    no_browser_hotkey_notice, paths_from_text, BrowserKind, FilesPermission, FrontFileFailure,
    FrontFileKind, HotKeyAvailability, HotKeyChord, ToggleAction, FINDER_BUNDLE, HOTKEY_CAPTURE,
    HOTKEY_FILES, HOTKEY_TOGGLE,
};
use crate::{desktop_config, shelf_clipboard_macos, shelf_http};
use objc2::msg_send;
use objc2::rc::Retained;
use objc2_app_kit::NSWorkspace;
use objc2_foundation::{ns_string, MainThreadMarker, NSDictionary, NSNumber, NSString, NSURL};
use std::ffi::c_void;
use std::path::PathBuf;
use std::process::Command;
use std::ptr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewWindow};

const EVENT_CLASS_KEYBOARD: u32 = 0x6B657962;
const EVENT_HOT_KEY_PRESSED: u32 = 5;
const EVENT_PARAM_DIRECT_OBJECT: u32 = 0x2D2D2D2D;
const TYPE_EVENT_HOT_KEY_ID: u32 = 0x686B6964;

fn open_shelf_script(origin: &str) -> String {
    let encoded = serde_json::to_string(origin).unwrap_or_else(|_| "\"\"".into());
    format!(
        r#"(() => {{
  if (location.origin !== {encoded}) return;
  globalThis.molisWorkOpenShelf?.();
  const refresh = globalThis.molisWorkShelfRefresh;
  if (typeof refresh === "function") setTimeout(() => {{ if (location.origin === {encoded}) refresh(); }}, 40);
}})();"#
    )
}

#[repr(C)]
struct EventHotKeyID {
    signature: u32,
    id: u32,
}

#[repr(C)]
struct EventTypeSpec {
    event_class: u32,
    event_kind: u32,
}

type EventHotKeyRef = *mut c_void;
type EventHandlerRef = *mut c_void;
type EventTargetRef = *mut c_void;
type EventRef = *mut c_void;
type EventHandlerCallRef = *mut c_void;

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn GetApplicationEventTarget() -> EventTargetRef;
    fn RegisterEventHotKey(
        hot_key_code: u32,
        hot_key_modifiers: u32,
        hot_key_id: EventHotKeyID,
        target: EventTargetRef,
        options: u32,
        out_ref: *mut EventHotKeyRef,
    ) -> i32;
    fn UnregisterEventHotKey(hot_key: EventHotKeyRef) -> i32;
    fn InstallEventHandler(
        target: EventTargetRef,
        handler: unsafe extern "C" fn(EventHandlerCallRef, EventRef, *mut c_void) -> i32,
        num_types: usize,
        list: *const EventTypeSpec,
        user_data: *mut c_void,
        out_ref: *mut EventHandlerRef,
    ) -> i32;
    fn GetEventParameter(
        event: EventRef,
        name: u32,
        desired_type: u32,
        actual_type: *mut u32,
        buffer_size: usize,
        actual_size: *mut usize,
        data: *mut c_void,
    ) -> i32;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: *const c_void;
    fn AXIsProcessTrusted() -> u8;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventSourceCreate(state_id: u32) -> *mut c_void;
    fn CGEventCreateKeyboardEvent(
        source: *mut c_void,
        virtual_key: u16,
        key_down: bool,
    ) -> *mut c_void;
    fn CGEventSetFlags(event: *mut c_void, flags: u64);
    fn CGEventPostToPid(pid: i32, event: *mut c_void);
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const c_void);
}

struct HotKeyHandles {
    handler: usize,
    toggle_ref: usize,
    capture_ref: usize,
    files_ref: usize,
}

static APP: OnceLock<AppHandle> = OnceLock::new();
static HANDLES: Mutex<HotKeyHandles> = Mutex::new(HotKeyHandles {
    handler: 0,
    toggle_ref: 0,
    capture_ref: 0,
    files_ref: 0,
});

pub fn install(app: &AppHandle) -> Result<(), String> {
    let _ = MainThreadMarker::new()
        .ok_or_else(|| text(words::SHELF_SHELF_SHORTCUTS_MUST_REGISTERED_ON).to_string())?;
    let target = unsafe { GetApplicationEventTarget() };
    if target.is_null() {
        return Err(text(words::SHELF_COULDNT_REGISTER_GLOBAL_SHORTCUTS_RIGHT).into());
    }
    if APP.get().is_some() {
        return Ok(());
    }
    let spec = EventTypeSpec {
        event_class: EVENT_CLASS_KEYBOARD,
        event_kind: EVENT_HOT_KEY_PRESSED,
    };
    let mut handler: EventHandlerRef = ptr::null_mut();
    let status = unsafe {
        InstallEventHandler(
            target,
            hotkey_handler,
            1,
            &spec,
            ptr::null_mut(),
            &mut handler,
        )
    };
    if status != 0 {
        eprintln!("InstallEventHandler failed with status {status}");
        return Err(text(words::SHELF_COULDNT_REGISTER_GLOBAL_SHORTCUTS_RIGHT).into());
    }
    let _ = APP.set(app.clone());
    let (toggle, capture, files) = shelf_hotkeys::default_chords();
    let mut handles = HANDLES
        .lock()
        .map_err(|_| text(words::SHELF_COULDNT_REGISTER_GLOBAL_SHORTCUTS_RIGHT).to_string())?;
    handles.handler = handler as usize;
    reregister(&mut handles, toggle, capture, files)
}

fn register_chord(
    target: EventTargetRef,
    chord: HotKeyChord,
    signature: u32,
    id: u32,
) -> (bool, EventHotKeyRef) {
    if !chord.has_modifier() {
        return (false, ptr::null_mut());
    }
    let mut hot_ref = ptr::null_mut();
    let status = unsafe {
        RegisterEventHotKey(
            chord.key_code,
            chord.carbon_modifiers,
            EventHotKeyID { signature, id },
            target,
            0,
            &mut hot_ref,
        )
    };
    (status == 0 && !hot_ref.is_null(), hot_ref)
}

pub fn apply(toggle: HotKeyChord, capture: HotKeyChord, files: HotKeyChord) -> Result<(), String> {
    let _ = MainThreadMarker::new()
        .ok_or_else(|| text(words::SHELF_SHELF_SHORTCUTS_MUST_UPDATED_ON).to_string())?;
    if APP.get().is_none() {
        return Err(text(words::SHELF_GLOBAL_SHORTCUTS_ARENT_INITIALIZED_YET).to_string());
    }
    let mut handles = HANDLES
        .lock()
        .map_err(|_| text(words::SHELF_GLOBAL_SHORTCUTS_ARENT_INITIALIZED_YET).to_string())?;
    reregister(&mut handles, toggle, capture, files)
}

fn reregister(
    handles: &mut HotKeyHandles,
    toggle: HotKeyChord,
    capture: HotKeyChord,
    files: HotKeyChord,
) -> Result<(), String> {
    if !toggle.has_modifier() || !capture.has_modifier() || !files.has_modifier() {
        return Err(text(words::APP_GLOBAL_SHORTCUTS_MUST_INCLUDE_OR).into());
    }
    unsafe {
        if handles.toggle_ref != 0 {
            let _ = UnregisterEventHotKey(handles.toggle_ref as EventHotKeyRef);
            handles.toggle_ref = 0;
        }
        if handles.capture_ref != 0 {
            let _ = UnregisterEventHotKey(handles.capture_ref as EventHotKeyRef);
            handles.capture_ref = 0;
        }
        if handles.files_ref != 0 {
            let _ = UnregisterEventHotKey(handles.files_ref as EventHotKeyRef);
            handles.files_ref = 0;
        }
    }
    let target = unsafe { GetApplicationEventTarget() };
    if target.is_null() {
        return Err(text(words::SHELF_COULDNT_REGISTER_GLOBAL_SHORTCUTS_RIGHT).into());
    }
    let toggle_reg = register_chord(target, toggle, 0x4D4C5331, HOTKEY_TOGGLE);
    let capture_reg = register_chord(target, capture, 0x4D4C5332, HOTKEY_CAPTURE);
    let files_reg = register_chord(target, files, 0x4D4C5333, HOTKEY_FILES);
    handles.toggle_ref = toggle_reg.1 as usize;
    handles.capture_ref = capture_reg.1 as usize;
    handles.files_ref = files_reg.1 as usize;
    shelf_hotkeys::adopt_chords(toggle, capture, files);
    shelf_hotkeys::set_availability(HotKeyAvailability {
        toggle: toggle_reg.0,
        capture: capture_reg.0,
        files: files_reg.0,
    });
    if !toggle_reg.0 {
        eprintln!("Molis Work 未能注册 {}：已被占用", toggle.label());
    }
    if !capture_reg.0 {
        eprintln!("Molis Work 未能注册 {}：已被占用", capture.label());
    }
    if !files_reg.0 {
        eprintln!("Molis Work 未能注册 {}：已被占用", files.label());
    }
    Ok(())
}

unsafe extern "C" fn hotkey_handler(
    _next: EventHandlerCallRef,
    event: EventRef,
    _user_data: *mut c_void,
) -> i32 {
    if event.is_null() {
        return 0;
    }
    let mut hot_key = EventHotKeyID {
        signature: 0,
        id: 0,
    };
    let _ = GetEventParameter(
        event,
        EVENT_PARAM_DIRECT_OBJECT,
        TYPE_EVENT_HOT_KEY_ID,
        ptr::null_mut(),
        std::mem::size_of::<EventHotKeyID>(),
        ptr::null_mut(),
        &mut hot_key as *mut EventHotKeyID as *mut c_void,
    );
    let id = hot_key.id;
    if MainThreadMarker::new().is_some() {
        dispatch(id);
    } else if let Some(app) = APP.get() {
        let _ = app.clone().run_on_main_thread(move || dispatch(id));
    }
    0
}

fn dispatch(id: u32) {
    match id {
        HOTKEY_TOGGLE => on_toggle(),
        HOTKEY_CAPTURE => on_capture(),
        HOTKEY_FILES => on_files(),
        _ => {}
    }
}

fn on_toggle() {
    let Some(app) = APP.get() else {
        return;
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let visible = window.is_visible().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(false);
    let shelf = drop_wheel_macos::is_shelf_surface();
    match shelf_hotkeys::toggle_action(visible, focused, shelf) {
        ToggleAction::HideMain => {
            window.state::<RuntimeState>().request_window_visibility();
            let _ = window.hide();
        }
        ToggleAction::ShowShelf => {
            show_shelf(&window);
        }
    }
}

static IO_RUNNING: AtomicBool = AtomicBool::new(false);

struct IoJob;
impl Drop for IoJob {
    fn drop(&mut self) {
        IO_RUNNING.store(false, Ordering::Release);
    }
}

type HotkeyNoticeError = (String, Option<ShelfNoticeCode>);

/// Only AppKit/foreground snapshots happen here; blocking work never runs in Carbon's main-thread handler.
fn start_io(
    work: impl FnOnce(&AppHandle) -> Result<Option<shelf_http::AdmissionFeedback>, HotkeyNoticeError>
        + Send
        + 'static,
) {
    let Some(app) = APP.get() else {
        return;
    };
    if IO_RUNNING.swap(true, Ordering::AcqRel) {
        let code = ShelfNoticeCode::key("busy");
        notice_coded(
            text(words::SHELF_STILL_SAVING_PREVIOUS_ITEM_TRY),
            Some(&code),
        );
        return;
    }
    let app = app.clone();
    thread::spawn(move || {
        let _job = IoJob;
        let result = work(&app);
        let _ = app.run_on_main_thread(move || match result {
            Ok(None) => show_shelf_refresh(),
            Ok(Some(feedback)) => {
                if !feedback.notify(show_notice) {
                    show_shelf_refresh();
                }
            }
            Err((error, code)) => notice_coded(&error, code.as_ref()),
        });
    });
}

fn on_capture() {
    let front =
        front_app().and_then(|(bundle, _)| Some((BrowserKind::from_bundle(&bundle)?, bundle)));
    let Some((kind, bundle)) = front else {
        let (text, coded) = no_browser_hotkey_notice(&shelf_hotkeys::current_capture().label());
        notice_coded(&text, Some(&coded));
        return;
    };
    if !kind.uses_apple_script() {
        let (message, code) = capture_failure(kind, true);
        notice_coded(&message, Some(&code));
        return;
    }
    // Browser kind was selected before yielding; never re-read the new front app on the worker.
    start_io(move |_| {
        let (url, _title) = browser_page(kind, &bundle).map_err(|denied| {
            let (message, code) = capture_failure(kind, !denied);
            (message, Some(code))
        })?;
        admit_page(&url)
            .map(|_| None)
            .map_err(|error| (error, None))
    });
}

/// Whether the files shortcut may go on. Without Accessibility it says so once, on a card of its own: the main window stays
/// where it is and the other shortcuts are untouched. Once allowed, a later loss (macOS drops it when the app is replaced) is
/// told again, because by then a silent shortcut would look broken.
fn files_allowed(kind: FrontFileKind) -> bool {
    let home = crate::web_service::molis_work_home();
    let trusted = ax_trusted();
    let told = desktop_config::files_permission_told(&home);
    let next = files_permission(kind, trusted, told);
    let telling = next == FilesPermission::Tell;
    if telling || (told && trusted) {
        if let Err(error) = desktop_config::set_files_permission_told(&home, telling) {
            eprintln!("files shortcut permission notice: {error}");
        }
    }
    if telling {
        show_permission_card();
    }
    next == FilesPermission::Go
}

fn show_permission_card() {
    let word = |word| text(word).to_string();
    native_card_macos::show(Card {
        title: word(words::SHELF_PERMISSION_CARD_TITLE),
        body: word(words::SHELF_PERMISSION_CARD_BODY),
        buttons: vec![
            Button {
                title: word(words::SHELF_PERMISSION_CARD_OPEN_SETTINGS),
                press: Box::new(ask_for_accessibility),
            },
            Button {
                title: word(words::SHELF_PERMISSION_CARD_DISMISS),
                press: Box::new(|| {}),
            },
        ],
        passing: false,
    });
}

/// The system's own question puts Molis on the Accessibility list, which is what the opened pane then shows.
fn ask_for_accessibility() {
    unsafe {
        let prompt = &*kAXTrustedCheckOptionPrompt.cast::<NSString>();
        let options = NSDictionary::from_slices(&[prompt], &[&*NSNumber::new_bool(true)]);
        AXIsProcessTrustedWithOptions(Retained::as_ptr(&options).cast());
    }
    if let Some(url) = NSURL::URLWithString(ns_string!(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
    )) {
        NSWorkspace::sharedWorkspace().openURL(&url);
    }
}

fn on_files() {
    let front = front_app();
    let bundle = front.as_ref().map(|(bundle, _)| bundle.as_str());
    let pid = front.as_ref().map(|(_, pid)| *pid).unwrap_or(0);
    let Some(app) = APP.get() else {
        return;
    };
    let kind = classify_front(bundle, &app.config().identifier);
    let capture_label = shelf_hotkeys::current_capture().label();
    if let Err(fail) = decide_front(kind, true) {
        let code = fail.notice_code(&capture_label);
        notice_coded(&fail.message(&capture_label), Some(&code));
        return;
    }
    if !files_allowed(kind) {
        return;
    }
    start_io(move |app| {
        let paths = match kind {
            FrontFileKind::Finder => finder_selection().map_err(|denied| {
                let failure = if denied {
                    FrontFileFailure::NeedFinderAutomation
                } else {
                    FrontFileFailure::EmptyFinder
                };
                (
                    failure.message(&capture_label),
                    Some(failure.notice_code(&capture_label)),
                )
            })?,
            FrontFileKind::Other => copy_file_urls(app, pid).map_err(|error| (error, None))?,
            FrontFileKind::Itself | FrontFileKind::Browser => return Ok(None),
        };
        if paths.is_empty() {
            let failure = if kind == FrontFileKind::Finder {
                FrontFileFailure::EmptyFinder
            } else {
                FrontFileFailure::Empty
            };
            return Err((
                failure.message(&capture_label),
                Some(failure.notice_code(&capture_label)),
            ));
        }
        let (_, feedback) =
            shelf_http::collect_admissions(paths.iter().map(|path| shelf_http::admit_file(path)));
        Ok(Some(feedback))
    });
}

/// C-04: route browser tab URL capture through the local Host's `shelf.admit` ->
/// `shelfActions.capture` -> `material-web.ts` SSRF-guarded fetch chain instead of raw `curl`.
fn admit_page(url: &str) -> Result<(), String> {
    admit_page_with(url, |trimmed| shelf_http::admit_url(trimmed).map(|_| ()))
}

fn admit_page_with(url: &str, send: impl FnOnce(&str) -> Result<(), String>) -> Result<(), String> {
    let trimmed = url.trim();
    let parsed = tauri::Url::parse(trimmed)
        .map_err(|_| text(words::SHELF_COULDNT_ADD_ITEM_SHELF_PLEASE).to_string())?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || trimmed
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(text(words::SHELF_COULDNT_ADD_ITEM_SHELF_PLEASE).to_string());
    }
    send(trimmed)
}

fn browser_page(kind: BrowserKind, bundle: &str) -> Result<(String, String), bool> {
    let script = match kind {
        BrowserKind::Safari => safari_tab_script(),
        BrowserKind::Chrome | BrowserKind::Edge | BrowserKind::Brave => chrome_tab_script(bundle),
        BrowserKind::Arc | BrowserKind::Firefox => return Err(false),
    };
    let text = run_osascript(&script)?;
    let mut lines = text.splitn(2, '\n');
    let url = lines.next().unwrap_or("").trim().to_string();
    let title = lines.next().unwrap_or("").trim().to_string();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(false);
    }
    Ok((url, title))
}

fn safari_tab_script() -> String {
    r#"with timeout of 3 seconds
tell application "Safari"
  if (count of windows) is 0 then error "no window"
  set theURL to URL of current tab of front window
  set theName to name of current tab of front window
  return theURL & linefeed & theName
end tell
end timeout"#
        .to_string()
}

fn chrome_tab_script(bundle: &str) -> String {
    format!(
        r#"with timeout of 3 seconds
tell application id "{bundle}"
  if (count of windows) is 0 then error "no window"
  set theURL to URL of active tab of front window
  set theName to title of active tab of front window
  return theURL & linefeed & theName
end tell
end timeout"#
    )
}

fn finder_selection() -> Result<Vec<PathBuf>, bool> {
    let script = format!(
        r#"with timeout of 3 seconds
tell application id "{FINDER_BUNDLE}"
  set theSel to selection
  if (count of theSel) is 0 then return ""
  set chunks to {{}}
  repeat with f in theSel
    try
      set end of chunks to POSIX path of (f as alias)
    end try
  end repeat
  set AppleScript's text item delimiters to linefeed
  return chunks as text
end tell
end timeout"#
    );
    let text = run_osascript(&script)?;
    Ok(paths_from_text(&text))
}

fn run_osascript(script: &str) -> Result<String, bool> {
    let output = Command::new("/usr/bin/osascript")
        .arg("-e")
        .arg(script)
        .output()
        .map_err(|_| false)?;
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if output.status.success() {
        return Ok(stdout);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    Err(stderr.contains("-1743")
        || stderr.contains("not allowed")
        || stderr.contains("(-1743)")
        || stderr.contains("1002"))
}

/// AppKit calls stay on main; only this worker waits. The captured pid cannot drift to another app.
fn on_main<T: Send + 'static>(
    app: &AppHandle,
    call: impl FnOnce() -> T + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(call());
    })
    .map_err(|error| {
        eprintln!("shelf_hotkeys_macos::on_main dispatch error: {error}");
        text(words::SHELF_COULDNT_COMPLETE_ACTION_RIGHT_NOW).to_string()
    })?;
    rx.recv().map_err(|error| {
        eprintln!("shelf_hotkeys_macos::on_main receive error: {error}");
        text(words::SHELF_COULDNT_COMPLETE_ACTION_RIGHT_NOW).to_string()
    })
}

fn copy_file_urls(app: &AppHandle, pid: i32) -> Result<Vec<PathBuf>, String> {
    if pid <= 0 {
        return Ok(Vec::new());
    }
    // Hold watch suppression from snapshot through restore so neither Cmd+C nor restore races the poll loop.
    let _pause = crate::clipboard_watch_macos::pause_scope();
    let snapshot = on_main(app, move || {
        let snapshot = shelf_clipboard_macos::Snapshot::take(
            &objc2_app_kit::NSPasteboard::generalPasteboard(),
        )?;
        post_command_c(pid);
        Ok::<_, String>(snapshot)
    })??;
    let before = snapshot.change_count;
    let deadline = Instant::now() + Duration::from_millis(450);
    loop {
        if let Some((copied_count, mut paths, text)) = on_main(app, move || {
            shelf_clipboard_macos::copied_files(
                &objc2_app_kit::NSPasteboard::generalPasteboard(),
                before,
            )
        })? {
            if paths.is_empty() {
                let lines: Option<Vec<String>> = text
                    .unwrap_or_default()
                    .lines()
                    .map(|line| {
                        let raw = line.trim();
                        let raw = raw
                            .strip_prefix('"')
                            .and_then(|value| value.strip_suffix('"'))
                            .or_else(|| {
                                raw.strip_prefix('\'')
                                    .and_then(|value| value.strip_suffix('\''))
                            })
                            .unwrap_or(raw);
                        if raw.starts_with("file://") {
                            shelf_clipboard_macos::file_url_path(raw)
                                .map(|path| path.to_string_lossy().into_owned())
                        } else {
                            Some(line.to_string())
                        }
                    })
                    .collect();
                paths = lines
                    .map(|lines| paths_from_text(&lines.join("\n")))
                    .unwrap_or_default();
            }
            let files = paths.into_iter().filter(|path| path.exists()).collect();
            on_main(app, move || {
                let board = objc2_app_kit::NSPasteboard::generalPasteboard();
                let restored = snapshot.restore(&board, copied_count)?;
                let current = board.changeCount();
                if restored || current == copied_count {
                    crate::clipboard_watch_macos::acknowledge_change_count(current);
                }
                Ok::<_, String>(())
            })??;
            return Ok(files);
        }
        if Instant::now() >= deadline {
            // Nothing changed: leave the original board untouched and admit no old files.
            return Ok(Vec::new());
        }
        thread::sleep(Duration::from_millis(20));
    }
}

fn post_command_c(pid: i32) {
    unsafe {
        let source = CGEventSourceCreate(1);
        if source.is_null() {
            return;
        }
        let down = CGEventCreateKeyboardEvent(source, 8, true);
        let up = CGEventCreateKeyboardEvent(source, 8, false);
        if !down.is_null() {
            CGEventSetFlags(down, 0x100000);
            CGEventPostToPid(pid, down);
            CFRelease(down);
        }
        if !up.is_null() {
            CGEventSetFlags(up, 0x100000);
            CGEventPostToPid(pid, up);
            CFRelease(up);
        }
        CFRelease(source);
    }
}

fn front_app() -> Option<(String, i32)> {
    let workspace = NSWorkspace::sharedWorkspace();
    let app = workspace.frontmostApplication()?;
    let bundle = app.bundleIdentifier()?.to_string();
    let pid: i32 = unsafe { msg_send![&*app, processIdentifier] };
    Some((bundle, pid))
}

fn ax_trusted() -> bool {
    unsafe { AXIsProcessTrusted() != 0 }
}

/// Settings asks this to say whether front-app file capture will work.
pub fn accessibility_trusted() -> bool {
    ax_trusted()
}

pub(crate) fn bring_forward(window: &WebviewWindow) {
    window.state::<RuntimeState>().request_window_visibility();
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
}

pub(crate) fn show_shelf(window: &WebviewWindow) {
    bring_forward(window);
    if window
        .url()
        .is_ok_and(|url| crate::host_port::is_host_url(&url))
    {
        let _ = window.eval(open_shelf_script(&crate::host_port::origin()));
    }
}

fn show_shelf_refresh() {
    let Some(app) = APP.get() else {
        return;
    };
    if let Some(window) = app.get_webview_window("main") {
        show_shelf(&window);
    }
}

fn notice_coded(message: &str, code: Option<&ShelfNoticeCode>) {
    let mapped = if code.is_none() {
        shelf_http::notice_code_for_error(message)
    } else {
        None
    };
    show_notice(message, false, None, code.or(mapped.as_ref()));
}

fn show_notice(
    message: &str,
    partial: bool,
    warning: Option<&str>,
    code: Option<&ShelfNoticeCode>,
) {
    let Some(app) = APP.get() else {
        return;
    };
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    show_shelf(&window);
    crate::shelf_notice(app, message, partial, warning, code, 80);
}

#[allow(dead_code)]
fn unregister() {
    let Ok(mut handles) = HANDLES.lock() else {
        return;
    };
    unsafe {
        if handles.toggle_ref != 0 {
            let _ = UnregisterEventHotKey(handles.toggle_ref as EventHotKeyRef);
            handles.toggle_ref = 0;
        }
        if handles.capture_ref != 0 {
            let _ = UnregisterEventHotKey(handles.capture_ref as EventHotKeyRef);
            handles.capture_ref = 0;
        }
        if handles.files_ref != 0 {
            let _ = UnregisterEventHotKey(handles.files_ref as EventHotKeyRef);
            handles.files_ref = 0;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{admit_page_with, register_chord, HotKeyChord};
    use std::ptr;
    #[test]
    fn d0061_unmodified_hotkey_is_refused_before_calling_carbon() {
        let chord = HotKeyChord {
            key_code: 2,
            carbon_modifiers: 0,
        };
        let (registered, reference) = register_chord(ptr::null_mut(), chord, 0, 1);
        assert!(!registered);
        assert!(reference.is_null());
    }

    #[test]
    fn p1_27_c04_admit_page_routes_only_http_urls_through_host_and_propagates_ssrf_refusal() {
        let mut forwarded = Vec::new();
        admit_page_with("  https://example.com/docs?q=1  ", |url| {
            forwarded.push(url.to_string());
            Ok(())
        })
        .expect("public https url forwards cleanly");
        assert_eq!(forwarded, vec!["https://example.com/docs?q=1"]);

        // Non-HTTP(S) schemes and malformed URLs are rejected before calling the Host.
        for bad in [
            "",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ftp://example.com/a",
            "https://example.com/a\nhttp://169.254.169.254/",
            "not a url",
        ] {
            let mut called = false;
            assert!(
                admit_page_with(bad, |_| {
                    called = true;
                    Ok(())
                })
                .is_err(),
                "invalid URL must be refused: {bad:?}"
            );
            assert!(!called, "invalid URL must not reach Host sender: {bad:?}");
        }

        // Host C-04 SSRF refusal (e.g. IMDS/private address) is surfaced directly without any local fetch.
        let refusal = admit_page_with("http://169.254.169.254/latest/meta-data/", |_| {
            Err("不能读取本机或内网地址".to_string())
        })
        .expect_err("Host SSRF refusal must propagate");
        assert_eq!(refusal, "不能读取本机或内网地址");
    }

    #[test]
    fn p2_20_open_shelf_script_checks_origin_before_and_after_timer() {
        let script = super::open_shelf_script("http://127.0.0.1:4173");
        assert_eq!(
            script
                .matches(r#"location.origin !== "http://127.0.0.1:4173""#)
                .count(),
            1
        );
        assert_eq!(
            script
                .matches(r#"location.origin === "http://127.0.0.1:4173""#)
                .count(),
            1
        );
    }
}
