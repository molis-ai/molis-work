//! Directory access is granted by AppKit, never by a path supplied by web content.
use crate::loopback_http;
use crate::native_language::tr;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, Url, WebviewWindow};

const DEFAULT_IDS: [&str; 4] = ["downloads", "documents", "desktop", "custom"];

#[derive(Default)]
pub(crate) struct ContextDirectoryState {
    // Serializes record changes and access, including forget versus an in-flight read.
    operation: Mutex<()>,
    // Lets the page cancel an in-flight directory preview without waiting for the operation lock.
    pub(crate) cancel_scan: std::sync::atomic::AtomicBool,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct DirectoryStatus {
    pub id: String,
    pub name: String,
    pub path: Option<String>,
    pub state: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct FilePreview {
    pub path: String,
    pub size: u64,
    pub modified_ms: u64,
    pub identity: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub(crate) struct SkippedReasons {
    pub ignored: usize,
    pub secret: usize,
    pub unreadable: usize,
    pub time: usize,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct DirectoryScanProgress {
    pub id: String,
    pub visited: usize,
    pub kept: usize,
    pub bytes: u64,
    pub current_path: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct DirectoryPreview {
    pub files: Vec<FilePreview>,
    pub skipped: usize,
    pub truncated: bool,
    pub cancelled: bool,
    pub total_entries: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped_reasons: Option<SkippedReasons>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub ignored_rules: Vec<String>,
}

/// One chosen file as the page gets it back: the digest the Host staged it under, or why the file itself was not sent.
#[derive(Debug, Serialize)]
pub(crate) struct StagedFile {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub staged: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Deserialize)]
struct HostStaged {
    staged: Option<String>,
    error: Option<String>,
}

#[derive(Clone, Deserialize, Serialize)]
pub(crate) struct DirectoryRecord {
    pub path: String,
    pub bookmark: String,
}

type Records = BTreeMap<String, DirectoryRecord>;

fn valid_id(id: &str) -> Result<(), String> {
    let bytes = id.as_bytes();
    if (1..=128).contains(&bytes.len())
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        Ok(())
    } else {
        Err(tr(
            "未知的文件夹来源。",
            "Unknown folder source.",
            "不明なフォルダー種別です。",
        )
        .into())
    }
}

pub(crate) fn directory_name(id: &str) -> String {
    crate::native_language::folder_name(id)
}

fn directory_name_for(id: &str, path: Option<&str>) -> String {
    if DEFAULT_IDS.contains(&id) {
        return directory_name(id);
    }
    path.and_then(|value| Path::new(value).file_name())
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| directory_name(id))
}

fn status_list(
    records: &Records,
    mut resolve: impl FnMut(&str, Option<&DirectoryRecord>) -> DirectoryStatus,
) -> Vec<DirectoryStatus> {
    let mut statuses: Vec<DirectoryStatus> = DEFAULT_IDS
        .iter()
        .map(|id| resolve(id, records.get(*id)))
        .collect();
    for (id, record) in records {
        if !DEFAULT_IDS.contains(&id.as_str()) {
            statuses.push(resolve(id, Some(record)));
        }
    }
    statuses
}

fn unconnected(id: &str) -> DirectoryStatus {
    DirectoryStatus {
        id: id.into(),
        name: directory_name(id),
        path: None,
        state: "unconnected".into(),
        message: None,
    }
}

fn trusted_location(label: &str, url: &Url) -> bool {
    label == "main"
        && url.scheme() == "http"
        && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))
        && url.port_or_known_default() == Some(crate::host_port::port())
        && url.username().is_empty()
        && url.password().is_none()
}

pub(crate) fn validate_caller(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| {
        tr(
            "无法确认当前页面来源。",
            "Couldn’t verify the folder access request.",
            "フォルダーアクセス元のページを確認できませんでした。",
        )
    })?;
    if trusted_location(window.label(), &url) {
        Ok(())
    } else {
        Err(tr(
            "只有在主窗口里才能授权文件夹。",
            "Folders can only be authorized from the main window.",
            "フォルダーの許可はメインウィンドウからのみ行えます。",
        )
        .into())
    }
}

fn store_path(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(home) = crate::web_service::packaged_test_home() {
        return Ok(home.join("directory-access").join("bookmarks.json"));
    }
    // Match the explicit Home override used by the desktop launcher and isolated QA.
    // Otherwise bookmarks belong to this installed app, independently of any project.
    let root = match std::env::var_os("MOLIS_WORK_HOME") {
        Some(value) if !value.is_empty() => {
            let path = PathBuf::from(value);
            if !path.is_absolute() {
                return Err(tr(
                    "数据目录配置无效，请使用完整路径。",
                    "The configured data folder path must be an absolute path.",
                    "データフォルダーのパスには絶対パスを指定してください。",
                )
                .into());
            }
            path
        }
        _ => app.path().app_data_dir().map_err(|_| {
            tr(
                "找不到应用数据目录。",
                "Couldn’t locate the app data folder.",
                "アプリのデータフォルダーが見つかりません。",
            )
        })?,
    };
    Ok(root.join("directory-access").join("bookmarks.json"))
}

fn load_records(path: &Path) -> Result<Records, String> {
    match std::fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| {
            tr(
                "已保存的文件夹授权记录损坏了，重新选择一次文件夹即可恢复。",
                "Saved folder permissions are damaged. Select the folder again to reconnect.",
                "保存されたフォルダー権限のデータが破損しています。フォルダーを選び直してください。",
            )
            .into()
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Records::new()),
        Err(_) => Err(tr(
            "暂时读不到已保存的文件夹授权。",
            "Couldn’t read saved folder permissions.",
            "保存されたフォルダー権限を読み込めませんでした。",
        )
        .into()),
    }
}

fn save_records(path: &Path, records: &Records) -> Result<(), String> {
    use std::io::Write;
    let save_err = || {
        tr(
            "没能保存文件夹授权，请稍后再试。",
            "Couldn’t save folder permissions. Please try again.",
            "フォルダー権限を保存できませんでした。もう一度お試しください。",
        )
        .to_string()
    };
    let directory = path.parent().ok_or_else(save_err)?;
    std::fs::create_dir_all(directory).map_err(|_| save_err())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(directory, std::fs::Permissions::from_mode(0o700))
            .map_err(|_| save_err())?;
    }
    let temporary = path.with_extension("json.tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = options.open(&temporary).map_err(|_| save_err())?;
    let bytes = serde_json::to_vec(records).map_err(|_| save_err())?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| save_err())?;
    std::fs::rename(&temporary, path).map_err(|_| save_err())
}

fn status_for_with_refresh(
    id: &str,
    record: Option<&DirectoryRecord>,
    on_refresh: &mut dyn FnMut(DirectoryRecord),
) -> DirectoryStatus {
    let Some(record) = record else {
        return unconnected(id);
    };
    #[cfg(target_os = "macos")]
    let access = crate::context_directories_macos::access(record).map(|scope| {
        if let Some(refreshed) = scope.refreshed.clone() {
            on_refresh(refreshed);
        }
        scope.path.clone()
    });
    #[cfg(not(target_os = "macos"))]
    let access: Result<String, String> = {
        let _ = on_refresh;
        Err(tr(
            "文件夹授权目前仅支持 macOS 桌面应用。",
            "Folder authorization is currently available only in the macOS desktop app.",
            "フォルダーの許可は現在 macOS デスクトップアプリでのみ利用できます。",
        )
        .into())
    };
    match access {
        Ok(path) => DirectoryStatus {
            id: id.into(),
            name: directory_name_for(id, Some(&path)),
            path: Some(path),
            state: "ready".into(),
            message: None,
        },
        Err(message) => DirectoryStatus {
            id: id.into(),
            name: directory_name_for(id, Some(&record.path)),
            path: Some(record.path.clone()),
            state: "unavailable".into(),
            message: Some(message),
        },
    }
}

fn status_for(id: &str, record: Option<&DirectoryRecord>) -> DirectoryStatus {
    status_for_with_refresh(id, record, &mut |_| {})
}

async fn operation<T: Send + 'static>(
    app: AppHandle,
    window: WebviewWindow,
    action: impl FnOnce(&AppHandle, &WebviewWindow, &Path) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    validate_caller(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ContextDirectoryState>();
        let _guard = state.operation.lock().map_err(|_| {
            tr(
                "文件夹访问暂时不可用，请重新打开应用后再试。",
                "Folder access is temporarily unavailable. Reopen the app and try again.",
                "フォルダーアクセスが一時的に利用できません。アプリを開き直してからお試しください。",
            )
        })?;
        validate_caller(&window)?;
        let path = store_path(&app)?;
        action(&app, &window, &path)
    })
    .await
    .map_err(|_| {
        tr(
            "文件夹读取中断了，请再试一次。",
            "Folder access was interrupted. Please try again.",
            "フォルダーの処理が中断されました。もう一度お試しください。",
        )
        .to_string()
    })?
}

#[tauri::command]
pub async fn context_directory_status(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<DirectoryStatus>, String> {
    operation(app, window, |_, _, path| {
        let mut records = load_records(path)?;
        let mut refreshed: Vec<(String, DirectoryRecord)> = Vec::new();
        let statuses = status_list(&records, |id, record| {
            status_for_with_refresh(id, record, &mut |updated| {
                refreshed.push((id.to_string(), updated));
            })
        });
        if !refreshed.is_empty() {
            for (id, updated) in refreshed {
                records.insert(id, updated);
            }
            let _ = save_records(path, &records);
        }
        Ok(statuses)
    })
    .await
}

#[tauri::command]
pub async fn context_directory_authorize(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<DirectoryStatus, String> {
    valid_id(&id)?;
    operation(app, window, move |app, window, path| {
        let mut records = load_records(path)?;
        #[cfg(target_os = "macos")]
        {
            if let Some(record) = crate::context_directories_macos::choose(app, window, &id)? {
                validate_caller(window)?;
                records.insert(id.clone(), record);
                save_records(path, &records)?;
            }
            Ok(status_for(&id, records.get(&id)))
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (app, window, records);
            Err(tr(
                "文件夹授权目前仅支持 macOS 桌面应用。",
                "Folder authorization is currently available only in the macOS desktop app.",
                "フォルダーの許可は現在 macOS デスクトップアプリでのみ利用できます。",
            )
            .into())
        }
    })
    .await
}

#[tauri::command]
pub async fn context_directory_forget(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<DirectoryStatus, String> {
    valid_id(&id)?;
    operation(app, window, move |_, _, path| {
        let mut records = load_records(path)?;
        if records.remove(&id).is_some() {
            save_records(path, &records)?;
        }
        Ok(unconnected(&id))
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn context_directory_preview(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    days: u16,
    cancel: Option<bool>,
    resume_offset: Option<usize>,
) -> Result<DirectoryPreview, String> {
    valid_id(&id)?;
    if cancel == Some(true) {
        validate_caller(&window)?;
        app.state::<ContextDirectoryState>()
            .cancel_scan
            .store(true, std::sync::atomic::Ordering::SeqCst);
        return Ok(DirectoryPreview {
            files: Vec::new(),
            skipped: 0,
            truncated: true,
            cancelled: true,
            total_entries: 0,
            skipped_reasons: None,
            ignored_rules: Vec::new(),
        });
    }
    if ![0, 7, 30, 90].contains(&days) {
        return Err(tr(
            "请选择最近 7 天、30 天、90 天或全部。",
            "Choose the last 7, 30, or 90 days, or all time.",
            "過去 7 日・30 日・90 日、または全期間から選んでください。",
        )
        .into());
    }
    let offset = resume_offset.unwrap_or(0);
    operation(app, window, move |app, window, path| {
        let state = app.state::<ContextDirectoryState>();
        state
            .cancel_scan
            .store(false, std::sync::atomic::Ordering::SeqCst);
        let mut records = load_records(path)?;
        let record = records
            .get(&id)
            .cloned()
            .ok_or_else(|| {
                tr(
                    "请先连接这个文件夹。",
                    "Connect this folder first.",
                    "先にこのフォルダーを接続してください。",
                )
            })?;
        #[cfg(target_os = "macos")]
        {
            use tauri::Emitter;
            let scope = crate::context_directories_macos::access(&record)?;
            if let Some(updated) = scope.refreshed.clone() {
                records.insert(id.clone(), updated);
                let _ = save_records(path, &records);
            }
            let progress_id = id.clone();
            crate::context_directory_files::preview_with_progress(
                &scope.directory,
                days,
                offset,
                &state.cancel_scan,
                |visited, kept, bytes, current_path| {
                    let _ = window.emit(
                        "molis:directory-scan-progress",
                        DirectoryScanProgress {
                            id: progress_id.clone(),
                            visited,
                            kept,
                            bytes,
                            current_path: current_path.to_string(),
                        },
                    );
                },
            )
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (app, window, record, offset);
            Err(tr(
                "文件夹授权目前仅支持 macOS 桌面应用。",
                "Folder authorization is currently available only in the macOS desktop app.",
                "フォルダーの許可は現在 macOS デスクトップアプリでのみ利用できます。",
            )
            .into())
        }
    })
    .await
}

/// The onboarding round a file goes into: the id the page made for it (a UUID), so it can only name a place in the Host's route.
fn valid_journey(journey: &str) -> Result<(), String> {
    if (1..=64).contains(&journey.len())
        && journey
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    {
        Ok(())
    } else {
        Err(tr(
            "这次准备会话已失效，请刷新页面后重试。",
            "This setup session isn’t valid. Refresh the page and try again.",
            "セットアップセッションが無効です。ページを再読み込みしてからもう一度お試しください。",
        )
        .into())
    }
}

/// Sends one chosen file straight into the Host's staging for this onboarding round (user 2026-10-22): the file is read and sent in
/// pieces over the shell's authenticated loopback socket, so a file of any size takes the same small memory, and the page gets back
/// only its digest. A problem with the file itself is its own reason; the Host refusing (a full disk, a round no longer being chosen)
/// stops the upload with the Host's words.
fn stage_on_host(
    directory: &std::fs::File,
    journey: &str,
    expected: &FilePreview,
) -> Result<StagedFile, String> {
    use crate::context_directory_files::{stream_one, StreamFailure};
    use std::io::Write;
    let unreachable = || {
        tr(
            "暂时连不上 Molis Work 服务，请稍后再试。",
            "Can’t reach the Molis Work service right now. Please try again in a moment.",
            "現在 Molis Work サービスに接続できません。少し待ってからもう一度お試しください。",
        )
        .to_string()
    };
    let token = crate::web_identity::control_token()?;
    let mut target = Url::parse(&format!(
        "{}/api/onboarding/context/{journey}/files",
        crate::host_port::origin()
    ))
    .map_err(|_| {
        tr(
            "这次准备会话已失效，请刷新页面后重试。",
            "This setup session isn’t valid. Refresh the page and try again.",
            "セットアップセッションが無効です。ページを再読み込みしてからもう一度お試しください。",
        )
    })?;
    target.query_pairs_mut().append_pair("path", &expected.path);
    let mut stream = loopback_http::open(
        crate::host_port::address(),
        &token,
        std::time::Duration::from_millis(800),
    )
    .map_err(|failure| match failure {
        loopback_http::Failure::Refused(message) => message,
        _ => unreachable(),
    })?;
    let _ = stream.set_write_timeout(Some(std::time::Duration::from_secs(120)));
    let key = format!(
        "context-directory-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|value| value.as_nanos())
            .unwrap_or(0)
    );
    let request_target = format!("{}?{}", target.path(), target.query().unwrap_or(""));
    let (host, origin) = (crate::host_port::host(), crate::host_port::origin());
    let head = loopback_http::Head {
        method: "POST",
        target: &request_target,
        host: &host,
        origin: &origin,
        content_type: Some("application/octet-stream"),
        content_length: Some(expected.size),
        headers: &[
            ("x-molis-work-control-token", token.as_str()),
            ("x-molis-work-idempotency-key", key.as_str()),
        ],
    };
    let wire = head.wire().map_err(|_| unreachable())?;
    stream
        .write_all(wire.as_bytes())
        .map_err(|_| unreachable())?;
    match stream_one(directory, expected, &mut stream) {
        Ok(()) => {}
        // Dropping the connection part-way makes the Host discard what it had received of this file.
        Err(StreamFailure::File(reason)) => {
            return Ok(StagedFile {
                path: expected.path.clone(),
                staged: None,
                reason: Some(reason),
            })
        }
        Err(StreamFailure::Sink) => return Err(unreachable()),
    }
    let response = loopback_http::read_until(
        &mut stream,
        std::time::Instant::now() + std::time::Duration::from_secs(600),
        None,
    )
    .map_err(|_| unreachable())?;
    let body = response.body;
    let answer: HostStaged = serde_json::from_slice(&body).map_err(|_| unreachable())?;
    match (response.status == 201, answer.staged) {
        (true, Some(staged)) => Ok(StagedFile {
            path: expected.path.clone(),
            staged: Some(staged),
            reason: None,
        }),
        _ => Err(answer.error.unwrap_or_else(|| {
            tr(
                "这份文件没能存下，请再试一次。",
                "Couldn’t save this file. Please try again.",
                "このファイルを保存できませんでした。もう一度お試しください。",
            )
            .into()
        })),
    }
}

#[tauri::command]
pub async fn context_directory_stage(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    journey: String,
    file: FilePreview,
) -> Result<StagedFile, String> {
    valid_id(&id)?;
    valid_journey(&journey)?;
    operation(app, window, move |_, _, path| {
        let mut records = load_records(path)?;
        let record = records
            .get(&id)
            .cloned()
            .ok_or_else(|| {
                tr(
                    "请先连接这个文件夹。",
                    "Connect this folder first.",
                    "先にこのフォルダーを接続してください。",
                )
            })?;
        #[cfg(target_os = "macos")]
        {
            let scope = crate::context_directories_macos::access(&record)?;
            if let Some(updated) = scope.refreshed.clone() {
                records.insert(id.clone(), updated);
                let _ = save_records(path, &records);
            }
            stage_on_host(&scope.directory, &journey, &file)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (record, journey, file);
            Err(tr(
                "文件夹授权目前仅支持 macOS 桌面应用。",
                "Folder authorization is currently available only in the macOS desktop app.",
                "フォルダーの許可は現在 macOS デスクトップアプリでのみ利用できます。",
            )
            .into())
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn caller_accepts_any_local_main_window_route_and_enforces_c01_loopback_origin() {
        for address in [
            "http://127.0.0.1:4173/onboarding",
            "http://127.0.0.1:4173/onboarding/child",
            "http://127.0.0.1:4173/projects/a",
            "http://127.0.0.1:4173/settings/directories",
            "http://127.0.0.1:4173/",
            "http://localhost:4173/onboarding",
            "http://localhost:4173/projects/a",
            "http://[::1]:4173/onboarding",
            "http://[::1]:4173/settings/directories",
        ] {
            assert!(
                trusted_location("main", &Url::parse(address).unwrap()),
                "{address}"
            );
            assert!(
                !trusted_location("capsule", &Url::parse(address).unwrap()),
                "{address}"
            );
            assert!(
                !trusted_location("other", &Url::parse(address).unwrap()),
                "{address}"
            );
        }
        for address in [
            "https://127.0.0.1:4173/onboarding",
            "https://[::1]:4173/projects/a",
            "http://127.0.0.1:4339/onboarding",
            "http://[::1]:4339/projects/a",
            "http://127.0.0.2:4173/projects/a",
            "http://169.254.169.254:4173/latest/meta-data",
            "http://example.com:4173/onboarding",
            "http://user@localhost:4173/onboarding",
            "http://user:pass@127.0.0.1:4173/projects/a",
            "tauri://localhost/index.html",
        ] {
            assert!(
                !trusted_location("main", &Url::parse(address).unwrap()),
                "{address}"
            );
        }
    }
    #[test]
    fn directory_ids_allow_multiple_custom_slots_and_enforce_c03_safety() {
        assert_eq!(status_for("downloads", None).state, "unconnected");
        assert!(status_for("downloads", None).path.is_none());
        for accepted in [
            "downloads",
            "documents",
            "desktop",
            "custom",
            "custom-2",
            "work_notes",
            "550e8400-e29b-41d4-a716-446655440000",
        ] {
            assert!(valid_id(accepted).is_ok(), "{accepted}");
        }
        let too_long = "a".repeat(129);
        for refused in [
            "",
            ".",
            "..",
            "../../etc",
            "/etc/passwd",
            "a/b",
            "a\\b",
            "foo\0bar",
            ".ssh",
            "-leading",
            "_leading",
            "with space",
            too_long.as_str(),
        ] {
            assert!(valid_id(refused).is_err(), "{refused}");
        }
        let mut records = Records::new();
        records.insert(
            "custom".into(),
            DirectoryRecord {
                path: "/tmp/first".into(),
                bookmark: "b1".into(),
            },
        );
        records.insert(
            "custom-2".into(),
            DirectoryRecord {
                path: "/tmp/research-notes".into(),
                bookmark: "b2".into(),
            },
        );
        records.insert(
            "work_docs".into(),
            DirectoryRecord {
                path: "/tmp/client-work".into(),
                bookmark: "b3".into(),
            },
        );
        let list = status_list(&records, |id, record| match record {
            Some(entry) => DirectoryStatus {
                id: id.into(),
                name: directory_name_for(id, Some(&entry.path)),
                path: Some(entry.path.clone()),
                state: "ready".into(),
                message: None,
            },
            None => unconnected(id),
        });
        let ids: Vec<&str> = list.iter().map(|entry| entry.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "downloads",
                "documents",
                "desktop",
                "custom",
                "custom-2",
                "work_docs"
            ]
        );
        assert_eq!(list[4].name, "research-notes");
        assert_eq!(list[5].name, "client-work");
    }
    #[test]
    fn records_persist_and_forget_without_touching_imports() {
        let path = std::env::temp_dir()
            .join(format!(
                "molis-bookmark-store-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ))
            .join("bookmarks.json");
        assert!(load_records(&path).unwrap().is_empty());
        let mut records = Records::new();
        records.insert(
            "custom".into(),
            DirectoryRecord {
                path: "/fixture".into(),
                bookmark: "fixture-data".into(),
            },
        );
        records.insert(
            "custom-2".into(),
            DirectoryRecord {
                path: "/fixture-two".into(),
                bookmark: "fixture-data-2".into(),
            },
        );
        save_records(&path, &records).unwrap();
        let mut restored = load_records(&path).unwrap();
        assert_eq!(restored["custom"].bookmark, "fixture-data");
        assert_eq!(restored["custom-2"].bookmark, "fixture-data-2");
        restored.remove("custom");
        save_records(&path, &restored).unwrap();
        let after_one = load_records(&path).unwrap();
        assert!(!after_one.contains_key("custom"));
        assert_eq!(after_one["custom-2"].bookmark, "fixture-data-2");
        let mut emptied = after_one;
        emptied.remove("custom-2");
        save_records(&path, &emptied).unwrap();
        assert!(load_records(&path).unwrap().is_empty());
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}
