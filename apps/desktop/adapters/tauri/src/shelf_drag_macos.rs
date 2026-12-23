//! Real drag-out. The shelf row starts the drag in the WebView; this turns it
//! into an AppKit dragging session carrying the file itself, so Finder, the
//! Desktop, an upload field or a chat composer all take it. Copy, never move:
//! the shelf keeps its copy and a refusal simply springs back.

use crate::native_language::{text, words};
use objc2::define_class;
use objc2::rc::Allocated;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::runtime::{NSObject, NSObjectProtocol};
use objc2::{msg_send, AllocAnyThread, MainThreadOnly, Message};
use objc2_app_kit::{
    NSApplication, NSBezierPath, NSColor, NSCompositingOperation, NSDragOperation, NSDraggingItem,
    NSDraggingSession, NSDraggingSource, NSEvent, NSEventModifierFlags, NSEventType, NSFont,
    NSFontAttributeName, NSForegroundColorAttributeName, NSImage, NSPasteboard, NSStringDrawing,
    NSView, NSWindow, NSWorkspace,
};
use objc2_foundation::{
    MainThreadMarker, NSArray, NSDictionary, NSPoint, NSRect, NSSize, NSString, NSURL,
};
use std::cell::RefCell;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// The shelf items currently being dragged out. The wheel reads this so a row
/// dropped back onto it acts on the item it already has instead of shelving a
/// second copy — DropAgent's `isShelfDrag`.
static DRAGGING: Mutex<Vec<String>> = Mutex::new(Vec::new());

thread_local! {
    /// The web view whose press a drag took over. It never hears by itself that this press has ended.
    static PRESSED_IN: RefCell<Option<Retained<NSView>>> = const { RefCell::new(None) };
}

/// The page's own view among a window's.
fn web_view(view: &NSView) -> Option<Retained<NSView>> {
    let class = AnyClass::get(c"WKWebView")?;
    if view.isKindOfClass(class) {
        return Some(view.retain());
    }
    view.subviews().iter().find_map(|child| web_view(&child))
}

/// AppKit keeps the release that ends a drag to itself, and WebKit goes on believing that the button is down: the next press
/// would reach the page without its `pointerdown`, and nothing could be picked up with it. WebKit makes one up after the drags it
/// starts itself; this does it for ours. It is given to that view alone, so that the wheel's monitors do not hear it, and outside
/// everything in it: what the page makes of it as a click falls on no row and no control.
fn release_press() {
    let Some(view) = PRESSED_IN.take() else {
        return;
    };
    let (Some(window), Some(mtm)) = (view.window(), MainThreadMarker::new()) else {
        return;
    };
    let time = NSApplication::sharedApplication(mtm)
        .currentEvent()
        .map_or(0.0, |event| event.timestamp());
    let released = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseUp,
        NSPoint::new(-1.0, -1.0),
        NSEventModifierFlags::empty(),
        time,
        window.windowNumber(),
        None,
        0,
        0,
        0.0,
    );
    if let Some(released) = released {
        view.mouseUp(&released);
    }
}

pub fn dragging_item_ids() -> Vec<String> {
    DRAGGING.lock().map(|ids| ids.clone()).unwrap_or_default()
}

pub fn clear_dragging() {
    if let Ok(mut ids) = DRAGGING.lock() {
        ids.clear();
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MolisWorkShelfDragSource"]
    struct ShelfDragSource;

    unsafe impl NSObjectProtocol for ShelfDragSource {}

    unsafe impl NSDraggingSource for ShelfDragSource {
        #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
        fn operation_mask(&self, _session: &NSDraggingSession, _context: isize) -> NSDragOperation {
            NSDragOperation::Copy
        }

        // The drag is over wherever it landed: stop calling the next one ours.
        #[unsafe(method(draggingSession:endedAtPoint:operation:))]
        fn session_ended(
            &self,
            _session: &NSDraggingSession,
            _point: NSPoint,
            _operation: NSDragOperation,
        ) {
            clear_dragging();
            release_press();
        }
    }
);

/// Starts the drag for `paths`. Returns an error the caller can show; a refusal
/// from the drop target is not an error and never reaches here.
///
/// A dragging session may only start on the main thread. A Tauri command is not
/// guaranteed to be there, so hop first and report what the hop itself can tell.
pub fn begin(app: &AppHandle, paths: &[String], item_ids: &[String]) -> Result<(), String> {
    let paths = paths.to_vec();
    let ids = item_ids.to_vec();
    let handle = app.clone();
    let start = move || {
        if let Ok(mut dragging) = DRAGGING.lock() {
            *dragging = ids;
        }
        let result = begin_on_main(&handle, &paths);
        if result.is_err() {
            clear_dragging();
        }
        result
    };
    if MainThreadMarker::new().is_some() {
        return start();
    }
    let (tx, rx) = std::sync::mpsc::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(start());
    })
    .map_err(|error| {
        eprintln!("shelf_drag_macos main-thread dispatch error: {error}");
        text(words::SHELF_COULDNT_START_DRAGGING_FILE_PLEASE).to_string()
    })?;
    rx.recv().map_err(|error| {
        eprintln!("shelf_drag_macos channel error: {error}");
        text(words::SHELF_COULDNT_START_DRAGGING_FILE_PLEASE).to_string()
    })?
}

/// A copied file is a file URL on the system pasteboard, including multi-select.
pub fn copy_files(paths: &[String]) -> Result<(), String> {
    let urls = resolve_plugin_file_urls(&crate::web_service::molis_work_home(), paths)?;
    let board = NSPasteboard::generalPasteboard();
    let before = board.changeCount();
    let _pause = crate::clipboard_watch_macos::pause_scope();
    let result = write_file_urls(&board, &urls);
    let after = board.changeCount();
    if after != before {
        crate::clipboard_watch_macos::acknowledge_change_count(after);
    }
    result
}

#[cfg(test)]
fn copy_files_under_home(
    home: &Path,
    paths: &[String],
    board: &NSPasteboard,
) -> Result<(), String> {
    let urls = resolve_plugin_file_urls(home, paths)?;
    write_file_urls(board, &urls)
}

fn is_space_id(segment: &str) -> bool {
    segment.strip_prefix("space_").is_some_and(|hex| {
        hex.len() == 64
            && hex
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

/// Mirrors `isOwnerFilesSegment` in `packages/storage/src/owner-files.ts` (also excludes hidden `.deleting-*` / `.staging-*`).
fn is_owner_files_segment(segment: &str) -> bool {
    let bytes = segment.as_bytes();
    (1..=128).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-'))
        && !segment.contains("..")
}

/// Matches the Host's canonical `plugin-files/<owner>/` layout across:
/// - `<Home>/plugin-files/<owner>/<file...>` (local Home runtime)
/// - `<Home>/projects/<partition>/plugin-files/<owner>/<file...>` (personal & project partitions)
/// - `<Home>/spaces/<space_id>/[projects/<partition>/]plugin-files/<owner>/<file...>` (logged-in personal account)
/// - `<Home>/teams/<member_space_id>/<team_space_id>/[projects/<partition>/]plugin-files/<owner>/<file...>` (team replica)
fn is_allowed_plugin_file_relative(relative: &Path) -> bool {
    let mut segments = Vec::new();
    for component in relative.components() {
        match component {
            std::path::Component::Normal(part) => {
                let Some(value) = part.to_str() else {
                    return false;
                };
                segments.push(value);
            }
            _ => return false,
        }
    }
    let after_space = match segments.as_slice() {
        ["spaces", space_id, rest @ ..] if is_space_id(space_id) => rest,
        ["teams", member_id, team_id, rest @ ..]
            if is_space_id(member_id) && is_space_id(team_id) =>
        {
            rest
        }
        rest => rest,
    };
    let after_partition = match after_space {
        ["projects", partition_id, rest @ ..] if is_owner_files_segment(partition_id) => rest,
        rest => rest,
    };
    matches!(
        after_partition,
        ["plugin-files", owner, _, ..] if is_owner_files_segment(owner)
    )
}

/// Rejects traversal (`..`), paths outside `home`, and any intermediate or leaf symlink inside `home` (`C-03` / `S-64`).
fn assert_no_symlink_under_home(
    home: &Path,
    home_root: &Path,
    candidate: &Path,
) -> Result<(), String> {
    if candidate
        .components()
        .any(|component| matches!(component, std::path::Component::ParentDir))
    {
        return Err(text(words::SHELF_ONLY_FILES_STORED_IN_PLUGIN).into());
    }
    let (base, relative) = if let Ok(rel) = candidate.strip_prefix(home_root) {
        (home_root, rel)
    } else if let Ok(rel) = candidate.strip_prefix(home) {
        (home, rel)
    } else {
        return Err(text(words::SHELF_ONLY_FILES_STORED_IN_PLUGIN).into());
    };
    let mut cursor = base.to_path_buf();
    for component in relative.components() {
        match component {
            std::path::Component::Normal(part) => {
                cursor.push(part);
                let meta = std::fs::symlink_metadata(&cursor)
                    .map_err(|_| text(words::SHELF_FILE_NO_LONGER_EXISTS))?;
                if meta.file_type().is_symlink() {
                    return Err(text(words::SHELF_ONLY_REGULAR_FILES_STORED_IN).into());
                }
            }
            std::path::Component::CurDir => {}
            _ => return Err(text(words::SHELF_ONLY_FILES_STORED_IN_PLUGIN).into()),
        }
    }
    Ok(())
}

fn resolve_plugin_file_urls(home: &Path, paths: &[String]) -> Result<Vec<Retained<NSURL>>, String> {
    use std::os::unix::fs::MetadataExt;
    let home_root = home
        .canonicalize()
        .map_err(|_| text(words::SHELF_COULDNT_FIND_PLUGIN_FILES_FOLDER))?;
    let mut urls = Vec::new();
    for raw in paths {
        if raw.contains('\0') {
            return Err(text(words::SHELF_ONLY_FILES_STORED_IN_PLUGIN).into());
        }
        let candidate = Path::new(raw);
        assert_no_symlink_under_home(home, &home_root, candidate)?;
        let metadata = std::fs::symlink_metadata(candidate)
            .map_err(|_| text(words::SHELF_FILE_NO_LONGER_EXISTS))?;
        if metadata.file_type().is_symlink() || !metadata.is_file() || metadata.nlink() != 1 {
            return Err(text(words::SHELF_ONLY_REGULAR_FILES_STORED_IN).into());
        }
        let path = candidate
            .canonicalize()
            .map_err(|_| text(words::SHELF_FILE_NO_LONGER_EXISTS))?;
        let Ok(relative) = path.strip_prefix(&home_root) else {
            return Err(text(words::SHELF_ONLY_FILES_STORED_IN_PLUGIN).into());
        };
        if !is_allowed_plugin_file_relative(relative) {
            return Err(text(words::SHELF_ONLY_FILES_STORED_IN_PLUGIN).into());
        }
        urls.push(NSURL::fileURLWithPath(&NSString::from_str(
            &path.to_string_lossy(),
        )));
    }
    if urls.is_empty() {
        return Err(text(words::SHELF_SELECT_FILE_COPY_FIRST).into());
    }
    Ok(urls)
}

fn write_file_urls(board: &NSPasteboard, urls: &[Retained<NSURL>]) -> Result<(), String> {
    board.clearContents();
    let objects = NSArray::from_retained_slice(urls);
    let ok: bool = unsafe { msg_send![board, writeObjects: &*objects] };
    if ok {
        Ok(())
    } else {
        Err(text(words::SHELF_COULDNT_COPY_CLIPBOARD_PLEASE_TRY).into())
    }
}

/// DropAgent's drag ghost is a small chip — mark plus name — not a screenshot
/// of the whole row, so it never covers the window you are dropping into.
// lockFocus/unlockFocus are deprecated in favour of an image with a drawing handler. The chip is a one-shot drag ghost and
// the legacy pair draws it correctly on every supported macOS, so it stays until the drag image is redrawn on purpose.
#[allow(deprecated)]
fn chip_image(icon: &NSImage, name: &str) -> Retained<NSImage> {
    let label = NSString::from_str(name);
    let font = NSFont::systemFontOfSize(12.0);
    let attributes = NSDictionary::from_slices(
        &[unsafe { NSFontAttributeName }, unsafe {
            NSForegroundColorAttributeName
        }],
        &[&*font as &AnyObject, &*text_colour() as &AnyObject],
    );
    let text_size = unsafe { label.sizeWithAttributes(Some(&attributes)) };
    let width: f64 = (34.0 + text_size.width + 12.0).min(260.0);
    let height: f64 = 28.0;
    let image = NSImage::initWithSize(NSImage::alloc(), NSSize::new(width, height));
    unsafe {
        image.lockFocus();
        let body = NSRect::new(
            NSPoint::new(0.5, 0.5),
            NSSize::new(width - 1.0, height - 1.0),
        );
        let path = NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(body, 7.0, 7.0);
        paper_colour().setFill();
        path.fill();
        line_colour().setStroke();
        path.setLineWidth(1.0);
        path.stroke();
        icon.drawInRect_fromRect_operation_fraction(
            NSRect::new(NSPoint::new(8.0, 6.0), NSSize::new(16.0, 16.0)),
            NSRect::ZERO,
            NSCompositingOperation::SourceOver,
            1.0,
        );
        label.drawAtPoint_withAttributes(NSPoint::new(30.0, 6.0), Some(&attributes));
        image.unlockFocus();
    }
    image
}

fn paper_colour() -> Retained<NSColor> {
    dynamic_colour(0.988, 0.988, 0.984, 0.098, 0.098, 0.106)
}

fn line_colour() -> Retained<NSColor> {
    dynamic_colour(0.909, 0.909, 0.902, 0.169, 0.169, 0.184)
}

fn text_colour() -> Retained<NSColor> {
    dynamic_colour(0.161, 0.165, 0.180, 0.914, 0.914, 0.929)
}

/// The chip follows the shelf's own light/dark surface, not the system accent.
fn dynamic_colour(lr: f64, lg: f64, lb: f64, dr: f64, dg: f64, db: f64) -> Retained<NSColor> {
    let dark = NSApplication::sharedApplication(MainThreadMarker::new().unwrap())
        .effectiveAppearance()
        .name()
        .to_string()
        .contains("Dark");
    let (r, g, b) = if dark { (dr, dg, db) } else { (lr, lg, lb) };
    NSColor::colorWithSRGBRed_green_blue_alpha(r, g, b, 1.0)
}

fn begin_on_main(app: &AppHandle, paths: &[String]) -> Result<(), String> {
    let mtm =
        MainThreadMarker::new().ok_or_else(|| text(words::SHELF_DRAGGING_MUST_START_ON_MAIN))?;
    let files: Vec<&Path> = paths
        .iter()
        .map(Path::new)
        .filter(|path| path.exists())
        .collect();
    if files.is_empty() {
        return Err(text(words::SHELF_NO_FILES_AVAILABLE_DRAG_OUT).into());
    }
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| text(words::SHELF_MAIN_WINDOW_ISNT_AVAILABLE))?;
    let ptr = window.ns_window().map_err(|error| {
        eprintln!("shelf_drag_macos ns_window error: {error}");
        text(words::SHELF_COULDNT_ACCESS_APP_WINDOW_PLEASE).to_string()
    })?;
    let ns_window = unsafe { &*(ptr as *const NSWindow) };
    let view: Retained<NSView> = ns_window
        .contentView()
        .ok_or_else(|| text(words::SHELF_WINDOW_ISNT_READY_YET_PLEASE))?;
    let event: Retained<NSEvent> = NSApplication::sharedApplication(mtm)
        .currentEvent()
        .ok_or_else(|| text(words::SHELF_CLICK_DRAG_FILE_AGAIN_START))?;

    let workspace = NSWorkspace::sharedWorkspace();
    let mut items: Vec<Retained<NSDraggingItem>> = Vec::new();
    for (index, file) in files.iter().enumerate() {
        let path = NSString::from_str(&file.to_string_lossy());
        let url = NSURL::fileURLWithPath(&path);
        let item: Retained<NSDraggingItem> = unsafe {
            let allocated: Allocated<NSDraggingItem> = NSDraggingItem::alloc();
            msg_send![allocated, initWithPasteboardWriter: &*url]
        };
        let icon: Retained<NSImage> = workspace.iconForFile(&path);
        let name = file
            .file_name()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_default();
        let chip = chip_image(&icon, &name);
        let size = chip.size();
        let origin = event.locationInWindow();
        let frame = NSRect::new(
            NSPoint::new(
                origin.x - 18.0 + (index as f64 * 6.0),
                origin.y - size.height / 2.0 - (index as f64 * 6.0),
            ),
            size,
        );
        unsafe {
            item.setDraggingFrame_contents(frame, Some(&*chip));
        }
        items.push(item);
    }

    let source = ShelfDragSource::alloc(mtm);
    let source: Retained<ShelfDragSource> = unsafe { msg_send![source, init] };
    let array = NSArray::from_retained_slice(&items);
    // The page asks as the pointer leaves the window, and is answered a moment later: whoever has let go by then drags nothing.
    if !crate::drop_wheel_macos::mouse_button_down() {
        return Err(text(words::SHELF_CLICK_DRAG_FILE_AGAIN_START).into());
    }
    PRESSED_IN.set(web_view(&view));
    unsafe {
        let _: Retained<NSDraggingSession> = msg_send![
            &*view,
            beginDraggingSessionWithItems: &*array,
            event: &*event,
            source: &*source,
        ];
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2::rc::autoreleasepool;
    use objc2_foundation::ns_string;

    #[test]
    fn shelf_file_copy_round_trips_multiple_named_pasteboard_urls() {
        autoreleasepool(|_| {
            // A unique named board exercises AppKit without touching the user's clipboard.
            let board = NSPasteboard::pasteboardWithUniqueName();
            let paths = [
                "/tmp/shelf-copy-test/first report.txt",
                "/tmp/shelf-copy-test/中文材料/第二份 #1.md",
            ];
            let urls: Vec<_> = paths
                .iter()
                .map(|path| NSURL::fileURLWithPath(&NSString::from_str(path)))
                .collect();

            write_file_urls(&board, &urls).expect("copy both file URLs");

            let entries = board.pasteboardItems().expect("file URL pasteboard items");
            let actual: Vec<_> = entries
                .iter()
                .map(|entry| {
                    let encoded = entry
                        .stringForType(ns_string!("public.file-url"))
                        .expect("every copied file has a file URL");
                    let url = NSURL::URLWithString(&encoded).expect("valid encoded file URL");
                    assert!(url.isFileURL());
                    url.path().expect("file URL path").to_string()
                })
                .collect();
            assert_eq!(actual, paths);

            // A later copy replaces the previous multi-selection, rather than appending it.
            write_file_urls(&board, &urls[1..]).expect("replace file copy");
            assert_eq!(board.pasteboardItems().unwrap().len(), 1);
            board.clearContents();
        });
    }

    #[test]
    fn copy_files_enforces_plugin_files_root_and_rejects_outside_and_symlinks() {
        use std::os::unix::fs::symlink;
        use std::time::{SystemTime, UNIX_EPOCH};

        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base = std::env::temp_dir().join(format!(
            "molis-copy-plugin-files-{}-{stamp}",
            std::process::id()
        ));
        let home = base.join("home");
        let plugin_dir = home.join("plugin-files").join("plugin-uuid-1");
        let legacy_shelf = home.join("shelf");
        let outside_dir = base.join("outside");
        std::fs::create_dir_all(&plugin_dir).unwrap();
        std::fs::create_dir_all(&legacy_shelf).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let valid_file = plugin_dir.join("report.txt");
        let legacy_file = legacy_shelf.join("old.txt");
        let outside_file = outside_dir.join("secret.txt");
        let symlink_leaf = plugin_dir.join("escape-leaf.txt");
        let symlink_dir = plugin_dir.join("escape-dir");
        std::fs::write(&valid_file, b"ok").unwrap();
        std::fs::write(&legacy_file, b"old").unwrap();
        std::fs::write(&outside_file, b"outside").unwrap();
        symlink(&outside_file, &symlink_leaf).unwrap();
        symlink(&outside_dir, &symlink_dir).unwrap();

        autoreleasepool(|_| {
            let board = NSPasteboard::pasteboardWithUniqueName();
            let valid_str = valid_file.to_string_lossy().into_owned();
            copy_files_under_home(&home, std::slice::from_ref(&valid_str), &board)
                .expect("file inside <home>/plugin-files copies cleanly");
            let entries = board.pasteboardItems().expect("copied pasteboard entry");
            assert_eq!(entries.len(), 1);
            let encoded = entries
                .objectAtIndex(0)
                .stringForType(ns_string!("public.file-url"))
                .expect("file url");
            let copied_path = NSURL::URLWithString(&encoded)
                .unwrap()
                .path()
                .unwrap()
                .to_string();
            assert_eq!(
                copied_path,
                valid_file.canonicalize().unwrap().to_string_lossy()
            );

            // Empty selection is refused.
            assert!(copy_files_under_home(&home, &[], &board).is_err());
            // Legacy `<home>/shelf` path is refused.
            assert!(copy_files_under_home(
                &home,
                &[legacy_file.to_string_lossy().into_owned()],
                &board,
            )
            .is_err());
            // File outside `<home>/plugin-files` is refused.
            assert!(copy_files_under_home(
                &home,
                &[outside_file.to_string_lossy().into_owned()],
                &board,
            )
            .is_err());
            // `../` traversal out of `<home>/plugin-files` is refused.
            let traversal = plugin_dir
                .join("../../shelf/old.txt")
                .to_string_lossy()
                .into_owned();
            assert!(copy_files_under_home(&home, &[traversal], &board).is_err());
            // Leaf symlink pointing outside is refused.
            assert!(copy_files_under_home(
                &home,
                &[symlink_leaf.to_string_lossy().into_owned()],
                &board,
            )
            .is_err());
            // File reached through a directory symlink pointing outside is refused.
            assert!(copy_files_under_home(
                &home,
                &[symlink_dir
                    .join("secret.txt")
                    .to_string_lossy()
                    .into_owned()],
                &board,
            )
            .is_err());

            board.clearContents();
        });
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn p1_13_copy_files_resolves_project_personal_account_and_team_plugin_files_while_blocking_escapes(
    ) {
        use std::os::unix::fs::symlink;
        use std::time::{SystemTime, UNIX_EPOCH};

        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let base =
            std::env::temp_dir().join(format!("molis-p1-13-copy-{}-{stamp}", std::process::id()));
        let home = base.join("home");
        let outside = base.join("outside");
        let space_a = format!("space_{}", "a".repeat(64));
        let space_b = format!("space_{}", "b".repeat(64));

        // Note: `<home>/plugin-files` is intentionally NOT created to verify project/account spaces
        // still succeed when the root-level Home `plugin-files` folder does not exist yet.
        let project_file = home
            .join("projects")
            .join("prj_alpha")
            .join("plugin-files")
            .join("plugin-uuid-1")
            .join("nested")
            .join("deliverable.pdf");
        let personal_project_file = home
            .join("projects")
            .join("personal")
            .join("plugin-files")
            .join("plugin-uuid-2")
            .join("note.md");
        let account_home_file = home
            .join("spaces")
            .join(&space_a)
            .join("plugin-files")
            .join("system.shelf")
            .join("items")
            .join("clip.txt");
        let account_project_file = home
            .join("spaces")
            .join(&space_a)
            .join("projects")
            .join("prj_beta")
            .join("plugin-files")
            .join("plugin-uuid-3")
            .join("draft.md");
        let team_home_file = home
            .join("teams")
            .join(&space_a)
            .join(&space_b)
            .join("plugin-files")
            .join("plugin-uuid-4")
            .join("brief.md");
        let team_project_file = home
            .join("teams")
            .join(&space_a)
            .join(&space_b)
            .join("projects")
            .join("prj_team")
            .join("plugin-files")
            .join("plugin-uuid-5")
            .join("spec.md");

        let valid_files = [
            &project_file,
            &personal_project_file,
            &account_home_file,
            &account_project_file,
            &team_home_file,
            &team_project_file,
        ];
        for file in valid_files {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, b"ok").unwrap();
        }

        // Disallowed files inside `<Home>`: tokens, DBs, staging/deleting partitions, invalid space IDs,
        // cross-plugin symlinks, and hardlinks.
        let control_token = home.join("config").join("web-control-token");
        let project_db = home
            .join("projects")
            .join("prj_alpha")
            .join("molis-work.db");
        let space_db = home.join("spaces").join(&space_a).join("home.db");
        let deleting_partition_file = home
            .join("projects")
            .join(".deleting-prj_alpha-uuid")
            .join("plugin-files")
            .join("plugin-uuid-1")
            .join("leaked.txt");
        let bad_space_file = home
            .join("spaces")
            .join("not-a-valid-space-id")
            .join("plugin-files")
            .join("plugin-uuid-1")
            .join("leaked.txt");
        for file in [
            &control_token,
            &project_db,
            &space_db,
            &deleting_partition_file,
            &bad_space_file,
        ] {
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, b"secret").unwrap();
        }

        std::fs::create_dir_all(&outside).unwrap();
        let outside_secret = outside.join("secret.txt");
        std::fs::write(&outside_secret, b"outside").unwrap();
        let hardlink_file = project_file.parent().unwrap().join("hardlink.txt");
        std::fs::hard_link(&outside_secret, &hardlink_file).unwrap();

        let cross_plugin_symlink_dir = project_file.parent().unwrap().join("cross-link");
        symlink(
            personal_project_file.parent().unwrap(),
            &cross_plugin_symlink_dir,
        )
        .unwrap();
        let symlinked_plugin_files_root = home.join("projects").join("prj_sym");
        std::fs::create_dir_all(&symlinked_plugin_files_root).unwrap();
        symlink(
            home.join("projects").join("prj_alpha").join("plugin-files"),
            symlinked_plugin_files_root.join("plugin-files"),
        )
        .unwrap();

        autoreleasepool(|_| {
            let board = NSPasteboard::pasteboardWithUniqueName();
            let valid_strings: Vec<String> = valid_files
                .iter()
                .map(|file| file.to_string_lossy().into_owned())
                .collect();
            copy_files_under_home(&home, &valid_strings, &board)
                .expect("project, personal, account, and team plugin-files must copy cleanly");
            assert_eq!(board.pasteboardItems().unwrap().len(), valid_files.len());

            // Canonical paths (as returned by `page_files::plugin_page_files`) also succeed.
            let canonical_project = project_file
                .canonicalize()
                .unwrap()
                .to_string_lossy()
                .into_owned();
            copy_files_under_home(&home, &[canonical_project], &board)
                .expect("canonical project plugin-file must copy cleanly");

            for rejected in [
                control_token.to_string_lossy().into_owned(),
                project_db.to_string_lossy().into_owned(),
                space_db.to_string_lossy().into_owned(),
                deleting_partition_file.to_string_lossy().into_owned(),
                bad_space_file.to_string_lossy().into_owned(),
                hardlink_file.to_string_lossy().into_owned(),
                cross_plugin_symlink_dir
                    .join("note.md")
                    .to_string_lossy()
                    .into_owned(),
                symlinked_plugin_files_root
                    .join("plugin-files")
                    .join("plugin-uuid-1")
                    .join("nested")
                    .join("deliverable.pdf")
                    .to_string_lossy()
                    .into_owned(),
                project_file
                    .parent()
                    .unwrap()
                    .join("../../../../config/web-control-token")
                    .to_string_lossy()
                    .into_owned(),
            ] {
                assert!(
                    copy_files_under_home(&home, std::slice::from_ref(&rejected), &board).is_err(),
                    "disallowed path must be rejected: {rejected}"
                );
            }

            board.clearContents();
        });
        let _ = std::fs::remove_dir_all(&base);
    }
}
