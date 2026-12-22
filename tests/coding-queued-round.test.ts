import { fencedMaterialText, joinMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { PROJECT_SETTINGS_READS, pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, handleProjectPluginHttp, releaseProjectPlugins, openProjectVersionStores } from "@molis-ai/molis-work-app-local-host";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentCollaborationActions as collaboration, type AgentCollaborationSessionView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
// The surface and its release from the same module: a second copy would not know the plugin this one started.
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { continuationEvents } from "./fixtures/continuation-ready.js";

// specs/prologue-adoption §4.6.10: the Host keeps the wait on the session's step; the plugin keeps the queued send and starts it once the step may go on.
test("a round told to wait for another session's work waits on it, starts on its own when that work is done, waits for the person when it is not, can be given up, and a start refused (revoked, cancelled) writes nothing", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-queued-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID), at = new Date().toISOString();
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "a", title: "改标签格式", runtime_id: "prologue", at });
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "b", title: "标签加前缀", runtime_id: "prologue", at });
  // The project's board as the Host reports it: one entry a conversation (runtime session), A's round running now.
  const work: any[] = [{ session_id: "sdk-a", title: "改标签格式", doing: "改 src/label.ts 的格式", state: "running", directory: root, paths: ["src/label.ts"], updated_at_ms: 1 }];
  let queuedCount = 0;
  // The Host's side, as the plugin sees it: each session's wait and its step's continuation (the task graph's, not the plugin's).
  const waits: Array<Required<Pick<AgentCollaborationSessionView, "wait" | "continuation">> & { session_id: string }> = [], calls: Array<[string, unknown]> = [];
  const fire = (id: string, outcome: "done" | "not-done") => { const one = waits.find(item => item.wait.wait_id === id)!;
    one.wait.state = outcome === "done" ? "satisfied" : "failed"; one.wait.conditions[0]!.last = { status: outcome === "done" ? "satisfied" : "failed", at: new Date().toISOString() };
    one.continuation.state = outcome === "done" ? "eligible" : "blocked";
    // The runtime asks the Home's starter for a continuation that may go on by itself; the Host tells Coding.
    if (outcome === "done") void events.tell(one); };
  // A start the Host refuses (the authority withdrawn, the call cancelled) by the time a wait is over.
  let refusal: Error | undefined;
  // A start on its way to the Host, held there until the test lets it go on.
  let holding: Promise<void> | undefined, letGo = () => {};
  const actions = pluginActions(store, DEMO_PROJECT_ID), events = continuationEvents(store, DEMO_PROJECT_ID);
  actions.registry.registerProvider({ provider: { provider_id: "fe35184e-25e4-431f-b521-881725439ead", title: "fixture", kind: "system" }, definitions: [collaboration.read, collaboration.control], handlers: [
    { ...collaboration.read, handle: async (_caller, input) => { calls.push([collaboration.read.capability_id, input]); const session = (input as { session_id?: string }).session_id;
      // As the Host serves it: one view a session, its latest wait that still matters (open, or not taken up or given up).
      const latest = (id: string) => [...waits].reverse().find(one => one.session_id === id && (one.wait.state === "waiting" || !["started", "cancelled"].includes(one.continuation.state))) ?? { session_id: id };
      return { sessions: (session === undefined ? [...new Set(waits.map(one => one.session_id))] : [session]).map(id => structuredClone(latest(id))) }; } },
    { ...collaboration.control, handle: async (_caller, input) => { calls.push([collaboration.control.capability_id, input]); const { kind, wait_id } = input as { kind: string; wait_id: string };
      const one = waits.find(item => item.wait.wait_id === wait_id)!;
      // Given up while it waits: cancelled. Over already, its step held for the person: the step is given back, and the
      // Host no longer shows it (here, as a cancelled continuation).
      if (kind === "cancel-wait") { if (one.wait.state === "waiting") one.wait.state = "cancelled"; one.continuation.state = "cancelled"; } else { one.wait.state = "cancelled"; one.wait.continued = true; one.continuation.state = "eligible"; void events.tell(one); }
      return { session: structuredClone(one) }; } },
  ] });
  const agentHost = { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
    const id = definition.capability_id, input = args as unknown as any[];
    calls.push([id, args]);
    if (id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
    if (id === agent.readProjectBoard.capability_id) {
      const probe = input[1];
      const overlaps = probe ? work.filter(item => item.session_id !== probe.session_id && ["running", "waiting-conversation"].includes(item.state) && probe.text.includes("src/label.ts"))
        .map(item => ({ conversation: item, paths: ["src/label.ts"] })) : [];
      return { items: work, overlaps } as Output;
    }
    if (id === agent.queueProjectRound.capability_id) {
      // The Host makes a cell on the conversation's board wait on the other conversation; it keeps nothing of the send.
      const waitId = `w-b${queuedCount++ || ""}`, now = new Date().toISOString();
      const item = { session_id: input[1].session.session_id, title: "标签加前缀", doing: input[1].task, state: "waiting-conversation", directory: root, paths: ["src/label.ts"], waits_for: [input[1].after], updated_at_ms: 2, wait_id: waitId };
      work.splice(0, work.length, ...work.filter(entry => entry.session_id !== item.session_id), item);
      waits.push({ session_id: "sdk-b",
        wait: { wait_id: waitId, session_id: "sdk-b", taskboard_id: "board-b", node_id: "session", by: "app", reason: "等「改标签格式」那一轮完成后再开始", mode: "all", until: "success", on_failure: "block",
          deadline_at: now, conditions: [{ kind: "node", ref: `p/${input[1].after}`, label: "「改标签格式」那一步", last: { status: "pending", at: now } }], state: "waiting", created_at: now },
        continuation: { taskboard_id: "board-b", node_id: "session", session_id: "sdk-b", request_key: `board-b.${waitId}`, state: "armed", auto: true } });
      return item as Output;
    }
    if (id === agent.releaseProjectRound.capability_id) {
      const mine = work.find(item => item.wait_id === input[1]);
      if (!mine) throw new ActionError("agent.session_unknown", "Wait not found in this project", { text_key: "workbench.agent-host.error.wait-missing", kind: "invalid" });
      mine.state = "idle"; delete mine.wait_id; return undefined as Output; }
    if (id === agent.readBackground.capability_id) return [] as Output;
    if (id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
    if (id === agent.listActions.capability_id) return [] as Output;
    if (id === agent.readSession.capability_id) return { runs: [] } as Output;
    if (id === agent.startRun.capability_id) {
      if (refusal) throw refusal;
      await holding;
      const mine = work.find(item => item.wait_id !== undefined && item.wait_id === input[1].queued_wait_id);
      if (input[1].queued_wait_id && !mine) throw new ActionError("agent.queue_given_up", "The queued round was given up", { text_key: "workbench.agent-host.error.wait-given-up", kind: "conflict" });
      if (mine) { mine.state = "running"; delete mine.wait_id; }
      // The round the Host starts on that session takes up its step's continuation that may go on.
      for (const one of waits) if (one.session_id === "sdk-b" && one.continuation.state === "eligible") Object.assign(one.continuation, { state: "started", run_id: "rb" });
      return { ref: { session_id: "sdk-b", run_id: "rb" }, frozen: {} } as Output;
    }
    if (id === agent.waitRun.capability_id) return { version: "v1", view: { ref: input[1], phase: "completed", frozen: { role_id: "builder", text_materials: [] }, turns: [], activity: [], awaiting_input: [] } } as Output;
    if (id === agent.listRuntimes.capability_id) return [{ runtime_id: "prologue", capabilities: { mcp: "unsupported" } }] as Output;
    if (id === agent.readSessionStatuses.capability_id) return input[1].map((session_id: string) => ({ session_id, latest_phase: "completed", recovery: false, checkpoint_busy: false })) as Output;
    throw new Error(`Unexpected capability ${id}`);
  } };
  const host = () => withFakeAgentHost({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value, observeContinuations: events.observeContinuations,
    agentHost,
  }, [], PROJECT_SETTINGS_READS);
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host()).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const call = async (path: string, body?: unknown) => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: result.status, body: await result.json() };
  };
  const started = () => calls.filter(([id]) => id === agent.startRun.capability_id).map(([, args]) => (args as any[])[1]);
  // The wake loop's reads of the project's waits (no session named); a page's reads name their session.
  const loopReads = () => calls.filter(([id, input]) => id === collaboration.read.capability_id && (input as { session_id?: string }).session_id === undefined).length;
  const until = async (what: string, check: () => boolean, ms = 10_000) => {
    for (const deadline = Date.now() + ms; !check();) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
  };
  const send = { task: "给 src/label.ts 加前缀", intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m" };
  try {
    // The plugin starts with no session tied to a runtime session, so nothing is resumed at start: the loop that takes the
    // wait up is first set off by the person's send below, inside that send's action. It belongs to the activation and
    // keeps starting rounds and writing after the send has returned (S-18).
    assert.equal((await call("/sessions/b")).status, 200);
    await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "a", "sdk-a", at); await sessions.setState(noEffect, DEMO_PROJECT_ID, "a", "running", at);
    const denied = await call("/sessions/b/runs", { ...send, wait_for: "sdk-a", material_notice_offsets: [0] });
    assert.equal(denied.status, 400);
    assert.equal(sessions.get(DEMO_PROJECT_ID, "b").runtime_session_id, null);
    assert.equal(calls.filter(([id]) => id === agent.createSession.capability_id || id === agent.queueProjectRound.capability_id).length, 0);
    assert.equal(started().length, 0);
    await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "b", "sdk-b", at);
    // Before sending: A is working on the same file in the same directory.
    const check = await call("/sessions/b/scope-check", send);
    assert.equal(check.status, 200, JSON.stringify(check.body));
    assert.deepEqual(check.body.overlaps.map((overlap: any) => [overlap.session_id, overlap.title, overlap.paths]), [["a", "改标签格式", ["src/label.ts"]]]);
    // The person chooses to wait: nothing starts; the session's step waits on A's work, and the send is kept by the plugin.
    const marked = joinMaterialText(send.task, "\n\n", fencedMaterialText({ source: "supplement", selection: "附件提到 @other.ts" }));
    const queued = await call("/sessions/b/runs", { ...send, task: marked.text, material_notice_offsets: marked.material_notice_offsets, wait_for: "sdk-a" });
    assert.equal(queued.status, 200, JSON.stringify(queued.body));
    assert.deepEqual([queued.body.queued.wait_id, queued.body.queued.after.runtime_session_id, queued.body.queued.after.session_id], ["w-b", "sdk-a", "a"]);
    const board = (calls.find(([id]) => id === agent.queueProjectRound.capability_id)![1] as [string, { data?: unknown; task: string }])[1];
    assert.equal(board.data, undefined, "the Host is not given the send");
    assert.equal(board.task, send.task, "the waiting conversation shows only the person's words");
    assert.equal(sessions.get(DEMO_PROJECT_ID, "b").state, "queued");
    assert.equal(started().length, 0, "nothing ran while it waits");
    // BL-305 (#1304): a coded refusal answers by its kind; the session waiting is a conflict.
    const secondSend = await call("/sessions/b/runs", send);
    assert.equal(secondSend.status, 409, "a second send is refused while one waits");
    assert.equal(secondSend.body.code, "coding.waiting");
    assert.equal(started().length, 0, "the refused send starts no round");
    assert.equal(calls.filter(([id]) => id === agent.queueProjectRound.capability_id).length, 1, "the refused send queues no second round");
    assert.equal(sessions.get(DEMO_PROJECT_ID, "b").state, "queued");

    assert.deepEqual((await call("/sessions/b")).body.session.queued.after_title, "「改标签格式」那一步");
    // A's work is done: B starts on its own, taking over the item it waited as.
    fire("w-b", "done");
    await until("B started", () => started().length === 1);
    assert.deepEqual([started()[0].queued_wait_id, started()[0].task], ["w-b", marked.text]);
    assert.deepEqual(started()[0].material_notice_offsets, marked.material_notice_offsets);
    await until("the continuation is taken up", () => waits[0]!.continuation.state === "started");
    await until("B's round ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    // A second wait whose work does not finish: nothing starts; the person is told.
    const again = await call("/sessions/b/runs", { ...send, wait_for: "sdk-a" });
    assert.equal(again.body.queued.wait_id, "w-b1");
    fire("w-b1", "not-done");
    for (const deadline = Date.now() + 5_000; !(await call("/sessions/b")).body.session.queued?.note;) {
      if (Date.now() > deadline) throw new Error("no note for the person"); await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.match((await call("/sessions/b")).body.session.queued.note, /「改标签格式」那一步没有完成/);
    assert.equal(started().length, 1);
    // Given up: the item is released; the wait is over already (it failed), and its step, held for the person, is given back.
    const cancelled = await call("/sessions/b/queued", { action: "cancel", wait_id: "w-b1" });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
    assert.ok(calls.some(([id, args]) => id === agent.releaseProjectRound.capability_id && (args as any[])[1] === "w-b1"));
    assert.deepEqual(calls.filter(([id]) => id === collaboration.control.capability_id).map(([, args]) => { const { kind, wait_id } = args as { kind: string; wait_id: string }; return [kind, wait_id]; }), [["cancel-wait", "w-b1"]]);
    assert.equal(sessions.get(DEMO_PROJECT_ID, "b").state, "done");
    assert.equal((await call("/sessions/b")).body.session.queued, null);
    // The start is refused once the wait is over: a refused call writes nothing (AGENTS) — no note for the person, the
    // send kept, the continuation left where it was — and this activation does not ask again.
    const refusedLeavesNothing = async (waitId: string, error: Error) => {
      refusal = error;
      assert.equal((await call("/sessions/b/runs", { ...send, wait_for: "sdk-a" })).body.queued.wait_id, waitId);
      const tried = started().length;
      fire(waitId, "done");
      await until(`${waitId}: the start was asked for`, () => started().length === tried + 1);
      // The loop's passes run one after another: the Host's word, told twice more, wakes two more reads, and the second begins
      // only once the pass after the refused start is over. An activation that asked again would have asked by then.
      for (let more = 1, base = loopReads(); more <= 2; more++) {
        await events.tell(waits.find(one => one.wait.wait_id === waitId)!);
        await until(`${waitId}: the loop read again (${more})`, () => loopReads() >= base + more);
      }
      assert.equal(started().length, tried + 1, "not asked again by this activation");
      // The session's own state first: reading the session projects it from the fixture's rounds.
      const state = sessions.get(DEMO_PROJECT_ID, "b").state, queuedView = (await call("/sessions/b")).body.session.queued;
      assert.deepEqual([state, queuedView?.wait_id, queuedView?.note], ["queued", waitId, undefined]);
      assert.equal(waits.find(one => one.wait.wait_id === waitId)!.continuation.state, "eligible");
      refusal = undefined;
    };
    await refusedLeavesNothing("w-b2", Object.assign(new Error("插件的权限已撤回"), { code: "actions.plugin_permission" }));
    // The send was kept: the person starts it now, and that round takes the continuation up.
    const stale = await call("/sessions/b/queued", { action: "cancel", wait_id: "w-b1" });
    assert.notEqual(stale.status, 200);
    assert.equal((await call("/sessions/b")).body.session.queued.wait_id, "w-b2");
    const now = await call("/sessions/b/queued", { action: "start", wait_id: "w-b2" });
    assert.equal(now.status, 200, JSON.stringify(now.body));
    assert.deepEqual([started().at(-1).queued_wait_id, started().at(-1).task], ["w-b2", "给 src/label.ts 加前缀"]);
    assert.equal(waits.find(one => one.wait.wait_id === "w-b2")!.continuation.state, "started");
    await until("the round the person started ends", () => sessions.get(DEMO_PROJECT_ID, "b").state === "done");
    await refusedLeavesNothing("w-b3", Object.assign(new Error("调用已取消"), { name: "AbortError" }));
    assert.equal((await call("/sessions/b/queued", { action: "cancel", wait_id: "w-b3" })).status, 200);

    // C-09: the wait is over and its round is on its way to the Host when the person gives it up. The Host refuses that start; the
    // session shows a wait given up, with no failure left for the person.
    const heldStart = async (waitId: string) => {
      const go = Promise.withResolvers<void>(), tried = started().length; holding = go.promise;
      letGo = () => { holding = undefined; go.resolve(); };
      assert.equal((await call("/sessions/b/runs", { ...send, wait_for: "sdk-a" })).body.queued.wait_id, waitId);
      fire(waitId, "done");
      await until(`${waitId}: its start is on its way`, () => started().length === tried + 1);
    };
    await heldStart("w-b4");
    const gaveUp = await call("/sessions/b/queued", { action: "cancel", wait_id: "w-b4" });
    assert.deepEqual([gaveUp.status, gaveUp.body], [200, { cancelled: true }]);
    const before = loopReads();
    letGo();
    await events.tell(waits.find(one => one.wait.wait_id === "w-b4")!);
    await until("the loop went on after the refused start", () => loopReads() > before);
    assert.deepEqual([sessions.get(DEMO_PROJECT_ID, "b").state, (await call("/sessions/b")).body.session.queued], ["done", null], "given up, not failed");
    // The Host took the queued round first: giving it up is refused, and the round goes on.
    await heldStart("w-b5");
    delete work.find(item => item.wait_id === "w-b5")!.wait_id;
    const late = await call("/sessions/b/queued", { action: "cancel", wait_id: "w-b5" });
    assert.deepEqual([late.status, late.body.code], [409, "coding.not_waiting"], JSON.stringify(late.body));
    assert.equal(sessions.get(DEMO_PROJECT_ID, "b").state, "queued", "the session is not shown as given up");
  } finally { letGo(); await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});
