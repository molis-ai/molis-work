import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevisionAt } from "./fixtures/project-plugin-settings.js";
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { pagesActions, pagesContentActions } from "@molis-ai/molis-work-plugin-pages";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { openTestHome } from "./fixtures/test-home.js";
import { queryProbe } from "./fixtures/action-query.js";
import { grantPartitionFixture } from "./fixtures/home-runtime.js";

for (const mode of ["allowed", "source-missing", "pages-removed", "controlled owner unavailable", "removed", "disabled"] as const) test(`AQD-04 Home plugin on a real project HTTP path: ${mode}`, async t => {
  // No Home runtime runs an ordinary plugin since batch 109-3: the probe is a Host fixture plugin that runs in the project's partition.
  const probe = queryProbe(`queryhome-${mode.replaceAll(" ", "-")}`, "project", mode !== "source-missing");
  const pluginId = probe.definition.manifest.plugin_uuid;
  const s = await openTestHome(t, { host: { pluginFixtures: { project: [probe.definition] }, ...mode === "controlled owner unavailable" ? { actionAvailability: (_caller: unknown, action: { capability_id: string }) =>
    action.capability_id === pagesContentActions.read.capability_id
      ? { available: false as const, code: "actions.plugin_disabled", reason: "Controlled owner unavailable" } : { available: true as const } } : {} } }), project = await s.createProject("Home project query", [builtinPluginUuid("pages")]), client = s.host.actionClient(project.reference);
  const request = (path: string, body: unknown, method = "POST", signal?: AbortSignal) => fetch(s.origin + path, { method, signal, headers: { origin: s.origin, "content-type": "application/json",
    "x-molis-work-control-token": s.controlToken, "x-molis-work-idempotency-key": randomUUID() }, body: JSON.stringify(body) });
  // A Host fixture runs in every partition without being added (batch 109-3); installed, it holds what it declares (install means grant).
  const { platform, install } = await grantPartitionFixture(s.host, project, pluginId, probe.definition.manifest.permissions.map(row => row.permission));
  const page = await client.invoke({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: ["pages:write"] }, pagesActions.create,
    { title: "Home query material", markdown: "Native Pages through Home" }) as { document: { id: string } };
  if (mode === "pages-removed") {
    const disabled = await request(`/api/settings/projects/${project.project_id}/plugins`, { plugin_id: builtinPluginUuid("pages"), expected_revision: await projectPluginRevisionAt(s.origin, project.project_id) }, "DELETE");
    assert.equal(disabled.status, 200, await disabled.clone().text());
    assert.equal((await disabled.json()).plugins.includes(builtinPluginUuid("pages")), false, "taken out of the project (batch 107: Pages is no longer personal)");
  }
  const path = `/projects/${project.project_id}/api/plugins/${pluginId}/read`;
  if (mode === "allowed" || mode === "source-missing" || mode === "pages-removed" || mode === "controlled owner unavailable") {
    const response = await request(path, { item_id: page.document.id });
    if (mode === "allowed") {
      assert.equal(response.status, 200, await response.clone().text()); assert.match(await response.text(), /Native Pages through Home/);
      assert.equal(probe.seen.at(-1)!.project_id, project.project_id); assert.equal(probe.seen.at(-1)!.actor_id, LOCAL_PERSON_ACTOR_ID);
    } else {
      if (mode === "source-missing") assert.equal(probe.contexts.at(-1)!.grants.includes("pages:read"), false);
      assert.notEqual(response.status, 200);
      // Pages taken out of the project refuses the delegated read too: a dependency does not keep a plugin available (platform-authority-audience §9.1).
      // An owner the Host holds back is disabled; Pages taken out of the project has no instance here, so the read it depends on is missing.
      if (mode === "controlled owner unavailable") assert.equal((await response.json()).code, "actions.plugin_disabled");
      if (mode === "pages-removed") assert.equal((await response.json()).code, "actions.dependency_missing");
      assert.equal(probe.contexts.at(-1)!.services!.storage!.get("delivered"), null);
    }
    if (mode !== "allowed") {
      const text = await request(path, { text: "Text remains available" });
      assert.equal(text.status, 200, await text.clone().text()); assert.equal(await text.json(), "Text remains available");
    }
    return;
  }
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  // A3 / Q3: both the probe and the person hold this permission over the Host fixture query.
  // The separate Pages cases above exercise the Pages installation's own read grant.
  const target = { ...pagesContentActions.read, capability_id: "query.target",
    action: { ...pagesContentActions.read.action, permissions: ["storage:private"] } };
  await client.discover({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["pages:read"] });
  s.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: "platform", title: "Held query", kind: "system", project_id: project.project_id },
    definitions: [target], handlers: [{ ...target, handle: async () => { entered.resolve(); await release.promise; return { title: "Held", body: "Late content" }; } }] });
  probe.target.current = target;
  const pending = request(path, { item_id: page.document.id });
  try {
    await Promise.race([entered.promise, pending.then(async response => { throw new Error(`Missed query wait: ${response.status} ${await response.text()}`); })]);
    // A Host fixture has no person's door in a project (the plugin settings add and remove catalog plugins, the trust door signed packages):
    // the Host takes it out the way those doors do, uninstalling it (keeping its data) or switching its instance off.
    if (mode === "removed") await platform.runtime.uninstall(install.install_id, { retain_private_data: true });
    else { platform.supervisor.revoke(pluginId); await platform.runtime.stop(install.install_id); }
  } finally { release.resolve(); }
  assert.notEqual((await pending).status, 200);
  if (mode === "disabled") await platform.supervisor.enable(pluginId);
  if (mode === "removed") {
    const again = platform.runtime.install({ definition: probe.definition, deployment: "local", grants: ["storage:private"] }).install;
    await platform.runtime.start(again.install_id);
  }
  assert.equal(probe.contexts.at(-1)!.services!.storage!.get("delivered"), null);
});
