use super::protocol::event;
use crate::error::ApiResult;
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
    let rows = super::change_store::page(db, space, namespace, after).await?;
    encode_page(&rows)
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
