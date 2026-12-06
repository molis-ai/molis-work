use super::{change_store, protocol::event, quota};
use crate::error::{ApiResult, Failure};
use serde_json::{Value, json};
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

/// Opt-in post-write read from the caller's consumed cursor. Concurrent operations
/// between that cursor and the receipt must still pass through normal owner admission.
pub(super) async fn followup(
    db: &D1Database,
    space: &str,
    namespace: &str,
    after: i64,
    limit: i64,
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
