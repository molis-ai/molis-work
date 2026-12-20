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
/// (3C #1 / 3C #15): credentials, identity/authority spoofing, and personal-asset/memory refs.
const SENSITIVE_KEY_EXACT: &[&str] = &[
    "accesstoken",
    "refreshtoken",
    "idtoken",
    "sessiontoken",
    "authtoken",
    "apikey",
    "clientsecret",
    "secretkey",
    "privatekey",
    "password",
    "passwd",
    "token",
    "secret",
    "authorization",
    "authheader",
    "cookie",
    "setcookie",
    "bearer",
    "credential",
    "credentials",
    "secretref",
    "passcode",
    "otp",
    "codeverifier",
    "operationproof",
    "resetproof",
    "newidentityproof",
    "verificationproof",
    "initiatorproof",
    "refreshproof",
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
    "apikey",
    "clientsecret",
    "secretkey",
    "privatekey",
    "password",
    "authorization",
];

const SENSITIVE_KEY_TOKENS: &[&str] = &[
    "token",
    "secret",
    "password",
    "passwd",
    "authorization",
    "privatekey",
    "clientsecret",
    "apikey",
    "credential",
    "credentials",
    "cookie",
    "bearer",
    "passcode",
    "otp",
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
    if SENSITIVE_KEY_EXACT.contains(&compact.as_str()) || compact.ends_with("proof") {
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
        ] {
            assert_eq!(
                reject_sensitive_fields(&bad, allowed),
                Err(Failure(400, "INVALID_FIELDS"))
            );
        }
    }
}
