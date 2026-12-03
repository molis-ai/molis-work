mod auth;
mod im;
mod sync;

pub use sync::scheduled;
use worker::*;

pub async fn fetch(req: Request, env: Env) -> Result<Response> {
    if req.path().starts_with("/v1/im/") {
        im::fetch(req, env).await
    } else {
        sync::fetch(req, env).await
    }
}
