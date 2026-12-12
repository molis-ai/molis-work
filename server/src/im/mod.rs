mod access;
mod messages;
mod reads;
mod rooms;
mod routes;
mod shares;
mod threads;

use crate::auth::{Credentials, User};
use crate::error::{ApiResult, Failure, require};
use crate::validation::{integer, string};
use crate::{admission, write_mode};
use serde_json::{Value, json};
use worker::*;

pub(crate) use routes::handle;

fn title(input: &Value) -> ApiResult<&str> {
    input["title"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or(Failure(400, "INVALID_FIELD"))
}
