mod access;
mod billing;
mod blob_store;
mod blobs;
mod change_store;
mod changes;
mod history;
mod identity;
pub(crate) mod lifecycle;
mod maintenance;
mod mutation;
mod policy;
mod policy_store;
pub(crate) mod projects;
mod protocol;
mod quota;
mod realtime;
mod retention;
mod retention_policy;
mod round;
mod routes;
mod schema;
mod signed_identity;
pub(crate) mod team;
mod team_assets;
mod workbench;
pub(crate) use team::{Team, team_space_id};

/// D1 may put the trigger message on either the exception or its cause. A binding
/// in another JS realm can also return an exception without a local Error prototype.
pub(crate) fn d1_message(error: &worker::Error) -> String {
    use wasm_bindgen::JsValue;
    use worker::js_sys::Reflect;
    let value: &JsValue = match error {
        worker::Error::D1(err) => err.as_ref(),
        worker::Error::Internal(value) => value,
        _ => return error.to_string(),
    };
    let message = |v: &JsValue| {
        v.as_string()
            .or_else(|| Reflect::get(v, &"message".into()).ok()?.as_string())
            .unwrap_or_default()
    };
    let cause = Reflect::get(value, &"cause".into())
        .ok()
        .map(|v| message(&v))
        .unwrap_or_default();
    format!("{} {}", message(value), cause)
}

use crate::error::{ApiResult, Failure};
use crate::{http::Trace, write_mode};
use worker::*;

pub(crate) async fn handle(req: Request, env: Env, trace: &mut Trace) -> ApiResult<Response> {
    let result = routes::dispatch(req, env, trace).await;
    if matches!(
        result,
        Err(Failure(
            _,
            "SYNC_UNAVAILABLE" | "INVALID_STORAGE" | "SYNC_SCHEMA_MISMATCH"
        ))
    ) {
        schema::invalidate();
    }
    result
}

/// Run one bounded maintenance pass using the configured write mode.
pub async fn scheduled(env: Env) {
    match write_mode::writable(&env) {
        Ok(false) => return,
        Err(_) => {
            console_error!("sync.invalid_write_mode");
            return;
        }
        Ok(true) => {}
    }
    if workbench::sweep(&env).await.is_err() {
        console_error!("sync.workbench_reconciliation_failed");
    }
    if maintenance::sweep(&env, None, None).await.is_err() {
        console_error!("sync.maintenance_failed");
    }
}
