use crate::error::{ApiResult, Failure, require};
use crate::validation::string;
use serde_json::Value;
use sha2::{Digest, Sha256};
use worker::*;

pub(crate) struct Credentials {
    pub origin: String,
    pub application: String,
    bearer: String,
    pub project_epoch: Option<String>,
}
impl Credentials {
    pub fn from_request(req: &Request, env: &Env) -> ApiResult<Self> {
        let mode = env.var("DEPLOYMENT_MODE")?.to_string();
        require(
            mode == "local" || mode == "cloud",
            503,
            "INVALID_AUTH_CONFIG",
        )?;
        require(
            mode == "local" || req.url()?.scheme() == "https",
            400,
            "HTTPS_REQUIRED",
        )?;
        let origin = env.var("AUTH_ORIGIN")?.to_string();
        let parsed = Url::parse(&origin).map_err(|_| Failure(503, "INVALID_AUTH_CONFIG"))?;
        require(
            (parsed.scheme() == "https"
                || (mode == "local"
                    && parsed.scheme() == "http"
                    && parsed.host_str() == Some("127.0.0.1")))
                && parsed.username().is_empty()
                && parsed.password().is_none()
                && parsed.path() == "/"
                && origin == parsed.origin().ascii_serialization()
                && parsed.query().is_none()
                && parsed.fragment().is_none(),
            503,
            "INVALID_AUTH_CONFIG",
        )?;
        let authorization = req
            .headers()
            .get("Authorization")?
            .ok_or(Failure(401, "UNAUTHORIZED"))?;
        require(
            authorization.starts_with("Bearer ") && authorization.len() < 16384,
            401,
            "UNAUTHORIZED",
        )?;
        let application = env.var("APPLICATION_ID")?.to_string();
        Ok(Self {
            origin,
            application,
            bearer: authorization,
            project_epoch: req.headers().get("X-Molis-Project-Epoch")?,
        })
    }
    pub fn bearer(&self) -> &str {
        &self.bearer
    }
    pub async fn get(&self, path: &str) -> ApiResult<Response> {
        let headers = Headers::new();
        headers.set("Authorization", &self.bearer)?;
        let request = Request::new_with_init(
            &format!("{}{path}", self.origin),
            RequestInit::new()
                .with_headers(headers)
                .with_redirect(RequestRedirect::Manual),
        )?;
        Ok(Fetch::Request(request).send().await?)
    }
    pub async fn user(&self, path: &str, unavailable: &'static str) -> ApiResult<User> {
        let mut response = self
            .get(path)
            .await
            .map_err(|_| Failure(503, unavailable))?;
        let status = response.status_code();
        if status == 429 {
            return Err(Failure(429, unavailable));
        }
        if status >= 500 {
            return Err(Failure(503, unavailable));
        }
        require(status == 200, 401, "UNAUTHORIZED")?;
        let identity: Value = response.json().await?;
        self.verified_user(&identity)
    }

    /// The interactive product account session is the only eligible approval principal.
    pub async fn approval_voter(&self) -> ApiResult<User> {
        let mut response = self
            .get("/api/v1/users/me")
            .await
            .map_err(|_| Failure(503, "TEAM_AUTH_UNAVAILABLE"))?;
        match response.status_code() {
            200 => {}
            401 | 403 => return Err(Failure(403, "TEAM_HUMAN_REQUIRED")),
            _ => return Err(Failure(503, "TEAM_AUTH_UNAVAILABLE")),
        }
        let identity: Value = response.json().await?;
        let data = &identity["data"];
        let session = &data["session"];
        // Auth MeView / SessionView describe direct product login sessions. Unknown principal,
        // delegation or impersonation metadata must never be interpreted as a person's vote.
        for (value, allowed) in [
            (
                data,
                &[
                    "user",
                    "session",
                    "loginMethods",
                    "passwordEnabled",
                    "platformCapabilities",
                ][..],
            ),
            (
                &data["user"],
                &[
                    "userId",
                    "issuer",
                    "displayName",
                    "email",
                    "avatarUrl",
                    "version",
                ][..],
            ),
            (
                session,
                &[
                    "loginSessionId",
                    "applicationId",
                    "clientId",
                    "authenticatedAt",
                    "lastActiveAt",
                    "idleExpiresAt",
                    "absoluteExpiresAt",
                    "sessionRevision",
                ][..],
            ),
        ] {
            require(
                value
                    .as_object()
                    .is_some_and(|row| row.keys().all(|k| allowed.contains(&k.as_str()))),
                403,
                "TEAM_HUMAN_REQUIRED",
            )?;
        }
        require(
            ["loginSessionId", "clientId"]
                .iter()
                .all(|k| session[*k].as_str().is_some_and(|v| !v.trim().is_empty())),
            403,
            "TEAM_HUMAN_REQUIRED",
        )?;
        self.verified_user(&identity)
    }

    fn verified_user(&self, identity: &Value) -> ApiResult<User> {
        let data = &identity["data"];
        let user = string(&data["user"], "userId", 500)?;
        require(
            string(&data["user"], "issuer", 2048)? == self.origin,
            403,
            "WRONG_ISSUER",
        )?;
        require(
            string(&data["session"], "applicationId", 500)? == self.application,
            403,
            "WRONG_APPLICATION",
        )?;
        Ok(User {
            id: user.to_owned(),
            name: data["user"]["displayName"]
                .as_str()
                .filter(|v| !v.trim().is_empty())
                .unwrap_or(user)
                .to_owned(),
        })
    }
}
pub(crate) struct User {
    pub id: String,
    pub name: String,
}

pub(crate) fn space_id(origin: &str, application: &str, user: &str) -> ApiResult<String> {
    // Same canonical tuple as the local space owner.
    let tuple = serde_json::to_string(&[origin.trim_end_matches('/'), application, user])?;
    Ok(format!(
        "space_{}",
        hex::encode(Sha256::digest(tuple.as_bytes()))
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn live_identity_requires_both_issuer_and_application() {
        let auth = Credentials {
            origin: "https://auth.example".into(),
            application: "work".into(),
            bearer: "unused".into(),
            project_epoch: None,
        };
        let mut identity = json!({"data":{"user":{"userId":"alice","issuer":auth.origin},"session":{"applicationId":auth.application}}});
        let user = auth.verified_user(&identity).unwrap();
        assert_eq!((user.id.as_str(), user.name.as_str()), ("alice", "alice"));
        identity["data"]["session"]["applicationId"] = json!("other");
        assert!(matches!(
            auth.verified_user(&identity),
            Err(Failure(403, "WRONG_APPLICATION"))
        ));
        identity["data"]["user"]["issuer"] = json!("https://other.example");
        assert!(matches!(
            auth.verified_user(&identity),
            Err(Failure(403, "WRONG_ISSUER"))
        ));
    }
}
