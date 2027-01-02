import { fixedUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readFileSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { openHomePluginStore, PluginPackageStore, PREINSTALLED_LIST, readKeptPackage } from "@molis-ai/molis-work-app-local-host/testing";
import { parsePluginPackage, PluginRuntime, SqlitePluginRuntimeRepository } from "@molis-ai/molis-work-plugin-runtime";
import { releaseHeldHomeSqlite } from "@molis-ai/molis-work-storage";
import { codeBundle, packageAuthor, PACKAGE_ACTIONS } from "./code-package.js";
import { ISOLATED_OWNERS } from "./isolated-host.js";

// 129-6 ③: one plugin the release preinstalls and one a person installed, in the same Home, so a test can ask the same question of both.

export const WORDED_PLUGIN_ID = "0f6b8f0e-31f4-4b8e-9d2a-5c7e1a9b3d21";
export const WORDED_LOCALES = ["en", "zh", "ja"] as const;
export type WordedLocale = typeof WORDED_LOCALES[number];

/** The installed package's own words, by key, in each language its files have. */
const WORDS: Record<WordedLocale, Record<string, string>> = {
  en: { "worded.name": "Worded notes", "worded.list": "List worded notes" },
  zh: { "worded.name": "有词的笔记", "worded.list": "列出有词的笔记" },
  ja: { "worded.name": "ことばのノート", "worded.list": "ことばのノート一覧" },
};

/** A code package with its own language files under `pluginId`: its name and its list action's title are words of its own. */
function wordedBundle(pluginId: string) {
  return codeBundle(packageAuthor("worded"), (files, manifest) => {
    for (const locale of WORDED_LOCALES) files[`locales/${locale}.json`] = JSON.stringify({ format_version: 1, owner: pluginId, locale, messages: WORDS[locale] });
    manifest.name_text = { key: "worded.name" };
    manifest.ui = { contributions: [], locales: { default: "en", available: [...WORDED_LOCALES], text_prefix: "worded" } };
    manifest.actions = (manifest.actions ?? []).map(row => row.capability_id === PACKAGE_ACTIONS.list ? { ...row, action: { ...row.action, title_text: { key: "worded.list" } } } : row);
  }, { pluginId, name: "Worded raw name" });
}

/** The worded package under `pluginId`, as an install keeps it: the bundle read through the package reader first. */
export function wordedPackage(pluginId: string = WORDED_PLUGIN_ID) {
  const bundle = parsePluginPackage(JSON.parse(JSON.stringify(wordedBundle(pluginId))));
  return { bundle, pkg: readKeptPackage(bundle.payload) };
}

/** A word of a listed package, read straight from its file in the application's folder: what the Host should show for it. */
export function listedWord(manifest: PluginManifest, locale: string, key: string): string {
  const entry = PREINSTALLED_LIST.find(item => item.plugin_uuid === manifest.plugin_uuid);
  if (!entry) throw new Error(`${manifest.plugin_uuid} is not listed`);
  const file = new URL(`../../apps/local-host/dist/preinstalled-plugins/${entry.plugin_uuid}/${entry.package_digest}/locales/${locale}.json`, import.meta.url);
  const word = (JSON.parse(readFileSync(file, "utf8")) as { messages: Record<string, string> }).messages[key];
  if (word === undefined) throw new Error(`${manifest.plugin_uuid} has no ${key} in ${locale}`);
  // Nobody has named the Assistant here: the Host puts the platform's word where its name goes.
  return fixedUiText(word, locale) ?? word;
}

/**
 * A Home whose release packages are installed (as a Host opens it, 129-6 ②) and one package a person installed, its row and kept
 * files written as an install writes them; nothing of either runs.
 */
export async function homeWithWordedPackage(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "worded-installations-")));
  t.after(async () => { releaseHeldHomeSqlite(home); await rm(home, { recursive: true, force: true }); });
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  const { bundle, pkg } = wordedPackage();
  const kept = new PluginPackageStore(home).save(bundle, pkg);
  const { db } = openHomePluginStore(home);
  try {
    new PluginRuntime(new SqlitePluginRuntimeRepository(db), undefined, { owners: ISOLATED_OWNERS }).install({
      definition: { manifest: pkg.manifest, execution: "sandbox", package_digest: kept.digest, start() { throw new Error("reading words must not start the plugin"); } },
      deployment: "local", grants: ["storage:private"],
    });
  } finally { db.close(); }
  return { home, manifest: pkg.manifest, word: (locale: WordedLocale, key: string) => WORDS[locale][key] };
}
