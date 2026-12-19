import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import test, { type TestContext } from "node:test";
import { homePrompts } from "@molis-ai/molis-work-app-local-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { createOwnScheduleJobs, scheduleActions, SCHEDULE_ACTION_PERMISSIONS, SCHEDULE_PLUGIN_ID, getScheduleConversationTask, scheduledTaskRunner } from "@molis-ai/molis-work-plugin-schedule";
import { evaluationActions, type EvaluationRunView } from "@molis-ai/molis-work-contracts/services/evaluation";
import { observationActions, type ObservationQueryOutput } from "@molis-ai/molis-work-contracts/services/observation";
import { readRecords } from "@molis-ai/molis-work-service-observation";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { MEMORY_PERMISSIONS, memoryActions } from "@molis-ai/molis-work-contracts/services/memory";
import { emptyCapabilityMatrix } from "@molis-ai/molis-work-service-agent-host/testing";
import { openTestHome } from "./fixtures/test-home.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { asideReply } from "./fixtures/background-calls.js";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { observed } from "./fixtures/observation-block.js";
import { fireScheduleDue, openScheduleDatabase } from "./fixtures/schedule-runtime.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

async function scheduledAgent(t: TestContext, options: { hold?: boolean; failedFollowUp?: boolean; workspace?: boolean; model?: boolean; report?: unknown; reply?: string } = {}) {
  const f = await openTestHome(t, { host: { evaluation: true } }), project = await f.createProject("Scheduled Agent");
  // Every project has an output folder; the one a task cannot use is an output that is gone from disk.
  const gone = join(f.home, "removed-output");
  if (options.workspace === false) mkdirSync(gone);
  await f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog)({ homeDirectory: f.home }, catalog => catalog.commit(() => options.workspace === false
    ? catalog.changeDirectories({ project_id: project.project_id, actor_id: "web-user", change: { kind: "set_default", target: { workspace_path: gone } },
      expected_revision: catalog.projectDirectories(project.project_id).revision })
    : catalog.addWorkspaceProject({ project_id: project.project_id, canonical_path: f.home, actor_id: "web-user" })));
  if (options.workspace === false) rmSync(gone, { recursive: true });
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), disconnected = Promise.withResolvers<void>(), prompts: string[] = [];
  let followUpRefusals = 0;
  const model = createServer(async (request, response) => {
    let body = "";
    for await (const part of request.setEncoding("utf8")) body += part;
    const aside = asideReply(body);
    const messages = JSON.parse(body).messages as Array<{ content: string | Array<{ type: string }> }>;
    const afterTool = messages.some(message => Array.isArray(message.content) && message.content.some(block => block.type === "tool_result"));
    if (!aside && !afterTool) { prompts.push(body); entered.resolve(); response.on("close", () => disconnected.resolve()); if (options.hold) await release.promise; }
    if (response.destroyed) return;
    if (!aside && afterTool && options.failedFollowUp) {
      followUpRefusals++;
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "Fixture refuses the follow-up after the tool submission" } }));
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const answer = !aside && options.report !== undefined && !afterTool
      ? cogniaScriptedResponse({ name: "report-round", input: options.report })
      : cogniaModelResponse(aside ?? options.reply ?? "有三项工作需要处理。");
    response.end(await answer.text());
  });
  await new Promise<void>(resolve => model.listen(0, "127.0.0.1", resolve));
  t.after(async () => { release.resolve(); model.closeAllConnections(); await new Promise<void>(resolve => model.close(() => resolve())); });
  const address = model.address(); assert.ok(address && typeof address === "object");
  if (options.model !== false) await seedConfiguredModels(f.home, [{ provider_id: "fixture", model_id: "fixture" }], `http://127.0.0.1:${address.port}`, f.host.configurePersonalPlanning(f.home, withMolisWorkProjectCatalog));
  const caller = { actor_id: "web-user", project_id: project.project_id, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: SCHEDULE_ACTION_PERMISSIONS };
  const client = typedActionClient(f.host.actionClient(project.reference));
  const created = await client.invoke(caller, scheduleActions.createTask, { title: "早上汇总", instructions: "汇总本周进展", time: "08:30", notify_important: true });
  const store = await f.host.withProject(project.reference, runtime => runtime.store);
  const scheduleStorage = openScheduleDatabase(f.home, project.project_id);
  t.after(() => scheduleStorage.close());
  const jobs = createOwnScheduleJobs(scheduleStorage.db);
  const agents = f.host.ensureAgentService(f.home, () => { throw new Error("The served Home must already own its Agent service"); });
  const starts = t.mock.method(agents.agentHost, "start");
  return { ...f, project, store, client, caller, agents, starts, prompts, entered: entered.promise, disconnected: disconnected.promise, release: () => release.resolve(),
    followUpRefusals: () => followUpRefusals,
    task: () => getScheduleConversationTask(scheduleStorage.db, created.task.task_id)!,
    tick: () => {
      const current = getScheduleConversationTask(scheduleStorage.db, created.task.task_id)!;
      const dueAt = jobs.get(current.job_id!)!.next_due_at;
      return fireScheduleDue(f.home, project.project_id, new Date(Date.parse(dueAt) + 1000));
    },
    resume: () => client.invoke(caller, scheduleActions.setTaskEnabled, { task_id: created.task.task_id, enabled: true }),
  };
}

async function taskRecords(f: Awaited<ReturnType<typeof scheduledAgent>>) {
  const caller = await f.host.localPersonContext(f.project.reference);
  const result = await f.client.invoke(caller, observationActions.recordsQuery, {
    project_id: f.project.project_id, fact: "4bf2ba62-9fbf-4992-afb8-a439d8224336.task_turn", use: "evaluation",
  }) as ObservationQueryOutput;
  return result.records;
}

async function evaluateTask(f: Awaited<ReturnType<typeof scheduledAgent>>, sampleId: string, callId?: string) {
  const caller = await f.host.localPersonContext(f.project.reference);
  await f.client.invoke(caller, evaluationActions.samplesPut, {
    sample_id: sampleId, version: 1, title: "定时会话交付", purpose: "validation", work_mode: "schedule",
    project_id: f.project.project_id, initial_intent: "按本次任务实际保存的轮次核对交付数量",
    query: { project_id: f.project.project_id, ...(callId ? { call_id: callId } : {}) },
    expectations: [{ expectation_id: "turn", stage: "execution", source: "deterministic", description: "定时回合已留业务依据",
      rule: { check: "record_count", fact: "4bf2ba62-9fbf-4992-afb8-a439d8224336.task_turn", min_count: 1 } }],
  });
  return f.client.invoke(caller, evaluationActions.runsExecute, { sample_id: sampleId }) as Promise<EvaluationRunView>;
}

// Batch 28 (contract-design §13, user 2026-11-13): each wakeup is an operation of its own, so the round it starts carries the wakeup's own call id,
// not the tick's; two jobs due in one tick are two operations.
test("SYS-15-A1/S4: the real Schedule wakeup runs the Home Prologue reader with history, memory and its own wakeup's call id", { timeout: 60_000 }, async t => {
  const report = { important: true, why: "有待处理的到期事项。" };
  const f = await scheduledAgent(t, { report });
  let otherRuntimeCalls = 0;
  const unused = async () => { otherRuntimeCalls++; throw new Error("A different runtime must not receive scheduled work"); };
  f.agents.agentHost.register({ descriptor: { runtime_id: "aaa-other-runtime", display_name: "Other", provider_version: "1", capabilities: emptyCapabilityMatrix() },
    health: async () => ({ ok: true, status: "ready", message: "ready" }), createSession: unused, readSession: unused, start: unused, read: unused, control: unused, readCommandOutput: unused,
    observe: () => { otherRuntimeCalls++; return () => {}; } });
  const memory = await typedActionClient(f.host.homeActionClient()).invoke({ actor_id: "web-user", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [...MEMORY_PERMISSIONS] }, memoryActions.write,
    { scope: "personal", text: "汇总工作进展时先列需要处理的工作", kind: "preference" });
  assert.ok(memory.memory);
  const callId = newCallId();
  const result = await withCallId(callId, f.tick);
  assert.equal(result.invoked, 1); assert.equal(result.failed, 0, f.task().last_error ?? "");
  assert.deepEqual(f.task().turns.map(turn => [turn.kind, turn.text]), [["user", "汇总本周进展"], ["assistant", "有三项工作需要处理。"]]);
  assert.equal(f.task().turns.at(-1)?.important, report.important);
  assert.equal(f.task().turns.at(-1)?.why, report.why);
  assert.equal(f.task().unread, true); assert.equal(f.task().last_error, null); assert.equal(otherRuntimeCalls, 0);
  const first = f.starts.mock.calls[0]!;
  assert.equal(first.arguments[0], "prologue"); assert.equal(first.arguments[1].plugin_id, SCHEDULE_PLUGIN_ID);
  assert.equal(first.arguments[1].role_id, "reader");
  assert.ok(first.arguments[2].call_id, "the round carries a call id"); assert.notEqual(first.arguments[2].call_id, callId, "the wakeup's own, not the tick's");
  // The wakeup's own work record carries the same number: the round and the wakeup are one operation.
  const layer = f.host.observation!.layer; layer.flush();
  const wakeups = observed(layer, db => readRecords(db, { fact: "scheduler.due_wakeup" }))!.value;
  assert.equal(wakeups.at(-1)!.work.call_id, first.arguments[2].call_id);
  // PWA-55 / OCL-17: one saved turn in a real wakeup with multiple Agent/gateway receipts is one delivery.
  const firstRun = await evaluateTask(f, "one-turn", first.arguments[2].call_id!);
  assert.ok(firstRun.observed_conditions.record_count > 1);
  assert.equal(firstRun.effective_verdict, "passed");
  assert.deepEqual([firstRun.funnel.executed, firstRun.funnel.completed], [1, 1]);
  const tools = f.prompts.flatMap(body => JSON.parse(body).tools as { name: string; description: string }[]);
  const receipt = tools.find(tool => tool.name === "report-round");
  assert.ok(receipt && receipt.description.includes("schedule.round.report"), "the plugin-bound report is offered");
  assert.ok(receipt.description.includes(SCHEDULE_PLUGIN_ID) && receipt.description.startsWith("Change ["), receipt.description);
  const changes = () => homePrompts(f.home).uses("system:agent-host/tool.effect.change");
  assert.deepEqual(changes().map(item => item.call_id), [first.arguments[2].call_id]);
  assert.match(f.prompts[0]!, /汇总本周进展/); assert.match(f.prompts[0]!, /汇总工作进展时先列需要处理的工作/);
  await f.resume(); await f.tick();
  const both = await evaluateTask(f, "two-turns");
  assert.deepEqual([both.funnel.executed, both.funnel.completed], [2, 2]);
  const records = await taskRecords(f);
  assert.deepEqual(records.map(r => r.work.work_ref).sort(), f.task().turns.filter(t => t.kind === "assistant").map(t => t.turn_id).sort());
  assert.ok(records.every(r => r.subjects.some(s => s.id === f.task().task_id)));
  assert.equal(f.task().turns.length, 3); assert.ok(f.prompts.some(body => body.includes("assistant: 有三项工作需要处理")));
  assert.ok(f.starts.mock.calls[1]!.arguments[2].call_id); assert.notEqual(f.starts.mock.calls[1]!.arguments[2].call_id, callId);
  assert.notEqual(f.starts.mock.calls[1]!.arguments[2].call_id, first.arguments[2].call_id, "each wakeup is its own operation");
});

for (const [name, reply, report] of [
  ["no report", "本轮没有变化。", undefined],
  ["a marker in prose without a report", "IMPORTANT: yes\r\n\r\n  This whole reply belongs to the person.  \n", undefined],
  ["a report outside the action schema", "  Before the data\n{\"important\":true}\nAfter the data  ", { important: "yes" }],
] as const) test(`Schedule keeps the whole reply without marking it important after ${name}`, { timeout: 60_000 }, async t => {
  const f = await scheduledAgent(t, { reply, report });
  await f.tick();
  const task = f.task(), turn = task.turns.at(-1);
  assert.deepEqual([turn?.kind, turn?.text, turn?.important, task.unread], ["assistant", reply, false, false]);
});

test("Schedule keeps a completed report even when the round writes no reply", { timeout: 60_000 }, async t => {
  const f = await scheduledAgent(t, { reply: "", report: { important: true } });
  await f.tick();
  const task = f.task(), turn = task.turns.at(-1);
  assert.deepEqual([turn?.kind, turn?.text, turn?.important, task.unread], ["assistant", "", true, true]);
});

for (const missing of ["workspace", "model"] as const) test(`Schedule persists an actionable failure when its ${missing} is unavailable`, { timeout: 60_000 }, async t => {
  const f = await scheduledAgent(t, { [missing]: false });
  await f.tick();
  assert.equal(f.prompts.length, 0); assert.equal(f.task().turns.at(-1)?.kind, "system");
  const [failure] = await taskRecords(f);
  assert.equal(failure?.work.work_ref, f.task().turns.at(-1)?.turn_id);
  const run = await evaluateTask(f, "failed-turn");
  assert.deepEqual([run.funnel.executed, run.funnel.completed], [1, 0]);
  // A missing folder is the output deleted from disk: the agent runtime refuses to start in it and says so (its own sentence).
  if (missing === "workspace") assert.match(f.task().last_error ?? "", /folder does not exist/i);
  else {
    const start = f.starts.mock.calls[0]!.result;
    assert.ok(start);
    await assert.rejects(start, { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    assert.ok(f.task().last_error);
    assert.equal(f.task().last_error, f.task().turns.at(-1)?.text);
  }
});

test("Schedule keeps and delivers the submitted answer when the next Agent turn fails", { timeout: 60_000 }, async t => {
  const report = { important: true, why: "三项工作需要处理。" };
  const f = await scheduledAgent(t, { failedFollowUp: true, report });
  await f.tick();
  assert.ok(f.followUpRefusals() > 0);
  const task = f.task(), turn = task.turns.at(-1);
  assert.equal(task.last_error, null);
  assert.deepEqual([turn?.kind, turn?.text, turn?.why, turn?.important, task.unread], ["assistant", "", report.why, true, true]);
});

test("SYS-15-S7/A3: disabling Schedule during the actual model request cancels it and writes no late task result or notification", { timeout: 60_000 }, async t => {
  const f = await scheduledAgent(t, { hold: true }), before = f.task().turns;
  const ticking = f.tick();
  await f.entered;
  await f.web.delete(`/api/settings/projects/${encodeURIComponent(f.project.project_id)}/plugins`, { plugin_id: builtinPluginUuid("schedule"), expected_revision: await projectPluginRevision(f.web, f.project.project_id) });
  await f.disconnected; f.release(); await ticking;
  assert.deepEqual(f.task().turns, before);
  assert.deepEqual(await taskRecords(f), []);
  assert.equal(createLocalFeedApplication(f.store.db).snapshot(f.project.project_id).feed_items.length, 0);
});

test("Schedule task runner reports actions.unavailable without reconnect recovery when background agent service is absent", async () => {
  const runner = scheduledTaskRunner(undefined);
  await assert.rejects(
    () => runner.run({ task_id: "task-1", title: "Daily brief", instructions: "Summarize updates", history: [] }),
    (error: unknown) => {
      assert.equal((error as { code?: string }).code, "actions.unavailable");
      assert.equal((error as { text_key?: string }).text_key, "common.error.unavailable");
      assert.equal((error as { recovery?: string }).recovery, undefined, "missing local agent service must not offer reconnect");
      return true;
    },
  );
});
