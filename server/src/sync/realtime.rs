use super::team::Team;
use crate::auth::{self, Credentials};
use crate::error::{ApiResult, Failure, require};
use crate::{admission, http::query, write_mode};
use serde_json::json;
use worker::{Env, Method, Request, Response, Url};

/// Realtime gateway/DO admission. The gateway alone constructs this internal request.
/// Reads, including recipient fanout and idle checks, always verify live identity.
pub(super) async fn access(req: &Request, env: &Env, url: &Url) -> ApiResult<Response> {
    let joining = query(url, "join") == "1";
    if joining {
        admission::ip(req, env, "unknown").await?;
    }
    let auth = Credentials::from_request(req, env)?;
    let tenant = req
        .headers()
        .get("X-Molis-Team-Id")?
        .ok_or(Failure(400, "TEAM_ID_REQUIRED"))?;
    let user = auth
        .user("/api/v1/users/me", "TEAM_AUTH_UNAVAILABLE")
        .await?;
    if joining {
        admission::account(
            env,
            &auth::space_id(&auth.origin, &auth.application, &user.id)?,
        )
        .await?;
    }
    let method = req.method();
    let team = Team::load(env, &auth, &user.id, tenant, method.clone(), "/v1/realtime").await?;
    team.authorize(method.clone(), "/v1/realtime")?;
    let ai_allowed = team.allows("work.ai.invoke") && team.allows("work.ai.policy");
    if query(url, "ai") == "1" {
        require(ai_allowed, 403, "TEAM_AI_DENIED")?;
        team.grant("work.ai.invoke")?;
        team.grant("work.ai.policy")?;
    }
    let writable = write_mode::writable(env)?;
    require(method == Method::Get || writable, 503, "SYNC_READ_ONLY")?;
    team.access.verify(&env.d1("DB")?).await?;
    Ok(Response::from_json(&json!({
        "userId": user.id, "readOnly": !writable || team.read_only(), "aiAllowed": ai_allowed
    }))?)
}

/// Both inference tracks use a fresh subject, role policy and tenant seat.
pub(super) async fn ai_access(req: &Request, env: &Env) -> ApiResult<Response> {
    require(req.method() == Method::Post, 405, "METHOD_NOT_ALLOWED")?;
    require(write_mode::writable(env)?, 503, "SYNC_READ_ONLY")?;
    admission::ip(req, env, "unknown").await?;
    let auth = Credentials::from_request(req, env)?;
    let user = auth
        .user("/api/v1/users/me", "TEAM_AUTH_UNAVAILABLE")
        .await?;
    admission::account(
        env,
        &auth::space_id(&auth.origin, &auth.application, &user.id)?,
    )
    .await?;
    let tenant = req
        .headers()
        .get("X-Molis-Team-Id")?
        .ok_or(Failure(400, "TEAM_ID_REQUIRED"))?;
    let team = Team::load(
        env,
        &auth,
        &user.id,
        tenant,
        Method::Post,
        "/v1/team/ai/access",
    )
    .await?;
    require(team.entitlement.active, 403, "TEAM_AI_SEAT_REQUIRED")?;
    team.grant("work.ai.invoke")?;
    team.grant("work.ai.policy")?;
    team.access.verify(&env.d1("DB")?).await?;
    Ok(Response::from_json(&json!({
        "userId": user.id, "displayName": user.name, "teamId": team.id
    }))?)
}
