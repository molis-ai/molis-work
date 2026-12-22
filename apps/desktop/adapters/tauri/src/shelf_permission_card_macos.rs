//! The small card that says the files shortcut needs Accessibility. It stands on its own in the corner of the screen the
//! person is working on: it takes no focus from the app in front and never brings up the main window. When it is shown is
//! decided in `shelf_hotkeys`.

use crate::drop_wheel_macos::{is_dark, skip_wheel_motion};
use crate::native_language::{text, words};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, Sel};
use objc2::{define_class, msg_send, sel, MainThreadOnly};
use objc2_app_kit::{
    NSAnimatablePropertyContainer, NSAnimationContext, NSAppearance, NSAppearanceCustomization,
    NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSApplication, NSBackingStoreType, NSButton,
    NSColor, NSEvent, NSFont, NSImageView, NSPanel, NSScreen, NSTextField, NSView,
    NSWindowAnimationBehavior, NSWindowButton, NSWindowCollectionBehavior, NSWindowStyleMask,
    NSWindowTitleVisibility, NSWorkspace,
};
use objc2_foundation::{
    MainThreadMarker, NSDictionary, NSNumber, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString,
    NSURL,
};
use std::cell::RefCell;
use std::ffi::c_void;
use std::ptr::NonNull;

const WIDTH: f64 = 318.0;
const PAD_X: f64 = 15.0;
const PAD_Y: f64 = 13.0;
const ICON: f64 = 18.0;
const MARGIN: f64 = 18.0;
const APPEAR_SECONDS: f64 = 0.18;
const ACCESSIBILITY_PANE: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    static kAXTrustedCheckOptionPrompt: *const c_void;
    fn AXIsProcessTrustedWithOptions(options: *const c_void) -> u8;
}

struct Card {
    panel: Retained<NSPanel>,
    // A button only points at its target; the card keeps it.
    _target: Retained<CardTarget>,
}

thread_local! {
    static CARD: RefCell<Option<Card>> = const { RefCell::new(None) };
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MolisWorkPermissionCardTarget"]
    struct CardTarget;

    unsafe impl NSObjectProtocol for CardTarget {}

    impl CardTarget {
        #[unsafe(method(openSettings:))]
        fn open_settings(&self, _sender: Option<&AnyObject>) {
            close();
            ask_for_accessibility();
        }

        #[unsafe(method(dismiss:))]
        fn dismiss(&self, _sender: Option<&AnyObject>) {
            close();
        }
    }
);

define_class!(
    #[unsafe(super(NSButton))]
    #[thread_kind = MainThreadOnly]
    #[name = "MolisWorkPermissionCardButton"]
    struct CardButton;

    unsafe impl NSObjectProtocol for CardButton {}

    impl CardButton {
        // Another app is in front, so the first click has to count.
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
            true
        }
    }
);

/// Main thread only, like everything AppKit; a card already on screen stays the one.
pub(crate) fn show() {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    if CARD.with_borrow(Option::is_some) {
        return;
    }
    let target: Retained<CardTarget> = unsafe { msg_send![CardTarget::alloc(mtm), init] };
    let content = content(mtm, &target);
    let size = content.frame().size;
    let panel = panel(mtm, &content);
    if let Some(screen) = working_screen(mtm) {
        panel.setFrameOrigin(corner(screen.visibleFrame(), size));
    }
    if skip_wheel_motion() {
        panel.orderFrontRegardless();
    } else {
        panel.setAlphaValue(0.0);
        panel.orderFrontRegardless();
        let appearing = panel.clone();
        let changes = RcBlock::new(move |context: NonNull<NSAnimationContext>| {
            unsafe { context.as_ref() }.setDuration(APPEAR_SECONDS);
            NSAnimatablePropertyContainer::animator(&*appearing).setAlphaValue(1.0);
        });
        NSAnimationContext::runAnimationGroup(&changes);
    }
    CARD.set(Some(Card {
        panel,
        _target: target,
    }));
}

fn close() {
    if let Some(card) = CARD.take() {
        card.panel.orderOut(None);
    }
}

/// The system's own question puts Molis on the Accessibility list, which is what the opened pane then shows.
fn ask_for_accessibility() {
    unsafe {
        let prompt = &*kAXTrustedCheckOptionPrompt.cast::<NSString>();
        let options = NSDictionary::from_slices(&[prompt], &[&*NSNumber::new_bool(true)]);
        AXIsProcessTrustedWithOptions(Retained::as_ptr(&options).cast());
    }
    if let Some(url) = NSURL::URLWithString(&NSString::from_str(ACCESSIBILITY_PANE)) {
        NSWorkspace::sharedWorkspace().openURL(&url);
    }
}

fn working_screen(mtm: MainThreadMarker) -> Option<Retained<NSScreen>> {
    let mouse = NSEvent::mouseLocation();
    NSScreen::screens(mtm)
        .iter()
        .find(|screen| contains(screen.frame(), mouse))
        .or_else(|| NSScreen::mainScreen(mtm))
}

fn contains(frame: NSRect, point: NSPoint) -> bool {
    point.x >= frame.origin.x
        && point.x < frame.origin.x + frame.size.width
        && point.y >= frame.origin.y
        && point.y <= frame.origin.y + frame.size.height
}

/// The top right corner of the usable screen, below the menu bar.
fn corner(visible: NSRect, size: NSSize) -> NSPoint {
    NSPoint::new(
        visible.origin.x + visible.size.width - size.width - MARGIN,
        visible.origin.y + visible.size.height - size.height - MARGIN,
    )
}

fn panel(mtm: MainThreadMarker, content: &NSView) -> Retained<NSPanel> {
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(mtm),
        content.frame(),
        NSWindowStyleMask::Titled
            | NSWindowStyleMask::FullSizeContentView
            | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    // `CARD` owns it; closing must not release it a second time.
    unsafe { panel.setReleasedWhenClosed(false) };
    panel.setTitle(&NSString::from_str(text(
        words::SHELF_PERMISSION_CARD_TITLE,
    )));
    panel.setTitleVisibility(NSWindowTitleVisibility::Hidden);
    panel.setTitlebarAppearsTransparent(true);
    for button in [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ] {
        if let Some(button) = panel.standardWindowButton(button) {
            button.setHidden(true);
        }
    }
    panel.setFloatingPanel(true);
    panel.setHidesOnDeactivate(false);
    panel.setBecomesKeyOnlyIfNeeded(true);
    panel.setAnimationBehavior(NSWindowAnimationBehavior::None);
    panel.setCollectionBehavior(
        NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::FullScreenAuxiliary,
    );
    panel.setBackgroundColor(Some(&NSColor::windowBackgroundColor()));
    let appearance = if is_dark() {
        unsafe { NSAppearanceNameDarkAqua }
    } else {
        unsafe { NSAppearanceNameAqua }
    };
    panel.setAppearance(NSAppearance::appearanceNamed(appearance).as_deref());
    panel.setContentView(Some(content));
    panel
}

/// Icon and title, the sentence, then the two buttons; the sentence decides the height in every language.
fn content(mtm: MainThreadMarker, target: &CardTarget) -> Retained<NSView> {
    let inner = WIDTH - PAD_X * 2.0;
    let title = NSTextField::labelWithString(
        &NSString::from_str(text(words::SHELF_PERMISSION_CARD_TITLE)),
        mtm,
    );
    title.setFont(Some(&NSFont::boldSystemFontOfSize(13.0)));
    let body = NSTextField::wrappingLabelWithString(
        &NSString::from_str(text(words::SHELF_PERMISSION_CARD_BODY)),
        mtm,
    );
    body.setFont(Some(&NSFont::systemFontOfSize(12.0)));
    body.setTextColor(Some(&NSColor::secondaryLabelColor()));
    body.setSelectable(false);
    let title_height = title
        .sizeThatFits(NSSize::new(inner, f64::MAX))
        .height
        .max(ICON);
    let body_height = body.sizeThatFits(NSSize::new(inner, f64::MAX)).height;
    let open = button(
        mtm,
        target,
        text(words::SHELF_PERMISSION_CARD_OPEN_SETTINGS),
        sel!(openSettings:),
    );
    let dismiss = button(
        mtm,
        target,
        text(words::SHELF_PERMISSION_CARD_DISMISS),
        sel!(dismiss:),
    );
    let button_height = open.frame().size.height;

    let mut y = PAD_Y;
    open.setFrameOrigin(NSPoint::new(PAD_X, y));
    dismiss.setFrameOrigin(NSPoint::new(PAD_X + open.frame().size.width + 8.0, y));
    y += button_height + 12.0;
    // A wrapping label insets its text by two points; its words line up with the icon and the buttons.
    body.setFrame(rect(PAD_X - 2.0, y, inner + 4.0, body_height));
    y += body_height + 4.0;
    let text_x = PAD_X + ICON + 8.0;
    title.setFrame(rect(text_x, y, WIDTH - text_x - PAD_X, title_height));
    let icon_y = y + (title_height - ICON) / 2.0;
    y += title_height + PAD_Y;

    let view = NSView::initWithFrame(NSView::alloc(mtm), rect(0.0, 0.0, WIDTH, y));
    if let Some(image) = NSApplication::sharedApplication(mtm).applicationIconImage() {
        let icon = NSImageView::imageViewWithImage(&image, mtm);
        icon.setFrame(rect(PAD_X, icon_y, ICON, ICON));
        // The title already says whose card this is about.
        let _: () = unsafe { msg_send![&icon, setAccessibilityElement: false] };
        view.addSubview(&icon);
    }
    view.addSubview(&title);
    view.addSubview(&body);
    view.addSubview(&open);
    view.addSubview(&dismiss);
    view
}

fn button(
    mtm: MainThreadMarker,
    target: &CardTarget,
    title: &str,
    action: Sel,
) -> Retained<CardButton> {
    let title = NSString::from_str(title);
    let button: Retained<CardButton> = unsafe {
        msg_send![
            <CardButton as objc2::ClassType>::class(),
            buttonWithTitle: &*title,
            target: target,
            action: action
        ]
    };
    debug_assert!(mtm == MainThreadMarker::from(&*button));
    button.setFont(Some(&NSFont::systemFontOfSize(12.0)));
    button.sizeToFit();
    button
}

fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_card_stands_in_the_top_right_of_the_usable_screen_on_any_display() {
        let size = NSSize::new(WIDTH, 120.0);
        let main = corner(rect(0.0, 80.0, 1440.0, 795.0), size);
        assert_eq!(
            (main.x, main.y),
            (1440.0 - 318.0 - 18.0, 875.0 - 120.0 - 18.0)
        );
        let left = corner(rect(-1920.0, 0.0, 1920.0, 1055.0), size);
        assert_eq!((left.x, left.y), (-318.0 - 18.0, 1055.0 - 120.0 - 18.0));
    }

    #[test]
    fn a_point_belongs_to_the_display_it_is_on() {
        let left = rect(-1920.0, 0.0, 1920.0, 1080.0);
        let main = rect(0.0, 0.0, 1440.0, 900.0);
        let mouse = NSPoint::new(0.0, 450.0);
        assert!(contains(main, mouse) && !contains(left, mouse));
    }
}
