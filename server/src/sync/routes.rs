use super::{
    access::{self, Access},
    blobs, changes, history, maintenance, mutation,
    policy::PolicyUpdate,
    policy_store,
    protocol::body,
    quota, retention, round, team_assets,
};
use crate::error::{ApiResult, Failure, require};
use crate::http::{Trace, query};
use crate::validation::fields;
use serde_json::{Value, json};
use worker::*;

fn batch_items(input: &Value) -> ApiResult<Option<&[Value]>> {
    let Some(items) = input.get("changes") else {
        return Ok(None);
    };
    fields(input, &["changes"])?;
    let items = items
        .as_array()
        .ok_or(Failure(400, "INVALID_CHANGE_BATCH"))?;
    require(!items.is_empty(), 400, "INVALID_CHANGE_BATCH")?;
    require(items.len() <= 20, 413, "CHANGE_BATCH_TOO_LARGE")?;
    Ok(Some(items))
}

pub(super) async fn dispatch(mut req: Request, env: Env, trace: &mut Trace) -> ApiResult<Response> {
    let url = req.url()?;
    if url.path() == "/internal/team/ai/access" {
        return super::realtime::ai_access(&req, &env).await;
    }
    if url.path() == "/internal/realtime/access" {
        return super::realtime::access(&req, &env, &url).await;
    }
    if url.path() == "/health" && req.method() == Method::Get {
        return Ok(Response::from_json(&json!({"ok":true}))?);
    }
    if matches!(
        (req.method(), url.path()),
        (Method::Get, "/v1/subscription/lifecycle")
            | (Method::Post, "/v1/subscription/lifecycle/ack")
    ) {
        trace.enter("subscription.lifecycle");
        return Ok(Response::from_json(
            &super::lifecycle::request(&mut req, &env).await?,
        )?);
    }
    let access = access::authorize(&req, &url, &env, trace).await?;
    let response = serve(&mut req, &url, &env, trace, &access).await?;
    // The atomic sharing transaction guards its own actor. Accepting leadership can itself
    // supersede that actor's viewer grant. Its only response is an acknowledgement.
    if let Some(team) = &access.team
        && !(req.method() == Method::Post && url.path() == "/v1/team/projects")
    {
        team.access.verify(&access.db).await?;
    }
    Ok(response)
}

async fn serve(
    req: &mut Request,
    url: &Url,
    env: &Env,
    trace: &mut Trace,
    access: &Access,
) -> ApiResult<Response> {
    let Access {
        db, space, team, ..
    } = access;
    let (cleanup, limit, include_round_quota, writable) = (
        access.cleanup,
        access.grant.limit,
        access.include_round_quota,
        access.writable,
    );
    let team = team.as_ref();
    if team.is_some()
        && req.method() == Method::Get
        && matches!(
            url.path(),
            "/v1/changes" | "/v1/history" | "/v1/history/keys" | "/v1/history/version"
        )
    {
        team_assets::collection(&query(url, "namespace"))?;
    }
    if url.path().starts_with("/v1/blobs/") {
        trace.enter("blobs");
        return blobs::handle(req, env, db, space, limit).await;
    }
    if url.path().starts_with("/v1/history") {
        trace.enter("history");
        return history::handle(req, db, space, cleanup, access.grant, team).await;
    }
    trace.enter("dispatch");
    let value = match (req.method(), url.path()) {
        (Method::Get | Method::Post, "/v1/team/workbench") => {
            super::workbench::request(
                req,
                env,
                team.ok_or(Failure(400, "TEAM_ID_REQUIRED"))?,
                writable,
            )
            .await
        }
        (Method::Get | Method::Post, "/v1/team/projects") => {
            super::projects::sharing(req, env, team.ok_or(Failure(400, "TEAM_ID_REQUIRED"))?).await
        }
        (Method::Get, "/v1/team/status") => {
            let team = team.ok_or(Failure(400, "TEAM_ID_REQUIRED"))?;
            let bearer = req
                .headers()
                .get("Authorization")?
                .ok_or(Failure(401, "UNAUTHORIZED"))?;
            let credits = super::billing::credits(env, &bearer, &team.id).await.ok();
            let mut status = team.status(
                quota::read(db, space, limit).await?,
                env.var("AUTH_ORIGIN")?.to_string(),
                env.var("BILLING_ORIGIN")?.to_string(),
                credits,
                writable,
            );
            if writable && super::workbench::reconcile(req, env, team).await.is_err() {
                status["custodyPending"] = json!(true);
            }
            status["projectEpoch"] = json!(team.project_epoch());
            status["projectAccess"] = json!(team.projects(db, None).await?);
            status["projectTemplate"] = team.template(db).await?;
            status["membershipId"] = json!(team.membership);
            status["workbenchEpoch"] = team.access.proof()["versions"]["membership"].clone();
            Ok(status)
        }
        (Method::Get, "/v1/round") => {
            let mut snapshot =
                round::read(db, space, include_round_quota.then_some(limit), trace, team).await?;
            if let Some(team) = team {
                snapshot["readOnly"] = json!(!writable || team.read_only());
            }
            Ok(snapshot)
        }
        (Method::Get, "/v1/policy") => {
            trace.enter("policy.read");
            policy_store::read(db, space).await
        }
        (Method::Get, "/v1/quota") => {
            trace.enter("quota.read");
            quota::read(db, space, limit).await
        }
        (Method::Get, "/v1/quota/breakdown") => {
            trace.enter("quota.breakdown");
            quota::breakdown(db, space).await
        }
        (Method::Get, "/v1/trash") => {
            trace.enter("trash.list");
            let mut list = retention::list(req, db, space, team).await?;
            if cleanup {
                list["permanentCleanup"] = json!(true);
            }
            Ok(list)
        }
        (Method::Post, "/v1/trash/restore") => {
            trace.enter("trash.restore");
            retention::restore(req, db, space, access.grant, team).await
        }
        (Method::Post, "/v1/trash/purge") => {
            trace.enter("trash.purge");
            retention::purge(req, db, space, team).await
        }
        (Method::Post, "/v1/maintenance") => {
            let value = body(req).await?;
            fields(&value, &[])?;
            trace.enter("maintenance.sweep");
            maintenance::sweep(env, Some(space), team).await
        }
        (Method::Put, "/v1/policy") => {
            trace.enter("policy.validate");
            let update = PolicyUpdate::parse(body(req).await?, space)?;
            if team.is_some() {
                team_assets::validate_policy(&update)?;
            }
            trace.enter("policy.save");
            policy_store::save(db, space, update, team).await
        }
        (Method::Get, "/v1/changes") => {
            let namespace = query(url, "namespace");
            trace.enter("changes.selection");
            policy_store::validate_namespace(&namespace)?;
            if let Some((_, key)) = url.query_pairs().find(|(name, _)| name == "key") {
                require(!key.is_empty() && key.len() <= 500, 400, "INVALID_KEY")?;
                if team.is_some() {
                    team_assets::catalog_key(&namespace, &key)?;
                }
                trace.enter("changes.current");
                let mut current = changes::current(db, space, &namespace, &key).await?;
                if let Some(team) = team
                    && team.projects(db, Some(&key)).await?.is_empty()
                {
                    current["event"] = Value::Null;
                }
                return Ok(Response::from_json(&current)?);
            }
            let Some(after) = query(url, "after").parse::<i64>().ok().filter(|n| *n >= 0) else {
                // Keep the existing selection error precedence for malformed cursors.
                policy_store::require_enabled(db, space, &namespace).await?;
                return Err(Failure(400, "INVALID_CURSOR"));
            };
            trace.enter("changes.page");
            changes::page(db, space, &namespace, after, team).await
        }
        (Method::Post, "/v1/changes/check") => {
            let team = team.ok_or(Failure(400, "TEAM_ID_REQUIRED"))?;
            trace.enter("changes.check_policy");
            let input = body(req).await?;
            let mutation = mutation::Mutation::parse(&input, "write", None).await?;
            team_assets::catalog_key(mutation.namespace, mutation.key)?;
            policy_store::require_selection(
                db,
                space,
                mutation.namespace,
                Some(mutation.policy_revision),
            )
            .await?;
            team_assets::validate_write(team, db, space, &input).await?;
            Ok(json!({"allowed":true}))
        }
        (Method::Post, "/v1/changes") => {
            trace.enter("changes.body");
            let input = super::protocol::changes_body(req).await?;
            trace.enter("changes.validate");
            if let Some(items) = batch_items(&input)? {
                require(
                    req.headers().get("x-molis-sync-after")?.is_none(),
                    400,
                    "INVALID_CURSOR",
                )?;
                let mut mutations = Vec::with_capacity(items.len());
                for item in items {
                    if let Some(team) = team {
                        team_assets::validate_write(team, db, space, item).await?;
                    }
                    mutations.push(mutation::Mutation::parse(item, "write", None).await?);
                }
                trace.enter("changes.commit_batch");
                return Ok(Response::from_json(
                    &mutation::commit_batch(db, space, &mutations, access.grant, team).await?,
                )?);
            }
            if let Some(team) = team {
                team_assets::validate_write(team, db, space, &input).await?;
            }
            let mutation = mutation::Mutation::parse(&input, "write", None).await?;
            let cursor = req
                .headers()
                .get("x-molis-sync-after")?
                .map(|s| {
                    s.parse::<i64>()
                        .ok()
                        .filter(|n| *n >= 0)
                        .ok_or(Failure(400, "INVALID_CURSOR"))
                })
                .transpose()?;
            trace.enter("changes.commit");
            let mut receipt = mutation.commit(db, space, access.grant, team).await?;
            if let Some(after) = cursor {
                trace.enter("changes.followup");
                match changes::followup(db, space, mutation.namespace, after, team, limit).await {
                    Ok(snapshot) => receipt["followup"] = snapshot,
                    // An old receipt can still be replayed after deselection. It
                    // confers no access to the now-disabled stream.
                    Err(Failure(403, "COLLECTION_DISABLED")) => {}
                    Err(error) => return Err(error),
                }
            }
            Ok(receipt)
        }
        _ => Err(Failure(404, "NOT_FOUND")),
    }?;
    Ok(Response::from_json(&value)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_envelope_bounds_and_postel_extra_fields() {
        assert_eq!(batch_items(&json!({"mutation": {}})).unwrap(), None);
        for count in [1, 20] {
            assert_eq!(
                batch_items(&json!({"changes": vec![1; count]}))
                    .unwrap()
                    .unwrap()
                    .len(),
                count
            );
        }
        assert_eq!(
            batch_items(&json!({"changes": []})),
            Err(Failure(400, "INVALID_CHANGE_BATCH"))
        );
        assert_eq!(
            batch_items(&json!({"changes": {}})),
            Err(Failure(400, "INVALID_CHANGE_BATCH"))
        );
        assert_eq!(
            batch_items(&json!({"changes": vec![1; 21]})),
            Err(Failure(413, "CHANGE_BATCH_TOO_LARGE"))
        );
        // Postel tolerant read (P1-09 / native-01): unknown extra fields on batch envelopes are ignored
        // (`space` is always derived from authenticated Access, never request body).
        assert_eq!(
            batch_items(&json!({"changes": [1], "futureField": "v2", "space": "other"}))
                .unwrap()
                .unwrap()
                .len(),
            1
        );
    }
}
