import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError, defineBackgroundTasksAction, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { overviewRows } from "@molis-ai/molis-work-plugin-sdk";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { beforeOverviewResponds, observeOverviewRows } from "./fixtures/overview-rows.js";
import { codingLibrary, noEffect } from "./fixtures/coding-sessions.js";
import type { HomeBackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { openTestHome, type TestHome, type TestProject } from "./fixtures/test-home.js";

const source = { surface: "example", title: "Example", icon: "list" };
const answer = (project: string) => ({ source, tasks: [{ subject: { kind: "homebg_task", id: project }, title: "Export", state: "running", details: [], waiting: false,
  updated_at: "2026-10-01T10:00:00.000Z", executor: { kind: "plugin", label: "Example" }, serves: [], scope: "project", commands: [], decisions: [], open: null }] });

/**
 * Since batch 108 (V17) a plugin's background tasks reach the Home only as its overview rows, and the Home asks live only the Host's own
 * providers (the Assistant's work) in each open project. This one stands for such a provider: its answer is whatever the test sets, and
 * its output schema accepts any object, so the Host checks the rest.
 */
function hostTaskSource(home: TestHome, projects: readonly TestProject[]) {
  const state = { answer: answer as (project: string) => unknown, calls: [] as Array<{ project: string | null; query_only: boolean }> };
  const query = defineBackgroundTasksAction("homebg.tasks", ["homebg_task"], "示例后台任务", []);
  const declared = { ...query, action: { ...query.action, output_schema: { type: "object" as const } } };
  for (const project of projects) home.host.actionRegistry(project.reference).registerProvider({ provider: { provider_id: "homebg", title: "Example", kind: "system" },
    definitions: [declared], handlers: [{ ...declared, async handle(caller: ActionExecutionContext) {
      state.calls.push({ project: caller.project_id ?? null, query_only: caller.query_only === true });
      return await state.answer(caller.project_id ?? "");
    } }] });
  return state;
}

test("B2R-02 removing one installation while Home attention waits drops only its projected work", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t);
  const a = await home.createProject("A", [builtinPluginUuid("coding")]), b = await home.createProject("B", [builtinPluginUuid("coding")]);
  // Coding keeps its overview rows in its own library in each partition; the Host's client joins them to the partition's overview index.
  for (const project of [a, b]) {
    const library = codingLibrary(home.home, project.project_id);
    try {
      await library.database.transaction(tx => overviewRows(tx).upsert("background_task", {
        row_id: project.project_id, title: "Projected " + project.project_id, state: "waiting", waiting: true, updated_at: new Date().toISOString(),
      }), { before: noEffect });
    } finally { library.close(); }
  }
  const release = Promise.withResolvers<void>(), entered = Promise.withResolvers<void>();
  const projected = observeOverviewRows(t, home.home, "background_task", [a.project_id, b.project_id]);
  const provider = hostTaskSource(home, [a, b]);
  provider.answer = async id => { entered.resolve(); await release.promise; return answer(id); };
  const pending = home.web.get<{ background_tasks: HomeBackgroundTasksReadResult }>("/api/attention");
  try {
    await beforeOverviewResponds(pending, entered.promise, projected);
    await home.web.delete(`/api/settings/projects/${a.project_id}/plugins`, { plugin_id: builtinPluginUuid("coding"), expected_revision: await projectPluginRevision(home.web, a.project_id) });
  } finally { release.resolve(); }
  const tasks = (await pending).background_tasks.tasks;
  assert.deepEqual(tasks.filter(task => task.subject.kind === codingManifest.plugin_uuid).map(task => task.title), ["Projected " + b.project_id]);
  assert.deepEqual(tasks.filter(task => task.subject.kind === "homebg_task").map(task => task.project_id).sort(), [a.project_id, b.project_id].sort());
});

test("QEA-14/16 Home attention keeps partial failure, invalid-answer and timeout evidence until a real read recovers", { timeout: 90_000 }, async t => {
  let denied = "";
  const home = await openTestHome(t, { catalogPolicy: false, host: { overviewProjectAccess: (_caller, id) => id !== denied } });
  const a = await home.createProject("Alpha", ["images", "coding"].map(builtinPluginUuid)), b = await home.createProject("Beta");
  const provider = hostTaskSource(home, [a, b]);
  const read = async () => (await home.web.get<{ background_tasks: HomeBackgroundTasksReadResult }>("/api/attention")).background_tasks;
  const secret = "provider-private-error-content";
  provider.answer = project => { if (project === b.project_id) throw new ActionError("example.read_failed", secret, { text_key: "" }); return answer(project); };
  const partial = await read();
  assert.equal(partial.issues?.length, 1, "a failed source must not disappear from Home's answer");
  assert.deepEqual(partial.tasks.map(row => [row.project_id, row.project_name, row.subject.id]), [[a.project_id, "Alpha", a.project_id]]);
  assert.equal(partial.issues[0]!.project_id, b.project_id);
  assert.equal(partial.issues[0]!.source?.capability_id, "homebg.tasks");
  assert.equal(partial.issues[0]!.code, "example.read_failed");
  assert.ok(!JSON.stringify(partial).includes(secret), "only the error code crosses HTTP");

  provider.answer = () => { throw new ActionError("example.read_failed", secret, { text_key: "" }); };
  const failed = await read();
  assert.deepEqual(failed.tasks, []);
  assert.deepEqual(failed.issues.map(issue => issue.project_id).sort(), [a.project_id, b.project_id].sort());

  provider.answer = () => ({ source, tasks: "invalid" });
  const invalid = await read();
  assert.deepEqual(invalid.tasks, []);
  assert.deepEqual(invalid.issues.map(issue => issue.code), ["actions.output_invalid", "actions.output_invalid"]);

  // D8: Mainline no longer imposes a 2s wall-clock kill; explicit timeout errors reported by a provider are still preserved as issue evidence.
  provider.answer = () => { throw new ActionError("actions.timeout", "provider timed out", { text_key: "" }); };
  const timeout = await read();
  assert.deepEqual(timeout.tasks, []);
  assert.deepEqual(timeout.issues.map(issue => issue.code), ["actions.timeout", "actions.timeout"]);

  provider.answer = answer;
  const recovered = await read();
  assert.deepEqual(recovered.issues, []);
  assert.deepEqual(recovered.tasks.map(row => row.project_id).sort(), [a.project_id, b.project_id].sort());
  const beforeHomeView = provider.calls.length;
  const chooser = await home.web.get<{ background_tasks: HomeBackgroundTasksReadResult; line: null; tasks: null }>(`/projects/${a.project_id}/api/attention?view=home`);
  assert.deepEqual(chooser.background_tasks, recovered, "Home keeps every open project's tasks when a project is selected");
  assert.deepEqual([chooser.line, chooser.tasks], [null, null], "Home does not read a project line it never renders");
  assert.deepEqual(provider.calls.slice(beforeHomeView).map(call => call.project).sort(), [a.project_id, b.project_id].sort(), "each provider is read only once, without a second Mainline read");
  assert.equal((await home.web.get<{ background_tasks: null }>(`/projects/${a.project_id}/api/attention`)).background_tasks, null, "the ordinary project page still has no Home aggregate");
  // B2R-02: revoke A while both system providers are being read. Keep B, and never query A on a subsequent read.
  const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
  provider.answer = async id => {
    if (id === a.project_id) {
      entered.resolve();
      await resume.promise;
      throw new ActionError("example.read_failed", secret, { text_key: "" });
    }
    return answer(id);
  };
  const services = runningPartitionPlatformServices(home.home)!, readSources = services.readOverview.bind(services);
  const scheduled = Promise.withResolvers<void>();
  services.overview.markDirty(a.project_id);
  t.mock.method(services, "readOverview", (...args: Parameters<typeof readSources>) => {
    const progress = readSources(...args);
    if (progress.refreshing?.includes(a.project_id)) scheduled.resolve();
    return progress;
  });
  const pending = read();
  try {
    await beforeOverviewResponds(pending, entered.promise, scheduled.promise);
    denied = a.project_id;
  } finally { resume.resolve(); }
  const filtered = await pending;
  assert.deepEqual(filtered.issues, []);
  assert.equal(filtered.updating, undefined, "A was the only project refreshing");
  assert.deepEqual(filtered.tasks.map(row => row.project_id), [b.project_id]);
  provider.answer = answer;
  const beforeDeniedRead = provider.calls.length;
  assert.deepEqual((await read()).tasks.map(row => row.project_id), [b.project_id]);
  assert.deepEqual(provider.calls.slice(beforeDeniedRead).map(row => row.project), [b.project_id]);
  provider.answer = () => ({ source, tasks: [] });
  assert.deepEqual(await read(), { tasks: [], issues: [] }, "only a complete empty read means no background work");
  assert.ok(provider.calls.every(call => call.query_only));
});
