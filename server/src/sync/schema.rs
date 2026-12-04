use crate::error::{ApiResult, Failure, require};
use std::cell::Cell;
use std::collections::BTreeMap;
use std::sync::OnceLock;
use worker::{D1Database, Date};

const SCHEMA_TTL_MS: u64 = 30_000;
const SCHEMA: &str = include_str!("../../migrations/0001_sync.sql");

fn schema_guards() -> &'static str {
    static GUARDS: OnceLock<String> = OnceLock::new();
    GUARDS.get_or_init(|| {
        let normalized = SCHEMA.replace("\r\n", "\n");
        let guards: BTreeMap<_, _> = normalized
            .split("\nCREATE TRIGGER ")
            .skip(1)
            .map(|trigger| {
                let (body, _) = trigger
                    .split_once("\nEND;")
                    .expect("sync trigger must end with END;");
                let name = body
                    .split_whitespace()
                    .next()
                    .expect("sync trigger needs a name")
                    .to_owned();
                (name, format!("CREATE TRIGGER {body}\nEND"))
            })
            .collect();
        serde_json::to_string(&guards).expect("string-to-string trigger map")
    })
}
thread_local! {
    // An isolate belongs to one deployment with a fixed DB binding.
    static VALID_UNTIL: Cell<u64> = const { Cell::new(0) };
}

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

pub(super) async fn validate(db: &D1Database) -> ApiResult<()> {
    // Check both the schema version and every canonical trigger body in the same
    // snapshot on every write. Only the boolean result crosses back from D1.
    let valid = db
        .prepare(include_str!("validate_schema.sql"))
        .bind(&[schema_guards().into()])
        .map_err(|_| Failure(503, "SYNC_SCHEMA_MISMATCH"))?
        .first::<i64>(Some("valid"))
        .await
        .map_err(|_| Failure(503, "SYNC_SCHEMA_MISMATCH"))?;
    require(valid == Some(1), 503, "SYNC_SCHEMA_MISMATCH")
}
