import "./fixtures/host-provisions.js";
import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import assert from "node:assert/strict";
import test from "node:test";
import { projectRuntimeDeclarations } from "../apps/local-host/dist/plugin-registry.js";
import { isPreinstalledDefinition, isPreinstalledRecord, PREINSTALLED_PACKAGES, preinstalledRelease } from "../apps/local-host/dist/preinstalled-packages.js";
import { packageAgentBodies } from "../apps/local-host/dist/installed-code-definition.js";
import { installedPackage, PluginPackageStore } from "../apps/local-host/dist/plugin-package-store.js";
import { exportablePackage } from "../apps/local-host/dist/installed-release.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pluginManifestDigest } from "@molis-ai/molis-work-plugin-runtime";
import { BUILTIN_DEFINITIONS, SHIPPED_PARTS } from "./fixtures/builtin-definitions.js";

/**
 * A Manifest names its prompts and methods; the plugin's definition ships their bodies beside it (`prompt_bodies`, `agent_skills`,
 * PG-051). A declared prompt without a body starts an Agent with an empty role, and nothing fails until someone reads the transcript.
 * The other way round is as quiet: a prompt file no Manifest declares is never registered, so it never reaches the person's settings.
 */

test("RAC-192 the built-in definitions are the whole catalog", () => {
  for (const { definition, manifest } of SHIPPED_PARTS) {
    assert.equal(definition.manifest.plugin_uuid, manifest.plugin_uuid);
    assert.deepEqual(definition.manifest.prompts, manifest.prompts, manifest.plugin_uuid);
    assert.deepEqual(definition.manifest.agent, manifest.agent, manifest.plugin_uuid);
    assert.deepEqual(definition.manifest.methods, manifest.methods, manifest.plugin_uuid);
  }
  // A platform part the runtime hosts (`system.*`, Shelf since 44B) ships a definition too, but is no catalog entry.
  const listed = BUILTIN_DEFINITIONS.map(definition => definition.manifest.plugin_uuid)
    .filter(id => !id.startsWith("system.")).sort();
  const catalog = projectRuntimeDeclarations();
  assert.deepEqual(listed, catalog.map(entry => entry.manifest.plugin_uuid).sort(), "include plugins without a workbench surface");
  const code = (entry: (typeof catalog)[number]) => preinstalledRelease(entry).packaged.code;
  assert.deepEqual(catalog.filter(entry => code(entry)?.clientSha256).map(entry => entry.manifest.plugin_uuid).sort(),
    PAGE_REGISTRATIONS.filter(entry => entry.workbench.clientFactory).map(entry => entry.manifest.plugin_uuid).sort(), "the workbench and Host agree on every page");
  // 129-6 ④a: every page's stylesheet is in its package (`client.css`), the one its frame links.
  assert.deepEqual(catalog.filter(entry => code(entry)?.styleSha256).map(entry => entry.manifest.plugin_uuid).sort(),
    PAGE_REGISTRATIONS.filter(entry => entry.workbench.stylesheet?.trim()).map(entry => entry.manifest.plugin_uuid).sort(), "and on every page's stylesheet");
});

test("129-6 each preinstalled package ships the prompts, methods and skills its plugin's own definition carries", () => {
  const listed = new Map(projectRuntimeDeclarations().map(entry => [entry.manifest.plugin_uuid, entry]));
  let compared = 0;
  for (const { definition, manifest } of SHIPPED_PARTS) {
    const entry = listed.get(manifest.plugin_uuid);
    if (!entry) continue; // Shelf is the platform's own part, not a preinstalled package.
    const packaged = packageAgentBodies(preinstalledRelease(entry)), id = manifest.plugin_uuid;
    assert.deepEqual(packaged.prompt_bodies ?? {}, definition.prompt_bodies ?? {}, `${id}: prompts`);
    assert.deepEqual(packaged.methods ?? [], definition.methods ?? [], `${id}: methods`);
    assert.deepEqual(packaged.agent_skills ?? [], definition.agent_skills ?? [], `${id}: agent skills`);
    compared += 1;
  }
  assert.equal(compared, listed.size, "every preinstalled package is compared");
});

test("RAC-192 every built-in Agent declaration's definition ships a body for each prompt and method it names", () => {
  const roles = projectRuntimeDeclarations().filter(row => row.manifest.agent).map(row => row.manifest.plugin_uuid).sort();
  assert.deepEqual(BUILTIN_DEFINITIONS.filter(row => row.manifest.agent && !row.manifest.plugin_uuid.startsWith("system."))
    .map(row => row.manifest.plugin_uuid).sort(), roles);
  const declaring = BUILTIN_DEFINITIONS.filter(definition => definition.manifest.prompts?.length || definition.manifest.agent);
  for (const definition of declaring) {
    const declared = definition.manifest.agent, id = definition.manifest.plugin_uuid;
    const body = (prompt: string) => definition.prompt_bodies?.[prompt]?.trim();
    const prompts = (definition.manifest.prompts ?? []).map(prompt => prompt.prompt_id);
    for (const prompt of prompts) assert.ok(body(prompt), `${id} declares prompt ${prompt} without a body`);
    assert.deepEqual(Object.keys(definition.prompt_bodies ?? {}).sort(), [...prompts].sort(), `${id} ships a prompt file nothing declares`);
    if (!declared) continue;
    const summary = declared.conversation?.full?.prompt_id;
    if (summary) assert.ok(body(summary), `${id} declares the summary prompt ${summary} without a body`);
    for (const skill of declared.skills ?? []) {
      const method = definition.agent_skills?.find(s => s.skill_id === skill.skill_id);
      assert.ok(method?.body.trim(), `${id} declares method ${skill.skill_id} without a body`);
    }
  }
});

test("RAC-192 a built-in definition whose Manifest declares no Agent ships no Agent texts", () => {
  for (const definition of BUILTIN_DEFINITIONS.filter(item => item.manifest.agent === undefined)) {
    const id = definition.manifest.plugin_uuid;
    assert.deepEqual((definition.manifest.prompts ?? []).filter(prompt => prompt.kind === "agent"), [], `${id} declares role prompts without declaring an Agent`);
    assert.deepEqual(definition.agent_skills ?? [], [], `${id} ships Agent methods without declaring an Agent`);
  }
});

test("129-6 only the Host's reader of the release list marks a Manifest as already checked: the Runtime's public entry does not offer it", async () => {
  const runtime: Record<string, unknown> = await import("@molis-ai/molis-work-plugin-runtime");
  assert.equal("freezeReleaseManifest" in runtime, false);
  const door = await import("@molis-ai/molis-work-plugin-runtime/release-manifest");
  assert.equal(typeof door.freezeReleaseManifest, "function");
});

/** A row as a damaged or forged table could hold it, with no Manifest digest at all (the type requires one). */
const withoutManifestDigest = (row: { plugin_id: string; package_digest?: string }) => row as Parameters<typeof isPreinstalledRecord>[0];

test("129-6 an installation's package is found one way: a listed (UUID, digest) from the application folder, any other from the Home", () => {
  const home = mkdtempSync(join(tmpdir(), "molis-work-preinstalled-resolver-"));
  try {
    for (const entry of projectRuntimeDeclarations()) {
      const record = { plugin_id: entry.plugin_uuid, package_digest: entry.package_digest, manifest_digest: entry.manifest_digest, package_source: "release" as const };
      const release = installedPackage(record, { home }), id = entry.plugin_uuid;
      // The list's Manifest digest is the one the Runtime computes (on a copy: the list's own object keeps the build's digest); a row naming the
      // package but not its Manifest is not the listed package.
      assert.equal(entry.manifest_digest, pluginManifestDigest(structuredClone(entry.manifest)), id);
      assert.equal(isPreinstalledRecord(withoutManifestDigest({ plugin_id: id, package_digest: entry.package_digest })), false, `${id}: no Manifest digest`);
      assert.equal(release.packaged.manifest, entry.manifest, id);
      assert.equal(release.digest, entry.package_digest, id);
      assert.deepEqual(packageAgentBodies(release), packageAgentBodies(preinstalledRelease(entry)), `${id}: bodies`);
      // Read the same with no Home: a standalone library has only the application's folder.
      assert.equal(installedPackage(record), release, id);
      const store = new PluginPackageStore(home);
      assert.equal(store.load(id, entry.package_digest), release, id);
      assert.equal(store.installedManifest({ ...record, manifest_digest: pluginManifestDigest(entry.manifest) }), entry.manifest, id);
      assert.equal(store.installedManifest({ ...record, manifest_digest: "0".repeat(64) }), undefined, `${id}: another Manifest is not the listed one`);
      assert.ok(isPreinstalledRecord(record) && PREINSTALLED_PACKAGES.has(id) && PREINSTALLED_PACKAGES.matches(id, entry.package_digest, entry.manifest_digest), id);
      assert.equal(PREINSTALLED_PACKAGES.matches(id, entry.package_digest, "0".repeat(64)), false, `${id}: the listed bytes with another Manifest`);
    }
    const [entry] = projectRuntimeDeclarations();
    const other = { plugin_id: entry!.plugin_uuid, package_digest: "f".repeat(64), manifest_digest: entry!.manifest_digest, package_source: "release" as const };
    assert.equal(isPreinstalledRecord(other), false);
    assert.equal(isPreinstalledRecord({ plugin_id: entry!.plugin_uuid, manifest_digest: entry!.manifest_digest }), false, "a row with no package is not the listed package");
    assert.equal(isPreinstalledDefinition({ manifest: entry!.manifest, package_digest: entry!.package_digest }), false, "only in the extension process");
    assert.equal(isPreinstalledDefinition({ manifest: entry!.manifest, package_digest: entry!.package_digest, execution: "sandbox" }), true);
    // A row the release's list installed whose package this release no longer lists: withdrawn, and only that plugin fails.
    assert.throws(() => installedPackage(other, { home }), (error: { code?: string; text_key?: string }) =>
      error.code === "plugin.package_withdrawn" && error.text_key === "workbench.plugin-package.error.withdrawn");
    // The same digest on a row the person installed is their own package, and a Home that lost it says it is missing, not withdrawn.
    const { package_source: _release, ...own } = other;
    assert.throws(() => installedPackage(own, { home }), (error: { code?: string; text_key?: string }) =>
      error.code === "plugin.package_missing" && error.text_key === "workbench.plugin-package.error.missing");
    // S-75: the listed bytes are that listed package only for its own UUID and Manifest. A row naming them under another Manifest digest or
    // another UUID runs nothing, whoever installed it, never the listed package and never a Home copy.
    const [, second] = projectRuntimeDeclarations();
    const listedBytes = { plugin_id: entry!.plugin_uuid, package_digest: entry!.package_digest, manifest_digest: entry!.manifest_digest };
    for (const row of [{ ...listedBytes, manifest_digest: "0".repeat(64) }, { ...listedBytes, plugin_id: second!.plugin_uuid, manifest_digest: second!.manifest_digest }]) {
      for (const source of [{ package_source: "release" as const }, {}]) {
        const invalid = (error: { code?: string; text_key?: string }) => error.code === "plugin.package_invalid" && error.text_key === "common.error.invalid";
        assert.throws(() => installedPackage({ ...row, ...source }, { home }), invalid, JSON.stringify(row));
        assert.throws(() => new PluginPackageStore(home).installed({ ...row, ...source }), invalid, JSON.stringify(row));
      }
    }
    assert.throws(() => new PluginPackageStore(home).keptText(entry!.plugin_uuid, entry!.package_digest), (error: { code?: string; text_key?: string }) =>
      error.code === "plugin.package_invalid" && error.text_key === "workbench.plugin-package.error.preinstalled");
    // 129-6 ⑤a: the kit's and the Skill catalog's export flag follow the export's own rule (`exportablePackage`): a content package the Home
    // keeps. The listed bytes are never one, even under a content-only Manifest; a code package is not one, wherever it is kept.
    const contentOnly = { ...entry!.manifest, entrypoints: [] };
    assert.equal(exportablePackage({ plugin_id: entry!.plugin_uuid, package_digest: entry!.package_digest }, contentOnly), false, "the listed bytes");
    assert.equal(exportablePackage({ plugin_id: entry!.plugin_uuid, package_digest: "f".repeat(64) }, contentOnly), true, "a content package the Home keeps");
    assert.equal(exportablePackage({ plugin_id: entry!.plugin_uuid, package_digest: "f".repeat(64) }, entry!.manifest), false, "a code package");
    assert.throws(() => new PluginPackageStore(home).discard(entry!.plugin_uuid, entry!.package_digest), (error: { code?: string }) => error.code === "plugin.package_invalid");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
