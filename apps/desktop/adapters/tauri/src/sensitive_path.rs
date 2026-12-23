//! Single native sensitive-path predicate (C-03, P1-19 / native-02).
//!
//! Aligned 1:1 with the TypeScript SSOT (`packages/contracts/src/platform/credential-paths.ts`)
//! and verified against the shared fixture `tests/fixtures/credential-paths.json`.

use std::path::Path;

/// Mirrors `CREDENTIAL_PATH_NAMES` in `packages/contracts/src/platform/credential-paths.ts`.
/// An entry with `/` is a run of whole, adjacent segments.
pub(crate) const CREDENTIAL_PATH_NAMES: [&str; 24] = [
    ".env",
    ".npmrc",
    ".netrc",
    ".git-credentials",
    ".pypirc",
    ".pgpass",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "id_dsa",
    ".pem",
    ".p12",
    ".pfx",
    ".aws",
    ".ssh",
    ".key",
    ".gnupg",
    ".azure",
    ".vault-token",
    ".terraform.d",
    ".config/gcloud",
    ".config/git/credentials",
    ".cargo/credentials",
    ".cargo/credentials.toml",
];

const ENV_TEMPLATE_SUFFIXES: [&str; 3] = [".example", ".sample", ".template"];
const PUBLIC_PEM_NAMES: [&str; 4] = ["cert.pem", "ca.pem", "chain.pem", "fullchain.pem"];

/// Why a canonical filesystem path is considered sensitive on the native desktop boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum SensitivePathReason {
    /// Inside the Molis Work Home directory (control tokens, SQLite databases, native session).
    MolisHome,
    /// Matches a C-03 credential path (`is_credential_path` or `.gnupg`).
    Credential,
}

/// Exact Rust mirror of `isCredentialPath` in `packages/contracts/src/platform/credential-paths.ts`.
pub(crate) fn is_credential_path(path: &str) -> bool {
    let mut normalized = path.trim().replace('\\', "/");
    if let Some(rest) = normalized.strip_prefix("./") {
        normalized = rest.to_string();
    }
    let parts: Vec<String> = normalized
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .map(str::to_lowercase)
        .collect();
    let joined = format!("/{}/", parts.join("/"));
    CREDENTIAL_PATH_NAMES
        .iter()
        .any(|entry| entry.contains('/') && joined.contains(&format!("/{entry}/")))
        || parts.iter().any(|part| {
            if part.starts_with(".env.") {
                return !ENV_TEMPLATE_SUFFIXES
                    .iter()
                    .any(|suffix| part.ends_with(suffix));
            }
            if part.ends_with(".pem") {
                return !PUBLIC_PEM_NAMES.contains(&part.as_str()) && !part.contains("pub");
            }
            part.ends_with(".env")
                || part.ends_with(".p12")
                || part.ends_with(".pfx")
                || part.ends_with(".key")
                || CREDENTIAL_PATH_NAMES.contains(&part.as_str())
        })
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn path_starts_with_case_insensitive(path: &Path, prefix: &Path) -> bool {
    let mut path_components = path.components();
    for prefix_component in prefix.components() {
        let Some(path_component) = path_components.next() else {
            return false;
        };
        match (
            path_component.as_os_str().to_str(),
            prefix_component.as_os_str().to_str(),
        ) {
            (Some(a), Some(b)) if a.eq_ignore_ascii_case(b) => {}
            _ if path_component == prefix_component => {}
            _ => return false,
        }
    }
    true
}

fn path_starts_with(path: &Path, prefix: &Path) -> bool {
    if path.starts_with(prefix) {
        return true;
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        path_starts_with_case_insensitive(path, prefix)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    false
}

/// Rejects any path inside the Molis Work Home directory (or a `.molis-work` directory segment).
pub(crate) fn is_blocked_home_path(canonical: &Path, molis_home: &Path) -> bool {
    if path_starts_with(canonical, molis_home) {
        return true;
    }
    if molis_home
        .canonicalize()
        .ok()
        .is_some_and(|real_home| path_starts_with(canonical, &real_home))
    {
        return true;
    }
    canonical.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|name| name.eq_ignore_ascii_case(".molis-work"))
    })
}

/// Classifies a canonical path under C-03: Molis Work Home takes precedence over credential paths.
pub(crate) fn sensitive_path_reason(
    canonical: &Path,
    molis_home: &Path,
) -> Option<SensitivePathReason> {
    if is_blocked_home_path(canonical, molis_home) {
        return Some(SensitivePathReason::MolisHome);
    }
    let has_gnupg = canonical.components().any(|component| {
        component
            .as_os_str()
            .to_str()
            .is_some_and(|name| name.eq_ignore_ascii_case(".gnupg"))
    });
    if has_gnupg || is_credential_path(&canonical.to_string_lossy()) {
        return Some(SensitivePathReason::Credential);
    }
    None
}

/// Returns `true` when `canonical` is either inside Molis Home or matches a C-03 credential path.
pub(crate) fn is_sensitive_path(canonical: &Path, molis_home: &Path) -> bool {
    sensitive_path_reason(canonical, molis_home).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct CredentialPathsFixture {
        credential_path_names: Vec<String>,
        sensitive: Vec<String>,
        allowed: Vec<String>,
    }

    #[test]
    fn c03_sensitive_path_matches_shared_typescript_fixture() {
        let fixture: CredentialPathsFixture = serde_json::from_str(include_str!(
            "../../../../../tests/fixtures/credential-paths.json"
        ))
        .expect("shared credential-paths.json fixture must parse");

        assert_eq!(
            CREDENTIAL_PATH_NAMES
                .iter()
                .map(|s| (*s).to_string())
                .collect::<Vec<_>>(),
            fixture.credential_path_names,
            "CREDENTIAL_PATH_NAMES must match TS SSOT entry for entry"
        );
        for path in &fixture.sensitive {
            assert!(
                is_credential_path(path),
                "shared fixture sensitive path must match: {path}"
            );
        }
        for path in &fixture.allowed {
            assert!(
                !is_credential_path(path),
                "shared fixture allowed path must not match: {path}"
            );
        }
    }

    #[test]
    fn c03_sensitive_path_reason_distinguishes_molis_home_and_credentials() {
        let molis_home = Path::new("/Users/tester/molis-data");
        assert_eq!(
            sensitive_path_reason(
                Path::new("/Users/tester/molis-data/config/web-control-token"),
                molis_home
            ),
            Some(SensitivePathReason::MolisHome)
        );
        assert_eq!(
            sensitive_path_reason(Path::new("/Users/tester/.molis-work/home.db"), molis_home),
            Some(SensitivePathReason::MolisHome)
        );
        assert_eq!(
            sensitive_path_reason(Path::new("/Users/tester/.ssh/id_rsa"), molis_home),
            Some(SensitivePathReason::Credential)
        );
        assert_eq!(
            sensitive_path_reason(Path::new("/Users/tester/.gnupg/secring.gpg"), molis_home),
            Some(SensitivePathReason::Credential)
        );
        assert_eq!(
            sensitive_path_reason(Path::new("/Users/tester/app/.env"), molis_home),
            Some(SensitivePathReason::Credential)
        );
        assert_eq!(
            sensitive_path_reason(Path::new("/Users/tester/app/.env.example"), molis_home),
            None
        );
        assert_eq!(
            sensitive_path_reason(Path::new("/Users/tester/Documents/notes.md"), molis_home),
            None
        );
        assert_eq!(
            sensitive_path_reason(
                Path::new("/Users/tester/backup/.gnupg/trustdb.gpg"),
                molis_home
            ),
            Some(SensitivePathReason::Credential)
        );
        #[cfg(any(target_os = "macos", target_os = "windows"))]
        assert!(is_blocked_home_path(
            Path::new("/Users/Tester/MOLIS-DATA/config/web-control-token"),
            molis_home
        ));
    }
}
