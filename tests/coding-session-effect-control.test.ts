import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { DEMO_PROJECT_ID } from "@molis-ai/molis-work-app-local-host/testing";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionClient, PluginDatabase, PluginHostServices, PluginPrivateStorage, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { CODING_DATABASE, CodingSessionStore, createCodingPlugin, type CodingBeforeEffect } from "@molis-ai/molis-work-plugin-coding";
import { codingSdkRuntime } from "./fixtures/coding-sdk-runtime.js";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { codingFixtureRoutes } from "./fixtures/coding-surface.js";
import { memoryPluginDatabase } from "./fixtures/plugin-database.js";

/**
 * The session tables are Coding's own library in each partition (`databases.partition`), and Coding reaches them only through the
 * platform's `services.database` (specs/coding-plugin §4 G; V-14, PG-091). Every write there waits for the original call's
 * `beforeEffect()` and the platform asks again inside the transaction, so a call cancelled or revoked before the commit writes
 * nothing. These cases prove it at the store, at the routes and with the real Host service.
 */

const P = DEMO_PROJECT_ID, AT = "2026-10-21T00:00:00Z";
/** The refusal a revoked call gets from its own `beforeEffect()`. */
const revoked: CodingBeforeEffect = async () => { throw new ActionError("actions.forbidden", "the original call was revoked", { text_key: "" }); };
const planned = (title = "计划", session_id = "s1") => ({ content: { title, steps: [{ id: "step-1", title: "读", acceptance: "读完" }], given: { step: 1, ask: 0 } }, source: { session_id, run_id: "r1", task: "任务" } });

/** Everything Coding keeps about the sessions the cases below name, read back through the store's own reads. */
function snapshot(sessions: CodingSessionStore, ids: readonly string[]): string {
  const rows = ids.map((id): unknown => { try { return [sessions.get(P, id), sessions.plan(P, id), sessions.stepsOf(id), sessions.backgroundOf(id)]; } catch { return [id, "absent"]; } });
  return JSON.stringify([rows, sessions.list(P).map(row => row.session_id)]);
}

test("W5-01-CODING-15 every write of the session store waits for the call and writes nothing when the call is refused, over the Host's real service", async () => {
  const directory = await mkdtemp(join(tmpdir(), "coding-session-effect-")), sessions = codingSessions(directory, P);
  try {
    for (const id of ["s1", "s2"]) await sessions.create(noEffect, { project_id: P, session_id: id, title: "", untitled: true, runtime_id: "prologue", at: "2026-10-20T00:00:00Z" });
    const first = (await sessions.writePlan(noEffect, P, "s1", () => planned()))!;
    const writes: ReadonlyArray<readonly [string, (beforeEffect: CodingBeforeEffect) => Promise<unknown>]> = [
      ["create", be => sessions.create(be, { project_id: P, session_id: "s3", title: "第三条", runtime_id: "prologue", at: AT })],
      ["setState", be => sessions.setState(be, P, "s1", "waiting-approval", AT)],
      ["setObservedState", be => sessions.setObservedState(be, P, "s1", "done")],
      ["roundStarted", be => sessions.roundStarted(be, P, "s1", AT, "按首句命名")],
      ["rename", be => sessions.rename(be, P, "s1", "改名", AT)],
      ["archive", be => sessions.archive(be, P, "s2", AT)],
      ["setGoal", be => sessions.setGoal(be, P, "s1", "g1", AT)],
      ["setRuntimeSession", be => sessions.setRuntimeSession(be, P, "s1", "sdk-1", AT)],
      ["setSteps", be => sessions.setSteps(be, "s1", { mine: 1, subtasks: 0, unowned: 0 })],
      ["setBackground", be => sessions.setBackground(be, "s1", [{ task_id: "t1", summary: "跑着", started_at_ms: 1 }])],
      ["fixPlan", be => sessions.fixPlan(be, P, "s1", { ...first, confirmed: { version_uuid: "6f2c06fd-20f3-570f-b93d-d5c1e00fbc42" } })],
      ["writePlan", be => sessions.writePlan(be, P, "s1", () => planned("改过的计划"))],
    ];
    for (const [name, write] of writes) {
      const before = snapshot(sessions, ["s1", "s2", "s3"]);
      await assert.rejects(write(revoked), { code: "actions.forbidden" }, `${name} runs although its call was refused`);
      assert.equal(snapshot(sessions, ["s1", "s2", "s3"]), before, `${name} wrote although its call was refused`);
      // The same write with a current call does land: the refusal above was the only reason nothing was written.
      await write(noEffect);
      assert.notEqual(snapshot(sessions, ["s1", "s2", "s3"]), before, `${name} wrote nothing even for a current call`);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a session just made is taken back whole, and stays once anything was written, chosen or renamed in it", async () => {
  const h = routesOver({ agent: directory() });
  try {
    const make = async () => (await h.call("coding.create-session", { method: "POST", params: {}, body: {}, execution: callControl().execution })).body as { session: { session_id: string; updated_at: string } };
    const discard = ({ session }: Awaited<ReturnType<typeof make>>) => h.call("coding.discard-session", { method: "POST", params: { sessionId: session.session_id }, body: { updated_at: session.updated_at }, execution: callControl().execution });
    const unused = await make();
    assert.deepEqual((await discard(unused)).body, { discarded: true });
    assert.throws(() => h.sessions.get("board", unused.session.session_id), { code: "coding.session_unknown" });
    for (const body of [{ draft: "先看登录" }, { title: "改过的名字" }, { materials: [] }]) {
      const used = await make(), { session_id } = used.session;
      const kept = await h.call("coding.update-session", { method: "PATCH", params: { sessionId: session_id }, body, execution: callControl().execution });
      assert.equal(kept.status, 200, JSON.stringify(kept.body));
      assert.equal(((await discard(used)).body as { code?: string }).code, "coding.session_begun", Object.keys(body)[0]);
      assert.equal(h.sessions.get("board", session_id).session_id, session_id);
    }
  } finally { h.database.close(); }
});

test("W5-01-CODING-16 a write that touches several rows is one transaction, and a refused or failed one leaves none of it", async () => {
  const database = memoryPluginDatabase(CODING_DATABASE.schema, [P]), sessions = new CodingSessionStore(database);
  try {
    await sessions.create(noEffect, { project_id: P, session_id: "s1", title: "", untitled: true, runtime_id: "prologue", at: "2026-10-20T00:00:00Z" });
    const created = database.committed();
    // The round's name and its running state are one write: the directory never shows the new name beside the old state.
    await sessions.roundStarted(noEffect, P, "s1", AT, "按首句命名");
    assert.equal(database.committed(), created + 1, "a round's name and state were two transactions");
    assert.deepEqual([sessions.get(P, "s1").title, sessions.get(P, "s1").state], ["按首句命名", "running"]);
    await sessions.writePlan(noEffect, P, "s1", () => planned());
    assert.equal(database.committed(), created + 2, "a plan and its session check were two transactions");
    // Refused before the body: nothing ran, nothing changed.
    const refused = database.committed();
    await assert.rejects(sessions.roundStarted(revoked, P, "s1", "2026-10-22T00:00:00Z", "不该出现"), { code: "actions.forbidden" });
    assert.equal(database.committed(), refused, "the body ran for a refused call");
    // Failed inside the body: rolled back, the earlier plan is untouched.
    await assert.rejects(sessions.fixPlan(noEffect, P, "s1", { ...planned("另一页面的修改"), revision: 9, confirmed: { version_uuid: "6f2c06fd-20f3-570f-b93d-d5c1e00fbc42" } }), {
      code: "coding.plan_conflict", kind: "conflict", text_key: "coding.server.plan-changed-view",
    });
    assert.equal(sessions.plan(P, "s1")?.content.title, "计划");
    assert.deepEqual([sessions.get(P, "s1").title, sessions.get(P, "s1").updated_at], ["按首句命名", AT]);
  } finally { database.close(); }
});

test("W5-01-CODING-17 Coding builds its store from the service the platform lends, and does not start without it", async t => {
  const definition = createCodingPlugin();
  // A Host that lends no library: the plugin says so in words and does not start.
  const without = startContext({});
  await assert.rejects(definition.start(without), /Coding requires a database to store sessions/);
  // With the real service (the Host lends Coding no port of its own since C2): it starts, and the session a route
  // makes is in Coding's own library in the partition, which a second client of the same file reads back.
  const fixture = await codingSdkRuntime(t);
  const created = await fixture.call("/sessions", { title: "走平台的项目库" });
  assert.ok(created, "the route answered");
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const id = (created.body as { session: { session_id: string } }).session.session_id;
  assert.equal(fixture.sessions.get(P, id).title, "走平台的项目库");
  assert.deepEqual(fixture.sessions.list(P).map(row => row.session_id), [id]);
});

/** What a Host hands `start`, with only the services a case names (the platform's `ui` is always there). */
function startContext(services: Partial<PluginHostServices>): PluginStartContext {
  return { install_id: "coding-test", installation_generation: "1", plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", provider_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", deployment: "local", grants: [], project_id: "board",
    requireGrant() {}, services: { ui: { register() {}, unregister() {}, invalidate() {} }, ...services } };
}
const privateStorage = (): PluginPrivateStorage => {
  const rows = new Map<string, string>();
  return { get: key => rows.get(key) ?? null, set: (key, value) => { rows.set(key, value); }, delete: key => rows.delete(key) };
};

/** A Coding route over a fresh in-memory library whose every write first runs `onWrite`: the moment between a handler having prepared a write and its commit. */
function routesOver(services: { agent?: Pick<PluginActionClient, "invoke"> }) {
  installHostUiText();
  const database = memoryPluginDatabase(CODING_DATABASE.schema, ["board"]);
  const hooks = { onWrite: () => {} };
  const watched: PluginDatabase = { ...database, transaction: (write, options) => { hooks.onWrite(); return database.transaction(write, options); } };
  const sessions = new CodingSessionStore(watched);
  // The fixture redeems Coding's own actions; the Agent Host's (R8) answer from `agent`, and one the test does not give answers nothing.
  const agentHost = services.agent ?? { invoke: async (definition: { capability_id: string }) => { throw new Error(`unexpected action ${definition.capability_id}`); } };
  const host = { availability: () => ({ available: true }), invoke: async (definition: { capability_id: string }, input: never) => {
    // The project's Runtime pick (BL-372): nothing picked, so the Home default stands.
    if (definition.capability_id === projectSettingsCapabilities.runtime.capability_id) return null as never;
    return agentHost.invoke(definition as never, input);
  } };
  const context = startContext({ storage: privateStorage(), actions: host as never });
  const routes = codingFixtureRoutes(context, sessions);
  return { database, sessions, hooks, call: (id: string, request: Partial<PluginRouteRequest>) => routes.find(route => route.route_id === id)!.handle({ query: {}, ...request } as PluginRouteRequest) };
}

/** The original call's control as a Host hands it to a route: a signal and an authority check that can fail at any moment. */
function callControl() {
  const controller = new AbortController();
  let valid = true;
  const current = () => { controller.signal.throwIfAborted(); if (!valid) throw new ActionError("actions.forbidden", "original invocation revoked", { text_key: "" }); };
  return { execution: { signal: controller.signal, beforeEffect: async () => { current(); }, assert_authority_current: current },
    stop: (how: "cancel" | "revoke") => { if (how === "cancel") controller.abort(); else valid = false; } };
}

const runtimes = () => [{ runtime_id: "prologue", display_name: "prologue", capabilities: {} }];
/** Capabilities that answer only the runtime directory, the one read the routes below make before they write. */
/** The runtime directory as Coding reads it, an Agent Host action (R8 batch 4); any other action is a test error. */
const directory = (): Pick<PluginActionClient, "invoke"> => ({
  async invoke<_Input, Output>(definition: { capability_id: string }): Promise<Output> {
    if (definition.capability_id !== agent.listRuntimes.capability_id) throw new Error(`unexpected action ${definition.capability_id}`);
    return runtimes() as Output;
  },
});

for (const stop of ["cancel", "revoke"] as const) {
  test(`W5-01-CODING-18 a session made, renamed or archived by a call that is ${stop === "cancel" ? "cancelled" : "revoked"} before the commit is not written`, async () => {
    const control = callControl();
    const h = routesOver({ agent: directory() });
    try {
      // The call stops after the handler has prepared its write and before the write commits.
      h.hooks.onWrite = () => control.stop(stop);
      const refused = await h.call("coding.create-session", { method: "POST", params: {}, body: { title: "不该留下" }, execution: control.execution });
      assert.ok(refused.status >= 400, JSON.stringify(refused.body));
      assert.equal(h.database.raw.prepare("SELECT count(*) AS n FROM coding_sessions").get()!.n, 0, "a refused call left a session");
      // A call that stays current does write: the refusal above came from the stop.
      h.hooks.onWrite = () => {};
      const made = await h.call("coding.create-session", { method: "POST", params: {}, body: { title: "留下来" }, execution: callControl().execution });
      assert.equal(made.status, 200, JSON.stringify(made.body));
      const id = (made.body as { session: { session_id: string } }).session.session_id;
      for (const body of [{ title: "改过的名字" }, { archive: true }]) {
        const again = callControl();
        h.hooks.onWrite = () => again.stop(stop);
        const refusedUpdate = await h.call("coding.update-session", { method: "PATCH", params: { sessionId: id }, body, execution: again.execution });
        assert.ok(refusedUpdate.status >= 400, JSON.stringify(refusedUpdate.body));
        assert.deepEqual([h.sessions.get("board", id).title, h.sessions.get("board", id).archived], ["留下来", false], `${Object.keys(body)[0]} landed after the call stopped`);
      }
    } finally { h.database.close(); }
  });

  test(`W5-01-CODING-18 a plan changed by a call that is ${stop === "cancel" ? "cancelled" : "revoked"} before the commit is not written`, async () => {
    const control = callControl();
    // The planning round's own record is what lets its plan be changed here.
    const ref = { session_id: "sdk", run_id: "r1" }, round = { ref, phase: "completed", frozen: { role_id: "planner", text_materials: [], directory: { canonical_path: "/work", realpath_verified: true }, directories: { default: "work", execution: { kind: "folder", workspace_id: "work" } } } };
    const agentHost = { async invoke<Output>(definition: { capability_id: string }): Promise<Output> {
      if (definition.capability_id === agent.readSession.capability_id) return { runs: [ref] } as Output;
      if (definition.capability_id === agent.readRun.capability_id) return structuredClone(round) as Output;
      return [] as Output;
    } } as Pick<PluginActionClient, "invoke">;
    const h = routesOver({ agent: agentHost });
    try {
      await h.sessions.create(noEffect, { project_id: "board", session_id: "app", title: "计划", runtime_id: "prologue", at: AT });
      await h.sessions.setRuntimeSession(noEffect, "board", "app", "sdk", AT);
      await h.sessions.writePlan(noEffect, "board", "app", () => planned("计划", "app"));
      const before = JSON.stringify(h.sessions.plan("board", "app"));
      h.hooks.onWrite = () => control.stop(stop);
      const body = { run_id: "r1", change: { kind: "title", step: "step-1", text: "改" } };
      const refused = await h.call("coding.change-plan", { method: "POST", params: { sessionId: "app" }, body, execution: control.execution });
      assert.ok(refused.status >= 400, JSON.stringify(refused.body));
      assert.equal(JSON.stringify(h.sessions.plan("board", "app")), before, "a refused call changed the plan");
      h.hooks.onWrite = () => {};
      const saved = await h.call("coding.change-plan", { method: "POST", params: { sessionId: "app" }, body, execution: callControl().execution });
      assert.equal(saved.status, 200, JSON.stringify(saved.body));
      assert.equal(h.sessions.plan("board", "app")?.revision, 2);
    } finally { h.database.close(); }
  });

  test(`W5-01-CODING-19 SYS-15 a session read only projects an unreadable runtime's state, including when ${stop === "cancel" ? "cancelled" : "revoked"}`, async () => {
    const control = callControl();
    // Queries project recovery for the page without committing it. Stop the call while it reads the Runtime;
    // neither that read nor a subsequent current read may write a session or enter a transaction.
    let reading = () => control.stop(stop);
    const unreadable = { async invoke<Output>(definition: { capability_id: string }): Promise<Output> {
      if (definition.capability_id === agent.readSession.capability_id) { reading(); throw new Error("SESSION_HISTORY_UNAVAILABLE"); }
      return [] as Output;
    } } as Pick<PluginActionClient, "invoke">;
    const h = routesOver({ agent: unreadable });
    try {
      await h.sessions.create(noEffect, { project_id: "board", session_id: "app", title: "中断", runtime_id: "prologue", at: AT });
      await h.sessions.setRuntimeSession(noEffect, "board", "app", "sdk", AT);
      const committed = h.database.committed();
      let writes = 0; h.hooks.onWrite = () => { writes++; };
      await h.call("coding.read-session", { method: "GET", params: { sessionId: "app" }, execution: control.execution });
      assert.deepEqual([writes, h.database.committed(), h.sessions.get("board", "app").state, h.sessions.get("board", "app").updated_at], [0, committed, "idle", AT], "a stopped query wrote its projection");
      reading = () => {};
      const read = await h.call("coding.read-session", { method: "GET", params: { sessionId: "app" }, execution: callControl().execution });
      assert.equal(read.status, 200, JSON.stringify(read.body));
      assert.equal((read.body as { session: { state: string } }).session.state, "reconcile-required");
      assert.deepEqual([writes, h.database.committed(), h.sessions.get("board", "app").state, h.sessions.get("board", "app").updated_at], [0, committed, "idle", AT], "a current query also remains read only");
    } finally { h.database.close(); }
  });
}


/**
 * Message and background actions reach only letters and commands between the calling plugin's own sessions (R8 rules 3, 4, since
 * #2345): the runtime here holds letter `m1` and command `t1` between Coding's sessions `sdk-a` and `sdk-b`, and `sdk-other` belongs
 * to another plugin.
 */
function codingOwnsSessions(fixture: Awaited<ReturnType<typeof codingSdkRuntime>>) {
  const install_id = fixture.platform.supervisor.state("4195638c-0ef3-4d89-9f95-e97baad5e8c8")?.install_id;
  assert.ok(install_id);
  const owner = { project_id: P, plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id, actor_id: "web-user" };
  fixture.adapter.sessionLifecycle!.readOwner = async ref => ref.session_id === "sdk-other" ? { ...owner, plugin_id: "0274a02e-b2b8-4eaa-9fc4-b04dc5c037fb" } : owner;
  type Letter = Awaited<ReturnType<NonNullable<typeof fixture.adapter.messages>["read"]>>[number];
  type Task = Awaited<ReturnType<NonNullable<typeof fixture.adapter.background>["read"]>>[number];
  fixture.adapter.messages!.read = async () => [{ message_id: "m1", from_session: "sdk-a", to_session: "sdk-b" } as Letter, { message_id: "m-other", from_session: "sdk-a", to_session: "sdk-other" } as Letter];
  fixture.adapter.background!.read = async () => [{ task_id: "t1", session_id: "sdk-a" } as Task, { task_id: "t-other", session_id: "sdk-other" } as Task];
}

test("RAC-189 Coding message cancel and background stop keep the request fence through real Host actions", async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("app");
  codingOwnsSessions(fixture);
  const seen: string[] = [];
  fixture.adapter.messages!.cancel = async () => { seen.push("cancel"); };
  fixture.adapter.background!.stop = async () => { seen.push("stop"); return true; };
  const dispatch = (path: string, beforeEffect: () => Promise<void>, signal?: AbortSignal) => fixture.platform.router().dispatch({
    method: "POST", pathname: `/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app/${path}`, actor_id: "web-user", body: {},
    execution: { beforeEffect, assert_authority_current: () => {}, ...(signal ? { signal } : {}) },
  });
  for (const [path, method] of [["messages/m1/cancel", "cancel"], ["background/t1/stop", "stop"]]) {
    seen.length = 0;
    let checks = 0;
    const refused = await dispatch(path!, async () => { if (++checks > 1) throw new ActionError("actions.forbidden", "request withdrawn after entry", { text_key: "" }); });
    assert.equal(refused?.status, 403, JSON.stringify(refused));
    assert.equal((refused?.body as { code?: string }).code, "actions.forbidden");
    assert.ok(checks > 1, "the request was checked again after entering the route");
    assert.deepEqual(seen, [], "the Runtime must not see a cancelled write");
    const accepted = await dispatch(path!, async () => {});
    assert.equal(accepted?.status, 200, JSON.stringify(accepted));
    assert.deepEqual(seen, [method], "the real Host handler reaches the Runtime for a current request");
    seen.length = 0;
    const aborted = new AbortController(); checks = 0;
    const cancelled = await dispatch(path!, async () => { if (++checks > 1) aborted.abort(new ActionError("actions.forbidden", "request aborted", { text_key: "" })); }, aborted.signal);
    assert.equal(cancelled?.status, 403, JSON.stringify(cancelled));
    assert.equal((cancelled?.body as { code?: string }).code, "actions.forbidden");
    assert.deepEqual(seen, [], "request cancellation still reaches the action's effect boundary");
  }
  for (const path of ["messages/m-other/cancel", "background/t-other/stop"]) {
    const foreign = await dispatch(path, async () => {});
    assert.equal((foreign?.body as { code?: string }).code, "agent.session_unknown", JSON.stringify(foreign));
    assert.deepEqual(seen, [], "a letter or command touching another plugin's session never reaches the Runtime");
  }
});

test("RAC-189 Coding message reads also carry their request control into the actual Host action", async t => {
  const fixture = await codingSdkRuntime(t); await fixture.create("app");
  await fixture.sessions.setRuntimeSession(noEffect, P, "app", "sdk-app", new Date().toISOString());
  codingOwnsSessions(fixture);
  const seen: string[] = [];
  fixture.adapter.messages!.read = async () => { seen.push("read"); return []; };
  const response = await fixture.platform.router().dispatch({ method: "GET", pathname: "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/sessions/app/messages", actor_id: "web-user",
    execution: { beforeEffect: revoked, assert_authority_current: () => {} } });
  assert.equal(response?.status, 403, JSON.stringify(response));
  assert.equal((response?.body as { code?: string }).code, "actions.forbidden");
  assert.deepEqual(seen, []);
  assert.equal((await fixture.call("/sessions/app/messages"))?.status, 200);
  assert.deepEqual(seen, ["read"]);
});

test("Coding archive through the person's entry refuses a repeat; only a change left half done is let through to finish", async () => {
  // The execution session's archive state, as the Agent Host keeps it; archiving it again is harmless there, so Coding must refuse the repeat itself.
  let executionArchived = false;
  const lifecycleCalls: string[] = [];
  // Whether the business record still said archived when the execution session was restored.
  const businessAtRestore: boolean[] = [];
  const { endSessionWork, archiveSession, unarchiveSession } = agent;
  const originalSession = { runtime_id: "prologue", session_id: "sdk-bound" };
  const runtimes = directory();
  const h = routesOver({ agent: { async invoke<Input, Output>(definition: { capability_id: string }, input: Input): Promise<Output> {
    const [session] = input as unknown[];
    if (definition.capability_id === agent.readSession.capability_id) return { session, latest_run: null, checkpoint_busy: false, recovery: null } as Output;
    if (definition.capability_id === agent.readSessionLifecycle.capability_id) return { session, state: executionArchived ? "archived" : "active" } as Output;
    if (definition.capability_id === endSessionWork.capability_id) {
      assert.deepEqual(session, originalSession);
      lifecycleCalls.push(definition.capability_id);
      return undefined as Output;
    }
    if (definition.capability_id === archiveSession.capability_id || definition.capability_id === unarchiveSession.capability_id) {
      lifecycleCalls.push(definition.capability_id);
      if (definition.capability_id === unarchiveSession.capability_id) businessAtRestore.push(h.sessions.get("board", "bound").archived);
      executionArchived = definition.capability_id === archiveSession.capability_id;
      return { session, state: executionArchived ? "archived" : "active" } as Output;
    }
    return runtimes.invoke(definition as never, input as never);
  } } });
  const update = (sessionId: string, archive: boolean) => h.call("coding.update-session", { method: "PATCH", params: { sessionId }, body: { archive }, execution: callControl().execution });
  const refusedWith = (response: Awaited<ReturnType<typeof update>>, textKey: string) => {
    assert.ok(response.status >= 400, JSON.stringify(response.body));
    assert.equal((response.body as { code?: string }).code, "coding.session_unknown", JSON.stringify(response.body));
    assert.equal((response.body as { text_key?: string }).text_key, textKey);
  };
  try {
    // A session with no execution session: archive once, then the same request again is refused, not a silent success.
    await h.sessions.create(noEffect, { project_id: "board", session_id: "plain", title: "没有执行会话", runtime_id: "prologue", at: AT });
    { const first = await update("plain", true); assert.equal(first.status, 200, JSON.stringify(first.body)); }
    refusedWith(await update("plain", true), "coding.error.already-archived");
    assert.equal((await update("plain", false)).status, 200);
    refusedWith(await update("plain", false), "coding.error.not-archived");

    // A change left half done: the execution session is archived, the business record is not. The same request finishes it.
    await h.sessions.create(noEffect, { project_id: "board", session_id: "bound", title: "有执行会话", runtime_id: "prologue", at: AT });
    await h.sessions.setRuntimeSession(noEffect, "board", "bound", originalSession.session_id, AT);
    executionArchived = true;
    assert.equal((await update("bound", true)).status, 200);
    assert.equal(h.sessions.get("board", "bound").archived, true);
    // Both halves are there now: a repeat is refused and changes nothing.
    refusedWith(await update("bound", true), "coding.error.already-archived");
    assert.deepEqual([h.sessions.get("board", "bound").archived, executionArchived], [true, true]);
    assert.deepEqual(lifecycleCalls, [endSessionWork.capability_id], "a retry finishes work authorization without archiving the runtime again");

    assert.equal((await update("bound", false)).status, 200);
    // Search and Knowledge list a session again from its business record: by then its execution session reads as restored.
    assert.deepEqual(businessAtRestore, [true], "the execution session is restored before the business record lists the session again");
    assert.equal((await update("bound", true)).status, 200);
    assert.deepEqual(lifecycleCalls, [endSessionWork.capability_id, unarchiveSession.capability_id, endSessionWork.capability_id, archiveSession.capability_id]);
    assert.deepEqual([h.sessions.get("board", "bound").archived, executionArchived], [true, true]);
  } finally { h.database.close(); }
});

test("Coding lifecycle allows passive terminal state catch-up during archive/restore while still rejecting real concurrent mutations", async () => {
  let executionArchived = false;
  let onLifecycleRead: (() => Promise<void>) | undefined;
  let onArchiveSession: (() => Promise<void>) | undefined;
  let onUnarchiveSession: (() => Promise<void>) | undefined;
  const { endSessionWork, archiveSession, unarchiveSession } = agent;
  const runtimes = directory();
  let archiveCalls = 0;
  const h = routesOver({ agent: { async invoke<Input, Output>(definition: { capability_id: string }, input: Input): Promise<Output> {
    const [session] = input as unknown[];
    if (definition.capability_id === agent.readSession.capability_id) {
      return { session, latest_run: { phase: "completed" }, checkpoint_busy: false, recovery: null } as Output;
    }
    if (definition.capability_id === agent.readSessionLifecycle.capability_id) {
      await onLifecycleRead?.();
      return { session, state: executionArchived ? "archived" : "active" } as Output;
    }
    if (definition.capability_id === endSessionWork.capability_id) return undefined as Output;
    if (definition.capability_id === archiveSession.capability_id) {
      archiveCalls++;
      await onArchiveSession?.();
      executionArchived = true;
      return { session, state: "archived" } as Output;
    }
    if (definition.capability_id === unarchiveSession.capability_id) {
      await onUnarchiveSession?.();
      executionArchived = false;
      return { session, state: "active" } as Output;
    }
    return runtimes.invoke(definition as never, input as never);
  } } });
  const update = (sessionId: string, archive: boolean) => h.call("coding.update-session", { method: "PATCH", params: { sessionId }, body: { archive }, execution: callControl().execution });
  const seedRunning = async (id: string, sdkId: string) => {
    await h.sessions.create(noEffect, { project_id: "board", session_id: id, title: "进行中", runtime_id: "prologue", at: AT });
    await h.sessions.setRuntimeSession(noEffect, "board", id, sdkId, AT);
    await h.sessions.roundStarted(noEffect, "board", id, AT, null);
  };
  try {
    // 1. Passive `follow` / 5s `observe` settling `running -> done` during readSessionLifecycle (preserving `updated_at`) does not conflict.
    await seedRunning("passive-read", "sdk-passive-read");
    executionArchived = false;
    onLifecycleRead = async () => { await h.sessions.setObservedState(noEffect, "board", "passive-read", "done"); };
    const archived1 = await update("passive-read", true);
    assert.equal(archived1.status, 200, JSON.stringify(archived1.body));
    assert.deepEqual([h.sessions.get("board", "passive-read").archived, h.sessions.get("board", "passive-read").state, executionArchived], [true, "done", true]);
    onLifecycleRead = undefined;

    // 2. Passive `observe` settling `running -> done` during `archiveSession` and `follow` settling during `unarchiveSession` do not clobber `updated_at` or conflict.
    await seedRunning("passive-write", "sdk-passive-write");
    executionArchived = false;
    onArchiveSession = async () => { await h.sessions.setState(noEffect, "board", "passive-write", "done", AT); };
    const archived2 = await update("passive-write", true);
    assert.equal(archived2.status, 200, JSON.stringify(archived2.body));
    const archivedAt = h.sessions.get("board", "passive-write").updated_at;
    assert.ok(Date.parse(archivedAt) > Date.parse(AT), "archive advances updated_at monotonically");
    onArchiveSession = undefined;
    // Simulate a late passive settlement after archive -> restore: `setObservedState` preserves `updated_at` and restore succeeds.
    await h.sessions.setState(noEffect, "board", "passive-write", "running", archivedAt);
    onUnarchiveSession = async () => { await h.sessions.setObservedState(noEffect, "board", "passive-write", "done"); };
    const restored2 = await update("passive-write", false);
    assert.equal(restored2.status, 200, JSON.stringify(restored2.body));
    assert.deepEqual([h.sessions.get("board", "passive-write").archived, h.sessions.get("board", "passive-write").state, executionArchived], [false, "done", false]);
    assert.ok(Date.parse(h.sessions.get("board", "passive-write").updated_at) > Date.parse(archivedAt), "restore keeps its monotonic updated_at across passive settlement");
    onUnarchiveSession = undefined;

    // 3. Real concurrent mutations during lifecycle MUST still fail with `coding.lifecycle_conflict` and never archive the runtime.
    const conflicts: Array<readonly [string, (id: string) => Promise<void>]> = [
      ["rename", id => h.sessions.rename(noEffect, "board", id, "已改名", "2026-10-21T00:00:00.001Z").then(() => undefined)],
      ["new-round", id => h.sessions.roundStarted(noEffect, "board", id, "2026-10-21T00:00:00.001Z", null).then(() => undefined)],
      ["reconcile-required", id => h.sessions.setState(noEffect, "board", id, "reconcile-required", AT).then(() => undefined)],
      ["queued", id => h.sessions.setState(noEffect, "board", id, "queued", AT).then(() => undefined)],
      ["aba-archive-restore", async id => {
        await h.sessions.archive(noEffect, "board", id, "2026-10-21T00:00:00.001Z", undefined, true);
        await h.sessions.archive(noEffect, "board", id, "2026-10-21T00:00:00.002Z", undefined, false);
      }],
    ];
    for (const [kind, mutate] of conflicts) {
      const id = `conflict-${kind}`;
      await seedRunning(id, `sdk-${id}`);
      executionArchived = false;
      const beforeCalls = archiveCalls;
      onLifecycleRead = () => mutate(id);
      const res = await update(id, true);
      onLifecycleRead = undefined;
      assert.equal(res.status, 409, `${kind}: ${JSON.stringify(res.body)}`);
      assert.equal((res.body as { code?: string }).code, "coding.lifecycle_conflict", `${kind}: ${JSON.stringify(res.body)}`);
      assert.equal(archiveCalls, beforeCalls, `${kind}: conflicted lifecycle must not call archiveSession`);
      assert.equal(h.sessions.get("board", id).archived, false, `${kind}: session stays unarchived`);
    }
  } finally { h.database.close(); }
});
