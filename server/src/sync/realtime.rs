use super::team::Team;
use crate::auth::{self, Credentials};
use crate::error::{ApiResult, Failure, require};
use crate::{admission, http::query, write_mode};
use serde_json::{Value, json};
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
    let ai_allowed = team.allows("work.ai.invoke") && team.entitlement.active;
    if query(url, "ai") == "1" {
        require(ai_allowed, 403, "TEAM_AI_DENIED")?;
        team.grant("work.ai.invoke")?;
    }
    let writable = write_mode::writable(env)?;
    require(method == Method::Get || writable, 503, "SYNC_READ_ONLY")?;
    let db = env.d1("DB")?;
    let mut admission = json!({
        "userId": user.id, "readOnly": !writable || team.read_only(), "aiAllowed": ai_allowed,
        "proof":team.access.proof()
    });
    match query(url, "channel").as_str() {
        "hints" => require(method == Method::Get, 403, "TEAM_PROJECT_DENIED")?,
        "room" => {
            let project = query(url, "project");
            let plugin = query(url, "plugin");
            let room = query(url, "room");
            require(
                !room.is_empty()
                    && super::team_assets::project(&project)
                    && super::team_assets::plugin_uuid(&plugin),
                403,
                "TEAM_PROJECT_DENIED",
            )?;
            let level = team.level(&db, &project, false).await?;
            let can_write = level >= super::projects::EDIT && writable && !team.read_only();
            require(
                method == Method::Get || can_write,
                403,
                "TEAM_PROJECT_DENIED",
            )?;
            admission["readOnly"] = json!(!can_write);
            let epoch = db
                .prepare(
                    "SELECT epoch FROM team_live_rooms WHERE space=? AND project=? AND plugin=?",
                )
                .bind(&[
                    team.access.space.as_str().into(),
                    project.as_str().into(),
                    plugin.as_str().into(),
                ])?
                .first::<i64>(Some("epoch"))
                .await?
                .ok_or(Failure(403, "TEAM_PROJECT_DENIED"))?;
            admission["project"] = Value::String(project);
            admission["plugin"] = Value::String(plugin);
            admission["room"] = Value::String(room);
            admission["epoch"] = json!(epoch);
        }
        _ => return Err(Failure(400, "INVALID_REALTIME_CHANNEL")),
    }
    admission["proof"] = team.access.proof();
    team.access.verify(&db).await?;
    Ok(Response::from_json(&admission)?)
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
    // Bind even a free-form private answer to the caller's original grants until delivery.
    team.project_scope();
    let source = req.headers().get("X-Molis-Project-Source")?;
    let project = req.headers().get("X-Molis-Project-Id")?;
    let mut material = Value::Null;
    require(
        source.is_none() || project.is_some(),
        403,
        "TEAM_PROJECT_DENIED",
    )?;
    if let Some(ref id) = project {
        require(super::team_assets::project(id), 403, "TEAM_PROJECT_DENIED")?;
        team.level(&env.d1("DB")?, id, false).await?;
        if let Some(source) = source {
            require(
                matches!(source.as_str(), "guidance" | "discussion"),
                403,
                "TEAM_PROJECT_DENIED",
            )?;
            if source == "discussion" {
                team.grant("work.im.read")?;
            }
            material = super::projects::project_response(
                env,
                &team,
                &auth,
                json!({"action":"material","projectId":id,"source":source,"through":req.headers().get("X-Molis-Source-Through")?}),
            )
            .await?;
            require(
                material["items"]
                    .as_array()
                    .is_some_and(|items| !items.is_empty() && items.iter().all(Value::is_string)),
                409,
                "TEAM_MATERIAL_EMPTY",
            )?;
        }
    }
    team.access.verify(&env.d1("DB")?).await?;
    use sha2::{Digest, Sha256};
    let mut proof = team.access.proof();
    proof["subject"] = json!([team.membership, team.member_version, project]);
    if !material.is_null() {
        proof["material"] = json!(hex::encode(Sha256::digest(material.to_string().as_bytes())));
    }
    let revision = hex::encode(Sha256::digest(
        json!([team.membership, team.member_version, proof])
            .to_string()
            .as_bytes(),
    ));
    Ok(Response::from_json(&json!({
        "accessRevision":revision,
        "userId": user.id, "displayName": user.name, "teamId": team.id, "proof":proof,"material":material
    }))?)
}
