import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { declarationRefusal } from "./fixtures/declaration-manifest.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { defineSettingsActions, parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { IMAGES_IMAGE_GENERATION } from "@molis-ai/molis-work-plugin-images";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { ownerFilesProbe, ownerFilesProject } from "./fixtures/plugin-owner-files.js";
import { runningProjectPluginPlatforms } from "@molis-ai/molis-work-app-local-host";

// specs/archive/repository-anti-corruption/slices/pg022-manifest-declarations.md, P3: a plugin's image connections are declared in its
// Manifest (`image_generation`) and nowhere else. A Manifest's own model choice (`settings_entries.model_configuration`) was retired with its
// last owner (Jelly, batch 112-2); the derived `effects.modelSettings` went with the sandbox format (batch 113 X-2a).

const IMAGES = { read_permission: "notes:read", write_permission: "notes:write", generate_permission: "notes:generate" };
const manifest = (extra: Record<string, unknown>, permissions = ["storage:private", "model:invoke", "notes:read", "notes:write", "notes:generate"]) => ({
  plugin_uuid: "2be19f6f-5834-4668-8ffa-2f41b1a12c89", name: "Notes",
  publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
  permissions: permissions.map(permission => ({ permission, reason: "自己的设置" })),
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, ...extra,
});
const settings = defineSettingsActions({ scope: "home",
  read: { capability_id: "probe.preferences.read", title: "读取", description: "读取偏好", permissions: ["storage:private"] },
  write: { capability_id: "probe.preferences.write", effect: "local_write", title: "保存", description: "保存偏好", permissions: ["storage:private"] },
});
/** A Home personal setting of its own, declared the ordinary way; `beside` adds members next to `entries`, `read` and `write`. */
const preferences = (beside: Record<string, unknown> = {}) => ({ actions: [settings.read, settings.write], settings_entries: {
  entries: [{ key: "probe.model", title: { key: "common.save" }, layers: ["personal"], schema: { type: "object",
    required: ["provider_id", "model_id"], properties: { provider_id: { type: "string" }, model_id: { type: "string" } } } }],
  read: { capability_id: settings.read.capability_id }, write: { capability_id: settings.write.capability_id }, ...beside } });

test("RAC-311 the Manifest's image_generation declares its store, names and the permissions the Manifest holds; settings no longer carry a model choice of their own", () => {
  assert.deepEqual(parsePluginManifest(manifest({ image_generation: IMAGES })).image_generation, IMAGES);
  assert.ok(parsePluginManifest(manifest(preferences())).settings_entries, "a model choice kept as an ordinary setting still parses");
  const retired = { key: "probe.model", preference: { store_name: "notes", file_name: "preferences.json" }, custom_provider: { provider_id: "notes-text", display_name: "Notes 模型" },
    actions: { read: settings.read, save: settings.write } };
  assert.throws(() => parsePluginManifest(manifest(preferences({ model_configuration: retired }))), declarationRefusal(/settings_entries\.model_configuration/u));
  for (const [extra, mentions, permissions] of [
    [{ image_generation: "images" }, /image_generation must be an object/u],
    [{ image_generation: { ...IMAGES, bucket: "x" } }, /Unknown fields in image_generation: bucket/u],
    [{ image_generation: { ...IMAGES, generate_permission: "notes:elsewhere" } }, /image_generation\.generate_permission/u],
    [{ image_generation: { ...IMAGES, read_permission: undefined } }, /image_generation\.read_permission/u],
    [{ image_generation: IMAGES }, /image_generation requires declaring model:invoke in permissions/u, ["notes:read", "notes:write", "notes:generate"]],
  ] as const) assert.throws(() => parsePluginManifest(manifest(extra, permissions as string[] | undefined)), declarationRefusal(mentions, "plugin.manifest_invalid"), JSON.stringify(extra));
});

test("RAC-312 Images' image connections are its own Manifest's declaration and no registration names them", () => {
  const find = (id: string) => PAGE_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === id)!;
  assert.equal(find("9be7b865-e8f0-45b5-9a69-56d79237ad94").manifest.image_generation, IMAGES_IMAGE_GENERATION);
  assert.deepEqual(PAGE_REGISTRATIONS.filter(entry => entry.manifest.image_generation).map(entry => entry.manifest.plugin_uuid), ["9be7b865-e8f0-45b5-9a69-56d79237ad94"]);
  for (const entry of PAGE_REGISTRATIONS) assert.equal("image_generation" in entry, false, `${entry.manifest.plugin_uuid}: registration image_generation`);
});

/** The same definition whose Manifest also asks for `extra`, with the `model:invoke` permission image generation needs. */
const declaring = (definition: PluginDefinition, extra: Record<string, unknown>): PluginDefinition => ({ ...definition, manifest: { ...definition.manifest, ...extra,
  permissions: [...definition.manifest.permissions, { permission: "model:invoke", reason: "用模型" }] } });

// Batch 109-3: no plugin is installed into the Home's runtime any more (it runs the Host's own surfaces); a plugin runs in each project it is
// added to. Batch 113 X-2a (direction review v2 §5): image generation is given by Manifest declaration and grant, alike for every plugin, so a
// definition installed beside the Host's start list (the test admits the object to the process, S-75 ⑥) that declares image connections
// starts with the service, bound under the namespace the Host derives from its own UUID.
test("RAC-313 a definition that declares image connections and is not on the Host's start list starts with the service by declaration", async t => {
  const listed = ownerFilesProbe("listedset", "project"), installed = new Set<PluginDefinition>();
  const f = await serveHomeRuntime(t, { pluginFixtures: { project: [listed.withoutFiles()], installed } });
  const project = await f.project("Images beside the start list");
  // Reaching the project's actions opens its plugins' platform.
  await f.host.actionClient(project.reference).discover({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: [] });
  const store = await f.host.withProject(project.reference, runtime => runtime.store);
  const [platform] = await runningProjectPluginPlatforms(store, project.project_id);
  assert.ok(platform, "the project's platform runs");
  const name = "besideimages", beside = ownerFilesProbe(name, "project");
  const definition = declaring(beside.withoutFiles(), { image_generation: { read_permission: beside.read, write_permission: beside.write, generate_permission: beside.write } });
  installed.add(definition); // the test acts as the Host's code here: it admits this one object to the process (S-75 ⑥)
  const { install } = platform.runtime.install({ definition, deployment: "local", grants: [...beside.permissions, "model:invoke"] });
  await platform.runtime.start(install.install_id);
  assert.equal(platform.runtime.get(install.install_id).state, "running", name);
  const images = beside.contexts.at(-1)?.services?.imageGeneration;
  assert.ok(images, `${name}: given image generation by its declaration`);
  assert.deepEqual(images.connections(), [], `${name}: no account the person has not added`);
});

// User decision 2026-11-28 (batch 109): a plugin in a project may generate images, with the person's image connections in the Home. The old
// refusal of a project plugin that declares `image_generation` is gone; what stays is that no connection the person did not set up is there.
test("RAC-314 a project plugin that declares image connections starts with the service, and sees no connection the person has not set up", async t => {
  const home = mkdtempSync(join(tmpdir(), "service-declarations-")), probe = ownerFilesProbe("projectimages", "project");
  const project = ownerFilesProject(home), homeless = ownerFilesProject(home, { withoutHome: true });
  t.after(async () => { try { await project.close(); await homeless.close(); } finally { rmSync(home, { recursive: true, force: true }); } });
  const declaration = { read_permission: probe.read, write_permission: probe.write, generate_permission: probe.write };
  const definition = declaring(probe.withoutFiles(), { image_generation: declaration });
  const report = await project.platform.start([{ definition }]);
  assert.deepEqual(report.running, [probe.id], "the declaration does not stop it");
  const images = probe.contexts.at(-1)!.services?.imageGeneration;
  assert.ok(images, "the project instance is given image generation");
  assert.deepEqual(images.connections(), [], "no account the person has not added");
  const state = images.inspect({ slot_id: "cover", base_url: "https://images.example.test/v1" });
  assert.equal(state.available, false, "nothing to generate with until the person sets up a service");
  assert.equal(state.has_key, false);
  // Without a Home there are no connections to use: the plugin starts, without the service.
  const before = probe.contexts.length;
  await homeless.platform.start([{ definition }]);
  assert.equal(probe.contexts.length, before + 1);
  assert.equal(probe.contexts.at(-1)!.services?.imageGeneration, undefined);
});
