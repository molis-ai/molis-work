import assert from "node:assert/strict";
import test from "node:test";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiPageData } from "@molis-ai/molis-work-contracts/platform/ui";
import { pluginInstallActions } from "@molis-ai/molis-work-app-local-host";
import { artifactsActions } from "@molis-ai/molis-work-module-artifacts";
import { createContextLedger } from "@molis-ai/molis-work-module-context-ledger";
import { pinnedArtifact } from "./fixtures/artifacts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { codeBundle, packageAuthor, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { person, ref } from "./fixtures/home-sandbox.js";
import { installProducers } from "./fixtures/installed-producers.js";

test("a package requests project facts and linked versions as itself, under the current grant", { timeout: 60_000 }, async t => {
  const home = await serveHomeRuntime(t);
  const goals = builtinPluginUuid("goals"), pages = builtinPluginUuid("pages");
  const project = await home.project("Page context", [goals, pages]);
  const { project_id, reference } = project;
  const client = home.host.actionClient(reference), caller = person(project_id);
  const bundle = codeBundle(packageAuthor(), (files, manifest) => {
    const contribution_id = PACKAGE_PLUGIN_ID + ".main";
    manifest.permissions = [{ permission: "artifacts:read", reason: "Display the linked versions" }];
    manifest.ui = { contributions: [contribution_id], views: [{ view_id: "notes", slot: "stage", title: "Notes", contribution_id,
      stage_data: { action: PACKAGE_ACTIONS.list, context: ["artifacts", "creatable_kinds"] } }] };
    const list = manifest.actions![0]!;
    manifest.actions = [{ ...list, action: { ...list.action, output_schema: { type: "object", properties: { artifact_subject_id: { type: "string" } } } } }];
    const descriptor = { contribution_id, kind: "primary-page", label: "Notes", slots: [],
      surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }] };
    files[PLUGIN_PACKAGE_FILES.entry] = `export default { start() { return { actions: [
      { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, version: 1, handle: () => ({ artifact_subject_id: "A" }) }
    ], views: [{ descriptor: ${JSON.stringify(descriptor)} }] }; } };`;
    files[PLUGIN_PACKAGE_FILES.client] = "export default host => { host.root.textContent = host.view.initial.data.artifact_subject_id; };";
  });
  const preview = await client.invoke(caller, ref(pluginInstallActions.preview), { bundle }) as { preview_id: string };
  await client.invoke(caller, ref(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const selected = await home.host.withProject(reference, ({ store, artifacts }) => {
    const plugin_id = "db155760-96b5-4c7f-aa1c-ce05ad88f8c4", artifact_type_id = "io.example.report";
    const release = installProducers(store.db, { plugin_id, artifact_types: [artifact_type_id] });
    const ledger = createContextLedger(store.db, { authorize: () => true });
    const scope = { kind: "personal" as const, id: project_id };
    try {
      const pin = (id: string) => {
        const { artifact } = artifacts.commands.registerVersion({ project_id, actor_id: "owner", artifact_id: id, version: 1,
          artifact_type_id, schema_version: 1, producer: { plugin_id, binding_signature: "fixture" }, ...pinnedArtifact("Report " + id),
          content: { kind: "inline", payload: { private: "not part of the card" } } });
        ledger.commands.put({ actor_id: "owner", scope }, { key: "link:" + id, type: "goal.output", cause: "Linked version",
          source: { module: "plugins", plugin_id: goals, object_type: "goal", id, version: null, scope },
          target: { module: "artifacts", id: artifact.version_uuid, version: null, scope } });
        return artifact.version_uuid;
      };
      pin("B");
      return pin("A");
    } finally { release(); }
  });
  const read = async () => {
    const response = await home.request(`/projects/${project_id}/api/stage/${PACKAGE_PLUGIN_ID}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const { page } = await response.json() as { page: UiPageData };
    assert.deepEqual(page.data, { artifact_subject_id: "A" });
    assert.ok(page.context?.creatable_kinds.some(item => item.plugin_id === pages));
    assert.ok(page.context.artifacts);
    return page.context.artifacts;
  };
  const visible = await read();
  assert.deepEqual(visible.items.map(item => [item.version_uuid, item.selected?.title]), [[selected, "Report A"]]);
  assert.ok(!JSON.stringify(visible).includes("not part of the card"));
  const me = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id };
  const service = home.host.permissions!.service;
  const denied = await service.recordGrant(me, { scope: { kind: "partition", partitionId: project_id }, subjectKey: "plugin:" + PACKAGE_PLUGIN_ID,
    capability: "action:" + artifactsActions.subjectEmbeds.capability_id, origin: "explicit_grant", effect: "deny" });
  const hidden = await read();
  assert.ok(hidden.unavailable);
  assert.deepEqual(hidden.items, []);
  assert.ok(!JSON.stringify(hidden).includes(selected));
  await service.revoke(me, denied.grantId);
  assert.deepEqual(await read(), visible);
});
