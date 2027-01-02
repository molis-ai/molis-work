use crate::error::{ApiResult, Failure, require};
use std::cell::Cell;
use worker::{D1Database, Date};

const SCHEMA_TTL_MS: u64 = 30_000;

thread_local! {
    // An isolate belongs to one deployment with a fixed DB binding.
    static VALID_UNTIL: Cell<u64> = const { Cell::new(0) };
}

/// Reads and writes share one cached baseline check per isolate. A storage or schema
/// failure on any route invalidates it, so the next request checks again before Auth.
pub(super) async fn check(db: &D1Database) -> ApiResult<()> {
    let now = Date::now().as_millis();
    if now >= VALID_UNTIL.get() {
        validate(db).await?;
        VALID_UNTIL.set(now + SCHEMA_TTL_MS);
    }
    Ok(())
}

pub(super) fn invalidate() {
    VALID_UNTIL.set(0);
}

async fn validate(db: &D1Database) -> ApiResult<()> {
    let valid = db
        .prepare("SELECT EXISTS(SELECT 1 FROM sync_schema WHERE version=1)
                  AND NOT EXISTS(SELECT trash_revision FROM sync_heads LIMIT 0)
                  AND NOT EXISTS(SELECT cleanup_at,cleared_at FROM sync_lifecycle_notices LIMIT 0)
                  AND NOT EXISTS(SELECT replacement_days,deadline FROM sync_visible_versions LIMIT 0) AS valid")
        .first::<i64>(Some("valid"))
        .await
        .map_err(|_| Failure(503, "SYNC_SCHEMA_MISMATCH"))?;
    require(valid == Some(1), 503, "SYNC_SCHEMA_MISMATCH")
}
