use super::team::Team;
use crate::error::{ApiResult, Failure, require};
use crate::validation::fields;
use serde_json::Value;
use wasm_bindgen::JsValue;
use worker::D1Database;

const DENIED: Failure = Failure(403, "TEAM_PERSONAL_ASSET");
pub(crate) const CATALOG: &str = r#"["io.molis.work.module.projects.v1","molis","official-project-catalog-binding","projects",1]"#;
const GUIDANCE: &str =
    r#"["system.project-guidance","molis","official-project-guidance-binding","guidance",1]"#;

pub(super) fn collection(namespace: &str) -> ApiResult<()> {
    require(
        matches!(
            namespace,
            CATALOG | GUIDANCE | super::team_copy::HEADER | super::team_copy::PARTS
        ),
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

fn catalog_value(space: &str, key: &str, value: &Value) -> bool {
    let metadata = &value["project"];
    fields(value, &["format", "spaceId", "project", "plugins"]).is_ok()
        && fields(metadata, &["id", "title", "created_at", "updated_at"]).is_ok()
        && value["spaceId"] == space
        && value["format"] == 1
        && metadata["id"] == key
        && ["title", "created_at", "updated_at"]
            .iter()
            .all(|k| metadata[k].is_string())
        && value["plugins"]
            .as_array()
            .is_some_and(|v| v.iter().all(|id| id.as_str().is_some_and(identifier)))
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
    fields(value, &["space_id", "project_id", "entries", "revisions"]).is_ok()
        && value["space_id"] == space
        && value["project_id"] == project
        && [("entries", ENTRY_FIELDS), ("revisions", REVISION_FIELDS)]
            .iter()
            .all(|(kind, columns)| {
                value[kind].as_array().is_some_and(|rows| {
                    rows.iter().all(|row| {
                        fields(row, columns).is_ok()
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
    let value = &mutation["value"];
    require(
        input["attachments"].as_array().is_some_and(Vec::is_empty),
        DENIED.0,
        DENIED.1,
    )?;
    if matches!(
        namespace,
        super::team_copy::HEADER | super::team_copy::PARTS
    ) {
        return Ok(Some("work.project.create"));
    }
    if namespace == CATALOG {
        require(
            project(key) && (value.is_null() || catalog_value(space, key, value)),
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
    if input["namespace"] == super::team_copy::HEADER
        || input["namespace"] == super::team_copy::PARTS
    {
        if input["mutation"]["value"]["entries"]
            .as_array()
            .is_some_and(|entries| entries.iter().any(|row| row["owner"] != "system.artifacts"))
        {
            team.grant("work.plugin.manage")?;
        }
        return super::team_copy::validate(db, space, input).await;
    }
    let mutation = &input["mutation"];
    let value = &mutation["value"];
    if input["namespace"] == CATALOG && !value.is_null() {
        // Query the exact immutable base consumed by the CAS trigger. An unrelated write or
        // guessed base can never authorize a change to a different project's plugin set.
        let base = crate::validation::integer(mutation, "base")?;
        let plugins = &value["plugins"];
        if base == 0 {
            if plugins.as_array().is_some_and(|p| !p.is_empty()) {
                team.grant("work.plugin.manage")?;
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
            if prior["plugins"] != *plugins
                && (!prior.is_null() || plugins.as_array().is_some_and(|p| !p.is_empty()))
            {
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
    fn exact_tenant_owner_and_asset_shape_before_batch_commit() {
        let mut change = json!({"namespace":CATALOG,"attachments":[],"mutation":{"key":"p","base":0,"value":{
            "format":1,"spaceId":"s","project":{"id":"p","title":"P","created_at":"now","updated_at":"now"},"plugins":[]}}});
        assert_eq!(
            write_capability("s", &change),
            Ok(Some("work.project.create"))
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
                collection(&format!(r#"["system.{key}","molis","official","{key}",1]"#)),
                Err(DENIED)
            );
        }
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
