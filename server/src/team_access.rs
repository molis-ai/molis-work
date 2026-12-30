//! A permit only witnesses which revocations preceded the live Auth and Billing
//! checks. It cannot grant access. Never reset a counter on re-admission.
use crate::error::{ApiResult, Failure, require};
use serde_json::{Value, json};
use std::cell::RefCell;
use std::collections::BTreeMap;
use worker::{D1Database, D1PreparedStatement, D1Result};

pub(crate) const CHANGED: Failure = Failure(403, "TEAM_ACCESS_CHANGED");
pub(crate) const MEMBER: &str = "membership";
pub(crate) const WRITE: &str = "write";

pub(crate) struct TeamAccess {
    pub space: String,
    pub(crate) user: String,
    seat: Option<String>,
    observed: BTreeMap<String, i64>,
    /// Scopes on record as refused when this check began.
    denied: Vec<String>,
    required: RefCell<BTreeMap<String, i64>>,
}

impl TeamAccess {
    pub async fn begin(db: &D1Database, space: String, user: &str) -> ApiResult<Self> {
        let row = db.prepare("SELECT (SELECT seat FROM team_project_seats WHERE space=?1 AND user_id=?2) AS seat, json_group_object(scope,version) AS versions,json_group_array(scope) FILTER(WHERE denied=1) AS denied FROM team_revocations WHERE space=?1 AND user_id=?2")
            .bind(&[space.as_str().into(),user.into()])?.first::<Value>(None).await?
            .ok_or(Failure(503,"INVALID_STORAGE"))?;
        let text = |name: &str| row[name].as_str().ok_or(Failure(503, "INVALID_STORAGE"));
        let access = Self {
            space,
            user: user.to_owned(),
            seat: row["seat"].as_str().map(str::to_owned),
            observed: serde_json::from_str(text("versions")?)
                .map_err(|_| Failure(503, "INVALID_STORAGE"))?,
            denied: serde_json::from_str(text("denied")?)
                .map_err(|_| Failure(503, "INVALID_STORAGE"))?,
            required: RefCell::new(BTreeMap::new()),
        };
        access.observe(MEMBER);
        Ok(access)
    }

    /// A changed Billing assignment invalidates the old project grants even if the
    /// client was offline throughout the loss of the seat. An unknown answer never does.
    pub async fn bind_seat(&self, db: &D1Database, seat: &str) -> ApiResult<bool> {
        if self.seat.as_deref() == Some(seat) {
            return Ok(true);
        }
        let write = db
            .prepare(
                "INSERT INTO team_project_seats(space,user_id,seat) VALUES(?,?,?)
            ON CONFLICT(space,user_id) DO UPDATE SET seat=excluded.seat WHERE seat<>excluded.seat",
            )
            .bind(&[
                self.space.as_str().into(),
                self.user.as_str().into(),
                seat.into(),
            ])?;
        batch(db, None, vec![self.guard(db)?, write]).await?;
        Ok(self.seat.is_none())
    }

    pub fn observe(&self, scope: &str) {
        self.required.borrow_mut().insert(
            scope.to_owned(),
            self.observed.get(scope).copied().unwrap_or(0),
        );
    }

    pub async fn revoke(&self, db: &D1Database, scopes: &[&str]) -> ApiResult<()> {
        if !scopes.is_empty() {
            db.prepare(
                "INSERT INTO team_revocations(space,user_id,scope,version)
                SELECT ?1,?2,value,1 FROM json_each(?3) WHERE true
                ON CONFLICT(space,user_id,scope) DO UPDATE SET version=version+1",
            )
            .bind(&[
                self.space.as_str().into(),
                self.user.as_str().into(),
                serde_json::to_string(scopes)?.into(),
            ])?
            .run()
            .await?;
        }
        Ok(())
    }

    /// Record what a role or plan does not allow. Such a refusal stands for every request of an ordinary
    /// member, so only the first one counts up; the database decides that, not the copy read at the start.
    ///
    /// Answers whether this check may go on. It may not when it was admitted to a scope still on record as
    /// refused: the record is cleared, and the whole check starts over. Authority is then asked after the
    /// clearing, so a refusal that follows is a new one, counts up, and stops the writes admitted before it.
    pub async fn settle(&self, db: &D1Database, denied: &[&str]) -> ApiResult<bool> {
        let lifted: Vec<_> = lifted(&self.denied, denied);
        for (sql, scopes) in [
            (include_str!("record_denials.sql"), denied),
            (include_str!("clear_denials.sql"), lifted.as_slice()),
        ] {
            if !scopes.is_empty() {
                db.prepare(sql)
                    .bind(&[
                        self.space.as_str().into(),
                        self.user.as_str().into(),
                        serde_json::to_string(scopes)?.into(),
                    ])?
                    .run()
                    .await?;
            }
        }
        Ok(lifted.is_empty())
    }

    // Only passed to other service-side committers. Clients never supply this value.
    pub fn proof(&self) -> Value {
        json!({"space":self.space,"userId":self.user,"versions":*self.required.borrow()})
    }

    pub fn guard(&self, db: &D1Database) -> ApiResult<D1PreparedStatement> {
        Ok(db
            .prepare("INSERT INTO team_access_guard(proof) VALUES(?)")
            .bind(&[self.proof().to_string().into()])?)
    }

    pub async fn verify(&self, db: &D1Database) -> ApiResult<()> {
        let expected = serde_json::to_string(&*self.required.borrow())?;
        let changed = db
            .prepare(
                "SELECT 1 AS changed FROM team_revocations r JOIN json_each(?3) e
            ON r.scope=e.key WHERE r.space=?1 AND r.user_id=?2 AND r.version<>e.value LIMIT 1",
            )
            .bind(&[
                self.space.as_str().into(),
                self.user.as_str().into(),
                expected.into(),
            ])?
            .first::<Value>(None)
            .await?;
        require(changed.is_none(), CHANGED.0, CHANGED.1)
    }
}

fn lifted<'a>(recorded: &'a [String], denied: &[&str]) -> Vec<&'a str> {
    recorded
        .iter()
        .map(String::as_str)
        .filter(|scope| !denied.contains(scope))
        .collect()
}

/// Keep the original result indexes and error classification for personal writes.
pub(crate) async fn batch(
    db: &D1Database,
    team: Option<&crate::sync::Team>,
    mut statements: Vec<D1PreparedStatement>,
) -> ApiResult<Vec<D1Result>> {
    if let Some(team) = team {
        statements.insert(0, team.access.guard(db)?);
    }
    let mut rows = db.batch(statements).await.map_err(|error| {
        if crate::sync::d1_message(&error).contains(CHANGED.1) {
            CHANGED
        } else {
            Failure::from(error)
        }
    })?;
    if team.is_some() {
        rows.remove(0);
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::lifted;

    #[test]
    fn only_a_recorded_refusal_that_no_longer_holds_starts_the_check_over() {
        let recorded = ["write".to_owned(), "policy.manage".to_owned()];
        assert!(lifted(&recorded, &["policy.manage", "write", "work.sync.purge"]).is_empty());
        assert_eq!(lifted(&recorded, &["policy.manage"]), ["write"]);
        assert!(lifted(&[], &["write"]).is_empty());
    }
}
