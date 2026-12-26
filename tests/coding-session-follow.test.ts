import { fencedMaterialText, joinMaterialText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { requestEnvelope } from "./coding-request-data.js";
import { memoryLearningActions } from "@molis-ai/molis-work-contracts/services/memory";
import { pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import { watchSelfRefresh } from "./fixtures/home-runtime.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores, readPartitionPrivateValues } from "@molis-ai/molis-work-app-local-host";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { AGENT_ROUNDS_ALONE, agentCollaborationActions as collaboration, type AgentCollaborationWait, type AgentContinuationView } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";
import { ensureProjectPlugins } from "../apps/local-host/dist/project-plugins.js";
import { projectPluginPlatform } from "../apps/local-host/dist/project-plugin-state.js";
import { codingSubtaskFollow, SUBTASK_FOLLOWERS } from "@molis-ai/molis-work-plugin-coding";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { continuationEvents } from "./fixtures/continuation-ready.js";

// ARCV-05: a round needing reconciliation publishes one update, stops polling and admits no learning.
for (const mode of ["normal", "reconcile-required", "stop", "cancel-receipt", "revoke-receipt"] as const) test(`Coding background follower ${mode}${mode === "stop" ? " (W5-01-CODING-21: a stopped follower writes no state)" : mode.endsWith("-receipt") ? " (W5-01-CODING-19: a refused caller saves no running state)" : ""}`, { timeout: 30_000 }, async t => {
  const stop = mode === "stop", interruptedReceipt = mode === "cancel-receipt" || mode === "revoke-receipt";
  const controller = new AbortController(); let valid = true;
  const assertCurrent = () => { controller.signal.throwIfAborted(); if (!valid) throw new ActionError("actions.forbidden", "original call revoked", { text_key: "" }); };
  const root = mkdtempSync(join(tmpdir(), "coding-follow-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID);
  // Starting a run now requires an authoritative answer that no other wait is active.
  const stopWaits = pluginActions(store, DEMO_PROJECT_ID).registry.registerProvider({
    provider: { provider_id: "fe35184e-25e4-431f-b521-881725439ead", title: "Collaboration", kind: "system" },
    definitions: [collaboration.read], handlers: [{ ...collaboration.read, handle: () => ({ sessions: [] }) }],
  });
  let learningAdmissions = 0;
  const stopLearning = pluginActions(store, DEMO_PROJECT_ID).registry.registerProvider({ provider: { provider_id: "system.memory", title: "Memory admission fixture", kind: "system" },
    definitions: [memoryLearningActions.enqueue], handlers: [{ ...memoryLearningActions.enqueue, handle: () => { learningAdmissions++; return { outcome: "skipped", task_key: null }; } }] });
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "s", title: "会话", runtime_id: "prologue", at: new Date().toISOString() });
  await sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, "s", "sdk", new Date().toISOString());
  const finalPhase = mode === "reconcile-required" ? "reconcile-required" : "completed";
  const finalSessionState = mode === "reconcile-required" ? "reconcile-required" : "done";
  const phases = ["running", "awaiting-review", finalPhase];
  const seenStates: string[] = [];
  let waits = 0;
  let waitSignal: AbortSignal | undefined, releaseWait: (() => void) | undefined;
  // Coding's own observation job reads every session's standing 5 s after it starts and, as this fake cannot answer that read,
  // records the session as reconcile-required under its own authority (an unreadable ledger). On a slow machine that tick can land
  // inside the refused call or between two of the follower's waits (seen on CI as running → reconcile-required → waiting-approval).
  // In every case the job's status read is held until the case ends, so the states checked are the caller's and the follower's and
  // nothing else; it is answered as before (unanswered) once released.
  const observationHeld = Promise.withResolvers<void>();
  const acceptedTasks: string[] = [];
  const view = (phase: string) => ({ ref: { session_id: "sdk", run_id: "r1" }, phase, ended_at: phase === finalPhase ? new Date().toISOString() : null, frozen: { role_id: "builder", text_materials: [] }, turns: [], activity: [], awaiting_input: [] });
  const agentHost = { async invoke<Input, Output>(definition: { capability_id: string }, args: Input, options?: { signal?: AbortSignal }): Promise<Output> {
    if (definition.capability_id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root, display_name: "work" }] as Output;
    if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
    if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
    if (definition.capability_id === agent.readSession.capability_id) return { runs: [] } as Output;
    if (definition.capability_id === agent.readSessionStatuses.capability_id) {
      await Promise.race([observationHeld.promise, new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(options.signal!.reason), { once: true }))]);
    }
    if (definition.capability_id === agent.readRun.capability_id && interruptedReceipt) return {
      ...view("completed"), turns: [{ kind: "user", text: acceptedTasks[0], turn_id: "r1", at: null }],
      ...(mode === "revoke-receipt" ? { original_input: { written_by: "person", text: "An earlier development task" },
        frozen: { ...view("completed").frozen, continued_from: { session_id: "sdk", run_id: "prior" } } } : {}),
    } as Output;
    if (definition.capability_id === agent.startRun.capability_id) {
      acceptedTasks.push((args as unknown as [string, { task: string }])[1].task);
      if (mode === "cancel-receipt") controller.abort(new ActionError("actions.cancelled", "original call cancelled after Run acceptance", { text_key: "" }));
      return { ref: { session_id: "sdk", run_id: "r1" }, frozen: {} } as Output;
    }
    if (definition.capability_id === agent.readMessages.capability_id) {
      if (mode === "revoke-receipt") valid = false;
      return [] as Output;
    }
    if (definition.capability_id === agent.waitRun.capability_id) {
      const [, run, since] = args as unknown as [unknown, { run_id: string }, string | null];
      assert.equal(run.run_id, "r1");
      assert.equal(since, waits ? `v${waits}` : null, "each wait continues from the version the last one returned");
      waitSignal = options?.signal;
      if (stop) await new Promise<void>(resolve => { releaseWait = resolve; });
      // Each wait answers with the next phase, as the Host does when the run's view changes.
      await new Promise(resolve => setTimeout(resolve, 20));
      // The test looks at the record as itself, not as the Coding call this answer is for (each read is checked against its caller, BL-943).
      seenStates.push(outsidePluginAction(() => sessions.get(DEMO_PROJECT_ID, "s").state));
      const phase = phases[Math.min(waits, phases.length - 1)]!; waits++;
      return { version: `v${waits}`, view: view(phase) } as Output;
    }
    throw new Error(`Unexpected capability ${definition.capability_id}`);
  } };
  const host = () => withFakeAgentHost({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions: pluginActions(store, DEMO_PROJECT_ID), actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value, agentHost,
  });
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host()).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  try {
    // Coding runs in its own library's platform; Git in the project's.
    const plugins = await ensureProjectPlugins(host()), platform = projectPluginPlatform(plugins, "4195638c-0ef3-4d89-9f95-e97baad5e8c8")!, git = projectPluginPlatform(plugins, "920e5488-c8d1-41dc-a336-5bcfd3581a69")!;
    // The platform's first web route announces the project as opened (BL-521), which makes Git read again once; open it
    // before the revisions below are taken, so they measure what the follower does.
    await fetch(`http://127.0.0.1:${address.port}/api/plugins/920e5488-c8d1-41dc-a336-5bcfd3581a69/state`);
    const count = watchSelfRefresh(t, root, DEMO_PROJECT_ID);
    const beforeGit = await count("920e5488-c8d1-41dc-a336-5bcfd3581a69");
    const body = { task: "改一个文件", intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m" };
    if (interruptedReceipt) {
      // User 2026-12-08 A2 ruling (S-52 / C-09): cancelling or revoking the originating call refuses its receipt and stops the kept follower with zero writes.
      const install = platform.supervisor.state("4195638c-0ef3-4d89-9f95-e97baad5e8c8")!.install_id!;
      const before = readPartitionPrivateValues(partitionRoot(root, DEMO_PROJECT_ID), install, root);
      const incoming = joinMaterialText(body.task, "\n\n", fencedMaterialText({ source: "supplement", selection: "Read @other.ts" }));
      const result = await platform.router().dispatch({ method: "POST", pathname: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/s/runs", actor_id: "web-user", body: { ...body, task: incoming.text, material_notice_offsets: incoming.material_notice_offsets },
        execution: { signal: controller.signal, beforeEffect: async () => { assertCurrent(); }, assert_authority_current: assertCurrent } });
      assert.ok(result && result.status >= 400, "the original caller is refused");
      await new Promise(resolve => setTimeout(resolve, 250));
      assert.deepEqual(readPartitionPrivateValues(partitionRoot(root, DEMO_PROJECT_ID), install, root), before, "no caller draft or last-start receipt was saved");
      assert.equal(sessions.get(DEMO_PROJECT_ID, "s").state, "idle", "A2 C-09: cancelled or revoked originating call leaves zero follower state writes");
      await platform.events.drain(); await git.events.drain();
      assert.equal(await count("920e5488-c8d1-41dc-a336-5bcfd3581a69"), beforeGit, "A2 C-09: no Git refresh triggered by aborted follower");
      assert.equal(platform.events.log(DEMO_PROJECT_ID).filter(event => event.event_type_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8.run-updated").length, 0);
      assert.equal(learningAdmissions, 0, "A2 C-09: no learning admission from aborted follower");
      assert.deepEqual(acceptedTasks, [incoming.text]);
      const retry = await platform.router().dispatch({ method: "POST", pathname: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/s/runs",
        actor_id: "web-user", body: { ...body, task: incoming.text, repeat_run_id: "r1" },
        execution: { signal: new AbortController().signal, beforeEffect: async () => {}, assert_authority_current: () => {} } });
      assert.equal(retry?.status, 400);
      assert.equal(acceptedTasks.length, 1, "a retry cannot reinterpret @other.ts from the model transcript as personal input");
      return;
    } else {
      const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/s/runs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      assert.equal(result.status, 200, await result.text());
    }
    if (stop) {
      for (let i=0; i<100 && !releaseWait; i++) await new Promise(resolve=>setTimeout(resolve,10));
      assert.ok(releaseWait);assert.ok(waitSignal);
      const state = sessions.get(DEMO_PROJECT_ID, "s").state, install = platform.supervisor.state("4195638c-0ef3-4d89-9f95-e97baad5e8c8")!.install_id!;
      platform.supervisor.revoke("4195638c-0ef3-4d89-9f95-e97baad5e8c8");await platform.runtime.stop(install);
      assert.equal(waitSignal.aborted, true, "pending wait is cancelled by plugin stop");
      releaseWait();await new Promise(resolve=>setTimeout(resolve,80));
      assert.equal(sessions.get(DEMO_PROJECT_ID, "s").state,state,"late answer cannot write stopped session state");
      assert.equal(platform.events.log(DEMO_PROJECT_ID).filter(event=>event.event_type_id==="4195638c-0ef3-4d89-9f95-e97baad5e8c8.run-updated").length,0);
      assert.equal(await count("920e5488-c8d1-41dc-a336-5bcfd3581a69"),beforeGit);
      return;
    }
    const deadline = Date.now() + 10_000;
    while (sessions.get(DEMO_PROJECT_ID, "s").state !== finalSessionState) {
      if (Date.now() > deadline) throw new Error(`still ${sessions.get(DEMO_PROJECT_ID, "s").state} after ${waits} waits`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.deepEqual(seenStates, [interruptedReceipt ? "idle" : "running", "running", "waiting-approval"], "the session follows the round through review to its final observed state");
    const settled = waits;
    // The session is done before the follower has checked for open waits and requested learning.
    while (mode === "normal" && learningAdmissions === 0) {
      if (Date.now() > deadline) throw new Error("Completed round did not request learning");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    await new Promise(resolve => setTimeout(resolve, 200));
    assert.equal(waits, settled, "a settled round is no longer followed");
    await platform.events.drain(); await git.events.drain();
    assert.notEqual(await count("920e5488-c8d1-41dc-a336-5bcfd3581a69"), beforeGit);
    const events = platform.events.log(DEMO_PROJECT_ID).filter(event => event.event_type_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8.run-updated");
    assert.equal(events.length, 1);
    assert.deepEqual(events[0]!.payload, { workspace_id: "work", session_id: "sdk", run_id: "r1", phase: finalPhase });
    assert.equal(learningAdmissions, interruptedReceipt || mode === "reconcile-required" ? 0 : 1, "MEM-V0-C2 only a receipted, completed round admits learning");
  } finally { observationHeld.resolve(); stopWaits(); stopLearning(); await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); }
});

/**
 * PG-038: a round's follower, and the `continue` job the platform runs to have a session go on, are the activation's jobs, with the
 * installation's own authority. Once the call that asked for a round is refused, or the plugin is turned off, all they may still do is record that accepted Run's own result
 * (specs/archive/repository-anti-corruption §12.10): no new Run, no new session, nothing set off in anyone's name.
 */
type HeldWait = { session_id: string; wait: AgentCollaborationWait; continuation: AgentContinuationView };
async function codingJobs() {
  const root = mkdtempSync(join(tmpdir(), "coding-jobs-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID), now = () => new Date().toISOString();
  await sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "s", title: "会话", runtime_id: "prologue", at: now() });
  // `reads` counts the looks a start takes at the wait it was asked about (`wait_id`); `on.read` answers one in place of the table.
  const calls = { createSession: 0, startRun: 0, reads: 0, tasks: [] as string[] };
  const on: { readMessages?(): void; read?(signal?: AbortSignal): Promise<HeldWait[]> } = {};
  // The first round ends waiting on an answer, as the task graph keeps it; `settle` lets its step go on.
  let held: HeldWait | undefined;
  const settle = () => { held!.wait.state = "satisfied"; held!.wait.conditions[0]!.last = { status: "satisfied", at: now() }; held!.continuation.state = "eligible"; };
  const actions = pluginActions(store, DEMO_PROJECT_ID), events = continuationEvents(store, DEMO_PROJECT_ID);
  actions.registry.registerProvider({ provider: { provider_id: "fe35184e-25e4-431f-b521-881725439ead", title: "fixture", kind: "system" }, definitions: [collaboration.read], handlers: [
    { ...collaboration.read, handle: async (caller, input) => {
      if ((input as { wait_id?: string }).wait_id !== undefined) { calls.reads++; if (on.read) return { sessions: await on.read(caller.signal) }; }
      return { sessions: held ? [structuredClone(held)] : [] };
    } }] });
  // Coding's observation job is a writer of its own (it records a parked session as queued 5 s after it starts). Its status read is held
  // until the case ends, as in the follower cases above, so on a slow machine the states checked are still the caller's and its jobs'.
  const observationHeld = Promise.withResolvers<void>();
  const agentHost = { async invoke<Input, Output>(definition: { capability_id: string }, args: Input, options?: { signal?: AbortSignal }): Promise<Output> {
    const id = definition.capability_id, input = args as unknown[];
    if (id === agent.readSessionStatuses.capability_id) {
      await Promise.race([observationHeld.promise, new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(options.signal!.reason), { once: true }))]);
    }
    if (id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root, display_name: "work" }] as Output;
    if (id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
    if (id === agent.listActions.capability_id) return [] as Output;
    if (id === agent.readSession.capability_id) return { runs: [] } as Output;
    if (id === agent.readRun.capability_id) return { ref: input[1], frozen: { role_id: "builder", directory: { canonical_path: root, realpath_verified: true }, directories: { default: "work", execution: { kind: "folder", workspace_id: "work" } },
      provider_id: "p", model_id: "m", skills: [], mcp_tools: [] } } as Output;
    if (id === agent.readMessages.capability_id) { on.readMessages?.(); return [] as Output; }
    if (id === agent.createSession.capability_id) { calls.createSession++; return { runtime_id: "prologue", session_id: "sdk" } as Output; }
    if (id === agent.startRun.capability_id) {
      calls.startRun++;
      calls.tasks.push((input[1] as { task: string }).task);
      // The Host starts the round under the continuation's key when one may go on: it is taken up, once.
      if (held?.continuation.state === "eligible") held.continuation.state = "started";
      held ??= { session_id: "sdk",
        wait: { wait_id: "w1", session_id: "sdk", run_id: "r1", for_rounds: ["r1"], taskboard_id: "g", node_id: "session", by: "agent", reason: "等答复", mode: "all", until: "success", on_failure: "block",
          deadline_at: now(), conditions: [{ kind: "envelope", ref: "m1", label: "会话「改接口」的答复", last: { status: "pending", at: now() } }], state: "waiting", created_at: now() },
        continuation: { taskboard_id: "g", node_id: "session", session_id: "sdk", request_key: "g.w1", state: "armed", auto: true } };
      return { ref: { session_id: "sdk", run_id: `r${calls.startRun}` }, frozen: {} } as Output;
    }
    if (id === agent.waitRun.capability_id) return { version: "v1", view: { ref: input[1], phase: "completed", frozen: { role_id: "builder", text_materials: [] }, turns: [], activity: [], awaiting_input: [] } } as Output;
    throw new Error(`Unexpected capability ${id}`);
  } };
  const host = () => withFakeAgentHost({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value, agentHost,
  });
  const platform = projectPluginPlatform(await ensureProjectPlugins(host()), "4195638c-0ef3-4d89-9f95-e97baad5e8c8")!, install = platform.supervisor.state("4195638c-0ef3-4d89-9f95-e97baad5e8c8")!.install_id!;
  const send = (execution: { signal: AbortSignal; beforeEffect(): Promise<void>; assert_authority_current(): void }) => platform.router().dispatch({ method: "POST",
    pathname: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/s/runs", actor_id: "web-user", execution,
    body: { task: "改一个文件", intent: "execute", workspace_id: "work", provider_id: "p", model_id: "m" } });
  const accepted = () => ({ signal: new AbortController().signal, beforeEffect: async () => {}, assert_authority_current: () => {} });
  const until = async (what: string, check: () => boolean, ms = 10_000) => {
    for (const deadline = Date.now() + ms; !check();) { if (Date.now() > deadline) throw new Error(`timed out: ${what}`); await new Promise(resolve => setTimeout(resolve, 20)); }
  };
  const close = async () => { observationHeld.resolve(); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); rmSync(root, { recursive: true, force: true }); };
  // Once the step may go on, the platform has Coding start the next round (`continueRound`): the plugin's own answer, or the Home's of it.
  const fire = () => { settle(); return events.tell(held!); }, asHome = (alone = 0) => events.asHome(root, held!, alone);
  /** Holds the start's look at its wait until `release`; `entered` settles with that look's signal. */
  const holdRead = () => {
    const entered = Promise.withResolvers<AbortSignal>(), released = Promise.withResolvers<void>();
    on.read = async signal => { entered.resolve(signal!); await released.promise; return [structuredClone(held!)]; };
    return { entered: entered.promise, release: () => released.resolve() };
  };
  return { root, store, sessions, platform, install, calls, on, settle, fire, asHome, holdRead, held: () => held!, send, accepted, until, close };
}

for (const refused of [false, true]) test(`a caller ${refused ? "refused after its Run was accepted aborts its follower with zero writes and starts nothing in its name (A2 C-09)" : "whose round ends waiting has the platform's job start the next round"} (W5-01-CODING-82)`, { timeout: 30_000 }, async () => {
  const jobs = await codingJobs();
  try {
    let valid = true;
    const assertCurrent = () => { if (!valid) throw new ActionError("actions.forbidden", "original call revoked", { text_key: "" }); };
    // Refused at the receipt, once the Run was accepted (User 2026-12-08 A2 ruling: strict C-09 zero-write).
    if (refused) jobs.on.readMessages = () => { valid = false; };
    const result = await jobs.send(refused ? { signal: new AbortController().signal, beforeEffect: async () => assertCurrent(), assert_authority_current: assertCurrent } : jobs.accepted());
    if (refused) {
      assert.ok(result && result.status >= 400, "the original caller is refused");
      await new Promise(resolve => setTimeout(resolve, 300));
      assert.equal(jobs.sessions.get(DEMO_PROJECT_ID, "s").state, "idle", "A2 C-09: refused call's follower writes no queued state");
      // Its wait may still end: with no record of the refused call's round there is nothing to go on with.
      assert.ok("refused" in await jobs.fire());
      assert.deepEqual(jobs.calls, { createSession: 1, startRun: 1, reads: 1, tasks: ["改一个文件"] }, "no round was started on the refused call's account");
      return;
    }
    assert.equal(result?.status, 200, JSON.stringify(result?.body));
    await jobs.until("the follower records that the round ended waiting", () => jobs.sessions.get(DEMO_PROJECT_ID, "s").state === "queued");
    assert.equal(jobs.calls.reads, 0, "Coding looks at no wait by itself");
    assert.deepEqual(await jobs.fire(), { run: { session_id: "sdk", run_id: "r2" } });
    assert.equal(jobs.calls.startRun, 2);
    assert.equal((requestEnvelope(jobs.calls.tasks[1]!, "wait") as { state?: string }).state, "satisfied");
    const receipt = readPartitionPrivateValues(partitionRoot(jobs.root, DEMO_PROJECT_ID), jobs.install, jobs.root).find(row => row.item_key === "round:sdk:r2");
    const { replay, ...visible } = JSON.parse(receipt!.item_value);
    assert.deepEqual(visible, { request: "改一个文件", origin_task: "改一个文件", resumes: "wait" });
    assert.equal(replay.opening.text, jobs.calls.tasks[1]);
    assert.deepEqual(replay.opening.material_notice_offsets, [0]);
    // The next round is followed too, by a job the `continue` job kept: it runs on after that one ended.
    await jobs.until("the round that went on is followed to its end", () => jobs.sessions.get(DEMO_PROJECT_ID, "s").state === "done");
  } finally { await jobs.close(); }
});

test("a plugin stopped while it starts a session's next round: no Agent call after, nothing thrown to the process (W5-01-CODING-83, BL-411)", { timeout: 30_000 }, async () => {
  const jobs = await codingJobs();
  const stray: unknown[] = [], keep = (error: unknown) => { stray.push(error); };
  process.on("uncaughtException", keep); process.on("unhandledRejection", keep);
  try {
    assert.equal((await jobs.send(jobs.accepted()))?.status, 200);
    const read = jobs.holdRead(), told = jobs.fire().then(answer => ({ answer }), (error: unknown) => ({ error }));
    await read.entered;
    jobs.platform.supervisor.revoke("4195638c-0ef3-4d89-9f95-e97baad5e8c8"); await jobs.platform.runtime.stop(jobs.install);
    assert.ok("error" in await told, "the start ended with the plugin");
    read.release();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual([jobs.calls.reads, jobs.calls.startRun, jobs.calls.createSession], [1, 1, 1], "the late answer started nothing");
    assert.deepEqual(stray, [], "nothing the stopped plugin left behind threw outside a call");
  } finally { process.off("uncaughtException", keep); process.off("unhandledRejection", keep); await jobs.close(); }
});

test("revoked as a continuation is handed over: its job starts no Run, opens no session and keeps no note (W5-01-CODING-84)", { timeout: 30_000 }, async () => {
  const jobs = await codingJobs();
  try {
    assert.equal((await jobs.send(jobs.accepted()))?.status, 200);
    await jobs.until("the round waits", () => jobs.sessions.get(DEMO_PROJECT_ID, "s").state === "queued");
    const before = readPartitionPrivateValues(partitionRoot(jobs.root, DEMO_PROJECT_ID), jobs.install, jobs.root);
    // The installation is withdrawn just as the continuation is handed over. The activation has not stopped yet: only the job's own
    // check before each write stands between the ready continuation and a new round.
    jobs.on.read = async () => { jobs.platform.supervisor.revoke("4195638c-0ef3-4d89-9f95-e97baad5e8c8"); return [structuredClone(jobs.held())]; };
    jobs.settle();
    assert.ok("later" in await jobs.asHome(), "the platform keeps no refusal: the session is asked about again once the plugin runs");
    assert.deepEqual([jobs.calls.reads, jobs.calls.startRun, jobs.calls.createSession], [1, 1, 1], "no new Run and no new session");
    assert.deepEqual(readPartitionPrivateValues(partitionRoot(jobs.root, DEMO_PROJECT_ID), jobs.install, jobs.root), before, "no note was kept for the person, nothing queued was dropped");
    assert.equal(jobs.sessions.get(DEMO_PROJECT_ID, "s").state, "queued");
  } finally { await jobs.close(); }
});

test("a session that went on by itself too often in a row is left to the person without asking its plugin", { timeout: 30_000 }, async () => {
  const jobs = await codingJobs();
  try {
    assert.equal((await jobs.send(jobs.accepted()))?.status, 200);
    await jobs.until("the round waits", () => jobs.sessions.get(DEMO_PROJECT_ID, "s").state === "queued");
    jobs.settle();
    assert.deepEqual(await jobs.asHome(AGENT_ROUNDS_ALONE), { refused: { code: "agent.auto_round_cap" } });
    assert.deepEqual([jobs.calls.reads, jobs.calls.startRun], [0, 1]);
    assert.ok("run" in await jobs.asHome(AGENT_ROUNDS_ALONE - 1));
  } finally { await jobs.close(); }
});

test("P2-04: stopping a project's jobs aborts a session's start under way and waits for it to end before resolving", { timeout: 30_000 }, async () => {
  const jobs = await codingJobs();
  try {
    assert.equal((await jobs.send(jobs.accepted()))?.status, 200);
    await jobs.until("the round waits", () => jobs.sessions.get(DEMO_PROJECT_ID, "s").state === "queued");
    const read = jobs.holdRead(), told = jobs.fire().then(answer => ({ answer }), (error: { code?: unknown }) => ({ error }));
    const signal = await read.entered;
    assert.equal(signal.aborted, false);

    let drained = false;
    const stopping = jobs.platform.stopProjectJobs(DEMO_PROJECT_ID).then(() => { drained = true; });
    const ended = await told;
    assert.equal("error" in ended && ended.error.code, "actions.cancelled", "whoever asked hears at once that the project closed");
    assert.equal(signal.aborted, true, "what the start was waiting for is aborted");
    for (let turn = 0; turn < 6; turn++) await new Promise(resolve => setImmediate(resolve));
    assert.equal(drained, false, "the project's jobs are not over while the start is still unwinding");

    read.release();
    await stopping;
    assert.deepEqual([jobs.calls.reads, jobs.calls.startRun], [1, 1], "no new round starts after the abort");
  } finally { await jobs.close(); }
});

/** The subagent followers over a fake Agent Host: each wait stays open until the test answers it with a version and a phase. */
function subtaskFollowers() {
  const waits: Array<{ child: string; since: unknown; open: boolean; signal?: AbortSignal; answer(version: string, phase: string): void; reject(error: unknown): void }> = [], told: string[] = [];
  let kept: { done: Promise<void>; cancel(): void } | undefined;
  const context = { services: {
    ui: { register() {}, unregister() {}, invalidate: (target?: { subjects?: Array<{ id: string }> }) => { told.push(target!.subjects![0]!.id); } },
    actions: { invoke: (_definition: unknown, args: unknown[], control?: { signal?: AbortSignal }) => new Promise((resolve, reject) => {
      const wait = {
        child: String(args[2]),
        since: args[3],
        open: true,
        signal: control?.signal,
        answer: (version: string, phase: string) => { wait.open = false; resolve({ version, view: { phase } }); },
        reject: (error: unknown) => { wait.open = false; reject(error); },
      };
      waits.push(wait);
    }) },
    background: { keep: (_job: string, work: (control: unknown) => Promise<void>) => {
      const stop = new AbortController();
      kept = { done: work({ job: "follow", signal: stop.signal, beforeEffect: async () => {}, assert_authority_current() {} }), cancel: () => stop.abort() };
      return kept;
    } },
  } };
  const followers = codingSubtaskFollow(context as never);
  const session = { runtime_id: "prologue", session_id: "sdk" }, run = { session_id: "sdk", run_id: "r1" };
  const settle = async () => { for (let turn = 0; turn < 5; turn++) await new Promise(resolve => setImmediate(resolve)); };
  const open = (child?: string) => waits.filter(wait => wait.open && (child === undefined || wait.child === child));
  return {
    follow: (child: string) => followers.follow("s", session, run, child),
    keep: followers.keep,
    cancel: () => kept?.cancel(),
    done: () => kept!.done,
    waits,
    told,
    settle,
    open,
  };
}

test("B113-R5 C-12 parked subagents hold none of the installation's Agent Host waits, and at most a few are followed at once", async () => {
  const f = subtaskFollowers();
  f.keep();
  for (const child of ["c1", "c2", "c3", "c4"]) f.follow(child);
  await f.settle();
  assert.equal(f.open().length, SUBTASK_FOLLOWERS, "the rest wait their turn instead of holding a wait each");
  for (let round = 0; round < 6 && f.open().length; round++) {
    // Every followed child moves on, then parks on a question for the person.
    for (const wait of f.open()) wait.answer(wait.since === null ? "v0" : "v1", wait.since === null ? "running" : "awaiting-input");
    await f.settle();
    assert.ok(f.open().length <= SUBTASK_FOLLOWERS);
  }
  assert.deepEqual(f.open(), [], "parked children hold no wait, so a new round's follower still gets one");
  assert.deepEqual(new Set(f.waits.map(wait => wait.child)), new Set(["c1", "c2", "c3", "c4"]), "each child was followed in its turn");
  assert.equal(f.told.length, 4, "each told its parent session once, when it parked");
});

test("B113-R5 a subagent set going again just as its follower ends is followed anew, not dropped", async () => {
  const f = subtaskFollowers();
  f.keep();
  f.follow("c1");
  await f.settle();
  f.open("c1")[0]!.answer("v0", "running");
  await f.settle();
  // The person retries it while it is still followed; then the follower sees it settle and ends.
  f.follow("c1");
  f.open("c1")[0]!.answer("v1", "completed");
  await f.settle();
  const again = f.open("c1");
  assert.equal(again.length, 1, "the retried child has a follower");
  assert.equal(again[0]!.since, null, "a new one, from the child as it is now");
});

test("P2-04: follow job propagates control.signal and supervise waits for in-flight followOne tasks before resolving", async () => {
  const f = subtaskFollowers();
  f.keep();
  f.follow("c1");
  await f.settle();
  const pending = f.open("c1")[0]!;
  assert.ok(pending.signal, "followOne passes control.signal to waitSubagentConversation");
  assert.equal(pending.signal.aborted, false);

  let finished = false;
  const done = f.done().then(() => { finished = true; });
  f.cancel();
  await f.settle();
  assert.equal(pending.signal.aborted, true, "cancelling the follow job aborts the in-flight wait signal");
  assert.equal(finished, false, "supervise does not resolve while followOne is still in flight");

  pending.answer("v1", "completed");
  await done;
  assert.equal(finished, true, "supervise resolves once all in-flight followOne promises settle");
  assert.deepEqual(f.told, [], "aborted followOne emits no late session invalidation");
});
