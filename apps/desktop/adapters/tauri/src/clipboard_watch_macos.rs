//! System clipboard watch. Copying text or a link anywhere on this Mac records
//! a clipboard entry; copying local files shelves the files themselves and
//! leaves the history alone. Concealed and transient types are never recorded.

use crate::shelf_http;
use objc2_app_kit::NSPasteboard;
use objc2_foundation::{ns_string, NSArray, NSString};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::AppHandle;

static RUNNING: AtomicBool = AtomicBool::new(false);
/// macOS may hand a background app the change count but no content. Once that
/// happens the Shelf says so instead of pretending the watch works.
static READABLE: AtomicBool = AtomicBool::new(true);
static SUPPRESSION: Mutex<WatchSuppression> = Mutex::new(WatchSuppression::new());

struct WatchSuppression {
    active_pauses: usize,
    acknowledged_change_count: Option<isize>,
}

impl WatchSuppression {
    const fn new() -> Self {
        Self {
            active_pauses: 0,
            acknowledged_change_count: None,
        }
    }

    fn enter_pause(&mut self) {
        self.active_pauses += 1;
    }

    fn leave_pause(&mut self) {
        self.active_pauses = self.active_pauses.saturating_sub(1);
    }

    fn acknowledge(&mut self, change_count: isize) {
        self.acknowledged_change_count = Some(change_count);
    }

    fn should_read(&mut self, change: isize, seen: &mut isize) -> bool {
        if self.active_pauses > 0 {
            return false;
        }
        if self.acknowledged_change_count == Some(change) {
            *seen = change;
            self.acknowledged_change_count = None;
            return false;
        }
        if change == *seen {
            return false;
        }
        self.acknowledged_change_count = None;
        true
    }

    fn should_commit(&mut self, change: isize, seen: &mut isize) -> bool {
        if self.active_pauses > 0 {
            return false;
        }
        if self.acknowledged_change_count == Some(change) {
            *seen = change;
            self.acknowledged_change_count = None;
            return false;
        }
        *seen = change;
        true
    }
}

/// Suppresses clipboard watching while Molis Work itself borrows or writes the system pasteboard.
pub struct PauseGuard {
    _private: (),
}

impl Drop for PauseGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = SUPPRESSION.lock() {
            state.leave_pause();
        }
    }
}

pub fn pause_scope() -> PauseGuard {
    if let Ok(mut state) = SUPPRESSION.lock() {
        state.enter_pause();
    }
    PauseGuard { _private: () }
}

/// Records a pasteboard `changeCount` produced by Molis Work so the watcher skips it once.
pub fn acknowledge_change_count(change_count: isize) {
    if let Ok(mut state) = SUPPRESSION.lock() {
        state.acknowledge(change_count);
    }
}

pub fn clipboard_readable() -> bool {
    READABLE.load(Ordering::Relaxed)
}

const POLL: Duration = Duration::from_millis(700);

pub fn install(app: AppHandle) {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    // AppKit reads happen on the main thread; the shelf call that follows is
    // blocking HTTP, so it stays on this one.
    thread::spawn(move || {
        let mut seen = on_main(&app, current_change_count).unwrap_or(-1);
        loop {
            thread::sleep(POLL);
            let Some(change) = on_main(&app, current_change_count) else {
                continue;
            };
            let proceed = SUPPRESSION
                .lock()
                .map(|mut state| state.should_read(change, &mut seen))
                .unwrap_or(false);
            if !proceed {
                continue;
            }
            let Some(Some(cargo)) = on_main(&app, read_pasteboard) else {
                continue;
            };
            let commit = SUPPRESSION
                .lock()
                .map(|mut state| state.should_commit(change, &mut seen))
                .unwrap_or(false);
            if !commit {
                continue;
            }
            take(&app, cargo);
        }
    });
}

/// Run `read` on the main thread and wait for its answer.
fn on_main<T: Send + 'static>(app: &AppHandle, read: fn() -> T) -> Option<T> {
    let (sender, receiver) = mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = sender.send(read());
    })
    .ok()?;
    receiver.recv_timeout(Duration::from_secs(3)).ok()
}

struct Cargo {
    files: Vec<PathBuf>,
    text: Option<String>,
    types: Vec<String>,
}

/// Images, folders and whitespace-only text are readable non-entries; only empty pasteboard types
/// or text flavors returning no bytes mean macOS hid the clipboard contents from this app.
fn is_unreadable(cargo: &Cargo) -> bool {
    if !cargo.files.is_empty() || cargo.text.is_some() {
        return false;
    }
    if cargo.types.is_empty() {
        return true;
    }
    let claims_text = cargo.types.iter().any(|value| {
        let lower = value.to_ascii_lowercase();
        lower == "public.utf8-plain-text" || lower == "nsstringpboardtype"
    });
    let has_non_text = cargo.types.iter().any(|value| {
        let lower = value.to_ascii_lowercase();
        lower != "public.utf8-plain-text"
            && lower != "nsstringpboardtype"
            && lower != "public.utf16-external-plain-text"
    });
    claims_text && !has_non_text
}

fn take(app: &AppHandle, cargo: Cargo) {
    if is_concealed(&cargo.types) {
        return;
    }
    let unreadable = is_unreadable(&cargo);
    READABLE.store(!unreadable, Ordering::Relaxed);
    if unreadable {
        return;
    }
    let empty = cargo.files.is_empty()
        && cargo
            .text
            .as_deref()
            .map(str::trim)
            .is_none_or(str::is_empty);
    if empty {
        return;
    }
    // Files copied elsewhere go straight to materials; they never take a
    // clipboard slot, same as DropAgent.
    if !cargo.files.is_empty() {
        shelf_http::notify_admissions(
            cargo.files.iter().map(|path| shelf_http::admit_file(path)),
            |message, partial, warning, notice| {
                crate::shelf_notice(app, message, partial, warning, notice, 0)
            },
        );
        return;
    }
    let Some(text) = cargo
        .text
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
    else {
        return;
    };
    if let Err(error) = shelf_http::record_clip(text, &cargo.types) {
        eprintln!("Molis Work failed to record clipboard: {error}");
    }
}

fn is_concealed(types: &[String]) -> bool {
    types.iter().any(|value| {
        let lower = value.to_ascii_lowercase();
        lower.contains("org.nspasteboard.concealedtype")
            || lower.contains("org.nspasteboard.transienttype")
            || lower.contains("org.nspasteboard.autogeneratedtype")
    })
}

fn current_change_count() -> isize {
    let Some(board) = general_board() else {
        return -1;
    };
    board.changeCount()
}

fn general_board() -> Option<objc2::rc::Retained<NSPasteboard>> {
    Some(NSPasteboard::generalPasteboard())
}

fn read_pasteboard() -> Option<Cargo> {
    let board = general_board()?;
    let types: Vec<String> = board
        .types()
        .map(|array| array.iter().map(|item| item.to_string()).collect())
        .unwrap_or_default();
    let mut files: Vec<PathBuf> = Vec::new();
    if let Some(list) = board.propertyListForType(ns_string!("NSFilenamesPboardType")) {
        if let Ok(array) = list.downcast::<NSArray>() {
            for item in array.iter() {
                if let Some(name) = item.downcast_ref::<NSString>() {
                    let path = PathBuf::from(name.to_string());
                    if path.is_file() {
                        files.push(path);
                    }
                }
            }
        }
    }
    if files.is_empty() {
        if let Some(url) = board.stringForType(ns_string!("public.file-url")) {
            if let Some(path) = path_from_file_url(&url.to_string()) {
                files.push(path);
            }
        }
    }
    // `stringForType:` comes back empty for some writers, so read the bytes.
    let text = board
        .dataForType(ns_string!("public.utf8-plain-text"))
        .or_else(|| board.dataForType(ns_string!("NSStringPboardType")))
        .map(|data| String::from_utf8_lossy(data.to_vec().as_slice()).to_string())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            board
                .stringForType(ns_string!("public.utf8-plain-text"))
                .map(|value| value.to_string())
        });
    Some(Cargo { files, text, types })
}

fn path_from_file_url(value: &str) -> Option<PathBuf> {
    let candidate = crate::shelf_clipboard_macos::file_url_path(value)?;
    candidate.is_file().then_some(candidate)
}

#[cfg(test)]
mod tests {
    use super::{is_concealed, is_unreadable, path_from_file_url, Cargo, WatchSuppression};
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn password_managers_are_never_recorded() {
        assert!(is_concealed(&["org.nspasteboard.ConcealedType".into()]));
        assert!(is_concealed(&[
            "public.utf8-plain-text".into(),
            "org.nspasteboard.TransientType".into()
        ]));
        assert!(!is_concealed(&["public.utf8-plain-text".into()]));
    }

    #[test]
    fn a_file_url_becomes_a_path_only_when_the_file_is_there() {
        assert_eq!(path_from_file_url("https://example.com"), None);
        assert_eq!(path_from_file_url("file://other-host/tmp/a.pdf"), None);
        assert_eq!(path_from_file_url("file:///definitely/not/here.pdf"), None);
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("molis-clip-url-{stamp}"));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("中文 测试.txt");
        fs::write(&file, b"ok").unwrap();
        let url = format!(
            "file://{}/%E4%B8%AD%E6%96%87%20%E6%B5%8B%E8%AF%95.txt",
            dir.to_string_lossy()
        );
        assert_eq!(path_from_file_url(&url), Some(file));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn pause_scope_and_acknowledge_suppress_self_writes_without_dropping_user_copies() {
        let mut state = WatchSuppression::new();
        let mut seen = 10;

        // While paused (files_copy or Ctrl+Opt+A capture->restore), neither reads nor commits advance.
        state.enter_pause();
        assert!(!state.should_read(11, &mut seen));
        assert!(!state.should_commit(11, &mut seen));
        assert_eq!(seen, 10);

        // Self-write finishes and acknowledges its final changeCount before releasing the pause.
        state.acknowledge(12);
        state.leave_pause();
        assert!(!state.should_read(12, &mut seen));
        assert_eq!(seen, 12);

        // A subsequent user copy advances past the acknowledged count and is recorded.
        assert!(state.should_read(13, &mut seen));
        assert!(state.should_commit(13, &mut seen));
        assert_eq!(seen, 13);

        // If a pause begins between read_pasteboard and commit, commit is skipped cleanly.
        assert!(state.should_read(14, &mut seen));
        state.enter_pause();
        assert!(!state.should_commit(14, &mut seen));
        assert_eq!(seen, 13);
        state.acknowledge(14);
        state.leave_pause();
        assert!(!state.should_read(14, &mut seen));
        assert_eq!(seen, 14);
    }

    #[test]
    fn images_folders_and_whitespace_stay_readable() {
        assert!(!is_unreadable(&Cargo {
            files: vec![],
            text: None,
            types: vec!["public.png".into(), "public.tiff".into()],
        }));
        assert!(!is_unreadable(&Cargo {
            files: vec![],
            text: None,
            types: vec!["public.file-url".into(), "NSFilenamesPboardType".into()],
        }));
        assert!(!is_unreadable(&Cargo {
            files: vec![],
            text: Some("   ".into()),
            types: vec!["public.utf8-plain-text".into()],
        }));
        assert!(is_unreadable(&Cargo {
            files: vec![],
            text: None,
            types: vec![],
        }));
        assert!(is_unreadable(&Cargo {
            files: vec![],
            text: None,
            types: vec!["public.utf8-plain-text".into()],
        }));
    }
}
