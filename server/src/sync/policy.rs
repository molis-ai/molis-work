use crate::error::{ApiResult, Failure, require};
use crate::validation::{fields, integer, string};
use serde_json::{Value, json};
use std::collections::HashSet;

pub(super) struct PolicyUpdate {
    pub revision: i64,
    pub value: Value,
    pub namespaces: Vec<String>,
}

impl PolicyUpdate {
    pub fn parse(mut value: Value, space: &str) -> ApiResult<Self> {
        fields(&value, &["spaceId", "revision", "selections"])?;
        require(value["spaceId"] == space, 403, "WRONG_SPACE")?;
        let revision = integer(&value, "revision")?;
        let selections = value["selections"]
            .as_array()
            .ok_or(Failure(400, "INVALID_SELECTIONS"))?;
        require(
            selections.len() <= 1000 && revision < 9_007_199_254_740_991,
            400,
            "POLICY_LIMIT",
        )?;
        let mut identities = HashSet::with_capacity(selections.len());
        let mut namespaces = Vec::with_capacity(selections.len());
        for selection in selections {
            fields(
                selection,
                &[
                    "plugin_id",
                    "publisher_id",
                    "publisher_signature",
                    "collection_id",
                    "schema_version",
                ],
            )?;
            let (plugin, publisher, signature, collection) = (
                string(selection, "plugin_id", 500)?,
                string(selection, "publisher_id", 500)?,
                string(selection, "publisher_signature", 500)?,
                string(selection, "collection_id", 500)?,
            );
            let version = integer(selection, "schema_version")?;
            require(version > 0, 400, "INVALID_SCHEMA")?;
            require(
                identities.insert((plugin, publisher, signature, collection)),
                400,
                "DUPLICATE_SELECTION",
            )?;
            namespaces.push(serde_json::to_string(&(
                plugin, publisher, signature, collection, version,
            ))?);
        }
        value["revision"] = json!(revision + 1);
        Ok(Self {
            revision,
            value,
            namespaces,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn selection(id: &str, version: i64) -> Value {
        json!({"plugin_id":"plugin","publisher_id":"pub","publisher_signature":"sig","collection_id":id,"schema_version":version})
    }

    #[test]
    fn update_preserves_namespace_order_and_expected_cas_revision() {
        let selections = json!([selection("z", 2), selection("a", 1)]);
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
            [
                r#"["plugin","pub","sig","z",2]"#,
                r#"["plugin","pub","sig","a",1]"#
            ]
        );
    }

    #[test]
    fn distinct_versions_of_one_selection_conflict() {
        let policy =
            json!({"spaceId":"s","revision":0,"selections":[selection("id",1),selection("id",2)]});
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
