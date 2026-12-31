use super::{policy::PolicyUpdate, team::Team};
use crate::error::{ApiResult, Failure, require};

use serde_json::Value;
use wasm_bindgen::JsValue;
use worker::D1Database;

const DENIED: Failure = Failure(403, "TEAM_PERSONAL_ASSET");
pub(crate) const CATALOG: &str = r#"["io.molis.work.module.projects.v1","projects"]"#;
pub(super) const GUIDANCE: &str = r#"["system.project-guidance","guidance"]"#;

pub(super) fn collection(namespace: &str) -> ApiResult<()> {
    require(matches!(namespace, CATALOG | GUIDANCE), DENIED.0, DENIED.1)
}

pub(super) fn catalog_key(namespace: &str, key: &str) -> ApiResult<()> {
    require(namespace == CATALOG && project(key), DENIED.0, DENIED.1)
}

pub(super) fn validate_policy(update: &PolicyUpdate) -> ApiResult<()> {
    for namespace in &update.namespaces {
        collection(namespace)?;
    }
    require(
        update.cascades.iter().all(|namespace| namespace == CATALOG),
        DENIED.0,
        DENIED.1,
    )
}

fn identifier(id: &str) -> bool {
    id.len() <= 200
        && id.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

pub(super) fn project(id: &str) -> bool {
    id != "personal" && identifier(id)
}

// Match the platform's lowercase UUID spelling and reject aliases in a team catalog.
pub(super) fn plugin_uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => byte == b'-',
            14 => matches!(byte, b'1'..=b'8'),
            19 => matches!(byte, b'8' | b'9' | b'a' | b'b'),
            _ => matches!(byte, b'0'..=b'9' | b'a'..=b'f'),
        })
}

// Team DTOs tolerate ordinary forward-compatible extra keys while explicitly blocking sensitive
// credential, identity/authority spoofing, and personal-asset/directory keys (3C #15).
fn required_safe_fields(value: &Value, keys: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|fields| keys.iter().all(|key| fields.contains_key(*key)))
        && crate::validation::has_only_safe_unknown_fields(value, keys)
}

fn catalog_value(space: &str, key: &str, value: &Value) -> bool {
    let metadata = &value["project"];
    required_safe_fields(value, &["format", "spaceId", "project", "plugins"])
        && value["plugins"].as_array().is_some_and(|ids| {
            ids.iter().all(|id| id.as_str().is_some_and(plugin_uuid))
                && ids
                    .windows(2)
                    .all(|pair| pair[0].as_str() < pair[1].as_str())
        })
        && required_safe_fields(metadata, &["id", "title", "created_at", "updated_at"])
        && value["spaceId"] == space
        && value["format"] == 1
        && metadata["id"] == key
        && metadata["title"]
            .as_str()
            .is_some_and(|s| s.chars().any(|c| !c.is_whitespace() && c != '\u{feff}'))
        && metadata["created_at"].is_string()
        && metadata["updated_at"].is_string()
}

fn plugins(value: &Value) -> &[Value] {
    value["plugins"].as_array().map_or(&[], Vec::as_slice)
}

const ENTRY_FIELDS: &[&str] = &[
    "guidance_id",
    "project_id",
    "position",
    "revision",
    "active",
    "kind",
    "content",
    "content_hash",
    "source_refs_json",
    "created_by",
    "confirmation_summary",
    "reason",
    "created_at",
    "updated_by",
    "updated_at",
];
const REVISION_FIELDS: &[&str] = &[
    "revision_id",
    "guidance_id",
    "project_id",
    "revision",
    "kind",
    "content",
    "content_hash",
    "source_refs_json",
    "active",
    "changed_by",
    "change_kind",
    "confirmation_summary",
    "reason",
    "created_at",
];

fn guidance_value(space: &str, project: &str, value: &Value) -> bool {
    required_safe_fields(value, &["space_id", "project_id", "entries", "revisions"])
        && value["space_id"] == space
        && value["project_id"] == project
        && [("entries", ENTRY_FIELDS), ("revisions", REVISION_FIELDS)]
            .iter()
            .all(|(kind, columns)| {
                value[kind].as_array().is_some_and(|rows| {
                    rows.iter().all(|row| {
                        required_safe_fields(row, columns)
                            && row["project_id"] == project
                            && columns.iter().all(|field| {
                                row[field].is_string()
                                    || row[field].is_number()
                                    || row[field].is_null()
                            })
                    })
                })
            })
}

fn write_capability(space: &str, input: &Value) -> ApiResult<Option<&'static str>> {
    let namespace = input["namespace"].as_str().ok_or(DENIED)?;
    collection(namespace)?;
    let mutation = &input["mutation"];
    let key = mutation["key"].as_str().ok_or(DENIED)?;
    let value = mutation.get("value").ok_or(DENIED)?;
    require(
        input["attachments"].as_array().is_some_and(Vec::is_empty),
        DENIED.0,
        DENIED.1,
    )?;
    if namespace == CATALOG {
        catalog_key(namespace, key)?;
        require(
            value.is_null() || catalog_value(space, key, value),
            DENIED.0,
            DENIED.1,
        )?;
        return Ok(if value.is_null() {
            Some("work.project.delete")
        } else if mutation["base"] == 0 {
            Some("work.project.create")
        } else {
            None
        });
    }
    let [id, journal, owner]: [String; 3] = serde_json::from_str(key).map_err(|_| DENIED)?;
    require(
        project(&id)
            && journal == "project_guidance"
            && id == owner
            && (value.is_null() || guidance_value(space, &id, value)),
        DENIED.0,
        DENIED.1,
    )?;
    Ok(None)
}

pub(super) fn validate_purge(team: &Team, namespace: &str) -> ApiResult<()> {
    collection(namespace)?;
    if namespace == CATALOG {
        team.grant("work.project.delete")?;
    }
    Ok(())
}

pub(super) async fn validate_write(
    team: &Team,
    db: &D1Database,
    space: &str,
    input: &Value,
) -> ApiResult<()> {
    if let Some(capability) = write_capability(space, input)? {
        team.grant(capability)?;
    }
    let mutation = &input["mutation"];
    let value = &mutation["value"];
    if input["namespace"] == CATALOG && (mutation["base"] != 0 || value.is_null()) {
        team.check_key(
            db,
            CATALOG,
            mutation["key"].as_str().ok_or(DENIED)?,
            super::projects::MANAGE,
            true,
        )
        .await?;
    }
    if input["namespace"] == CATALOG && !value.is_null() {
        // Use the same ECMAScript Date round trip as Projects' portable projection.
        for field in ["created_at", "updated_at"] {
            let raw = value["project"][field].as_str().ok_or(DENIED)?;
            let date = worker::js_sys::Date::new(&JsValue::from_str(raw));
            require(
                date.get_time().is_finite() && date.to_iso_string() == raw,
                DENIED.0,
                DENIED.1,
            )?;
        }
        // Query the exact immutable base consumed by the CAS trigger. An unrelated write or
        // guessed base can never authorize a change to a different project's plugin set.
        let base = crate::validation::integer(mutation, "base")?;
        if base == 0 {
            let template = team.template(db).await?;
            if plugins(&template) != plugins(value) {
                if plugins(value).is_empty() && !team.allows("work.plugin.manage") {
                    let parsed = super::mutation::Mutation::parse(input, "write", None).await?;
                    if parsed.replay(db, space).await?.is_none() {
                        return Err(Failure(409, "TEAM_PROJECT_CONFLICT"));
                    }
                } else {
                    team.grant("work.plugin.manage")?;
                }
            }
        } else {
            let key = crate::validation::string(mutation, "key", 500)?;
            let prior = db.prepare("SELECT value FROM sync_events WHERE space=? AND namespace=? AND key=? AND revision=?")
                .bind(&[space.into(), CATALOG.into(), key.into(), JsValue::from_f64(base as f64)])?
                .first::<String>(Some("value")).await?.ok_or(Failure(409,"SYNC_CONFLICT"))?;
            let prior: Value =
                serde_json::from_str(&prior).map_err(|_| Failure(503, "INVALID_STORAGE"))?;
            if prior.is_null() {
                team.grant("work.sync.restore")?;
                team.grant("work.project.create")?;
            }
            if plugins(&prior) != plugins(value) {
                team.grant("work.plugin.manage")?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn retired_project_copy_collections_cannot_accept_team_writes() {
        for collection_id in ["team_copy", "team_copy_parts"] {
            let namespace = json!(["system.team-project-copy", collection_id]).to_string();
            let change = json!({
                "namespace": namespace,
                "attachments": [],
                "mutation": {"key": "p", "base": 0, "value": null}
            });
            assert_eq!(write_capability("s", &change), Err(DENIED));
        }
    }

    #[test]
    fn exact_tenant_owner_and_asset_shape_before_batch_commit() {
        let mut change = json!({"namespace":CATALOG,"attachments":[],"mutation":{"key":"p","base":0,"value":{
            "format":1,"spaceId":"s","project":{"id":"p","title":"P","created_at":"2026-12-10T12:00:00.000Z","updated_at":"2026-12-10T12:00:00.000Z"},"plugins":[]}}});
        assert_eq!(
            write_capability("s", &change),
            Ok(Some("work.project.create"))
        );
        assert_eq!(
            collection(
                r#"["io.molis.work.module.projects.v1","molis","official-project-catalog-binding","projects",1]"#
            ),
            Err(DENIED)
        );
        for key in [
            "appearance",
            "prompt_overrides",
            "blueprints",
            "judgment_rules",
            "person_settings",
            "shelf",
            "memory",
            "directory",
            "keys",
            "sessions",
        ] {
            assert_eq!(
                collection(&format!(r#"["system.{key}","{key}"]"#)),
                Err(DENIED)
            );
        }
        change["mutation"]["value"]["project"]["futureTag"] = json!("v2");
        assert_eq!(
            write_capability("s", &change),
            Ok(Some("work.project.create"))
        );
        change["mutation"]["value"]["directory"] = json!("/private");
        assert_eq!(write_capability("s", &change), Err(DENIED));
        change["mutation"]["value"] = Value::Null;
        change["mutation"]["key"] = json!("personal");
        assert_eq!(write_capability("s", &change), Err(DENIED));
        change["namespace"] = json!(GUIDANCE);
        change["mutation"]["key"] = json!(r#"["p","project_guidance","p"]"#);
        change["mutation"]["value"] =
            json!({"space_id":"s","project_id":"p","entries":[],"revisions":[]});
        assert_eq!(write_capability("s", &change), Ok(None));
        assert_eq!(write_capability("other", &change), Err(DENIED));
        change["attachments"] = json!([{"digest":"private","size":1}]);
        assert_eq!(write_capability("s", &change), Err(DENIED));
    }
}
