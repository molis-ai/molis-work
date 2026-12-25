//! Notification Center, for the desktop shell: asking the person, posting a banner, taking it down and hearing what they pressed.

use crate::native_language::{text, words};
use crate::system_notices::{self, Delivery};
use crate::system_notices_watch_macos::{self as watch, Banner};
use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
use objc2_foundation::{
    NSArray, NSBundle, NSDate, NSError, NSISO8601DateFormatOptions, NSISO8601DateFormatter,
    NSObjectProtocol, NSSet, NSString,
};
use objc2_user_notifications::{
    UNAlertStyle, UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent,
    UNNotification, UNNotificationAction, UNNotificationActionOptions, UNNotificationCategory,
    UNNotificationCategoryOptions, UNNotificationDefaultActionIdentifier,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSettings, UNNotificationSound, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};
use std::ptr::NonNull;
use std::sync::mpsc::sync_channel;
use std::time::Duration;
use tauri::AppHandle;

const SAMPLE: &str = "sample";
const CATEGORY: &str = "notice";
const LATER: &str = "later-hour";
const ANSWER_WAIT: Duration = Duration::from_secs(2);

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "MolisWorkNoticeDelegate"]
    #[ivars = AppHandle]
    struct NoticeDelegate;

    unsafe impl NSObjectProtocol for NoticeDelegate {}

    unsafe impl UNUserNotificationCenterDelegate for NoticeDelegate {
        // The app being in front changes nothing: a page keeps back what the person has before them (`WINDOWS_FIRST_MS` in the Host).
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            present: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            present.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            let request = response.notification().request();
            let (id, action) = (
                request.identifier().to_string(),
                response.actionIdentifier(),
            );
            if id == SAMPLE {
                // It goes nowhere.
            } else if action.to_string() == LATER {
                let space = request.content().threadIdentifier().to_string();
                watch::later(self.ivars(), id, (!space.is_empty()).then_some(space));
            } else if *action == *unsafe { UNNotificationDefaultActionIdentifier } {
                system_notices::pressed(self.ivars(), id);
            }
            done.call(());
        }
    }
);

/// None for a bare program (`cargo run`): asking for the center there ends the process.
fn center() -> Option<Retained<UNUserNotificationCenter>> {
    let app = NSBundle::mainBundle().bundlePath().to_string();
    app.ends_with(".app")
        .then(UNUserNotificationCenter::currentNotificationCenter)
}

/// Before the app has finished starting, so that a press that started it is heard.
pub(crate) fn install(app: AppHandle) {
    let Some(center) = center() else {
        return;
    };
    let delegate = NoticeDelegate::alloc().set_ivars(app);
    let delegate: Retained<NoticeDelegate> = unsafe { msg_send![super(delegate), init] };
    center.setDelegate(Some(objc2::runtime::ProtocolObject::from_ref(&*delegate)));
    // The center does not keep it, and it is needed until the app ends.
    std::mem::forget(delegate);
    register_buttons(&center);
}

/// The system takes this in its own time: one posted right after the first time may come without the button.
fn register_buttons(center: &UNUserNotificationCenter) {
    center.setNotificationCategories(&NSSet::from_retained_slice(&[category()]));
}

/// Fails when the system did not say in time.
pub(crate) fn delivery() -> Result<Delivery, String> {
    let Some(center) = center() else {
        return Ok(Delivery::None);
    };
    let (answer, answered) = sync_channel(1);
    let settings = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        let settings = unsafe { settings.as_ref() };
        let _ = answer.try_send(delivery_of(
            settings.authorizationStatus(),
            settings.alertStyle(),
        ));
    });
    center.getNotificationSettingsWithCompletionHandler(&settings);
    answered
        .recv_timeout(ANSWER_WAIT)
        .map_err(|_| "no answer about notification settings".into())
}

fn delivery_of(status: UNAuthorizationStatus, style: UNAlertStyle) -> Delivery {
    match status {
        UNAuthorizationStatus::NotDetermined => Delivery::Unasked,
        UNAuthorizationStatus::Denied => Delivery::Off,
        _ if style == UNAlertStyle::None => Delivery::Off,
        _ => Delivery::On,
    }
}

/// The system asks the person, once ever; `answered` runs when they have.
pub(crate) fn ask(answered: impl Fn(bool) + 'static) {
    let Some(center) = center() else {
        return;
    };
    let answered = RcBlock::new(move |granted: Bool, error: *mut NSError| {
        if let Some(error) = unsafe { error.as_ref() } {
            eprintln!("notifications not allowed: {error}");
        }
        answered(granted.as_bool());
    });
    center.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert
            | UNAuthorizationOptions::Badge
            | UNAuthorizationOptions::Sound,
        &answered,
    );
}

pub(crate) fn post(banner: &Banner) {
    let space = banner.partition_id.as_deref().unwrap_or_default();
    add(
        &banner.notification_id,
        [&banner.title, &banner.subtitle, &banner.body],
        Some(space),
    );
}

pub(crate) fn post_sample() {
    add(SAMPLE, [text(words::NOTICE_SAMPLE), "", ""], None);
}

/// `space` is where a notice was said; a sample has none and nothing to be done with it.
fn add(id: &str, [title, subtitle, body]: [&str; 3], space: Option<&str>) {
    let Some(center) = center() else {
        return;
    };
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setSubtitle(&NSString::from_str(subtitle));
    content.setBody(&NSString::from_str(body));
    content.setSound(Some(&UNNotificationSound::defaultSound()));
    if let Some(space) = space {
        content.setThreadIdentifier(&NSString::from_str(space));
        content.setCategoryIdentifier(&NSString::from_str(CATEGORY));
        // Said again with each one: the button follows the interface language.
        register_buttons(&center);
    }
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(id),
        &content,
        None,
    );
    let added = RcBlock::new(|error: *mut NSError| {
        if let Some(error) = unsafe { error.as_ref() } {
            eprintln!("notification not shown: {error}");
        }
    });
    center.addNotificationRequest_withCompletionHandler(&request, Some(&added));
}

fn category() -> Retained<UNNotificationCategory> {
    let later = UNNotificationAction::actionWithIdentifier_title_options(
        &NSString::from_str(LATER),
        &NSString::from_str(text(words::NOTICE_LATER_HOUR)),
        UNNotificationActionOptions::empty(),
    );
    UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
        &NSString::from_str(CATEGORY),
        &NSArray::from_retained_slice(&[later]),
        &NSArray::new(),
        UNNotificationCategoryOptions::empty(),
    )
}

/// Seen, done or no longer news: it leaves Notification Center too, those of an earlier run among them.
pub(crate) fn take_down_all_but(standing: Vec<String>) {
    let Some(center) = center() else {
        return;
    };
    let delivered = RcBlock::new(move |delivered: NonNull<NSArray<UNNotification>>| {
        let gone: Vec<Retained<NSString>> = unsafe { delivered.as_ref() }
            .iter()
            .map(|one| one.request().identifier())
            .filter(|id| {
                let id = id.to_string();
                id != SAMPLE && !standing.contains(&id)
            })
            .collect();
        if gone.is_empty() {
            return;
        }
        if let Some(center) = self::center() {
            center
                .removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&gone));
        }
    });
    center.getDeliveredNotificationsWithCompletionHandler(&delivered);
}

/// The time an hour from now, written as the Host writes one.
pub(crate) fn in_an_hour() -> String {
    let format = NSISO8601DateFormatter::new();
    format.setFormatOptions(
        NSISO8601DateFormatOptions::WithInternetDateTime
            | NSISO8601DateFormatOptions::WithFractionalSeconds,
    );
    format
        .stringFromDate(&NSDate::dateWithTimeIntervalSinceNow(3600.0))
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_banner_goes_to_the_system_only_where_the_person_lets_it_show_one() {
        let banner = UNAlertStyle::Banner;
        for (status, style, expected) in [
            (UNAuthorizationStatus::Authorized, banner, Delivery::On),
            (UNAuthorizationStatus::Denied, banner, Delivery::Off),
            (
                UNAuthorizationStatus::Authorized,
                UNAlertStyle::None,
                Delivery::Off,
            ),
            (
                UNAuthorizationStatus::NotDetermined,
                UNAlertStyle::None,
                Delivery::Unasked,
            ),
        ] {
            assert_eq!(delivery_of(status, style), expected, "{status:?} {style:?}");
        }
    }

    #[test]
    fn a_bare_program_gives_the_system_nothing() {
        assert_eq!(delivery(), Ok(Delivery::None));
        take_down_all_but(Vec::new());
    }

    #[test]
    fn an_hour_from_now_is_written_with_milliseconds_in_utc() {
        let at = in_an_hour();
        assert_eq!(at.len(), "2026-12-24T16:00:00.000Z".len(), "{at}");
        assert!(at.ends_with('Z') && at.as_bytes()[19] == b'.', "{at}");
    }
}
