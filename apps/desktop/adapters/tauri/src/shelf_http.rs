use crate::loopback_http;
use crate::native_language::{active_tag, text, text_with, texts, words, ShelfNoticeCode, Word};
use crate::sensitive_path::{is_credential_path, sensitive_path_reason, SensitivePathReason};
use serde::Deserialize;
use std::fs;
use std::io::Read;
use std::path::Path;
use std::time::Duration;

/// Shelf's routes on its Home instance, outside any project.
const SHELF_API: &str = "/api/platform/shelf";
/// The header that tells the Host the person chose this file here; the Host reads it, page script cannot send it.
const ORIGINAL_PATH_HEADER: &str = "sec-molis-work-original-path";
const FILE_MAX_BYTES: u64 = 32 * 1024 * 1024;
const FOLDER_MAX_BYTES: u64 = 32 * 1024 * 1024;
const FOLDER_MIME: &str = "inode/directory";
pub(crate) const ORIGINAL_NOT_REGISTERED_CODE: &str = "original-not-registered";

pub(crate) fn original_not_registered_message() -> &'static str {
    text(words::SHELF_COPY_WAS_SAVED_BUT_ORIGINAL)
}

#[derive(Debug, Deserialize)]
struct AdmitResponse {
    item: Option<AdmitItem>,
    error: Option<String>,
    original_registered: Option<bool>,
}

#[derive(Debug, Deserialize)]
struct AdmitItem {
    item_id: String,
}

/// A saved copy is still a successful admission when only original registration failed.
#[derive(Debug)]
pub struct AdmitReceipt {
    item_id: String,
    original_registered: Option<bool>,
}

impl AdmitReceipt {
    pub fn into_item_id(self, warn: impl FnOnce(&'static str)) -> String {
        if self.original_registered == Some(false) {
            warn(original_not_registered_message());
        }
        self.item_id
    }
}

pub struct AdmissionFeedback {
    outcome: Result<Option<&'static str>, String>,
    original_warning: Option<&'static str>,
    notice: Option<ShelfNoticeCode>,
}

impl AdmissionFeedback {
    pub fn notify(
        self,
        notify: impl FnOnce(&str, bool, Option<&str>, Option<&ShelfNoticeCode>),
    ) -> bool {
        match self.outcome {
            Ok(None) => return false,
            Ok(Some(message)) => notify(message, true, self.original_warning, self.notice.as_ref()),
            Err(error) => notify(&error, false, self.original_warning, self.notice.as_ref()),
        }
        true
    }
}

/// Collect a complete native batch before choosing its one visible outcome.
pub fn collect_admissions(
    admissions: impl IntoIterator<Item = Result<AdmitReceipt, String>>,
) -> (Vec<String>, AdmissionFeedback) {
    let mut admitted = Vec::new();
    let mut warning = None;
    let mut last_error = None;
    for admission in admissions {
        match admission {
            Ok(receipt) => admitted.push(receipt.into_item_id(|message| warning = Some(message))),
            Err(error) => last_error = Some(error),
        }
    }
    let (outcome, notice) = finish_capture(admitted.len(), warning, last_error);
    (
        admitted,
        AdmissionFeedback {
            outcome,
            original_warning: warning,
            notice,
        },
    )
}

/// Background entry points notify once, after every result; a later warning cannot replace an error.
pub fn notify_admissions(
    admissions: impl IntoIterator<Item = Result<AdmitReceipt, String>>,
    notify: impl FnOnce(&str, bool, Option<&str>, Option<&ShelfNoticeCode>),
) -> Vec<String> {
    let (admitted, feedback) = collect_admissions(admissions);
    feedback.notify(notify);
    admitted
}

fn format_batch_partial_failed(admitted: usize, error: &str) -> String {
    text_with(
        words::SHELF_BATCH_PARTIAL_FAILED,
        &[("count", &admitted.to_string()), ("error", error)],
    )
}

const SHELF_ERROR_CODES: &[(&str, Word)] = &[
    ("folder-too-large", words::SHELF_FOLDER_OVER_32_MB_SPLIT),
    ("no-items-to-process", words::SHELF_NO_ITEMS_PROCESS),
    (
        "action-failed",
        words::SHELF_COULDNT_COMPLETE_ACTION_RIGHT_NOW,
    ),
    ("add-failed", words::SHELF_COULDNT_ADD_ITEM_SHELF_PLEASE),
    (
        "service-unreachable",
        words::SHELF_CANT_REACH_SHELF_RIGHT_NOW,
    ),
    (
        "file-read-failed",
        words::SHELF_COULDNT_READ_FILE_CHECK_STILL,
    ),
    (
        "folder-read-failed",
        words::SHELF_COULDNT_READ_FOLDER_CHECK_PERMISSIONS,
    ),
    (
        "invalid-filename",
        words::SHELF_FILE_NAME_ISNT_VALID_COULDNT,
    ),
];

/// Map known Shelf HTTP/file errors, in any compiled language, back to their stable `workbench.desktop-shelf.*` code
/// so the workbench can render them in any Nth language pack.
pub(crate) fn notice_code_for_error(message: &str) -> Option<ShelfNoticeCode> {
    SHELF_ERROR_CODES
        .iter()
        .find(|(_, word)| texts(*word).any(|known| known == message))
        .map(|(code, _)| ShelfNoticeCode::key(code))
}

fn finish_capture(
    admitted: usize,
    warning: Option<&'static str>,
    last_error: Option<String>,
) -> (
    Result<Option<&'static str>, String>,
    Option<ShelfNoticeCode>,
) {
    if admitted == 0 {
        match last_error {
            Some(error) => {
                let code = notice_code_for_error(&error);
                (Err(error), code)
            }
            None => (
                Err(crate::shelf_hotkeys::files_empty_message().to_string()),
                Some(ShelfNoticeCode::key("files-empty")),
            ),
        }
    } else if let Some(error) = last_error {
        let mut message = format_batch_partial_failed(admitted, &error);
        let mut notice = ShelfNoticeCode::key_with_args(
            "batch-partial-failed",
            serde_json::json!({ "count": admitted, "error": error }),
        );
        if let Some(warning) = warning {
            message.push('\n');
            message.push_str(warning);
            notice = notice.with_warning(ORIGINAL_NOT_REGISTERED_CODE);
        }
        (Err(message), Some(notice))
    } else {
        let notice = warning.map(|_| ShelfNoticeCode::key(ORIGINAL_NOT_REGISTERED_CODE));
        (Ok(warning), notice)
    }
}

pub fn admit_file(path: &Path) -> Result<AdmitReceipt, String> {
    admit_file_with(
        path,
        &crate::web_service::molis_work_home(),
        |target, body, original| {
            post_json_offering(target, body, original).and_then(parse_admit_receipt)
        },
    )
}

/// For a place that works from the name alone: what the Shelf cannot copy (a folder too large, an empty file, one that cannot be read) is
/// kept there by its name, and its row noted in `named`. Dropped on the Shelf itself it is refused, since the person would take it for a copy.
pub fn admit_by_name(path: &Path, named: &mut Vec<String>) -> Result<AdmitReceipt, String> {
    admit_by_name_with(
        path,
        &crate::web_service::molis_work_home(),
        named,
        |target, body, original| {
            post_json_offering(target, body, original).and_then(parse_admit_receipt)
        },
    )
}

fn admit_by_name_with<F>(
    path: &Path,
    molis_home: &Path,
    named: &mut Vec<String>,
    mut send: F,
) -> Result<AdmitReceipt, String>
where
    F: FnMut(&str, &serde_json::Value, Option<&str>) -> Result<AdmitReceipt, String>,
{
    // A lost response can mean the Host already saved the file. Only a local failure
    // to prepare a copy is a reason to offer a name instead.
    let mut submitted = false;
    let refused = match admit_file_with(path, molis_home, |target, body, original| {
        if body["bytes_base64"] == ""
            || body["entries"]
                .as_array()
                .is_some_and(|entries| entries.is_empty() || entries.len() > 10_000)
        {
            return Err(read_file_err());
        }
        submitted = true;
        send(target, body, original)
    }) {
        Ok(receipt) => return Ok(receipt),
        Err(error) if submitted => return Err(error),
        Err(refused) => refused,
    };
    let (Ok(real), Some(name)) = (
        fs::canonicalize(path),
        path.file_name().and_then(|name| name.to_str()),
    ) else {
        return Err(refused);
    };
    let sensitive = is_credential_path(name) || holds_credential(&real, molis_home)?;
    let mime = if real.is_dir() {
        FOLDER_MIME
    } else {
        mime_for(name)
    };
    let receipt =
        send_reference_only(name, mime, 0, sensitive, None, &mut send).map_err(|_| refused)?;
    named.push(receipt.item_id.clone());
    Ok(receipt)
}

/// C-03 / L5-09: finite traversal bounds for `holds_credential` so dropping a huge tree (e.g. `node_modules`)
/// cannot stall the drop thread; exceeding either bound fails closed as `sensitive = true`.
const MAX_CREDENTIAL_SCAN_ENTRIES: usize = 10_000;
const MAX_CREDENTIAL_SCAN_DEPTH: usize = 64;

/// C-03: whether a file, or anything in a folder at any depth, is a credential by its name. All of it is looked through and nothing opened,
/// so the answer does not depend on what comes first. Molis Work Home, and a folder that holds it, is refused.
fn holds_credential(real: &Path, molis_home: &Path) -> Result<bool, String> {
    holds_credential_bounded(
        real,
        molis_home,
        MAX_CREDENTIAL_SCAN_ENTRIES,
        MAX_CREDENTIAL_SCAN_DEPTH,
    )
}

fn holds_credential_bounded(
    real: &Path,
    molis_home: &Path,
    max_entries: usize,
    max_depth: usize,
) -> Result<bool, String> {
    if fs::canonicalize(molis_home).is_ok_and(|home| home.starts_with(real)) {
        return Err(blocked_home_err());
    }
    let judge = |path: &Path| match sensitive_path_reason(path, molis_home) {
        Some(SensitivePathReason::MolisHome) => Err(blocked_home_err()),
        Some(SensitivePathReason::Credential) => Ok(true),
        None => Ok(false),
    };
    if judge(real)? {
        return Ok(true);
    }
    let mut visited: usize = 0;
    let mut folders = vec![(real.to_path_buf(), 0usize)];
    while let Some((folder, depth)) = folders.pop() {
        // One that cannot be listed was judged by its own name, with the folder it is in.
        for child in fs::read_dir(&folder).into_iter().flatten().flatten() {
            let child_path = child.path();
            // C-03: check the entry's own name before skipping symlinks so a symlink named `.env` or `id_rsa`
            // is still flagged sensitive without ever following the link.
            if judge(&child_path)? {
                return Ok(true);
            }
            visited += 1;
            if visited > max_entries {
                return Ok(true);
            }
            let Ok(kind) = child.file_type() else {
                continue;
            };
            // As when copying: a link leads out of the folder or into a cycle.
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                if depth >= max_depth {
                    return Ok(true);
                }
                folders.push((child_path, depth + 1));
            }
        }
    }
    Ok(false)
}

fn read_file_err() -> String {
    text(words::SHELF_COULDNT_READ_FILE_CHECK_STILL).to_string()
}

fn blocked_home_err() -> String {
    text(words::SHELF_FILES_INSIDE_APP_DATA_FOLDER).to_string()
}

/// Stat before read (L5 / D12): files larger than `FILE_MAX_BYTES` are admitted as a reference
/// without reading file bytes into RAM. Credential paths (C-03 / D12) are still admitted with
/// `sensitive: true` so plugins and AI cannot read their contents; Molis Work Home is refused.
fn admit_file_with<F>(path: &Path, molis_home: &Path, mut send: F) -> Result<AdmitReceipt, String>
where
    F: FnMut(&str, &serde_json::Value, Option<&str>) -> Result<AdmitReceipt, String>,
{
    let real = fs::canonicalize(path).map_err(|error| {
        eprintln!("shelf_http::admit_file canonicalize error: {error}");
        read_file_err()
    })?;
    let reason = sensitive_path_reason(&real, molis_home);
    if matches!(reason, Some(SensitivePathReason::MolisHome)) {
        return Err(blocked_home_err());
    }
    let meta = fs::metadata(&real).map_err(|error| {
        eprintln!("shelf_http::admit_file metadata error: {error}");
        read_file_err()
    })?;
    if meta.is_dir() {
        return admit_folder_with(&real, molis_home, |target, body| send(target, body, None));
    }
    if !meta.is_file() {
        return Err(read_file_err());
    }
    let filename = path
        .file_name()
        .or_else(|| real.file_name())
        .and_then(|name| name.to_str())
        .ok_or_else(|| text(words::SHELF_FILE_NAME_ISNT_VALID_COULDNT).to_string())?;
    let sensitive =
        matches!(reason, Some(SensitivePathReason::Credential)) || is_credential_path(filename);
    let original = real.to_str().map(str::to_owned);
    let size = meta.len();
    if size > FILE_MAX_BYTES {
        return send_reference_only(
            filename,
            mime_for(filename),
            size,
            sensitive,
            original.as_deref(),
            &mut send,
        );
    }
    let file = fs::File::open(&real).map_err(|error| {
        eprintln!("shelf_http::admit_file open error: {error}");
        read_file_err()
    })?;
    let mut bytes = Vec::new();
    file.take(FILE_MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| {
            eprintln!("shelf_http::admit_file read error: {error}");
            read_file_err()
        })?;
    if bytes.len() as u64 > FILE_MAX_BYTES {
        let latest_size = fs::metadata(&real)
            .map(|latest| latest.len())
            .unwrap_or(bytes.len() as u64);
        drop(bytes);
        return send_reference_only(
            filename,
            mime_for(filename),
            latest_size,
            sensitive,
            original.as_deref(),
            &mut send,
        );
    }
    let mut body = serde_json::json!({
        "filename": filename,
        "bytes_base64": encode_base64(&bytes),
        "mime": mime_for(filename),
    });
    if sensitive {
        body["sensitive"] = serde_json::Value::Bool(true);
    }
    if original.is_some() {
        body["original"] = serde_json::Value::Bool(true);
    }
    send(&format!("{SHELF_API}/items"), &body, original.as_deref())
}

fn send_reference_only<F>(
    filename: &str,
    mime: &str,
    size_bytes: u64,
    sensitive: bool,
    original: Option<&str>,
    send: &mut F,
) -> Result<AdmitReceipt, String>
where
    F: FnMut(&str, &serde_json::Value, Option<&str>) -> Result<AdmitReceipt, String>,
{
    let mut body = serde_json::json!({
        "filename": filename,
        "reference_only": true,
        "size_bytes": size_bytes,
        "mime": mime,
    });
    if sensitive {
        body["sensitive"] = serde_json::Value::Bool(true);
    }
    if original.is_some() {
        body["original"] = serde_json::Value::Bool(true);
    }
    send(&format!("{SHELF_API}/items"), &body, original)
}

/// With `origin`, the file it came from is offered to Shelf so a later recipe can check it has not changed.
pub fn admit_bytes(
    filename: &str,
    bytes: &[u8],
    origin: Option<&Path>,
) -> Result<AdmitReceipt, String> {
    admit_bytes_with(
        filename,
        bytes,
        origin,
        &crate::web_service::molis_work_home(),
        |target, body, original| {
            post_json_offering(target, body, original).and_then(parse_admit_receipt)
        },
    )
}

fn admit_bytes_with<F>(
    filename: &str,
    bytes: &[u8],
    origin: Option<&Path>,
    molis_home: &Path,
    mut send: F,
) -> Result<AdmitReceipt, String>
where
    F: FnMut(&str, &serde_json::Value, Option<&str>) -> Result<AdmitReceipt, String>,
{
    let canonical = origin.and_then(|path| fs::canonicalize(path).ok());
    let checked = canonical
        .as_deref()
        .map(Path::to_path_buf)
        .or_else(|| origin.map(Path::to_path_buf));
    let reason = checked
        .as_deref()
        .and_then(|candidate| sensitive_path_reason(candidate, molis_home));
    if matches!(reason, Some(SensitivePathReason::MolisHome)) {
        return Err(blocked_home_err());
    }
    let sensitive =
        matches!(reason, Some(SensitivePathReason::Credential)) || is_credential_path(filename);
    let original = canonical
        .as_deref()
        .and_then(|path| path.to_str().map(str::to_owned));
    let mut body = serde_json::json!({
        "filename": filename,
        "bytes_base64": encode_base64(bytes),
        "mime": mime_for(filename),
    });
    if sensitive {
        body["sensitive"] = serde_json::Value::Bool(true);
    }
    if original.is_some() {
        body["original"] = serde_json::Value::Bool(true);
    }
    send(&format!("{SHELF_API}/items"), &body, original.as_deref())
}

fn folder_entries(
    root: &Path,
    molis_home: &Path,
) -> Result<(Vec<serde_json::Value>, bool), String> {
    fn folder_too_large() -> String {
        text(words::SHELF_FOLDER_OVER_32_MB_SPLIT).into()
    }
    fn walk(
        root: &Path,
        at: &Path,
        molis_home: &Path,
        entries: &mut Vec<serde_json::Value>,
        size: &mut u64,
        has_sensitive: &mut bool,
    ) -> Result<(), String> {
        let mut children = fs::read_dir(at)
            .map_err(|error| {
                eprintln!("shelf_http::folder_entries read_dir error: {error}");
                text(words::SHELF_COULDNT_READ_FOLDER_CHECK_PERMISSIONS).to_string()
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| {
                eprintln!("shelf_http::folder_entries entry error: {error}");
                text(words::SHELF_COULDNT_READ_FOLDER_CHECK_PERMISSIONS).to_string()
            })?;
        children.sort_by_key(|entry| entry.file_name());
        for entry in children {
            let kind = entry.file_type().map_err(|error| {
                eprintln!("shelf_http::folder_entries file_type error: {error}");
                text(words::SHELF_COULDNT_READ_FOLDER_CHECK_PERMISSIONS).to_string()
            })?;
            let file = entry.path();
            // Do not follow symlinks out of the selected folder or into cycles.
            if kind.is_symlink() {
                continue;
            }
            if let Ok(real) = fs::canonicalize(&file) {
                match sensitive_path_reason(&real, molis_home) {
                    Some(SensitivePathReason::MolisHome) => return Err(blocked_home_err()),
                    Some(SensitivePathReason::Credential) => *has_sensitive = true,
                    None => {}
                }
            }
            if kind.is_dir() {
                walk(root, &file, molis_home, entries, size, has_sensitive)?;
            } else if kind.is_file() {
                let file_len = entry
                    .metadata()
                    .map_err(|error| {
                        eprintln!("shelf_http::folder_entries metadata error: {error}");
                        read_file_err()
                    })?
                    .len();
                let next_size = size.saturating_add(file_len);
                if next_size > FOLDER_MAX_BYTES {
                    return Err(folder_too_large());
                }
                let budget = FOLDER_MAX_BYTES - *size;
                let opened = fs::File::open(&file).map_err(|error| {
                    eprintln!("shelf_http::folder_entries open file error: {error}");
                    read_file_err()
                })?;
                let mut bytes = Vec::new();
                opened
                    .take(budget + 1)
                    .read_to_end(&mut bytes)
                    .map_err(|error| {
                        eprintln!("shelf_http::folder_entries read file error: {error}");
                        read_file_err()
                    })?;
                if bytes.len() as u64 > budget {
                    return Err(folder_too_large());
                }
                *size = size.saturating_add(bytes.len() as u64);
                let relative = file
                    .strip_prefix(root)
                    .map_err(|error| {
                        eprintln!("shelf_http::folder_entries strip_prefix error: {error}");
                        read_file_err()
                    })?
                    .to_string_lossy();
                if is_credential_path(&relative) {
                    *has_sensitive = true;
                }
                entries.push(serde_json::json!({"relative": relative, "bytes_base64": encode_base64(&bytes), "mime": mime_for(&relative)}));
            }
        }
        Ok(())
    }
    let mut entries = Vec::new();
    let mut has_sensitive = matches!(
        sensitive_path_reason(root, molis_home),
        Some(SensitivePathReason::Credential)
    );
    walk(
        root,
        root,
        molis_home,
        &mut entries,
        &mut 0,
        &mut has_sensitive,
    )?;
    Ok((entries, has_sensitive))
}

fn admit_folder_with<F>(path: &Path, molis_home: &Path, mut send: F) -> Result<AdmitReceipt, String>
where
    F: FnMut(&str, &serde_json::Value) -> Result<AdmitReceipt, String>,
{
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| text(words::SHELF_FOLDER_NAME_ISNT_VALID))?;
    let (entries, has_sensitive) = folder_entries(path, molis_home)?;
    let mut body = serde_json::json!({"name": name, "entries": entries});
    if has_sensitive {
        body["sensitive"] = serde_json::Value::Bool(true);
    }
    send(&format!("{SHELF_API}/folders"), &body)
}

/// A link dropped directly onto Shelf can be captured. Text kept for a missing
/// Assistant input must stay local, even when it is a single URL.
pub fn admit_text(text: &str, capture: bool) -> Result<AdmitReceipt, String> {
    let body = text_body(text, capture);
    post_json(&format!("{SHELF_API}/items"), &body).and_then(parse_admit_receipt)
}

fn text_body(text: &str, capture: bool) -> serde_json::Value {
    if capture {
        serde_json::json!({ "text": text })
    } else {
        serde_json::json!({ "text": text, "capture": false })
    }
}

/// Takes back a copy the shell just made.
pub fn delete_item(item_id: &str) -> Result<(), String> {
    let path = format!("{SHELF_API}/items/{}/delete", percent_encode_path(item_id));
    post_json(&path, &serde_json::json!({})).map(|_| ())
}

/// Captures an HTTP(S) URL through the local Host's Shelf capture chain (`shelf.admit` ->
/// `shelfActions.capture` -> `material-web.ts`), preserving all `C-04` SSRF guardrails.
pub fn admit_url(url: &str) -> Result<String, String> {
    admit_url_with(url, |target, body| {
        post_json(target, body).and_then(parse_item_id)
    })
}

fn admit_url_with<F>(url: &str, mut send: F) -> Result<String, String>
where
    F: FnMut(&str, &serde_json::Value) -> Result<String, String>,
{
    let trimmed = url.trim();
    let parsed = tauri::Url::parse(trimmed)
        .map_err(|_| text(words::SHELF_COULDNT_ADD_ITEM_SHELF_PLEASE).to_string())?;
    if !matches!(parsed.scheme(), "http" | "https")
        || parsed.host_str().is_none()
        || trimmed
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(text(words::SHELF_COULDNT_ADD_ITEM_SHELF_PLEASE).to_string());
    }
    let body = serde_json::json!({ "text": trimmed });
    send(&format!("{SHELF_API}/items"), &body)
}

/// Record a system clipboard entry. Concealed types never get this far.
pub fn record_clip(text: &str, types: &[String]) -> Result<(), String> {
    let body = serde_json::json!({ "text": text, "types": types });
    post_json(&format!("{SHELF_API}/clipboard"), &body).map(|_| ())
}

static DROP_WHEEL_ENABLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

pub fn drop_wheel_enabled() -> bool {
    DROP_WHEEL_ENABLED.load(std::sync::atomic::Ordering::Acquire)
}

pub fn set_drop_wheel_enabled(value: bool) {
    DROP_WHEEL_ENABLED.store(value, std::sync::atomic::Ordering::Release);
}

fn parse_item_id(payload: String) -> Result<String, String> {
    parse_admit_receipt(payload).map(|receipt| receipt.item_id)
}

fn parse_admit_receipt(payload: String) -> Result<AdmitReceipt, String> {
    let parsed: AdmitResponse = serde_json::from_str(&payload).map_err(|error| {
        eprintln!("shelf_http::parse_admit_receipt invalid json: {error}");
        text(words::SHELF_COULDNT_ADD_ITEM_SHELF_PLEASE).to_string()
    })?;
    if let Some(error) = parsed.error {
        return Err(error);
    }
    parsed
        .item
        .map(|item| AdmitReceipt {
            item_id: item.item_id,
            original_registered: parsed.original_registered,
        })
        .ok_or_else(|| text(words::SHELF_COULDNT_ADD_ITEM_SHELF_PLEASE).to_string())
}

fn json_error(payload: &str) -> Option<String> {
    serde_json::from_str::<AdmitResponse>(payload)
        .ok()
        .and_then(|value| value.error)
}

pub(crate) fn post_json(path: &str, body: &serde_json::Value) -> Result<String, String> {
    post_json_offering(path, body, None)
}

fn post_json_offering(
    path: &str,
    body: &serde_json::Value,
    original: Option<&str>,
) -> Result<String, String> {
    let offered = original.map(percent_encode_path);
    let headers: Vec<(&str, &str)> = offered
        .as_deref()
        .map(|file| (ORIGINAL_PATH_HEADER, file))
        .into_iter()
        .collect();
    post_json_with(path, body, &headers)
}

/// `headers` are extra `(name, value)` pairs; the caller has already checked their values.
fn post_json_with(
    path: &str,
    body: &serde_json::Value,
    headers: &[(&str, &str)],
) -> Result<String, String> {
    send_json("POST", path, body, headers, Duration::from_secs(30))
}

/// For an answer that may take the Host longer than the usual wait.
pub(crate) fn post_json_within(
    path: &str,
    body: &serde_json::Value,
    total: Duration,
) -> Result<String, String> {
    send_json("POST", path, body, &[], total)
}

pub(crate) fn delete_json(path: &str, body: &serde_json::Value) -> Result<String, String> {
    send_json("DELETE", path, body, &[], Duration::from_secs(10))
}

pub(crate) fn get_json(path: &str) -> Result<String, String> {
    let language = active_tag();
    exchange_http(
        &loopback_http::ShellCall {
            method: "GET",
            target: path,
            content_type: None,
            content_length: None,
            headers: &[("accept-language", &language)],
        },
        b"",
        Duration::from_millis(400),
        Duration::from_secs(10),
    )
}

fn send_json(
    method: &str,
    path: &str,
    body: &serde_json::Value,
    headers: &[(&str, &str)],
    total: Duration,
) -> Result<String, String> {
    let encoded = body.to_string();
    let language = active_tag();
    // What the Host refuses with is read by the person here.
    let mut all = vec![("accept-language", language.as_str())];
    all.extend_from_slice(headers);
    exchange_http(
        &loopback_http::ShellCall {
            method,
            target: path,
            content_type: Some("application/json"),
            content_length: Some(encoded.len() as u64),
            headers: &all,
        },
        encoded.as_bytes(),
        Duration::from_millis(800),
        total,
    )
}

/// The Host decodes the header with `decodeURIComponent`; everything but a path's plain characters is escaped.
fn percent_encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'/' | b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn unreachable_message() -> String {
    text(words::SHELF_CANT_REACH_SHELF_RIGHT_NOW).to_string()
}

pub(crate) fn bad_response_message() -> String {
    text(words::SHELF_SHELF_RETURNED_INCOMPLETE_RESPONSE_PLEASE).to_string()
}

fn exchange_http(
    call: &loopback_http::ShellCall<'_>,
    body: &[u8],
    connect: Duration,
    total: Duration,
) -> Result<String, String> {
    loopback_http::shell_call(call, |control, head| {
        loopback_http::exchange(
            crate::host_port::address(),
            control,
            head,
            body,
            connect,
            total,
            None,
        )
        .map_err(|failure| match failure {
            loopback_http::Failure::Refused(message) => message,
            loopback_http::Failure::Unreachable | loopback_http::Failure::Invalid => {
                unreachable_message()
            }
            loopback_http::Failure::Incomplete | loopback_http::Failure::TooLarge => {
                bad_response_message()
            }
        })
    })
    .and_then(http_payload)
}

fn http_payload(response: loopback_http::Response) -> Result<String, String> {
    let success = response.success();
    let payload = String::from_utf8(response.body).map_err(|_| bad_response_message())?;
    if !success {
        return Err(json_error(&payload)
            .unwrap_or_else(|| text(words::SHELF_COULDNT_ADD_ITEM_SHELF_PLEASE).into()));
    }
    Ok(payload)
}

fn mime_for(filename: &str) -> &'static str {
    match filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "tif" | "tiff" => "image/tiff",
        "heic" | "heif" => "image/heic",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "md" | "markdown" => "text/markdown",
        "txt" => "text/plain",
        "json" => "application/json",
        "html" | "htm" => "text/html",
        _ => "application/octet-stream",
    }
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let a = chunk[0] as u32;
        let b = chunk.get(1).copied().unwrap_or(0) as u32;
        let c = chunk.get(2).copied().unwrap_or(0) as u32;
        let triple = (a << 16) | (b << 8) | c;
        out.push(TABLE[((triple >> 18) & 63) as usize] as char);
        out.push(TABLE[((triple >> 12) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((triple >> 6) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(triple & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{
        admit_by_name_with, encode_base64, finish_capture, folder_entries, http_payload,
        notify_admissions, parse_admit_receipt, percent_encode_path, AdmitReceipt, FOLDER_MIME,
    };
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static NEXT_DIRECTORY: AtomicU64 = AtomicU64::new(0);

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let stamp = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let sequence = NEXT_DIRECTORY.fetch_add(1, Ordering::Relaxed);
            let path = std::env::temp_dir().join(format!(
                "molis-shelf-folder-{}-{stamp}-{sequence}",
                std::process::id()
            ));
            fs::create_dir(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    // PG-026-S1-S3-2: real batch failures remain errors, without hiding a saved copy's warning.
    #[test]
    fn batch_feedback_preserves_success_and_failure_outcomes() {
        let warning = "副本已收下，但未能登记原件";
        assert_eq!(finish_capture(2, None, None), (Ok(None), None));
        assert_eq!(
            finish_capture(2, Some(warning), None),
            (
                Ok(Some(warning)),
                Some(crate::native_language::ShelfNoticeCode::key(
                    super::ORIGINAL_NOT_REGISTERED_CODE
                ))
            )
        );
        let (mixed, mixed_code) = finish_capture(1, Some(warning), Some("读取失败".into()));
        assert_eq!(
            mixed,
            Err(format!(
                "已保存 1 项，部分文件未能添加：读取失败\n{warning}"
            ))
        );
        assert_eq!(
            mixed_code,
            Some(
                crate::native_language::ShelfNoticeCode::key_with_args(
                    "batch-partial-failed",
                    serde_json::json!({ "count": 1, "error": "读取失败" }),
                )
                .with_warning(super::ORIGINAL_NOT_REGISTERED_CODE)
            )
        );
        let (partial_err, partial_code) = finish_capture(1, None, Some("读取失败".into()));
        assert_eq!(
            partial_err,
            Err("已保存 1 项，部分文件未能添加：读取失败".into())
        );
        assert_eq!(
            partial_code,
            Some(crate::native_language::ShelfNoticeCode::key_with_args(
                "batch-partial-failed",
                serde_json::json!({ "count": 1, "error": "读取失败" }),
            ))
        );
        assert_eq!(
            finish_capture(0, None, Some("读取失败".into())),
            (Err("读取失败".into()), None)
        );
        assert_eq!(
            finish_capture(0, None, None),
            (
                Err(crate::shelf_hotkeys::files_empty_message().into()),
                Some(crate::native_language::ShelfNoticeCode::key("files-empty"))
            )
        );
    }

    // PG-026-S1-S3-6: wheel and clipboard share this exact production notifier, in either result order.
    #[test]
    fn batch_notice_keeps_failure_priority_regardless_of_admission_order() {
        let warning = "副本已保存，但未能登记原件；后续处理将无法核对原件是否变化。";
        for reversed in [false, true] {
            let mut admissions = vec![
                parse_admit_receipt(
                    r#"{"item":{"item_id":"saved-copy"},"original_registered":false}"#.into(),
                ),
                Err("读取失败".into()),
            ];
            if reversed {
                admissions.reverse();
            }
            let mut notices = Vec::new();
            let ids = notify_admissions(admissions, |message, partial, original, code| {
                notices.push((
                    message.to_string(),
                    partial,
                    original.map(str::to_owned),
                    code.cloned(),
                ))
            });
            assert_eq!(ids, ["saved-copy"]);
            assert_eq!(
                notices,
                [(
                    format!("已保存 1 项，部分文件未能添加：读取失败\n{warning}"),
                    false,
                    Some(warning.into()),
                    Some(
                        crate::native_language::ShelfNoticeCode::key_with_args(
                            "batch-partial-failed",
                            serde_json::json!({ "count": 1, "error": "读取失败" }),
                        )
                        .with_warning(super::ORIGINAL_NOT_REGISTERED_CODE)
                    )
                )]
            );
        }
    }

    // PG-026-S1-S3-6: no error means silent success or a single partial; all failures still notify once as errors.
    #[test]
    fn batch_notice_preserves_ids_and_notifies_only_when_needed() {
        let mut notices = Vec::new();
        let ids = notify_admissions(
            [
                parse_admit_receipt(
                    r#"{"item":{"item_id":"registered"},"original_registered":true}"#.into(),
                ),
                parse_admit_receipt(r#"{"item":{"item_id":"copy-only"}}"#.into()),
            ],
            |message, partial, original, code| {
                notices.push((
                    message.to_string(),
                    partial,
                    original.map(str::to_owned),
                    code.cloned(),
                ))
            },
        );
        assert_eq!(ids, ["registered", "copy-only"]);
        assert!(notices.is_empty());
        let ids = notify_admissions(
            [
                parse_admit_receipt(
                    r#"{"item":{"item_id":"first"},"original_registered":false}"#.into(),
                ),
                parse_admit_receipt(
                    r#"{"item":{"item_id":"second"},"original_registered":false}"#.into(),
                ),
            ],
            |message, partial, original, code| {
                notices.push((
                    message.to_string(),
                    partial,
                    original.map(str::to_owned),
                    code.cloned(),
                ))
            },
        );
        assert_eq!(ids, ["first", "second"]);
        assert_eq!(
            notices,
            [(
                "副本已保存，但未能登记原件；后续处理将无法核对原件是否变化。".into(),
                true,
                Some("副本已保存，但未能登记原件；后续处理将无法核对原件是否变化。".into()),
                Some(crate::native_language::ShelfNoticeCode::key(
                    super::ORIGINAL_NOT_REGISTERED_CODE
                ))
            )]
        );
        notices.clear();
        assert!(notify_admissions(
            [Err("第一个失败".into()), Err("最后一个失败".into())],
            |message, partial, original, code| notices.push((
                message.to_string(),
                partial,
                original.map(str::to_owned),
                code.cloned(),
            ))
        )
        .is_empty());
        assert_eq!(notices, [("最后一个失败".into(), false, None, None)]);
    }

    // PG-026-S1-S3-1/2: execute the parser and the same consumer used by all native admission paths.
    #[test]
    fn successful_admissions_preserve_order_and_warn_only_for_false_original_registration() {
        let mut warnings = Vec::new();
        let mut ids = Vec::new();
        for (id, registration) in [
            ("partial", Some(false)),
            ("registered", Some(true)),
            ("copy-only", None),
        ] {
            let mut body = serde_json::json!({"item": {"item_id": id}});
            if let Some(value) = registration {
                body["original_registered"] = value.into();
            }
            let json = body.to_string();
            let raw = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{json}",
                json.len()
            );
            let receipt = http_payload(crate::loopback_http::parse(raw.as_bytes(), None).unwrap())
                .and_then(parse_admit_receipt)
                .unwrap();
            assert_eq!(receipt.original_registered, registration);
            ids.push(receipt.into_item_id(|warning| warnings.push(warning)));
        }
        assert_eq!(ids, ["partial", "registered", "copy-only"]);
        assert_eq!(
            warnings,
            ["副本已保存，但未能登记原件；后续处理将无法核对原件是否变化。"]
        );
    }

    // PG-026-S1-S3-1: a rejected or unreadable admission never becomes a warning with a successful id.
    #[test]
    fn unsuccessful_admissions_remain_errors_without_consuming_a_receipt() {
        let mut warnings = Vec::new();
        for payload in [
            r#"{"error":"没有收下","original_registered":false}"#,
            r#"{"original_registered":false}"#,
            "not-json",
        ] {
            let result = parse_admit_receipt(payload.into())
                .map(|receipt| receipt.into_item_id(|warning| warnings.push(warning)));
            assert!(result.is_err(), "{payload}");
        }
        let raw = "HTTP/1.1 403 Forbidden\r\n\r\n{\"error\":\"没有权限\"}";
        assert_eq!(
            http_payload(crate::loopback_http::parse(raw.as_bytes(), None).unwrap())
                .and_then(parse_admit_receipt)
                .unwrap_err(),
            "没有权限"
        );
        assert!(warnings.is_empty());
    }

    #[test]
    fn shelf_folder_reads_nested_files_with_their_names_and_contents() {
        let temp = TestDirectory::new();
        fs::create_dir_all(temp.0.join("中文目录/deep")).unwrap();
        fs::write(temp.0.join("first file.txt"), b"hello").unwrap();
        fs::write(temp.0.join("中文目录/deep/note.md"), b"# note\n").unwrap();

        let molis_home = temp.0.join("__unused_molis_home__");
        assert_eq!(
            folder_entries(&temp.0, &molis_home).unwrap(),
            (
                vec![
                    serde_json::json!({"relative": "first file.txt", "bytes_base64": "aGVsbG8=", "mime": "text/plain"}),
                    serde_json::json!({"relative": "中文目录/deep/note.md", "bytes_base64": "IyBub3RlCg==", "mime": "text/markdown"}),
                ],
                false
            )
        );
    }

    #[cfg(unix)]
    #[test]
    fn shelf_folder_skips_symlink_files_directories_and_cycles() {
        use std::os::unix::fs::symlink;
        let temp = TestDirectory::new();
        let source = temp.0.join("source");
        let outside = temp.0.join("outside");
        fs::create_dir(&source).unwrap();
        fs::create_dir(&outside).unwrap();
        fs::write(source.join("kept.txt"), b"hello").unwrap();
        fs::write(outside.join("private.txt"), b"must stay outside").unwrap();
        symlink(outside.join("private.txt"), source.join("linked-file.txt")).unwrap();
        symlink(&outside, source.join("linked-directory")).unwrap();
        symlink(&source, source.join("cycle")).unwrap();

        let molis_home = temp.0.join("__unused_molis_home__");
        assert_eq!(
            folder_entries(&source, &molis_home).unwrap(),
            (
                vec![
                    serde_json::json!({"relative": "kept.txt", "bytes_base64": "aGVsbG8=", "mime": "text/plain"}),
                ],
                false
            )
        );
        assert_eq!(
            fs::read(outside.join("private.txt")).unwrap(),
            b"must stay outside"
        );
    }

    #[test]
    fn shelf_folder_rejects_a_total_over_32_mib_before_reading_the_large_file() {
        let temp = TestDirectory::new();
        fs::write(temp.0.join("a.txt"), b"x").unwrap();
        // A sparse file exercises the actual metadata limit without allocating 32 MiB.
        fs::File::create(temp.0.join("z-large.bin"))
            .unwrap()
            .set_len(32 * 1024 * 1024)
            .unwrap();
        let molis_home = temp.0.join("__unused_molis_home__");
        let error = folder_entries(&temp.0, &molis_home)
            .expect_err("the limit applies to the combined folder size");
        assert_eq!(
            error,
            "此文件夹超过 32 MB 上限，请拆分为较小文件夹后再添加。"
        );
    }

    #[test]
    fn what_the_shelf_cannot_copy_is_kept_by_its_name_for_a_place_that_needs_only_that() {
        let temp = TestDirectory::new();
        let folder = temp.0.join("布展素材");
        fs::create_dir(&folder).unwrap();
        let molis_home = temp.0.join("molis-home");
        fs::create_dir(&molis_home).unwrap();
        // The Shelf answers as the Host does: it takes neither an empty folder nor an empty file.
        let kept = |path: &Path| {
            let (mut sent, mut named) = (Vec::new(), Vec::new());
            let answer = admit_by_name_with(path, &molis_home, &mut named, |target, body, _| {
                sent.push(body.clone());
                if body["entries"] == serde_json::json!([]) || body["bytes_base64"] == "" {
                    return Err("空的".into());
                }
                Ok(AdmitReceipt {
                    item_id: target.into(),
                    original_registered: None,
                })
            });
            (
                answer.map(|_| sent.pop().unwrap()),
                named == ["/api/platform/shelf/items"],
            )
        };
        let by_name = |name: &str, mime: &str, sensitive: bool| {
            let mut body = serde_json::json!({"filename": name, "reference_only": true, "size_bytes": 0, "mime": mime});
            if sensitive {
                body["sensitive"] = true.into();
            }
            (Ok(body), true)
        };
        assert_eq!(kept(&folder), by_name("布展素材", FOLDER_MIME, false));
        let empty = temp.0.join("会议.md");
        fs::write(&empty, b"").unwrap();
        assert_eq!(kept(&empty), by_name("会议.md", "text/markdown", false));

        fs::write(folder.join("a.txt"), b"x").unwrap();
        let (copied, named) = kept(&folder);
        assert_eq!(
            copied.unwrap()["entries"][0]["relative"],
            "a.txt",
            "one that fits is copied as before"
        );
        assert!(!named);

        fs::File::create(folder.join("b-large.bin"))
            .unwrap()
            .set_len(32 * 1024 * 1024)
            .unwrap();
        assert_eq!(kept(&folder), by_name("布展素材", FOLDER_MIME, false));
        // C-03: after the file that made it too large, and deep in it, a credential still marks the folder.
        fs::create_dir_all(folder.join("infra/keys")).unwrap();
        fs::write(folder.join("infra/keys/id_rsa"), b"-").unwrap();
        assert_eq!(kept(&folder), by_name("布展素材", FOLDER_MIME, true));
        assert_eq!(
            kept(&temp.0).0,
            Err(super::blocked_home_err()),
            "a folder that holds Molis Work Home"
        );
    }

    #[test]
    fn lost_response_does_not_create_a_second_name_only_item() {
        let temp = TestDirectory::new();
        let file = temp.0.join("notes.txt");
        fs::write(&file, b"meeting notes").unwrap();
        let mut named = Vec::new();
        let mut sent = Vec::new();
        let result = admit_by_name_with(&file, &temp.0.join("home"), &mut named, |_, body, _| {
            sent.push(body.clone());
            Err("response lost".into())
        });
        assert_eq!(result.unwrap_err(), "response lost");
        assert_eq!(sent.len(), 1);
        assert!(sent[0]["bytes_base64"].is_string());
        assert!(named.is_empty());
    }

    #[test]
    fn a_link_kept_for_the_assistant_explicitly_opts_out_of_capture() {
        let url = "https://example.com/draft";
        assert_eq!(
            super::text_body(url, false),
            serde_json::json!({ "text": url, "capture": false })
        );
        assert_eq!(
            super::text_body(url, true),
            serde_json::json!({ "text": url })
        );
    }

    #[test]
    fn original_path_header_survives_spaces_and_non_ascii_names() {
        assert_eq!(
            percent_encode_path("/Users/me/中文 资料/a&b.pdf"),
            "/Users/me/%E4%B8%AD%E6%96%87%20%E8%B5%84%E6%96%99/a%26b.pdf"
        );
    }

    #[test]
    fn base64_encodes_padding() {
        assert_eq!(encode_base64(b"Man"), "TWFu");
        assert_eq!(encode_base64(b"Ma"), "TWE=");
        assert_eq!(encode_base64(b"M"), "TQ==");
    }

    #[test]
    fn a_shelf_answer_reads_the_same_chunked_or_whole() {
        let json = r#"{"item":{"item_id":"one"}}"#;
        let chunk = format!("{:x}\r\n{}\r\n0\r\n\r\n", json.len(), json);
        for raw in [
            format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n{chunk}"),
            format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n{json}",
                json.len()
            ),
        ] {
            let body = http_payload(crate::loopback_http::parse(raw.as_bytes(), None).unwrap())
                .expect("a shelf body");
            assert_eq!(parse_admit_receipt(body).unwrap().item_id, "one");
        }
        assert!(parse_admit_receipt(chunk).is_err());
    }

    #[test]
    fn notice_code_for_error_maps_all_builtin_shelf_errors() {
        for &(code, word) in super::SHELF_ERROR_CODES {
            let expected = Some(crate::native_language::ShelfNoticeCode::key(code));
            for message in crate::native_language::texts(word) {
                assert_eq!(super::notice_code_for_error(message), expected);
            }
        }
        assert_eq!(super::notice_code_for_error("custom error"), None);
    }

    #[test]
    fn d12_admit_file_stores_large_sparse_file_as_reference_without_reading_bytes() {
        let root = std::env::temp_dir().join(format!("molis-shelf-large-{}", std::process::id()));
        let molis_home = root.join("molis-home");
        std::fs::create_dir_all(&molis_home).unwrap();
        let big = root.join("huge-video.bin");
        let huge_size = 64 * 1024 * 1024u64;
        std::fs::File::create(&big)
            .unwrap()
            .set_len(huge_size)
            .unwrap();

        let mut sent: Option<(String, serde_json::Value, Option<String>)> = None;
        let receipt = super::admit_file_with(&big, &molis_home, |target, body, original| {
            sent = Some((
                target.to_string(),
                body.clone(),
                original.map(str::to_owned),
            ));
            Ok(super::AdmitReceipt {
                item_id: "item_ref_1".into(),
                original_registered: Some(true),
            })
        })
        .expect("large file should be admitted as reference");

        assert_eq!(receipt.item_id, "item_ref_1");
        let (target, body, original) = sent.expect("send must be called");
        assert_eq!(target, "/api/platform/shelf/items");
        assert_eq!(body["filename"], "huge-video.bin");
        assert_eq!(body["reference_only"], true);
        assert_eq!(body["size_bytes"], huge_size);
        assert_eq!(body["original"], true);
        assert!(
            body.get("bytes_base64").is_none(),
            "large file must never be read into bytes_base64"
        );
        assert!(body.get("sensitive").is_none());
        assert_eq!(
            original.as_deref(),
            Some(big.canonicalize().unwrap().to_str().unwrap())
        );

        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn d12_c03_admit_file_marks_credentials_sensitive_allows_templates_and_blocks_molis_home() {
        let root =
            std::env::temp_dir().join(format!("molis-shelf-sensitive-{}", std::process::id()));
        let molis_home = root.join("molis-home");
        let ssh_dir = root.join(".ssh");
        let project_dir = root.join("project");
        std::fs::create_dir_all(molis_home.join("config")).unwrap();
        std::fs::create_dir_all(&ssh_dir).unwrap();
        std::fs::create_dir_all(&project_dir).unwrap();

        // Molis Work Home is always refused before sending.
        let token = molis_home.join("config").join("web-control-token");
        std::fs::write(&token, b"top-secret-control-token").unwrap();
        let mut called = false;
        assert!(super::admit_file_with(&token, &molis_home, |_, _, _| {
            called = true;
            unreachable!();
        })
        .is_err());
        assert!(!called, "Molis Home file must never be sent");

        // Credential files are admitted with `sensitive: true` (D12).
        for path in [
            ssh_dir.join("id_rsa"),
            ssh_dir.join("config"),
            project_dir.join(".env"),
            project_dir.join(".env.local"),
        ] {
            std::fs::write(&path, b"SECRET=1").unwrap();
            let mut captured = None;
            super::admit_file_with(&path, &molis_home, |_, body, _| {
                captured = Some(body.clone());
                Ok(super::AdmitReceipt {
                    item_id: "item_sens".into(),
                    original_registered: Some(true),
                })
            })
            .expect("credential file should be admitted with sensitive flag");
            let body = captured.unwrap();
            assert_eq!(
                body["sensitive"],
                true,
                "expected sensitive=true for {}",
                path.display()
            );
        }

        // Huge sensitive file gets BOTH `reference_only: true` and `sensitive: true`.
        let huge_env = project_dir.join(".env.dump");
        std::fs::File::create(&huge_env)
            .unwrap()
            .set_len(40 * 1024 * 1024)
            .unwrap();
        let mut captured_huge = None;
        super::admit_file_with(&huge_env, &molis_home, |_, body, _| {
            captured_huge = Some(body.clone());
            Ok(super::AdmitReceipt {
                item_id: "item_huge_sens".into(),
                original_registered: Some(true),
            })
        })
        .expect("huge sensitive file should be admitted as sensitive reference");
        let huge_body = captured_huge.unwrap();
        assert_eq!(huge_body["reference_only"], true);
        assert_eq!(huge_body["sensitive"], true);
        assert!(huge_body.get("bytes_base64").is_none());

        // Non-sensitive template and ordinary files are not marked sensitive.
        for path in [
            project_dir.join(".env.example"),
            project_dir.join("readme.md"),
        ] {
            std::fs::write(&path, b"EXAMPLE=1").unwrap();
            let mut captured = None;
            super::admit_file_with(&path, &molis_home, |_, body, _| {
                captured = Some(body.clone());
                Ok(super::AdmitReceipt {
                    item_id: "item_plain".into(),
                    original_registered: Some(true),
                })
            })
            .expect("plain file should be admitted");
            let body = captured.unwrap();
            assert!(
                body.get("sensitive").is_none(),
                "plain file should not be marked sensitive: {}",
                path.display()
            );
        }

        // Folder containing `.env` is admitted with `sensitive: true`.
        let mut folder_body = None;
        assert!(
            super::admit_file_with(&project_dir, &molis_home, |target, body, _| {
                assert_eq!(target, "/api/platform/shelf/folders");
                folder_body = Some(body.clone());
                Ok(super::AdmitReceipt {
                    item_id: "item_folder".into(),
                    original_registered: None,
                })
            })
            .is_err(),
            "folder exceeding 32 MiB must be refused"
        );
        std::fs::remove_file(&huge_env).unwrap();
        super::admit_file_with(&project_dir, &molis_home, |target, body, _| {
            assert_eq!(target, "/api/platform/shelf/folders");
            folder_body = Some(body.clone());
            Ok(super::AdmitReceipt {
                item_id: "item_folder".into(),
                original_registered: None,
            })
        })
        .expect("folder under 32 MiB should be admitted");
        assert_eq!(folder_body.unwrap()["sensitive"], true);

        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn d12_c03_admit_bytes_checks_dangling_origin_for_molis_home_and_credentials() {
        let molis_home = std::path::Path::new("/tmp/molis-nonexistent-home-1c");

        // Non-existent path inside Molis Home must still be refused before sending.
        let dangling_home = molis_home.join("config").join("missing-token");
        let mut called = false;
        assert!(super::admit_bytes_with(
            "missing-token",
            b"secret",
            Some(&dangling_home),
            molis_home,
            |_, _, _| {
                called = true;
                unreachable!();
            },
        )
        .is_err());
        assert!(!called);

        // Non-existent path inside `.ssh` must still be marked sensitive, with no original header.
        let dangling_ssh = std::path::Path::new("/tmp/molis-nonexistent-user-1c/.ssh/config");
        let mut captured: Option<(serde_json::Value, Option<String>)> = None;
        super::admit_bytes_with(
            "config",
            b"Host prod",
            Some(dangling_ssh),
            molis_home,
            |_, body, original| {
                captured = Some((body.clone(), original.map(str::to_owned)));
                Ok(super::AdmitReceipt {
                    item_id: "item_dangling_ssh".into(),
                    original_registered: None,
                })
            },
        )
        .expect("dangling .ssh origin should still be admitted as sensitive");
        let (body, original) = captured.unwrap();
        assert_eq!(body["sensitive"], true);
        assert!(
            body.get("original").is_none(),
            "non-existent origin must not set original=true"
        );
        assert!(
            original.is_none(),
            "non-existent origin must not send Sec-Molis-Work-Original-Path"
        );
    }

    #[test]
    fn p1_27_c04_admit_url_routes_to_shelf_items_capture_and_rejects_non_http_schemes() {
        let mut captured: Option<(String, serde_json::Value)> = None;
        let id = super::admit_url_with(" https://example.com/guide ", |target, body| {
            captured = Some((target.to_string(), body.clone()));
            Ok("item_web_1".to_string())
        })
        .expect("https url routes to /api/platform/shelf/items");
        assert_eq!(id, "item_web_1");
        let (target, body) = captured.unwrap();
        assert_eq!(target, "/api/platform/shelf/items");
        assert_eq!(
            body,
            serde_json::json!({ "text": "https://example.com/guide" })
        );

        for bad in ["file:///etc/passwd", "javascript:alert(1)", "ftp://a/b", ""] {
            let mut called = false;
            assert!(super::admit_url_with(bad, |_, _| {
                called = true;
                unreachable!();
            })
            .is_err());
            assert!(!called);
        }
    }

    #[test]
    fn pr26_c03_folder_entries_flags_nested_gnupg_as_sensitive() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .expect("clock")
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("molis-pr26-gnupg-{}-{nanos}", std::process::id()));
        let gnupg = dir.join("backup").join(".gnupg");
        std::fs::create_dir_all(&gnupg).expect("create .gnupg");
        std::fs::write(gnupg.join("secring.gpg"), b"secret-ring").expect("write secring.gpg");
        std::fs::write(gnupg.join("trustdb.gpg"), b"trust-db").expect("write trustdb.gpg");
        let molis_home = std::path::Path::new("/tmp/molis-nonexistent-home-pr26");
        let result = super::folder_entries(&dir, molis_home);
        let _ = std::fs::remove_dir_all(&dir);
        let (entries, has_sensitive) = result.expect("folder_entries succeeds");
        assert_eq!(entries.len(), 2);
        assert!(
            has_sensitive,
            "nested .gnupg folder must flag has_sensitive"
        );
    }

    #[test]
    fn holds_credential_fails_closed_when_entry_or_depth_cap_is_exceeded() {
        let temp = TestDirectory::new();
        let molis_home = temp.0.join("molis-home");
        fs::create_dir(&molis_home).unwrap();

        let many = temp.0.join("many");
        fs::create_dir(&many).unwrap();
        for index in 0..4 {
            fs::write(many.join(format!("note-{index}.txt")), b"ok").unwrap();
        }
        assert_eq!(
            super::holds_credential_bounded(&many, &molis_home, 4, 8),
            Ok(false),
            "at the exact entry cap, every entry was checked"
        );
        assert_eq!(
            super::holds_credential_bounded(&many, &molis_home, 3, 8),
            Ok(true),
            "exceeding the entry cap fails closed as sensitive"
        );

        let deep = temp.0.join("deep");
        fs::create_dir_all(deep.join("a/b/c")).unwrap();
        fs::write(deep.join("a/b/clean.txt"), b"ok").unwrap();
        assert_eq!(
            super::holds_credential_bounded(&deep, &molis_home, 100, 3),
            Ok(false),
            "within the depth cap, clean folders are not sensitive"
        );
        assert_eq!(
            super::holds_credential_bounded(&deep, &molis_home, 100, 2),
            Ok(true),
            "exceeding the depth cap fails closed as sensitive"
        );
    }

    #[cfg(unix)]
    #[test]
    fn holds_credential_checks_symlink_name_without_following_the_link() {
        use std::os::unix::fs::symlink;
        let temp = TestDirectory::new();
        let molis_home = temp.0.join("molis-home");
        fs::create_dir(&molis_home).unwrap();
        let outside = temp.0.join("outside");
        fs::create_dir(&outside).unwrap();
        let harmless = outside.join("harmless.txt");
        fs::write(&harmless, b"ok").unwrap();
        fs::write(outside.join(".env"), b"SECRET=1").unwrap();

        let named_secret = temp.0.join("named-secret");
        fs::create_dir(&named_secret).unwrap();
        symlink(&harmless, named_secret.join(".env")).unwrap();
        assert_eq!(
            super::holds_credential(&named_secret, &molis_home),
            Ok(true),
            "a symlink named .env must flag sensitive by its own name"
        );

        let named_key = temp.0.join("named-key");
        fs::create_dir(&named_key).unwrap();
        symlink(temp.0.join("missing-target"), named_key.join("id_rsa")).unwrap();
        assert_eq!(
            super::holds_credential(&named_key, &molis_home),
            Ok(true),
            "a dangling symlink named id_rsa must still flag sensitive by its own name"
        );

        let safe_links = temp.0.join("safe-links");
        fs::create_dir(&safe_links).unwrap();
        symlink(&outside, safe_links.join("linked-dir")).unwrap();
        symlink(&safe_links, safe_links.join("cycle")).unwrap();
        assert_eq!(
            super::holds_credential(&safe_links, &molis_home),
            Ok(false),
            "harmlessly named symlinks are never followed into outside trees or cycles"
        );
    }
}
