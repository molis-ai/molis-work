use super::{policy_store, quota};
use crate::error::{ApiResult, Failure, require};
use serde_json::{Value, json};
use worker::{D1Database, Url};

// Every non-archive insert advances a durable key head in the event transaction.
// Pruning removes event bodies but retains heads, including purged tombstones.
const HEADS: &str = include_str!("round_heads.sql");

pub(super) fn wants_quota(url: &Url) -> ApiResult<bool> {
    let mut quota = None;
    for (_, value) in url.query_pairs().filter(|(key, _)| key == "quota") {
        require(quota.is_none(), 400, "INVALID_ROUND_QUOTA")?;
        quota = Some(match value.as_ref() {
            "1" => true,
            "0" => false,
            _ => return Err(Failure(400, "INVALID_ROUND_QUOTA")),
        });
    }
    Ok(quota.unwrap_or(true))
}

/** Read one account snapshot. A head is only a hint and never a receipt. */
pub(crate) async fn read(
    db: &D1Database,
    space: &str,
    limit: Option<i64>,
    trace: &mut crate::http::Trace,
    team: Option<&super::Team>,
) -> ApiResult<Value> {
    trace.enter("round.snapshot");
    let args = [space.into()];
    let visibility = super::projects::visible(team, db).await?;
    let project_scope = if let Some(team) = team {
        use sha2::{Digest, Sha256};
        Some(hex::encode(Sha256::digest(
            json!([
                team.membership,
                team.member_version,
                team.role,
                visibility.as_string(),
                team.access.proof()["versions"]["projects"]
            ])
            .to_string()
            .as_bytes(),
        )))
    } else {
        None
    };
    let mut statements = vec![
        db.prepare(policy_store::READ).bind(&args)?,
        db.prepare(HEADS).bind(&[
            space.into(),
            visibility,
            super::team_assets::GUIDANCE.into(),
        ])?,
    ];
    if limit.is_some() {
        statements.push(db.prepare(quota::READ).bind(&args)?);
    }
    let snapshot = db.batch(statements).await?;
    let [policy, heads, usage @ ..] = snapshot.as_slice() else {
        return Err(Failure(503, "INVALID_STORAGE"));
    };
    let policy = policy_store::decode(policy.results::<Value>()?.first(), space)?;
    let heads = heads
        .results::<Value>()?
        .into_iter()
        .map(|row| {
            let mut head = json!({
                "namespace": row["namespace"],
                "revision": row["revision"],
            });
            if let Some(count) = row["purged_count"].as_i64().filter(|n| *n > 0) {
                head["purgedCount"] = json!(count);
            }
            head
        })
        .collect::<Vec<_>>();
    let quota = match (limit, usage) {
        (Some(limit), [usage]) => quota::decode(usage.results::<Value>()?.first(), limit)?,
        (None, []) => Value::Null,
        _ => return Err(Failure(503, "INVALID_STORAGE")),
    };
    let selected = policy["selections"]
        .as_array()
        .ok_or(Failure(503, "INVALID_STORAGE"))?;
    require(policy["revision"].is_i64(), 503, "INVALID_STORAGE")?;
    require(heads.len() == selected.len(), 409, "POLICY_CONFLICT")?;
    let mut result = json!({"format":1,"policy":policy,"quota":quota,"heads":heads});
    if let Some(scope) = project_scope {
        result["projectScope"] = json!(scope);
    }
    Ok(result)
}
