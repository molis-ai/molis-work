use super::messages::{MESSAGE, messages, number, rows};
use super::*;
use wasm_bindgen::JsValue;

pub(super) const ROOM: &str =
    "id,tenant_id AS tenantId,project_id AS projectId,title,last_sequence AS lastSequence";
const THREADS_PAGE: usize = 100;

fn prepare_threads(
    db: &D1Database,
    room: &str,
    before: Option<(i64, &str)>,
) -> ApiResult<D1PreparedStatement> {
    let (created, id) = match before {
        Some((created, id)) => ((created as f64).into(), id.into()),
        None => (JsValue::NULL, JsValue::NULL),
    };
    Ok(db.prepare(include_str!("threads_page.sql")).bind(&[
        room.into(),
        created,
        id,
        ((THREADS_PAGE + 1) as f64).into(),
    ])?)
}

/// `createdAt:id` of the last topic of a page; topics after it are older.
fn thread_cursor(raw: &str) -> ApiResult<(i64, &str)> {
    raw.split_once(':')
        .and_then(|(created, id)| Some((created.parse::<i64>().ok()?, id)))
        .filter(|(created, id)| *created >= 0 && !id.is_empty())
        .ok_or(Failure(400, "INVALID_CURSOR"))
}

/// One page of topics, newest first, and where the next one starts (null on the last).
fn threads_page(mut page: Vec<Value>) -> (Vec<Value>, Value) {
    let more = page.len() > THREADS_PAGE;
    page.truncate(THREADS_PAGE);
    let next = page
        .last()
        .filter(|_| more)
        .map(|row| {
            json!(format!(
                "{}:{}",
                row["createdAt"],
                row["id"].as_str().unwrap_or_default()
            ))
        })
        .unwrap_or(Value::Null);
    (page, next)
}

pub(super) async fn threads(db: &D1Database, room: &str, url: &Url) -> ApiResult<Value> {
    let before = crate::http::query(url, "before");
    let rows = prepare_threads(db, room, Some(thread_cursor(&before)?))?
        .all()
        .await?;
    let (threads, next) = threads_page(rows.results()?);
    Ok(json!({"threads":threads,"nextThread":next}))
}

pub(super) async fn bootstrap(db: &D1Database, room: &str, user: &User) -> ApiResult<Value> {
    let results=db.batch(vec![
        db.prepare(format!("SELECT {ROOM} FROM im_rooms WHERE id=?")).bind(&[room.into()])?,
        prepare_threads(db, room, None)?,
        db.prepare(format!("SELECT {MESSAGE} FROM im_messages WHERE room_id=? AND thread_id IS NULL ORDER BY sequence DESC LIMIT 50")).bind(&[room.into()])?,
        db.prepare("SELECT target,sequence FROM im_read_positions WHERE user_id=? AND room_id=?").bind(&[(&user.id).into(),room.into()])?
    ]).await?;
    let (threads, next) = threads_page(rows(&results[1])?);
    Ok(
        json!({"room":rows(&results[0])?.pop(),"threads":threads,"nextThread":next,"messages":messages(rows(&results[2])?)?,"reads":rows(&results[3])?}),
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
        access::catalog_member(env, auth, user, tenant, project, capability).await?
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
        access::catalog_member(env, auth, user, tenant, project, access::READ).await?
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
        access::catalog_member(env, auth, user, tenant, project, access::POST).await?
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_full_page_of_topics_names_where_the_next_starts() {
        let row = |n: usize| json!({"id": format!("t{n}"), "createdAt": 1000 - n});
        let (page, next) = threads_page((0..=THREADS_PAGE).map(row).collect());
        assert_eq!(page.len(), THREADS_PAGE);
        assert_eq!(next, "901:t99");
        assert_eq!(thread_cursor(next.as_str().unwrap()), Ok((901, "t99")));
        let (page, next) = threads_page((0..THREADS_PAGE).map(row).collect());
        assert_eq!((page.len(), next), (THREADS_PAGE, Value::Null));
        for bad in ["", "t1", "x:t1", "-1:t1", "5:"] {
            assert_eq!(thread_cursor(bad), Err(Failure(400, "INVALID_CURSOR")));
        }
    }
}
