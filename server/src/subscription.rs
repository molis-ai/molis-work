//! Work authenticates the desktop session. Billing owns authorization, pricing and orders.
use crate::auth::{Credentials, space_id};
use crate::error::{ApiResult, Failure, require};
use crate::{admission, http};
use serde_json::{Map, Value};
use worker::*;

/// Only the Auth console binding can submit a verified owner. This interface
/// carries space usage and reminders, never file content or seat privileges.
pub(crate) async fn console(mut req: Request, env: Env) -> ApiResult<Response> {
    let key = env.secret("AUTH_INTERNAL_SECRET")?.to_string();
    require(
        req.method() == Method::Post
            && !key.is_empty()
            && req.headers().get("X-Molis-Internal-Secret")?.as_deref() == Some(&key),
        403,
        "FORBIDDEN",
    )?;
    let value: Value = serde_json::from_slice(&http::bounded_body(&mut req, 2048).await?)?;
    let kind = crate::validation::string(&value, "ownerKind", 10)?;
    let id = crate::validation::string(&value, "ownerId", 200)?;
    require(matches!(kind, "USER" | "TENANT"), 400, "INVALID_OWNER")?;
    let notice = if value.get("noticeId").is_some() {
        require(crate::write_mode::writable(&env)?, 503, "SYNC_READ_ONLY")?;
        Some(crate::validation::string(&value, "noticeId", 256)?)
    } else {
        None
    };
    let data = crate::sync::lifecycle::for_owner(&env, kind, id, notice).await?;
    Ok(Response::from_json(&data)?)
}

const OFFLINE: Failure = Failure(503, "BILLING_UNAVAILABLE");

fn idempotency_key(value: Option<&str>) -> ApiResult<&str> {
    let key = value.ok_or(Failure(400, "INVALID_REQUEST"))?;
    require(
        (8..=128).contains(&key.len())
            && key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'),
        400,
        "INVALID_REQUEST",
    )?;
    Ok(key)
}

fn valid_order_text(value: &Value) -> ApiResult<&str> {
    let text = value.as_str().ok_or(Failure(400, "INVALID_REQUEST"))?;
    require(
        !text.is_empty()
            && text.len() <= 128
            && text.trim() == text
            && !text.chars().any(char::is_control),
        400,
        "INVALID_REQUEST",
    )?;
    Ok(text)
}

fn create_order_body(raw: &[u8]) -> ApiResult<String> {
    let value: Value = serde_json::from_slice(raw).map_err(|_| Failure(400, "INVALID_REQUEST"))?;
    let object = value.as_object().ok_or(Failure(400, "INVALID_REQUEST"))?;
    require(
        object.keys().all(|key| {
            matches!(
                key.as_str(),
                "planId" | "interval" | "billingTimeZone" | "cloudHistoryDisclosureAccepted"
            )
        }),
        400,
        "INVALID_REQUEST",
    )?;
    let plan_id = valid_order_text(
        object
            .get("planId")
            .ok_or(Failure(400, "INVALID_REQUEST"))?,
    )?;
    let interval = match object
        .get("interval")
        .and_then(Value::as_str)
        .ok_or(Failure(400, "INVALID_REQUEST"))?
    {
        "MONTH" => "MONTH",
        "YEAR" => "YEAR",
        _ => return Err(Failure(400, "INVALID_REQUEST")),
    };
    let mut sanitized = Map::new();
    sanitized.insert("planId".into(), Value::String(plan_id.into()));
    sanitized.insert("interval".into(), Value::String(interval.into()));
    if let Some(disclosure) = object.get("cloudHistoryDisclosureAccepted") {
        require(disclosure == true, 400, "INVALID_REQUEST")?;
        sanitized.insert("cloudHistoryDisclosureAccepted".into(), Value::Bool(true));
    }
    if let Some(raw_tz) = object.get("billingTimeZone") {
        let tz = valid_order_text(raw_tz)?;
        sanitized.insert("billingTimeZone".into(), Value::String(tz.into()));
    }
    serde_json::to_string(&Value::Object(sanitized)).map_err(|_| Failure(400, "INVALID_REQUEST"))
}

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
        let raw_idem = req.headers().get("Idempotency-Key")?;
        let idem = idempotency_key(raw_idem.as_deref())?;
        headers.set("Idempotency-Key", idem)?;
        headers.set("Content-Type", "application/json")?;
        let body = create_order_body(&http::bounded_body(&mut req, 8192).await?)?;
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

    #[test]
    fn idempotency_key_requires_bounded_ascii_token() {
        assert_eq!(
            idempotency_key(Some("550e8400-e29b-41d4-a716-446655440000")),
            Ok("550e8400-e29b-41d4-a716-446655440000")
        );
        assert_eq!(idempotency_key(Some("AbCd_012")), Ok("AbCd_012"));
        let max_len = "a".repeat(128);
        assert_eq!(idempotency_key(Some(&max_len)), Ok(max_len.as_str()));

        let too_long = "a".repeat(129);
        for bad in [
            None,
            Some(""),
            Some("short_7"),
            Some(too_long.as_str()),
            Some("has space_1"),
            Some("bad/slash_1"),
            Some("bad:colon_1"),
            Some("line\r\nbreak"),
            Some("non_ascii_é"),
        ] {
            assert_eq!(idempotency_key(bad), Err(Failure(400, "INVALID_REQUEST")));
        }
    }

    #[test]
    fn create_order_body_whitelists_and_reserializes_fields() {
        let minimal = create_order_body(br#"{"planId":"sync-personal","interval":"MONTH"}"#)
            .expect("valid minimal order");
        let parsed: Value = serde_json::from_str(&minimal).expect("valid json");
        assert_eq!(
            parsed,
            serde_json::json!({"planId": "sync-personal", "interval": "MONTH"})
        );

        let with_tz = create_order_body(
            br#"{"planId":"pro","interval":"YEAR","billingTimeZone":"Asia/Shanghai"}"#,
        )
        .expect("valid order with timezone");
        let parsed: Value = serde_json::from_str(&with_tz).expect("valid json");
        assert_eq!(
            parsed,
            serde_json::json!({"planId": "pro", "interval": "YEAR", "billingTimeZone": "Asia/Shanghai"})
        );

        let accepted =
            br#"{"planId":"pro","interval":"YEAR","cloudHistoryDisclosureAccepted":true}"#;
        let parsed: Value =
            serde_json::from_str(&create_order_body(accepted).expect("disclosed order"))
                .expect("valid JSON");
        assert_eq!(parsed["cloudHistoryDisclosureAccepted"], true);
        assert!(
            create_order_body(
                br#"{"planId":"pro","interval":"YEAR","cloudHistoryDisclosureAccepted":"true"}"#
            )
            .is_err()
        );

        let long_plan = format!(r#"{{"planId":"{}","interval":"MONTH"}}"#, "p".repeat(129));
        let long_tz = format!(
            r#"{{"planId":"pro","interval":"MONTH","billingTimeZone":"{}"}}"#,
            "z".repeat(129)
        );
        for bad in [
            br#"{"planId":"pro","interval":"MONTH","amountMinor":"1"}"#.as_slice(),
            br#"{"planId":"pro","interval":"MONTH","ownerId":"victim"}"#.as_slice(),
            br#"{"planId":"pro","interval":"MONTH","ownerKind":"TENANT"}"#.as_slice(),
            br#"{"planId":"pro","interval":"MONTH","product":"OTHER"}"#.as_slice(),
            br#"{"planId":"pro","interval":"MONTH","status":"PAID"}"#.as_slice(),
            br#"{"planId":"pro","interval":"DAY"}"#.as_slice(),
            br#"{"planId":"pro","interval":"month"}"#.as_slice(),
            br#"{"planId":"","interval":"MONTH"}"#.as_slice(),
            br#"{"planId":"  ","interval":"MONTH"}"#.as_slice(),
            br#"{"planId":" pro ","interval":"MONTH"}"#.as_slice(),
            br#"{"planId":"pro\n","interval":"MONTH"}"#.as_slice(),
            br#"{"interval":"MONTH"}"#.as_slice(),
            br#"{"planId":"pro"}"#.as_slice(),
            br#"{"planId":123,"interval":"MONTH"}"#.as_slice(),
            br#"{"planId":"pro","interval":"MONTH","billingTimeZone":""}"#.as_slice(),
            br#"{"planId":"pro","interval":"MONTH","billingTimeZone":null}"#.as_slice(),
            br#"{"planId":"pro","interval":"MONTH","billingTimeZone":"UTC\n"}"#.as_slice(),
            br#"[]"#.as_slice(),
            br#"null"#.as_slice(),
            b"not-json".as_slice(),
            long_plan.as_bytes(),
            long_tz.as_bytes(),
        ] {
            assert_eq!(
                create_order_body(bad),
                Err(Failure(400, "INVALID_REQUEST")),
                "expected rejection for {:?}",
                String::from_utf8_lossy(bad)
            );
        }
    }
}
