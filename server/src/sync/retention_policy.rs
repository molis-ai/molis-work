//! Retention of a superseded transport value. Never infer a plan from its name,
//! or a collection's semantics from a field inside the person's content.

#[derive(Debug, PartialEq)]
pub(super) enum Policy {
    Versioned,
    Edits,
    Latest,
    Protected,
}

pub(super) fn classify(namespace: &str, key: &str, team: bool) -> Policy {
    if team {
        // A project record is editable. Guidance already carries its own revisions.
        return if namespace == super::team_assets::CATALOG && super::team_assets::project(key) {
            Policy::Edits
        } else {
            Policy::Protected
        };
    }
    let object = |kind: &str, count| {
        serde_json::from_str::<Vec<String>>(key).is_ok_and(|parts| {
            parts.len() == count
                && parts[1] == kind
                && parts.iter().all(|p| !p.is_empty())
                && (kind != "project_guidance" || parts[0] == parts[2])
        })
    };
    // The Host wraps a plugin journal key with the partition it came from.
    // A mismatched partition or unknown key shape must retain the old protection.
    let plugin_object = |kind: &str| {
        let Ok([scope, inner]) = serde_json::from_str::<[String; 2]>(key) else {
            return false;
        };
        serde_json::from_str::<[String; 3]>(&inner).is_ok_and(|[partition, tag, id]| {
            partition == scope && !scope.is_empty() && tag == kind && !id.is_empty()
        })
    };
    match namespace {
        r#"["94020ba8-1177-4976-a21a-f2ee58b702e2","documents"]"# if plugin_object("document") => {
            Policy::Edits
        }
        r#"["a1be8c16-c50b-45ea-9235-3bc9a4df9e89","presentations"]"#
            if plugin_object("presentation") =>
        {
            Policy::Edits
        }
        r#"["system.artifacts","versions"]"# if object("artifact", 3) => Policy::Versioned,
        r#"["system.artifacts","process_items"]"# if object("process_item", 3) => Policy::Versioned,
        r#"["1fcdcb0b-f1b8-4ae7-bed8-dc4925980bc8","briefs"]"# if plugin_object("brief") => {
            Policy::Versioned
        }
        super::team_assets::GUIDANCE if object("project_guidance", 3) => Policy::Versioned,
        r#"["system.acceptance","acceptance"]"# if object("acceptance", 5) => Policy::Versioned,
        r#"["system.appearance","appearance"]"# if key == "appearance" => Policy::Latest,
        r#"["system.person-settings","person_settings"]"#
            if key.split_once('/').is_some_and(|(plugin, setting)| {
                super::team_assets::plugin_uuid(plugin)
                    && setting
                        .as_bytes()
                        .first()
                        .is_some_and(u8::is_ascii_lowercase)
                    && setting.bytes().all(|c| {
                        c.is_ascii_lowercase() || c.is_ascii_digit() || b"_.-".contains(&c)
                    })
            }) =>
        {
            Policy::Latest
        }
        r#"["io.molis.work.module.projects.v1","partition-enablement"]"#
            if serde_json::from_str::<[String; 2]>(key).is_ok_and(|[partition, plugin]| {
                (partition == "personal" || super::team_assets::project(&partition))
                    && super::team_assets::plugin_uuid(&plugin)
                    && serde_json::to_string(&[partition, plugin])
                        .is_ok_and(|canonical| canonical == key)
            }) =>
        {
            Policy::Latest
        }
        _ => Policy::Protected,
    }
}

impl Policy {
    // NULL delegates mixed and unclassified data to the original protection rules.
    // Versioned aggregates carry their full business history in the new head.
    pub(super) fn replacement_days(&self, grant: super::billing::Grant) -> Option<i64> {
        match self {
            Self::Versioned | Self::Latest => Some(0),
            Self::Edits => grant.history_days,
            Self::Protected => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_recognized_objects_use_shorter_retention() {
        let doc = r#"["p","[\"p\",\"document\",\"d\"]"]"#;
        let pages = r#"["94020ba8-1177-4976-a21a-f2ee58b702e2","documents"]"#;
        assert_eq!(classify(pages, doc, false), Policy::Edits);
        assert_eq!(classify(pages, doc, true), Policy::Protected);
        for key in [
            r#"["p","[\"p\",\"folder\",\"d\"]"]"#,
            "broken",
            "[]",
            r#"["","document","d"]"#,
        ] {
            assert_eq!(classify(pages, key, false), Policy::Protected);
        }
        assert_eq!(
            classify(r#"["unknown","documents"]"#, doc, false),
            Policy::Protected
        );
        assert_eq!(
            classify(
                r#"["system.artifacts","versions"]"#,
                r#"["p","artifact","id"]"#,
                false
            ),
            Policy::Versioned
        );
        for (ns, key) in [
            (r#"["system.appearance","appearance"]"#, "appearance"),
            (
                r#"["system.person-settings","person_settings"]"#,
                "94020ba8-1177-4976-a21a-f2ee58b702e2/theme",
            ),
            (
                r#"["io.molis.work.module.projects.v1","partition-enablement"]"#,
                r#"["personal","94020ba8-1177-4976-a21a-f2ee58b702e2"]"#,
            ),
        ] {
            assert_eq!(classify(ns, key, false), Policy::Latest);
            assert_eq!(classify(ns, "same-key", false), Policy::Protected);
            assert_eq!(classify(ns, key, true), Policy::Protected);
        }
    }
}
