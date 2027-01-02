use super::changes::{MAX_PAGE_BYTES, MAX_PAGE_EVENTS};
use super::mutation::Mutation;
use crate::error::{ApiResult, require};
use crate::validation::integer;
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::D1Database;

pub(super) fn prepare_page(
    db: &D1Database,
    space: &str,
    namespace: &str,
    after: i64,
    scope: JsValue,
) -> ApiResult<worker::D1PreparedStatement> {
    // Keep the selection guard in the read itself. Use a cumulative size estimate to avoid
    // transferring a full page of large events out of D1 just to discard most of them.
    Ok(db.prepare(include_str!("change_page.sql")).bind(&[
        space.into(),
        namespace.into(),
        JsValue::from_f64(after as f64),
        JsValue::from_f64((MAX_PAGE_EVENTS + 1) as f64),
        JsValue::from_f64(MAX_PAGE_EVENTS as f64),
        JsValue::from_f64(MAX_PAGE_BYTES as f64),
        scope,
        JsValue::from_f64(if namespace == super::team_assets::GUIDANCE {
            1.0
        } else {
            0.0
        }),
    ])?)
}

pub(super) fn selected_rows(mut rows: Vec<Value>) -> ApiResult<Vec<Value>> {
    require(!rows.is_empty(), 403, "COLLECTION_DISABLED")?;
    // The left join keeps one empty row for a selected, drained stream.
    if rows[0]["revision"].is_null() {
        rows.clear();
    }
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
    grant: super::billing::Grant,
    team: bool,
) -> ApiResult<worker::D1PreparedStatement> {
    let days = super::retention_policy::classify(m.namespace, m.key, team).replacement_days(grant);
    let statement = db.prepare(include_str!("insert_event.sql")).bind(&[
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
        m.source
            .map_or(JsValue::NULL, |r| JsValue::from_f64(r as f64)),
        days.map_or(JsValue::NULL, |days| JsValue::from_f64(days as f64)),
    ])?;
    Ok(statement)
}

/// While a project is in the trash `change_page.sql` leaves its guidance out, and a device that
/// reads on past it never comes back. Bringing the project back (`m.base` is its deletion) puts the
/// guidance into the stream once more. Any other catalog write matches nothing here.
pub(super) fn prepare_restored_guidance(
    db: &D1Database,
    space: &str,
    m: &Mutation<'_>,
) -> ApiResult<worker::D1PreparedStatement> {
    Ok(db.prepare(include_str!("restored_guidance.sql")).bind(&[
        space.into(),
        super::team_assets::GUIDANCE.into(),
        super::team_assets::CATALOG.into(),
        m.key.into(),
        JsValue::from_f64(m.base as f64),
    ])?)
}
