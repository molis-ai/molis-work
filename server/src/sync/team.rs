use super::billing::{self, TenantEntitlement};
use crate::auth::Credentials;
use crate::error::{ApiResult, Failure, require};
use crate::team_access::{MEMBER, TeamAccess, WRITE};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::*;
use worker::{Env, Method, js_sys::Promise, wasm_bindgen_futures::JsFuture};

const AUTH_ERROR: Failure = Failure(503, "TEAM_AUTH_UNAVAILABLE");

pub(crate) fn team_space_id(auth: &Credentials, tenant: &str) -> ApiResult<String> {
    tenant_space(&auth.origin, &auth.application, tenant)
}

pub(super) fn tenant_space(origin: &str, application: &str, tenant: &str) -> ApiResult<String> {
    let tuple = serde_json::to_string(&[origin, application, "TENANT", tenant])?;
    Ok(format!(
        "space_{}",
        hex::encode(Sha256::digest(tuple.as_bytes()))
    ))
}

#[wasm_bindgen(module = "/src/sync/team-auth.js")]
extern "C" {
    #[wasm_bindgen(js_name = confirmedAbsence)]
    fn absence(origin: &str, bearer: &str, tenant: &str) -> Promise;

    #[wasm_bindgen(js_name = teamAuthDocument)]
    fn document(
        env: &Env,
        origin: &str,
        application: &str,
        tenant: &str,
        bearer: &str,
        token_hash: &str,
    ) -> Promise;
}

/// A rejected discussion request cannot establish a team-wide loss of access
/// when the authoritative membership list is incomplete or unavailable.
pub(crate) async fn confirmed_absence(auth: &Credentials, tenant: &str) -> bool {
    JsFuture::from(absence(&auth.origin, auth.bearer(), tenant))
        .await
        .is_ok_and(|result| result.as_bool() == Some(true))
}

async fn auth_data(env: &Env, auth: &Credentials, tenant: &str) -> ApiResult<Value> {
    let token_hash = hex::encode(Sha256::digest(auth.bearer().as_bytes()));
    let value = JsFuture::from(document(
        env,
        &auth.origin,
        &auth.application,
        tenant,
        auth.bearer(),
        &token_hash,
    ))
    .await
    .map_err(|_| AUTH_ERROR)?
    .as_string()
    .ok_or(AUTH_ERROR)?;
    let mut result: Value = serde_json::from_str(&value).map_err(|_| AUTH_ERROR)?;
    match result["status"].as_u64() {
        Some(200) => Ok(result["data"].take()),
        Some(401) if !tenant.is_empty() => Err(Failure(401, "UNAUTHORIZED")),
        Some(403) if !tenant.is_empty() && result["code"] == "TENANT_DISABLED" => {
            Err(Failure(403, "TENANT_DISABLED"))
        }
        Some(403) if !tenant.is_empty() && result["code"] == "TEAM_MEMBERSHIP_REVOKED" => {
            Err(Failure(403, "TEAM_MEMBERSHIP_REVOKED"))
        }
        Some(403 | 404) if !tenant.is_empty() => Err(Failure(403, "TEAM_ACCESS_DENIED")),
        Some(429) => Err(Failure(429, "TEAM_AUTH_UNAVAILABLE")),
        _ => Err(AUTH_ERROR),
    }
}

pub(super) fn validate_id(id: &str) -> ApiResult<()> {
    require(
        id.len() <= 160
            && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c)),
        400,
        "INVALID_TENANT",
    )
}

// Administrators may manage a lapsed subscription without a paid seat.
// This grants no access to projects, files, or a member's private desk.
pub(super) async fn require_administrator(
    env: &Env,
    auth: &Credentials,
    tenant: &str,
) -> ApiResult<()> {
    validate_id(tenant)?;
    let member = auth_data(env, auth, tenant).await?;
    require(
        member["status"] == "ACTIVE"
            && matches!(member["myRole"].as_str(), Some("OWNER" | "ADMIN")),
        403,
        "TEAM_ACCESS_DENIED",
    )
}

pub(crate) struct Team {
    pub id: String,
    pub access: TeamAccess,
    pub(super) entitlement: TenantEntitlement,
    pub(crate) role: String,
    pub(crate) membership: String,
    pub(crate) member_version: i64,
    grants: Value,
}

fn cleanup(method: &Method, path: &str) -> bool {
    *method == Method::Post
        && matches!(
            path,
            "/v1/history/purge" | "/v1/trash/purge" | "/v1/maintenance"
        )
}

impl Team {
    pub async fn load(
        env: &Env,
        auth: &Credentials,
        user: &str,
        id: String,
        method: Method,
        path: &str,
    ) -> ApiResult<Self> {
        // The second check starts from a cleared record; needing a third means access is changing right now.
        for _ in 0..2 {
            if let Some(team) = Self::check(env, auth, user, id.clone(), &method, path).await? {
                if let Some(expected) = auth.project_epoch.as_ref() {
                    require(
                        team.project_epoch() == *expected,
                        409,
                        "TEAM_PROJECT_CHANGED",
                    )?;
                }
                return Ok(team);
            }
        }
        Err(crate::team_access::CHANGED)
    }

    /// One live check. `None` when it lifted a recorded refusal and has to be made again.
    async fn check(
        env: &Env,
        auth: &Credentials,
        user: &str,
        id: String,
        method: &Method,
        path: &str,
    ) -> ApiResult<Option<Self>> {
        validate_id(&id)?;
        let db = env.d1("DB")?;
        let access = TeamAccess::begin(&db, team_space_id(auth, &id)?, user).await?;
        let member = match auth_data(env, auth, &id).await {
            Ok(member) if member["status"] == "ACTIVE" => member,
            Ok(_) | Err(Failure(403, "TENANT_DISABLED")) => {
                access.revoke(&db, &[MEMBER]).await?;
                return Err(Failure(403, "TENANT_DISABLED"));
            }
            Err(error) => {
                if error == Failure(403, "TEAM_MEMBERSHIP_REVOKED") {
                    access.revoke(&db, &[MEMBER]).await?;
                }
                return Err(error);
            }
        };
        let role = member["myRole"].as_str().ok_or(AUTH_ERROR)?.to_owned();
        let (entitlement, seat, policy) = futures_util::join!(
            billing::tenant(env, auth.bearer(), &id),
            billing::assignment(env, auth.bearer(), &id, user, user),
            auth_data(env, auth, "")
        );
        if matches!(entitlement, Err(Failure(403, "TEAM_SEAT_REVOKED"))) {
            access.bind_seat(&db, "").await?;
        }
        let entitlement = entitlement.map_err(|error| {
            if error == billing::SEAT_UNCONFIRMED
                && *method != Method::Get
                && !cleanup(method, path)
            {
                Failure(409, "TEAM_SYNC_READ_ONLY")
            } else {
                error
            }
        })?;
        if !access
            .bind_seat(&db, &seat?.ok_or(billing::SEAT_UNCONFIRMED)?)
            .await?
        {
            return Ok(None);
        }
        let mut policy = policy?;
        let grants = policy["grants"].take();
        let mut denied: Vec<_> = grants
            .as_object()
            .ok_or(AUTH_ERROR)?
            .iter()
            .filter_map(|(name, roles)| (roles[&role] != "ALL").then_some(name.as_str()))
            .collect();
        if !matches!(role.as_str(), "OWNER" | "ADMIN") {
            denied.push("policy.manage");
        }
        if role != "OWNER" {
            denied.push("project.owner");
        }
        if entitlement.read_only() {
            denied.push(WRITE);
        }
        if !access.settle(&db, &denied).await? {
            return Ok(None);
        }
        // Project sharing checks its action after decoding. Expired seats may
        // revoke a grant, never extend it. Active mutations still observe WRITE.
        let revoke_only =
            entitlement.read_only() && *method == Method::Post && path == "/v1/team/projects";
        if *method != Method::Get
            && !cleanup(method, path)
            && !revoke_only
            && path != "/v1/team-memory/retract"
        {
            access.observe(WRITE);
        }
        Ok(Some(Self {
            id,
            role,
            membership: member["membershipId"]
                .as_str()
                .ok_or(AUTH_ERROR)?
                .to_owned(),
            member_version: member["membershipVersion"].as_i64().ok_or(AUTH_ERROR)?,
            entitlement,
            grants,
            access,
        }))
    }

    pub(crate) fn read_only(&self) -> bool {
        self.entitlement.read_only()
    }

    pub(crate) fn allows(&self, capability: &str) -> bool {
        // SELF never authorizes an operation over a shared tenant's objects.
        self.grants[capability][&self.role] == "ALL"
    }

    pub fn grant(&self, capability: &str) -> ApiResult<()> {
        require(self.allows(capability), 403, "TEAM_POLICY_DENIED")?;
        self.access.observe(capability);
        Ok(())
    }

    pub fn authorize(&self, method: Method, path: &str) -> ApiResult<()> {
        self.grant("work.sync.use")?;
        if method == Method::Put && path == "/v1/policy" {
            self.access.observe("policy.manage");
            require(
                matches!(self.role.as_str(), "OWNER" | "ADMIN"),
                403,
                "TEAM_POLICY_DENIED",
            )?;
        }
        let purge = cleanup(&method, path);
        if method != Method::Get
            && self.entitlement.read_only()
            && !purge
            && !(method == Method::Post && path == "/v1/team/projects")
        {
            return Err(Failure(409, "TEAM_SYNC_READ_ONLY"));
        }
        if purge {
            self.grant("work.sync.purge")?;
        }
        if method == Method::Post && matches!(path, "/v1/history/restore" | "/v1/trash/restore") {
            self.grant("work.sync.restore")?;
        }
        // Both initial team owners publish structured inline JSON only.
        require(!path.starts_with("/v1/blobs/"), 403, "TEAM_PERSONAL_ASSET")
    }

    pub fn status(
        &self,
        quota: Value,
        auth_url: String,
        _billing_url: String,
        credits: Option<i64>,
        writable: bool,
    ) -> Value {
        json!({"teamId": self.id, "role": self.role, "active": self.entitlement.active,
            "seatAssigned": true, "syncEnabled": self.entitlement.sync_enabled, "readOnly": !writable || self.read_only(),
            "abilities": {
                "createProject": self.allows("work.project.create"),
                "deleteProject": self.allows("work.project.delete"),
                "restoreProject": self.allows("work.sync.restore") && self.allows("work.project.create"),
                "purgeProject": self.allows("work.sync.purge") && self.allows("work.project.delete"),
                "manageProjectPlugins": self.allows("work.plugin.manage"),
                "invokeAI": self.allows("work.ai.invoke") && self.entitlement.active,
                "manageAI": self.allows("work.ai.policy"),
            },
            "limitBytes": self.entitlement.limit, "usedBytes": quota["usedBytes"], "planCode": self.entitlement.plan,
            "creditBalance": credits, "authConsoleUrl": format!("{auth_url}/console"), "billingConsoleUrl": format!("{auth_url}/console")})
    }
}
