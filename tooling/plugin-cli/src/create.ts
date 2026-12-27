import { randomUUID } from "node:crypto";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { UI_FORMAT_VERSIONS } from "@molis-ai/molis-work-contracts/platform/ui";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SAMPLE_STYLE, SAMPLE_WORDS, sampleEntry, sampleManifest, samplePage, sampleReadme } from "./sample-source.js";

export interface CreatePluginProjectInput {
  directory: string;
  /** The plugin's name as people see it; left out, the sample's own. */
  name?: string;
  /** The plugin's UUID; left out, a new one is made (decision 70: the UUID is the plugin). */
  plugin_id?: string;
  /** The author label the install sheet shows; left out, `local`. */
  publisher_id?: string;
}

/**
 * C-05: the locale copy of `--name` only, to avoid tag openers in UI labels (`ui.locale_markup`, `P2-10`) and braces a language file reads as
 * an argument. The manifest and README keep the name exactly as given (决定 91).
 */
function localeCopyOfName(value: string): string {
  return value.replace(/<(?:\/?[a-z][\w:.-]*(?=[\s/>])|[!?])[^<>]*>?/gi, tag => tag.replace("<", "(").replace(">", ")"))
    .replace(/\{([^{}]*)\}/gu, "($1)").trim() || SAMPLE_WORDS.en.name;
}

/** JSON as an author would write it: whatever fits on a line is on one, so the Manifest is read without scrolling past brackets. */
function json(value: unknown, indent = ""): string {
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const list = Array.isArray(value), inner = indent + "  ";
  const parts = list ? value.map(item => json(item, inner)) : Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${json(item, inner)}`);
  const line = list ? `[${parts.join(", ")}]` : parts.length ? `{ ${parts.join(", ")} }` : "{}";
  if (indent && indent.length + line.length <= 140 && !line.includes("\n")) return line;
  return `${list ? "[" : "{"}\n${parts.map(part => inner + part).join(",\n")}\n${indent}${list ? "]" : "}"}${indent ? "" : "\n"}`;
}

export async function createPluginProject(input: CreatePluginProjectInput): Promise<{ directory: string; plugin_id: string }> {
  const plugin_id = input.plugin_id ?? randomUUID(), typed = input.name?.trim(), directory = resolve(input.directory);
  const sample = { plugin_id, publisher_id: input.publisher_id ?? "local", name: typed || SAMPLE_WORDS.en.name, prefix: `notes-${plugin_id.slice(0, 8)}` };
  const named = typed ? { name: localeCopyOfName(typed) } : {};
  const manifest = sampleManifest(sample);
  // Checked before anything is written, so a value the Manifest refuses leaves no partial project.
  parsePluginManifest(JSON.parse(JSON.stringify(manifest)));
  const files: Record<string, string> = {
    "manifest.json": json(manifest),
    "index.mjs": sampleEntry(sample),
    "client.mjs": samplePage(sample),
    "client.css": SAMPLE_STYLE,
    ...Object.fromEntries(Object.entries(SAMPLE_WORDS).map(([locale, words]) => [`locales/${locale}.json`, json({ format_version: UI_FORMAT_VERSIONS.locale, owner: plugin_id, locale,
      messages: Object.fromEntries(Object.entries({ ...words, ...named }).map(([key, text]) => [`${sample.prefix}.${key}`, text])) })])),
    "package.json": json({ name: plugin_id, version: "0.0.0", private: true, type: "module",
      files: ["index.mjs", "client.mjs", "client.css", "manifest.json", "locales", "README.md"],
      dependencies: { "@molis-ai/molis-work-plugin-sdk": "0.0.0" } }),
    "README.md": sampleReadme(sample),
  };
  await mkdir(directory, { recursive: true });
  if ((await readdir(directory)).length) throw pluginErrors.package_invalid("Plugin project directory is not empty", { key: "workbench.plugin-cli.error.directory-occupied", args: { directory: input.directory } });
  await mkdir(join(directory, "locales"));
  for (const [name, contents] of Object.entries(files)) await writeFile(join(directory, name), contents, { flag: "wx" });
  return { directory, plugin_id };
}
