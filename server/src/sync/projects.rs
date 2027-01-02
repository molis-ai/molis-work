//! Project grants are scoped to the authenticated membership. Team ownership only adds read.
use super::{
    Team,
    team_assets::{self, CATALOG},
};
use crate::error::{ApiResult, Failure, require};
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::{D1Database, D1PreparedStatement};

pub const DENIED: Failure = Failure(403, "TEAM_PROJECT_DENIED");
pub const VIEW: i64 = 1;
pub const EDIT: i64 = 2;
pub const MANAGE: i64 = 3;

pub fn project_id(namespace: &str, key: &str) -> ApiResult<String> {
    team_assets::collection(namespace)?;
    if namespace == CATALOG {
        team_assets::catalog_key(namespace, key)?;
        return Ok(key.to_owned());
    }
    let [id, journal, owner]: [String; 3] = serde_json::from_str(key).map_err(|_| DENIED)?;
    require(
        team_assets::project(&id) && journal == "project_guidance" && id == owner,
        403,
        DENIED.1,
    )?;
    Ok(id)
}

impl Team {
    pub fn project_epoch(&self) -> String {
        use sha2::{Digest, Sha256};
        self.project_scope();
        let proof = self.access.proof();
        hex::encode(Sha256::digest(
            json!([
                self.access.space,
                self.access.user,
                self.membership,
                self.role,
                self.member_version,
                proof["versions"]["projects"],
                proof["versions"]["membership"]
            ])
            .to_string()
            .as_bytes(),
        ))
    }

    pub fn principal(&self) -> Value {
        json!({"userId":self.access.user,"membershipId":self.membership})
    }
    pub fn project_scope(&self) -> Value {
        self.access.observe("projects");
        if self.role == "OWNER" {
            self.access.observe("project.owner");
        }
        json!({"owner": self.role=="OWNER", "user":self.access.user, "membership":self.membership})
    }
    pub async fn projects(&self, db: &D1Database, id: Option<&str>) -> ApiResult<Vec<Value>> {
        let scope = self.project_scope();
        Ok(db.prepare("SELECT a.project AS projectId,coalesce(g.role,'viewer') AS role,
            coalesce(g.responsible,0) AS responsible, g.role AS explicitRole,
            h.deleted_at IS NOT NULL AS deleted, a.revision,
            coalesce((SELECT epoch FROM team_project_epochs WHERE space=a.space AND project=a.project AND user_id=json_extract(?3,'$.user')),0) AS epoch
            FROM team_project_access a JOIN sync_heads h ON h.space=a.space AND h.key=a.project AND h.namespace=?2
            LEFT JOIN team_project_grants g ON g.space=a.space AND g.project=a.project
              AND g.user_id=json_extract(?3,'$.user') AND g.membership=json_extract(?3,'$.membership')
            WHERE a.space=?1 AND (?4 IS NULL OR a.project=?4)
            AND (json_extract(?3,'$.owner') OR g.role IS NOT NULL) ORDER BY a.project")
            .bind(&[self.access.space.as_str().into(),CATALOG.into(),scope.to_string().into(),id.map_or(JsValue::NULL,JsValue::from_str)])?
            .all().await?.results()?)
    }

    pub async fn level(&self, db: &D1Database, id: &str, include_trash: bool) -> ApiResult<i64> {
        let row = self.projects(db, Some(id)).await?.pop().ok_or(DENIED)?;
        require(include_trash || row["deleted"] == 0, 403, DENIED.1)?;
        match row["role"].as_str() {
            Some("manager") => Ok(MANAGE),
            Some("editor") => Ok(EDIT),
            Some("viewer") => Ok(VIEW),
            _ => Err(DENIED),
        }
    }

    pub async fn check_key(
        &self,
        db: &D1Database,
        namespace: &str,
        key: &str,
        minimum: i64,
        trash: bool,
    ) -> ApiResult<()> {
        let id = project_id(namespace, key)?;
        require(self.level(db, &id, trash).await? >= minimum, 403, DENIED.1)
    }

    pub async fn template(&self, db: &D1Database) -> ApiResult<Value> {
        let row = db
            .prepare("SELECT revision,plugins FROM team_project_template WHERE space=?")
            .bind(&[self.access.space.as_str().into()])?
            .first::<Value>(None)
            .await?;
        if let Some(mut row) = row {
            row["plugins"] = serde_json::from_str(
                row["plugins"]
                    .as_str()
                    .ok_or(Failure(503, "INVALID_STORAGE"))?,
            )?;
            return Ok(row);
        }
        Ok(json!({"revision":0,"plugins":[]}))
    }
    pub fn init_project(&self, db: &D1Database, key: &str) -> ApiResult<D1PreparedStatement> {
        let mut creator = self.principal();
        creator["role"] = json!("manager");
        let state = json!({"lead":self.principal(),"members":[creator],"pending":[]});
        Ok(db.prepare("INSERT INTO team_project_access(space,project,state) VALUES(?,?,?) ON CONFLICT DO NOTHING")
            .bind(&[self.access.space.as_str().into(),key.into(),state.to_string().into()])?)
    }
}

// NULL selects an unrestricted personal stream. An empty project list selects no team rows.
pub async fn visible(team: Option<&Team>, db: &D1Database) -> ApiResult<JsValue> {
    let Some(team) = team else {
        return Ok(JsValue::NULL);
    };
    let rows = team.projects(db, None).await?;
    let mut live = json!({});
    let mut all = json!({});
    let mut managers = json!({});
    for row in &rows {
        let key = row["projectId"].as_str().ok_or(DENIED)?;
        all[key] = json!(1);
        if row["deleted"] == 0 {
            live[key] = json!(1);
        }
        if row["role"] == "manager" {
            managers[key] = json!(1);
        }
    }
    Ok(json!({"live":live,"all":all,"managers":managers})
        .to_string()
        .into())
}

#[wasm_bindgen::prelude::wasm_bindgen(module = "/src/sync/project-sharing.js")]
extern "C" {
    #[wasm_bindgen(js_name=projectSharing)]
    fn share(
        env: &worker::Env,
        origin: &str,
        bearer: &str,
        identity: &str,
        payload: &str,
    ) -> worker::js_sys::Promise;
}
pub async fn sharing(
    req: &mut worker::Request,
    env: &worker::Env,
    team: &Team,
) -> ApiResult<Value> {
    let auth = crate::auth::Credentials::from_request(req, env)?;
    let payload = if req.method() == worker::Method::Get {
        let id = crate::http::query(&req.url()?, "projectId");
        if id.is_empty() {
            json!({"action":"inbox"})
        } else {
            json!({"action":"show","projectId":id})
        }
    } else {
        let v = super::protocol::body(req).await?;
        let action = crate::validation::string(&v, "action", 20)?;
        // The existing transaction still checks manager, target, membership,
        // current grant and project revision before removing anyone.
        require(
            !team.read_only() || action == "remove",
            409,
            "TEAM_SYNC_READ_ONLY",
        )?;
        require(
            matches!(
                action,
                "invite"
                    | "transfer"
                    | "designate"
                    | "accept"
                    | "decline"
                    | "withdraw"
                    | "takeover"
                    | "reinstate"
                    | "change"
                    | "remove"
                    | "assistant"
                    | "template"
            ),
            400,
            "INVALID_ACTION",
        )?;
        v
    };
    if payload["action"] != "inbox" {
        require(
            payload["projectId"]
                .as_str()
                .is_some_and(team_assets::project),
            400,
            "INVALID_PROJECT",
        )?;
    }
    team.project_scope();
    project_response(env, team, &auth, payload).await
}

pub(super) async fn project_response(
    env: &worker::Env,
    team: &Team,
    auth: &crate::auth::Credentials,
    payload: Value,
) -> ApiResult<Value> {
    let can_template =
        matches!(team.role.as_str(), "OWNER" | "ADMIN") && team.allows("work.plugin.manage");
    if payload["action"] == "template" {
        team.grant("work.plugin.manage")?;
    }
    let action = payload["action"].as_str().unwrap_or_default();
    let id = payload["projectId"].as_str().unwrap_or_default();
    let db = env.d1("DB")?;
    let dependency=match action {
        "accept" => db.prepare("SELECT i.value->>'$.from.userId' AS subject FROM team_project_access a,json_each(a.state,'$.pending') i
            WHERE a.space=? AND a.project=? AND i.value->>'id'=? AND i.value->>'$.to.userId'=? AND i.value->>'$.to.membershipId'=?")
            .bind(&[team.access.space.as_str().into(),id.into(),payload["invitationId"].as_str().unwrap_or_default().into(),
                team.access.user.as_str().into(),team.membership.as_str().into()])?.first::<String>(Some("subject")).await?,
        "material" if payload["source"]=="discussion" => db.prepare("SELECT state->>'$.lead.userId' AS subject FROM team_project_access WHERE space=? AND project=?")
            .bind(&[team.access.space.as_str().into(),id.into()])?.first::<String>(Some("subject")).await?,
        "invite"|"transfer"|"designate"|"change" if team.level(&db,id,false).await? >= MANAGE || team.role=="OWNER" =>
            Some(crate::validation::string(&payload,"userId",200)?.to_owned()),
        "reinstate" if team.role=="OWNER" => db.prepare("SELECT a.state->>'$.lead.userId' AS subject FROM team_project_access a JOIN team_live_projects p ON p.space=a.space AND p.project=a.project WHERE a.space=? AND a.project=?")
            .bind(&[team.access.space.as_str().into(),id.into()])?.first::<String>(Some("subject")).await?,
        _=>None,
    };
    if let Some(target) = dependency.filter(|p| p != &team.access.user) {
        let observed =
            crate::team_access::TeamAccess::begin(&db, team.access.space.clone(), &target).await?;
        let seat =
            super::billing::assignment(env, auth.bearer(), &team.id, &team.access.user, &target)
                .await?;
        observed
            .bind_seat(&db, seat.as_deref().unwrap_or(""))
            .await?;
        // If the issuer's assignment changed, bind_seat has cancelled the offer
        // and its grants in the same transaction. Never reuse their prior consent.
        if !matches!(action, "accept" | "material") {
            require(seat.is_some(), 403, DENIED.1)?;
        }
    }
    let identity = json!({"canTemplate":can_template,"userId":team.access.user,"membershipId":team.membership,"role":team.role,
        "version":team.member_version,"space":team.access.space,"tenant":team.id,"proof":team.access.proof()});
    let raw = worker::wasm_bindgen_futures::JsFuture::from(share(
        env,
        &auth.origin,
        auth.bearer(),
        &identity.to_string(),
        &payload.to_string(),
    ))
    .await
    .map_err(|_| Failure(503, "TEAM_SHARING_UNAVAILABLE"))?
    .as_string()
    .ok_or(Failure(503, "TEAM_SHARING_UNAVAILABLE"))?;
    let result: Value = serde_json::from_str(&raw)?;
    match result["error"].as_str() {
        None => Ok(result),
        Some("conflict") => Err(Failure(409, "TEAM_PROJECT_CONFLICT")),
        _ => Err(DENIED),
    }
}
