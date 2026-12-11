import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { SchedulePluginRouteTable } from "./schedule-direct-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import {
  createOwnScheduleJobs, SCHEDULE_ACTIONS, SCHEDULE_ACTION_PERMISSIONS, createScheduleRouteHandlers, scheduleActions as s, scheduleRunsActions,
  type ScheduleConversationTaskView,
} from "@molis-ai/molis-work-plugin-schedule";
import { openMolisWorkProjectCatalog, withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference, projectActionAvailability } from "@molis-ai/molis-work-app-local-host";
import { molisWorkActionToolName } from "@molis-ai/molis-work-app-mcp";
import { callAs, callerPlugin, issuedCaller, registerProbe, startProjectPlugins } from "./fixtures/plugin-callers.js";
import { openScheduleDatabase } from "./fixtures/schedule-runtime.js";
import { serveTestHost } from "./fixtures/test-home.js";

test("Schedule tasks register as project actions shared by HTTP, Host callers and production MCP", { timeout: 120_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "schedule-actions-"));
  let withCatalog = withMolisWorkProjectCatalog;
  const policy = projectActionAvailability((options, run) => withCatalog(options, run), home);
  const watcher = callerPlugin("reminderwatcher");
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, actionAvailability: policy, pluginFixtures: { project: [watcher.definition] } });
  const access = host.ensureWebCatalog(home, openMolisWorkProjectCatalog);
  withCatalog = host.configurePersonalPlanning(home, access.withCatalog);
  const catalog = await withCatalog({ homeDirectory: home }, current => current);
  const project = await catalog.createProject({ display_name: "Schedule actions", actor_id: "owner" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("schedule"), actor_id: "owner" });
  // The Home is served so that the MCP client's grants are saved the way a person saves them.
  const served = await serveTestHost(t, { home, host });
  const ref = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const caller: ActionCallContext = { actor_id: "owner", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const client = host.actionClient(ref), bound = bindActionClient(client, () => caller);
  const clients: Client[] = [];
  try {
    const directory = (await client.discover(caller)).filter(row => row.provider.plugin_id === "4bf2ba62-9fbf-4992-afb8-a439d8224336");
    // The two runs actions (第 25 批, RES-01/02) are the person's too: the panel reads and decides through them.
    assert.deepEqual(directory.map(row => row.capability_id).sort(), [...SCHEDULE_ACTIONS, ...Object.values(scheduleRunsActions)].map(row => row.capability_id).sort());
    assert.ok(directory.every(row => row.availability.available && row.provider.project_id === project.project_id));
    const probe = registerProbe(host.actionRegistry(ref), "project");
    await startProjectPlugins(host, ref);
    const plugin = callAs(await issuedCaller(probe, watcher, project.project_id), SCHEDULE_ACTION_PERMISSIONS);

    // The HTTP paths are thin: the 201 status and the owner's validation messages come through.
    const routes = new SchedulePluginRouteTable(createScheduleRouteHandlers({ actions: bound }));
    const post = async (pathname: string, body: Record<string, unknown>) => {
      try { return await routes.handle({ method: "POST", pathname, query: new URLSearchParams(), body }); }
      catch (error) { return actionErrorResponse(error); }
    };
    const created = await post("/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks", { title: "晨报", instructions: "把未读收成三条", time: "08:30" });
    assert.equal(created?.status, 201);
    const task = (created?.body as { task: ScheduleConversationTaskView }).task;
    assert.equal(task.clock_label, "08:30");
    assert.equal(task.notify_important, true);
    const blank = await post("/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks", { title: "  ", instructions: "x", time: "09:00" });
    assert.deepEqual([blank?.status, (blank?.body as { code: string }).code], [400, "schedule.task_invalid"]);
    const conversationJob = await post(`/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/jobs/${encodeURIComponent(task.job_id!)}/enabled`, { enabled: false });
    assert.deepEqual([conversationJob?.status, (conversationJob?.body as { code: string }).code], [400, "schedule.task_invalid"]);
    assert.match(String((conversationJob?.body as { error: string }).error), /任务自己的开关/);
    const absent = await post("/api/plugins/4bf2ba62-9fbf-4992-afb8-a439d8224336/tasks/missing/open", {});
    assert.deepEqual([absent?.status, (absent?.body as { code: string }).code], [404, "schedule.task_not_found"]);

    // Callers, not arguments, carry project and authority.
    await assert.rejects(client.invoke({ ...caller, permissions: ["schedule:read"] }, s.createTask, { title: "x", instructions: "y", time: "09:00" }), { code: "actions.forbidden" });
    await assert.rejects(client.invoke({ ...caller, project_id: "other" }, s.list, {}), { code: "actions.scope_mismatch" });
    // W1-b: a project written into the arguments is dropped before the handler, so the call is the caller's plain one in its own project.
    assert.deepEqual(await bound.invoke(s.list, { project_id: "other" } as never), await bound.invoke(s.list, {}));

    const paused = (await bound.invoke(s.setTaskEnabled, { task_id: task.task_id, enabled: false })).task;
    assert.equal(paused.enabled, false);
    const job = (jobId: string) => {
      const storage = openScheduleDatabase(home, project.project_id);
      try { return createOwnScheduleJobs(storage.db).get(jobId); }
      finally { storage.close(); }
    };
    assert.equal(job(task.job_id!)?.enabled, false, "the scheduler job follows the task");
    const resumed = (await bound.invoke(s.setTaskEnabled, { task_id: task.task_id, enabled: true })).task;
    assert.equal(resumed.enabled, true);

    // Disabling the plugin in the project withdraws access without deleting tasks; re-enabling restores them (BL-088: per-partition disabled actions stay listed as plugin_disabled).
    catalog.removeProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("schedule"), actor_id: "owner" });
    assert.ok(!(await client.discover(caller)).some(row => row.capability_id === s.list.capability_id && row.availability.available), "the stopped Runtime withdraws its actions");
    await assert.rejects(bound.invoke(s.list, {}), { code: "actions.plugin_disabled" });
    const reminders = (await client.discover(plugin)).filter(row => row.capability_id.startsWith("reminders.") && row.availability.available);
    assert.deepEqual(reminders, [], "SYS-15-S2: reminders share Schedule's explicitly chosen enablement and are withdrawn with its Runtime");
    catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("schedule"), actor_id: "owner" });
    await host.closeProject(ref);
    assert.deepEqual((await bound.invoke(s.list, {})).tasks.map(row => row.task_id), [task.task_id], "reopening the Runtime keeps the task");

    // Under batch 113 P3a (BLIND-14 per-space MCP switch), enabling the space allows read/local_write actions by default,
    // while destructive actions (C-08: tasks.delete, reminders.delete) still require explicit per-action allow.
    await served.grant("runtime:scheduler", project.project_id, [s.list, s.createTask].map(definition => directory.find(row => row.capability_id === definition.capability_id)!));
    const sdk = new Client({ name: "untrusted-name", version: "1" }); clients.push(sdk);
    await sdk.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx",
      fileURLToPath(new URL("./fixtures/production-action-mcp-server.ts", import.meta.url)), home, project.project_id, "scheduler", project.database_path, served.origin], stderr: "pipe" }));
    const tools = (await sdk.listTools()).tools.map(tool => tool.name);
    assert.ok(tools.includes(molisWorkActionToolName(s.createTask)));
    assert.ok(!tools.includes(molisWorkActionToolName(s.deleteTask)), "ungranted destructive task deletion is not exported (C-08)");
    assert.ok(!tools.includes(molisWorkActionToolName(s.deleteReminder)), "ungranted destructive reminder deletion is not exported (C-08)");
    const external = await sdk.callTool({ name: molisWorkActionToolName(s.createTask),
      arguments: { title: "周报", instructions: "汇总本周进展", time: "18:00", notify_important: false }, _meta: { project_id: "other" } });
    assert.equal(external.isError, false, JSON.stringify(external));
    const externalTask = (external.structuredContent as { task: ScheduleConversationTaskView }).task;
    const listed = await bound.invoke(s.list, {});
    assert.deepEqual(listed.tasks.map(row => row.task_id).sort(), [task.task_id, externalTask.task_id].sort());
    assert.equal(listed.tasks.find(row => row.task_id === externalTask.task_id)?.clock_label, "18:00");
    assert.equal((await sdk.callTool({ name: molisWorkActionToolName(s.deleteTask), arguments: { task_id: task.task_id } })).isError, true);

    assert.deepEqual(await bound.invoke(s.deleteTask, { task_id: externalTask.task_id }), { deleted: true });
    assert.equal(job(externalTask.job_id!), null, "deleting cancels the pending wakeup");
    assert.deepEqual((await bound.invoke(s.list, {})).tasks.map(row => row.task_id), [task.task_id]);
  } finally {
    await Promise.all(clients.map(sdk => sdk.close()));
    await served.close(); await host.close();
    await rm(home, { recursive: true, force: true });
  }
});
