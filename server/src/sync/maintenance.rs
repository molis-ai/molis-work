use crate::error::{ApiResult, Failure};
use crate::validation::string;
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::{Bucket, D1Database, D1Result, Env};

/// The parent head `p` belongs to a collection the Host declared with `cascade_children`
/// in this space's policy. Never inferred from a package or collection name.
const CASCADE_PARENT: &str = "EXISTS(SELECT 1 FROM sync_policy pol,json_each(pol.cascades) n WHERE pol.space=p.space AND n.value=p.namespace)";

// Cloudflare allows 1,000 D1 queries and other subrequests in one run of a paid Worker. Counting every statement:
// a pass is 9 (`prune` 4, `enqueue` 5), a queued generation 7 at most (two notes, list, delete, three to close it),
// and the rest (schema, rate windows, the orphan scan) stays under 60.
// One subscription reconciliation: select, reschedule, CHECK, CLAIM, clear and RELEASE.
const LIFECYCLE_COST: usize = 6;
const RUN_BUDGET: usize = 1_000 - LIFECYCLE_COST;
const PASS_COST: usize = 9;
const ROUND: usize = 20;
const ROUND_COST: usize = 1 + 7 * ROUND;
const SCHEDULED_ROUNDS: usize = 4;
const SCHEDULED_PASSES: usize = (RUN_BUDGET - 60 - SCHEDULED_ROUNDS * ROUND_COST) / PASS_COST;

/// Runs `step` until it answers that nothing is left, `limit` times at most.
async fn repeat(limit: usize, mut step: impl AsyncFnMut() -> ApiResult<bool>) -> ApiResult<()> {
    for _ in 0..limit {
        if !step().await? {
            break;
        }
    }
    Ok(())
}

fn changes(results: &[D1Result]) -> ApiResult<usize> {
    let mut total = 0;
    for result in results {
        total += result.meta()?.and_then(|meta| meta.changes).unwrap_or(0);
    }
    Ok(total)
}

/** Claim first: restoring a deleted head and purging it compete on the same D1 row. */
pub(crate) async fn claim(
    db: &D1Database,
    space: &str,
    namespace: &str,
    key: &str,
    revision: i64,
    team: Option<&super::Team>,
) -> ApiResult<()> {
    let args = [
        space.into(),
        namespace.into(),
        key.into(),
        JsValue::from_f64(revision as f64),
    ];
    crate::team_access::batch(db,team,vec![
        db.prepare("UPDATE sync_heads SET purged_at=unixepoch()*1000 WHERE space=?1 AND namespace=?2 AND key=?3 AND revision=?4 AND deleted_at IS NOT NULL AND purged_at IS NULL AND EXISTS(SELECT 1 FROM sync_policy p,json_each(p.namespaces) n WHERE p.space=?1 AND n.value=?2)").bind(&args)?,
        db.prepare("DELETE FROM sync_events WHERE space=?1 AND namespace=?2 AND key=?3 AND revision<>?4 AND EXISTS(SELECT 1 FROM sync_heads h WHERE h.space=?1 AND h.namespace=?2 AND h.key=?3 AND h.revision=?4 AND h.purged_at IS NOT NULL)").bind(&args)?,
    ]).await?;
    let purged=db.prepare("SELECT 1 FROM sync_heads WHERE space=?1 AND namespace=?2 AND key=?3 AND revision=?4 AND purged_at IS NOT NULL").bind(&args)?.first::<Value>(None).await?;
    crate::error::require(purged.is_some(), 409, "SYNC_RETENTION_CONFLICT")?;
    cascade_expired_projects(db, Some(space), team).await?;
    Ok(())
}
/// Cascade purged heads of a collection the Host declared with `cascade_children` (the project
/// catalog) to every other collection's head whose composite key begins with that key. The parent
/// comes only from the space's `sync_policy.cascades`; no package or collection name is matched. Purged child heads stay as tombstones to block
/// late offline resurrection while releasing all child event bytes and R2 attachment references.
async fn cascade_expired_projects(
    db: &D1Database,
    scope: Option<&str>,
    team: Option<&super::Team>,
) -> ApiResult<usize> {
    let scope = scope.map_or(JsValue::NULL, JsValue::from_str);
    let args = [scope.clone(), scope];
    let mark_children = format!(
        "UPDATE sync_heads
         SET deleted_at=COALESCE(deleted_at,(
               SELECT p.deleted_at FROM sync_heads p INDEXED BY sync_heads_purged_key
               WHERE p.space=sync_heads.space AND p.purged_at IS NOT NULL
                 AND p.key=json_extract(sync_heads.key,'$[0]') AND {CASCADE_PARENT}
               LIMIT 1
             )),
             purged_at=unixepoch()*1000
         WHERE (space,namespace,key) IN (
           SELECT c.space,c.namespace,c.key FROM sync_heads c INDEXED BY sync_heads_purge
           WHERE c.purged_at IS NULL AND (? IS NULL OR c.space=?)
             AND json_valid(c.key) AND json_type(c.key)='array'
             AND EXISTS(
               SELECT 1 FROM sync_heads p INDEXED BY sync_heads_purged_key
               WHERE p.space=c.space AND p.namespace<>c.namespace AND p.purged_at IS NOT NULL
                 AND p.key=json_extract(c.key,'$[0]') AND {CASCADE_PARENT}
             )
           ORDER BY c.revision LIMIT 50
         )"
    );
    let release_child_events = format!(
        "WITH cascaded AS (
        SELECT c.space,c.namespace,c.key FROM sync_heads c INDEXED BY sync_heads_purge
        WHERE c.purged_at IS NOT NULL AND (? IS NULL OR c.space=?)
          AND json_valid(c.key) AND json_type(c.key)='array'
          AND EXISTS(
            SELECT 1 FROM sync_heads p INDEXED BY sync_heads_purged_key
            WHERE p.space=c.space AND p.namespace<>c.namespace AND p.purged_at IS NOT NULL
              AND p.key=json_extract(c.key,'$[0]') AND {CASCADE_PARENT}
          )
          AND EXISTS(SELECT 1 FROM sync_events e WHERE e.space=c.space AND e.namespace=c.namespace AND e.key=c.key)
        ORDER BY c.revision LIMIT 50
      )
      DELETE FROM sync_events WHERE revision IN (
        SELECT e.revision FROM cascaded JOIN sync_events e
          ON e.space=cascaded.space AND e.namespace=cascaded.namespace AND e.key=cascaded.key
      )"
    );
    let results = crate::team_access::batch(
        db,
        team,
        vec![
            db.prepare(&mark_children).bind(&args)?,
            db.prepare(&release_child_events).bind(&args)?,
        ],
    )
    .await?;
    changes(&results)
}
// Each pass admits a bounded number of keys. Claim and prune in one D1 batch so a racing
// restore either commits first or sees a purged tombstone, never a partially pruned history.
async fn prune(
    db: &D1Database,
    scope: Option<&str>,
    team: Option<&super::Team>,
) -> ApiResult<usize> {
    let scope_val = scope.map_or(JsValue::NULL, JsValue::from_str);
    let args = [scope_val.clone(), scope_val];
    let results = crate::team_access::batch(db,team,vec![
        db.prepare("UPDATE sync_heads SET purged_at=unixepoch()*1000 WHERE (space,namespace,key) IN (
            SELECT space,namespace,key FROM sync_heads INDEXED BY sync_heads_expiry
            WHERE deleted_at<=unixepoch()*1000-2592000000 AND purged_at IS NULL
              AND (? IS NULL OR space=?)
            ORDER BY revision LIMIT 20)").bind(&args)?,
        db.prepare("WITH pending AS (
            SELECT h.space,h.namespace,h.key,h.revision FROM sync_heads h INDEXED BY sync_heads_expiry
            WHERE purged_at IS NOT NULL AND deleted_at IS NOT NULL AND (? IS NULL OR space=?)
              AND EXISTS(SELECT 1 FROM sync_events e WHERE e.space=h.space AND e.namespace=h.namespace AND e.key=h.key AND e.revision<>h.revision)
            ORDER BY h.revision LIMIT 20
        )
        DELETE FROM sync_events WHERE revision IN (
            SELECT e.revision FROM pending JOIN sync_events e
              ON e.space=pending.space AND e.namespace=pending.namespace AND e.key=pending.key AND e.revision<>pending.revision
        )").bind(&args)?,
    ]).await?;
    Ok(changes(&results)? + cascade_expired_projects(db, scope, team).await?)
}
async fn enqueue(
    db: &D1Database,
    scope: Option<&str>,
    team: Option<&super::Team>,
) -> ApiResult<usize> {
    // The publishing transaction has already applied the plan and any edit folding.
    let expired = crate::team_access::batch(db,team,vec![db.prepare("DELETE FROM sync_events WHERE revision IN (
        SELECT r.revision FROM sync_version_retention r INDEXED BY sync_version_retention_deadline
        CROSS JOIN sync_events e ON e.revision=r.revision
        CROSS JOIN sync_heads h ON h.space=r.space AND h.namespace=r.namespace AND h.key=r.key
        WHERE r.retained_until<=unixepoch()*1000 AND (? IS NULL OR r.space=?)
          AND e.revision<>h.revision AND e.revision IS NOT h.trash_revision
          AND NOT EXISTS(SELECT 1 FROM sync_history_pins p WHERE p.space=r.space AND p.namespace=r.namespace AND p.revision=r.revision)
        ORDER BY r.retained_until,r.revision LIMIT 20)")
      .bind(&[scope.map_or(JsValue::NULL,JsValue::from_str),scope.map_or(JsValue::NULL,JsValue::from_str)])?]).await?;
    // Keep live receipts and replay evidence for 30 days after the body is removed.
    // Enqueue new and interrupted claims together without a D1 round-trip per generation.
    let scope = scope.map_or(JsValue::NULL, JsValue::from_str);
    let args = [scope.clone(), scope];
    let queued = crate::team_access::batch(db,team,vec![
        db.prepare("DELETE FROM sync_receipts WHERE rowid IN (
            SELECT rowid FROM sync_receipts WHERE expires_at<=unixepoch()*1000 AND (? IS NULL OR space=?)
            ORDER BY expires_at LIMIT 20)").bind(&args)?,
        db.prepare("DELETE FROM sync_gc_jobs WHERE rowid IN (
            SELECT rowid FROM sync_gc_jobs WHERE state='done' AND (? IS NULL OR space=?)
            ORDER BY attempts,space,digest LIMIT 20)").bind(&args)?,
        db.prepare("UPDATE sync_blobs SET deleting=1 WHERE (space,digest) IN (
            SELECT b.space,b.digest FROM sync_blobs b
            WHERE b.deleting=0 AND b.created_at<unixepoch()*1000-86400000 AND (? IS NULL OR b.space=?)
              AND NOT EXISTS(SELECT 1 FROM sync_event_blobs ref WHERE ref.space=b.space AND ref.digest=b.digest)
            ORDER BY b.created_at LIMIT 20)").bind(&args)?,
        db.prepare("INSERT OR IGNORE INTO sync_gc_jobs(space,digest,generation)
            SELECT b.space,b.digest,b.generation FROM sync_blobs b WHERE b.deleting=1 AND (? IS NULL OR b.space=?)
              AND NOT EXISTS(SELECT 1 FROM sync_gc_jobs j WHERE j.space=b.space AND j.digest=b.digest AND j.generation=b.generation)
            ORDER BY b.created_at LIMIT 20").bind(&args)?,
    ]).await?;
    Ok(changes(&expired)? + changes(&queued)?)
}
/// Deletes one round of queued generations. Answers how many it took on and how many are gone.
async fn collect(
    db: &D1Database,
    bucket: &Bucket,
    scope: Option<&str>,
) -> ApiResult<(usize, usize)> {
    let jobs=db.prepare("SELECT space,digest,generation FROM sync_gc_jobs WHERE state='pending' AND (? IS NULL OR space=?) ORDER BY attempts,space,digest LIMIT ?")
        .bind(&[scope.map_or(JsValue::NULL,JsValue::from_str),scope.map_or(JsValue::NULL,JsValue::from_str),JsValue::from_f64(ROUND as f64)])?.all().await?.results::<Value>()?;
    let taken = jobs.len();
    let mut completed = 0;
    for job in jobs {
        let (space, digest, generation) = (
            string(&job, "space", 250)?,
            string(&job, "digest", 64)?,
            string(&job, "generation", 32)?,
        );
        let args = vec![
            JsValue::from_str(space),
            JsValue::from_str(digest),
            JsValue::from_str(generation),
        ];
        db.prepare("UPDATE sync_gc_jobs SET attempts=attempts+1 WHERE space=? AND digest=? AND generation=?").bind(&args)?.run().await?;
        let result = collect_generation(db, bucket, space, digest, generation).await;
        if result.is_ok() {
            completed += 1;
        } else {
            db.prepare("UPDATE sync_gc_jobs SET last_error='SYNC_GC_FAILED' WHERE space=? AND digest=? AND generation=?").bind(&args)?.run().await?;
        }
    }
    Ok((taken, completed))
}
async fn collect_generation(
    db: &D1Database,
    bucket: &Bucket,
    space: &str,
    digest: &str,
    generation: &str,
) -> ApiResult<()> {
    let prefix = format!("{space}/{digest}/{generation}/");
    let list = bucket.list().prefix(&prefix).limit(100).execute().await?;
    let keys = list
        .objects()
        .into_iter()
        .map(|object| object.key())
        .collect::<Vec<_>>();
    if !keys.is_empty() {
        bucket.delete_multiple(keys).await?;
    }
    if list.truncated() {
        return Err(Failure(503, "SYNC_GC_INCOMPLETE"));
    }
    let args = vec![
        JsValue::from_str(space),
        JsValue::from_str(digest),
        JsValue::from_str(generation),
    ];
    // Byte accounting is released only after R2 deletion succeeds. A newer generation is never touched.
    db.batch(vec![
        db.prepare("DELETE FROM sync_blob_parts WHERE space=? AND digest=? AND generation=? AND EXISTS(SELECT 1 FROM sync_blobs b WHERE b.space=sync_blob_parts.space AND b.digest=sync_blob_parts.digest AND b.generation=sync_blob_parts.generation AND b.deleting=1)").bind(&args)?,
        db.prepare("DELETE FROM sync_blobs WHERE space=? AND digest=? AND generation=? AND deleting=1").bind(&args)?,
        db.prepare("UPDATE sync_gc_jobs SET state='done',last_error=NULL WHERE space=? AND digest=? AND generation=?").bind(&args)?,
    ]).await?;
    Ok(())
}
pub(crate) async fn sweep(
    env: &Env,
    scope: Option<&str>,
    team: Option<&super::Team>,
) -> ApiResult<Value> {
    crate::write_mode::require_write(env)?;
    let db = env.d1("DB")?;
    super::schema::check(&db).await?;
    db.prepare("DELETE FROM sync_rate_windows WHERE window<unixepoch()/60-1440")
        .run()
        .await?;
    let bucket = env.bucket("FILES")?;
    if env
        .var("SYNC_PERMANENT_CLEANUP")
        .is_ok_and(|v| v.to_string() == "enabled")
        && super::lifecycle::sweep(env, &db, scope).await.is_err()
    {
        // One unavailable subject must not starve unrelated history and R2 maintenance.
        worker::console_error!("sync.lifecycle_retry");
    }
    // A space's own request makes one pass. The hourly run serves every space at once, so it goes on until nothing is due.
    let (passes, rounds) = if scope.is_none() {
        (SCHEDULED_PASSES, SCHEDULED_ROUNDS)
    } else {
        (1, 1)
    };
    repeat(passes, async || {
        Ok(prune(&db, scope, team).await? + enqueue(&db, scope, team).await? > 0)
    })
    .await?;
    if scope.is_none() {
        scan_orphans(&db, &bucket).await?;
    }
    let mut collected = 0;
    repeat(rounds, async || {
        let (taken, completed) = collect(&db, &bucket, scope).await?;
        collected += completed;
        Ok(taken == ROUND)
    })
    .await?;
    Ok(json!({"collected":collected}))
}
async fn scan_orphans(db: &D1Database, bucket: &Bucket) -> ApiResult<()> {
    let previous = db
        .prepare("SELECT cursor FROM sync_maintenance_state WHERE id=1")
        .first::<Value>(None)
        .await?;
    let mut builder = bucket.list().limit(20);
    if let Some(cursor) = previous.as_ref().and_then(|row| row["cursor"].as_str()) {
        builder = builder.cursor(cursor);
    }
    let list = builder.execute().await?;
    for object in list.objects() {
        let key = object.key();
        let parts = key.split('/').collect::<Vec<_>>();
        if parts.len() != 5
            || parts[0].len() > 250
            || parts[1].len() != 64
            || parts[2].len() != 32
            || !parts[1..=2].iter().all(|text| {
                text.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
        {
            continue;
        }
        let current = db
            .prepare(
                "SELECT 1 AS present FROM sync_blobs WHERE space=? AND digest=? AND generation=?",
            )
            .bind(&[parts[0].into(), parts[1].into(), parts[2].into()])?
            .first::<Value>(None)
            .await?;
        if current.is_none() {
            db.prepare("INSERT INTO sync_gc_jobs(space,digest,generation) VALUES (?,?,?) ON CONFLICT(space,digest,generation) DO UPDATE SET state='pending'").bind(&[parts[0].into(),parts[1].into(),parts[2].into()])?.run().await?;
        }
    }
    let cursor = if list.truncated() {
        list.cursor()
            .map_or(JsValue::NULL, |value| JsValue::from_str(&value))
    } else {
        JsValue::NULL
    };
    db.prepare("INSERT INTO sync_maintenance_state VALUES(1,?) ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor").bind(&[cursor])?.run().await?;
    Ok(())
}

/// Maintenance keeps a strict shared limit across Cloudflare locations.
pub(crate) async fn admit_maintenance(db: &D1Database, bucket: &str) -> ApiResult<()> {
    let row=db.prepare("INSERT INTO sync_rate_windows VALUES (?,unixepoch()/60,1) ON CONFLICT(bucket) DO UPDATE SET hits=CASE WHEN sync_rate_windows.window=unixepoch()/60 THEN sync_rate_windows.hits+1 ELSE 1 END,window=unixepoch()/60 RETURNING hits")
        .bind(&[bucket.into()])?.first::<Value>(None).await?.ok_or(Failure(503,"SYNC_UNAVAILABLE"))?;
    if row["hits"].as_i64().is_none_or(|hits| hits > 20) {
        return Err(Failure(429, "SYNC_RATE_LIMITED"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::FutureExt;

    #[test]
    fn a_scheduled_run_goes_on_until_nothing_is_due_or_its_budget_ends() {
        let run = |limit, due: usize| {
            let mut left = due;
            let mut passes = 0;
            repeat(limit, async || {
                let changed = left > 0;
                left = left.saturating_sub(ROUND);
                passes += 1;
                Ok(changed)
            })
            .now_or_never()
            .unwrap()
            .unwrap();
            (left, passes)
        };
        assert_eq!(run(SCHEDULED_PASSES, 0), (0, 1));
        assert_eq!(run(SCHEDULED_PASSES, 410), (0, 22));
        assert_eq!(run(1, 410), (390, 1));
        assert_eq!(run(SCHEDULED_PASSES, usize::MAX).1, SCHEDULED_PASSES);
        const { assert!(SCHEDULED_PASSES >= 40) };
    }
}
