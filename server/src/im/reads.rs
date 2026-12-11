use super::*;
pub(super) async fn advance(
    db: &D1Database,
    room: &str,
    user: &User,
    member: &access::Member,
    v: &Value,
) -> ApiResult<Value> {
    let target = string(v, "target", 500)?;
    let thread = if target == "main" {
        None
    } else {
        Some(
            target
                .strip_prefix("thread:")
                .ok_or(Failure(400, "INVALID_TARGET"))?,
        )
    };
    let seq = integer(v, "sequence")?;
    let advance=db.prepare("INSERT INTO im_read_positions(user_id,room_id,target,sequence,updated_at) SELECT ?1,?2,?3,?4,unixepoch() WHERE (?5 IS NULL OR EXISTS(SELECT 1 FROM im_threads WHERE id=?5 AND room_id=?2)) AND (?4=0 OR EXISTS(SELECT 1 FROM im_messages WHERE room_id=?2 AND thread_id IS ?5 AND sequence=?4)) ON CONFLICT(user_id,room_id,target) DO UPDATE SET sequence=MAX(im_read_positions.sequence,excluded.sequence),updated_at=excluded.updated_at RETURNING target,sequence")
        .bind(&[(&user.id).into(),room.into(),target.into(),(seq as f64).into(),thread.map(wasm_bindgen::JsValue::from).unwrap_or(wasm_bindgen::JsValue::NULL)])?;
    let sets = db
        .batch(vec![
            member.guard(db)?,
            access::project_guard(db, room)?,
            advance,
        ])
        .await
        .map_err(access::transaction_error)?;
    let row = sets[2]
        .results::<Value>()?
        .pop()
        .ok_or(Failure(400, "INVALID_CURSOR"))?;
    Ok(row)
}
