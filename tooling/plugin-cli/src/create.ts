import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { UI_FORMAT_VERSIONS } from "@molis-ai/molis-work-contracts/platform/ui";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { samplePluginSource, sampleStateMachine, samplePluginActions, samplePluginPermissions, sampleArtifactType } from "./sample-source.js";

export interface CreatePluginProjectInput {
  directory: string;
  plugin_id: string;
  publisher_id: string;
  binding_signature: string;
}

/** The sample's words, one file per language (`locales/<language>.json`, trilingual en/zh/ja by default); values must not contain `<>&"'`. */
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

export async function createPluginProject(input: CreatePluginProjectInput): Promise<{ directory: string; plugin_id: string }> {
  // The scaffold keys its words by the plugin's own UUID (its ui.locales.text_prefix); an author may rename the prefix to a short word.
  const owner = input.plugin_id;
  const resultType = sampleArtifactType(input.plugin_id);
  const manifest = parsePluginManifest({
    plugin_uuid: input.plugin_id, version: "2.0.0",
    name: "Local Plugin Sample", name_text: { key: owner + ".main.title" }, kind: "integration",
    publisher: { publisher_id: input.publisher_id, signature: input.binding_signature },
    entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
    permissions: samplePluginPermissions(owner),
    actions: samplePluginActions(input.plugin_id),
    state_machines: [sampleStateMachine(input.plugin_id)],
    capabilities: { provides: [], consumes: [] },
    artifacts: { produces: [resultType],
      consumes: [{ artifact_type_id: resultType.artifact_type_id, schema_version: resultType.schema_version }] },
    ui: { contributions: [input.plugin_id + ".main"], locales: { default: "en", available: Object.keys(SAMPLE_WORDS), text_prefix: owner } },
  });
  const directory = resolve(input.directory);
  // Exclusive directory creation: never overwrite a developer's existing project, even an empty one.
  await mkdir(directory);
  await mkdir(join(directory, "locales"));
  // The sample's text_prefix (in its Manifest only) is its own plugin_uuid, so two samples made side by side never share a prefix; an author
  // renames it to a short word there, and its keys follow.
  const localeFiles = Object.fromEntries(Object.entries(SAMPLE_WORDS).map(([locale, words]) => [`locales/${locale}.json`, JSON.stringify({ format_version: UI_FORMAT_VERSIONS.locale,
    owner: input.plugin_id, locale, messages: Object.fromEntries(Object.entries(words).map(([name, text]) => [`${owner}.${name}`, text])) }, null, 2) + "\n"]));
  const files: Record<string, string> = {
    "manifest.json": JSON.stringify(manifest, null, 2) + "\n",
    "index.mjs": samplePluginSource.replaceAll('t("notes.', `t("${owner}.`),
    ...localeFiles,
    "package.json": JSON.stringify({ name: input.plugin_id.replaceAll(".", "-"), version: "2.0.0", private: true,
      type: "module", files: ["index.mjs", "manifest.json", ...Object.keys(localeFiles), "README.md"],
      dependencies: { "@molis-ai/molis-work-plugin-sdk": "0.0.0" } }, null, 2) + "\n",
    "README.md": "# Local Plugin Sample\n\nThis is a local development sample, not a reviewed marketplace release.\n"
      + "The supplied publisher signature is a binding identity, not proof of cryptographic signing.\n\n"
      + "Install the matching local Molis Work SDK distribution, then run through the Molis Work application Host.\n"
      + "The manifest registers health, results.read, results.publish and results.preview with the common action service.\n"
      + "Interface words use stable keys and the declared locales/en.json, locales/zh.json and locales/ja.json. Run molis-work plugin validate before packaging.\n"
      + "The saved result type has a display name and a preview action of its own, which every Artifact type a plugin pins must declare.\n"
      + "The result state machine is declared in manifest.json. Each save checks the state before writing.\n"
      + "Each poll invokes the same registered publish action; the UI displays the original private counter.\n"
      + "Health can be explicitly authorized for MCP. Personal results use the local startup owner's identity and are not exposed to other clients.\n"
      + "It performs no network request, Team sharing, or Runtime configuration changes.\n",
  };
  for (const [name, contents] of Object.entries(files)) await writeFile(join(directory, name), contents, { flag: "wx" });
  return { directory, plugin_id: manifest.plugin_uuid };
}
