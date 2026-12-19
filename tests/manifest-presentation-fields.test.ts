import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { pluginMarketCards } from "@molis-ai/molis-work-app-workbench";
import { pluginPackageProblems } from "../scripts/gates/home-runtime-entries.mjs";
import { WORKSPACE_PACKAGES } from "../scripts/workspace-packages.mjs";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { declarationManifest, manifestProblems } from "./fixtures/declaration-manifest.js";

// RAC-568 (specs/archive/repository-anti-corruption/slices/w5-02-registry.md §B2, PG-065): what the market and the page heading show is the
// plugin's own declaration, so it is in the Manifest like every other plugin's: `summary`. The fields the Host trusts
// (personal, companions, the Home Runtime, …) stay on the trusted registration.

const root = fileURLToPath(new URL("..", import.meta.url));

test("RAC-568 the market's line is read from the Manifest, and no registration says it", () => {
  const cards = new Map(pluginMarketCards(pagePluginDirectory()).map(card => [card.id, card]));
  for (const entry of PAGE_REGISTRATIONS) {
    assert.equal(Object.hasOwn(entry, "summary"), false, `${entry.manifest.plugin_uuid}'s registration has no summary`);
    const card = cards.get(entry.manifest.plugin_uuid);
    if (card) assert.equal(card.copy, entry.manifest.summary, `${entry.manifest.plugin_uuid}'s card says its Manifest's summary`);
  }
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
