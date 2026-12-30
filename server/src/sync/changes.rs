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
    team: Option<&super::Team>,
) -> ApiResult<Value> {
    let rows = change_store::prepare_page(
        db,
        space,
        namespace,
        after,
        super::projects::visible(team, db).await?,
    )?
    .all()
    .await?
    .results()?;
    encode_page(&change_store::selected_rows(rows)?)
}

/// Read the selected catalog head in the same snapshot as its selection.
pub(super) async fn current(
    db: &D1Database,
    space: &str,
    namespace: &str,
    key: &str,
) -> ApiResult<Value> {
    let row = db.prepare("SELECT h.revision AS head_revision,CASE WHEN e.value='null' THEN h.purged_at ELSE NULL END AS purged_at,e.revision,e.operation,e.key,e.base,e.value,e.attachments
         FROM sync_policy p
         LEFT JOIN sync_heads h ON h.space=p.space AND h.namespace=?2 AND h.key=?3
         LEFT JOIN sync_events e ON e.revision=h.revision AND e.space=h.space AND e.namespace=h.namespace AND e.key=h.key
         WHERE p.space=?1 AND EXISTS(SELECT 1 FROM json_each(p.namespaces) n WHERE n.value=?2)")
        .bind(&[space.into(), namespace.into(), key.into()])?
        .first::<Value>(None).await?.ok_or(Failure(403, "COLLECTION_DISABLED"))?;
    let current = if row["head_revision"].is_null() || row["revision"].is_null() {
        Value::Null
    } else {
        event(&row)?
    };
    Ok(json!({"spaceId":space,"namespace":namespace,"key":key,"event":current}))
}

/// Opt-in post-write read from the caller's consumed cursor. Concurrent operations
/// between that cursor and the receipt must still pass through normal owner admission.
pub(super) async fn followup(
    db: &D1Database,
    space: &str,
    namespace: &str,
    after: i64,
    team: Option<&super::Team>,
    limit: i64,
) -> ApiResult<Value> {
    let batch = db
        .batch(vec![
            change_store::prepare_page(
                db,
                space,
                namespace,
                after,
                super::projects::visible(team, db).await?,
            )?,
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

    #[test]
    fn server_purged_at_emits_only_for_purged_tombstones() {
        let purged = json!({"operation":"op","key":"k","base":1,"value":"null","attachments":"[]","revision":2,"purged_at":1_766_000_000_000_i64});
        assert_eq!(
            encode_page(std::slice::from_ref(&purged)).unwrap(),
            json!({"events":[{"operationId":"op","key":"k","base":1,"value":null,"attachments":[],"revision":2,"server_purged_at":1_766_000_000_000_i64}],"more":false})
        );
        let non_tombstone = json!({"operation":"op","key":"k","base":0,"value":"{\"ok\":true}","attachments":"[]","revision":1,"purged_at":1_766_000_000_000_i64});
        assert_eq!(
            encode_page(std::slice::from_ref(&non_tombstone)).unwrap(),
            json!({"events":[{"operationId":"op","key":"k","base":0,"value":{"ok":true},"attachments":[],"revision":1}],"more":false})
        );
        let zero_ts = json!({"operation":"op","key":"k","base":1,"value":"null","attachments":"[]","revision":2,"purged_at":0});
        assert_eq!(
            encode_page(std::slice::from_ref(&zero_ts)).unwrap(),
            json!({"events":[{"operationId":"op","key":"k","base":1,"value":null,"attachments":[],"revision":2}],"more":false})
        );
    }
}
