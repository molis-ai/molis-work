//! Work authenticates the desktop session. Billing owns authorization, pricing and orders.
use crate::auth::{Credentials, space_id};
use crate::error::{ApiResult, Failure, require};
use crate::{admission, http};
use serde_json::Value;
use worker::*;

const OFFLINE: Failure = Failure(503, "BILLING_UNAVAILABLE");

fn route(method: Method, path: &str) -> ApiResult<&str> {
    match (method, path.strip_prefix("/v1/billing/")) {
        (
            Method::Get,
            Some(
                key @ ("subscriptions" | "catalog/plans" | "credits/balance" | "credits/ledger"
                | "orders"),
            ),
        )
        | (Method::Post, Some(key @ "orders")) => Ok(key),
        _ => Err(Failure(404, "NOT_FOUND")),
    }
}

fn target(mut url: Url, incoming: &Url, key: &str, subject: &str, write: bool) -> ApiResult<Url> {
    url.set_path(&format!("/api/v1/{key}"));
    let mut team = None;
    let mut cursor = None;
    for (name, value) in incoming.query_pairs() {
        match name.as_ref() {
            "teamId" if !write && team.is_none() && !value.is_empty() && value.len() <= 128 => {
                team = Some(value)
            }
            "cursor"
                if !write
                    && matches!(key, "orders" | "credits/ledger")
                    && cursor.is_none()
                    && value.len() <= 2048 =>
            {
                cursor = Some(value)
            }
            _ => return Err(Failure(400, "INVALID_REQUEST")),
        }
    }
    url.query_pairs_mut()
        .append_pair("product", "WORK")
        .append_pair("ownerKind", if team.is_some() { "TENANT" } else { "USER" })
        .append_pair("ownerId", team.as_deref().unwrap_or(subject));
    if let Some(value) = cursor {
        url.query_pairs_mut().append_pair("cursor", &value);
    }
    Ok(url)
}

pub(crate) async fn handle(mut req: Request, env: Env) -> ApiResult<Response> {
    let path = req.path();
    let key = route(req.method(), &path)?;
    let write = req.method() == Method::Post;
    admission::ip(&req, &env, "unknown").await?;
    let credentials = Credentials::from_request(&req, &env)?;
    let subject = credentials
        .user("/api/v1/users/me", "AUTH_UNAVAILABLE")
        .await?
        .id;
    admission::account(
        &env,
        &space_id(&credentials.origin, &credentials.application, &subject)?,
    )
    .await?;
    let local = env.var("DEPLOYMENT_MODE")?.to_string() == "local";
    let origin = env.var("BILLING_ORIGIN").map_err(|_| OFFLINE)?.to_string();
    let base = Url::parse(&origin).map_err(|_| OFFLINE)?;
    require(
        base.origin().ascii_serialization() == origin
            && (base.scheme() == "https" || (local && origin == "http://127.0.0.1:8788")),
        503,
        "INVALID_BILLING_CONFIG",
    )?;
    let url = target(base, &req.url()?, key, &subject, write)?;
    let headers = Headers::new();
    headers.set("Authorization", credentials.bearer())?;
    headers.set(
        "X-Molis-Internal-Secret",
        &env.secret("BILLING_INTERNAL_SECRET")
            .map_err(|_| OFFLINE)?
            .to_string(),
    )?;
    headers.set("X-Molis-Work-Subject", &subject)?;
    let mut init = RequestInit::new();
    if write {
        let idem = req
            .headers()
            .get("Idempotency-Key")?
            .ok_or(Failure(400, "INVALID_REQUEST"))?;
        headers.set("Idempotency-Key", &idem)?;
        headers.set("Content-Type", "application/json")?;
        let body = String::from_utf8(http::bounded_body(&mut req, 8192).await?)
            .map_err(|_| Failure(400, "INVALID_REQUEST"))?;
        init.with_method(Method::Post).with_body(Some(body.into()));
    }
    let request = Request::new_with_init(
        url.as_str(),
        init.with_headers(headers)
            .with_redirect(RequestRedirect::Manual),
    )?;
    let mut response = match env.service("BillingInternal") {
        Ok(binding) => binding.fetch_request(request).await,
        Err(_) if local => Fetch::Request(request).send().await,
        Err(_) => return Err(OFFLINE),
    }
    .map_err(|_| OFFLINE)?;
    let status = response.status_code();
    let data = response.json::<Value>().await.map_err(|_| OFFLINE)?;
    Ok(Response::from_json(&data)?.with_status(status))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_settings_operations_and_server_owned_subject() -> Result<()> {
        assert!(route(Method::Post, "/v1/billing/orders").is_ok());
        for key in [
            "orders/id/refund",
            "orders/id/mock-pay",
            "admin",
            "subscriptions",
        ] {
            assert!(route(Method::Post, &format!("/v1/billing/{key}")).is_err());
        }
        let base = Url::parse("https://billing.example")?;
        let incoming = Url::parse("https://work.example/?cursor=abc")?;
        let url = target(base.clone(), &incoming, "orders", "alice", false).expect("valid page");
        assert_eq!(
            url.as_str(),
            "https://billing.example/api/v1/orders?product=WORK&ownerKind=USER&ownerId=alice&cursor=abc"
        );
        for query in ["ownerId=bob", "product=OTHER", "teamId=x", "cursor=a"] {
            assert!(
                target(
                    base.clone(),
                    &Url::parse(&format!("https://work.example/?{query}"))?,
                    "orders",
                    "alice",
                    true
                )
                .is_err()
            );
        }
        Ok(())
    }
}
