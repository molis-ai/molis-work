//! What the edge wheel looks like: plain paper sectors, the one under the pointer in ink, and a caption that says what letting go
//! there does. The colours are the default skin's.

use crate::drop_wheel::{
    sector_angles, Destination, Point, CAPTION_GAP, CAPTION_WIDTH, INNER_RADIUS, OUTER_RADIUS,
};
use crate::native_language::{tones, wheel_words, Tones};
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::AnyThread;
use objc2_app_kit::{
    NSAttributedStringNSExtendedStringDrawing, NSAttributedStringNSStringDrawing, NSBezierPath,
    NSColor, NSFont, NSFontAttributeName, NSFontWeightMedium, NSFontWeightRegular,
    NSFontWeightSemibold, NSForegroundColorAttributeName, NSLineBreakMode, NSMutableParagraphStyle,
    NSParagraphStyleAttributeName, NSStringDrawingOptions, NSTextAlignment,
};
use objc2_foundation::{NSAttributedString, NSDictionary, NSPoint, NSRect, NSSize, NSString};

const TWO_LINES: f64 = 34.0;

fn color(hex: u32) -> Retained<NSColor> {
    let channel = |shift: u32| f64::from((hex >> shift) & 0xff) / 255.0;
    NSColor::colorWithSRGBRed_green_blue_alpha(channel(16), channel(8), channel(0), 1.0)
}

fn sector_path(index: usize, count: usize, center: Point) -> Retained<NSBezierPath> {
    let (start, end) = sector_angles(index, count);
    let center = NSPoint::new(center.x, center.y);
    let path = NSBezierPath::bezierPath();
    for (radius, from, to, clockwise) in [
        (OUTER_RADIUS, start, end, false),
        (INNER_RADIUS, end, start, true),
    ] {
        path.appendBezierPathWithArcWithCenter_radius_startAngle_endAngle_clockwise(
            center, radius, from, to, clockwise,
        );
    }
    path.closePath();
    path
}

/// Draws the ring into the current graphics context, and beside it what the pointed-at place would do.
pub(crate) fn draw(destinations: &[Destination], center: Point, hot: Option<usize>, dark: bool) {
    let count = destinations.len();
    let tones = tones(dark);
    let (paper, ink) = (color(tones.paper), color(tones.ink));
    for (index, destination) in destinations.iter().enumerate() {
        let (fill, words) = if hot == Some(index) {
            (&ink, &paper)
        } else {
            (&paper, &ink)
        };
        fill.setFill();
        sector_path(index, count, center).fill();
        let (start, end) = sector_angles(index, count);
        let angle = ((start + end) / 2.0).to_radians();
        let middle = (INNER_RADIUS + OUTER_RADIUS) / 2.0;
        let label = styled(
            &wheel_words(destination).0,
            &NSFont::systemFontOfSize_weight(13.0, unsafe { NSFontWeightMedium }),
            words,
            NSTextAlignment::Center,
        );
        let width = OUTER_RADIUS - INNER_RADIUS - 14.0;
        // A plugin's name is its own: two lines of it fit a sector, and the caption has it whole.
        let height = height_within(&label, width).min(TWO_LINES);
        let place = NSRect::new(
            NSPoint::new(
                center.x + middle * angle.cos() - width / 2.0,
                center.y + middle * angle.sin() - height / 2.0,
            ),
            NSSize::new(width, height),
        );
        label.drawWithRect_options_context(
            place,
            NSStringDrawingOptions::UsesLineFragmentOrigin
                | NSStringDrawingOptions::TruncatesLastVisibleLine,
            None,
        );
    }
    if let Some(destination) = hot.and_then(|index| destinations.get(index)) {
        draw_caption(destination, center, tones);
    }
}

/// What letting go would do, beside the ring: the place, then one sentence.
fn draw_caption(destination: &Destination, center: Point, tones: &Tones) {
    const PAD: f64 = 12.0;
    let (name, hint) = wheel_words(destination);
    let name = styled(
        &name,
        &NSFont::systemFontOfSize_weight(13.0, unsafe { NSFontWeightSemibold }),
        &color(tones.ink),
        NSTextAlignment::Left,
    );
    let hint = styled(
        &hint,
        &NSFont::systemFontOfSize_weight(12.0, unsafe { NSFontWeightRegular }),
        &color(tones.ink_soft),
        NSTextAlignment::Left,
    );
    let most = CAPTION_WIDTH - PAD * 2.0;
    let width = width_within(&name, most).max(width_within(&hint, most));
    let (name_height, hint_height) = (height_within(&name, width), height_within(&hint, width));
    let box_size = NSSize::new(
        width + PAD * 2.0,
        name_height + 2.0 + hint_height + PAD * 2.0,
    );
    let origin = NSPoint::new(
        center.x - OUTER_RADIUS - CAPTION_GAP - box_size.width,
        center.y - box_size.height / 2.0,
    );
    color(tones.paper).setFill();
    NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(
        NSRect::new(origin, box_size),
        12.0,
        12.0,
    )
    .fill();
    let x = origin.x + PAD;
    hint.drawInRect(NSRect::new(
        NSPoint::new(x, origin.y + PAD),
        NSSize::new(width, hint_height),
    ));
    name.drawInRect(NSRect::new(
        NSPoint::new(x, origin.y + PAD + hint_height + 2.0),
        NSSize::new(width, name_height),
    ));
}

fn styled(
    words: &str,
    font: &NSFont,
    color: &NSColor,
    alignment: NSTextAlignment,
) -> Retained<NSAttributedString> {
    let paragraph = NSMutableParagraphStyle::new();
    paragraph.setAlignment(alignment);
    paragraph.setLineBreakMode(NSLineBreakMode::ByWordWrapping);
    let font: &AnyObject = font.as_ref();
    let color: &AnyObject = color.as_ref();
    let paragraph: &AnyObject = paragraph.as_ref();
    let attributes = NSDictionary::<NSString, AnyObject>::from_slices(
        &[
            unsafe { NSFontAttributeName },
            unsafe { NSForegroundColorAttributeName },
            unsafe { NSParagraphStyleAttributeName },
        ],
        &[font, color, paragraph],
    );
    unsafe {
        NSAttributedString::initWithString_attributes(
            NSAttributedString::alloc(),
            &NSString::from_str(words),
            Some(&attributes),
        )
    }
}

fn measured(words: &NSAttributedString, width: f64) -> NSSize {
    words
        .boundingRectWithSize_options_context(
            NSSize::new(width, f64::MAX),
            NSStringDrawingOptions::UsesLineFragmentOrigin,
            None,
        )
        .size
}

fn height_within(words: &NSAttributedString, width: f64) -> f64 {
    measured(words, width).height.ceil()
}

fn width_within(words: &NSAttributedString, width: f64) -> f64 {
    measured(words, width).width.ceil()
}
