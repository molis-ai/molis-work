//! The local service's own output, kept where a person can find it (BLIND-01): the desktop hands the
//! Host it starts `<Home>/logs/desktop-host.log` for stdout and stderr instead of discarding them.
//!
//! The file is opened in append mode and given to the child directly, so the Host keeps writing even
//! if the desktop goes away. It is rotated by copy-and-truncate (the child's `O_APPEND` descriptor
//! carries on at the new end): at most one older file, `desktop-host.log.1`, each up to
//! `ROTATE_BYTES`. The desktop itself writes only its own short notes here, never the environment,
//! the control token or any other secret (C-02).
use std::fs::{File, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;

pub(crate) const LOG_FILE: &str = "desktop-host.log";
const OLDER_FILE: &str = "desktop-host.log.1";
pub(crate) const ROTATE_BYTES: u64 = 5 * 1024 * 1024;

/// Copy-and-truncate must not race itself (health monitor versus a start).
static ROTATING: Mutex<()> = Mutex::new(());

/// `<Home>/logs`, the Home's diagnostic logs directory (owned with the Host's other logs).
pub(crate) fn directory(home: &Path) -> PathBuf {
    home.join("logs")
}

fn ensure_directory(home: &Path) -> std::io::Result<PathBuf> {
    let directory = directory(home);
    std::fs::create_dir_all(&directory)?;
    let metadata = std::fs::symlink_metadata(&directory)?;
    if !metadata.is_dir() {
        return Err(std::io::Error::other("logs is not a directory"));
    }
    if metadata.permissions().mode() & 0o077 != 0 {
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(directory)
}

fn open_append(path: &Path) -> std::io::Result<File> {
    OpenOptions::new()
        .append(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

/// Moves the current file's bytes into the older file and empties the current one once it has grown
/// past `limit`. A writer holding the current file in append mode continues at its new end.
fn rotate_at(directory: &Path, limit: u64) -> std::io::Result<bool> {
    let _guard = ROTATING
        .lock()
        .map_err(|_| std::io::Error::other("rotation lock"))?;
    let current = directory.join(LOG_FILE);
    let size = match std::fs::symlink_metadata(&current) {
        Ok(metadata) if metadata.is_file() => metadata.len(),
        Ok(_) => return Err(std::io::Error::other("log is not a regular file")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    if size <= limit {
        return Ok(false);
    }
    let older = directory.join(OLDER_FILE);
    match std::fs::symlink_metadata(&older) {
        Ok(metadata) if !metadata.is_file() => {
            return Err(std::io::Error::other("older log is not a regular file"))
        }
        _ => {}
    }
    let partial = directory.join(format!("{OLDER_FILE}.{}.tmp", std::process::id()));
    {
        let mut source = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&current)?;
        let mut target = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&partial)?;
        std::io::copy(&mut source, &mut target)?;
        target.flush()?;
    }
    std::fs::rename(&partial, &older)?;
    OpenOptions::new()
        .write(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(&current)?
        .set_len(0)?;
    Ok(true)
}

/// Rotates `<Home>/logs/desktop-host.log` when it has grown past 5 MiB. Failures are ignored: a log
/// never stops the service.
pub(crate) fn rotate_if_large(home: &Path) {
    let _ = rotate_at(&directory(home), ROTATE_BYTES);
}

/// The stdout and stderr the desktop gives the Host it starts: the log file, or nothing at all when
/// the file cannot be opened (the start never fails because of its log).
pub(crate) fn child_stdio(home: &Path) -> (Stdio, Stdio) {
    match open_for_child(home) {
        Some((out, err)) => (Stdio::from(out), Stdio::from(err)),
        None => (Stdio::null(), Stdio::null()),
    }
}

/// One stderr for a short command the desktop runs for the Home (`service status`, `restart`, …).
pub(crate) fn command_stderr(home: &Path) -> Stdio {
    open_for_child(home)
        .map(|(_, err)| Stdio::from(err))
        .unwrap_or_else(Stdio::null)
}

fn open_for_child(home: &Path) -> Option<(File, File)> {
    let directory = ensure_directory(home).ok()?;
    let _ = rotate_at(&directory, ROTATE_BYTES);
    let out = open_append(&directory.join(LOG_FILE)).ok()?;
    let err = out.try_clone().ok()?;
    Some((out, err))
}

/// A line of the desktop's own, such as which program it started. The callers pass only fixed words,
/// paths and process ids; nothing from the environment or the Home's keys.
pub(crate) fn note(home: &Path, line: &str) {
    let Some(directory) = ensure_directory(home).ok() else {
        return;
    };
    let Ok(mut file) = open_append(&directory.join(LOG_FILE)) else {
        return;
    };
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_secs())
        .unwrap_or(0);
    let clean: String = line
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let _ = writeln!(file, "[molis-work-desktop {seconds}] {clean}");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "molis-host-log-{name}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    // BLIND-01: the Host's output lands in <Home>/logs/desktop-host.log, private to the person.
    #[test]
    fn blind01_child_output_goes_to_a_private_log_in_the_home() {
        let home = scratch("child");
        let (out, err) = open_for_child(&home).expect("log opened");
        drop(err);
        let mut out = out;
        writeln!(out, "listening").unwrap();
        let path = home.join("logs").join(LOG_FILE);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "listening\n");
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let directory_mode = std::fs::metadata(home.join("logs"))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(directory_mode, 0o700);
        std::fs::remove_dir_all(&home).unwrap();
    }

    // BLIND-01: two files at most; an append-mode writer carries on in the emptied current file.
    #[test]
    fn blind01_rotation_keeps_one_older_file_and_the_writer_continues() {
        let home = scratch("rotate");
        let directory = ensure_directory(&home).unwrap();
        let mut writer = open_append(&directory.join(LOG_FILE)).unwrap();
        writer.write_all(&[b'a'; 64]).unwrap();
        assert!(
            !rotate_at(&directory, 64).unwrap(),
            "not past the limit yet"
        );
        writer.write_all(b"b").unwrap();
        assert!(rotate_at(&directory, 64).unwrap());
        assert_eq!(std::fs::read(directory.join(OLDER_FILE)).unwrap().len(), 65);
        assert_eq!(
            std::fs::metadata(directory.join(LOG_FILE)).unwrap().len(),
            0
        );
        writer.write_all(b"after\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(directory.join(LOG_FILE)).unwrap(),
            "after\n"
        );
        writer.write_all(&[b'c'; 80]).unwrap();
        assert!(rotate_at(&directory, 64).unwrap());
        let older = std::fs::read(directory.join(OLDER_FILE)).unwrap();
        assert!(
            older.starts_with(b"after\n"),
            "the older file is replaced, not grown"
        );
        let names: Vec<String> = std::fs::read_dir(&directory)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names.len(), 2, "{names:?}");
        std::fs::remove_dir_all(&home).unwrap();
    }

    // C-02 / BLIND-01: a planted link is never followed, so the log cannot be pointed at another file.
    #[test]
    fn blind01_c02_a_linked_log_file_is_refused() {
        let home = scratch("link");
        let directory = ensure_directory(&home).unwrap();
        let target = home.join("elsewhere.txt");
        std::fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, directory.join(LOG_FILE)).unwrap();
        assert!(open_for_child(&home).is_none());
        note(&home, "never written through the link");
        assert_eq!(std::fs::read_to_string(&target).unwrap(), "keep");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn blind01_notes_are_single_lines() {
        let home = scratch("note");
        note(&home, "started\nforged line");
        let text = std::fs::read_to_string(home.join("logs").join(LOG_FILE)).unwrap();
        assert_eq!(text.lines().count(), 1);
        assert!(text.contains("started forged line"));
        std::fs::remove_dir_all(&home).unwrap();
    }
}
