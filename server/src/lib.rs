mod admission;
mod auth;
mod digest;
mod error;
mod http;
mod im;
pub(crate) mod sync;
mod validation;
mod write_mode;

pub use sync::scheduled;
use worker::*;

pub async fn fetch(req: Request, env: Env) -> Result<Response> {
    let mut trace = http::Trace::new();
    let (result, api, cache) = if req.path().starts_with("/v1/im/") {
        (
            im::handle(req, env, &mut trace).await,
            "im",
            "private, no-store",
        )
    } else {
        (sync::handle(req, env, &mut trace).await, "sync", "no-store")
    };
    trace.finish(api, &result);
    http::response(result, cache)
}
