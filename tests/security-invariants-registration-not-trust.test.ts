import assert from "node:assert/strict";
import test from "node:test";
import { PLATFORM_PLUGIN_REGISTRATIONS } from "@molis-ai/molis-work-app-local-host";
import { homeProbe, partitionInstallation, serveHomeRuntime } from "./fixtures/home-runtime.js";

// RAC-565 (specs/archive/repository-anti-corruption/slices/w5-02-registry.md §B1, S-08, S-15): being built in is the Host's start list, the
// generated `apps/local-host/src/plugin-registry.generated.ts` that lists the workspace's own packages. A plugin that is not on it is not made one
// by what it carries: a `registration` export naming a built-in's key, `bundled` and `personal` is never read. Since batch 109 every plugin runs in
// each partition, so these run the plugin in a project. Who may provide under a plugin id (ac-trust T6, S-68) stays one check elsewhere; these
// assert only the result.

/** What a built-in's package exports beside its plugin, as another package could carry it too. */
const carried = { project_plugin_id: "todo", bundled: true, personal: true, catalog_order: 0 };

test("RAC-565 S-08 S-15 a plugin off the start list that carries a registration is not on it, is not vouched for, and provides under its own plugin id", { timeout: 60_000 }, async t => {
  const probe = homeProbe("carriesregistration", "1.0.0", "project");
  const { host, request, project } = await serveHomeRuntime(t, { pluginFixtures: { project: [Object.assign(probe.definition, { registration: carried })] } });
  const one = await project("Carries a registration");
  assert.equal((await request(`/projects/${one.project_id}/api/plugins/${probe.id}/state`)).status, 200, "it runs in the project, under its own plugin id");
  const { install } = await partitionInstallation(host, one, probe.id);

  assert.equal(PLATFORM_PLUGIN_REGISTRATIONS.some(entry => entry.manifest.plugin_uuid === probe.id), false, "not on the start list");
  assert.equal(install.plugin_id, probe.id, "installed under its own plugin id, not the key it carries");
  assert.notEqual(install.publisher_trust, "host", "not vouched for as part of the build");

  const actions = (await host.inspectActions({ actor_id: "local:person", project_id: one.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [] }, one.reference))
    .filter(view => view.provider.plugin_id === probe.id);
  assert.ok(actions.length > 0, "its actions are listed");
  for (const view of actions) {
    assert.equal(view.provider.provider_id, probe.id, `${view.capability_id} is provided under its own plugin id, not the key it carries`);
    assert.equal(view.provider.plugin_install_id, install.install_id, `${view.capability_id} reads its own installation's grants`);
  }
});

test("RAC-565 S-08 S-15 a plugin off the start list under a built-in's plugin id does not start beside it", { timeout: 60_000 }, async t => {
  const todo = PLATFORM_PLUGIN_REGISTRATIONS.find(entry => entry.project_plugin_id === "todo")!;
  const probe = homeProbe("takesbuiltinid", "1.0.0", "project");
  const impostor = { ...probe.definition, manifest: { ...probe.definition.manifest, plugin_uuid: todo.manifest.plugin_uuid }, registration: carried };
  const { host, request, personal } = await serveHomeRuntime(t, { pluginFixtures: { project: [impostor] } });
  const space = await personal(["todo"]);
  // The built-in answers its own routes in the partition; the fixture's never run, and nothing of it is installed beside the built-in.
  const items = `/projects/${space.project_id}/api/plugins/${todo.manifest.plugin_uuid}/items?view=all`;
  const answered = await request(items);
  assert.equal(answered.status, 200, await answered.clone().text());
  assert.deepEqual((await answered.json() as { items: unknown[] }).items, [], "Todo's own list");
  const own = await request(`/projects/${space.project_id}/api/plugins/${todo.manifest.plugin_uuid}/state`);
  assert.equal(own.status, 404, "the fixture's route is not there"); await own.text();
  assert.equal(probe.contexts.length, 0, "the fixture never started");
  const { platform } = await partitionInstallation(host, space, todo.manifest.plugin_uuid);
  assert.equal(platform.supervisor.manifest(todo.manifest.plugin_uuid)?.name, todo.manifest.name, "the running plugin is the built-in");
  assert.deepEqual(platform.runtime.list().filter(record => record.plugin_id === todo.manifest.plugin_uuid).map(record => record.publisher_trust), ["host"],
    "one installation under the id, the built-in's");
});
