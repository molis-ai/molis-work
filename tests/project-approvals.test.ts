import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionCallContext, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { TRUSTED_REVIEW_OWNER_INPUT_SCHEMA, type ProjectApprovalRuleScope, type ProjectTrustedDecision, type TrustedReviewCommand } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { ActionService, withTrustedDecision } from "@molis-ai/molis-work-kernel";
import { defineAction } from "@molis-ai/molis-work-plugin-sdk";
import { approvalRequiresPerson, createPermissionService, projectApprovalReplica, projectApprovalRules, projectReviewDecisions, PERMISSIONS_HOME_TABLES,
  PROJECT_APPROVALS_SCHEMA_SQL, type PermissionHost } from "@molis-ai/molis-work-service-permissions";
import { capability, type EffectClass, type PermissionCaller, type PermissionCheckRequest, type PermissionGrantInput, type PermissionRevokedEvent, type PermissionScope,
  type PermissionSubject, permissionSubjectOf, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { DatabaseSync } from "node:sqlite";
import { PROJECT_ROOT_SCHEMA_SQL } from "@molis-ai/molis-work-module-projects";
import { LocalSqliteStorage, releaseHeldHomeSqlite, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostPermissions, hostBoardPermission, hostEnabledPlugins, hostPermissionAnswers, HOST_CODE_OWNERS, type HostEnabledPlugins } from "@molis-ai/molis-work-app-local-host";

import { PluginRuntime } from "@molis-ai/molis-work-plugin-runtime";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";

const at = "2026-11-14T09:00:00.000Z";
const person = { actor_id: "actual-person", source: { kind: "person", actor_id: "actual-person",
  entry: { source: "web", conversation_ref: "web:approvals", message_ref: "web:click" } } } as const satisfies
  Pick<ProjectTrustedDecision, "actor_id" | "source">;
const original = { kind: "trusted-decision", project_id: "p1", scope: "project", plugin_id: "0420c694-8c8b-4234-8a69-735df17e0c58",
  install_id: "current", installation_generation: "generation-2" } as const;
const request: TrustedReviewCommand = { reference: { owner: original, id: "proposal-choice-1", version: "v4" },
  choice_id: "accept", request_key: "actual-click" };
const frozen = { title: "Only these words", version: 4 };
const coverage = { publisher_signature: "fixture-note-publisher", review: {
  target: { owner: { kind: "plugin", scope: "project", project_id: "p1", plugin_id: original.plugin_id,
    install_id: original.install_id, installation_generation: original.installation_generation, provider_id: "note-provider" },
  subject: { kind: "note", id: "n1" }, version: "4" }, requirements: [],
} } satisfies Pick<ProjectTrustedDecision, "publisher_signature" | "review">;
const current = { beforeEffect: async () => undefined, assertCurrent() {} };

function projectLibrary(t: TestContext) {
  const storage = new LocalSqliteStorage(":memory:");
  t.after(() => storage.close());
  storage.db.exec(PROJECT_ROOT_SCHEMA_SQL + PROJECT_APPROVALS_SCHEMA_SQL);
  storage.db.prepare("INSERT INTO project_root(project_id, created_at) VALUES (?, ?),(?, ?)").run("p1", at, "p2", at);
  return storage.db;
}

test("APR-19 an empty project's rule revision cannot be spent in another empty project", async t => {
  const db = projectLibrary(t);
  const first = projectApprovalRules(db, "p1"), second = projectApprovalRules(db, "p2");
  assert.notEqual(first.read().revision, second.read().revision);
  await assert.rejects(second.change({ kind: "set", expected_revision: first.read().revision,
    scope: { kind: "project_default" }, requires_person: true, reason: "Original project only" }, person.actor_id, at, current), { code: "actions.conflict" });
  assert.deepEqual(second.read().rules, []);
});

test("APR-19 platform sync merges the original decisions and rule revisions, keeps local history and rejects changed immutable records", async t => {
  const from = projectLibrary(t), to = projectLibrary(t);
  const sender = projectApprovalReplica(from, "p1", "same-space", () => undefined);
  let revoke = false;
  const receiver = projectApprovalReplica(to, "p1", "same-space", () => {
    if (revoke) throw new ActionError("actions.forbidden", "sync selection revoked");
  });
  const source = projectReviewDecisions(from, "p1"), copy = projectReviewDecisions(to, "p1");
  const originalRecord = from.transaction(() => source.commit(request, person, frozen, coverage, at, current.assertCurrent).record).immediate();
  const rules = projectApprovalRules(from, "p1");
  const saved = await rules.change({ kind: "set", expected_revision: rules.read().revision, scope: { kind: "project_default" },
    requires_person: true, reason: "require confirmation" }, person.actor_id, at, current);
  const first = sender.next()!;
  assert.ok(first);
  const sent = { ...first, revision: 1 };
  receiver.receive(sent);
  receiver.receive(sent, { retry: true });
  sender.acknowledge(first.key, first.operationId, 1);
  assert.deepEqual(copy.read(originalRecord.decision_id), originalRecord);
  assert.equal(approvalRequiresPerson(projectApprovalRules(to, "p1").read()), true);
  await rules.change({ kind: "withdraw", expected_revision: saved.revision, id: saved.rules[0]!.id, reason: "ended" }, person.actor_id, at, current);
  const second = sender.next()!;
  revoke = true;
  assert.throws(() => receiver.receive({ ...second, revision: 2 }), { code: "actions.forbidden" });
  assert.equal(receiver.cursor(), 1);
  revoke = false;
  receiver.receive({ ...second, revision: 2 });
  assert.equal(approvalRequiresPerson(projectApprovalRules(to, "p1").read()), false);
  assert.equal(projectApprovalRules(to, "p1").read().rules[0]?.change_reason, "ended");
  receiver.receive({ ...second, base: 2, revision: 3, operationId: "omit",
    value: { space_id: "same-space", project_id: "p1", decisions: [], rules: [] } });
  assert.deepEqual(copy.read(originalRecord.decision_id), originalRecord);
  assert.equal(projectApprovalRules(to, "p1").read().rules[0]?.state, "withdrawn");
  const altered = structuredClone(first.value) as { decisions: Array<{ record_json: string }>; rules: unknown[] };
  const row = altered.decisions[0]!;
  row.record_json = JSON.stringify({ ...JSON.parse(row.record_json), decision: "one other result" });
  receiver.receive({ ...second, base: 3, revision: 4, operationId: "changed", value: altered });
  assert.equal(receiver.conflicts().length, 1);
  assert.deepEqual(copy.read(originalRecord.decision_id), originalRecord);
  assert.equal(projectApprovalRules(to, "p1").read().rules[0]?.state, "withdrawn");
});

test("APR-18/19: a decision joins the business write, rolls back on a late refusal, and replays only the original command", t => {
  const db = projectLibrary(t), p1 = projectReviewDecisions(db, "p1"), p2 = projectReviewDecisions(db, "p2");
  db.exec("CREATE TABLE fixture_notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)");
  const note = () => db.prepare("SELECT title FROM fixture_notes").all();
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM project_review_decisions").get();
  assert.throws(() => p1.commit(request, person, frozen, coverage, at, current.assertCurrent), { code: "actions.forbidden" });
  assert.throws(() => db.transaction(() => {
    p1.commit(request, person, frozen, coverage, at, current.assertCurrent);
    db.prepare("INSERT INTO fixture_notes VALUES (?, ?)").run("n1", frozen.title);
    throw new ActionError("actions.expired", "entry revoked before commit");
  }).immediate(), { code: "actions.expired" });
  assert.deepEqual(note(), []);
  assert.deepEqual(count(), { n: 0 });

  const saved = db.transaction(() => {
    const result = p1.commit(request, person, frozen, coverage, at, current.assertCurrent);
    db.prepare("INSERT INTO fixture_notes VALUES (?, ?)").run("n1", frozen.title);
    return result.record;
  }).immediate();
  assert.deepEqual(p1.read(saved.decision_id), saved);
  assert.equal(p2.read(saved.decision_id), null);
  assert.deepEqual(p1.sameRequest(request, person.actor_id, frozen), saved);
  for (const changed of [
    { ...request, choice_id: "return" },
    { ...request, request_key: "second-click" },
    { ...request, reference: { ...request.reference, version: "v5" } },
    { ...request, reference: { ...request.reference, owner: { ...original, install_id: "later" } } },
  ]) assert.throws(() => p1.sameRequest(changed, person.actor_id, frozen), { code: "actions.conflict" });
  assert.throws(() => p1.sameRequest(request, person.actor_id, { ...frozen, title: "changed" }), { code: "actions.conflict" });
  assert.throws(() => p2.sameRequest(request, person.actor_id, frozen), { code: "actions.scope_mismatch" });
  assert.deepEqual(note(), [{ title: frozen.title }]);
  assert.deepEqual(count(), { n: 1 });
});

test("APR-19: project rules keep history and revision, cannot be weakened by an object rule or crossed between owners", async t => {
  const db = projectLibrary(t), p1 = projectApprovalRules(db, "p1"), p2 = projectApprovalRules(db, "p2");
  const first = p1.read(false);
  const make = (scope: ProjectApprovalRuleScope, requires_person: boolean, expected_revision: string, reason = "original") =>
    p1.change({ kind: "set", scope, requires_person, expected_revision, reason }, person.actor_id, at, current);
  const project = { kind: "project_default" } as const;
  let policy = await make(project, true, first.revision);
  await assert.rejects(make(project, false, first.revision), { code: "actions.conflict" });
  const owner = { kind: "plugin", plugin_id: "0420c694-8c8b-4234-8a69-735df17e0c58", publisher_signature: "publisher-a" } as const;
  const object = { kind: "object", owner, subject: { kind: "folder", id: "work" } } as const;
  policy = await make(object, false, policy.revision);
  assert.equal(approvalRequiresPerson(policy, object), true);
  policy = await make(project, false, policy.revision);
  const parent = { kind: "folder", id: "parent" };
  policy = await make({ kind: "ancestor_minimum", owner, subject: parent }, true, policy.revision);
  assert.equal(approvalRequiresPerson(policy, object, [parent]), true);
  assert.equal(approvalRequiresPerson(policy, object), false);
  assert.equal(approvalRequiresPerson(policy, { ...object, owner: { ...owner, publisher_signature: "another" } }, [parent]), false);
  assert.equal(approvalRequiresPerson(p2.read()), false);
  const ancestor = policy.rules.find(rule => rule.scope.kind === "ancestor_minimum")!;
  await p1.change({ kind: "withdraw", id: ancestor.id, expected_revision: policy.revision, reason: "user removed" }, person.actor_id, at, current);
  const after = p1.read(), withdrawn = after.rules.find(rule => rule.id === ancestor.id)!;
  assert.equal(after.revision, p1.read(false).revision);
  assert.equal(approvalRequiresPerson(after, object, [parent]), false);
  assert.equal(withdrawn.reason, "original");
  assert.deepEqual([withdrawn.revision, withdrawn.changed_by, withdrawn.change_reason], [2, person.actor_id, "user removed"]);
  assert.equal(after.rules.filter(rule => rule.state === "replaced").length, 1);
});

test("APR-17/18: the action gateway only spends the original proof once and rechecks it at the actual write", async t => {
  const db = projectLibrary(t), service = new ActionService();
  db.exec("CREATE TABLE fixture_notes (title TEXT)");
  const action = { capability_id: "example.notes.accept", version: 1, provider_id: "notes-provider" } satisfies ExactActionReference;
  const caller: ActionCallContext = { actor_id: person.actor_id, actor_kind: "user", project_id: original.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: [], user_action: person.source.entry };
  const seen = () => db.prepare("SELECT title FROM fixture_notes").all();
  let active = true, entered = 0;
  let afterEnter = () => {};
  const declared = defineAction({ capability_id: action.capability_id, version: action.version, operation: "command",
    action: { title: "Accept note", description: "Save the exact reviewed note", kind: "operation", effect: "local_write", scope: "project",
      requires_trusted_decision: true, trusted_decision_request: { capability_id: "example.notes.review", version: 1 },
      audiences: ["user", "agent"], permissions: [], subject_kinds: ["note"],
      input_schema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
  }, async (ctx, input: { title: string }) => {
    entered += 1;
    assert.throws(() => { input.title = "different from shown"; }, TypeError);
    await assert.rejects(service.invoke(ctx, action, input), { code: "actions.forbidden" });
    afterEnter();
    await ctx.beforeEffect();
    db.prepare("INSERT INTO fixture_notes VALUES (?)").run(input.title);
    return { saved: true };
  });
  const reader = defineAction({ capability_id: "example.notes.review", version: 1, operation: "query",
    action: { title: "Read note", description: "Read the original note", kind: "query", effect: "read", scope: "project", audiences: ["user"],
      permissions: [], subject_kinds: ["note"], input_schema: TRUSTED_REVIEW_OWNER_INPUT_SCHEMA } }, () => null);
  service.registerProvider({ provider: { provider_id: action.provider_id, title: "Notes", kind: "plugin" },
    definitions: [reader.definition, declared.definition], handlers: [reader.handler, declared.handler] });
  const input = { title: "reviewed version" };
  const proof = { actor_id: caller.actor_id, project_id: "p1", entry: person.source.entry, action, input,
    assertCurrent() { if (!active) throw new ActionError("actions.expired", "expired original request"); } };
  await assert.rejects(service.invoke({ ...caller, user_action: { ...person.source.entry } }, action, input), { code: "actions.forbidden" });
  await assert.rejects(service.invoke({ ...caller, actor_kind: "agent", audience: "agent" }, action, input), { code: "actions.forbidden" });
  await assert.rejects(withTrustedDecision(proof, () => service.invoke(caller, action, { title: "different input" })), { code: "actions.forbidden" });
  assert.deepEqual(seen(), []);
  assert.equal(entered, 0);
  afterEnter = () => { active = false; };
  await assert.rejects(withTrustedDecision(proof, () => service.invoke(caller, action, input)), { code: "actions.expired" });
  assert.deepEqual(seen(), []);
  afterEnter = () => {};
  active = true;
  const result = await withTrustedDecision(proof, async () => {
    const written = await service.invoke(caller, action, input);
    await assert.rejects(service.invoke(caller, action, input), { code: "actions.forbidden" });
    return written;
  });
  assert.deepEqual(result, { saved: true });
  assert.deepEqual(seen(), [input]);
  assert.equal(entered, 2);
});

test("APR-19: platform sync replicates system.acceptance trusted decisions and rejects forged system owners", t => {
  const from = projectLibrary(t), to = projectLibrary(t);
  const sender = projectApprovalReplica(from, "p1", "same-space", () => undefined);
  const receiver = projectApprovalReplica(to, "p1", "same-space", () => undefined);
  const systemOwner = { kind: "trusted-decision", project_id: "p1", scope: "project", provider_id: "system.acceptance" } as const;
  const systemCommand: TrustedReviewCommand = {
    reference: { owner: systemOwner, id: "acceptance:todo-1:v1", version: "digest-1" },
    choice_id: "accept_all",
    request_key: "system-acceptance-click",
  };
  const systemReview = {
    publisher_signature: "system:system.acceptance",
    review: {
      target: {
        owner: { kind: "system", scope: "project", project_id: "p1", provider_id: "system.acceptance" },
        subject: { kind: "todo_item", id: "todo-1" },
        version: "v1",
      },
      requirements: [],
    },
  } satisfies Pick<ProjectTrustedDecision, "publisher_signature" | "review">;
  const committed = from.transaction(() =>
    projectReviewDecisions(from, "p1").commit(systemCommand, person, frozen, systemReview, at, current.assertCurrent).record,
  ).immediate();
  const outbound = sender.next()!;
  assert.ok(outbound);
  receiver.receive({ ...outbound, revision: 1 });
  assert.deepEqual(projectReviewDecisions(to, "p1").read(committed.decision_id), committed);

  for (const mutate of [
    (record: Record<string, unknown>) => ({ ...record, publisher_signature: "system:other.provider" }),
    (record: Record<string, unknown>) => ({
      ...record,
      reference: { ...(record.reference as object), owner: { ...systemOwner, plugin_id: "e09bb1cc-e709-492a-a1f8-b27ed89514c8" } },
    }),
  ]) {
    const badTo = projectLibrary(t);
    const badReceiver = projectApprovalReplica(badTo, "p1", "same-space", () => undefined);
    const tampered = structuredClone(outbound.value) as { decisions: Array<{ decision_id: string; record_json: string }>; rules: unknown[] };
    const bad = mutate({ ...JSON.parse(tampered.decisions[0]!.record_json), decision_id: "forged-system-id" });
    tampered.decisions = [{ ...tampered.decisions[0]!, decision_id: "forged-system-id", record_json: JSON.stringify(bad) }];
    badReceiver.receive({ ...outbound, revision: 1, operationId: "forged", value: tampered });
    assert.equal(badReceiver.conflicts().length, 1);
    assert.equal(projectReviewDecisions(badTo, "p1").read("forged-system-id"), null);
    assert.equal(projectReviewDecisions(badTo, "p1").count(), 0);
  }
});

test("F-horiz-runtime-23: concurrent same-request decisions record a structured conflict without raw SQLite UNIQUE errors and support remote resolve", t => {
  const from = projectLibrary(t), to = projectLibrary(t);
  const sender = projectApprovalReplica(from, "p1", "same-space", () => undefined);
  const receiver = projectApprovalReplica(to, "p1", "same-space", () => undefined);

  const remoteRecord = from.transaction(() =>
    projectReviewDecisions(from, "p1").commit(request, person, frozen, coverage, at, current.assertCurrent).record,
  ).immediate();
  const localRecord = to.transaction(() =>
    projectReviewDecisions(to, "p1").commit({ ...request, choice_id: "return" }, person, frozen, coverage, at, current.assertCurrent).record,
  ).immediate();

  const outbound = sender.next()!;
  assert.ok(outbound);
  receiver.receive({ ...outbound, revision: 1 });

  const conflicts = receiver.conflicts();
  assert.equal(conflicts.length, 1);
  assert.doesNotMatch(conflicts[0]!.reason, /UNIQUE constraint failed/u);
  assert.deepEqual(projectReviewDecisions(to, "p1").read(localRecord.decision_id), localRecord);

  receiver.resolve(conflicts[0]!.key, "remote", 1);
  assert.equal(receiver.conflicts().length, 0);
  assert.deepEqual(projectReviewDecisions(to, "p1").read(remoteRecord.decision_id), remoteRecord);
  assert.equal(projectReviewDecisions(to, "p1").read(localRecord.decision_id), null);
});

test("F-horiz-runtime-23: sync rejects malformed rule state/revision and dual-active scopes, and active rules merge conservatively", async t => {
  const from = projectLibrary(t), to = projectLibrary(t);
  const sender = projectApprovalReplica(from, "p1", "same-space", () => undefined);
  const receiver = projectApprovalReplica(to, "p1", "same-space", () => undefined);

  const fromRules = projectApprovalRules(from, "p1");
  const toRules = projectApprovalRules(to, "p1");
  await fromRules.change({
    kind: "set", expected_revision: fromRules.read().revision, scope: { kind: "project_default" },
    requires_person: false, reason: "device-a relax",
  }, person.actor_id, at, current);
  await toRules.change({
    kind: "set", expected_revision: toRules.read().revision, scope: { kind: "project_default" },
    requires_person: true, reason: "device-b strict",
  }, person.actor_id, at, current);

  const outbound = sender.next()!;
  assert.ok(outbound);
  receiver.receive({ ...outbound, revision: 1 });
  assert.equal(receiver.conflicts().length, 1);
  assert.equal(approvalRequiresPerson(toRules.read()), true);

  for (const mutate of [
    (rule: Record<string, unknown>) => ({ ...rule, state: "active", revision: 2 }),
    (rule: Record<string, unknown>) => ({ ...rule, state: "withdrawn", revision: 1, changed_by: null, changed_at: null, change_reason: null }),
  ]) {
    const badTo = projectLibrary(t);
    const badReceiver = projectApprovalReplica(badTo, "p1", "same-space", () => undefined);
    const tampered = structuredClone(outbound.value) as { decisions: unknown[]; rules: Record<string, unknown>[] };
    tampered.rules = [mutate(tampered.rules[0]!)];
    badReceiver.receive({ ...outbound, revision: 1, operationId: "bad-rule", value: tampered });
    assert.equal(badReceiver.conflicts().length, 1);
    assert.deepEqual(projectApprovalRules(badTo, "p1").read().rules, []);
  }

  // Conservative merge if two active project_default rules (true + later false) coexist in storage or snapshot.
  const dualDb = projectLibrary(t);
  const dualRules = projectApprovalRules(dualDb, "p1");
  await dualRules.change({
    kind: "set", expected_revision: dualRules.read().revision, scope: { kind: "project_default" },
    requires_person: true, reason: "strict",
  }, person.actor_id, at, current);
  dualDb.prepare(`INSERT INTO project_approval_rules
    (id, project_id, scope_json, rule_order, requires_person, revision, state, created_by, created_at, reason)
    VALUES (?, ?, ?, ?, ?, 1, 'active', ?, ?, ?)`)
    .run("dual-false-later", "p1", "{\"kind\":\"project_default\"}", 99, 0, person.actor_id, at, "later-false");
  assert.equal(approvalRequiresPerson(dualRules.read()), true);
  assert.equal(dualRules.page().project_default_requires_person, true);
});

// ---- The unified permission service (batch 113-3 ①, specs/slimming-and-unified-permissions §2.2–§2.4) -------------------------------

const p1: PermissionScope = { kind: "partition", partitionId: "p1" };
const plugin: PermissionSubject = { kind: "plugin", pluginUuid: "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11" };
const pluginKey = "plugin:0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11";
const partitionOf = (scope: PermissionScope) => (scope.kind === "partition" ? scope.partitionId : null);
/** The person acting directly, as the Host signs it from their own entry. */
const me = (project_id: string | null = "p1", extra: Partial<PermissionCaller> = {}): PermissionCaller =>
  ({ principal: { kind: "human", entry: "workbench" }, project_id, ...extra });
/** The press on a protected entry the Host signs into the person's own call (`user_action`). */
const pressed: Pick<PermissionCaller, "user_action"> = { user_action: { source: "web", conversation_ref: "web:approvals", message_ref: "web:click" } };
/** Every caller that is not the person acting directly. */
const notThePerson: readonly PermissionCaller[] = [
  { principal: { kind: "assistant" }, project_id: "p1" },
  { principal: { kind: "plugin", plugin_uuid: "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11" }, project_id: "p1" },
  { principal: { kind: "mcp_client", client_id: "codex" }, project_id: "p1" },
  { principal: { kind: "scheduled_task", task_id: "t1" }, project_id: "p1" },
  { principal: { kind: "workflow", workflow_id: "w1" }, project_id: "p1" },
  { principal: { kind: "system" }, project_id: "p1" },
  me("p1", { delegated_by: "notes" }),
  me("p1", { scene_binding: { scene_id: "s", binding_id: "b" } }),
];
/** The caller the Host signs for a subject's own call; a `human` subject without the trusted context is one a plugin handed in. */
function callerOf(subject: PermissionSubject, project_id: string | null): PermissionCaller {
  switch (subject.kind) {
    case "plugin": return { principal: { kind: "plugin", plugin_uuid: subject.pluginUuid }, project_id };
    case "mcp_client": return { principal: { kind: "mcp_client", client_id: subject.clientId }, project_id };
    case "system": return { principal: { kind: "system" }, project_id };
    case "human": return me(project_id, { delegated_by: "notes" });
    default: return { principal: { kind: "assistant" }, project_id };
  }
}
const ask = (scope: PermissionScope, subject: PermissionSubject, cap: string, effect: EffectClass, extra: Partial<PermissionCheckRequest> = {}): PermissionCheckRequest =>
  ({ scope, subject, caller: callerOf(subject, partitionOf(scope)), capability: cap, effect, ...extra });

function permissionLibrary(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  db.exec(PERMISSIONS_HOME_TABLES.schema);
  t.after(() => db.close());
  const stale = new Set<() => void>(), ended = new Set<(callId: string) => void>();
  // The Host's records: plugins are on unless turned off; an outside MCP server or client only once the person enabled it here.
  const off = new Set<string>(), on = new Set<string>(), held = new Map<string, Set<string>>();
  const host: PermissionHost = {
    enabled: subject => {
      const key = subjectKeyOf(subject);
      if (subject.kind === "mcp" || subject.kind === "mcp_client") return on.has(key);
      return !off.has(key);
    },
    // A stand-in for the one path floor (`isPathInsideRoot` on the resolved path), here only so the order around it is tested.
    pathFloor: request => (/(^|\/)\.\.(\/|$)/u.test(request.resourcePath ?? "") ? "C-03" : undefined),
    holdsPermission: (subject, _scope, permission) => held.get(subjectKeyOf(subject))?.has(permission) === true,
  };
  let reads = 0;
  const open = () => createPermissionService({ database: work => { reads += 1; return work(db); }, host,
    invalidations: listener => { stale.add(listener); return () => stale.delete(listener); },
    callEnded: listener => { ended.add(listener); return () => ended.delete(listener); } });
  return { db, open, replaceFile: () => { for (const listener of stale) listener(); }, reads: () => reads,
    endCall: (callId: string) => { for (const listener of ended) listener(callId); },
    enable: (subject: PermissionSubject, enabled: boolean) => {
      const key = subjectKeyOf(subject);
      if (enabled) { on.add(key); off.delete(key); } else { on.delete(key); off.add(key); }
    },
    /** What the Host's record says the subject's installation holds now. */
    hold: (subject: PermissionSubject, permissions: readonly string[]) => { held.set(subjectKeyOf(subject), new Set(permissions)); },
    rows: () => Number((db.prepare("SELECT COUNT(*) AS n FROM permission_grants").get() as { n: number }).n) };
}
const forbiddenBy = (floor: string) => (error: ActionError) => error.code === "actions.forbidden" && error.details?.floor === floor;

test("权限服务 C-08：外发与破坏写没授权就问、默认长期，同域默认放行不覆盖它们；记下长期允许后放行", async (t) => {
  const { open } = permissionLibrary(t), service = open();
  const send = ask(p1, plugin, capability.action("mail.send"), "external_send");
  assert.deepEqual(service.check(send), { verdict: "prompt", promptKey: "permissions.prompt.external_send", defaultLifespan: "permanent", allowedLifespans: ["permanent", "once"] });
  assert.equal(service.check(ask(p1, plugin, capability.action("notes.purge"), "destructive")).verdict, "prompt");
  assert.deepEqual(service.check(ask(p1, plugin, capability.action("notes.read"), "read")), { verdict: "allow", via: "scope_default" });
  assert.deepEqual(service.check(ask(p1, plugin, capability.action("notes.save"), "local_write")), { verdict: "allow", via: "scope_default" });
  const { grantId, lifespan } = await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("mail.send"), origin: "explicit_grant", source: "approval_card" });
  assert.equal(lifespan, "permanent");
  assert.deepEqual(service.check(send), { verdict: "allow", grantId, via: "persistent_grant" });
});

test("A2-M1 personal memory grants apply only to the selected asset and stop on revocation", async t => {
  const library = permissionLibrary(t), service = library.open();
  const first = capability.assetEdit("memory", "first"), second = capability.assetEdit("memory", "second");
  const check = (id: string) => service.check(ask(p1, plugin, id, "local_write"));
  library.hold(plugin, ["memory:write", "memory:configure", "functions:manage"]);
  assert.equal(check(first).verdict, "deny");
  assert.equal(service.check(ask(p1, { kind: "human" }, first, "local_write", { caller: me() })).verdict, "allow");
  const grant = await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: first, origin: "explicit_grant", source: "approval_card" });
  assert.deepEqual(check(first), { verdict: "allow", via: "persistent_grant", grantId: grant.grantId });
  assert.equal(check(second).verdict, "deny");
  await service.revoke(me(), grant.grantId);
  assert.equal(check(first).verdict, "deny");
});

test("权限服务 C-05：本人与确认只认签名调用方，请求里自称本人、插件转交或场景代跑都不算", async (t) => {
  const { open, rows } = permissionLibrary(t), service = open();
  const purge = (caller: PermissionCaller) => ask(p1, { kind: "human" }, capability.action("notes.purge"), "destructive", { caller });
  // A human subject in the request is not the person: only the signed caller says who is calling.
  const claimed = ask(p1, { kind: "human" }, capability.action("notes.purge"), "destructive");
  assert.equal(service.check(claimed).verdict, "prompt");
  assert.equal(service.check(purge(me("p1", { delegated_by: "notes", ...pressed }))).verdict, "prompt", "确认只在本人直接操作上算数");
  assert.equal(service.check(purge(me("p1", { scene_binding: { scene_id: "s", binding_id: "b" }, ...pressed }))).verdict, "prompt", "场景代跑不算本人");
  assert.equal(service.check(ask(p1, { kind: "human" }, capability.assetEdit("skill", "s1"), "local_write")).verdict, "deny");
  // The person's own acts: ordinary ones pass, their own destructive act passes on their press, and the act itself is a lasting grant.
  assert.equal(service.check(purge(me())).verdict, "prompt");
  assert.deepEqual(service.check(purge(me("p1", pressed))), { verdict: "allow", via: "action_as_grant" });
  assert.deepEqual(service.check(ask(p1, { kind: "human" }, capability.assetEdit("skill", "s1"), "local_write", { caller: me() })), { verdict: "allow", via: "action_as_grant" });
  const { grantId } = await service.recordActionGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.dirRead("d1"), source: "os_picker" });
  const [saved] = (await service.listGrants({ subjectKey: pluginKey })).items;
  assert.equal(saved?.grantId, grantId);
  assert.equal(saved?.origin, "action_as_grant");
  assert.equal(rows(), 1);
});

// User decision 103: a plugin granted a kind's manage permission may change or delete any asset of that kind, decided in the one service
// (`manage_permission`) after a disabled plugin (C-09) and an explicit deny, and only for a kind `ASSET_MANAGE_PERMISSIONS` names.
test("权限服务：持有判断规则管理许可的已启用插件能改任何一条规则；没有许可、别的资产种类、别的主体、停用或明确拒绝仍拒", async (t) => {
  const library = permissionLibrary(t), service = library.open();
  const rule = capability.assetEdit("judgment-rule", "r1");
  const edit = (subject: PermissionSubject, cap: string = rule) => service.check(ask(p1, subject, cap, "local_write"));
  assert.deepEqual(edit(plugin), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" }, "没有许可");
  library.hold(plugin, ["functions:invoke"]);
  assert.equal(edit(plugin).verdict, "deny", "只有调用许可不算");
  library.hold(plugin, ["functions:manage"]);
  assert.deepEqual(edit(plugin), { verdict: "allow", via: "manage_permission" });
  assert.deepEqual(edit(plugin, capability.assetEdit("judgment-rule", "someone-elses")), { verdict: "allow", via: "manage_permission" }, "任何一条规则");
  assert.equal(edit(plugin, capability.assetEdit("skill", "s1")).verdict, "deny", "管理许可只管它那一种资产");
  assert.equal(edit(plugin, capability.assetEdit("character", "c1")).verdict, "deny");
  // Only a plugin holds a Manifest permission: the assistant, an outside client and the system are refused whatever the Host's record says.
  for (const subject of [{ kind: "assistant" }, { kind: "mcp_client", clientId: "codex" }, { kind: "system" }] as PermissionSubject[]) {
    library.hold(subject, ["functions:manage"]);
    library.enable(subject, true);
    assert.equal(edit(subject).verdict, "deny", subject.kind);
  }
  // Disabled (C-09) or explicitly denied this rule: refused before the manage permission is looked at.
  library.enable(plugin, false);
  assert.deepEqual(edit(plugin), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });
  library.enable(plugin, true);
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: rule, origin: "explicit_grant", effect: "deny", source: "approval_card" });
  assert.deepEqual(edit(plugin), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.explicit" });
  // Its permission withdrawn: the very next check refuses.
  library.hold(plugin, []);
  assert.equal(edit(plugin, capability.assetEdit("judgment-rule", "r2")).verdict, "deny");
});

// User decision 61 and the person's answer of 2026-12-05 「助理直接抹」: their asking the Assistant is the consent to erase a passage from their own
// memory (`assistant_on_request`, from the one table `ASSISTANT_ON_REQUEST`), in the space the call comes from and for no other subject or effect.
test("权限服务：本人开口时助理能抹本人自己空间里的记忆；别的空间、别的主体、别的作用、别的资产种类、停用或明确拒绝仍拒", async (t) => {
  const library = permissionLibrary(t), service = library.open();
  const memory = capability.assetEdit("memory", "m1"), assistant: PermissionSubject = { kind: "assistant" };
  const erase = (subject: PermissionSubject, scope: PermissionScope = p1, extra: Partial<PermissionCheckRequest> = {}, cap: string = memory) =>
    service.check(ask(scope, subject, cap, "destructive", extra));
  assert.deepEqual(erase(assistant), { verdict: "allow", via: "assistant_on_request" }, "本人自己的项目空间");
  assert.deepEqual(erase(assistant, { kind: "home" }), { verdict: "allow", via: "assistant_on_request" }, "个人记忆（Home 范围，调用不在任何项目里）");
  const refused = { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" };
  assert.deepEqual(erase(assistant, p1, { caller: { principal: { kind: "assistant" }, project_id: "p2" } }), { verdict: "deny", floorId: "cross_space_not_allowed", reasonKey: "permissions.deny.cross_space" }, "别的项目");
  assert.deepEqual(erase(assistant, { kind: "home" }, { caller: { principal: { kind: "assistant" }, project_id: "p2" } }), refused, "从项目里抹个人空间的");
  assert.deepEqual(service.check(ask(p1, assistant, memory, "local_write")), refused, "改正文、停用这类不在表里");
  assert.deepEqual(erase(assistant, p1, {}, capability.assetEdit("skill", "s1")), refused, "别的资产种类");
  for (const subject of [plugin, { kind: "workflow", workflowId: "w" }, { kind: "mcp_client", clientId: "agent:codex" }, { kind: "mcp", serverId: "srv" },
    { kind: "scheduled_task", taskId: "t1" }, { kind: "system" }] as PermissionSubject[]) {
    library.enable(subject, true);
    assert.deepEqual(erase(subject), refused, subject.kind);
  }
  // Disabled (C-09) or explicitly denied this memory: refused before the table is looked at.
  library.enable(assistant, false);
  assert.deepEqual(erase(assistant), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });
  library.enable(assistant, true);
  await service.recordGrant(me(), { scope: p1, subjectKey: "assistant", capability: memory, origin: "explicit_grant", effect: "deny", source: "approval_card" });
  assert.deepEqual(erase(assistant), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.explicit" });
});

test("权限服务 C-05：七个写方法只认本人直接操作，Agent、插件、MCP 客户端、定时任务、system、插件转交与场景代跑一律拒，什么都不落", async (t) => {
  const { open, rows } = permissionLibrary(t), service = open();
  const { grantId } = await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("mail.send"), origin: "explicit_grant", source: "approval_card" });
  const heard: PermissionRevokedEvent[] = [];
  service.onRevoked(event => heard.push(event));
  const before = rows();
  for (const caller of notThePerson) {
    const writes: ReadonlyArray<readonly [string, () => Promise<unknown>]> = [
      ["recordGrant", () => service.recordGrant(caller, { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.purge"), origin: "explicit_grant" })],
      ["recordGrant once", () => service.recordGrant(caller, { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.purge"), origin: "explicit_grant", lifespan: "once", call_id: "call-1" })],
      ["recordActionGrant", () => service.recordActionGrant(caller, { scope: p1, subjectKey: pluginKey, capability: capability.dirRead("d1"), source: "os_picker" })],
      ["copyGrantsFrom", () => service.copyGrantsFrom!(caller, "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11", "7f1e2d3c-4b5a-4968-8776-655443322110")],
      ["setDirectoryAccess", () => service.setDirectoryAccess(caller, "p1", "d1", "read-write")],
      ["setProjectTrustTier", () => service.setProjectTrustTier(caller, "p1", "workspace-auto")],
      ["patchToggle", () => service.patchToggle(caller, { scope: p1, subjectKey: "space:p1", capability: capability.workspaceAuto, enabled: true })],
      ["revoke", () => service.revoke(caller, grantId)],
    ];
    for (const [name, write] of writes) await assert.rejects(write(), forbiddenBy("C-05"), `${caller.principal.kind} ${name}`);
  }
  assert.equal(rows(), before, "被拒的写不留任何一行");
  assert.equal(heard.length, 0, "被拒的撤销不撤任何授权");
  assert.equal(service.check(ask(p1, plugin, capability.action("mail.send"), "external_send")).verdict, "allow", "原来的允许还在");
});

test("权限服务：本人直接操作也挡在地板、显式拒绝、插件停用与只读目录写之后", async (t) => {
  const library = permissionLibrary(t), service = library.open(), human = me("p1", pressed);
  assert.deepEqual(service.check(ask(p1, { kind: "human" }, capability.dirRead("d1"), "read", { caller: human, resourcePath: "/repo/../etc/passwd" })),
    { verdict: "deny", floorId: "C-03", reasonKey: "permissions.deny.floor" }, "路径越界的地板先于任何授权，本人也挡");
  await service.recordGrant(me(), { scope: p1, subjectKey: "human", capability: capability.action("notes.purge"), origin: "explicit_grant", effect: "deny" });
  assert.equal(service.check(ask(p1, { kind: "human" }, capability.action("notes.purge"), "destructive", { caller: human })).verdict, "deny");
  library.enable(plugin, false);
  assert.deepEqual(service.check(ask(p1, plugin, capability.action("notes.read"), "read")), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });
  await service.setDirectoryAccess(me(), "p1", "d1", "read-only");
  const write = ask(p1, { kind: "human" }, capability.dirWrite("d1"), "local_write", { caller: human });
  assert.deepEqual(service.check(write), { verdict: "deny", floorId: "directory_read_only", reasonKey: "permissions.deny.read_only" });
  assert.equal(service.check(ask(p1, { kind: "human" }, capability.dirRead("d1"), "read", { caller: human })).verdict, "allow", "只读目录照常可读");
  await service.setDirectoryAccess(me(), "p1", "d1", "read-write");
  assert.equal(service.check(write).verdict, "allow");
});

test("权限服务 C-03：凭据名单（合同 isCredentialPath）只拦 AI、插件与外部工具；本人亲手选的同一个凭据文件照常可读（用户 12-01）", async (t) => {
  const library = permissionLibrary(t), service = library.open();
  const outsiders: readonly PermissionSubject[] = [plugin, { kind: "assistant" }, { kind: "mcp", serverId: "github" }, { kind: "mcp_client", clientId: "c1" }];
  for (const subject of outsiders) library.enable(subject, true);
  for (const path of ["/Users/someone/.ssh/id_ed25519", "/repo/.env"]) {
    const read = (subject: PermissionSubject, extra: Partial<PermissionCheckRequest> = {}): PermissionCheckRequest =>
      ask(p1, subject, capability.dirRead("d1"), "read", { resourcePath: path, ...extra });
    assert.equal(service.check(read({ kind: "human" }, { caller: me() })).verdict, "allow", `本人亲手选 ${path} 可读`);
    for (const subject of outsiders) {
      await service.recordGrant(me(), { scope: p1, subjectKey: subjectKeyOf(subject), capability: capability.dirRead("d1"), origin: "explicit_grant" });
      assert.deepEqual(service.check(read(subject)), { verdict: "deny", floorId: "C-03", reasonKey: "permissions.deny.floor" },
        `${subject.kind} 读 ${path} 被拒，长期授权也不能越过`);
    }
    // "The person" comes from the signed caller only: a human subject a plugin handed in is refused too.
    await service.recordGrant(me(), { scope: p1, subjectKey: "human", capability: capability.dirRead("d1"), origin: "explicit_grant" });
    assert.equal(service.check(read({ kind: "human" })).verdict, "deny", "没有可信上下文证明是本人，按非本人拒");
  }
  assert.equal(service.check(ask(p1, plugin, capability.dirRead("d1"), "read", { resourcePath: "/repo/.env.example" })).verdict, "allow", "样例文件不在名单上");
});

test("权限服务 SUP-03：AI 写文件只看目录设没设「可读写」，信任档只管命令；改回谨慎、设回只读都即时撤权（用户 12-01）", async (t) => {
  const library = permissionLibrary(t), service = library.open(), heard: PermissionRevokedEvent[] = [];
  service.onRevoked(event => heard.push(event));
  const command = ask(p1, plugin, capability.exec("npm test"), "exec", { resourcePath: "/repo/app" });
  const write = ask(p1, plugin, capability.dirWrite("d1"), "local_write", { resourcePath: "/repo/app/a.ts" });
  const readOnly = { verdict: "deny", floorId: "directory_read_only", reasonKey: "permissions.deny.read_only" } as const;
  // Nothing set on the folder (as after an outside tool linked it over MCP): the AI may read, not write, and is not even asked.
  assert.deepEqual(service.check(write), readOnly, "没设可读写的目录，AI 写被拒，不弹卡");
  assert.equal(service.check(ask(p1, plugin, capability.dirRead("d1"), "read", { resourcePath: "/repo/app/a.ts" })).verdict, "allow", "照常可读");
  assert.deepEqual(service.check(ask(p1, { kind: "human" }, capability.dirWrite("d1"), "local_write", { caller: me() })), readOnly, "RISK-01 未设置的目录默认只读，本人同样受限");
  // The person turns read-write on: file writes pass under the cautious tier, commands still ask.
  await service.setDirectoryAccess(me(), "p1", "d1", "read-write");
  assert.equal(service.check(write).verdict, "allow", "谨慎档 + 可读写目录：写文件放行，不再问");
  assert.equal(service.check(command).verdict, "prompt", "谨慎档下命令仍然要问");
  const server: PermissionSubject = { kind: "mcp", serverId: "github" };
  library.enable(server, true);
  assert.equal(service.check(ask(p1, server, capability.dirWrite("d1"), "local_write")).verdict, "deny", "外部 MCP 服务不借目录的可读写写本机目录");
  await service.setProjectTrustTier(me(), "p1", "workspace-auto");
  assert.deepEqual(service.check(command), { verdict: "allow", via: "tier_default" }, "高效工作区下命令放行");
  await service.setProjectTrustTier(me(), "p1", "cautious");
  assert.equal(heard.length, 1, "收回高效工作区是撤权，当场通知");
  assert.equal(service.check(command).verdict, "prompt");
  assert.equal(service.check(write).verdict, "allow", "信任档不管写文件");
  // Read-only again: writes are refused at once, and the in-flight work hears it (C-09).
  await service.setDirectoryAccess(me(), "p1", "d1", "read-only");
  assert.equal(heard.length, 2, "设回只读是撤权，当场通知");
  assert.deepEqual(service.check(write), readOnly, "谨慎档 + 只读目录：写被拒");
  assert.deepEqual(service.check(ask(p1, { kind: "human" }, capability.dirWrite("d1"), "local_write", { caller: me() })), readOnly, "设成只读的目录，本人直接写也拒");
});

test("权限服务 SUP-03：写文件只有目录这一条路——路径没解析到目录、主体自己的长期允许、仅本次授权与 Home 范围都绕不开（统筹 12-01）", async (t) => {
  const { open } = permissionLibrary(t), service = open();
  const readOnly = { verdict: "deny", floorId: "directory_read_only", reasonKey: "permissions.deny.read_only" } as const;
  // A file write the Host did not resolve to `dir:write:<dir_id>`: refused, never asked, so no "allow, lasting" can be pressed on it.
  const unresolved = ask(p1, plugin, capability.action("notes.save"), "local_write", { resourcePath: "/repo/app/notes.md" });
  assert.deepEqual(service.check(unresolved), readOnly, "带路径却没落到目录的写被拒，不弹卡");
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: unresolved.capability, origin: "explicit_grant", source: "approval_card" });
  assert.deepEqual(service.check(unresolved), readOnly, "主体自己的长期允许也不能变成写文件的第二条路");
  const once = await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: unresolved.capability, origin: "explicit_grant", lifespan: "once", call_id: "call-1" });
  assert.deepEqual(service.check({ ...unresolved, once_grant_id: once.grantId, caller: { ...unresolved.caller, call_id: "call-1" } }), readOnly, "仅本次授权也不行");
  assert.equal(service.check(ask(p1, plugin, capability.action("notes.save"), "local_write")).verdict, "allow", "不碰文件的本地写照常放行");
  // A grant on `dir:write:<dir_id>` held by the subject itself is not the folder's setting: only the space's allow counts.
  const write = ask(p1, plugin, capability.dirWrite("d1"), "local_write", { resourcePath: "/repo/app/a.ts" });
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.dirWrite("d1"), origin: "explicit_grant", source: "approval_card" });
  assert.deepEqual(service.check(write), readOnly, "目录没设可读写，主体自己持有的 dir:write 允许不放行");
  assert.deepEqual(service.check(ask({ kind: "home" }, plugin, capability.dirWrite("d1"), "local_write")), readOnly, "Home 范围没有项目目录，写被拒");
  await service.setDirectoryAccess(me(), "p1", "d1", "read-write");
  assert.equal(service.check(write).verdict, "allow", "本人设成可读写后放行");
});

test("权限服务 SUP-03 C-08：删目录里的文件先看目录——不是可读写一律只读拒、不弹卡；可读写时按 C-08 问，长期允许后放行（统筹 12-02）", async (t) => {
  const { open } = permissionLibrary(t), service = open();
  const readOnly = { verdict: "deny", floorId: "directory_read_only", reasonKey: "permissions.deny.read_only" } as const;
  // What the Host asks to delete (or overwrite-move) a file inside a project folder: the folder's `dir:write:<dir_id>` as `destructive`.
  const remove = ask(p1, plugin, capability.dirWrite("d1"), "destructive", { resourcePath: "/repo/app/a.ts" });
  const unresolved = ask(p1, plugin, capability.action("files.delete"), "destructive", { resourcePath: "/repo/app/a.ts" });
  assert.deepEqual(service.check(remove), readOnly, "没设可读写的目录，AI 删文件被拒，不弹卡");
  assert.deepEqual(service.check(unresolved), readOnly, "带路径却没落到目录的删除同样被拒，不弹卡");
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: unresolved.capability, origin: "explicit_grant", source: "approval_card" });
  assert.deepEqual(service.check(unresolved), readOnly, "主体自己的长期允许也开不出删除的第二条路");
  await service.setDirectoryAccess(me(), "p1", "d1", "read-only");
  assert.deepEqual(service.check(remove), readOnly, "只读目录删文件被拒");
  // Read-write: a delete still asks (C-08); the person's "allow, lasting" on that card lets this subject delete in this folder.
  await service.setDirectoryAccess(me(), "p1", "d1", "read-write");
  assert.equal(service.check(remove).verdict, "prompt", "可读写目录里删文件仍按 C-08 问");
  assert.equal(service.check(ask(p1, plugin, capability.dirWrite("d1"), "local_write", { resourcePath: "/repo/app/a.ts" })).verdict, "allow", "同一目录写文件不问");
  const { grantId } = await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.dirWrite("d1"), origin: "explicit_grant", source: "approval_card" });
  assert.deepEqual(service.check(remove), { verdict: "allow", grantId, via: "persistent_grant" }, "本人点长期允许后放行");
  // The folder still comes first: set back to read-only, the lasting allow opens nothing.
  await service.setDirectoryAccess(me(), "p1", "d1", "read-only");
  assert.deepEqual(service.check(remove), readOnly, "设回只读后，长期允许也删不了");
  // The person's own delete in a folder with no setting: their act, on their press (D-16), never asked again.
  for (const effect of ["local_write", "destructive"] as const) {
    const unresolved = ask(p1, { kind: "human" }, capability.action("notes.save"), effect, { resourcePath: "/unresolved/note", caller: me("p1", pressed) });
    assert.equal(service.check(unresolved).verdict, "deny", "even a direct click cannot authorize an unresolved file write");
  }
  const mine = ask(p1, { kind: "human" }, capability.dirWrite("d2"), "destructive", { resourcePath: "/repo/docs/old.md", caller: me("p1", pressed) });
  assert.deepEqual(service.check(mine), readOnly, "RISK-01 直接点击也不能删除只读目录的文件");
  await service.setDirectoryAccess(me(), "p1", "d2", "read-write");
  assert.deepEqual(service.check(mine), { verdict: "allow", via: "action_as_grant" }, "本人点了删除就直接删");
});

test("权限服务 C-09：撤销同步通知并中止在途工作，之后不再放行；重启、重装、放宽都不撤、不通知", async (t) => {
  const library = permissionLibrary(t), service = library.open(), heard: PermissionRevokedEvent[] = [];
  service.onRevoked(event => heard.push(event));
  const key = { scope: p1, subjectKey: pluginKey, capability: capability.action("mail.send") };
  await service.recordGrant(me(), { ...key, origin: "explicit_grant", effect: "deny", source: "approval_card" });
  await service.recordGrant(me(), { ...key, origin: "explicit_grant", source: "approval_card" });
  assert.equal(heard.length, 0, "本人在卡上改成允许是放宽，不发撤权");
  const signal = service.revocationSignal({ subjectKey: pluginKey, capability: key.capability });
  const other = service.revocationSignal({ subjectKey: "plugin:someone-else" });
  // A reinstall, a restart and a file the restore put back keep the lasting grant.
  const { grantId } = await service.recordGrant(me(), { ...key, origin: "action_as_grant", source: "install_consent" });
  const byId = service.revocationSignal({ grantId });
  const restarted = library.open();
  library.replaceFile();
  assert.equal(restarted.check(ask(p1, plugin, key.capability, "external_send")).verdict, "allow");
  assert.equal(signal.aborted, false);
  await service.revoke(me(), grantId);
  assert.deepEqual(heard.map(event => event.grantId), [grantId]);
  assert.equal(signal.aborted, true, "手动撤销当场中止在途工作");
  assert.equal(byId.aborted, true, "按授权 id 订阅的同样中止");
  assert.equal(other.aborted, false);
  assert.equal(service.check(ask(p1, plugin, key.capability, "external_send")).verdict, "prompt");
  assert.equal(library.open().check(ask(p1, plugin, key.capability, "external_send")).verdict, "prompt");
});

test("权限服务：仅本次的授权绑定这一次调用，用过即失效，调用结束或重启后不存在", async (t) => {
  const library = permissionLibrary(t), service = library.open();
  const send = ask(p1, plugin, capability.action("mail.send"), "external_send");
  const presented = (once_grant_id: string, call_id: string) => ({ ...send, once_grant_id, caller: { ...send.caller, call_id } });
  const { grantId, lifespan } = await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: send.capability, origin: "explicit_grant", lifespan: "once", call_id: "call-1" });
  assert.equal(lifespan, "once");
  assert.equal(library.rows(), 0, "仅本次不落库");
  assert.equal(service.check(presented(grantId, "call-2")).verdict, "prompt", "别的调用用不了");
  assert.equal(service.check({ ...presented(grantId, "call-1"), capability: capability.action("mail.other") }).verdict, "prompt");
  assert.equal(service.check({ ...send, once_grant_id: grantId }).verdict, "prompt", "调用方没有 call_id 就用不了");
  assert.deepEqual(service.check(presented(grantId, "call-1")), { verdict: "allow", grantId, via: "once" });
  assert.equal(service.check(presented(grantId, "call-1")).verdict, "prompt", "同一个仅本次第二次被拒");
  const again = await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: send.capability, origin: "explicit_grant", lifespan: "once", call_id: "call-3" });
  assert.equal(library.open().check(presented(again.grantId, "call-3")).verdict, "prompt", "重启后不存在");
  const unspent = await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: send.capability, origin: "explicit_grant", lifespan: "once", call_id: "call-4" });
  library.endCall("call-4");
  assert.equal(service.check(presented(unspent.grantId, "call-4")).verdict, "prompt", "调用结束就清掉没用掉的仅本次");
  // The type asks for the call, but a grant built at run time may lack it: refused, nothing kept.
  const unbound: PermissionGrantInput = JSON.parse(JSON.stringify({ scope: p1, subjectKey: pluginKey, capability: send.capability, origin: "explicit_grant", lifespan: "once" }));
  await assert.rejects(service.recordGrant(me(), unbound), (error: ActionError) => error.code === "actions.input_invalid", "仅本次必须绑定调用");
  assert.equal(library.rows(), 0);
});

test("权限服务 C-11：system 不能落长期授权，只能放行这一次", async (t) => {
  const { open, rows } = permissionLibrary(t), service = open(), system = subjectKeyOf({ kind: "system" });
  await assert.rejects(service.recordGrant(me(), { scope: p1, subjectKey: system, capability: capability.action("mail.send"), origin: "explicit_grant" }), forbiddenBy("C-11"));
  await assert.rejects(service.patchToggle(me(), { scope: p1, subjectKey: system, capability: capability.action("mail.send"), enabled: true }), forbiddenBy("C-11"));
  await assert.rejects(service.recordActionGrant(me(), { scope: p1, subjectKey: system, capability: capability.action("mail.send"), source: "ui_toggle" }), forbiddenBy("C-11"));
  assert.equal(rows(), 0);
  assert.equal((await service.recordGrant(me(), { scope: p1, subjectKey: system, capability: capability.action("mail.send"), origin: "explicit_grant", lifespan: "once", call_id: "call-1" })).lifespan, "once");
  await service.recordGrant(me(), { scope: p1, subjectKey: "scheduled_task:t1", capability: capability.action("mail.send"), origin: "explicit_grant", source: "approval_card" });
  assert.equal(rows(), 1, "带 id 的定时任务照常记");
});

test("权限服务 C-11：system 的同域默认放行只在它这次调用所在的空间，不到 home、不跨分区", (t) => {
  const service = permissionLibrary(t).open(), system: PermissionSubject = { kind: "system" };
  const read = (scope: PermissionScope, project_id: string | null) => ask(scope, system, capability.action("notes.read"), "read", { caller: { principal: { kind: "system" }, project_id } });
  assert.deepEqual(service.check(read(p1, "p1")), { verdict: "allow", via: "scope_default" });
  assert.equal(service.check(read({ kind: "home" }, null)).verdict, "prompt", "Home 级的 system 不默认放行");
  assert.equal(service.check(read({ kind: "home" }, "p1")).verdict, "prompt");
  assert.equal(service.check(read({ kind: "partition", partitionId: "p2" }, "p1")).verdict, "deny", "跨分区由跨空间底线拒");
});

test("权限服务 C-11：普通空间互不跨；个人空间勾选后双向长期，取消勾选即时撤权；所在空间只取签名调用方", async (t) => {
  const { open } = permissionLibrary(t), service = open(), heard: PermissionRevokedEvent[] = [];
  service.onRevoked(event => heard.push(event));
  const notes = capability.action("notes.read");
  const personal = (scope: PermissionScope, from: string) => service.check(ask(scope, { kind: "assistant" }, notes, "read", { caller: { principal: { kind: "assistant" }, project_id: from } }));
  assert.equal(personal(p1, "personal").verdict, "deny");
  assert.equal(service.check(ask(p1, { kind: "human" }, notes, "read", { caller: me("personal") })).verdict, "allow", "本人亲手从个人空间操作未勾选的空间照常，开关只管 AI 与插件");
  assert.equal(personal(p1, "p2").verdict, "deny", "普通空间之间默认不跨");
  assert.equal(service.check(ask(p1, { kind: "human" }, notes, "read", { caller: me("p2") })).verdict, "allow", "本人亲手的跨项目操作照常");
  assert.equal(service.check(ask(p1, { kind: "human" }, notes, "read", { caller: me("p2", { delegated_by: "notes" }) })).verdict, "deny", "插件转交的跨项目不算本人");
  const space = { kind: "partition", partitionId: "personal" } as const;
  await service.patchToggle(me("personal"), { scope: space, subjectKey: "space:personal", capability: capability.spaceCross, enabled: true });
  assert.equal(personal(p1, "personal").verdict, "deny", "只开总开关、没勾空间仍不可见");
  await service.patchToggle(me("personal"), { scope: space, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: true });
  assert.equal(personal(p1, "personal").verdict, "allow");
  assert.equal(personal(space, "p1").verdict, "allow", "勾选后两个方向都放开");
  assert.equal(personal({ kind: "partition", partitionId: "p3" }, "personal").verdict, "deny");
  await service.patchToggle(me("personal"), { scope: space, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: false });
  assert.equal(heard.length, 1);
  assert.equal(personal(p1, "personal").verdict, "deny");
});

test("权限服务 C-11 C-09：对话板（boardAccess）只问统一检查——普通项目之间拒；个人空间勾选后可读可交办；取消勾选即拒；外发仍要问", async (t) => {
  const { open } = permissionLibrary(t), service = open(), heard: PermissionRevokedEvent[] = [];
  service.onRevoked(event => heard.push(event));
  // What the board adapter asks: the calling conversation's signed caller (its space), the board's partition, read or hand over (local_write).
  const board = (scope: PermissionScope, from: string, tool: string, effect: EffectClass) =>
    service.check(ask(scope, { kind: "assistant" }, capability.tool(tool), effect, { caller: { principal: { kind: "assistant" }, project_id: from } }));
  assert.equal(board(p1, "p2", "board-read", "read").verdict, "deny", "两个普通项目之间读板被拒");
  assert.equal(board(p1, "p2", "board-plan", "local_write").verdict, "deny", "两个普通项目之间交办被拒");
  assert.equal(board(p1, "personal", "board-read", "read").verdict, "deny", "个人空间没勾选这个项目，读板被拒");
  const space = { kind: "partition", partitionId: "personal" } as const;
  await service.patchToggle(me("personal"), { scope: space, subjectKey: "space:personal", capability: capability.spaceCross, enabled: true });
  await service.patchToggle(me("personal"), { scope: space, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: true });
  assert.deepEqual(board(p1, "personal", "board-read", "read"), { verdict: "allow", via: "scope_default" }, "勾选后可读");
  assert.deepEqual(board(p1, "personal", "board-plan", "local_write"), { verdict: "allow", via: "scope_default" }, "勾选后可交办");
  assert.equal(board(p1, "personal", "board-send", "external_send").verdict, "prompt", "外发仍要本人拍板（C-08），适配口把 prompt 当不许");
  await service.patchToggle(me("personal"), { scope: space, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: false });
  assert.equal(heard.length, 1, "取消勾选当场撤权");
  assert.equal(board(p1, "personal", "board-read", "read").verdict, "deny", "取消勾选后读板被拒");
  assert.equal(board(p1, "personal", "board-plan", "local_write").verdict, "deny", "取消勾选后交办被拒");
});

test("权限服务：本机文件与网络只认存下的允许；关掉记成显式拒绝，重装不会自己打开", async (t) => {
  const { open } = permissionLibrary(t), service = open(), home = { kind: "home" } as const;
  const files = ask(home, plugin, capability.localFiles, "local_write");
  assert.equal(service.check(files).verdict, "deny");
  await service.recordGrant(me(null), { scope: home, subjectKey: pluginKey, capability: capability.localFiles, origin: "action_as_grant", source: "install_consent" });
  assert.equal(service.check(files).verdict, "allow");
  await service.patchToggle(me(null), { scope: home, subjectKey: pluginKey, capability: capability.localFiles, enabled: false });
  assert.equal(service.check(files).verdict, "deny");
  await service.recordGrant(me(null), { scope: home, subjectKey: pluginKey, capability: capability.localFiles, origin: "action_as_grant", source: "install_consent" });
  assert.equal(service.check(files).verdict, "deny", "重装的同意不撤掉本人关掉的那一条");
  await service.patchToggle(me(null), { scope: home, subjectKey: pluginKey, capability: capability.localFiles, enabled: true });
  assert.equal(service.check(files).verdict, "allow");
});

test("权限服务：授权列表按页读；继任插件按本人选择复制前代的长期授权", async (t) => {
  const { open } = permissionLibrary(t), service = open();
  for (const name of ["a", "b", "c"]) await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action(`notes.${name}`), origin: "explicit_grant" });
  const first = await service.listGrants({ subjectKey: pluginKey }, { page_size: 2 });
  assert.equal(first.items.length, 2);
  assert.ok(first.next_cursor);
  const rest = await service.listGrants({ subjectKey: pluginKey }, { cursor: first.next_cursor!, page_size: 2 });
  assert.equal(rest.items.length, 1);
  assert.equal(rest.next_cursor, null);
  assert.equal((await service.listGrants({ capabilityPrefix: "action:notes." })).items.length, 3);
  const successor = "7f1e2d3c-4b5a-4968-8776-655443322110";
  assert.equal(await service.copyGrantsFrom!(me(), plugin.kind === "plugin" ? plugin.pluginUuid : "", successor), 3);
  assert.equal(service.check(ask(p1, { kind: "plugin", pluginUuid: successor }, capability.action("notes.a"), "external_send")).verdict, "allow");
});

test("权限服务：外部主体——本人启用的 MCP 客户端与本人加的 MCP 服务继承同域读写，宿主记录没启用就拒；网站、桌面应用只认长期授权", async (t) => {
  const library = permissionLibrary(t), service = library.open(), client: PermissionSubject = { kind: "mcp_client", clientId: "codex" };
  const read = ask(p1, client, capability.action("notes.read"), "read"), save = ask(p1, client, capability.action("notes.save"), "local_write");
  assert.deepEqual(service.check(read), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" }, "宿主记录没说本人启用过");
  library.enable(client, true);
  assert.deepEqual(service.check(read), { verdict: "allow", via: "scope_default" }, "本人启用的本机 MCP 客户端按 BLIND-14 继承同域读写");
  assert.deepEqual(service.check(save), { verdict: "allow", via: "scope_default" });
  for (const subject of [{ kind: "browser", origin: "https://example.com" }, { kind: "desktop_app", bundleId: "com.apple.Notes" }] as const) {
    assert.equal(service.check(ask(p1, subject, capability.operateSurface, "read")).verdict, "prompt", subject.kind);
  }
  const send = ask(p1, client, capability.action("mail.send"), "external_send");
  const { grantId } = await service.recordGrant(me(), { scope: p1, subjectKey: "mcp_client:codex", capability: capability.action("mail.send"), origin: "explicit_grant", source: "approval_card" });
  assert.equal(service.check(send).verdict, "allow");
  await service.revoke(me(), grantId);
  assert.equal(service.check(send).verdict, "prompt", "撤销后即时失效");
  library.enable(client, false);
  assert.equal(service.check(read).verdict, "deny", "本人停用后拒");
});

test("权限服务 C-08 C-09：本人加的 MCP 服务按整个服务授权——读工具不弹卡，外发与删除照旧弹卡，停用后拒，启用只认宿主记录", async (t) => {
  const library = permissionLibrary(t), service = library.open(), server: PermissionSubject = { kind: "mcp", serverId: "github" };
  const tool = (name: string, effect: EffectClass) => ask(p1, server, capability.mcpTool("github", name), effect);
  assert.deepEqual(service.check(tool("list_issues", "read")), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" }, "没有宿主记录说本人启用过就拒");
  library.enable(server, true);
  for (const name of ["list_issues", "get_file", "search_code"]) {
    assert.deepEqual(service.check(tool(name, "read")), { verdict: "allow", via: "scope_default" }, `加服务后读工具 ${name} 不弹卡`);
  }
  assert.equal(service.check(tool("update_note", "local_write")).verdict, "allow", "本地写同样按同域默认放行");
  assert.equal(service.check(tool("create_issue", "external_send")).verdict, "prompt", "外发照旧弹卡（C-08）");
  assert.equal(service.check(tool("delete_repo", "destructive")).verdict, "prompt", "删除照旧弹卡（C-08）");
  await service.setProjectTrustTier(me(), "p1", "workspace-auto");
  assert.equal(service.check(ask(p1, server, capability.exec("ls"), "exec", { resourcePath: "/repo" })).verdict, "prompt", "信任档不给外部服务");
  // The whole-server grant is only this server's own tools.
  assert.equal(service.check(ask(p1, server, capability.dirRead("d1"), "read", { resourcePath: "/repo/notes.md" })).verdict, "prompt", "项目目录读要弹卡");
  assert.equal(service.check(ask(p1, server, capability.action("notes.read"), "read")).verdict, "prompt", "Work 动作要弹卡");
  assert.equal(service.check(ask(p1, server, capability.mcpTool("gitlab", "list_issues"), "read")).verdict, "prompt", "别家服务的工具要弹卡");
  assert.equal(service.check(ask(p1, server, capability.mcpTool("github-enterprise", "list_issues"), "read")).verdict, "prompt", "名字带同样前缀的别家服务也要弹卡");
  library.enable(server, false);
  assert.deepEqual(service.check(tool("list_issues", "read")), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" }, "停用后拒");
});

test("权限服务：显式拒绝只由本人针对这一项的操作解除，安装同意、行为即授权与复制过来的允许都解不开", async (t) => {
  const { open } = permissionLibrary(t), service = open(), send = capability.action("mail.send");
  const check = (subject: PermissionSubject) => service.check(ask(p1, subject, send, "external_send")).verdict;
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: send, origin: "explicit_grant", effect: "deny", source: "approval_card" });
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: send, origin: "action_as_grant", source: "install_consent" });
  await service.recordActionGrant(me(), { scope: p1, subjectKey: pluginKey, capability: send, source: "task_created" });
  assert.equal(check(plugin), "deny");
  const successor = "7f1e2d3c-4b5a-4968-8776-655443322110", heir: PermissionSubject = { kind: "plugin", pluginUuid: successor };
  await service.recordGrant(me(), { scope: p1, subjectKey: `plugin:${successor}`, capability: send, origin: "explicit_grant", effect: "deny", source: "approval_card" });
  await service.copyGrantsFrom!(me(), "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11", successor);
  assert.equal(check(heir), "deny", "复制来的允许不解除继任者已有的拒绝");
  await service.patchToggle(me(), { scope: p1, subjectKey: pluginKey, capability: send, enabled: true });
  assert.equal(check(plugin), "allow", "本人在开关上打开才解除");
});

test("权限服务：check 不碰盘，库只在第一次用与文件被替换后读一次；每页条数不是正整数就拒", async (t) => {
  const library = permissionLibrary(t), service = library.open();
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.a"), origin: "explicit_grant" });
  const before = library.reads();
  for (let i = 0; i < 1000; i += 1) service.check(ask(p1, plugin, capability.action("notes.a"), "external_send"));
  assert.equal(library.reads(), before);
  library.replaceFile();
  service.check(ask(p1, plugin, capability.action("notes.a"), "external_send"));
  assert.equal(library.reads(), before + 1);
  for (const page_size of [Number.NaN, 0, 1.5]) {
    await assert.rejects(service.listGrants({}, { page_size }), (error: ActionError) => error.code === "actions.input_invalid", String(page_size));
  }
});

/** Makes the library refuse one write, as a full disk or a broken file would, so the transaction rolls back part way. */
const refuseWritesOf = (db: DatabaseSync, refused: string) =>
  db.exec(`CREATE TRIGGER refuse_${refused.replace(/\W/gu, "_")} BEFORE INSERT ON permission_grants WHEN NEW.capability = '${refused}'
    BEGIN SELECT RAISE(ABORT, 'refused'); END`);

test("权限服务：写到一半失败整笔回滚，内存里先记上的允许不算数，下次从库重读", async (t) => {
  const library = permissionLibrary(t), service = library.open(), successor = "7f1e2d3c-4b5a-4968-8776-655443322110";
  const heir: PermissionSubject = { kind: "plugin", pluginUuid: successor };
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.a"), origin: "explicit_grant" });
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.boom"), origin: "explicit_grant" });
  refuseWritesOf(library.db, capability.action("notes.boom"));
  // The copy writes notes.a for the successor first, then fails on notes.boom: nothing of it was kept.
  await assert.rejects(service.copyGrantsFrom!(me(), plugin.kind === "plugin" ? plugin.pluginUuid : "", successor), /refused/u);
  assert.equal(library.rows(), 2);
  assert.equal(service.check(ask(p1, heir, capability.action("notes.a"), "external_send")).verdict, "prompt", "回滚掉的允许不放行");
  assert.equal(service.check(ask(p1, plugin, capability.action("notes.a"), "external_send")).verdict, "allow", "前代原有的照旧");
});

test("权限服务 C-09：撤权只在写入提交后通知；写失败回滚时不通知、不中止在途工作，原有允许照旧放行", async (t) => {
  const library = permissionLibrary(t), service = library.open(), successor = "7f1e2d3c-4b5a-4968-8776-655443322110";
  const heir: PermissionSubject = { kind: "plugin", pluginUuid: successor }, heirKey = `plugin:${successor}`, heard: PermissionRevokedEvent[] = [];
  service.onRevoked(event => heard.push(event));
  await service.recordGrant(me(), { scope: p1, subjectKey: heirKey, capability: capability.action("notes.a"), origin: "explicit_grant" });
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.a"), origin: "explicit_grant", effect: "deny", source: "approval_card" });
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.boom"), origin: "explicit_grant" });
  refuseWritesOf(library.db, capability.action("notes.boom"));
  const signal = service.revocationSignal({ subjectKey: heirKey, capability: capability.action("notes.a") });
  // Copying the predecessor's deny takes the successor's allow away, then the copy fails: the revocation never happened.
  await assert.rejects(service.copyGrantsFrom!(me(), plugin.kind === "plugin" ? plugin.pluginUuid : "", successor), /refused/u);
  assert.equal(heard.length, 0, "回滚的撤权不通知");
  assert.equal(signal.aborted, false, "回滚的撤权不中止在途工作");
  assert.equal(service.check(ask(p1, heir, capability.action("notes.a"), "external_send")).verdict, "allow");
  // The same deny copied without the failing row commits, and only then is it heard.
  library.db.exec("DROP TRIGGER refuse_action_notes_boom");
  library.db.prepare("DELETE FROM permission_grants WHERE capability = ?").run(capability.action("notes.boom"));
  library.replaceFile();
  await service.copyGrantsFrom!(me(), plugin.kind === "plugin" ? plugin.pluginUuid : "", successor);
  assert.deepEqual(heard.map(event => event.subjectKey), [heirKey]);
  assert.equal(signal.aborted, true);
  assert.equal(service.check(ask(p1, heir, capability.action("notes.a"), "external_send")).verdict, "deny", "提交后继任者带着复制来的拒绝");
});

test("权限服务 C-09：撤权已提交，第一个监听器抛错，其余监听器仍收到每一行、在途工作仍中止，错误记进程警告不吞", async (t) => {
  const library = permissionLibrary(t), service = library.open(), successor = "7f1e2d3c-4b5a-4968-8776-655443322110", heirKey = `plugin:${successor}`;
  for (const name of ["notes.a", "notes.b"]) {
    await service.recordGrant(me(), { scope: p1, subjectKey: heirKey, capability: capability.action(name), origin: "explicit_grant" });
    await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action(name), origin: "explicit_grant", effect: "deny", source: "approval_card" });
  }
  const heard: string[] = [];
  service.onRevoked(() => { throw new Error("a listener's own failure"); });
  service.onRevoked(event => heard.push(event.capability));
  const signal = service.revocationSignal({ subjectKey: heirKey, capability: capability.action("notes.b") });
  const warned = t.mock.method(process, "emitWarning", () => undefined);
  // One write takes both of the successor's allows away (the predecessor's denies are copied over).
  await service.copyGrantsFrom!(me(), plugin.kind === "plugin" ? plugin.pluginUuid : "", successor);
  warned.mock.restore();
  assert.deepEqual(heard, [capability.action("notes.a"), capability.action("notes.b")], "后面的监听器两行都收到");
  assert.equal(signal.aborted, true, "第二行的在途工作照样中止");
  assert.deepEqual(warned.mock.calls.map(call => (call.arguments[1] as { code?: string } | undefined)?.code),
    ["MOLIS_PERMISSION_REVOKE_LISTENER_FAILED", "MOLIS_PERMISSION_REVOKE_LISTENER_FAILED"], "每次失败各记一条");
  // A one-time grant's revocation is told the same way.
  const once = await service.recordGrant(me(), { scope: p1, subjectKey: heirKey, capability: capability.action("notes.c"), origin: "explicit_grant", lifespan: "once", call_id: "c1" });
  const onceSignal = service.revocationSignal({ grantId: once.grantId });
  t.mock.method(process, "emitWarning", () => undefined);
  await service.revoke(me(), once.grantId);
  assert.equal(heard.at(-1), capability.action("notes.c"));
  assert.equal(onceSignal.aborted, true);
});

test("权限服务：库文件被换成没有某条授权的那份（如恢复备份）后，这条授权不再放行", async (t) => {
  const library = permissionLibrary(t), service = library.open();
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.a"), origin: "explicit_grant" });
  assert.equal(service.check(ask(p1, plugin, capability.action("notes.a"), "external_send")).verdict, "allow");
  library.db.exec("DELETE FROM permission_grants");
  assert.equal(service.check(ask(p1, plugin, capability.action("notes.a"), "external_send")).verdict, "allow", "没被告知换文件前用内存里的");
  library.replaceFile();
  assert.equal(service.check(ask(p1, plugin, capability.action("notes.a"), "external_send")).verdict, "prompt");
});

// ---- The Host's one instance (apps/local-host/src/permission-host.ts) -----------------------------------------------------------------

/** What the Host composition hands the permission host: its open project runtimes and the Home plugin host, here as plain stand-ins. */
function hostSources(input: { open?: readonly string[]; home?: readonly string[] | "not started"; manifest?: readonly string[]; grants?: readonly string[] } = {}) {
  const runtimes = (input.open ?? []).map(project_id => ({ project_id, store: {} as never }));
  const enabledIds = () => input.home === undefined || input.home === "not started" ? [] : input.home;
  const home = input.home === "not started" ? undefined : { enabledPluginIds: enabledIds,
    manifest: (id: string) => enabledIds().includes(id) ? { permissions: (input.manifest ?? []).map(permission => ({ permission, reason: "" })) } : undefined,
    grantsOf: (id: string) => enabledIds().includes(id) ? input.grants ?? [] : undefined };
  return hostEnabledPlugins({ projects: { openRuntimes: () => runtimes }, homePlugins: () => ({ surfacePlatform: () => home && { supervisor: home } }) });
}
function hostHome(t: TestContext) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-permission-host-")));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  return home;
}
const homeScope: PermissionScope = { kind: "home" };

test("PERM-T03: lasting authorization survives checkout, inode replacement, reinstall and a new process", { timeout: 30_000 }, async t => {
  const home = hostHome(t), directory = join(home, "repository"), file = join(directory, "file.txt");
  mkdirSync(directory);
  const git = (...args: string[]) => execFileSync("git", [
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null",
    "-c", "user.name=permission-fixture", "-c", "user.email=permission@example.invalid", ...args,
  ], { cwd: directory, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } }).trim();
  git("init", "--initial-branch=original", "--template=");
  writeFileSync(file, "original");
  git("add", "file.txt");
  git("commit", "-m", "Original file");
  git("switch", "-c", "alternate");
  writeFileSync(file, "alternate");
  git("commit", "-am", "Alternate file");
  git("switch", "original");

  assert.equal(plugin.kind, "plugin");
  const pluginUuid = plugin.pluginUuid;
  const runtime = new PluginRuntime(undefined, undefined, { owners: HOST_CODE_OWNERS });
  const definition: PluginDefinition = {
    manifest: { plugin_uuid: pluginUuid, version: "1.0.0", name: "Permission fixture", kind: "app",
      publisher: { publisher_id: "fixture", signature: "permission-fixture" }, entrypoints: [{ deployment: "local", entrypoint: "./entry.mjs" }],
      permissions: [], capabilities: { provides: [], consumes: [] }, artifacts: { produces: [], consumes: [] },
      ui: { contributions: [], views: [] } },
    async start() { return { kind: "app", views: [] }; },
    async stop() {},
  };
  const install = () => runtime.install({ definition, deployment: "local" }).install;
  const first = install();
  let activeInstall = first.install_id;
  t.after(async () => {
    if (runtime.get(activeInstall).state === "running") await runtime.stop(activeInstall);
  });
  await runtime.start(activeInstall);
  const supervisor = {
    enabledPluginIds: () => runtime.list().filter(row => row.state === "running").map(row => row.plugin_id),
    manifest: () => definition.manifest,
    grantsOf: (uuid: string) => runtime.list().find(row => row.state === "running" && row.plugin_id === uuid)?.grants,
  };
  const { service, close } = createHostPermissions(home, { partition: id => id === "p1" ? [supervisor] : [], home: () => undefined });
  t.after(close);
  const read = ask(p1, plugin, capability.dirRead("stable-dir"), "read", { resourcePath: file });
  const write = ask(p1, plugin, capability.dirWrite("stable-dir"), "local_write", { resourcePath: file });
  const grant = await service.recordActionGrant(me(), { scope: p1, subjectKey: pluginKey, capability: read.capability, source: "os_picker" });
  await service.setDirectoryAccess(me(), "p1", "stable-dir", "read-write");
  const expected = { verdict: "allow", via: "action_as_grant", grantId: grant.grantId };
  function assertGrants() {
    assert.deepEqual(service.check(read), expected);
    assert.equal(service.check(write).verdict, "allow");
  }
  assertGrants();
  git("switch", "alternate");
  assert.equal(git("branch", "--show-current"), "alternate");
  assert.equal(readFileSync(file, "utf8"), "alternate");
  assertGrants();
  const inode = statSync(file, { bigint: true }).ino;
  writeFileSync(join(directory, "replacement.txt"), "replacement");
  renameSync(join(directory, "replacement.txt"), file);
  assert.notEqual(statSync(file, { bigint: true }).ino, inode);
  assertGrants();

  await runtime.uninstall(activeInstall, { retain_private_data: false });
  assert.deepEqual(service.check(read), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });
  assert.equal((await service.listGrants({ subjectKey: pluginKey })).items[0]?.grantId, grant.grantId);
  const reinstalled = install();
  activeInstall = reinstalled.install_id;
  assert.notEqual(reinstalled.installation_generation, first.installation_generation);
  await runtime.start(activeInstall);
  assertGrants();

  releaseHeldHomeSqlite(home);
  const result = JSON.parse(execFileSync(process.execPath, ["--input-type=module", "-e", `
    const { createHostPermissions } = await import(process.argv[1]);
    const { home, pluginUuid, read, write } = JSON.parse(process.argv[2]);
    const plugins = { enabledPluginIds: () => [pluginUuid], manifest: () => undefined, grantsOf: () => [] };
    const { service, close } = createHostPermissions(home, {
      partition: id => id === "p1" ? [plugins] : [],
      home: () => undefined,
    });
    try { console.log(JSON.stringify([service.check(read), service.check(write)])); }
    finally { close(); }
  `, import.meta.resolve("@molis-ai/molis-work-app-local-host"), JSON.stringify({ home, pluginUuid, read, write })],
  { encoding: "utf8", timeout: 10_000 }));
  assert.deepEqual(result[0], expected);
  assert.equal(result[1].verdict, "allow");
});

test("PERM-T04: same-partition principals inherit capability access within their authorized scope", async t => {
  assert.equal(plugin.kind, "plugin");
  const { service, close } = createHostPermissions(hostHome(t), hostSources({ home: [plugin.pluginUuid] }));
  t.after(close);
  const other = { kind: "partition", partitionId: "p2" } as const;
  const personal = { kind: "partition", partitionId: "personal" } as const;
  const principals: readonly PermissionCaller["principal"][] = [
    { kind: "plugin", plugin_uuid: plugin.pluginUuid },
    { kind: "assistant" },
    { kind: "scheduled_task", task_id: "t1" },
    { kind: "workflow", workflow_id: "w1" },
    { kind: "system" },
  ];
  const calls: ReadonlyArray<readonly [string, EffectClass]> = [
    [capability.action("notes.read"), "read"],
    [capability.action("notes.save"), "local_write"],
    [capability.tool("fixture-tool"), "local_write"],
    [capability.action("system.skills.list"), "read"],
    [capability.mcpTool("fixture-server", "lookup"), "read"],
  ];
  for (const principal of principals) {
    const subject = permissionSubjectOf(principal);
    const caller = { principal, project_id: "p1" };
    for (const [name, effect] of calls) {
      assert.deepEqual(service.check({ scope: p1, subject, caller, capability: name, effect }),
        { verdict: "allow", via: "scope_default" }, `${principal.kind} ${name}`);
      assert.deepEqual(service.check({ scope: other, subject, caller, capability: name, effect }),
        { verdict: "deny", floorId: "cross_space_not_allowed", reasonKey: "permissions.deny.cross_space" }, `${principal.kind} ${name}`);
    }
    for (const name of [capability.localFiles, capability.assetEdit("skill", "fixture")]) {
      assert.equal(service.check({ scope: p1, subject, caller, capability: name, effect: "local_write" }).verdict, "deny");
    }
  }
  const board = hostBoardPermission(service);
  const access = { caller: { project_id: "personal", plugin_id: plugin.pluginUuid }, target: { project: "p1" }, action: "write" } as const;
  assert.equal(board(access), false);
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceCross, enabled: true });
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: true });
  assert.equal(board(access), true);
  assert.equal(board({ ...access, target: { project: "p2" } }), false);
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: false });
  assert.equal(board(access), false);
});


test("权限宿主 C-09：启用只看监督器内存里的启用集，查不到（项目没装载、插件没起、Home 级不在集合里）一律按未启用拒", (t) => {
  const uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "";
  const enabled = (sources: HostEnabledPlugins, scope: PermissionScope, subject: PermissionSubject = plugin) => hostPermissionAnswers(sources).enabled(subject, scope);
  assert.equal(enabled(hostSources(), p1), false, "项目没装载");
  assert.equal(enabled(hostSources({ open: ["p1"] }), p1), false, "项目开着、插件还没起（监督器未启动）");
  assert.equal(enabled(hostSources({ home: "not started" }), homeScope), false, "Home 插件宿主还没起");
  assert.equal(enabled(hostSources({ home: ["7f1e2d3c-4b5a-4968-8776-655443322110"] }), homeScope), false, "Home 级插件不在启用集里");
  assert.equal(enabled(hostSources({ home: [uuid] }), homeScope), true);
  assert.equal(enabled(hostSources({ home: [uuid] }), p1), true, "Home 级插件为每个分区服务");
  assert.equal(enabled(hostSources({ home: [uuid] }), p1, { kind: "mcp_client", clientId: "codex" }), false, "外部工具在宿主里还没有启用记录，按未启用");
  assert.equal(enabled(hostSources(), p1, { kind: "assistant" }), true, "助理没有可停用的");
  // A process that runs no supervisors (the CLI, a forwarding entry) holds no enabled set: every plugin is refused, with no fallback.
  const elsewhere = hostEnabledPlugins({ projects: { openRuntimes: () => [] }, homePlugins: () => undefined });
  assert.equal(enabled(elsewhere, p1), false, "别的进程里查不到启用状态，分区一律拒");
  assert.equal(enabled(elsewhere, homeScope), false, "别的进程里查不到启用状态，Home 一律拒");
  // Through the one service the Host registers: not enabled is a C-09 refusal before any grant.
  const { service, close } = createHostPermissions(hostHome(t), hostSources({ open: ["p1"] }));
  t.after(close);
  assert.deepEqual(service.check(ask(p1, plugin, capability.action("notes.read"), "read")), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });
});

// User decision 103: what a plugin holds is what the supervisor serving it in this scope says its installation was granted (`heldPermissions`:
// declared in its Manifest and granted), nothing stored beside it.
test("权限宿主：插件持有某许可只看为该分区服务的监督器里它的 Manifest 与安装授权；项目插件只在自己的分区，停用、卸载或非插件一律不持有", (t) => {
  const uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "";
  const supervisor = (input: { enabled: boolean; declared: readonly string[]; granted: readonly string[] }) => ({
    enabledPluginIds: () => input.enabled ? [uuid] : [],
    manifest: (id: string) => input.enabled && id === uuid ? { permissions: input.declared.map(permission => ({ permission, reason: "" })) } : undefined,
    grantsOf: (id: string) => input.enabled && id === uuid ? input.granted : undefined,
  });
  const holds = (sources: HostEnabledPlugins, scope: PermissionScope, subject: PermissionSubject = plugin) =>
    hostPermissionAnswers(sources).holdsPermission(subject, scope, "functions:manage");
  const project = (set: ReturnType<typeof supervisor>): HostEnabledPlugins => ({ partition: id => id === "p1" ? [set] : [], home: () => undefined });
  const granted = supervisor({ enabled: true, declared: ["functions:manage"], granted: ["functions:manage"] });
  assert.equal(holds(project(granted), p1), true, "项目插件在自己的分区持有");
  assert.equal(holds(project(granted), { kind: "partition", partitionId: "p2" }), false, "别的分区没有为它服务的监督器");
  assert.equal(holds(project(granted), homeScope), false, "项目插件在 Home 不持有");
  assert.equal(holds(project(supervisor({ enabled: true, declared: ["functions:manage"], granted: [] })), p1), false, "声明了没授予");
  assert.equal(holds(project(supervisor({ enabled: true, declared: [], granted: ["functions:manage"] })), p1), false, "授予了却没声明");
  assert.equal(holds(project(supervisor({ enabled: false, declared: ["functions:manage"], granted: ["functions:manage"] })), p1), false, "停用或卸载后不持有");
  assert.equal(holds({ partition: () => [], home: () => granted }, p1), true, "Home 级插件为每个分区服务");
  assert.equal(holds(project(granted), p1, { kind: "assistant" }), false, "只有插件持有 Manifest 许可");
  assert.equal(holds(project(granted), p1, { kind: "mcp_client", clientId: "codex" }), false);
  // Through the one service: a project plugin granted the permission edits a rule in its partition; disabled, its next check is refused.
  let on = true;
  const live = supervisor({ enabled: true, declared: ["functions:manage"], granted: ["functions:manage"] });
  const sources: HostEnabledPlugins = { partition: id => id === "p1" && on ? [live] : [], home: () => undefined };
  const { service, close } = createHostPermissions(hostHome(t), sources);
  t.after(close);
  const edit = (scope: PermissionScope) => service.check(ask(scope, plugin, capability.assetEdit("judgment-rule", "r1"), "local_write"));
  assert.deepEqual(edit(p1), { verdict: "allow", via: "manage_permission" });
  assert.deepEqual(edit(homeScope), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" }, "项目插件不在 Home 改规则");
  on = false;
  assert.deepEqual(edit(p1), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" });
});

test("权限宿主 C-03：路径地板只认已解析的真实路径——相对、带 ..、经过链接的一律拒，本人也挡", (t) => {
  const home = hostHome(t), folder = join(home, "folder"), linked = join(home, "linked");
  mkdirSync(folder);
  writeFileSync(join(folder, "a.txt"), "a");
  symlinkSync(folder, linked);
  const floor = (resourcePath: string) => hostPermissionAnswers(hostSources()).pathFloor(ask(p1, { kind: "human" }, capability.dirRead("d1"), "read", { caller: me("p1", pressed), resourcePath }));
  assert.equal(floor(join(folder, "a.txt")), undefined);
  assert.equal(floor(join(folder, "not-yet.txt")), undefined, "还没写出的文件按它所在的目录判断");
  for (const path of [join(linked, "a.txt"), join(linked, "not-yet.txt"), `${folder}/../folder/a.txt`, "folder/a.txt", `${folder}/a\0.txt`]) {
    assert.equal(floor(path), "C-03", path);
  }
});

test("权限宿主 C-03：读、写和删除都拒绝悬空链接与被换成链接的根", t => {
  const home = hostHome(t), root = join(home, "folder"), other = join(home, "other");
  mkdirSync(root);
  mkdirSync(other);
  writeFileSync(join(other, "file.txt"), "other");
  const missing = join(root, "missing"), dangling = join(root, "link");
  symlinkSync(join(other, "missing"), dangling);
  const host = hostPermissionAnswers(hostSources());
  const floor = (resourcePath: string, effect: EffectClass) => host.pathFloor(ask(p1, { kind: "human" },
    effect === "read" ? capability.dirRead("d1") : capability.dirWrite("d1"), effect, { caller: me("p1", pressed), resourcePath }));
  const effects = ["read", "local_write", "destructive"] as const;
  for (const effect of effects) {
    assert.equal(floor(missing, effect), undefined);
    assert.equal(floor(dangling, effect), "C-03");
    assert.equal(floor(join(dangling, "child"), effect), "C-03");
  }
  renameSync(root, join(home, "original"));
  symlinkSync(other, root);
  for (const effect of effects) {
    assert.equal(floor(join(root, "file.txt"), effect), "C-03");
    assert.equal(floor(missing, effect), "C-03");
  }
});

test("权限宿主：恢复 Home 释放连接后，库里已没有的授权不再放行", async (t) => {
  const home = hostHome(t), uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "";
  const { service, close } = createHostPermissions(home, hostSources({ open: ["p1"], home: [uuid] }));
  t.after(close);
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.send"), origin: "explicit_grant" });
  const send = ask(p1, plugin, capability.action("notes.send"), "external_send");
  assert.equal(service.check(send).verdict, "allow");
  // The restore puts back a library without this grant, then releases the Home's connections.
  withHomeDatabase(home, PERMISSIONS_HOME_TABLES, library => { library.writer.exec("DELETE FROM permission_grants"); });
  releaseHeldHomeSqlite(home);
  assert.equal(service.check(send).verdict, "prompt");
  assert.equal(service.check(ask(p1, plugin, capability.action("notes.read"), "read", { caller: { principal: { kind: "plugin", plugin_uuid: uuid }, project_id: "p2" } })).verdict,
    "deny", "没勾选的跨空间照旧拒");
});

test("对话板规则 P3：只问宿主唯一的权限服务——同空间启用插件可读写，跨空间、停用、个人空间没勾选的一律拒，问不出来也拒", async (t) => {
  const uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "";
  const enabledAtHome = [uuid];
  const { service, close } = createHostPermissions(hostHome(t), hostSources({ open: ["p1", "p2"], home: enabledAtHome }));
  t.after(close);
  const board = hostBoardPermission(service);
  const ask = (caller: { project_id: string; plugin_id: string }, project: string, action: "read" | "write") => board({ caller, target: { project }, action });
  const notes = { project_id: "p1", plugin_id: uuid };
  assert.equal(ask(notes, "p1", "read"), true, "同空间、已启用：读按同域默认放行");
  assert.equal(ask(notes, "p1", "write"), true, "同空间、已启用：写按同域默认放行");
  assert.equal(ask(notes, "p2", "read"), false, "两个普通空间互不相通（C-11）");
  assert.equal(ask({ project_id: "p1", plugin_id: "7f1e2d3c-4b5a-4968-8776-655443322110" }, "p1", "read"), false, "没启用的插件（C-09）");
  // Disabling the plugin is heard at the next call, with nothing cached in the rule (C-09).
  enabledAtHome.length = 0;
  assert.equal(ask(notes, "p1", "read"), false, "停用以后即时拒");
  enabledAtHome.push(uuid);
  // The Assistant's personal work (`home`) is the personal space: another space's board only once the person ticks it there.
  const assistant = { project_id: "home", plugin_id: "system.assistant" };
  assert.equal(ask(assistant, "home", "write"), true, "助理在自己的个人对话板上照常读写");
  assert.equal(ask(assistant, "p2", "read"), false, "个人空间没勾选 p2");
  const personal: PermissionScope = { kind: "partition", partitionId: "personal" };
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceCross, enabled: true });
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p2"), enabled: true });
  assert.equal(ask(assistant, "p2", "read"), true, "勾选以后可读");
  // No answer is a refusal: no service in this process, or a check that throws.
  assert.equal(hostBoardPermission(undefined)({ caller: notes, target: { project: "p1" }, action: "read" }), false);
  const broken = { ...service, check: () => { throw new Error("library unreadable"); } };
  assert.equal(hostBoardPermission(broken)({ caller: assistant, target: { project: "home" }, action: "read" }), false);
});
test("SUBJ-02 C-11: local access requires a stored Home grant, even for a matching one-time call", async t => {
  const library = permissionLibrary(t), service = library.open();
  for (const cap of [capability.localFiles, capability.localNetwork]) {
    const scope = { kind: "home" } as const;
    const grant = { subjectKey: pluginKey, capability: cap, origin: "explicit_grant" } as const;
    const request = ask(scope, plugin, cap, "read");
    const { grantId } = await service.recordGrant(me(null), { ...grant, scope, lifespan: "once", call_id: "local" });
    assert.equal(service.check({ ...request, caller: { ...request.caller, call_id: "local" }, once_grant_id: grantId }).verdict, "deny");
    await service.recordGrant(me(), { ...grant, scope: p1 });
    assert.equal(service.check(ask(p1, plugin, cap, "read")).verdict, "deny");
    assert.equal(service.check(request).verdict, "deny");
    await service.recordGrant(me(null), { ...grant, scope });
    assert.equal(library.open().check(request).verdict, "allow");
    await service.patchToggle(me(null), { ...grant, scope, enabled: false });
    assert.equal(library.open().check(request).verdict, "deny");
  }
});

test("PERM-T07 copyGrantsFrom rejects non-plugin identities before writing any successor rows", async t => {
  const library = permissionLibrary(t), service = library.open();
  assert.equal(plugin.kind, "plugin");
  const original = plugin.pluginUuid;
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.send"), origin: "explicit_grant" });
  for (const invalid of ["", "assistant", "system:unbound", "plugin:" + original]) {
    await assert.rejects(service.copyGrantsFrom!(me(), original, invalid), { code: "actions.input_invalid" });
    await assert.rejects(service.copyGrantsFrom!(me(), invalid, original), { code: "actions.input_invalid" });
    assert.equal(library.rows(), 1);
  }
});
