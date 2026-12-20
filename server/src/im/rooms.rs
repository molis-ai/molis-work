use super::messages::{MESSAGE, messages, number, rows};
use super::*;

pub(super) const ROOM: &str =
    "id,tenant_id AS tenantId,project_id AS projectId,title,last_sequence AS lastSequence";
pub(super) async fn bootstrap(db: &D1Database, room: &str, user: &User) -> ApiResult<Value> {
    let results=db.batch(vec![
        db.prepare(format!("SELECT {ROOM} FROM im_rooms WHERE id=?")).bind(&[room.into()])?,
        db.prepare("SELECT id,title,source_message_id AS sourceMessageId,created_at AS createdAt FROM im_threads WHERE room_id=? ORDER BY updated_at DESC,id DESC").bind(&[room.into()])?,
        db.prepare(format!("SELECT {MESSAGE} FROM im_messages WHERE room_id=? AND thread_id IS NULL ORDER BY sequence DESC LIMIT 50")).bind(&[room.into()])?,
        db.prepare("SELECT target,sequence FROM im_read_positions WHERE user_id=? AND room_id=?").bind(&[(&user.id).into(),room.into()])?
    ]).await?;
    Ok(
        json!({"room":rows(&results[0])?.pop(),"threads":rows(&results[1])?,"messages":messages(rows(&results[2])?)?,"reads":rows(&results[3])?}),
    )
}
/// Messages whose body or topic title holds `q`, newest first, `limit` at a time (as `messages` pages). A page that stops
/// short of the end says where the next starts: `nextBeforeSequence`, passed back as `beforeSequence`; null on the last.
pub(super) async fn search(db: &D1Database, room: &str, url: &Url) -> ApiResult<Value> {
    let query = url
        .query_pairs()
        .find(|(key, _)| key == "q")
        .map(|(_, v)| v.into_owned())
        .filter(|s| !s.trim().is_empty())
        .ok_or(Failure(400, "INVALID_QUERY"))?;
    let before = number(url, "beforeSequence", 9_007_199_254_740_991)?;
    // A page, not a total: at most 100 rows a page as `messages` reads them; the rest comes by `nextBeforeSequence`.
    let size = number(url, "limit", 50)?.clamp(1, 100);
    let found=db.prepare(format!("SELECT {MESSAGE} FROM im_messages WHERE room_id=? AND sequence<? AND (instr(lower(body),lower(?))>0 OR thread_id IN (SELECT id FROM im_threads WHERE room_id=? AND instr(lower(title),lower(?))>0)) ORDER BY sequence DESC LIMIT ?"))
        .bind(&[room.into(),(before as f64).into(),(&query).into(),room.into(),(&query).into(),((size + 1) as f64).into()])?.all().await?;
    let mut page = messages(rows(&found)?)?;
    let more = page.len() as i64 > size;
    page.truncate(size as usize);
    let next = if more {
        page.last().map(|m| m["sequence"].clone())
    } else {
        None
    };
    Ok(json!({"messages":page,"nextBeforeSequence":next}))
}

/// Use the persisted owner of the room. An explicit share can never turn into a catalog room.
pub(super) async fn authorized(
    env: &Env,
    auth: &Credentials,
    db: &D1Database,
    user: &User,
    id: &str,
    capability: &str,
) -> ApiResult<(Value, access::Member)> {
    let row = db
        .prepare(format!(
            "SELECT {ROOM},catalog_space FROM im_rooms WHERE id=?"
        ))
        .bind(&[id.into()])?
        .first::<Value>(None)
        .await?
        .ok_or(Failure(403, "FORBIDDEN"))?;
    let tenant = row["tenantId"]
        .as_str()
        .ok_or(Failure(503, "INVALID_STORAGE"))?;
    let project = row["projectId"]
        .as_str()
        .ok_or(Failure(503, "INVALID_STORAGE"))?;
    let member = if row["catalog_space"].is_null() {
        require(capability != access::MANAGE, 403, "FORBIDDEN")?;
        access::team(auth, db, user, tenant, capability != access::READ).await?
    } else {
        access::catalog_member(env, auth, user, tenant, capability).await?
    };
    require(
        row["catalog_space"].as_str() == member.catalog_space.as_deref(),
        403,
        "FORBIDDEN",
    )?;
    let args = access::project_args(tenant, project, member.catalog_space.as_deref());
    let visible = db
        .prepare(access::PROJECT)
        .bind(&args)?
        .first::<Value>(None)
        .await?;
    require(visible.is_some(), 403, "FORBIDDEN")?;
    Ok((row, member))
}

pub(super) async fn ensure(
    env: &Env,
    auth: &Credentials,
    db: &D1Database,
    user: &User,
    v: &Value,
) -> ApiResult<Response> {
    let tenant = string(v, "tenantId", 500)?;
    let project = string(v, "projectId", 500)?;
    let owner = db
        .prepare("SELECT catalog_space FROM im_rooms WHERE tenant_id=?1 AND project_id=?2")
        .bind(&[tenant.into(), project.into()])?
        .first::<Value>(None)
        .await?;
    let catalog = match &owner {
        Some(row) => !row["catalog_space"].is_null(),
        None => {
            let shared = db
                .prepare("SELECT 1 FROM im_project_shares WHERE tenant_id=? AND project_id=?")
                .bind(&[tenant.into(), project.into()])?
                .first::<Value>(None)
                .await?;
            let space = crate::sync::team_space_id(auth, tenant)?;
            shared.is_none()
                && db
                    .prepare(access::PROJECT)
                    .bind(&access::project_args(tenant, project, Some(&space)))?
                    .first::<Value>(None)
                    .await?
                    .is_some()
        }
    };
    let member = if catalog {
        access::catalog_member(env, auth, user, tenant, access::READ).await?
    } else {
        access::team(auth, db, user, tenant, false).await?
    };
    let args = access::project_args(tenant, project, member.catalog_space.as_deref());
    let read_sql = format!(
        "SELECT {ROOM} FROM im_rooms WHERE tenant_id=?1 AND project_id=?2
        AND catalog_space IS ?3 AND EXISTS ({})",
        access::PROJECT
    );
    let read = || db.prepare(&read_sql).bind(&args);
    if let Some(room) = read()?.first::<Value>(None).await? {
        member.access.verify(db).await?;
        return Ok(Response::from_json(&room)?);
    }
    // Opening a discussion can read an existing room. Allocating one is a write.
    let member = if catalog {
        access::catalog_member(env, auth, user, tenant, access::POST).await?
    } else {
        write_mode::require_write(env)?;
        access::team(auth, db, user, tenant, true).await?
    };
    let mut insert_args = args.to_vec();
    insert_args.push(user.id.as_str().into());
    let sets = db.batch(vec![
        member.guard(db)?,
        db.prepare(format!("INSERT INTO im_rooms(id,tenant_id,project_id,catalog_space,title,created_by,created_at,updated_at)
            SELECT lower(hex(randomblob(16))),?1,?2,?3,title,?4,unixepoch(),unixepoch() FROM ({}) WHERE true LIMIT 1
            ON CONFLICT(tenant_id,project_id) DO NOTHING", access::PROJECT)).bind(&insert_args)?,
        read()?,
    ]).await.map_err(access::transaction_error)?;
    let room = rows(&sets[2])?.pop().ok_or(Failure(403, "FORBIDDEN"))?;
    Ok(Response::from_json(&room)?)
}
