use crate::error::{ApiResult, Failure, require};
use serde_json::Value;
use worker::*;

pub(super) const SEAT_UNCONFIRMED: Failure = Failure(503, "TEAM_SEAT_UNCONFIRMED");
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
        Some(true) => billing_amount(&rights["storageLimitBytes"]),
        None => Err(UNAVAILABLE),
    }
}

enum Operation<'a> {
    Entitlement,
    Seat { actor: &'a str, target: &'a str },
    Balance,
}

async fn request(
    env: &Env,
    bearer: &str,
    owner_kind: &str,
    owner_id: &str,
    operation: Operation<'_>,
) -> ApiResult<Value> {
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
    let path = match operation {
        Operation::Entitlement => "/api/v1/entitlements/check",
        Operation::Seat { .. } => "/internal/v1/work/seat",
        Operation::Balance => "/api/v1/credits/balance",
    };
    url.set_path(path);
    url.query_pairs_mut()
        .append_pair("product", "WORK")
        .append_pair("ownerKind", owner_kind)
        .append_pair("ownerId", owner_id);
    let headers = Headers::new();
    headers.set("Authorization", bearer)?;
    if let Operation::Seat { actor, target } = operation {
        headers.set(
            "X-Molis-Internal-Secret",
            &env.secret("BILLING_INTERNAL_SECRET")
                .map_err(|_| UNAVAILABLE)?
                .to_string(),
        )?;
        headers.set("X-Molis-Work-Subject", actor)?;
        headers.set("X-Molis-Seat-Subject", target)?;
    }
    let mut init = RequestInit::new();
    if matches!(operation, Operation::Entitlement) {
        headers.set("Content-Type", "application/json")?;
        init.with_method(Method::Post).with_body(Some("{}".into()));
    }
    let request = Request::new_with_init(
        url.as_str(),
        init.with_headers(headers)
            .with_redirect(RequestRedirect::Manual),
    )?;
    let mut response = match env.service("BillingInternal") {
        Ok(binding) => binding.fetch_request(request).await,
        Err(_) if env.var("DEPLOYMENT_MODE")?.to_string() == "local" => {
            Fetch::Request(request).send().await
        }
        Err(_) => return Err(UNAVAILABLE),
    }
    .map_err(|_| UNAVAILABLE)?;
    match response.status_code() {
        200 => Ok(response.json::<Value>().await.map_err(|_| UNAVAILABLE)?["data"].clone()),
        401 if matches!(operation, Operation::Entitlement) => Err(Failure(401, "UNAUTHORIZED")),
        403 if matches!(operation, Operation::Entitlement) => Err(Failure(403, "FORBIDDEN")),
        429 => Err(Failure(429, "SYNC_BILLING_UNAVAILABLE")),
        _ => Err(UNAVAILABLE),
    }
}

pub(super) async fn limit(env: &Env, bearer: &str, subject: &str) -> ApiResult<i64> {
    storage(&request(env, bearer, "USER", subject, Operation::Entitlement).await?)
}

pub(super) struct TenantEntitlement {
    pub active: bool,
    pub sync_enabled: bool,
    pub limit: i64,
    pub plan: Option<String>,
}

fn validate_owner(data: &Value, tenant: &str) -> ApiResult<()> {
    if data.get("ownerId").is_some_and(|id| id != tenant)
        || data.get("ownerKind").is_some_and(|kind| kind != "TENANT")
        || data.get("product").is_some_and(|product| product != "WORK")
    {
        return Err(UNAVAILABLE);
    }
    Ok(())
}

// Billing serializes Amount fields as unsigned canonical decimal strings.
// Work exposes only exact, safe integer counts to the desktop.
fn billing_amount(value: &Value) -> ApiResult<i64> {
    let raw = value.as_str().ok_or(UNAVAILABLE)?;
    let count = raw.parse::<i64>().map_err(|_| UNAVAILABLE)?;
    if !(0..=9_007_199_254_740_991).contains(&count) || count.to_string() != raw {
        return Err(UNAVAILABLE);
    }
    Ok(count)
}

impl TenantEntitlement {
    fn parse(data: &Value, tenant: &str) -> ApiResult<Self> {
        validate_owner(data, tenant)?;
        let active = data["active"].as_bool().ok_or(UNAVAILABLE)?;
        let assigned = data["seatAssigned"].as_bool().ok_or(UNAVAILABLE)?;
        let actual_seat = data.get("mySeatAssigned");
        let plan = data["planId"].as_str().map(str::to_owned);
        if !active {
            if assigned || data.get("entitlements") != Some(&Value::Null) {
                return Err(UNAVAILABLE);
            }
            // seatAssigned describes the service period; only mySeatAssigned attests to a retained seat.
            let retained = actual_seat
                .and_then(Value::as_bool)
                .ok_or(SEAT_UNCONFIRMED)?;
            require(retained, 403, "TEAM_SEAT_REVOKED")?;
            return Ok(Self {
                active,
                sync_enabled: false,
                limit: 0,
                plan,
            });
        }
        // Old active responses use seatAssigned alone. Conflicting evidence cannot authorize eviction.
        if actual_seat.is_some_and(|value| value.as_bool() != Some(assigned)) {
            return Err(UNAVAILABLE);
        }
        if !assigned {
            if data.get("entitlements") != Some(&Value::Null) {
                return Err(UNAVAILABLE);
            }
            return Err(Failure(403, "TEAM_SEAT_REVOKED"));
        }
        let sync_enabled = match data["entitlements"]["syncEnabled"].as_bool() {
            Some(value) => value,
            None => return Err(UNAVAILABLE),
        };
        let limit = match data["entitlements"].get("storageLimitBytes") {
            None if !sync_enabled => 0,
            Some(value) => billing_amount(value)?,
            None => return Err(UNAVAILABLE),
        };
        Ok(Self {
            active,
            sync_enabled,
            limit,
            plan,
        })
    }

    pub fn read_only(&self) -> bool {
        !self.active || !self.sync_enabled
    }
}

pub(super) async fn tenant(env: &Env, bearer: &str, tenant: &str) -> ApiResult<TenantEntitlement> {
    let data = request(env, bearer, "TENANT", tenant, Operation::Entitlement).await?;
    TenantEntitlement::parse(&data, tenant)
}

/// A private one-subject check, never a member-visible enumeration of seats.
pub(super) async fn assignment(
    env: &Env,
    bearer: &str,
    tenant: &str,
    actor: &str,
    target: &str,
) -> ApiResult<Option<String>> {
    let data = request(
        env,
        bearer,
        "TENANT",
        tenant,
        Operation::Seat { actor, target },
    )
    .await?;
    validate_owner(&data, tenant)?;
    require(
        data["ownerId"] == tenant
            && data["product"] == "WORK"
            && data["ownerKind"] == "TENANT"
            && data["userId"] == target,
        503,
        "TEAM_SEAT_UNCONFIRMED",
    )?;
    if data.get("seatId") == Some(&Value::Null) {
        return Ok(None);
    }
    Ok(Some(
        data["seatId"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 200)
            .ok_or(SEAT_UNCONFIRMED)?
            .to_owned(),
    ))
}

pub(super) async fn credits(env: &Env, bearer: &str, tenant: &str) -> ApiResult<i64> {
    let data = request(env, bearer, "TENANT", tenant, Operation::Balance).await?;
    validate_owner(&data, tenant)?;
    billing_amount(&data["available"])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn billing_amounts_are_lossless() {
        assert_eq!(billing_amount(&json!("53687091200")), Ok(53687091200));
        for invalid in [
            json!("0001"),
            json!("+1"),
            json!(1),
            json!("9007199254740992"),
            json!("-1"),
        ] {
            assert_eq!(billing_amount(&invalid), Err(UNAVAILABLE));
        }
    }
    #[test]
    fn tenant_downgrade_seat_and_binding_are_distinct() {
        let mut data = json!({"active":true,"seatAssigned":true,"entitlements":{"syncEnabled":true,"storageLimitBytes":"5"}});
        let parse = |v: &Value| TenantEntitlement::parse(v, "t");
        assert!(!parse(&data).unwrap().read_only());
        data["entitlements"]["syncEnabled"] = json!(false);
        assert!(parse(&data).unwrap().read_only());
        data["seatAssigned"] = json!(false);
        data["entitlements"] = Value::Null;
        assert!(matches!(
            parse(&data),
            Err(Failure(403, "TEAM_SEAT_REVOKED"))
        ));
        data["active"] = json!(false);
        assert!(matches!(parse(&data), Err(SEAT_UNCONFIRMED)));
        data["mySeatAssigned"] = json!("true");
        assert!(matches!(parse(&data), Err(SEAT_UNCONFIRMED)));
        data["mySeatAssigned"] = json!(false);
        assert!(matches!(
            parse(&data),
            Err(Failure(403, "TEAM_SEAT_REVOKED"))
        ));
        data["mySeatAssigned"] = json!(true);
        data["planId"] = json!("team-standard");
        let expired = parse(&data).unwrap();
        assert_eq!(expired.plan.as_deref(), Some("team-standard"));
        assert!(!expired.active && expired.read_only());
        data["ownerKind"] = json!("USER");
        assert!(matches!(parse(&data), Err(UNAVAILABLE)));
        assert!(matches!(parse(&json!({"active":false})), Err(UNAVAILABLE)));
    }

    #[test]
    fn no_fallback_or_truncation() {
        let mut data =
            json!({"active":true,"seatAssigned":true,"entitlements":{"syncEnabled":true}});
        assert_eq!(storage(&data), Err(UNAVAILABLE));
        for (raw, expected) in [
            ("0", 0),
            ("5368709120", 5368709120),
            ("21474836480", 21474836480),
            ("9007199254740991", 9007199254740991),
        ] {
            data["entitlements"]["storageLimitBytes"] = json!(raw);
            assert_eq!(storage(&data), Ok(expected));
        }
        for invalid in [
            json!(""),
            json!("0001"),
            json!("+1"),
            json!("-1"),
            json!("1.5"),
            json!("abc"),
            json!("9007199254740992"),
            json!("9223372036854775808"),
            json!(5368709120_i64),
            json!(-1),
            json!(0.5),
            json!(42),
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
