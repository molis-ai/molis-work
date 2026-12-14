use super::{policy_store, quota};
use crate::error::{ApiResult, Failure, require};
use serde_json::{Value, json};
use worker::D1Database;

// Every non-archive insert advances a durable key head in the event transaction.
// Pruning removes event bodies but retains heads, including purged tombstones.
const HEADS: &str = include_str!("round_heads.sql");

/** Read one account snapshot. A head is only a hint and never a receipt. */
pub(crate) async fn read(
    db: &D1Database,
    space: &str,
    limit: i64,
    trace: &mut crate::http::Trace,
) -> ApiResult<Value> {
    trace.enter("round.snapshot");
    let args = [space.into()];
    let snapshot = db
        .batch(vec![
            db.prepare(policy_store::READ).bind(&args)?,
            db.prepare(HEADS).bind(&args)?,
            db.prepare(quota::READ).bind(&args)?,
        ])
        .await?;
    let [policy, heads, usage] = snapshot.as_slice() else {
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
    let quota = quota::decode(usage.results::<Value>()?.first(), limit)?;
    let selected = policy["selections"]
        .as_array()
        .ok_or(Failure(503, "INVALID_STORAGE"))?;
    require(policy["revision"].is_i64(), 503, "INVALID_STORAGE")?;
    require(heads.len() == selected.len(), 409, "POLICY_CONFLICT")?;
    Ok(json!({"format":1,"policy":policy,"quota":quota,"heads":heads}))
}
