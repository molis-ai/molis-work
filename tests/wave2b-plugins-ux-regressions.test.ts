import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities as agent } from "@molis-ai/molis-work-contracts/services/agent-host";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { projectDirectoryActions, projectSettingsCapabilities } from "@molis-ai/molis-work-contracts/modules/projects";
import {
  CODING_DATABASE,
  CODING_PLUGIN_ID,
  createCodingPlugin,
} from "@molis-ai/molis-work-plugin-coding";
import { codingTimelineWords } from "../plugins/native/coding/dist/page/timeline-words.js";
import { createCodingTimeline } from "../plugins/native/coding/dist/page/timeline.js";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { chinesePagePacks, installPageClientText, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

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

test("Coding P1-20: timeline disables commit draft button when Git handoff is unavailable and workbench bundle has no always-rejecting stub", () => {
  const packs = chinesePagePacks("coding");
  const restore = installPageClientText("zh", packs);
  try {
    const timeline = createCodingTimeline(codingTimelineWords(pageTextForPacks("zh", packs)), () => null, { canCommitDraft: false });
    const footer = {
      className: "coding-run-footer",
      dataset: {} as Record<string, string>,
      innerHTML: "",
      firstElementChild: null,
      querySelector() { return null; },
    };
    const block = {
      lastElementChild: footer,
      querySelector: () => footer,
      append() {},
    };
    withPagePacks("zh", packs, () => {
      timeline.renderFooter(block as never, {
        ref: { runtime_id: "prologue", session_id: "rt-1", run_id: "r-1" },
        phase: "completed",
        started_at: "2026-12-13T00:00:00.000Z",
        ended_at: "2026-12-13T00:00:05.000Z",
        activity: [{ name: "write", activity_kind: "file-change", state: "completed", target: "src/app.ts", at: "2026-12-13T00:00:02.000Z" }],
        turns: [],
      } as never, 0, true, false);
    });
    assert.match(footer.innerHTML, /data-coding-commit-round="r-1"[^>]*disabled[^>]*aria-disabled="true"/, "commit button is disabled upfront when offerCommitDraft is unavailable");
    assert.match(footer.innerHTML, /Git 面板暂不可用/, "disabled commit button explains why Git handoff is unavailable");
    assert.doesNotMatch(
      readFileSync("plugins/native/coding/dist/client.mjs", "utf8"),
      /offerCommitDraft\s*:\s*\(\)\s*=>\s*Promise\.reject/,
      "production coding workbench bundle must not pass a guaranteed-reject offerCommitDraft stub",
    );
  } finally {
    restore();
  }
});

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
  let sentDelegations = 0;
  let pluginActions = new Map<string, (caller: unknown, input: unknown) => Promise<unknown>>();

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
          const own = pluginActions.get(definition.capability_id);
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
            return [{ runtime_id: "prologue", display_name: "Prologue", capabilities: { "session.create": "supported", "run.start": "supported", "session.message": "supported", mcp: "unsupported" } }];
          }
          if (definition.capability_id === agent.createSession.capability_id) {
            return { runtime_id: "prologue", session_id: `rt-${Math.random()}` };
          }
          if (definition.capability_id === agent.sendPeopleMessage.capability_id) {
            sentDelegations += 1;
            return { message_id: "msg-1", state: "queued" };
          }
          return [];
        },
      } as never,
      ui: { invalidate() {} } as never,
      background: { keep: () => ({ stop() {}, done: Promise.resolve() }), start: () => ({ stop() {}, done: Promise.resolve() }) } as never,
    },
  };

  const contribution = await createCodingPlugin().start(context);
  pluginActions = new Map((contribution.actions ?? []).map(binding => [binding.capability_id, binding.handle as (caller: unknown, input: unknown) => Promise<unknown>]));
  const createSession = contribution.routes!.find(r => r.route_id === "coding.create-session")!;
  const filesRoute = contribution.routes!.find(r => r.route_id === "coding.files")!;
  const selectGoal = contribution.routes!.find(r => r.route_id === "coding.select-goal")!;
  const delegateRoute = contribution.routes!.find(r => r.route_id === "coding.delegate")!;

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

  // 4. C-09: coding.delegate checks beforeWrite AFTER runtimeSession before dispatching sendPeopleMessage.
  let delegateBeforeCalls = 0;
  let createSessionCalls = 0;
  const originalInvoke = context.services!.actions!.invoke;
  (context.services!.actions as { invoke: typeof originalInvoke }).invoke = async (definition, input, control) => {
    if (definition.capability_id === agent.createSession.capability_id) {
      createSessionCalls += 1;
      return { runtime_id: "prologue", session_id: `rt-${createSessionCalls}` } as never;
    }
    return originalInvoke(definition, input, control);
  };
  const revokedBeforeSend = await delegateRoute.handle({
    method: "POST", pathname: `/sessions/${sessionId}/delegations`, params: { sessionId }, query: {}, body: { task: "委派任务" }, actor_id: "user-1",
    execution: {
      beforeEffect: async () => {
        delegateBeforeCalls += 1;
        // Let runtimeSession(target) finish (2nd create-session), then revoke right before sendPeopleMessage.
        if (createSessionCalls >= 2) throw new ActionError("actions.forbidden", "revoked before dispatch", { text_key: "" });
      },
      assert_authority_current: () => {},
    },
  } as never);
  assert.equal(revokedBeforeSend.status, 403, "delegation revoked after runtimeSession fails closed");
  assert.equal(sentDelegations, 0, "sendPeopleMessage never dispatched after post-await revocation");
  assert.ok(delegateBeforeCalls >= 2);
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
  let pluginActions = new Map<string, (caller: unknown, input: unknown) => Promise<unknown>>();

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
          const own = pluginActions.get(definition.capability_id);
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
              return [{ runtime_id: "prologue", display_name: "Prologue", capabilities: { "session.create": "supported", "run.start": "supported", "session.message": "supported", mcp: "unsupported" } }];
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
  pluginActions = new Map((contribution.actions ?? []).map(binding => [binding.capability_id, binding.handle as (caller: unknown, input: unknown) => Promise<unknown>]));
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
