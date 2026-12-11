use super::billing::{self, TenantEntitlement};
use crate::auth::Credentials;
use crate::error::{ApiResult, Failure, require};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::*;
use worker::{Env, Method, js_sys::Promise, wasm_bindgen_futures::JsFuture};

const AUTH_ERROR: Failure = Failure(503, "TEAM_AUTH_UNAVAILABLE");

#[wasm_bindgen(module = "/src/sync/team-auth.js")]
extern "C" {
    #[wasm_bindgen(js_name = teamAuthDocument)]
    fn document(
        env: &Env,
        origin: &str,
        application: &str,
        tenant: &str,
        bearer: &str,
        token_hash: &str,
        live_policy: bool,
    ) -> Promise;
}

async fn auth_data(
    env: &Env,
    auth: &Credentials,
    tenant: &str,
    live_policy: bool,
) -> ApiResult<Value> {
    let token_hash = hex::encode(Sha256::digest(auth.bearer().as_bytes()));
    let value = JsFuture::from(document(
        env,
        &auth.origin,
        &auth.application,
        tenant,
        auth.bearer(),
        &token_hash,
        live_policy,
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

pub(crate) struct Team {
    pub id: String,
    pub(super) entitlement: TenantEntitlement,
    role: String,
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
        id: String,
        method: Method,
        path: &str,
    ) -> ApiResult<Self> {
        require(
            id.len() <= 160
                && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                && id
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._:-".contains(&c)),
            400,
            "INVALID_TENANT",
        )?;
        let member = auth_data(env, auth, &id, false).await?;
        require(member["status"] == "ACTIVE", 403, "TENANT_DISABLED")?;
        let role = member["myRole"].as_str().ok_or(AUTH_ERROR)?.to_owned();
        let policy = auth_data(
            env,
            auth,
            "",
            path == "/v1/realtime"
                || path.starts_with("/v1/team/")
                || path.starts_with("/v1/team-memory")
                || path.starts_with("/v1/im/"),
        );
        let (entitlement, policy) =
            futures_util::join!(billing::tenant(env, auth.bearer(), &id), policy);
        let entitlement = entitlement.map_err(|error| {
            if error == billing::SEAT_UNCONFIRMED
                && method != Method::Get
                && !cleanup(&method, path)
            {
                Failure(409, "TEAM_SYNC_READ_ONLY")
            } else {
                error
            }
        })?;
        let mut policy = policy?;
        Ok(Self {
            id,
            role,
            entitlement,
            grants: policy["grants"].take(),
        })
    }

    pub(crate) fn read_only(&self) -> bool {
        self.entitlement.read_only()
    }

    pub fn space_id(&self, auth: &Credentials) -> ApiResult<String> {
        let tuple =
            serde_json::to_string(&[auth.origin.as_str(), &auth.application, "TENANT", &self.id])?;
        Ok(format!(
            "space_{}",
            hex::encode(Sha256::digest(tuple.as_bytes()))
        ))
    }

    fn allows(&self, capability: &str) -> bool {
        // SELF never authorizes an operation over a shared tenant's objects.
        self.grants[capability][&self.role] == "ALL"
    }

    pub fn grant(&self, capability: &str) -> ApiResult<()> {
        require(self.allows(capability), 403, "TEAM_POLICY_DENIED")
    }

    pub fn authorize(&self, method: Method, path: &str) -> ApiResult<()> {
        self.grant("work.sync.use")?;
        if method == Method::Put && path == "/v1/policy" {
            require(
                matches!(self.role.as_str(), "OWNER" | "ADMIN"),
                403,
                "TEAM_POLICY_DENIED",
            )?;
        }
        let purge = cleanup(&method, path);
        if method != Method::Get && self.entitlement.read_only() && !purge {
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
        billing_url: String,
        credits: Option<i64>,
    ) -> Value {
        json!({"teamId": self.id, "role": self.role, "active": self.entitlement.active,
            "seatAssigned": true, "syncEnabled": self.entitlement.sync_enabled, "readOnly": self.entitlement.read_only(),
            "abilities": {
                "deleteProject": self.allows("work.project.delete"),
                "restoreProject": self.allows("work.sync.restore") && self.allows("work.project.create"),
                "purgeProject": self.allows("work.sync.purge") && self.allows("work.project.delete"),
                "manageProjectPlugins": self.allows("work.plugin.manage"),
            },
            "limitBytes": self.entitlement.limit, "usedBytes": quota["usedBytes"], "planCode": self.entitlement.plan,
            "creditBalance": credits, "authConsoleUrl": format!("{auth_url}/console"), "billingConsoleUrl": billing_url})
    }
}
