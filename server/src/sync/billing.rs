use crate::error::{ApiResult, Failure, require};
use serde_json::Value;
use worker::*;

const UNAVAILABLE: Failure = Failure(503, "SYNC_BILLING_UNAVAILABLE");

fn storage(data: &Value) -> ApiResult<i64> {
    match (data["active"].as_bool(), data["seatAssigned"].as_bool()) {
        (Some(false), _) | (Some(true), Some(false)) => return Ok(0),
        (Some(true), Some(true)) => {}
        _ => return Err(UNAVAILABLE),
    }
    let rights = &data["entitlements"];
    match rights["syncEnabled"].as_bool() {
        Some(false) => Ok(0),
        Some(true) => rights["storageLimitBytes"]
            .as_i64()
            .filter(|n| (0..=9_007_199_254_740_991).contains(n))
            .ok_or(UNAVAILABLE),
        None => Err(UNAVAILABLE),
    }
}

// Only verified personal spaces reach this endpoint. Never accept owner or quota from a client.
pub(super) async fn limit(env: &Env, bearer: &str, subject: &str) -> ApiResult<i64> {
    let origin = env
        .var("BILLING_ORIGIN")
        .map_err(|_| UNAVAILABLE)?
        .to_string();
    let mut url = Url::parse(&origin).map_err(|_| UNAVAILABLE)?;
    require(
        url.origin().ascii_serialization() == origin
            && (url.scheme() == "https"
                || (env.var("DEPLOYMENT_MODE")?.to_string() == "local"
                    && url.scheme() == "http"
                    && url.host_str() == Some("127.0.0.1"))),
        503,
        "INVALID_BILLING_CONFIG",
    )?;
    url.set_path("/api/v1/entitlements/check");
    url.query_pairs_mut()
        .append_pair("product", "WORK")
        .append_pair("ownerKind", "USER")
        .append_pair("ownerId", subject);
    let headers = Headers::new();
    headers.set("Authorization", bearer)?;
    headers.set("Content-Type", "application/json")?;
    let request = Request::new_with_init(
        url.as_str(),
        RequestInit::new()
            .with_method(Method::Post)
            .with_headers(headers)
            .with_body(Some("{}".into()))
            .with_redirect(RequestRedirect::Manual),
    )?;
    let mut response = Fetch::Request(request)
        .send()
        .await
        .map_err(|_| UNAVAILABLE)?;
    match response.status_code() {
        200 => storage(&response.json::<Value>().await.map_err(|_| UNAVAILABLE)?["data"]),
        401 => Err(Failure(401, "UNAUTHORIZED")),
        403 => Err(Failure(403, "FORBIDDEN")),
        429 => Err(Failure(429, "SYNC_BILLING_UNAVAILABLE")),
        _ => Err(UNAVAILABLE),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn no_fallback_or_truncation() {
        let mut data = json!({"active":true,"seatAssigned":true,"entitlements":{"syncEnabled":true,"storageLimitBytes":5368709120_i64}});
        assert_eq!(storage(&data), Ok(5368709120));
        for invalid in [
            json!(-1),
            json!(0.5),
            json!("42"),
            json!(null),
            json!(9007199254740992_i64),
        ] {
            data["entitlements"]["storageLimitBytes"] = invalid;
            assert_eq!(storage(&data), Err(UNAVAILABLE));
        }
        data["entitlements"]["syncEnabled"] = json!(false);
        assert_eq!(storage(&data), Ok(0));
        assert_eq!(storage(&json!({"active":false})), Ok(0));
        assert_eq!(storage(&json!({"active":true,"seatAssigned":false})), Ok(0));
        assert_eq!(storage(&json!({})), Err(UNAVAILABLE));
    }
}
