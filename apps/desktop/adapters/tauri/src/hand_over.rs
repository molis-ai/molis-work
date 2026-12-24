//! The places plugins offer for something let go on the edge wheel (`accepts` with a file in their creation entry): which ones the
//! space in the main window has, handing a drop to one, and taking it back. The Host decides all three; the shell names no plugin.

use crate::drop_wheel::Place;
use crate::native_language::active_tag;
use crate::shelf_http::{delete_json, get_json, post_json_within};
use serde::Deserialize;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::Url;

/// The person's own space, where a page outside any project belongs.
const PERSONAL_SPACE: &str = "/projects/personal";
/// Reading a long document takes a while; nothing else about a drop does. For each file on its own.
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
    /// Only from a place that takes words too.
    text_hint: Option<String>,
    #[serde(default)]
    name_only: bool,
}

#[derive(Deserialize)]
struct OfferedAction {
    capability_id: String,
    provider_id: String,
}

/// One place as a drag of files sees it, and as a drag of words does, where it takes words.
struct Known {
    files: Arc<Place>,
    words: Option<Arc<Place>>,
}

fn parse_places(space: &str, payload: &str) -> Option<Vec<Known>> {
    let offered: Places = serde_json::from_str(payload).ok()?;
    Some(
        offered
            .places
            .into_iter()
            .map(|place| {
                let words = place.text_hint;
                let files = Place {
                    space: space.to_string(),
                    capability_id: place.action.capability_id,
                    provider_id: place.action.provider_id,
                    intake_id: place.intake_id,
                    title: place.title,
                    hint: place.hint,
                    name_only: place.name_only,
                };
                Known {
                    words: words.map(|hint| {
                        Arc::new(Place {
                            hint,
                            ..files.clone()
                        })
                    }),
                    files: Arc::new(files),
                }
            })
            .collect(),
    )
}

struct RefreshState {
    asking: bool,
    in_flight: Option<(String, String)>,
    pending: Option<String>,
}

struct AskingGuard<'a> {
    state: &'a Mutex<RefreshState>,
    armed: bool,
}

impl<'a> AskingGuard<'a> {
    fn new(state: &'a Mutex<RefreshState>) -> Self {
        Self { state, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for AskingGuard<'_> {
    fn drop(&mut self) {
        if self.armed {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            state.asking = false;
            state.in_flight = None;
            state.pending = None;
        }
    }
}

struct PlaceCache {
    known: Mutex<Vec<Known>>,
    // The space and language the list was last read for.
    read_for: Mutex<Option<(String, String)>>,
    refresh: Mutex<RefreshState>,
}

impl PlaceCache {
    const fn new() -> Self {
        Self {
            known: Mutex::new(Vec::new()),
            read_for: Mutex::new(None),
            refresh: Mutex::new(RefreshState {
                asking: false,
                in_flight: None,
                pending: None,
            }),
        }
    }

    fn places(&self, space: &str, carried: Carried) -> Vec<Arc<Place>> {
        self.known
            .lock()
            .map(|known| taking(&known, space, carried))
            .unwrap_or_default()
    }

    /// Starts a refresh when `space` + `language` is neither current nor already in flight; coalesces into `pending` if another refresh is active.
    fn begin_prepare(&self, space: String, language: String) -> Option<(String, String)> {
        let mut state = self.refresh.lock().unwrap_or_else(|e| e.into_inner());
        if state.asking {
            let already_queued = match &state.pending {
                Some(pending) => pending == &space,
                None => state
                    .in_flight
                    .as_ref()
                    .is_some_and(|(s, l)| s == &space && l == &language),
            };
            if !already_queued {
                state.pending = Some(space);
            }
            return None;
        }
        let read = self.read_for.lock().is_ok_and(|read| {
            read.as_ref()
                .is_some_and(|(s, l)| s == &space && l == &language)
        });
        if read {
            return None;
        }
        state.asking = true;
        state.in_flight = Some((space.clone(), language.clone()));
        Some((space, language))
    }

    /// Claims the worker slot for `space`, or records `space` as the latest pending refresh while one is already in flight.
    fn begin_refresh(&self, space: String, language: String) -> Option<(String, String)> {
        let mut state = self.refresh.lock().unwrap_or_else(|e| e.into_inner());
        if state.asking {
            state.pending = Some(space);
            return None;
        }
        state.asking = true;
        state.in_flight = Some((space.clone(), language.clone()));
        Some((space, language))
    }

    fn run_refresh(
        &self,
        initial: (String, String),
        mut language_of: impl FnMut() -> String,
        mut fetch: impl FnMut(&str) -> Result<String, String>,
    ) {
        let mut guard = AskingGuard::new(&self.refresh);
        let mut next = Some(initial);
        while let Some((space, language)) = next {
            let answer = fetch(&space);
            if let Some(places) = answer
                .ok()
                .and_then(|payload| parse_places(&space, &payload))
            {
                if let (Ok(mut known), Ok(mut read)) = (self.known.lock(), self.read_for.lock()) {
                    *known = places;
                    *read = Some((space, language));
                }
            }
            let mut state = self.refresh.lock().unwrap_or_else(|e| e.into_inner());
            next = state.pending.take().map(|space| (space, language_of()));
            if let Some((ref space, ref lang)) = next {
                state.in_flight = Some((space.clone(), lang.clone()));
            } else {
                state.asking = false;
                state.in_flight = None;
                guard.disarm();
            }
        }
    }
}

static CACHE: PlaceCache = PlaceCache::new();

/// What a drag carries: a place may take files and not words.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Carried {
    Files,
    Words,
}

fn taking(known: &[Known], space: &str, carried: Carried) -> Vec<Arc<Place>> {
    known
        .iter()
        .filter(|known| known.files.space == space)
        .filter_map(|known| match carried {
            Carried::Files => Some(known.files.clone()),
            Carried::Words => known.words.clone(),
        })
        .collect()
}

/// The places of `space` as last read. A drag cannot wait for the Host, so it uses these while a fresh list is on its way.
pub fn places(space: &str, carried: Carried) -> Vec<Arc<Place>> {
    CACHE.places(space, carried)
}

/// Reads the list ahead of the first drag, when the main window shows another space or language than it was read for.
pub fn prepare(space: String) {
    if let Some(initial) = CACHE.begin_prepare(space, active_tag()) {
        thread::spawn(move || {
            CACHE.run_refresh(initial, active_tag, |target| {
                get_json(&format!("{target}/api/contextual/places"))
            });
        });
    }
}

/// Reads the list again on a worker. Concurrent calls while a fetch is in flight coalesce and re-fetch the latest space.
pub fn refresh(space: String) {
    if let Some(initial) = CACHE.begin_refresh(space, active_tag()) {
        thread::spawn(move || {
            CACHE.run_refresh(initial, active_tag, |target| {
                get_json(&format!("{target}/api/contextual/places"))
            });
        });
    }
}

/// What to hand over: the words themselves, or a file already on the Shelf.
pub enum Handed<'a> {
    Words(&'a str),
    File(&'a str),
}

/// Something a place made of what it was handed.
#[derive(Debug, Default, Deserialize, PartialEq)]
pub struct Made {
    /// What takes it back, when the Host gave it.
    pub undo_token: Option<String>,
    /// What could not be carried over, in the plugin's words.
    pub notice: Option<String>,
}

fn request(place: &Place, handed: &Handed<'_>, request_id: &str) -> serde_json::Value {
    let mut body = serde_json::json!({
        "action": { "capability_id": place.capability_id, "provider_id": place.provider_id },
        "intake_id": place.intake_id,
        "request_id": request_id,
    });
    match handed {
        Handed::Words(words) => body["text"] = (*words).into(),
        Handed::File(id) => {
            body["subject"] = serde_json::json!({ "kind": "shelf_item", "id": id });
        }
    }
    body
}

pub fn hand_over(place: &Place, handed: &Handed<'_>) -> Result<Made, String> {
    let body = request(place, handed, &crate::personal_session::idempotency_key()?);
    let path = format!("{}/api/contextual/hand-over", place.space);
    let answer = post_json_within(&path, &body, HAND_OVER_WAIT)?;
    serde_json::from_str(&answer).map_err(|_| crate::shelf_http::bad_response_message())
}

/// Files one after another, each with its own answer, in their order. A Host that let one wait out its time is not asked again.
pub fn hand_over_files(place: &Place, ids: &[String]) -> Vec<Result<Made, String>> {
    each(ids, HAND_OVER_WAIT, |id| {
        hand_over(place, &Handed::File(id))
    })
}

fn each(
    ids: &[String],
    wait: Duration,
    mut ask: impl FnMut(&str) -> Result<Made, String>,
) -> Vec<Result<Made, String>> {
    let mut gone: Option<String> = None;
    ids.iter()
        .map(|id| {
            if let Some(reason) = &gone {
                return Err(reason.clone());
            }
            let asked = Instant::now();
            let answer = ask(id);
            if let Err(reason) = &answer {
                gone = (asked.elapsed() >= wait).then(|| reason.clone());
            }
            answer
        })
        .collect()
}

/// More reasons than this do not fit a card that also has to keep its 撤销 on screen; the count says the rest.
const MOST_REASONS: usize = 2;

/// What became of everything one drop handed over.
#[derive(Debug, Default, PartialEq)]
pub struct Outcome {
    pub made: usize,
    pub refused: usize,
    /// What takes each Item back, with the copy of its file this drop put on the Shelf.
    pub undoable: Vec<(String, Option<String>)>,
    /// Why some were not made, then what others left out; each once, and only the first few.
    pub said: Vec<String>,
    /// Some reason is not in `said`, or a card that says what was made also has to say something was not.
    pub count_refused: bool,
}

/// `ids` are the files in the order they were handed over, `dropped` when this drop put them on the Shelf.
pub fn outcome(answers: Vec<Result<Made, String>>, ids: &[String], dropped: bool) -> Outcome {
    let mut result = Outcome::default();
    let (mut reasons, mut notices) = (Vec::new(), Vec::new());
    let once = |all: &mut Vec<String>, words: String| {
        if !all.contains(&words) {
            all.push(words);
        }
    };
    for (index, answer) in answers.into_iter().enumerate() {
        match answer {
            Ok(made) => {
                result.made += 1;
                let copy = ids.get(index).filter(|_| dropped).cloned();
                result
                    .undoable
                    .extend(made.undo_token.map(|token| (token, copy)));
                if let Some(notice) = made.notice {
                    once(&mut notices, notice);
                }
            }
            Err(reason) => {
                result.refused += 1;
                once(&mut reasons, reason);
            }
        }
    }
    result.count_refused = result.refused > 0 && (result.made > 0 || reasons.len() > MOST_REASONS);
    result.said = reasons
        .into_iter()
        .take(MOST_REASONS)
        .chain(notices.into_iter().take(MOST_REASONS))
        .collect();
    result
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

/// The card with 撤销 has gone: the Host need not keep what takes the Item back (S-40). The Item stays.
pub fn let_go(place: &Place, undo_token: &str) {
    let path = format!("{}/api/contextual/undo", place.space);
    if let Err(problem) = delete_json(&path, &serde_json::json!({ "undo_token": undo_token })) {
        eprintln!("hand_over::let_go: {problem}");
    }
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
                {"action":{"capability_id":"todo.items.create","provider_id":"p1"},"intake_id":"todo","title":"待办","hint":"建一条待办，标题用文件名","text_hint":"记成待办"},
                {"action":{"capability_id":"x.make","provider_id":"p2"},"intake_id":"x","title":"第三方","hint":"收下"}
            ]}"#,
        )
        .expect("a list");
        let shown = |carried| {
            taking(&places, "/projects/prj_1", carried)
                .iter()
                .map(|place| (place.title.clone(), place.hint.clone()))
                .collect::<Vec<_>>()
        };
        let place = |title: &str, hint: &str| (title.to_string(), hint.to_string());
        assert_eq!(
            shown(Carried::Files),
            [
                place("待办", "建一条待办，标题用文件名"),
                place("第三方", "收下")
            ]
        );
        assert_eq!(
            shown(Carried::Words),
            [place("待办", "记成待办")],
            "a place for files only is not there for words"
        );
        assert!(taking(&places, "/projects/prj_2", Carried::Files).is_empty());
        assert!(parse_places("/projects/prj_1", r#"{"error":"没有权限"}"#).is_none());
    }

    #[test]
    fn a_hand_over_names_the_entry_and_one_file_or_the_words() {
        let place = Place {
            space: "/projects/prj_1".into(),
            capability_id: "todo.items.create".into(),
            provider_id: "p1".into(),
            intake_id: "todo".into(),
            title: "待办".into(),
            hint: String::new(),
            name_only: true,
        };
        assert_eq!(
            request(&place, &Handed::File("a"), "r"),
            serde_json::json!({
                "action": { "capability_id": "todo.items.create", "provider_id": "p1" }, "intake_id": "todo", "request_id": "r",
                "subject": { "kind": "shelf_item", "id": "a" }
            })
        );
        assert_eq!(request(&place, &Handed::Words("买票"), "r")["text"], "买票");
        assert_eq!(
            serde_json::from_str::<Made>(
                r#"{"subject":{"kind":"todo","id":"1"},"undo_token":"t","notice":"图片没带过来"}"#
            )
            .ok(),
            Some(made(Some("t"), Some("图片没带过来")))
        );
    }

    fn made(undo: Option<&str>, notice: Option<&str>) -> Made {
        Made {
            undo_token: undo.map(Into::into),
            notice: notice.map(Into::into),
        }
    }

    fn files(count: usize) -> Vec<String> {
        (0..count).map(|index| format!("file-{index}")).collect()
    }

    #[test]
    fn undo_goes_with_the_file_it_was_made_of_and_only_a_copy_this_drop_made_leaves_the_shelf() {
        let answers = || {
            vec![
                Err("太大".to_string()),
                Ok(made(Some("t1"), None)),
                Ok(made(None, None)),
                Ok(made(Some("t3"), None)),
            ]
        };
        let copy = |id: &str| Some(id.to_string());
        let dropped = outcome(answers(), &files(4), true);
        assert_eq!(
            dropped.undoable,
            [
                ("t1".to_string(), copy("file-1")),
                ("t3".to_string(), copy("file-3"))
            ]
        );
        assert_eq!((dropped.made, dropped.refused), (3, 1));
        assert!(
            dropped.count_refused,
            "a card that says it went in also says one did not"
        );
        let from_shelf = outcome(answers(), &files(4), false);
        assert!(from_shelf.undoable.iter().all(|(_, copy)| copy.is_none()));
        assert_eq!(
            outcome(vec![Ok(made(Some("t"), None))], &[], false).undoable,
            [("t".to_string(), None)],
            "words have no file"
        );
    }

    #[test]
    fn many_refusals_are_counted_so_the_card_keeps_its_button_on_screen() {
        let mut answers: Vec<Result<Made, String>> = (0..25)
            .map(|index| Err(format!("图 {index} 太大")))
            .collect();
        answers.push(Ok(made(Some("t"), Some("图片没带过来"))));
        let result = outcome(answers, &files(26), true);
        assert_eq!(result.said, ["图 0 太大", "图 1 太大", "图片没带过来"]);
        assert_eq!((result.refused, result.count_refused), (25, true));
        let same = outcome(
            vec![Err("太大".into()), Err("太大".into())],
            &files(2),
            true,
        );
        assert_eq!(same.said, ["太大"], "one reason is said once");
        assert!(
            !same.count_refused,
            "the title already says nothing went in"
        );
    }

    #[test]
    fn a_host_that_let_one_wait_out_its_time_is_not_asked_again_and_a_refusal_stops_nothing() {
        let mut asked = Vec::new();
        let answers = each(&files(3), Duration::from_secs(60), |id| {
            asked.push(id.to_string());
            Err::<Made, _>(format!("{id} 太大"))
        });
        assert_eq!(asked, files(3));
        assert_eq!(answers[2], Err("file-2 太大".into()));
        asked.clear();
        let silent = each(&files(3), Duration::ZERO, |id| {
            asked.push(id.to_string());
            Err::<Made, _>("没有回应".into())
        });
        assert_eq!((asked.len(), silent.len()), (1, 3));
        assert!(silent.iter().all(Result::is_err));
    }

    #[test]
    fn concurrent_refresh_coalesces_and_fetches_latest_space_and_language() {
        use std::sync::mpsc;

        let cache = Arc::new(PlaceCache::new());
        let lang = Arc::new(Mutex::new("en".to_string()));
        let fetched = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
        let (entered_tx, entered_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let release_rx = Arc::new(Mutex::new(release_rx));

        let payload_for = |space: &str, language: &str| {
            format!(
                r#"{{"places":[{{"action":{{"capability_id":"todo.items.create","provider_id":"p1"}},"intake_id":"todo","title":"{space}:{language}","hint":"hint"}}]}}"#
            )
        };

        let initial = cache
            .begin_refresh("/projects/prj_a".to_string(), "en".to_string())
            .expect("first refresh acquires worker slot");
        let worker = {
            let cache = Arc::clone(&cache);
            let lang = Arc::clone(&lang);
            let fetched = Arc::clone(&fetched);
            let release_rx = Arc::clone(&release_rx);
            thread::spawn(move || {
                cache.run_refresh(
                    initial,
                    || lang.lock().unwrap().clone(),
                    |space| {
                        let current_lang = lang.lock().unwrap().clone();
                        fetched
                            .lock()
                            .unwrap()
                            .push((space.to_string(), current_lang.clone()));
                        if space == "/projects/prj_a" {
                            entered_tx.send(()).unwrap();
                            release_rx.lock().unwrap().recv().unwrap();
                        }
                        Ok(payload_for(space, &current_lang))
                    },
                );
            })
        };

        entered_rx.recv().unwrap();
        // Switch spaces twice and change language while prj_a is in flight: prj_b is coalesced into prj_c.
        assert!(cache
            .begin_refresh("/projects/prj_b".to_string(), "en".to_string())
            .is_none());
        *lang.lock().unwrap() = "zh".to_string();
        assert!(cache
            .begin_prepare("/projects/prj_c".to_string(), "zh".to_string())
            .is_none());

        release_tx.send(()).unwrap();
        worker.join().unwrap();

        assert_eq!(
            *fetched.lock().unwrap(),
            vec![
                ("/projects/prj_a".to_string(), "en".to_string()),
                ("/projects/prj_c".to_string(), "zh".to_string()),
            ]
        );
        let prj_c = cache.places("/projects/prj_c", Carried::Files);
        assert_eq!(prj_c.len(), 1);
        assert_eq!(prj_c[0].title, "/projects/prj_c:zh");
        assert!(cache.places("/projects/prj_a", Carried::Files).is_empty());
        // Already current for (prj_c, zh), so prepare does nothing.
        assert!(cache
            .begin_prepare("/projects/prj_c".to_string(), "zh".to_string())
            .is_none());
        // Switching language for the same space triggers a fresh fetch.
        assert_eq!(
            cache.begin_prepare("/projects/prj_c".to_string(), "ja".to_string()),
            Some(("/projects/prj_c".to_string(), "ja".to_string()))
        );
    }
}
