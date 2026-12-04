use crate::error::{ApiResult, Failure};
use serde_json::{Value, json};
use worker::{Date, Response, Result, Url, console_log};

pub(crate) fn query(url: &Url, name: &str) -> String {
    url.query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
        .unwrap_or_default()
}

pub(crate) fn response(result: ApiResult<Response>, cache_policy: &str) -> Result<Response> {
    let mut response = match result {
        Ok(response) => response,
        Err(Failure(status, code)) => {
            Response::from_json(&json!({"error":code}))?.with_status(status)
        }
    };
    response.headers_mut().set("Cache-Control", cache_policy)?;
    if matches!(response.status_code(), 429 | 503) {
        response.headers_mut().set("Retry-After", "60")?;
    }
    Ok(response)
}

// One bounded record per failed or slow request. Labels come from code, never from request data.
pub(crate) struct Trace {
    started: u64,
    since: u64,
    current: &'static str,
    stages: Vec<(&'static str, u64)>,
}

impl Trace {
    pub(crate) fn new() -> Self {
        let now = Date::now().as_millis();
        Self {
            started: now,
            since: now,
            current: "route",
            stages: Vec::new(),
        }
    }

    pub(crate) fn enter(&mut self, stage: &'static str) {
        let now = Date::now().as_millis();
        self.stages
            .push((self.current, now.saturating_sub(self.since)));
        self.since = now;
        self.current = stage;
    }

    pub(crate) fn finish(self, api: &str, result: &ApiResult<Response>) {
        let (status, code) = match result {
            Ok(response) => (response.status_code(), None),
            Err(Failure(status, code)) => (*status, Some(*code)),
        };
        if let Some(record) = self.record(api, Date::now().as_millis(), status, code) {
            console_log!("{}", record);
        }
    }

    fn record(mut self, api: &str, now: u64, status: u16, code: Option<&str>) -> Option<Value> {
        let elapsed = now.saturating_sub(self.started);
        if status < 400 && elapsed < 250 {
            return None;
        }
        self.stages
            .push((self.current, now.saturating_sub(self.since)));
        Some(json!({
            "event": "server.request", "api": api, "status": status, "code": code,
            "stage": self.current, "elapsedMs": elapsed, "stagesMs": self.stages,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slow_and_failed_requests_report_the_last_stage_and_prior_waits() {
        let trace = || Trace {
            started: 10,
            since: 20,
            current: "auth",
            stages: vec![("ip", 10)],
        };
        assert!(trace().record("sync", 30, 200, None).is_none());
        let slow = trace().record("sync", 310, 200, None).unwrap();
        assert_eq!(slow["elapsedMs"], 300);
        assert_eq!(slow["stagesMs"], json!([["ip", 10], ["auth", 290]]));
        let failed = trace()
            .record("sync", 22, 403, Some("WRONG_ISSUER"))
            .unwrap();
        assert_eq!(failed["stage"], "auth");
        assert_eq!(failed["code"], "WRONG_ISSUER");
        assert_eq!(failed["status"], 403);
    }
}
