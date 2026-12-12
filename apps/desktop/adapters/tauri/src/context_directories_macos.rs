//! AppKit owns consent; persisted, read-only security-scoped bookmarks own access.
use crate::context_directories::{validate_caller, DirectoryRecord};
use crate::context_directory_files::open_root;
use crate::native_language::{choose_folder_message, choose_folder_prompt, text, words};
use base64::{engine::general_purpose::STANDARD, Engine};
use objc2::{rc::Retained, runtime::Bool};
use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
use objc2_foundation::{
    MainThreadMarker, NSData, NSString, NSURLBookmarkCreationOptions,
    NSURLBookmarkResolutionOptions, NSURL,
};
use std::fs::File;
use std::path::Path;
use tauri::{AppHandle, WebviewWindow};

pub(crate) struct DirectoryScope {
    pub directory: File,
    pub path: String,
    pub refreshed: Option<DirectoryRecord>,
    url: Retained<NSURL>,
}
impl Drop for DirectoryScope {
    fn drop(&mut self) {
        unsafe {
            self.url.stopAccessingSecurityScopedResource();
        }
    }
}

fn resolve_stale_bookmark(
    stale: bool,
    start_ok: bool,
    recreate: impl FnOnce() -> Result<String, String>,
) -> Result<Option<String>, String> {
    if !start_ok {
        return Err(text(words::FOLDERS_COULDNT_RESTORE_FOLDER_ACCESS_PLEASE).into());
    }
    if !stale {
        return Ok(None);
    }
    match recreate() {
        Ok(bookmark) => Ok(Some(bookmark)),
        Err(error) => {
            eprintln!("context_directories_macos stale bookmark refresh failed: {error}");
            Ok(None)
        }
    }
}

fn create_bookmark_data(url: &NSURL) -> Result<String, String> {
    let data = url
        .bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
            NSURLBookmarkCreationOptions::WithSecurityScope
                | NSURLBookmarkCreationOptions::SecurityScopeAllowOnlyReadAccess,
            None,
            None,
        )
        .map_err(|_| text(words::FOLDERS_COULDNT_SAVE_FOLDER_PERMISSION_PLEASE))?;
    Ok(STANDARD.encode(data.to_vec()))
}

pub(crate) fn access(record: &DirectoryRecord) -> Result<DirectoryScope, String> {
    let bytes = STANDARD
        .decode(&record.bookmark)
        .map_err(|_| text(words::FOLDERS_FOLDER_ACCESS_ISNT_VALID_ANYMORE))?;
    let data = NSData::with_bytes(&bytes);
    let mut stale = Bool::NO;
    let url = unsafe {
        NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
            &data,
            NSURLBookmarkResolutionOptions::WithSecurityScope
                | NSURLBookmarkResolutionOptions::WithoutUI
                | NSURLBookmarkResolutionOptions::WithoutMounting,
            None,
            &mut stale,
        )
    }
    .map_err(|_| text(words::FOLDERS_FOLDER_ACCESS_EXPIRED_PLEASE_SELECT))?;
    let start_ok = unsafe { url.startAccessingSecurityScopedResource() };
    let refreshed_bookmark =
        resolve_stale_bookmark(stale.as_bool(), start_ok, || create_bookmark_data(&url))?;
    let result = (|| {
        let path = url
            .path()
            .ok_or_else(|| text(words::FOLDERS_FOLDER_PATH_ISNT_VALID_PLEASE))?
            .to_string();
        let directory = open_root(Path::new(&path))?;
        Ok((path, directory))
    })();
    match result {
        Ok((path, directory)) => {
            let refreshed = refreshed_bookmark.map(|bookmark| DirectoryRecord {
                path: path.clone(),
                bookmark,
            });
            Ok(DirectoryScope {
                directory,
                path,
                refreshed,
                url,
            })
        }
        Err(error) => {
            unsafe {
                url.stopAccessingSecurityScopedResource();
            }
            Err(error)
        }
    }
}

fn bookmark(url: &NSURL) -> Result<DirectoryRecord, String> {
    let encoded = create_bookmark_data(url)?;
    let path = url
        .path()
        .ok_or_else(|| text(words::FOLDERS_MACOS_DIDNT_RETURN_FOLDER_PATH))?
        .to_string();
    let record = DirectoryRecord {
        path,
        bookmark: encoded,
    };
    // Granting a path string without a bookmark that actually resolves is never success.
    access(&record)?;
    Ok(record)
}

pub(crate) fn choose(
    app: &AppHandle,
    window: &WebviewWindow,
    id: &str,
) -> Result<Option<DirectoryRecord>, String> {
    let (sender, receiver) = std::sync::mpsc::sync_channel(1);
    let id = id.to_string();
    let window = window.clone();
    app.run_on_main_thread(move || {
        let result = (|| {
            validate_caller(&window)?;
            let marker = MainThreadMarker::new()
                .ok_or_else(|| text(words::FOLDERS_FOLDER_PICKER_MUST_OPEN_ON))?;
            let panel = NSOpenPanel::openPanel(marker);
            panel.setCanChooseFiles(false);
            panel.setCanChooseDirectories(true);
            panel.setAllowsMultipleSelection(false);
            panel.setResolvesAliases(false);
            panel.setCanCreateDirectories(false);
            panel.setCanDownloadUbiquitousContents(false);
            panel.setShowsHiddenFiles(false);
            let prompt = choose_folder_prompt();
            let message = choose_folder_message(&id);
            panel.setPrompt(Some(&NSString::from_str(&prompt)));
            panel.setMessage(Some(&NSString::from_str(&message)));
            let folder = match id.as_str() {
                "downloads" => Some("Downloads"),
                "documents" => Some("Documents"),
                "desktop" => Some("Desktop"),
                _ => None,
            };
            if let (Some(folder), Some(home)) = (folder, std::env::var_os("HOME")) {
                // Building the initial URL performs no filesystem probe or enumeration.
                let initial = std::path::PathBuf::from(home).join(folder);
                let url = NSURL::fileURLWithPath_isDirectory(
                    &NSString::from_str(&initial.to_string_lossy()),
                    true,
                );
                panel.setDirectoryURL(Some(&url));
            }
            if panel.runModal() != NSModalResponseOK {
                return Ok(None);
            }
            validate_caller(&window)?;
            let url = panel
                .URL()
                .ok_or_else(|| text(words::FOLDERS_NO_FOLDER_WAS_RETURNED_BY))?;
            bookmark(&url).map(Some)
        })();
        let _ = sender.send(result);
    })
    .map_err(|_| text(words::FOLDERS_COULDNT_OPEN_FOLDER_PICKER_RIGHT))?;
    receiver
        .recv()
        .map_err(|_| text(words::FOLDERS_FOLDER_PICKER_WAS_CLOSED).to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bookmark_restores_an_isolated_directory_after_serialization() {
        let path = std::env::temp_dir().join(format!(
            "molis-scoped-bookmark-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&path).unwrap();
        let canonical = std::fs::canonicalize(&path).unwrap();
        let url = NSURL::fileURLWithPath_isDirectory(
            &NSString::from_str(canonical.to_str().unwrap()),
            true,
        );
        let record = bookmark(&url).unwrap();
        let serialized = serde_json::to_vec(&record).unwrap();
        drop(record);
        drop(url);
        let restored: DirectoryRecord = serde_json::from_slice(&serialized).unwrap();
        let scope = access(&restored).unwrap();
        assert_eq!(scope.path, canonical.to_str().unwrap());
        drop(scope);
        std::fs::remove_dir(&path).unwrap();
        assert!(access(&restored).is_err());
    }

    #[test]
    fn stale_bookmark_refreshes_when_access_succeeds_and_fails_when_access_denied() {
        assert_eq!(
            resolve_stale_bookmark(true, true, || Ok("fresh-bookmark".to_string())).unwrap(),
            Some("fresh-bookmark".to_string())
        );
        assert_eq!(
            resolve_stale_bookmark(false, true, || panic!("fresh bookmark need not recreate"))
                .unwrap(),
            None
        );
        assert_eq!(
            resolve_stale_bookmark(true, true, || Err("temporary error".to_string())).unwrap(),
            None
        );
        assert!(resolve_stale_bookmark(true, false, || Ok("unused".to_string())).is_err());
        assert!(resolve_stale_bookmark(false, false, || Ok("unused".to_string())).is_err());
    }
}
