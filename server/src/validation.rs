use crate::error::{ApiResult, Failure, require};
use serde_json::Value;

/// Postel tolerant object validation: verifies `v` is a JSON object containing every
/// required key while ignoring unknown extra keys added by newer clients (P1-09 / native-01).
pub(crate) fn fields(v: &Value, required: &[&str]) -> ApiResult<()> {
    let object = v.as_object().ok_or(Failure(400, "INVALID_OBJECT"))?;
    require(
        required.iter().all(|key| object.contains_key(*key)),
        400,
        "INVALID_FIELDS",
    )
}
pub(crate) fn string<'a>(v: &'a Value, key: &str, max: usize) -> ApiResult<&'a str> {
    let s = v[key].as_str().ok_or(Failure(400, "INVALID_FIELD"))?;
    require(
        !s.is_empty() && s.len() <= max && s.trim() == s,
        400,
        "INVALID_FIELD",
    )?;
    Ok(s)
}
pub(crate) fn integer(v: &Value, key: &str) -> ApiResult<i64> {
    let n = v[key].as_i64().ok_or(Failure(400, "INVALID_NUMBER"))?;
    require(
        (0..=9_007_199_254_740_991).contains(&n),
        400,
        "INVALID_NUMBER",
    )?;
    Ok(n)
}

/// Exact normalized keys denied as unknown extra fields across cloud team DTO boundaries
/// (C-02 / Decision 90 / 3C #1 / 3C #15): mirrors `SENSITIVE_CREDENTIAL_KEY_EXACT` +
/// `SENSITIVE_TEAM_KEY_EXACT` in `packages/contracts/src/platform/sensitive-keys.ts` and
/// `tests/fixtures/sensitive-keys.json`.
const SENSITIVE_KEY_EXACT: &[&str] = &[
    "accesstoken",
    "accesstokens",
    "refreshtoken",
    "refreshtokens",
    "idtoken",
    "idtokens",
    "sessiontoken",
    "sessiontokens",
    "authtoken",
    "authtokens",
    "csrftoken",
    "csrftokens",
    "xsrftoken",
    "xsrftokens",
    "apikey",
    "apikeys",
    "clientsecret",
    "clientsecrets",
    "secretkey",
    "secretkeys",
    "privatekey",
    "privatekeys",
    "sshkey",
    "sshkeys",
    "signingkey",
    "signingkeys",
    "encryptionkey",
    "encryptionkeys",
    "masterkey",
    "masterkeys",
    "sessionid",
    "sessionids",
    "password",
    "passwords",
    "passwd",
    "token",
    "tokens",
    "secret",
    "secrets",
    "authorization",
    "authheader",
    "authheaders",
    "cookie",
    "cookies",
    "setcookie",
    "bearer",
    "bearers",
    "credential",
    "credentials",
    "secretref",
    "secretrefs",
    "jwt",
    "jwts",
    "operationproof",
    "resetproof",
    "newidentityproof",
    "verificationproof",
    "initiatorproof",
    "refreshproof",
    "codeverifier",
    "codeverifiers",
    "passcode",
    "passcodes",
    "otp",
    "otps",
    "xauthtoken",
    "xapikey",
    // Identity / authority spoofing & attachment keys
    "userid",
    "actoruserid",
    "owneruserid",
    "subjectuserid",
    "publisheruserid",
    "reviewedby",
    "createdby",
    "updatedby",
    "changedby",
    "tenantid",
    "spaceid",
    "role",
    "myrole",
    "grants",
    "permissions",
    "attachments",
    // Personal memory / local-asset reference keys
    "personalmemory",
    "personalmemoryref",
    "personalmemoryrefs",
    "memory",
    "memoryref",
    "memoryrefs",
    "personalasset",
    "personalkey",
    "directorygrant",
    "localdirectorygrant",
    "externalsession",
    "directory",
    "localpath",
    "filepath",
    "appearance",
    "promptoverrides",
    "blueprints",
    "judgmentrules",
    "personsettings",
    "shelf",
    "sourceref",
    "sourcerefs",
];

const SENSITIVE_KEY_SUBSTRINGS: &[&str] = &[
    "accesstoken",
    "refreshtoken",
    "idtoken",
    "sessiontoken",
    "authtoken",
    "csrftoken",
    "xsrftoken",
    "apikey",
    "clientsecret",
    "secretkey",
    "privatekey",
    "sshkey",
    "signingkey",
    "encryptionkey",
    "masterkey",
    "sessionid",
    "password",
    "authorization",
];

const SENSITIVE_KEY_TOKENS: &[&str] = &[
    "token",
    "tokens",
    "secret",
    "secrets",
    "password",
    "passwords",
    "passwd",
    "authorization",
    "privatekey",
    "clientsecret",
    "apikey",
    "sshkey",
    "signingkey",
    "credential",
    "credentials",
    "cookie",
    "cookies",
    "bearer",
    "bearers",
    "passcode",
    "passcodes",
    "otp",
    "otps",
    "jwt",
    "jwts",
    "proof",
    "proofs",
];

fn key_tokens(key: &str) -> Vec<String> {
    let mut out = String::with_capacity(key.len() + 4);
    let chars: Vec<char> = key.chars().collect();
    for (i, &c) in chars.iter().enumerate() {
        if c.is_ascii_uppercase() && i > 0 {
            let prev = chars[i - 1];
            let next = chars.get(i + 1).copied();
            if prev.is_ascii_lowercase()
                || prev.is_ascii_digit()
                || (prev.is_ascii_uppercase() && next.is_some_and(|n| n.is_ascii_lowercase()))
            {
                out.push(' ');
            }
        }
        out.push(c.to_ascii_lowercase());
    }
    out.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

pub(crate) fn is_sensitive_unknown_key(key: &str) -> bool {
    let compact: String = key
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    if SENSITIVE_KEY_EXACT.contains(&compact.as_str())
        || compact.ends_with("proof")
        || compact.ends_with("proofs")
    {
        return true;
    }
    if SENSITIVE_KEY_SUBSTRINGS
        .iter()
        .any(|needle| compact.contains(needle))
    {
        return true;
    }
    key_tokens(key)
        .iter()
        .any(|token| SENSITIVE_KEY_TOKENS.contains(&token.as_str()))
}

fn contains_sensitive_key(value: &Value, depth: usize) -> bool {
    if depth > 100 {
        // R8: L5 physical recursion bound matching sync-journal depth cap.
        return true;
    }
    match value {
        Value::Object(map) => map
            .iter()
            .any(|(k, v)| is_sensitive_unknown_key(k) || contains_sensitive_key(v, depth + 1)),
        Value::Array(items) => items
            .iter()
            .any(|item| contains_sensitive_key(item, depth + 1)),
        _ => false,
    }
}

pub(crate) fn has_only_safe_unknown_fields(v: &Value, allowed: &[&str]) -> bool {
    let Some(object) = v.as_object() else {
        return false;
    };
    object.iter().all(|(key, value)| {
        allowed.contains(&key.as_str())
            || (!is_sensitive_unknown_key(key) && !contains_sensitive_key(value, 0))
    })
}

pub(crate) fn reject_sensitive_fields(v: &Value, allowed: &[&str]) -> ApiResult<()> {
    require(
        has_only_safe_unknown_fields(v, allowed),
        400,
        "INVALID_FIELDS",
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn fields_accepts_extra_unknown_keys_and_rejects_missing_required_or_non_object() {
        assert_eq!(
            fields(
                &json!({"namespace": "ns", "policyRevision": 1, "mutation": {}, "attachments": []}),
                &["namespace", "policyRevision", "mutation", "attachments"],
            ),
            Ok(())
        );
        assert_eq!(
            fields(
                &json!({
                    "namespace": "ns",
                    "policyRevision": 1,
                    "mutation": {"operationId": "op", "key": "k", "base": 0, "value": {}, "futureFlag": true},
                    "attachments": [],
                    "clientHint": "v2"
                }),
                &["namespace", "policyRevision", "mutation", "attachments"],
            ),
            Ok(())
        );
        assert_eq!(fields(&json!({"futureMaintenanceOption": 1}), &[]), Ok(()));
        assert_eq!(
            fields(
                &json!({"namespace": "ns", "policyRevision": 1, "attachments": []}),
                &["namespace", "policyRevision", "mutation", "attachments"],
            ),
            Err(Failure(400, "INVALID_FIELDS"))
        );
        assert_eq!(
            fields(&json!([]), &["namespace"]),
            Err(Failure(400, "INVALID_OBJECT"))
        );
    }

    #[test]
    fn sensitive_unknown_fields_are_rejected_while_ordinary_extra_keys_pass() {
        let allowed = &["teamId", "clientId", "text", "confirmed"];
        assert_eq!(
            reject_sensitive_fields(
                &json!({"teamId": "t", "clientId": "c", "text": "ok", "confirmed": true, "futureFlag": true}),
                allowed,
            ),
            Ok(())
        );
        for bad in [
            json!({"teamId": "t", "accessToken": "x"}),
            json!({"teamId": "t", "api_key": "x"}),
            json!({"teamId": "t", "userId": "victim"}),
            json!({"teamId": "t", "personal_memory": "ref"}),
            json!({"teamId": "t", "nested": {"client_secret": "x"}}),
            json!({"teamId": "t", "secrets": ["x"]}),
            json!({"teamId": "t", "tokens": ["x"]}),
            json!({"teamId": "t", "cookies": ["x"]}),
            json!({"teamId": "t", "authTokens": ["x"]}),
            json!({"teamId": "t", "userSecrets": ["x"]}),
            json!({"teamId": "t", "passcodes": ["x"]}),
            json!({"teamId": "t", "proofs": ["x"]}),
            json!({"teamId": "t", "jwt": "x"}),
            json!({"teamId": "t", "sshKey": "x"}),
            json!({"teamId": "t", "signingKey": "x"}),
        ] {
            assert_eq!(
                reject_sensitive_fields(&bad, allowed),
                Err(Failure(400, "INVALID_FIELDS"))
            );
        }
    }

    #[test]
    fn shared_sensitive_keys_fixture_stays_aligned_with_ts_ssot() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../tests/fixtures/sensitive-keys.json"))
                .expect("sensitive-keys.json must be valid JSON");
        let str_list = |name: &str| -> Vec<&str> {
            fixture[name]
                .as_array()
                .expect("fixture field must be an array")
                .iter()
                .map(|item| item.as_str().expect("fixture item must be a string"))
                .collect()
        };
        let mut expected_exact = str_list("credential_exact");
        expected_exact.extend(str_list("team_exact"));
        assert_eq!(
            SENSITIVE_KEY_EXACT,
            expected_exact.as_slice(),
            "SENSITIVE_KEY_EXACT must match TS SSOT entry for entry"
        );
        assert_eq!(
            SENSITIVE_KEY_SUBSTRINGS,
            str_list("credential_substrings").as_slice(),
            "SENSITIVE_KEY_SUBSTRINGS must match TS SSOT entry for entry"
        );
        assert_eq!(
            SENSITIVE_KEY_TOKENS,
            str_list("credential_tokens").as_slice(),
            "SENSITIVE_KEY_TOKENS must match TS SSOT entry for entry"
        );
        for key in str_list("credential_sensitive")
            .into_iter()
            .chain(str_list("team_only_sensitive"))
        {
            assert!(
                is_sensitive_unknown_key(key),
                "shared fixture sensitive key must match: {key}"
            );
        }
        for key in str_list("allowed") {
            assert!(
                !is_sensitive_unknown_key(key),
                "shared fixture allowed key must not match: {key}"
            );
        }

        // Depth cap parity: 100 nested objects pass, 101 fails closed.
        let mut ok_nested = json!("leaf");
        for _ in 0..100 {
            ok_nested = json!({"future": ok_nested});
        }
        assert!(!contains_sensitive_key(&ok_nested, 0));

        let too_deep = json!({"future": ok_nested});
        assert!(contains_sensitive_key(&too_deep, 0));
    }
}
