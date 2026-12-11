use super::{change_store, protocol::event, quota};
use crate::error::{ApiResult, Failure};
use serde_json::{Value, json};
use wasm_bindgen::JsValue;
use worker::D1Database;

pub(super) const MAX_PAGE_EVENTS: usize = 20;
pub(super) const MAX_PAGE_BYTES: usize = 2 * 1024 * 1024;

pub(crate) async fn page(
    db: &D1Database,
    space: &str,
    namespace: &str,
    after: i64,
) -> ApiResult<Value> {
    let rows = change_store::prepare_page(db, space, namespace, after)?
        .all()
        .await?
        .results()?;
    encode_page(&change_store::selected_rows(rows)?)
}

/// A point read of the selected collection, independent of history retention and the reader's cursor.
pub(super) async fn current(
    db: &D1Database,
    space: &str,
    namespace: &str,
    key: &str,
) -> ApiResult<Value> {
    let row = db.prepare("WITH selected AS (
        SELECT 1 FROM sync_policy p, json_each(p.namespaces) n
        WHERE p.space=?1 AND n.value=?2 LIMIT 1
    ) SELECT h.revision AS head_revision,e.revision,e.operation,e.key,e.base,e.value,e.attachments
      FROM selected LEFT JOIN sync_heads h ON h.space=?1 AND h.namespace=?2 AND h.key=?3
      LEFT JOIN sync_events e ON e.revision=h.revision AND e.space=h.space AND e.namespace=h.namespace AND e.key=h.key")
        .bind(&[JsValue::from_str(space), namespace.into(), key.into()])?
        .first::<Value>(None).await?.ok_or(Failure(403, "COLLECTION_DISABLED"))?;
    let value = if row["head_revision"].is_null() {
        Value::Null
    } else {
        if row["revision"].is_null() {
            return Err(Failure(503, "INVALID_STORAGE"));
        }
        event(&row)?
    };
    Ok(json!({"spaceId":space,"namespace":namespace,"key":key,"event":value}))
}

/// Opt-in post-write read from the caller's consumed cursor. Concurrent operations
/// between that cursor and the receipt must still pass through normal owner admission.
pub(super) async fn followup(
    limit: i64,
    db: &D1Database,
    space: &str,
    namespace: &str,
    after: i64,
) -> ApiResult<Value> {
    let batch = db
        .batch(vec![
            change_store::prepare_page(db, space, namespace, after)?,
            db.prepare(quota::READ).bind(&[space.into()])?,
        ])
        .await?;
    let [rows, usage] = batch.as_slice() else {
        return Err(Failure(503, "INVALID_STORAGE"));
    };
    let page = encode_page(&change_store::selected_rows(rows.results()?)?)?;
    let quota = quota::decode(usage.results::<Value>()?.first(), limit)?;
    Ok(json!({"after":after,"page":page,"quota":quota}))
}

fn encode_page(rows: &[Value]) -> ApiResult<Value> {
    let mut bytes = br#"{"events":[],"more":false}"#.len();
    let mut events = Vec::new();
    for row in rows {
        if row["value"].is_null() {
            break;
        }
        let item = event(row)?;
        let item_bytes = serde_json::to_vec(&item)?.len() + usize::from(!events.is_empty());
        if !events.is_empty() && bytes + item_bytes > MAX_PAGE_BYTES {
            break;
        }
        bytes += item_bytes;
        events.push(item);
    }
    let more = events.len() < rows.len();
    Ok(json!({"events":events,"more":more}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tombstone_is_an_event_and_sql_null_is_the_next_page_sentinel() {
        let row = json!({"operation":"op","key":"k","base":1,"value":"null","attachments":"[]","revision":2});
        let event = json!({"operationId":"op","key":"k","base":1,"value":null,"attachments":[],"revision":2});
        assert_eq!(
            encode_page(std::slice::from_ref(&row)).unwrap(),
            json!({"events":[event],"more":false})
        );
        assert_eq!(
            encode_page(&[row, json!({"value":null})]).unwrap(),
            json!({"events":[event],"more":true})
        );
    }
}
