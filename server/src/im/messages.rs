use super::*;
use wasm_bindgen::JsValue;

pub(super) const MESSAGE: &str = "sequence,id,room_id AS roomId,thread_id AS threadId,author_user_id AS authorUserId,author_display_name AS authorDisplayName,body,quote_id AS quoteId,shared_message_id AS sharedMessageId,json(subjects_json) AS subjects,client_id AS clientId,created_at AS createdAt";

pub(super) fn messages(mut rows: Vec<Value>) -> ApiResult<Vec<Value>> {
    for row in &mut rows {
        row["subjects"] = serde_json::from_str(
            row["subjects"]
                .as_str()
                .ok_or(Failure(503, "INVALID_STORAGE"))?,
        )?;
    }
    Ok(rows)
}
pub(super) fn rows(set: &D1Result) -> ApiResult<Vec<Value>> {
    Ok(set.results::<Value>()?)
}

pub(super) fn number(url: &Url, name: &str, default: i64) -> ApiResult<i64> {
    let Some((_, value)) = url.query_pairs().find(|(key, _)| key == name) else {
        return Ok(default);
    };
    value
        .parse::<i64>()
        .ok()
        .filter(|n| *n >= 0)
        .ok_or(Failure(400, "INVALID_CURSOR"))
}
pub(super) async fn list(db: &D1Database, room: &str, url: &Url) -> ApiResult<Value> {
    let thread = url
        .query_pairs()
        .find(|(key, _)| key == "threadId")
        .map(|(_, v)| v.into_owned());
    let result=db.prepare(format!("SELECT {MESSAGE} FROM im_messages WHERE room_id=? AND thread_id IS ? AND sequence < ? ORDER BY sequence DESC LIMIT ?"))
        .bind(&[room.into(),thread.map(JsValue::from).unwrap_or(JsValue::NULL),(number(url,"beforeSequence",9_007_199_254_740_991)? as f64).into(),(number(url,"limit",50)?.clamp(1,100) as f64).into()])?.all().await?;
    Ok(json!({"messages":messages(rows(&result)?)?}))
}
pub(super) async fn changes(db: &D1Database, room: &Value, req: &Request) -> ApiResult<Response> {
    let url = req.url()?;
    let after = number(&url, "afterSequence", 0)?;
    let id = room["id"].as_str().ok_or(Failure(503, "INVALID_STORAGE"))?;
    let head = room["lastSequence"]
        .as_i64()
        .ok_or(Failure(503, "INVALID_STORAGE"))?;
    let etag = format!("\"s{head}\"");
    let mut response = if after == head
        && req.headers().get("If-None-Match")?.as_deref() == Some(etag.as_str())
    {
        Response::empty()?.with_status(304)
    } else {
        let result=db.prepare(format!("SELECT {MESSAGE}, (SELECT json_object('id',t.id,'title',t.title,'sourceMessageId',t.source_message_id,'createdAt',t.created_at) FROM im_threads t WHERE t.id=im_messages.thread_id) AS thread FROM im_messages WHERE room_id=? AND sequence>? AND sequence<=? ORDER BY sequence LIMIT ?"))
            .bind(&[id.into(),(after as f64).into(),(head as f64).into(),(number(&url,"limit",50)?.clamp(1,100) as f64).into()])?.all().await?;
        let mut page = messages(rows(&result)?)?;
        let mut threads = std::collections::BTreeMap::new();
        for message in &mut page {
            if let Some(raw) = message
                .as_object_mut()
                .and_then(|o| o.remove("thread"))
                .and_then(|v| v.as_str().map(str::to_owned))
            {
                threads.insert(
                    message["threadId"].to_string(),
                    serde_json::from_str::<Value>(&raw)?,
                );
            }
        }
        Response::from_json(
            &json!({"messages":page,"threads":threads.into_values().collect::<Vec<_>>(),"afterSequence":page.last().map(|v|&v["sequence"]).cloned().unwrap_or(json!(after)),"lastSequence":head}),
        )?
    };
    response.headers_mut().set("ETag", &etag)?;
    Ok(response)
}

/// Advance the cursor so a reader replaces the cached message with its redaction.
pub(super) async fn retract(
    db: &D1Database,
    mut batch: Vec<D1PreparedStatement>,
    room: &str,
    input: &Value,
) -> ApiResult<Value> {
    let id = string(input, "messageId", 500)?;
    batch.push(db.prepare("UPDATE im_messages SET body='…',subjects_json='[]',quote_id=NULL,shared_message_id=NULL,
        sequence=(SELECT MAX(sequence)+1 FROM im_messages) WHERE room_id=?1 AND id=?2")
        .bind(&[room.into(), id.into()])?);
    batch.push(db.prepare("UPDATE im_rooms SET last_sequence=(SELECT MAX(sequence) FROM im_messages WHERE room_id=?1)
        WHERE id=?1 AND EXISTS(SELECT 1 FROM im_messages WHERE room_id=?1 AND id=?2)").bind(&[room.into(),id.into()])?);
    batch.push(
        db.prepare("SELECT id FROM im_messages WHERE room_id=?1 AND id=?2")
            .bind(&[room.into(), id.into()])?,
    );
    let mut result = db.batch(batch).await.map_err(access::transaction_error)?;
    rows(&result.pop().ok_or(Failure(503, "IM_UNAVAILABLE"))?)?
        .pop()
        .ok_or(Failure(404, "NOT_FOUND"))
}
