use super::{identity, team::Team};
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
    let user = identity::identity(req, env, &auth).await?;
    if joining {
        admission::account(
            env,
            &auth::space_id(&auth.origin, &auth.application, &user)?,
        )
        .await?;
    }
    let method = req.method();
    let team = Team::load(env, &auth, tenant, method.clone(), "/v1/realtime").await?;
    team.authorize(method.clone(), "/v1/realtime")?;
    let ai_allowed = team.grant("work.ai.invoke").is_ok();
    if query(url, "ai") == "1" {
        require(ai_allowed, 403, "TEAM_AI_DENIED")?;
    }
    let writable = write_mode::writable(env)?;
    require(method == Method::Get || writable, 503, "SYNC_READ_ONLY")?;
    Ok(Response::from_json(&json!({
        "userId": user, "readOnly": !writable || team.entitlement.read_only(), "aiAllowed": ai_allowed
    }))?)
}
