//! Metadata and bytes stay beneath an open authorized directory descriptor.
//! openat/O_NOFOLLOW prevents a changed directory or symlink from redirecting access.
use crate::context_directories::{DirectoryPreview, FilePreview, SkippedReasons};
use crate::native_language::{text, words};
use serde::Deserialize;
use std::collections::HashSet;
use std::ffi::{CStr, CString, OsStr};
use std::fs::{File, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::os::fd::{AsRawFd, FromRawFd};
use std::os::macos::fs::MetadataExt as _;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use std::time::{SystemTime, UNIX_EPOCH};

// Onboarding reads any number of files of any size (user 2026-10-22); the page asks for them one at a time. The walk emits live
// progress and checks `cancel_scan` so the person can stop a huge tree at any time and keep what was scanned; a high safety ceiling
// bounds runaway volumes (ONB-36, C4).
const MAX_ENTRIES: usize = 500_000;
const MAX_DEPTH: usize = 16;
const PROGRESS_STRIDE: usize = 250;
const MAX_IGNORED_RULES: usize = 24;

// R8 catalog data: the native walk and the Host read the same directory and file-format declarations.
#[derive(Deserialize)]
struct Catalog {
    directories: Vec<DirectoryGroup>,
    formats: Vec<FileFormat>,
    hidden_files_kept: Vec<String>,
}
#[derive(Deserialize)]
struct DirectoryGroup {
    walks: Vec<String>,
    names: Vec<String>,
}
#[derive(Deserialize)]
struct FileFormat {
    extensions: Vec<String>,
    #[serde(default)]
    skip_onboarding: bool,
}
struct FileRules {
    directories: HashSet<String>,
    unreadable: HashSet<String>,
    hidden_kept: Vec<String>,
}
static FILE_RULES: LazyLock<FileRules> = LazyLock::new(|| {
    let catalog: Catalog = serde_json::from_str(include_str!(
        "../../../../../packages/contracts/src/services/material-catalog.json"
    ))
    .expect("invalid material catalog");
    FileRules {
        directories: catalog
            .directories
            .into_iter()
            .filter(|group| group.walks.iter().any(|walk| walk == "material"))
            .flat_map(|group| group.names)
            .collect(),
        unreadable: catalog
            .formats
            .into_iter()
            .filter(|format| format.skip_onboarding)
            .flat_map(|format| format.extensions)
            .map(|ext| ext.trim_start_matches('.').to_owned())
            .collect(),
        hidden_kept: catalog.hidden_files_kept,
    }
});

fn ignored_folder(name: &str) -> bool {
    name.starts_with('.') || FILE_RULES.directories.contains(&name.to_ascii_lowercase())
}
/// Why a file is not taken in by its name alone (`secret`, `ignored`, or `unreadable`).
fn file_skip_reason(name: &str) -> Option<&'static str> {
    let lower = name.to_ascii_lowercase();
    let extension = Path::new(&lower)
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or("");
    let env_template = matches!(
        lower.as_str(),
        ".env.example" | ".env.sample" | ".env.template"
    );
    let secret = crate::sensitive_path::is_credential_path(name)
        || matches!(extension, "pem" | "key" | "keystore" | "jks")
        || (lower.starts_with("credentials") && lower.ends_with(".json"))
        || ((lower.starts_with("service-account") || lower.starts_with("service_account"))
            && lower.ends_with(".json"))
        || (lower.starts_with("client_secret") && lower.ends_with(".json"))
        || lower == "auth.json"
        || lower.starts_with("secrets.")
        || lower.starts_with("secret.")
        || extension == "tfstate"
        || extension == "tfvars"
        || lower.contains(".tfstate.");
    if secret {
        return Some("secret");
    }
    let hidden = !env_template
        && lower.starts_with('.')
        && !FILE_RULES
            .hidden_kept
            .iter()
            .any(|kept| lower == *kept || lower.starts_with(&format!("{kept}.")));
    if hidden {
        return Some("ignored");
    }
    if FILE_RULES.unreadable.contains(extension) {
        return Some("unreadable");
    }
    None
}

/// A file onboarding does not take in by its name alone.
fn skipped_file(name: &str) -> bool {
    file_skip_reason(name).is_some()
}
/// Whether an open folder or file lies at a C-03 credential path. Fails closed when the canonical parent path cannot be resolved.
/// A name alone cannot tell for an entry of several segments, such as `credentials` in a granted `~/.config/git`.
fn at_credential_path(folder: Option<&Path>, name: &str) -> bool {
    folder.is_none_or(|folder| {
        crate::sensitive_path::is_credential_path(&folder.join(name).to_string_lossy())
    })
}
fn modified_ms(seconds: i64, nanos: i64) -> u64 {
    (i128::from(seconds) * 1000 + i128::from(nanos) / 1_000_000).max(0) as u64
}

fn is_blocked_root_with_home(canonical: &Path, molis_home: &Path) -> bool {
    crate::sensitive_path::is_sensitive_path(canonical, molis_home)
}

/// Resolves the canonical kernel path of an open file/directory descriptor via macOS `F_GETPATH`
/// without re-traversing symlinks (zero TOCTOU, C-03).
fn fd_canonical_path(file: &File) -> Option<PathBuf> {
    let mut buf = [0u8; libc::PATH_MAX as usize];
    // SAFETY: `F_GETPATH` writes a NUL-terminated path of at most `PATH_MAX` bytes into `buf`.
    if unsafe { libc::fcntl(file.as_raw_fd(), libc::F_GETPATH, buf.as_mut_ptr()) } == -1 {
        return None;
    }
    let cstr = CStr::from_bytes_until_nul(&buf).ok()?;
    let path = PathBuf::from(OsStr::from_bytes(cstr.to_bytes()));
    Some(path.canonicalize().unwrap_or(path))
}

/// Resolves the deepest existing ancestor of `path` via `canonicalize` so non-existent targets
/// (such as an uninitialized `MOLIS_WORK_HOME` under `/var` -> `/private/var`) still match real paths.
fn canonicalize_existing_ancestor(path: &Path) -> PathBuf {
    if let Ok(real) = path.canonicalize() {
        return real;
    }
    let mut tail = Vec::new();
    let mut cursor = path;
    while let Some(parent) = cursor.parent() {
        if let Some(name) = cursor.file_name() {
            tail.push(name.to_os_string());
        }
        if let Ok(real_parent) = parent.canonicalize() {
            let mut joined = real_parent;
            for part in tail.into_iter().rev() {
                joined.push(part);
            }
            return joined;
        }
        cursor = parent;
    }
    path.to_path_buf()
}

fn path_starts_with_home(canonical: &Path, home: &Path) -> bool {
    if crate::sensitive_path::is_blocked_home_path(canonical, home) {
        return true;
    }
    // macOS APFS/HFS+ is case-insensitive by default: a case-variant path segment still hits the same directory.
    #[cfg(target_os = "macos")]
    {
        let mut canon_iter = canonical.components();
        for home_part in home.components() {
            let Some(canon_part) = canon_iter.next() else {
                return false;
            };
            let matches = match (
                canon_part.as_os_str().to_str(),
                home_part.as_os_str().to_str(),
            ) {
                (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
                _ => canon_part == home_part,
            };
            if !matches {
                return false;
            }
        }
        true
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Active `MOLIS_WORK_HOME` and default `~/.molis-work` canonical roots + `(st_dev, st_ino)`
/// identities so subdirectory scans and reads exclude Molis Work Home even when non-hidden (C-03).
struct BlockedHomes {
    roots: Vec<PathBuf>,
    identities: Vec<(u64, u64)>,
}

impl BlockedHomes {
    fn current() -> Self {
        let molis_home = crate::web_service::molis_work_home();
        let default_home = std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".molis-work"));
        Self::from_paths(&molis_home, default_home.as_deref())
    }

    fn from_paths(molis_home: &Path, default_home: Option<&Path>) -> Self {
        let mut roots = Vec::new();
        let mut identities = Vec::new();
        let resolved_active = canonicalize_existing_ancestor(molis_home);
        if let Ok(meta) = std::fs::metadata(&resolved_active) {
            identities.push((meta.dev(), meta.ino()));
        }
        roots.push(resolved_active);
        if let Some(default) = default_home {
            // Canonicalize only the parent directory (`$HOME`), never statting `~/.molis-work`.
            let resolved_default = match (default.parent(), default.file_name()) {
                (Some(parent), Some(name)) => canonicalize_existing_ancestor(parent).join(name),
                _ => default.to_path_buf(),
            };
            if !roots.iter().any(|existing| existing == &resolved_default) {
                roots.push(resolved_default);
            }
        }
        Self { roots, identities }
    }

    fn matches_stat(&self, dev: u64, ino: u64) -> bool {
        self.identities.contains(&(dev, ino))
    }

    fn matches_path(&self, canonical: &Path) -> bool {
        self.roots
            .iter()
            .any(|home| path_starts_with_home(canonical, home))
    }

    fn matches_file(&self, file: &File) -> bool {
        if file
            .metadata()
            .ok()
            .is_some_and(|meta| self.matches_stat(meta.dev(), meta.ino()))
        {
            return true;
        }
        fd_canonical_path(file).is_some_and(|canonical| self.matches_path(&canonical))
    }
}

pub(crate) fn open_root(path: &Path) -> Result<File, String> {
    if path
        .file_name()
        .and_then(|name| name.to_str())
        .is_some_and(ignored_folder)
    {
        return Err(text(words::FOLDER_FILES_CHOOSE_REGULAR_FOLDER_HIDDEN_DEPENDENCY).into());
    }
    let molis_home = crate::web_service::molis_work_home();
    let blocked_homes = BlockedHomes::current();
    if let Ok(canonical) = path.canonicalize() {
        if is_blocked_root_with_home(&canonical, &molis_home)
            || blocked_homes.matches_path(&canonical)
        {
            return Err(text(words::FOLDER_FILES_SAFETY_APP_DATA_SENSITIVE_KEY).into());
        }
    }
    let directory = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .map_err(|_| text(words::FOLDER_FILES_FOLDER_MOVED_CANT_READ_OR))?;
    if blocked_homes.matches_file(&directory) {
        return Err(text(words::FOLDER_FILES_SAFETY_APP_DATA_SENSITIVE_KEY).into());
    }
    if directory
        .metadata()
        .map_err(|_| text(words::FOLDER_FILES_COULDNT_CHECK_FOLDER_STATUS))?
        .st_flags()
        & libc::UF_HIDDEN
        != 0
    {
        return Err(text(words::FOLDER_FILES_HIDDEN_FOLDERS_ARENT_INCLUDED).into());
    }
    Ok(directory)
}

fn open_child(directory: &File, name: &str, is_directory: bool) -> Result<File, String> {
    let name = CString::new(name).map_err(|_| text(words::FOLDER_FILES_FILE_PATH_ISNT_VALID))?;
    let flags = libc::O_RDONLY
        | libc::O_NOFOLLOW
        | libc::O_CLOEXEC
        | libc::O_NONBLOCK
        | if is_directory { libc::O_DIRECTORY } else { 0 };
    // name is one validated component and the descriptor remains owned by directory.
    let fd = unsafe { libc::openat(directory.as_raw_fd(), name.as_ptr(), flags) };
    if fd < 0 {
        Err(text(words::FOLDER_FILES_FILE_MOVED_LINK_OR_CANT).into())
    } else {
        Ok(unsafe { File::from_raw_fd(fd) })
    }
}

struct DirectoryStream(*mut libc::DIR);
impl Drop for DirectoryStream {
    fn drop(&mut self) {
        unsafe {
            libc::closedir(self.0);
        }
    }
}

struct Scan<'a> {
    files: Vec<FilePreview>,
    bytes: u64,
    skipped: usize,
    visited: usize,
    resume_offset: usize,
    truncated: bool,
    cancelled: bool,
    since_ms: u64,
    reasons: SkippedReasons,
    ignored_rules: Vec<String>,
    blocked_homes: &'a BlockedHomes,
    cancel: &'a AtomicBool,
    on_progress: &'a mut dyn FnMut(usize, usize, u64, &str),
}

impl Scan<'_> {
    fn record_rule(&mut self, rule: &str) {
        if rule.is_empty() || self.ignored_rules.len() >= MAX_IGNORED_RULES {
            return;
        }
        if !self.ignored_rules.iter().any(|existing| existing == rule) {
            self.ignored_rules.push(rule.to_string());
        }
    }

    fn record_skipped_file(&mut self, name: &str, reason: &str) {
        self.skipped += 1;
        match reason {
            "secret" => self.reasons.secret += 1,
            "ignored" => {
                self.reasons.ignored += 1;
                self.record_rule(name);
            }
            _ => self.reasons.unreadable += 1,
        }
    }
}

fn scan(directory: &File, prefix: &str, depth: usize, output: &mut Scan<'_>) -> Result<(), String> {
    // A fresh descriptor gives readdir its own offset and leaves the caller's handle intact.
    let stream_fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            c".".as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
        )
    };
    if stream_fd < 0 {
        return Err(text(words::FOLDER_FILES_COULDNT_PREVIEW_FOLDER_PLEASE_SELECT).into());
    }
    let stream = unsafe { libc::fdopendir(stream_fd) };
    if stream.is_null() {
        unsafe {
            libc::close(stream_fd);
        }
        return Err(text(words::FOLDER_FILES_COULDNT_PREVIEW_FOLDER_PLEASE_SELECT).into());
    }
    // Collect and sort entries deterministically so a cancelled scan can resume from `resume_offset` without duplicating or dropping items.
    let mut raw_entries: Vec<(Vec<u8>, u8)> = Vec::new();
    {
        let stream = DirectoryStream(stream);
        loop {
            unsafe {
                *libc::__error() = 0;
            }
            let entry = unsafe { libc::readdir(stream.0) };
            if entry.is_null() {
                if unsafe { *libc::__error() } != 0 {
                    return Err(text(words::FOLDER_FILES_SOME_FOLDERS_COULDNT_READ_REFRESH).into());
                }
                break;
            }
            let name_bytes = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
            if name_bytes == b"." || name_bytes == b".." {
                continue;
            }
            raw_entries.push((name_bytes.to_vec(), unsafe { (*entry).d_type }));
        }
    }
    raw_entries.sort_unstable_by(|left, right| left.0.cmp(&right.0));
    let folder = fd_canonical_path(directory);
    for (raw_name, d_type) in raw_entries {
        if output.cancel.load(Ordering::Relaxed) {
            output.cancelled = true;
            output.truncated = true;
            break;
        }
        if output.visited.saturating_sub(output.resume_offset) >= MAX_ENTRIES {
            output.truncated = true;
            break;
        }
        output.visited += 1;
        let skipping_prior = output.visited <= output.resume_offset;
        let Ok(name) = std::str::from_utf8(&raw_name) else {
            if !skipping_prior {
                output.skipped += 1;
                output.reasons.unreadable += 1;
            }
            continue;
        };
        if skipping_prior
            && ((d_type != libc::DT_DIR && d_type != libc::DT_UNKNOWN)
                || ignored_folder(name)
                || depth >= MAX_DEPTH)
        {
            continue;
        }
        if let Some(reason) = (!skipping_prior && name.starts_with('.'))
            .then(|| file_skip_reason(name))
            .flatten()
        {
            output.record_skipped_file(name, reason);
            continue;
        }
        let component =
            CString::new(name).map_err(|_| text(words::FOLDER_FILES_FILE_NAME_ISNT_VALID))?;
        let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
        let result = unsafe {
            libc::fstatat(
                directory.as_raw_fd(),
                component.as_ptr(),
                info.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if result != 0 {
            if !skipping_prior {
                output.skipped += 1;
                output.reasons.unreadable += 1;
            }
            continue;
        }
        let info = unsafe { info.assume_init() };
        if info.st_flags & libc::UF_HIDDEN != 0 {
            if !skipping_prior {
                output.skipped += 1;
                output.reasons.ignored += 1;
            }
            continue;
        }
        let path = if prefix.is_empty() {
            name.to_string()
        } else {
            format!("{prefix}/{name}")
        };
        match info.st_mode & libc::S_IFMT {
            libc::S_IFDIR => {
                // A hidden folder and a folder by these names are left out, as the host's rule does; a file named `build` or `out` is read.
                let lower = name.to_ascii_lowercase();
                if ignored_folder(name) {
                    if !skipping_prior {
                        output.skipped += 1;
                        output.reasons.ignored += 1;
                        output.record_rule(if name.starts_with('.') { name } else { &lower });
                    }
                    continue;
                }
                // C-03: exclude active `MOLIS_WORK_HOME` and `~/.molis-work` even when non-hidden.
                if output
                    .blocked_homes
                    .matches_stat(info.st_dev as u64, info.st_ino)
                {
                    if !skipping_prior {
                        output.skipped += 1;
                        output.reasons.secret += 1;
                    }
                    continue;
                }
                // C-03: prune credential directories (e.g. `.config/gcloud`, `*.key`) before opening or recursing into them.
                if at_credential_path(folder.as_deref(), name) {
                    if !skipping_prior {
                        output.skipped += 1;
                        output.reasons.secret += 1;
                    }
                    continue;
                }
                if depth >= MAX_DEPTH {
                    if !skipping_prior {
                        output.skipped += 1;
                        output.reasons.ignored += 1;
                        output.truncated = true;
                    }
                    continue;
                }
                match open_child(directory, name, true) {
                    Ok(child) => {
                        if output.blocked_homes.matches_file(&child) {
                            if !skipping_prior {
                                output.skipped += 1;
                                output.reasons.secret += 1;
                            }
                            continue;
                        }
                        if scan(&child, &path, depth + 1, output).is_err() && !skipping_prior {
                            output.skipped += 1;
                            output.reasons.unreadable += 1;
                        }
                    }
                    Err(_) => {
                        if !skipping_prior {
                            output.skipped += 1;
                            output.reasons.unreadable += 1;
                        }
                    }
                }
                if output.cancelled
                    || (output.visited.saturating_sub(output.resume_offset) >= MAX_ENTRIES
                        && output.truncated)
                {
                    break;
                }
            }
            libc::S_IFREG => {
                if !skipping_prior {
                    match file_skip_reason(name)
                        .or_else(|| at_credential_path(folder.as_deref(), name).then_some("secret"))
                    {
                        Some(reason) => output.record_skipped_file(name, reason),
                        None => {
                            let modified_ms = modified_ms(info.st_mtime, info.st_mtime_nsec);
                            if modified_ms < output.since_ms {
                                output.skipped += 1;
                                output.reasons.time += 1;
                            } else {
                                let size = info.st_size.max(0) as u64;
                                output.bytes = output.bytes.saturating_add(size);
                                output.files.push(FilePreview {
                                    path: path.clone(),
                                    size,
                                    modified_ms,
                                    identity: format!(
                                        "{}:{}:{}:{}:{}:{}",
                                        info.st_dev,
                                        info.st_ino,
                                        info.st_mtime,
                                        info.st_mtime_nsec,
                                        info.st_ctime,
                                        info.st_ctime_nsec
                                    ),
                                });
                            }
                        }
                    }
                }
            }
            _ => {
                if !skipping_prior {
                    output.skipped += 1;
                    output.reasons.unreadable += 1;
                }
            }
        }
        if !skipping_prior && output.visited.is_multiple_of(PROGRESS_STRIDE) {
            (output.on_progress)(output.visited, output.files.len(), output.bytes, &path);
        }
    }
    Ok(())
}

pub(crate) fn preview_with_progress<F>(
    directory: &File,
    days: u16,
    resume_offset: usize,
    cancel: &AtomicBool,
    on_progress: F,
) -> Result<DirectoryPreview, String>
where
    F: FnMut(usize, usize, u64, &str),
{
    let blocked_homes = BlockedHomes::current();
    preview_with_progress_for_homes(
        directory,
        days,
        resume_offset,
        cancel,
        &blocked_homes,
        on_progress,
    )
}

fn preview_with_progress_for_homes<F>(
    directory: &File,
    days: u16,
    resume_offset: usize,
    cancel: &AtomicBool,
    blocked_homes: &BlockedHomes,
    mut on_progress: F,
) -> Result<DirectoryPreview, String>
where
    F: FnMut(usize, usize, u64, &str),
{
    if ![0, 7, 30, 90].contains(&days) {
        return Err(text(words::FOLDER_FILES_INVALID_TIME_RANGE).into());
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| text(words::FOLDER_FILES_SYSTEM_CLOCK_ISNT_VALID))?
        .as_millis() as u64;
    let since_ms = if days == 0 {
        0
    } else {
        now.saturating_sub(u64::from(days) * 86_400_000)
    };
    let mut output = Scan {
        files: Vec::new(),
        bytes: 0,
        skipped: 0,
        visited: 0,
        resume_offset,
        truncated: false,
        cancelled: false,
        since_ms,
        reasons: SkippedReasons::default(),
        ignored_rules: Vec::new(),
        blocked_homes,
        cancel,
        on_progress: &mut on_progress,
    };
    scan(directory, "", 0, &mut output)?;
    output.files.sort_by(|left, right| {
        right
            .modified_ms
            .cmp(&left.modified_ms)
            .then(left.path.cmp(&right.path))
    });
    let skipped_reasons = if output.skipped > 0 {
        Some(output.reasons)
    } else {
        None
    };
    Ok(DirectoryPreview {
        files: output.files,
        skipped: output.skipped,
        truncated: output.truncated,
        cancelled: output.cancelled,
        total_entries: output.visited,
        skipped_reasons,
        ignored_rules: output.ignored_rules,
    })
}

#[cfg(test)]
pub(crate) fn preview(directory: &File, days: u16) -> Result<DirectoryPreview, String> {
    preview_with_progress(directory, days, 0, &AtomicBool::new(false), |_, _, _, _| {})
}

fn relative_components(path: &str) -> Result<Vec<&str>, String> {
    if path.is_empty() || path.len() > 4096 || path.contains(['\\', '\0']) {
        return Err(text(words::FOLDER_FILES_FILE_PATH_ISNT_VALID).into());
    }
    let components = path.split('/').collect::<Vec<_>>();
    if components.len() > MAX_DEPTH + 1
        || components
            .iter()
            .any(|part| part.is_empty() || *part == "." || *part == "..")
        || components[..components.len() - 1]
            .iter()
            .any(|part| ignored_folder(part))
        || skipped_file(components[components.len() - 1])
    {
        return Err(text(words::FOLDER_FILES_FILE_ISNT_WITHIN_ALLOWED_PREVIEW).into());
    }
    Ok(components)
}

/// Why one chosen file did not go on: the file itself (a reason the page shows beside it), or the place it was being sent.
#[derive(Debug)]
pub(crate) enum StreamFailure {
    File(String),
    Sink,
}

fn open_checked_with_homes(
    directory: &File,
    expected: &FilePreview,
    blocked_homes: &BlockedHomes,
) -> Result<(File, Metadata), String> {
    if blocked_homes.matches_file(directory) {
        return Err(text(words::FOLDER_FILES_SAFETY_APP_DATA_SENSITIVE_KEY).into());
    }
    let components = relative_components(&expected.path)?;
    let mut parent = directory
        .try_clone()
        .map_err(|_| text(words::FOLDER_FILES_FOLDER_ACCESS_WAS_INTERRUPTED))?;
    for component in &components[..components.len() - 1] {
        if at_credential_path(fd_canonical_path(&parent).as_deref(), component) {
            return Err(text(words::FOLDER_FILES_SAFETY_APP_DATA_SENSITIVE_KEY).into());
        }
        parent = open_child(&parent, component, true)?;
        if blocked_homes.matches_file(&parent) {
            return Err(text(words::FOLDER_FILES_SAFETY_APP_DATA_SENSITIVE_KEY).into());
        }
        if parent
            .metadata()
            .map_err(|_| text(words::FOLDER_FILES_COULDNT_CHECK_SUBFOLDER_STATUS))?
            .st_flags()
            & libc::UF_HIDDEN
            != 0
        {
            return Err(text(words::FOLDER_FILES_HIDDEN_FOLDERS_ARENT_INCLUDED).into());
        }
    }
    let name = components[components.len() - 1];
    if at_credential_path(fd_canonical_path(&parent).as_deref(), name) {
        return Err(text(words::FOLDER_FILES_SAFETY_APP_DATA_SENSITIVE_KEY).into());
    }
    let file = open_child(&parent, name, false)?;
    let before = file
        .metadata()
        .map_err(|_| text(words::FOLDER_FILES_COULDNT_CHECK_FILE_STATUS))?;
    if !before.is_file() || before.st_flags() & libc::UF_HIDDEN != 0 {
        return Err(text(words::FOLDER_FILES_ONLY_REGULAR_NON_HIDDEN_FILES).into());
    }
    let identity = format!(
        "{}:{}:{}:{}:{}:{}",
        before.dev(),
        before.ino(),
        before.mtime(),
        before.mtime_nsec(),
        before.ctime(),
        before.ctime_nsec()
    );
    if identity != expected.identity
        || before.len() != expected.size
        || modified_ms(before.mtime(), before.mtime_nsec()) != expected.modified_ms
    {
        return Err(text(words::FOLDER_FILES_FILE_CHANGED_AFTER_PREVIEW_REFRESH).into());
    }
    Ok((file, before))
}

/// Encodes a streaming upload as HTTP/1.1 chunks so the terminal `0\r\n\r\n` chunk is emitted only
/// when `finish()` is called after post-read metadata verification succeeds.
pub(crate) struct ChunkedSink<'a, W: Write> {
    inner: &'a mut W,
}

impl<'a, W: Write> ChunkedSink<'a, W> {
    pub(crate) fn new(inner: &'a mut W) -> Self {
        Self { inner }
    }

    pub(crate) fn finish(self) -> std::io::Result<()> {
        self.inner.write_all(b"0\r\n\r\n")?;
        self.inner.flush()
    }
}

impl<W: Write> Write for ChunkedSink<'_, W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        let header = format!("{:x}\r\n", buf.len());
        self.inner.write_all(header.as_bytes())?;
        self.inner.write_all(buf)?;
        self.inner.write_all(b"\r\n")?;
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

/// One chosen file, checked against its preview, written to `sink` piece by piece as it is read (any size, never whole in memory;
/// user 2026-10-22), and checked again afterwards: a file that changed while it was read is refused, and what was sent is not named.
pub(crate) fn stream_one(
    directory: &File,
    expected: &FilePreview,
    sink: &mut dyn Write,
) -> Result<(), StreamFailure> {
    stream_one_with_homes(directory, expected, &BlockedHomes::current(), sink)
}

fn stream_one_with_homes(
    directory: &File,
    expected: &FilePreview,
    blocked_homes: &BlockedHomes,
    sink: &mut dyn Write,
) -> Result<(), StreamFailure> {
    let (file, before) =
        open_checked_with_homes(directory, expected, blocked_homes).map_err(StreamFailure::File)?;
    let mut reader = (&file).take(before.len());
    let mut buffer = vec![0_u8; 256 * 1024];
    let mut copied = 0_u64;
    loop {
        let read = reader.read(&mut buffer).map_err(|_| {
            StreamFailure::File(text(words::FOLDER_FILES_COULDNT_READ_FILE_CONTENT).into())
        })?;
        if read == 0 {
            break;
        }
        sink.write_all(&buffer[..read])
            .map_err(|_| StreamFailure::Sink)?;
        copied += read as u64;
    }
    let after = file.metadata().map_err(|_| {
        StreamFailure::File(text(words::FOLDER_FILES_COULDNT_VERIFY_FILE_AFTER_READING).into())
    })?;
    if copied != before.len()
        || before.len() != after.len()
        || before.mtime() != after.mtime()
        || before.mtime_nsec() != after.mtime_nsec()
        || before.ctime() != after.ctime()
        || before.ctime_nsec() != after.ctime_nsec()
    {
        return Err(StreamFailure::File(
            text(words::FOLDER_FILES_FILE_CHANGED_WHILE_BEING_READ).into(),
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Read {
        path: String,
        data: Option<Vec<u8>>,
        reason: Option<String>,
    }
    /// Each file streamed into memory, as the Host would receive it.
    fn read(directory: &File, files: Vec<FilePreview>) -> Vec<Read> {
        files
            .into_iter()
            .map(|expected| {
                let mut sink = Vec::new();
                match stream_one(directory, &expected, &mut sink) {
                    Ok(()) => Read {
                        path: expected.path,
                        data: Some(sink),
                        reason: None,
                    },
                    Err(StreamFailure::File(reason)) => Read {
                        path: expected.path,
                        data: None,
                        reason: Some(reason),
                    },
                    Err(StreamFailure::Sink) => unreachable!("a Vec takes every write"),
                }
            })
            .collect()
    }
    struct Fixture(std::path::PathBuf);
    impl Fixture {
        fn new() -> Self {
            // Parallel tests can observe the same clock tick; the sequence keeps their directories distinct.
            static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let path = std::env::temp_dir().join(format!(
                "molis-directory-fixture-{}-{}-{}",
                std::process::id(),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            ));
            std::fs::create_dir(&path).unwrap();
            Self(path)
        }
        fn root(&self) -> File {
            open_root(&self.0).unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn file_rule_matches_the_hosts() {
        // The same cases as `tests/context-onboarding.test.ts` (ONB-37): the shell walks with what the Host checks.
        for path in [
            "src/main.ts",
            "lib/util.js",
            "tool.py",
            "src/lib.rs",
            "cmd/main.go",
            "View.swift",
            "scripts/run.sh",
            "config.yaml",
            "Cargo.toml",
            "README",
            "LICENSE",
            "Makefile",
            ".gitignore",
            ".env.example",
            ".env.sample",
            ".env.template",
            "notes.weird-suffix",
            "paper.pdf",
            "brief.docx",
            "yarn.lock",
        ] {
            assert!(relative_components(path).is_ok(), "{path} is taken");
        }
        for path in [
            "node_modules/x/index.js",
            "dist/app.js",
            ".git/config",
            "src/.cache/a.txt",
            ".DS_Store",
            ".env",
            ".env.local",
            ".env.example.local",
            "certs/server.pem",
            "id_rsa",
            "logo.png",
            "demo.mp4",
            "bundle.zip",
            "app.wasm",
            "budget.numbers",
            "credentials.json",
            "service-account-prod.json",
            "service_account.json",
            "client_secret_app.json",
            "auth.json",
            ".npmrc",
            ".netrc",
            ".pypirc",
            ".pgpass",
            "secrets.yaml",
            "secrets.prod.yaml",
            "prod.tfstate",
            "prod.tfvars",
        ] {
            assert!(relative_components(path).is_err(), "{path} is left out");
        }
        for secret_name in [
            ".env",
            ".env.local",
            ".env.example.local",
            "credentials.json",
            "service-account-prod.json",
            "service_account.json",
            "client_secret_app.json",
            "auth.json",
            ".npmrc",
            ".netrc",
            ".pypirc",
            ".pgpass",
            "id_rsa",
            "id_ed25519",
            "id_ecdsa",
            "id_dsa",
            "secrets.prod.yaml",
        ] {
            assert_eq!(
                file_skip_reason(secret_name),
                Some("secret"),
                "{secret_name} is secret"
            );
        }
        for safe_public_or_template in [
            ".env.example",
            ".env.sample",
            ".env.template",
            "id_rsa.pub",
            "id_ed25519.pub",
            "id_ecdsa.pub",
            "id_dsa.pub",
        ] {
            assert_eq!(
                file_skip_reason(safe_public_or_template),
                None,
                "{safe_public_or_template} is allowed"
            );
        }
    }
    #[test]
    fn previews_supported_metadata_and_reads_only_selected_files() {
        let fixture = Fixture::new();
        std::fs::write(fixture.0.join("notes.txt"), "chosen content").unwrap();
        std::fs::write(fixture.0.join("report.pdf"), [0, 1, 2, 255]).unwrap();
        std::fs::write(fixture.0.join("ignored.png"), "not supported").unwrap();
        std::fs::create_dir(fixture.0.join("node_modules")).unwrap();
        std::fs::write(fixture.0.join("node_modules/secret.txt"), "excluded").unwrap();
        std::fs::write(fixture.0.join(".hidden.txt"), "excluded").unwrap();
        let preview = preview(&fixture.root(), 0).unwrap();
        assert_eq!(preview.files.len(), 2);
        assert_eq!(preview.skipped, 3);
        let report = preview
            .files
            .into_iter()
            .find(|file| file.path == "report.pdf")
            .unwrap();
        let result = read(&fixture.root(), vec![report]);
        assert_eq!(result[0].data.as_deref().unwrap(), [0, 1, 2, 255]);
    }
    #[test]
    fn walk_leaves_out_only_folders_by_the_ignored_names() {
        // The host's rule (`contextFileSkip`, ONB-37) leaves out folders called build/out/target, never a file of that name.
        let fixture = Fixture::new();
        std::fs::write(fixture.0.join("build"), "#!/bin/sh").unwrap();
        std::fs::write(fixture.0.join("out"), "notes").unwrap();
        std::fs::create_dir(fixture.0.join("target")).unwrap();
        std::fs::write(fixture.0.join("target/app.rs"), "excluded").unwrap();
        std::fs::create_dir(fixture.0.join(".gitignore")).unwrap();
        std::fs::write(fixture.0.join(".gitignore/note.txt"), "excluded").unwrap();
        let preview = preview(&fixture.root(), 0).unwrap();
        let mut paths: Vec<_> = preview
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        paths.sort();
        assert_eq!(paths, ["build", "out"]);
        assert_eq!(preview.skipped, 2);
    }
    #[test]
    fn previews_and_reads_any_number_of_files_of_any_size() {
        let fixture = Fixture::new();
        for index in 0..260 {
            std::fs::write(fixture.0.join(format!("note-{index}.txt")), "small").unwrap();
        }
        let large = vec![b'a'; 7_000_000];
        std::fs::write(fixture.0.join("large.txt"), &large).unwrap();
        let preview = preview(&fixture.root(), 0).unwrap();
        assert_eq!(preview.files.len(), 261);
        assert!(!preview.truncated);
        let result = read(&fixture.root(), preview.files);
        assert!(result.iter().all(|file| file.data.is_some()));
        let read_large = result.iter().find(|file| file.path == "large.txt").unwrap();
        assert_eq!(read_large.data.as_deref().unwrap(), large.as_slice());
    }
    #[test]
    fn rejects_links_traversal_hidden_paths_and_changed_files_with_partial_success() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let outside = Fixture::new();
        std::fs::write(outside.0.join("outside.txt"), "outside").unwrap();
        std::fs::write(fixture.0.join("keep.txt"), "keep").unwrap();
        std::fs::write(fixture.0.join("change.txt"), "before").unwrap();
        symlink(outside.0.join("outside.txt"), fixture.0.join("link.txt")).unwrap();
        symlink(&outside.0, fixture.0.join("linked-folder")).unwrap();
        let mut files = preview(&fixture.root(), 0).unwrap().files;
        assert_eq!(files.len(), 2);
        std::fs::write(fixture.0.join("change.txt"), "after the preview").unwrap();
        for path in [
            "../outside.txt",
            "/etc/passwd.txt",
            "link.txt",
            "linked-folder/outside.txt",
            ".hidden/a.txt",
            "node_modules/a.txt",
            "a//b.txt",
            "a/./b.txt",
        ] {
            files.push(FilePreview {
                path: path.into(),
                size: 7,
                modified_ms: 0,
                identity: String::new(),
            });
        }
        let result = read(&fixture.root(), files);
        assert_eq!(result.iter().filter(|file| file.data.is_some()).count(), 1);
        assert!(result
            .iter()
            .find(|file| file.path == "keep.txt")
            .unwrap()
            .data
            .is_some());
        assert!(result
            .iter()
            .find(|file| file.path == "change.txt")
            .unwrap()
            .reason
            .as_ref()
            .unwrap()
            .contains("变化"));
    }
    #[test]
    fn replacing_a_previewed_subdirectory_with_a_symlink_is_rejected() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let outside = Fixture::new();
        std::fs::create_dir(fixture.0.join("docs")).unwrap();
        std::fs::write(fixture.0.join("docs/a.txt"), "original").unwrap();
        std::fs::write(outside.0.join("a.txt"), "outside").unwrap();
        let files = preview(&fixture.root(), 0).unwrap().files;
        std::fs::rename(fixture.0.join("docs"), fixture.0.join("old-docs")).unwrap();
        symlink(&outside.0, fixture.0.join("docs")).unwrap();
        assert!(read(&fixture.root(), files)[0].reason.is_some());
    }
    #[test]
    fn replacement_with_same_size_and_mtime_is_rejected() {
        let fixture = Fixture::new();
        let path = fixture.0.join("notes.txt");
        std::fs::write(&path, "before").unwrap();
        let original = std::fs::metadata(&path).unwrap();
        let files = preview(&fixture.root(), 0).unwrap().files;
        let replacement = fixture.0.join("replacement.txt");
        std::fs::write(&replacement, "after!").unwrap();
        let name = CString::new(replacement.to_str().unwrap()).unwrap();
        let time = libc::timespec {
            tv_sec: original.mtime(),
            tv_nsec: original.mtime_nsec(),
        };
        assert_eq!(
            unsafe { libc::utimensat(libc::AT_FDCWD, name.as_ptr(), [time, time].as_ptr(), 0) },
            0
        );
        std::fs::rename(replacement, &path).unwrap();
        let result = read(&fixture.root(), files);
        assert!(result[0].data.is_none());
        assert!(result[0].reason.as_ref().unwrap().contains("变化"));
    }
    #[test]
    fn previews_by_date_range() {
        let fixture = Fixture::new();
        for number in 0..3 {
            std::fs::write(fixture.0.join(format!("{number}.txt")), "a").unwrap();
        }
        let result = preview(&fixture.root(), 7).unwrap();
        assert_eq!(result.files.len(), 3);
        let old_path = CString::new(fixture.0.join("0.txt").to_str().unwrap()).unwrap();
        let old = libc::timespec {
            tv_sec: 1,
            tv_nsec: 0,
        };
        assert_eq!(
            unsafe { libc::utimensat(libc::AT_FDCWD, old_path.as_ptr(), [old, old].as_ptr(), 0) },
            0
        );
        assert!(!preview(&fixture.root(), 7)
            .unwrap()
            .files
            .iter()
            .any(|file| file.path == "0.txt"));
        assert!(preview(&fixture.root(), 1).is_err());
    }
    #[test]
    fn reports_total_entries_skipped_reasons_and_ignored_rules() {
        let fixture = Fixture::new();
        std::fs::write(fixture.0.join("notes.md"), "hello").unwrap();
        std::fs::write(fixture.0.join(".env"), "API_KEY=secret").unwrap();
        std::fs::write(fixture.0.join("photo.png"), [1, 2, 3]).unwrap();
        std::fs::write(fixture.0.join(".DS_Store"), "meta").unwrap();
        std::fs::create_dir(fixture.0.join("node_modules")).unwrap();
        std::fs::write(fixture.0.join("node_modules/pkg.js"), "x").unwrap();
        std::fs::write(fixture.0.join("old.txt"), "old").unwrap();
        let old_path = CString::new(fixture.0.join("old.txt").to_str().unwrap()).unwrap();
        let old = libc::timespec {
            tv_sec: 1,
            tv_nsec: 0,
        };
        assert_eq!(
            unsafe { libc::utimensat(libc::AT_FDCWD, old_path.as_ptr(), [old, old].as_ptr(), 0) },
            0
        );
        let result = preview(&fixture.root(), 7).unwrap();
        assert_eq!(result.files.len(), 1);
        assert_eq!(result.total_entries, 6);
        assert_eq!(result.skipped, 5);
        assert!(!result.cancelled);
        assert_eq!(
            result.skipped_reasons,
            Some(SkippedReasons {
                ignored: 2,
                secret: 1,
                unreadable: 1,
                time: 1,
            })
        );
        assert!(result
            .ignored_rules
            .iter()
            .any(|rule| rule == "node_modules"));
        assert!(result.ignored_rules.iter().any(|rule| rule == ".DS_Store"));
    }
    #[test]
    fn scans_past_ten_thousand_entries_with_progress_and_supports_cancellation() {
        let fixture = Fixture::new();
        std::fs::create_dir(fixture.0.join("sub")).unwrap();
        for index in 0..10_500 {
            std::fs::write(fixture.0.join(format!("sub/f-{index}.txt")), "x").unwrap();
        }
        let mut ticks = 0_usize;
        let full = preview_with_progress(
            &fixture.root(),
            0,
            0,
            &AtomicBool::new(false),
            |visited, kept, _bytes, path| {
                ticks += 1;
                assert!(visited >= kept);
                assert!(!path.is_empty());
            },
        )
        .unwrap();
        assert_eq!(full.files.len(), 10_500);
        assert_eq!(full.total_entries, 10_501);
        assert!(!full.truncated);
        assert!(!full.cancelled);
        assert!(ticks >= 40);

        let cancel = AtomicBool::new(false);
        let partial = preview_with_progress(&fixture.root(), 0, 0, &cancel, |visited, _, _, _| {
            if visited >= 500 {
                cancel.store(true, Ordering::SeqCst);
            }
        })
        .unwrap();
        assert!(partial.cancelled);
        assert!(partial.truncated);
        assert!(!partial.files.is_empty());
        assert!(partial.files.len() < 10_500);
    }
    #[test]
    fn cancels_and_resumes_from_offset_without_duplicating_or_dropping_files() {
        let fixture = Fixture::new();
        std::fs::create_dir(fixture.0.join("alpha")).unwrap();
        std::fs::create_dir(fixture.0.join("beta")).unwrap();
        std::fs::create_dir(fixture.0.join("node_modules")).unwrap();
        std::fs::write(fixture.0.join("node_modules/pkg.js"), "ignored").unwrap();
        std::fs::write(fixture.0.join(".env"), "SECRET=1").unwrap();
        std::fs::write(fixture.0.join(".DS_Store"), "meta").unwrap();
        std::fs::write(fixture.0.join("beta/cover.png"), [1, 2, 3]).unwrap();
        for index in 0..400 {
            std::fs::write(fixture.0.join(format!("alpha/a-{index:03}.md")), "a").unwrap();
            std::fs::write(fixture.0.join(format!("beta/b-{index:03}.md")), "b").unwrap();
        }
        let full = preview(&fixture.root(), 0).unwrap();
        assert_eq!(full.files.len(), 800);
        assert_eq!(full.skipped, 4);

        let cancel_first = AtomicBool::new(false);
        let first =
            preview_with_progress(&fixture.root(), 0, 0, &cancel_first, |visited, _, _, _| {
                if visited >= 250 {
                    cancel_first.store(true, Ordering::SeqCst);
                }
            })
            .unwrap();
        assert!(first.cancelled);
        assert!(first.truncated);
        assert!(first.total_entries >= 250 && first.total_entries < full.total_entries);

        let cancel_second = AtomicBool::new(false);
        let second = preview_with_progress(
            &fixture.root(),
            0,
            first.total_entries,
            &cancel_second,
            |visited, _, _, _| {
                if visited >= first.total_entries + 250 {
                    cancel_second.store(true, Ordering::SeqCst);
                }
            },
        )
        .unwrap();
        assert!(second.cancelled);
        assert!(second.total_entries > first.total_entries);

        let third = preview_with_progress(
            &fixture.root(),
            0,
            second.total_entries,
            &AtomicBool::new(false),
            |_, _, _, _| {},
        )
        .unwrap();
        assert!(!third.cancelled);
        assert!(!third.truncated);
        assert_eq!(third.total_entries, full.total_entries);

        let mut combined_paths: Vec<String> = first
            .files
            .iter()
            .chain(second.files.iter())
            .chain(third.files.iter())
            .map(|file| file.path.clone())
            .collect();
        combined_paths.sort();
        let mut expected_paths: Vec<String> =
            full.files.iter().map(|file| file.path.clone()).collect();
        expected_paths.sort();
        assert_eq!(combined_paths, expected_paths);
        assert_eq!(first.skipped + second.skipped + third.skipped, full.skipped);
        let sum_reason = |pick: fn(&SkippedReasons) -> usize| {
            first.skipped_reasons.as_ref().map_or(0, pick)
                + second.skipped_reasons.as_ref().map_or(0, pick)
                + third.skipped_reasons.as_ref().map_or(0, pick)
        };
        let expected_reasons = full.skipped_reasons.unwrap();
        assert_eq!(sum_reason(|r| r.ignored), expected_reasons.ignored);
        assert_eq!(sum_reason(|r| r.secret), expected_reasons.secret);
        assert_eq!(sum_reason(|r| r.unreadable), expected_reasons.unreadable);
        assert_eq!(sum_reason(|r| r.time), expected_reasons.time);
    }
    #[test]
    fn blind07_c03_blocks_molis_home_and_sensitive_ancestors() {
        let fixture = Fixture::new();
        let home = fixture.0.join("molis-home");
        let home_sub = home.join("projects");
        let ssh_sub = fixture.0.join(".ssh").join("configs");
        let ok_dir = fixture.0.join("notes");
        std::fs::create_dir_all(&home_sub).unwrap();
        std::fs::create_dir_all(&ssh_sub).unwrap();
        std::fs::create_dir_all(&ok_dir).unwrap();
        let real_home = home.canonicalize().unwrap();
        assert!(is_blocked_root_with_home(&real_home, &home));
        assert!(is_blocked_root_with_home(
            &home_sub.canonicalize().unwrap(),
            &home
        ));
        assert!(is_blocked_root_with_home(
            &ssh_sub.canonicalize().unwrap(),
            &home
        ));
        assert!(!is_blocked_root_with_home(
            &ok_dir.canonicalize().unwrap(),
            &home
        ));
    }

    #[test]
    fn c03_granted_folder_leaves_out_credential_entries_of_several_segments() {
        let fixture = Fixture::new();
        // The grant is `.config/git` itself: not hidden by its own name, and the file inside is named only `credentials`.
        let git = fixture.0.join(".config").join("git");
        std::fs::create_dir_all(&git).unwrap();
        std::fs::write(git.join("credentials"), "https://me:password@host").unwrap();
        std::fs::write(git.join("attributes"), "*.md text").unwrap();
        let root = open_root(&git).unwrap();
        let listed = preview(&root, 0).unwrap();
        let paths: Vec<&str> = listed.files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(paths, ["attributes"]);
        assert_eq!(listed.skipped_reasons.unwrap().secret, 1);
        // A preview made up for the file is refused too.
        let info = std::fs::metadata(git.join("credentials")).unwrap();
        let crafted = FilePreview {
            path: "credentials".into(),
            size: info.len(),
            modified_ms: modified_ms(info.mtime(), info.mtime_nsec()),
            identity: format!(
                "{}:{}:{}:{}:{}:{}",
                info.dev(),
                info.ino(),
                info.mtime(),
                info.mtime_nsec(),
                info.ctime(),
                info.ctime_nsec()
            ),
        };
        let mut sent = Vec::new();
        assert!(matches!(
            stream_one(&root, &crafted, &mut sent),
            Err(StreamFailure::File(_))
        ));
        assert!(sent.is_empty());
    }

    #[test]
    fn c03_at_credential_path_fails_closed_when_parent_path_unavailable() {
        assert!(at_credential_path(None, "notes.txt"));
        assert!(at_credential_path(None, "attributes"));
        assert!(!at_credential_path(
            Some(Path::new("/tmp/workspace")),
            "notes.txt"
        ));
        assert!(at_credential_path(
            Some(Path::new("/tmp/.config")),
            "gcloud"
        ));
        assert!(at_credential_path(
            Some(Path::new("/tmp/.config/git")),
            "credentials"
        ));
        assert!(!at_credential_path(
            Some(Path::new("/tmp/.config/git")),
            "attributes"
        ));
    }

    #[test]
    fn c03_scan_prunes_credential_directories_before_recursing() {
        let fixture = Fixture::new();

        // 1. Multi-segment credential directory (`.config/gcloud`) is pruned as one directory without descending.
        let dot_config = fixture.0.join(".config");
        let gcloud = dot_config.join("gcloud");
        let gcloud_sub = gcloud.join("legacy");
        let safe_sub = dot_config.join("safe");
        std::fs::create_dir_all(&gcloud_sub).unwrap();
        std::fs::create_dir_all(&safe_sub).unwrap();
        for index in 0..5 {
            std::fs::write(gcloud.join(format!("item-{index}.txt")), "token").unwrap();
        }
        std::fs::write(gcloud_sub.join("nested.txt"), "nested-token").unwrap();
        std::fs::write(safe_sub.join("visible.md"), "safe content").unwrap();

        let dot_config_fd = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&dot_config)
            .unwrap();
        let config_preview = preview(&dot_config_fd, 0).unwrap();
        let config_paths: Vec<&str> = config_preview
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        assert_eq!(config_paths, ["safe/visible.md"]);
        assert_eq!(config_preview.skipped, 1);
        assert_eq!(config_preview.skipped_reasons.unwrap().secret, 1);
        // Only `gcloud` (pruned), `safe`, and `safe/visible.md` are visited — none of the 6 entries under `gcloud/`.
        assert_eq!(config_preview.total_entries, 3);

        let secret_meta = std::fs::metadata(gcloud.join("item-0.txt")).unwrap();
        let forged_gcloud = FilePreview {
            path: "gcloud/item-0.txt".into(),
            size: secret_meta.len(),
            modified_ms: modified_ms(secret_meta.mtime(), secret_meta.mtime_nsec()),
            identity: format!(
                "{}:{}:{}:{}:{}:{}",
                secret_meta.dev(),
                secret_meta.ino(),
                secret_meta.mtime(),
                secret_meta.mtime_nsec(),
                secret_meta.ctime(),
                secret_meta.ctime_nsec()
            ),
        };
        let mut sent = Vec::new();
        assert!(matches!(
            stream_one(&dot_config_fd, &forged_gcloud, &mut sent),
            Err(StreamFailure::File(_))
        ));
        assert!(sent.is_empty());

        // 2. Non-hidden credential-named directory (`tls.key/`) under an ordinary granted root is also pruned before open_child.
        let ordinary = fixture.0.join("project");
        let cred_dir = ordinary.join("tls.key");
        std::fs::create_dir_all(&cred_dir).unwrap();
        for index in 0..5 {
            std::fs::write(cred_dir.join(format!("secret-{index}.txt")), "private").unwrap();
        }
        std::fs::write(ordinary.join("notes.md"), "public notes").unwrap();

        let root = open_root(&ordinary).unwrap();
        let listed = preview(&root, 0).unwrap();
        let paths: Vec<&str> = listed.files.iter().map(|file| file.path.as_str()).collect();
        assert_eq!(paths, ["notes.md"]);
        assert_eq!(listed.skipped, 1);
        assert_eq!(listed.skipped_reasons.unwrap().secret, 1);
        assert_eq!(listed.total_entries, 2);

        // Resuming past the first entry still prunes `tls.key/` and emits nothing from inside it.
        let resumed =
            preview_with_progress(&root, 0, 1, &AtomicBool::new(false), |_, _, _, _| {}).unwrap();
        assert!(resumed
            .files
            .iter()
            .all(|file| !file.path.starts_with("tls.key/")));

        let key_meta = std::fs::metadata(cred_dir.join("secret-0.txt")).unwrap();
        let forged_key = FilePreview {
            path: "tls.key/secret-0.txt".into(),
            size: key_meta.len(),
            modified_ms: modified_ms(key_meta.mtime(), key_meta.mtime_nsec()),
            identity: format!(
                "{}:{}:{}:{}:{}:{}",
                key_meta.dev(),
                key_meta.ino(),
                key_meta.mtime(),
                key_meta.mtime_nsec(),
                key_meta.ctime(),
                key_meta.ctime_nsec()
            ),
        };
        let mut key_sent = Vec::new();
        assert!(matches!(
            stream_one(&root, &forged_key, &mut key_sent),
            Err(StreamFailure::File(_))
        ));
        assert!(key_sent.is_empty());
    }

    #[test]
    fn p1_27_subdirectory_scan_and_stream_exclude_non_hidden_molis_home_and_dot_molis_work() {
        let fixture = Fixture::new();
        // Non-hidden active MOLIS_WORK_HOME placed directly inside the scanned folder.
        let custom_home = fixture.0.join("molis-data-home");
        let nested_home = fixture.0.join("workspace").join("nested-home");
        let dot_molis = fixture.0.join("backup").join(".molis-work");
        let safe_dir = fixture.0.join("workspace").join("notes");
        for dir in [
            custom_home.join("config"),
            nested_home.join("config"),
            dot_molis.clone(),
            safe_dir.clone(),
        ] {
            std::fs::create_dir_all(&dir).unwrap();
        }
        std::fs::write(
            custom_home.join("config/web-control-token"),
            "secret-token-1",
        )
        .unwrap();
        std::fs::write(custom_home.join("notes.md"), "should-never-be-scanned").unwrap();
        std::fs::write(
            nested_home.join("config/web-control-token"),
            "secret-token-2",
        )
        .unwrap();
        std::fs::write(nested_home.join("readme.md"), "nested-secret").unwrap();
        std::fs::write(dot_molis.join("home.db"), "db-bytes").unwrap();
        std::fs::write(safe_dir.join("visible.md"), "safe content").unwrap();

        let root = fixture.root();
        // 1. Direct non-hidden MOLIS_WORK_HOME + `~/.molis-work` excluded from preview.
        let blocked = BlockedHomes::from_paths(&custom_home, Some(&dot_molis));
        let preview = preview_with_progress_for_homes(
            &root,
            0,
            0,
            &AtomicBool::new(false),
            &blocked,
            |_, _, _, _| {},
        )
        .unwrap();
        let paths: Vec<&str> = preview.files.iter().map(|f| f.path.as_str()).collect();
        assert!(paths.contains(&"workspace/notes/visible.md"));
        assert!(
            paths.iter().all(|p| !p.starts_with("molis-data-home/")),
            "non-hidden MOLIS_WORK_HOME must be excluded from scan: {paths:?}"
        );
        assert!(
            paths.iter().all(|p| !p.contains(".molis-work")),
            ".molis-work must be excluded from scan: {paths:?}"
        );
        assert!(preview.skipped_reasons.unwrap().secret >= 1);

        // 2. Deeply nested non-hidden MOLIS_WORK_HOME excluded even when resuming (`resume_offset > 0`).
        let blocked_nested = BlockedHomes::from_paths(&nested_home, Some(&dot_molis));
        for resume_offset in [0, 1, 2] {
            let resumed = preview_with_progress_for_homes(
                &root,
                0,
                resume_offset,
                &AtomicBool::new(false),
                &blocked_nested,
                |_, _, _, _| {},
            )
            .unwrap();
            assert!(
                resumed
                    .files
                    .iter()
                    .all(|f| !f.path.starts_with("workspace/nested-home/")),
                "nested non-hidden MOLIS_WORK_HOME must be excluded at resume_offset={resume_offset}"
            );
        }

        // 3. `stream_one_with_homes` refuses a crafted FilePreview pointing inside non-hidden MOLIS_WORK_HOME.
        let secret_file = custom_home.join("notes.md");
        let meta = std::fs::metadata(&secret_file).unwrap();
        let forged = FilePreview {
            path: "molis-data-home/notes.md".to_string(),
            size: meta.len(),
            modified_ms: modified_ms(meta.mtime(), meta.mtime_nsec()),
            identity: format!(
                "{}:{}:{}:{}:{}:{}",
                meta.dev(),
                meta.ino(),
                meta.mtime(),
                meta.mtime_nsec(),
                meta.ctime(),
                meta.ctime_nsec()
            ),
        };
        let mut sink = Vec::new();
        assert!(matches!(
            stream_one_with_homes(&root, &forged, &blocked, &mut sink),
            Err(StreamFailure::File(_))
        ));
        assert!(sink.is_empty());

        // 4. Case-variant non-hidden MOLIS_WORK_HOME on macOS APFS and uncreated symlinked paths still match.
        let upper_variant = fixture.0.join("MOLIS-DATA-HOME");
        let blocked_upper = BlockedHomes::from_paths(&upper_variant, Some(&dot_molis));
        let preview_upper = preview_with_progress_for_homes(
            &root,
            0,
            0,
            &AtomicBool::new(false),
            &blocked_upper,
            |_, _, _, _| {},
        )
        .unwrap();
        assert!(
            preview_upper
                .files
                .iter()
                .all(|f| !f.path.starts_with("molis-data-home/")),
            "case-variant MOLIS_WORK_HOME must also be excluded on macOS"
        );
    }

    #[test]
    fn p2_28_chunked_sink_omits_terminal_chunk_until_finish() {
        let mut wire = Vec::new();
        {
            let mut sink = ChunkedSink::new(&mut wire);
            sink.write_all(b"hello").unwrap();
            sink.write_all(b"").unwrap();
            sink.write_all(b"world!").unwrap();
        }
        assert_eq!(wire, b"5\r\nhello\r\n6\r\nworld!\r\n");
        assert!(!wire.ends_with(b"0\r\n\r\n"));

        let mut finished = Vec::new();
        let mut sink = ChunkedSink::new(&mut finished);
        sink.write_all(b"abc").unwrap();
        sink.finish().unwrap();
        assert_eq!(finished, b"3\r\nabc\r\n0\r\n\r\n");
    }
}
