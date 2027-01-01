import { addProjectPlugin } from "@molis-ai/molis-work-test-kit/local-host-http";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, type WorkEventCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTasksReadResult, WaitingReadResult, WorkLineReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { codingManifest } from "@molis-ai/molis-work-plugin-coding";
import { codingLibrary, noEffect } from "./fixtures/coding-sessions.js";
import { keepLibraryVersion } from "./fixtures/library-versions.js";
import { startProjectPlugins } from "./fixtures/plugin-callers.js";
import { openTestHome } from "./fixtures/test-home.js";

/*
 * Coding on the work line (specs/work-line §5, WLN-37, WLN-38): its sessions are events by the same registration any plugin uses, and
 * the rounds under way are rows of the task table that serve those same sessions. The workbench reads both through the mainline
 * service's own doors, as the person: nothing in the Host or the page names Coding.
 */

test("WLN-37 Coding registers its sessions as events with the event registry's two types, read-only, for the kinds it declares", () => {
  const declared = codingManifest.actions?.find(action => action.capability_id === "coding.events");
  assert.ok(declared, "Coding's Manifest declares the registration");
  assert.deepEqual([declared.operation, declared.action.scope, declared.action.input_type, declared.action.output_type, declared.action.subject_kinds],
    ["query", "project", WORK_EVENTS_INPUT_TYPE, WORK_EVENTS_OUTPUT_TYPE, ["coding_session", "coding_run", "artifact"]]);
  assert.deepEqual(declared.action.permissions, ["artifact:read"], "it asks for nothing beyond reading");
});

test("WLN-37, WLN-38, WLN-39 the workbench's line shows Coding's sessions: one under way or waiting is beside now with its task behind it, one that ended today is behind now in its own state, an old one is not on the line; the waiting count and the panel agree", { timeout: 90_000 }, async t => {
  const home = await openTestHome(t);
  const project = await home.createProject("Alpha", [builtinPluginUuid("coding")]);
  await startProjectPlugins(home.host, project.reference);
  const now = Date.now(), at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
  const library = codingLibrary(home.home, project.project_id), coding = library.sessions;
  t.after(() => library.close());
  for (const id of ["empty", "draft"]) {
    await coding.create(noEffect, { project_id: project.project_id, session_id: id, title: "", untitled: true, runtime_id: "prologue", at: at(5) });
  }
  await coding.inputs.write(noEffect, "draft", 0, { draft: "帮我检查报名表" });
  for (const [id, state, when, steps] of [["s-run", "running", at(1), null], ["s-ask", "waiting-answer", at(2), null], ["s-done", "done", at(3), null], ["s-held", "done", at(4), { mine: 1, subtasks: 0, unowned: 0 }],
    ["s-old", "done", "2020-01-01T00:00:00.000Z", null]] as const) {
    await coding.create(noEffect, { project_id: project.project_id, session_id: id, title: `${id} 的会话`, runtime_id: "prologue", at: when });
    await coding.setState(noEffect, project.project_id, id, state as never, when);
    if (steps) await coding.setSteps(noEffect, id, steps);
  }
  const { artifact } = await home.host.withProject(project.reference, runtime => keepLibraryVersion(home.home, runtime.artifacts, {
    project_id: project.project_id, actor_id: "web-user", artifact_id: "coding-report:s-done:r1", version: 1,
    artifact_type_id: "coding.report.v1", schema_version: 1, producer: { plugin_id: codingManifest.plugin_uuid },
    payload: { title: "交付报告", body_markdown: "结果", run_id: "r1", source: { session_id: "s-done" } },
    title: "交付报告", media_type: "text/markdown", origin: { kind: "pinned", subject: { kind: "coding_session", id: "s-done" }, revision: "1" } }));
  const window = { from: at(-12 * 60), to: at(12 * 60), now: at(0) }, base = `/projects/${encodeURIComponent(project.project_id)}/api/mainline`;
  const line = await home.web.post<WorkLineReadResult>(`${base}/line`, window);
  assert.deepEqual(line.issues, []);
  assert.equal(coding.inputs.read("draft").draft, "帮我检查报名表");
  const report = line.events.find(event => event.subject.kind === "artifact")!;
  assert.equal(report.event_kind, "artifact-delivered");
  assert.deepEqual(report.subject, { kind: "artifact", id: artifact.version_uuid });
  assert.equal(report.title, "交付报告");
  assert.equal(report.open?.id, "s-done");
  const sessions = line.events.filter(event => event.subject.kind === "coding_session");
  assert.deepEqual(sessions.map(event => [event.subject.id, event.wing, event.line_state, event.waiting, event.tasks.running, event.tasks.waiting]), [
    ["s-done", "done", "round-ended", false, 0, 0],   // ended today: behind now, in its own state
    ["s-held", "now", "answer", true, 0, 1],          // ended, but the person holds a step: its task waits, so the event does
    ["s-ask", "now", "answer", true, 0, 1],
    ["s-run", "now", "running", false, 1, 0],
  ]);
  assert.ok(!line.events.some(event => event.subject.id === "s-old"), "a session that ended before the window is not on the line");
  const run = sessions.find(event => event.subject.id === "s-run")!;
  assert.deepEqual(run.tasks.refs, [{ kind: "coding_session", id: "s-run" }]);
  assert.deepEqual(run.open, { kind: "item", surface: builtinPluginUuid("coding"), id: "s-run", title: "s-run 的会话", label: "打开对话" });
  assert.deepEqual(run.origin, { surface: builtinPluginUuid("coding"), title: "Coding", icon: "code" });

  // The number at the head of the line and the panel's rows come from the same facts.
  const waiting = await home.web.post<WaitingReadResult>(`${base}/waiting`, window), table = await home.web.post<BackgroundTasksReadResult>(`${base}/tasks`, {});
  assert.deepEqual(waiting.items.filter(item => item.subject.kind === "coding_session").map(item => [item.subject.id, item.source]), [["s-held", "task"], ["s-ask", "task"]]);
  assert.deepEqual(table.tasks.filter(task => task.waiting).map(task => task.subject.id).sort(), ["s-ask", "s-held"]);
  assert.deepEqual(table.tasks.map(task => task.subject.id).sort(), ["s-ask", "s-held", "s-run"]);

  // So does the number beside the project's name in the list: what stopped for the person counts, a day that went by does not.
  const waits = async () => (await home.web.get<{ lines: Array<{ project_id: string; waiting: number; html: string }> }>("/api/projects/lines")).lines.find(line => line.project_id === project.project_id)!;
  await addProjectPlugin(home.web, project.project_id, builtinPluginUuid("todo"));
  await home.host.actionClient(project.reference).invoke({ actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["todo:read", "todo:write"] },
    { capability_id: "todo.items.create" }, { title: "上周该交的表", due_date: "2020-01-02", request_id: "late" });
  const read = await waits();
  assert.equal(read.waiting, 2);
  assert.match(read.html, /s-ask 的会话/u);
  const late = (await home.web.post<WorkLineReadResult>(`${base}/line`, window)).events.find(event => event.title === "上周该交的表")!;
  assert.deepEqual([late.needs_attention, late.waiting], [true, false], "still shown as worth a look");
});


test("Recent uses persisted rounds: starting again and editing a session preserve the first ending and its window", { timeout: 60_000 }, async t => {
  const { codingSdkRuntime } = await import("./fixtures/coding-sdk-runtime.js");
  const { cogniaModelResponse } = await import("./fixtures/cognia-model-response.js");
  const { DEMO_PROJECT_ID } = await import("@molis-ai/molis-work-app-local-host/testing");
  const { codingWorkEventsAction } = await import("../plugins/native/coding/dist/work-events.js");
  const f = await codingSdkRuntime(t); await f.create("history");
  const opened = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let hold = false, calls = 0;
  f.answerModel(async () => { calls++; if (hold) { opened.resolve(); await release.promise; } return cogniaModelResponse("完成这一轮。"); });
  t.after(() => release.resolve());
  const start = async () => {
    const response = await f.call("/sessions/history/runs", { intent: "discuss", workspace_id: "work", provider_id: "fixture", model_id: "fixture", task: "检查这一轮" });
    assert.equal(response?.status, 200, JSON.stringify(response));
    return (response!.body as { run: { ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef } }).run.ref;
  };
  const settle = async (ref: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunRef) => {
    for (const deadline = Date.now() + 15_000;;) {
      const run = await f.adapter.read(ref);
      if (run.phase === "completed") return run;
      assert.ok(Date.now() < deadline, "real SDK round must settle");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const first = await settle(await start()); assert.ok(first.ended_at);
  const window = { from: new Date(Date.parse(first.ended_at!) - 1).toISOString(), now: new Date(Date.parse(first.ended_at!) + 1).toISOString(), to: new Date(Date.parse(first.ended_at!) + 60_000).toISOString() };
  const caller = { actor_id: "web-user", project_id: DEMO_PROJECT_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: ["artifact:read"] };
  const events = async (range = window) => (await f.service.invoke(caller, codingWorkEventsAction, range) as WorkEventCollection).events;
  const before = (await events()).filter(event => event.event_kind === "round-finished");
  assert.equal(before.length, 1); assert.equal(before[0]!.occurred_at, first.ended_at); assert.ok(before[0]!.event_id.includes(first.ref.run_id));
  const later = new Date(Date.parse(first.ended_at!) + 10_000).toISOString();
  await f.sessions.rename(noEffect, DEMO_PROJECT_ID, "history", "改名后", later);
  await f.sessions.setGoal(noEffect, DEMO_PROJECT_ID, "history", "goal-after-finish", later);
  const renamed = (await events()).filter(event => event.event_kind === "round-finished");
  assert.equal(renamed[0]!.event_id, before[0]!.event_id); assert.equal(renamed[0]!.occurred_at, first.ended_at);
  assert.deepEqual((await events({ ...window, from: later, now: new Date(Date.parse(later) + 1).toISOString() })).filter(event => event.event_kind === "round-finished"), []);
  await f.sessions.setGoal(noEffect, DEMO_PROJECT_ID, "history", null, later);
  hold = true; const second = await start(); await opened.promise;
  const running = await events();
  assert.equal(running.find(event => event.event_id === before[0]!.event_id)?.occurred_at, first.ended_at);
  assert.ok(running.some(event => event.event_id === "coding-session:history"), "the original work-line session summary stays");
  const reads = calls; await events(); assert.equal(calls, reads, "event reads do not call the model");
  release.resolve(); await settle(second); await f.reopenSdk();
  const persisted = (await events()).filter(event => event.event_kind === "round-finished");
  assert.equal(persisted.length, 2); assert.equal(new Set(persisted.map(event => event.event_id)).size, 2);
  assert.equal(persisted.find(event => event.event_id === before[0]!.event_id)?.occurred_at, first.ended_at);
  const original = await f.adapter.readSession({ runtime_id: "prologue", session_id: first.ref.session_id });
  assert.ok(original.owner);
  for (const changed of [{ project_id: "other-project" }, { install_id: "other-installation" }]) {
    const foreign = await f.adapter.createSession({ ...original.owner!, ...changed, title: "Foreign", role_id: "test" });
    await f.create(foreign.session_id);
    await f.sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, foreign.session_id, foreign.session_id, later);
    await assert.rejects(events(), { code: "agent.session_unknown" });
    await f.sessions.archive(noEffect, DEMO_PROJECT_ID, foreign.session_id, later);
  }
});
