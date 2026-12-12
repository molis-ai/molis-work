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
    user: String,
    observed: BTreeMap<String, i64>,
    required: RefCell<BTreeMap<String, i64>>,
}

impl TeamAccess {
    pub async fn begin(db: &D1Database, space: String, user: &str) -> ApiResult<Self> {
        let counts = db.prepare("SELECT json_group_object(scope,version) AS versions FROM team_revocations WHERE space=? AND user_id=?")
            .bind(&[space.as_str().into(),user.into()])?.first::<String>(Some("versions")).await?
            .ok_or(Failure(503,"INVALID_STORAGE"))?;
        let access = Self {
            space,
            user: user.to_owned(),
            observed: serde_json::from_str(&counts).map_err(|_| Failure(503, "INVALID_STORAGE"))?,
            required: RefCell::new(BTreeMap::new()),
        };
        access.observe(MEMBER);
        Ok(access)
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
