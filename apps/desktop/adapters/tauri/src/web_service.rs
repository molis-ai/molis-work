use crate::native_language::{text, words};
use crate::runtime_env::set_service_environment;
use crate::web_identity::Health;
use semver::Version;
use serde::Deserialize;
use std::fs;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Clone, Default)]
pub(crate) struct WebServiceState {
    pub(crate) owned_child: Arc<Mutex<Option<std::process::Child>>>,
    pub(crate) shutting_down: Arc<AtomicBool>,
    pub(crate) startup_failure: Arc<Mutex<Option<String>>>,
}

impl WebServiceState {
    pub(crate) fn record_startup_failure(&self, failure: Option<String>) {
        if let Ok(mut slot) = self.startup_failure.lock() {
            *slot = failure;
        }
    }

    pub(crate) fn startup_failure(&self) -> Option<String> {
        self.startup_failure
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
    }
}

/// C-06: auto-install and service-sync child processes receive only the allowlisted desktop
/// service environment (stripping `LD_*`, `DYLD_*`, `NODE_OPTIONS`, `RUBYOPT`, `PERL5OPT`,
/// credentials, and relative `PATH` entries).
fn scrubbed_cli_command(program: &Path, home: &Path) -> Command {
    let mut command = Command::new(program);
    set_service_environment(&mut command).env("MOLIS_WORK_HOME", home);
    command
}

/// Match the resident Host's first-ready budget (mcp-web-startup.ts). Cold starts
/// of the installed runtime can take over 14s even when the Host is healthy.
const START_WAIT: Duration = Duration::from_secs(20);
const PROBE_INTERVAL: Duration = Duration::from_millis(120);
/// Matches the local web launcher's 12s graceful shutdown budget (`apps/desktop/launchers/web/server.ts`)
/// plus a small scheduling margin so WAL checkpoints and Home locks close cleanly before SIGKILL fallback (`native-06` / D8).
const HOST_GRACEFUL_SHUTDOWN_BUDGET: Duration = Duration::from_secs(13);
const SHUTDOWN_POLL_INTERVAL: Duration = Duration::from_millis(25);

#[derive(Debug, PartialEq, Eq)]
enum Wait {
    Ready(u16, Option<u32>),
    TimedOut,
    Exited,
    Stopped,
}

/// Only a ready answer proved by this Home succeeds. A live Host may still be
/// preparing (503). A dead child cannot make progress by waiting out the deadline.
fn wait_for_web(
    mut answer: impl FnMut(Instant) -> Option<(u16, Health)>,
    mut now: impl FnMut() -> Instant,
    mut pause: impl FnMut(Duration),
    stopping: impl Fn() -> bool,
    alive: impl Fn() -> bool,
) -> Wait {
    let deadline = now() + START_WAIT;
    loop {
        if stopping() {
            return Wait::Stopped;
        }
        if now() >= deadline {
            return Wait::TimedOut;
        }
        let result = answer(deadline);
        if stopping() {
            return Wait::Stopped;
        }
        if !alive() {
            return Wait::Exited;
        }
        let remaining = deadline.saturating_duration_since(now());
        if remaining.is_zero() {
            return Wait::TimedOut;
        }
        if let Some((port, health)) = result {
            return Wait::Ready(port, health.process_id);
        }
        pause(PROBE_INTERVAL.min(remaining));
    }
}

fn adopt_proved_port(port: u16, process_id: Option<u32>) {
    crate::host_port::set_port(port);
    crate::web_identity::record_verified_process_id(port, process_id);
}

/// The wait, on this machine's port and clock. A service that does not come up in it is stopped,
/// if this App started it. The port is adopted only after the Host on it proves knowledge of this
/// Home's control key.
fn wait_for_owned_web(service_state: &WebServiceState, expected_port: u16) -> Result<(), String> {
    let home = molis_work_home();
    let waited = wait_for_web(
        |deadline| {
            if let Ok(answer) = crate::web_identity::startup_answer(expected_port, deadline) {
                return Some((expected_port, answer));
            }
            // A negotiated spare port shares the same deadline as the preferred port.
            let port = crate::host_port::endpoint_port(&home)?;
            if port == expected_port {
                return None;
            }
            crate::web_identity::startup_answer(port, deadline)
                .ok()
                .map(|health| (port, health))
        },
        Instant::now,
        thread::sleep,
        || service_state.shutting_down.load(Ordering::Acquire),
        || owned_web_service_alive(service_state),
    );
    match waited {
        Wait::Ready(port, process_id) => {
            adopt_proved_port(port, process_id);
            Ok(())
        }
        // Only confirmed exit sets shutting_down. Leave the child with that
        // thread so it can finish stopping it before saving window settings.
        Wait::Stopped => Err(text(words::SERVICE_MOLIS_WORK_QUITTING_STOPPED_WAITING).into()),
        Wait::Exited => {
            stop_owned_web_service(service_state);
            eprintln!("Molis Work local service exited before it was ready");
            Err(text(words::SERVICE_MOLIS_WORK_COULDNT_START_LOCAL).into())
        }
        Wait::TimedOut => {
            stop_owned_web_service(service_state);
            eprintln!("Molis Work local service timed out on 127.0.0.1:{expected_port}");
            Err(text(words::SERVICE_MOLIS_WORK_TOOK_TOO_LONG).into())
        }
    }
}

fn product_env(suffix: &str) -> Option<String> {
    let next = format!("MOLIS_WORK_{suffix}");
    std::env::var(&next)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

pub(crate) fn molis_work_home() -> PathBuf {
    if let Some(home) = packaged_test_home() {
        return home;
    }
    if let Some(home) = product_env("HOME") {
        return PathBuf::from(home);
    }
    PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into())).join(".molis-work")
}

pub(crate) fn packaged_test_home() -> Option<PathBuf> {
    option_env!("MOLIS_WORK_TEST_DESKTOP_HOME").map(|relative| {
        PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| "/".into())).join(relative)
    })
}

fn web_launcher(home: &Path) -> PathBuf {
    home.join("bin").join("molis-work-web")
}

pub(crate) fn web_healthy() -> bool {
    crate::web_identity::health().is_ok()
}

fn web_desktop_ready() -> bool {
    crate::web_identity::health().is_ok_and(|health| health.desktop_tui)
}

fn embedded_molis_work_source(resource_dir: &Path) -> Option<(PathBuf, PathBuf)> {
    for relative in ["molis-work-runtime", "resources/molis-work-runtime"] {
        let source = resource_dir.join(relative);
        let node = source.join("runtime").join("node");
        let installer = source.join("dist").join("cli").join("main.js");
        if node.is_file() && installer.is_file() {
            return Some((source, node));
        }
    }
    None
}

#[derive(Deserialize)]
struct RuntimeVersionMetadata {
    version: String,
}

fn read_runtime_version(path: &Path) -> Option<Version> {
    let metadata = serde_json::from_slice::<RuntimeVersionMetadata>(&fs::read(path).ok()?).ok()?;
    Version::parse(metadata.version.trim()).ok()
}

/// A program the desktop compares: its version, and when it was built. Development builds all share a version, so
/// between two of them only the build time tells which is newer (batch 94-1, DSV-01～05).
#[derive(Debug, Clone, PartialEq, Eq)]
struct Program {
    version: Version,
    built: Option<String>,
    profile: Option<String>,
}

/// `dist/.molis-work-build.json` (`format.build.manifest` 1): `pnpm build` writes it, the App's payload carries it and
/// every release the installer makes from that payload keeps it byte for byte, so two programs compare without
/// hashing either.
#[derive(Deserialize)]
struct BuildManifest {
    schema_version: u32,
    created_at: String,
}

fn parse_ascii_u32(bytes: &[u8]) -> Option<u32> {
    let mut value = 0u32;
    for &byte in bytes {
        if !byte.is_ascii_digit() {
            return None;
        }
        value = value * 10 + u32::from(byte - b'0');
    }
    Some(value)
}

fn days_in_month(year: u32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// `Date.prototype.toISOString()` in UTC, `YYYY-MM-DDTHH:MM:SS.sssZ`: of two such times the later one sorts later as text.
fn is_utc_instant(text: &str) -> bool {
    const SHAPE: &[u8; 24] = b"0000-00-00T00:00:00.000Z";
    let bytes = text.as_bytes();
    if bytes.len() != SHAPE.len()
        || !bytes
            .iter()
            .zip(SHAPE.iter())
            .all(|(&byte, &shape)| match shape {
                b'0' => byte.is_ascii_digit(),
                other => byte == other,
            })
    {
        return false;
    }
    let (Some(year), Some(month), Some(day), Some(hour), Some(minute), Some(second)) = (
        parse_ascii_u32(&bytes[0..4]),
        parse_ascii_u32(&bytes[5..7]),
        parse_ascii_u32(&bytes[8..10]),
        parse_ascii_u32(&bytes[11..13]),
        parse_ascii_u32(&bytes[14..16]),
        parse_ascii_u32(&bytes[17..19]),
    ) else {
        return false;
    };
    (1..=12).contains(&month)
        && (1..=days_in_month(year, month)).contains(&day)
        && hour <= 23
        && minute <= 59
        && second <= 59
}

fn read_build_time(program: &Path) -> Option<String> {
    let path = program.join("dist").join(".molis-work-build.json");
    let manifest = serde_json::from_slice::<BuildManifest>(&fs::read(path).ok()?).ok()?;
    (manifest.schema_version == 1 && is_utc_instant(&manifest.created_at))
        .then_some(manifest.created_at)
}

fn read_release_profile(program: &Path) -> Option<String> {
    let path = program
        .join("node_modules")
        .join("@molis-ai")
        .join("molis-work-app-local-host")
        .join("dist")
        .join("selected-release-profile");
    match fs::read_to_string(path) {
        Ok(content) => {
            let trimmed = content.trim();
            matches!(trimmed, "dev" | "test" | "release").then(|| trimmed.to_string())
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Some("dev".to_string()),
        Err(_) => None,
    }
}

#[derive(Deserialize)]
struct Installation {
    version: String,
    release_path: Option<String>,
    content_digest: Option<String>,
}

fn read_installation(home: &Path) -> Option<Installation> {
    let path = home.join("config").join("installation.json");
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn read_installed_program(home: &Path) -> Option<Program> {
    installed_program(home, &read_installation(home)?)
}

/// The program `config/installation.json` names. Its build time is read only when its release path is the one the
/// installer gives that version, `releases/molis-work-<version>` (`safeReleaseName`); any other path, or none, leaves
/// the version without a build time.
fn installed_program(home: &Path, installation: &Installation) -> Option<Program> {
    let version = Version::parse(installation.version.trim()).ok()?;
    let release = format!("releases/molis-work-{}", installation.version.trim());
    let mut release_dir = home.join(&release);
    // Between the two renames, compare the predecessor to avoid downgrades.
    // Only the installer may verify and restore a pending pair.
    if refresh_pending(home) && matches!(release_dir.try_exists(), Ok(false)) {
        release_dir = home.join(format!("{release}.previous"));
    }
    let built = (installation.release_path.as_deref() == Some(release.as_str()))
        .then(|| read_build_time(&release_dir))
        .flatten();
    let profile = built
        .as_ref()
        .and_then(|_| read_release_profile(&release_dir));
    Some(Program {
        version,
        built,
        profile,
    })
}

fn embedded_is_upgrade(embedded: &Program, installed: Option<&Program>) -> bool {
    let Some(installed) = installed else {
        return true;
    };
    match embedded.version.cmp(&installed.version) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        // Only a later build of the same version and release profile: an App built earlier or for a
        // different profile (for example dev over release) never silently overwrites the installed build.
        std::cmp::Ordering::Equal => matches!(
            (
                &embedded.built,
                &installed.built,
                &embedded.profile,
                &installed.profile,
            ),
            (
                Some(embedded),
                Some(installed),
                Some(embedded_profile),
                Some(installed_profile),
            ) if embedded > installed && embedded_profile == installed_profile
        ),
    }
}

fn read_embedded_program(resource_dir: &Path) -> Option<Program> {
    let (source, _) = embedded_molis_work_source(resource_dir)?;
    let version = read_runtime_version(&source.join("package.json"))?;
    let built = read_build_time(&source);
    let profile = built.as_ref().and_then(|_| read_release_profile(&source));
    Some(Program {
        version,
        built,
        profile,
    })
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum EmbeddedUse {
    Upgrade,
    Current,
    Unavailable,
}

fn embedded_use(app: Option<&Program>, installed: Option<&Program>) -> EmbeddedUse {
    let Some(app) = app else {
        return EmbeddedUse::Unavailable;
    };
    if embedded_is_upgrade(app, installed) {
        return EmbeddedUse::Upgrade;
    }
    // A shared version number alone is insufficient to reuse or repair a development build.
    if app.built.is_some() && app.profile.is_some() && installed == Some(app) {
        return EmbeddedUse::Current;
    }
    EmbeddedUse::Unavailable
}

fn refresh_pending(home: &Path) -> bool {
    !matches!(
        fs::symlink_metadata(home.join("config/installation.pending.json")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound
    )
}

fn launchers_complete(home: &Path) -> bool {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let bin = home.join("bin");
    ["molis-work", "molis-work-mcp", "molis-work-web"]
        .iter()
        .all(|name| {
            fs::symlink_metadata(bin.join(name)).is_ok_and(|meta| {
                meta.is_file() && meta.nlink() == 1 && meta.permissions().mode() & 0o100 != 0
            })
        })
}

impl EmbeddedUse {
    fn needs_install(self, home: &Path) -> bool {
        match self {
            Self::Upgrade => true,
            Self::Current => refresh_pending(home) || !launchers_complete(home),
            Self::Unavailable => false,
        }
    }
}

fn install_program(
    resource_dir: &Path,
    home: &Path,
    lease: fs::File,
    selected: Option<Installation>,
) -> Result<(), String> {
    let (source, node) = embedded_molis_work_source(resource_dir)
        .ok_or_else(|| text(words::SERVICE_SOME_MOLIS_WORK_FILES_ARE).to_string())?;
    let installer = source.join("dist").join("cli").join("main.js");
    // The CLI may spend seconds checking the source. Bind this automatic
    // update to the same receipt we used for the upgrade decision.
    let base = selected.map_or_else(
        || "absent".to_owned(),
        |i| format!("{}@{}", i.version, i.content_digest.unwrap_or_default()),
    );
    let output = scrubbed_cli_command(&node, home)
        .arg(&installer)
        .arg("install")
        .arg("--home")
        .arg(home)
        .arg("--source")
        .arg(&source)
        .arg("--if-installed")
        .arg(base)
        .arg("--json")
        .stdin(Stdio::from(lease))
        .output()
        .map_err(|error| {
            eprintln!("Embedded installer launch failed: {error}");
            text(words::SERVICE_MOLIS_WORK_COULDNT_FINISH_PREPARING).to_string()
        })?;
    if output.status.success() {
        return Ok(());
    }
    let detail = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !detail.is_empty() {
        eprintln!("Embedded installer failed: {detail}");
    }
    Err(text(words::SERVICE_MOLIS_WORK_COULDNT_FINISH_SETTING).to_string())
}

#[derive(Deserialize)]
struct ServiceCommandResult {
    status: String,
}

#[derive(Deserialize)]
struct ServiceDetectionResult {
    state: String,
    owned: bool,
}

/// Prefer a complete typed response. With CLI diagnostics mixed in, use the last line of the requested type.
fn service_result<T: serde::de::DeserializeOwned>(stdout: &[u8]) -> Option<T> {
    if let Ok(result) = serde_json::from_slice(stdout) {
        return Some(result);
    }
    std::str::from_utf8(stdout)
        .ok()?
        .lines()
        .rev()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .find_map(|line| serde_json::from_str(line).ok())
}

fn should_sync_managed_service(detection: &ServiceDetectionResult) -> bool {
    detection.owned
        && matches!(
            detection.state.as_str(),
            "needs_repair" | "running" | "unhealthy"
        )
}

fn sync_managed_web_service_after_upgrade(home: &Path) -> bool {
    let cli = home.join("bin").join("molis-work");
    if !cli.is_file() {
        return false;
    }
    // Only refresh/restart a LaunchAgent that already exists and belongs to this Home.
    // Never silently install and bootstrap a KeepAlive LaunchAgent when service is "absent".
    let Ok(status_output) = scrubbed_cli_command(&cli, home)
        .args(["service", "status", "--home"])
        .arg(home)
        .arg("--json")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return false;
    };
    if !status_output.status.success() {
        return false;
    }
    let Some(detection) = service_result::<ServiceDetectionResult>(&status_output.stdout) else {
        return false;
    };
    if !should_sync_managed_service(&detection) {
        return false;
    }
    let Ok(output) = scrubbed_cli_command(&cli, home)
        .args(["service", "install", "--home"])
        .arg(home)
        .args(["--confirm", "--json"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    if service_result::<ServiceCommandResult>(&output.stdout)
        .is_some_and(|result| result.status == "unchanged")
    {
        return scrubbed_cli_command(&cli, home)
            .args(["service", "restart", "--home"])
            .arg(home)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|status| status.success())
            .unwrap_or(false);
    }
    true
}

fn terminate_owned_web_child_with_budget(
    child: &mut std::process::Child,
    budget: Duration,
) -> Option<std::process::ExitStatus> {
    if let Ok(Some(status)) = child.try_wait() {
        return Some(status);
    }
    let pid = child.id().to_string();
    let process_group = format!("-{}", child.id());
    let _ = Command::new("/bin/kill")
        .args(["-TERM", process_group.as_str()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = Command::new("/bin/kill")
        .args(["-TERM", pid.as_str()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let deadline = Instant::now() + budget;
    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Some(status);
        }
        let now = Instant::now();
        if now >= deadline {
            break;
        }
        let remaining = deadline.saturating_duration_since(now);
        thread::sleep(remaining.min(SHUTDOWN_POLL_INTERVAL));
    }
    let _ = Command::new("/bin/kill")
        .args(["-KILL", process_group.as_str()])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    let _ = child.kill();
    child.wait().ok()
}

fn terminate_owned_web_child(child: &mut std::process::Child) {
    let _ = terminate_owned_web_child_with_budget(child, HOST_GRACEFUL_SHUTDOWN_BUDGET);
}

fn replace_owned_web_child(
    state: &WebServiceState,
    mut child: std::process::Child,
) -> Result<(), String> {
    let mut owned_child = state.owned_child.lock().map_err(|error| {
        eprintln!("web_service::replace_owned_web_child lock error: {error}");
        text(words::SERVICE_MOLIS_WORK_COULDNT_START_LOCAL).to_string()
    })?;
    if state.shutting_down.load(Ordering::Acquire) {
        drop(owned_child);
        terminate_owned_web_child(&mut child);
        return Err(text(words::SERVICE_MOLIS_WORK_QUITTING_SO_STARTUP).into());
    }
    let previous = owned_child.replace(child);
    drop(owned_child);
    if let Some(mut previous) = previous {
        terminate_owned_web_child(&mut previous);
    }
    Ok(())
}

/// 现在的本机服务是不是这个桌面应用拉起的；是的话退出时一起停。
pub(crate) fn desktop_owns_web_service(state: &WebServiceState) -> bool {
    state
        .owned_child
        .lock()
        .map(|child| child.is_some())
        .unwrap_or(false)
}

/// True when the desktop-owned web child process is still running (has not exited yet).
pub(crate) fn owned_web_service_alive(state: &WebServiceState) -> bool {
    state
        .owned_child
        .lock()
        .ok()
        .and_then(|mut slot| {
            slot.as_mut()
                .map(|child| child.try_wait().ok().flatten().is_none())
        })
        .unwrap_or(false)
}

pub(crate) fn stop_owned_web_service(state: &WebServiceState) -> bool {
    crate::web_identity::clear_verified_process_id();
    let child = state
        .owned_child
        .lock()
        .ok()
        .and_then(|mut child| child.take());
    if let Some(mut child) = child {
        terminate_owned_web_child(&mut child);
        return true;
    }
    false
}

// D0295: a failed installer may reuse only the authenticated service that is still healthy.
fn install_or_reuse_healthy(
    install: impl FnOnce() -> Result<InstallationResult, String>,
    healthy: impl Fn() -> bool,
) -> Result<bool, String> {
    match install() {
        Ok(InstallationResult::Installed) => Ok(true),
        Ok(InstallationResult::Current) => Ok(false),
        Ok(InstallationResult::Busy) if healthy() => Ok(false),
        Ok(InstallationResult::Busy) => Err(text(words::SERVICE_INSTALLATION_IN_PROGRESS).into()),
        Err(_) if healthy() => {
            eprintln!("Embedded runtime update failed; continuing with the existing healthy Molis Work service (update incomplete).");
            Ok(false)
        }
        Err(error) => Err(error),
    }
}

/// The port this start looks at first: the one the Home's address file names, once the Host there
/// proves it holds this Home's control key; otherwise 4173 if it answers as this Home's Host. A
/// previously proved spare port is not clobbered while temporarily unreachable.
fn adopt_endpoint_port(home: &Path) {
    // Proved first, then adopted: no other thread ever reads a port nobody has proved.
    if let Some(port) = crate::host_port::endpoint_port(home) {
        if let Ok(health) = crate::web_identity::answer_at(port) {
            adopt_proved_port(port, health.process_id);
            return;
        }
    }
    if crate::host_port::port() != crate::host_port::DEFAULT_PORT {
        if let Ok(health) = crate::web_identity::answer_at(crate::host_port::DEFAULT_PORT) {
            adopt_proved_port(crate::host_port::DEFAULT_PORT, health.process_id);
        }
    }
}

/// Checks whether the Host has a free loopback port before spawning `molis-work-web` (which itself
/// negotiates 4173–4199 dynamically): `Ok(None)` while 4173 is free, `Ok(Some(port))` as a candidate
/// spare port while something else holds 4173, and an error when 4173–4199 are all occupied.
fn start_port(occupied: impl Fn(u16) -> bool) -> Result<Option<u16>, String> {
    if !occupied(crate::host_port::DEFAULT_PORT) {
        return Ok(None);
    }
    crate::host_port::spare_port()
        .map(Some)
        .ok_or_else(|| text(words::SERVICE_ALL_LOCAL_PORTS_MOLIS_WORK).to_string())
}

/// Called only for an eligible install/upgrade or the same build. An owned LaunchAgent always has a receipt
/// (detectWebService). Preserve the synchronous update path for it and any running Host.
fn embedded_start(
    resource_dir: &Path,
    home: &Path,
    healthy: bool,
    choice: EmbeddedUse,
) -> Option<Command> {
    if choice == EmbeddedUse::Unavailable
        || healthy
        || refresh_pending(home)
        || !matches!(
            fs::symlink_metadata(home.join("config/web-service.json")),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound
        )
    {
        return None;
    }
    let (source, node) = embedded_molis_work_source(resource_dir)?;
    let entry = source.join("dist/web/server.js");
    if !entry.is_file() {
        return None;
    }
    // Even an exact build can have finished installing before the first Host
    // ever opened. The installer alone decides whether Home preparation is needed.
    let mut command = Command::new(node);
    command.arg(entry).arg("--desktop-bootstrap");
    Some(command)
}

/// Avoid spawning a second expensive CLI while the first one outlives its window.
/// The installer itself serializes all program writes, including standalone CLI calls.
fn installation_lease(home: &Path) -> std::io::Result<Option<fs::File>> {
    use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(home.join("run/desktop-install.lock"))?;
    let meta = lock.metadata()?;
    if !meta.is_file() || meta.nlink() != 1 || meta.len() != 0 {
        return Err(std::io::ErrorKind::InvalidData.into());
    }
    use std::os::unix::io::AsRawFd;
    // SAFETY: the descriptor is owned by the File and remains open in the child.
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
        return Ok(Some(lock));
    }
    let error = std::io::Error::last_os_error();
    if error.kind() == std::io::ErrorKind::WouldBlock {
        return Ok(None);
    }
    Err(error)
}

#[derive(Debug, PartialEq, Eq)]
enum InstallationResult {
    Installed,
    Current,
    Busy,
}

// Both entry points re-read the installed build after acquiring the lease.
// The installer inherits the descriptor even if its parent exits.
fn install_if_needed(resource_dir: &Path, home: &Path) -> Result<InstallationResult, String> {
    let Some(lease) = installation_lease(home).map_err(|error| {
        eprintln!("Cannot coordinate desktop CLI installation: {error}");
        text(words::SERVICE_MOLIS_WORK_COULDNT_FINISH_PREPARING).to_string()
    })?
    else {
        return Ok(InstallationResult::Busy);
    };
    let selected = read_installation(home);
    let installed = selected.as_ref().and_then(|i| installed_program(home, i));
    let choice = embedded_use(
        read_embedded_program(resource_dir).as_ref(),
        installed.as_ref(),
    );
    if !choice.needs_install(home) {
        return Ok(InstallationResult::Current);
    }
    install_program(resource_dir, home, lease, selected)?;
    Ok(InstallationResult::Installed)
}

fn install_after_start(resource_dir: PathBuf, home: PathBuf) {
    thread::spawn(move || {
        if let Err(error) = install_if_needed(&resource_dir, &home) {
            eprintln!("Desktop CLI installation failed: {error}");
        }
    });
}

/// Only a Host proved by this Home can become ready.
pub(crate) fn start_molis_work_web(
    resource_dir: Option<&Path>,
    service_state: &WebServiceState,
) -> Result<(), String> {
    let home = molis_work_home();
    let bin = web_launcher(&home);
    adopt_endpoint_port(&home);
    let healthy_before = web_healthy();
    let installed = read_installed_program(&home);
    let choice = embedded_use(
        resource_dir.and_then(read_embedded_program).as_ref(),
        installed.as_ref(),
    );
    let direct = resource_dir.and_then(|dir| embedded_start(dir, &home, healthy_before, choice));
    let install = resource_dir.filter(|_| choice.needs_install(&home));
    let upgraded_runtime = if let Some(resource_dir) = install.filter(|_| direct.is_none()) {
        install_or_reuse_healthy(
            || install_if_needed(resource_dir, &home),
            || healthy_before && web_healthy(),
        )?
    } else {
        false
    };
    if upgraded_runtime && installed.is_some() && packaged_test_home().is_none() {
        let _ = sync_managed_web_service_after_upgrade(&home);
        adopt_endpoint_port(&home);
    }
    if web_healthy() {
        if !web_desktop_ready() {
            eprintln!(
                "Molis Work local service on {} does not support desktop terminal features; restart the updated service and reopen the app.",
                crate::host_port::host()
            );
        }
        return Ok(());
    }
    // An absent launcher cannot authorize a downgrade or a switch to an unrelated profile.
    if direct.is_none() && !bin.is_file() {
        eprintln!("Molis Work launcher binary missing at {}", bin.display());
        return Err(text(words::SERVICE_MOLIS_WORK_ISNT_FULLY_INSTALLED).into());
    }
    // Stop any existing hung desktop-owned child before probing ports or spawning a replacement,
    // so it releases both its loopback port and its `storage-owner` lock cleanly.
    if desktop_owns_web_service(service_state) {
        stop_owned_web_service(service_state);
    }
    // Fail fast if every candidate port in 4173–4199 is held by another program. Do not pass
    // `--port` to `molis-work-web` and do not mutate `host_port::PORT` until the spawned Host
    // proves itself via HMAC: Node dynamically negotiates 4173–4199 with TOCTOU fallback and
    // writes `run/endpoint.json`, which `wait_for_owned_web` verifies before adopting.
    let expected_port =
        start_port(crate::host_port::occupied)?.unwrap_or(crate::host_port::DEFAULT_PORT);
    // The service writes its own output to the Home's log (BLIND-01); without one it still starts.
    let (stdout, stderr) = match crate::host_log::open_for_service(&home)
        .and_then(|log| Ok((log.try_clone()?, log)))
    {
        Ok((out, err)) => (Stdio::from(out), Stdio::from(err)),
        Err(error) => {
            eprintln!("desktop host log unavailable: {error}");
            (Stdio::null(), Stdio::null())
        }
    };
    let background_install = install.filter(|_| direct.is_some());
    let mut command = direct.unwrap_or_else(|| Command::new(&bin));
    command.args(["--home", home.to_str().unwrap_or_default()]);
    configure_web_service_environment(&mut command, &home);
    let child = command
        .stdin(Stdio::null())
        .stdout(stdout)
        .stderr(stderr)
        .process_group(0)
        .spawn()
        .map_err(|error| {
            eprintln!("Failed to spawn local service: {error}");
            text(words::SERVICE_MOLIS_WORK_COULDNT_START_LOCAL).to_string()
        })?;
    replace_owned_web_child(service_state, child)?;
    wait_for_owned_web(service_state, expected_port)?;
    if let Some(dir) = background_install {
        install_after_start(dir.to_path_buf(), home);
    }
    Ok(())
}

fn configure_web_service_environment(command: &mut Command, home: &Path) {
    // C-06: the service gets only the allowed names, not everything the App was started with.
    // C-07: inject the real desktop OS PID so ComputerHelper excludes our own window reliably.
    set_service_environment(command)
        .env("MOLIS_WORK_HOME", home)
        .env("MOLIS_WORK_DESKTOP_PID", std::process::id().to_string());
}

#[cfg(test)]
mod embedded_runtime_version_tests {
    #[test]
    fn c07_web_service_environment_injects_real_desktop_pid() {
        let mut command = std::process::Command::new("/usr/bin/env");
        super::configure_web_service_environment(
            &mut command,
            std::path::Path::new("/tmp/molis-home-pid-test"),
        );
        let output = command.output().expect("spawn /usr/bin/env");
        assert!(output.status.success());
        let env_map: std::collections::BTreeMap<String, String> = String::from_utf8(output.stdout)
            .unwrap()
            .lines()
            .filter_map(|line| line.split_once('='))
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        assert_eq!(
            env_map.get("MOLIS_WORK_DESKTOP_PID").map(String::as_str),
            Some(std::process::id().to_string().as_str())
        );
        assert_eq!(
            env_map.get("MOLIS_WORK_HOME").map(String::as_str),
            Some("/tmp/molis-home-pid-test")
        );
    }

    // RES-07: a Host the desktop starts takes 4173 while it is free, and a spare port while another
    // program holds it.
    #[test]
    fn res07_a_started_host_moves_off_4173_only_while_another_program_holds_it() {
        assert_eq!(super::start_port(|_| false), Ok(None));
        let spare = super::start_port(|port| port == crate::host_port::DEFAULT_PORT)
            .unwrap()
            .expect("a spare port");
        assert!((4174..=4199).contains(&spare));
    }

    use super::{
        embedded_is_upgrade, embedded_use, install_or_reuse_healthy, is_utc_instant,
        read_installed_program, sync_managed_web_service_after_upgrade, EmbeddedUse, Program,
        Version,
    };
    use std::{
        fs,
        os::unix::fs::PermissionsExt,
        path::PathBuf,
        process,
        time::{SystemTime, UNIX_EPOCH},
    };

    #[test]
    fn d0295_failed_install_reuses_only_a_still_healthy_service() {
        assert!(!install_or_reuse_healthy(|| Err("installer failed".into()), || true).unwrap());
        assert_eq!(
            install_or_reuse_healthy(|| Err("installer failed".into()), || false),
            Err("installer failed".into())
        );
        assert!(install_or_reuse_healthy(
            || Ok(super::InstallationResult::Installed),
            || panic!("successful install follows normal restart")
        )
        .unwrap());
    }

    fn embedded_runtime_upgrade_available(
        resource_dir: &std::path::Path,
        home: &std::path::Path,
    ) -> bool {
        embedded_use(
            super::read_embedded_program(resource_dir).as_ref(),
            read_installed_program(home).as_ref(),
        ) == EmbeddedUse::Upgrade
    }

    fn program(version: &str, built: Option<&str>) -> Program {
        Program {
            version: Version::parse(version).unwrap(),
            built: built.map(str::to_string),
            profile: built.map(|_| "dev".to_string()),
        }
    }

    fn program_with_profile(version: &str, built: Option<&str>, profile: Option<&str>) -> Program {
        Program {
            version: Version::parse(version).unwrap(),
            built: built.map(str::to_string),
            profile: profile.map(str::to_string),
        }
    }

    fn scratch(name: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("molis-{name}-{}-{nonce}", process::id()))
    }

    const A: &str = "2026-11-19T07:42:18.353Z";
    const B: &str = "2026-11-19T07:49:40.943Z";

    #[test]
    fn eligible_embedded_builds_prepare_the_home_unless_a_live_or_managed_host_needs_sync() {
        let dir = scratch("first-web");
        let root = dir.join("molis-work-runtime");
        let home = dir.join("data");
        for file in ["runtime/node", "dist/cli/main.js", "dist/web/server.js"] {
            let file = root.join(file);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, []).unwrap();
        }
        let start = |healthy, choice| super::embedded_start(&dir, &home, healthy, choice);
        assert!(start(false, EmbeddedUse::Unavailable).is_none());
        let current = program("0.1.0", Some(B));
        for installed in [None, Some(&current)] {
            let choice = embedded_use(Some(&current), installed);
            assert!(start(true, choice).is_none());
            let web = start(false, choice).unwrap();
            assert_eq!(web.get_program(), root.join("runtime/node").as_os_str());
            assert_eq!(
                web.get_args().collect::<Vec<_>>(),
                [
                    root.join("dist/web/server.js"),
                    "--desktop-bootstrap".into()
                ]
            );
        }
        fs::create_dir_all(home.join("config")).unwrap();
        fs::write(home.join("config/web-service.json"), []).unwrap();
        assert!(start(false, EmbeddedUse::Upgrade).is_none());
        assert!(start(false, EmbeddedUse::Current).is_none());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_second_desktop_cannot_compete_with_a_still_running_cli_installation() {
        use std::os::unix::fs::PermissionsExt;
        let home = scratch("install-lease");
        fs::create_dir_all(home.join("run")).unwrap();
        let payload = home.join("molis-work-runtime");
        let node = payload.join("runtime/node");
        fs::create_dir_all(node.parent().unwrap()).unwrap();
        fs::create_dir_all(payload.join("dist/cli")).unwrap();
        fs::write(payload.join("dist/cli/main.js"), []).unwrap();
        fs::write(payload.join("package.json"), r#"{"version":"0.1.0"}"#).unwrap();
        fs::write(
            &node,
            "#!/bin/sh\nprintf '%s %s %s\\n' \"$2\" \"$7\" \"$8\" >> \"$4/attempts\"\n",
        )
        .unwrap();
        fs::set_permissions(node, fs::Permissions::from_mode(0o755)).unwrap();
        write_build(&payload, B);
        let lease = super::installation_lease(&home).unwrap().unwrap();
        // Keep the child alive on a pipe until the parent has tried to reacquire the lock.
        // The child is now the only process with an open descriptor for the lease.
        let mut child = std::process::Command::new("/bin/cat")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::from(lease))
            .spawn()
            .unwrap();
        assert!(super::installation_lease(&home).unwrap().is_none());
        let install = || super::install_if_needed(&home, &home);
        assert_eq!(install().unwrap(), super::InstallationResult::Busy);
        assert!(!install_or_reuse_healthy(install, || true).unwrap());
        assert!(install_or_reuse_healthy(install, || false).is_err());
        assert!(!home.join("attempts").exists());
        drop(child.stdin.take());
        assert!(child.wait().unwrap().success());
        // A concurrent process start can share a descriptor until exec, even after the
        // installer exits. Observe release without repeating the installation attempt.
        let released_lease = || {
            use std::time::{Duration, Instant};
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                if let Some(file) = super::installation_lease(&home).unwrap() {
                    break file;
                }
                assert!(Instant::now() < deadline, "installer still holds its lease");
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        let install_once_free = || {
            // Release the probe explicitly so a concurrent start cannot prolong its lock.
            released_lease().unlock().unwrap();
            install().unwrap()
        };
        assert_eq!(install_once_free(), super::InstallationResult::Installed);
        assert_eq!(
            fs::read_to_string(home.join("attempts")).unwrap(),
            "install --if-installed absent\n"
        );
        fs::create_dir_all(home.join("config")).unwrap();
        write_installation(&home, "releases/molis-work-0.1.0");
        write_build(&home.join("releases/molis-work-0.1.0"), A);
        assert_eq!(install_once_free(), super::InstallationResult::Installed);
        // A later installation completed before this launch acquired the lease.
        write_build(
            &home.join("releases/molis-work-0.1.0"),
            "2026-11-20T07:49:40.943Z",
        );
        // Model a descriptor that outlives the installer. Even a newer receipt must
        // not be inspected before the last holder releases the lock.
        let original = released_lease();
        let inherited = original.try_clone().unwrap();
        drop(original);
        assert_eq!(install().unwrap(), super::InstallationResult::Busy);
        drop(inherited);
        assert_eq!(install_once_free(), super::InstallationResult::Current);
        assert_eq!(
            fs::read_to_string(home.join("attempts")).unwrap(),
            "install --if-installed absent\ninstall --if-installed 0.1.0@x\n"
        );
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn a_restart_reuses_only_the_exact_same_packaged_program() {
        let current = program("0.1.0", Some(B));
        let selected = embedded_use(Some(&current), Some(&current));
        assert_eq!(selected, EmbeddedUse::Current);
        let dir = scratch("web-repair");
        use std::os::unix::fs::PermissionsExt;
        let bin = dir.join("bin");
        fs::create_dir_all(&bin).unwrap();
        let programs = ["molis-work", "molis-work-mcp", "molis-work-web"];
        assert!(selected.needs_install(&dir));
        assert!(!EmbeddedUse::Unavailable.needs_install(&dir));
        for name in programs {
            fs::write(bin.join(name), "#!/bin/sh\nexit 0\n").unwrap();
            fs::set_permissions(bin.join(name), fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert!(!selected.needs_install(&dir));
        assert!(EmbeddedUse::Upgrade.needs_install(&dir));
        for name in programs {
            let path = bin.join(name);
            fs::rename(&path, dir.join(name)).unwrap();
            assert!(selected.needs_install(&dir), "{name} is missing");
            fs::rename(dir.join(name), &path).unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
            assert!(selected.needs_install(&dir), "{name} cannot run");
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
            assert!(!selected.needs_install(&dir));
        }
        fs::create_dir_all(dir.join("config")).unwrap();
        fs::write(dir.join("config/installation.pending.json"), "{}").unwrap();
        assert!(selected.needs_install(&dir));
        fs::remove_dir_all(dir).unwrap();
        for other in [
            program("0.1.0", Some(A)),
            program("0.1.1", Some(B)),
            program_with_profile("0.1.0", Some(B), Some("release")),
        ] {
            assert_ne!(
                embedded_use(Some(&current), Some(&other)),
                EmbeddedUse::Current
            );
        }
        for unknown in [
            program("0.1.0", None),
            program_with_profile("0.1.0", Some(B), None),
        ] {
            assert_eq!(
                embedded_use(Some(&unknown), Some(&unknown)),
                EmbeddedUse::Unavailable
            );
        }
    }

    #[test]
    fn only_missing_or_newer_embedded_runtimes_install() {
        let old = program("0.1.4", None);
        let current = program("0.1.5", None);
        let newer = program("0.1.6", None);

        assert!(embedded_is_upgrade(&current, None));
        assert!(embedded_is_upgrade(&newer, Some(&current)));
        assert!(!embedded_is_upgrade(&current, Some(&current)));
        assert!(!embedded_is_upgrade(&old, Some(&current)));
    }

    /// Batch 94-1: DSV-01, DSV-02, DSV-04, DSV-05.
    #[test]
    fn dsv_a_later_build_of_the_same_version_installs_once_and_nothing_else_does() {
        let a = program("0.1.0", Some(A));
        let b = program("0.1.0", Some(B));
        assert!(embedded_is_upgrade(&b, Some(&a)), "DSV-01: B after A");
        assert!(!embedded_is_upgrade(&b, Some(&b)), "DSV-02: B again");
        assert!(
            !embedded_is_upgrade(&a, Some(&b)),
            "DSV-05: an App built earlier leaves a newer build alone"
        );
        assert!(
            !embedded_is_upgrade(&b, Some(&program("0.1.1", Some(A)))),
            "DSV-04: a newer version stays, whenever it was built"
        );
        assert!(
            embedded_is_upgrade(&program("0.1.1", Some(A)), Some(&b)),
            "a newer version installs, whenever it was built"
        );
        let unknown = program("0.1.0", None);
        assert!(
            !embedded_is_upgrade(&unknown, Some(&a)),
            "no build time, no upgrade"
        );
        assert!(
            !embedded_is_upgrade(&b, Some(&unknown)),
            "no build time, no upgrade"
        );
    }

    #[test]
    fn dsv_only_a_utc_iso_instant_counts_as_a_build_time() {
        assert!(is_utc_instant(A));
        assert!(is_utc_instant("2024-02-29T23:59:59.999Z"));
        assert!(is_utc_instant("2000-02-29T00:00:00.000Z"));
        for text in [
            "",
            "2026-11-19T07:42:18Z",
            "2026-11-19T07:42:18.353+00:00",
            "2026-11-19 07:42:18.353Z",
            "9999-99-99T99:99:99.999z",
            "9999-99-99T99:99:99.999Z",
            "2026-00-10T00:00:00.000Z",
            "2026-13-01T00:00:00.000Z",
            "2026-02-29T00:00:00.000Z",
            "1900-02-29T00:00:00.000Z",
            "2026-04-31T00:00:00.000Z",
            "2026-11-19T24:00:00.000Z",
            "2026-11-19T00:60:00.000Z",
            "2026-11-19T00:00:60.000Z",
            "x026-11-19T07:42:18.353Z",
        ] {
            assert!(!is_utc_instant(text), "{text}");
        }
    }

    fn write_release_profile(program: &std::path::Path, profile: &str) {
        let host = program
            .join("node_modules")
            .join("@molis-ai")
            .join("molis-work-app-local-host")
            .join("dist");
        fs::create_dir_all(&host).unwrap();
        fs::write(
            host.join("selected-release-profile"),
            format!("{profile}\n"),
        )
        .unwrap();
    }

    #[test]
    fn dsv_same_version_replacement_requires_matching_release_profile() {
        let dev_a = program_with_profile("0.1.0", Some(A), Some("dev"));
        let dev_b = program_with_profile("0.1.0", Some(B), Some("dev"));
        let release_a = program_with_profile("0.1.0", Some(A), Some("release"));
        let release_b = program_with_profile("0.1.0", Some(B), Some("release"));
        let test_b = program_with_profile("0.1.0", Some(B), Some("test"));
        let unknown_b = program_with_profile("0.1.0", Some(B), None);

        assert!(embedded_is_upgrade(&dev_b, Some(&dev_a)));
        assert!(embedded_is_upgrade(&release_b, Some(&release_a)));
        assert!(
            !embedded_is_upgrade(&dev_b, Some(&release_a)),
            "dev build must not overwrite release installation"
        );
        assert!(
            !embedded_is_upgrade(&test_b, Some(&release_a)),
            "test build must not overwrite release installation"
        );
        assert!(
            !embedded_is_upgrade(&release_b, Some(&dev_a)),
            "cross-profile same-version overwrite is blocked"
        );
        assert!(
            !embedded_is_upgrade(&unknown_b, Some(&release_a)),
            "unknown profile must not overwrite same-version installation"
        );

        let root = scratch("same-version-profile");
        let payload = root.join("resources").join("molis-work-runtime");
        fs::create_dir_all(payload.join("runtime")).unwrap();
        fs::create_dir_all(payload.join("dist").join("cli")).unwrap();
        fs::write(payload.join("runtime").join("node"), "").unwrap();
        fs::write(payload.join("dist").join("cli").join("main.js"), "").unwrap();
        fs::write(payload.join("package.json"), r#"{"version":"0.1.0"}"#).unwrap();
        write_build(&payload, B);
        let home = root.join("home");
        let release = home.join("releases").join("molis-work-0.1.0");
        fs::create_dir_all(home.join("config")).unwrap();
        write_build(&release, A);
        write_installation(&home, "releases/molis-work-0.1.0");
        write_release_profile(&release, "release");

        assert!(
            !embedded_runtime_upgrade_available(&root, &home),
            "embedded dev payload (no profile file) must not overwrite installed release"
        );
        write_release_profile(&payload, "release");
        assert!(
            embedded_runtime_upgrade_available(&root, &home),
            "matching release profile allows later same-version build"
        );
        write_release_profile(&payload, "bogus");
        assert!(
            !embedded_runtime_upgrade_available(&root, &home),
            "invalid profile value is rejected"
        );
        fs::remove_dir_all(root).unwrap();
    }

    fn write_build(program: &std::path::Path, created_at: &str) {
        fs::create_dir_all(program.join("dist")).unwrap();
        fs::write(
            program.join("dist").join(".molis-work-build.json"),
            format!(r#"{{"schema_version":1,"source_digest":"x","created_at":"{created_at}"}}"#),
        )
        .unwrap();
    }

    fn write_installation(home: &std::path::Path, release_path: &str) {
        fs::write(
            home.join("config").join("installation.json"),
            format!(r#"{{"schema_version":1,"installer":"molis-work-home-install-v1","version":"0.1.0","release_path":"{release_path}","content_digest":"x","updated_at":"t"}}"#),
        )
        .unwrap();
    }

    /// The App's payload and the Home's program are read where the installer and the build put them.
    #[test]
    fn dsv_the_desktop_reads_both_build_times_from_the_files_themselves() {
        let root = scratch("same-version");
        let payload = root.join("resources").join("molis-work-runtime");
        fs::create_dir_all(payload.join("runtime")).unwrap();
        fs::create_dir_all(payload.join("dist").join("cli")).unwrap();
        fs::write(payload.join("runtime").join("node"), "").unwrap();
        fs::write(payload.join("dist").join("cli").join("main.js"), "").unwrap();
        fs::write(payload.join("package.json"), r#"{"version":"0.1.0"}"#).unwrap();
        write_build(&payload, B);
        let home = root.join("home");
        let release = home.join("releases").join("molis-work-0.1.0");
        fs::create_dir_all(home.join("config")).unwrap();
        write_build(&release, A);
        write_installation(&home, "releases/molis-work-0.1.0");

        assert_eq!(
            read_installed_program(&home),
            Some(program("0.1.0", Some(A)))
        );
        assert!(embedded_runtime_upgrade_available(&root, &home), "DSV-01");
        write_build(&release, B);
        assert!(!embedded_runtime_upgrade_available(&root, &home), "DSV-02");

        let pending = home.join("config/installation.pending.json");
        fs::write(&pending, "{}").unwrap();
        assert!(super::embedded_start(&root, &home, false, EmbeddedUse::Current).is_none());
        write_build(&release, A);
        let previous = home.join("releases/molis-work-0.1.0.previous");
        fs::rename(&release, &previous).unwrap();
        assert!(embedded_runtime_upgrade_available(&root, &home));
        fs::rename(&previous, &release).unwrap();
        fs::remove_file(&pending).unwrap();

        // Only the installer's own path for the version gives a build time; a missing one is still installed.

        for outside in [
            "../outside",
            "/tmp/outside",
            "",
            "releases/./molis-work-0.1.0",
            "releases/other",
        ] {
            write_build(&root.join("outside"), A);
            write_installation(&home, outside);
            assert_eq!(
                read_installed_program(&home),
                Some(program("0.1.0", None)),
                "{outside}"
            );
            assert!(
                !embedded_runtime_upgrade_available(&root, &home),
                "{outside}"
            );
        }
        fs::write(
            home.join("config").join("installation.json"),
            r#"{"schema_version":1,"version":"0.1.0"}"#,
        )
        .unwrap();
        assert_eq!(read_installed_program(&home), Some(program("0.1.0", None)));
        assert!(!embedded_runtime_upgrade_available(&root, &home));
        write_installation(&home, "releases/molis-work-0.1.0");
        fs::write(
            release.join("dist").join(".molis-work-build.json"),
            format!(r#"{{"schema_version":2,"created_at":"{A}"}}"#),
        )
        .unwrap();
        assert_eq!(read_installed_program(&home), Some(program("0.1.0", None)));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn service_results_use_the_last_matching_line_only_when_the_whole_output_is_not_json() {
        use super::{service_result, ServiceCommandResult, ServiceDetectionResult};
        let output = br#"log
{"status":"changed"}
 {"status":"unchanged"}
{"state":"running","owned":false}
warning"#;
        let status = service_result::<ServiceCommandResult>(output).unwrap();
        assert_eq!(status.status, "unchanged");
        assert!(
            !service_result::<ServiceDetectionResult>(output)
                .unwrap()
                .owned
        );
        assert!(service_result::<ServiceDetectionResult>(br#"{"status":"unchanged"}"#).is_none());
        assert!(
            service_result::<ServiceCommandResult>(b"\xff\n{\"status\":\"unchanged\"}").is_none()
        );
        let pretty = br#"{
            "status": "changed",
            "extra": [
                {"status":"unchanged"}
            ]
        }"#;
        assert_eq!(
            service_result::<ServiceCommandResult>(pretty)
                .unwrap()
                .status,
            "changed"
        );
    }

    #[test]
    fn embedded_runtime_upgrade_repairs_the_owned_service_configuration() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let home = std::env::temp_dir().join(format!(
            "molis-work-desktop-service-refresh-{}-{nonce}",
            process::id(),
        ));
        let bin = home.join("bin");
        let cli = bin.join("molis-work");
        let receipt = home.join("called.txt");
        fs::create_dir_all(&bin).unwrap();
        fs::write(
            &cli,
            format!(
                "#!/bin/sh\nprintf '%s\\n' \"$*\" >> '{}'\nif [ \"$1\" = \"service\" ] && [ \"$2\" = \"status\" ]; then\n  printf '{{\"state\":\"needs_repair\",\"owned\":true}}\\n'\n  exit 0\nfi\nprintf '{{\"status\":\"installed\"}}\\n'\n",
                receipt.display()
            ),
        )
        .unwrap();
        let mut permissions = fs::metadata(&cli).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&cli, permissions).unwrap();

        let refreshed = sync_managed_web_service_after_upgrade(&home);

        assert!(refreshed);
        assert_eq!(
            fs::read_to_string(&receipt).unwrap().trim(),
            format!(
                "service status --home {} --json\nservice install --home {} --confirm --json",
                PathBuf::from(&home).display(),
                PathBuf::from(&home).display(),
            ),
        );
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn embedded_runtime_upgrade_restarts_managed_service_when_install_is_unchanged() {
        let home = scratch("service-restart-after-upgrade");
        let bin = home.join("bin");
        let cli = bin.join("molis-work");
        let receipt = home.join("called.txt");
        fs::create_dir_all(&bin).unwrap();
        fs::write(
            &cli,
            format!(
                "#!/bin/sh\nprintf '%s\\n' \"$*\" >> '{}'\nif [ \"$1\" = \"service\" ] && [ \"$2\" = \"status\" ]; then\n  printf '{{\"state\":\"running\",\"owned\":true}}\\n'\n  exit 0\nfi\nif [ \"$1\" = \"service\" ] && [ \"$2\" = \"install\" ]; then\n  printf '{{\"status\":\"unchanged\"}}\\n'\nfi\n",
                receipt.display()
            ),
        )
        .unwrap();
        let mut permissions = fs::metadata(&cli).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&cli, permissions).unwrap();

        let refreshed = sync_managed_web_service_after_upgrade(&home);

        assert!(refreshed);
        assert_eq!(
            fs::read_to_string(&receipt).unwrap().trim(),
            format!(
                "service status --home {} --json\nservice install --home {} --confirm --json\nservice restart --home {}",
                PathBuf::from(&home).display(),
                PathBuf::from(&home).display(),
                PathBuf::from(&home).display(),
            ),
        );
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn embedded_runtime_upgrade_does_not_restart_when_service_install_fails() {
        let home = scratch("service-install-fails");
        let bin = home.join("bin");
        let cli = bin.join("molis-work");
        let receipt = home.join("called.txt");
        fs::create_dir_all(&bin).unwrap();
        fs::write(
            &cli,
            format!(
                "#!/bin/sh\nprintf '%s\\n' \"$*\" >> '{}'\nif [ \"$1\" = \"service\" ] && [ \"$2\" = \"status\" ]; then\n  printf '{{\"state\":\"needs_repair\",\"owned\":true}}\\n'\n  exit 0\nfi\nexit 1\n",
                receipt.display()
            ),
        )
        .unwrap();
        let mut permissions = fs::metadata(&cli).unwrap().permissions();
        permissions.set_mode(0o755);
        fs::set_permissions(&cli, permissions).unwrap();

        assert!(!sync_managed_web_service_after_upgrade(&home));
        assert_eq!(
            fs::read_to_string(&receipt).unwrap().trim(),
            format!(
                "service status --home {} --json\nservice install --home {} --confirm --json",
                PathBuf::from(&home).display(),
                PathBuf::from(&home).display(),
            ),
        );
        fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn embedded_runtime_upgrade_never_installs_launch_agent_when_absent_or_unowned() {
        for (label, json) in [
            ("absent", r#"{"state":"absent","owned":false}"#),
            ("conflict", r#"{"state":"conflict","owned":false}"#),
            ("stopped", r#"{"state":"stopped","owned":true}"#),
            ("unsupported", r#"{"state":"unsupported","owned":false}"#),
        ] {
            let home = scratch(&format!("service-skip-{label}"));
            let bin = home.join("bin");
            let cli = bin.join("molis-work");
            let receipt = home.join("called.txt");
            fs::create_dir_all(&bin).unwrap();
            fs::write(
                &cli,
                format!(
                    "#!/bin/sh\nprintf '%s\\n' \"$*\" >> '{}'\nprintf '%s\\n' '{}'\n",
                    receipt.display(),
                    json,
                ),
            )
            .unwrap();
            let mut permissions = fs::metadata(&cli).unwrap().permissions();
            permissions.set_mode(0o755);
            fs::set_permissions(&cli, permissions).unwrap();

            assert!(
                !sync_managed_web_service_after_upgrade(&home),
                "must not install or restart LaunchAgent for state {label}"
            );
            assert_eq!(
                fs::read_to_string(&receipt).unwrap().trim(),
                format!("service status --home {} --json", home.display()),
            );
            fs::remove_dir_all(home).unwrap();
        }
    }
}

#[cfg(test)]
mod start_wait_tests {
    use super::{wait_for_web, Wait};
    use crate::web_identity::Health;
    use std::cell::Cell;
    use std::time::{Duration, Instant};

    const READY: &str = r#"{"status":"ok","desktop_tui":true}"#;
    fn waited(mut says: impl FnMut(Duration) -> Option<Health>) -> (Wait, Duration) {
        let start = Instant::now();
        let clock = Cell::new(start);
        let wait = wait_for_web(
            |_| says(clock.get() - start).map(|health| (4173, health)),
            || clock.get(),
            |pause| clock.set(clock.get() + pause),
            || false,
            || true,
        );
        (wait, clock.get() - start)
    }

    fn ready() -> Option<Health> {
        Some(serde_json::from_str(READY).unwrap())
    }

    #[test]
    fn a_query_straddling_the_deadline_cannot_adopt_a_port() {
        let start = Instant::now();
        let clock = Cell::new(start);
        for (overrun, expected) in [
            (-1, Wait::Ready(4174, None)),
            (0, Wait::TimedOut),
            (60, Wait::TimedOut),
        ] {
            clock.set(start);
            let result = wait_for_web(
                |deadline| {
                    assert_eq!(deadline, start + Duration::from_secs(20));
                    if deadline - clock.get() > super::PROBE_INTERVAL {
                        return None;
                    }
                    clock.set(start + Duration::from_millis((20_000 + overrun) as u64));
                    ready().map(|answer| (4174, answer))
                },
                || clock.get(),
                |pause| clock.set(clock.get() + pause),
                || false,
                || true,
            );
            assert_eq!(result, expected);
        }
    }

    #[test]
    fn a_successful_probe_cannot_win_over_exit_or_shutdown_during_io() {
        for (stopping, expected) in [(false, Wait::Exited), (true, Wait::Stopped)] {
            let answered = Cell::new(false);
            let result = wait_for_web(
                |_| {
                    answered.set(true);
                    ready().map(|answer| (4174, answer))
                },
                Instant::now,
                |_| panic!("should not pause"),
                || stopping && answered.get(),
                || !answered.get(),
            );
            assert_eq!(result, expected);
        }
    }

    #[test]
    fn a_slow_live_host_can_finish_before_the_resident_start_deadline() {
        assert_eq!(
            waited(|_| ready()),
            (Wait::Ready(4173, None), Duration::ZERO)
        );
        let at = Duration::from_secs(15);
        assert_eq!(
            waited(|elapsed| if elapsed >= at { ready() } else { None }),
            (Wait::Ready(4173, None), at)
        );
        let limit = Duration::from_secs(20);
        assert_eq!(waited(|_| None), (Wait::TimedOut, limit));
        assert_eq!(
            waited(|elapsed| if elapsed >= limit { ready() } else { None }),
            (Wait::TimedOut, limit)
        );
    }

    #[test]
    fn child_exit_is_not_a_timeout_and_shutdown_takes_precedence() {
        for (stopping, expected) in [(false, Wait::Exited), (true, Wait::Stopped)] {
            assert_eq!(
                wait_for_web(
                    |_| None,
                    Instant::now,
                    |_| panic!("no more polling after exit"),
                    || stopping,
                    || false,
                ),
                expected
            );
        }
    }
}

#[cfg(test)]
mod shutdown_tests {
    use super::{terminate_owned_web_child_with_budget, HOST_GRACEFUL_SHUTDOWN_BUDGET};
    use std::fs;
    use std::os::unix::process::{CommandExt, ExitStatusExt};
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    fn ready_marker(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!(
            "molis-work-shutdown-{label}-{}-{nanos}",
            std::process::id()
        ))
    }

    fn wait_for_marker(path: &Path) {
        let deadline = Instant::now() + Duration::from_secs(3);
        while !path.exists() && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(path.exists(), "child trap did not arm in time");
    }

    #[test]
    fn d8_native06_graceful_shutdown_waits_past_500ms_without_sigkill() {
        assert!(
            HOST_GRACEFUL_SHUTDOWN_BUDGET >= Duration::from_secs(12),
            "desktop shutdown wait must cover the Host's 12s graceful shutdown budget"
        );
        let marker = ready_marker("graceful");
        let mut child = Command::new("/bin/sh")
            .args([
                "-c",
                "trap 'sleep 0.7; exit 0' TERM; printf ready > \"$1\"; while :; do sleep 0.05; done",
                "sh",
            ])
            .arg(&marker)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .unwrap();
        wait_for_marker(&marker);
        let _ = fs::remove_file(&marker);

        let started = Instant::now();
        let status =
            terminate_owned_web_child_with_budget(&mut child, HOST_GRACEFUL_SHUTDOWN_BUDGET)
                .expect("child exit status");
        let elapsed = started.elapsed();

        assert!(
            status.success() && status.code() == Some(0),
            "healthy Host taking >500ms after SIGTERM must exit cleanly instead of SIGKILL (status={status:?})"
        );
        assert!(
            elapsed >= Duration::from_millis(600) && elapsed < Duration::from_secs(5),
            "unexpected shutdown duration: {elapsed:?}"
        );
    }

    #[test]
    fn d8_native06_sigkill_fallback_applies_only_after_budget_for_unresponsive_child() {
        let marker = ready_marker("stuck");
        let mut child = Command::new("/bin/sh")
            .args([
                "-c",
                "trap '' TERM; printf ready > \"$1\"; while :; do sleep 0.05; done",
                "sh",
            ])
            .arg(&marker)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .process_group(0)
            .spawn()
            .unwrap();
        wait_for_marker(&marker);
        let _ = fs::remove_file(&marker);

        let budget = Duration::from_millis(200);
        let started = Instant::now();
        let status =
            terminate_owned_web_child_with_budget(&mut child, budget).expect("child exit status");
        let elapsed = started.elapsed();

        assert_eq!(
            status.signal(),
            Some(9),
            "truly stuck process ignoring SIGTERM must be terminated by SIGKILL fallback"
        );
        assert!(
            elapsed >= Duration::from_millis(180),
            "SIGKILL must not fire before the graceful budget ({elapsed:?})"
        );
    }

    #[test]
    fn p1_27_c06_auto_install_and_sync_cli_commands_scrub_dangerous_env_vars() {
        let home = Path::new("/tmp/molis-c06-cli-home");
        // Set non-shared probe names simulating injected startup/secret env vars on the parent process.
        std::env::set_var("RUBYOPT", "-r/tmp/p1_27_evil.rb");
        std::env::set_var("PERL5OPT", "-Mp1_27_evil");
        std::env::set_var("NODE_OPTIONS", "--require=/tmp/p1_27_evil.js");
        std::env::set_var("LD_PRELOAD", "/tmp/p1_27_evil.so");
        std::env::set_var("MW_P1_27_CLI_SECRET", "top-secret");

        let output = super::scrubbed_cli_command(Path::new("/usr/bin/env"), home)
            .output()
            .expect("env subprocess succeeds");

        for name in [
            "RUBYOPT",
            "PERL5OPT",
            "NODE_OPTIONS",
            "LD_PRELOAD",
            "MW_P1_27_CLI_SECRET",
        ] {
            std::env::remove_var(name);
        }

        assert!(output.status.success());
        let seen: std::collections::BTreeMap<String, String> = String::from_utf8(output.stdout)
            .unwrap()
            .lines()
            .filter_map(|line| line.split_once('='))
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        assert_eq!(
            seen.get("MOLIS_WORK_HOME").map(String::as_str),
            Some("/tmp/molis-c06-cli-home")
        );
        for forbidden in [
            "RUBYOPT",
            "PERL5OPT",
            "NODE_OPTIONS",
            "LD_PRELOAD",
            "DYLD_INSERT_LIBRARIES",
            "MW_P1_27_CLI_SECRET",
        ] {
            assert!(
                !seen.contains_key(forbidden),
                "scrubbed_cli_command must drop {forbidden}"
            );
        }
        if let Some(path_value) = seen.get("PATH") {
            for segment in path_value.split(':') {
                assert!(
                    segment.starts_with('/'),
                    "scrubbed PATH must contain only absolute entries, got {segment:?}"
                );
            }
        }
    }
}
