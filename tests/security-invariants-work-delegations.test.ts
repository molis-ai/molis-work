import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createPermissionService, memoryPermissionDatabase } from "@molis-ai/molis-work-service-permissions";
import { WorkDelegationStore, createPrologueNodeAdapter, workDelegationKey } from "@molis-ai/molis-work-service-agent-host";
import { actionDelegationMatches, delegationScopesNarrow, type WorkDelegationStorage } from "@molis-ai/molis-work-service-agent-host/testing";
import type { AgentActionDelegationScope, AgentDelegationState, AgentDelegationSubject, AgentDelegationTargetOwner } from "@molis-ai/molis-work-contracts/services/agent-host";
import { sameProjectBoards } from "./fixtures/board-permission.js";

const subject: AgentDelegationSubject = { kind: "work", actor_id: "person", project_id: "project",
  executor: { plugin_id: "executor", install_id: "install", installation_generation: "generation-1", role_id: "assistant" }, work: { owner_id: "work-owner", id: "work-1" } };
const ongoing: AgentDelegationSubject = { kind: "ongoing", actor_id: subject.actor_id, project_id: subject.project_id, executor: subject.executor };
const control = { beforeEffect: () => {}, assertCurrent: () => {} };
const owner: AgentDelegationTargetOwner = { provider_id: "documents", installation_generation: "documents-1", kind: "document" };
const folderOwner: AgentDelegationTargetOwner = { ...owner, kind: "folder" };
const scope: AgentActionDelegationScope = { kind: "action-objects", action: { capability_id: "notes.update", provider_id: "notes" }, operations: [
  { key: "move", targets: { document: { owner, ids: ["a"] }, folder: { owner: folderOwner, ids: ["f1"] } } },
  { key: "move", targets: { document: { owner, ids: ["b"] }, folder: { owner: folderOwner, ids: ["f2"] } } },
] };
const grant = (expected_version = 0) => ({ expected_version, mode: "automatic" as const, scopes: [scope], expires_at: null });
const change = (state: AgentDelegationState) => {
  const current = state.selections.find(row => row.id === state.selection_id)!;
  return { expected_version: state.storage_version, id: current.id, revision: current.revision };
};
const deferred = () => { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; };

/** Faults straddle the actual owner's read/CAS/control boundaries; matching and lifecycle code are production exports. */
function fixture(now: () => number = () => Date.parse("2026-11-13T12:00:00.000Z")) {
  const records = new Map<string, { version: number; value: unknown }>();
  const faults: { beforeCommit?: () => Promise<void>; afterCommit?: () => void | Promise<void>; beforeRead?: () => Promise<void>; beforeList?: () => Promise<void> } = {};
  const calls = { list: 0, read: 0, write: 0 };
  const memory = memoryPermissionDatabase();
  const permissions = createPermissionService({ database: memory.database, host: { enabled: () => true, holdsPermission: () => true, pathFloor: () => undefined } });
  const storage: WorkDelegationStorage = {
    async read(id) { await faults.beforeRead?.(); calls.read++; return structuredClone(records.get(id)?.value); },
    async list() { await faults.beforeList?.(); calls.list++; return [...records.keys()]; },
    async compareAndSet(id, expected, value, authority) {
      await faults.beforeCommit?.(); await authority.beforeEffect(); authority.assertCurrent();
      if ((records.get(id)?.version ?? 0) !== expected) throw new Error("storage CAS conflict");
      const next = value as AgentDelegationState;
      const current = next.selection_id ? next.selections.find(row => row.id === next.selection_id) : undefined;
      const automatic = next.lifecycle === "open" && current?.mode === "automatic" && current.revoked_at === null && current.scopes.length > 0;
      const scope = next.subject.project_id === null ? { kind: "home" as const } : { kind: "partition" as const, partitionId: next.subject.project_id };
      const subjectKey = subjectKeyOf({ kind: "plugin", pluginUuid: next.subject.executor.plugin_id as PluginUuid });
      await permissions.recordGrant(
        { principal: { kind: "human", entry: "workbench" }, project_id: next.subject.project_id },
        { scope, subjectKey, capability: `delegation:${id}`, effect: automatic ? "allow" : "deny", origin: automatic ? "action_as_grant" : "explicit_grant", source: "approval_card", coverage: { state: value } },
      );
      calls.write++; records.set(id, { version: expected + 1, value: structuredClone(value) }); await faults.afterCommit?.();
    },
  };
  return { store: new WorkDelegationStore(storage, now, permissions), restart: () => new WorkDelegationStore(storage, now, permissions), records, faults, calls };
}

test("APR-07/08: complete target rows match without combining separate object/folder grants", () => {
  const call = { ...scope, operations: [{ key: "move", targets: { document: "a", folder: "f1" } }], target_owners: { document: owner, folder: folderOwner } };
  assert.equal(actionDelegationMatches(scope, call), true);
  assert.equal(actionDelegationMatches(scope, { ...call, operations: [{ key: "move", targets: { document: "a", folder: "f2" } }] }), false);
  assert.equal(actionDelegationMatches(scope, { ...call, operations: [...call.operations, { key: "delete", targets: { document: "a" } }] }), false);
  // Decision 70 / P3b: grants survive reinstall/generation changes; only real action/provider/owner identity gates match.
  assert.equal(actionDelegationMatches(scope, { ...call, target_owners: { document: { ...owner, installation_generation: "replacement" }, folder: folderOwner } }), true);
  assert.equal(actionDelegationMatches(scope, { ...call, action: { ...call.action, provider_id: "other" } }), false);
  assert.equal(actionDelegationMatches(scope, { ...call, target_owners: { document: { ...owner, provider_id: "other-owner" }, folder: folderOwner } }), false);
  assert.equal(actionDelegationMatches(scope, { ...call, target_owners: { document: owner } }), false);
  assert.equal(delegationScopesNarrow([scope], [{ ...scope, operations: [scope.operations[0]!] }]), true);
  const crossed = { ...scope, operations: [{ key: "move", targets: { document: { owner, ids: ["a"] }, folder: { owner: folderOwner, ids: ["f2"] } } }] };
  assert.equal(delegationScopesNarrow([scope], [crossed]), false);
  assert.equal(delegationScopesNarrow([scope], [{ ...scope, operations: [{ key: "move", targets: { document: { owner, ids: ["a"] } } }] }]), false);
  assert.equal(delegationScopesNarrow([scope], [{ ...scope, operations: [{ key: "move", targets: { document: { owner, ids: ["*"] }, folder: { owner: folderOwner, ids: ["f1"] } } }] }]), false);
});

test("APR-11/13: current work chooses one source, stronger modes survive revoke and restart, and grants stay permanent by default", async () => {
  let now = Date.parse("2026-11-13T12:00:00.000Z");
  const f = fixture(() => now), work = await f.store.ensureWork(subject, control);
  assert.equal((await f.store.permission(subject)).mode, "original");
  const persistent = await f.store.grant(ongoing, grant(), control);
  assert.equal((await f.store.permission(subject)).automatic?.selection.id, persistent.selection_id);
  const selected = await f.store.grant(subject, { ...grant(work.storage_version), scopes: [{ ...scope, operations: [scope.operations[1]!] }] }, control);
  assert.equal((await f.store.permission(subject)).automatic?.selection.id, selected.selection_id);
  assert.deepEqual((await f.store.permission(subject)).automatic?.selection.scopes, selected.selections.at(-1)!.scopes);
  const restricted = await f.store.narrow(ongoing, change(persistent), { mode: "read-only", scopes: [], expires_at: null }, control);
  assert.equal((await f.store.permission(subject)).mode, "read-only");
  await f.store.grant(ongoing, grant(restricted.storage_version), control);
  const revoked = await f.store.revoke(subject, change(selected), control);
  assert.equal((await f.store.permission(subject)).mode, "confirm");
  assert.equal((await f.restart().permission(subject)).mode, "confirm", "no fallback to ongoing after restart");
  // Decision 70 / P3b: permanent by default — even if a legacy caller passes an expires_at string, it is stored as null and never auto-expires.
  const renewed = await f.store.grant(subject, { ...grant(revoked.storage_version), expires_at: "2026-11-13T13:00:00.000Z" }, control);
  assert.notEqual(renewed.selection_id, revoked.selection_id);
  assert.equal(renewed.selections.at(-1)!.supersedes, revoked.selection_id);
  assert.equal(renewed.selections.at(-1)!.expires_at, null);
  now = Date.parse("2026-11-14T13:00:00.000Z");
  assert.equal((await f.store.permission(subject)).mode, "automatic");
  f.store.assertCurrent(subject, renewed.epoch, change(renewed));
});

test("H1/APR-11: stale or widened narrowing cannot restore a removed row, while stale strict narrowing succeeds and grant retains CAS; reinstall keeps stable delegation key", async () => {
  const f = fixture(), original = await f.store.grant(subject, grant(), control);
  const fewer = [{ ...scope, operations: [scope.operations[0]!] }];
  const narrow = await f.store.narrow(subject, change(original), { mode: "automatic", scopes: fewer, expires_at: null }, control);
  // Stale grant MUST still be refused (whitelisted permission-grant CAS, Decision 88 / P1-06).
  await assert.rejects(f.store.grant(subject, grant(0), control), { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.grant-changed" });
  // Stale narrowing cannot widen or restore a removed row (`delegationScopesNarrow` checks against live state).
  await assert.rejects(f.store.narrow(subject, change(original), { mode: "automatic", scopes: [scope], expires_at: null }, control), { code: "agent.delegation_invalid", text_key: "workbench.agent-host.error.grant-narrow-only" });
  await assert.rejects(f.store.narrow(subject, change(narrow), { mode: "automatic", scopes: [scope], expires_at: null }, control), { code: "agent.delegation_invalid", text_key: "workbench.agent-host.error.grant-narrow-only" });
  // Stale strict narrowing (tightening mode/scopes) succeeds without being bounced by stale storage_version (P1-06).
  const confirm = await f.store.narrow(subject, change(original), { mode: "confirm", scopes: fewer, expires_at: null }, control);
  await assert.rejects(f.store.narrow(subject, change(confirm), { mode: "automatic", scopes: fewer, expires_at: null }, control), { code: "agent.delegation_invalid", text_key: "workbench.agent-host.error.grant-narrow-only" });
  assert.equal(f.calls.write, 3, "all refused mutations leave persisted state unchanged");
  assert.equal((await f.restart().permission(subject)).mode, "confirm");
  // Decision 70 / P3b: reinstalling the same executor plugin (new installation_generation) keeps the same delegation identity;
  // a different plugin_id remains isolated (C-11).
  const reinstalled = { ...subject, executor: { ...subject.executor, installation_generation: "new-install" } };
  assert.equal((await f.restart().read(reinstalled))?.selection_id, confirm.selection_id);
  const otherPlugin = { ...subject, executor: { ...subject.executor, plugin_id: "other-executor" } };
  assert.equal(await f.restart().read(otherPlugin), undefined, "another plugin is a distinct subject, never inheriting grants");
});

test("APR-11: stopping races a first grant before the final CAS and persists a tombstone instead", async () => {
  const f = fixture(); await f.store.read(subject);
  const entered = deferred(), resume = deferred();
  f.faults.beforeCommit = async () => { f.faults.beforeCommit = undefined; entered.resolve(); await resume.promise; };
  const saving = f.store.grant(subject, grant(), control);
  const refused = assert.rejects(saving, { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.work-ending" });
  await entered.promise;
  const ending = f.store.beginEnd(subject, null, "stopped", control);
  resume.resolve(); await refused;
  const stopped = await ending;
  assert.equal(stopped.lifecycle, "ending"); assert.equal(stopped.selections.length, 0); assert.equal(f.calls.write, 1);
  await assert.rejects(f.restart().ensureWork(subject, control), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
  await assert.rejects(f.store.reopen(subject, grant(stopped.storage_version), control), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-reopen" });
  const ended = await f.store.finishEnd(subject, stopped.epoch, control);
  const reopened = await f.store.reopen(subject, grant(ended.storage_version), control);
  assert.notEqual(reopened.epoch, ended.epoch);
  await assert.rejects(f.store.beginEnd(subject, ended.epoch, "late old stop", control), { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.work-changed", message: /epoch/ });
  f.store.assertCurrent(subject, reopened.epoch, change(reopened));
  assert.equal((await f.restart().permission(subject)).automatic?.selection.id, reopened.selection_id);
});

test("APR-11: a held work lifetime survives a selection revoke but ends with the work and stays ended across restart", async () => {
  const f = fixture(), saved = await f.store.grant(subject, grant(), control);
  const held = await f.store.holdWorkLifetime(subject);
  const revoked = await f.store.revoke(subject, change(saved), control);
  held();
  assert.equal((await f.store.permission(subject)).mode, "confirm");
  const ending = await f.store.beginEnd(subject, revoked.epoch, "stopped", control);
  await f.store.finishEnd(subject, ending.epoch, control);
  assert.throws(held, { code: "agent.delegation_ended" });
  await assert.rejects(f.restart().holdWorkLifetime(subject), { code: "agent.delegation_ended" });
});

test("APR-11: revoke invalidates synchronously and waits for original cancellation acknowledgement", async () => {
  const f = fixture(), saved = await f.store.grant(subject, grant(), control), cancelled = deferred(), entered = deferred();
  f.store.subscribe(() => { entered.resolve(); return { settle: () => cancelled.promise }; });
  let completed = false;
  const revoking = f.store.revoke(subject, change(saved), control).then(result => { completed = true; return result; });
  await entered.promise;
  assert.throws(() => f.store.assertCurrent(subject, saved.epoch, change(saved)), { code: "agent.delegation_changed" });
  assert.equal(completed, false); cancelled.resolve();
  const revoked = await revoking;
  assert.equal(revoked.selections.at(-1)!.revoked_at, "2026-11-13T12:00:00.000Z");
  assert.equal((await f.restart().permission(subject)).mode, "confirm");
});

test("APR-07/11: exact arguments reject noncanonical JSON; storage corruption and uncertain writes cannot create permissive defaults", async () => {
  const f = fixture();
  for (const input_json of ['{"x":1,"x":2}', '{ "x":1}', '{"x":1e999}', "undefined"]) {
    await assert.rejects(f.store.grant(subject, { ...grant(), scopes: [{ kind: "command-exact", workspace_id: "ws", workspace_path: "/workspace", input_json }] }, control), { code: "agent.delegation_invalid", text_key: "workbench.agent-host.error.grant-invalid" });
  }
  f.faults.afterCommit = () => { throw new Error("acknowledgement lost"); };
  const saved = await f.store.grant(subject, grant(), control);
  assert.equal(saved.storage_version, 1); assert.equal(f.calls.write, 1);
  f.faults.afterCommit = undefined;
  f.faults.beforeCommit = async () => { throw new Error("disk refused"); };
  await assert.rejects(f.store.revoke(subject, change(saved), control), /disk refused/);
  assert.throws(() => f.store.assertCurrent(subject, saved.epoch, change(saved)), { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.grant-reduced" });
  assert.equal(f.calls.write, 1);
  f.records.set(workDelegationKey(subject), { version: 1, value: { schema: 1, subject, mode: "automatic" } });
  await assert.rejects(f.restart().read(subject), { code: "agent.delegation_unreadable", text_key: "workbench.agent-host.error.grant-unreadable" });
  await assert.rejects(f.restart().permission(subject), { code: "agent.delegation_unreadable", text_key: "workbench.agent-host.error.grant-unreadable" });
});

test("H1: management lists stored owner facts once, and closing never leaves a usable cached permission", async () => {
  const f = fixture(), saved = await f.store.grant(subject, grant(), control);
  await f.store.grant(ongoing, grant(), control);
  const list = await f.store.list(); assert.equal(list.length, 2); assert.equal(f.calls.list, 1);
  assert.equal(list.find(row => row.subject.kind === "work")?.selection_id, saved.selection_id);
  await f.store.close();
  assert.throws(() => f.store.assertCurrent(subject, saved.epoch), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
  await assert.rejects(f.store.read(subject), { code: "agent.delegation_ended", text_key: "common.error.forbidden" });
});

test("APR-11: original and automatic permission guards include an absent or stricter ongoing choice", async () => {
  const f = fixture(), initial = await f.store.ensureWork(subject, control);
  const original = await f.store.permission(subject); original.assertCurrent();
  const current = await f.store.grant(subject, grant(initial.storage_version), control);
  assert.throws(() => original.assertCurrent(), { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.grant-selection-changed" });
  const automatic = await f.store.permission(subject); automatic.assertCurrent();
  await f.store.grant(ongoing, { ...grant(), mode: "read-only", scopes: [] }, control);
  assert.throws(() => automatic.assertCurrent(), { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.grant-selection-changed" });
  assert.equal((await f.store.permission(subject)).mode, "read-only");
  f.store.assertCurrent(subject, current.epoch, change(current));
  assert.equal((await f.store.read(subject))?.selection_id, current.selection_id, "the source still exists, but cannot override the separate ongoing limit");
});

test("APR-08/H1: a revoked or asynchronous management authority cannot invalidate or cancel another Run", async () => {
  const f = fixture(), saved = await f.store.grant(subject, grant(), control), permit = await f.store.permission(subject);
  let invalidations = 0; f.store.subscribe(() => { invalidations++; });
  const denied = { beforeEffect: async () => { throw new Error("caller revoked"); }, assertCurrent: () => {} };
  await assert.rejects(f.store.revoke(subject, change(saved), denied), /caller revoked/);
  const stale = { beforeEffect: () => {}, assertCurrent: () => { throw new Error("caller changed"); } };
  await assert.rejects(f.store.revoke(subject, change(saved), stale), /caller changed/);
  assert.throws(() => f.store.beginEnd(subject, saved.epoch, "stop", stale), /caller changed/);
  const asynchronous = { beforeEffect: () => {}, assertCurrent: async () => {} };
  await assert.rejects(f.store.revoke(subject, change(saved), asynchronous), { code: "actions.async_required", message: /synchronous/ });
  assert.equal(invalidations, 0); assert.equal(f.calls.write, 1); permit.assertCurrent();
  const empty = fixture(); await empty.store.read(subject);
  await assert.rejects(empty.store.beginEnd(subject, "not-an-epoch", "stop", control), { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.work-changed", message: /epoch/ });
  await empty.store.ensureWork(subject, control);
});

test("APR-11: unreadable CAS acknowledgement recovers in process without reviving the old permission closure", async () => {
  const f = fixture(), initial = await f.store.ensureWork(subject, control), old = await f.store.permission(subject);
  f.faults.afterCommit = () => {
    f.faults.afterCommit = undefined;
    f.faults.beforeRead = async () => { throw new Error("temporary read failure"); };
    throw new Error("acknowledgement lost");
  };
  await assert.rejects(f.store.grant(subject, grant(initial.storage_version), control), /temporary read failure/);
  assert.throws(() => old.assertCurrent(), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
  f.faults.beforeRead = undefined;
  const actual = await f.store.read(subject); assert.equal(actual?.storage_version, 2);
  assert.equal((await f.store.permission(subject)).mode, "automatic");
  assert.throws(() => old.assertCurrent(), { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.grant-selection-changed" });
  assert.equal(f.calls.write, 2, "recovery reads the same submission and never grants again");
});

test("APR-11/H1: failed original cancellation can reenter the owner and retry without another mutation", async () => {
  const f = fixture(), saved = await f.store.grant(subject, grant(), control);
  let attempts = 0;
  f.store.subscribe(() => ({ settle: async () => {
    assert.equal((await f.store.read(subject))?.selection_id, saved.selection_id);
    if (++attempts === 1) throw new Error("original cancellation acknowledgement lost");
  } }));
  await assert.rejects(f.store.revoke(subject, change(saved), control), { code: "agent.delegation_cancellation_pending", text_key: "workbench.agent-host.error.stop-unconfirmed" });
  assert.equal(f.store.cancellationPending(subject), true);
  assert.equal((await f.store.permission(subject)).mode, "confirm");
  await assert.rejects(f.store.revoke(subject, change(saved), control), { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.grant-revoked" });
  assert.equal(attempts, 1, "a stale request does not retry another request's original cancellation");
  const settled = await f.store.settle(subject);
  assert.equal(f.store.cancellationPending(subject), false); assert.equal(attempts, 2);
  assert.equal(settled?.storage_version, 2); assert.equal(f.calls.write, 2);
});

test("H1/APR-11: list reads serialize with CAS and are drained before owner close", async () => {
  const f = fixture(), saved = await f.store.grant(subject, grant(), control), reading = deferred(), resume = deferred();
  f.faults.beforeRead = async () => { f.faults.beforeRead = undefined; reading.resolve(); await resume.promise; };
  const listing = f.store.list(); await reading.promise;
  const revoking = f.store.revoke(subject, change(saved), control);
  assert.equal(f.calls.write, 1); resume.resolve();
  assert.equal((await listing)[0]!.storage_version, 1); assert.equal((await revoking).storage_version, 2);
  const again = deferred(), finish = deferred();
  f.faults.beforeRead = async () => { again.resolve(); await finish.promise; };
  const late = f.store.list(), refused = assert.rejects(late, { code: "agent.delegation_unreadable", text_key: "common.error.unavailable" }); await again.promise;
  let closed = false; const closing = f.store.close().then(() => { closed = true; });
  await Promise.resolve(); assert.equal(closed, false); finish.resolve(); await refused; await closing;
  assert.equal(closed, true);
});

test("APR-11: an already-ended stop cannot fence a committed reopen whose acknowledgement is late", async () => {
  const f = fixture(), initial = await f.store.ensureWork(subject, control);
  const ending = await f.store.beginEnd(subject, initial.epoch, "  archived  ", control);
  assert.equal(ending.ended_reason, "archived");
  const ended = await f.store.finishEnd(subject, initial.epoch, control), committed = deferred(), resume = deferred();
  f.faults.afterCommit = async () => { f.faults.afterCommit = undefined; committed.resolve(); await resume.promise; };
  const reopening = f.store.reopen(subject, grant(ended.storage_version), control); await committed.promise;
  assert.equal((await f.store.beginEnd(subject, ended.epoch, "old stop retry", control)).lifecycle, "ended");
  resume.resolve(); const reopened = await reopening;
  assert.notEqual(reopened.epoch, ended.epoch); (await f.store.permission(subject)).assertCurrent();
  const row = f.records.get(workDelegationKey(subject))!;
  f.records.set(workDelegationKey(subject), { ...row, value: { ...reopened, schema: 1, submission_id: "damaged", lifecycle: ["ending"] } });
  await assert.rejects(f.restart().read(subject), { code: "agent.delegation_unreadable", text_key: "workbench.agent-host.error.grant-unreadable" });
});

test("S-stopped-work-reopen a work the person stopped opens again as it stood right before the stop, for new rounds alone, also after a restart", async () => {
  const f = fixture(), before = await f.store.grant(subject, grant(), control), old = await f.store.permission(subject);
  const stop = async (store: WorkDelegationStore) => { const { epoch } = (await store.read(subject))!; await store.beginEnd(subject, epoch, "stopped", control); return store.finishEnd(subject, epoch, control); };
  const stopped = await stop(f.store);
  assert.deepEqual([stopped.lifecycle, stopped.selections.at(-1)!.mode, "resumable" in stopped], ["ended", "confirm", false], "while it is stopped nothing of it stands, and what it had is nobody's to read");
  const store = f.restart();
  await assert.rejects(store.permission(subject), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
  const again = (await store.resumeStopped(subject, control))!, current = again.selections.find(row => row.id === again.selection_id)!;
  assert.deepEqual([again.lifecycle, again.ended_at, again.ended_reason, current.id, current.mode, current.scopes, current.revoked_at], ["open", null, null, before.selection_id, "automatic", [scope], null]);
  assert.equal((await store.permission(subject)).automatic?.selection.id, before.selection_id);
  // Only a new round goes on: what was at work under the old lifetime stays refused.
  assert.notEqual(again.epoch, before.epoch);
  assert.throws(() => store.assertCurrent(subject, before.epoch), { code: "agent.delegation_changed" });
  assert.throws(() => old.assertCurrent(), { code: "agent.delegation_ended" });
  // One already open is left as it is.
  const writes = f.calls.write;
  assert.equal((await store.resumeStopped(subject, control))!.storage_version, again.storage_version);
  assert.equal(f.calls.write, writes);
});

test("S-stopped-work-reopen what the person took back or narrowed before the stop stays so, and a work without a choice gets none", async () => {
  const end = async (store: WorkDelegationStore) => { const { epoch } = (await store.read(subject))!; await store.beginEnd(subject, epoch, "stopped", control); await store.finishEnd(subject, epoch, control); };
  const revoked = fixture(), given = await revoked.store.grant(subject, grant(), control);
  await revoked.store.grant(ongoing, grant(), control);
  await revoked.store.revoke(subject, change(given), control);
  await end(revoked.store);
  await revoked.store.resumeStopped(subject, control);
  assert.equal((await revoked.store.permission(subject)).mode, "confirm", "nor does a standing permission take its place");
  const narrowed = fixture(), wide = await narrowed.store.grant(subject, grant(), control), fewer = [{ ...scope, operations: [scope.operations[0]!] }];
  await narrowed.store.narrow(subject, change(wide), { mode: "automatic", scopes: fewer, expires_at: null }, control);
  await end(narrowed.store);
  await narrowed.store.resumeStopped(subject, control);
  assert.deepEqual((await narrowed.store.permission(subject)).automatic?.selection.scopes, fewer);
  const bare = fixture();
  await bare.store.ensureWork(subject, control); await end(bare.store); await bare.store.resumeStopped(subject, control);
  assert.equal((await bare.store.permission(subject)).mode, "original");
  // Taken back at the permission service itself while the work was open: the same.
  const direct = fixture(), open = await direct.store.grant(subject, grant(), control), key = workDelegationKey(subject), kept = direct.records.get(key)!;
  direct.records.set(key, { version: kept.version + 1, value: { ...(kept.value as object), storage_version: kept.version + 1, selections: open.selections.map(row => ({ ...row, revoked_at: "2026-11-13T11:00:00.000Z" })) } });
  const store = direct.restart(); await end(store); await store.resumeStopped(subject, control);
  assert.equal((await store.permission(subject)).mode, "confirm");
});

test("S-stopped-work-reopen a work that is still stopping, or that ended or ends any other way, stays closed to it", async () => {
  const refused = { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" };
  const f = fixture(), { epoch } = await f.store.grant(subject, grant(), control);
  let settled = false;
  f.store.subscribe(() => ({ settle: async () => { if (!settled) throw new Error("still running"); } }));
  await assert.rejects(f.store.beginEnd(subject, epoch, "stopped", control), { code: "agent.delegation_cancellation_pending" });
  await assert.rejects(f.store.resumeStopped(subject, control), refused, "its rounds have not stopped yet");
  settled = true;
  await f.store.finishEnd(subject, epoch, control);
  assert.equal(await f.store.mayResume(subject), true);
  // Archived after the stop, it still says that the person stopped it, and the way back is gone. Deleted, it is a deleted one.
  for (const [reason, says] of [["archived", "stopped"], ["deleted", "deleted"]] as const) {
    await f.store.beginEnd(subject, epoch, reason, control);
    await assert.rejects(f.store.resumeStopped(subject, control), refused);
    assert.deepEqual([(await f.store.finishEnd(subject, epoch, control)).ended_reason, await f.store.mayResume(subject)], [says, false]);
    await assert.rejects(f.store.resumeStopped(subject, control), refused, reason);
    await assert.rejects(f.restart().resumeStopped(subject, control), refused, reason);
  }
  assert.equal((await f.store.beginEnd(subject, epoch, "stopped", control)).ended_reason, "deleted", "a late stop opens no way back");
  for (const reason of ["archived", "deleted", "taken-back", "executor-changed"]) {
    const other = fixture(), given = await other.store.grant(subject, grant(), control);
    await other.store.beginEnd(subject, given.epoch, reason, control); await other.store.finishEnd(subject, given.epoch, control);
    await assert.rejects(other.store.resumeStopped(subject, control), refused, reason);
  }
  // Nothing is opened for a caller whose own authority is gone by the write.
  const late = fixture(), open = await late.store.ensureWork(subject, control);
  await late.store.beginEnd(subject, open.epoch, "stopped", control); await late.store.finishEnd(subject, open.epoch, control);
  await assert.rejects(late.store.resumeStopped(subject, { beforeEffect: () => {}, assertCurrent: () => { throw new Error("signed out"); } }), /signed out/);
  assert.equal((await late.restart().read(subject))?.lifecycle, "ended");
});

test("APR-08: management authority and original Run invalidation share the same synchronous segment", async () => {
  const f = fixture(), saved = await f.store.grant(subject, grant(), control);
  let current = true, checks = 0, stops = 0; const seen: boolean[] = [];
  f.store.subscribe(() => { seen.push(current); return { settle: async () => { stops++; } }; });
  const authority = { beforeEffect: () => {}, assertCurrent: () => {
    if (!current) throw new Error("caller revoked before commit");
    if (++checks === 1) queueMicrotask(() => { current = false; });
  } };
  await assert.rejects(f.store.revoke(subject, change(saved), authority), /caller revoked/);
  assert.deepEqual(seen, [true]); assert.equal(stops, 0); assert.equal(f.calls.write, 1);
  assert.equal(f.store.cancellationPending(subject), false, "no persisted revocation exists to settle");
});

test("APR-11: permission aggregation refuses a mode change marked while its other record is being read", async () => {
  const f = fixture(), initial = await f.store.ensureWork(subject, control);
  const reading = deferred(), finishRead = deferred(), writing = deferred(), finishWrite = deferred();
  f.faults.beforeRead = async () => { f.faults.beforeRead = undefined; reading.resolve(); await finishRead.promise; };
  const old = f.store.permission(subject), refused = assert.rejects(old, { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.grant-pending" }); await reading.promise;
  f.faults.beforeCommit = async () => { f.faults.beforeCommit = undefined; writing.resolve(); await finishWrite.promise; };
  const narrowing = f.store.grant(subject, { ...grant(initial.storage_version), mode: "read-only", scopes: [] }, control);
  await writing.promise; finishRead.resolve(); await refused;
  finishWrite.resolve(); await narrowing;
  assert.equal((await f.store.permission(subject)).mode, "read-only");
});

test("APR-11: stopping waits for a durable ending barrier and cannot finish before the original cancellation is known", async () => {
  const f = fixture(), initial = await f.store.ensureWork(subject, control);
  let stops = 0, refuse = true;
  f.store.subscribe(() => ({ settle: async () => {
    stops++;
    assert.equal((await f.store.read(subject))?.lifecycle, "ending");
    if (refuse) throw new Error("original stop unknown");
  } }));
  f.faults.beforeCommit = async () => { throw new Error("ending not saved"); };
  await assert.rejects(f.store.beginEnd(subject, initial.epoch, "stopped", control), /ending not saved/);
  assert.equal(stops, 0); assert.equal((await f.restart().read(subject))?.lifecycle, "open");
  assert.equal(f.store.cancellationPending(subject), false);
  f.faults.beforeCommit = undefined;
  await assert.rejects(f.store.beginEnd(subject, initial.epoch, "stopped", control), { code: "agent.delegation_cancellation_pending", text_key: "workbench.agent-host.error.stop-unconfirmed" });
  assert.equal(stops, 1); assert.equal((await f.restart().read(subject))?.lifecycle, "ending");
  await assert.rejects(f.store.finishEnd(subject, initial.epoch, control), { code: "agent.delegation_cancellation_pending", text_key: "workbench.agent-host.error.stop-unconfirmed" });
  assert.equal((await f.restart().read(subject))?.lifecycle, "ending");
  refuse = false;
  const ended = await f.store.finishEnd(subject, initial.epoch, control);
  assert.equal(ended.lifecycle, "ended"); assert.equal(f.store.cancellationPending(subject), false);
});

test("APR-11: closing refuses new stops and recovery before any original cancellation callback", async () => {
  const f = fixture(), initial = await f.store.ensureWork(subject, control), reading = deferred(), resume = deferred();
  let invalidations = 0; f.store.subscribe(() => { invalidations++; });
  f.faults.beforeRead = async () => { reading.resolve(); await resume.promise; };
  const listing = f.store.list(), refused = assert.rejects(listing, { code: "agent.delegation_unreadable", text_key: "common.error.unavailable" }); await reading.promise;
  const closing = f.store.close();
  await assert.rejects(f.store.beginEnd(subject, initial.epoch, "stop", control), { code: "agent.delegation_ended", text_key: "common.error.forbidden" });
  await assert.rejects(f.store.settle(subject), { code: "agent.delegation_ended", text_key: "common.error.forbidden" }); assert.equal(invalidations, 0);
  resume.resolve(); await refused; await closing;
});

test("APR-11: uncertain ending recovers its original cancellation only after the exact durable submission is read", async () => {
  const f = fixture(), initial = await f.store.ensureWork(subject, control); let stops = 0;
  f.store.subscribe(() => ({ settle: async () => { stops++; } }));
  f.faults.afterCommit = () => {
    f.faults.afterCommit = undefined;
    f.faults.beforeRead = async () => { throw new Error("ending unreadable"); };
    throw new Error("ending acknowledgement lost");
  };
  await assert.rejects(f.store.beginEnd(subject, initial.epoch, "stopped", control), /ending unreadable/);
  assert.equal(stops, 0); assert.equal(f.store.cancellationPending(subject), false);
  f.faults.beforeRead = undefined;
  assert.equal((await f.store.settle(subject))?.lifecycle, "ending");
  assert.equal(f.store.cancellationPending(subject), false); assert.equal(stops, 1);
  assert.equal((await f.store.finishEnd(subject, initial.epoch, control)).lifecycle, "ended");
  assert.equal(stops, 1); assert.equal(f.calls.write, 3);
});

test("APR-11: a failed ending cannot attach its stop to a different unknown grant submission", async () => {
  const f = fixture(), initial = await f.store.ensureWork(subject, control), settled: string[] = [];
  f.store.subscribe(change => ({ settle: async () => { settled.push(change.reason); } }));
  f.faults.afterCommit = () => {
    f.faults.afterCommit = undefined;
    f.faults.beforeRead = async () => { throw new Error("grant unreadable"); };
    throw new Error("grant acknowledgement lost");
  };
  await assert.rejects(f.store.grant(subject, grant(initial.storage_version), control), /grant unreadable/);
  await assert.rejects(f.store.beginEnd(subject, initial.epoch, "stop", {
    beforeEffect: async () => { throw new Error("stop entry no longer current"); }, assertCurrent: () => {},
  }), /stop entry no longer current/);
  f.faults.beforeRead = undefined;
  assert.equal((await f.store.settle(subject))?.lifecycle, "open");
  assert.deepEqual(settled, ["selection"], "only the grant's actual CAS owns a recoverable cancellation");
  assert.equal(f.calls.write, 2, "an ending barrier never committed");
  await assert.rejects(f.store.permission(subject), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
});

test("C-09: the production delegation transaction rechecks the caller, the work ending, and the persisted revision", async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), "delegation-commit-"));
  const memory = memoryPermissionDatabase();
  const options = { database: memory.database, host: { enabled: () => true, holdsPermission: () => true, pathFloor: () => undefined } };
  const permissions = createPermissionService(options);
  const adapter = await createPrologueNodeAdapter({ permissions, boardPermission: sameProjectBoards, app: { appId: "molis.delegation.test", appVersion: "1.0.0" }, storageRoot, modelConfiguration: async () => null });
  t.after(async () => { await adapter.close(); memory.close(); await rm(storageRoot, { recursive: true, force: true }); });
  const store = adapter.delegations, human = { principal: { kind: "human", entry: "workbench" }, project_id: "project" } as const;
  const rows = () => permissions.listGrantsSync({ capabilityPrefix: "delegation:" });
  const write = permissions.recordGrant;
  let pause: (() => Promise<void>) | undefined;
  t.mock.method(permissions, "recordGrant", async (...args: Parameters<typeof write>) => {
    const wait = pause; pause = undefined;
    await wait?.();
    return write(...args);
  });
  const hold = () => {
    const entered = deferred(), release = deferred();
    pause = () => { entered.resolve(); return release.promise; };
    return { entered: entered.promise, release: release.resolve };
  };
  const cancelled = new AbortController(), first = hold();
  const initial = store.grant(subject, grant(), { beforeEffect: control.beforeEffect, assertCurrent: () => cancelled.signal.throwIfAborted() });
  await Promise.race([first.entered, initial.then(() => assert.fail("grant bypassed the commit guard"))]);
  cancelled.abort(new Error("caller stopped")); first.release();
  await assert.rejects(initial, /caller stopped/);
  assert.deepEqual(rows(), []);

  const accepted = await store.grant(subject, grant(), control), second = hold();
  const replacing = store.grant(subject, grant(accepted.storage_version), control);
  await Promise.race([second.entered, replacing.then(() => assert.fail("replacement bypassed the commit guard"))]);
  const independent = createPermissionService(options);
  await independent.revoke(human, rows()[0]!.grantId);
  const tombstone = independent.listGrantsSync({ capabilityPrefix: "delegation:" });
  second.release();
  await assert.rejects(replacing, { code: "agent.delegation_changed" });
  assert.equal(tombstone[0]!.effect, "deny");
  assert.deepEqual(rows(), tombstone);

  const fresh = { ...subject, work: { owner_id: "work-owner", id: "ending" } } as const;
  const third = hold(), starting = store.grant(fresh, grant(), control);
  await Promise.race([third.entered, starting.then(() => assert.fail("grant bypassed the commit guard"))]);
  const ending = store.beginEnd(fresh, null, "stopped", control);
  third.release();
  await assert.rejects(starting, { code: "agent.delegation_ended" });
  assert.deepEqual((await ending).selections, []);
  assert.ok(rows().every(row => row.effect === "deny"));
});

test("APR-11/ASC-51/P3b: work delegations converge onto UnifiedPermissionService with zero parallel NodeStorage ledger and immediate C-09 revocation", async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), "delegation-node-"));
  const memory = memoryPermissionDatabase();
  let pluginEnabled = true;
  const permissions = createPermissionService({
    database: memory.database,
    host: { enabled: () => pluginEnabled, holdsPermission: () => false, pathFloor: () => undefined },
  });
  const options = { permissions, boardPermission: sameProjectBoards, app: { appId: "molis.delegation.test", appVersion: "1.0.0" }, storageRoot, modelConfiguration: async () => null };
  let adapter = await createPrologueNodeAdapter(options);
  t.after(async () => {
    await adapter.close();
    memory.close();
    await rm(storageRoot, { recursive: true, force: true });
  });
  const nodeSubject: AgentDelegationSubject = {
    kind: "work",
    actor_id: "test-person",
    project_id: "project",
    executor: { plugin_id: builtinPluginUuid("coding"), install_id: "original-install", installation_generation: "original-generation", role_id: "coding" },
    work: { owner_id: "coding", id: "original-session" },
  };
  const original = await adapter.delegations.grant(nodeSubject, {
    expected_version: 0,
    mode: "automatic",
    expires_at: null,
    scopes: [{ kind: "command-exact", workspace_id: "workspace", workspace_path: "/private/test-workspace", input_json: '{"args":["--check"],"command":"work-secret-command"}' }],
  }, control);
  await adapter.close();
  adapter = await createPrologueNodeAdapter(options);
  const restored = await adapter.delegations.permission(nodeSubject);
  assert.equal(restored.mode, "automatic");
  assert.equal(restored.automatic?.selection.id, original.selection_id);
  assert.equal(restored.automatic?.state.epoch, original.epoch);
  const rows = await adapter.delegations.list();
  assert.equal(rows.length, 1);

  // Zero parallel `molis-work-delegation-*` ledger in Prologue SDK records.sqlite: all grants live solely in UnifiedPermissionService.
  const store = new DatabaseSync(join(storageRoot, "records.sqlite"), { readOnly: true });
  const stored = store.prepare("SELECT envelope FROM records WHERE kind LIKE 'molis-work-delegation-%'").all();
  store.close();
  assert.equal(stored.length, 0, "no parallel delegation ledger rows are written to records.sqlite");

  const humanCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: "project", permissions: [] };
  const unifiedGrants = await permissions.listGrants(humanCaller, { capabilityPrefix: "delegation:" });
  assert.equal(unifiedGrants.items.length, 1);
  assert.equal(unifiedGrants.items[0]!.effect, "allow");

  // Disabling the executor plugin (C-09) immediately refuses the cached delegation via permissions.check().
  pluginEnabled = false;
  assert.throws(() => restored.assertCurrent(), { code: "agent.delegation_changed", text_key: "workbench.agent-host.error.grant-revoked" });
  pluginEnabled = true;
  restored.assertCurrent();

  // Direct revocation on UnifiedPermissionService immediately triggers onRevoked / invalidates the active permission (C-09)
  // AND preserves the revoked state in-place as explicit deny (never hard-deleting the record or resetting storage_version to 0).
  let invalidatedByRevoke = false;
  const unsub = adapter.delegations.subscribe(() => { invalidatedByRevoke = true; });
  await permissions.revoke(humanCaller, unifiedGrants.items[0]!.grantId);
  unsub();
  assert.equal(invalidatedByRevoke, true, "direct UnifiedPermissionService revocation notifies delegation subscribers immediately");
  assert.throws(() => restored.assertCurrent(), { code: "agent.delegation_changed" });
  const afterDirectRevoke = await adapter.delegations.read(nodeSubject);
  assert.ok(afterDirectRevoke, "direct permissions.revoke preserves the revoked delegation tombstone");
  assert.equal(afterDirectRevoke.storage_version, original.storage_version + 1);
  assert.equal((await adapter.delegations.permission(nodeSubject)).mode, "confirm");

  // Re-grant (advancing from monotonic storage_version) and verify interrupted ending restores cleanly across restart via UnifiedPermissionService.
  const regranted = await adapter.delegations.grant(nodeSubject, {
    expected_version: afterDirectRevoke.storage_version,
    mode: "automatic",
    expires_at: null,
    scopes: [{ kind: "command-exact", workspace_id: "workspace", workspace_path: "/private/test-workspace", input_json: '{"args":["--check"],"command":"work-secret-command"}' }],
  }, control);
  await adapter.delegations.beginEnd(nodeSubject, regranted.epoch, "archived", control);
  await adapter.close();
  adapter = await createPrologueNodeAdapter(options);
  const interrupted = await adapter.delegations.read(nodeSubject);
  assert.equal(interrupted?.lifecycle, "ending");
  await assert.rejects(adapter.delegations.permission(nodeSubject), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
  await assert.rejects(adapter.delegations.grant(nodeSubject, { expected_version: interrupted!.storage_version, mode: "automatic", scopes: [], expires_at: null }, control), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
  const ended = await adapter.delegations.finishEnd(nodeSubject, regranted.epoch, control);
  assert.equal(ended.lifecycle, "ended");
  await adapter.close();
  adapter = await createPrologueNodeAdapter(options);
  await assert.rejects(adapter.delegations.ensureWork(nodeSubject, control), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
});

test("APR-11/C-12: narrowing a UnifiedPermissionService delegation is atomic in one SQLite transaction; insert failure rolls back intact", async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), "delegation-atomic-"));
  const memory = memoryPermissionDatabase();
  const permissions = createPermissionService({
    database: memory.database,
    host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined },
  });
  const options = { permissions, boardPermission: sameProjectBoards, app: { appId: "molis.delegation.atomic", appVersion: "1.0.0" }, storageRoot, modelConfiguration: async () => null };
  let adapter = await createPrologueNodeAdapter(options);
  t.after(async () => {
    await adapter.close();
    memory.close();
    await rm(storageRoot, { recursive: true, force: true });
  });
  const workSubject: AgentDelegationSubject = {
    kind: "work", actor_id: "test-person", project_id: "project",
    executor: { plugin_id: builtinPluginUuid("coding"), install_id: "install-1", installation_generation: "gen-1", role_id: "coding" },
    work: { owner_id: "coding", id: "atomic-work" },
  };
  const cmdA = { kind: "command-exact" as const, workspace_id: "ws", workspace_path: "/private/ws", input_json: '{"args":["--a"],"command":"cmd"}' };
  const cmdB = { kind: "command-exact" as const, workspace_id: "ws", workspace_path: "/private/ws", input_json: '{"args":["--b"],"command":"cmd"}' };
  const initial = await adapter.delegations.grant(workSubject, { expected_version: 0, mode: "automatic", expires_at: null, scopes: [cmdA, cmdB] }, control);
  assert.equal(initial.storage_version, 1);

  const revoked: string[] = [];
  const off = permissions.onRevoked(event => { revoked.push(event.grantId); });
  t.after(off);

  // Inject a real SQLite BEFORE INSERT failure inside the single supersede+insert transaction.
  memory.database(db => {
    db.exec("CREATE TEMP TRIGGER fail_delegation_insert BEFORE INSERT ON permission_grants BEGIN SELECT RAISE(ABORT, 'simulated insert failure'); END;");
    return undefined;
  });
  await assert.rejects(
    adapter.delegations.narrow(workSubject, change(initial), { mode: "automatic", expires_at: null, scopes: [cmdA] }, control),
    /simulated insert failure/,
  );
  assert.deepEqual(revoked, [], "rolled-back supersede must emit zero onRevoked events");
  memory.database(db => {
    db.exec("DROP TRIGGER fail_delegation_insert;");
    return undefined;
  });

  // Both live adapter and a fresh restart still read the intact prior state (never torn/undefined).
  const intactLive = await adapter.delegations.read(workSubject);
  assert.equal(intactLive?.storage_version, 1);
  assert.equal(intactLive?.selections.find(row => row.id === intactLive.selection_id)?.scopes.length, 2);
  await adapter.close();
  adapter = await createPrologueNodeAdapter(options);
  const intactRestart = await adapter.delegations.read(workSubject);
  assert.equal(intactRestart?.storage_version, 1);
  assert.equal(intactRestart?.selections.find(row => row.id === intactRestart.selection_id)?.scopes.length, 2);

  // Clean retry succeeds atomically in one transaction and emits onRevoked strictly after COMMIT.
  const narrowed = await adapter.delegations.narrow(workSubject, change(intactRestart!), { mode: "automatic", expires_at: null, scopes: [cmdA] }, control);
  assert.equal(narrowed.storage_version, 2);
  assert.equal(narrowed.selections.find(row => row.id === narrowed.selection_id)?.scopes.length, 1);
  assert.equal(revoked.length, 1, "committed supersede emits onRevoked for the replaced allow");
});

test("APR-11/S-work-delegations/C-09: direct permissions.revoke keeps work confirm over active ongoing and never deletes ended tombstones", async t => {
  const storageRoot = await mkdtemp(join(tmpdir(), "delegation-tombstone-"));
  const memory = memoryPermissionDatabase();
  const permissions = createPermissionService({
    database: memory.database,
    host: { enabled: () => true, holdsPermission: () => false, pathFloor: () => undefined },
  });
  const options = { permissions, boardPermission: sameProjectBoards, app: { appId: "molis.delegation.tombstone", appVersion: "1.0.0" }, storageRoot, modelConfiguration: async () => null };
  let adapter = await createPrologueNodeAdapter(options);
  t.after(async () => {
    await adapter.close();
    memory.close();
    await rm(storageRoot, { recursive: true, force: true });
  });
  const executor = { plugin_id: builtinPluginUuid("coding"), install_id: "install-1", installation_generation: "gen-1", role_id: "coding" };
  const ongoingSub: AgentDelegationSubject = { kind: "ongoing", actor_id: "test-person", project_id: "project", executor };
  const workSub: AgentDelegationSubject = { kind: "work", actor_id: "test-person", project_id: "project", executor, work: { owner_id: "coding", id: "work-revoked" } };
  const cmdScope = { kind: "command-exact" as const, workspace_id: "ws", workspace_path: "/private/ws", input_json: '{"args":["--check"],"command":"cmd"}' };
  const humanCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: "project", permissions: [] };

  await adapter.delegations.grant(ongoingSub, { expected_version: 0, mode: "automatic", expires_at: null, scopes: [cmdScope] }, control);
  const workState = await adapter.delegations.grant(workSub, { expected_version: 0, mode: "automatic", expires_at: null, scopes: [cmdScope] }, control);

  const workCap = `delegation:${workDelegationKey(workSub)}`;
  const workGrant = (await permissions.listGrants(humanCaller, { capabilityPrefix: workCap })).items.find(g => g.capability === workCap)!;
  assert.equal(workGrant.effect, "allow");

  // (i) Direct permissions.revoke on work delegation must transition in-place to explicit deny and keep confirm (never fall back to active ongoing!).
  await permissions.revoke(humanCaller, workGrant.grantId);
  const permAfterRevoke = await adapter.delegations.permission(workSub);
  assert.equal(permAfterRevoke.mode, "confirm", "revoked work delegation stays confirm and never falls back to active ongoing automatic");
  assert.equal(permAfterRevoke.automatic, null);

  // Calling permissions.revoke again on the explicit deny row must be a no-op and never delete the confirm tombstone.
  const workDenyGrant = (await permissions.listGrants(humanCaller, { capabilityPrefix: workCap })).items.find(g => g.capability === workCap)!;
  assert.equal(workDenyGrant.effect, "deny");
  await permissions.revoke(humanCaller, workDenyGrant.grantId);
  await adapter.close();
  adapter = await createPrologueNodeAdapter(options);
  assert.equal((await adapter.delegations.permission(workSub)).mode, "confirm", "re-revoking deny tombstone never resurrects ongoing fallback");

  // (ii) Direct permissions.revoke on an ended delegation tombstone must NEVER delete it or allow resurrecting the ended work.
  await adapter.delegations.beginEnd(workSub, workState.epoch, "deleted", control);
  const ended = await adapter.delegations.finishEnd(workSub, workState.epoch, control);
  assert.equal(ended.lifecycle, "ended");
  const endedGrant = (await permissions.listGrants(humanCaller, { capabilityPrefix: workCap })).items.find(g => g.capability === workCap)!;
  assert.equal(endedGrant.effect, "deny");
  await permissions.revoke(humanCaller, endedGrant.grantId);
  await adapter.close();
  adapter = await createPrologueNodeAdapter(options);
  assert.equal((await adapter.delegations.read(workSub))?.lifecycle, "ended", "ended tombstone survives direct permissions.revoke");
  await assert.rejects(adapter.delegations.ensureWork(workSub, control), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
  await assert.rejects(adapter.delegations.permission(workSub), { code: "agent.delegation_ended", text_key: "workbench.agent-host.error.grant-inactive" });
});

test("C-09 a withdrawn subtask caller records no stop and never wakes its parent", async t => {
  const { handbackFixture } = await import("./fixtures/assistant-handback.js");
  const { installHostUiText } = await import("@molis-ai/molis-work-app-local-host");
  installHostUiText();
  let withdrawn = false, refusals = 0;
  const f = await handbackFixture(t, "withdrawn-stop", ["开头"], { assertChildCurrent() {
    if (withdrawn) { refusals++; throw new Error("caller withdrawn"); }
  } });
  const before = await f.nodes(), childId = f.children[0]!.work_id;
  assert.equal(before.find(node => node.parent === "work")?.state, "running");
  withdrawn = true;
  assert.equal((await f.service.control(childId, { kind: "stop" })).work.state, "stopped");
  await f.service.subtaskReports.idle();
  assert.ok(refusals > 0);
  assert.deepEqual(await f.nodes(), before);
  assert.equal(f.rounds().length, 1);
  assert.deepEqual(f.later, []);
});
