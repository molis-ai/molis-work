use crate::auth::{Credentials, space_id};
use crate::error::{ApiResult, Failure, require};
use crate::sync::{CATALOG, Team};
use crate::validation::{fields, string};
use crate::{admission, http, write_mode};
use serde_json::{Value, json};
use worker::{Env, Method, Request, Response};

pub(crate) async fn handle(mut req: Request, env: Env) -> ApiResult<Response> {
    require(req.method() == Method::Post, 405, "METHOD_NOT_ALLOWED")?;
    admission::ip(&req, &env, "unknown").await?;
    let auth = Credentials::from_request(&req, &env)?;
    let user = auth.approval_voter().await?;
    let tenant = req
        .headers()
        .get("X-Molis-Team-Id")?
        .ok_or(Failure(400, "TEAM_ID_REQUIRED"))?;
    admission::account(&env, &space_id(&auth.origin, &auth.application, &user.id)?).await?;
    let input: Value = serde_json::from_slice(&http::bounded_body(&mut req, 16_384).await?)?;
    fields(&input, &["projectId", "reviewId", "version", "choice"])?;
    require(
        input.as_object().is_some_and(|row| row.len() == 4),
        400,
        "INVALID_FIELDS",
    )?;
    let project = string(&input, "projectId", 200)?;
    let review = string(&input, "reviewId", 2800)?;
    let version = string(&input, "version", 64)?;
    let choice = string(&input, "choice", 240)?;
    require(
        version.len() == 64 && version.bytes().all(|b| b.is_ascii_hexdigit()),
        400,
        "INVALID_VERSION",
    )?;
    let team = Team::load(
        &env,
        &auth,
        &user.id,
        tenant,
        Method::Post,
        "/v1/team/approvals/vote",
    )
    .await?;
    team.grant("work.approval.decide")?;
    require(!team.read_only(), 409, "TEAM_SYNC_READ_ONLY")?;
    write_mode::require_write(&env)?;
    let space = &team.access.space;
    let db = env.d1("DB")?;
    let active = "EXISTS (SELECT 1 FROM sync_heads WHERE space=?1 AND namespace=?7 AND key=?2 AND deleted_at IS NULL AND purged_at IS NULL)";
    let args = [
        space.as_str().into(),
        project.into(),
        review.into(),
        version.into(),
        user.id.as_str().into(),
        choice.into(),
        CATALOG.into(),
    ];
    // One transaction guards project visibility, deduplicates retries and reads the matching count.
    let mut rows = crate::team_access::batch(&db,Some(&team),vec![
        db.prepare(format!("INSERT INTO team_approval_votes(space,project,review,version,user_id,choice) SELECT ?1,?2,?3,?4,?5,?6 WHERE {active} ON CONFLICT DO NOTHING")).bind(&args)?,
        db.prepare(format!("SELECT (SELECT choice FROM team_approval_votes WHERE space=?1 AND project=?2 AND review=?3 AND version=?4 AND user_id=?5) AS own, (SELECT count(*) FROM team_approval_votes WHERE space=?1 AND project=?2 AND review=?3 AND version=?4 AND choice=?6) AS votes WHERE {active}")).bind(&args)?,
    ]).await?;
    let row = rows
        .pop()
        .ok_or(Failure(503, "INVALID_STORAGE"))?
        .results::<Value>()?
        .pop()
        .ok_or(Failure(403, "TEAM_PROJECT_DENIED"))?;
    require(row["own"] == choice, 409, "TEAM_VOTE_CONFLICT")?;
    Ok(Response::from_json(
        &json!({"userId":user.id,"votes":row["votes"]}),
    )?)
}
