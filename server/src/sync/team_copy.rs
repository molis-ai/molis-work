use super::team_assets::CATALOG;
use crate::error::{ApiResult, Failure, require};
use crate::validation::fields;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use worker::D1Database;

pub(super) const HEADER: &str =
    r#"["system.team-project-copy","molis","official-team-project-copy-binding","team_copy",1]"#;
pub(super) const PARTS: &str = r#"["system.team-project-copy","molis","official-team-project-copy-binding","team_copy_parts",1]"#;
const DENIED: Failure = Failure(403, "TEAM_PERSONAL_ASSET");
const PART_SIZE: u64 = 65536;
fn accept(ok: bool) -> ApiResult<()> {
    require(ok, DENIED.0, DENIED.1)
}
fn digest(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() == 64
            && s.bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}
fn scoped(v: &Value, project: &str, space: &str, depth: u8) -> bool {
    if depth > 80 {
        return false;
    }
    match v {
        Value::Array(a) => a.iter().all(|v| scoped(v, project, space, depth + 1)),
        Value::Object(o) => o.iter().all(|(k, v)| {
            let name: String = k
                .bytes()
                .filter(u8::is_ascii_alphanumeric)
                .map(|b| char::from(b.to_ascii_lowercase()))
                .collect();
            if matches!(
                name.as_str(),
                "appearance"
                    | "promptoverrides"
                    | "blueprints"
                    | "judgmentrules"
                    | "personsettings"
                    | "shelf"
                    | "systemshelf"
                    | "memory"
                    | "personalmemory"
                    | "directorygrant"
                    | "directorygrants"
                    | "localdirectorygrants"
                    | "directorypermissions"
                    | "credential"
                    | "credentials"
                    | "apikey"
                    | "accesstoken"
                    | "refreshtoken"
                    | "secret"
                    | "secretref"
                    | "keychainref"
                    | "password"
                    | "privatekey"
                    | "bearertoken"
                    | "externalsession"
                    | "externalsessions"
                    | "localpath"
                    | "directorypath"
                    | "workingdirectory"
                    | "absolutepath"
                    | "directorygrantid"
                    | "localdirectory"
                    | "localdirectorygrant"
                    | "credentialref"
                    | "apikeyref"
                    | "apikeys"
                    | "credentialsref"
                    | "tokenref"
                    | "grantref"
                    | "personalmemories"
                    | "personalpreferences"
                    | "sessionid"
                    | "externalsessionid"
            ) {
                return false;
            }
            if matches!(name.as_str(), "projectid" | "sourceprojectid")
                && v.is_string()
                && v != project
            {
                return false;
            }
            if name == "spaceid" && v != space {
                return false;
            }
            if k.ends_with("_json")
                && let Some(s) = v.as_str()
                && !s.is_empty()
            {
                return serde_json::from_str::<Value>(s)
                    .is_ok_and(|x| scoped(&x, project, space, depth + 1));
            }
            scoped(v, project, space, depth + 1)
        }),
        Value::String(s) => ![
            "file:",
            "/Users/",
            "/home/",
            "/projects/personal/",
            "credential:",
            "directory_grant:",
            "external_session:",
        ]
        .iter()
        .any(|prefix| s.starts_with(prefix)),
        _ => true,
    }
}

async fn current(db: &D1Database, space: &str, namespace: &str, key: &str) -> ApiResult<Value> {
    let raw=db.prepare("SELECT e.value FROM sync_heads h JOIN sync_events e ON e.revision=h.revision WHERE h.space=? AND h.namespace=? AND h.key=? AND h.deleted_at IS NULL AND h.purged_at IS NULL")
        .bind(&[space.into(),namespace.into(),key.into()])?.first::<String>(Some("value")).await?.ok_or(DENIED)?;
    serde_json::from_str(&raw).map_err(|_| Failure(503, "INVALID_STORAGE"))
}

fn manifest(value: &Value, project: &str, space: &str, catalog: &Value) -> ApiResult<()> {
    fields(value, &["entries", "originals", "project", "space"]).map_err(|_| DENIED)?;
    let mut expected = BTreeMap::new();
    for row in value["entries"].as_array().ok_or(DENIED)? {
        fields(row, &["owner", "plugin", "publisher", "signature", "asset"]).map_err(|_| DENIED)?;
        let asset = &row["asset"];
        let key: Vec<Value> =
            serde_json::from_str(asset["key"].as_str().ok_or(DENIED)?).map_err(|_| DENIED)?;
        accept(
            key.first().is_some_and(|k| k == project) && scoped(&asset["value"], project, space, 0),
        )?;
        if row["owner"] == "system.artifacts" {
            fields(asset, &["key", "value"]).map_err(|_| DENIED)?;
            let bundle = &asset["value"]["bundle"];
            accept(
                row["plugin"] == ""
                    && row["publisher"] == ""
                    && row["signature"] == ""
                    && asset["value"]["sourceProjectId"] == project
                    && bundle["projectId"] == project
                    && bundle["spaceId"] == space
                    && key.len() == 3
                    && key[1] == "artifact"
                    && key[2] == bundle["identity"]["artifact_id"],
            )?;
            for version in bundle["versions"].as_array().ok_or(DENIED)? {
                accept(version["scope"] == "team_project" && version["artifact_id"] == key[2])?;
                if version["artifact_type_id"] == "io.molis.work.document"
                    && let Some(file) = version["payload"].get("original_file")
                {
                    accept(digest(&file["sha256"]))?;
                    let size = file["size_bytes"].as_u64().ok_or(DENIED)?;
                    let old = expected.insert(file["sha256"].as_str().ok_or(DENIED)?, size);
                    accept(old.is_none_or(|n| n == size))?;
                }
            }
        } else {
            fields(asset, &["key", "kind", "value"]).map_err(|_| DENIED)?;
            let owner = row["owner"].as_str().ok_or(DENIED)?;
            accept(
                asset["value"].is_object()
                    && owner.len() == 36
                    && owner.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-')
                    && asset["kind"]
                        .as_str()
                        .is_some_and(|k| k.starts_with(&format!("{owner}:")))
                    && row["publisher"].as_str().is_some_and(|s| !s.is_empty())
                    && row["signature"].as_str().is_some_and(|s| !s.is_empty())
                    && catalog["plugins"]
                        .as_array()
                        .is_some_and(|plugins| plugins.contains(&row["plugin"])),
            )?;
        }
    }
    for original in value["originals"].as_array().ok_or(DENIED)? {
        fields(original, &["digest", "size", "chunks"]).map_err(|_| DENIED)?;
        let size = original["size"].as_u64().ok_or(DENIED)?;
        let chunks = original["chunks"].as_array().ok_or(DENIED)?;
        accept(
            expected.remove(original["digest"].as_str().ok_or(DENIED)?) == Some(size)
                && chunks.len() as u64 == size.div_ceil(PART_SIZE)
                && chunks.iter().all(digest),
        )?;
    }
    accept(expected.is_empty())
}

pub(super) async fn validate(db: &D1Database, space: &str, input: &Value) -> ApiResult<()> {
    let mutation = &input["mutation"];
    let key: Vec<String> =
        serde_json::from_str(mutation["key"].as_str().ok_or(DENIED)?).map_err(|_| DENIED)?;
    let project = key.first().ok_or(DENIED)?;
    let value = &mutation["value"];
    accept(
        super::team_assets::project(project)
            && value["project"] == project.as_str()
            && value["space"] == space
            && mutation["base"] == 0,
    )?;
    let catalog = current(db, space, CATALOG, project).await?;
    if input["namespace"] == HEADER {
        accept(key.len() == 1)?;
        return manifest(value, project, space, &catalog);
    }
    fields(value, &["project", "space", "chunk", "data"]).map_err(|_| DENIED)?;
    accept(key.len() == 2 && digest(&value["chunk"]) && value["chunk"] == key[1])?;
    let text = value["data"].as_str().ok_or(DENIED)?;
    accept(text.len() <= 2 * PART_SIZE as usize)?;
    let data = hex::decode(text).map_err(|_| DENIED)?;
    accept(hex::encode(Sha256::digest(&data)) == key[1])?;
    let manifest = current(db, space, HEADER, &serde_json::to_string(&[project])?).await?;
    accept(manifest["originals"].as_array().is_some_and(|files| {
        files.iter().any(|file| {
            let Some(size) = file["size"].as_u64() else {
                return false;
            };
            file["chunks"].as_array().is_some_and(|chunks| {
                chunks.iter().enumerate().any(|(i, h)| {
                    h == &value["chunk"]
                        && size.saturating_sub(i as u64 * PART_SIZE).min(PART_SIZE)
                            == data.len() as u64
                })
            })
        })
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn copy_manifest_checks_catalog_scope_private_fields_and_original_provenance() {
        let owner = "a5b3b684-f2e2-4964-a941-a007287e2788";
        let catalog = json!({"plugins":["editor"]});
        let mut value = json!({"space":"s","project":"p","originals":[],"entries":[{
            "owner":owner,"plugin":"editor","publisher":"publisher","signature":"binding",
            "asset":{"key":r#"["p","document","a"]"#,"kind":format!("{owner}:document"),"value":{"project_id":"p","record":{"title":"Draft"}}}
        }]});
        assert_eq!(manifest(&value, "p", "s", &catalog), Ok(()));
        assert_eq!(
            manifest(&value, "p", "s", &json!({"plugins":[]})),
            Err(DENIED)
        );
        assert_eq!(manifest(&value, "other", "s", &catalog), Err(DENIED));
        value["entries"][0]["asset"]["value"]["record"]["prefs_json"] =
            json!(r#"{"directory_grants":["private"]}"#);
        assert_eq!(manifest(&value, "p", "s", &catalog), Err(DENIED));
        value["entries"][0]["asset"]["value"]["record"] = json!({});
        value["originals"] = json!([{"size":1,"digest":"a".repeat(64),"chunks":["b".repeat(64)]}]);
        assert_eq!(manifest(&value, "p", "s", &catalog), Err(DENIED));
    }
}
