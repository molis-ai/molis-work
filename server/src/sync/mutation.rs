use super::{change_store, quota};
use crate::error::{ApiResult, Failure, require};
use crate::validation::{fields, integer, string};
use serde_json::{Value, json};
use worker::D1Database;

pub(super) struct Mutation<'a> {
    pub namespace: &'a str,
    pub policy_revision: i64,
    pub operation: &'a str,
    pub key: &'a str,
    pub base: i64,
    pub payload: String,
    pub attachments: String,
    pub action: &'static str,
    pub source: Option<i64>,
    pub fingerprint: String,
}

impl<'a> Mutation<'a> {
    pub async fn parse(
        value: &'a Value,
        action: &'static str,
        source: Option<i64>,
    ) -> ApiResult<Self> {
        fields(
            value,
            &["namespace", "policyRevision", "mutation", "attachments"],
        )?;
        let references = value["attachments"]
            .as_array()
            .ok_or(Failure(400, "INVALID_BLOBS"))?;
        require(references.len() <= 2000, 400, "INVALID_BLOBS")?;
        let mut seen = std::collections::HashSet::new();
        for reference in references {
            fields(reference, &["digest", "size"])?;
            let digest = super::protocol::digest_field(reference, "digest")?;
            require(seen.insert(digest), 400, "INVALID_BLOBS")?;
            // The reserved blob row and the account quota trigger bound it further.
            require(
                (1..=super::blob_store::MAX_BYTES).contains(&integer(reference, "size")?),
                400,
                "INVALID_BLOBS",
            )?;
        }
        let namespace = string(value, "namespace", super::policy::NAMESPACE_BYTES)?;
        let policy_revision = integer(value, "policyRevision")?;
        let m = &value["mutation"];
        fields(m, &["operationId", "key", "base", "value"])?;
        require(
            !m["value"].is_null() || references.is_empty(),
            400,
            "INVALID_BLOBS",
        )?;
        let operation = string(m, "operationId", 150)?;
        let key = string(m, "key", 500)?;
        let base = integer(m, "base")?;
        let payload = m["value"].to_string();
        require(payload.len() <= 524288, 413, "ITEM_TOO_LARGE")?;
        let identity = fingerprint_input(m, &value["attachments"], action, source)?;
        let fingerprint = crate::digest::checksum(identity.as_bytes()).await?;
        Ok(Self {
            namespace,
            policy_revision,
            operation,
            key,
            base,
            payload,
            attachments: value["attachments"].to_string(),
            action,
            source,
            fingerprint,
        })
    }

    pub async fn replay(&self, db: &D1Database, space: &str) -> ApiResult<Option<i64>> {
        change_store::replay(db, space, self.namespace, self.operation, &self.fingerprint).await
    }

    pub async fn commit(
        &self,
        db: &D1Database,
        space: &str,
        grant: super::billing::Grant,
        team: Option<&super::Team>,
    ) -> ApiResult<Value> {
        if team.is_some() {
            let mut result =
                commit_batch(db, space, std::slice::from_ref(self), grant, team).await?;
            return Ok(result["receipts"][0].take());
        }
        // A new event returns its revision from the guarded insert. Only replays
        // need to load and verify the original fingerprint, even after pruning.
        let inserted = db
            .batch(vec![
                quota::prepare_publish(db, space, grant.limit)?,
                change_store::prepare_insert(db, space, self, grant, false)?,
            ])
            .await
            .and_then(|results| match results.get(1) {
                Some(result) => Ok(result
                    .results::<Value>()?
                    .first()
                    .and_then(|row| row["revision"].as_i64())),
                None => Ok(None),
            });
        let revision = match inserted {
            Ok(Some(revision)) => revision,
            result => {
                if let Some(revision) = self.replay(db, space).await? {
                    return Ok(json!({"accepted":true,"revision":revision}));
                }
                return Err(match result {
                    Err(error) => write_failure(&super::d1_message(&error)),
                    Ok(_) => Failure(503, "SYNC_UNAVAILABLE"),
                });
            }
        };
        Ok(json!({"accepted":true,"revision":revision}))
    }
}

/// Read each receipt in the same transaction as its guarded insert, including replays.
pub(super) async fn commit_batch(
    db: &D1Database,
    space: &str,
    mutations: &[Mutation<'_>],
    grant: super::billing::Grant,
    team: Option<&super::Team>,
) -> ApiResult<Value> {
    let mut statements = Vec::with_capacity(1 + 2 * mutations.len());
    if let Some(team) = team {
        team.project_scope();
        if team.allows("work.plugin.manage")
            && mutations
                .iter()
                .any(|m| m.namespace == super::team_assets::CATALOG && m.base == 0)
        {
            team.access.observe("work.plugin.manage");
        }
        statements.push(team.access.guard(db)?);
    }
    statements.push(quota::prepare_publish(db, space, grant.limit)?);
    let mut receipt_indices = Vec::with_capacity(mutations.len());
    for m in mutations {
        // Check each owner in batch order, including duplicate operation IDs.
        if let Some(team) = team
            && m.namespace == super::team_assets::GUIDANCE
        {
            // Check in batch order, including a preceding creation in this transaction.
            statements.push(db.prepare("INSERT INTO team_project_guard(space,project)
                SELECT ?1,CASE WHEN EXISTS (SELECT 1 FROM team_project_grants
                  WHERE space=?1 AND project=json_extract(?2,'$[0]') AND user_id=?3 AND membership=?4
                  AND role IN ('editor','manager')) THEN json_extract(?2,'$[0]') ELSE '' END")
                .bind(&[space.into(),m.key.into(),team.access.user.as_str().into(),team.membership.as_str().into()])?);
        }
        if let Some(team) = team
            && m.namespace == super::team_assets::CATALOG
            && m.base == 0
            && m.payload != "null"
            && !team.allows("work.plugin.manage")
        {
            statements.push(db.prepare("INSERT INTO team_project_cas(ok) SELECT
                  json_extract(?2,'$.plugins')=coalesce((SELECT plugins FROM team_project_template WHERE space=?1),'[]')
                  OR EXISTS(SELECT 1 FROM sync_receipts WHERE space=?1 AND namespace=?3 AND operation=?4 AND fingerprint=?5)")
                  .bind(&[space.into(),m.payload.as_str().into(),m.namespace.into(),m.operation.into(),m.fingerprint.as_str().into()])?);
        }
        statements.push(change_store::prepare_insert(
            db,
            space,
            m,
            grant,
            team.is_some(),
        )?);
        if let Some(team) = team
            && m.namespace == super::team_assets::CATALOG
            && m.base == 0
            && m.payload != "null"
            && m.action == "write"
        {
            statements.push(team.init_project(db, m.key)?);
        }
        if team.is_some()
            && m.namespace == super::team_assets::CATALOG
            && m.base > 0
            && m.payload != "null"
        {
            statements.push(change_store::prepare_restored_guidance(db, space, m)?);
        }
        receipt_indices.push(statements.len());
        statements.push(
            db.prepare(
                "SELECT revision FROM sync_receipts WHERE space=? AND namespace=? AND operation=?",
            )
            .bind(&[space.into(), m.namespace.into(), m.operation.into()])?,
        );
    }
    let results = db
        .batch(statements)
        .await
        .map_err(|error| write_failure(&super::d1_message(&error)))?;
    let mut receipts = Vec::with_capacity(mutations.len());
    for index in receipt_indices {
        let rows = results
            .get(index)
            .ok_or(Failure(503, "INVALID_STORAGE"))?
            .results::<Value>()?;
        let revision = rows
            .first()
            .and_then(|r| r["revision"].as_i64())
            .ok_or(Failure(503, "INVALID_STORAGE"))?;
        receipts.push(json!({"accepted":true,"revision":revision}));
    }
    Ok(json!({"receipts":receipts}))
}

// Existing receipts hash a five-element array, with a sixth element only for historical restores.
fn fingerprint_input(
    m: &Value,
    attachments: &Value,
    action: &str,
    source: Option<i64>,
) -> ApiResult<String> {
    let (key, base, value) = (&m["key"], &m["base"], &m["value"]);
    Ok(match source {
        Some(revision) => {
            serde_json::to_string(&(key, base, value, attachments, action, revision))?
        }
        None => serde_json::to_string(&(key, base, value, attachments, action))?,
    })
}

fn write_failure(text: &str) -> Failure {
    if text.contains("TEAM_PROJECT_CONFLICT") {
        return Failure(409, "TEAM_PROJECT_CONFLICT");
    }
    if text.contains("TEAM_PROJECT_DENIED") {
        return Failure(403, "TEAM_PROJECT_DENIED");
    }
    if text.contains(crate::team_access::CHANGED.1) {
        return crate::team_access::CHANGED;
    }
    if text.contains("IDEMPOTENCY_CONFLICT") {
        return Failure(409, "IDEMPOTENCY_CONFLICT");
    }
    if text.contains("SYNC_RECOVERY_MISSING") {
        return Failure(404, "SYNC_RECOVERY_MISSING");
    }
    if text.contains("SYNC_ITEM_PURGED") {
        return Failure(409, "SYNC_ITEM_PURGED");
    }
    if text.contains("SYNC_ITEM_EXPIRED") {
        return Failure(409, "SYNC_ITEM_EXPIRED");
    }
    if text.contains("SYNC_BLOB_NOT_READY") {
        return Failure(409, "SYNC_BLOB_NOT_READY");
    }
    if text.contains("SYNC_QUOTA_EXCEEDED") {
        return Failure(413, "SYNC_QUOTA_EXCEEDED");
    }
    if text.contains("SYNC_VERSION_CONFLICT")
        || text.contains("SYNC_POLICY_CONFLICT")
        || text.contains("UNIQUE constraint")
    {
        return Failure(409, "SYNC_CONFLICT");
    }
    Failure(503, "SYNC_UNAVAILABLE")
}

pub(super) async fn restore(
    db: &D1Database,
    space: &str,
    request: &Value,
    row: &Value,
    source: Option<i64>,
    grant: super::billing::Grant,
    team: Option<&super::team::Team>,
) -> ApiResult<Value> {
    let base = integer(request, "revision")?;
    let policy_revision = integer(request, "policyRevision")?;
    let value: Value = serde_json::from_str(string(row, "value", 524288)?)?;
    let attachments: Value = serde_json::from_str(string(row, "attachments", 524288)?)?;
    let input = json!({
        "namespace": request["namespace"],
        "policyRevision": policy_revision,
        "mutation": {"operationId": request["operationId"], "key": request["key"], "base": base, "value": value},
        "attachments": attachments,
    });
    if let Some(team) = team {
        super::team_assets::validate_write(team, db, space, &input).await?;
    }
    Mutation::parse(&input, "restore", source)
        .await?
        .commit(db, space, grant, team)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprints_match_stored_write_archive_and_restore_receipts() {
        let mutation = json!({"operationId":"op","key":"键","base":2,"value":{"a":1}});
        let attachments = json!([{"digest":"abc","size":7}]);
        for (action, source) in [
            ("write", None),
            ("archive", None),
            ("restore", None),
            ("restore", Some(1)),
        ] {
            let mut stored = json!(["键", 2, {"a":1}, [{"digest":"abc","size":7}], action]);
            if let Some(revision) = source {
                stored.as_array_mut().unwrap().push(json!(revision));
            }
            assert_eq!(
                fingerprint_input(&mutation, &attachments, action, source).unwrap(),
                stored.to_string()
            );
        }
    }

    #[test]
    fn rejected_writes_keep_trigger_status_and_public_code() {
        for (trigger, status, code) in [
            ("IDEMPOTENCY_CONFLICT", 409, "IDEMPOTENCY_CONFLICT"),
            ("SYNC_RECOVERY_MISSING", 404, "SYNC_RECOVERY_MISSING"),
            ("SYNC_ITEM_PURGED", 409, "SYNC_ITEM_PURGED"),
            ("SYNC_ITEM_EXPIRED", 409, "SYNC_ITEM_EXPIRED"),
            ("SYNC_BLOB_NOT_READY", 409, "SYNC_BLOB_NOT_READY"),
            ("SYNC_QUOTA_EXCEEDED", 413, "SYNC_QUOTA_EXCEEDED"),
            ("SYNC_VERSION_CONFLICT", 409, "SYNC_CONFLICT"),
            ("SYNC_POLICY_CONFLICT", 409, "SYNC_CONFLICT"),
            ("UNIQUE constraint failed", 409, "SYNC_CONFLICT"),
            ("other storage failure", 503, "SYNC_UNAVAILABLE"),
        ] {
            assert_eq!(
                write_failure(&format!("D1_ERROR: {trigger}")),
                Failure(status, code)
            );
        }
    }
}
