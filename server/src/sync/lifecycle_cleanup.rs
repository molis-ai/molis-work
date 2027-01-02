use super::{
    billing::{self, UNAVAILABLE},
    owner_space,
};
use crate::{
    error::{ApiResult, require},
    validation::string,
};
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::{D1Database, Env, js_sys::Date};

// Take at most one due space per pass. Rotate failures independently of Billing
// availability. A concurrent maintenance worker still needs its own Billing lease.
pub(in crate::sync) async fn sweep(
    env: &Env,
    db: &D1Database,
    scope: Option<&str>,
) -> ApiResult<()> {
    let scope = scope.map_or(JsValue::NULL, JsValue::from_str);
    let row = db.prepare(
        "UPDATE sync_lifecycle_notices SET checked_at=unixepoch()*1000
         WHERE rowid=(SELECT rowid FROM sync_lifecycle_notices
            WHERE cleared_at IS NULL AND notified_at>=period_end AND (?1 IS NULL OR space=?1)
              AND MAX(cleanup_at,notified_at+604800000,checked_at)<=unixepoch()*1000
            ORDER BY MAX(cleanup_at,notified_at+604800000,checked_at) LIMIT 1)
         RETURNING space,kind,owner_id,period_end,cleanup_at,notice_id,lower(hex(randomblob(16))) AS token")
         .bind(&[scope])?.first::<Value>(None).await?;
    let Some(row) = row else { return Ok(()) };
    let space = string(&row, "space", 250)?;
    let kind = string(&row, "kind", 6)?;
    let id = string(&row, "owner_id", 250)?;
    let receipt = string(&row, "notice_id", 64)?;
    let token = string(&row, "token", 32)?;
    let end = row["period_end"].as_i64().ok_or(UNAVAILABLE)?;
    let deadline = row["cleanup_at"].as_i64().ok_or(UNAVAILABLE)?;
    require(space == owner_space(env, kind, id)?, 503, "INVALID_STORAGE")?;
    let owner = json!({"kind":kind,"id":id});
    let guard = [
        space.into(),
        (end as f64).into(),
        (deadline as f64).into(),
        receipt.into(),
    ];
    let checked = billing::read(env, &owner, "CHECK", None, None).await?;
    if !checked.expired || checked.end != Some(end) || checked.cleanup != Some(deadline) {
        // A new service period or a revised promise needs its own warning.
        db.prepare("DELETE FROM sync_lifecycle_notices WHERE space=? AND period_end=? AND cleanup_at=? AND notice_id=? AND cleared_at IS NULL")
          .bind(&guard)?.run().await?;
        return Ok(());
    }
    if checked.now < deadline {
        return Ok(());
    }
    let result = async {
        let claimed = billing::read(env, &owner, "CLAIM", Some(token), Some(end)).await?;
        let until = claimed.lease.ok_or(UNAVAILABLE)?;
        require(
            claimed.expired && claimed.end == Some(end) && claimed.cleanup == Some(deadline)
                && claimed.now >= deadline && until > claimed.now + 3000 && until <= claimed.now + 60000
                && until > Date::now() as i64 + 3000,
            409,
            "SYNC_LEASE_INVALID",
        )?;
        let mut args = guard.to_vec();
        args.push((until as f64).into());
        db.prepare("UPDATE sync_lifecycle_notices SET cleared_at=unixepoch()*1000,lease_until=?5
            WHERE space=?1 AND period_end=?2 AND cleanup_at=?3 AND notice_id=?4 AND cleared_at IS NULL")
            .bind(&args)?.run().await?;
        Ok(())
    }.await;
    // Even an invalid response may represent an acquired lease; release only our token.
    let released = billing::read(env, &owner, "RELEASE", Some(token), None).await;
    result.and(released.map(|_| ()))
}
