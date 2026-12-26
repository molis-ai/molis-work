import { randomUUID } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { UI_FORMAT_VERSIONS } from "@molis-ai/molis-work-contracts/platform/ui";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { reminderActions, samplePageSource, samplePluginSource, sampleStateMachine, samplePluginActions, sampleManifestWords, sampleArtifactType } from "./sample-source.js";

export interface CreatePluginProjectInput {
  directory: string;
  /** The plugin's name as people see it; left out, the sample's own. */
  name?: string;
  /** Add a local sample service and polling source with this id. */
  source?: string;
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
    "main.source": "Sources: {names}",
    "error.result-missing": "This sample result is no longer available. Save a new one and try again.",
    "main.title": "Local Plugin Sample",
    "permission.artifact-read.reason": "Read previously saved versions of sample results",
    "permission.artifact-write.reason": "Save sample results into the artifact library",
    "permission.storage-private.reason": "Save private counter data for this sample plugin",
    "agent-prompt.helper.title": "Helper",
  },
  zh: {
    "main.saved": "已保存的结果：{count}",
    "main.saved-count": "已保存 {count} 个结果",
    "main.source": "来源：{names}",
    "error.result-missing": "这条示例结果已经不在了，请重新保存后再试。",
    "main.title": "本地插件样例",
    "permission.artifact-read.reason": "读取先前保存的示例结果版本",
    "permission.artifact-write.reason": "将示例结果保存到成果库",
    "permission.storage-private.reason": "在本地保存这个示例插件的计数数据",
    "agent-prompt.helper.title": "小助手",
  },
  ja: {
    "main.saved": "保存済みの結果：{count}",
    "main.saved-count": { plural_arg: "count", forms: { other: "{count} 件の結果を保存しました" } },
    "main.source": "出典：{names}",
    "error.result-missing": "このサンプル結果は見つかりません。もう一度保存してからお試しください。",
    "main.title": "ローカルプラグインサンプル",
    "permission.artifact-read.reason": "保存済みのサンプル結果バージョンを読み取ります。",
    "permission.artifact-write.reason": "サンプルの結果を成果ライブラリに保存します。",
    "permission.storage-private.reason": "このサンプルプラグイン専用のカウントデータをローカルに保存します。",
    "agent-prompt.helper.title": "ヘルパー",
  },
};

export async function createPluginProject(given: CreatePluginProjectInput): Promise<{ directory: string; plugin_id: string }> {
  const input = { ...given, plugin_id: given.plugin_id ?? randomUUID(), publisher_id: given.publisher_id ?? "local" };
  const name = given.name?.trim();
  const safeLocaleName = name ? localeCopyOfName(name) : undefined;
  // The scaffold keys its words by the plugin's own UUID (its ui.locales.text_prefix); an author may rename the prefix to a short word.
  const owner = input.plugin_id;
  const words = sampleManifestWords();
  const directory = resolve(input.directory);

  const resultType = sampleArtifactType(input.plugin_id);
  const manifestJson = JSON.stringify({
    plugin_uuid: input.plugin_id,
    name: name || "Local Plugin Sample", name_text: words.name,
    publisher: { publisher_id: input.publisher_id },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: words.permissions,
    actions: [...samplePluginActions(owner), ...reminderActions(owner)],
    ...(input.source === undefined ? {} : {
      connection_services: [{ service_id: input.source, title: "Local sample", group_id: "work", summary: "Sample results on this device",
        auth_kind: "none", auth: { methods: [] }, capabilities: [{ label: "Read sample results", fulfillment: "live" }] }],
      integrations: [{ integration_id: input.source, service_id: input.source, kind: "source" }],
    }),
    databases: {
      partition: {
        version: 1,
        schema: "CREATE TABLE IF NOT EXISTS sample_reminders (entry_key TEXT PRIMARY KEY, title TEXT NOT NULL, due_at TEXT NOT NULL);",
        read_permission: "storage:private",
        write_permission: "storage:private",
      },
    },
    prompts: [{ prompt_id: "helper", kind: "agent", class: "editable", reply_language: "follow", title: words.helper }],
    agent: {
      roles: [{ role_id: "helper", name: "Helper", prompts: ["helper"], execution: "operate" }],
    },
    methods: [{
      skill_id: "guide",
      name: "Plugin guide",
      summary: "Guide for using this sample plugin.",
      description: "Guide for using this sample plugin.",
      tools: [],
      applies_to: "both",
      body: "skills/guide/SKILL.md",
    }],
    state_machines: [sampleStateMachine(input.plugin_id)],
    artifacts: { produces: [resultType],
      consumes: [{ artifact_type_id: resultType.artifact_type_id, schema_version: resultType.schema_version }] },
    ui: { contributions: [owner + ".main"],
      views: [{ view_id: "main", slot: "navigator", title: name || "Local Plugin Sample", title_text: words.name, icon: "note",
        stage_data: { action: owner + ".results.read" } }],
      locales: { default: "en", available: Object.keys(SAMPLE_WORDS), text_prefix: owner } },
  }, (field, value) => field === "key" && typeof value === "string" ? value.replace(/^notes\./u, `${owner}.`) : value, 2);
  const manifest = parsePluginManifest(JSON.parse(manifestJson));
  // The sample's text_prefix (in its Manifest only) is its own plugin_uuid, so two samples made side by side never share a prefix; an author
  // renames it to a short word there, and its keys follow.
  const localeFiles = Object.fromEntries(Object.entries(SAMPLE_WORDS).map(([locale, words]) => [`locales/${locale}.json`, JSON.stringify({ format_version: UI_FORMAT_VERSIONS.locale,
    owner: input.plugin_id, locale, messages: Object.fromEntries(Object.entries(words).map(([key, text]) => [`${owner}.${key}`, key === "main.title" && safeLocaleName ? safeLocaleName : text])) }, null, 2) + "\n"]));
  const files: Record<string, string> = {
    "manifest.json": manifestJson + "\n",
    "client.mjs": samplePageSource.replaceAll('"notes.', `"${owner}.`),
    "index.mjs": samplePluginSource.replaceAll('"notes.', `"${owner}.`),
    "prompts/helper.md": "# Helper Role\n\nYou look after the person's reminders in this plugin. Schedule one when they ask for it, and say which was delivered last when they want to know. When the time is not clear, ask them.\n",
    "skills/guide/SKILL.md": "---\nname: guide\ndescription: Guide for using this sample plugin.\napplies_to: both\n---\n\nFind the action \"Read reminder status\" to see which reminder was delivered last and how many were. Find \"Schedule a reminder\" to add one: give it the time it is due and the words to show.\n",
    ...localeFiles,
    "package.json": JSON.stringify({ name: input.plugin_id.replaceAll(".", "-"), version: "0.0.0", private: true,
      type: "module",
      files: ["index.mjs", "client.mjs", "manifest.json", "locales", "prompts", "skills", "README.md"],
      dependencies: { "@molis-ai/molis-work-plugin-sdk": "0.0.0" } }, null, 2) + "\n",
    "README.md": `# ${name || "Local Plugin Sample"}\n\n` + "This is a local development sample, not a reviewed marketplace release.\n"
      + "The plugin UUID identifies the installation. The author label appears in its preview.\n\n"
      + "Install the matching local Molis Work SDK distribution, then run through the Molis Work application Host.\n"
      + "The manifest registers health, results.read, results.publish, results.preview, status and reminders.schedule with the common action service.\n"
      + "Interface words use stable keys and the declared locales/en.json, locales/zh.json and locales/ja.json. molis-work plugin dev runs it; molis-work plugin pack checks and packs it.\n"
      + "The saved result type has a display name and a preview action of its own, which every Artifact type a plugin pins must declare.\n"
      + "The result state machine is declared in manifest.json. Each save checks the state before writing.\n"
      + "With a source, each poll invokes the same registered publish action; the UI displays the original private counter.\n"
      + "Health can be explicitly authorized for MCP. Personal results use the local startup owner's identity and are not exposed to other clients.\n"
      + "It performs no network request, Team sharing, or Runtime configuration changes.\n",
  };
  // Validate and render the whole project first, so a malformed manifest leaves no partial scaffold.
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length) throw pluginErrors.package_invalid("Plugin project directory is not empty", { key: "workbench.plugin-cli.error.directory-occupied", args: { directory: input.directory } });
  await mkdir(join(directory, "locales"));
  await mkdir(join(directory, "prompts"));
  await mkdir(join(directory, "skills/guide"), { recursive: true });
  for (const [name, contents] of Object.entries(files)) await writeFile(join(directory, name), contents, { flag: "wx" });
  return { directory, plugin_id: manifest.plugin_uuid };
}
