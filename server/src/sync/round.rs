use crate::error::{ApiResult, Failure, require};
use serde_json::{Value, json};
use worker::D1Database;

/** Account-scoped hints only: a head is never a client receipt or permission to advance its cursor. */
pub(crate) async fn read(
    db: &D1Database,
    space: &str,
    trace: &mut crate::http::Trace,
) -> ApiResult<Value> {
    trace.enter("round.policy");
    let policy = super::policy_store::read(db, space).await?;
    let revision = policy["revision"]
        .as_i64()
        .ok_or(Failure(503, "INVALID_STORAGE"))?;
    let selected = policy["selections"]
        .as_array()
        .ok_or(Failure(503, "INVALID_STORAGE"))?;
    trace.enter("round.heads");
    let heads = super::change_store::heads(db, space, revision).await?;
    require(heads.len() == selected.len(), 409, "POLICY_CONFLICT")?;
    trace.enter("round.quota");
    Ok(
        json!({"format":1,"policy":policy,"quota":super::quota::read(db,space).await?,"heads":heads}),
    )
}
