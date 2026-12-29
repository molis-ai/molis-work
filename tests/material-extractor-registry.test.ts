import assert from "node:assert/strict";
import test from "node:test";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { materialExtractors, type MaterialExtractorEntry } from "@molis-ai/molis-work-contracts/services/materials";
import { effectivePluginManifests } from "@molis-ai/molis-work-app-local-host/testing";
import { codeBundle, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { servicesCode } from "./fixtures/code-package-services.js";
import { installedPackageHost, sandboxTimeout } from "./fixtures/installed-package-host.js";

test("installing an external reader makes its files discoverable in its project, including in the plugin worker", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  const project = h.reference.project_id;
  const person = { ...h.person, locale: "ja" as const };
  const file = { path: "notes/雨.FIELD.LOGBOOK" };
  const capability = "fixture.field.read", lookup = "fixture.field.lookup";
  const query = (projectId: string, path = file.path) => materialExtractors(effectivePluginManifests(projectId, h.home), { path });
  assert.deepEqual(query(project), []);
  const byMime = { path: "notes/観察", mime_type: "text/plain; charset=utf-8" };
  await h.install(codeBundle(undefined, (files, manifest) => {
    const base = manifest.actions![0]!;
    const reader = { ...base, capability_id: capability, action: { ...base.action, local_id: "field.read",
      input_schema: { type: "object", properties: { file_name: { type: "string" }, data_base64: { type: "string" } }, required: ["file_name", "data_base64"] }, output_schema: { type: "string" } } };
    const list = { ...base, capability_id: lookup, action: { ...base.action, local_id: "field.lookup",
      input_schema: { type: "object", properties: { path: { type: "string" }, mime_type: { type: "string" } }, required: ["path"] }, output_schema: { type: "array", items: { type: "object" } } } };
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [lookup]: "return services.materials.extractors(input);", [capability]: "return JSON.parse(Buffer.from(input.data_base64, 'base64').toString('utf8')).observation;" });
    return { ...manifest, permissions: [...manifest.permissions, { permission: "materials:read", reason: "List available readers" }],
      actions: [reader, list], file_handlers: [{ extensions: [".field.logbook"], mime_types: ["text/*"], skip_directories: ["scratch"], extract_action: capability }] };
  }));
  const matches = await h.client.invoke(person, { provider_id: PACKAGE_PLUGIN_ID, capability_id: lookup }, file) as MaterialExtractorEntry[];
  assert.deepEqual(matches.map(row => [row.plugin_uuid, row.extractor]), [[PACKAGE_PLUGIN_ID, capability]]);
  assert.deepEqual(await h.client.invoke(person, { provider_id: PACKAGE_PLUGIN_ID, capability_id: lookup }, byMime), matches);
  assert.deepEqual(query(project, "scratch/雨.field.logbook"), []);
  assert.deepEqual(query("another-project"), []);
  const text = "  観察記録\n  雨が降った。";
  const reader = matches[0]!;
  const upload = { file_name: file.path.split("/").at(-1), data_base64: Buffer.from(JSON.stringify({ observation: text })).toString("base64") };
  assert.equal(await h.client.invoke(person, { provider_id: reader.plugin_uuid!, capability_id: reader.extractor }, upload), text);
  await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
  assert.deepEqual(query(project), []);
  await h.control("enable", { plugin_id: PACKAGE_PLUGIN_ID });
  assert.deepEqual(query(project), matches);
  await h.control("uninstall", { plugin_id: PACKAGE_PLUGIN_ID, keep_data: true });
  assert.deepEqual(query(project), []);
});
