mod access;
mod messages;
mod reads;
mod rooms;
mod routes;
mod shares;
mod threads;

use crate::auth::{Credentials, User};
use crate::sync::{
    protocol::{ApiResult, Failure, integer, require, string},
    rate_limit, write_mode,
};
use serde_json::{Value, json};
use worker::*;

pub async fn fetch(req: Request, env: Env) -> Result<Response> {
    let mut response = match routes::handle(req, env).await {
        Ok(response) => response,
        Err(Failure(status, code)) => {
            Response::from_json(&json!({"error": code}))?.with_status(status)
        }
    };
    response
        .headers_mut()
        .set("Cache-Control", "private, no-store")?;
    if matches!(response.status_code(), 429 | 503) {
        response.headers_mut().set("Retry-After", "60")?;
    }
    Ok(response)
}
