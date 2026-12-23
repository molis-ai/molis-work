import assert from "node:assert/strict";
import test from "node:test";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { adopt, hostWithProject, plugin, scene } from "./fixtures/scene-adoption.js";

test("S-blueprint-consent-context: a scene never installs a missing plugin, never turns on one the person switched off here, and never connects an account", async t => {
  const { user, open, home, withCatalog, project } = await hostWithProject(t);
  const pages = builtinPluginUuid("pages"), missing = "9b0f3c1e-52a4-4d0b-8c55-0c6a1f7e2d11";
  await user.invoke(partitionPluginActions.set, { changes: [{ plugin_id: pages, enabled: true }] });
  const disabled = () => withCatalog({ homeDirectory: home }, catalog => catalog.disabledPartitionPlugins(project.project_id));
  await withCatalog({ homeDirectory: home }, catalog => catalog.setPartitionPluginDisabled(project.project_id, pages, LOCAL_PERSON_ACTOR_ID, true));
  const before = await open();
  const result = await adopt(user, scene({ off: plugin(pages), gone: plugin(missing, "看板"), calendar: { kind: "connection", category: "calendar", purpose: { literal: "查空闲" } } }), "bounds");
  assert.deepEqual(result.decisions, { off: "owner_disabled", gone: "not_installed", calendar: "needs_connection" });
  assert.deepEqual(result.applied.steps, [
    { part_id: "off", state: "skipped", reason: "owner_disabled" }, { part_id: "gone", state: "skipped", reason: "not_installed" },
    { part_id: "calendar", state: "needs_connection", category: "calendar" },
  ]);
  assert.deepEqual([await open(), await disabled()], [before, [pages]], "nothing in the space changed");
});
