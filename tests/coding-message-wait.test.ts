import { PROJECT_SETTINGS_READS, pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, handleProjectPluginHttp, releaseProjectPlugins, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host/testing";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentConversationActions } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { agentCollaborationActions as collaboration, type AgentCollaborationCondition, type AgentCollaborationWait, type AgentContinuationView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { projectDirectoryActions, projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
// The surface and its release from the same module: a second copy would not know the plugin this one started.
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { pageText } from "./fixtures/page-text.js";

// specs/prologue-adoption §4.6.10: the wait hangs on the session's step; once it is over the platform starts the next round, and Coding takes that in.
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
  let statusUnavailable = false, rounds = 0;
  const began: { run_id: string; from: string }[] = [], ran: string[] = [], picks: object[] = [];
  const starts: Array<{ task: string }> = [], cancels: string[] = [], continued: { kind: string; wait_id: string; character?: unknown }[] = [], cancelledWaits: string[] = [];
  const now = () => new Date().toISOString();
  const wait = (park: typeof parks[number], run: string): Held => ({ session_id: "sdk-b",
    wait: { wait_id: park.wait_id, session_id: "sdk-b", run_id: run, for_rounds: [run], taskboard_id: "board-b", node_id: "session", by: "agent", reason: park.reason, mode: "all", until: park.until ?? "success",
      ...(park.background_subtasks ? { background_subtasks: park.background_subtasks } : {}), on_failure: park.on_failure ?? "block", deadline_at: now(), conditions: [{ ...park.condition, last: { status: "pending", at: now() } }], state: "waiting", created_at: now() },
    continuation: { taskboard_id: "board-b", node_id: "session", session_id: "sdk-b", request_key: `board-b.${park.wait_id}`, state: "armed", auto: true } });
  // The platform starts the session's next round: it takes the wait up, and what Coding knows of it is on record.
  const next = (from: string) => { const run_id = `rp${++rounds}`; began.push({ run_id, from }); ran.push(run_id); return run_id; };
  const begin = (one: Held) => { Object.assign(one.continuation, { state: "started", run_id: next(one.wait.run_id!) }); };
  // How the task graph settles a wait: success, or (until settled, or on_failure continue) a failure, lets the step go on, and the platform starts the round; otherwise it is held.
  const fire = (id: string, status: "satisfied" | "failed", note?: string, state?: AgentCollaborationWait["state"]) => {
    const one = waits.find(item => item.wait.wait_id === id)!;
    one.wait.conditions[0]!.last = { status, at: now(), ...(note ? { note } : {}) };
    one.wait.state = state ?? (status === "satisfied" || one.wait.until === "settled" ? "satisfied" : "failed");
    if (status === "satisfied" || one.wait.until === "settled" || one.wait.on_failure === "continue") begin(one); else one.continuation.state = "blocked";
  };
  const actions = pluginActions(store, DEMO_PROJECT_ID);
  actions.registry.registerProvider({ provider: { provider_id: "fe35184e-25e4-431f-b521-881725439ead", title: "fixture", kind: "system" }, definitions: [collaboration.read, collaboration.control, agentConversationActions.setCharacter], handlers: [
    { ...agentConversationActions.setCharacter, handle: async (_caller, input) => { picks.push(input as object); return { session: (input as { session: object }).session, step_pause_mode: "continue", network: "on" }; } },
    { ...collaboration.read, handle: async (_caller, input) => { const session = (input as { session_id?: string }).session_id;
      // As the Host serves it: one view a session, its latest wait that still matters (open, or not taken up or given up).
      const latest = (id: string) => [...waits].reverse().find(one => one.session_id === id && (one.wait.state === "waiting" || !["started", "cancelled"].includes(one.continuation.state))) ?? { session_id: id };
      return { sessions: (session === undefined ? [...new Set(waits.map(one => one.session_id))] : [session]).map(id => structuredClone(latest(id))) }; } },
    { ...collaboration.control, handle: async (_caller, input) => { const { kind, wait_id } = input as { kind: string; wait_id: string };
      const one = waits.find(item => item.wait.wait_id === wait_id)!;
      // Given up while it waits: cancelled. Over already, its step held for the person: the step is given back, and the
      // Host no longer shows it (here, as a cancelled continuation).
      if (kind === "cancel-wait") { if (one.wait.state === "waiting") one.wait.state = "cancelled"; one.continuation.state = "cancelled"; cancelledWaits.push(wait_id); }
      // The person goes on, whether it is over and held for them or not: the platform starts their round, which takes the wait up.
      else { if (one.wait.state === "waiting") one.wait.state = "cancelled"; continued.push(input as never); begin(one); }
      return { session: structuredClone(one) }; } },
  ] });
  const agentHost = { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
    const id = definition.capability_id, input = args as unknown as any[];
    if (id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
    if (id === agent.readProjectBoard.capability_id) return { items: [], overlaps: [] } as Output;
    if (id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
    if (id === agent.listActions.capability_id) return [] as Output;
    if (id === agent.readSession.capability_id) return { runs: [], latest_run: ran.length ? { ref: { session_id: "sdk-b", run_id: ran.at(-1) } } : null } as Output;
    if (id === agent.readRun.capability_id) return { ref: input[1], started_at: now(), turns: [{ kind: "user", text: "HOW THE WAIT STANDS" }], frozen: { ...began.filter(one => one.run_id === input[1].run_id).map(({ from }) => ({ goes_on: "wait", continued_from: { session_id: "sdk-b", run_id: from } }))[0], role_id: "builder", directory: { canonical_path: root, realpath_verified: true }, directories: { default: "work", execution: { kind: "folder", workspace_id: "work" } },
      provider_id: "p", model_id: "m", skills: [], mcp_tools: [], character: { ref: { kind: "personal", character_id: "before", owner_actor_id: "web-user" } } } } as Output;
    if (id === agent.cancelMessage.capability_id) { cancels.push(input[1]); return undefined as Output; }
    if (id === agent.readBackground.capability_id) return [] as Output;
    if (id === agent.prioritizeSession.capability_id) return { notified: ["sdk-a"], paths: ["src/x.ts"] } as Output;
    if (id === agent.startRun.capability_id) {
      starts.push(input[1]);
      // The Host starts the round under the continuation's key when one may go on: it is taken up, once.
      for (const one of waits) if (one.continuation.state === "eligible") Object.assign(one.continuation, { state: "started", run_id: `rb${starts.length}` });
      ran.push(`rb${starts.length}`);
      const park = parks.shift();
      if (park) waits.push(wait(park, `rb${starts.length}`));
      return { ref: { session_id: "sdk-b", run_id: `rb${starts.length}` }, frozen: {} } as Output;
    }
    if (id === agent.waitRun.capability_id) return { version: "v1", view: { ref: input[1], phase: "completed", frozen: { role_id: "builder", text_materials: [] }, turns: [], activity: [], awaiting_input: [] } } as Output;
    if (id === agent.listRuntimes.capability_id) return [{ runtime_id: "prologue", supports_character_limits: true, capabilities: { mcp: "unsupported" } }] as Output;
    if (id === projectSettingsCapabilities.runtime.capability_id) return null as Output;
    if (id === agent.readSessionStatuses.capability_id) {
      if (statusUnavailable) throw new Error("runtime unavailable");
      return input[1].map((session_id: string) => ({ session_id, latest_phase: "completed", recovery: false, checkpoint_busy: false, ...(session_id === "sdk-b" && began.length ? { goes_on_runs: began.map(one => one.run_id) } : {}) })) as Output;
    }
    throw new Error(`Unexpected capability ${id}`);
  } };
  const host = () => withFakeAgentHost({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value, agentHost,
  }, [], PROJECT_SETTINGS_READS);
  const server = createServer((request, response) => {
    void runWithLocale("zh", () => handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host()))
      .catch(error => { response.writeHead(500); response.end(String(error)); });
  });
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

    // The answer comes, and the platform starts B's next round. Coding takes it in as it looks, follows it to its end, and starts nothing itself.
    fire("w1", "satisfied");
    await until("B's round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    assert.equal(starts.length, 1);
    // Waiting on a background command until it ends, either way, then the service restarts: still waiting, and the round that began meanwhile is taken in.
    parks.push({ wait_id: "w3", condition: { kind: "command", ref: "bg-1", label: "后台命令 npm test结束" }, reason: "等完整测试跑完", until: "settled" });
    assert.equal((await call("/sessions/b/runs", send("跑完整测试再修"))).status, 200);
    await until("B waits on the command", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    await releaseProjectPlugins(store, DEMO_PROJECT_ID);
    const after = await call("/state");
    assert.equal(after.status, 200, JSON.stringify(after.body));
    assert.deepEqual([after.body.sessions.find((session: any) => session.session_id === "b").queued.waiting_for], ["command"]);
    fire("w3", "failed", "exit 1，2 failing");
    // That one had waited in its turn and gone on again before Coding looked.
    next(next(began.at(-1)!.run_id));
    await until("B's round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    // Done again, it is told its task with how the wait stood.
    const redo = await call("/sessions/b/runs", { ...send("不得换掉原任务"), repeat_run_id: began.at(-1)!.run_id, auto_skills: false });
    assert.equal(redo.status, 200, JSON.stringify(redo.body));
    assert.equal(starts.at(-1)!.task, "跑完整测试再修\n\nHOW THE WAIT STANDS");
    await until("the redone round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    // A request that expires unanswered does not start a round on its own: the person decides.
    parks.push({ wait_id: "w5", condition: { kind: "envelope", ref: "m5", label: "会话「改接口」的答复" }, reason: "等 m5 的答复" });
    assert.equal((await call("/sessions/b/runs", send("第三件事"))).status, 200);
    await until("B waits a third time", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    fire("w5", "failed", undefined, "expired");
    for (const deadline = Date.now() + 5_000; !(await call("/sessions/b")).body.session.queued?.note;) {
      if (Date.now() > deadline) throw new Error("no note for the person"); await new Promise(resolve => setTimeout(resolve, 50));
    }
    const expired = (await call("/sessions/b")).body.session.queued;
    const on = "会话「改接口」的答复";
    assert.deepEqual([expired.wait_id, expired.waiting_for, expired.after_title], ["w5", "reply", on]);
    assert.equal(expired.note, pageText("zh", "coding")("coding.wait.hold-expired", { on }));
    assert.ok(expired.note.includes(on));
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
    // Started now instead: the person goes on before it is over, and the platform starts that round.
    parks.push({ wait_id: "w6", condition: { kind: "command", ref: "bg-2", label: "后台命令 npm run build结束" }, reason: "等构建" });
    assert.equal((await call("/sessions/b/runs", send("第四件事"))).status, 200);
    await until("B waits a fourth time", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    // What they pick for the conversation meanwhile the platform hears of as they pick it.
    assert.equal((await call("/sessions/b", { character: null }, "PATCH")).status, 200);
    assert.deepEqual(picks, [{ session: { runtime_id: "prologue", session_id: "sdk-b" }, character: null }]);
    const before = starts.length, goOn = await call("/sessions/b/queued", { action: "start", wait_id: "w6" });
    assert.deepEqual([goOn.status, goOn.body], [200, { started: true }]);
    assert.deepEqual(continued.map(({ kind, wait_id }) => [kind, wait_id]), [["continue-now", "w6"]]);
    // Coding follows it as it does its own.
    await until("B's started round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    // Over, and held for the person: the same press.
    parks.push({ wait_id: "w6b", condition: { kind: "command", ref: "bg-2b", label: "后台命令 npm run lint结束" }, reason: "等检查" });
    assert.equal((await call("/sessions/b/runs", send("又一件事"))).status, 200);
    await until("B waits for the check", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    fire("w6b", "failed", undefined, "needs-reconciliation");
    assert.equal((await call("/sessions/b/queued", { action: "start", wait_id: "w6b" })).status, 200);
    assert.deepEqual([continued.length, starts.length], [2, before + 1], "Coding starts neither itself");
    await until("B's round on what was held ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    assert.equal((await call("/sessions/b/runs", send("接着把没办完的办完"))).status, 200, "nothing of the old wait is in the way");
    await until("B's next round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    parks.push({ wait_id: "w8", condition: { kind: "command", ref: "bg-3", label: "后台检查" }, reason: "等检查" });
    assert.equal((await call("/sessions/b/runs", send("第六件事"))).status, 200);
    await until("B waits before the runtime becomes unreadable", () => sessions.get(DEMO_PROJECT_ID, "b").state === "queued");
    statusUnavailable = true;
    const stopped = await call("/sessions/b/queued", { action: "cancel", wait_id: "w8" });
    assert.equal(stopped.status, 200);
    assert.equal(cancelledWaits.at(-1), "w8");
    assert.equal(sessions.get(DEMO_PROJECT_ID, "b").state, "reconcile-required");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});
