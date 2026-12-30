//! Member work products have a separate transport from both project sync and personal Home sync.
use super::{Team, billing, protocol};
use crate::error::{ApiResult, Failure, require};
use crate::team_access::TeamAccess;
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;
use worker::{Env, Method, Request, wasm_bindgen_futures::JsFuture};

const DENIED: Failure = Failure(403, "TEAM_DESK_DENIED");
const UNAVAILABLE: Failure = Failure(503, "TEAM_DESK_UNAVAILABLE");

#[wasm_bindgen(module = "/src/sync/project-sharing.js")]
extern "C" {
    #[wasm_bindgen(js_name = workbenchDirectory)]
    fn directory(origin: &str, bearer: &str, identity: &str) -> JsValue;
}
#[wasm_bindgen(module = "/src/sync/workbench.js")]
extern "C" {
    #[wasm_bindgen(js_name = sweepDesks)]
    fn sweep_desks(env: &Env) -> worker::js_sys::Promise;
    #[wasm_bindgen(js_name = workbench)]
    fn serve(env: &Env, roster: JsValue, identity: &str, payload: &str) -> worker::js_sys::Promise;
}

pub async fn sweep(env: &Env) -> ApiResult<()> {
    JsFuture::from(sweep_desks(env))
        .await
        .map_err(|_| UNAVAILABLE)?;
    Ok(())
}

pub async fn request(
    req: &mut Request,
    env: &Env,
    team: &Team,
    writable: bool,
) -> ApiResult<Value> {
    let input = if req.method() == Method::Get {
        let url = req.url()?;
        let get = |name: &str| crate::http::query(&url, name);
        let action = get("action");
        require(
            matches!(action.as_str(), "index" | "list" | "read" | "history"),
            400,
            "INVALID_ACTION",
        )?;
        json!({"action":action,"desk":get("desk"),"item":get("item"),"after":get("after"),"writable":writable})
    } else {
        let v = protocol::body(req).await?;
        require(
            matches!(
                v["action"].as_str(),
                Some("save" | "offer" | "claim" | "accept" | "decline" | "withdraw")
            ),
            400,
            "INVALID_ACTION",
        )?;
        require(
            v["member"] == team.membership
                && v["workbenchEpoch"] == team.access.proof()["versions"]["membership"],
            DENIED.0,
            DENIED.1,
        )?;
        v
    };
    execute(req, env, team, input).await
}

/// Also reconcile from the owner's routine status refresh. Roster failure never grants
/// custody or takes away a member's access. A later refresh retries the same transition.
pub async fn reconcile(req: &Request, env: &Env, team: &Team) -> ApiResult<()> {
    if team.role != "OWNER" {
        return Ok(());
    }
    let present = env
        .d1("DB")?
        .prepare("SELECT 1 AS ok FROM team_desks WHERE space=? AND (archived IS NULL OR custodian IS NOT ?) LIMIT 1")
        .bind(&[team.access.space.as_str().into(),team.membership.as_str().into()])?
        .first::<i64>(Some("ok"))
        .await?;
    if present.is_some() {
        execute(req, env, team, json!({"action":"reconcile"})).await?;
    }
    Ok(())
}

async fn execute(req: &Request, env: &Env, team: &Team, mut input: Value) -> ApiResult<Value> {
    let auth = crate::auth::Credentials::from_request(req, env)?;
    let db = env.d1("DB")?;
    let space = &team.access.space;
    let user = &team.access.user;
    if team.role == "OWNER" {
        team.access.observe("project.owner");
    }
    // A client may never attest to a seat. Check both parties again when accepting.
    let other = match input["action"].as_str() {
        Some("offer") => {
            require(team.role=="OWNER",DENIED.0,DENIED.1)?;
            Some(crate::validation::string(&input,"recipient",200)?.to_owned())
        },
        Some("accept") => db.prepare("SELECT issuer FROM team_desk_offers WHERE id=? AND space=? AND recipient_member=? AND state='pending'")
            .bind(&[input["offer"].as_str().unwrap_or("").into(),space.as_str().into(),team.membership.as_str().into()])?
            .first::<String>(Some("issuer")).await?,
        _ => None
    };
    if let Some(subject) = other {
        let observed = TeamAccess::begin(&db, space.clone(), &subject).await?;
        let seat = billing::assignment(env, auth.bearer(), &team.id, user, &subject).await?;
        observed
            .bind_seat(&db, seat.as_deref().unwrap_or(""))
            .await?;
        require(seat.is_some(), DENIED.0, DENIED.1)?;
        input["verifiedSeat"] = json!(seat);
    } else {
        input["verifiedSeat"] = Value::Null;
    }
    let identity = json!({"userId":user,"membershipId":team.membership,"role":team.role,
        "version":team.member_version,"space":space,"tenant":team.id,"limit":team.entitlement.limit,
        "proof":team.access.proof()})
    .to_string();
    let roster = directory(&auth.origin, auth.bearer(), &identity);
    let raw = JsFuture::from(serve(env, roster, &identity, &input.to_string()))
        .await
        .map_err(|_| UNAVAILABLE)?
        .as_string()
        .ok_or(UNAVAILABLE)?;
    let result: Value = serde_json::from_str(&raw)?;
    match result["error"].as_str() {
        None => Ok(result),
        Some("conflict") => Err(Failure(409, "TEAM_DESK_CONFLICT")),
        Some("quota") => Err(Failure(413, "STORAGE_QUOTA_EXCEEDED")),
        Some("invalid") => Err(Failure(400, "INVALID_WORK_PRODUCT")),
        _ => Err(DENIED),
    }
}
