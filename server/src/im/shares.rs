use super::*;

/// A local project ID is only meaningful inside its owner's account.
/// Publishing the same local ID from another account yields a distinct share.
pub(super) async fn handle(
    auth: &Credentials,
    db: &D1Database,
    user: &User,
    method: Method,
    url: &Url,
    input: &Value,
) -> ApiResult<Response> {
    if method == Method::Get && url.path() == "/v1/im/shares" {
        let tenant = url
            .query_pairs()
            .find(|(k, _)| k == "tenantId")
            .map(|(_, v)| v.into_owned())
            .ok_or(Failure(400, "INVALID_TENANT"))?;
        let member = access::team(auth, db, user, &tenant, false).await?;
        let result=db.prepare("SELECT project_id AS projectId,title,owner_id AS ownerId FROM im_project_shares WHERE tenant_id=? ORDER BY project_id").bind(&[tenant.into()])?.all().await?;
        member.access.verify(db).await?;
        return Ok(Response::from_json(
            &json!({"projects":result.results::<Value>()?}),
        )?);
    }
    require(method == Method::Post, 405, "METHOD_NOT_ALLOWED")?;
    let tenant = string(input, "tenantId", 500)?;
    match url.path() {
        "/v1/im/shares" => {
            let local = string(input, "localProjectId", 500)?;
            let title = string(input, "title", 200)?;
            let id = crate::digest::checksum(
                json!([auth.origin, auth.application, user.id, local])
                    .to_string()
                    .as_bytes(),
            )
            .await?;
            let member = access::team(auth, db, user, tenant, true).await?;
            db.batch(vec![member.guard(db)?, db.prepare("INSERT INTO im_project_shares(tenant_id,project_id,owner_id,title) VALUES(?,?,?,?) ON CONFLICT(tenant_id,project_id) DO UPDATE SET title=excluded.title WHERE owner_id=excluded.owner_id")
                .bind(&[tenant.into(),(&id).into(),(&user.id).into(),title.into()])?]).await.map_err(access::transaction_error)?;
            Ok(Response::from_json(
                &json!({"projectId":id,"tenantId":tenant,"title":title}),
            )?)
        }
        "/v1/im/shares/revoke" => {
            let project = string(input, "projectId", 500)?;
            let member = access::team(auth, db, user, tenant, true).await?;
            let sets = db.batch(vec![member.guard(db)?, db.prepare("DELETE FROM im_project_shares WHERE tenant_id=? AND project_id=? AND owner_id=? RETURNING project_id")
                .bind(&[tenant.into(),project.into(),(&user.id).into()])?]).await.map_err(access::transaction_error)?;
            sets[1]
                .results::<Value>()?
                .pop()
                .ok_or(Failure(403, "FORBIDDEN"))?;
            Ok(Response::empty()?.with_status(204))
        }
        _ => Err(Failure(404, "NOT_FOUND")),
    }
}
