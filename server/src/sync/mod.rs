mod access;
mod blob_store;
mod blobs;
mod change_store;
mod changes;
mod history;
mod identity;
mod maintenance;
mod mutation;
mod policy;
mod policy_store;
mod protocol;
mod quota;
mod retention;
mod round;
mod routes;
mod schema;
mod signed_identity;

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
    if maintenance::sweep(&env, None).await.is_err() {
        console_error!("sync.maintenance_failed");
    }
}
