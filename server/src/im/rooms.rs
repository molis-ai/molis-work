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

/// The room, if its project is shared, and the account Auth admitted to its team. Writes pass the member's guard and
/// `access::project_guard` into their own transaction, so both still hold when they commit.
pub(super) async fn authorized(
    auth: &Credentials,
    db: &D1Database,
    user: &User,
    id: &str,
    write: bool,
) -> ApiResult<(Value, access::Member)> {
    let row=db.prepare(format!("SELECT {ROOM} FROM im_rooms r WHERE id=? AND EXISTS(SELECT 1 FROM im_project_shares a WHERE a.tenant_id=r.tenant_id AND a.project_id=r.project_id)"))
        .bind(&[id.into()])?.first::<Value>(None).await?.ok_or(Failure(403,"FORBIDDEN"))?;
    let member = access::team(
        auth,
        db,
        user,
        row["tenantId"]
            .as_str()
            .ok_or(Failure(503, "INVALID_STORAGE"))?,
        write,
    )
    .await?;
    Ok((row, member))
}
pub(super) async fn ensure(
    auth: &Credentials,
    db: &D1Database,
    user: &User,
    v: &Value,
) -> ApiResult<Response> {
    let tenant = string(v, "tenantId", 500)?;
    let project = string(v, "projectId", 500)?;
    let member = access::team(auth, db, user, tenant, true).await?;
    let args = [tenant.into(), project.into(), (&user.id).into()];
    let set=db.batch(vec![
        member.guard(db)?,
        db.prepare("INSERT INTO im_rooms(id,tenant_id,project_id,title,created_by,created_at,updated_at) SELECT lower(hex(randomblob(16))),?1,?2,title,?3,unixepoch(),unixepoch() FROM im_project_shares WHERE tenant_id=?1 AND project_id=?2 ON CONFLICT(tenant_id,project_id) DO NOTHING").bind(&args)?,
        db.prepare(format!("SELECT {ROOM} FROM im_rooms WHERE tenant_id=?1 AND project_id=?2 AND EXISTS(SELECT 1 FROM im_project_shares WHERE tenant_id=?1 AND project_id=?2)")).bind(&args[..2])?
    ]).await.map_err(access::transaction_error)?;
    let room = rows(&set[2])?.pop().ok_or(Failure(403, "FORBIDDEN"))?;
    Ok(Response::from_json(&room)?)
}
