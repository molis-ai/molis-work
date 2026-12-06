use crate::error::{ApiResult, Failure, require};
use crate::validation::string;
use serde_json::{Value, json};
use worker::*;

pub(crate) fn event(row: &Value) -> ApiResult<Value> {
    Ok(
        json!({"operationId":row["operation"],"key":row["key"],"base":row["base"],"value":serde_json::from_str::<Value>(row["value"].as_str().ok_or(Failure(503,"INVALID_STORAGE"))?)?,"attachments":serde_json::from_str::<Value>(row["attachments"].as_str().ok_or(Failure(503,"INVALID_STORAGE"))?)?,"revision":row["revision"]}),
    )
}

const ITEM_BYTES: usize = 530_000;

/// Policy, history, trash and blob reserve/complete bodies: read as a bounded stream.
pub(crate) async fn body(req: &mut Request) -> ApiResult<Value> {
    Ok(serde_json::from_slice(
        &crate::http::bounded_body(req, ITEM_BYTES).await?,
    )?)
}

const BATCH_BYTES: usize = 2 * 1024 * 1024;

pub(super) async fn changes_body(req: &mut Request) -> ApiResult<Value> {
    let bytes = crate::http::bounded_body(req, BATCH_BYTES).await?;
    let input: Value = serde_json::from_slice(&bytes)?;
    require(
        input.get("changes").is_some() || bytes.len() <= ITEM_BYTES,
        413,
        "ITEM_TOO_LARGE",
    )?;
    Ok(input)
}

pub(crate) fn digest_field<'a>(value: &'a Value, field: &str) -> ApiResult<&'a str> {
    let text = string(value, field, 64)?;
    require(
        text.len() == 64
            && text
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        400,
        "INVALID_DIGEST",
    )?;
    Ok(text)
}
