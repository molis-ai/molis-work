use crate::drop_wheel::Destination;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{OnceLock, RwLock};

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Direction {
    Ltr,
    Rtl,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct Language {
    pub tag: String,
    pub html_lang: String,
    pub direction: Direction,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
struct TrayWords {
    loading: String,
    loading_tip: String,
    disconnected: String,
    disconnected_tip: String,
    running_tip: String,
    open: String,
    open_logs: String,
    #[serde(default)]
    opening_logs: Option<String>,
    quit: String,
    quit_confirm_title: String,
    quit_confirm_active_body: String,
    quit_confirm_cancel: String,
    quit_keep_service: String,
    restore_appearance: String,
    stopped: String,
    stopped_tip: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub(crate) struct MenuWords {
    pub about: String,
    pub services: String,
    pub hide: String,
    pub hide_others: String,
    pub quit: String,
    pub file: String,
    pub close_window: String,
    pub edit: String,
    pub undo: String,
    pub redo: String,
    pub cut: String,
    pub copy: String,
    pub paste: String,
    pub select_all: String,
    pub view: String,
    pub actual_size: String,
    pub zoom_in: String,
    pub zoom_out: String,
    pub full_screen: String,
    pub window: String,
    pub minimize: String,
    pub zoom: String,
    pub help: String,
}

impl MenuWords {
    fn valid(&self) -> bool {
        [
            &self.about,
            &self.services,
            &self.hide,
            &self.hide_others,
            &self.quit,
            &self.file,
            &self.close_window,
            &self.edit,
            &self.undo,
            &self.redo,
            &self.cut,
            &self.copy,
            &self.paste,
            &self.select_all,
            &self.view,
            &self.actual_size,
            &self.zoom_in,
            &self.zoom_out,
            &self.full_screen,
            &self.window,
            &self.minimize,
            &self.zoom,
            &self.help,
        ]
        .iter()
        .all(|word| valid_word(word, 100))
    }

    fn for_builtin(locale: BuiltinLocale) -> Self {
        Self {
            about: text_for(locale, words::APP_MENU_ABOUT).to_string(),
            services: text_for(locale, words::APP_MENU_SERVICES).to_string(),
            hide: text_for(locale, words::APP_MENU_HIDE).to_string(),
            hide_others: text_for(locale, words::APP_MENU_HIDE_OTHERS).to_string(),
            quit: text_for(locale, words::APP_MENU_QUIT).to_string(),
            file: text_for(locale, words::APP_MENU_FILE).to_string(),
            close_window: text_for(locale, words::APP_MENU_CLOSE_WINDOW).to_string(),
            edit: text_for(locale, words::APP_MENU_EDIT).to_string(),
            undo: text_for(locale, words::APP_MENU_UNDO).to_string(),
            redo: text_for(locale, words::APP_MENU_REDO).to_string(),
            cut: text_for(locale, words::APP_MENU_CUT).to_string(),
            copy: text_for(locale, words::APP_MENU_COPY).to_string(),
            paste: text_for(locale, words::APP_MENU_PASTE).to_string(),
            select_all: text_for(locale, words::APP_MENU_SELECT_ALL).to_string(),
            view: text_for(locale, words::APP_VIEW).to_string(),
            actual_size: text_for(locale, words::APP_ACTUAL_SIZE).to_string(),
            zoom_in: text_for(locale, words::APP_ZOOM_IN).to_string(),
            zoom_out: text_for(locale, words::APP_ZOOM_OUT).to_string(),
            full_screen: text_for(locale, words::APP_MENU_FULL_SCREEN).to_string(),
            window: text_for(locale, words::APP_MENU_WINDOW).to_string(),
            minimize: text_for(locale, words::APP_MENU_MINIMIZE).to_string(),
            zoom: text_for(locale, words::APP_MENU_ZOOM).to_string(),
            help: text_for(locale, words::APP_MENU_HELP).to_string(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub(crate) struct UnresponsiveQuitWords {
    pub title: String,
    pub body: String,
    pub active_body: String,
    pub wait: String,
    pub quit: String,
}

impl UnresponsiveQuitWords {
    fn valid(&self) -> bool {
        [&self.title, &self.wait, &self.quit]
            .iter()
            .all(|word| valid_word(word, 100))
            && [&self.body, &self.active_body]
                .iter()
                .all(|word| valid_word(word, 320))
    }

    fn for_builtin(locale: BuiltinLocale) -> Self {
        Self {
            title: text_for(locale, words::APP_QUIT_UNRESPONSIVE_TITLE).to_string(),
            body: text_for(locale, words::APP_QUIT_UNRESPONSIVE_BODY).to_string(),
            active_body: text_for(locale, words::APP_QUIT_UNRESPONSIVE_ACTIVE_BODY).to_string(),
            wait: text_for(locale, words::APP_QUIT_UNRESPONSIVE_WAIT).to_string(),
            quit: text_for(locale, words::APP_QUIT_UNRESPONSIVE_QUIT).to_string(),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub(crate) struct KeyWords {
    pub space: String,
    pub esc: String,
    pub unknown: String,
}

impl KeyWords {
    fn valid(&self) -> bool {
        [&self.space, &self.esc, &self.unknown]
            .iter()
            .all(|word| valid_word(word, 32))
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub(crate) struct WheelWords {
    pub shelf: String,
    pub shelf_hint: String,
    pub assistant: String,
    pub assistant_hint: String,
    pub more: String,
    pub more_hint: String,
}

impl WheelWords {
    fn valid(&self) -> bool {
        [
            Destination::Shelf,
            Destination::Assistant,
            Destination::More,
        ]
        .into_iter()
        .all(|destination| {
            let (name, hint) = self.of(&destination);
            valid_word(name, 32) && valid_word(hint, 120)
        })
    }

    /// A place's name and what letting go there does.
    fn of<'a>(&'a self, destination: &'a Destination) -> (&'a str, &'a str) {
        match destination {
            Destination::Shelf => (&self.shelf, &self.shelf_hint),
            Destination::Assistant => (&self.assistant, &self.assistant_hint),
            Destination::Plugin(place) => (&place.title, &place.hint),
            Destination::More => (&self.more, &self.more_hint),
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub(crate) struct DialogWords {
    pub choose_folder_prompt: String,
    pub choose_folder_message: String,
    pub folder_downloads: String,
    pub folder_documents: String,
    pub folder_desktop: String,
    pub folder_custom: String,
}

impl DialogWords {
    fn valid(&self) -> bool {
        [
            &self.choose_folder_prompt,
            &self.folder_downloads,
            &self.folder_documents,
            &self.folder_desktop,
            &self.folder_custom,
        ]
        .iter()
        .all(|word| valid_word(word, 64))
            && valid_word(&self.choose_folder_message, 320)
    }

    fn folder_name(&self, id: &str) -> &str {
        match id {
            "downloads" => &self.folder_downloads,
            "documents" => &self.folder_documents,
            "desktop" => &self.folder_desktop,
            _ => &self.folder_custom,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
#[repr(u8)]
pub(crate) enum TrayStatusKind {
    #[default]
    Loading = 0,
    Recovering = 1,
    Running = 2,
    Stopped = 3,
}

impl TrayStatusKind {
    pub(crate) fn from_u8(value: u8) -> Self {
        match value {
            1 => Self::Recovering,
            2 => Self::Running,
            3 => Self::Stopped,
            _ => Self::Loading,
        }
    }
}

/// A language compiled into the shell: its place among the Workbench catalog's registered languages.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct BuiltinLocale(usize);

/// The compiled language a tag without a compiled match reads, when it is compiled.
const UNMATCHED_LANGUAGE: &str = "en";

impl Default for BuiltinLocale {
    /// The catalog's default language.
    fn default() -> Self {
        Self::find(&bootstrap().default).unwrap_or(Self(0))
    }
}

impl BuiltinLocale {
    pub(crate) fn from_tag(tag: &str) -> Self {
        Self::find(tag)
            .or_else(|| Self::find(UNMATCHED_LANGUAGE))
            .unwrap_or_default()
    }

    /// The compiled language with this exact tag, else the one with its primary language.
    fn find(tag: &str) -> Option<Self> {
        let locales = &bootstrap().locales;
        let tag = tag.trim();
        locales
            .iter()
            .position(|entry| entry.language.tag.eq_ignore_ascii_case(tag))
            .or_else(|| {
                let primary = primary_tag(tag);
                locales
                    .iter()
                    .position(|entry| primary_tag(&entry.language.tag) == primary)
            })
            .map(Self)
    }
}

/// One word of the shell, named by `words::*` and compiled from the Workbench language files.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Word(usize);

fn primary_tag(tag: &str) -> String {
    tag.trim()
        .split(['-', '_'])
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase()
}

/// Structured Shelf notice payload passed alongside localized fallback text so the workbench
/// shell (`apps/desktop/src/shell.ts`) can render every `workbench.native-shelf.*` key in any
/// active Nth language via `globalThis.t.text(...)`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct ShelfNoticeCode {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub args: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning_code: Option<&'static str>,
}

impl ShelfNoticeCode {
    pub(crate) fn key(code: &'static str) -> Self {
        Self {
            code: Some(code),
            args: None,
            warning_code: None,
        }
    }

    pub(crate) fn key_with_args(code: &'static str, args: serde_json::Value) -> Self {
        Self {
            code: Some(code),
            args: Some(args),
            warning_code: None,
        }
    }

    pub(crate) fn with_warning(mut self, warning_code: &'static str) -> Self {
        self.warning_code = Some(warning_code);
        self
    }
}

/// The finite projection accepted from the current, trusted main document.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq)]
pub(crate) struct NativeLanguage {
    pub language: Language,
    words: TrayWords,
    #[serde(default)]
    wheel: Option<WheelWords>,
    #[serde(default)]
    dialogs: Option<DialogWords>,
    #[serde(default)]
    menu: Option<MenuWords>,
    #[serde(default)]
    unresponsive_quit: Option<UnresponsiveQuitWords>,
    #[serde(default)]
    keys: Option<KeyWords>,
}

impl NativeLanguage {
    fn valid(&self) -> bool {
        let words = &self.words;
        valid_tag(&self.language.tag)
            && valid_tag(&self.language.html_lang)
            && [&words.loading, &words.disconnected, &words.stopped]
                .iter()
                .all(|word| valid_word(word, 24))
            && [
                &words.loading_tip,
                &words.disconnected_tip,
                &words.running_tip,
                &words.stopped_tip,
                &words.quit_confirm_active_body,
            ]
            .iter()
            .all(|word| valid_word(word, 320))
            && [
                &words.open,
                &words.open_logs,
                &words.quit,
                &words.quit_confirm_title,
                &words.quit_confirm_cancel,
                &words.quit_keep_service,
                &words.restore_appearance,
            ]
            .iter()
            .all(|word| valid_word(word, 100))
            && words
                .opening_logs
                .as_deref()
                .is_none_or(|word| valid_word(word, 100))
            && self.wheel.as_ref().is_none_or(WheelWords::valid)
            && self.dialogs.as_ref().is_none_or(DialogWords::valid)
            && self.menu.as_ref().is_none_or(MenuWords::valid)
            && self
                .unresponsive_quit
                .as_ref()
                .is_none_or(UnresponsiveQuitWords::valid)
            && self.keys.as_ref().is_none_or(KeyWords::valid)
    }

    pub(crate) fn for_home(home: &Path) -> Self {
        read_saved_home_locale(home)
            .and_then(|tag| builtin_language(&tag))
            .or_else(|| pick_preferred_builtin(&os_preferred_languages()))
            .unwrap_or_default()
    }

    pub(crate) fn default_status(&self) -> (&str, &str) {
        (&self.words.loading, &self.words.loading_tip)
    }

    pub(crate) fn recovering_status(&self) -> (&str, &str) {
        (&self.words.disconnected, &self.words.disconnected_tip)
    }

    /// Nothing to tell: the icon stands alone, without a word beside it.
    pub(crate) fn running_status(&self) -> (&str, &str) {
        ("", &self.words.running_tip)
    }

    /// The Host is not running and the desktop could not bring it back (resident-runtime-design §4).
    pub(crate) fn stopped_status(&self) -> (&str, &str) {
        (&self.words.stopped, &self.words.stopped_tip)
    }

    pub(crate) fn status(&self, kind: TrayStatusKind) -> (&str, &str) {
        match kind {
            TrayStatusKind::Loading => self.default_status(),
            TrayStatusKind::Recovering => self.recovering_status(),
            TrayStatusKind::Running => self.running_status(),
            TrayStatusKind::Stopped => self.stopped_status(),
        }
    }

    /// Only a service started by the desktop quits with it.
    pub(crate) fn tray_actions(&self, owns_host: bool) -> (&str, &str) {
        (
            &self.words.open,
            if owns_host {
                &self.words.quit
            } else {
                &self.words.quit_keep_service
            },
        )
    }

    pub(crate) fn restore_appearance_label(&self) -> &str {
        &self.words.restore_appearance
    }

    pub(crate) fn open_logs_label(&self) -> &str {
        &self.words.open_logs
    }

    pub(crate) fn opening_logs_label(&self) -> &str {
        self.words.opening_logs.as_deref().unwrap_or_else(|| {
            text_for(
                BuiltinLocale::from_tag(&self.language.tag),
                words::FILES_OPENING_LOGS,
            )
        })
    }

    pub(crate) fn quit_confirmation(&self) -> (&str, &str, &str, &str) {
        (
            &self.words.quit_confirm_title,
            &self.words.quit_confirm_active_body,
            &self.words.quit_confirm_cancel,
            &self.words.quit,
        )
    }

    pub(crate) fn menu_words(&self) -> MenuWords {
        self.menu
            .clone()
            .unwrap_or_else(|| MenuWords::for_builtin(BuiltinLocale::from_tag(&self.language.tag)))
    }

    pub(crate) fn unresponsive_quit_confirmation(
        &self,
        owns_host: bool,
    ) -> (String, String, String, String) {
        let words = self.unresponsive_quit.clone().unwrap_or_else(|| {
            UnresponsiveQuitWords::for_builtin(BuiltinLocale::from_tag(&self.language.tag))
        });
        let body = if owns_host {
            words.active_body
        } else {
            words.body
        };
        (words.title, body, words.wait, words.quit)
    }

    fn key_words(&self) -> Option<&KeyWords> {
        self.keys.as_ref().or_else(|| {
            builtin_for_locale(BuiltinLocale::from_tag(&self.language.tag))
                .keys
                .as_ref()
        })
    }

    pub(crate) fn key_space(&self) -> String {
        self.key_words()
            .map(|keys| keys.space.clone())
            .unwrap_or_else(|| "Space".to_string())
    }

    pub(crate) fn key_esc(&self) -> String {
        self.key_words()
            .map(|keys| keys.esc.clone())
            .unwrap_or_else(|| "Esc".to_string())
    }

    pub(crate) fn key_unknown(&self, code: u32) -> String {
        let code_text = code.to_string();
        self.key_words()
            .map(|keys| fill(&keys.unknown, &[("code", code_text.as_str())]))
            .unwrap_or_else(|| format!("Key{code}"))
    }

    fn wheel_words(&self, destination: &Destination) -> (String, String) {
        let (name, hint) = self
            .wheel
            .as_ref()
            .or_else(|| {
                builtin_for_locale(BuiltinLocale::from_tag(&self.language.tag))
                    .wheel
                    .as_ref()
            })
            .expect("compiled wheel words")
            .of(destination);
        (name.to_string(), hint.to_string())
    }

    pub(crate) fn folder_name(&self, id: &str) -> String {
        self.dialogs
            .as_ref()
            .or_else(|| {
                builtin_for_locale(BuiltinLocale::from_tag(&self.language.tag))
                    .dialogs
                    .as_ref()
            })
            .expect("compiled dialog words")
            .folder_name(id)
            .to_string()
    }

    pub(crate) fn choose_folder_prompt(&self) -> String {
        self.dialogs
            .as_ref()
            .or_else(|| {
                builtin_for_locale(BuiltinLocale::from_tag(&self.language.tag))
                    .dialogs
                    .as_ref()
            })
            .expect("compiled dialog words")
            .choose_folder_prompt
            .clone()
    }

    pub(crate) fn choose_folder_message(&self, id: &str) -> String {
        let folder = self.folder_name(id);
        let template = self
            .dialogs
            .as_ref()
            .or_else(|| {
                builtin_for_locale(BuiltinLocale::from_tag(&self.language.tag))
                    .dialogs
                    .as_ref()
            })
            .expect("compiled dialog words")
            .choose_folder_message
            .as_str();
        fill(template, &[("folder", &folder)])
    }
}

impl Default for NativeLanguage {
    fn default() -> Self {
        builtin_language(&bootstrap().default).expect("built-in default language")
    }
}

fn builtin_for_locale(locale: BuiltinLocale) -> &'static NativeLanguage {
    &bootstrap().locales[locale.0]
}

#[derive(Deserialize)]
struct SavedUiLocale {
    locale: String,
}

/// Reads the Home's persisted UI language preference (`config/ui-locale.json`, written by
/// `horizontal/appearance/src/locale-memory.ts`); only a well-formed language tag counts.
pub(crate) fn read_saved_home_locale(home: &Path) -> Option<String> {
    let bytes = std::fs::read(home.join("config").join("ui-locale.json")).ok()?;
    let saved = serde_json::from_slice::<SavedUiLocale>(&bytes).ok()?;
    if !valid_tag(&saved.locale) {
        return None;
    }
    Some(saved.locale)
}

#[derive(Default)]
struct ActiveLocale {
    projected: Option<NativeLanguage>,
    surface_hint: Option<String>,
    home_fallback: BuiltinLocale,
}

impl ActiveLocale {
    fn projected_matches_surface(&self) -> Option<&NativeLanguage> {
        let projected = self.projected.as_ref()?;
        if let Some(hint) = &self.surface_hint {
            if primary_tag(&projected.language.tag) != primary_tag(hint) {
                return None;
            }
        }
        Some(projected)
    }

    fn effective_builtin(&self) -> BuiltinLocale {
        if let Some(projected) = self.projected_matches_surface() {
            return BuiltinLocale::from_tag(&projected.language.tag);
        }
        if let Some(hint) = &self.surface_hint {
            return BuiltinLocale::from_tag(hint);
        }
        self.home_fallback
    }

    fn tag(&self) -> String {
        match self.projected_matches_surface() {
            Some(projected) => projected.language.tag.clone(),
            None => builtin_for_locale(self.effective_builtin())
                .language
                .tag
                .clone(),
        }
    }

    fn wheel_words(&self, destination: &Destination) -> (String, String) {
        if let Some(projected) = self.projected_matches_surface() {
            return projected.wheel_words(destination);
        }
        builtin_for_locale(self.effective_builtin()).wheel_words(destination)
    }

    fn folder_name(&self, id: &str) -> String {
        if let Some(projected) = self.projected_matches_surface() {
            return projected.folder_name(id);
        }
        builtin_for_locale(self.effective_builtin()).folder_name(id)
    }

    fn choose_folder_prompt(&self) -> String {
        if let Some(projected) = self.projected_matches_surface() {
            return projected.choose_folder_prompt();
        }
        builtin_for_locale(self.effective_builtin()).choose_folder_prompt()
    }

    fn choose_folder_message(&self, id: &str) -> String {
        if let Some(projected) = self.projected_matches_surface() {
            return projected.choose_folder_message(id);
        }
        builtin_for_locale(self.effective_builtin()).choose_folder_message(id)
    }

    fn key_space(&self) -> String {
        if let Some(projected) = self.projected_matches_surface() {
            return projected.key_space();
        }
        builtin_for_locale(self.effective_builtin()).key_space()
    }

    fn key_esc(&self) -> String {
        if let Some(projected) = self.projected_matches_surface() {
            return projected.key_esc();
        }
        builtin_for_locale(self.effective_builtin()).key_esc()
    }

    fn key_unknown(&self, code: u32) -> String {
        if let Some(projected) = self.projected_matches_surface() {
            return projected.key_unknown(code);
        }
        builtin_for_locale(self.effective_builtin()).key_unknown(code)
    }
}

#[cfg(target_os = "macos")]
fn os_preferred_languages() -> Vec<String> {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::{class, msg_send};
    use objc2_foundation::{NSArray, NSString};

    autoreleasepool(|_| {
        // SAFETY: `+[NSLocale preferredLanguages]` is a standard thread-safe Foundation
        // class method returning an `NSArray<NSString *> *`.
        let list: Option<Retained<NSArray<NSString>>> =
            unsafe { msg_send![class!(NSLocale), preferredLanguages] };
        list.map(|array| array.iter().map(|entry| entry.to_string()).collect())
            .unwrap_or_default()
    })
}

#[cfg(not(target_os = "macos"))]
fn os_preferred_languages() -> Vec<String> {
    ["LC_ALL", "LC_MESSAGES", "LANG"]
        .into_iter()
        .filter_map(|key| std::env::var(key).ok())
        .filter_map(|raw| {
            let trimmed = raw.trim();
            let base = trimmed.split(['.', '@']).next().unwrap_or_default().trim();
            if base.is_empty()
                || base.eq_ignore_ascii_case("C")
                || base.eq_ignore_ascii_case("POSIX")
            {
                None
            } else {
                Some(base.replace('_', "-"))
            }
        })
        .collect()
}

fn pick_preferred_builtin(candidates: &[String]) -> Option<NativeLanguage> {
    candidates.iter().find_map(|tag| builtin_language(tag))
}

fn active_store() -> &'static RwLock<ActiveLocale> {
    static ACTIVE: OnceLock<RwLock<ActiveLocale>> = OnceLock::new();
    ACTIVE.get_or_init(|| RwLock::new(ActiveLocale::default()))
}

pub(crate) fn init_from_home(home: &Path) {
    let initial = read_saved_home_locale(home)
        .and_then(|tag| builtin_language(&tag))
        .or_else(|| pick_preferred_builtin(&os_preferred_languages()));
    if let Ok(mut active) = active_store().write() {
        active.home_fallback = initial
            .as_ref()
            .map(|lang| BuiltinLocale::from_tag(&lang.language.tag))
            .unwrap_or_default();
        if active.projected.is_none() {
            active.projected = initial;
        }
    }
}

pub(crate) fn set_current(language: NativeLanguage) {
    if let Ok(mut active) = active_store().write() {
        active.projected = Some(language);
        active.surface_hint = None;
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn note_surface_language(tag: &str) {
    if !valid_tag(tag) {
        return;
    }
    if let Ok(mut active) = active_store().write() {
        let matches_projected = active
            .projected
            .as_ref()
            .is_some_and(|p| primary_tag(&p.language.tag) == primary_tag(tag));
        active.surface_hint = if matches_projected {
            None
        } else {
            Some(tag.to_string())
        };
    }
}

/// The language the app shows, for what the Host answers the shell with.
pub(crate) fn active_tag() -> String {
    active_store()
        .read()
        .map(|active| active.tag())
        .unwrap_or_else(|_| {
            builtin_for_locale(BuiltinLocale::default())
                .language
                .tag
                .clone()
        })
}

pub(crate) fn active_builtin() -> BuiltinLocale {
    active_store()
        .read()
        .map(|active| active.effective_builtin())
        .unwrap_or_default()
}

pub(crate) fn text_for(locale: BuiltinLocale, word: Word) -> &'static str {
    NATIVE_WORDS[locale.0][word.0]
}

/// The word in the active language.
pub(crate) fn text(word: Word) -> &'static str {
    text_for(active_builtin(), word)
}

/// The word in the active language with each `{name}` filled by its value; a value is never read for placeholders.
pub(crate) fn text_with(word: Word, args: &[(&str, &str)]) -> String {
    fill(text(word), args)
}

fn fill(template: &str, args: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let tail = &rest[open + 1..];
        let filled = tail.find('}').and_then(|close| {
            args.iter()
                .find(|(name, _)| *name == &tail[..close])
                .map(|(_, value)| (close, *value))
        });
        match filled {
            Some((close, value)) => {
                out.push_str(value);
                rest = &tail[close + 1..];
            }
            None => {
                out.push('{');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The word in every compiled language.
pub(crate) fn texts(word: Word) -> impl Iterator<Item = &'static str> {
    NATIVE_WORDS.iter().map(move |row| row[word.0])
}

/// The registered skin's colours, as `0xRRGGBB`, for what the shell draws itself.
#[cfg(target_os = "macos")]
pub(crate) struct Tones {
    pub paper: u32,
    pub ink: u32,
    pub ink_soft: u32,
    pub line: u32,
    pub dark: bool,
}

#[cfg(target_os = "macos")]
pub(crate) fn tones(skin: Option<&str>, dark: bool) -> &'static Tones {
    let (_, light, night) = NATIVE_SKINS
        .iter()
        .find(|(scope, _, _)| Some(*scope) == skin)
        .unwrap_or(&NATIVE_SKINS[0]);
    if dark {
        night
    } else {
        light
    }
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn native_drag_colours_match_the_selected_skin_and_theme() {
    assert_eq!(tones(None, true).paper, 0x191A1D);
    assert_eq!(tones(Some("garden-pottery@1"), false).ink, 0x2A2420);
    assert_eq!(tones(Some("folio@1"), true).paper, 0x202A24);
    assert_eq!(tones(Some("pure-studio@1"), false).line, 0xE6E7EB);
    assert_eq!(tones(Some("unregistered@5"), false).paper, 0xF7F1E7);
}

/// A place's name on the edge wheel, and what letting go there does.
#[cfg(target_os = "macos")]
pub(crate) fn wheel_words(destination: &Destination) -> (String, String) {
    active_store()
        .read()
        .map(|active| active.wheel_words(destination))
        .unwrap_or_else(|_| builtin_for_locale(BuiltinLocale::default()).wheel_words(destination))
}

pub(crate) fn folder_name(id: &str) -> String {
    active_store()
        .read()
        .map(|active| active.folder_name(id))
        .unwrap_or_else(|_| builtin_for_locale(BuiltinLocale::default()).folder_name(id))
}

#[cfg(target_os = "macos")]
pub(crate) fn choose_folder_prompt() -> String {
    active_store()
        .read()
        .map(|active| active.choose_folder_prompt())
        .unwrap_or_else(|_| builtin_for_locale(BuiltinLocale::default()).choose_folder_prompt())
}

#[cfg(target_os = "macos")]
pub(crate) fn choose_folder_message(id: &str) -> String {
    active_store()
        .read()
        .map(|active| active.choose_folder_message(id))
        .unwrap_or_else(|_| builtin_for_locale(BuiltinLocale::default()).choose_folder_message(id))
}

pub(crate) fn key_space() -> String {
    active_store()
        .read()
        .map(|active| active.key_space())
        .unwrap_or_else(|_| builtin_for_locale(BuiltinLocale::default()).key_space())
}

pub(crate) fn key_esc() -> String {
    active_store()
        .read()
        .map(|active| active.key_esc())
        .unwrap_or_else(|_| builtin_for_locale(BuiltinLocale::default()).key_esc())
}

pub(crate) fn key_unknown(code: u32) -> String {
    active_store()
        .read()
        .map(|active| active.key_unknown(code))
        .unwrap_or_else(|_| builtin_for_locale(BuiltinLocale::default()).key_unknown(code))
}

fn valid_tag(value: &str) -> bool {
    let mut parts = value.split('-');
    let base = parts.next().unwrap_or_default().as_bytes();
    if !(2..=3).contains(&base.len()) || !base.iter().all(u8::is_ascii_lowercase) {
        return false;
    }
    let Some(next) = parts.next() else {
        return true;
    };
    let bytes = next.as_bytes();
    let script = bytes.len() == 4
        && bytes[0].is_ascii_uppercase()
        && bytes[1..].iter().all(u8::is_ascii_lowercase);
    let region = if script { parts.next() } else { Some(next) };
    region.is_none_or(|tag| tag.len() == 2 && tag.bytes().all(|byte| byte.is_ascii_uppercase()))
        && parts.next().is_none()
}

fn valid_word(word: &str, max: usize) -> bool {
    !word.is_empty()
        && word == word.trim()
        && word.chars().count() <= max
        && !word
            .chars()
            .any(|c| c.is_control() || matches!(c, '<' | '>' | '&'))
}

#[derive(Debug, Deserialize)]
struct Bootstrap {
    default: String,
    locales: Vec<NativeLanguage>,
}
include!(concat!(env!("OUT_DIR"), "/tray-words.rs"));

fn bootstrap() -> &'static Bootstrap {
    static BOOT: OnceLock<Bootstrap> = OnceLock::new();
    BOOT.get_or_init(|| serde_json::from_str(BOOTSTRAP_TRAY).expect("compiled tray words"))
}

pub(crate) fn builtin_language(tag: &str) -> Option<NativeLanguage> {
    let normalized = tag.trim().to_ascii_lowercase();
    let primary = normalized.split(['-', '_']).next().unwrap_or_default();
    bootstrap()
        .locales
        .iter()
        .find(|locale| {
            locale.language.tag.eq_ignore_ascii_case(&normalized)
                || locale.language.tag.eq_ignore_ascii_case(primary)
        })
        .cloned()
}

fn service_word_match(failure: &str) -> Option<(&'static str, Word)> {
    SERVICE_WORD_KEYS
        .iter()
        .find(|(_, word)| texts(*word).any(|candidate| candidate == failure))
        .copied()
}

pub(crate) fn bootstrap_view_values(
    failure: Option<&str>,
    preferred_locale: Option<&str>,
) -> serde_json::Value {
    let catalog =
        serde_json::from_str::<serde_json::Value>(BOOTSTRAP_VIEW).expect("compiled startup words");
    let matched = failure.and_then(service_word_match);
    let failure_key = matched.map(|(key, _)| key);
    let failure_by_locale = matched.map(|(_, word)| {
        bootstrap()
            .locales
            .iter()
            .enumerate()
            .map(|(index, entry)| {
                (
                    entry.language.tag.clone(),
                    serde_json::Value::String(text_for(BuiltinLocale(index), word).to_string()),
                )
            })
            .collect::<serde_json::Map<String, serde_json::Value>>()
    });
    serde_json::json!({
        "catalog": catalog,
        "token_rules": serde_json::from_str::<serde_json::Value>(BOOTSTRAP_TOKEN_RULES).expect("compiled startup token rules"),
        "preferred_locale": preferred_locale,
        "failure": failure,
        "failure_key": failure_key,
        "failure_by_locale": failure_by_locale
    })
}

#[derive(Default)]
pub(crate) struct NativeLanguageState {
    pub displayed: NativeLanguage,
    pub revision: u64,
    document: u64,
    sequence: u64,
    ready: bool,
}

impl NativeLanguageState {
    pub(crate) fn for_home(home: &Path) -> Self {
        Self {
            displayed: NativeLanguage::for_home(home),
            revision: 0,
            document: 0,
            sequence: 0,
            ready: false,
        }
    }

    pub(crate) fn navigated(&mut self) {
        self.document = self.document.saturating_add(1);
        self.sequence = 0;
        self.ready = false;
    }

    pub(crate) fn ready_document(&mut self) -> u64 {
        self.ready = true;
        self.document
    }

    pub(crate) fn accept(
        &mut self,
        document: u64,
        sequence: u64,
        projected: NativeLanguage,
        update: impl FnOnce(&NativeLanguage) -> Result<(), String>,
    ) -> Result<(), String> {
        if !self.ready || document != self.document || sequence <= self.sequence {
            return Err(text(words::LANGUAGE_INTERFACE_LANGUAGE_SESSION_EXPIRED_REFRESH).into());
        }
        if !projected.valid() {
            return Err(text(words::LANGUAGE_INTERFACE_LANGUAGE_PAYLOAD_ISNT_VALID).into());
        }
        if self.displayed != projected {
            update(&projected)?;
            self.displayed = projected;
            self.revision = self.revision.saturating_add(1);
        }
        self.sequence = sequence;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        bootstrap_view_values, builtin_language, read_saved_home_locale, ActiveLocale,
        BuiltinLocale, DialogWords, NativeLanguage, NativeLanguageState, TrayStatusKind,
        WheelWords,
    };
    use crate::drop_wheel::Destination;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn native_words_come_from_every_registered_language_and_fill_their_arguments() {
        // native-08: the shell's words are compiled per registered language, not written as fixed language triples.
        let locales = &super::bootstrap().locales;
        assert_eq!(super::NATIVE_WORDS.len(), locales.len());
        let word = super::words::SHELF_BATCH_PARTIAL_FAILED;
        for (index, language) in locales.iter().enumerate() {
            let locale = BuiltinLocale::from_tag(&language.language.tag);
            assert_eq!(locale, BuiltinLocale(index));
            let template = super::text_for(locale, word);
            assert!(template.contains("{count}") && template.contains("{error}"));
            let filled = super::fill(template, &[("count", "2"), ("error", "{count}")]);
            assert!(filled.contains('2') && filled.ends_with("{count}"));
        }
        assert_eq!(
            super::texts(word).count(),
            locales.len(),
            "a word reads in every compiled language"
        );
        assert_eq!(
            BuiltinLocale::from_tag("fr"),
            BuiltinLocale::from_tag("en"),
            "a language without compiled words reads English"
        );
        assert_eq!(
            BuiltinLocale::from_tag("ja-JP"),
            BuiltinLocale::from_tag("ja")
        );
    }

    #[test]
    fn pwa137_a_stopped_host_is_never_labelled_as_running_or_recovering() {
        // PWA-137 / MR21-09: once the desktop cannot bring the Host back, the tray's words are its own, in every built-in language.
        let locales = &super::bootstrap().locales;
        assert!(
            locales.len() >= 2,
            "both interface languages are compiled in"
        );
        for language in locales {
            let tag = &language.language.tag;
            let stopped = language.stopped_status();
            assert!(
                !stopped.0.is_empty() && !stopped.1.is_empty(),
                "{tag}: stopped has words"
            );
            assert_ne!(
                stopped,
                language.running_status(),
                "{tag}: stopped is not running"
            );
            assert_ne!(
                stopped.0,
                language.recovering_status().0,
                "{tag}: stopped is not reconnecting"
            );
        }
    }

    #[test]
    fn s14_native_language_rejects_bad_projections_and_ended_documents() {
        // FSS-34: the real IPC payload type and state transition, with no App or shared service.
        let english = builtin_language("en").unwrap();
        let mut state = NativeLanguageState::default();
        let initial = state.displayed.clone();
        assert!(state
            .accept(0, 1, english.clone(), |_| panic!("not ready"))
            .is_err());
        state.navigated();
        let current = state.ready_document();
        state
            .accept(current, 1, english.clone(), |next| {
                assert_eq!(
                    next.tray_actions(true),
                    ("Open Molis Work", "Quit Molis Work")
                );
                Ok(())
            })
            .unwrap();
        assert_eq!(state.revision, 1);
        let mut invalid = english.clone();
        invalid.language.tag = "../en".into();
        assert!(state
            .accept(current, 2, invalid, |_| panic!("bad tag"))
            .is_err());
        let mut invalid = english.clone();
        invalid.words.open = "a".repeat(101);
        assert!(state
            .accept(current, 2, invalid, |_| panic!("oversized label"))
            .is_err());
        let mut invalid = english.clone();
        invalid.words.quit = "<script>".into();
        assert!(state
            .accept(current, 2, invalid, |_| panic!("markup"))
            .is_err());
        let mut invalid_wheel = english.clone();
        invalid_wheel.wheel = Some(WheelWords {
            shelf: "<b>bad</b>".into(),
            ..english.wheel.clone().unwrap()
        });
        assert!(state
            .accept(current, 2, invalid_wheel, |_| panic!("bad wheel markup"))
            .is_err());
        let mut invalid_dialog = english.clone();
        invalid_dialog.dialogs = Some(DialogWords {
            choose_folder_prompt: "a".repeat(65),
            choose_folder_message: "Choose {folder}".into(),
            folder_downloads: "Downloads".into(),
            folder_documents: "Documents".into(),
            folder_desktop: "Desktop".into(),
            folder_custom: "Other".into(),
        });
        assert!(state
            .accept(current, 2, invalid_dialog, |_| panic!("oversized dialog"))
            .is_err());
        assert!(serde_json::from_value::<NativeLanguage>(serde_json::json!({
            "language": { "tag": "en", "html_lang": "en", "direction": "ltr" }, "words": {}
        }))
        .is_err());
        assert!(state
            .accept(current, 1, initial.clone(), |_| panic!("old sequence"))
            .is_err());
        let mut replacement = english;
        replacement.words.open = "Open window".into();
        state
            .accept(current, 2, replacement.clone(), |_| Ok(()))
            .unwrap();
        assert_eq!(
            state.revision, 2,
            "changed words at the same language get a new revision"
        );
        state.navigated();
        let successor = state.ready_document();
        assert!(state
            .accept(current, 3, initial.clone(), |_| panic!("retired document"))
            .is_err());
        assert!(state
            .accept(successor, 1, initial, |_| Err("tray unavailable".into()))
            .is_err());
        assert_eq!((state.displayed, state.revision), (replacement, 2));
    }

    #[test]
    fn drop_wheel_and_folder_dialog_support_trilingual_defaults_and_projected_n_languages() {
        let zh = builtin_language("zh").unwrap();
        assert_eq!(zh.wheel_words(&Destination::Shelf).0, "置物架");
        assert_eq!(
            zh.wheel_words(&Destination::Assistant).1,
            "添加到输入框，等待你的指令后再处理"
        );
        assert_eq!(zh.folder_name("downloads"), "下载");
        let zh_msg = zh.choose_folder_message("downloads");
        assert!(zh_msg.contains("「下载」"));
        assert!(!zh_msg.contains('“') && !zh_msg.contains('”'));

        let en = builtin_language("en").unwrap();
        assert_eq!(en.wheel_words(&Destination::Shelf).0, "Shelf");
        assert_eq!(en.folder_name("downloads"), "Downloads");
        assert!(en
            .choose_folder_message("downloads")
            .contains("“Downloads”"));

        let ja = builtin_language("ja").unwrap();
        assert_eq!(ja.wheel_words(&Destination::Shelf).0, "シェルフ");
        assert_eq!(ja.folder_name("documents"), "書類");
        assert!(ja.choose_folder_message("documents").contains("「書類」"));
        assert_eq!(ja.status(TrayStatusKind::Loading).0, "読み込み中");
        assert_eq!(ja.status(TrayStatusKind::Stopped).0, "停止中");

        // IUI-03: surface_hint overrides a stale projected language for wheel AND folder dialogs.
        let switched = ActiveLocale {
            projected: Some(zh.clone()),
            surface_hint: Some("ja".into()),
            home_fallback: BuiltinLocale::default(),
        };
        assert_eq!(switched.wheel_words(&Destination::Shelf).0, "シェルフ");
        assert_eq!(switched.tag(), "ja", "and the Host is asked in it");
        assert_eq!(switched.folder_name("documents"), "書類");
        assert_eq!(switched.choose_folder_prompt(), "アクセスを許可");
        assert!(switched
            .choose_folder_message("documents")
            .contains("「書類」"));

        // N-language projection: a 4th language (e.g. French) drives both Drop Wheel and dialogs directly.
        let mut french = en.clone();
        french.language.tag = "fr".into();
        french.language.html_lang = "fr".into();
        french.wheel = Some(WheelWords {
            shelf: "Étagère".into(),
            more_hint: "Ouvrir Molis".into(),
            ..en.wheel.clone().unwrap()
        });
        french.dialogs = Some(DialogWords {
            choose_folder_prompt: "Autoriser".into(),
            choose_folder_message: "Choisir un dossier pour {folder}.".into(),
            folder_downloads: "Téléchargements".into(),
            folder_documents: "Documents".into(),
            folder_desktop: "Bureau".into(),
            folder_custom: "Autre dossier".into(),
        });
        assert!(french.valid());
        let active = ActiveLocale {
            projected: Some(french),
            surface_hint: None,
            home_fallback: BuiltinLocale::default(),
        };
        assert_eq!(active.wheel_words(&Destination::Shelf).0, "Étagère");
        assert_eq!(active.wheel_words(&Destination::More).1, "Ouvrir Molis");
        assert_eq!(active.choose_folder_prompt(), "Autoriser");
        assert_eq!(
            active.choose_folder_message("downloads"),
            "Choisir un dossier pour Téléchargements."
        );
    }

    #[test]
    fn saved_home_locale_reads_the_tag_and_passes_to_bootstrap_view() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let home =
            std::env::temp_dir().join(format!("molis-locale-{}-{stamp}", std::process::id()));
        fs::create_dir_all(home.join("config")).unwrap();
        assert_eq!(read_saved_home_locale(&home), None);

        fs::write(
            home.join("config").join("ui-locale.json"),
            r#"{"schema_version":1,"locale":"ja"}"#,
        )
        .unwrap();
        assert_eq!(read_saved_home_locale(&home).as_deref(), Some("ja"));
        assert_eq!(NativeLanguage::for_home(&home).language.tag, "ja");

        let view = bootstrap_view_values(Some("failure"), Some("ja"));
        assert_eq!(view["preferred_locale"], "ja");
        let locales = view["catalog"]["locales"].as_array().unwrap();
        assert!(locales.iter().any(|row| row["tag"] == "ja"));
        for row in locales {
            let tag = row["tag"].as_str().unwrap();
            let log_file = row["log_file"].as_str().unwrap();
            assert!(
                log_file.contains("{path}"),
                "{tag}: bootstrap log_file template must carry {{path}}"
            );
            assert_ne!(
                log_file,
                builtin_language(tag).unwrap().open_logs_label(),
                "{tag}: bootstrap log_file must not reuse the tray open-logs verb"
            );
        }
        for (tag, expected) in [
            ("zh", "日志文件：{path}"),
            ("en", "Log file: {path}"),
            ("ja", "ログファイル：{path}"),
        ] {
            let row = locales.iter().find(|row| row["tag"] == tag).unwrap();
            assert_eq!(row["log_file"], expected);
        }

        fs::write(
            home.join("config").join("ui-locale.json"),
            r#"{"schema_version":2,"locale":"ja","written_by":"later"}"#,
        )
        .unwrap();
        assert_eq!(
            read_saved_home_locale(&home).as_deref(),
            Some("ja"),
            "BLIND-08: a format number or extra field does not lock the saved language out"
        );

        fs::write(
            home.join("config").join("ui-locale.json"),
            r#"{"schema_version":1,"locale":"../ja"}"#,
        )
        .unwrap();
        assert_eq!(read_saved_home_locale(&home), None);

        let _ = fs::remove_dir_all(&home);
    }

    #[test]
    fn p4_2_cold_start_bootstrap_maps_service_failures_and_os_languages_cleanly() {
        let zh_timeout = super::text_for(
            BuiltinLocale::from_tag("zh"),
            super::words::SERVICE_MOLIS_WORK_TOOK_TOO_LONG,
        );
        let en_timeout = super::text_for(
            BuiltinLocale::from_tag("en"),
            super::words::SERVICE_MOLIS_WORK_TOOK_TOO_LONG,
        );
        let ja_timeout = super::text_for(
            BuiltinLocale::from_tag("ja"),
            super::words::SERVICE_MOLIS_WORK_TOOK_TOO_LONG,
        );
        let view = bootstrap_view_values(Some(zh_timeout), None);
        assert_eq!(
            view["failure_key"],
            "workbench.native-service.molis-work-took-too-long"
        );
        assert_eq!(view["failure_by_locale"]["en"], en_timeout);
        assert_eq!(view["failure_by_locale"]["ja"], ja_timeout);

        // Unrecognized failure text leaves failure_key/failure_by_locale null and preserves raw failure fallback.
        let custom = bootstrap_view_values(Some("custom failure"), None);
        assert!(custom["failure_key"].is_null());
        assert!(custom["failure_by_locale"].is_null());

        // OS preferred language matching skips unsupported tags and selects the first compiled locale.
        assert_eq!(
            super::pick_preferred_builtin(&["fr-FR".into(), "ja-JP".into(), "en-US".into()])
                .map(|lang| lang.language.tag),
            Some("ja".to_string())
        );
        assert_eq!(
            super::pick_preferred_builtin(&["en-GB".into(), "zh-Hans-CN".into()])
                .map(|lang| lang.language.tag),
            Some("en".to_string())
        );
    }

    #[test]
    fn p4_2_n_language_projection_covers_menu_opening_logs_unresponsive_quit_and_keys() {
        let mut french = builtin_language("en").unwrap();
        french.language.tag = "fr".into();
        french.language.html_lang = "fr".into();
        french.words.opening_logs = Some("Ouverture du dossier des journaux…".into());
        french.menu = Some(super::MenuWords {
            about: "À propos de Molis Work".into(),
            services: "Services".into(),
            hide: "Masquer Molis Work".into(),
            hide_others: "Masquer les autres".into(),
            quit: "Quitter Molis Work".into(),
            file: "Fichier".into(),
            close_window: "Fermer la fenêtre".into(),
            edit: "Édition".into(),
            undo: "Annuler".into(),
            redo: "Rétablir".into(),
            cut: "Couper".into(),
            copy: "Copier".into(),
            paste: "Coller".into(),
            select_all: "Tout sélectionner".into(),
            view: "Présentation".into(),
            actual_size: "Taille réelle".into(),
            zoom_in: "Zoom avant".into(),
            zoom_out: "Zoom arrière".into(),
            full_screen: "Plein écran".into(),
            window: "Fenêtre".into(),
            minimize: "Réduire".into(),
            zoom: "Zoom".into(),
            help: "Aide".into(),
        });
        french.unresponsive_quit = Some(super::UnresponsiveQuitWords {
            title: "La fenêtre ne répond pas".into(),
            body: "Quitter quand même ?".into(),
            active_body: "Les tâches en cours vont s'arrêter.".into(),
            wait: "Continuer d'attendre".into(),
            quit: "Quitter quand même".into(),
        });
        french.keys = Some(super::KeyWords {
            space: "Espace".into(),
            esc: "Échap".into(),
            unknown: "Touche {code}".into(),
        });
        assert!(french.valid());
        assert_eq!(
            french.opening_logs_label(),
            "Ouverture du dossier des journaux…"
        );
        assert_eq!(french.menu_words().file, "Fichier");
        assert_eq!(
            french.unresponsive_quit_confirmation(true),
            (
                "La fenêtre ne répond pas".to_string(),
                "Les tâches en cours vont s'arrêter.".to_string(),
                "Continuer d'attendre".to_string(),
                "Quitter quand même".to_string(),
            )
        );
        assert_eq!(french.key_space(), "Espace");
        assert_eq!(french.key_esc(), "Échap");
        assert_eq!(french.key_unknown(42), "Touche 42");
    }
}
