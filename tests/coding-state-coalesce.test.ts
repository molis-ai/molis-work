import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { PROJECT_SETTINGS_READS, pluginActions, withFakeAgentHost } from "./fixtures/plugin-actions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { LocalProjectDatabase, DEMO_PROJECT_ID, seedDemoBoard, handleProjectPluginHttp, openProjectVersionStores, recordProjectEnabledConsentAtHome } from "@molis-ai/molis-work-app-local-host/testing";
import { openMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { projectDirectoryActions, projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import { CODING_DATABASE, CODING_PLUGIN_ID, createCodingPlugin } from "@molis-ai/molis-work-plugin-coding";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { closeCodingProject, codingLibrary, noEffect } from "./fixtures/coding-sessions.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";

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
  const library = codingLibrary(root, projectId), { sessions } = library;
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
  } finally { await closeCodingProject(server, store, root, library, projectId); }
});

// PG-054 (specs/archive/repository-anti-corruption/privileges.md): Coding names no Runtime. A new session, and the methods and MCP servers the
// project keeps, use the first Runtime in the platform's directory that can host a session (there is no per-project choice yet, BL-372); what
// a Runtime offers is read from its own capability matrix, never from its id.

type Level = "supported" | "partial" | "unsupported";
type Entry = { runtime_id: string; display_name: string; capabilities: Record<string, Level> };
const runtime = (runtime_id: string, capabilities: Record<string, Level> = {}): Entry => ({ runtime_id, display_name: runtime_id,
  capabilities: { "session.create": "supported", "run.start": "supported", skills: "partial", mcp: "partial", subagents: "partial", ...capabilities } });
const PLUGIN = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";

async function harness(initial: Entry[]) {
  const root = mkdtempSync(join(tmpdir(), "coding-runtime-choice-")), dbPath = join(root, "board.db");
  await seedConfiguredModels(root); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const library = codingLibrary(root, DEMO_PROJECT_ID), { sessions } = library;
  const calls: Array<[string, unknown]> = [];
  const world = { runtimes: initial, created: 0 };
  const actions = pluginActions(store, DEMO_PROJECT_ID);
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
  const close = () => closeCodingProject(server, store, root, library, DEMO_PROJECT_ID);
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
    const saved = await h.call("/mcp", { expected_version: 0, label: "x", transport: "http", endpoint: "http://127.0.0.1:1/mcp", enabled: true, connect_timeout_ms: 1000, idle_timeout_ms: 1000, auth: { kind: "none" } });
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
    const saved = await h.call("/mcp", { expected_version: 0, label: "x", transport: "http", endpoint: "http://127.0.0.1:1/mcp", enabled: true, connect_timeout_ms: 1000, idle_timeout_ms: 1000, auth: { kind: "none" } });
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
    assert.equal(refused.body.text_key, "common.error.unavailable");
    assert.equal(h.sessions.list(DEMO_PROJECT_ID).length, 0, "nothing was created");
    // The project still opens: no MCP servers are asked of a Runtime that cannot be chosen, and none are saved. Skills are the shared
    // catalog's, which needs no Runtime and holds none here.
    const state = await h.call("/state");
    assert.deepEqual([state.status, state.body.sessions, state.body.mcp], [200, [], []]);
    assert.deepEqual(state.body.skills, []);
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
    const input = { expected_version: 0, label: "x", transport: "http", endpoint: "http://127.0.0.1:1/mcp", enabled: true, connect_timeout_ms: 1000, idle_timeout_ms: 1000, auth: { kind: "none" } };
    const save = await h.call("/mcp", input);
    assert.deepEqual([save.status, save.body.code], [503, "coding.runtime_unavailable"]);
    assert.equal(save.body.text_key, "coding.error.mcp-unsupported");
    assert.deepEqual(save.body.text_args, { name: "prologue" });
    const control = await h.call("/mcp/s1/control", { action: "connect" });
    assert.deepEqual([control.status, control.body.code], [503, "coding.runtime_unavailable"]);
    assert.equal(h.made(agent.saveMcp).length + h.made(agent.controlMcp).length, 0, "nothing reached the Runtime");
  } finally { await h.close(); }
});

function openSqlitePort(schema: string) {
  const db = openTestSqlite(":memory:");
  db.exec(schema);
  return {
    db,
    port: {
      get: (sql: string, parameters: readonly unknown[] = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...parameters) ?? null,
      all: (sql: string, parameters: readonly unknown[] = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...parameters),
      run: (sql: string, parameters: readonly unknown[] = []) => db.prepare(sql).run(...parameters),
      transaction: async <T>(run: (tx: unknown) => T, options?: { before?: () => Promise<void> }) => {
        await options?.before?.();
        return db.transaction(() => run({
          get: (sql: string, parameters: readonly unknown[] = []) => db.prepare<unknown[], Record<string, unknown>>(sql).get(...parameters) ?? null,
          all: (sql: string, parameters: readonly unknown[] = []) => db.prepare<unknown[], Record<string, unknown>>(sql).all(...parameters),
          run: (sql: string, parameters: readonly unknown[] = []) => db.prepare(sql).run(...parameters),
        })).immediate();
      },
    },
  };
}

test("Coding P0-10 & P1-26: coding.files has zero 30s TTL, isolates concurrent abort/revocation, and coding.select-goal checks C-09 before storage delete", async t => {
  const dir = mkdtempSync(join(tmpdir(), "coding-wave2b-"));
  const { db, port } = openSqlitePort(CODING_DATABASE.schema);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  writeFileSync(join(dir, "initial.ts"), "export const a = 1;\n");
  const diskFiles = ["initial.ts"];
  let dirScans = 0;
  let scanGate: Promise<void> | null = null;
  let scanEntered: (() => void) | null = null;
  const storageMap = new Map<string, string>();
  const storageDeletes: string[] = [];
  const storageSets: string[] = [];
  let pluginActionsMap = new Map<string, (caller: unknown, input: unknown) => Promise<unknown>>();

  const context: PluginStartContext = {
    plugin_id: CODING_PLUGIN_ID,
    provider_id: "coding-provider",
    deployment: "local",
    install_id: "coding-test-install",
    installation_generation: "1",
    project_id: "proj-1",
    actor_id: "user-1",
    host_started_at: "2026-12-13T00:00:00.000Z",
    grants: ["workspace:read", "storage:private", "goals:read", "goals:write", "model:read"],
    requireGrant() {},
    services: {
      database: port as never,
      storage: {
        get: (key: string) => storageMap.get(key) ?? null,
        set: (key: string, value: string) => { storageSets.push(key); storageMap.set(key, value); },
        delete: (key: string) => { storageDeletes.push(key); storageMap.delete(key); },
      } as never,
      actions: {
        availability: () => ({ available: true }),
        discover: () => [],
        discoverOne: (ref: { capability_id: string }) => ({
          capability_id: ref.capability_id,
          provider: { provider_id: "coding-provider", plugin_install_id: "coding-test-install" },
          availability: { available: true },
        }),
        invoke: async (definition: { capability_id: string }, input: unknown, control?: {
          signal?: AbortSignal;
          beforeEffect?: () => Promise<void>;
          assert_authority_current?: () => void;
        }) => {
          const own = pluginActionsMap.get(definition.capability_id);
          if (own) {
            return own({
              actor_id: "user-1",
              project_id: "proj-1",
              audience: "user",
              principal: { kind: "human", entry: "workbench" },
              permissions: [...context.grants],
              signal: control?.signal,
              beforeEffect: control?.beforeEffect ?? (async () => {}),
              assert_authority_current: control?.assert_authority_current ?? (() => {}),
            }, input);
          }
          if (definition.capability_id === projectSettingsCapabilities.runtime.capability_id) {
            return null;
          }
          if (definition.capability_id === projectDirectoryActions.get.capability_id) {
            return { directories: [{ workspace_id: "ws-1", canonical_path: dir, realpath_verified: true, default: true }] };
          }
          if (definition.capability_id === workspaceReadActions.file.capability_id) {
            dirScans += 1;
            scanEntered?.();
            if (scanGate) await scanGate;
            control?.signal?.throwIfAborted();
            return {
              outcome: "directory",
              truncated: false,
              entries: diskFiles.map(name => ({ kind: "file", name, path: [name] })),
            };
          }
          if (definition.capability_id === agent.listRuntimes.capability_id) {
            return [{ runtime_id: "prologue", display_name: "Prologue", capabilities: { "session.create": "supported", "run.start": "supported", mcp: "unsupported" } }];
          }
          if (definition.capability_id === agent.createSession.capability_id) {
            return { runtime_id: "prologue", session_id: `rt-${Math.random()}` };
          }
          return [];
        },
      } as never,
      ui: { invalidate() {} } as never,
      background: { keep: () => ({ stop() {}, done: Promise.resolve() }), start: () => ({ stop() {}, done: Promise.resolve() }) } as never,
    },
  };

  const contribution = await createCodingPlugin().start(context);
  pluginActionsMap = new Map((contribution.actions ?? []).map(binding => [binding.capability_id, binding.handle as (caller: unknown, input: unknown) => Promise<unknown>]));
  const createSession = contribution.routes!.find(r => r.route_id === "coding.create-session")!;
  const filesRoute = contribution.routes!.find(r => r.route_id === "coding.files")!;
  const selectGoal = contribution.routes!.find(r => r.route_id === "coding.select-goal")!;

  const created = await createSession.handle({
    method: "POST", pathname: "/sessions", params: {}, query: {}, body: { title: "S1" }, actor_id: "user-1",
    execution: { beforeEffect: async () => {}, assert_authority_current: () => {} },
  } as never);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const sessionId = (created.body as { session: { session_id: string } }).session.session_id;

  // 1. Live files with ZERO 30s stale TTL: newly created file appears immediately on the very next request.
  const firstFiles = await filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: { beforeEffect: async () => {}, assert_authority_current: () => {} },
  } as never);
  assert.equal(firstFiles.status, 200);
  assert.deepEqual(firstFiles.body, { entries: [{ path: "initial.ts", kind: "file" }], truncated: false });

  diskFiles.push("brand-new.ts");
  const secondFiles = await filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: { beforeEffect: async () => {}, assert_authority_current: () => {} },
  } as never);
  assert.equal(secondFiles.status, 200);
  assert.deepEqual(secondFiles.body, { entries: [{ path: "brand-new.ts", kind: "file" }, { path: "initial.ts", kind: "file" }], truncated: false },
    "new file appears immediately with no 30s TTL");

  // 2. Concurrent coding.files coalesces into one scan; aborting Caller 1 does NOT kill Caller 2; revoked Caller 3 is refused.
  const scansBefore = dirScans;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  scanEntered = () => entered.resolve();
  scanGate = release.promise;
  const abort1 = new AbortController();
  let caller3Allowed = true;
  const c1 = filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: { signal: abort1.signal, beforeEffect: async () => { abort1.signal.throwIfAborted(); }, assert_authority_current: () => { abort1.signal.throwIfAborted(); } },
  } as never);
  await entered.promise;
  const c2 = filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: { beforeEffect: async () => {}, assert_authority_current: () => {} },
  } as never);
  const c3 = filesRoute.handle({
    method: "GET", pathname: `/sessions/${sessionId}/files`, params: { sessionId }, query: { workspace_id: "ws-1" }, body: {}, actor_id: "user-1",
    execution: {
      beforeEffect: async () => { if (!caller3Allowed) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
      assert_authority_current: () => { if (!caller3Allowed) throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
    },
  } as never);
  // Wait for c2 and c3 to finish their pre-coalescer projectFolders read and join the in-flight scan.
  await new Promise(resolve => setImmediate(resolve));
  abort1.abort();
  caller3Allowed = false;
  scanGate = null;
  scanEntered = null;
  release.resolve();
  const [r1, r2, r3] = await Promise.all([c1, c2, c3]);
  assert.notEqual(r1.status, 200, "aborted caller 1 did not receive files");
  assert.equal(r2.status, 200, "surviving caller 2 received files despite caller 1 abort");
  assert.equal(r3.status, 403, "revoked caller 3 refused before receiving coalesced files");
  assert.equal(dirScans - scansBefore, 1, "all three callers coalesced onto one live directory scan");

  // 3. C-09: coding.select-goal (clearing goal_id: null) checks beforeWrite AFTER setGoal before calling storage.delete.
  storageMap.set(`goal-context:${sessionId}`, JSON.stringify({ snapshot: {} }));
  let beforeWriteCalls = 0;
  const revokedAfterSetGoal = await selectGoal.handle({
    method: "PUT", pathname: `/sessions/${sessionId}/goal`, params: { sessionId }, query: {}, body: { goal_id: null }, actor_id: "user-1",
    execution: {
      beforeEffect: async () => {
        beforeWriteCalls += 1;
        // Call 1: route-entry POST/PUT guard, Call 2: inside setGoal transaction; Call 3: post-setGoal before storage.delete.
        if (beforeWriteCalls >= 3) throw new ActionError("actions.forbidden", "revoked after setGoal", { text_key: "" });
      },
      assert_authority_current: () => {},
    },
  } as never);
  assert.equal(revokedAfterSetGoal.status, 403, "revocation after setGoal fails closed");
  assert.equal(storageDeletes.includes(`goal-context:${sessionId}`), false, "post-revocation storage.delete was blocked");

  assert.equal(storageSets.some(key => key.startsWith("materials:")), false);
});

test("Coding P0-10: coding.state keeps single-flight serialization when queued 'next' waiters all abort while 'current' is still running", async t => {
  const dir = mkdtempSync(join(tmpdir(), "coding-state-gate-"));
  const { db, port } = openSqlitePort(CODING_DATABASE.schema);
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });

  let inFlightReads = 0;
  let maxInFlightReads = 0;
  let totalReads = 0;
  const firstEntered = Promise.withResolvers<void>();
  const firstRelease = Promise.withResolvers<void>();
  let pluginActionsMap = new Map<string, (caller: unknown, input: unknown) => Promise<unknown>>();

  const context: PluginStartContext = {
    plugin_id: CODING_PLUGIN_ID,
    provider_id: "coding-provider",
    deployment: "local",
    install_id: "coding-state-install",
    installation_generation: "1",
    project_id: "proj-state",
    actor_id: "user-1",
    host_started_at: "2026-12-13T00:00:00.000Z",
    grants: ["workspace:read", "storage:private", "goals:read", "goals:write", "model:read"],
    requireGrant() {},
    services: {
      database: port as never,
      storage: { get: () => null, set() {}, delete() {} } as never,
      actions: {
        availability: () => ({ available: true }),
        discover: () => [],
        discoverOne: (ref: { capability_id: string }) => ({
          capability_id: ref.capability_id,
          provider: { provider_id: "coding-provider", plugin_install_id: "coding-state-install" },
          availability: { available: true },
        }),
        invoke: async (definition: { capability_id: string }, input: unknown, control?: {
          signal?: AbortSignal;
          beforeEffect?: () => Promise<void>;
          assert_authority_current?: () => void;
        }) => {
          const own = pluginActionsMap.get(definition.capability_id);
          if (own) {
            return own({
              actor_id: "user-1",
              project_id: "proj-state",
              audience: "user",
              principal: { kind: "human", entry: "workbench" },
              permissions: [...context.grants],
              signal: control?.signal,
              beforeEffect: control?.beforeEffect ?? (async () => {}),
              assert_authority_current: control?.assert_authority_current ?? (() => {}),
            }, input);
          }
          if (definition.capability_id === projectSettingsCapabilities.runtime.capability_id) return null;
          if (definition.capability_id === projectDirectoryActions.get.capability_id) return { directories: [] };
          if (definition.capability_id.startsWith("skills.")) return { skills: [] };
          if (definition.capability_id === agent.availableRoles.capability_id) return [{ role_id: "builder", available: true }];
          if (definition.capability_id === agent.listActions.capability_id) return [];
          if (definition.capability_id === agent.listRuntimes.capability_id) {
            totalReads += 1;
            inFlightReads += 1;
            maxInFlightReads = Math.max(maxInFlightReads, inFlightReads);
            try {
              if (totalReads === 1) {
                firstEntered.resolve();
                await firstRelease.promise;
              }
              control?.signal?.throwIfAborted();
              return [{ runtime_id: "prologue", display_name: "Prologue", capabilities: { "session.create": "supported", "run.start": "supported", mcp: "unsupported" } }];
            } finally {
              inFlightReads -= 1;
            }
          }
          return [];
        },
      } as never,
      ui: { invalidate() {} } as never,
      background: { keep: () => ({ stop() {}, done: Promise.resolve() }), start: () => ({ stop() {}, done: Promise.resolve() }) } as never,
    },
  };

  const contribution = await createCodingPlugin().start(context);
  pluginActionsMap = new Map((contribution.actions ?? []).map(binding => [binding.capability_id, binding.handle as (caller: unknown, input: unknown) => Promise<unknown>]));
  const stateRoute = contribution.routes!.find(r => r.route_id === "coding.state")!;
  const callState = (signal?: AbortSignal) => stateRoute.handle({
    method: "GET",
    pathname: "/state",
    params: {},
    query: {},
    body: {},
    actor_id: "user-1",
    execution: {
      signal,
      beforeEffect: async () => { signal?.throwIfAborted(); },
      assert_authority_current: () => { signal?.throwIfAborted(); },
    },
  } as never);

  // Request A enters "current" and blocks inside readState.
  const reqA = callState();
  await firstEntered.promise;
  // Request B enters "next" behind A, then aborts before A finishes.
  const abortB = new AbortController();
  const reqB = callState(abortB.signal);
  await new Promise(resolve => setImmediate(resolve));
  abortB.abort();
  const resB = await reqB;
  assert.notEqual(resB.status, 200, "aborted queued 'next' caller did not succeed");
  // Request C arrives while A is STILL running; it MUST wait behind A (never run concurrently with A).
  const reqC = callState();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(totalReads, 1, "Request C stayed serialized behind A after B aborted");
  assert.equal(maxInFlightReads, 1, "at most one readState in flight while A runs");
  firstRelease.resolve();
  const [resA, resC] = await Promise.all([reqA, reqC]);
  assert.equal(resA.status, 200);
  assert.equal(resC.status, 200);
  assert.equal(totalReads, 2, "Request C ran its serialized read after A completed");
  assert.equal(maxInFlightReads, 1, "single-flight serialization held throughout");
});
