use crate::error::{ApiResult, Failure};
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::{D1Database, D1PreparedStatement, Env, js_sys::Reflect};

pub(super) const READ: &str = "SELECT used_bytes FROM sync_usage WHERE space=?";

/// Account capacity used when the operator binding `SYNC_QUOTA_BYTES` is absent. This is the
/// only place it is written. User decision 2026-12-05 (batch 113, BLIND-11): keep a fallback
/// value in code; the binding overrides it.
const DEFAULT_QUOTA_BYTES: i64 = 100_000_000;

/// Account capacity: the operator binding when present, otherwise `DEFAULT_QUOTA_BYTES`.
/// Only an undefined binding takes the fallback. A binding that is present but is not a string
/// holding a non-negative safe integer (a JSON number or object var included) fails closed.
pub(super) fn limit(env: &Env) -> ApiResult<i64> {
    let binding = Reflect::get(env.as_ref(), &JsValue::from_str("SYNC_QUOTA_BYTES"))
        .map_err(|_| Failure(503, "SYNC_INVALID_QUOTA"))?;
    if binding.is_undefined() {
        return parse_limit(None);
    }
    parse_limit(Some(binding.as_string().as_deref()))
}

/// `None`: no binding. `Some(None)`: a binding that is not a string.
fn parse_limit(value: Option<Option<&str>>) -> ApiResult<i64> {
    let Some(text) = value else {
        return Ok(DEFAULT_QUOTA_BYTES);
    };
    text.and_then(|text| text.parse::<i64>().ok())
        .filter(|n| (0..=9_007_199_254_740_991).contains(n))
        .ok_or(Failure(503, "SYNC_INVALID_QUOTA"))
}

/// Publish the current capacity for this space in the same D1 transaction as a charged
/// write, so the admission triggers compare against it. Unchanged values write nothing.
pub(super) fn prepare_publish(
    db: &D1Database,
    space: &str,
    limit: i64,
) -> ApiResult<D1PreparedStatement> {
    Ok(db
        .prepare("INSERT INTO sync_quota(space,limit_bytes) VALUES(?1,?2) ON CONFLICT(space) DO UPDATE SET limit_bytes=excluded.limit_bytes WHERE limit_bytes<>excluded.limit_bytes")
        .bind(&[space.into(), JsValue::from_f64(limit as f64)])?)
}

pub(crate) async fn read(db: &D1Database, space: &str, limit: i64) -> ApiResult<Value> {
    let row = db
        .prepare(READ)
        .bind(&[space.into()])?
        .first::<Value>(None)
        .await?;
    decode(row.as_ref(), limit)
}

pub(super) fn decode(row: Option<&Value>, limit: i64) -> ApiResult<Value> {
    let used = match row {
        Some(row) => row["used_bytes"]
            .as_i64()
            .filter(|n| *n >= 0)
            .ok_or(Failure(503, "INVALID_STORAGE"))?,
        None => 0,
    };
    Ok(json!({"limitBytes":limit,"usedBytes":used}))
}

/// On-demand accounting only. Idle round summaries never scan event or blob references.
pub(crate) async fn breakdown(db: &D1Database, space: &str) -> ApiResult<Value> {
    let space = wasm_bindgen::JsValue::from_str(space);
    let row = db
        .prepare(
            "WITH events AS NOT MATERIALIZED (
            SELECT e.revision,e.content_bytes,CASE
                WHEN e.revision=h.revision AND h.deleted_at IS NULL THEN 3
                WHEN h.deleted_at IS NOT NULL THEN 2
                ELSE 1 END AS category
            FROM sync_events e LEFT JOIN sync_heads h
              ON h.space=e.space AND h.namespace=e.namespace AND h.key=e.key
            WHERE e.space=?1
        ), billed AS (
            SELECT content_bytes AS bytes,category FROM events
            UNION ALL
            SELECT b.size,COALESCE((
                SELECT MAX(e.category) FROM sync_event_blobs ref
                CROSS JOIN events e ON e.revision=ref.revision
                WHERE ref.space=b.space AND ref.digest=b.digest
            ),0) FROM sync_blobs b WHERE b.space=?1
        )
        SELECT COALESCE((SELECT used_bytes FROM sync_usage WHERE space=?1),0) AS usedBytes,
               COALESCE(SUM(CASE WHEN category=3 THEN bytes END),0) AS currentBytes,
               COALESCE(SUM(CASE WHEN category=2 THEN bytes END),0) AS trashBytes,
               COALESCE(SUM(CASE WHEN category=1 THEN bytes END),0) AS historyBytes,
               COALESCE(SUM(CASE WHEN category=0 THEN bytes END),0) AS reservedAttachmentBytes
        FROM billed",
        )
        .bind(&[space])?
        .first::<Value>(None)
        .await?
        .ok_or(Failure(503, "INVALID_STORAGE"))?;
    Ok(row)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binding_overrides_the_fallback_and_an_invalid_binding_fails_closed() {
        assert_eq!(parse_limit(None), Ok(DEFAULT_QUOTA_BYTES));
        assert_eq!(parse_limit(Some(Some("250000000"))), Ok(250_000_000));
        assert_eq!(parse_limit(Some(Some("0"))), Ok(0));
        let present = [
            None,
            Some(""),
            Some("-1"),
            Some("1e8"),
            Some("9007199254740992"),
        ];
        for value in present.map(Some) {
            assert_eq!(parse_limit(value), Err(Failure(503, "SYNC_INVALID_QUOTA")));
        }
    }
}
