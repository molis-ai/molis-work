use crate::auth::{Credentials, User};
use crate::error::{ApiResult, Failure, require};
use crate::sync::{CATALOG, Team, team_space_id};
use serde_json::Value;
use wasm_bindgen::JsValue;
use worker::*;

pub(super) const READ: &str = "work.im.read";
pub(super) const POST: &str = "work.im.post";
pub(super) const MANAGE: &str = "work.im.share.manage";

/// Existing discussions keep the scope they were created under, including after a share is withdrawn.
pub(super) const PROJECT: &str = "SELECT title FROM im_project_shares
    WHERE tenant_id=?1 AND project_id=?2 AND ?3 IS NULL
    UNION ALL SELECT json_extract(e.value,'$.project.title') FROM sync_heads h
    JOIN sync_events e ON e.revision=h.revision AND e.space=h.space AND e.namespace=h.namespace AND e.key=h.key
    WHERE h.space=?3 AND h.namespace=?4 AND h.key=?2 AND h.deleted_at IS NULL AND h.purged_at IS NULL";

pub(super) fn project_args(tenant: &str, project: &str, space: Option<&str>) -> [JsValue; 4] {
    [
        tenant.into(),
        project.into(),
        space.map_or(JsValue::NULL, JsValue::from_str),
        CATALOG.into(),
    ]
}

/// Auth's answer for a tenant read: 200 with the row, or a refusal body. 404 is a refusal too.
async fn auth_read(auth: &Credentials, path: &str) -> ApiResult<(u16, Value)> {
    let mut res = auth
        .get(path)
        .await
        .map_err(|_| Failure(503, "IM_AUTH_UNAVAILABLE"))?;
    let status = res.status_code();
    match status {
        200 | 403 => Ok((
            status,
            res.json()
                .await
                .map_err(|_| Failure(503, "IM_AUTH_UNAVAILABLE"))?,
        )),
        404 => Ok((404, Value::Null)),
        401 => Err(Failure(401, "UNAUTHORIZED")),
        429 => Err(Failure(429, "IM_AUTH_UNAVAILABLE")),
        _ => Err(Failure(503, "IM_AUTH_UNAVAILABLE")),
    }
}

/// What Auth says this account may do in the team right now.
#[derive(PartialEq)]
enum Verdict {
    /// An active team, and the account is its owner, administrator or member.
    Write,
    /// A disabled team's owner or administrator: existing discussions stay readable.
    ReadOnly,
    /// A disabled team, asked for a write (no need to look the role up).
    Disabled,
    /// Not a member, or not allowed in.
    Denied,
}

async fn verdict(auth: &Credentials, tenant: &str, write: bool) -> ApiResult<Verdict> {
    let (status, body) = auth_read(auth, &format!("/api/v1/tenants/{tenant}")).await?;
    if status == 200 {
        let row = &body["data"];
        let member = row["tenantId"] == tenant
            && row["status"] == "ACTIVE"
            && matches!(row["myRole"].as_str(), Some("OWNER" | "ADMIN" | "MEMBER"));
        return Ok(if member {
            Verdict::Write
        } else {
            Verdict::Denied
        });
    }
    if status != 403 || body["error"]["code"] != "TENANT_DISABLED" {
        return Ok(Verdict::Denied);
    }
    if write {
        return Ok(Verdict::Disabled);
    }
    let mut path = "/api/v1/tenants?limit=100".to_string();
    loop {
        let (status, page) = auth_read(auth, &path).await?;
        if status != 200 {
            return Ok(Verdict::Denied);
        }
        let data = &page["data"];
        if let Some(row) = data["items"]
            .as_array()
            .and_then(|items| items.iter().find(|t| t["tenantId"] == tenant))
        {
            let admin = row["status"] == "DISABLED"
                && matches!(row["myRole"].as_str(), Some("OWNER" | "ADMIN"));
            return Ok(if admin {
                Verdict::ReadOnly
            } else {
                Verdict::Denied
            });
        }
        let Some(cursor) = data["nextCursor"].as_str().filter(|s| !s.is_empty()) else {
            return Ok(Verdict::Denied);
        };
        let mut url = Url::parse("https://auth.invalid/api/v1/tenants").expect("static URL");
        url.query_pairs_mut()
            .append_pair("limit", "100")
            .append_pair("cursor", cursor);
        path = format!("{}?{}", url.path(), url.query().unwrap_or_default());
    }
}

/// An account Auth has admitted to a team. A write commits only through `guard`, inside its own D1 transaction.
pub(super) struct Member {
    tenant: String,
    user: String,
    /// How many times Auth had refused this account's writes to the team, read before Auth was asked this time.
    denials: f64,
    pub(super) read_only: bool,
    pub(super) catalog_space: Option<String>,
}
impl Member {
    /// Fails the write's own D1 transaction unless the account is still a member: Auth refusing it to any request
    /// (another device, a read, a retry) since this request's membership check began counts one more denial, and the
    /// write then stores nothing.
    pub(super) fn guard(&self, db: &D1Database) -> ApiResult<D1PreparedStatement> {
        Ok(db.prepare("INSERT INTO im_transaction_guards(access_denied) SELECT 1 WHERE coalesce((SELECT denials FROM im_member_denials WHERE tenant_id=? AND user_id=?),0)<>?")
            .bind(&[(&self.tenant).into(), (&self.user).into(), self.denials.into()])?)
    }
}

async fn denial_count(db: &D1Database, tenant: &str, user: &str) -> ApiResult<f64> {
    Ok(db
        .prepare("SELECT denials FROM im_member_denials WHERE tenant_id=? AND user_id=?")
        .bind(&[tenant.into(), user.into()])?
        .first::<f64>(Some("denials"))
        .await?
        .unwrap_or(0.0))
}

async fn record_denial(db: &D1Database, tenant: &str, user: &str) -> ApiResult<()> {
    db.prepare("INSERT INTO im_member_denials(tenant_id,user_id,denials) VALUES(?,?,1) ON CONFLICT(tenant_id,user_id) DO UPDATE SET denials=denials+1")
        .bind(&[tenant.into(),user.into()])?.run().await?;
    Ok(())
}

/// Asks Auth whether `user` may read (or `write`) in the team. Every answer that does not allow writing is recorded,
/// so writes this account already has in flight to the team fail inside their own transactions.
pub async fn team(
    auth: &Credentials,
    db: &D1Database,
    user: &User,
    tenant: &str,
    write: bool,
) -> ApiResult<Member> {
    require(
        !tenant.is_empty()
            && tenant
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'),
        400,
        "INVALID_TENANT",
    )?;
    // Read before asking Auth: a denial recorded at any point after this read is one this write has not outlived.
    let denials = denial_count(db, tenant, &user.id).await?;
    let verdict = verdict(auth, tenant, write).await?;
    if verdict != Verdict::Write {
        record_denial(db, tenant, &user.id).await?;
    }
    let read_only = match verdict {
        Verdict::Write => false,
        Verdict::ReadOnly if !write => true,
        Verdict::Disabled => return Err(Failure(403, "TENANT_DISABLED")),
        _ => return Err(Failure(403, "FORBIDDEN")),
    };
    Ok(Member {
        tenant: tenant.to_owned(),
        user: user.id.clone(),
        denials,
        read_only,
        catalog_space: None,
    })
}

pub(super) async fn catalog_member(
    env: &Env,
    auth: &Credentials,
    db: &D1Database,
    user: &User,
    tenant: &str,
    capability: &str,
) -> ApiResult<Member> {
    let denials = denial_count(db, tenant, &user.id).await?;
    let method = if capability == READ {
        Method::Get
    } else {
        Method::Post
    };
    let access = Team::load(env, auth, tenant.to_owned(), method, "/v1/im/access").await;
    let team = match access {
        Ok(team) => team,
        Err(error) => {
            if matches!(error, Failure(403, _) | Failure(409, "TEAM_SYNC_READ_ONLY")) {
                record_denial(db, tenant, &user.id).await?;
            }
            return Err(error);
        }
    };
    let can_read = team.grant(READ);
    let read_only = team.read_only() || !crate::write_mode::writable(env)?;
    if can_read.is_err() || read_only || team.grant(POST).is_err() && capability == POST {
        record_denial(db, tenant, &user.id).await?;
    }
    can_read?;
    if capability != READ {
        team.grant(capability)?;
        crate::write_mode::require_write(env)?;
        require(!read_only, 409, "TEAM_SYNC_READ_ONLY")?;
    }
    let catalog_space = team_space_id(auth, tenant)?;
    Ok(Member {
        tenant: tenant.to_owned(),
        user: user.id.clone(),
        denials,
        read_only,
        catalog_space: Some(catalog_space),
    })
}

pub(super) fn write_guards(
    db: &D1Database,
    room: &str,
    project: &str,
    member: &Member,
) -> ApiResult<Vec<D1PreparedStatement>> {
    let mut args = project_args(&member.tenant, project, member.catalog_space.as_deref()).to_vec();
    args.push(room.into());
    Ok(vec![
        member.guard(db)?,
        db.prepare(format!(
            "INSERT INTO im_transaction_guards(access_denied) SELECT 1 WHERE NOT EXISTS (
            SELECT 1 FROM im_rooms r WHERE r.id=?5 AND r.tenant_id=?1 AND r.project_id=?2
            AND r.catalog_space IS ?3 AND r.archived_at IS NULL AND EXISTS ({PROJECT}))"
        ))
        .bind(&args)?,
    ])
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
