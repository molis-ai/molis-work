//! Subscription notices are scoped to a confirmed owner and a specific end/deadline.
//! A read never schedules work. Only receipt of an expired-period warning does.
#[path = "lifecycle_billing.rs"]
mod billing;
#[path = "lifecycle_cleanup.rs"]
mod cleanup;
use super::{protocol, quota, schema, team};
use crate::{
    admission,
    auth::{Credentials, space_id},
    error::{ApiResult, Failure, require},
    validation::fields,
    write_mode,
};
use billing::{DAY, Period};
pub(super) use cleanup::sweep;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use worker::{Env, Method, Request};

pub(super) async fn request(req: &mut Request, env: &Env) -> ApiResult<Value> {
    admission::ip(req, env, "unknown").await?;
    let auth = Credentials::from_request(req, env)?;
    let user = auth
        .user("/api/v1/users/me", "TEAM_AUTH_UNAVAILABLE")
        .await?
        .id;
    admission::account(env, &space_id(&auth.origin, &auth.application, &user)?).await?;
    let tenant = req.headers().get("X-Molis-Team-Id")?;
    let (kind, id) = if let Some(id) = tenant.as_deref() {
        team::require_administrator(env, &auth, id).await?;
        ("TENANT", id)
    } else {
        ("USER", user.as_str())
    };
    let input;
    let notice = if req.method() == Method::Post {
        input = protocol::body(req).await?;
        fields(&input, &["noticeId"])?;
        Some(
            input["noticeId"]
                .as_str()
                .ok_or(Failure(400, "INVALID_REQUEST"))?,
        )
    } else {
        None
    };
    for_owner(env, kind, id, notice).await
}

fn owner_space(env: &Env, kind: &str, id: &str) -> ApiResult<String> {
    let origin = env.var("AUTH_ORIGIN")?.to_string();
    let application = env.var("APPLICATION_ID")?.to_string();
    require(!id.is_empty() && id.trim() == id, 400, "INVALID_REQUEST")?;
    match kind {
        "USER" => space_id(&origin, &application, id),
        "TENANT" => {
            team::validate_id(id)?;
            team::tenant_space(&origin, &application, id)
        }
        _ => Err(Failure(400, "INVALID_REQUEST")),
    }
}

fn reminder(period: &Period, cleared: bool) -> (&'static str, Option<&'static str>) {
    if cleared {
        return ("cleared", None);
    }
    let (Some(end), Some(deadline)) = (period.end, period.cleanup) else {
        return ("none", None);
    };
    if !period.expired {
        return (
            "active",
            (end - period.now <= 7 * DAY).then_some("expiring"),
        );
    }
    let state = if period.now >= deadline {
        "cleanup-due"
    } else {
        "read-only"
    };
    let notice = if deadline - period.now <= 7 * DAY {
        "cleanup"
    } else {
        "expired"
    };
    (state, Some(notice))
}

// Callers may supply only the authenticated personal subject or a live administrator's
// tenant. The service-binding caller authenticates those subjects in Auth.
pub(crate) async fn for_owner(
    env: &Env,
    kind: &str,
    id: &str,
    notice: Option<&str>,
) -> ApiResult<Value> {
    let space = owner_space(env, kind, id)?;
    let db = env.d1("DB")?;
    schema::check(&db).await?;
    let period = billing::read(env, &json!({"kind":kind,"id":id}), "CHECK", None, None).await?;
    let row = db.prepare("SELECT notice_id,notified_at,cleanup_at,cleared_at FROM sync_lifecycle_notices WHERE space=? AND period_end=?")
        .bind(&[space.as_str().into(), (period.end.unwrap_or(-1) as f64).into()])?
        .first::<Value>(None).await?;
    let cleared = row.as_ref().is_some_and(|v| v["cleared_at"].is_number());
    // An owner who first opens the expired-period warning late still gets
    // seven days to act. An earlier pre-expiry ACK is not such a warning.
    let effective_cleanup = period.cleanup.map(|at| {
        if !period.expired {
            return at;
        }
        let first = row
            .as_ref()
            .filter(|v| v["cleanup_at"] == at)
            .and_then(|v| v["notified_at"].as_i64())
            .filter(|n| Some(*n) >= period.end)
            .unwrap_or(period.now);
        at.max(first + 7 * DAY)
    });
    let (mut state, phase) = reminder(&period, cleared);
    if state == "cleanup-due" && effective_cleanup.is_some_and(|at| at > period.now) {
        state = "read-only";
    }
    let notice_id = phase.map(|phase| {
        hex::encode(Sha256::digest(
            json!([space, period.end, period.cleanup, phase]).to_string(),
        ))
    });
    if let Some(receipt) = notice {
        write_mode::require_write(env)?;
        require(
            notice_id.as_deref() == Some(receipt),
            409,
            "SYNC_NOTICE_CHANGED",
        )?;
        let end = period.end.ok_or(billing::UNAVAILABLE)?;
        let cleanup = period.cleanup.ok_or(billing::UNAVAILABLE)?;
        let recorded = db.prepare(
            "INSERT INTO sync_lifecycle_notices(space,kind,owner_id,period_end,cleanup_at,notice_id,notified_at)
             VALUES(?,?,?,?,?,?,?)
             ON CONFLICT(space,period_end) DO UPDATE SET cleanup_at=excluded.cleanup_at,
               notice_id=excluded.notice_id,
               notified_at=CASE WHEN notified_at>=period_end AND cleanup_at=excluded.cleanup_at
                            THEN notified_at ELSE excluded.notified_at END
             WHERE cleared_at IS NULL AND excluded.notified_at>=notified_at
             RETURNING notice_id")
             .bind(&[
                space.as_str().into(), kind.into(), id.into(), (end as f64).into(),
                (cleanup as f64).into(), receipt.into(), (period.now as f64).into(),
             ])?.first::<Value>(None).await?;
        require(recorded.is_some(), 409, "SYNC_NOTICE_CHANGED")?;
        return Ok(json!({"acknowledged":true}));
    }
    let used = quota::read(&db, &space, 0).await?;
    let acknowledged = notice_id
        .as_ref()
        .is_some_and(|n| row.is_some_and(|r| r["notice_id"] == *n));
    Ok(
        json!({"state":state,"expiresAt":period.end,"cleanupAt":effective_cleanup,
        "notice":phase,"noticeId":notice_id,"acknowledged":acknowledged,"usedBytes":used["usedBytes"]}),
    )
}
