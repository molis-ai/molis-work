use super::protocol::body;
use crate::error::{ApiResult, Failure, require};
use crate::validation::{fields, integer, string};
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::{D1Database, Request};

pub(crate) async fn list(req: &Request, db: &D1Database, space: &str) -> ApiResult<Value> {
    let url = req.url()?;
    let before = url
        .query_pairs()
        .find(|(key, _)| key == "before")
        .map(|(_, value)| value.parse::<i64>())
        .transpose()
        .map_err(|_| Failure(400, "INVALID_CURSOR"))?
        .unwrap_or(i64::MAX);
    require(before > 0, 400, "INVALID_CURSOR")?;
    let rows=db.prepare("SELECT h.namespace,h.key,h.revision,h.deleted_at AS deletedAt,h.deleted_at+2592000000 AS expiresAt,
        (SELECT e.revision FROM sync_events e WHERE e.space=h.space AND e.namespace=h.namespace AND e.key=h.key
          AND e.revision<h.revision AND e.value<>'null' AND e.action<>'archive' ORDER BY e.revision DESC LIMIT 1) AS titleRevision
        FROM sync_heads h WHERE h.space=? AND h.deleted_at IS NOT NULL AND h.purged_at IS NULL AND h.revision<?
        ORDER BY h.revision DESC LIMIT 21").bind(&[space.into(),JsValue::from_f64(before.min(9_007_199_254_740_991) as f64)])?.all().await?.results::<Value>()?;
    Ok(
        json!({"items":rows.iter().take(20).collect::<Vec<_>>(),"more":rows.len()>20,"next":rows.get(19).map(|row|row["revision"].clone())}),
    )
}
pub(crate) async fn restore(
    req: &mut Request,
    db: &D1Database,
    space: &str,
    limit: i64,
    team: Option<&super::team::Team>,
) -> ApiResult<Value> {
    let value = body(req).await?;
    fields(
        &value,
        &[
            "namespace",
            "key",
            "revision",
            "operationId",
            "policyRevision",
        ],
    )?;
    let (namespace, key, operation, revision) = (
        string(&value, "namespace", 2500)?,
        string(&value, "key", 500)?,
        string(&value, "operationId", 150)?,
        integer(&value, "revision")?,
    );
    if team.is_some() {
        super::team_assets::collection(namespace)?;
    }
    if let Some(receipt) =
        super::change_store::restore_receipt(db, space, namespace, key, operation, revision, None)
            .await?
    {
        return Ok(receipt);
    }
    let row=db.prepare("SELECT e.value,e.attachments FROM sync_events e WHERE e.space=? AND e.namespace=? AND e.key=? AND e.revision<? AND e.value<>'null' AND e.action<>'archive' AND EXISTS(SELECT 1 FROM sync_events d WHERE d.space=e.space AND d.namespace=e.namespace AND d.key=e.key AND d.revision=? AND d.value='null') ORDER BY e.revision DESC LIMIT 1")
        .bind(&[space.into(),namespace.into(),key.into(),JsValue::from_f64(revision as f64),JsValue::from_f64(revision as f64)])?.first::<Value>(None).await?.ok_or(Failure(404,"SYNC_RECOVERY_MISSING"))?;
    super::mutation::restore(db, space, limit, &value, &row, None, team).await
}
pub(crate) async fn purge(
    req: &mut Request,
    db: &D1Database,
    space: &str,
    team: Option<&super::team::Team>,
) -> ApiResult<Value> {
    let value = body(req).await?;
    fields(&value, &["namespace", "key", "revision", "confirm"])?;
    require(value["confirm"] == true, 400, "CONFIRM_REQUIRED")?;
    let (namespace, key, revision) = (
        string(&value, "namespace", 2500)?,
        string(&value, "key", 500)?,
        integer(&value, "revision")?,
    );
    if let Some(team) = team {
        super::team_assets::validate_purge(team, namespace)?;
    }
    let head = db
        .prepare(
            "SELECT revision,purged_at FROM sync_heads WHERE space=? AND namespace=? AND key=?",
        )
        .bind(&[space.into(), namespace.into(), key.into()])?
        .first::<Value>(None)
        .await?
        .ok_or(Failure(404, "SYNC_RECOVERY_MISSING"))?;
    require(head["revision"] == revision, 409, "SYNC_RETENTION_CONFLICT")?;
    if head["purged_at"].is_null() {
        super::maintenance::claim(db, space, namespace, key, revision).await?;
        worker::console_log!("sync.trash_purged");
    }
    Ok(json!({"accepted":true}))
}

/// Expiry does not advance the event cursor. Only server-owned heads can attest a purge.
/// Read scope and proof together so a policy change cannot authorize an old selection.
pub(super) async fn purged_heads(
    req: &Request,
    db: &D1Database,
    space: &str,
    writable: bool,
) -> ApiResult<Value> {
    let url = req.url()?;
    let namespace = crate::http::query(&url, "namespace");
    super::policy_store::validate_namespace(&namespace)?;
    let revision = crate::http::query(&url, "policyRevision")
        .parse::<i64>()
        .map_err(|_| Failure(400, "INVALID_REVISION"))?;
    let keys: Vec<String> = serde_json::from_str(&crate::http::query(&url, "keys"))
        .map_err(|_| Failure(400, "INVALID_KEYS"))?;
    require(
        !keys.is_empty()
            && keys.len() <= 20
            && keys.iter().all(|k| !k.is_empty() && k.len() <= 500),
        400,
        "INVALID_KEYS",
    )?;
    // Bind one bounded batch as primary-key probes, keeping policy and heads in one snapshot.
    let mut params = vec![
        JsValue::from_str(&namespace),
        JsValue::from_str(space),
        JsValue::from_f64(revision as f64),
    ];
    params.extend(keys.iter().map(|key| JsValue::from_str(key)));
    params.resize(23, JsValue::NULL);
    let rows = db.prepare("SELECT h.key,h.revision,h.purged_at AS server_purged_at
        FROM sync_policy p LEFT JOIN sync_heads h ON h.space=p.space AND h.namespace=?1
          AND h.key IN (?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19,?20,?21,?22,?23)
          AND h.deleted_at IS NOT NULL AND h.purged_at IS NOT NULL
        WHERE p.space=?2 AND p.revision=?3 AND EXISTS(SELECT 1 FROM json_each(p.namespaces) n WHERE n.value=?1)")
        .bind(&params)?
        .all().await?.results::<Value>()?;
    require(!rows.is_empty(), 409, "SYNC_POLICY_CONFLICT")?;
    Ok(
        json!({"spaceId":space,"namespace":namespace,"policyRevision":revision,
        "items":rows.iter().filter(|r| writable && !r["key"].is_null()).collect::<Vec<_>>()}),
    )
}
