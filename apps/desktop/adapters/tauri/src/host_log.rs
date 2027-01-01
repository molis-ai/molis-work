//! Where the local service the desktop starts writes its output (BLIND-01): `logs/desktop-host.log`
//! in the Home, so a start that fails or a service that stops has something to read.
//!
//! The service writes the file itself (opened for append), so its output never depends on the
//! desktop staying up. The desktop keeps it to two files of at most 5 MiB: once the file passes
//! that, its content moves to `desktop-host.log.1` and the file starts again from empty. The
//! service's own output carries no keys (`C-02`); the desktop adds nothing to it. The tray's
//! 「打开日志文件夹」 opens the folder.
use std::fs::{File, OpenOptions};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::{Path, PathBuf};

pub(crate) const MAX_BYTES: u64 = 5 * 1024 * 1024;

pub(crate) fn directory(home: &Path) -> PathBuf {
    home.join("logs")
}

pub(crate) fn path(home: &Path) -> PathBuf {
    directory(home).join("desktop-host.log")
}

/// The file the started service's stdout and stderr go to, rotated first if it is already full.
pub(crate) fn open_for_service(home: &Path) -> std::io::Result<File> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(directory(home))?;
    let log = path(home);
    rotate_if_full(&log, MAX_BYTES);
    OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(log)
}

/// Moves a full log aside. The service holds the file open for append, so the file is copied and
/// then emptied in place rather than renamed: its next line lands at the start of the empty file.
pub(crate) fn rotate_if_full(log: &Path, limit: u64) -> bool {
    let Ok(meta) = std::fs::metadata(log) else {
        return false;
    };
    if meta.len() <= limit {
        return false;
    }
    let mut previous = log.as_os_str().to_owned();
    previous.push(".1");
    if let Err(error) = std::fs::copy(log, PathBuf::from(previous)) {
        eprintln!("desktop host log rotate copy error: {error}");
        return false;
    }
    match OpenOptions::new().write(true).open(log) {
        Ok(file) => file.set_len(0).is_ok(),
        Err(error) => {
            eprintln!("desktop host log rotate error: {error}");
            false
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RevealError {
    Directory,
    Opener,
    Unconfirmed,
}

/// Retry from the beginning: a failed folder may have been repaired since the last attempt.
pub(crate) fn reveal(
    home: &Path,
    open: impl FnOnce(std::ffi::OsString) -> std::io::Result<()>,
) -> Result<(), RevealError> {
    let folder = directory(home);
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&folder)
        .map_err(|_| RevealError::Directory)?;
    open(folder.into_os_string()).map_err(|error| match error.kind() {
        std::io::ErrorKind::TimedOut => RevealError::Unconfirmed,
        _ => RevealError::Opener,
    })
}

/// Appends a desktop cold-start failure line to `logs/desktop-host.log` so fast-fails occurring
/// before the child service launches still leave a readable diagnostic entry.
pub(crate) fn record_startup_failure(home: &Path, message: &str) {
    use std::io::Write;
    let single_line = message.replace(['\r', '\n'], " ");
    let trimmed = single_line.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Ok(mut file) = open_for_service(home) {
        let _ = writeln!(file, "[desktop-startup-error] {trimmed}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn home() -> PathBuf {
        static NEXT_ID: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let id = NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "molis-host-log-{}-{}-{id}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ))
    }

    #[test]
    fn reveal_observes_both_directory_and_opener_failures() {
        let dir = home();
        std::fs::create_dir(&dir).unwrap();
        let logs = directory(&dir);
        std::fs::write(&logs, b"occupied").unwrap();
        assert_eq!(
            reveal(&dir, |_| panic!("cannot open a failed directory")),
            Err(RevealError::Directory)
        );
        assert_eq!(std::fs::read(&logs).unwrap(), b"occupied");
        std::fs::remove_file(&logs).unwrap();
        assert_eq!(
            reveal(&dir, |_| Err(std::io::ErrorKind::PermissionDenied.into())),
            Err(RevealError::Opener)
        );
        assert_eq!(
            reveal(&dir, |_| Err(std::io::ErrorKind::TimedOut.into())),
            Err(RevealError::Unconfirmed)
        );
        reveal(&dir, |path| {
            assert_eq!(path, logs.as_os_str());
            assert!(logs.is_dir());
            Ok(())
        })
        .unwrap();
        std::fs::remove_dir(logs).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn blind01_the_service_log_is_private_appends_and_keeps_two_files() {
        use std::os::unix::fs::PermissionsExt;
        let home = home();
        let mut writer = open_for_service(&home).unwrap();
        assert_eq!(
            std::fs::metadata(directory(&home))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(path(&home)).unwrap().permissions().mode() & 0o777,
            0o600
        );
        writer.write_all(b"first start\n").unwrap();
        writer.write_all(&[b'x'; 64]).unwrap();
        assert!(!rotate_if_full(&path(&home), 1024), "under the limit stays");
        assert!(rotate_if_full(&path(&home), 16));
        // The service's open handle keeps writing, now at the start of the emptied file.
        writer.write_all(b"after\n").unwrap();
        assert_eq!(std::fs::read(path(&home)).unwrap(), b"after\n");
        let previous =
            std::fs::read_to_string(directory(&home).join("desktop-host.log.1")).unwrap();
        assert!(previous.starts_with("first start\n"));
        drop(writer);
        let mut again = open_for_service(&home).unwrap();
        again.write_all(b"second start\n").unwrap();
        assert_eq!(
            std::fs::read(path(&home)).unwrap(),
            b"after\nsecond start\n"
        );
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn p1_04_record_startup_failure_writes_private_single_line_entry() {
        use std::os::unix::fs::PermissionsExt;
        let home = home();
        record_startup_failure(&home, "local service exited\nbefore ready");
        let meta = std::fs::metadata(path(&home)).unwrap();
        assert_eq!(meta.permissions().mode() & 0o777, 0o600);
        let content = std::fs::read_to_string(path(&home)).unwrap();
        assert_eq!(
            content,
            "[desktop-startup-error] local service exited before ready\n"
        );
        std::fs::remove_dir_all(&home).unwrap();
    }
}
