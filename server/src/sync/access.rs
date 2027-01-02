use super::{identity, maintenance, round, schema, team::Team};
use crate::auth::{Credentials, space_id};
use crate::error::{ApiResult, require};
use crate::http::Trace;
use crate::{admission, write_mode};
use worker::{D1Database, Env, Method, Request, Url};

pub(super) struct Access {
    pub db: D1Database,
    pub space: String,
    pub cleanup: bool,
    pub grant: super::billing::Grant,
    pub include_round_quota: bool,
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
    let db = env.d1("DB")?;
    schema::check(&db).await?;
    trace.enter("auth");
    let credentials = Credentials::from_request(req, env)?;
    // Team membership always requires live Auth, even for a signed read.
    let subject = if tenant.is_some() {
        credentials
            .user("/api/v1/users/me", "TEAM_AUTH_UNAVAILABLE")
            .await?
            .id
    } else {
        identity::identity(req, env, &credentials).await?
    };
    let personal_space = space_id(&credentials.origin, &credentials.application, &subject)?;
    trace.enter("account");
    admission::account(env, &personal_space).await?;
    let (space, team) = if let Some(id) = tenant {
        trace.enter("team");
        let team = Team::load(env, &credentials, &subject, id, req.method(), url.path()).await?;
        team.authorize(req.method(), url.path())?;
        (team.access.space.clone(), Some(team))
    } else {
        (personal_space, None)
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
    // Reservation already charged the bytes. Check the live subscription at every
    // subsequent upload step, including completion after a service period ended.
    let finish_upload = matches!(
        (req.method(), url.path()),
        (Method::Put, "/v1/blobs/chunk") | (Method::Post, "/v1/blobs/complete")
    );
    let needs_limit = finish_upload
        || include_round_quota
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
    let grant = if let Some(team) = &team {
        super::billing::Grant {
            limit: team.entitlement.limit,
            history_days: team.entitlement.history_days,
        }
    } else if needs_limit {
        trace.enter("billing");
        super::billing::user(env, credentials.bearer(), &subject).await?
    } else {
        super::billing::Grant::default()
    };
    if finish_upload {
        require(
            grant.history_days.is_some() && grant.limit > 0,
            413,
            "SYNC_QUOTA_EXCEEDED",
        )?;
    }
    Ok(Access {
        include_round_quota,
        db,
        space,
        cleanup: writable && permanent_cleanup,
        grant,
        team,
        writable,
    })
}
