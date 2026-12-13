import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { PROJECT_SETTINGS_READS, fakeWriterActions, pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, existingPartitionPluginHost, closeHomeExtensionHost, seedDemoBoard, releaseProjectPlugins, handleProjectPluginHttp, openProjectVersionStores, recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { agentHostCapabilities as agent, type AgentSessionMessage } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectDirectoryActions, projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import { gitActions } from "@molis-ai/molis-work-plugin-git";
import { codingSessions, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";

// These tests drive the plugin HTTP edge without a Host, so they end the Home's plugin runtimes themselves, as Host.close() does:
// a plugin the partition host started keeps the Home's ExtensionHost relay alive, and the test process would never exit.
const closeHomeRuntimes = async (home: string) => { await existingPartitionPluginHost(home)?.close(); await closeHomeExtensionHost(home); };

test("however many pages poll the Coding directory at once, one read runs and at most one waits; a request mid-read gets the next read", { timeout: 30_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), "coding-state-coalesce-"));
  const catalog = await openMolisWorkProjectCatalog({ homeDirectory: root });
  const project = await catalog.createProject({ display_name: "Coding state coalesce", actor_id: "web-user" });
  catalog.addProjectPlugin({ project_id: project.project_id, plugin_id: builtinPluginUuid("coding"), actor_id: "web-user" });
  const enabledPlugins = catalog.listProjectPlugins(project.project_id);
  catalog.close();
  await recordProjectEnabledConsentAtHome(root, project.project_id, enabledPlugins);
  const projectId = project.project_id, dbPath = project.database_path;
  await seedConfiguredModels(root); seedDemoBoard(dbPath, projectId); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, projectId);
  for (const id of ["a", "b", "c"]) {
    await sessions.create(noEffect, { project_id: projectId, session_id: id, title: `会话 ${id}`, runtime_id: "prologue", at: new Date().toISOString() });
    await sessions.setRuntimeSession(noEffect, projectId, id, `sdk-${id}`, new Date().toISOString());
  }
  let reads = 0, inFlight = 0, most = 0; const batches: string[][] = [];
  const actions = pluginActions(store, projectId);
  actions.registry.registerProvider({
    provider: { provider_id: "agent-host-status-fixture", title: "Agent 宿主", kind: "system" },
    definitions: [agent.readSessionStatuses],
    handlers: [{ ...agent.readSessionStatuses, handle: async (caller, input) => {
      // Keep the activation's 5s background `observe` job (a writable background job with `query_only: undefined`)
      // from racing this polling-only test on slow CI hosts; HTTP `/state` polls run inside the read-only `coding.state`
      // query (`query_only: true`) and still execute every status read and projection assertion in full.
      if (!caller.query_only) {
        await new Promise<never>((_resolve, reject) => {
          if (caller.signal?.aborted) { reject(caller.signal.reason); return; }
          caller.signal?.addEventListener("abort", () => reject(caller.signal!.reason), { once: true });
        });
      }
      const ids = (input as [string, string[]])[1];
      batches.push([...ids]);
      // One session is mid-review, one has never run, and one cannot be read.
      return ids.map(session_id => session_id === "sdk-a" ? { session_id, latest_phase: "awaiting-review", recovery: false, checkpoint_busy: false, steps: { mine: 1, subtasks: 1, unowned: 0 } }
        : session_id === "sdk-b" ? { session_id, latest_phase: null, recovery: false, checkpoint_busy: true } : { session_id, error: "读不到" });
    } }],
  });
  const agentHost = { async invoke<Input, Output>(definition: { capability_id: string }, _args: Input): Promise<Output> {
    if (definition.capability_id === projectSettingsCapabilities.runtime.capability_id) return null as Output;
    if (definition.capability_id === agent.listRuntimes.capability_id) {
      reads++; inFlight++; most = Math.max(most, inFlight);
      // Each directory read is slow, as it is with many sessions behind one project queue.
      await new Promise(resolve => setTimeout(resolve, 150));
      inFlight--;
      return [{ runtime_id: "prologue", capabilities: { mcp: "unsupported" } }] as Output;
    }
    if (definition.capability_id === projectDirectoryActions.get.capability_id) return [] as Output;
    if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
    if (definition.capability_id === agent.listActions.capability_id) return [] as Output;
    throw new Error(`Unexpected capability ${definition.capability_id}`);
  } };
  const host = () => withFakeAgentHost({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost,
  }, [agent.readSessionStatuses], PROJECT_SETTINGS_READS);
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host()).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const state = async () => {
    const result = await fetch(`http://127.0.0.1:${address.port}/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8/state`);
    return { status: result.status, body: await result.json() };
  };
  try {
    const first = await state();
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.sessions.length, 3);
    // Every session's standing arrives in one Host call, and is what the directory shows.
    assert.deepEqual(batches.map(batch => [...batch].sort()), [["sdk-a", "sdk-b", "sdk-c"]]);
    const byId = Object.fromEntries(first.body.sessions.map((session: { session_id: string }) => [session.session_id, session]));
    assert.equal(byId.a.state, "waiting-approval");
    // SYS15-Q1: query projections carry current plan holders without changing the stored session.
    assert.deepEqual(byId.a.steps, { mine: 1, subtasks: 1, unowned: 0 });
    assert.equal(sessions.stepsOf("a"), null);
    assert.equal(byId.b.steps, undefined);
    assert.equal(byId.b.state, "idle"); assert.equal(byId.b.checkpoint_busy, true);
    assert.equal(byId.c.state, "reconcile-required", "an unreadable session is never shown as safe to continue");
    reads = 0;
    // Ten pages ask at once: the first read runs, every later request shares the single read queued behind it.
    const answers = await Promise.all(Array.from({ length: 10 }, () => state()));
    assert.ok(answers.every(answer => answer.status === 200 && answer.body.sessions.length === 3), JSON.stringify(answers.map(answer => answer.status)));
    assert.equal(reads, 2, "one read plus one queued read serve all ten requests");
    assert.equal(most, 1, "never two directory reads at the same time");
    // A request after the others have been answered starts a fresh read.
    await state();
    assert.equal(reads, 3);
    assert.equal(sessions.stepsOf("a"), null, "polling never persists the projected steps");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, projectId); store.close(); await closeHomeRuntimes(root); rmSync(root, { recursive: true, force: true }); }
});

// PG-054 (specs/archive/repository-anti-corruption/privileges.md): Coding names no Runtime. A new session, and the methods and MCP servers the
// project keeps, use the first Runtime in the platform's directory that can host a session (there is no per-project choice yet, BL-372); what
// a Runtime offers is read from its own capability matrix, never from its id.

type Level = "supported" | "partial" | "unsupported";
type Entry = { runtime_id: string; display_name: string; capabilities: Record<string, Level> };
const runtime = (runtime_id: string, capabilities: Record<string, Level> = {}): Entry => ({ runtime_id, display_name: runtime_id,
  capabilities: { "session.create": "supported", "run.start": "supported", skills: "partial", mcp: "partial", subagents: "partial", "session.message": "supported", ...capabilities } });
/** What a letter between two sessions carries from the person who sends it. */
type Wording = { from_session: string; to_session: string; body: string };
const PLUGIN = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";

async function harness(initial: Entry[]) {
  const root = mkdtempSync(join(tmpdir(), "coding-runtime-choice-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const sessions = codingSessions(root, DEMO_PROJECT_ID);
  const calls: Array<[string, unknown]> = [];
  const world = { runtimes: initial, created: 0 };
  // Reading a child's result is the Host's action (PG-035): it answers an empty view, and the call is recorded with the others.
  const actions = fakeWriterActions(pluginActions(store, DEMO_PROJECT_ID), definition => {
    if (definition.capability_id !== gitActions.integrationRead.capability_id) throw new Error(`Unexpected action ${definition.capability_id}`);
    return { workspace_id: "work", worktree_id: "child", source_path: root + "-child", target_path: root, branch: "writer/child", base_commit: "abc123", files: [] };
  }, calls);
  const letter = (input: Wording, state: AgentSessionMessage["state"]): AgentSessionMessage => ({ message_id: "m1", audience: "people", kind: "request",
    from_session: input.from_session, to_session: input.to_session, from_title: "发起", to_title: "委派", body: input.body, state, sent_at_ms: Date.now(), history: [], attachments: [] });
  const agentHost = { async invoke<Input, Output>(definition: { capability_id: string }, args: Input): Promise<Output> {
    const id = definition.capability_id, input: unknown[] = Array.isArray(args) ? args : [];
    calls.push([id, args]);
    // Every call that names a Runtime says which one, so a test can tell where each went.
    if (id === agent.listRuntimes.capability_id) return world.runtimes as Output;
    if (id === projectSettingsCapabilities.runtime.capability_id) return null as Output;
    // Each answer carries the Runtime it was asked of in a field of its own contract (a server's label).
    if (id === agent.listMcp.capability_id) return [{ id: "from", label: input[0] }] as Output;
    if (id === agent.saveMcp.capability_id) return { id: "saved", label: input[0] } as Output;
    if (id === agent.controlMcp.capability_id) return undefined as Output;
    if (id === agent.createSession.capability_id) return { runtime_id: input[0], session_id: `rt-${++world.created}` } as Output;
    if (id === agent.readMessages.capability_id) return [] as Output;
    if (id === agent.sendPeopleMessage.capability_id) return letter(input[1] as Wording, "queued") as Output;
    if (id === agent.actOnPeopleMessage.capability_id) return letter({ from_session: "rt-1", to_session: "rt-2", body: JSON.stringify({ title: "t", task: "task" }) }, "delivered") as Output;
    if (id === agent.readSessionStatuses.capability_id) return (input[1] as string[]).map(session_id => ({ session_id, latest_phase: "completed", recovery: false, checkpoint_busy: false })) as Output;
    if (id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }] as Output;
    if (id === projectDirectoryActions.get.capability_id) return [{ workspace_id: "work", canonical_path: root }] as Output;
    throw new Error(`Unexpected capability ${id}`);
  } };
  const host = () => withFakeAgentHost({ store, ...openProjectVersionStores(store), homeDirectory: root, projectId: DEMO_PROJECT_ID, actions, actorId: "web-user",
    escapeHtml: (value: unknown) => String(value), translate: (value: string) => value,
    agentHost,
  }, [], PROJECT_SETTINGS_READS);
  const server = createServer((request, response) => { void handleProjectPluginHttp(request, response, new URL(request.url!, "http://localhost"), host()).catch(error => { response.writeHead(500); response.end(String(error)); }); });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const call = async (path: string, body?: unknown) => {
    const result = await fetch(`http://127.0.0.1:${address.port}${PLUGIN}${path}`, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: result.status, body: await result.json() };
  };
  // The arguments of each call to a capability, as the list the Host takes (a single input is a list of one).
  const made = (capability: { capability_id: string }): unknown[][] => calls.filter(([id]) => id === capability.capability_id).map(([, args]) => Array.isArray(args) ? args : [args]);
  const close = async () => { await new Promise<void>(resolve => server.close(() => resolve())); await releaseProjectPlugins(store, DEMO_PROJECT_ID); store.close(); await closeHomeRuntimes(root); rmSync(root, { recursive: true, force: true }); };
  return { call, calls, made, sessions, world, close, root };
}

test("PG-054 with only Prologue in the directory a new session and the MCP servers behave as they did", { timeout: 30_000 }, async () => {
  const h = await harness([runtime("prologue")]);
  try {
    const created = await h.call("/sessions", { title: "第一件事" });
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.session.runtime_id, "prologue");
    const state = await h.call("/state");
    assert.equal(state.status, 200, JSON.stringify(state.body));
    assert.deepEqual(state.body.mcp.map((server: { id: string; label: string }) => [server.id, server.label]), [["from", "prologue"]]);
    const saved = await h.call("/mcp", { expected_version: 0, label: "x", transport: "http", endpoint: "http://127.0.0.1:1/mcp", enabled: true, timeout_ms: 1000, auth: { kind: "none" } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.server.label, "prologue");
    assert.equal((await h.call("/mcp/s1/control", { action: "connect" })).status, 200);
    assert.equal(h.made(agent.controlMcp)[0]![0], "prologue");
  } finally { await h.close(); }
});

test("PG-054 a Runtime listed earlier that cannot host a session is skipped: a new session and the MCP servers use the next one", { timeout: 30_000 }, async () => {
  const h = await harness([runtime("reader", { "session.create": "unsupported", "run.start": "unsupported" }), runtime("no-rounds", { "run.start": "unsupported" }), runtime("beta"), runtime("prologue")]);
  try {
    const created = await h.call("/sessions", {});
    assert.equal(created.status, 200, JSON.stringify(created.body));
    assert.equal(created.body.session.runtime_id, "beta", "the first two in the directory cannot host a session; the third can");
    const state = await h.call("/state");
    assert.deepEqual(state.body.mcp.map((server: { id: string; label: string }) => [server.id, server.label]), [["from", "beta"]]);
    const saved = await h.call("/mcp", { expected_version: 0, label: "x", transport: "http", endpoint: "http://127.0.0.1:1/mcp", enabled: true, timeout_ms: 1000, auth: { kind: "none" } });
    assert.equal(saved.body.server.label, "beta");
    // The directory's order is the only rule: when the earlier ones can host a session again, they are the ones used.
    h.world.runtimes = [runtime("reader"), runtime("beta"), runtime("prologue")];
    assert.equal((await h.call("/sessions", {})).body.session.runtime_id, "reader");
    assert.deepEqual(h.sessions.list(DEMO_PROJECT_ID).map(session => session.runtime_id).sort(), ["beta", "reader"], "the session already made keeps its Runtime");
  } finally { await h.close(); }
});

test("PG-054 with no Runtime that can host a session a new session is refused with a readable reason and none is made", { timeout: 30_000 }, async () => {
  const h = await harness([runtime("reader", { "session.create": "unsupported" }), runtime("no-rounds", { "run.start": "unsupported" })]);
  try {
    const refused = await h.call("/sessions", { title: "不会建立" });
    assert.deepEqual([refused.status, refused.body.code], [503, "coding.runtime_unavailable"]);
    assert.match(refused.body.error, /宿主还没有可用的运行时/);
    assert.equal(h.sessions.list(DEMO_PROJECT_ID).length, 0, "nothing was created");
    // The project still opens: no MCP servers are asked of a Runtime that cannot be chosen, and none are saved. Skills are the shared
    // catalog's, which needs no Runtime: here only Coding's own.
    const state = await h.call("/state");
    assert.deepEqual([state.status, state.body.sessions, state.body.mcp], [200, [], []]);
    assert.ok(state.body.skills.length > 0 && state.body.skills.every((skill: { ref: { source: { plugin_id: string } } }) => skill.ref.source.plugin_id === "4195638c-0ef3-4d89-9f95-e97baad5e8c8"));
    assert.equal(h.made(agent.listMcp).length, 0);
    assert.equal((await h.call("/mcp/s1/control", { action: "connect" })).status, 503);
    assert.equal(h.made(agent.controlMcp).length, 0);
    // A Runtime that can host one appears: the same request now works, with nothing to redo.
    h.world.runtimes = [runtime("reader", { "session.create": "unsupported" }), runtime("prologue")];
    assert.equal((await h.call("/sessions", {})).body.session.runtime_id, "prologue");
  } finally { await h.close(); }
});

test("PG-054 a Runtime whose matrix offers no MCP shows no MCP servers and refuses to save or control them", { timeout: 30_000 }, async () => {
  const h = await harness([runtime("prologue", { mcp: "unsupported" })]);
  try {
    const state = await h.call("/state");
    assert.deepEqual([state.status, state.body.mcp], [200, []]);
    assert.equal(h.made(agent.listMcp).length, 0, "no MCP list is asked of a Runtime that has none");
    const input = { expected_version: 0, label: "x", transport: "http", endpoint: "http://127.0.0.1:1/mcp", enabled: true, timeout_ms: 1000, auth: { kind: "none" } };
    const save = await h.call("/mcp", input);
    assert.deepEqual([save.status, save.body.code], [503, "coding.runtime_unavailable"]);
    assert.match(save.body.error, /不支持 MCP/);
    const control = await h.call("/mcp/s1/control", { action: "connect" });
    assert.deepEqual([control.status, control.body.code], [503, "coding.runtime_unavailable"]);
    assert.equal(h.made(agent.saveMcp).length + h.made(agent.controlMcp).length, 0, "nothing reached the Runtime");
  } finally { await h.close(); }
});

test("BL-371 a first delegation leaves its sender unbound when its Runtime is missing or cannot send letters", { timeout: 30_000 }, async () => {
  const h = await harness([]);
  try {
    await h.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "a", title: "发起", runtime_id: "beta", at: new Date().toISOString() });
    const delegate = () => h.call("/sessions/a/delegations", { task: "整理会议记录" });
    for (const [runtimes, reason] of [
      [[runtime("prologue")], /已不在运行时目录里/],
      [[runtime("beta", { "session.message": "unsupported" }), runtime("prologue")], /不能在会话之间发信/],
    ] as const) {
      h.world.runtimes = [...runtimes];
      const refused = await delegate();
      assert.deepEqual([refused.status, refused.body.code], [503, "coding.runtime_unavailable"]);
      assert.match(refused.body.error, reason);
      assert.deepEqual(h.sessions.list(DEMO_PROJECT_ID).map(session => [session.session_id, session.runtime_session_id]), [["a", null]]);
      for (const action of [agent.createSession, agent.readMessages, agent.sendPeopleMessage, agent.actOnPeopleMessage])
        assert.equal(h.made(action).length, 0, action.capability_id);
    }
    h.world.runtimes = [runtime("beta")];
    const retried = await delegate();
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    assert.equal(retried.body.delegation.state, "delivered");
    assert.deepEqual(h.made(agent.createSession).map(args => args[0]), ["beta", "beta"]);
    assert.equal(h.made(agent.sendPeopleMessage).length, 1);
  } finally { await h.close(); }
});

test("PG-054 a delegation is made on the Runtime of the session that asks, and a Runtime with no letters between sessions refuses before sending anything", { timeout: 30_000 }, async () => {
  const h = await harness([runtime("beta"), runtime("prologue")]);
  const at = new Date().toISOString();
  await h.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: "a", title: "发起", runtime_id: "beta", at });
  try {
    const sent = await h.call("/sessions/a/delegations", { task: "整理会议记录" });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.notEqual(sent.body.delivery_unconfirmed, true, "a successful delegation was actually delivered, not recovered after an invalid output");
    assert.equal(sent.body.session.runtime_id, "beta", "the receiving session is on the asking session's Runtime");
    assert.deepEqual(h.made(agent.createSession).map(args => args[0]), ["beta", "beta"]);
    assert.equal(h.made(agent.sendPeopleMessage)[0]![0], "beta");
    // BL-371: a Runtime whose matrix carries no letters between sessions is refused before anything is made: no session, no letter.
    h.world.runtimes = [runtime("beta", { "session.message": "unsupported" }), runtime("prologue")];
    const before = { sessions: h.sessions.list(DEMO_PROJECT_ID).length, created: h.made(agent.createSession).length, sent: h.made(agent.sendPeopleMessage).length };
    const refused = await h.call("/sessions/a/delegations", { task: "再整理一份" });
    assert.deepEqual([refused.status, refused.body.code], [503, "coding.runtime_unavailable"]);
    assert.match(refused.body.error, /不能在会话之间发信/);
    assert.deepEqual({ sessions: h.sessions.list(DEMO_PROJECT_ID).length, created: h.made(agent.createSession).length, sent: h.made(agent.sendPeopleMessage).length }, before, "nothing was made for the refused delegation");
    assert.equal(h.made(agent.actOnPeopleMessage).length, 1, "nothing was delivered for the refused one");
  } finally { await h.close(); }
});

test("PG-054 integrating a child's work needs sub-agents in the session's own Runtime, not a Runtime of a particular name", { timeout: 30_000 }, async () => {
  const h = await harness([runtime("beta", { subagents: "unsupported" }), runtime("prologue")]);
  const at = new Date().toISOString();
  for (const [id, runtime_id] of [["a", "beta"], ["b", "prologue"]] as const) {
    await h.sessions.create(noEffect, { project_id: DEMO_PROJECT_ID, session_id: id, title: id, runtime_id, at });
    await h.sessions.setRuntimeSession(noEffect, DEMO_PROJECT_ID, id, `rt-${id}`, at);
  }
  try {
    const none = await h.call("/sessions/a/runs/r1/subagents/c1/integration");
    assert.equal(none.status, 400, JSON.stringify(none.body));
    assert.match(none.body.error, /没有可合并的子任务/);
    assert.equal(h.made(gitActions.integrationRead).length, 0);
    const read = await h.call("/sessions/b/runs/r1/subagents/c1/integration");
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.deepEqual(h.made(gitActions.integrationRead), [[{ session_id: "rt-b", run_id: "r1", subagent_id: "c1" }]]);
  } finally { await h.close(); }
});
