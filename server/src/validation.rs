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
}
