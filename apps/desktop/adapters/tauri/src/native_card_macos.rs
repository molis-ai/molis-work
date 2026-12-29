//! The shell's own small card, in the corner of the screen the person is working on. It is for what happens while another app
//! is in front: it takes no focus and never brings up the main window. A card with something to answer stays until it is
//! answered; one that only says what happened leaves by itself.

use crate::drop_wheel_drawing_macos::color;
use crate::drop_wheel_macos::{shelf_tones, skip_wheel_motion};
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject};
use objc2::{define_class, msg_send, sel, ClassType, DefinedClass, MainThreadOnly};
use objc2_app_kit::{
    NSAnimatablePropertyContainer, NSAnimationContext, NSAppearance, NSAppearanceCustomization,
    NSAppearanceNameAqua, NSAppearanceNameDarkAqua, NSApplication, NSBackingStoreType, NSButton,
    NSEvent, NSFont, NSImageView, NSPanel, NSScreen, NSTextField, NSView,
    NSWindowAnimationBehavior, NSWindowButton, NSWindowCollectionBehavior, NSWindowStyleMask,
    NSWindowTitleVisibility,
};
use objc2_foundation::{MainThreadMarker, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString};
use std::cell::RefCell;
use std::ptr::NonNull;

const WIDTH: f64 = 318.0;
const PAD_X: f64 = 15.0;
const PAD_Y: f64 = 13.0;
const ICON: f64 = 18.0;
const MARGIN: f64 = 18.0;
const CARD_GAP: f64 = 10.0;
const APPEAR_SECONDS: f64 = 0.18;
/// Long enough to read a line and press 撤销; with a sentence to read as well, longer.
const PASSING_SECONDS: f64 = 6.0;
const PASSING_WITH_BODY_SECONDS: f64 = 10.0;
/// A plugin or the Host may say more than a card holds; the buttons below it have to stay on screen.
const BODY_LINES: isize = 10;

type Press = Box<dyn FnOnce()>;

pub(crate) struct Button {
    pub title: String,
    pub press: Press,
}

pub(crate) struct Card {
    pub title: String,
    /// May be empty.
    pub body: String,
    pub buttons: Vec<Button>,
    /// It only says what happened: it leaves by itself, and the next such card takes its place.
    pub passing: bool,
}

struct Shown {
    panel: Retained<NSPanel>,
    // A button only points at its target; the card on screen keeps it.
    target: Retained<CardTarget>,
    passing: bool,
}

thread_local! {
    static SHOWN: RefCell<Vec<Shown>> = const { RefCell::new(Vec::new()) };
}

struct Presses(RefCell<Vec<Option<Press>>>);

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "MolisWorkCardTarget"]
    #[ivars = Presses]
    struct CardTarget;

    unsafe impl NSObjectProtocol for CardTarget {}

    impl CardTarget {
        #[unsafe(method(press:))]
        fn press(&self, sender: &NSButton) {
            let press = usize::try_from(sender.tag()).ok().and_then(|index| {
                let mut presses = self.ivars().0.borrow_mut();
                presses.get_mut(index).and_then(Option::take)
            });
            close(self);
            if let Some(press) = press {
                press();
            }
        }

        #[unsafe(method(expire:))]
        fn expire(&self, _nothing: Option<&AnyObject>) {
            close(self);
        }
    }
);

define_class!(
    #[unsafe(super(NSButton))]
    #[thread_kind = MainThreadOnly]
    #[name = "MolisWorkCardButton"]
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

/// Main thread only, like everything AppKit.
pub(crate) fn show(card: Card) {
    let Some(mtm) = MainThreadMarker::new() else {
        return;
    };
    if card.passing {
        close_where(|shown| shown.passing);
    }
    let (titles, presses): (Vec<_>, Vec<_>) = card
        .buttons
        .into_iter()
        .map(|button| (button.title, Some(button.press)))
        .unzip();
    let target = CardTarget::alloc(mtm).set_ivars(Presses(RefCell::new(presses)));
    let target: Retained<CardTarget> = unsafe { msg_send![super(target), init] };
    let content = content(mtm, &target, &card.title, &card.body, &titles);
    let panel = panel(mtm, &content, &card.title);
    if let Some(screen) = working_screen(mtm) {
        let lowest = SHOWN.with_borrow(|all| {
            all.iter()
                .map(|shown| shown.panel.frame().origin)
                .filter(|corner| contains(screen.frame(), *corner))
                .map(|corner| corner.y)
                .reduce(f64::min)
        });
        panel.setFrameOrigin(corner(screen.visibleFrame(), content.frame().size, lowest));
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
    if card.passing {
        let passing_seconds = if card.body.is_empty() {
            PASSING_SECONDS
        } else {
            PASSING_WITH_BODY_SECONDS
        };
        // The run loop keeps the target until then; closing a card that is already gone does nothing.
        let _: () = unsafe {
            msg_send![
                &target,
                performSelector: sel!(expire:),
                withObject: None::<&AnyObject>,
                afterDelay: passing_seconds
            ]
        };
    }
    SHOWN.with_borrow_mut(|all| {
        all.push(Shown {
            panel,
            target,
            passing: card.passing,
        })
    });
}

fn close(target: &CardTarget) {
    close_where(|shown| std::ptr::eq(&*shown.target, target));
}

fn close_where(gone: impl Fn(&Shown) -> bool) {
    let closing: Vec<Shown> =
        SHOWN.with_borrow_mut(|all| all.extract_if(.., |shown| gone(shown)).collect());
    for shown in closing {
        shown.panel.orderOut(None);
    }
}

fn working_screen(mtm: MainThreadMarker) -> Option<Retained<NSScreen>> {
    let mouse = NSEvent::mouseLocation();
    NSScreen::screens(mtm)
        .iter()
        .find(|screen| contains(screen.frame(), mouse))
        .or_else(|| NSScreen::mainScreen(mtm))
}

pub(crate) fn contains(frame: NSRect, point: NSPoint) -> bool {
    point.x >= frame.origin.x
        && point.x < frame.origin.x + frame.size.width
        && point.y >= frame.origin.y
        && point.y <= frame.origin.y + frame.size.height
}

/// The top right corner of the usable screen, below the menu bar and below the lowest card already on that screen.
fn corner(visible: NSRect, size: NSSize, lowest: Option<f64>) -> NSPoint {
    let top = visible.origin.y + visible.size.height - MARGIN;
    NSPoint::new(
        visible.origin.x + visible.size.width - size.width - MARGIN,
        lowest.map_or(top, |lowest| top.min(lowest - CARD_GAP)) - size.height,
    )
}

fn panel(mtm: MainThreadMarker, content: &NSView, title: &str) -> Retained<NSPanel> {
    let panel = NSPanel::initWithContentRect_styleMask_backing_defer(
        NSPanel::alloc(mtm),
        content.frame(),
        NSWindowStyleMask::Titled
            | NSWindowStyleMask::FullSizeContentView
            | NSWindowStyleMask::NonactivatingPanel,
        NSBackingStoreType::Buffered,
        false,
    );
    // `SHOWN` owns it; closing must not release it a second time.
    unsafe { panel.setReleasedWhenClosed(false) };
    // VoiceOver names the window by it.
    panel.setTitle(&NSString::from_str(title));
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
    let tones = shelf_tones();
    panel.setBackgroundColor(Some(&color(tones.paper)));
    let appearance = if tones.dark {
        unsafe { NSAppearanceNameDarkAqua }
    } else {
        unsafe { NSAppearanceNameAqua }
    };
    panel.setAppearance(NSAppearance::appearanceNamed(appearance).as_deref());
    panel.setContentView(Some(content));
    panel
}

/// Icon and title, the sentence, then the buttons; the words decide the height in every language.
fn content(
    mtm: MainThreadMarker,
    target: &CardTarget,
    title: &str,
    body: &str,
    buttons: &[String],
) -> Retained<NSView> {
    let tones = shelf_tones();
    let mut parts: Vec<Retained<NSView>> = Vec::new();
    let mut y = PAD_Y;
    let (mut x, mut row) = (PAD_X, 0.0_f64);
    for (index, title) in buttons.iter().enumerate() {
        let button = button(target, title, index);
        let size = button.frame().size;
        button.setFrameOrigin(NSPoint::new(x, y));
        x += size.width + 8.0;
        row = row.max(size.height);
        parts.push(button.into_super().into_super().into_super());
    }
    if row > 0.0 {
        y += row + 12.0;
    }
    if !body.is_empty() {
        let sentence = label(mtm, body, &NSFont::systemFontOfSize(12.0));
        sentence.setTextColor(Some(&color(tones.ink_soft)));
        sentence.setMaximumNumberOfLines(BODY_LINES);
        if let Some(cell) = sentence.cell() {
            cell.setTruncatesLastVisibleLine(true);
        }
        // A wrapping label insets its text by two points; its words line up with the icon and the buttons.
        let width = WIDTH - PAD_X * 2.0 + 4.0;
        let height = height_of(&sentence, width);
        sentence.setFrame(rect(PAD_X - 2.0, y, width, height));
        parts.push(sentence.into_super().into_super());
        y += height + 4.0;
    }
    let heading = label(mtm, title, &NSFont::boldSystemFontOfSize(13.0));
    let left = PAD_X + ICON + 8.0;
    heading.setTextColor(Some(&color(tones.ink)));
    let width = WIDTH - left - PAD_X;
    let height = height_of(&heading, width);
    heading.setFrame(rect(left, y, width, height));
    parts.push(heading.into_super().into_super());
    y += height;
    if let Some(image) = NSApplication::sharedApplication(mtm).applicationIconImage() {
        let icon = NSImageView::imageViewWithImage(&image, mtm);
        icon.setFrame(rect(PAD_X, y - ICON + 1.0, ICON, ICON));
        // The title already says whose card this is.
        let _: () = unsafe { msg_send![&icon, setAccessibilityElement: false] };
        parts.push(icon.into_super().into_super());
    }
    let view = NSView::initWithFrame(NSView::alloc(mtm), rect(0.0, 0.0, WIDTH, y + PAD_Y));
    for part in &parts {
        view.addSubview(part);
    }
    view
}

fn label(mtm: MainThreadMarker, words: &str, font: &NSFont) -> Retained<NSTextField> {
    let label = NSTextField::wrappingLabelWithString(&NSString::from_str(words), mtm);
    label.setFont(Some(font));
    label.setSelectable(false);
    label
}

fn height_of(label: &NSTextField, width: f64) -> f64 {
    label.sizeThatFits(NSSize::new(width, f64::MAX)).height
}

fn button(target: &CardTarget, title: &str, index: usize) -> Retained<CardButton> {
    let title = NSString::from_str(title);
    let button: Retained<CardButton> = unsafe {
        msg_send![
            CardButton::class(),
            buttonWithTitle: &*title,
            target: target,
            action: sel!(press:)
        ]
    };
    button.setTag(index as isize);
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
    fn a_card_stands_in_the_top_right_of_the_usable_screen_and_the_next_goes_below() {
        let size = NSSize::new(WIDTH, 120.0);
        let main = rect(0.0, 80.0, 1440.0, 795.0);
        let first = corner(main, size, None);
        assert_eq!((first.x, first.y), (1104.0, 737.0));
        let second = corner(main, size, Some(first.y));
        assert_eq!((second.x, second.y), (1104.0, 737.0 - CARD_GAP - 120.0));
        let left = corner(rect(-1920.0, 0.0, 1920.0, 1055.0), size, None);
        assert_eq!((left.x, left.y), (-336.0, 917.0));
    }

    #[test]
    fn a_point_belongs_to_the_display_it_is_on() {
        let left = rect(-1920.0, 0.0, 1920.0, 1080.0);
        let main = rect(0.0, 0.0, 1440.0, 900.0);
        let mouse = NSPoint::new(0.0, 450.0);
        assert!(contains(main, mouse) && !contains(left, mouse));
    }
}
