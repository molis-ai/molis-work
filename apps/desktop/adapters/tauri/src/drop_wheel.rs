//! The edge wheel: where it opens, what it offers and what a drag does to it.
//!
//! While something is dragged, resting at the right edge of the screen opens half a ring there. Each sector is a place the
//! thing can go. Coordinates match AppKit: origin bottom-left, y grows up; angles are degrees, counterclockwise from the right.

use std::sync::Arc;
use std::time::{Duration, Instant};

pub const INNER_RADIUS: f64 = 84.0;
pub const OUTER_RADIUS: f64 = 188.0;
/// Half the gap between two sectors, in degrees.
pub const SECTOR_GAP: f64 = 0.7;
/// How close to the edge the pointer rests for the wheel to open.
pub const EDGE_BAND: f64 = 44.0;
pub const LEAVE_SLOP: f64 = 18.0;
/// The top of a screen belongs to browser tabs and the menu bar.
pub const TAB_SAFE: f64 = 80.0;
/// Room for the shadow around the ring and the caption.
pub const SHADOW_ROOM: f64 = 30.0;
pub const CAPTION_WIDTH: f64 = 240.0;
pub const CAPTION_GAP: f64 = 18.0;
pub const REVEAL_DELAY: Duration = Duration::from_millis(180);
pub const REVEAL_FADE: Duration = Duration::from_millis(200);
pub const CONCEAL_DURATION: Duration = Duration::from_millis(120);

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

impl Point {
    pub fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    pub fn distance(self, other: Self) -> f64 {
        (self.x - other.x).hypot(self.y - other.y)
    }
}

/// The part of a display the wheel may use: a Dock on the right keeps its own strip.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area {
    pub right: f64,
    pub bottom: f64,
    pub top: f64,
}

/// A plugin's entry that takes a file, in the space it was offered for (`hand_over`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    /// The route prefix of that space.
    pub space: String,
    pub capability_id: String,
    pub provider_id: String,
    pub intake_id: String,
    /// The plugin's words, in the language the app shows.
    pub title: String,
    /// What letting go there does with what is being dragged.
    pub hint: String,
    /// It works from what a file is called, so a folder too large to copy goes there too.
    pub name_only: bool,
}

/// Where a drop on the wheel can go. The wheel only places things: what to do with them is chosen there.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Destination {
    /// Kept until it is needed.
    Shelf,
    /// Into the Assistant's message box; nothing starts until the person says what to do.
    Assistant,
    /// Made into what this plugin's entry makes, at once; it can be taken back.
    Plugin(Arc<Place>),
    /// Kept on the Shelf, with Molis opened on it to pick another place.
    More,
}

/// More sectors than this are too narrow to read and to hit; the other places are under 更多….
const MOST_PLACES: usize = 4;

pub fn destinations(places: &[Arc<Place>]) -> Vec<Destination> {
    let offered = places.iter().take(MOST_PLACES).cloned();
    [Destination::Shelf, Destination::Assistant]
        .into_iter()
        .chain(offered.map(Destination::Plugin))
        .chain([Destination::More])
        .collect()
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum WheelFrame {
    Hidden,
    /// The pointer has just come to rest at the edge: ask again after `REVEAL_DELAY`, it may not move until then.
    Arming,
    Visible {
        center: Point,
        hot: Option<usize>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MouseUpOutcome {
    Ignore,
    Hide,
    Admit(Destination),
}

pub fn window_size() -> (f64, f64) {
    (
        SHADOW_ROOM + CAPTION_WIDTH + CAPTION_GAP + OUTER_RADIUS,
        (OUTER_RADIUS + SHADOW_ROOM) * 2.0,
    )
}

/// The window's bottom-left corner: its right side is the edge the ring stands on.
pub fn window_origin(center: Point) -> Point {
    let (width, height) = window_size();
    Point::new(center.x - width, center.y - height / 2.0)
}

fn at_edge(mouse: Point, area: Area) -> bool {
    mouse.x >= area.right - EDGE_BAND
        && mouse.x <= area.right
        && mouse.y < area.top - TAB_SAFE
        && mouse.y >= area.bottom
}

/// Level with the pointer, moved only as far as the whole ring needs to fit.
fn wheel_center(mouse: Point, area: Area) -> Point {
    let room = OUTER_RADIUS + SHADOW_ROOM;
    let (low, high) = (area.bottom + room, area.top - room);
    let y = if low <= high {
        mouse.y.clamp(low, high)
    } else {
        (area.bottom + area.top) / 2.0
    };
    Point::new(area.right, y)
}

pub fn left_range(mouse: Point, center: Point) -> bool {
    mouse.distance(center) > OUTER_RADIUS + LEAVE_SLOP
}

/// The first sector is at the top; the rest follow down the edge. The ends lie flat against the edge, without a gap.
pub fn sector_angles(index: usize, count: usize) -> (f64, f64) {
    let each = 180.0 / count as f64;
    let start = 90.0 + index as f64 * each;
    let gap = |at_end: bool| if at_end { 0.0 } else { SECTOR_GAP };
    (
        start + gap(index == 0),
        start + each - gap(index + 1 == count),
    )
}

/// The sector under the pointer. A gap belongs to the sector it borders, so moving across the ring never drops the choice.
pub fn sector_at(mouse: Point, center: Point, count: usize) -> Option<usize> {
    let distance = mouse.distance(center);
    if count == 0 || !(INNER_RADIUS..=OUTER_RADIUS).contains(&distance) || mouse.x > center.x {
        return None;
    }
    let angle = (mouse.y - center.y)
        .atan2(mouse.x - center.x)
        .to_degrees()
        .rem_euclid(360.0);
    let index = ((angle - 90.0) / (180.0 / count as f64)) as usize;
    Some(index.min(count - 1))
}

const IMAGE: &[&str] = &[
    "public.tiff",
    "public.png",
    "public.jpeg",
    "public.jpeg-2000",
    "public.gif",
    "com.compuserve.gif",
    "public.heic",
    "public.heif",
    "NSPasteboardTypeTIFF",
    "NSPasteboardTypePNG",
];
const RICH: &[&str] = &["public.rtf", "NSRTFPboardType"];
const PROMISED: &[&str] = &[
    "WebURLsWithTitlesPboardType",
    "com.apple.webkit.WebURLsWithTitles",
    "org.chromium.bookmark-entry",
    "org.chromium.bookmark-dictionary-list",
    "com.apple.pasteboard.promised-file-url",
    "com.apple.pasteboard.promised-file-content-type",
    "NSPromiseContentsPboardType",
];

pub fn has_drag_cargo(types: &[&str], has_files: bool, has_text: bool, has_http_url: bool) -> bool {
    if has_files || has_text || has_http_url {
        return true;
    }
    types.iter().any(|item| {
        PROMISED.iter().any(|name| item == name)
            || IMAGE.iter().any(|name| item == name)
            || RICH.iter().any(|name| item == name)
    })
}

#[cfg(test)]
pub fn dummy_drag_is_empty(types: &[&str]) -> bool {
    !has_drag_cargo(types, false, false, false)
}

pub fn new_drag_has_payload(change: isize, consumed: isize, has_cargo: bool) -> bool {
    change != consumed && has_cargo
}

pub fn panel_takes_drop(over_panel: bool, wheel_owns_drop: bool) -> bool {
    over_panel && !wheel_owns_drop
}

/// Shelf's side tab as the page reports it (`shelf_surface_changed`): CSS pixels from the top-left of the
/// window's content. The page is not trusted for this: a box that is not finite, starts above or left of the
/// content, has no area or does not fit the content is dropped, and then there is no Shelf panel to drop on.
#[derive(Clone, Copy, Debug, PartialEq, serde::Deserialize)]
pub struct PanelBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl PanelBox {
    /// The same box in screen points, for a page shown at `zoom`.
    pub fn on_screen(self, zoom: f64) -> Self {
        Self {
            x: self.x * zoom,
            y: self.y * zoom,
            width: self.width * zoom,
            height: self.height * zoom,
        }
    }
}

/// The reported box, if it is one (finite, at or after the content's origin, with area).
pub fn reported_panel(panel: Option<PanelBox>) -> Option<PanelBox> {
    let panel = panel?;
    let finite = [panel.x, panel.y, panel.width, panel.height]
        .iter()
        .all(|value| value.is_finite());
    (finite && panel.x >= 0.0 && panel.y >= 0.0 && panel.width > 0.0 && panel.height > 0.0)
        .then_some(panel)
}

/// Whether `mouse` (screen, AppKit: origin bottom-left) is over the reported box, given the window content's
/// screen rect. A box that does not fit the content (one pixel of rounding allowed) is never hit.
pub fn over_reported_panel(mouse: Point, panel: PanelBox, content: (Point, f64, f64)) -> bool {
    let (origin, width, height) = content;
    if panel.x + panel.width > width + 1.0 || panel.y + panel.height > height + 1.0 {
        return false;
    }
    let left = origin.x + panel.x;
    let bottom = origin.y + height - panel.y - panel.height;
    mouse.x >= left
        && mouse.x < left + panel.width
        && mouse.y >= bottom
        && mouse.y < bottom + panel.height
}

#[derive(Debug)]
pub struct DropWheelSession {
    pub show_wheel: bool,
    destinations: Vec<Destination>,
    dragging: bool,
    // A drag that starts at the edge (an icon in the desktop's last column) is not on its way to the wheel yet.
    away_from_edge: bool,
    resting_since: Option<Instant>,
    center: Option<Point>,
    did_admit: bool,
}

impl Default for DropWheelSession {
    fn default() -> Self {
        Self {
            show_wheel: true,
            destinations: destinations(&[]),
            dragging: false,
            away_from_edge: false,
            resting_since: None,
            center: None,
            did_admit: false,
        }
    }
}

impl DropWheelSession {
    /// What the wheel offers when it next opens. An open one keeps its sectors: they do not move under the pointer.
    pub fn offer(&mut self, places: &[Arc<Place>]) {
        if self.center.is_none() {
            self.destinations = destinations(places);
        }
    }

    pub fn destinations(&self) -> &[Destination] {
        &self.destinations
    }

    pub fn wheel_owns(&self, mouse: Point) -> bool {
        self.center.is_some_and(|center| !left_range(mouse, center))
    }

    pub fn on_drag(
        &mut self,
        mouse: Point,
        now: Instant,
        has_payload: bool,
        over_panel: bool,
        area: Area,
    ) -> WheelFrame {
        if !self.dragging && !has_payload {
            return WheelFrame::Hidden;
        }
        self.dragging = true;
        if let Some(center) = self.center {
            // In a corner the ring stands further along the edge than the pointer: resting there does not count as leaving.
            let resting = at_edge(mouse, area) && wheel_center(mouse, area) == center;
            if self.show_wheel && (resting || !left_range(mouse, center)) {
                return WheelFrame::Visible {
                    center,
                    hot: sector_at(mouse, center, self.destinations.len()),
                };
            }
            self.center = None;
            self.resting_since = None;
            return WheelFrame::Hidden;
        }
        let edge = at_edge(mouse, area);
        self.away_from_edge |= !edge;
        if !edge || !self.away_from_edge || !self.show_wheel || over_panel {
            self.resting_since = None;
            return WheelFrame::Hidden;
        }
        let Some(since) = self.resting_since else {
            self.resting_since = Some(now);
            return WheelFrame::Arming;
        };
        if now.duration_since(since) < REVEAL_DELAY {
            return WheelFrame::Hidden;
        }
        let center = wheel_center(mouse, area);
        self.center = Some(center);
        WheelFrame::Visible {
            center,
            hot: sector_at(mouse, center, self.destinations.len()),
        }
    }

    pub fn on_up(&mut self, mouse: Point, over_panel: bool) -> MouseUpOutcome {
        let destination = if panel_takes_drop(over_panel, self.wheel_owns(mouse)) {
            Some(Destination::Shelf)
        } else {
            self.center
                .and_then(|center| sector_at(mouse, center, self.destinations.len()))
                .map(|index| self.destinations[index].clone())
        };
        let outcome = match destination {
            _ if !self.dragging => MouseUpOutcome::Ignore,
            Some(destination) if !self.did_admit => MouseUpOutcome::Admit(destination),
            _ => MouseUpOutcome::Hide,
        };
        self.reset();
        outcome
    }

    pub fn mark_admitted(&mut self) {
        self.did_admit = true;
    }

    pub fn already_admitted(&self) -> bool {
        self.did_admit
    }

    pub fn is_dragging(&self) -> bool {
        self.dragging
    }

    pub fn reset(&mut self) {
        *self = Self {
            show_wheel: self.show_wheel,
            destinations: std::mem::take(&mut self.destinations),
            ..Self::default()
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHELF_TAB: PanelBox = PanelBox {
        x: 900.0,
        y: 32.0,
        width: 360.0,
        height: 700.0,
    };

    const SCREEN: Area = Area {
        right: 1440.0,
        bottom: 0.0,
        top: 900.0,
    };

    /// A session whose wheel has opened level with `y`, and when.
    fn opened(y: f64) -> (DropWheelSession, Point, Instant) {
        let mut session = DropWheelSession::default();
        session.offer(&[place("待办"), place("文档")]);
        let start = Instant::now();
        let edge = Point::new(1430.0, y);
        session.on_drag(Point::new(700.0, y), start, true, false, SCREEN);
        assert_eq!(
            session.on_drag(edge, start, true, false, SCREEN),
            WheelFrame::Arming
        );
        let later = start + REVEAL_DELAY;
        let WheelFrame::Visible { center, .. } = session.on_drag(edge, later, true, false, SCREEN)
        else {
            panic!("the wheel opens after resting at the edge");
        };
        (session, center, later)
    }

    fn place(title: &str) -> Arc<Place> {
        Arc::new(Place {
            space: "/projects/prj_1".into(),
            capability_id: format!("{title}.create"),
            provider_id: title.into(),
            intake_id: title.into(),
            title: title.into(),
            hint: String::new(),
            name_only: false,
        })
    }

    fn middle_of(index: usize, count: usize, center: Point) -> Point {
        let (start, end) = sector_angles(index, count);
        let angle = ((start + end) / 2.0).to_radians();
        let radius = (INNER_RADIUS + OUTER_RADIUS) / 2.0;
        Point::new(
            center.x + radius * angle.cos(),
            center.y + radius * angle.sin(),
        )
    }

    #[test]
    fn s14_a_reported_shelf_box_that_is_not_a_box_is_refused() {
        assert_eq!(reported_panel(Some(SHELF_TAB)), Some(SHELF_TAB));
        assert_eq!(reported_panel(None), None);
        for bad in [
            PanelBox {
                x: f64::NAN,
                ..SHELF_TAB
            },
            PanelBox {
                width: f64::INFINITY,
                ..SHELF_TAB
            },
            PanelBox {
                x: -1.0,
                ..SHELF_TAB
            },
            PanelBox {
                y: -0.5,
                ..SHELF_TAB
            },
            PanelBox {
                width: 0.0,
                ..SHELF_TAB
            },
            PanelBox {
                height: -10.0,
                ..SHELF_TAB
            },
        ] {
            assert_eq!(reported_panel(Some(bad)), None, "{bad:?}");
        }
    }

    #[test]
    fn s14_the_wheel_takes_the_shelf_tab_only_where_it_is_on_screen() {
        // A 1280×800 content area whose bottom-left is at (100, 50) on screen.
        let content = (Point::new(100.0, 50.0), 1280.0, 800.0);
        // The tab's top-left is (1000, 818) on screen and its bottom-left (1000, 118).
        assert!(over_reported_panel(
            Point::new(1000.0, 118.0),
            SHELF_TAB,
            content
        ));
        assert!(over_reported_panel(
            Point::new(1359.0, 817.0),
            SHELF_TAB,
            content
        ));
        assert!(
            !over_reported_panel(Point::new(999.0, 400.0), SHELF_TAB, content),
            "the work area beside it"
        );
        assert!(
            !over_reported_panel(Point::new(1100.0, 117.0), SHELF_TAB, content),
            "below it"
        );
        assert!(
            !over_reported_panel(Point::new(1100.0, 819.0), SHELF_TAB, content),
            "the title bar above it"
        );
        // At 125% the same box reaches further right and down; the page still counts it in its own pixels.
        let zoomed = PanelBox {
            x: 720.0,
            y: 25.6,
            width: 288.0,
            height: 560.0,
        };
        assert!(!over_reported_panel(
            Point::new(1300.0, 400.0),
            zoomed,
            content
        ));
        assert!(over_reported_panel(
            Point::new(1300.0, 400.0),
            zoomed.on_screen(1.25),
            content
        ));
        // A box wider or taller than the content is never hit, wherever the mouse is.
        let wide = PanelBox {
            width: 1000.0,
            ..SHELF_TAB
        };
        assert!(!over_reported_panel(
            Point::new(1100.0, 400.0),
            wide,
            content
        ));
        let tall = PanelBox {
            height: 900.0,
            ..SHELF_TAB
        };
        assert!(!over_reported_panel(
            Point::new(1100.0, 400.0),
            tall,
            content
        ));
    }

    #[test]
    fn the_wheel_offers_places_from_the_top_of_the_edge_down_and_never_a_recipe() {
        let (todo, pages) = (place("待办"), place("文档"));
        assert_eq!(
            destinations(&[todo.clone(), pages.clone()]),
            [
                Destination::Shelf,
                Destination::Assistant,
                Destination::Plugin(todo.clone()),
                Destination::Plugin(pages),
                Destination::More
            ]
        );
        let many = vec![todo; 9];
        assert_eq!(destinations(&many).len(), MOST_PLACES + 3);
        for count in 1..=7 {
            let center = Point::new(1440.0, 450.0);
            let mut last = f64::INFINITY;
            for index in 0..count {
                let (start, end) = sector_angles(index, count);
                let angle = ((start + end) / 2.0).to_radians();
                let point = Point::new(
                    center.x + 130.0 * angle.cos(),
                    center.y + 130.0 * angle.sin(),
                );
                assert_eq!(sector_at(point, center, count), Some(index));
                assert!(point.y < last && point.x <= center.x);
                last = point.y;
            }
        }
    }

    #[test]
    fn the_ring_meets_the_edge_without_a_gap() {
        assert_eq!(sector_angles(0, 3).0, 90.0);
        assert_eq!(sector_angles(2, 3).1, 270.0);
        assert!(sector_angles(0, 3).1 < sector_angles(1, 3).0);
        assert_eq!(sector_angles(0, 1), (90.0, 270.0));
    }

    #[test]
    fn only_the_ring_is_a_place() {
        let center = Point::new(1440.0, 450.0);
        let at = |distance: f64| sector_at(Point::new(center.x - distance, center.y), center, 3);
        assert_eq!(at(10.0), None, "the hole lets the person change their mind");
        assert_eq!(at(INNER_RADIUS + 1.0), Some(1));
        assert_eq!(at(OUTER_RADIUS - 1.0), Some(1));
        assert_eq!(at(OUTER_RADIUS + 1.0), None);
        assert_eq!(sector_at(center, center, 0), None);
    }

    #[test]
    fn it_opens_only_after_resting_at_the_right_edge() {
        let mut session = DropWheelSession::default();
        let start = Instant::now();
        let later = start + REVEAL_DELAY * 3;
        for middle in [Point::new(700.0, 450.0), Point::new(1300.0, 450.0)] {
            assert_eq!(
                session.on_drag(middle, later, true, false, SCREEN),
                WheelFrame::Hidden,
                "dragging about the screen opens nothing"
            );
        }
        let edge = Point::new(1430.0, 450.0);
        assert_eq!(
            session.on_drag(edge, later, true, false, SCREEN),
            WheelFrame::Arming
        );
        assert_eq!(
            session.on_drag(
                edge,
                later + Duration::from_millis(100),
                true,
                false,
                SCREEN
            ),
            WheelFrame::Hidden,
            "passing the edge on the way to another display opens nothing"
        );
        assert!(matches!(
            session.on_drag(edge, later + REVEAL_DELAY, true, false, SCREEN),
            WheelFrame::Visible { hot: None, .. }
        ));
    }

    #[test]
    fn a_drag_that_starts_at_the_edge_has_to_leave_it_first() {
        let mut session = DropWheelSession::default();
        let start = Instant::now();
        let edge = Point::new(1430.0, 450.0);
        session.on_drag(edge, start, true, false, SCREEN);
        assert_eq!(
            session.on_drag(edge, start + REVEAL_DELAY * 4, true, false, SCREEN),
            WheelFrame::Hidden
        );
        session.on_drag(Point::new(1200.0, 450.0), start, true, false, SCREEN);
        assert_eq!(
            session.on_drag(edge, start, true, false, SCREEN),
            WheelFrame::Arming
        );
    }

    #[test]
    fn the_whole_ring_fits_wherever_the_pointer_rests() {
        for y in [2.0, 300.0, 450.0, 810.0] {
            let (mut session, center, later) = opened(y);
            assert!(
                matches!(
                    session.on_drag(Point::new(1430.0, y), later, true, false, SCREEN),
                    WheelFrame::Visible { .. }
                ),
                "it does not close under a pointer that has not moved ({y})"
            );
            assert_eq!(center.x, SCREEN.right);
            assert!(center.y - OUTER_RADIUS >= SCREEN.bottom);
            assert!(center.y + OUTER_RADIUS <= SCREEN.top);
        }
        assert_eq!(opened(450.0).1.y, 450.0, "level with the pointer");
        let short = Area {
            top: 300.0,
            ..SCREEN
        };
        assert_eq!(wheel_center(Point::new(1430.0, 10.0), short).y, 150.0);
        let (width, height) = window_size();
        let origin = window_origin(Point::new(1440.0, 450.0));
        assert_eq!((origin.x + width, origin.y + height / 2.0), (1440.0, 450.0));
    }

    #[test]
    fn each_sector_admits_to_its_own_place_once() {
        let all = destinations(&[place("待办"), place("文档")]);
        for (index, destination) in all.iter().cloned().enumerate() {
            let (mut session, center, later) = opened(450.0);
            let point = middle_of(index, all.len(), center);
            assert_eq!(
                session.on_drag(point, later, true, false, SCREEN),
                WheelFrame::Visible {
                    center,
                    hot: Some(index)
                }
            );
            assert_eq!(
                session.on_up(point, false),
                MouseUpOutcome::Admit(destination)
            );
            assert!(!session.is_dragging());
            assert_eq!(session.on_up(point, false), MouseUpOutcome::Ignore);

            let (mut session, center, _) = opened(450.0);
            session.mark_admitted();
            assert_eq!(
                session.on_up(middle_of(index, all.len(), center), false),
                MouseUpOutcome::Hide,
                "the drop AppKit already delivered is not taken twice"
            );
        }
    }

    #[test]
    fn a_list_that_arrives_late_waits_for_the_next_time_the_wheel_opens() {
        let (mut session, center, _) = opened(450.0);
        session.offer(&[]);
        assert_eq!(session.destinations().len(), 5, "an open wheel stays");
        session.on_up(center, false);
        session.offer(&[]);
        assert_eq!(session.destinations().len(), 3);
    }

    #[test]
    fn letting_go_in_the_hole_puts_nothing_anywhere() {
        let (mut session, center, _) = opened(450.0);
        assert_eq!(
            session.on_up(Point::new(center.x - 5.0, center.y), false),
            MouseUpOutcome::Hide
        );
    }

    #[test]
    fn moving_away_closes_it_and_coming_back_opens_it_again() {
        let (mut session, center, later) = opened(450.0);
        let away = Point::new(center.x - OUTER_RADIUS - LEAVE_SLOP - 8.0, center.y);
        assert_eq!(
            session.on_drag(away, later, true, false, SCREEN),
            WheelFrame::Hidden
        );
        assert_eq!(
            session.on_drag(middle_of(2, 5, center), later, true, false, SCREEN),
            WheelFrame::Hidden,
            "a closed wheel has no places"
        );
        let edge = Point::new(1430.0, 450.0);
        assert_eq!(
            session.on_drag(edge, later, true, false, SCREEN),
            WheelFrame::Arming
        );
        assert!(matches!(
            session.on_drag(edge, later + REVEAL_DELAY, true, false, SCREEN),
            WheelFrame::Visible { .. }
        ));
        assert_eq!(
            session.on_drag(Point::new(1430.0, 150.0), later, true, false, SCREEN),
            WheelFrame::Hidden,
            "sliding along the edge leaves the ring behind too"
        );
    }

    #[test]
    fn the_top_of_the_screen_and_the_open_shelf_keep_their_own_drops() {
        let start = Instant::now();
        for (edge, over_panel) in [
            (Point::new(1430.0, 830.0), false),
            (Point::new(1430.0, 450.0), true),
        ] {
            let mut session = DropWheelSession::default();
            session.on_drag(Point::new(700.0, 450.0), start, true, false, SCREEN);
            for wait in [0, 4] {
                assert_eq!(
                    session.on_drag(edge, start + REVEAL_DELAY * wait, true, over_panel, SCREEN),
                    WheelFrame::Hidden
                );
            }
        }
    }

    #[test]
    fn a_wheel_switched_off_never_opens_but_the_shelf_still_takes_drops() {
        let mut session = DropWheelSession {
            show_wheel: false,
            ..Default::default()
        };
        let start = Instant::now();
        session.on_drag(Point::new(700.0, 450.0), start, true, false, SCREEN);
        let edge = Point::new(1430.0, 450.0);
        for wait in [0, 4] {
            assert_eq!(
                session.on_drag(edge, start + REVEAL_DELAY * wait, true, false, SCREEN),
                WheelFrame::Hidden
            );
        }
        assert_eq!(
            session.on_up(edge, true),
            MouseUpOutcome::Admit(Destination::Shelf)
        );
        assert!(!session.show_wheel, "a finished drag keeps the setting");
    }

    #[test]
    fn a_drag_with_nothing_new_on_the_board_is_not_a_drag() {
        let mut session = DropWheelSession::default();
        let edge = Point::new(1430.0, 450.0);
        let now = Instant::now();
        assert_eq!(
            session.on_drag(edge, now, false, false, SCREEN),
            WheelFrame::Hidden
        );
        assert!(!session.is_dragging());
        assert_eq!(session.on_up(edge, false), MouseUpOutcome::Ignore);
        // Once under way, a board the source app empties does not end it.
        let (mut session, center, later) = opened(450.0);
        assert_eq!(
            session.on_drag(edge, later, false, false, SCREEN),
            WheelFrame::Visible { center, hot: None }
        );
    }

    #[test]
    fn dummy_chromium_type_is_not_cargo_and_url_text_is() {
        assert!(dummy_drag_is_empty(&["org.chromium.drag-dummy-type"]));
        assert!(!has_drag_cargo(&["public.item"], false, false, false));
        assert!(!has_drag_cargo(
            &["org.chromium.drag-dummy-type", "public.item"],
            false,
            false,
            false
        ));
        assert!(!has_drag_cargo(
            &["public.html", "public.item"],
            false,
            false,
            false
        ));
        assert!(has_drag_cargo(
            &["public.utf8-plain-text"],
            false,
            true,
            false
        ));
        assert!(has_drag_cargo(
            &["com.apple.pasteboard.promised-file-url"],
            false,
            false,
            false
        ));
        assert!(has_drag_cargo(&["public.tiff"], false, false, false));
        assert!(!has_drag_cargo(&[], false, false, false));
        assert!(!new_drag_has_payload(5, 5, true));
        assert!(new_drag_has_payload(6, 5, true));
        assert!(!new_drag_has_payload(6, 5, false));
    }

    #[test]
    fn panel_drop_beats_the_wheel_only_when_the_wheel_does_not_own_the_route() {
        assert!(panel_takes_drop(true, false));
        assert!(!panel_takes_drop(false, false));
        assert!(!panel_takes_drop(true, true));
    }
}
