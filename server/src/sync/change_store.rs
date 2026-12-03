use super::changes::{MAX_PAGE_BYTES, MAX_PAGE_EVENTS};
use super::mutation::Mutation;
use crate::error::{ApiResult, require};
use crate::validation::integer;
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::D1Database;

pub(super) async fn page(
    db: &D1Database,
    space: &str,
    namespace: &str,
    after: i64,
) -> ApiResult<Vec<Value>> {
    // Keep the selection guard in the read itself. Use a cumulative size estimate to avoid
    // transferring a full page of large events out of D1 just to discard most of them.
    let rows = db.prepare(
        "WITH candidates AS (
            SELECT revision,operation,key,base,value,attachments FROM sync_events
            WHERE space=? AND namespace=? AND action<>'archive' AND revision>?
              AND EXISTS(SELECT 1 FROM sync_policy p,json_each(p.namespaces) n
                         WHERE p.space=sync_events.space AND n.value=sync_events.namespace)
            ORDER BY revision LIMIT ?
        ), sized AS (
            SELECT *, row_number() OVER (ORDER BY revision) AS position,
                sum(length(CAST(value AS BLOB))+length(CAST(attachments AS BLOB))
                  +length(CAST(json_quote(key) AS BLOB))+length(CAST(json_quote(operation) AS BLOB))
                  +128) OVER (ORDER BY revision) AS bytes
            FROM candidates
        )
        SELECT revision,operation,key,base,
               CASE WHEN position=1 OR (position<=? AND bytes<=?) THEN value END AS value,
               CASE WHEN position=1 OR (position<=? AND bytes<=?) THEN attachments END AS attachments
        FROM sized ORDER BY revision",
    )
    .bind(&[
        space.into(),
        namespace.into(),
        JsValue::from_f64(after as f64),
        JsValue::from_f64((MAX_PAGE_EVENTS + 1) as f64),
        JsValue::from_f64(MAX_PAGE_EVENTS as f64),
        JsValue::from_f64(MAX_PAGE_BYTES as f64),
        JsValue::from_f64(MAX_PAGE_EVENTS as f64),
        JsValue::from_f64(MAX_PAGE_BYTES as f64),
    ])?
    .all()
    .await?
    .results::<Value>()?;
    Ok(rows)
}

pub(super) async fn replay(
    db: &D1Database,
    space: &str,
    namespace: &str,
    operation: &str,
    fingerprint: &str,
) -> ApiResult<Option<i64>> {
    let previous = db
        .prepare(
            "SELECT fingerprint,revision FROM sync_receipts WHERE space=? AND namespace=? AND operation=?",
        )
        .bind(&[
            space.into(),
            namespace.into(),
            operation.into(),
        ])?
        .first::<Value>(None)
        .await?;
    if let Some(previous) = previous {
        require(
            previous["fingerprint"] == fingerprint,
            409,
            "IDEMPOTENCY_CONFLICT",
        )?;
        return Ok(Some(integer(&previous, "revision")?));
    }
    Ok(None)
}

pub(super) async fn restore_receipt(
    db: &D1Database,
    space: &str,
    namespace: &str,
    key: &str,
    operation: &str,
    revision: i64,
    source: Option<i64>,
) -> ApiResult<Option<Value>> {
    let source = json!(source);
    let previous = db.prepare("SELECT key,base,action,source_revision,revision FROM sync_receipts WHERE space=? AND namespace=? AND operation=?")
        .bind(&[space.into(), namespace.into(), operation.into()])?
        .first::<Value>(None).await?;
    if let Some(previous) = previous {
        require(
            previous["key"] == key
                && previous["base"] == revision
                && previous["action"] == "restore"
                && previous["source_revision"] == source,
            409,
            "IDEMPOTENCY_CONFLICT",
        )?;
        return Ok(Some(
            json!({"accepted":true,"revision":previous["revision"]}),
        ));
    }
    Ok(None)
}

// The event trigger atomically publishes the head, receipt and usage for this space.
pub(super) fn prepare_insert(
    db: &D1Database,
    space: &str,
    m: &Mutation<'_>,
) -> ApiResult<worker::D1PreparedStatement> {
    let statement = db.prepare("INSERT INTO sync_events(space,namespace,operation,key,base,value,attachments,policy_revision,fingerprint,action,source_revision) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
        .bind(&[
            space.into(),
            m.namespace.into(),
            m.operation.into(),
            m.key.into(),
            JsValue::from_f64(m.base as f64),
            m.payload.as_str().into(),
            m.attachments.as_str().into(),
            JsValue::from_f64(m.policy_revision as f64),
            m.fingerprint.as_str().into(),
            m.action.into(),
            m.source.map_or(JsValue::NULL, |r| JsValue::from_f64(r as f64)),
        ])?;
    Ok(statement)
}

/// Shorten intermediate continuous-edit retention to 24h and fold rapid middle drafts within a
/// 5-minute editing burst. Pinned conflict branches, deleted tombstones, and the burst baseline
/// keep full 30-day retention; receipts remain intact for idempotent replay.
pub(super) async fn fold_continuous_edit(
    db: &D1Database,
    space: &str,
    namespace: &str,
    key: &str,
    superseded: i64,
    current: i64,
) -> ApiResult<()> {
    let args = [
        space.into(),
        namespace.into(),
        key.into(),
        JsValue::from_f64(superseded as f64),
        JsValue::from_f64(current as f64),
    ];
    db.batch(vec![
        db.prepare(
            "UPDATE sync_version_retention
             SET retained_until = MIN(retained_until, (
               SELECT e.created_at + 86400000 FROM sync_events e
               WHERE e.space=?1 AND e.namespace=?2 AND e.key=?3 AND e.revision=?4
             ))
             WHERE space=?1 AND namespace=?2 AND key=?3 AND revision=?4
               AND NOT EXISTS(SELECT 1 FROM sync_history_pins p WHERE p.space=?1 AND p.namespace=?2 AND p.revision=?4)
               AND EXISTS(SELECT 1 FROM sync_heads h WHERE h.space=?1 AND h.namespace=?2 AND h.key=?3 AND h.revision=?5 AND h.deleted_at IS NULL)
               AND EXISTS(SELECT 1 FROM sync_events e WHERE e.space=?1 AND e.namespace=?2 AND e.key=?3 AND e.revision=?4 AND e.action='write' AND e.value<>'null' AND e.created_at>=unixepoch()*1000-86400000
                 AND EXISTS(SELECT 1 FROM sync_events older WHERE older.space=?1 AND older.namespace=?2 AND older.key=?3 AND older.revision<?4 AND older.action='write' AND older.value<>'null' AND older.created_at>=e.created_at-86400000))",
        )
        .bind(&args)?,
        db.prepare(
            "DELETE FROM sync_events
             WHERE space=?1 AND namespace=?2 AND key=?3 AND revision=?4
               AND action='write' AND value<>'null'
               AND created_at>=unixepoch()*1000-300000
               AND NOT EXISTS(SELECT 1 FROM sync_history_pins p WHERE p.space=?1 AND p.namespace=?2 AND p.revision=?4)
               AND EXISTS(SELECT 1 FROM sync_heads h WHERE h.space=?1 AND h.namespace=?2 AND h.key=?3 AND h.revision=?5 AND h.deleted_at IS NULL)
               AND EXISTS(SELECT 1 FROM sync_events older WHERE older.space=?1 AND older.namespace=?2 AND older.key=?3 AND older.revision<?4 AND older.action='write' AND older.value<>'null' AND older.created_at>=unixepoch()*1000-300000)",
        )
        .bind(&args)?,
    ])
    .await?;
    Ok(())
}

pub(super) async fn heads(db: &D1Database, space: &str, revision: i64) -> ApiResult<Vec<Value>> {
    // Include sync_heads high-water mark so cascading expired-project event pruning never causes
    // the namespace head revision to regress below an already-synced client cursor.
    // Pin the same policy revision. A concurrent selection change refuses rather than returning a partial summary.
    let heads = db.prepare("SELECT n.value AS namespace,MAX(COALESCE((SELECT e.revision FROM sync_events e WHERE e.space=p.space AND e.namespace=n.value AND e.action<>'archive' ORDER BY e.revision DESC LIMIT 1),0),COALESCE((SELECT MAX(h.revision) FROM sync_heads h WHERE h.space=p.space AND h.namespace=n.value),0)) AS revision FROM sync_policy p,json_each(p.namespaces) n WHERE p.space=? AND p.revision=? ORDER BY CAST(n.key AS INTEGER)")
        .bind(&[space.into(), JsValue::from_f64(revision as f64)])?
        .all().await?.results::<Value>()?;
    Ok(heads)
}
