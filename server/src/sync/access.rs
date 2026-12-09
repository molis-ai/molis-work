use super::{identity, maintenance, round, schema, team::Team};
use crate::error::{ApiResult, require};
use crate::http::Trace;
use crate::{admission, write_mode};
use worker::{D1Database, Env, Method, Request, Url};

pub(super) struct Access {
    pub db: D1Database,
    pub space: String,
    pub limit: i64,
    pub team: Option<Team>,
    pub cleanup: bool,
    pub include_round_quota: bool,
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
    let db = env.d1("DB")?;
    schema::check(&db).await?;
    trace.enter("auth");
    let credentials = crate::auth::Credentials::from_request(req, env)?;
    let subject = identity::identity(req, env, &credentials).await?;
    let user_space =
        crate::auth::space_id(&credentials.origin, &credentials.application, &subject)?;
    trace.enter("account");
    admission::account(env, &user_space).await?;
    let team = match req.headers().get("X-Molis-Team-Id")? {
        Some(id) => {
            trace.enter("team");
            let team = Team::load(env, &credentials, id, req.method(), url.path()).await?;
            team.authorize(req.method(), url.path())?;
            Some(team)
        }
        None => None,
    };
    let space = match &team {
        Some(team) => team.space_id(&credentials)?,
        None => user_space,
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
    // Fetch once per admission, including a whole batch. No cached entitlement survives a downgrade.
    let include_round_quota =
        req.method() == Method::Get && url.path() == "/v1/round" && round::wants_quota(url)?;
    let needs_limit = include_round_quota
        || matches!(
            (req.method(), url.path()),
            (Method::Get, "/v1/quota")
                | (
                    Method::Post,
                    "/v1/changes"
                        | "/v1/history/archive"
                        | "/v1/history/restore"
                        | "/v1/trash/restore"
                        | "/v1/blobs/reserve",
                )
        );
    let limit = if let Some(team) = &team {
        team.entitlement.limit
    } else if needs_limit {
        trace.enter("billing");
        super::billing::limit(env, credentials.bearer(), &subject).await?
    } else {
        0
    };
    Ok(Access {
        limit,
        db,
        team,
        space,
        cleanup: writable && permanent_cleanup,
        include_round_quota,
    })
}
