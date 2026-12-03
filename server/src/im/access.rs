use crate::auth::Credentials;
use crate::sync::protocol::{ApiResult, Failure, require};
use serde_json::Value;
use worker::*;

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
        401 => Err(Failure(401, "UNAUTHORIZED")),
        429 => Err(Failure(429, "IM_AUTH_UNAVAILABLE")),
        404 => Err(Failure(403, "FORBIDDEN")),
        _ => Err(Failure(503, "IM_AUTH_UNAVAILABLE")),
    }
}
pub async fn team(auth: &Credentials, tenant: &str, write: bool) -> ApiResult<()> {
    require(
        !tenant.is_empty()
            && tenant
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'),
        400,
        "INVALID_TENANT",
    )?;
    let (status, body) = auth_read(auth, &format!("/api/v1/tenants/{tenant}")).await?;
    if status == 200 {
        let row = &body["data"];
        return require(
            row["tenantId"] == tenant
                && row["status"] == "ACTIVE"
                && matches!(row["myRole"].as_str(), Some("OWNER" | "ADMIN" | "MEMBER")),
            403,
            "FORBIDDEN",
        );
    }
    require(body["error"]["code"] == "TENANT_DISABLED", 403, "FORBIDDEN")?;
    require(!write, 403, "TENANT_DISABLED")?;
    let mut path = "/api/v1/tenants?limit=100".to_string();
    loop {
        let (status, page) = auth_read(auth, &path).await?;
        require(status == 200, 403, "FORBIDDEN")?;
        let data = &page["data"];
        if let Some(row) = data["items"]
            .as_array()
            .and_then(|items| items.iter().find(|t| t["tenantId"] == tenant))
        {
            return require(
                row["status"] == "DISABLED"
                    && matches!(row["myRole"].as_str(), Some("OWNER" | "ADMIN")),
                403,
                "FORBIDDEN",
            );
        }
        let cursor = data["nextCursor"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(Failure(403, "FORBIDDEN"))?;
        let mut url = Url::parse("https://auth.invalid/api/v1/tenants").expect("static URL");
        url.query_pairs_mut()
            .append_pair("limit", "100")
            .append_pair("cursor", cursor);
        path = format!("{}?{}", url.path(), url.query().unwrap_or_default());
    }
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
