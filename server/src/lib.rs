mod admission;
mod auth;
mod digest;
mod error;
mod http;
mod im;
mod subscription;
pub(crate) mod sync;
mod team_access;
mod team_approvals;
mod team_memory;
mod validation;
mod write_mode;

pub use sync::scheduled;
use worker::*;

pub async fn fetch(req: Request, env: Env) -> Result<Response> {
    let mut trace = http::Trace::new();
    let (result, api, cache) = if req.path() == "/internal/subscription/lifecycle" {
        (
            subscription::console(req, env).await,
            "subscription",
            "private, no-store",
        )
    } else if req.path().starts_with("/v1/billing/") {
        (
            subscription::handle(req, env).await,
            "billing",
            "private, no-store",
        )
    } else if req.path().starts_with("/v1/im/") {
        (
            im::handle(req, env, &mut trace).await,
            "im",
            "private, no-store",
        )
    } else if req.path() == "/v1/team-memory" || req.path().starts_with("/v1/team-memory/") {
        (
            team_memory::handle(req, env, &mut trace).await,
            "team-memory",
            "private, no-store",
        )
    } else if req.path() == "/v1/team/approvals/vote" {
        (
            team_approvals::handle(req, env).await,
            "team-approval",
            "private, no-store",
        )
    } else {
        (sync::handle(req, env, &mut trace).await, "sync", "no-store")
    };
    trace.finish(api, &result);
    http::response(result, cache)
}
