use crate::digest::checksum;
use crate::error::{ApiResult, Failure};
use worker::{Env, Request};

pub(crate) async fn ip(req: &Request, env: &Env, missing: &str) -> ApiResult<()> {
    let ip = req
        .headers()
        .get("CF-Connecting-IP")?
        .unwrap_or_else(|| missing.to_owned());
    let digest = checksum(ip.as_bytes()).await?;
    admit(env, &format!("ip:{digest}")).await
}

pub(crate) async fn account(env: &Env, space: &str) -> ApiResult<()> {
    admit(env, &format!("account:{space}")).await
}

/// Edge admission has no D1 write. Keys contain a verified space ID or a digest of the client IP.
async fn admit(env: &Env, bucket: &str) -> ApiResult<()> {
    if !env
        .rate_limiter("SYNC_RATE_LIMIT")?
        .limit(bucket.to_owned())
        .await?
        .success
    {
        return Err(Failure(429, "SYNC_RATE_LIMITED"));
    }
    Ok(())
}
