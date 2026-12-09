use super::messages::{MESSAGE, messages, rows};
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
pub(super) async fn search(db: &D1Database, room: &str, url: &Url) -> ApiResult<Value> {
    let query = url
        .query_pairs()
        .find(|(key, _)| key == "q")
        .map(|(_, v)| v.into_owned())
        .filter(|s| !s.trim().is_empty())
        .ok_or(Failure(400, "INVALID_QUERY"))?;
    let sets=db.batch(vec![db.prepare(format!("SELECT {MESSAGE} FROM im_messages WHERE room_id=? AND instr(lower(body),lower(?))>0 ORDER BY sequence DESC LIMIT 100")).bind(&[room.into(),(&query).into()])?,
        db.prepare("SELECT id,title FROM im_threads WHERE room_id=? AND instr(lower(title),lower(?))>0 ORDER BY updated_at DESC,id DESC LIMIT 100").bind(&[room.into(),query.into()])?]).await?;
    Ok(json!({"messages":messages(rows(&sets[0])?)?,"threads":rows(&sets[1])?}))
}

pub(super) async fn authorized(
    env: &Env,
    auth: &Credentials,
    db: &D1Database,
    id: &str,
    capability: &str,
) -> ApiResult<(Value, String)> {
    let row = db
        .prepare(format!("SELECT {ROOM} FROM im_rooms WHERE id=?"))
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
    let team = access::team(env, auth, tenant, capability).await?;
    let space = team.space_id(auth)?;
    db.prepare(access::PROJECT)
        .bind(&[
            tenant.into(),
            project.into(),
            (&space).into(),
            crate::sync::CATALOG.into(),
        ])?
        .first::<Value>(None)
        .await?
        .ok_or(Failure(403, "FORBIDDEN"))?;
    Ok((row, space))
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
    let team = access::team(env, auth, tenant, access::READ).await?;
    let space = team.space_id(auth)?;
    let args = [
        tenant.into(),
        project.into(),
        space.into(),
        crate::sync::CATALOG.into(),
        (&user.id).into(),
    ];
    let select = format!(
        "SELECT {ROOM} FROM im_rooms WHERE tenant_id=?1 AND project_id=?2 AND EXISTS ({})",
        access::PROJECT
    );
    let read = || db.prepare(&select).bind(&args[..4]);
    if let Some(room) = read()?.first::<Value>(None).await? {
        return Ok(Response::from_json(&room)?);
    }
    require(!team.read_only(), 409, "TEAM_SYNC_READ_ONLY")?;
    write_mode::require_write(env)?;
    let sets = db.batch(vec![
        db.prepare(format!("INSERT INTO im_rooms(id,tenant_id,project_id,title,created_by,created_at,updated_at)
            SELECT lower(hex(randomblob(16))),?1,?2,title,?5,unixepoch(),unixepoch() FROM ({}) WHERE true LIMIT 1
            ON CONFLICT(tenant_id,project_id) DO NOTHING",access::PROJECT)).bind(&args)?,
        read()?,
    ]).await?;
    let room = rows(&sets[1])?.pop().ok_or(Failure(403, "FORBIDDEN"))?;
    Ok(Response::from_json(&room)?)
}
