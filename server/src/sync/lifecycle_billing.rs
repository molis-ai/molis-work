//! Billing is the only authority for consecutive expiry, disclosure and earlier promises.
use crate::error::{ApiResult, Failure};
use futures_util::future::{Either, select};
use serde_json::{Value, json};
use worker::{Delay, Env, Headers, Method, Request, RequestInit, RequestRedirect};

pub(super) const DAY: i64 = 86_400_000;
pub(super) const UNAVAILABLE: Failure = Failure(503, "SYNC_BILLING_UNAVAILABLE");

pub(super) struct Period {
    pub now: i64,
    pub end: Option<i64>,
    pub cleanup: Option<i64>,
    pub expired: bool,
    pub lease: Option<i64>,
}

fn stamp(data: &Value, field: &str) -> ApiResult<Option<i64>> {
    match data.get(field) {
        Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .filter(|n| (0..=8_640_000_000_000_000).contains(n))
            .map(Some)
            .ok_or(UNAVAILABLE),
        _ => Err(UNAVAILABLE),
    }
}

fn decode(data: &Value, owner: &Value, claim: Option<&str>) -> ApiResult<Period> {
    let flag = |key: &str| data[key].as_bool().ok_or(UNAVAILABLE);
    let now = stamp(data, "now")?.ok_or(UNAVAILABLE)?;
    let end = stamp(data, "paidThroughAt")?;
    let expired = end.is_some_and(|at| at <= now);
    let ongoing = flag("active")? | flag("hasFuture")?;
    let cleanup = stamp(data, "cleanupAt")?;
    let protected = stamp(data, "protectedUntil")?;
    let lease = stamp(data, "claimUntil")?;
    let disclosed = flag("cleanupDisclosed")?;
    if data["product"] != "WORK"
        || &data["owner"] != owner
        || ongoing != end.is_some_and(|at| at > now)
        || stamp(data, "endedAt")? != end.filter(|_| expired)
        || cleanup != end.map(|at| (at + 90 * DAY).max(protected.unwrap_or(0)))
        || data.get("claimId") != Some(&json!(claim))
        || lease.is_some() != claim.is_some()
    {
        return Err(UNAVAILABLE);
    }
    if let Some(at) = end.filter(|_| expired) {
        let days = super::super::billing::billing_amount(&data["historyRetentionDays"])?;
        let promised = days
            .checked_mul(DAY)
            .and_then(|n| at.checked_add(n))
            .ok_or(UNAVAILABLE)?;
        if !disclosed && days > 90 && protected.is_none_or(|until| until < promised) {
            return Err(UNAVAILABLE);
        }
    }
    Ok(Period {
        now,
        end,
        cleanup,
        expired,
        lease,
    })
}

pub(super) async fn read(
    env: &Env,
    owner: &Value,
    action: &str,
    claim: Option<&str>,
    end: Option<i64>,
) -> ApiResult<Period> {
    let headers = Headers::new();
    let secret = env
        .secret("BILLING_INTERNAL_SECRET")
        .map_err(|_| UNAVAILABLE)?
        .to_string();
    if secret.trim().is_empty() {
        return Err(UNAVAILABLE);
    }
    headers.set("Content-Type", "application/json")?;
    headers.set("X-Molis-Internal-Secret", &secret)?;
    let body = json!({"product":"WORK","owner":owner,"action":action,"expectedEndedAt":end,"claimId":claim});
    let req = Request::new_with_init(
        "https://billing.internal/internal/v1/subscriptions/lifecycle",
        RequestInit::new()
            .with_method(Method::Post)
            .with_headers(headers)
            .with_redirect(RequestRedirect::Manual)
            .with_body(Some(body.to_string().into())),
    )?;
    let response = async {
        let mut response = env
            .service("BillingInternal")
            .map_err(|_| UNAVAILABLE)?
            .fetch_request(req)
            .await
            .map_err(|_| UNAVAILABLE)?;
        if response.status_code() != 200 {
            return Err(UNAVAILABLE);
        }
        let result = response.json::<Value>().await.map_err(|_| UNAVAILABLE)?;
        decode(&result["data"], owner, claim.filter(|_| action == "CLAIM"))
    };
    let timeout = Delay::from(std::time::Duration::from_secs(5));
    match select(std::pin::pin!(response), std::pin::pin!(timeout)).await {
        Either::Left((result, _)) => result,
        Either::Right(_) => Err(UNAVAILABLE),
    }
}
