use super::{
    access::{self, Access},
    blobs, changes, history, maintenance, mutation,
    policy::PolicyUpdate,
    policy_store,
    protocol::body,
    quota, retention, round,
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
    let Access {
        db,
        space,
        cleanup,
        limit,
        include_round_quota,
        team,
    } = access::authorize(&req, &url, &env, trace).await?;
    if team.is_some()
        && req.method() == Method::Get
        && matches!(
            url.path(),
            "/v1/changes"
                | "/v1/history"
                | "/v1/history/keys"
                | "/v1/history/version"
                | "/v1/trash/heads"
        )
        && let Some((_, namespace)) = url.query_pairs().find(|(key, _)| key == "namespace")
    {
        super::team_assets::collection(&namespace)?;
    }
    if url.path().starts_with("/v1/blobs/") {
        trace.enter("blobs");
        return blobs::handle(&mut req, &env, &db, &space, limit).await;
    }
    if url.path().starts_with("/v1/history") {
        trace.enter("history");
        return history::handle(&mut req, &db, &space, cleanup, limit, team.as_ref()).await;
    }
    trace.enter("dispatch");
    let value = match (req.method(), url.path()) {
        (Method::Get, "/v1/team/status") => {
            let team = team.as_ref().ok_or(Failure(400, "TEAM_ID_REQUIRED"))?;
            let bearer = req
                .headers()
                .get("Authorization")?
                .ok_or(Failure(401, "UNAUTHORIZED"))?;
            let credits = super::billing::credits(&env, &bearer, &team.id).await.ok();
            Ok(team.status(
                quota::read(&db, &space, limit).await?,
                env.var("AUTH_ORIGIN")?.to_string(),
                env.var("BILLING_ORIGIN")?.to_string(),
                credits,
            ))
        }
        (Method::Get, "/v1/round") => {
            let mut snapshot =
                round::read(&db, &space, include_round_quota.then_some(limit), trace).await?;
            if let Some(team) = &team {
                snapshot["readOnly"] = json!(team.entitlement.read_only());
            }
            Ok(snapshot)
        }
        (Method::Get, "/v1/policy") => {
            trace.enter("policy.read");
            policy_store::read(&db, &space).await
        }
        (Method::Get, "/v1/quota") => {
            trace.enter("quota.read");
            quota::read(&db, &space, limit).await
        }
        (Method::Get, "/v1/quota/breakdown") => {
            trace.enter("quota.breakdown");
            quota::breakdown(&db, &space).await
        }
        (Method::Get, "/v1/trash/heads") => {
            trace.enter("trash.heads");
            retention::purged_heads(&req, &db, &space, crate::write_mode::writable(&env)?).await
        }
        (Method::Get, "/v1/trash") => {
            trace.enter("trash.list");
            let mut list = retention::list(&req, &db, &space).await?;
            if cleanup {
                list["permanentCleanup"] = json!(true);
            }
            Ok(list)
        }
        (Method::Post, "/v1/trash/restore") => {
            trace.enter("trash.restore");
            retention::restore(&mut req, &db, &space, limit, team.as_ref()).await
        }
        (Method::Post, "/v1/trash/purge") => {
            trace.enter("trash.purge");
            retention::purge(&mut req, &db, &space, team.as_ref()).await
        }
        (Method::Post, "/v1/maintenance") => {
            let value = body(&mut req).await?;
            fields(&value, &[])?;
            trace.enter("maintenance.sweep");
            maintenance::sweep(&env, Some(&space)).await
        }
        (Method::Put, "/v1/policy") => {
            trace.enter("policy.validate");
            let update = PolicyUpdate::parse(body(&mut req).await?, &space)?;
            if team.is_some() {
                for namespace in &update.namespaces {
                    super::team_assets::collection(namespace)?;
                }
            }
            trace.enter("policy.save");
            policy_store::save(&db, &space, update).await
        }
        (Method::Get, "/v1/changes") => {
            let namespace = query(&url, "namespace");
            trace.enter("changes.selection");
            policy_store::validate_namespace(&namespace)?;
            if let Some((_, key)) = url.query_pairs().find(|(name, _)| name == "key") {
                require(!key.is_empty() && key.len() <= 500, 400, "INVALID_KEY")?;
                if team.is_some() && namespace == super::team_assets::CATALOG {
                    require(
                        super::team_assets::project(&key),
                        403,
                        "TEAM_PERSONAL_ASSET",
                    )?;
                }
                trace.enter("changes.current");
                return Ok(Response::from_json(
                    &changes::current(&db, &space, &namespace, &key).await?,
                )?);
            }
            let Some(after) = query(&url, "after").parse::<i64>().ok().filter(|n| *n >= 0) else {
                // Keep the existing selection error precedence for malformed cursors.
                policy_store::require_enabled(&db, &space, &namespace).await?;
                return Err(Failure(400, "INVALID_CURSOR"));
            };
            trace.enter("changes.page");
            changes::page(&db, &space, &namespace, after).await
        }
        (Method::Post, "/v1/changes/check") => {
            let team = team.as_ref().ok_or(Failure(400, "TEAM_ID_REQUIRED"))?;
            trace.enter("changes.check_policy");
            let input = super::protocol::changes_body(&mut req).await?;
            let mutation = mutation::Mutation::parse(&input, "write", None).await?;
            policy_store::require_selection(
                &db,
                &space,
                mutation.namespace,
                Some(mutation.policy_revision),
            )
            .await?;
            super::team_assets::validate_write(team, &db, &space, &input).await?;
            Ok(json!({"allowed":true}))
        }
        (Method::Post, "/v1/changes") => {
            trace.enter("changes.body");
            let input = super::protocol::changes_body(&mut req).await?;
            trace.enter("changes.validate");
            let cursor = req
                .headers()
                .get("x-molis-sync-after")?
                .map(|s| {
                    s.parse::<i64>()
                        .ok()
                        .filter(|n| (0..=9_007_199_254_740_991).contains(n))
                        .ok_or(Failure(400, "INVALID_CURSOR"))
                })
                .transpose()?;
            let (mut receipt, namespace) = if let Some(items) = batch_items(&input)? {
                let mut mutations = Vec::with_capacity(items.len());
                for item in items {
                    if let Some(team) = &team {
                        super::team_assets::validate_write(team, &db, &space, item).await?;
                    }
                    mutations.push(mutation::Mutation::parse(item, "write", None).await?);
                }
                let namespace = mutations[0].namespace;
                if cursor.is_some() {
                    require(
                        mutations.iter().all(|entry| entry.namespace == namespace),
                        400,
                        "INVALID_CURSOR",
                    )?;
                }
                trace.enter("changes.commit_batch");
                (
                    mutation::commit_batch(&db, &space, &mutations, limit).await?,
                    namespace,
                )
            } else {
                if let Some(team) = &team {
                    super::team_assets::validate_write(team, &db, &space, &input).await?;
                }
                let mutation = mutation::Mutation::parse(&input, "write", None).await?;
                trace.enter("changes.commit");
                (
                    mutation.commit(&db, &space, limit).await?,
                    mutation.namespace,
                )
            };
            if let Some(after) = cursor {
                trace.enter("changes.followup");
                match changes::followup(limit, &db, &space, namespace, after).await {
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
    fn batch_envelope_bounds_and_account_fields() {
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
        assert_eq!(
            batch_items(&json!({"changes": [1], "space": "other"})),
            Err(Failure(400, "INVALID_FIELDS"))
        );
    }
}
