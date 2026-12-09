use super::*;

/// Discussion writes share the sync batch envelope's 2 MiB request bound.
const BODY_BYTES: usize = 2 * 1024 * 1024;

pub(crate) async fn handle(
    mut req: Request,
    env: Env,
    trace: &mut crate::http::Trace,
) -> ApiResult<Response> {
    let url = req.url()?;
    trace.enter("ip");
    admission::ip(&req, &env, "").await?;
    trace.enter("auth");
    let auth = Credentials::from_request(&req, &env)?;
    let user = auth.user("/api/v1/users/me", "IM_AUTH_UNAVAILABLE").await?;
    let account = crate::auth::space_id(&auth.origin, &auth.application, &user.id)?;
    trace.enter("account");
    admission::account(&env, &account).await?;
    trace.enter("input");
    let db = env.d1("DB")?;
    let method = req.method();
    let write = method == Method::Post;
    let input: Value = if write {
        serde_json::from_slice(&crate::http::bounded_body(&mut req, BODY_BYTES).await?)
            .map_err(|_| Failure(400, "INVALID_JSON"))?
    } else {
        Value::Null
    };
    if matches!(url.path(), "/v1/im/shares" | "/v1/im/shares/revoke") {
        trace.enter("shares");
        return shares::handle(&env, &auth, &db, &user, method, &url, &input).await;
    }
    let route = url
        .path()
        .strip_prefix("/v1/im/rooms/")
        .ok_or(Failure(404, "NOT_FOUND"))?;
    if route == "ensure" && write {
        trace.enter("room.ensure");
        return rooms::ensure(&env, &auth, &db, &user, &input).await;
    }
    let (id, action) = route.split_once('/').ok_or(Failure(404, "NOT_FOUND"))?;
    trace.enter("room.access");
    let capability = match (&method, action) {
        (Method::Get, "bootstrap" | "changes" | "messages" | "search") => access::READ,
        (Method::Post, "messages" | "threads" | "read") => access::POST,
        (Method::Post, "archive" | "retract") => access::MANAGE,
        _ => return Err(Failure(404, "NOT_FOUND")),
    };
    let (room, space) = rooms::authorized(&env, &auth, &db, id, capability).await?;
    let guard = || access::project_guard(&db, &room, &space);
    trace.enter("room.operation");
    let value = match (method, action) {
        (Method::Get, "bootstrap") => rooms::bootstrap(&db, id, &user).await?,
        (Method::Get, "changes") => return messages::changes(&db, &room, &req).await,
        (Method::Get, "messages") => messages::list(&db, id, &url).await?,
        (Method::Get, "search") => rooms::search(&db, id, &url).await?,
        (Method::Post, "messages" | "threads") => {
            threads::send(&db, guard()?, id, &user, &input, action == "threads").await?
        }
        (Method::Post, "read") => reads::advance(&db, guard()?, id, &user, &input).await?,
        (Method::Post, "archive") => {
            db.batch(vec![
                guard()?,
                db.prepare("INSERT OR IGNORE INTO im_archived_rooms(room_id) VALUES(?)")
                    .bind(&[id.into()])?,
            ])
            .await
            .map_err(access::transaction_error)?;
            json!({"archived":true})
        }
        (Method::Post, "retract") => messages::retract(&db, guard()?, id, &input).await?,
        _ => return Err(Failure(404, "NOT_FOUND")),
    };
    Ok(Response::from_json(&value)?)
}
