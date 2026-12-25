import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const CHAPTER = new URL("../../skills/molis-plugin-dev/authoring.md", import.meta.url);

/** Writes the authoring chapter's "One Complete Plugin" into a draft, each file as the chapter shows it, under the draft's own UUID. */
export function writeHandbookPlugin(draft: string, pluginUuid: string): void {
  const section = readFileSync(CHAPTER, "utf8").split("## One Complete Plugin\n")[1]!.split("\n## ")[0]!;
  const files = [...section.matchAll(/^`([\w./-]+)`[^\n]*\n\n```\w+\n([\s\S]*?)\n```$/gmu)].map(([, path, text]) => [path!, text!] as const);
  assert.deepEqual(files.map(([path]) => path), ["manifest.json", "src/index.ts", "src/client.ts", "locales/en.json"]);
  const { plugin_uuid } = JSON.parse(files[0]![1]) as { plugin_uuid: string };
  for (const [path, text] of files) {
    mkdirSync(dirname(join(draft, path)), { recursive: true });
    writeFileSync(join(draft, path), text.replaceAll(plugin_uuid, pluginUuid));
  }
}
