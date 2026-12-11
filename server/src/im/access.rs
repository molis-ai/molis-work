use crate::auth::{Credentials, User};
use crate::error::{ApiResult, Failure, require};
use serde_json::Value;
use worker::*;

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
    let key = [tenant.into(), (&user.id).into()];
    // Read before asking Auth: a denial recorded at any point after this read is one this write has not outlived.
    let denials = db
        .prepare("SELECT denials FROM im_member_denials WHERE tenant_id=? AND user_id=?")
        .bind(&key)?
        .first::<f64>(Some("denials"))
        .await?
        .unwrap_or(0.0);
    let verdict = verdict(auth, tenant, write).await?;
    if verdict != Verdict::Write {
        db.prepare("INSERT INTO im_member_denials(tenant_id,user_id,denials) VALUES(?,?,1) ON CONFLICT(tenant_id,user_id) DO UPDATE SET denials=denials+1")
            .bind(&key)?
            .run()
            .await?;
    }
    match verdict {
        Verdict::Write => {}
        Verdict::ReadOnly if !write => {}
        Verdict::Disabled => return Err(Failure(403, "TENANT_DISABLED")),
        _ => return Err(Failure(403, "FORBIDDEN")),
    }
    Ok(Member {
        tenant: tenant.to_owned(),
        user: user.id.clone(),
        denials,
    })
}

pub(super) fn project_guard(db: &D1Database, room: &str) -> ApiResult<D1PreparedStatement> {
    Ok(db.prepare("INSERT INTO im_transaction_guards(access_denied) SELECT 1 WHERE NOT EXISTS (
        SELECT 1 FROM im_rooms r JOIN im_project_shares a ON a.tenant_id=r.tenant_id AND a.project_id=r.project_id
        WHERE r.id=?)").bind(&[room.into()])?)
}
pub(super) fn transaction_error(err: worker::Error) -> Failure {
    let detail = err.to_string();
    if detail.contains("im_access_denied") {
        Failure(403, "FORBIDDEN")
    } else if detail.contains("im_invalid_reference") {
        Failure(400, "INVALID_REFERENCE")
    } else {
        Failure(503, "IM_UNAVAILABLE")
    }
}
