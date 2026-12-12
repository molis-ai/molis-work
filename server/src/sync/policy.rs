use crate::error::{ApiResult, Failure, require};
use crate::validation::{integer, string};
use serde_json::{Value, json};
use std::collections::HashSet;

// Same wire format as SYNC_NAMESPACE_BYTES in contracts/modules/sync-replication.
pub(super) const NAMESPACE_BYTES: usize = 2500;

pub(super) struct PolicyUpdate {
    pub revision: i64,
    pub value: Value,
    pub namespaces: Vec<String>,
    /// Namespaces whose purged keys also purge other collections' keys filed under them.
    pub cascades: Vec<String>,
}

impl PolicyUpdate {
    /// Reads the known fields only; any other field a newer client added is ignored and
    /// stored unchanged. A selection is named by `[plugin_uuid, collection_id]` and nothing else.
    pub fn parse(mut value: Value, space: &str) -> ApiResult<Self> {
        require(value.is_object(), 400, "INVALID_OBJECT")?;
        require(value["spaceId"] == space, 403, "WRONG_SPACE")?;
        let revision = integer(&value, "revision")?;
        let selections = value["selections"]
            .as_array()
            .ok_or(Failure(400, "INVALID_SELECTIONS"))?;
        require(revision < 9_007_199_254_740_991, 400, "POLICY_LIMIT")?;
        let mut identities = HashSet::with_capacity(selections.len());
        let mut namespaces = Vec::with_capacity(selections.len());
        let mut cascades = Vec::new();
        for selection in selections {
            require(selection.is_object(), 400, "INVALID_OBJECT")?;
            let (plugin, collection) = (
                string(selection, "plugin_uuid", NAMESPACE_BYTES)?,
                string(selection, "collection_id", NAMESPACE_BYTES)?,
            );
            require(
                identities.insert((plugin, collection)),
                400,
                "DUPLICATE_SELECTION",
            )?;
            let namespace = serde_json::to_string(&(plugin, collection))?;
            super::policy_store::validate_namespace(&namespace)?;
            match selection.get("cascade_children") {
                None => {}
                Some(Value::Bool(true)) => cascades.push(namespace.clone()),
                Some(_) => return Err(Failure(400, "INVALID_FIELD")),
            }
            namespaces.push(namespace);
        }
        value["revision"] = json!(revision + 1);
        Ok(Self {
            revision,
            value,
            namespaces,
            cascades,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn selection(id: &str) -> Value {
        json!({"plugin_uuid":"plugin","collection_id":id})
    }

    #[test]
    fn all_selections_must_fit_the_namespace_used_in_followup_requests() {
        let mut items: Vec<Value> = (0..1000).map(|i| selection(&i.to_string())).collect();
        items.push(selection(&"集".repeat(167)));
        let policy = json!({"spaceId":"s","revision":0,"selections":items});
        let update = PolicyUpdate::parse(policy, "s").unwrap();
        assert_eq!(update.namespaces.len(), 1001);
        assert_eq!(update.value["selections"], json!(items));
        let escaped = selection(&"\\".repeat(1250));
        let invalid = json!({"spaceId":"s","revision":0,"selections":[escaped]});
        assert!(PolicyUpdate::parse(invalid, "s").is_err());
    }

    #[test]
    fn update_preserves_namespace_order_and_expected_cas_revision() {
        let selections = json!([selection("z"), selection("a")]);
        let update = PolicyUpdate::parse(
            json!({"spaceId":"s","revision":5,"selections":selections}),
            "s",
        )
        .unwrap();
        assert_eq!(update.revision, 5);
        assert_eq!(
            update.value,
            json!({"spaceId":"s","revision":6,"selections":selections})
        );
        assert_eq!(
            update.namespaces,
            [r#"["plugin","z"]"#, r#"["plugin","a"]"#]
        );
        assert!(update.cascades.is_empty());
    }

    #[test]
    fn unknown_fields_are_ignored_and_kept_but_never_name_the_collection() {
        let extended =
            json!({"plugin_uuid":"plugin","collection_id":"a","schema_version":7,"future":{"x":1}});
        let policy = json!({"spaceId":"s","revision":0,"selections":[extended],"note":"later"});
        let update = PolicyUpdate::parse(policy.clone(), "s").unwrap();
        assert_eq!(update.namespaces, [r#"["plugin","a"]"#]);
        assert_eq!(update.value["selections"], policy["selections"]);
        assert_eq!(update.value["note"], "later");
    }

    #[test]
    fn a_selection_without_plugin_uuid_is_not_read_from_other_fields() {
        let old = json!({"plugin_id":"plugin","collection_id":"a","schema_version":1});
        let policy = json!({"spaceId":"s","revision":0,"selections":[old]});
        assert!(matches!(
            PolicyUpdate::parse(policy, "s"),
            Err(Failure(400, "INVALID_FIELD"))
        ));
    }

    #[test]
    fn host_declared_cascade_is_recorded_per_namespace() {
        let mut parent = selection("projects");
        parent["cascade_children"] = json!(true);
        let policy = json!({"spaceId":"s","revision":0,"selections":[parent,selection("notes")]});
        let update = PolicyUpdate::parse(policy, "s").unwrap();
        assert_eq!(update.cascades, [r#"["plugin","projects"]"#]);
        let mut bad = selection("projects");
        bad["cascade_children"] = json!("yes");
        let policy = json!({"spaceId":"s","revision":0,"selections":[bad]});
        assert!(matches!(
            PolicyUpdate::parse(policy, "s"),
            Err(Failure(400, "INVALID_FIELD"))
        ));
    }

    #[test]
    fn one_collection_cannot_be_selected_twice() {
        let mut again = selection("id");
        again["extra"] = json!(1);
        let policy = json!({"spaceId":"s","revision":0,"selections":[selection("id"),again]});
        assert!(matches!(
            PolicyUpdate::parse(policy, "s"),
            Err(Failure(400, "DUPLICATE_SELECTION"))
        ));
    }

    #[test]
    fn foreign_space_is_rejected_before_reading_revision_or_selections() {
        let policy = json!({"spaceId":"foreign","revision":null,"selections":false});
        assert!(matches!(
            PolicyUpdate::parse(policy, "s"),
            Err(Failure(403, "WRONG_SPACE"))
        ));
    }
}
