use super::policy::PolicyUpdate;
use crate::error::{ApiResult, Failure, require};
use crate::validation::string;
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::D1Database;

fn empty(space: &str) -> Value {
    json!({"spaceId":space,"revision":0,"selections":[]})
}

pub(super) const READ: &str = "SELECT json FROM sync_policy WHERE space=?";

pub(super) async fn read(db: &D1Database, space: &str) -> ApiResult<Value> {
    let row = db
        .prepare(READ)
        .bind(&[space.into()])?
        .first::<Value>(None)
        .await?;
    decode(row.as_ref(), space)
}

pub(super) fn decode(row: Option<&Value>, space: &str) -> ApiResult<Value> {
    match row {
        Some(row) => Ok(serde_json::from_str(
            row["json"]
                .as_str()
                .ok_or(Failure(503, "INVALID_STORAGE"))?,
        )?),
        None => Ok(empty(space)),
    }
}

pub(super) async fn save(
    db: &D1Database,
    space: &str,
    update: PolicyUpdate,
    team: Option<&super::Team>,
) -> ApiResult<Value> {
    let init = db
        .prepare(
            "INSERT OR IGNORE INTO sync_policy(space,revision,json,namespaces) VALUES (?,0,?,'[]')",
        )
        .bind(&[space.into(), empty(space).to_string().into()])?;
    let changed = db.prepare("UPDATE sync_policy SET revision=?,json=?,namespaces=?,cascades=? WHERE space=? AND revision=? RETURNING revision")
        .bind(&[
            JsValue::from_f64((update.revision + 1) as f64),
            update.value.to_string().into(),
            serde_json::to_string(&update.namespaces)?.into(),
            serde_json::to_string(&update.cascades)?.into(),
            space.into(),
            JsValue::from_f64(update.revision as f64),
        ])?;
    let rows = crate::team_access::batch(db, team, vec![init, changed]).await?;
    require(
        !rows[1].results::<Value>()?.is_empty(),
        409,
        "POLICY_CONFLICT",
    )?;
    Ok(update.value)
}

// The same scope is bound again by each guarded blob write after the initial admission.
pub(super) const SELECT_ENABLED: &str = "SELECT 1 AS selected FROM sync_policy p,json_each(p.namespaces) n WHERE p.space=? AND n.value=?";

pub(super) async fn require_enabled(
    db: &D1Database,
    space: &str,
    namespace: &str,
) -> ApiResult<()> {
    validate_namespace(namespace)?;
    let selected = db
        .prepare(SELECT_ENABLED)
        .bind(&[space.into(), namespace.into()])?
        .first::<Value>(None)
        .await?;
    require(selected.is_some(), 403, "COLLECTION_DISABLED")
}

pub(super) async fn require_selection(
    db: &D1Database,
    space: &str,
    namespace: &str,
    revision: Option<i64>,
) -> ApiResult<()> {
    let row = db
        .prepare("SELECT revision,namespaces FROM sync_policy WHERE space=?")
        .bind(&[space.into()])?
        .first::<Value>(None)
        .await?
        .ok_or(Failure(403, "COLLECTION_DISABLED"))?;
    let namespaces: Value = serde_json::from_str(string(&row, "namespaces", 3_000_000)?)?;
    require(
        namespaces
            .as_array()
            .is_some_and(|items| items.iter().any(|value| value == namespace)),
        403,
        "COLLECTION_DISABLED",
    )?;
    require(
        revision.is_none_or(|expected| row["revision"] == expected),
        409,
        "SYNC_POLICY_CONFLICT",
    )
}

pub(super) fn validate_namespace(namespace: &str) -> ApiResult<()> {
    require(
        !namespace.is_empty() && namespace.len() <= super::policy::NAMESPACE_BYTES,
        400,
        "INVALID_NAMESPACE",
    )
}
