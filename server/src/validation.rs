use crate::error::{ApiResult, Failure, require};
use serde_json::Value;

pub(crate) fn fields(v: &Value, allowed: &[&str]) -> ApiResult<()> {
    let object = v.as_object().ok_or(Failure(400, "INVALID_OBJECT"))?;
    require(
        object.len() == allowed.len() && allowed.iter().all(|key| object.contains_key(*key)),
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
