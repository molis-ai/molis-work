use crate::error::{ApiResult, Failure};
use serde_json::{Value, json};
use worker::D1Database;

pub(super) const READ: &str = "SELECT used_bytes FROM sync_usage WHERE space=?";

pub(crate) async fn read(db: &D1Database, space: &str) -> ApiResult<Value> {
    let row = db
        .prepare(READ)
        .bind(&[space.into()])?
        .first::<Value>(None)
        .await?;
    decode(row.as_ref())
}

pub(super) fn decode(row: Option<&Value>) -> ApiResult<Value> {
    let used = match row {
        Some(row) => row["used_bytes"]
            .as_i64()
            .filter(|n| *n >= 0)
            .ok_or(Failure(503, "INVALID_STORAGE"))?,
        None => 0,
    };
    Ok(json!({"limitBytes":100000000,"usedBytes":used}))
}

/// On-demand accounting only. Idle round summaries never scan event or blob references.
pub(crate) async fn breakdown(db: &D1Database, space: &str) -> ApiResult<Value> {
    let space = wasm_bindgen::JsValue::from_str(space);
    let row = db
        .prepare(
            "WITH events AS (
            SELECT e.content_bytes,e.attachments,CASE
                WHEN e.revision=h.revision AND h.deleted_at IS NULL THEN 3
                WHEN h.deleted_at IS NOT NULL THEN 2
                ELSE 1 END AS category
            FROM sync_events e LEFT JOIN sync_heads h
              ON h.space=e.space AND h.namespace=e.namespace AND h.key=e.key
            WHERE e.space=?1
        ), references_by_digest AS (
            SELECT json_extract(ref.value,'$.digest') AS digest,MAX(events.category) AS category
            FROM events,json_each(events.attachments) ref GROUP BY 1
        ), billed AS (
            SELECT content_bytes AS bytes,category FROM events
            UNION ALL
            SELECT b.size,COALESCE(r.category,0) FROM sync_blobs b
            LEFT JOIN references_by_digest r ON r.digest=b.digest WHERE b.space=?1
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
