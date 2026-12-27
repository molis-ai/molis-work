import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { listedWord, WORDED_LOCALES } from "./fixtures/worded-installations.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pluginMarketCards } from "@molis-ai/molis-work-app-workbench/testing";
import { pluginPackageProblems } from "../scripts/gates/home-runtime-entries.mjs";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

// RAC-568 (specs/archive/repository-anti-corruption/slices/w5-02-registry.md §B2, PG-065): what the market and the page heading show is the
// plugin's own declaration, so it is in the Manifest like every other plugin's: `summary`. The fields the Host trusts
// (personal, companions, the Home Runtime, …) stay on the trusted registration.

const root = fileURLToPath(new URL("..", import.meta.url));

test("RAC-568 the market's line is read from the Manifest, and no registration says it", () => {
  installHostUiText();
  for (const entry of PAGE_REGISTRATIONS) {
    assert.equal(Object.hasOwn(entry, "summary"), false, `${entry.manifest.plugin_uuid}'s registration has no summary`);
  }
  const listed = PAGE_REGISTRATIONS.map(entry => entry.manifest).filter(manifest =>
    manifest.ui.views?.some(view => ["navigator", "island", "stage"].includes(view.slot)));
  assert.ok(listed.length > 0);
  // Without a dictionary the card shows the original summary. The Host resolves summary_text in the package's own language files.
  const originals = listed.map(manifest => ({ plugin_id: manifest.plugin_uuid, ...projectDirectoryWords(manifest) }));
  const plain = new Map(pluginMarketCards(originals).map(card => [card.id, card.copy]));
  for (const manifest of listed) assert.equal(plain.get(manifest.plugin_uuid), manifest.summary, manifest.plugin_uuid);
  for (const locale of WORDED_LOCALES) runWithLocale(locale, () => {
    const cards = new Map(pluginMarketCards(pagePluginDirectory()).map(card => [card.id, card.copy]));
    for (const manifest of listed) {
      const ref = manifest.summary_text;
      assert.ok(ref && "key" in ref, manifest.plugin_uuid);
      assert.equal(cards.get(manifest.plugin_uuid), listedWord(manifest, locale, ref.key), `${locale} ${manifest.plugin_uuid}`);
    }
  });
});

test("RAC-568 the SDK preserves the owner’s trimmed summary and rejects empty or non-text values", () => {
  const longest = "字".repeat(251);
  for (const parts of [{}, { summary: `  ${longest}  ` }, { summary: "一句话。" }]) {
    assert.equal(manifestProblems(declarationManifest(parts)), "", JSON.stringify(parts));
  }
  for (const summary of ["", "   ", 42, null, ["一句话"]]) {
    assert.throws(() => parsePluginManifest(declarationManifest({ summary })), { code: "plugin.manifest_invalid", text_key: "common.error.invalid", message: /summary.*nonempty text/ }, JSON.stringify(summary));
  }
});

test("RAC-568 a registration that still says summary is refused by the package declaration gate", () => {
  const files = readdirSync(path.join(root, "plugins/native")).map(directory => `plugins/native/${directory}/package.json`);
  const read = (file: string) => { try { return readFileSync(path.join(root, file), "utf8"); } catch { return null; } };
  const feed = "plugins/native/feed/src/registration.ts";
  const edited = (extra: string) => ({ files, read: (file: string) => (file === feed ? read(file)!.replace("  manifest: feedManifest,\n", `  manifest: feedManifest,\n  ${extra},\n`) : read(file)) });
  assert.deepEqual(pluginPackageProblems({ files, read }, WORKSPACE_PACKAGES), [], "the tree as it is passes");
  assert.match(pluginPackageProblems(edited('summary: "订阅来源。"'), WORKSPACE_PACKAGES).join("\n"), /feed\/src\/registration\.ts has key "summary", which PluginRegistration does not declare/);
});
