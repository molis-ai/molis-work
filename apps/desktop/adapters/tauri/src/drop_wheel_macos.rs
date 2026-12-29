//! The edge wheel on screen: the panel and its drawing, the drag monitors that open it, drops on the menu bar icon and on the
//! open Shelf, and what each place does with a drop. Where it opens and what is under the pointer is in `drop_wheel`.

use crate::drop_wheel::{
    self, sector_at, window_origin, window_size, Area, Destination, DropWheelSession,
    MouseUpOutcome, PanelBox, Place, Point, WheelFrame, CONCEAL_DURATION, REVEAL_DELAY,
    REVEAL_FADE,
};
use crate::drop_wheel_drawing_macos;
use crate::hand_over::{self, Carried, Handed, Made};
use crate::native_card_macos::{self, Button, Card};
use crate::native_language::{text, text_with, tones, wheel_words, words, Tones};
use crate::shelf_http;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadOnly, Message};
use objc2_app_kit::{
    NSAnimatablePropertyContainer, NSAnimationContext, NSAttributedStringAppKitDocumentFormats,
    NSColor, NSDragOperation, NSDraggingInfo, NSEvent, NSEventMask, NSEventType, NSPanel,
    NSPasteboard, NSScreen, NSShadow, NSView, NSViewLayerContentsRedrawPolicy, NSWindow,
    NSWindowAnimationBehavior, NSWindowCollectionBehavior, NSWindowSharingType, NSWindowStyleMask,
    NSWorkspace,
};
use objc2_foundation::{
    ns_string, MainThreadMarker, NSArray, NSAttributedString, NSObjectProtocol, NSPoint, NSRect,
    NSSize, NSString, NSURL,
};
use objc2_quartz_core::CAMediaTimingFunction;
use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::ptr::{self, NonNull};
use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Position, Rect, Size};

const DRAG_BOARD: &str = "Apple CFPasteboard drag";
const TRAY_ID: &str = "molis-work-status";

// Shelf's side tab, checked when it was reported (`drop_wheel::reported_panel`); `None` while it is not showing.
static SHELF_PANEL: Mutex<Option<PanelBox>> = Mutex::new(None);
static HOST: AtomicPtr<Host> = AtomicPtr::new(ptr::null_mut());
static REVEAL_GEN: AtomicU64 = AtomicU64::new(0);
static WATCHDOG_GEN: AtomicU64 = AtomicU64::new(0);
static CATCHER: AtomicBool = AtomicBool::new(false);
static FADE_GEN: AtomicU64 = AtomicU64::new(0);
// A wheel and its drag preview always use the same resolved skin and theme.
static SHELF_TONES: Mutex<Option<&'static Tones>> = Mutex::new(None);
// The page counts in CSS pixels, the screen in points; this is how many points one pixel is (the bits of an `f64`).
static PAGE_ZOOM: AtomicU64 = AtomicU64::new(1.0_f64.to_bits());

struct Host {
    session: Mutex<DropWheelSession>,
    snapshot: Mutex<Cargo>,
    panel: Retained<DropWheelPanel>,
    view: Retained<DropWheelView>,
    app: AppHandle,
    /// The space the main window showed when the drag began.
    space: Mutex<Option<String>>,
    consumed_change: Mutex<isize>,
    _monitors: Vec<Retained<AnyObject>>,
}

#[derive(Clone, Debug, Default)]
struct Cargo {
    files: Vec<PathBuf>,
    text: Option<String>,
    url: Option<String>,
    types: Vec<String>,
    image: Option<(std::sync::Arc<Vec<u8>>, &'static str)>,
}

impl Cargo {
    fn has_content(&self) -> bool {
        self.has_file()
            || self
                .text
                .as_ref()
                .is_some_and(|value| !value.trim().is_empty())
            || self
                .url
                .as_ref()
                .is_some_and(|value| !value.trim().is_empty())
    }

    /// What a flight onto the Shelf is labelled with; the page cuts it to length.
    fn name(&self) -> String {
        let file = self.files.first().and_then(|path| path.file_name());
        file.map(|name| name.to_string_lossy().into_owned())
            .or_else(|| self.words().map(str::to_owned))
            .unwrap_or_default()
    }

    fn has_file(&self) -> bool {
        !self.files.is_empty() || self.image.is_some()
    }

    /// A row dragged off the Shelf is its file, whatever its words are.
    fn carried(&self) -> Carried {
        if self.has_file()
            || self.words().is_none()
            || !crate::shelf_drag_macos::dragging_item_ids().is_empty()
        {
            Carried::Files
        } else {
            Carried::Words
        }
    }

    fn is_http_url(&self) -> bool {
        self.url
            .as_deref()
            .or(self.text.as_deref())
            .is_some_and(|value| {
                let trimmed = value.trim();
                trimmed.starts_with("http://") || trimmed.starts_with("https://")
            })
    }

    /// What a drop without a file says: the address of a page or link, or the words themselves. Browser drags can include a
    /// page title as text beside the actual URL.
    fn words(&self) -> Option<&str> {
        self.url
            .as_deref()
            .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
            .or(self.text.as_deref())
            .map(str::trim)
            .filter(|words| !words.is_empty())
    }

    fn has_cargo(&self) -> bool {
        drop_wheel::has_drag_cargo(
            &self.types.iter().map(String::as_str).collect::<Vec<_>>(),
            self.has_file(),
            self.text
                .as_ref()
                .is_some_and(|value| !value.trim().is_empty()),
            self.is_http_url(),
        )
    }
}

struct WheelIvars {
    destinations: RefCell<Vec<Destination>>,
    hot: Cell<Option<usize>>,
}

define_class!(
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[name = "MolisWorkDropWheelView"]
    #[ivars = WheelIvars]
    struct DropWheelView;

    unsafe impl NSObjectProtocol for DropWheelView {}

    impl DropWheelView {
        #[unsafe(method(isOpaque))]
        fn is_opaque(&self) -> bool {
            false
        }

        #[unsafe(method_id(hitTest:))]
        fn hit_test(&self, point: NSPoint) -> Option<Retained<NSView>> {
            self.sector(Point::new(point.x, point.y))
                .map(|_| Retained::into_super(self.retain()))
        }

        #[unsafe(method(drawRect:))]
        fn draw_rect(&self, _dirty: NSRect) {
            let WheelIvars { destinations, hot } = self.ivars();
            drop_wheel_drawing_macos::draw(
                &destinations.borrow(),
                self.center(),
                hot.get(),
                shelf_tones(),
            );
        }

        #[unsafe(method(draggingEntered:))]
        fn dragging_entered(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> NSDragOperation {
            drag_operation(self, sender)
        }

        #[unsafe(method(draggingUpdated:))]
        fn dragging_updated(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> NSDragOperation {
            drag_operation(self, sender)
        }

        #[unsafe(method(draggingExited:))]
        fn dragging_exited(&self, _sender: Option<&ProtocolObject<dyn NSDraggingInfo>>) {
            self.set_hot(None);
        }

        #[unsafe(method(prepareForDragOperation:))]
        fn prepare_for_drag(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> Bool {
            Bool::from(drag_operation(self, sender) == NSDragOperation::Copy)
        }

        #[unsafe(method(performDragOperation:))]
        fn perform_drag(&self, sender: &ProtocolObject<dyn NSDraggingInfo>) -> Bool {
            let sector = self.sector(drop_point(self, sender));
            let destination =
                sector.and_then(|index| self.ivars().destinations.borrow().get(index).cloned());
            Bool::from(destination.is_some_and(admit_now))
        }

        #[unsafe(method(draggingEnded:))]
        fn dragging_ended(&self, _sender: &ProtocolObject<dyn NSDraggingInfo>) {
            finish_from_mouse_up();
        }
    }
);

define_class!(
    #[unsafe(super(NSPanel))]
    #[thread_kind = MainThreadOnly]
    #[name = "MolisWorkDropWheelPanel"]
    struct DropWheelPanel;

    unsafe impl NSObjectProtocol for DropWheelPanel {}

    impl DropWheelPanel {
        // macOS brings forward the window a drag rests on. One that can take the keyboard comes forward alone; any other brings
        // its app, and Molis would come up over the app the drag is from.
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> bool {
            true
        }
    }
);

impl DropWheelPanel {
    fn new(mtm: MainThreadMarker, frame: NSRect) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(());
        unsafe {
            msg_send![
                super(this),
                initWithContentRect: frame,
                styleMask: NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
                backing: objc2_app_kit::NSBackingStoreType::Buffered,
                defer: false,
            ]
        }
    }
}

impl DropWheelView {
    fn new(mtm: MainThreadMarker, frame: NSRect) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(WheelIvars {
            destinations: RefCell::new(Vec::new()),
            hot: Cell::new(None),
        });
        let view: Retained<Self> = unsafe { msg_send![super(this), initWithFrame: frame] };
        view.setWantsLayer(true);
        view.setLayerContentsRedrawPolicy(NSViewLayerContentsRedrawPolicy::OnSetNeedsDisplay);
        if let Some(layer) = view.layer() {
            layer.setOpaque(false);
            layer.setBackgroundColor(Some(&NSColor::clearColor().CGColor()));
        }
        // One shadow for the ring and its caption, cast by what is drawn: over a white window it is their only edge. It is the
        // view's own, since AppKit writes that over whatever the layer was given.
        let shadow = NSShadow::new();
        shadow.setShadowColor(Some(&NSColor::blackColor().colorWithAlphaComponent(0.18)));
        shadow.setShadowBlurRadius(22.0);
        shadow.setShadowOffset(NSSize::new(0.0, -6.0));
        view.setShadow(Some(&shadow));
        view
    }

    /// The middle of the edge the ring stands on, in the view's own coordinates.
    fn center(&self) -> Point {
        let size = self.bounds().size;
        Point::new(size.width, size.height / 2.0)
    }

    fn sector(&self, point: Point) -> Option<usize> {
        sector_at(
            point,
            self.center(),
            self.ivars().destinations.borrow().len(),
        )
    }

    fn show_destinations(&self, destinations: &[Destination]) {
        let mut shown = self.ivars().destinations.borrow_mut();
        if *shown != destinations {
            *shown = destinations.to_vec();
            self.setNeedsDisplay(true);
        }
    }

    fn set_hot(&self, hot: Option<usize>) {
        if self.ivars().hot.replace(hot) != hot {
            self.setNeedsDisplay(true);
        }
    }
}

pub fn set_shelf_surface(
    panel: Option<PanelBox>,
    language: Option<&str>,
    theme: Option<&str>,
    skin: Option<&str>,
) {
    if let (Some(theme), Ok(mut current)) = (theme, SHELF_TONES.lock()) {
        *current = Some(tones(skin, theme == "dark"));
    }
    if let Ok(mut shown) = SHELF_PANEL.lock() {
        *shown = drop_wheel::reported_panel(panel);
    }
    if let Some(language) = language {
        crate::native_language::note_surface_language(language);
        refresh_labels();
    }
    // Have the places of the space it shows at hand before the next drag.
    if let Some(space) = host().and_then(|host| main_space(&host.app)) {
        hand_over::prepare(space);
    }
}

pub fn note_page_zoom(zoom: f64) {
    PAGE_ZOOM.store(zoom.to_bits(), Ordering::SeqCst);
}

fn page_zoom() -> f64 {
    f64::from_bits(PAGE_ZOOM.load(Ordering::SeqCst))
}

pub fn refresh_labels() {
    let Some(current) = host() else {
        return;
    };
    let app = current.app.clone();
    let _ = app.run_on_main_thread(|| {
        if let Some(live) = host() {
            live.view.setNeedsDisplay(true);
        }
    });
}

pub fn is_shelf_surface() -> bool {
    shelf_panel().is_some()
}

pub(crate) fn shelf_panel() -> Option<PanelBox> {
    SHELF_PANEL.lock().ok().and_then(|shown| *shown)
}

pub fn install(app: &AppHandle) -> Result<(), String> {
    let mtm = MainThreadMarker::new()
        .ok_or_else(|| text(words::SHELF_DROP_WHEEL_MUST_INITIALIZED_ON).to_string())?;
    let (width, height) = window_size();
    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(width, height));
    let view = DropWheelView::new(mtm, frame);
    view.registerForDraggedTypes(&NSArray::from_slice(&[
        ns_string!("public.file-url"),
        ns_string!("public.utf8-plain-text"),
        ns_string!("public.url"),
        ns_string!("NSFilenamesPboardType"),
        ns_string!("public.item"),
        ns_string!("WebURLsWithTitlesPboardType"),
        ns_string!("com.apple.pasteboard.promised-file-url"),
    ]));

    let panel = DropWheelPanel::new(mtm, frame);
    panel.setOpaque(false);
    panel.setBackgroundColor(Some(&NSColor::clearColor()));
    panel.setFloatingPanel(true);
    panel.setHidesOnDeactivate(false);
    panel.setBecomesKeyOnlyIfNeeded(true);
    panel.setWorksWhenModal(true);
    panel.setSharingType(NSWindowSharingType::ReadOnly);
    unsafe {
        let _: () = msg_send![&panel, setLevel: 33isize];
    }
    panel.setHasShadow(false);
    panel.setIgnoresMouseEvents(false);
    panel.setMovable(false);
    panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    let as_view = Retained::into_super(view.clone());
    panel.setContentView(Some(&as_view));
    panel.orderOut(None::<&AnyObject>);

    let mut monitors = Vec::new();
    let global = RcBlock::new(|event: NonNull<NSEvent>| {
        handle_event(unsafe { event.as_ref() });
    });
    if let Some(token) = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
        NSEventMask::LeftMouseDragged.union(NSEventMask::LeftMouseUp),
        &global,
    ) {
        monitors.push(token);
    }
    let local = RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
        handle_event(unsafe { event.as_ref() });
        event.as_ptr()
    });
    if let Some(token) = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::LeftMouseDragged.union(NSEventMask::LeftMouseUp),
            &local,
        )
    } {
        monitors.push(token);
    }

    let host = Box::leak(Box::new(Host {
        session: Mutex::new(DropWheelSession::default()),
        snapshot: Mutex::new(Cargo::default()),
        panel,
        view,
        app: app.clone(),
        space: Mutex::new(None),
        consumed_change: Mutex::new(-1),
        _monitors: monitors,
    }));
    HOST.store(host as *mut Host, Ordering::SeqCst);
    let _ = EdgePlacementConsume::clear_drag_board(false);
    Ok(())
}

struct EdgePlacementConsume;

impl EdgePlacementConsume {
    fn clear_drag_board(clear_cargo: bool) -> isize {
        let Some(board) = drag_board() else {
            return -1;
        };
        if clear_cargo {
            let _ = board.clearContents();
        }
        let count = board.changeCount();
        if let Some(host) = host() {
            if let Ok(mut stored) = host.consumed_change.lock() {
                *stored = count;
            }
        }
        count
    }
}

fn host() -> Option<&'static Host> {
    let ptr = HOST.load(Ordering::SeqCst);
    if ptr.is_null() {
        None
    } else {
        Some(unsafe { &*ptr })
    }
}

fn handle_event(event: &NSEvent) {
    match event.r#type() {
        NSEventType::LeftMouseDragged => on_drag(),
        NSEventType::LeftMouseUp => finish_from_mouse_up(),
        _ => {}
    }
}

fn on_drag() {
    let Some(host) = host() else {
        return;
    };
    // Appearance can turn the wheel off; the menu bar icon and the panel still take drops.
    let show_wheel = shelf_http::drop_wheel_enabled();
    let mouse = mouse_point();
    let now = Instant::now();
    let live = read_cargo();
    let consumed = host
        .consumed_change
        .lock()
        .ok()
        .map(|value| *value)
        .unwrap_or(-1);
    let change = drag_board().map(|board| board.changeCount()).unwrap_or(-1);
    let has_payload = drop_wheel::new_drag_has_payload(change, consumed, live.has_cargo());
    let mut session = match host.session.lock() {
        Ok(session) => session,
        Err(_) => return,
    };
    session.show_wheel = show_wheel;
    let starting = !session.is_dragging();
    if starting && !has_payload {
        drop(session);
        if CATCHER.load(Ordering::SeqCst) {
            disarm(host);
        }
        return;
    }
    if live.has_content() {
        if let Ok(mut snapshot) = host.snapshot.lock() {
            *snapshot = live.clone();
        }
    }
    let Some(area) = area_under(mouse) else {
        return;
    };
    if let Ok(mut space) = host.space.lock() {
        if starting {
            *space = main_space(&host.app);
            if let Some(space) = space.clone() {
                hand_over::refresh(space);
            }
        }
        let places = space
            .as_deref()
            .map(|space| hand_over::places(space, live.carried()));
        session.offer(&places.unwrap_or_default());
    }
    let over_panel = over_shelf_panel(&host.app, mouse);
    let frame = session.on_drag(mouse, now, has_payload, over_panel, area);
    if matches!(frame, WheelFrame::Visible { .. }) {
        host.view.show_destinations(session.destinations());
    }
    drop(session);
    if frame == WheelFrame::Arming {
        schedule_reveal(host.app.clone());
    }
    poke_watchdog(host.app.clone());
    apply_frame(host, frame);
}

fn release_destination(
    session: &mut DropWheelSession,
    mouse: Point,
    over_panel: bool,
    over_tray: bool,
    has_content: bool,
) -> Option<Destination> {
    let already = session.already_admitted();
    match session.on_up(mouse, over_panel) {
        MouseUpOutcome::Admit(destination) => Some(destination),
        // A normal click can still see a previous drag on the pasteboard.
        MouseUpOutcome::Hide if over_tray && has_content && !already => Some(Destination::Shelf),
        _ => None,
    }
}

fn finish_from_mouse_up() {
    REVEAL_GEN.fetch_add(1, Ordering::SeqCst);
    WATCHDOG_GEN.fetch_add(1, Ordering::SeqCst);
    let Some(host) = host() else {
        return;
    };
    let mouse = mouse_point();
    let live = read_cargo();
    let snapshot = host
        .snapshot
        .lock()
        .ok()
        .map(|value| value.clone())
        .unwrap_or_default();
    let cargo = if live.has_content() {
        live
    } else {
        snapshot.clone()
    };
    let over_panel = over_shelf_panel(&host.app, mouse);
    let over_tray = tray_contains(&host.app, mouse);
    let mut session = match host.session.lock() {
        Ok(session) => session,
        Err(_) => return,
    };
    let destination = release_destination(
        &mut session,
        mouse,
        over_panel,
        over_tray,
        cargo.has_content(),
    );
    drop(session);
    disarm(host);
    let admitted = destination.is_some();
    if let Some(destination) = destination {
        spawn_admit(host, destination, cargo);
    }
    EdgePlacementConsume::clear_drag_board(admitted);
    if let Ok(mut snapshot) = host.snapshot.lock() {
        *snapshot = Cargo::default();
    }
}

fn admit_now(destination: Destination) -> bool {
    let Some(host) = host() else {
        return false;
    };
    {
        let mut session = match host.session.lock() {
            Ok(session) => session,
            Err(_) => return false,
        };
        if session.already_admitted() {
            return true;
        }
        session.mark_admitted();
    }
    let live = read_cargo();
    let snapshot = host
        .snapshot
        .lock()
        .ok()
        .map(|value| value.clone())
        .unwrap_or_default();
    let cargo = if live.has_content() { live } else { snapshot };
    if !cargo.has_content() {
        return false;
    }
    spawn_admit(host, destination, cargo);
    true
}

fn spawn_admit(host: &Host, destination: Destination, cargo: Cargo) {
    // A row dragged off the shelf is already there: hand it on, never copy it twice.
    let staged = crate::shelf_drag_macos::dragging_item_ids();
    let app = host.app.clone();
    let from = content_point(&app, mouse_point());
    thread::spawn(move || deliver(&app, destination, &cargo, staged, from));
}

/// Puts a drop where it was let go. Runs on a worker; only `on_main` touches AppKit and the window.
fn deliver(
    app: &AppHandle,
    destination: Destination,
    cargo: &Cargo,
    staged: Vec<String>,
    from: Option<Point>,
) {
    let dropped = staged.is_empty();
    let mut named = Vec::new();
    // Without the workbench on screen (it is still starting, or could not) there is no message box: keep the drop.
    let capture = matches!(destination, Destination::Shelf | Destination::More);
    let destination = if destination == Destination::Assistant && main_space(app).is_none() {
        Destination::Shelf
    } else {
        destination
    };
    if let (Destination::Plugin(place), true, Some(words)) =
        (&destination, dropped && !cargo.has_file(), cargo.words())
    {
        let made = vec![hand_over::hand_over(place, &Handed::Words(words))];
        let place = place.clone();
        return on_main(app, move |app| {
            show_made(app, place, made, &[], (false, 0), None)
        });
    }
    if destination == Destination::Assistant && dropped && !cargo.has_file() {
        if let Some(words) = cargo.words() {
            // Words need no copy: they go straight into the message box.
            let words = serde_json::json!({ "text": words });
            return on_main(app, move |app| tell_assistant(app, &words));
        }
    }
    let (ids, problem) = if dropped {
        let (ids, feedback) = match &destination {
            Destination::Plugin(place) if place.name_only => admit_named(cargo, &mut named),
            _ => admit_cargo(cargo, capture),
        };
        let mut problem = None;
        feedback.notify(|message, _, _, _| problem = Some(message.to_string()));
        (ids, problem)
    } else {
        (staged, None)
    };
    if ids.is_empty() {
        let problem = problem.unwrap_or_default();
        return on_main(app, move |_| show_failure(problem));
    }
    let to_shelf = matches!(destination, Destination::Shelf | Destination::More);
    let flight = from.filter(|_| dropped && to_shelf);
    refresh_shelf(app, &ids, flight.map(|from| (from, cargo.name())));
    match destination {
        Destination::Shelf if !dropped => {}
        Destination::Shelf => on_main(app, move |app| show_kept(app, ids, problem)),
        Destination::Plugin(place) => {
            // The file stays on the Shelf, where what was made of it finds it again.
            let made = hand_over::hand_over_files(&place, &ids);
            // A row that is only a name was made for this place. Where the place did not take it, left there it would pass for a copy.
            let unwanted: Vec<_> = made
                .iter()
                .zip(&ids)
                .filter(|(answer, id)| answer.is_err() && named.contains(id))
                .map(|(_, id)| id.clone())
                .collect();
            let (gone, cleanup_error) = take_back(app, &unwanted);
            let problem = match (problem, cleanup_error) {
                (Some(first), Some(last)) => Some(format!("{first}\n{last}")),
                (issue, cleanup) => issue.or(cleanup),
            };
            on_main(app, move |app| {
                show_made(app, place, made, &ids, (dropped, gone), problem)
            });
        }
        Destination::Assistant => {
            // The Shelf is how the shell hands a file's bytes to the page. A copy made only for that leaves it again, except a
            // picture dragged as bytes: the Shelf then has the only one there is.
            let transit = dropped && cargo.image.is_none();
            let items = serde_json::json!({ "item_ids": ids, "transit": transit });
            on_main(app, move |app| {
                tell_assistant(app, &items);
                if let Some(problem) = problem {
                    show_failure(problem);
                }
            });
        }
        Destination::More => on_main(app, move |app| {
            if let Some(window) = app.get_webview_window("main") {
                crate::shelf_hotkeys_macos::show_shelf(&window);
            }
            refresh_shelf(app, &ids, None);
            if let Some(problem) = problem {
                show_failure(problem);
            }
        }),
    }
}

fn on_main(app: &AppHandle, work: impl FnOnce(&AppHandle) + Send + 'static) {
    let owned = app.clone();
    if let Err(error) = app.run_on_main_thread(move || work(&owned)) {
        eprintln!("drop_wheel_macos::on_main: {error}");
    }
}

/// 「放进了「置物架」」, where the person still is: the main window stays as it was.
fn show_kept(app: &AppHandle, ids: Vec<String>, problem: Option<String>) {
    let app = app.clone();
    let undo: Work = Box::new(move || {
        if let (_, Some(problem)) = take_back(&app, &ids) {
            on_main(&app, move |_| show_failure(problem));
        }
    });
    show_done(&wheel_words(&Destination::Shelf).0, problem, Some(undo));
}

type Work = Box<dyn FnOnce() + Send>;

/// 「放进了「…」」 with what did not make it, and 撤销, which runs on a worker.
fn show_done(place: &str, problem: Option<String>, undo: Option<Work>) {
    let undo = undo.map(|undo| Button {
        title: text(words::SHELF_DROP_UNDO).to_string(),
        press: Box::new(move || {
            thread::spawn(undo);
        }),
    });
    native_card_macos::show(Card {
        title: text_with(words::SHELF_DROPPED_INTO, &[("place", place)]),
        body: problem.unwrap_or_default(),
        buttons: undo.into_iter().collect(),
        passing: true,
    });
}

/// What became of a drop on a plugin's place. `ids` are the files on the Shelf, `dropped` when this drop put them there and `gone` how many
/// of them left again; `problem` is what never got that far.
fn show_made(
    app: &AppHandle,
    place: Arc<Place>,
    answers: Vec<Result<Made, String>>,
    ids: &[String],
    (dropped, gone): (bool, usize),
    problem: Option<String>,
) {
    let outcome = hand_over::outcome(answers, ids, dropped);
    let mut said: Vec<String> = problem.into_iter().chain(outcome.said).collect();
    // What is gone from the Shelf again is not counted as left there; its reason is said above.
    let left = outcome.refused.saturating_sub(gone);
    if outcome.count_refused && left > 0 {
        let count = left.to_string();
        said.push(text_with(
            words::SHELF_DROP_LEFT_COUNT,
            &[("count", &count)],
        ));
    }
    let said = said.join("\n");
    if outcome.made == 0 {
        let title = if ids.len() > gone {
            text_with(words::SHELF_DROP_LEFT_ON_SHELF, &[("place", &place.title)])
        } else {
            text(words::SHELF_DROP_FAILED).to_string()
        };
        return show_problem(title, said);
    }
    let title = place.title.clone();
    let undoable = Undoable {
        place,
        made: outcome.undoable,
    };
    let app = app.clone();
    let undo = (!undoable.made.is_empty()).then(|| Box::new(move || undoable.undo(&app)) as Work);
    show_done(&title, (!said.is_empty()).then_some(said), undo);
}

/// What a card can still take back. When the card goes without it, the Host is told it need not keep it.
struct Undoable {
    place: Arc<Place>,
    made: Vec<(String, Option<String>)>,
}

impl Undoable {
    /// Takes back what was made, and then the copy of its file this drop put on the Shelf. What cannot be taken back keeps its file.
    fn undo(mut self, app: &AppHandle) {
        let mut failed = None;
        for (token, copy) in std::mem::take(&mut self.made) {
            let undone = hand_over::take_back(&self.place, &token)
                .and_then(|()| copy.map_or(Ok(()), |id| shelf_http::delete_item(&id)));
            if let Err(problem) = undone {
                failed = Some(problem);
            }
        }
        refresh_shelf(app, &[], None);
        if let Some(problem) = failed {
            on_main(app, move |_| show_failure(problem));
        }
    }
}

impl Drop for Undoable {
    fn drop(&mut self) {
        let left = std::mem::take(&mut self.made);
        if left.is_empty() {
            return;
        }
        let place = self.place.clone();
        thread::spawn(move || {
            for (token, _) in left {
                hand_over::let_go(&place, &token);
            }
        });
    }
}

fn show_failure(problem: String) {
    show_problem(text(words::SHELF_DROP_FAILED).to_string(), problem);
}

fn show_problem(title: String, problem: String) {
    native_card_macos::show(Card {
        title,
        body: problem,
        buttons: Vec::new(),
        passing: true,
    });
}

/// Undo deletes only the copies this drop made; the files they came from were never touched.
fn take_back(app: &AppHandle, ids: &[String]) -> (usize, Option<String>) {
    let result = remove_copies(ids, shelf_http::delete_item);
    if !ids.is_empty() {
        refresh_shelf(app, &[], None);
    }
    result
}

fn remove_copies(
    ids: &[String],
    mut remove: impl FnMut(&str) -> Result<(), String>,
) -> (usize, Option<String>) {
    let mut removed = 0;
    let mut failed = None;
    for id in ids {
        match remove(id) {
            Ok(()) => removed += 1,
            Err(problem) => failed = Some(problem),
        }
    }
    (removed, failed)
}

/// The space the main window shows; none while it is not the workbench.
fn main_space(app: &AppHandle) -> Option<String> {
    let url = app.get_webview_window("main")?.url().ok()?;
    crate::host_port::is_host_url(&url).then(|| hand_over::space_of(&url))
}

/// Opens Molis with the drop in the message box. Nothing is sent: the person says what to do with it.
fn tell_assistant(app: &AppHandle, drop: &serde_json::Value) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    crate::shelf_hotkeys_macos::bring_forward(&window);
    let origin = page_literal(&crate::host_port::origin());
    let _ = window.eval(format!(
        "if(location.origin==={origin})void globalThis.molisWorkTellAssistant?.({drop});"
    ));
}

fn page_literal(value: &str) -> String {
    serde_json::Value::from(value).to_string()
}

/// Tells the page what has landed on the Shelf. `flight` is where it was let go and what it is called, for the page to show it
/// arriving from there.
fn refresh_shelf(app: &AppHandle, ids: &[String], flight: Option<(Point, String)>) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let mut landed = serde_json::json!({ "item_ids": ids });
    if let Some((from, title)) = flight {
        landed["from"] = serde_json::json!({ "x": from.x, "y": from.y, "title": title });
    }
    let origin = page_literal(&crate::host_port::origin());
    let _ = window.eval(format!(
        "if(location.origin==={origin})globalThis.molisWorkShelfRefresh?.({landed});"
    ));
}

/// Returns the shelf item ids the drop produced, in drop order, and what to say about the rest.
fn admit_cargo(cargo: &Cargo, capture: bool) -> (Vec<String>, shelf_http::AdmissionFeedback) {
    if !cargo.files.is_empty() {
        return shelf_http::collect_admissions(
            cargo.files.iter().map(|path| shelf_http::admit_file(path)),
        );
    }
    if let Some((bytes, extension)) = &cargo.image {
        let name = format!("image.{extension}");
        return shelf_http::collect_admissions([shelf_http::admit_bytes(&name, bytes, None)]);
    }
    shelf_http::collect_admissions(
        cargo
            .words()
            .map(|words| shelf_http::admit_text(words, capture)),
    )
}

/// The same for a place that needs only the name. `named` gets the rows that hold nothing else.
fn admit_named(
    cargo: &Cargo,
    named: &mut Vec<String>,
) -> (Vec<String>, shelf_http::AdmissionFeedback) {
    if cargo.files.is_empty() {
        return admit_cargo(cargo, false);
    }
    shelf_http::collect_admissions(
        cargo
            .files
            .iter()
            .map(|path| shelf_http::admit_by_name(path, named)),
    )
}

fn apply_frame(host: &Host, frame: WheelFrame) {
    match frame {
        WheelFrame::Hidden | WheelFrame::Arming => {
            if CATCHER.swap(false, Ordering::SeqCst) {
                // The drag goes on over what is below: were the fading window still under it, macOS would bring it back up.
                host.panel.setIgnoresMouseEvents(true);
                conceal(host);
            }
        }
        WheelFrame::Visible { center, hot } => reveal(host, center, hot),
    }
}

fn reveal(host: &Host, center: Point, hot: Option<usize>) {
    let was_armed = CATCHER.swap(true, Ordering::SeqCst);
    host.panel.setIgnoresMouseEvents(false);
    if !was_armed && host.panel.isVisible() {
        fade_panel(&host.panel, 1.0, REVEAL_FADE.as_secs_f64(), None);
    }
    host.view.set_hot(hot);
    let origin = window_origin(center);
    let (width, height) = window_size();
    host.panel.setFrame_display(
        NSRect::new(NSPoint::new(origin.x, origin.y), NSSize::new(width, height)),
        true,
    );
    unsafe {
        let _: () = msg_send![&host.panel, setLevel: 33isize];
    }
    if host.panel.isVisible() {
        // Pointer updates must not cut the in-flight reveal animation short.
        return;
    }
    if skip_wheel_motion() {
        host.panel.setAlphaValue(1.0);
        host.panel.orderFrontRegardless();
        return;
    }
    host.panel.setAlphaValue(0.0);
    host.panel.orderFrontRegardless();
    fade_panel(&host.panel, 1.0, REVEAL_FADE.as_secs_f64(), None);
}

fn disarm(host: &Host) {
    CATCHER.store(false, Ordering::SeqCst);
    conceal(host);
}

fn conceal(host: &Host) {
    FADE_GEN.fetch_add(1, Ordering::SeqCst);
    host.view.set_hot(None);
    if !host.panel.isVisible() {
        return;
    }
    if skip_wheel_motion() {
        host.panel.orderOut(None::<&AnyObject>);
        host.panel.setAlphaValue(1.0);
        return;
    }
    fade_panel(
        &host.panel,
        0.0,
        CONCEAL_DURATION.as_secs_f64(),
        Some(finish_conceal),
    );
}

fn finish_conceal() {
    if CATCHER.load(Ordering::SeqCst) {
        return;
    }
    if let Some(live) = host() {
        live.panel.orderOut(None::<&AnyObject>);
        live.panel.setAlphaValue(1.0);
    }
}

fn fade_panel(panel: &NSPanel, alpha: f64, duration: f64, on_done: Option<fn()>) {
    let generation = FADE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let panel = panel.retain();
    let changes = RcBlock::new(move |ctx: NonNull<NSAnimationContext>| {
        let ctx = unsafe { ctx.as_ref() };
        ctx.setDuration(duration);
        ctx.setTimingFunction(Some(&CAMediaTimingFunction::functionWithControlPoints(
            0.16, 1.0, 0.3, 1.0,
        )));
        NSAnimatablePropertyContainer::animator(&*panel).setAlphaValue(alpha);
    });
    if let Some(done) = on_done {
        let completion = RcBlock::new(move || {
            if FADE_GEN.load(Ordering::SeqCst) == generation {
                done();
            }
        });
        NSAnimationContext::runAnimationGroup_completionHandler(&changes, Some(&completion));
    } else {
        NSAnimationContext::runAnimationGroup(&changes);
    }
}

pub(crate) fn skip_wheel_motion() -> bool {
    NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
}

fn schedule_reveal(app: AppHandle) {
    let gen = REVEAL_GEN.load(Ordering::SeqCst);
    thread::spawn(move || {
        thread::sleep(REVEAL_DELAY);
        if REVEAL_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        let _ = app.run_on_main_thread(on_drag);
    });
}

fn poke_watchdog(app: AppHandle) {
    let gen = WATCHDOG_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(200));
        if WATCHDOG_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        let posted = app.clone();
        let _ = app.run_on_main_thread(move || {
            if mouse_button_down() {
                poke_watchdog(posted);
            } else {
                finish_from_mouse_up();
            }
        });
    });
}

pub(crate) fn mouse_button_down() -> bool {
    NSEvent::pressedMouseButtons() & 1 != 0
}

fn mouse_point() -> Point {
    let location = NSEvent::mouseLocation();
    Point::new(location.x, location.y)
}

fn screen_under(mouse: Point, mtm: MainThreadMarker) -> Option<Retained<NSScreen>> {
    NSScreen::screens(mtm)
        .iter()
        .find(|screen| native_card_macos::contains(screen.frame(), NSPoint::new(mouse.x, mouse.y)))
}

/// Where on the display under the pointer the wheel may stand: beside a Dock on the right, and with the top as it is, because
/// the safe zone there is counted from the menu bar.
fn area_under(mouse: Point) -> Option<Area> {
    let screen = screen_under(mouse, MainThreadMarker::new()?)?;
    let (whole, usable) = (screen.frame(), screen.visibleFrame());
    Some(Area {
        right: usable.origin.x + usable.size.width,
        bottom: usable.origin.y,
        top: whole.origin.y + whole.size.height,
    })
}

/// The main window, when it is on screen at all; another app's window may still cover it.
fn main_window(app: &AppHandle) -> Option<Retained<NSWindow>> {
    let window = app.get_webview_window("main")?;
    if !window.is_visible().unwrap_or(false) {
        return None;
    }
    let ptr = window.ns_window().ok()?;
    let ns = unsafe { Retained::retain(ptr.cast::<NSWindow>()) }?;
    (ns.isVisible() && !ns.isMiniaturized()).then_some(ns)
}

/// The window's content on screen: its bottom-left corner, width and height.
fn content_box(window: &NSWindow) -> (Point, f64, f64) {
    let content = window.contentRectForFrameRect(window.frame());
    (
        Point::new(content.origin.x, content.origin.y),
        content.size.width,
        content.size.height,
    )
}

/// Whether a drop here lands on the open Shelf: inside its box, with nothing of another app in front of it.
fn over_shelf_panel(app: &AppHandle, mouse: Point) -> bool {
    let (Some(panel), Some(mtm)) = (shelf_panel(), MainThreadMarker::new()) else {
        return false;
    };
    let Some(window) = main_window(app) else {
        return false;
    };
    drop_wheel::over_reported_panel(mouse, panel.on_screen(page_zoom()), content_box(&window))
        && NSWindow::windowNumberAtPoint_belowWindowWithWindowNumber(
            NSPoint::new(mouse.x, mouse.y),
            0,
            mtm,
        ) == window.windowNumber()
}

/// A point on screen as the page counts it, from the top-left of the window's content; the page holds it to its own edges.
fn content_point(app: &AppHandle, mouse: Point) -> Option<Point> {
    let (corner, _, height) = content_box(&*main_window(app)?);
    let zoom = page_zoom();
    Some(Point::new(
        (mouse.x - corner.x) / zoom,
        (corner.y + height - mouse.y) / zoom,
    ))
}

/// The scale of the display under the pointer and the height of the primary one, which the tray's rectangle is measured from.
fn screen_scale_and_primary_height(mouse: Point) -> Option<(f64, f64)> {
    let mtm = MainThreadMarker::new()?;
    let primary = NSScreen::screens(mtm).iter().next()?;
    let height = primary.frame().size.height;
    let scale = screen_under(mouse, mtm)
        .unwrap_or(primary)
        .backingScaleFactor();
    Some((scale, height))
}

fn tray_rect_contains(
    mouse: Point,
    rect: Rect,
    scale_factor: f64,
    primary_screen_height: f64,
) -> bool {
    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let LogicalPosition { x, y } = match rect.position {
        Position::Logical(position) => position,
        Position::Physical(position) => {
            LogicalPosition::new(position.x as f64 / scale, position.y as f64 / scale)
        }
    };
    let LogicalSize { width, height } = match rect.size {
        Size::Logical(size) => size,
        Size::Physical(size) => {
            LogicalSize::new(size.width as f64 / scale, size.height as f64 / scale)
        }
    };
    if !(x.is_finite()
        && y.is_finite()
        && width.is_finite()
        && height.is_finite()
        && width > 0.0
        && height > 0.0)
    {
        return false;
    }
    let bottom = primary_screen_height - y - height;
    mouse.x >= x && mouse.x < x + width && mouse.y >= bottom && mouse.y < bottom + height
}

fn tray_contains(app: &AppHandle, mouse: Point) -> bool {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return false;
    };
    let Ok(Some(rect)) = tray.rect() else {
        return false;
    };
    screen_scale_and_primary_height(mouse)
        .is_some_and(|(scale, height)| tray_rect_contains(mouse, rect, scale, height))
}

fn drag_board() -> Option<Retained<NSPasteboard>> {
    Some(NSPasteboard::pasteboardWithName(ns_string!(DRAG_BOARD)))
}

thread_local! {
    static CARGO_CACHE: RefCell<Option<(isize, Cargo)>> = const { RefCell::new(None) };
}

fn read_cargo() -> Cargo {
    let Some(board) = drag_board() else {
        return Cargo::default();
    };
    let change = board.changeCount();
    CARGO_CACHE.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some((last, cargo)) = &*cache {
            if *last == change {
                return cargo.clone();
            }
        }
        let cargo = read_board_cargo(&board);
        // The count moves on before what is dragged is written, sooner than many files are: an early look finds nothing, and
        // kept for the whole drag it would mean no wheel.
        *cache = cargo.has_content().then(|| (change, cargo.clone()));
        cargo
    })
}

fn read_board_cargo(board: &NSPasteboard) -> Cargo {
    let types = board
        .types()
        .map(|array| array.iter().map(|item| item.to_string()).collect())
        .unwrap_or_default();
    let mut files = Vec::new();
    if let Some(list) = board.propertyListForType(ns_string!("NSFilenamesPboardType")) {
        if let Ok(array) = list.downcast::<NSArray>() {
            for item in array.iter() {
                if let Some(name) = item.downcast_ref::<NSString>() {
                    files.push(PathBuf::from(name.to_string()));
                }
            }
        }
    }
    // Modern Finder/WebKit drags carry one URL per pasteboard item.
    if files.is_empty() {
        if let Some(entries) = board.pasteboardItems() {
            for entry in entries.iter() {
                if let Some(raw) = entry.stringForType(ns_string!("public.file-url")) {
                    if let Some(url) = NSURL::URLWithString(&raw) {
                        if url.isFileURL() {
                            if let Some(path) = url.path() {
                                files.push(PathBuf::from(path.to_string()));
                            }
                        }
                    }
                }
            }
        }
    }
    let text = board
        .stringForType(ns_string!("public.utf8-plain-text"))
        .or_else(|| board.stringForType(ns_string!("NSStringPboardType")))
        .map(|value| value.to_string())
        .filter(|value| !value.trim().is_empty())
        .or_else(|| {
            board
                .dataForType(ns_string!("public.rtf"))
                .and_then(|data| unsafe {
                    NSAttributedString::initWithRTF_documentAttributes(
                        NSAttributedString::alloc(),
                        &data,
                        None,
                    )
                    .map(|text| text.string().to_string())
                    .filter(|text| !text.trim().is_empty())
                })
        });
    let url = board
        .stringForType(ns_string!("public.url"))
        .map(|value| value.to_string())
        .filter(|value| !value.trim().is_empty());
    let image = if files.is_empty() {
        [
            ("public.png", "png"),
            ("public.tiff", "tiff"),
            ("public.jpeg", "jpg"),
            ("public.heic", "heic"),
        ]
        .into_iter()
        .find_map(|(kind, extension)| {
            board
                .dataForType(&NSString::from_str(kind))
                .filter(|data| data.length() > 0)
                .map(|data| (std::sync::Arc::new(data.to_vec()), extension))
        })
    } else {
        None
    };
    Cargo {
        files,
        text,
        url,
        types,
        image,
    }
}

fn drop_point(view: &DropWheelView, sender: &ProtocolObject<dyn NSDraggingInfo>) -> Point {
    let location: NSPoint = unsafe { msg_send![sender, draggingLocation] };
    let local = view.convertPoint_fromView(location, None);
    if view.sector(Point::new(local.x, local.y)).is_some() {
        return Point::new(local.x, local.y);
    }
    let mouse = NSEvent::mouseLocation();
    let Some(window) = view.window() else {
        return Point::new(local.x, local.y);
    };
    let in_window = window.convertPointFromScreen(mouse);
    let in_view = view.convertPoint_fromView(in_window, None);
    Point::new(in_view.x, in_view.y)
}

fn drag_operation(
    view: &DropWheelView,
    sender: &ProtocolObject<dyn NSDraggingInfo>,
) -> NSDragOperation {
    let hot = view.sector(drop_point(view, sender));
    view.set_hot(hot);
    if hot.is_some() {
        NSDragOperation::Copy
    } else {
        NSDragOperation::empty()
    }
}

pub(crate) fn shelf_tones() -> &'static Tones {
    if let Some(current) = SHELF_TONES.lock().ok().and_then(|value| *value) {
        return current;
    }
    tones(None, system_dark())
}

fn system_dark() -> bool {
    let Some(mtm) = MainThreadMarker::new() else {
        return false;
    };
    let app = objc2_app_kit::NSApplication::sharedApplication(mtm);
    app.effectiveAppearance()
        .name()
        .to_string()
        .contains("Dark")
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use objc2::rc::autoreleasepool;
    use objc2_app_kit::NSPasteboardItem;
    use objc2_foundation::NSData;

    // AppKit's pasteboard is not safe to drive from several libtest threads at once: run in parallel, a reading test sometimes
    // saw another test's types (1 run in 4 here). Each test holds this lock for as long as its board lives.
    static BOARDS: Mutex<()> = Mutex::new(());

    struct TestPasteboard {
        board: Retained<NSPasteboard>,
        _turn: std::sync::MutexGuard<'static, ()>,
    }

    impl TestPasteboard {
        fn new() -> Self {
            let turn = BOARDS
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            Self {
                board: NSPasteboard::pasteboardWithUniqueName(),
                _turn: turn,
            }
        }

        fn write(&self, items: &[Retained<NSPasteboardItem>]) {
            self.board.clearContents();
            let array = NSArray::from_retained_slice(items);
            let ok: bool = unsafe { msg_send![&*self.board, writeObjects: &*array] };
            assert!(ok, "write isolated pasteboard fixture");
        }
    }

    impl Drop for TestPasteboard {
        fn drop(&mut self) {
            self.board.clearContents();
        }
    }

    #[test]
    fn drop_wheel_reads_all_modern_file_urls_with_spaces_and_unicode() {
        autoreleasepool(|_| {
            let board = TestPasteboard::new();
            let paths = ["/tmp/first file.txt", "/tmp/中文目录/材料 #2.md"];
            let entries: Vec<_> = paths
                .iter()
                .map(|path| {
                    let item = NSPasteboardItem::new();
                    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
                    assert!(item.setString_forType(
                        &url.absoluteString().unwrap(),
                        ns_string!("public.file-url")
                    ));
                    item
                })
                .collect();
            board.write(&entries);
            // AppKit synthesizes the legacy list from modern URLs. An explicit
            // empty legacy value makes this exercise the per-item fallback.
            let empty = NSArray::<NSString>::from_slice(&[]);
            assert!(unsafe {
                board
                    .board
                    .setPropertyList_forType(&empty, ns_string!("NSFilenamesPboardType"))
            });
            let legacy = board
                .board
                .propertyListForType(ns_string!("NSFilenamesPboardType"))
                .unwrap()
                .downcast::<NSArray>()
                .expect("legacy file list");
            assert_eq!(
                legacy.len(),
                0,
                "modern URLs must exercise the fallback path"
            );

            let cargo = read_board_cargo(&board.board);
            assert_eq!(cargo.files, paths.map(PathBuf::from));
            assert!(cargo.has_content());
            assert!(cargo.has_cargo());
            assert!(cargo.image.is_none());
        });
    }

    #[test]
    fn drop_wheel_retains_png_bytes_and_shares_the_snapshot_buffer() {
        autoreleasepool(|_| {
            let board = TestPasteboard::new();
            let png = base64::engine::general_purpose::STANDARD.decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
            ).unwrap();
            let item = NSPasteboardItem::new();
            assert!(item.setData_forType(&NSData::with_bytes(&png), ns_string!("public.png")));
            board.write(&[item]);

            let cargo = read_board_cargo(&board.board);
            assert!(cargo.files.is_empty());
            assert!(cargo.has_content());
            assert!(cargo.has_cargo());
            let (bytes, extension) = cargo.image.as_ref().expect("actual image cargo");
            assert_eq!(extension, &"png");
            assert_eq!(bytes.as_slice(), png);
            let snapshot = cargo.clone();
            assert!(std::sync::Arc::ptr_eq(bytes, &snapshot.image.unwrap().0));
        });
    }

    #[test]
    fn drop_wheel_decodes_rtf_when_plain_text_is_empty() {
        autoreleasepool(|_| {
            let board = TestPasteboard::new();
            let item = NSPasteboardItem::new();
            let rtf = br"{\rtf1\ansi This is \b rich\b0  text.}";
            assert!(item.setData_forType(&NSData::with_bytes(rtf), ns_string!("public.rtf")));
            // Avoid AppKit asking a pasteboard converter to synthesize a plain
            // text promise on libtest's worker thread; exercise our RTF decoder.
            assert!(item.setString_forType(ns_string!(""), ns_string!("public.utf8-plain-text")));
            board.write(&[item]);

            let cargo = read_board_cargo(&board.board);
            assert_eq!(cargo.text.as_deref(), Some("This is rich text."));
            assert!(cargo.has_content());
            assert!(cargo.has_cargo());
        });
    }

    #[test]
    fn drop_wheel_preserves_http_url_beside_a_browser_display_title() {
        autoreleasepool(|_| {
            let board = TestPasteboard::new();
            let item = NSPasteboardItem::new();
            let url = "https://example.com/docs?topic=shelf#files";
            assert!(item.setString_forType(&NSString::from_str(url), ns_string!("public.url")));
            assert!(item
                .setString_forType(ns_string!("文档标题"), ns_string!("public.utf8-plain-text")));
            board.write(&[item]);

            let cargo = read_board_cargo(&board.board);
            assert_eq!(cargo.url.as_deref(), Some(url));
            assert_eq!(cargo.text.as_deref(), Some("文档标题"));
            assert!(cargo.is_http_url());
            assert!(cargo.has_content());
        });
    }

    #[test]
    fn a_failed_cleanup_does_not_count_as_a_removed_shelf_copy() {
        let ids = ["a".into(), "b".into(), "c".into()];
        let (removed, problem) = remove_copies(&ids, |id| {
            if id == "b" {
                Err("busy".into())
            } else {
                Ok(())
            }
        });
        assert_eq!(removed, 2);
        assert_eq!(problem.as_deref(), Some("busy"));
    }

    #[test]
    fn a_tray_click_cannot_admit_old_drag_contents() {
        let mouse = Point::new(40.0, 40.0);
        let area = Area {
            right: 100.0,
            bottom: 0.0,
            top: 100.0,
        };
        let mut session = DropWheelSession::default();
        let release =
            |session: &mut DropWheelSession| release_destination(session, mouse, false, true, true);
        assert_eq!(release(&mut session), None);
        session.on_drag(mouse, Instant::now(), true, false, area);
        assert_eq!(release(&mut session), Some(Destination::Shelf));
        assert_eq!(release(&mut session), None);
        session.on_drag(mouse, Instant::now(), true, false, area);
        session.mark_admitted();
        assert_eq!(release(&mut session), None);
    }

    #[test]
    fn tray_rect_contains_converts_retina_physical_rect_to_logical_points() {
        use tauri::{PhysicalPosition, PhysicalSize};

        // 1512x982 Retina screen (scale 2.0): tray icon at logical (1200, 0) size (28, 24)
        // top-down -> AppKit y in [958, 982). tray-icon returns physical (2400, 0) size (56, 48).
        let retina_rect = Rect {
            position: Position::Physical(PhysicalPosition::new(2400, 0)),
            size: Size::Physical(PhysicalSize::new(56, 48)),
        };
        assert!(tray_rect_contains(
            Point::new(1214.0, 970.0),
            retina_rect,
            2.0,
            982.0
        ));
        // Unscaled physical coordinates must not falsely hit on Retina.
        assert!(!tray_rect_contains(
            Point::new(2410.0, 970.0),
            retina_rect,
            2.0,
            982.0
        ));
        // Bottom edge of the screen must not falsely hit the top menu bar tray.
        assert!(!tray_rect_contains(
            Point::new(1214.0, 10.0),
            retina_rect,
            2.0,
            982.0
        ));

        // 1x non-Retina display: physical == logical.
        let standard_rect = Rect {
            position: Position::Physical(PhysicalPosition::new(1200, 0)),
            size: Size::Physical(PhysicalSize::new(28, 24)),
        };
        assert!(tray_rect_contains(
            Point::new(1214.0, 970.0),
            standard_rect,
            1.0,
            982.0
        ));

        // Logical coordinates are used without dividing by scale_factor.
        let logical_rect = Rect {
            position: Position::Logical(LogicalPosition::new(1200.0, 0.0)),
            size: Size::Logical(LogicalSize::new(28.0, 24.0)),
        };
        assert!(tray_rect_contains(
            Point::new(1214.0, 970.0),
            logical_rect,
            2.0,
            982.0
        ));

        // Secondary Retina screen above primary (AppKit y in [982, 2062), tray at [2038, 2062)):
        // CG top-down y = 982 - 2038 - 24 = -1080 -> physical y = -2160.
        let upper_screen_rect = Rect {
            position: Position::Physical(PhysicalPosition::new(1600, -2160)),
            size: Size::Physical(PhysicalSize::new(60, 48)),
        };
        assert!(tray_rect_contains(
            Point::new(815.0, 2050.0),
            upper_screen_rect,
            2.0,
            982.0
        ));
    }
}
