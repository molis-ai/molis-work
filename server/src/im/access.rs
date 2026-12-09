use super::*;
use crate::sync::{CATALOG, Team};

pub(super) const READ: &str = "work.im.read";
pub(super) const POST: &str = "work.im.post";
pub(super) const MANAGE: &str = "work.im.share.manage";

pub(super) async fn team(
    env: &Env,
    auth: &Credentials,
    tenant: &str,
    capability: &str,
) -> ApiResult<Team> {
    let method = if capability == READ {
        Method::Get
    } else {
        Method::Post
    };
    let team = Team::load(env, auth, tenant.to_owned(), method, "/v1/im/access").await?;
    team.grant(READ)?;
    if capability != READ {
        team.grant(capability)?;
        require(!team.read_only(), 409, "TEAM_SYNC_READ_ONLY")?;
        write_mode::require_write(env)?;
    }
    Ok(team)
}

// A team catalog entry is already a discussion scope. Older personal shares retain their IDs.
pub(super) const PROJECT: &str = "SELECT title FROM im_project_shares WHERE tenant_id=?1 AND project_id=?2
    UNION ALL SELECT json_extract(e.value,'$.project.title') FROM sync_heads h JOIN sync_events e ON e.revision=h.revision
    WHERE h.space=?3 AND h.namespace=?4 AND h.key=?2 AND h.deleted_at IS NULL AND h.purged_at IS NULL";

pub(super) fn project_guard(
    db: &D1Database,
    room: &Value,
    space: &str,
) -> ApiResult<D1PreparedStatement> {
    Ok(db
        .prepare(format!(
            "INSERT INTO im_transaction_guards(access_denied) SELECT 1 WHERE NOT EXISTS ({PROJECT})
        OR EXISTS (SELECT 1 FROM im_archived_rooms WHERE room_id=?5)"
        ))
        .bind(&[
            room["tenantId"].as_str().unwrap_or_default().into(),
            room["projectId"].as_str().unwrap_or_default().into(),
            space.into(),
            CATALOG.into(),
            room["id"].as_str().unwrap_or_default().into(),
        ])?)
}
pub(super) fn transaction_error(err: worker::Error) -> Failure {
    let detail = crate::sync::d1_message(&err);
    if detail.contains("im_access_denied") {
        Failure(403, "FORBIDDEN")
    } else if detail.contains("im_invalid_reference") {
        Failure(400, "INVALID_REFERENCE")
    } else {
        Failure(503, "IM_UNAVAILABLE")
    }
}
