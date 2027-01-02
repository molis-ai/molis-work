use super::protocol::body;
use super::{team::Team, team_assets};
use crate::error::{ApiResult, Failure, require};
use crate::validation::{fields, integer, string};
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::{D1Database, Request};

pub(crate) async fn list(
    req: &Request,
    db: &D1Database,
    space: &str,
    team: Option<&Team>,
) -> ApiResult<Value> {
    let url = req.url()?;
    let before = url
        .query_pairs()
        .find(|(key, _)| key == "before")
        .map(|(_, value)| value.parse::<i64>())
        .transpose()
        .map_err(|_| Failure(400, "INVALID_CURSOR"))?
        .unwrap_or(i64::MAX);
    require(before > 0, 400, "INVALID_CURSOR")?;
    let rows=db.prepare("SELECT namespace,key,revision,deleted_at AS deletedAt,deleted_at+2592000000 AS expiresAt FROM sync_heads WHERE space=?1 AND deleted_at IS NOT NULL AND purged_at IS NULL AND revision<?2 AND (?3 IS NULL OR json_extract(?3,'$.managers.'||json_quote(CASE WHEN namespace=?4 THEN json_extract(key,'$[0]') ELSE key END))=1) ORDER BY revision DESC LIMIT 21").bind(&[space.into(),JsValue::from_f64(before.min(9_007_199_254_740_991) as f64),super::projects::visible(team,db).await?,team_assets::GUIDANCE.into()])?.all().await?.results::<Value>()?;
    Ok(
        json!({"items":rows.iter().take(20).collect::<Vec<_>>(),"more":rows.len()>20,"next":rows.get(19).map(|row|row["revision"].clone())}),
    )
}
pub(crate) async fn restore(
    req: &mut Request,
    db: &D1Database,
    space: &str,
    grant: super::billing::Grant,
    team: Option<&Team>,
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
        string(&value, "namespace", super::policy::NAMESPACE_BYTES)?,
        string(&value, "key", 500)?,
        string(&value, "operationId", 150)?,
        integer(&value, "revision")?,
    );
    if let Some(team) = team {
        team.check_key(db, namespace, key, super::projects::MANAGE, true)
            .await?;
    }
    if let Some(receipt) =
        super::change_store::restore_receipt(db, space, namespace, key, operation, revision, None)
            .await?
    {
        return Ok(receipt);
    }
    let row = db
        .prepare(
            "SELECT e.value,e.attachments FROM sync_heads h
        JOIN sync_events e ON e.revision=h.trash_revision
        WHERE h.space=? AND h.namespace=? AND h.key=? AND h.revision=?
          AND h.deleted_at IS NOT NULL AND h.purged_at IS NULL AND e.value<>'null'",
        )
        .bind(&[
            space.into(),
            namespace.into(),
            key.into(),
            JsValue::from_f64(revision as f64),
        ])?
        .first::<Value>(None)
        .await?
        .ok_or(Failure(404, "SYNC_RECOVERY_MISSING"))?;
    super::mutation::restore(db, space, &value, &row, None, grant, team).await
}
pub(crate) async fn purge(
    req: &mut Request,
    db: &D1Database,
    space: &str,
    team: Option<&Team>,
) -> ApiResult<Value> {
    let value = body(req).await?;
    fields(&value, &["namespace", "key", "revision", "confirm"])?;
    require(value["confirm"] == true, 400, "CONFIRM_REQUIRED")?;
    let (namespace, key, revision) = (
        string(&value, "namespace", super::policy::NAMESPACE_BYTES)?,
        string(&value, "key", 500)?,
        integer(&value, "revision")?,
    );
    if let Some(team) = team {
        team_assets::validate_purge(team, namespace)?;
        team.check_key(db, namespace, key, super::projects::MANAGE, true)
            .await?;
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
        super::maintenance::claim(db, space, namespace, key, revision, team).await?;
        worker::console_log!("sync.trash_purged");
    }
    Ok(json!({"accepted":true}))
}
