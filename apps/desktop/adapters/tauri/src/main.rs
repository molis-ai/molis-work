#[cfg(target_os = "macos")]
mod clipboard_watch_macos;
mod context_directories;
#[cfg(target_os = "macos")]
mod context_directories_macos;
#[cfg(target_os = "macos")]
mod context_directory_files;
mod desktop_config;
mod drop_wheel;
#[cfg(target_os = "macos")]
mod drop_wheel_drawing_macos;
#[cfg(target_os = "macos")]
mod drop_wheel_macos;
mod external_links;
#[cfg(target_os = "macos")]
mod hand_over;
mod host_log;
mod host_port;
mod loopback_http;
#[cfg(target_os = "macos")]
mod native_card_macos;
mod native_language;
mod page_files;
mod personal_session;
mod runtime;
mod runtime_env;
mod selected_file;
mod sensitive_path;
#[cfg(target_os = "macos")]
mod shelf_clipboard_macos;
#[cfg(target_os = "macos")]
mod shelf_drag_macos;
mod shelf_hotkeys;
#[cfg(target_os = "macos")]
mod shelf_hotkeys_macos;
mod shelf_http;
mod single_instance;
mod system_notices;
#[cfg(target_os = "macos")]
mod system_notices_macos;
#[cfg(target_os = "macos")]
mod system_notices_watch_macos;
mod traffic_lights;
mod web_identity;
mod web_service;

#[cfg(target_os = "macos")]
use native_language::ShelfNoticeCode;
use native_language::{text, words, NativeLanguage, NativeLanguageState, TrayStatusKind};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicU8, Ordering},
    Mutex,
};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{
    image::Image,
    menu::{
        AboutMetadata, Menu, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID,
        WINDOW_SUBMENU_ID,
    },
    tray::TrayIconBuilder,
    webview::PageLoadEvent,
    Emitter, Manager, State, Url, WindowEvent,
};
use web_service::{
    desktop_owns_web_service, owned_web_service_alive, start_molis_work_web,
    stop_owned_web_service, web_healthy, WebServiceState,
};

struct TrayMenuItems {
    open_molis_work: MenuItem<tauri::Wry>,
    restore_appearance: MenuItem<tauri::Wry>,
    open_logs: MenuItem<tauri::Wry>,
    quit_molis_work: MenuItem<tauri::Wry>,
}

/// The menu-bar item: its menu's words and status follow the interface language the main window publishes.
#[derive(Default)]
struct TrayState {
    locale: Mutex<NativeLanguageState>,
    menu_items: Mutex<Option<TrayMenuItems>>,
    status: AtomicU8,
    opening_logs: AtomicBool,
}

impl TrayState {
    fn for_home(home: &Path) -> Self {
        Self {
            locale: Mutex::new(NativeLanguageState::for_home(home)),
            menu_items: Mutex::new(None),
            opening_logs: AtomicBool::new(false),
            status: AtomicU8::new(TrayStatusKind::Loading as u8),
        }
    }

    fn current_status(&self) -> TrayStatusKind {
        TrayStatusKind::from_u8(self.status.load(Ordering::Acquire))
    }

    fn set_status_kind(&self, kind: TrayStatusKind) {
        self.status.store(kind as u8, Ordering::Release);
    }
}

/// A Host this App started that still runs but does not answer is busy or waiting for the person (the Keychain asks on the
/// Host's own thread). Stopping it loses the work it holds and only brings the question back, so it gets this long.
const SILENT_CHILD_WAIT: Duration = Duration::from_secs(5 * 60);
const MANAGED_WEB_FAILURES_BEFORE_FALLBACK: u8 = 10;
const HEALTH_POLL_BASE_SECS: u64 = 2;
const HEALTH_RECOVERY_BACKOFF_MAX_SECS: u64 = 60;

/// The menu-bar icon, a template image so it follows the menu bar's light or dark. The menu bar draws an image taller than
/// 22 pt at 22 pt, so 44 rows are two pixels a point and the 36 pixel wide drawing keeps its 18 pt.
fn menu_bar_icon() -> Image<'static> {
    const WIDTH: u32 = 36;
    const HEIGHT: u32 = 44;
    let mut rgba = Vec::with_capacity((WIDTH * HEIGHT * 4) as usize);
    for y in 0..HEIGHT {
        for x in 0..WIDTH {
            let dx = x as f32 - (WIDTH as f32 - 1.0) / 2.0;
            let dy = y as f32 - (HEIGHT as f32 - 1.0) / 2.0;
            let distance = (dx * dx + dy * dy).sqrt();
            let ring_distance = (distance - 10.5).abs();
            let ring_alpha = ((1.75 - ring_distance) / 0.85).clamp(0.0, 1.0);
            let dot_alpha = ((3.1 - distance) / 0.85).clamp(0.0, 1.0);
            let alpha = (ring_alpha.max(dot_alpha) * 255.0).round() as u8;
            rgba.extend_from_slice(&[0, 0, 0, alpha]);
        }
    }
    Image::new_owned(rgba, WIDTH, HEIGHT)
}

fn current_tray_locale(state: &TrayState) -> Result<NativeLanguage, String> {
    state
        .locale
        .lock()
        .map(|locale| locale.displayed.clone())
        .map_err(|error| {
            eprintln!("main::current_tray_locale lock error: {error}");
            text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string()
        })
}

fn update_tray_menu(
    app: &tauri::AppHandle,
    state: &TrayState,
    locale: &NativeLanguage,
) -> Result<(), String> {
    let items = state.menu_items.lock().map_err(|error| {
        eprintln!("main::update_tray_menu lock error: {error}");
        text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string()
    })?;
    let Some(items) = items.as_ref() else {
        return Ok(());
    };
    let owns_host = desktop_owns_web_service(app.state::<WebServiceState>().inner());
    let (open_current, quit) = locale.tray_actions(owns_host);
    items
        .open_molis_work
        .set_text(open_current)
        .map_err(|error| {
            eprintln!("main::update_tray_menu open_molis_work error: {error}");
            text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string()
        })?;
    items
        .restore_appearance
        .set_text(locale.restore_appearance_label())
        .map_err(|error| {
            eprintln!("main::update_tray_menu restore_appearance error: {error}");
            text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string()
        })?;
    let opening = state.opening_logs.load(Ordering::Acquire);
    let log_label = if opening {
        native_language::text_for(
            native_language::BuiltinLocale::from_tag(&locale.language.tag),
            words::FILES_OPENING_LOGS,
        )
    } else {
        locale.open_logs_label()
    };
    items
        .open_logs
        .set_enabled(!opening)
        .and_then(|()| items.open_logs.set_text(log_label))
        .map_err(|error| {
            eprintln!("main::update_tray_menu open_logs error: {error}");
            text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string()
        })?;
    items.quit_molis_work.set_text(quit).map_err(|error| {
        eprintln!("main::update_tray_menu quit_molis_work error: {error}");
        text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string()
    })
}

fn set_tray_status(app: &tauri::AppHandle, title: &str, tooltip: &str) -> Result<(), String> {
    let tray = app
        .tray_by_id("molis-work-status")
        .ok_or_else(|| text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string())?;
    tray.set_title(Some(title)).map_err(|error| {
        eprintln!("main::set_tray_status title error: {error}");
        text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string()
    })?;
    tray.set_tooltip(Some(tooltip)).map_err(|error| {
        eprintln!("main::set_tray_status tooltip error: {error}");
        text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string()
    })
}

fn set_tray_status_kind(app: &tauri::AppHandle, kind: TrayStatusKind) {
    let state = app.state::<TrayState>();
    state.set_status_kind(kind);
    let locale = current_tray_locale(state.inner()).unwrap_or_default();
    let (title, tooltip) = locale.status(kind);
    let _ = set_tray_status(app, title, tooltip);
}

/// The IPC grants for the pages on the proved port (`host_port::capabilities`), once for each port the
/// Host is proved on. Nothing is granted to any other port, host or scheme.
fn grant_host_capabilities(app: &tauri::AppHandle) {
    static GRANTED: Mutex<Vec<u16>> = Mutex::new(Vec::new());
    let port = host_port::port();
    let Ok(mut granted) = GRANTED.lock() else {
        return;
    };
    if granted.contains(&port) {
        return;
    }
    for capability in host_port::capabilities(port) {
        if let Err(error) = app.add_capability(capability) {
            eprintln!("Molis Work page capability not installed: {error}");
            return;
        }
    }
    granted.push(port);
}

/// The Host is not running and the desktop could not bring it back: the tray says 「已停止」 and its
/// 「打开」 starts the Host again (PWA-137).
fn show_host_stopped(app: &tauri::AppHandle) {
    let runtime = app.state::<runtime::RuntimeState>();
    runtime.host_stopped.store(true, Ordering::Release);
    set_tray_status_kind(app, TrayStatusKind::Stopped);
}

/// The tray's 「打开」 while the Host is stopped: the Host is started again on a thread of its own, then the windows load it.
fn reopen_host(app: tauri::AppHandle, request: u64) {
    let _ = thread::Builder::new()
        .name("molis-work-web-reopen".into())
        .spawn(move || {
            let resource_dir = app.path().resource_dir().ok();
            let service_state = app.state::<WebServiceState>();
            match start_molis_work_web(resource_dir.as_deref(), service_state.inner()) {
                Ok(()) => {
                    refresh_tray_menu(&app);
                    let shown = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        host_running_again(&shown);
                        shown
                            .state::<runtime::RuntimeState>()
                            .finish_window_visibility(request, || show_main_window(&shown));
                    });
                }
                Err(error) => {
                    let home = web_service::molis_work_home();
                    host_log::record_startup_failure(&home, &error);
                    eprintln!("{error}");
                    let shown = app.clone();
                    let _ = app.run_on_main_thread(move || {
                        let runtime = shown.state::<runtime::RuntimeState>();
                        finish_failed_reopen(runtime.inner(), request, || {
                            show_failed_reopen(&shown, home);
                        });
                    });
                }
            }
        });
}

fn finish_failed_reopen(runtime: &runtime::RuntimeState, request: u64, show: impl FnOnce()) {
    if runtime.host_stopped.load(Ordering::Acquire)
        && !runtime.quit_confirmed.load(Ordering::Acquire)
    {
        runtime.finish_window_visibility(request, show);
    }
}

#[cfg(target_os = "macos")]
fn reopen_failure_card(
    locale: &NativeLanguage,
    visible: bool,
    url: Option<&Url>,
    open_logs: impl FnOnce() + 'static,
) -> Option<native_card_macos::Card> {
    // The startup page already has a place for this failure. Never replace the workbench with it.
    if visible
        && url.is_some_and(|url| {
            matches!(
                (url.scheme(), url.host_str()),
                ("tauri", Some("localhost")) | ("http", Some("tauri.localhost"))
            )
        })
    {
        return None;
    }
    Some(native_card_macos::Card {
        title: locale.stopped_status().1.to_owned(),
        body: String::new(),
        buttons: vec![native_card_macos::Button {
            title: locale.open_logs_label().to_owned(),
            press: Box::new(open_logs),
        }],
        passing: true,
    })
}

fn show_failed_reopen(app: &tauri::AppHandle, home: PathBuf) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let locale = current_tray_locale(app.state::<TrayState>().inner()).unwrap_or_default();
    #[cfg(target_os = "macos")]
    if let Some(card) = reopen_failure_card(
        &locale,
        window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(false),
        window.url().ok().as_ref(),
        {
            let app = app.clone();
            move || open_log_folder(&app)
        },
    ) {
        native_card_macos::show(card);
        return;
    }
    let message = locale.stopped_status().1;
    app.state::<WebServiceState>()
        .record_startup_failure(Some(message.into()));
    let _ = window.eval(bootstrap_view_for_home(Some(message), &home));
}

fn host_running_again(app: &tauri::AppHandle) {
    app.state::<WebServiceState>().record_startup_failure(None);
    let runtime = app.state::<runtime::RuntimeState>();
    runtime.host_stopped.store(false, Ordering::Release);
    set_tray_status_kind(app, TrayStatusKind::Running);
    let origin = host_port::origin();
    let loaded_pid = match runtime.loaded_host_pid.load(Ordering::Acquire) {
        0 => None,
        pid => Some(pid),
    };
    let recovered_pid = web_identity::last_verified_process_id();
    let soft = app
        .get_webview_window("main")
        .and_then(|main| main.url().ok())
        .is_some_and(|url| {
            should_soft_reconnect_main(Some(&url), &origin, loaded_pid, recovered_pid)
        });
    if soft {
        grant_host_capabilities(app);
        let _ = app.emit(
            "molis:host-reconnected",
            serde_json::json!({ "origin": origin }),
        );
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.eval(format!(
                "if(location.origin==='{}') globalThis.molisWorkHostReconnected?.()",
                origin
            ));
        }
        return;
    }
    reload_molis_work_webviews(app);
}

/// Whether quitting asks first (D-40 B): only while something would be cut off (active work, or a
/// service that does not answer but is still running). An idle service quits at once, `⌘Q`
/// included; a service that does not say how much work it has is asked about.
fn quit_asks_first(health: Result<&web_identity::Health, ()>, owned_child_alive: bool) -> bool {
    match health {
        Ok(health) => health.active_work.unwrap_or(u32::MAX) != 0,
        Err(()) => owned_child_alive,
    }
}

#[cfg(target_os = "macos")]
fn show_native_quit_alert(locale: &NativeLanguage) -> bool {
    use objc2_app_kit::{NSAlert, NSAlertSecondButtonReturn, NSAlertStyle, NSApplication};
    use objc2_foundation::{MainThreadMarker, NSString};

    let Some(mtm) = MainThreadMarker::new() else {
        return true;
    };
    let (title, body, cancel_label, quit_label) = locale.quit_confirmation();
    let alert = NSAlert::new(mtm);
    alert.setAlertStyle(NSAlertStyle::Warning);
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(body));
    // First button is the safe default (Return key = Cancel); second button confirms Quit.
    let _cancel = alert.addButtonWithTitle(&NSString::from_str(cancel_label));
    let quit_button = alert.addButtonWithTitle(&NSString::from_str(quit_label));
    quit_button.setHasDestructiveAction(true);
    #[allow(deprecated)]
    NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
    alert.runModal() == NSAlertSecondButtonReturn
}

#[cfg(not(target_os = "macos"))]
fn show_native_quit_alert(_locale: &NativeLanguage) -> bool {
    true
}

#[cfg(any(target_os = "macos", test))]
fn unresponsive_quit_copy(
    locale: &NativeLanguage,
    owns_host: bool,
) -> (&'static str, &'static str, &'static str, &'static str) {
    let lang = native_language::BuiltinLocale::from_tag(&locale.language.tag);
    let body = if owns_host {
        words::APP_QUIT_UNRESPONSIVE_ACTIVE_BODY
    } else {
        words::APP_QUIT_UNRESPONSIVE_BODY
    };
    (
        native_language::text_for(lang, words::APP_QUIT_UNRESPONSIVE_TITLE),
        native_language::text_for(lang, body),
        native_language::text_for(lang, words::APP_QUIT_UNRESPONSIVE_WAIT),
        native_language::text_for(lang, words::APP_QUIT_UNRESPONSIVE_QUIT),
    )
}

#[cfg(target_os = "macos")]
fn show_unresponsive_quit_alert(locale: &NativeLanguage, owns_host: bool) -> bool {
    use objc2_app_kit::{NSAlert, NSAlertSecondButtonReturn, NSAlertStyle, NSApplication};
    use objc2_foundation::{MainThreadMarker, NSString};

    let Some(mtm) = MainThreadMarker::new() else {
        return true;
    };
    let (title, body, wait_label, quit_label) = unresponsive_quit_copy(locale, owns_host);
    let alert = NSAlert::new(mtm);
    alert.setAlertStyle(NSAlertStyle::Warning);
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(body));
    // First button is the safe default (Return key = Keep waiting); second button confirms Quit anyway.
    let _wait = alert.addButtonWithTitle(&NSString::from_str(wait_label));
    let quit_button = alert.addButtonWithTitle(&NSString::from_str(quit_label));
    quit_button.setHasDestructiveAction(true);
    #[allow(deprecated)]
    NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
    alert.runModal() == NSAlertSecondButtonReturn
}

#[cfg(not(target_os = "macos"))]
fn show_unresponsive_quit_alert(_locale: &NativeLanguage, _owns_host: bool) -> bool {
    true
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum SaveOutcome {
    Cancelled,
    Saved,
    Confirmed,
    Unresponsive,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum QuitPollStep {
    Done(SaveOutcome),
    Waiting,
    Asking,
}

fn classify_quit_poll(response: Option<&str>) -> QuitPollStep {
    match response {
        Some(r#""ready""#) => QuitPollStep::Done(SaveOutcome::Saved),
        Some(r#""confirmed""#) => QuitPollStep::Done(SaveOutcome::Confirmed),
        Some(r#""stay""#) => QuitPollStep::Done(SaveOutcome::Cancelled),
        Some(r#""waiting""#) => QuitPollStep::Waiting,
        Some(r#""ask""#) => QuitPollStep::Asking,
        Some(_) | None => QuitPollStep::Done(SaveOutcome::Unresponsive),
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum QuitPrompt {
    None,
    ActiveWork,
    Unresponsive { owns_host: bool },
}

fn quit_prompt_for(
    outcome: SaveOutcome,
    owns_host: bool,
    active_work_asks: impl FnOnce() -> bool,
) -> Option<QuitPrompt> {
    match outcome {
        SaveOutcome::Cancelled => None,
        SaveOutcome::Confirmed => Some(QuitPrompt::None),
        SaveOutcome::Saved => {
            if owns_host && active_work_asks() {
                Some(QuitPrompt::ActiveWork)
            } else {
                Some(QuitPrompt::None)
            }
        }
        SaveOutcome::Unresponsive => Some(QuitPrompt::Unresponsive { owns_host }),
    }
}

/// Only the main Workbench can have pending saves. Ask it once, then sample its
/// answer off the UI thread. No page can initiate a quit through this check.
fn saves_before_quit(app: &tauri::AppHandle, owns_host: bool) -> SaveOutcome {
    let Some(main) = app.get_webview_window("main") else {
        return SaveOutcome::Saved;
    };
    let Ok(url) = main.url() else {
        return SaveOutcome::Unresponsive;
    };
    if !ipc_caller_allowed(main.label(), Some(&url)) {
        return SaveOutcome::Saved; // The shell's own startup or disconnected screen.
    }
    let origin = host_port::origin();
    let mut action = "start";
    let mut asking = false;
    loop {
        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        let script = format!(
            "location.origin==='{}' && (globalThis.molisWorkQuit?.('{}', {owns_host}) ?? '{}')",
            origin,
            action,
            if action == "start" { "ready" } else { "stay" }
        );
        if main
            .eval_with_callback(script, move |value| {
                let _ = tx.try_send(value);
            })
            .is_err()
        {
            return SaveOutcome::Unresponsive;
        }
        // A stalled or destroyed webview is not consent to discard work; prompt natively so
        // the person can choose to keep waiting or quit anyway without deadlocking quit.
        let value = rx.recv_timeout(Duration::from_secs(10)).ok();
        match classify_quit_poll(value.as_deref()) {
            QuitPollStep::Done(outcome) => return outcome,
            QuitPollStep::Waiting => asking = false,
            QuitPollStep::Asking => {
                if !asking {
                    show_main_window(app);
                    asking = true;
                }
            }
        }
        thread::sleep(Duration::from_millis(if action == "start" {
            40
        } else {
            200
        }));
        action = "status";
    }
}

fn cancel_quit(app: &tauri::AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.eval(format!(
            "if(location.origin==='{}') globalThis.molisWorkQuit?.('resume')",
            host_port::origin()
        ));
    }
    app.state::<runtime::RuntimeState>()
        .quit_in_progress
        .store(false, Ordering::Release);
}

/// Wait for the current save even when the web service is externally owned.
/// Only an owned service can lose running work, so only that case needs the active-work probe.
pub(crate) fn request_quit(app: &tauri::AppHandle) {
    let runtime = app.state::<runtime::RuntimeState>();
    if runtime.quit_confirmed.load(Ordering::Acquire) {
        app.exit(0);
        return;
    }
    if runtime.quit_in_progress.swap(true, Ordering::AcqRel) {
        return;
    }
    let owns_host = desktop_owns_web_service(app.state::<WebServiceState>().inner());
    let handle = app.clone();
    let spawned = thread::Builder::new()
        .name("molis-work-quit-check".into())
        .spawn(move || {
            let outcome = saves_before_quit(&handle, owns_host);
            // An explicit quit after a slow save already included the consequences for running work.
            let Some(prompt) = quit_prompt_for(outcome, owns_host, || {
                let probed = web_identity::answer_with_timeout(Duration::from_millis(400));
                let child_alive =
                    owned_web_service_alive(handle.state::<WebServiceState>().inner());
                quit_asks_first(probed.as_ref().map_err(|_| ()), child_alive)
            }) else {
                show_main_window(&handle);
                cancel_quit(&handle);
                return;
            };
            let main_handle = handle.clone();
            let dispatched = handle.run_on_main_thread(move || {
                let runtime = main_handle.state::<runtime::RuntimeState>();
                let confirmed = match prompt {
                    QuitPrompt::None => true,
                    QuitPrompt::ActiveWork => {
                        let tray_state = main_handle.state::<TrayState>();
                        let locale = current_tray_locale(tray_state.inner()).unwrap_or_default();
                        show_native_quit_alert(&locale)
                    }
                    QuitPrompt::Unresponsive { owns_host } => {
                        show_main_window(&main_handle);
                        let tray_state = main_handle.state::<TrayState>();
                        let locale = current_tray_locale(tray_state.inner()).unwrap_or_default();
                        show_unresponsive_quit_alert(&locale, owns_host)
                    }
                };
                if confirmed {
                    runtime.quit_confirmed.store(true, Ordering::Release);
                    runtime.quit_in_progress.store(false, Ordering::Release);
                    main_handle.exit(0);
                } else {
                    cancel_quit(&main_handle);
                }
            });
            if dispatched.is_err() {
                cancel_quit(&handle);
            }
        });
    if spawned.is_err() {
        // No confirmation was obtained. Keep the work alive and allow another quit attempt.
        runtime.quit_in_progress.store(false, Ordering::Release);
    }
}

fn should_keep_window_on_close(label: &str) -> bool {
    label == "main"
}

const WINDOW_FOCUS_EVENT: &str = "molis:window-focus";

/// Decision 63 ①: forward only the main window's real OS focus state through Tauri's
/// capability-gated event channel (no inline script evaluation).
fn window_focus_event_for(label: &str, event: &WindowEvent) -> Option<serde_json::Value> {
    if label != "main" {
        return None;
    }
    match event {
        WindowEvent::Focused(focused) => Some(serde_json::json!({ "focused": focused })),
        _ => None,
    }
}

fn refresh_tray_menu(app: &tauri::AppHandle) {
    let state = app.state::<TrayState>();
    let locale = current_tray_locale(state.inner()).unwrap_or_default();
    let _ = update_tray_menu(app, state.inner(), &locale);
}

fn show_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn open_log_folder(app: &tauri::AppHandle) {
    if app
        .state::<TrayState>()
        .opening_logs
        .swap(true, Ordering::AcqRel)
    {
        return;
    }
    refresh_tray_menu(app);
    try_open_logs(app.clone());
}

fn try_open_logs(app: tauri::AppHandle) {
    tauri::async_runtime::spawn_blocking(move || {
        let result = host_log::reveal(&web_service::molis_work_home(), external_links::open_folder);
        let handle = app.clone();
        if app
            .run_on_main_thread(move || {
                if let Err(reason) = result {
                    if retry_log_folder(&handle, reason) {
                        try_open_logs(handle);
                        return;
                    }
                }
                handle
                    .state::<TrayState>()
                    .opening_logs
                    .store(false, Ordering::Release);
                refresh_tray_menu(&handle);
            })
            .is_err()
        {
            app.state::<TrayState>()
                .opening_logs
                .store(false, Ordering::Release);
            eprintln!("could not finish the log folder request on the main thread");
        }
    });
}

fn log_failure_text(reason: &host_log::RevealError) -> (&'static str, &'static str) {
    use host_log::RevealError::*;
    let title = match reason {
        Directory | Opener => words::FILES_OPEN_LOGS_FAILED,
        Unconfirmed => words::FILES_OPEN_LOGS_UNCONFIRMED,
    };
    let detail = match reason {
        Directory => words::FILES_LOGS_DIRECTORY_ERROR,
        Opener => words::FILES_LOGS_OPENER_ERROR,
        Unconfirmed => words::FILES_LOGS_CHECK_FIRST,
    };
    (text(title), text(detail))
}

#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct LogFailureButtons {
    /// First button added to `NSAlert` (AppKit default / Return key).
    default_button: native_language::Word,
    /// Second button added to `NSAlert`.
    secondary_button: native_language::Word,
    /// Whether the first (default) button retries; false when Cancel is default and Retry is second.
    retry_is_default: bool,
}

#[cfg(any(target_os = "macos", test))]
fn log_failure_buttons(reason: &host_log::RevealError) -> LogFailureButtons {
    match reason {
        host_log::RevealError::Directory | host_log::RevealError::Opener => LogFailureButtons {
            default_button: words::FILES_LOGS_RETRY,
            secondary_button: words::FILES_LOGS_CANCEL,
            retry_is_default: true,
        },
        // When the opener timed out, Finder may already have opened the folder. Keep Cancel as the
        // safe default (Return key) so pressing Return never triggers a duplicate reveal.
        host_log::RevealError::Unconfirmed => LogFailureButtons {
            default_button: words::FILES_LOGS_CANCEL,
            secondary_button: words::FILES_LOGS_RETRY,
            retry_is_default: false,
        },
    }
}

#[cfg(target_os = "macos")]
fn retry_log_folder(_app: &tauri::AppHandle, reason: host_log::RevealError) -> bool {
    use objc2_app_kit::{
        NSAlert, NSAlertFirstButtonReturn, NSAlertSecondButtonReturn, NSAlertStyle, NSApplication,
    };
    use objc2_foundation::{MainThreadMarker, NSString};

    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let (title, detail) = log_failure_text(&reason);
    let buttons = log_failure_buttons(&reason);
    let alert = NSAlert::new(mtm);
    alert.setAlertStyle(NSAlertStyle::Warning);
    alert.setMessageText(&NSString::from_str(title));
    alert.setInformativeText(&NSString::from_str(detail));
    let _first = alert.addButtonWithTitle(&NSString::from_str(text(buttons.default_button)));
    let second = alert.addButtonWithTitle(&NSString::from_str(text(buttons.secondary_button)));
    if buttons.retry_is_default {
        second.setKeyEquivalent(&NSString::from_str("\u{1b}"));
    }
    #[allow(deprecated)]
    NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
    let retry_return = if buttons.retry_is_default {
        NSAlertFirstButtonReturn
    } else {
        NSAlertSecondButtonReturn
    };
    alert.runModal() == retry_return
}

#[cfg(not(target_os = "macos"))]
fn retry_log_folder(app: &tauri::AppHandle, reason: host_log::RevealError) -> bool {
    show_main_window(app);
    if let Some(main) = app.get_webview_window("main") {
        let (title, detail) = log_failure_text(&reason);
        let message = serde_json::json!(format!("{title}\n{detail}"));
        let _ = main.eval(format!("window.alert({message})"));
    }
    false
}

fn show_appearance_recovery(app: &tauri::AppHandle) {
    app.state::<runtime::RuntimeState>()
        .request_window_visibility();
    show_main_window(app);
    if let Some(main) = app.get_webview_window("main") {
        if main.url().is_ok_and(|url| is_molis_work_web_url(&url)) {
            let _ = main.eval(format!(
                "if(location.origin==='{}') globalThis.molisWorkRestoreAppearance?.()",
                host_port::origin()
            ));
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum OpenAction {
    /// The Host stopped and could not be brought back: start it again, then show the window.
    StartHost,
    /// The window is hidden or in the Dock: bring it back.
    Show,
    /// The window is already in front.
    Nothing,
}

/// What the Dock icon, the tray's 「打开」 or a second start does (BLIND-06): a stopped Host is
/// started again, and a hidden or minimized window comes back.
fn open_action(host_stopped: bool, main_visible: bool, main_minimized: bool) -> OpenAction {
    if host_stopped {
        OpenAction::StartHost
    } else if !main_visible || main_minimized {
        OpenAction::Show
    } else {
        OpenAction::Nothing
    }
}

fn open_molis_work(app: &tauri::AppHandle) {
    let runtime = app.state::<runtime::RuntimeState>();
    let request = runtime.request_window_visibility();
    let host_stopped = runtime.host_stopped.load(Ordering::Acquire);
    let main = app.get_webview_window("main");
    let visible = main
        .as_ref()
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false);
    let minimized = main
        .as_ref()
        .and_then(|window| window.is_minimized().ok())
        .unwrap_or(false);
    match open_action(host_stopped, visible, minimized) {
        OpenAction::StartHost => reopen_host(app.clone(), request),
        OpenAction::Show => show_main_window(app),
        OpenAction::Nothing => {
            if let Some(window) = main {
                let _ = window.set_focus();
            }
        }
    }
}

/// Closing the window while it fills its own full-screen Space first leaves full screen; hiding it
/// there would leave an empty black Space behind (BLIND-06). A thread watches for the system to
/// finish the transition, then hides the window.
fn hide_main_window(window: &tauri::Window) {
    let request = window
        .state::<runtime::RuntimeState>()
        .request_window_visibility();
    if !window.is_fullscreen().unwrap_or(false) {
        let _ = window.hide();
        return;
    }
    let _ = window.set_fullscreen(false);
    let window = window.clone();
    let _ = thread::Builder::new()
        .name("molis-work-leave-fullscreen".into())
        .spawn(move || {
            for _ in 0..60 {
                thread::sleep(Duration::from_millis(50));
                if !window.is_fullscreen().unwrap_or(false) {
                    break;
                }
            }
            let hidden = window.clone();
            let _ = window.run_on_main_thread(move || {
                hidden
                    .state::<runtime::RuntimeState>()
                    .finish_window_visibility(request, || {
                        let _ = hidden.hide();
                    });
            });
        });
}

/// Page zoom steps for ⌘+ / ⌘- (BLIND-03); ⌘0 goes back to 100%.
const ZOOM_STEPS: [f64; 13] = [
    0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0,
];

fn next_zoom(current: f64, larger: bool) -> f64 {
    let next = if larger {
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

fn apply_zoom(app: &tauri::AppHandle, zoom: f64) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.set_zoom(zoom);
        #[cfg(target_os = "macos")]
        drop_wheel_macos::note_page_zoom(zoom);
        traffic_lights::pin_main_traffic_lights(&main, Some(zoom));
    }
}

fn change_zoom(app: &tauri::AppHandle, menu_id: &str) {
    let home = web_service::molis_work_home();
    let current = desktop_config::zoom(&home);
    let zoom = match menu_id {
        "zoom_in" => next_zoom(current, true),
        "zoom_out" => next_zoom(current, false),
        _ => 1.0,
    };
    apply_zoom(app, zoom);
    if let Err(error) = desktop_config::write_key(&home, "zoom", zoom.into()) {
        eprintln!("{error}");
    }
}

/// The app menu in the interface language: the commands of Tauri's default menu, every title read from the
/// dictionary, with the zoom commands in View. Built at start and again when the page changes the language.
fn app_menu(handle: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let info = handle.package_info();
    let about = AboutMetadata {
        name: Some(info.name.clone()),
        version: Some(info.version.to_string()),
        ..Default::default()
    };
    let zoom_in = MenuItem::with_id(
        handle,
        "zoom_in",
        text(words::APP_ZOOM_IN),
        true,
        Some("CmdOrCtrl+="),
    )?;
    let zoom_out = MenuItem::with_id(
        handle,
        "zoom_out",
        text(words::APP_ZOOM_OUT),
        true,
        Some("CmdOrCtrl+-"),
    )?;
    let actual = MenuItem::with_id(
        handle,
        "zoom_reset",
        text(words::APP_ACTUAL_SIZE),
        true,
        Some("CmdOrCtrl+0"),
    )?;
    let separator = || PredefinedMenuItem::separator(handle);
    Menu::with_items(
        handle,
        &[
            #[cfg(target_os = "macos")]
            &Submenu::with_items(
                handle,
                info.name.clone(),
                true,
                &[
                    &PredefinedMenuItem::about(
                        handle,
                        Some(text(words::APP_MENU_ABOUT)),
                        Some(about),
                    )?,
                    &separator()?,
                    &PredefinedMenuItem::services(handle, Some(text(words::APP_MENU_SERVICES)))?,
                    &separator()?,
                    &PredefinedMenuItem::hide(handle, Some(text(words::APP_MENU_HIDE)))?,
                    &PredefinedMenuItem::hide_others(
                        handle,
                        Some(text(words::APP_MENU_HIDE_OTHERS)),
                    )?,
                    &separator()?,
                    &MenuItem::with_id(
                        handle,
                        "app_quit",
                        text(words::APP_MENU_QUIT),
                        true,
                        Some("CmdOrCtrl+Q"),
                    )?,
                ],
            )?,
            &Submenu::with_items(
                handle,
                text(words::APP_MENU_FILE),
                true,
                &[&PredefinedMenuItem::close_window(
                    handle,
                    Some(text(words::APP_MENU_CLOSE_WINDOW)),
                )?],
            )?,
            &Submenu::with_items(
                handle,
                text(words::APP_MENU_EDIT),
                true,
                &[
                    &PredefinedMenuItem::undo(handle, Some(text(words::APP_MENU_UNDO)))?,
                    &PredefinedMenuItem::redo(handle, Some(text(words::APP_MENU_REDO)))?,
                    &separator()?,
                    &PredefinedMenuItem::cut(handle, Some(text(words::APP_MENU_CUT)))?,
                    &PredefinedMenuItem::copy(handle, Some(text(words::APP_MENU_COPY)))?,
                    &PredefinedMenuItem::paste(handle, Some(text(words::APP_MENU_PASTE)))?,
                    &PredefinedMenuItem::select_all(
                        handle,
                        Some(text(words::APP_MENU_SELECT_ALL)),
                    )?,
                ],
            )?,
            &Submenu::with_items(
                handle,
                text(words::APP_VIEW),
                true,
                &[
                    &actual,
                    &zoom_in,
                    &zoom_out,
                    &separator()?,
                    &PredefinedMenuItem::fullscreen(
                        handle,
                        Some(text(words::APP_MENU_FULL_SCREEN)),
                    )?,
                ],
            )?,
            &Submenu::with_id_and_items(
                handle,
                WINDOW_SUBMENU_ID,
                text(words::APP_MENU_WINDOW),
                true,
                &[
                    &PredefinedMenuItem::minimize(handle, Some(text(words::APP_MENU_MINIMIZE)))?,
                    &PredefinedMenuItem::maximize(handle, Some(text(words::APP_MENU_ZOOM)))?,
                    &separator()?,
                    &PredefinedMenuItem::close_window(
                        handle,
                        Some(text(words::APP_MENU_CLOSE_WINDOW)),
                    )?,
                ],
            )?,
            &Submenu::with_id_and_items(
                handle,
                HELP_SUBMENU_ID,
                text(words::APP_MENU_HELP),
                true,
                &[],
            )?,
        ],
    )
}

fn install_app_menu(app: &tauri::App) -> tauri::Result<()> {
    app.set_menu(app_menu(app.handle())?)?;
    app.on_menu_event(|app, event| {
        let id = event.id().as_ref();
        if id == "app_quit" {
            request_quit(app);
        } else if matches!(id, "zoom_in" | "zoom_out" | "zoom_reset") {
            change_zoom(app, id);
        }
    });
    Ok(())
}

/// The screens attached now, in logical points.
fn screens(app: &tauri::App) -> Vec<(f64, f64, f64, f64)> {
    app.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|monitor| {
            let scale = monitor.scale_factor();
            let position = monitor.position().to_logical::<f64>(scale);
            let size = monitor.size().to_logical::<f64>(scale);
            (position.x, position.y, size.width, size.height)
        })
        .collect()
}

/// Remembers where the main window is and how large (BLIND-03). A maximized window keeps the frame
/// it had before, so it comes back to that frame when restored.
fn save_window_placement(window: &tauri::Window) {
    let home = web_service::molis_work_home();
    let maximized = window.is_maximized().unwrap_or(false);
    let placement = if maximized {
        desktop_config::window_placement(&home).map(|previous| desktop_config::WindowPlacement {
            maximized: true,
            ..previous
        })
    } else {
        let scale = window.scale_factor().unwrap_or(1.0);
        match (window.outer_position(), window.inner_size()) {
            (Ok(position), Ok(size)) => {
                let position = position.to_logical::<f64>(scale);
                let size = size.to_logical::<f64>(scale);
                Some(desktop_config::WindowPlacement {
                    x: position.x,
                    y: position.y,
                    width: size.width,
                    height: size.height,
                    maximized: false,
                })
            }
            _ => None,
        }
    };
    let Some(placement) = placement else {
        return;
    };
    if desktop_config::window_placement(&home) == Some(placement) {
        return;
    }
    if let Ok(value) = serde_json::to_value(placement) {
        if let Err(error) = desktop_config::write_key(&home, "window", value) {
            eprintln!("{error}");
        }
    }
}

/// Whether a Host that does not answer is started again now. `child` is the one this App started, and whether it still runs:
/// an exited one is replaced at once. Without one the Host belongs to the login service or a terminal, which restarts it itself.
fn should_attempt_web_recovery(
    child: Option<bool>,
    consecutive_failures: u8,
    silent_for: Duration,
) -> bool {
    match child {
        Some(false) => true,
        Some(true) => silent_for >= SILENT_CHILD_WAIT,
        None => consecutive_failures >= MANAGED_WEB_FAILURES_BEFORE_FALLBACK,
    }
}

/// Exponential backoff after failed recovery attempts (`2s -> 4s -> 8s -> 16s -> 32s -> 60s` cap),
/// resetting immediately to the normal `2s` health poll once the Host is healthy or recovered (`native-06`).
fn web_health_poll_interval(failed_recoveries: u32) -> Duration {
    if failed_recoveries == 0 {
        return Duration::from_secs(HEALTH_POLL_BASE_SECS);
    }
    let shift = failed_recoveries.min(5);
    let secs = HEALTH_POLL_BASE_SECS
        .saturating_mul(1_u64 << shift)
        .min(HEALTH_RECOVERY_BACKOFF_MAX_SECS);
    Duration::from_secs(secs)
}

fn sleep_unless_shutting_down(state: &WebServiceState, total: Duration) -> bool {
    let deadline = Instant::now() + total;
    loop {
        if state.shutting_down.load(Ordering::Acquire) {
            return true;
        }
        let now = Instant::now();
        if now >= deadline {
            return false;
        }
        let remaining = deadline.saturating_duration_since(now);
        thread::sleep(remaining.min(Duration::from_millis(250)));
    }
}

fn is_molis_work_web_url(url: &Url) -> bool {
    host_port::is_host_url(url)
}

/// Soft reconnect keeps the current workbench document (and any unsaved drafts) intact ONLY when
/// the recovered Host proves the same `process_id` on the same proved origin (transient jitter on
/// a live Host). When the Host process actually restarted (new PID or unknown), `WebSessions` is
/// empty in-memory so the shell falls back to a full navigation reload to mint a fresh page session.
fn should_soft_reconnect_main(
    current: Option<&Url>,
    proved_origin: &str,
    loaded_host_pid: Option<u32>,
    recovered_host_pid: Option<u32>,
) -> bool {
    loaded_host_pid.is_some()
        && loaded_host_pid == recovered_host_pid
        && current.is_some_and(|url| {
            is_molis_work_web_url(url)
                && url.origin().ascii_serialization() == proved_origin
                && url.username().is_empty()
                && url.password().is_none()
        })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum IpcAuthTier {
    LowRiskUi,
    HighRisk,
}

/// Tiered `S-14` IPC guard: only explicitly allowlisted read/layout UI chrome commands may reuse
/// the 2.5 s active-port health lease; all file, directory, account, external-link,
/// device-preference write, and unknown commands fail closed to a fresh HMAC `/health?challenge=`
/// verification.
fn ipc_auth_tier(command: &str) -> IpcAuthTier {
    match command {
        "native_set_locale"
        | "shelf_surface_changed"
        | "shelf_setup_status"
        | "shelf_hotkey_status"
        | "runtime_settings_get" => IpcAuthTier::LowRiskUi,
        _ => IpcAuthTier::HighRisk,
    }
}

fn ipc_caller_allowed(label: &str, url: Option<&Url>) -> bool {
    label == "main"
        && url.is_some_and(|url| {
            is_molis_work_web_url(url) && url.username().is_empty() && url.password().is_none()
        })
}

/// The app's own window says so once, before any page script runs (D6-01): pages take the native layout
/// and the desktop bridges from this mark (`apps/desktop/src/shell.ts`), so no address carries a desktop flag.
const NATIVE_WINDOW_MARK: &str = r#"globalThis.molisWorkNativeDesktop=true;if(document.documentElement)document.documentElement.dataset.nativeDesktop="true";"#;

fn molis_work_reload_url(current: Option<Url>, fallback: &str) -> Option<Url> {
    current
        .filter(is_molis_work_web_url)
        .or_else(|| Url::parse(fallback).ok())
}

fn reload_molis_work_webviews(app: &tauri::AppHandle) {
    grant_host_capabilities(app);
    if let Some(main) = app.get_webview_window("main") {
        let target = molis_work_reload_url(main.url().ok(), &format!("{}/", host_port::origin()));
        if let Some(url) = target {
            let _ = main.navigate(url);
        }
    }
}

fn start_web_health_monitor(app: tauri::AppHandle, resource_dir: Option<PathBuf>) {
    let _ = thread::Builder::new()
        .name("molis-work-web-health".into())
        .spawn(move || {
            let mut consecutive_failures = 0_u8;
            let mut failed_recoveries = 0_u32;
            let mut silent_since: Option<Instant> = None;
            let log = host_log::path(&web_service::molis_work_home());
            loop {
                let service_state = app.state::<WebServiceState>();
                if sleep_unless_shutting_down(
                    service_state.inner(),
                    web_health_poll_interval(failed_recoveries),
                ) {
                    break;
                }
                host_log::rotate_if_full(&log, host_log::MAX_BYTES);
                if web_healthy() {
                    consecutive_failures = 0;
                    failed_recoveries = 0;
                    silent_since = None;
                    continue;
                }
                consecutive_failures = consecutive_failures.saturating_add(1);
                let silent_for = silent_since.get_or_insert_with(Instant::now).elapsed();
                let child = desktop_owns_web_service(service_state.inner())
                    .then(|| owned_web_service_alive(service_state.inner()));
                // Once an attempt has failed, the backoff alone spaces the next ones.
                if failed_recoveries == 0
                    && !should_attempt_web_recovery(child, consecutive_failures, silent_for)
                {
                    continue;
                }
                set_tray_status_kind(&app, TrayStatusKind::Recovering);
                let recovered =
                    start_molis_work_web(resource_dir.as_deref(), service_state.inner()).is_ok();
                refresh_tray_menu(&app);
                let shown = app.clone();
                let _ = app.run_on_main_thread(move || {
                    if recovered {
                        host_running_again(&shown);
                    } else {
                        show_host_stopped(&shown);
                    }
                });
                if recovered {
                    consecutive_failures = 0;
                    failed_recoveries = 0;
                    silent_since = None;
                } else {
                    failed_recoveries = failed_recoveries.saturating_add(1);
                }
            }
        });
}

fn native_language_source(label: &str, url: Option<&Url>) -> bool {
    ipc_caller_allowed(label, url)
}

/// The main window publishes the interface language; the tray menu, status, tooltip, drop wheel
/// and native dialogs all follow it immediately.
#[tauri::command]
fn native_set_locale(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: State<TrayState>,
    document: u64,
    sequence: u64,
    projection: NativeLanguage,
) -> Result<(), String> {
    if !native_language_source(window.label(), window.url().ok().as_ref()) {
        return Err(text(words::APP_INVALID_INTERFACE_LANGUAGE_SOURCE).into());
    }
    let mut language = state.locale.lock().map_err(|error| {
        eprintln!("main::native_set_locale lock error: {error}");
        text(words::APP_MOLIS_WORK_MENU_BAR_ITEM).to_string()
    })?;
    let status_kind = state.current_status();
    let revision = language.revision;
    let result = language.accept(document, sequence, projection, |locale| {
        update_tray_menu(&app, state.inner(), locale)?;
        let (title, tooltip) = locale.status(status_kind);
        set_tray_status(&app, title, tooltip)
    });
    if result.is_ok() {
        native_language::set_current(language.displayed.clone());
        #[cfg(target_os = "macos")]
        drop_wheel_macos::refresh_labels();
        if language.revision != revision {
            if let Err(error) = app_menu(&app).and_then(|menu| app.set_menu(menu)) {
                eprintln!("app menu not rebuilt in the new language: {error}");
            }
        }
    }
    result
}

#[tauri::command]
fn shelf_surface_changed(
    panel: Option<drop_wheel::PanelBox>,
    language: Option<String>,
    theme: Option<String>,
    skin: Option<String>,
) {
    #[cfg(target_os = "macos")]
    drop_wheel_macos::set_shelf_surface(
        panel,
        language.as_deref(),
        theme.as_deref(),
        skin.as_deref(),
    );
}

#[derive(serde::Serialize)]
struct ShelfHotkeyStatus {
    toggle: bool,
    capture: bool,
    files: bool,
    toggle_label: String,
    capture_label: String,
    files_label: String,
}

#[derive(serde::Serialize)]
struct ShelfFoundFile {
    name: String,
    path: String,
    /// The folder it is in, from the person's home folder (`~/Documents/Reports`), so two files
    /// of one name can be told apart (BLIND-07).
    folder: String,
}

fn display_folder(file: &Path, home: &Path) -> String {
    let Some(parent) = file.parent() else {
        return String::new();
    };
    match parent.strip_prefix(home) {
        Ok(relative) if relative.as_os_str().is_empty() => "~".into(),
        Ok(relative) => format!("~/{}", relative.to_string_lossy()),
        Err(_) => parent.to_string_lossy().into_owned(),
    }
}

/// A file the person picked or found: a regular file outside this Home, admitted for one read.
fn found_file(
    candidate: &Path,
    molis_home: &Path,
    home: &Path,
) -> Option<(PathBuf, ShelfFoundFile)> {
    let meta = std::fs::symlink_metadata(candidate).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return None;
    }
    let real = candidate.canonicalize().ok()?;
    if sensitive_path::is_sensitive_path(&real, molis_home) {
        return None;
    }
    let name = real
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_default();
    let found = ShelfFoundFile {
        name,
        path: real.to_string_lossy().into_owned(),
        folder: display_folder(&real, home),
    };
    Some((real, found))
}

/// The system's own file chooser, for a file Spotlight does not find (BLIND-07). The file the
/// person picks is admitted for one read like a search result; a file inside this Home is not
/// (`C-03`).
#[tauri::command]
async fn platform_choose_file(app: tauri::AppHandle) -> Result<Option<ShelfFoundFile>, String> {
    #[cfg(target_os = "macos")]
    {
        let chosen = choose_file_on_main_thread(&app).await?;
        let Some(chosen) = chosen else {
            return Ok(None);
        };
        let home = PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into()));
        let molis_home = web_service::molis_work_home();
        let (real, found) = found_file(&chosen, &molis_home, &home)
            .ok_or_else(|| text(words::APP_FILE_CANT_ADDED_FROM_HERE).to_string())?;
        selected_file::admit_search_results(&[real]);
        Ok(Some(found))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        Err(text(words::OTHER_PLATFORM_CHOOSING_FILE).into())
    }
}

#[cfg(target_os = "macos")]
async fn choose_file_on_main_thread(app: &tauri::AppHandle) -> Result<Option<PathBuf>, String> {
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::MainThreadMarker;
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let chosen = MainThreadMarker::new().and_then(|marker| {
            let panel = NSOpenPanel::openPanel(marker);
            panel.setCanChooseFiles(true);
            panel.setCanChooseDirectories(false);
            panel.setAllowsMultipleSelection(false);
            panel.setResolvesAliases(false);
            panel.setCanCreateDirectories(false);
            if panel.runModal() != NSModalResponseOK {
                return None;
            }
            panel
                .URL()?
                .path()
                .map(|path| PathBuf::from(path.to_string()))
        });
        let _ = sender.send(chosen);
    })
    .map_err(|_| text(words::APP_COULDNT_OPEN_FILE_CHOOSER_RIGHT).to_string())?;
    tauri::async_runtime::spawn_blocking(move || receiver.recv().ok().flatten())
        .await
        .map_err(|error| {
            eprintln!("platform_choose_file join error: {error}");
            text(words::APP_CHOOSING_FILE_DIDNT_FINISH_PLEASE).to_string()
        })
}

/// Spotlight, the same way the Finder does it: type two characters and the
/// shelf can add a local file without leaving the panel.
#[tauri::command]
async fn shelf_find_files(query: String) -> Result<Vec<ShelfFoundFile>, String> {
    tauri::async_runtime::spawn_blocking(move || shelf_find_files_blocking(query))
        .await
        .map_err(|error| {
            eprintln!("shelf_find_files join error: {error}");
            text(words::APP_FILE_SEARCH_COULDNT_FINISH_PLEASE).to_string()
        })
}

fn shelf_find_files_blocking(query: String) -> Vec<ShelfFoundFile> {
    let needle = query.trim();
    if needle.is_empty() {
        return Vec::new();
    }
    let home = std::env::var("HOME").unwrap_or_else(|_| "/".into());
    let output = std::process::Command::new("/usr/bin/mdfind")
        .args(["-onlyin", &home, "-name", needle])
        .output();
    let Ok(output) = output else {
        return Vec::new();
    };
    let molis_home = web_service::molis_work_home();
    let mut admitted = Vec::new();
    let mut found = Vec::new();
    for line in String::from_utf8_lossy(&output.stdout).lines() {
        if line.is_empty() {
            continue;
        }
        let Some((real, file)) = found_file(Path::new(line), &molis_home, Path::new(&home)) else {
            continue;
        };
        found.push(file);
        admitted.push(real);
        if found.len() >= 12 {
            break;
        }
    }
    selected_file::admit_search_results(&admitted);
    found
}

/// Leave feedback in the existing main WebView without opening it or changing focus.
#[cfg(target_os = "macos")]
fn shelf_notice(
    app: &tauri::AppHandle,
    message: &str,
    partial: bool,
    original_warning: Option<&str>,
    notice: Option<&ShelfNoticeCode>,
    delay_ms: u64,
) {
    if let Some(window) = app.get_webview_window("main") {
        if !window
            .url()
            .is_ok_and(|url| crate::host_port::is_host_url(&url))
        {
            return;
        }
        let origin =
            serde_json::to_string(&crate::host_port::origin()).unwrap_or_else(|_| "\"\"".into());
        let encoded = serde_json::to_string(message).unwrap_or_else(|_| "\"\"".into());
        let warning = serde_json::to_string(&original_warning).unwrap_or_else(|_| "null".into());
        let coded = serde_json::to_string(&notice).unwrap_or_else(|_| "null".into());
        let call = format!(
            "if(location.origin==={origin})globalThis.molisWorkShelfNotice?.({encoded},{partial},{warning},{coded});"
        );
        let script = if delay_ms == 0 {
            call
        } else {
            format!("setTimeout(()=>{{{call}}},{delay_ms});")
        };
        let _ = window.eval(script);
    }
}

/// Double-click opens the copy with whatever the system uses for it. The page names its own file by relative path; the shell
/// asks the Host which file that is (PG-113), so the window never hands the shell an absolute path.
#[tauri::command]
async fn files_open(endpoint: String, page_id: String, paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || files_open_blocking(&endpoint, &page_id, &paths))
        .await
        .map_err(|error| {
            eprintln!("files_open join error: {error}");
            text(words::APP_COULDNT_OPEN_FILE_PLEASE_TRY).to_string()
        })?
}

fn files_open_blocking(endpoint: &str, page_id: &str, paths: &[String]) -> Result<(), String> {
    let files =
        page_files::plugin_page_files(page_files::Operation::Open, endpoint, page_id, paths)?;
    let [path] = files.as_slice() else {
        return Err(text(words::APP_SELECT_ONE_FILE_OPEN).into());
    };
    let status = std::process::Command::new("/usr/bin/open")
        .arg(path)
        .status()
        .map_err(|error| {
            eprintln!("files_open spawn error: {error}");
            text(words::APP_COULDNT_OPEN_FILE_PLEASE_TRY).to_string()
        })?;
    if status.success() {
        Ok(())
    } else {
        Err(text(words::APP_SYSTEM_COULDNT_OPEN_FILE).into())
    }
}

/// What the shelf needs to tell the person about this Mac's permissions.
#[derive(serde::Serialize)]
struct ShelfSetupStatus {
    accessibility: bool,
    browsers: Vec<String>,
    clipboard_readable: bool,
}

#[tauri::command]
fn shelf_setup_status() -> ShelfSetupStatus {
    #[cfg(target_os = "macos")]
    let accessibility = shelf_hotkeys_macos::accessibility_trusted();
    #[cfg(not(target_os = "macos"))]
    let accessibility = false;
    let mut app_dirs = vec![std::path::PathBuf::from("/Applications")];
    if let Ok(home) = std::env::var("HOME") {
        app_dirs.push(std::path::PathBuf::from(home).join("Applications"));
    }
    let browsers = shelf_hotkeys::installed_browsers(&app_dirs);
    #[cfg(target_os = "macos")]
    let clipboard_readable = clipboard_watch_macos::clipboard_readable();
    #[cfg(not(target_os = "macos"))]
    let clipboard_readable = false;
    ShelfSetupStatus {
        accessibility,
        browsers,
        clipboard_readable,
    }
}

#[tauri::command]
async fn files_copy(endpoint: String, page_id: String, paths: Vec<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || files_copy_blocking(&endpoint, &page_id, &paths))
        .await
        .map_err(|error| {
            eprintln!("files_copy join error: {error}");
            text(words::APP_COULDNT_COPY_FILE_PLEASE_TRY).to_string()
        })?
}

fn files_copy_blocking(endpoint: &str, page_id: &str, paths: &[String]) -> Result<(), String> {
    let files =
        page_files::plugin_page_files(page_files::Operation::Copy, endpoint, page_id, paths)?;
    #[cfg(target_os = "macos")]
    {
        shelf_drag_macos::copy_files(&files)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = files;
        Err(text(words::OTHER_PLATFORM_COPYING_FILES).into())
    }
}

/// Drag a page's file out to Finder, the Desktop, an upload field or a composer.
#[tauri::command]
async fn files_drag_out(
    app: tauri::AppHandle,
    endpoint: String,
    page_id: String,
    paths: Vec<String>,
    item_ids: Option<Vec<String>>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        files_drag_out_blocking(&endpoint, &page_id, &paths, |files| {
            #[cfg(target_os = "macos")]
            {
                shelf_drag_macos::begin(&app, files, &item_ids.unwrap_or_default())
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (&app, files, item_ids);
                Err(text(words::OTHER_PLATFORM_DRAGGING_FILES_OUT).into())
            }
        })
    })
    .await
    .map_err(|error| {
        eprintln!("files_drag_out join error: {error}");
        text(words::APP_COULDNT_DRAG_FILE_OUT_PLEASE).to_string()
    })?
}

/// A drag starts only with the files the Host named and the shell checked (PG-113): a refused request
/// starts nothing.
fn files_drag_out_blocking(
    endpoint: &str,
    page_id: &str,
    paths: &[String],
    begin: impl FnOnce(&[String]) -> Result<(), String>,
) -> Result<(), String> {
    let files =
        page_files::plugin_page_files(page_files::Operation::Drag, endpoint, page_id, paths)?;
    begin(&files)
}

#[tauri::command]
fn shelf_hotkey_status() -> ShelfHotkeyStatus {
    let available = shelf_hotkeys::availability();
    ShelfHotkeyStatus {
        toggle: available.toggle,
        capture: available.capture,
        files: available.files,
        toggle_label: shelf_hotkeys::current_toggle().label(),
        capture_label: shelf_hotkeys::current_capture().label(),
        files_label: shelf_hotkeys::current_files().label(),
    }
}

#[tauri::command]
fn shelf_sync_device_preferences(
    settings: Option<shelf_hotkeys::DevicePreferences>,
) -> Result<(), String> {
    let (chords, wheel) = match settings {
        Some(settings) => (settings.hotkeys.chords()?, settings.drop_wheel_enabled),
        None => (shelf_hotkeys::default_chords(), true),
    };
    if chords
        != (
            shelf_hotkeys::current_toggle(),
            shelf_hotkeys::current_capture(),
            shelf_hotkeys::current_files(),
        )
    {
        apply_shelf_chords(chords.0, chords.1, chords.2)?;
    }
    shelf_http::set_drop_wheel_enabled(wheel);
    Ok(())
}

fn apply_shelf_chords(
    toggle: shelf_hotkeys::HotKeyChord,
    capture: shelf_hotkeys::HotKeyChord,
    files: shelf_hotkeys::HotKeyChord,
) -> Result<ShelfHotkeyStatus, String> {
    #[cfg(target_os = "macos")]
    shelf_hotkeys_macos::apply(toggle, capture, files)?;
    #[cfg(not(target_os = "macos"))]
    {
        if !toggle.has_modifier() || !capture.has_modifier() || !files.has_modifier() {
            return Err(text(words::APP_GLOBAL_SHORTCUTS_MUST_INCLUDE_OR).into());
        }
        shelf_hotkeys::adopt_chords(toggle, capture, files);
        shelf_hotkeys::set_availability(shelf_hotkeys::HotKeyAvailability {
            toggle: false,
            capture: false,
            files: false,
        });
    }
    Ok(shelf_hotkey_status())
}

fn install_molis_work_tray(app: &tauri::App) -> tauri::Result<()> {
    let state = app.state::<TrayState>();
    let locale = current_tray_locale(state.inner()).unwrap_or_default();
    let owns_host = desktop_owns_web_service(app.state::<WebServiceState>().inner());
    let (open_current, quit) = locale.tray_actions(owns_host);
    let open_molis_work_item =
        MenuItem::with_id(app, "open_molis_work", open_current, true, None::<&str>)?;
    let restore_appearance_item = MenuItem::with_id(
        app,
        "restore_builtin_appearance",
        locale.restore_appearance_label(),
        true,
        None::<&str>,
    )?;
    let open_logs_item = MenuItem::with_id(
        app,
        "open_logs",
        locale.open_logs_label(),
        true,
        None::<&str>,
    )?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit_molis_work", quit, true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open_molis_work_item,
            &restore_appearance_item,
            &open_logs_item,
            &separator,
            &quit_item,
        ],
    )?;
    let (title, tooltip) = locale.default_status();
    TrayIconBuilder::with_id("molis-work-status")
        .icon_templated(menu_bar_icon())
        .title(title)
        .tooltip(tooltip)
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open_molis_work" => open_molis_work(app),
            "restore_builtin_appearance" => show_appearance_recovery(app),
            "open_logs" => open_log_folder(app),
            "quit_molis_work" => request_quit(app),
            _ => {}
        })
        .build(app)?;
    if let Ok(mut menu_items) = state.menu_items.lock() {
        *menu_items = Some(TrayMenuItems {
            open_molis_work: open_molis_work_item,
            restore_appearance: restore_appearance_item,
            open_logs: open_logs_item,
            quit_molis_work: quit_item,
        });
    }
    Ok(())
}

/// Only the local bootstrap document can receive startup details. Values are data, including an unmodified failure reason.
fn bootstrap_view_for_home(failure: Option<&str>, home: &std::path::Path) -> String {
    let preferred = native_language::read_saved_home_locale(home);
    let mut values = native_language::bootstrap_view_values(failure, preferred.as_deref());
    if failure.is_some() {
        if let Some(map) = values.as_object_mut() {
            map.insert(
                "log_path".to_string(),
                serde_json::Value::String(host_log::path(home).display().to_string()),
            );
        }
    }
    format!(
        r#"((data) => {{
        const show = () => {{
            if (!(location.protocol === 'tauri:' && location.hostname === 'localhost') && location.origin !== 'http://tauri.localhost') return;
            const host = document.getElementById('molis-native-bootstrap');
            if (!host || (host.dataset.failed && data.failure === null)) return;
            const find = key => data.catalog.locales.find(row => row.tag.toLowerCase() === key)
                || data.catalog.locales.find(row => row.html_lang.toLowerCase() === key || row.intl.toLowerCase() === key);
            const choose = raw => {{
                const parts = raw.toLowerCase().split('-');
                for (; parts.length; parts.pop()) {{
                    const value = find(parts.join('-'));
                    if (value) return value;
                }}
            }};
            const saved = typeof data.preferred_locale === 'string' ? choose(data.preferred_locale) : null;
            const language = saved || (navigator.languages || []).map(choose).find(Boolean) || find(data.catalog.default.toLowerCase());
            document.documentElement.lang = language.html_lang;
            document.documentElement.dir = language.direction;
            try {{
                const sheet = document.styleSheets && document.styleSheets[0];
                if (sheet && !host.dataset.tokensApplied && Array.isArray(data.token_rules)) {{
                    for (const rule of data.token_rules) {{
                        sheet.insertRule(rule, sheet.cssRules.length);
                    }}
                    host.dataset.tokensApplied = '1';
                }}
            }} catch {{ /* Placeholder CSSOM token injection is best-effort. */ }}
            host.querySelector('h1').textContent = data.failure === null ? language.loading : language.failed;
            const detail = host.querySelector('p');
            detail.textContent = data.failure || '';
            detail.hidden = data.failure === null;
            let logLine = document.getElementById('molis-work-bootstrap-log');
            if (data.failure !== null && typeof data.log_path === 'string' && data.log_path) {{
                if (!logLine) {{
                    logLine = document.createElement('p');
                    logLine.id = 'molis-work-bootstrap-log';
                    (detail.parentElement || host).appendChild(logLine);
                }}
                const template = typeof language.log_file === 'string' ? language.log_file : '';
                logLine.textContent = template.includes('{{path}}') ? template.replace('{{path}}', () => data.log_path) : data.log_path;
                logLine.hidden = false;
            }} else if (logLine) {{
                logLine.hidden = true;
            }}
            if (data.failure !== null) host.dataset.failed = '1';
            host.hidden = false;
        }};
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show, {{ once: true }}); else show();
    }})({values});"#
    )
}

/// Persists startup failure state and logs the error so a fast-fail before placeholder `Finished`
/// is replayed instead of getting lost under the looping M animation.
fn apply_startup_result(
    state: &WebServiceState,
    home: &std::path::Path,
    result: &Result<(), String>,
) -> Option<String> {
    match result {
        Ok(()) => {
            state.record_startup_failure(None);
            None
        }
        Err(error) => {
            state.record_startup_failure(Some(error.clone()));
            host_log::record_startup_failure(home, error);
            Some(bootstrap_view_for_home(Some(error), home))
        }
    }
}

/// Script evaluated on placeholder `PageLoadEvent::Finished`: replays any persisted startup failure
/// with its log path so fast-fail never leaves the window stuck on the loading animation.
fn placeholder_finished_script(state: &WebServiceState, home: &std::path::Path) -> String {
    let failure = state.startup_failure();
    bootstrap_view_for_home(failure.as_deref(), home)
}

/// Takes the main window from its placeholder page to the started Host, or says why it did not start.
fn show_molis_work_web(app: &tauri::AppHandle, result: Result<(), String>) {
    let home = web_service::molis_work_home();
    let script = apply_startup_result(app.state::<WebServiceState>().inner(), &home, &result);
    if result.is_ok() {
        set_tray_status_kind(app, TrayStatusKind::Running);
    }
    let Some(window) = app.get_webview_window("main") else {
        if let Err(error) = result {
            eprintln!("{error}");
        }
        return;
    };
    match result {
        Ok(()) => {
            grant_host_capabilities(app);
            if let Ok(url) = Url::parse(&format!("{}/", host_port::origin())) {
                let _ = window.navigate(url);
            }
        }
        Err(error) => {
            eprintln!("{error}");
            if let Some(script) = script {
                let _ = window.eval(script);
            }
        }
    }
}

fn build_main_window(app: &tauri::App) -> tauri::Result<()> {
    if app.get_webview_window("main").is_some() {
        return Ok(());
    }
    let Some(config) = app
        .config()
        .app
        .windows
        .iter()
        .find(|window| window.label == "main")
    else {
        return Ok(());
    };
    // Tao reapplies a configured inset on every draw, overwriting the live
    // header measurement. Only the initial layout uses that inset.
    let mut runtime_config = config.clone();
    runtime_config.traffic_light_position = None;
    let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &runtime_config)?
        .initialization_script(NATIVE_WINDOW_MARK)
        .on_new_window(|url, _features| {
            external_links::handle_new_window_request(&url);
            tauri::webview::NewWindowResponse::Deny
        });
    let home = web_service::molis_work_home();
    // The window comes back where it was left, while that place is still on a screen (BLIND-03).
    if let Some(placement) = desktop_config::window_placement(&home)
        .filter(|placement| desktop_config::placement_visible(placement, &screens(app)))
    {
        builder = builder
            .position(placement.x, placement.y)
            .inner_size(
                placement.width.max(config.min_width.unwrap_or(0.0)),
                placement.height.max(config.min_height.unwrap_or(0.0)),
            )
            .maximized(placement.maximized);
    }
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    traffic_lights::install(&window);
    let zoom = desktop_config::zoom(&home);
    let _ = window.set_zoom(zoom);
    #[cfg(target_os = "macos")]
    drop_wheel_macos::note_page_zoom(zoom);
    Ok(())
}

fn main() {
    let home = web_service::molis_work_home();
    // One desktop per Home: a second start shows the first one's window and quits (BLIND-04).
    let instance = match single_instance::start(&home) {
        Ok(single_instance::Start::First(instance)) => Some(instance),
        Ok(single_instance::Start::AlreadyRunning) => return,
        Err(error) => {
            eprintln!("Molis Work desktop lock unavailable: {error}");
            None
        }
    };
    native_language::init_from_home(&home);
    // B-02: use Tauri's normal resource resolver before native setup. The Host and
    // WebKit start together. Only the main thread can grant capabilities and navigate.
    let context = tauri::generate_context!();
    let resource_dir =
        tauri::utils::platform::resource_dir(context.package_info(), &tauri::Env::default()).ok();
    let service = WebServiceState::default();
    let state = service.clone();
    let (window_ready, window) = std::sync::mpsc::channel::<tauri::AppHandle>();
    desktop_config::defer_startup_writes(&home);
    thread::spawn(move || {
        let started = start_molis_work_web(resource_dir.as_deref(), &state);
        // Confirmed exit owns both child shutdown and the final settings write.
        if state.shutting_down.load(Ordering::Acquire) {
            return;
        }
        if let Err(error) = desktop_config::flush_startup_writes() {
            eprintln!("{error}");
        }
        let Ok(starting) = window.recv() else {
            stop_owned_web_service(&state);
            return;
        };
        let shown = starting.clone();
        let _ = starting.run_on_main_thread(move || {
            refresh_tray_menu(&shown);
            show_molis_work_web(&shown, started);
            start_web_health_monitor(shown, resource_dir);
        });
    });
    let app = tauri::Builder::default()
    .manage(service)
    .manage(TrayState::for_home(&home))
    .manage(context_directories::ContextDirectoryState::default())
    .manage(runtime::RuntimeState::default())
    // 登录时启动 (resident-runtime-design §5): the desktop itself, as a login item; read and changed only from
    // 设置 › 运行 through `runtime_settings_*`. No page is granted the plugin's own commands (S-14).
    .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, None))
    .invoke_handler(|invoke| {
      let command = invoke.message.command();
      let caller_ok = ipc_caller_allowed(
        invoke.message.webview_ref().label(),
        invoke.message.webview_ref().url().ok().as_ref(),
      );
      if !caller_ok {
        invoke.resolver.reject(text(words::APP_PAGE_ISNT_ALLOWED_PERFORM_ACTION));
        return true;
      }
      let verified = match ipc_auth_tier(command) {
        IpcAuthTier::LowRiskUi => web_identity::low_risk_health_fresh(),
        IpcAuthTier::HighRisk => web_healthy(),
      };
      if !verified {
        invoke.resolver.reject(text(words::APP_COULDNT_VERIFY_LOCAL_SERVICE_PLEASE));
        return true;
      }
      let handle: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
      native_set_locale,
      runtime::runtime_settings_get,
      runtime::runtime_settings_set,
      external_links::open_external_url,
      context_directories::context_directory_status,
      context_directories::context_directory_authorize,
      context_directories::context_directory_forget,
      context_directories::context_directory_preview,
      personal_session::personal_account_request,
      context_directories::context_directory_stage,
      shelf_surface_changed,
      files_drag_out,
      files_copy,
      shelf_find_files,
      platform_choose_file,
      selected_file::platform_read_selected_file,
      files_open,
      shelf_setup_status,
      shelf_hotkey_status,
      shelf_sync_device_preferences,
      system_notices::system_notices,
      system_notices::system_notices_try,
      system_notices::system_notices_open_settings,
      system_notices::system_notice_pressed
      ];
      handle(invoke)
    })
    .setup(move |app| {
      install_app_menu(app)?;
      build_main_window(app)?;
      install_molis_work_tray(app)?;
      let _ = window_ready.send(app.handle().clone());
      if let Some(instance) = instance {
        let handle = app.handle().clone();
        instance.listen(move || {
          let shown = handle.clone();
          let _ = handle.run_on_main_thread(move || open_molis_work(&shown));
        });
        app.manage(instance);
      }
      #[cfg(target_os = "macos")]
      if let Err(error) = drop_wheel_macos::install(app.handle()) {
        eprintln!("Molis Work drop wheel not installed: {error}");
      }
      #[cfg(target_os = "macos")]
      clipboard_watch_macos::install(app.handle().clone());
      #[cfg(target_os = "macos")]
      system_notices_watch_macos::install(app.handle());
      #[cfg(target_os = "macos")]
      if let Err(error) = shelf_hotkeys_macos::install(app.handle()) {
        eprintln!("Molis Work global shortcuts not installed: {error}");
      }
      Ok(())
    })
    .on_page_load(|window, payload| {
      let app = window.app_handle();
      let state = app.state::<TrayState>();
      if window.label() == "main" {
        match payload.event() {
          PageLoadEvent::Started => {
            app.state::<runtime::RuntimeState>()
                .loaded_host_pid
                .store(0, Ordering::Release);
            if let Ok(mut language) = state.locale.lock() { language.navigated(); }
          }
          PageLoadEvent::Finished => {
            let home = web_service::molis_work_home();
            apply_zoom(app, desktop_config::zoom(&home));
            let _ = window.eval(placeholder_finished_script(
                app.state::<WebServiceState>().inner(),
                &home,
            ));
            if native_language_source(window.label(), Some(payload.url()))
              && window.url().is_ok_and(|current| &current == payload.url()) {
              app.state::<runtime::RuntimeState>()
                  .loaded_host_pid
                  .store(web_identity::last_verified_process_id().unwrap_or(0), Ordering::Release);
              if let Ok(mut language) = state.locale.lock() {
                let generation = language.ready_document();
                let _ = window.eval(format!("if(location.origin==='{}') globalThis.molisWorkPublishNativeLanguage?.({generation})", host_port::origin()));
              }
            }
          }
        }
      }
    })
    .on_window_event(|window, event| {
      if let Some(payload) = window_focus_event_for(window.label(), event) {
        let _ = window.emit_to("main", WINDOW_FOCUS_EVENT, payload);
      }
      if window.label() == "main"
        && matches!(
          event,
          WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }
        )
      {
        traffic_lights::pin_from_handle(window.app_handle());
      }
      if window.label() == "main"
        && matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_))
      {
        static LAST_SAVED: Mutex<Option<std::time::Instant>> = Mutex::new(None);
        if let Ok(mut last) = LAST_SAVED.lock() {
          if last.is_none_or(|at| at.elapsed() >= Duration::from_secs(1)) {
            *last = Some(std::time::Instant::now());
            save_window_placement(window);
          }
        }
      }
      if should_keep_window_on_close(window.label()) {
        if let WindowEvent::CloseRequested { api, .. } = event {
          api.prevent_close();
          save_window_placement(window);
          // 「关掉窗口后继续运行」 is off: keep the window visible until quit confirmation settles,
          // so clicking Cancel on the native alert leaves the user's window intact (resident-runtime-design §5).
          if !desktop_config::keep_running(&web_service::molis_work_home()) {
            request_quit(window.app_handle());
          } else {
            hide_main_window(window);
          }
        }
      }
    })
    .build(context)
    .expect("error while building Molis Work desktop");
    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            open_molis_work(app);
        }
        // The menu and ⌘Q call request_quit directly. Also handle Tauri exits here.
        // System termination on macOS can bypass ExitRequested altogether.
        if let tauri::RunEvent::ExitRequested { api, .. } = &event {
            if let Some(main) = app.get_webview_window("main") {
                save_window_placement(&main.as_ref().window());
            }
            if !app
                .state::<runtime::RuntimeState>()
                .quit_confirmed
                .load(Ordering::Acquire)
            {
                api.prevent_exit();
                request_quit(app);
            }
        }
        if matches!(event, tauri::RunEvent::Exit) {
            let web_service = app.state::<WebServiceState>();
            finish_desktop_exit(web_service.inner());
        }
    });
}

// ExitRequested can still be cancelled. On confirmed exit, stop the child
// before writing the last placement, even if the startup thread never returned.
fn finish_desktop_exit(web_service: &WebServiceState) {
    web_service.shutting_down.store(true, Ordering::Release);
    stop_owned_web_service(web_service);
    if let Err(error) = desktop_config::flush_startup_writes() {
        eprintln!("{error}");
    }
}

#[cfg(test)]
mod tests {
    use super::{
        files_copy_blocking, files_drag_out_blocking, files_open_blocking, is_molis_work_web_url,
        menu_bar_icon, molis_work_reload_url, shelf_surface_changed, should_attempt_web_recovery,
        should_keep_window_on_close, stop_owned_web_service, WebServiceState,
    };
    use crate::native_language::builtin_language;
    use crate::web_service::desktop_owns_web_service;
    use std::process::Command;
    use tauri::Url;

    /// PG-113 S-14: each file command asks the Host and checks its answer before it opens, copies or
    /// drags anything; a request the check refuses gets the check's own answer and nothing else runs.
    #[test]
    fn s14_file_commands_act_only_on_files_the_check_let_through() {
        let page = "page_0123456789";
        let files = vec!["a.txt".to_string()];
        for (endpoint, page_id, paths) in [
            (
                "http://example.org/api/host/plugin-page-files",
                page,
                files.clone(),
            ),
            ("/api/host/plugin-page-files", "short", files.clone()),
            ("/api/host/plugin-page-files", page, Vec::new()),
        ] {
            let refused = crate::page_files::plugin_page_files(
                crate::page_files::Operation::Open,
                endpoint,
                page_id,
                &paths,
            )
            .unwrap_err();
            assert_eq!(
                files_open_blocking(endpoint, page_id, &paths),
                Err(refused.clone())
            );
            assert_eq!(
                files_copy_blocking(endpoint, page_id, &paths),
                Err(refused.clone())
            );
            let mut began = false;
            assert_eq!(
                files_drag_out_blocking(endpoint, page_id, &paths, |_| {
                    began = true;
                    Ok(())
                }),
                Err(refused)
            );
            assert!(!began, "{endpoint} {page_id} {paths:?}");
        }
    }

    /// S-14: the Shelf box a page reports reaches the drop wheel only through `reported_panel`.
    #[cfg(target_os = "macos")]
    #[test]
    fn s14_the_shelf_box_command_keeps_only_a_checked_box() {
        use crate::drop_wheel::PanelBox;
        let tab = PanelBox {
            x: 10.0,
            y: 20.0,
            width: 40.0,
            height: 120.0,
        };
        shelf_surface_changed(Some(tab), None, None, None);
        assert_eq!(crate::drop_wheel_macos::shelf_panel(), Some(tab));
        for bad in [
            PanelBox { x: f64::NAN, ..tab },
            PanelBox { x: -1.0, ..tab },
            PanelBox { width: 0.0, ..tab },
        ] {
            shelf_surface_changed(Some(bad), None, None, None);
            assert_eq!(crate::drop_wheel_macos::shelf_panel(), None, "{bad:?}");
        }
    }

    #[test]
    fn menu_bar_icon_is_a_transparent_retina_template() {
        let icon = menu_bar_icon();
        assert_eq!((icon.width(), icon.height()), (36, 44));
        let alpha = |x: usize, y: usize| icon.rgba()[(y * 36 + x) * 4 + 3];
        assert_eq!(alpha(0, 0), 0);
        assert!(alpha(18, 22) > 220);
        assert!(alpha(28, 22) > 150);
        let transparent = icon
            .rgba()
            .as_chunks::<4>()
            .0
            .iter()
            .filter(|pixel| pixel[3] == 0)
            .count();
        assert!(transparent > 800);
    }

    #[test]
    fn tray_menu_copy_follows_the_interface_language() {
        assert_eq!(
            builtin_language("en").unwrap().tray_actions(true),
            ("Open Molis Work", "Quit Molis Work")
        );
        assert_eq!(
            builtin_language("zh").unwrap().tray_actions(true),
            ("打开 Molis Work", "退出 Molis Work")
        );
    }

    #[test]
    fn s14_native_language_only_accepts_the_main_document_at_the_exact_origin() {
        let local = Url::parse("http://127.0.0.1:4173/projects/").unwrap();
        assert!(super::native_language_source("main", Some(&local)));
        assert!(!super::native_language_source("capsule", Some(&local)));
        for address in [
            "http://localhost:4173/",
            "http://127.0.0.1:4174/",
            "https://127.0.0.1:4173/",
            "http://user@127.0.0.1:4173/",
            "https://example.org/",
        ] {
            assert!(!super::native_language_source(
                "main",
                Url::parse(address).ok().as_ref()
            ));
        }
    }

    #[test]
    fn desktop_recovery_preserves_only_local_molis_work_navigation() {
        let current =
            Url::parse("http://127.0.0.1:4173/projects/project-a/goals/goal-a?view=list#records")
                .unwrap();
        assert_eq!(
            molis_work_reload_url(Some(current.clone()), "http://127.0.0.1:4173/"),
            Some(current)
        );
        assert_eq!(
            molis_work_reload_url(
                Url::parse("https://example.com/not-molis-work").ok(),
                "http://127.0.0.1:4173/"
            )
            .unwrap()
            .as_str(),
            "http://127.0.0.1:4173/"
        );
    }

    #[test]
    fn desktop_recovery_replaces_an_exited_host_at_once_and_waits_minutes_for_a_silent_one() {
        let seconds = std::time::Duration::from_secs;
        assert!(should_attempt_web_recovery(Some(false), 1, seconds(0)));
        // The Keychain question is up: the Host is alive and answers nothing.
        assert!(!should_attempt_web_recovery(Some(true), 2, seconds(5)));
        assert!(!should_attempt_web_recovery(
            Some(true),
            u8::MAX,
            seconds(299)
        ));
        assert!(should_attempt_web_recovery(Some(true), 2, seconds(300)));
        assert!(!should_attempt_web_recovery(None, 9, seconds(300)));
        assert!(should_attempt_web_recovery(None, 10, seconds(20)));
        assert!(should_keep_window_on_close("main"));
        assert!(!should_keep_window_on_close("capsule"));
    }

    #[test]
    fn native06_web_health_monitor_backs_off_exponentially_after_failed_recoveries() {
        use std::time::Duration;
        assert_eq!(super::web_health_poll_interval(0), Duration::from_secs(2));
        assert_eq!(super::web_health_poll_interval(1), Duration::from_secs(4));
        assert_eq!(super::web_health_poll_interval(2), Duration::from_secs(8));
        assert_eq!(super::web_health_poll_interval(3), Duration::from_secs(16));
        assert_eq!(super::web_health_poll_interval(4), Duration::from_secs(32));
        assert_eq!(super::web_health_poll_interval(5), Duration::from_secs(60));
        assert_eq!(super::web_health_poll_interval(12), Duration::from_secs(60));
        assert_eq!(
            super::web_health_poll_interval(u32::MAX),
            Duration::from_secs(60)
        );
    }

    #[test]
    fn desktop_exit_stops_only_the_web_process_owned_by_this_app() {
        let state = WebServiceState::default();
        assert!(!stop_owned_web_service(&state));
        let child = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        state.owned_child.lock().unwrap().replace(child);
        assert!(stop_owned_web_service(&state));
        assert!(!stop_owned_web_service(&state));
    }

    // 用户 2026-11-04 定：桌面是本机服务的主人。桌面拉起的服务退出一起停，
    // 别处起的常驻服务退出后继续运行，退出菜单要写明。
    #[test]
    fn quit_item_says_plainly_when_a_service_the_desktop_did_not_start_keeps_running() {
        let state = WebServiceState::default();
        assert!(!desktop_owns_web_service(&state));
        assert_eq!(
            builtin_language("zh")
                .unwrap()
                .tray_actions(desktop_owns_web_service(&state))
                .1,
            "退出 Molis Work（后台服务继续运行）"
        );
        assert_eq!(
            builtin_language("en").unwrap().tray_actions(false).1,
            "Quit Molis Work (background service keeps running)"
        );
        let child = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        state.owned_child.lock().unwrap().replace(child);
        assert!(desktop_owns_web_service(&state));
        assert_eq!(
            builtin_language("zh")
                .unwrap()
                .tray_actions(desktop_owns_web_service(&state))
                .1,
            "退出 Molis Work"
        );
        assert!(stop_owned_web_service(&state));
        assert!(!desktop_owns_web_service(&state));
    }

    #[test]
    fn a_reopen_failure_is_only_reported_for_the_current_attempt_while_still_stopped() {
        use std::sync::atomic::Ordering;
        let runtime = crate::runtime::RuntimeState::default();
        runtime.host_stopped.store(true, Ordering::Release);
        let old = runtime.request_window_visibility();
        let current = runtime.request_window_visibility();
        let mut reports = 0;
        super::finish_failed_reopen(&runtime, old, || reports += 1);
        assert_eq!(reports, 0);
        super::finish_failed_reopen(&runtime, current, || reports += 1);
        assert_eq!(reports, 1);
        runtime.host_stopped.store(false, Ordering::Release);
        super::finish_failed_reopen(&runtime, current, || reports += 1);
        runtime.host_stopped.store(true, Ordering::Release);
        runtime.quit_confirmed.store(true, Ordering::Release);
        super::finish_failed_reopen(&runtime, current, || reports += 1);
        assert_eq!(reports, 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_failed_reopen_uses_the_visible_placeholder_or_one_card_with_an_optional_log_action() {
        let startup = Url::parse("tauri://localhost/").unwrap();
        let page = Url::parse("http://127.0.0.1:4173/projects/p/").unwrap();
        for tag in ["zh", "en", "ja"] {
            let language = builtin_language(tag).unwrap();
            assert!(
                super::reopen_failure_card(&language, true, Some(&startup), || panic!()).is_none()
            );
            for (visible, url) in [(false, &startup), (false, &page), (true, &page)] {
                let opened = std::rc::Rc::new(std::cell::Cell::new(false));
                let pressed = opened.clone();
                let mut card =
                    super::reopen_failure_card(&language, visible, Some(url), move || {
                        pressed.set(true)
                    })
                    .unwrap();
                assert!(card.passing && card.body.is_empty());
                assert_eq!(card.title, language.stopped_status().1);
                assert_eq!(card.buttons.len(), 1);
                let button = card.buttons.pop().unwrap();
                assert_eq!(button.title, language.open_logs_label());
                assert!(!opened.get());
                (button.press)();
                assert!(opened.get());
            }
        }
    }

    #[test]
    fn blind06_dock_reopen_restarts_a_stopped_host_and_brings_back_a_hidden_or_minimized_window() {
        use super::{open_action, OpenAction};
        assert_eq!(open_action(false, false, false), OpenAction::Show);
        assert_eq!(open_action(false, true, true), OpenAction::Show);
        assert_eq!(open_action(false, true, false), OpenAction::Nothing);
        assert_eq!(open_action(true, true, false), OpenAction::StartHost);
        assert_eq!(open_action(true, false, true), OpenAction::StartHost);
    }

    #[test]
    fn blind07_s14_found_files_never_come_from_the_home_and_show_their_folder() {
        use super::{display_folder, found_file};
        use std::path::Path;
        let home = Path::new("/Users/me");
        assert_eq!(
            display_folder(Path::new("/Users/me/Documents/a/b.txt"), home),
            "~/Documents/a"
        );
        assert_eq!(display_folder(Path::new("/Users/me/b.txt"), home), "~");
        assert_eq!(
            display_folder(Path::new("/Volumes/USB/b.txt"), home),
            "/Volumes/USB"
        );

        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("molis-found-{}", std::process::id()));
        let molis_home = root.join("molis-home");
        std::fs::create_dir_all(molis_home.join("config")).unwrap();
        std::fs::write(root.join("note.txt"), "x").unwrap();
        std::fs::write(molis_home.join("config").join("web-control-token"), "x").unwrap();
        std::os::unix::fs::symlink(root.join("note.txt"), root.join("link.txt")).unwrap();
        let (_, found) = found_file(&root.join("note.txt"), &molis_home, &root).unwrap();
        assert_eq!(
            (found.name.as_str(), found.folder.as_str()),
            ("note.txt", "~")
        );
        assert!(found_file(
            &molis_home.join("config").join("web-control-token"),
            &molis_home,
            &root
        )
        .is_none());
        assert!(found_file(&root.join("link.txt"), &molis_home, &root).is_none());
        assert!(
            found_file(&root, &molis_home, &root).is_none(),
            "a folder is not a file"
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn p1_19_c03_found_file_blocks_sensitive_credential_paths() {
        use super::found_file;

        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("molis-found-sensitive-{}", std::process::id()));
        let molis_home = root.join("molis-home");
        let ssh_dir = root.join(".ssh");
        let aws_dir = root.join(".aws");
        let gnupg_dir = root.join(".gnupg");
        let project_dir = root.join("project");
        std::fs::create_dir_all(&molis_home).unwrap();
        std::fs::create_dir_all(&ssh_dir).unwrap();
        std::fs::create_dir_all(&aws_dir).unwrap();
        std::fs::create_dir_all(&gnupg_dir).unwrap();
        std::fs::create_dir_all(&project_dir).unwrap();

        let blocked = [
            ssh_dir.join("id_rsa"),
            ssh_dir.join("id_ed25519"),
            ssh_dir.join("config"),
            aws_dir.join("credentials"),
            gnupg_dir.join("secring.gpg"),
            project_dir.join(".env"),
            project_dir.join(".env.local"),
            project_dir.join("private.pem"),
            project_dir.join(".npmrc"),
        ];
        for path in &blocked {
            std::fs::write(path, "secret").unwrap();
            assert!(
                found_file(path, &molis_home, &root).is_none(),
                "found_file must block sensitive path: {}",
                path.display()
            );
        }

        let allowed = [
            project_dir.join(".env.example"),
            project_dir.join(".env.sample"),
            project_dir.join(".env.template"),
            project_dir.join("id_rsa.pub"),
            project_dir.join("cert.pem"),
            project_dir.join("notes.md"),
        ];
        for path in &allowed {
            std::fs::write(path, "safe").unwrap();
            assert!(
                found_file(path, &molis_home, &root).is_some(),
                "found_file must allow non-sensitive path: {}",
                path.display()
            );
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn blind03_zoom_steps_up_and_down_and_stops_at_the_ends() {
        use super::next_zoom;
        assert_eq!(next_zoom(1.0, true), 1.1);
        assert_eq!(next_zoom(1.0, false), 0.9);
        assert_eq!(
            next_zoom(1.05, true),
            1.1,
            "a value between steps goes to the next"
        );
        assert_eq!(next_zoom(3.0, true), 3.0);
        assert_eq!(next_zoom(0.5, false), 0.5);
    }

    #[test]
    fn appearance_recovery_checks_the_main_webview_origin() {
        assert!(is_molis_work_web_url(
            &Url::parse("http://127.0.0.1:4173/projects/project-a/?settings=appearance").unwrap()
        ));
        for address in [
            "http://127.0.0.1:4174/",
            "http://localhost:4173/",
            "https://127.0.0.1:4173/",
            "http://example.test:4173/",
            "tauri://localhost/",
        ] {
            assert!(!is_molis_work_web_url(&Url::parse(address).unwrap()));
        }
    }

    #[test]
    fn s14_tiered_ipc_auth_allows_only_explicit_low_risk_ui_and_fails_closed() {
        for low_risk in [
            "native_set_locale",
            "shelf_surface_changed",
            "shelf_setup_status",
            "shelf_hotkey_status",
            "runtime_settings_get",
        ] {
            assert_eq!(
                super::ipc_auth_tier(low_risk),
                super::IpcAuthTier::LowRiskUi,
                "{low_risk}"
            );
        }
        for high_risk in [
            "runtime_settings_set",
            "shelf_sync_device_preferences",
            "open_external_url",
            "context_directory_status",
            "context_directory_authorize",
            "context_directory_forget",
            "context_directory_preview",
            "context_directory_stage",
            "personal_account_request",
            "files_drag_out",
            "files_copy",
            "files_open",
            "shelf_find_files",
            "platform_choose_file",
            "platform_read_selected_file",
            "unknown_future_command",
        ] {
            assert_eq!(
                super::ipc_auth_tier(high_risk),
                super::IpcAuthTier::HighRisk,
                "{high_risk}"
            );
        }
    }

    #[test]
    fn s14_tiered_ipc_caller_check_accepts_only_main_window_on_active_origin() {
        let local = Url::parse("http://127.0.0.1:4173/projects/p1").unwrap();
        assert!(super::ipc_caller_allowed("main", Some(&local)));
        assert!(!super::ipc_caller_allowed("other", Some(&local)));
        assert!(!super::ipc_caller_allowed("main", None));
        for refused in [
            "http://127.0.0.1:4174/projects/p1",
            "http://localhost:4173/projects/p1",
            "https://127.0.0.1:4173/",
            "http://user@127.0.0.1:4173/",
            "tauri://localhost/index.html",
            "https://example.org/",
        ] {
            assert!(
                !super::ipc_caller_allowed("main", Url::parse(refused).ok().as_ref()),
                "{refused}"
            );
        }
    }

    #[test]
    fn desktop_soft_reconnect_keeps_active_workbench_page_and_falls_back_otherwise() {
        let active = Url::parse("http://127.0.0.1:4173/projects/p1").unwrap();
        assert!(super::should_soft_reconnect_main(
            Some(&active),
            "http://127.0.0.1:4173",
            Some(4242),
            Some(4242),
        ));
        // Actual Host process restart (new PID) or unknown PID must hard-reload to mint a fresh WebSession.
        assert!(!super::should_soft_reconnect_main(
            Some(&active),
            "http://127.0.0.1:4173",
            Some(4242),
            Some(4243),
        ));
        assert!(!super::should_soft_reconnect_main(
            Some(&active),
            "http://127.0.0.1:4173",
            None,
            Some(4242),
        ));
        assert!(!super::should_soft_reconnect_main(
            Some(&active),
            "http://127.0.0.1:4173",
            Some(4242),
            None,
        ));
        assert!(!super::should_soft_reconnect_main(
            Some(&active),
            "http://127.0.0.1:4174",
            Some(4242),
            Some(4242),
        ));
        for hard_reload in [
            "http://user@127.0.0.1:4173/projects/p1",
            "tauri://localhost/index.html",
            "http://127.0.0.1:4174/",
        ] {
            assert!(
                !super::should_soft_reconnect_main(
                    Url::parse(hard_reload).ok().as_ref(),
                    "http://127.0.0.1:4173",
                    Some(4242),
                    Some(4242),
                ),
                "{hard_reload}"
            );
        }
    }

    #[test]
    fn d40b_desktop_quit_asks_only_while_work_would_be_cut_off_and_copy_matches_host_state() {
        let idle_health: crate::web_identity::Health =
            serde_json::from_str(r#"{"status":"ok","desktop_tui":true,"active_work":0}"#).unwrap();
        let active_health: crate::web_identity::Health =
            serde_json::from_str(r#"{"status":"ok","desktop_tui":true,"active_work":2}"#).unwrap();
        assert!(
            !super::quit_asks_first(Ok(&idle_health), true),
            "D-40 B: an idle service quits without asking"
        );
        assert!(super::quit_asks_first(Ok(&active_health), true));
        assert!(super::quit_asks_first(Err(()), true));
        assert!(!super::quit_asks_first(Err(()), false));
        let unknown_health: crate::web_identity::Health =
            serde_json::from_str(r#"{"status":"ok","desktop_tui":true}"#).unwrap();
        assert!(
            super::quit_asks_first(Ok(&unknown_health), true),
            "a service that does not say how much work it has is asked about"
        );

        let zh = builtin_language("zh").unwrap();
        let (title, body, cancel, quit) = zh.quit_confirmation();
        assert!(title.contains("Molis Work") && !title.is_empty());
        assert!(body.contains("正在运行") || body.contains("运行中"));
        assert_eq!(cancel, "取消");
        assert_eq!(quit, "退出 Molis Work");

        let en = builtin_language("en").unwrap();
        let (en_title, en_body, en_cancel, en_quit) = en.quit_confirmation();
        assert_eq!(en_title, "Quit Molis Work?");
        assert!(!en_body.is_empty());
        assert_eq!(en_cancel, "Cancel");
        assert_eq!(en_quit, "Quit Molis Work");

        let ja = builtin_language("ja").unwrap();
        let (ja_title, ja_body, ja_cancel, ja_quit) = ja.quit_confirmation();
        assert!(ja_title.contains("Molis Work") && !ja_title.is_empty());
        assert!(!ja_body.is_empty());
        assert_eq!(ja_cancel, "キャンセル");
        assert!(ja_quit.contains("Molis Work"));
    }

    #[test]
    fn tray_status_tracks_state_and_reprojects_across_zh_en_ja() {
        let tray = super::TrayState::default();
        assert_eq!(tray.current_status(), super::TrayStatusKind::Loading);
        let zh_lang = builtin_language("zh").unwrap();
        let en_lang = builtin_language("en").unwrap();
        let ja_lang = builtin_language("ja").unwrap();
        for kind in [
            super::TrayStatusKind::Loading,
            super::TrayStatusKind::Recovering,
            super::TrayStatusKind::Stopped,
        ] {
            tray.set_status_kind(kind);
            assert_eq!(tray.current_status(), kind);
            let zh = zh_lang.status(kind);
            let en = en_lang.status(kind);
            let ja = ja_lang.status(kind);
            assert!(!zh.0.is_empty() && !zh.1.is_empty());
            assert!(!en.0.is_empty() && !en.1.is_empty());
            assert!(!ja.0.is_empty() && !ja.1.is_empty());
            assert_ne!(zh.0, en.0);
            assert_ne!(zh.0, ja.0);
            assert_ne!(en.0, ja.0);
        }
        // Running has nothing to tell: no word stays beside the icon after a start or a recovery, only a tooltip.
        tray.set_status_kind(super::TrayStatusKind::Running);
        assert_eq!(tray.current_status(), super::TrayStatusKind::Running);
        for language in [zh_lang, en_lang, ja_lang] {
            let (title, tooltip) = language.status(super::TrayStatusKind::Running);
            assert_eq!(title, "");
            assert!(!tooltip.is_empty());
        }
    }

    #[test]
    fn decision_63_window_focus_event_forwards_only_main_window_focus_changes() {
        assert_eq!(
            super::window_focus_event_for("main", &tauri::WindowEvent::Focused(true)),
            Some(serde_json::json!({ "focused": true }))
        );
        assert_eq!(
            super::window_focus_event_for("main", &tauri::WindowEvent::Focused(false)),
            Some(serde_json::json!({ "focused": false }))
        );
        assert_eq!(
            super::window_focus_event_for("drop-wheel", &tauri::WindowEvent::Focused(false)),
            None
        );
        assert_eq!(
            super::window_focus_event_for("main", &tauri::WindowEvent::Destroyed),
            None
        );
    }

    #[test]
    fn p1_04_cold_start_fast_fail_persists_error_writes_log_and_replays_on_placeholder_finished() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let home = std::env::temp_dir().join(format!(
            "molis-p1-04-bootstrap-{}-{stamp}",
            std::process::id()
        ));
        std::fs::create_dir_all(&home).unwrap();

        let state = WebServiceState::default();
        assert_eq!(state.startup_failure(), None);

        // Cold-start fast-fail occurs BEFORE placeholder `PageLoadEvent::Finished`.
        let failure = "Molis Work local service failed to start (fast-fail)";
        let initial_script =
            super::apply_startup_result(&state, &home, &Err(failure.to_string())).unwrap();
        assert_eq!(state.startup_failure().as_deref(), Some(failure));
        assert!(initial_script.contains(failure));
        assert!(initial_script.contains("molis-work-bootstrap-log"));
        assert!(!initial_script.contains(r#""log_label""#));
        assert!(!initial_script.contains("打开日志文件夹"));
        assert!(initial_script.contains("language.log_file"));
        assert!(initial_script.contains("'{path}'"));
        assert!(initial_script.contains("日志文件：{path}"));
        assert!(initial_script.contains("Log file: {path}"));
        assert!(initial_script.contains("ログファイル：{path}"));

        // Failure was also recorded to `logs/desktop-host.log`.
        let log_path = crate::host_log::path(&home);
        let log_text = std::fs::read_to_string(&log_path).expect("startup log must be created");
        assert!(log_text.contains(failure));

        // When placeholder `Finished` arrives later, it replays the persisted failure + log path
        // instead of resetting to loading (`failure: null`).
        let replayed = super::placeholder_finished_script(&state, &home);
        assert!(replayed.contains(failure));
        assert!(replayed.contains(&log_path.display().to_string()));
        assert!(replayed.contains("host.dataset.failed = '1'"));

        // Subsequent recovery clears the persisted failure so future placeholder loads show loading.
        assert!(super::apply_startup_result(&state, &home, &Ok(())).is_none());
        assert_eq!(state.startup_failure(), None);
        let cleared = super::placeholder_finished_script(&state, &home);
        assert!(!cleared.contains(failure));
        assert!(cleared.contains(r#""failure":null"#));

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn p2_8_unconfirmed_log_reveal_makes_cancel_the_default_button() {
        use crate::host_log::RevealError;
        use crate::native_language::words;

        for reason in [RevealError::Directory, RevealError::Opener] {
            let buttons = super::log_failure_buttons(&reason);
            assert_eq!(buttons.default_button, words::FILES_LOGS_RETRY);
            assert_eq!(buttons.secondary_button, words::FILES_LOGS_CANCEL);
            assert!(buttons.retry_is_default);
        }

        let unconfirmed = super::log_failure_buttons(&RevealError::Unconfirmed);
        assert_eq!(unconfirmed.default_button, words::FILES_LOGS_CANCEL);
        assert_eq!(unconfirmed.secondary_button, words::FILES_LOGS_RETRY);
        assert!(!unconfirmed.retry_is_default);
    }

    #[test]
    fn p1_21_unresponsive_quit_outcome_splits_from_cancel_and_routes_to_native_escape_hatch() {
        use super::{classify_quit_poll, quit_prompt_for, QuitPollStep, QuitPrompt, SaveOutcome};

        assert_eq!(
            classify_quit_poll(Some(r#""ready""#)),
            QuitPollStep::Done(SaveOutcome::Saved)
        );
        assert_eq!(
            classify_quit_poll(Some(r#""confirmed""#)),
            QuitPollStep::Done(SaveOutcome::Confirmed)
        );
        assert_eq!(
            classify_quit_poll(Some(r#""stay""#)),
            QuitPollStep::Done(SaveOutcome::Cancelled)
        );
        assert_eq!(
            classify_quit_poll(Some(r#""waiting""#)),
            QuitPollStep::Waiting
        );
        assert_eq!(classify_quit_poll(Some(r#""ask""#)), QuitPollStep::Asking);
        // Timeouts, eval errors, or unexpected/broken JS values must surface as Unresponsive
        // instead of Cancelled so quit never permanently deadlocks.
        assert_eq!(
            classify_quit_poll(None),
            QuitPollStep::Done(SaveOutcome::Unresponsive)
        );
        assert_eq!(
            classify_quit_poll(Some("false")),
            QuitPollStep::Done(SaveOutcome::Unresponsive)
        );
        assert_eq!(
            classify_quit_poll(Some("undefined")),
            QuitPollStep::Done(SaveOutcome::Unresponsive)
        );

        assert_eq!(
            quit_prompt_for(SaveOutcome::Cancelled, true, || {
                panic!("cancelled save must not probe active work")
            }),
            None
        );
        assert_eq!(
            quit_prompt_for(SaveOutcome::Confirmed, true, || {
                panic!("confirmed in-page quit must not prompt twice")
            }),
            Some(QuitPrompt::None)
        );
        assert_eq!(
            quit_prompt_for(SaveOutcome::Saved, false, || {
                panic!("external host does not need active-work confirmation")
            }),
            Some(QuitPrompt::None)
        );
        assert_eq!(
            quit_prompt_for(SaveOutcome::Saved, true, || false),
            Some(QuitPrompt::None)
        );
        assert_eq!(
            quit_prompt_for(SaveOutcome::Saved, true, || true),
            Some(QuitPrompt::ActiveWork)
        );
        assert_eq!(
            quit_prompt_for(SaveOutcome::Unresponsive, true, || {
                panic!("unresponsive quit uses its own native dialog without extra probe")
            }),
            Some(QuitPrompt::Unresponsive { owns_host: true })
        );
        assert_eq!(
            quit_prompt_for(SaveOutcome::Unresponsive, false, || {
                panic!("unresponsive quit uses its own native dialog without extra probe")
            }),
            Some(QuitPrompt::Unresponsive { owns_host: false })
        );
    }

    #[test]
    fn p1_21_unresponsive_quit_dialog_copy_is_localized_in_en_zh_ja() {
        for (tag, expected_wait, expected_quit) in [
            ("en", "Keep waiting", "Quit anyway"),
            ("zh", "继续等待", "仍然退出"),
            ("ja", "待ち続ける", "このまま終了"),
        ] {
            let lang = builtin_language(tag).unwrap();
            let (title, body, wait, quit) = super::unresponsive_quit_copy(&lang, false);
            let (active_title, active_body, active_wait, active_quit) =
                super::unresponsive_quit_copy(&lang, true);
            assert!(!title.is_empty() && title == active_title, "{tag}");
            assert!(!body.is_empty() && !active_body.is_empty(), "{tag}");
            assert_ne!(
                body, active_body,
                "{tag}: owned-host prompt must also explain stopped terminals/tasks"
            );
            assert_eq!(wait, expected_wait, "{tag}");
            assert_eq!(active_wait, expected_wait, "{tag}");
            assert_eq!(quit, expected_quit, "{tag}");
            assert_eq!(active_quit, expected_quit, "{tag}");
        }
    }
}
