use super::protocol::{ApiResult, Failure, require};
use crate::auth::{Credentials, space_id};
use sha2::{Digest, Sha256};
use worker::*;

pub(crate) async fn identity(req: &Request, env: &Env) -> ApiResult<String> {
    let credentials = Credentials::from_request(req, env)?;
    let origin = credentials.origin.as_str();
    let application = credentials.application.as_str();
    let authorization = credentials.bearer();
    let signed_reads = env
        .var("SYNC_READ_AUTH")
        .ok()
        .map(|value| value.to_string());
    require(
        signed_reads
            .as_deref()
            .is_none_or(|mode| matches!(mode, "live" | "signed")),
        503,
        "INVALID_AUTH_CONFIG",
    )?;
    // Only polling and incremental reads use a 30-second proof. History, file reads and mutations
    // still check live Auth state. Request bodies cannot pick an account or reuse a proof.
    if signed_reads.as_deref() == Some("signed")
        && req.method() == Method::Get
        && matches!(req.path().as_str(), "/v1/round" | "/v1/changes")
    {
        let token_hash = hex::encode(Sha256::digest(&authorization.as_bytes()[7..]));
        let user = super::signed_identity::sync_read_identity(
            origin,
            application,
            authorization,
            &token_hash,
        )
        .await
        .map_err(|_| Failure(503, "SYNC_AUTH_UNAVAILABLE"))?
        .as_string()
        .ok_or(Failure(401, "UNAUTHORIZED"))?;
        return space_id(origin, application, &user);
    }
    let user = credentials
        .user("/api/v2/users/me", "SYNC_AUTH_UNAVAILABLE")
        .await?;
    space_id(origin, application, &user.id)
}
