//! The places plugins offer for something let go on the edge wheel (`accepts` with a file in their creation entry): which ones the
//! space in the main window has, handing a drop to one, and taking it back. The Host decides all three; the shell names no plugin.

use crate::drop_wheel::Place;
use crate::native_language::active_tag;
use crate::shelf_http::{get_json, post_json_within};
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::Url;

/// The person's own space, where a page outside any project belongs.
const PERSONAL_SPACE: &str = "/projects/personal";
/// Reading a long document takes a while; nothing else about a drop does.
const HAND_OVER_WAIT: Duration = Duration::from_secs(120);

/// The route prefix of the space the page at `url` shows.
pub fn space_of(url: &Url) -> String {
    let mut parts = url.path().split('/').skip(1);
    match (parts.next(), parts.next()) {
        (Some("projects"), Some(id)) if !id.is_empty() => format!("/projects/{id}"),
        _ => PERSONAL_SPACE.to_string(),
    }
}

#[derive(Deserialize)]
struct Places {
    places: Vec<OfferedPlace>,
}

#[derive(Deserialize)]
struct OfferedPlace {
    action: OfferedAction,
    intake_id: String,
    title: String,
    hint: String,
}

#[derive(Deserialize)]
struct OfferedAction {
    capability_id: String,
    provider_id: String,
}

fn parse_places(space: &str, payload: &str) -> Option<Vec<Arc<Place>>> {
    let offered: Places = serde_json::from_str(payload).ok()?;
    Some(
        offered
            .places
            .into_iter()
            .map(|place| {
                Arc::new(Place {
                    space: space.to_string(),
                    capability_id: place.action.capability_id,
                    provider_id: place.action.provider_id,
                    intake_id: place.intake_id,
                    title: place.title,
                    hint: place.hint,
                })
            })
            .collect(),
    )
}

static KNOWN: Mutex<Vec<Arc<Place>>> = Mutex::new(Vec::new());
static ASKING: AtomicBool = AtomicBool::new(false);
// The space and language the list was last read for.
static READ_FOR: Mutex<Option<(String, String)>> = Mutex::new(None);

/// The places of `space` as last read. A drag cannot wait for the Host, so it uses these while a fresh list is on its way.
pub fn places(space: &str) -> Vec<Arc<Place>> {
    KNOWN
        .lock()
        .map(|known| {
            known
                .iter()
                .filter(|place| place.space == space)
                .cloned()
                .collect()
        })
        .unwrap_or_default()
}

/// Reads the list ahead of the first drag, when the main window shows another space or language than it was read for.
pub fn prepare(space: String) {
    let wanted = (space, active_tag());
    let read = READ_FOR
        .lock()
        .is_ok_and(|read| read.as_ref() == Some(&wanted));
    if !read {
        refresh(wanted.0);
    }
}

/// Reads the list again on a worker. An answer that does not come leaves what is known.
pub fn refresh(space: String) {
    if ASKING.swap(true, Ordering::AcqRel) {
        return;
    }
    thread::spawn(move || {
        let language = active_tag();
        let answer = get_json(&format!("{space}/api/contextual/places"));
        if let Some(places) = answer
            .ok()
            .and_then(|payload| parse_places(&space, &payload))
        {
            if let (Ok(mut known), Ok(mut read)) = (KNOWN.lock(), READ_FOR.lock()) {
                *known = places;
                *read = Some((space, language));
            }
        }
        ASKING.store(false, Ordering::Release);
    });
}

/// What to hand over: the words themselves, or files already on the Shelf.
pub enum Handed<'a> {
    Words(&'a str),
    Files(&'a [String]),
}

/// What became of one thing handed over.
#[derive(Debug, PartialEq)]
pub enum Made {
    /// With what takes it back, when the Host gave it.
    Done(Option<String>),
    Refused(String),
}

#[derive(Deserialize)]
struct MadeAnswer {
    made: Vec<MadeItem>,
}

#[derive(Deserialize)]
struct MadeItem {
    undo_token: Option<String>,
    error: Option<String>,
}

fn parse_made(payload: &str) -> Option<Vec<Made>> {
    let answer: MadeAnswer = serde_json::from_str(payload).ok()?;
    Some(
        answer
            .made
            .into_iter()
            .map(|item| match item.error {
                Some(error) => Made::Refused(error),
                None => Made::Done(item.undo_token),
            })
            .collect(),
    )
}

fn request(place: &Place, handed: &Handed<'_>, request_id: &str) -> serde_json::Value {
    let mut body = serde_json::json!({
        "action": { "capability_id": place.capability_id, "provider_id": place.provider_id },
        "intake_id": place.intake_id,
        "request_id": request_id,
    });
    match handed {
        Handed::Words(words) => body["text"] = (*words).into(),
        Handed::Files(ids) => {
            body["subjects"] = ids
                .iter()
                .map(|id| serde_json::json!({ "kind": "shelf_item", "id": id }))
                .collect();
        }
    }
    body
}

/// One answer for each thing handed over, in their order.
pub fn hand_over(place: &Place, handed: &Handed<'_>) -> Result<Vec<Made>, String> {
    let body = request(place, handed, &crate::shelf_http::idempotency_key());
    let path = format!("{}/api/contextual/hand-over", place.space);
    let answer = post_json_within(&path, &body, HAND_OVER_WAIT)?;
    parse_made(&answer).ok_or_else(crate::shelf_http::bad_response_message)
}

/// Spends what takes an Item back. Its owner refuses when the Item has changed since.
pub fn take_back(place: &Place, undo_token: &str) -> Result<(), String> {
    post_json_within(
        &format!("{}/api/contextual/undo", place.space),
        &serde_json::json!({ "undo_token": undo_token }),
        Duration::from_secs(30),
    )
    .map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_belongs_to_its_project_and_any_other_page_to_the_person() {
        let of = |path: &str| {
            space_of(&Url::parse(&format!("http://127.0.0.1:4173{path}")).expect("test url"))
        };
        assert_eq!(of("/projects/prj_1/pages?x=1"), "/projects/prj_1");
        assert_eq!(of("/projects/prj_1"), "/projects/prj_1");
        for path in ["/", "/projects/", "/settings/models", "/account"] {
            assert_eq!(of(path), PERSONAL_SPACE, "{path}");
        }
    }

    #[test]
    fn places_come_from_the_host_in_its_order_and_keep_their_space() {
        let places = parse_places(
            "/projects/prj_1",
            r#"{"places":[
                {"action":{"capability_id":"todo.items.create","provider_id":"p1"},"intake_id":"todo","title":"待办","hint":"建一条待办"},
                {"action":{"capability_id":"x.make","provider_id":"p2"},"intake_id":"x","title":"第三方","hint":"收下"}
            ]}"#,
        )
        .expect("a list");
        assert_eq!(
            places
                .iter()
                .map(|place| place.title.as_str())
                .collect::<Vec<_>>(),
            ["待办", "第三方"]
        );
        assert_eq!(places[1].space, "/projects/prj_1");
        assert!(parse_places("/projects/prj_1", r#"{"error":"没有权限"}"#).is_none());
    }

    #[test]
    fn a_hand_over_names_the_entry_and_the_files_and_reads_each_answer() {
        let place = Place {
            space: "/projects/prj_1".into(),
            capability_id: "todo.items.create".into(),
            provider_id: "p1".into(),
            intake_id: "todo".into(),
            title: "待办".into(),
            hint: String::new(),
        };
        let files = ["a".to_string(), "b".to_string()];
        assert_eq!(
            request(&place, &Handed::Files(&files), "r"),
            serde_json::json!({
                "action": { "capability_id": "todo.items.create", "provider_id": "p1" }, "intake_id": "todo", "request_id": "r",
                "subjects": [{ "kind": "shelf_item", "id": "a" }, { "kind": "shelf_item", "id": "b" }]
            })
        );
        assert_eq!(request(&place, &Handed::Words("买票"), "r")["text"], "买票");
        assert_eq!(
            parse_made(
                r#"{"made":[{"subject":{"kind":"todo","id":"1"},"undo_token":"t"},{"error":"太大"},{}]}"#
            ),
            Some(vec![
                Made::Done(Some("t".into())),
                Made::Refused("太大".into()),
                Made::Done(None)
            ])
        );
        assert_eq!(parse_made("{}"), None);
    }
}
