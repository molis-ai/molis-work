use serde_json::Value;
use std::{env, fs, path::Path};

/// Compile the shell's finite startup, tray and native words from the Workbench's language files. The native shell can show these before the Host starts,
/// in every registered language.
fn tray_words() {
    let workspace = env::var_os("CARGO_MANIFEST_DIR").expect("Cargo manifest directory");
    let workbench = Path::new(&workspace).join("../../workbench/resources");
    let catalog = design_resource(&workbench, "languages.json");
    let languages = workbench
        .join("locales")
        .canonicalize()
        .expect("registered locales directory");
    let fields = [
        "loading",
        "loading-tip",
        "disconnected",
        "disconnected-tip",
        "running-tip",
        "open",
        "open-logs",
        "quit",
        "quit-confirm-title",
        "quit-confirm-active-body",
        "quit-confirm-cancel",
        "quit-keep-service",
        "restore-appearance",
        "stopped",
        "stopped-tip",
    ];
    let wheel_fields = [
        "shelf",
        "shelf-hint",
        "assistant",
        "assistant-hint",
        "more",
        "more-hint",
    ];
    let dialog_fields = [
        "choose-folder-prompt",
        "choose-folder-message",
        "folder-downloads",
        "folder-documents",
        "folder-desktop",
        "folder-custom",
    ];
    let key_fields = ["key-space", "key-esc", "key-unknown"];
    // Read by the macOS Desktop App bundle builder (`apps/desktop/tooling/macos-plist.mjs`).
    let app_plist_fields = ["plist-apple-events-usage"];
    // Read by the macOS Computer Helper bundle builder (`apps/local-host/native/computer/plist-strings.mjs`).
    let computer_plist_fields = ["plist-apple-events-usage"];
    // Read by the macOS Voice Helper bundle builder (`apps/local-host/native/voice/plist-strings.mjs`).
    let voice_plist_fields = ["plist-microphone-usage", "plist-speech-recognition-usage"];
    // Every other word the shell shows (errors, menus, notices): one key per word, all keys of these families in the default language.
    let word_families = [
        "workbench.native-app.",
        "workbench.native-files.",
        "workbench.native-folder-files.",
        "workbench.native-folders.",
        "workbench.native-language.",
        "workbench.native-links.",
        "workbench.native-notice.",
        // Words only the other platforms' fallbacks show: compiled off macOS only, so on macOS every word is one the shell reads.
        "workbench.native-other-platform.",
        "workbench.native-service.",
        "workbench.native-session.",
        "workbench.native-shelf.",
    ];
    let default_tag = catalog["default"].as_str().expect("default language tag");
    let default_pack = design_resource(&languages, &format!("{default_tag}.json"));
    let has_key_words = key_fields.iter().any(|field| {
        default_pack["messages"]
            .get(format!("workbench.native-shelf.{field}"))
            .is_some()
    });
    let has_app_plist_words = app_plist_fields.iter().any(|field| {
        default_pack["messages"]
            .get(format!("workbench.native-app.{field}"))
            .is_some()
    });
    let has_computer_plist_words = computer_plist_fields.iter().any(|field| {
        default_pack["messages"]
            .get(format!("workbench.native-computer.{field}"))
            .is_some()
    });
    let mut word_keys = default_pack["messages"]
        .as_object()
        .expect("default locale messages")
        .keys()
        .filter(|key| {
            word_families.iter().any(|family| key.starts_with(family))
                && !key
                    .strip_prefix("workbench.native-shelf.")
                    .is_some_and(|field| key_fields.contains(&field))
                && !key
                    .strip_prefix("workbench.native-app.")
                    .is_some_and(|field| app_plist_fields.contains(&field))
        })
        .cloned()
        .collect::<Vec<_>>();
    word_keys.sort();
    // Every `workbench.native-*` key is read: a family member above becomes a constant the compiler checks, the fixed fields
    // below are read by name. A key that is neither is a word nothing shows, so the build stops on it (decision 97).
    let boot_fields = ["boot-loading", "boot-failed", "boot-log-file"];
    let fixed: [(&str, &[&str]); 8] = [
        ("workbench.native-tray.", &fields),
        ("workbench.native-tray.", &boot_fields),
        ("workbench.native-wheel.", &wheel_fields),
        ("workbench.native-dialog.", &dialog_fields),
        ("workbench.native-shelf.", &key_fields),
        ("workbench.native-app.", &app_plist_fields),
        ("workbench.native-computer.", &computer_plist_fields),
        ("workbench.native-voice.", &voice_plist_fields),
    ];
    for key in default_pack["messages"]
        .as_object()
        .expect("default locale messages")
        .keys()
        .filter(|key| key.starts_with("workbench.native-"))
    {
        let read = word_families.iter().any(|family| key.starts_with(family))
            || fixed.iter().any(|(prefix, names)| {
                key.strip_prefix(prefix)
                    .is_some_and(|field| names.contains(&field))
            });
        assert!(
            read,
            "{key}: a desktop word the shell never reads; read it or delete it in every language"
        );
    }
    let mut word_rows = Vec::new();
    let mut tray = Vec::new();
    let mut views = Vec::new();
    for descriptor in catalog["languages"]
        .as_array()
        .expect("registered platform languages")
    {
        let tag = descriptor["tag"].as_str().expect("registered language tag");
        let file = languages
            .join(format!("{tag}.json"))
            .canonicalize()
            .expect("registered locale file");
        let name = file
            .strip_prefix(&languages)
            .expect("locale is outside the registered directory");
        let pack = design_resource(&languages, name.to_str().expect("locale file name"));
        assert_eq!(pack["owner"], "workbench");
        assert_eq!(pack["locale"], tag);
        let read_key = |prefix: &str, field: &str| {
            let key = format!("{prefix}.{field}");
            pack["messages"][&key]
                .as_str()
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| panic!("Missing native locale word {key} for {tag}"))
        };
        let row = word_keys
            .iter()
            .map(|key| {
                pack["messages"][key]
                    .as_str()
                    .filter(|value| !value.is_empty())
                    .unwrap_or_else(|| panic!("Missing native locale word {key} for {tag}"))
            })
            .map(|word| format!("{word:?}"))
            .collect::<Vec<_>>()
            .join(", ");
        word_rows.push(format!("&[{row}]"));
        let words = fields
            .into_iter()
            .map(|field| {
                (
                    field.replace('-', "_"),
                    serde_json::json!(read_key("workbench.native-tray", field)),
                )
            })
            .collect::<serde_json::Map<String, Value>>();
        let wheel = wheel_fields
            .into_iter()
            .map(|field| {
                (
                    field.replace('-', "_"),
                    serde_json::json!(read_key("workbench.native-wheel", field)),
                )
            })
            .collect::<serde_json::Map<String, Value>>();
        let dialogs = dialog_fields
            .into_iter()
            .map(|field| {
                (
                    field.replace('-', "_"),
                    serde_json::json!(read_key("workbench.native-dialog", field)),
                )
            })
            .collect::<serde_json::Map<String, Value>>();
        let keys = has_key_words.then(|| {
            serde_json::json!({
                "space": read_key("workbench.native-shelf", "key-space"),
                "esc": read_key("workbench.native-shelf", "key-esc"),
                "unknown": read_key("workbench.native-shelf", "key-unknown"),
            })
        });
        if has_app_plist_words {
            for field in app_plist_fields {
                let _ = read_key("workbench.native-app", field);
            }
        }
        if has_computer_plist_words {
            for field in computer_plist_fields {
                let _ = read_key("workbench.native-computer", field);
            }
        }
        for field in voice_plist_fields {
            let _ = read_key("workbench.native-voice", field);
        }
        tray.push(serde_json::json!({
            "language": {
                "tag": tag,
                "html_lang": descriptor["html_lang"],
                "direction": descriptor["direction"]
            },
            "words": words,
            "wheel": wheel,
            "dialogs": dialogs,
            "keys": keys,
        }));
        views.push(serde_json::json!({
            "tag": tag,
            "html_lang": descriptor["html_lang"],
            "direction": descriptor["direction"],
            "intl": descriptor["intl"],
            "loading": read_key("workbench.native-tray", boot_fields[0]),
            "failed": read_key("workbench.native-tray", boot_fields[1]),
            "log_file": read_key("workbench.native-tray", boot_fields[2]),
        }));
    }
    let boot_tray =
        serde_json::json!({ "default": catalog["default"], "locales": tray }).to_string();
    let boot_view =
        serde_json::json!({ "default": catalog["default"], "locales": views }).to_string();
    let mut code = format!("const BOOTSTRAP_TRAY: &str = {boot_tray:?};\nconst BOOTSTRAP_VIEW: &str = {boot_view:?};\n");
    // One row per compiled language, in the order of BOOTSTRAP_TRAY's locales; `words::*` index a row.
    code.push_str(&format!(
        "const NATIVE_WORDS: &[&[&str]] = &[{}];\n",
        word_rows.join(", ")
    ));
    code.push_str("/// The shell's words, one per `workbench.native-*` key. On macOS every word must be read by the shell, so one nothing reads fails\n/// the build (decision 97); other platforms build without the macOS-only parts.\n#[cfg_attr(not(target_os = \"macos\"), allow(dead_code))]\npub(crate) mod words {\n    use super::Word;\n");
    for (index, key) in word_keys.iter().enumerate() {
        let name = key["workbench.native-".len()..]
            .replace(['.', '-'], "_")
            .to_uppercase();
        let platform = if key.starts_with("workbench.native-other-platform.") {
            "    #[cfg(not(target_os = \"macos\"))]\n"
        } else {
            ""
        };
        code.push_str(&format!(
            "    /// `{key}`\n{platform}    pub(crate) const {name}: Word = Word({index});\n"
        ));
    }
    code.push_str("}\n");
    code.push_str("const SERVICE_WORD_KEYS: &[(&str, Word)] = &[\n");
    for (index, key) in word_keys.iter().enumerate() {
        if key.starts_with("workbench.native-service.") {
            code.push_str(&format!("    ({key:?}, Word({index})),\n"));
        }
    }
    code.push_str("];\n");
    let resources = Path::new(&workspace).join("../../../packages/design-system/resources");
    let spec = design_resource(&resources, "ui-spec.json");
    let baseline = spec["baseline_skin"]["id"].as_str().expect("baseline skin");
    let skin = design_resource(&resources, &format!("skins/{baseline}.json"));
    let font = design_resource(&resources, "fonts/system-sans.json");
    let families = font["roles"]["body"]["families"]
        .as_array()
        .expect("body font families");
    let families = families
        .iter()
        .filter_map(|item| item["system"].as_str())
        .map(|family| {
            if family.contains(' ') {
                format!("{family:?}")
            } else {
                family.to_string()
            }
        })
        .collect::<Vec<_>>()
        .join(",");
    let colors = |mode: &str| {
        ["page", "paper", "line", "ink", "ink-soft"]
            .iter()
            .map(|role| {
                format!(
                    "--{role}:{};",
                    skin[mode][role].as_str().expect("native bootstrap role")
                )
            })
            .collect::<String>()
    };
    // Native drawing accepts only a registered skin identifier from the webview. Entry zero is
    // also used before it opens, and when a newer resource isn't in this version of the shell.
    let registry = design_resource(&resources, "registry.json");
    let mut skins = vec![skin.clone()];
    for row in registry["resources"].as_array().expect("UI resources") {
        if row["kind"] != "skin" || row["id"] == format!("skin.{baseline}") {
            continue;
        }
        let path = row["path"].as_str().expect("skin path");
        skins.push(design_resource(
            &resources,
            path.strip_prefix("resources/")
                .expect("registered skin file"),
        ));
    }
    code.push_str(
        "#[cfg(target_os = \"macos\")]\nstatic NATIVE_SKINS: &[(&str, Tones, Tones)] = &[\n",
    );
    for definition in &skins {
        let id = definition["id"].as_str().expect("skin identifier");
        let revision = definition["revision"].as_u64().expect("skin revision");
        code.push_str(&format!("({:?},", format!("{id}@{revision}")));
        for mode in ["light", "dark"] {
            let tone = |role: &str| {
                let hex = definition[mode][role]
                    .as_str()
                    .or_else(|| skin[mode][role].as_str())
                    .expect("native skin role");
                let rgb = hex.strip_prefix('#').expect("native skin role is #rrggbb");
                assert_eq!(rgb.len(), 6);
                u32::from_str_radix(rgb, 16).expect("native skin colour")
            };
            code.push_str(&format!(
                "Tones {{ paper: {}, ink: {}, ink_soft: {}, line: {}, dark: {} }},",
                tone("paper"),
                tone("ink"),
                tone("ink-soft"),
                tone("line"),
                mode == "dark"
            ));
        }
        code.push_str("),\n");
    }
    code.push_str("];\n");
    let light_rule = format!(":root{{--font:{families};{}}}", colors("light"));
    let dark_rule = format!(
        "@media(prefers-color-scheme: dark){{:root{{{}}}}}",
        colors("dark")
    );
    let rules = serde_json::json!([light_rule, dark_rule]).to_string();
    code.push_str(&format!("const BOOTSTRAP_TOKEN_RULES: &str = {rules:?};\n"));
    let out = env::var_os("OUT_DIR").expect("Cargo output directory");
    fs::write(Path::new(&out).join("tray-words.rs"), code).expect("native tray words");
}

fn design_resource(resources: &Path, name: &str) -> Value {
    let file = resources.join(name);
    println!("cargo:rerun-if-changed={}", file.display());
    serde_json::from_str(&fs::read_to_string(file).expect("native startup design resource"))
        .expect("native startup design JSON")
}

fn main() {
    println!("cargo:rerun-if-env-changed=MOLIS_WORK_RELEASE_PROFILE");
    if env::var("MOLIS_WORK_RELEASE_PROFILE").as_deref() == Ok("test") {
        let workspace = env::var_os("CARGO_MANIFEST_DIR").expect("Cargo manifest directory");
        let resources = Path::new(&workspace).join("../../local-host/src");
        let configuration = design_resource(&resources, "release-profiles.json");
        let home = configuration["profiles"]["test"]["desktopApplication"]["home"]
            .as_str()
            .expect("test desktop Home");
        println!("cargo:rustc-env=MOLIS_WORK_TEST_DESKTOP_HOME={home}");
    }
    tray_words();
    tauri_build::build();
}
