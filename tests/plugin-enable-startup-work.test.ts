import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { PLUGIN_INSTALL_PERMISSIONS, pluginControlActions, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ProjectPluginInstalledView } from "@molis-ai/molis-work-contracts/platform/plugin-trust";
import { WORKFLOWS_PLUGIN_ID, workflowsActions as w, type AutoView, type RunSummary } from "@molis-ai/molis-work-plugin-workflows";
import { codeBundle, PACKAGE_ACTIONS, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { installedPackageHost, projectInstallation, sandboxTimeout } from "./fixtures/installed-package-host.js";
import { deskAction, deskStep, openWorkflowsHome } from "./fixtures/workflows-home.js";

// What a plugin does as it starts (`services.background.keep` in `start()`) may call its own actions, so it runs once the project has the plugin
// on, however the plugin came to start there: switched off and on again from the project's 插件 page, or just installed.
const NOTE = deskAction("note", [], { scheduling: "concurrent" });
const start = { time: { rule: { unit: "day", every: 1 }, start: "2026-01-01", time: "09:00", time_zone: null } };

async function until<T>(read: () => Promise<T | undefined | false> | T | undefined | false, what: string): Promise<T> {
  for (const end = Date.now() + 10_000; ; await new Promise(resolve => setTimeout(resolve, 20))) {
    const found = await read();
    if (found) return found;
    assert.ok(Date.now() < end, what);
  }
}

async function scheduled(t: TestContext) {
  const s = await openWorkflowsHome(t, { targets: [NOTE] }), trust = `/projects/${s.projectId}/api/plugin-trust`;
  const { workflow_id } = await s.save("早上记一笔", [deskStep(NOTE)], start);
  const asks = { action: w.autoOpen.capability_id, request_id: (await s.ok<{ request: string }>("GET", `/workflows/${workflow_id}/auto`)).request + ":skip:do" };
  const { shown } = (await s.grantCard({ operation: "read", ...asks })).body;
  assert.deepEqual((await s.grantCard({ operation: "allow", ...asks, shown, request_key: randomUUID() })).body, { decided: true });
  const services = runningPartitionPlatformServices(s.home)!;
  const due = () => services.due.entries({ partition_id: s.projectId }).items.filter(entry => entry.plugin_id === WORKFLOWS_PLUGIN_ID && entry.entry_key.startsWith("start:"));
  const row = async () => (await s.web.get<{ plugins: ProjectPluginInstalledView[] }>(`${trust}/overview`)).plugins.find(item => item.plugin_id === WORKFLOWS_PLUGIN_ID)!;
  return { ...s, workflow_id, services, due, row,
    disable: () => s.web.post<{ state: string }>(`${trust}/installed/disable`, { plugin_id: WORKFLOWS_PLUGIN_ID }),
    enable: async () => s.web.post<{ state: string }>(`${trust}/installed/enable`, { plugin_id: WORKFLOWS_PLUGIN_ID, expected_installation: projectInstallation(await row()) }),
    /** The same command with each check of the person's authority slow, so that the plugin has long started when the project's switch is written. */
    enableSlowly: async () => s.client.invoke({ ...s.person(PLUGIN_INSTALL_PERMISSIONS), user_action: { source: "management", conversation_ref: "enable:slowly", message_ref: "enable:press" }, validate_authority: () => new Promise(resolve => setTimeout(resolve, 50)) },
      pluginControlActions.enable, { plugin_id: WORKFLOWS_PLUGIN_ID, expected_installation: projectInstallation(await row()) }) as Promise<{ state: string }> };
}

test("a workflow the person let start by itself keeps its times when Workflows is switched off in the project and on again", { timeout: 120_000 }, async t => {
  const s = await scheduled(t), [before] = s.due();
  assert.ok(before, "turned on, its next time is in the registry");
  for (const enable of [s.enable, s.enableSlowly]) {
    assert.equal((await s.disable()).state, "disabled");
    await until(async () => (await s.row()).state === "disabled" && s.due().length === 0, "switched off, its times leave the registry");
    assert.equal((await enable()).state, "running");
    const [next] = await until(() => s.due().length > 0 && s.due(), "switched on again, its next time is back in the registry");
    assert.equal(next!.due_at, before.due_at);
  }
  assert.equal((await s.ok<{ auto: AutoView | null }>("GET", `/workflows/${s.workflow_id}`)).auto?.on, true);
  await s.services.timer.fire(new Date(Date.parse(before.due_at) + 1000));
  const run = await until(async () => (await s.ok<{ items: RunSummary[] }>("GET", `/workflows/${s.workflow_id}/runs`)).items[0], "at that time it runs");
  assert.deepEqual([(await s.settled(run.run_id)).run.state, run.by?.kind, s.reached.map(call => call.capability_id)], ["done", "time", [NOTE.capability_id]]);
});

/** The notes package, keeping one more note through its own action each time it starts. */
const startNotes = () => codeBundle(undefined, (files, manifest) => {
  files[PLUGIN_PACKAGE_FILES.entry] = files[PLUGIN_PACKAGE_FILES.entry]!.replace("return { views: [], actions: [",
    `context.services.background.keep("greet", async control => { await context.services.actions.invoke({ capability_id: ADD }, { text: "started" }, control); });
    return { views: [], actions: [`);
  manifest.actions = manifest.actions!.map(row => row.capability_id === PACKAGE_ACTIONS.add ? { ...row, action: { ...row.action, audiences: [...row.action.audiences!, "plugin"] } } : row);
  manifest.background = { jobs: [{ job_id: "greet", reason: "Keep a note of each start", permissions: ["storage:private"] }] };
});

test("C-09 a package's own work as it starts runs once it is installed or switched on here, and never for an enable that was taken back", sandboxTimeout, async t => {
  const h = await installedPackageHost({ catalog: true });
  t.after(() => h.close());
  await h.install(startNotes());
  const { install_id } = (await h.plugins())[0]!, notes = async () => (JSON.parse((await h.data(install_id)).find(row => row.item_key === "notes")?.item_value ?? "[]") as unknown[]).length;
  await until(async () => await notes() === 1, "just installed, its start is noted");
  /** Switches it off and on again; the person's authority ends at the `last` check of the enable. Answers how many checks there were. */
  const again = async (last = Infinity) => {
    await h.control("disable", { plugin_id: PACKAGE_PLUGIN_ID });
    const [row] = await h.plugins();
    assert.equal(row!.state, "disabled");
    let asked = 0;
    const person = { ...h.person, validate_authority: async () => { if (++asked >= last) throw new ActionError("actions.forbidden", "Authority ended", { text_key: "common.error.forbidden" }); } };
    const enabled = h.client.invoke(person, pluginControlActions.enable, { plugin_id: PACKAGE_PLUGIN_ID, expected_installation: projectInstallation(row!) });
    if (last === Infinity) await enabled; else await assert.rejects(enabled, { code: "actions.forbidden" });
    return asked;
  };
  const checks = await again();
  await until(async () => await notes() === 2, "switched on, its start is noted");
  // The last checks come once the plugin has started, right before the project's switch is written.
  for (const last of [checks - 1, checks]) {
    await again(last);
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal((await h.plugins())[0]!.state, "disabled", "refused, it is off");
    assert.equal(await notes(), 2, `refused at check ${last} of ${checks}, what it does as it starts did not run`);
  }
  await again();
  await until(async () => await notes() === 3, "switched on once more, that start alone is noted");
});
