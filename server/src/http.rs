use crate::error::{ApiResult, Failure, require};
use serde_json::{Value, json};
use worker::{Date, Error, Request, Response, Result, Url, console_log};

/// Read a request body, refusing a declared or streamed length above `limit` with
/// 413 `ITEM_TOO_LARGE` before buffering more than `limit` bytes.
pub(crate) async fn bounded_body(req: &mut Request, limit: usize) -> ApiResult<Vec<u8>> {
    use wasm_bindgen::JsCast;
    use worker::{
        js_sys::{Reflect, Uint8Array},
        wasm_bindgen_futures::JsFuture,
        web_sys::ReadableStreamDefaultReader,
    };
    let declared = req
        .headers()
        .get("Content-Length")?
        .and_then(|len| len.parse::<u64>().ok());
    require(
        declared.is_none_or(|len| len <= limit as u64),
        413,
        "ITEM_TOO_LARGE",
    )?;
    let stream = req.inner().body().ok_or(Failure(400, "INVALID_JSON"))?;
    let reader: ReadableStreamDefaultReader = stream.get_reader().unchecked_into();
    let mut bytes = Vec::new();
    loop {
        let item = JsFuture::from(reader.read()).await.map_err(Error::from)?;
        if Reflect::get(&item, &"done".into())
            .map_err(Error::from)?
            .as_bool()
            == Some(true)
        {
            break;
        }
        let chunk: Uint8Array = Reflect::get(&item, &"value".into())
            .map_err(Error::from)?
            .unchecked_into();
        let count = chunk.length() as usize;
        if count > limit - bytes.len() {
            let _ = reader.cancel();
            return Err(Failure(413, "ITEM_TOO_LARGE"));
        }
        let start = bytes.len();
        bytes.resize(start + count, 0);
        chunk.copy_to(&mut bytes[start..]);
    }
    Ok(bytes)
}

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
