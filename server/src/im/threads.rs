use super::messages::{MESSAGE, messages, rows};
use super::*;
use wasm_bindgen::JsValue;

fn optional_id(v: &Value, key: &str) -> ApiResult<JsValue> {
    match &v[key] {
        Value::Null => Ok(JsValue::NULL),
        Value::String(s) if !s.is_empty() => Ok(s.into()),
        _ => Err(Failure(400, "INVALID_FIELD")),
    }
}
// Thread and message IDs are derived from the authenticated idempotency scope.
// The INSERT statements use the same key so a lost response can be replayed safely.
pub(super) async fn send(
    db: &D1Database,
    mut batch: Vec<D1PreparedStatement>,
    room: &str,
    user: &User,
    v: &Value,
    new_thread: bool,
) -> ApiResult<Value> {
    let key = string(v, "clientId", 500)?;
    let body = v["body"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or(Failure(400, "INVALID_BODY"))?;
    let digest =
        crate::digest::checksum(json!([room, user.id, key]).to_string().as_bytes()).await?;
    let id = format!("m{digest}");
    let thread = if new_thread {
        let title = title(v)?;
        let thread = format!("t{digest}");
        batch.push(db.prepare("INSERT INTO im_threads(id,room_id,title,source_message_id,created_by,created_at,updated_at) SELECT ?1,?2,?3,?4,?5,unixepoch(),unixepoch() WHERE (?4 IS NULL OR EXISTS(SELECT 1 FROM im_messages WHERE id=?4 AND room_id=?2)) AND NOT EXISTS(SELECT 1 FROM im_messages WHERE id=?6) ON CONFLICT(id) DO NOTHING")
            .bind(&[(&thread).into(),room.into(),title.into(),optional_id(v,"sourceMessageId")?,(&user.id).into(),(&id).into()])?);
        JsValue::from(thread)
    } else {
        optional_id(v, "threadId")?
    };
    let subjects = v.get("subjects").cloned().unwrap_or_else(|| json!([]));
    require(subjects.is_array(), 400, "INVALID_SUBJECTS")?;
    batch.push(db.prepare("INSERT INTO im_messages(id,room_id,thread_id,author_user_id,author_display_name,body,quote_id,shared_message_id,subjects_json,client_id,created_at)
        SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,unixepoch()
        WHERE (?3 IS NULL OR EXISTS(SELECT 1 FROM im_threads WHERE id=?3 AND room_id=?2))
        AND (?7 IS NULL OR EXISTS(SELECT 1 FROM im_messages WHERE id=?7 AND room_id=?2))
        AND (?8 IS NULL OR EXISTS(SELECT 1 FROM im_messages WHERE id=?8 AND room_id=?2))
        ON CONFLICT(room_id,author_user_id,client_id) DO NOTHING")
        .bind(&[(&id).into(),room.into(),thread,(&user.id).into(),(&user.name).into(),body.into(),optional_id(v,"quoteId")?,optional_id(v,"sharedMessageId")?,subjects.to_string().into(),key.into()])?);
    // Roll back both inserts if a reference was outside the room. An empty
    // INSERT SELECT by itself would otherwise commit an orphan thread.
    batch.push(db.prepare("INSERT INTO im_transaction_guards(invalid_reference) SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM im_messages WHERE id=?)").bind(&[(&id).into()])?);
    batch.push(db.prepare("UPDATE im_rooms SET last_sequence=MAX(last_sequence+1,(SELECT sequence FROM im_messages WHERE id=?2)),updated_at=unixepoch() WHERE id=?1 AND EXISTS(SELECT 1 FROM im_messages WHERE id=?2 AND change_sequence=0)").bind(&[room.into(),(&id).into()])?);
    batch.push(db.prepare("UPDATE im_messages SET change_sequence=(SELECT last_sequence FROM im_rooms WHERE id=?1) WHERE id=?2 AND change_sequence=0").bind(&[room.into(),(&id).into()])?);
    batch.push(
        db.prepare(format!("SELECT {MESSAGE} FROM im_messages WHERE id=?"))
            .bind(&[(&id).into()])?,
    );
    let results = db.batch(batch).await.map_err(access::transaction_error)?;
    let message = messages(rows(results.last().ok_or(Failure(503, "IM_UNAVAILABLE"))?)?)?
        .pop()
        .ok_or(Failure(503, "IM_UNAVAILABLE"))?;
    Ok(json!({"message":message,"threadId":message["threadId"]}))
}
