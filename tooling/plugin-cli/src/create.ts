import { randomUUID } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { UI_FORMAT_VERSIONS } from "@molis-ai/molis-work-contracts/platform/ui";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { appSampleActions, appSamplePermissions, appSamplePluginSource, samplePluginSource, sampleStateMachine, samplePluginActions, samplePluginPermissions, sampleArtifactType } from "./sample-source.js";

export interface CreatePluginProjectInput {
  directory: string;
  /** The plugin's name as people see it; left out, the sample's own. */
  name?: string;
  /** Plugin kind: `"app"` for a business app plugin (with `services.due`, `prompts/`, `skills/`), or `"integration"` (default for legacy callers). */
  kind?: "app" | "integration";
  /** The plugin's UUID; left out, a new one is made (decision 70: the UUID is the plugin). */
  plugin_id?: string;
  /** The author label the install sheet shows; left out, `local`. */
  publisher_id?: string;
}

/**
 * C-05: the locale copy of `--name` only, to avoid tag openers in UI labels (`ui.locale_markup`, `P2-10`).
 * The manifest and README keep the name exactly as given (决定 91).
 */
function localeCopyOfName(value: string): string {
  return value.replace(/<(?:\/?[a-z][\w:.-]*(?=[\s/>])|[!?])[^<>]*>?/gi, tag => tag.replace("<", "(").replace(">", ")")).trim() || "Local Plugin Sample";
}

/** The sample's words, one file per language (`locales/<language>.json`, trilingual en/zh/ja by default). */
const SAMPLE_WORDS: Readonly<Record<string, Readonly<Record<string, string | { plural_arg: string; forms: Record<string, string> }>>>> = {
  en: {
    "main.saved": "Saved results: {count}",
    "main.saved-count": { plural_arg: "count", forms: { one: "{count} result saved", other: "{count} results saved" } },
    "main.source": "Source: {name}",
    "main.title": "Local Plugin Sample",
    "permission.artifact-read.reason": "Read previously saved versions of sample results",
    "permission.artifact-write.reason": "Save sample results into the artifact library",
    "permission.storage-private.reason": "Save private counter data for this sample plugin",
    "permission.ui-register.reason": "Show the sample plugin page in the workbench",
  },
  zh: {
    "main.saved": "已保存的结果：{count}",
    "main.saved-count": "已保存 {count} 个结果",
    "main.source": "来源：{name}",
    "main.title": "本地插件样例",
    "permission.artifact-read.reason": "读取先前保存的示例结果版本",
    "permission.artifact-write.reason": "将示例结果保存到成果库",
    "permission.storage-private.reason": "在本地保存这个示例插件的计数数据",
    "permission.ui-register.reason": "在工作台中显示示例插件页面",
  },
  ja: {
    "main.saved": "保存済みの結果：{count}",
    "main.saved-count": { plural_arg: "count", forms: { other: "{count} 件の結果を保存しました" } },
    "main.source": "出典：{name}",
    "main.title": "ローカルプラグインサンプル",
    "permission.artifact-read.reason": "保存済みのサンプル結果バージョンを読み取ります。",
    "permission.artifact-write.reason": "サンプルの結果を成果ライブラリに保存します。",
    "permission.storage-private.reason": "このサンプルプラグイン専用のカウントデータをローカルに保存します。",
    "permission.ui-register.reason": "ワークベンチにサンプルプラグインのページを表示します。",
  },
};

const APP_SAMPLE_WORDS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  en: {
    "main.title": "Local App Plugin",
    "main.delivered": "Delivered reminders: {count}",
    "permission.storage-private.reason": "Save private state for this app plugin",
    "permission.ui-register.reason": "Show the app plugin page in the workbench",
    "agent-prompt.helper.title": "Helper",
  },
  zh: {
    "main.title": "本地应用插件",
    "main.delivered": "已送达提醒：{count}",
    "permission.storage-private.reason": "保存此应用插件的私有状态",
    "permission.ui-register.reason": "在工作台中显示此应用插件页面",
    "agent-prompt.helper.title": "小助手",
  },
  ja: {
    "main.title": "ローカルアプリプラグイン",
    "main.delivered": "配信済みリマインダー：{count}",
    "permission.storage-private.reason": "このアプリプラグインの専用状態を保存します。",
    "permission.ui-register.reason": "ワークベンチにこのアプリプラグインのページを表示します。",
    "agent-prompt.helper.title": "ヘルパー",
  },
};

export async function createPluginProject(given: CreatePluginProjectInput): Promise<{ directory: string; plugin_id: string }> {
  const kind = given.kind ?? "integration";
  if (kind !== "app" && kind !== "integration") {
    throw pluginErrors.package_invalid(`不支持的插件类型：${String(kind)}（可选 app 或 integration）`);
  }
  const input = { ...given, plugin_id: given.plugin_id ?? randomUUID(), publisher_id: given.publisher_id ?? "local" };
  const name = given.name?.trim();
  const safeLocaleName = name ? localeCopyOfName(name) : undefined;
  // The scaffold keys its words by the plugin's own UUID (its ui.locales.text_prefix); an author may rename the prefix to a short word.
  const owner = input.plugin_id;
  const directory = resolve(input.directory);
  // A new or empty directory only: a developer's existing project is never written over.
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length) throw pluginErrors.package_invalid(`目录不是空的，不会写进去：${directory}`);
  await mkdir(join(directory, "locales"));
  if (kind === "app") {
    const manifest = parsePluginManifest({
      plugin_uuid: input.plugin_id,
      name: name || "Local App Plugin",
      name_text: { key: owner + ".main.title" },
      kind: "app",
      publisher: { publisher_id: input.publisher_id },
      entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
      permissions: appSamplePermissions(owner),
      actions: appSampleActions(input.plugin_id),
      capabilities: { provides: [] },
      artifacts: { produces: [], consumes: [] },
      databases: {
        partition: {
          version: 1,
          schema: "CREATE TABLE IF NOT EXISTS sample_reminders (entry_key TEXT PRIMARY KEY, title TEXT NOT NULL, due_at TEXT NOT NULL);",
          read_permission: "storage:private",
          write_permission: "storage:private",
        },
      },
      prompts: [{ prompt_id: "helper", kind: "agent", class: "editable", reply_language: "follow", title: { key: owner + ".agent-prompt.helper.title" } }],
      agent: {
        roles: [{ role_id: "helper", name: "Helper", prompts: ["helper"], execution: "read-only" }],
      },
      methods: [{
        skill_id: "guide",
        name: "Plugin guide",
        summary: "Guide for using this sample app plugin.",
        description: "Guide for using this sample app plugin.",
        tools: [],
        applies_to: "both",
        body: "skills/guide/SKILL.md",
      }],
      ui: { contributions: [input.plugin_id + ".main"], locales: { default: "en", available: Object.keys(APP_SAMPLE_WORDS), text_prefix: owner } },
    });
    await mkdir(join(directory, "prompts"), { recursive: true });
    await mkdir(join(directory, "skills/guide"), { recursive: true });
    const localeFiles = Object.fromEntries(Object.entries(APP_SAMPLE_WORDS).map(([locale, words]) => [`locales/${locale}.json`, JSON.stringify({
      format_version: UI_FORMAT_VERSIONS.locale,
      owner: input.plugin_id,
      locale,
      messages: Object.fromEntries(Object.entries(words).map(([key, text]) => [`${owner}.${key}`, key === "main.title" && safeLocaleName ? safeLocaleName : text])),
    }, null, 2) + "\n"]));
    const files: Record<string, string> = {
      "manifest.json": JSON.stringify(manifest, null, 2) + "\n",
      "index.mjs": appSamplePluginSource.replaceAll('t("notes.', `t("${owner}.`),
      "prompts/helper.md": "# Helper Role\n\nAssist the user with status checks and scheduled reminders managed by this app plugin.\n",
      "skills/guide/SKILL.md": "---\nname: guide\ndescription: Guide for using this sample app plugin.\napplies_to: both\n---\n\nUse the status query to inspect delivered reminders, or schedule a reminder through the plugin action.\n",
      ...localeFiles,
      "package.json": JSON.stringify({
        name: input.plugin_id.replaceAll(".", "-"),
        version: "0.0.0",
        private: true,
        type: "module",
        files: ["index.mjs", "manifest.json", "locales", "prompts", "skills", "README.md"],
        dependencies: { "@molis-ai/molis-work-plugin-sdk": "0.0.0" },
      }, null, 2) + "\n",
      "README.md": `# ${name || "Local App Plugin"}\n\n`
        + "Versionless `kind: \"app\"` Molis Work plugin scaffold with `services.due`/`onDue`, `prompts/`, `skills/`, and trilingual locales.\n"
        + "Run `molis-work plugin dev .` to verify locally and `molis-work plugin pack .` to build a self-contained install package.\n",
    };
    for (const [fileName, contents] of Object.entries(files)) await writeFile(join(directory, fileName), contents, { flag: "wx" });
    return { directory, plugin_id: manifest.plugin_uuid };
  }
  const resultType = sampleArtifactType(input.plugin_id);
  const manifest = parsePluginManifest({
    plugin_uuid: input.plugin_id,
    name: name || "Local Plugin Sample", name_text: { key: owner + ".main.title" }, kind: "integration",
    publisher: { publisher_id: input.publisher_id },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: samplePluginPermissions(owner),
    actions: samplePluginActions(input.plugin_id),
    state_machines: [sampleStateMachine(input.plugin_id)],
    capabilities: { provides: [] },
    artifacts: { produces: [resultType],
      consumes: [{ artifact_type_id: resultType.artifact_type_id, schema_version: resultType.schema_version }] },
    ui: { contributions: [input.plugin_id + ".main"], locales: { default: "en", available: Object.keys(SAMPLE_WORDS), text_prefix: owner } },
  });
  // The sample's text_prefix (in its Manifest only) is its own plugin_uuid, so two samples made side by side never share a prefix; an author
  // renames it to a short word there, and its keys follow.
  const localeFiles = Object.fromEntries(Object.entries(SAMPLE_WORDS).map(([locale, words]) => [`locales/${locale}.json`, JSON.stringify({ format_version: UI_FORMAT_VERSIONS.locale,
    owner: input.plugin_id, locale, messages: Object.fromEntries(Object.entries(words).map(([key, text]) => [`${owner}.${key}`, key === "main.title" && safeLocaleName ? safeLocaleName : text])) }, null, 2) + "\n"]));
  const files: Record<string, string> = {
    "manifest.json": JSON.stringify(manifest, null, 2) + "\n",
    "index.mjs": samplePluginSource.replaceAll('t("notes.', `t("${owner}.`),
    ...localeFiles,
    "package.json": JSON.stringify({ name: input.plugin_id.replaceAll(".", "-"), version: "0.0.0", private: true,
      type: "module",
      files: ["index.mjs", "manifest.json", "locales", "README.md"],
      dependencies: { "@molis-ai/molis-work-plugin-sdk": "0.0.0" } }, null, 2) + "\n",
    "README.md": `# ${name || "Local Plugin Sample"}\n\n` + "This is a local development sample, not a reviewed marketplace release.\n"
      + "The plugin UUID identifies the installation. The author label appears in its preview.\n\n"
      + "Install the matching local Molis Work SDK distribution, then run through the Molis Work application Host.\n"
      + "The manifest registers health, results.read, results.publish and results.preview with the common action service.\n"
      + "Interface words use stable keys and the declared locales/en.json, locales/zh.json and locales/ja.json. molis-work plugin dev runs it; molis-work plugin pack checks and packs it.\n"
      + "The saved result type has a display name and a preview action of its own, which every Artifact type a plugin pins must declare.\n"
      + "The result state machine is declared in manifest.json. Each save checks the state before writing.\n"
      + "Each poll invokes the same registered publish action; the UI displays the original private counter.\n"
      + "Health can be explicitly authorized for MCP. Personal results use the local startup owner's identity and are not exposed to other clients.\n"
      + "It performs no network request, Team sharing, or Runtime configuration changes.\n",
  };
  for (const [name, contents] of Object.entries(files)) await writeFile(join(directory, name), contents, { flag: "wx" });
  return { directory, plugin_id: manifest.plugin_uuid };
}
