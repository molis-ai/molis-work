use super::{identity, maintenance, quota, schema, team::Team};
use crate::auth::{Credentials, space_id};
use crate::error::{ApiResult, require};
use crate::http::Trace;
use crate::{admission, write_mode};
use worker::{D1Database, Env, Method, Request, Url};

pub(super) struct Access {
    pub db: D1Database,
    pub space: String,
    pub cleanup: bool,
    pub quota: i64,
    pub team: Option<Team>,
    pub writable: bool,
}

pub(super) async fn authorize(
    req: &Request,
    url: &Url,
    env: &Env,
    trace: &mut Trace,
) -> ApiResult<Access> {
    trace.enter("ip");
    admission::ip(req, env, "unknown").await?;
    trace.enter("schema");
    let tenant = req.headers().get("X-Molis-Team-Id")?;
    let personal_quota = if tenant.is_none() {
        quota::limit(env)?
    } else {
        0
    };
    let db = env.d1("DB")?;
    schema::check(&db).await?;
    trace.enter("auth");
    let credentials = tenant
        .as_ref()
        .map(|_| Credentials::from_request(req, env))
        .transpose()?;
    // Signed personal polling never substitutes for live tenant admission.
    let personal_space = if let Some(credentials) = &credentials {
        let user = credentials
            .user("/api/v1/users/me", "TEAM_AUTH_UNAVAILABLE")
            .await?;
        space_id(&credentials.origin, &credentials.application, &user.id)?
    } else {
        identity::identity(req, env).await?
    };
    trace.enter("account");
    admission::account(env, &personal_space).await?;
    let (space, quota, team) = if let Some((id, credentials)) = tenant.zip(credentials) {
        trace.enter("team");
        let team = Team::load(env, &credentials, id, req.method(), url.path()).await?;
        team.authorize(req.method(), url.path())?;
        (
            team.space_id(&credentials)?,
            team.entitlement.limit,
            Some(team),
        )
    } else {
        (personal_space, personal_quota, None)
    };
    trace.enter("write_mode");
    let writable = write_mode::writable(env)?;
    if req.method() != Method::Get {
        require(writable, 503, "SYNC_READ_ONLY")?;
    }
    let permanent_cleanup = env
        .var("SYNC_PERMANENT_CLEANUP")
        .is_ok_and(|value| value.to_string() == "enabled");
    if req.method() == Method::Post && matches!(url.path(), "/v1/trash/purge" | "/v1/history/purge")
    {
        require(permanent_cleanup, 409, "SYNC_PURGE_DISABLED")?;
    }
    if req.method() == Method::Post && url.path() == "/v1/maintenance" {
        trace.enter("maintenance.admission");
        maintenance::admit_maintenance(&db, &format!("maintenance:{space}")).await?;
    }
    Ok(Access {
        db,
        space,
        cleanup: writable && permanent_cleanup,
        quota,
        team,
        writable,
    })
}
