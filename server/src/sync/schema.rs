use crate::error::{ApiResult, Failure, require};
use serde_json::{Value, json};
use std::cell::Cell;
use std::sync::OnceLock;
use worker::{D1Database, Date};

const SCHEMA_TTL_MS: u64 = 30_000;
const SCHEMA: &str = include_str!("../../migrations/0001_sync.sql");

fn schema_guards() -> &'static (Vec<(String, String)>, String) {
    static GUARDS: OnceLock<(Vec<(String, String)>, String)> = OnceLock::new();
    GUARDS.get_or_init(|| {
        let normalized = SCHEMA.replace("\r\n", "\n");
        let guards: Vec<_> = normalized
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
        let names = json!(
            guards
                .iter()
                .map(|(name, _)| name.as_str())
                .collect::<Vec<_>>()
        )
        .to_string();
        (guards, names)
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
    let version = db
        .prepare("SELECT version FROM sync_schema")
        .first::<Value>(None)
        .await
        .map_err(|_| Failure(503, "SYNC_SCHEMA_MISMATCH"))?;
    require(
        version.as_ref().is_some_and(|row| row["version"] == 1),
        503,
        "SYNC_SCHEMA_MISMATCH",
    )?;
    // Validate the current quota and event guards before modifying data.
    let (guards, names) = schema_guards();
    let rows = db
        .prepare("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name IN (SELECT value FROM json_each(?))")
        .bind(&[names.as_str().into()])
        .map_err(|_| Failure(503, "SYNC_SCHEMA_MISMATCH"))?
        .all()
        .await
        .map_err(|_| Failure(503, "SYNC_SCHEMA_MISMATCH"))?
        .results::<Value>()
        .map_err(|_| Failure(503, "SYNC_SCHEMA_MISMATCH"))?;
    require(
        rows.len() == guards.len()
            && guards.iter().all(|(name, sql)| {
                rows.iter().any(|row| {
                    row["name"] == name.as_str()
                        && row["sql"]
                            .as_str()
                            .map(|value| value.replace("\r\n", "\n"))
                            .as_deref()
                            == Some(sql.as_str())
                })
            }),
        503,
        "SYNC_SCHEMA_MISMATCH",
    )
}
