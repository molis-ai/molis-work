import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID, recordProjectEnabledConsentAtHome, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { MolisWorkLocalHost, type MolisWorkProjectCatalog } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { goalEventHistoryKinds, materializeGoalEventHistory } from "./goal-event-history-fixture.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { readEveryParameterlessAction, registerProjectCopy } from "./fixtures/parameterless-reads.js";

async function probe(t: test.TestContext, databasePath: string, projectId: string) {
  const web = await serveHomeRuntime(t, { workspacesFor: undefined });
  const projectName = `Read historical project ${projectId}`;
  const copy = await registerProjectCopy(web.host, web.home, withMolisWorkProjectCatalog, databasePath, projectId, projectName);
  const { broken, read } = await readEveryParameterlessAction(web.host, copy, projectId, { readProtectedPage: async (path, method) => {
    const response = await web.request(path, { method });
    assert.equal(response.status, 200, await response.clone().text());
    assert.ok(await response.json());
  } });
  assert.deepEqual(broken.map(item => `${item.action}: ${item.code}: ${item.message}`), []);
  assert.ok(read.has("materials.folder.roots"), "the project catalog is readable without a workspace file reader");
  assert.ok(read.has("goals.snapshot.read"), "the historical project snapshot must actually succeed");
  // Project reach and its settings read are gone with batch 109-3 (S-74 retired): no plugin reads another project.
  assert.ok(!read.has("plugins.project_reach.list"), "no project reach read is offered any longer");
  assert.ok(read.has("agent.authorizations.list"), "the authenticated authorization read must actually succeed");
  assert.ok(read.has("automation.recommendations.scan"), "the authenticated recommendation read must actually succeed");
  assert.ok(read.size > 10, "the directory must actually be read");
}

for (const kind of goalEventHistoryKinds) {
  test(`every parameterless read accepts the history-carrying ${kind} project`, { timeout: 60_000 }, async t => {
    const fixture = materializeGoalEventHistory(kind);
    t.after(() => rmSync(fixture.directory, { recursive: true, force: true }));
    // The dump predates the Molis Work rename and keeps the board id it was recorded with.
    await probe(t, fixture.path, "goalboard-v1-demo");
  });
}

test("every parameterless read accepts the demo seed project", { timeout: 60_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "action-read-demo-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databasePath = join(directory, "demo.sqlite"); seedDemoBoard(databasePath);
  await probe(t, databasePath, DEMO_PROJECT_ID);
});

// READFIX-01 / READFIX-02: missing workspace is optional; actual refusals from a configured workspace stay visible.
test("Coding state propagates workspace permission and availability failures", async t => {
  const home = mkdtempSync(join(tmpdir(), "action-read-workspace-refusal-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await new MolisWorkLocalHost({ homeDirectory: home, completeText: null }).close();
  mkdirSync(join(home, "projects", DEMO_PROJECT_ID), { recursive: true });
  const copy = join(home, "project.sqlite"); seedDemoBoard(copy);
  // The catalog below lists every shipped plugin as written there, not as the person turned it on: their agreement to what runs programs
  // (Git's and Coding's vcs:run; batch 113 #2627) is recorded as their enable records it, or Git and Coding do not start.
  await recordProjectEnabledConsentAtHome(home, DEMO_PROJECT_ID, [...BUILTIN_PLUGIN_IDS]);
  let failure = new ActionError("actions.forbidden", "workspace-refusal-fixture", { text_key: "" });
  let reads = 0;
  // The project's folders are read from the Home catalog (`projects.directories.get@1`, project-workspace-actions.ts), as the production
  // Host is wired: here the catalog's read of them fails. The catalog lists the project with every plugin the app ships: a partition it
  // does not list starts no plugin (UPP-21).
  const catalog: Pick<MolisWorkProjectCatalog, "assertCurrentSchema" | "catalogDataStamp" | "projectDirectories" | "projectPluginMembership" | "disabledPartitionPlugins" | "listProjects" | "listPartitions"> = {
    assertCurrentSchema: () => {},
    catalogDataStamp: () => null,
    listProjects: () => [],
    listPartitions: () => [{ project_id: DEMO_PROJECT_ID }] as ReturnType<MolisWorkProjectCatalog["listPartitions"]>,
    projectDirectories: () => { reads++; throw failure; },
    projectPluginMembership: () => ({ plugins: [...BUILTIN_PLUGIN_IDS] }),
    disabledPartitionPlugins: () => [],
  };
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  host.configurePersonalPlanning(home, async (_options, operation) => operation(catalog as MolisWorkProjectCatalog));
  const ref = molisWorkHostProjectReference({ databasePath: copy, projectId: DEMO_PROJECT_ID });
  const base = { actor_id: "web-user", project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [] };
  try {
    const state = (await host.inspectActions(base, ref)).find(view => view.capability_id === "coding.state");
    assert.ok(state);
    const caller = { ...base, permissions: state.action.permissions };
    for (const code of ["actions.forbidden", "actions.connection_unavailable"]) {
      failure = new ActionError(code, "workspace-refusal-fixture", { text_key: "" });
      await assert.rejects(host.actionClient(ref).invoke(caller, state, {}), { code, message: "workspace-refusal-fixture" });
    }
    assert.ok(reads >= 2, "the project's folders must actually be read");
  } finally { await host.close(); }

  // With no Home catalog wired, nothing can answer the project's folders: the state says so instead of showing none.
  const bare = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  try {
    const state = (await bare.inspectActions(base, ref)).find(view => view.capability_id === "coding.state");
    assert.ok(state);
    await assert.rejects(bare.actionClient(ref).invoke({ ...base, permissions: state.action.permissions }, state, {}),
      { code: "actions.service_unavailable", text_key: "common.error.unavailable" });
  } finally { await bare.close(); }
});
