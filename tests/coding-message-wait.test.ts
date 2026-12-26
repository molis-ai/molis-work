import { requestEnvelope } from "./coding-request-data.js";
import { PROJECT_SETTINGS_READS, pluginActions, servesRoles, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import { openCharacters } from "./fixtures/characters-store.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { charactersProvider, LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, handleProjectPluginHttp, releaseProjectPlugins, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentCollaborationActions as collaboration, type AgentCollaborationCondition, type AgentCollaborationWait, type AgentContinuationView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { projectDirectoryActions, projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
// The surface and its release from the same module: a second copy would not know the plugin this one started.
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { continuationEvents } from "./fixtures/continuation-ready.js";

// specs/prologue-adoption §4.6.10: the wait hangs on the session's step; once it is over the plugin starts the next round, which takes the continuation up.
test("a round that ends waiting on an answer or a background command waits as the task graph keeps it, goes on with its task, keeps waiting across a restart, and can be given up", { timeout: 60_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-message-wait-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root, ["m", "m2"].map(model_id => ({ provider_id: "p", model_id }))); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID), at = new Date().toISOString();
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "a", title: "改接口", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "a", "sdk-a", at);
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "b", title: "调用方", runtime_id: "prologue", at });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "b", "sdk-b", at);
  // The task graph's waits, as the Host serves them. B's model waits in each round it runs: on a request, or a command.
  type Held = { session_id: string; wait: AgentCollaborationWait; continuation: AgentContinuationView };
  const waits: Held[] = [], parks: Array<{ wait_id: string; condition: Omit<AgentCollaborationCondition, "last">; reason: string; until?: "settled"; on_failure?: "continue"; background_subtasks?: AgentCollaborationWait["background_subtasks"] }> = [];
  let statusUnavailable = false, waited = { role_id: "builder", character: true };
  const personal = openCharacters(root, "web-user");
  const starts: Array<{ task: string; material_notice_offsets?: readonly number[]; model_selection?: { provider_id: string; model_id: string }; background_wait_id?: string; role_id?: string; character?: unknown }> = [], switched: Record<string, object> = {}, cancels: string[] = [], continued: string[] = [], cancelledWaits: string[] = [];
  const now = () => new Date().toISOString(), told = (task: string) => requestEnvelope(task, "wait") as ReturnType<typeof JSON.parse>;
  const wait = (park: typeof parks[number], run: string): Held => ({ session_id: "sdk-b",
    wait: { wait_id: park.wait_id, session_id: "sdk-b", run_id: run, for_rounds: [run], taskboard_id: "board-b", node_id: "session", by: "agent", reason: park.reason, mode: "all", until: park.until ?? "success",
      ...(park.background_subtasks ? { background_subtasks: park.background_subtasks } : {}), on_failure: park.on_failure ?? "block", deadline_at: now(), conditions: [{ ...park.condition, last: { status: "pending", at: now() } }], state: "waiting", created_at: now() },
    continuation: { taskboard_id: "board-b", node_id: "session", session_id: "sdk-b", request_key: `board-b.${park.wait_id}`, state: "armed", auto: true } });
  // How the task graph settles a wait: success, or (until settled, or on_failure continue) a failure, lets the step go on; otherwise it is held.
  // Then the runtime asks for the start of a continuation that may go on by itself, and the platform has Coding start it: `fire` answers what
  // came of that, or undefined when nothing was asked.
  const fire = async (id: string, status: "satisfied" | "failed", note?: string, state?: AgentCollaborationWait["state"]) => {
    const one = waits.find(item => item.wait.wait_id === id)!;
    one.wait.conditions[0]!.last = { status, at: now(), ...(note ? { note } : {}) };
    const goes = status === "satisfied" || one.wait.until === "settled" || one.wait.on_failure === "continue";
    one.wait.state = state ?? (status === "satisfied" || one.wait.until === "settled" ? "satisfied" : "failed");
    one.continuation.state = goes ? "eligible" : "blocked";
    return goes ? events.tell(one) : undefined;
  };
  const actions = pluginActions(store, DEMO_PROJECT_ID), events = continuationEvents(store, DEMO_PROJECT_ID);
  actions.registry.registerProvider({ provider: { provider_id: "fe35184e-25e4-431f-b521-881725439ead", title: "fixture", kind: "system" }, definitions: [collaboration.read, collaboration.control], handlers: [
    { ...collaboration.read, handle: async (_caller, input) => { const session = (input as { session_id?: string }).session_id;
      // As the Host serves it: one view a session, its latest wait that still matters (open, or not taken up or given up).
      const latest = (id: string) => [...waits].reverse().find(one => one.session_id === id && (one.wait.state === "waiting" || !["started", "cancelled"].includes(one.continuation.state))) ?? { session_id: id };
      return { sessions: (session === undefined ? [...new Set(waits.map(one => one.session_id))] : [session]).map(id => structuredClone(latest(id))) }; } },
    { ...collaboration.control, handle: async (_caller, input) => { const { kind, wait_id } = input as { kind: string; wait_id: string };
      const one = waits.find(item => item.wait.wait_id === wait_id)!;
      // Given up while it waits: cancelled. Over already, its step held for the person: the step is given back, and the
      // Host no longer shows it (here, as a cancelled continuation).
      if (kind === "cancel-wait") { if (one.wait.state === "waiting") one.wait.state = "cancelled"; one.continuation.state = "cancelled"; cancelledWaits.push(wait_id); }
      else if (one.continuation.state === "blocked") { one.continuation.state = "cancelled"; continued.push(wait_id); }
      else { one.wait.state = "cancelled"; one.wait.continued = true; one.continuation.state = "eligible"; continued.push(wait_id); }
      return { session: structuredClone(one) }; } },
  ] });
  servesRoles(actions);
  actions.registry.registerProvider(charactersProvider({ project_id: DEMO_PROJECT_ID }, { actorId: "web-user", open: () => ({ service: personal.service, close() {} }) }));
  const agentHost = { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
    const id = definition.capability_id, input = args as unknown as any[];
    if (id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
    if (id === agent.readProjectBoard.capability_id) return { items: [], overlaps: [] } as Output;
    if (id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }, { role_id: "writers", available: true }] as Output;
    if (id === agent.listActions.capability_id) return [] as Output;
    if (id === agent.readSession.capability_id) return { runs: [] } as Output;
    if (id === agent.readRun.capability_id) return { ref: input[1], frozen: { role_id: waited.role_id, directory: { canonical_path: root, realpath_verified: true }, directories: { default: "work", execution: { kind: "folder", workspace_id: "work" } },
      provider_id: "p", model_id: "m", skills: [], mcp_tools: [], ...(waited.character ? { character: { ref: { kind: "personal", character_id: "before", owner_actor_id: "web-user" } } } : {}) }, model_switch: switched[input[1].run_id] } as Output;
    if (id === agent.cancelMessage.capability_id) { cancels.push(input[1]); return undefined as Output; }
    if (id === agent.readBackground.capability_id) return [] as Output;
    if (id === agent.prioritizeSession.capability_id) return { notified: ["sdk-a"], paths: ["src/x.ts"] } as Output;
    if (id === agent.startRun.capability_id) {
      starts.push(input[1]);
      // The Host starts the round under the continuation's key when one may go on: it is taken up, once.
      for (const one of waits) if (one.continuation.state === "eligible") Object.assign(one.continuation, { state: "started", run_id: `rb${starts.length}` });
      const park = parks.shift();
      if (park) waits.push(wait(park, `rb${starts.length}`));
      return { ref: { session_id: "sdk-b", run_id: `rb${starts.length}` }, frozen: {} } as Output;
    }
    if (id === agent.waitRun.capability_id) return { version: "v1", view: { ref: input[1], phase: "completed", frozen: { role_id: "builder", text_materials: [] }, turns: [], activity: [], awaiting_input: [] } } as Output;
    if (id === agent.listRuntimes.capability_id) return [{ runtime_id: "prologue", supports_character_limits: true, capabilities: { mcp: "unsupported" } }] as Output;
    if (id === projectSettingsCapabilities.runtime.capability_id) return null as Output;
    if (id === agent.readSessionStatuses.capability_id) {
      if (statusUnavailable) throw new Error("runtime unavailable");
      return input[1].map((session_id: string) => ({ session_id, latest_phase: "completed", recovery: false, checkpoint_busy: false })) as Output;
    }
    throw new Error(`Unexpected capability ${id}`);
  } };
  const host = () => withFakeAgentHost({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value, agentHost,
  }, [], PROJECT_SETTINGS_READS);
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host()).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const call = async (path: string, body?: unknown, method = "POST") => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8${path}`, body === undefined ? {} : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: result.status, body: await result.json() };
  };
  const until = async (what: string, check: () => boolean, ms = 15_000) => {
    for (const deadline = Date.now() + ms; !check();) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
  };
  const send = (task: string) => ({ task, intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m" });
  try {
    // R-CODING-RECEIPT-01: waitRun completes immediately; a later start receipt must not overwrite its queued state.
    // B's round asks and waits on the answer: B waits, and nothing else can be sent meanwhile.
    parks.push({ wait_id: "w1", condition: { kind: "envelope", ref: "m1", label: "会话「改接口」的答复" }, reason: "改完告诉我" });
    assert.equal((await call("/sessions/b/runs", send("在调用方用新参数"))).status, 200);
    await until("B waits", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    const read = await call("/sessions/b");
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.deepEqual([read.body.session.queued.waiting_for, read.body.session.queued.after_title], ["reply", "会话「改接口」的答复"]);
    // BL-305 (#1304): a coded refusal answers by its kind; the session waiting is a conflict.
    const startsBeforeRefusal = starts.length;
    const refused = await call("/sessions/b/runs", send("别的事"));
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, "coding.waiting");
    assert.equal(starts.length, startsBeforeRefusal);
    assert.equal(sessions.get(DEMO_PROJECT_ID, "b").state, "queued");

    // The answer comes: B goes on with its original task, in the same way of working (the answer itself reaches it
    // through the task graph), and the continuation is taken up. The next round waits again, on a check it starts.
    parks.push({ wait_id: "w2", condition: { kind: "command", ref: "bg-0", label: "后台命令 npm test结束" }, reason: "再等一次测试" });
    assert.deepEqual(await fire("w1", "satisfied"), { run: { session_id: "sdk-b", run_id: "rb2" } }, "the platform hears which round took the wait up");
    assert.equal(starts.length, 2);
    assert.equal(told(starts[1].task).reason, "改完告诉我");
    assert.deepEqual(told(starts[1].task).conditions, [{ kind: "envelope", ref: "m1", status: "satisfied" }]);
    assert.doesNotMatch(starts[1].task, /在调用方用新参数/, "the conversation holds the task already");
    assert.equal(waits[0]!.continuation.state, "started");
    // Going on a second time, it is told of that wait alone, and works on the model the person switched to meanwhile.
    await until("B waits again", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    switched.rb2 = { now: "m2", now_provider_id: "p" };
    await fire("w2", "satisfied");
    assert.equal(starts.length, 3);
    assert.deepEqual([starts[1].model_selection, starts[2].model_selection], [{ provider_id: "p", model_id: "m" }, { provider_id: "p", model_id: "m2" }]);
    assert.doesNotMatch(starts[2].task, /在调用方用新参数/);
    assert.doesNotMatch(starts[2].task, /改完告诉我/);
    assert.deepEqual(told(starts[2].task).conditions, [{ kind: "command", ref: "bg-0", status: "satisfied" }]);
    await until("B's round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    // Waiting on a background command until it ends, either way, then the service restarts: still waiting; the
    // command's end lets B go on once, and the round is told it failed.
    parks.push({ wait_id: "w3", condition: { kind: "command", ref: "bg-1", label: "后台命令 npm test结束" }, reason: "等完整测试跑完", until: "settled" });
    assert.equal((await call("/sessions/b/runs", send("跑完整测试再修"))).status, 200);
    await until("B waits on the command", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    const after = await call("/state");
    assert.equal(after.status, 200, JSON.stringify(after.body));
    assert.deepEqual([after.body.sessions.find((session: any) => session.session_id === "b").queued.waiting_for], ["command"]);
    await fire("w3", "failed", "exit 1，2 failing");
    assert.equal(starts.length, 5, "B goes on after the restart");
    assert.deepEqual(told(starts[4].task).conditions, [{ kind: "command", ref: "bg-1", status: "failed", note: "exit 1，2 failing" }]);
    assert.deepEqual(await events.tell(waits.find(one => one.wait.wait_id === "w3")!), { later: { code: "coding.wait_settled" } });
    assert.equal(starts.length, 5, "gone on once, however often it is asked for");
    await until("B's round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    // A request that expires unanswered does not start a round on its own: the person decides.
    parks.push({ wait_id: "w5", condition: { kind: "envelope", ref: "m5", label: "会话「改接口」的答复" }, reason: "等 m5 的答复" });
    assert.equal((await call("/sessions/b/runs", send("第三件事"))).status, 200);
    await until("B waits a third time", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    assert.equal(await fire("w5", "failed", undefined, "expired"), undefined);
    for (const deadline = Date.now() + 5_000; !(await call("/sessions/b")).body.session.queued?.note;) {
      if (Date.now() > deadline) throw new Error("no note for the person"); await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.match((await call("/sessions/b")).body.session.queued.note, /会话「改接口」的答复等到期限也没有结果/);
    assert.equal(starts.length, 6);
    // Given up: the request is withdrawn; the wait is over already, and its step, held for the person, is given back; the
    // session is free.
    const cancelled = await call("/sessions/b/queued", { action: "cancel", wait_id: "w5" });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.deepEqual([cancels, cancelledWaits], [["m5"], ["w5"]]);
    assert.equal(sessions.get(DEMO_PROJECT_ID, "b").state, "done");
    assert.equal((await call("/sessions/b")).body.session.queued, null);
    // Priority: the others are told to make way, by the names the person knows; the mark shows in the directory.
    const marked = await call("/sessions/b/priority", { on: true });
    assert.equal(marked.status, 200, JSON.stringify(marked.body));
    assert.deepEqual([marked.body.priority, marked.body.notified, marked.body.paths], [true, ["改接口"], ["src/x.ts"]]);
    assert.equal((await call("/state")).body.sessions.find((session: any) => session.session_id === "b").priority, true);
    assert.equal((await call("/sessions/b/priority", { on: false })).body.priority, false);
    // Started now instead: the person goes on before it is over, and the round started now takes the continuation up.
    parks.push({ wait_id: "w6", condition: { kind: "command", ref: "bg-2", label: "后台命令 npm run build结束" }, reason: "等构建" });
    assert.equal((await call("/sessions/b/runs", send("第四件事"))).status, 200);
    await until("B waits a fourth time", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    const goOn = await call("/sessions/b/queued", { action: "start", wait_id: "w6" });
    assert.equal(goOn.status, 200, JSON.stringify(goOn.body));
    assert.equal(told(starts[7].task).continued_by_person, true);
    assert.equal(told(starts[7].task).conditions[0].ref, "bg-2");
    assert.deepEqual(continued, ["w6"]);
    assert.equal(waits.find(one => one.wait.wait_id === "w6")!.continuation.state, "started");
    // Over with its step held for the person, and they start it: the step is given back first, so the wait does not keep them from their next words.
    await until("B's started round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    const before = starts.length;
    parks.push({ wait_id: "w6b", condition: { kind: "command", ref: "bg-2b", label: "后台命令 npm run lint结束" }, reason: "等检查" });
    assert.equal((await call("/sessions/b/runs", send("又一件事"))).status, 200);
    await until("B waits for the check", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    await fire("w6b", "failed", undefined, "needs-reconciliation");
    assert.equal((await call("/sessions/b/queued", { action: "start", wait_id: "w6b" })).status, 200);
    assert.deepEqual(continued, ["w6", "w6b"]);
    assert.equal(told(starts[before + 1].task).continued_by_person, true);
    await until("B's round on what was held ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    assert.equal((await call("/sessions/b/runs", send("接着把没办完的办完"))).status, 200, "nothing of the old wait is in the way");
    await until("B's next round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    starts.splice(before);
    // The session asked failed its round without answering, and B said it would deal with that: B goes on and is told so.
    await until("B's started round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    parks.push({ wait_id: "w7", condition: { kind: "envelope", ref: "m7", label: "会话「改接口」的答复" }, reason: "等 m7 的答复", on_failure: "continue" });
    assert.equal((await call("/sessions/b/runs", send("第五件事"))).status, 200);
    await until("B waits a fifth time", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    await fire("w7", "failed", "收信的会话那一轮失败了，没有答复");
    assert.equal(starts.length, 10, "B goes on when the other round failed");
    assert.deepEqual(told(starts[9].task).conditions, [{ kind: "envelope", ref: "m7", status: "failed", note: "收信的会话那一轮失败了，没有答复" }]);
    await until("the last answer round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    const redo = await call("/sessions/b/runs", { ...send("不得换掉原任务"), repeat_run_id: "rb10", auto_skills: false });
    assert.equal(redo.status, 200, JSON.stringify(redo.body));
    assert.equal(starts[10]!.task, `第五件事\n\n${starts[9]!.task}`, "the failed-wait outcome travels with its task");
    assert.deepEqual(starts[10]!.material_notice_offsets, ["第五件事\n\n".length]);
    await until("the redone wait ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    // What a helper of its own brings back goes to the role that sent it out, with the Character this conversation has now, as after any other wait.
    parks.push({ wait_id: "w9", condition: { kind: "node", ref: "sub", label: "子任务" }, reason: "等子任务", background_subtasks: [{}] as never });
    assert.equal((await call("/sessions/b/runs", send("第七件事"))).status, 200);
    await until("B waits for its helper", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    await fire("w9", "satisfied");
    assert.deepEqual([starts.at(-1)!.background_wait_id, starts.at(-1)!.role_id, starts.at(-1)!.character], ["w9", "builder", null]);
    await until("what the helper brought is taken up", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    // The person picks a Character while it waits. One the role that waits can be carried by comes along; one it cannot keeps nothing from going on, as the round before was, and stays picked.
    const member = (host_tools: string[] | null) => ({ kind: "project" as const, member_id: personal.service.roles.addMember(DEMO_PROJECT_ID, personal.service.create({ title: `Mine ${host_tools}`, instructions: "Mine.", host_tools }).character_id).current.member_id });
    const plain = member(null), sends = member(["read-file", "remember"]);
    for (const [at, [role_id, picked, carried]] of ([["builder", plain, plain], ["writers", plain, null], ["builder", sends, null]] as const).entries()) {
      waited = { role_id, character: false };
      assert.equal((await call("/sessions/b", { character: null }, "PATCH")).status, 200);
      parks.push({ wait_id: `picked-${at}`, condition: { kind: "node", ref: "sub", label: "子任务" }, reason: "等子任务", background_subtasks: [{}] as never });
      assert.equal((await call("/sessions/b/runs", send("第八件事"))).status, 200);
      await until("B waits for its writers", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
      assert.equal((await call("/sessions/b", { character: picked }, "PATCH")).status, 200);
      const before: number = starts.length;
      assert.deepEqual(await fire(`picked-${at}`, "satisfied"), { run: { session_id: "sdk-b", run_id: `rb${before + 1}` } });
      assert.deepEqual([starts.length, starts.at(-1)!.role_id, starts.at(-1)!.character, (await call("/sessions/b")).body.character], [before + 1, role_id, carried, picked]);
      await until("it is done", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    }
    waited = { role_id: "builder", character: true };
    assert.equal((await call("/sessions/b", { character: null }, "PATCH")).status, 200);
    parks.push({ wait_id: "w8", condition: { kind: "command", ref: "bg-3", label: "后台检查" }, reason: "等检查" });
    assert.equal((await call("/sessions/b/runs", send("第六件事"))).status, 200);
    await until("B waits before the runtime becomes unreadable", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    statusUnavailable = true;
    const stopped = await call("/sessions/b/queued", { action: "cancel", wait_id: "w8" });
    assert.equal(stopped.status, 200);
    assert.equal(cancelledWaits.at(-1), "w8");
    assert.equal(sessions.get(DEMO_PROJECT_ID, "b").state, "reconcile-required");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); personal.close(); store.close(); rmSync(root, { recursive: true, force: true }); }
});
