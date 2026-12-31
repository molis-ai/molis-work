import { setServiceSwitch } from "./fixtures/runtime-grants.js";
import { startService } from "./fixtures/integration-plugins.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, actionReachesAudience, type ActionCallContext, type ActionProvider, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { TRUSTED_REVIEW_OWNER_INPUT_SCHEMA, type ProjectApprovalRuleScope, type ProjectTrustedDecision, type TrustedReviewCommand } from "@molis-ai/molis-work-contracts/services/project-approvals";
import { ActionService, withCallId, withTrustedDecision } from "@molis-ai/molis-work-kernel";
import { defineAction } from "@molis-ai/molis-work-plugin-sdk";
import { feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { createPermissionService, projectApprovalReplica, projectApprovalRules, projectReviewDecisions, PERMISSIONS_HOME_TABLES,
  PROJECT_APPROVALS_SCHEMA_SQL, type PermissionHost } from "@molis-ai/molis-work-service-permissions";
import { capability, permissionSubjectOf, type EffectClass, type PermissionCaller, type PermissionCheckRequest, type PermissionGrantInput, type PermissionRevokedEvent, type PermissionScope,
  type PermissionSubject, type UnifiedPermissionService, permissionScopeKey, subjectKeyOf } from "@molis-ai/molis-work-contracts/platform/permissions";
import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { shelfActions, shelfManifest } from "@molis-ai/molis-work-module-shelf/surface";
import { agentAuthorizationActions } from "@molis-ai/molis-work-contracts/services/agent-host";
import { placementActions } from "@molis-ai/molis-work-contracts/services/placement";
import { FUNCTIONS_PROVIDER_ID, functionAuthoringActions, functionsActionProvider } from "@molis-ai/molis-work-module-judgment-rules";
import {
  connectionEffectGuard, connectorCliActions, connectorLocalActions, pluginBindingScope, requireConnectionForCaller,
} from "@molis-ai/molis-work-service-connectors/testing";
import { connectorManagementActions, connectorRecordActions, withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { PROJECT_ROOT_SCHEMA_SQL } from "@molis-ai/molis-work-module-projects";
import { LocalSqliteStorage, isPathWithin, releaseHeldHomeSqlite, withHomeDatabase } from "@molis-ai/molis-work-storage";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  actionPermission, AssistantStore, charactersProvider, createHostPermissions, createMolisWorkLocalHost, hostBoardPermission, hostEnabledPlugins,
  type HostEnabledPlugins, hostJudgmentRuleEditPermission, hostPermissionAnswers, molisWorkHostProjectReference, pluginReachesPersonalSpace,
  recordInstallConsent, recordProjectEnabledConsentAtHome, seedDemoBoard, servicePermission, SkillAuthoringService, webSearchActions,
} from "@molis-ai/molis-work-app-local-host/testing";
import { openCharacters } from "./fixtures/characters-store.js";
import { charactersActions } from "@molis-ai/molis-work-module-characters";
import { connectionsActionProvider } from "../apps/local-host/dist/connector-actions.js";
import { homePermissionServiceFor } from "../apps/local-host/dist/permission-host.js";
import { notePageCommand } from "../apps/local-host/dist/plugin-callers.js";
import { openFunctionsService } from "../apps/local-host/dist/judgment-rules-host.js";
import { resolveMcpActionContext } from "../apps/local-host/dist/mcp-action-client.js";

const at = "2026-11-14T09:00:00.000Z";
const person = { actor_id: "actual-person", source: { kind: "person", actor_id: "actual-person",
  entry: { source: "web", conversation_ref: "web:approvals", message_ref: "web:click" } } } as const satisfies
  Pick<ProjectTrustedDecision, "actor_id" | "source">;
/** What a management entry (the CLI, the management MCP) would say of itself: it never records a decision. */
const managementEntry = { source: "management", conversation_ref: "management:p1", message_ref: "management:call" } as never;
const original = { kind: "trusted-decision", project_id: "p1", scope: "project", plugin_id: "0420c694-8c8b-4234-8a69-735df17e0c58",
  install_id: "current", installation_generation: "generation-2" } as const;
const request: TrustedReviewCommand = { reference: { owner: original, id: "proposal-choice-1", version: "v4" },
  choice_id: "accept", request_key: "actual-click" };
const frozen = { title: "Only these words", version: 4 };
const coverage = { review: {
  target: { owner: { kind: "plugin", scope: "project", project_id: "p1", plugin_id: original.plugin_id,
    install_id: original.install_id, installation_generation: original.installation_generation, provider_id: "note-provider" },
  subject: { kind: "note", id: "n1" }, version: "4" }, requirements: [],
} } satisfies Pick<ProjectTrustedDecision, "review">;
const current = { beforeEffect: async () => undefined, assertCurrent() {} };

function projectLibrary(t: TestContext) {
  const storage = new LocalSqliteStorage(":memory:");
  t.after(() => storage.close());
  storage.db.exec(PROJECT_ROOT_SCHEMA_SQL + PROJECT_APPROVALS_SCHEMA_SQL);
  storage.db.prepare("INSERT INTO project_root(project_id, created_at) VALUES (?, ?),(?, ?)").run("p1", at, "p2", at);
  return storage.db;
}

test("APR-19 SUP-07 P1-05: project approval rules keep distinct per-project revisions and allow single-user saves without CAS blocking", async t => {
  const db = projectLibrary(t);
  const first = projectApprovalRules(db, "p1"), second = projectApprovalRules(db, "p2");
  assert.notEqual(first.read().revision, second.read().revision);
  const saved = await second.change({ kind: "set", scope: { kind: "project_default" }, requires_person: true, reason: "" }, person.actor_id, at, current);
  assert.equal(saved.rules.length, 1);
  assert.equal(first.read().rules.length, 0, "projects remain isolated");
});

test("APR-19 platform sync merges the original decisions and rule revisions, keeps local history and rejects changed immutable records", async t => {
  const from = projectLibrary(t), to = projectLibrary(t);
  const sender = projectApprovalReplica(from, "p1", "same-space", () => undefined);
  let revoke = false;
  const receiver = projectApprovalReplica(to, "p1", "same-space", () => {
    if (revoke) throw new ActionError("actions.forbidden", "sync selection revoked", { text_key: "" });
  });
  const source = projectReviewDecisions(from, "p1"), copy = projectReviewDecisions(to, "p1");
  const originalRecord = from.transaction(() => source.commit(request, person, frozen, coverage, at, current.assertCurrent).record).immediate();
  const rules = projectApprovalRules(from, "p1");
  const saved = await rules.change({ kind: "set", scope: { kind: "project_default" },
    requires_person: true, reason: "require confirmation" }, person.actor_id, at, current);
  const first = sender.next()!;
  assert.ok(first);
  const sent = { ...first, revision: 1 };
  // A decision that says it came from a management entry is not a person's, on this device or arriving from another one.
  const elsewhere = projectLibrary(t), other = projectApprovalReplica(elsewhere, "p1", "same-space", () => undefined);
  const claimed = structuredClone(first.value) as { decisions: Array<{ record_json: string }> }, claim = JSON.parse(claimed.decisions[0]!.record_json) as ProjectTrustedDecision;
  claimed.decisions[0]!.record_json = JSON.stringify({ ...claim, source: { ...claim.source, entry: managementEntry } });
  other.receive({ ...sent, value: claimed });
  assert.equal(other.conflicts().length, 1);
  assert.equal(projectReviewDecisions(elsewhere, "p1").read(originalRecord.decision_id), null);
  receiver.receive(sent);
  receiver.receive(sent, { retry: true });
  sender.acknowledge(first.key, first.operationId, 1);
  assert.deepEqual(copy.read(originalRecord.decision_id), originalRecord);
  assert.equal(projectApprovalRules(to, "p1").page().project_default_requires_person, true);
  await rules.change({ kind: "withdraw", id: saved.rules[0]!.id, reason: "ended" }, person.actor_id, at, current);
  const second = sender.next()!;
  const cursor = receiver.cursor();
  revoke = true;
  assert.throws(() => receiver.cursor(), { code: "actions.forbidden" });
  assert.throws(() => receiver.receive({ ...second, revision: 2 }), { code: "actions.forbidden" });
  revoke = false;
  assert.equal(receiver.cursor(), cursor);
  receiver.receive({ ...second, revision: 2 });
  assert.equal(projectApprovalRules(to, "p1").page().project_default_requires_person, false);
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

test("APR-19 a synced rule and its local replacement refer to the same scope regardless of JSON spacing or key order", async t => {
  const from = projectLibrary(t), to = projectLibrary(t);
  const sender = projectApprovalReplica(from, "p1", "same-space", () => undefined);
  const receiver = projectApprovalReplica(to, "p1", "same-space", () => undefined);
  const owner = { kind: "plugin", plugin_id: original.plugin_id } as const;
  const subject = { kind: "folder", id: "shared" };
  const scope = { kind: "object", owner, subject } as const;
  const source = projectApprovalRules(from, "p1"), local = projectApprovalRules(to, "p1");
  const first = await source.change({ kind: "set", scope, requires_person: true }, person.actor_id, at, current);
  const sent = sender.next()!;
  const value = structuredClone(sent.value) as { rules: { scope_json: string }[] };
  const spaced = JSON.stringify({ subject, owner, kind: scope.kind }, null, 2);
  value.rules[0]!.scope_json = spaced;
  receiver.receive({ ...sent, revision: 1, value });
  assert.deepEqual(receiver.conflicts(), []);
  const active = () => local.read(false, owner).rules.map(rule => [rule.scope, rule.requires_person]);
  assert.deepEqual(active(), [[scope, true]]);
  assert.equal(value.rules[0]!.scope_json, spaced, "the original sync message stays intact");
  await local.change({ kind: "set", scope, requires_person: false }, person.actor_id, at, current);
  assert.equal(local.read(false).rules.length, 1);
  assert.deepEqual(active(), [[scope, false]]);
  assert.equal(local.read().rules.find(rule => rule.id === first.rules[0]!.id)?.state, "replaced");
  sender.acknowledge(sent.key, sent.operationId, 1);
  const replacement = receiver.next()!;
  sender.receive({ ...replacement, revision: 2 });
  assert.deepEqual(sender.conflicts(), []);
  assert.deepEqual(source.read(), local.read());
});

test("APR-18/19: a decision joins the business write, rolls back on a late refusal, and replays only the original command", t => {
  const db = projectLibrary(t), p1 = projectReviewDecisions(db, "p1"), p2 = projectReviewDecisions(db, "p2");
  db.exec("CREATE TABLE fixture_notes (id TEXT PRIMARY KEY, title TEXT NOT NULL)");
  const note = () => db.prepare("SELECT title FROM fixture_notes").all();
  const count = () => db.prepare("SELECT COUNT(*) AS n FROM project_review_decisions").get();
  assert.throws(() => p1.commit(request, person, frozen, coverage, at, current.assertCurrent), { code: "actions.forbidden" });
  assert.throws(() => db.transaction(() => p1.commit(request, { ...person, source: { ...person.source, entry: managementEntry } }, frozen, coverage, at, current.assertCurrent)).immediate(),
    { code: "actions.forbidden" }, "no decision comes from a management entry");
  assert.deepEqual(count(), { n: 0 });
  assert.throws(() => db.transaction(() => {
    p1.commit(request, person, frozen, coverage, at, current.assertCurrent);
    db.prepare("INSERT INTO fixture_notes VALUES (?, ?)").run("n1", frozen.title);
    throw new ActionError("actions.expired", "entry revoked before commit", { text_key: "" });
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

test("APR-19 SUP-07: project rules keep history and revision, allow LWW local saves, and cannot be weakened by an object rule or crossed between owners", async t => {
  const db = projectLibrary(t), p1 = projectApprovalRules(db, "p1"), p2 = projectApprovalRules(db, "p2");
  const make = (scope: ProjectApprovalRuleScope, requires_person: boolean, reason = "original") =>
    p1.change({ kind: "set", scope, requires_person, reason }, person.actor_id, at, current);
  const project = { kind: "project_default" } as const;
  let policy = await make(project, true);
  // SUP-07 / D6: consecutive local rule saves succeed LWW without CAS blocking and keep replaced history for undo.
  policy = await make(project, false);
  assert.equal(p1.page().project_default_requires_person, false);
  policy = await make(project, true);
  assert.equal(p1.page().project_default_requires_person, true);
  const owner = { kind: "plugin", plugin_id: "0420c694-8c8b-4234-8a69-735df17e0c58" } as const;
  const otherOwner = { kind: "plugin", plugin_id: "3879db7a-ed47-49e6-ae11-0e3b43c63c5d" } as const;
  const object = { kind: "object", owner, subject: { kind: "folder", id: "work" } } as const;
  policy = await make(object, false);
  assert.equal(p1.page().project_default_requires_person, true);
  assert.equal(p1.read(false, owner).rules.some(rule => rule.scope.kind === "object" && rule.requires_person === false), true);
  policy = await make(project, false);
  const parent = { kind: "folder", id: "parent" };
  policy = await make({ kind: "ancestor_minimum", owner, subject: parent }, true);
  assert.equal(p1.page().project_default_requires_person, false);
  assert.equal(p1.read(false, owner).rules.some(rule => rule.scope.kind === "ancestor_minimum" && rule.requires_person === true), true);
  assert.equal(p1.read(false, otherOwner).rules.some(rule => rule.scope.kind === "ancestor_minimum"), false);
  assert.equal(p2.page().project_default_requires_person, false);
  assert.deepEqual(p2.read(false).rules, []);
  const ancestor = policy.rules.find(rule => rule.scope.kind === "ancestor_minimum")!;
  await p1.change({ kind: "withdraw", id: ancestor.id, reason: "user removed" }, person.actor_id, at, current);
  const after = p1.read(), withdrawn = after.rules.find(rule => rule.id === ancestor.id)!;
  assert.equal(after.revision, p1.read(false).revision);
  assert.equal(p1.read(false, owner).rules.some(rule => rule.scope.kind === "ancestor_minimum"), false);
  assert.equal(withdrawn.reason, "original");
  assert.deepEqual([withdrawn.revision, withdrawn.changed_by, withdrawn.change_reason], [2, person.actor_id, "user removed"]);
  assert.equal(after.rules.filter(rule => rule.state === "replaced").length, 3);
});

test("APR-17/18: the action gateway only spends the original proof once and rechecks it at the actual write", async t => {
  const db = projectLibrary(t), service = new ActionService();
  db.exec("CREATE TABLE fixture_notes (title TEXT)");
  const action = { capability_id: "example.notes.accept", provider_id: "notes-provider" } satisfies ExactActionReference;
  const caller: ActionCallContext = { actor_id: person.actor_id, project_id: original.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: [], user_action: person.source.entry };
  const seen = () => db.prepare("SELECT title FROM fixture_notes").all();
  let active = true, entered = 0;
  let afterEnter = () => {};
  const declared = defineAction({ capability_id: action.capability_id, operation: "command",
    action: { title: "Accept note", description: "Save the exact reviewed note", kind: "operation", effect: "local_write", scope: "project",
      requires_trusted_decision: true, trusted_decision_request: { capability_id: "example.notes.review" },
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
  const reader = defineAction({ capability_id: "example.notes.review", operation: "query",
    action: { title: "Read note", description: "Read the original note", kind: "query", effect: "read", scope: "project", audiences: ["user"],
      permissions: [], subject_kinds: ["note"], input_schema: TRUSTED_REVIEW_OWNER_INPUT_SCHEMA } }, () => null);
  service.registerProvider({ provider: { provider_id: action.provider_id, title: "Notes", kind: "plugin" },
    definitions: [reader.definition, declared.definition], handlers: [reader.handler, declared.handler] });
  const input = { title: "reviewed version" };
  const proof = { actor_id: caller.actor_id, project_id: "p1", entry: person.source.entry, action, input,
    assertCurrent() { if (!active) throw new ActionError("actions.expired", "expired original request", { text_key: "" }); } };
  await assert.rejects(service.invoke({ ...caller, user_action: { ...person.source.entry } }, action, input), { code: "actions.forbidden" });
  await assert.rejects(service.invoke({ ...caller, audience: "agent", principal: { kind: "assistant" } }, action, input), { code: "actions.forbidden" });
  await assert.rejects(withTrustedDecision(proof, () => service.invoke(caller, action, { title: "different input" })), { code: "actions.forbidden" });
  await assert.rejects(withTrustedDecision({ ...proof, entry: managementEntry }, () => service.invoke({ ...caller, user_action: managementEntry }, action, input)), { code: "actions.forbidden" });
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
    review: {
      target: {
        owner: { kind: "system", scope: "project", project_id: "p1", provider_id: "system.acceptance" },
        subject: { kind: "todo_item", id: "todo-1" },
        version: "v1",
      },
      requirements: [],
    },
  } satisfies Pick<ProjectTrustedDecision, "review">;
  const committed = from.transaction(() =>
    projectReviewDecisions(from, "p1").commit(systemCommand, person, frozen, systemReview, at, current.assertCurrent).record,
  ).immediate();
  const outbound = sender.next()!;
  assert.ok(outbound);
  receiver.receive({ ...outbound, revision: 1 });
  assert.deepEqual(projectReviewDecisions(to, "p1").read(committed.decision_id), committed);

  for (const mutate of [
    (record: Record<string, unknown>) => ({ ...record, reference: { ...(record.reference as object), owner: { ...systemOwner, provider_id: "system.other" } } }),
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
    kind: "set", scope: { kind: "project_default" },
    requires_person: false, reason: "device-a relax",
  }, person.actor_id, at, current);
  await toRules.change({
    kind: "set", scope: { kind: "project_default" },
    requires_person: true, reason: "device-b strict",
  }, person.actor_id, at, current);

  const outbound = sender.next()!;
  assert.ok(outbound);
  receiver.receive({ ...outbound, revision: 1 });
  assert.equal(receiver.conflicts().length, 1);
  assert.equal(toRules.page().project_default_requires_person, true);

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
    kind: "set", scope: { kind: "project_default" },
    requires_person: true, reason: "strict",
  }, person.actor_id, at, current);
  dualDb.prepare(`INSERT INTO project_approval_rules
    (id, project_id, scope_json, rule_order, requires_person, revision, state, created_by, created_at, reason)
    VALUES (?, ?, ?, ?, ?, 1, 'active', ?, ?, ?)`)
    .run("dual-false-later", "p1", "{\"kind\":\"project_default\"}", 99, 0, person.actor_id, at, "later-false");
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
const grantsReader = { ...me(), actor_id: "local-person", audience: "user" as const, permissions: [] };
/** The press on a protected entry the Host signs into the person's own call (`user_action`). */
const pressed: Pick<PermissionCaller, "user_action"> = { user_action: { source: "web", conversation_ref: "web:approvals", message_ref: "web:click" } };
/** Every caller that is not the person acting directly. */
const notThePerson: readonly PermissionCaller[] = [
  { principal: { kind: "assistant" }, project_id: "p1" },
  { principal: { kind: "plugin", plugin_uuid: "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11" }, project_id: "p1" },
  { principal: { kind: "mcp_client", client_id: "codex" }, project_id: "p1" },
  { principal: { kind: "scheduled_task", task_id: "t1" }, project_id: "p1" },
  { principal: { kind: "system" }, project_id: "p1" },
  me("p1", { delegated_by: "notes" }),
  me("p1", { judgment_use: { use_id: "s" } }),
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

test("113 P3 C-08 C-09 权限服务：平台服务的执行与外发只认本人安装、启用时记下的长期允许，不走同域默认、不弹卡；读与本机写按同域默认；停用、收回即拒，再次启用不解除收回", async (t) => {
  const { open, enable } = permissionLibrary(t), service = open();
  const use = (permission: string, effect: EffectClass) => service.check(ask(p1, plugin, capability.service(permission), effect));
  assert.deepEqual(use("artifact:read", "read"), { verdict: "allow", via: "scope_default" });
  assert.deepEqual(use("model:invoke", "local_write"), { verdict: "allow", via: "scope_default" });
  const notHeld = { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.service_not_held" };
  assert.deepEqual(use("terminal:run", "exec"), notHeld, "没记下允许的执行不放行，也不弹卡");
  assert.deepEqual(use("sources:pull_public_feed", "external_send"), notHeld, "没记下允许的外发不放行，也不弹卡");
  // What the Host's install, enable or add records (`recordInstallConsent`): the space's services in the space, this computer's in the Home.
  const manifest = { plugin_uuid: plugin.kind === "plugin" ? plugin.pluginUuid : "", permissions: ["terminal:run", "sources:pull_public_feed", "local-tools:read", "model:invoke"]
    .map(permission => ({ permission, reason: "fixture" })) };
  await recordInstallConsent(service, manifest, "p1", me());
  assert.equal(use("terminal:run", "exec").verdict, "allow");
  assert.equal(use("sources:pull_public_feed", "external_send").verdict, "allow");
  assert.equal(use("local-tools:read", "exec").verdict, "allow", "本机的服务记在 Home，在这个空间也算");
  assert.equal(service.check(ask({ kind: "partition", partitionId: "p2" }, plugin, capability.service("terminal:run"), "exec")).verdict, "deny", "记在 p1 的不带到别的空间");
  assert.deepEqual(use("connections:use", "external_send"), notHeld, "只放行 Manifest 写了、记下了的那一项");
  // 113 P3 review: a Home-scope allow counts in a space only for a service that reaches this computer itself (THIS_COMPUTER_SERVICES).
  await service.patchToggle(me(null), { scope: { kind: "home" }, subjectKey: pluginKey, capability: capability.service("connections:use"), enabled: true });
  assert.deepEqual(use("connections:use", "external_send"), notHeld, "Home 里的允许只对本机那几项算，别的服务只认本空间记下的");
  assert.deepEqual((await service.listGrants(grantsReader, { subjectKey: pluginKey, capabilityPrefix: capability.service("model:invoke") })).items, [], "读与本机写不记");
  enable(plugin, false);
  assert.equal(use("terminal:run", "exec").verdict, "deny", "停用后即拒（C-09）");
  enable(plugin, true);
  // The person turns one off: it stays off, and enabling again records nothing over it.
  const [sending] = (await service.listGrants(grantsReader, { subjectKey: pluginKey, capabilityPrefix: capability.service("sources:pull_public_feed") })).items;
  await service.revoke(me(), sending!.grantId);
  assert.equal(use("sources:pull_public_feed", "external_send").verdict, "deny", "收回后即拒（C-09）");
  await recordInstallConsent(service, manifest, "p1", me());
  assert.equal(use("sources:pull_public_feed", "external_send").verdict, "deny", "再次启用不解除本人的收回");
  assert.equal(use("terminal:run", "exec").verdict, "allow", "别的项照旧");
});

test("113 P3 U8 C-09 权限服务：本人关掉某一个动作存成拒绝，只拒这一项、同空间别的动作照旧按同域默认；再次启用或安装同意不解除，本人重新打开才回到默认", async (t) => {
  const { open, enable } = permissionLibrary(t), service = open();
  const read = (id: string) => service.check(ask(p1, plugin, capability.action(id), "read"));
  await service.patchToggle(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.read"), enabled: false });
  assert.deepEqual(read("notes.read"), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.explicit" }, "关掉的那一项被拒");
  assert.deepEqual(read("notes.list"), { verdict: "allow", via: "scope_default" }, "没关的照旧按同域默认，不变成逐项白名单");
  enable(plugin, false); enable(plugin, true);
  await service.recordActionGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.read"), source: "install_consent" });
  assert.equal(read("notes.read").verdict, "deny", "再次启用、安装时的同意都不解除本人的关闭");
  await service.patchToggle(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.read"), enabled: true });
  assert.equal(read("notes.read").verdict, "allow", "本人重新打开后放行");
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
  assert.equal(service.check(purge(me("p1", { judgment_use: { use_id: "s" }, ...pressed }))).verdict, "prompt", "场景代跑不算本人");
  assert.equal(service.check(ask(p1, { kind: "human" }, capability.assetEdit("skill", "s1"), "local_write")).verdict, "deny");
  // The person's own acts: ordinary ones pass, their own destructive act passes on their press, and the act itself is a lasting grant.
  assert.equal(service.check(purge(me())).verdict, "prompt");
  assert.deepEqual(service.check(purge(me("p1", pressed))), { verdict: "allow", via: "action_as_grant" });
  assert.deepEqual(service.check(ask(p1, { kind: "human" }, capability.assetEdit("skill", "s1"), "local_write", { caller: me() })), { verdict: "allow", via: "action_as_grant" });
  const { grantId } = await service.recordActionGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.dirRead("d1"), source: "os_picker" });
  const [saved] = (await service.listGrants(grantsReader, { subjectKey: pluginKey })).items;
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
      // 113 P3 U8: turning one action off is the person's alone; anyone else stores no deny.
      ["patchToggle off", () => service.patchToggle(caller, { scope: p1, subjectKey: pluginKey, capability: capability.action("mail.send"), enabled: false })],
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
  assert.equal(service.check(ask(p1, { kind: "human" }, capability.dirWrite("d1"), "local_write", { caller: me() })).verdict, "allow", "本人自己写不受影响");
  // The person chose cautious and turns read-write on: file writes pass, commands ask.
  await service.setProjectTrustTier(me(), "p1", "cautious"); heard.length = 0;
  await service.setDirectoryAccess(me(), "p1", "d1", "read-write");
  assert.equal(service.check(write).verdict, "allow", "谨慎档 + 可读写目录：写文件放行，不再问");
  assert.equal(service.check(command).verdict, "prompt", "谨慎档下命令仍然要问");
  const server: PermissionSubject = { kind: "mcp", serverId: "github" };
  library.enable(server, true);
  assert.equal(service.check(ask(p1, server, capability.dirWrite("d1"), "local_write")).verdict, "deny", "外部 MCP 服务不借目录的可读写写本机目录");
  await service.setProjectTrustTier(me(), "p1", "workspace-auto");
  const tiered = service.check(command);
  assert.ok(tiered.verdict === "allow" && tiered.via === "tier_default" && tiered.grantId, "高效工作区下命令放行，答复带档位授权 id");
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
  const mine = ask(p1, { kind: "human" }, capability.dirWrite("d2"), "destructive", { resourcePath: "/repo/docs/old.md", caller: me("p1", pressed) });
  assert.deepEqual(service.check(mine), { verdict: "allow", via: "action_as_grant" }, "本人点了删除就直接删");
});

test("权限服务 C-09：撤销同步通知并中止在途工作，之后不再放行；重启、重装、放宽都不撤、不通知", async (t) => {
  const library = permissionLibrary(t), service = library.open(), heard: PermissionRevokedEvent[] = [];
  service.onRevoked(event => heard.push(event));
  const key = { scope: p1, subjectKey: pluginKey, capability: capability.action("mail.send") };
  await service.recordGrant(me(), { ...key, origin: "explicit_grant", effect: "deny", source: "approval_card" });
  assert.equal(heard.length, 1, "P0-02 C-09: 首次写入显式 deny 立即通知撤权");
  heard.length = 0;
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
  assert.equal(service.check(ask(p1, plugin, key.capability, "external_send")).verdict, "deny");
  assert.equal(library.open().check(ask(p1, plugin, key.capability, "external_send")).verdict, "deny");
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
  const first = await service.listGrants(grantsReader, { subjectKey: pluginKey }, { page_size: 2 });
  assert.equal(first.items.length, 2);
  assert.ok(first.next_cursor);
  // SLIM-20-L1-cursor: equal privileges do not transfer a continuation, and each page checks the caller again.
  const resume = { cursor: first.next_cursor!, page_size: 2 };
  await assert.rejects(service.listGrants({ ...grantsReader, actor_id: "other" }, { subjectKey: pluginKey }, resume), { code: "actions.input_invalid" });
  await assert.rejects(service.listGrants(grantsReader, {}, resume), { code: "actions.input_invalid" });
  await assert.rejects(service.listGrants({ ...grantsReader, principal: { kind: "assistant" } }, { subjectKey: pluginKey }, resume), { code: "actions.forbidden" });
  const rest = await service.listGrants(grantsReader, { subjectKey: pluginKey }, { cursor: first.next_cursor!, page_size: 2 });
  assert.equal(rest.items.length, 1);
  assert.equal(rest.next_cursor, null);
  assert.equal((await service.listGrants(grantsReader, { capabilityPrefix: "action:notes." })).items.length, 3);
  const successor = "7f1e2d3c-4b5a-4968-8776-655443322110";
  assert.equal(await service.copyGrantsFrom!(me(), plugin.kind === "plugin" ? plugin.pluginUuid : "", successor), 3);
  assert.equal(service.check(ask(p1, { kind: "plugin", pluginUuid: successor }, capability.action("notes.a"), "external_send")).verdict, "allow");
});

test("权限服务：外部主体——本人启用的 MCP 客户端与本人加的 MCP 服务继承同域读写，宿主记录没启用就拒；网站、桌面应用只认长期授权", async (t) => {
  const library = permissionLibrary(t), service = library.open(), client: PermissionSubject = { kind: "mcp_client", clientId: "codex" };
  const read = ask(p1, client, capability.actionOf("notes", "notes.read"), "read"), save = ask(p1, client, capability.actionOf("notes", "notes.save"), "local_write");
  assert.deepEqual(service.check(read), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" }, "宿主记录没说本人启用过");
  library.enable(client, true);
  assert.deepEqual(service.check(read), { verdict: "allow", via: "scope_default" }, "本人启用的本机 MCP 客户端按 BLIND-14 继承同域读写");
  assert.deepEqual(service.check(save), { verdict: "allow", via: "scope_default" });
  for (const subject of [{ kind: "browser", origin: "https://example.com" }, { kind: "desktop_app", bundleId: "com.apple.Notes" }] as const) {
    assert.equal(service.check(ask(p1, subject, capability.operateSurface, "read")).verdict, "prompt", subject.kind);
  }
  const send = ask(p1, client, capability.actionOf("mail", "mail.send"), "external_send");
  const { grantId } = await service.recordGrant(me(), { scope: p1, subjectKey: "mcp_client:codex", capability: send.capability, origin: "explicit_grant", source: "approval_card" });
  assert.equal(service.check(send).verdict, "allow");
  await service.revoke(me(), grantId);
  assert.equal(service.check(send).verdict, "deny", "撤销后写入明确拒绝");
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

test("权限服务 C-10 C-11：copyGrantsFrom 按新插件声明能力求交复制允许、绝不复制 plugin:read-predecessor:*、保留全部显式拒绝", async (t) => {
  const { open } = permissionLibrary(t), service = open();
  const fromUuid = "0c4b7a52-3a51-4f0b-9a3e-1d9f1b6b7c11";
  const toUuid = "7f1e2d3c-4b5a-4968-8776-655443322110";
  const olderUuid = "11111111-2222-4333-8444-555555555555";
  const fromKey = `plugin:${fromUuid}`, toKey = `plugin:${toUuid}`;
  const declaredCap = capability.action("mail.send");
  const undeclaredCap = capability.action("mail.delete");
  const deniedCap = capability.action("mail.export");
  const predCap = `plugin:read-predecessor:${olderUuid}`;

  await service.recordGrant(me(), { scope: p1, subjectKey: fromKey, capability: declaredCap, origin: "explicit_grant", source: "approval_card" });
  await service.recordGrant(me(), { scope: p1, subjectKey: fromKey, capability: undeclaredCap, origin: "explicit_grant", source: "approval_card" });
  await service.recordGrant(me(), { scope: p1, subjectKey: fromKey, capability: predCap, origin: "action_as_grant", source: "install_consent" });
  await service.recordGrant(me(), { scope: p1, subjectKey: fromKey, capability: deniedCap, origin: "explicit_grant", effect: "deny", source: "approval_card" });
  // Target already carries its own explicit deny on declaredCap — copy must not lift it.
  await service.recordGrant(me(), { scope: p1, subjectKey: toKey, capability: declaredCap, origin: "explicit_grant", effect: "deny", source: "approval_card" });
  // Also test a second declared capability without target deny.
  const declaredCleanCap = capability.action("mail.reply");
  await service.recordGrant(me(), { scope: p1, subjectKey: fromKey, capability: declaredCleanCap, origin: "explicit_grant", source: "approval_card" });

  const copied = await service.copyGrantsFrom(me(), fromUuid, toUuid, { capabilities: [declaredCap, declaredCleanCap, predCap] });
  // Copies declaredCleanCap (allow) and deniedCap (deny even though not in capabilities).
  // Skips declaredCap (target already carries explicit deny — never stores a stray dormant allow beside deny, C-09),
  // undeclaredCap (allow not in capabilities), and predCap (plugin:read-predecessor:* never transfers).
  assert.equal(copied, 2);

  const heir: PermissionSubject = { kind: "plugin", pluginUuid: toUuid };
  assert.equal(service.check(ask(p1, heir, declaredCleanCap, "external_send")).verdict, "allow", "declared allow copied");
  assert.equal(service.check(ask(p1, heir, undeclaredCap, "destructive")).verdict, "prompt", "undeclared allow not copied (C-11)");
  assert.deepEqual(service.check(ask(p1, heir, predCap, "read")), { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.predecessor_not_held" }, "plugin:read-predecessor:* never copied and never falls through to scope_default (C-10)");
  assert.equal(service.check(ask(p1, heir, deniedCap, "external_send")).verdict, "deny", "source explicit deny still carried over");
  assert.equal(service.check(ask(p1, heir, declaredCap, "external_send")).verdict, "deny", "existing target deny is never lifted by copied allow");
  const heirRows = (await service.listGrants(grantsReader, { scopeKey: permissionScopeKey(p1), subjectKey: toKey }, { page_size: 20 })).items
    .map(row => `${row.capability}:${row.effect}`);
  assert.equal(heirRows.includes(`${declaredCap}:allow`), false, "no stray allow row stored alongside existing target deny (C-09)");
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
    await assert.rejects(service.listGrants(grantsReader, {}, { page_size }), (error: ActionError) => error.code === "actions.input_invalid", String(page_size));
  }
});

/** Makes the library refuse one write, as a full disk or a broken file would, so the transaction rolls back part way. */
const refuseWritesOf = (db: DatabaseSync, refused: string, subject?: string) =>
  db.exec(`CREATE TRIGGER refuse_${`${refused}${subject ?? ""}`.replace(/\W/gu, "_")} BEFORE INSERT ON permission_grants WHEN NEW.capability = '${refused}'${subject ? ` AND NEW.subject_key = '${subject}'` : ""}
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
  assert.equal(heard.length, 1, "P0-02 C-09: 预置显式 deny 触发一次撤权通知");
  heard.length = 0;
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
  return hostEnabledPlugins({ projects: { openRuntimes: () => runtimes }, shelf: () => home && { lifecycle: home } });
}
function hostHome(t: TestContext, close?: () => Promise<void> | undefined) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "molis-permission-host-")));
  t.after(async () => {
    try { await close?.(); }
    finally { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); }
  });
  return home;
}

/** Node runs after hooks in registration order. Close the running host before releasing the database or removing its files. */
function runningHost(t: TestContext) {
  let host: ReturnType<typeof createMolisWorkLocalHost> | undefined;
  const home = hostHome(t, () => host?.close());
  host = createMolisWorkLocalHost({ homeDirectory: home });
  return { home, host };
}
const homeScope: PermissionScope = { kind: "home" };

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
  const elsewhere = hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined });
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

test("权限宿主 C-03：路径地板只认已解析的真实路径且校验授权根——相对、带 ..、越根兄弟目录、未登记目录、经过链接的一律拒", (t) => {
  const home = hostHome(t), folder = join(home, "folder"), sibling = join(home, "folder-sibling"), linked = join(home, "linked");
  mkdirSync(folder);
  mkdirSync(sibling);
  writeFileSync(join(folder, "a.txt"), "a");
  writeFileSync(join(sibling, "escape.txt"), "x");
  symlinkSync(folder, linked);
  assert.equal(isPathWithin(folder, join(folder, "a.txt")), true);
  assert.equal(isPathWithin(folder, join(sibling, "escape.txt")), false, "P0-01 isPathWithin rejects sibling prefix trap");
  const answers = hostPermissionAnswers(hostSources(), {
    workspaceRoots: (partitionId, workspaceId) => partitionId === "p1" && (!workspaceId || workspaceId === "d1") ? [folder] : [],
  });
  const floor = (resourcePath: string, cap: string = capability.dirRead("d1")) =>
    answers.pathFloor(ask(p1, { kind: "human" }, cap, "read", { caller: me("p1", pressed), resourcePath }));
  assert.equal(floor(join(folder, "a.txt")), undefined);
  assert.equal(floor(join(folder, "not-yet.txt")), undefined, "还没写出的文件按它所在的目录判断");
  for (const path of [
    join(linked, "a.txt"),
    join(linked, "not-yet.txt"),
    `${folder}/../folder/a.txt`,
    "folder/a.txt",
    `${folder}/a\0.txt`,
    join(sibling, "escape.txt"),
  ]) {
    assert.equal(floor(path), "C-03", path);
  }
  assert.equal(floor(join(folder, "a.txt"), capability.dirWrite("d2")), "C-03", "unregistered workspace id is rejected");
  assert.equal(answers.pathFloor(ask(p1, plugin, capability.dirRead("d1"), "read", { resourcePath: join(folder, ".env") })), "C-03", "plugin credential path is rejected");
});

test("权限宿主 C-03：读、写和删除都拒绝悬空链接与被换成链接的根", t => {
  const home = hostHome(t), root = join(home, "folder"), other = join(home, "other");
  mkdirSync(root);
  mkdirSync(other);
  writeFileSync(join(other, "file.txt"), "other");
  const missing = join(root, "missing"), dangling = join(root, "link");
  symlinkSync(join(other, "missing"), dangling);
  const host = hostPermissionAnswers(hostSources(), {
    workspaceRoots: (partitionId, workspaceId) => partitionId === "p1" && (!workspaceId || workspaceId === "d1") ? [root] : [],
  });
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
  // The Assistant's personal work runs in the personal space (`personal`, 110-1e): another space's board only once the person ticks it there.
  const assistant = { project_id: "personal", plugin_id: "system.assistant" };
  assert.equal(ask(assistant, "personal", "write"), true, "助理在自己的个人对话板上照常读写");
  assert.equal(ask(assistant, "p2", "read"), false, "个人空间没勾选 p2");
  const personal: PermissionScope = { kind: "partition", partitionId: "personal" };
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceCross, enabled: true });
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p2"), enabled: true });
  assert.equal(ask(assistant, "p2", "read"), true, "勾选以后可读");
  // No answer is a refusal: no service in this process, or a check that throws.
  assert.equal(hostBoardPermission(undefined)({ caller: notes, target: { project: "p1" }, action: "read" }), false);
  const broken = { ...service, check: () => { throw new Error("library unreadable"); } };
  assert.equal(hostBoardPermission(broken)({ caller: assistant, target: { project: "personal" }, action: "read" }), false);
});

test("113 P 0a PW-2 PW-3 PW-4 PW-5 PW-6 PW-7 S-15 a plugin calling as itself reaches another provider's action only on the Host's one permission service's allow, a Home action by its effect too, and the person's connected account only on its own stored allow of connections:use", async (t) => {
  const uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "", other = "7f1e2d3c-4b5a-4968-8776-655443322110";
  const enabledAtHome = [uuid];
  const permissions = createHostPermissions(hostHome(t), hostSources({ open: ["p1", "p2"], home: enabledAtHome }));
  t.after(permissions.close);
  const { service } = permissions, permits = actionPermission(() => service);
  const provider: ActionProvider = { provider_id: "other-provider", title: "Other", kind: "plugin", plugin_id: other };
  const action = (capability_id: string, effect: EffectClass, scope: "home" | "project" = "project", permissions: readonly string[] = []) =>
    ({ capability_id, action: { effect, scope, permissions } });
  const calling = (project_id: string | null): ActionCallContext =>
    ({ actor_id: "local-person", audience: "plugin", principal: { kind: "plugin", plugin_uuid: uuid }, project_id, permissions: [] });
  const read = action("notes.read", "read"), write = action("notes.write", "local_write");
  // PW-6: in its own space an enabled plugin reaches another provider's read and local_write actions with no grant and no declaration (scope_default).
  assert.equal(permits(calling("p1"), read, provider), true);
  assert.equal(permits(calling("p1"), write, provider), true);
  assert.deepEqual(service.check(ask(p1, plugin, capability.action("notes.write"), "local_write")), { verdict: "allow", via: "scope_default" });
  // Its own provider's actions are its installation's own grants, not this question.
  assert.equal(permits(calling("p1"), action("notes.send", "external_send"), { ...provider, plugin_id: uuid }), true, "its own provider");
  // PW-5: a command, a send or a deletion without a grant is a prompt, which a plugin's call cannot answer: refused.
  for (const effect of ["exec", "external_send", "destructive"] as const) assert.equal(permits(calling("p1"), action(`notes.${effect}`, effect), provider), false, effect);
  // PW-4: the person's explicit deny for this plugin and this action refuses it, and only it.
  await service.recordGrant(me(), { scope: p1, subjectKey: pluginKey, capability: capability.action("notes.write"), origin: "explicit_grant", effect: "deny" });
  assert.equal(permits(calling("p1"), write, provider), false, "explicitly denied");
  assert.equal(permits(calling("p1"), read, provider), true, "the other action is unaffected");
  // PW-2: the space asked is always the caller's own, so this question never reaches another project's space (each project's own action
  // directory and the caller the Host issues for it hold that); where the plugin does not run, it is refused.
  const elsewhere = createHostPermissions(hostHome(t), hostSources({ open: ["p2"] }));
  t.after(elsewhere.close);
  assert.equal(actionPermission(() => elsewhere.service)(calling("p2"), read, provider), false, "a space the plugin does not run in");
  // PW-3: disabled now, refused at the next question with nothing cached (C-09); enabled again, allowed again.
  enabledAtHome.length = 0;
  assert.equal(permits(calling("p1"), read, provider), false, "disabled");
  enabledAtHome.push(uuid);
  assert.equal(permits(calling("p1"), read, provider), true, "enabled again");
  // A Home action is asked by its effect like any other (batch 113 P3, ruling 4). One that uses the person's connected account or key names
  // `connections:use`, so the calling plugin must hold that itself, as the stored allow its install or enable recorded; what the call carries
  // does not stand in for it. (Which of these a plugin reaches at all is the next test's: the settings themselves reach none.)
  const usesAccount = (definition: { action: { permissions: readonly string[] } }) => definition.action.permissions.includes("connections:use");
  const homeActions = [...Object.values(connectorRecordActions), ...Object.values(connectorManagementActions), ...Object.values(connectorLocalActions),
    ...Object.values(connectorCliActions), webSearchActions.query].filter(definition => definition.action.scope === "home");
  assert.ok(usesAccount(connectorRecordActions.read) && usesAccount(webSearchActions.query), "reading a connection's records and searching the web name connections:use");
  const mcpTool = action("system.connectors.mcp.c1.search", "read", "home", ["mcp:external", "connections:use"]);
  for (const definition of [...homeActions, mcpTool]) {
    const byEffect = definition.action.effect === "read" || definition.action.effect === "local_write";
    assert.equal(permits(calling("p1"), definition, provider), byEffect && !usesAccount(definition), `${definition.capability_id} asked by its effect`);
    assert.equal(permits({ ...calling("p1"), permissions: [...definition.action.permissions] }, definition, provider), byEffect && !usesAccount(definition),
      `${definition.capability_id}: the call's own permissions do not stand in for the stored allow`);
  }
  await recordInstallConsent(service, { plugin_uuid: uuid, permissions: [{ permission: "connections:use", reason: "fixture" }] }, "p1", me());
  for (const definition of [connectorRecordActions.read, webSearchActions.query, mcpTool]) assert.equal(permits(calling("p1"), definition, provider), true, `${definition.capability_id} once held`);
  assert.equal(permits(calling("p2"), mcpTool, provider), false, "held in p1 only");
  assert.equal(permits(calling("p1"), action("observation.report", "local_write", "home"), provider), true, "a Home action naming no permission");
  // PW-7: no service in this process is a refusal; so is any call that is not a plugin's own.
  assert.equal(actionPermission(() => undefined)(calling("p1"), read, provider), false, "no permission service");
  assert.equal(permits({ ...calling("p1"), principal: { kind: "assistant" } }, read, provider), false, "not a plugin principal");
});

test("113 P3 C-11 S-54 a project plugin reaches no Home connector setting, usage list or stored answer: of the person's connector actions only availability, a connected service's records and web search reach it", (t) => {
  // 统筹 12-05 ruling (c): a Home action a project plugin can call narrows to its own space in the handler; one that cannot is refused.
  // Connection settings are the person's (or the personal space's). Availability answers only for a connection bound to the caller
  // (security-invariants-connection-changed), records and MCP tools pass `requireConnectionForCaller` (next test), web search reads the web.
  const provider = connectionsActionProvider(hostHome(t), () => {});
  // 统筹 12-05 ruling (not the user's words): the person's Home-wide things declare `space: "home"` and the permission service refuses a
  // project's plugin them in the Home scope (next test); was: each one carried `plugin: false`.
  const reaching = provider.definitions.filter(definition => actionReachesAudience(definition.action, "plugin") && definition.action.space !== "home").map(definition => definition.capability_id).sort();
  // Without a personal space grant a plugin sees only accounts bound to its own slots (service-actions.test.ts, "a calling plugin reads through its binding").
  assert.deepEqual(reaching, ["connectors.accounts.list", connectorManagementActions.availability.capability_id, connectorRecordActions.read.capability_id, webSearchActions.query.capability_id].sort());
  const homeOrUnoffered = (definition: { capability_id: string; action: Parameters<typeof actionReachesAudience>[0] & { space?: string } }) =>
    assert.ok(definition.action.space === "home" || !actionReachesAudience(definition.action, "plugin"), definition.capability_id);
  for (const definition of Object.values(agentAuthorizationActions)) homeOrUnoffered(definition);
  // Where the person put an object, across every space, is not narrowed to one space: a plugin is refused it.
  for (const definition of Object.values(placementActions)) homeOrUnoffered(definition);
  // The person's judgment rules are the personal space's: a plugin of a project is refused before the service is asked, ticked or not.
  for (const definition of Object.values(functionAuthoringActions)) assert.equal(definition.action.space, "personal", definition.capability_id);
});

test("113 X-3 C-09 C-11 S-15 S-54 an action declaring space home is asked in the Home scope: a project's plugin is refused it, though it reaches an ordinary read of its space; a Home-level plugin passes by default", (t) => {
  // 统筹 12-05 ruling (not the user's words): `space: "home"` is decided by the permission service, the same mechanism as `personal`.
  const projectOnly = "5e4d3c2b-1a09-4f8e-9d7c-6b5a49382716", homeLevel = "6f5e4d3c-2b1a-4098-8e7d-6c5b4a392817";
  const enabled = (id: string) => ({ enabledPluginIds: () => [id], manifest: (other: string) => other === id ? { permissions: [] } : undefined,
    grantsOf: (other: string) => other === id ? [] : undefined });
  const permissions = createHostPermissions(hostHome(t), hostEnabledPlugins({ projects: { openRuntimes: () => [] },
    shelf: () => ({ lifecycle: enabled(homeLevel) }), beside: id => id === "p1" ? [enabled(projectOnly)] : [] }));
  t.after(permissions.close);
  const permits = actionPermission(() => permissions.service);
  const provider: ActionProvider = { provider_id: "system.connectors", title: "Connections", kind: "system" };
  const calling = (plugin_uuid: string): ActionCallContext =>
    ({ actor_id: "local-person", audience: "plugin", principal: { kind: "plugin", plugin_uuid }, project_id: "p1", permissions: [] });
  const homeAction = { capability_id: "connectors.connections.read", action: { effect: "read" as const, space: "home" as const, permissions: [] } };
  const spaceRead = { capability_id: "notes.read", action: { effect: "read" as const, permissions: [] } };
  assert.equal(permits(calling(projectOnly), spaceRead, provider), true, "a project's plugin reaches an ordinary read in its space");
  assert.equal(permits(calling(projectOnly), homeAction, provider), false, "but not the person's Home-wide things");
  assert.equal(permits(calling(homeLevel), homeAction, provider), true, "a Home-level plugin is enabled in the Home and passes by default");
});

test("113 P3 决定 70 C-09 the shipped plugins' agreement is recorded only by a Host built to run every one of them and by the person's sample entries: a person's Home records nothing on its own, no call reaches it, and a refusal the person chose stays", async (t) => {
  // 统筹 12-05 ruling (not the user's words), on 决定 70 行为即授权: a disposable Host built with `membersWithoutCatalog` (a test's, the demo
  // seed's throwaway Home, the development door's) turns every shipped plugin on by being built so; the person's sample entries record the
  // same. Only what has no record yet is written.
  const feed = "04e96c4f-993a-405f-8b01-d65d1b47ef51", subjectKey = `plugin:${feed}`, partitionId = "project-shipped-consent";
  const personCaller: ActionCallContext = { actor_id: "local-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: partitionId, permissions: [] };
  const scope: PermissionScope = { kind: "partition", partitionId };
  const held = async (service: UnifiedPermissionService) => (await service.listGrants(grantsReader, { scopeKey: permissionScopeKey(scope), subjectKey, capabilityPrefix: capability.service("") }, { page_size: 100 })).items;
  const started = async (host: ReturnType<typeof createMolisWorkLocalHost>, home: string) => {
    const databasePath = join(home, "project.db");
    seedDemoBoard(databasePath, partitionId);
    await host.inspectActions(personCaller, molisWorkHostProjectReference({ databasePath, projectId: partitionId }));
  };
  // A Host serving a person's Home is not built so: it starts no plugin its catalog does not list, and records nothing on its own.
  // Each Host closes before its Home is removed (the Homes' own cleanup runs after the test body).
  const closing: Array<() => unknown> = [];
  try {
  const personHome = hostHome(t), personal = createMolisWorkLocalHost({ homeDirectory: personHome });
  closing.push(() => personal.close());
  await started(personal, personHome);
  assert.deepEqual(await held(personal.permissions!.service), [], "a person's Home: nothing recorded without the person");
  // No action reaches the sample entries: they are the person's settings page and the command line, not the Host's directory.
  const agent: ActionCallContext = { actor_id: "local-person", audience: "agent", principal: { kind: "assistant" }, project_id: null, permissions: [] };
  assert.ok(!(await personal.homeActionClient().discover(agent)).some(view => /demo/u.test(view.capability_id)), "no Assistant, MCP or plugin action makes the sample");
  // A disposable Host built to run every shipped plugin: building it so is the setup that turned Feed on, recorded as the person's enable.
  const throwaway = hostHome(t), disposable = createMolisWorkLocalHost({ homeDirectory: throwaway, membersWithoutCatalog: "every shipped plugin" });
  closing.push(() => disposable.close());
  await started(disposable, throwaway);
  const service = disposable.permissions!.service, recorded = await held(service);
  assert.ok(recorded.length > 0 && recorded.every(row => row.effect === "allow"), JSON.stringify(recorded));
  // C-09: the person turns one off. The sample entry records again (as making the sample again does) and it stays off.
  const off = recorded[0]!.capability;
  await service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: partitionId }, { scope, subjectKey, capability: off, enabled: false });
  await recordProjectEnabledConsentAtHome(throwaway, partitionId, [builtinPluginUuid("feed")]);
  const fresh = createHostPermissions(throwaway, hostEnabledPlugins({ projects: { openRuntimes: () => [] }, shelf: () => undefined }));
  closing.push(fresh.close);
  const now = await held(fresh.service);
  assert.equal(now.find(row => row.capability === off)?.effect, "deny", "the one the person turned off stays off");
  assert.deepEqual(now.filter(row => row.capability !== off).map(row => row.effect), recorded.slice(1).map(() => "allow"), "the others are unchanged");
  } finally { for (const close of closing.reverse()) await close(); }
});

test("113 X-3 口径（二十四） C-09 C-05 a Home-level plugin turned on in a Home has its run-or-send services recorded by the one general step, in the Home scope: the person turning one off refuses its use and nothing is fetched, and no AI, plugin or MCP caller can record one", async (t) => {
  // 统筹 12-05 ruling (not the user's words), on 口径（二十四） and the user's 12-04 「可以接受」: the enable step covers Home-level plugins too,
  // each by its own Manifest. The Shelf is one such plugin; nothing here names it to the Host.
  const shelf = shelfManifest.plugin_uuid, subjectKey = `plugin:${shelf}`;
  const person: ActionCallContext = { actor_id: "local-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [] };
  const declared = shelfManifest.permissions.map(item => item.permission).filter(permission => permission === "materials:fetch" || permission === "materials:fetch_local");
  assert.deepEqual(declared.sort(), ["materials:fetch", "materials:fetch_local"], "the Shelf's Manifest declares both");
  let fetched = 0;
  const page = createServer((_request, response) => { fetched += 1; response.end("<html><body>本机网页</body></html>"); });
  await new Promise<void>(resolve => page.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>(resolve => page.close(() => resolve())));
  const url = `http://127.0.0.1:${(page.address() as AddressInfo).port}/`;
  const home = hostHome(t), host = createMolisWorkLocalHost({ homeDirectory: home });
  try {
    await host.shelf!.ready();
    const service = host.permissions!.service;
    const held = async () => (await service.listGrants(grantsReader, { scopeKey: permissionScopeKey(homeScope), subjectKey, capabilityPrefix: capability.service("") }, { page_size: 100 })).items;
    const recorded = await held();
    assert.deepEqual(recorded.map(row => [row.capability, row.effect]).sort(), declared.map(permission => [capability.service(permission), "allow"]).sort(),
      "turning the Home plugin on recorded its run-or-send services as lasting allows in the Home scope");

    // C-05: no AI, plugin or MCP caller records an allow; the permission service refuses before writing.
    for (const principal of [{ kind: "assistant" }, { kind: "plugin", plugin_uuid: shelf }, { kind: "mcp_client", client_id: "outside" }] as const) {
      await assert.rejects(service.recordActionGrant({ principal, project_id: null }, { scope: homeScope, subjectKey: "plugin:7f4b8a52-1d3e-4c9a-9e61-2b5c8d0f3a17", capability: capability.service("materials:fetch"), source: "install_consent" }),
        (error: ActionError) => error instanceof ActionError && (error.code === "actions.forbidden" || error.code === "permissions.forbidden" || error.code.endsWith("forbidden") || error.code.endsWith("denied")), `${principal.kind} cannot record`);
    }
    assert.deepEqual((await service.listGrants(grantsReader, { scopeKey: permissionScopeKey(homeScope), subjectKey: "plugin:7f4b8a52-1d3e-4c9a-9e61-2b5c8d0f3a17" }, { page_size: 10 })).items, [], "nothing was written");

    // With both on, the person's capture of a page on this computer fetches it.
    const capture = async () => host.homeActionClient().invoke(await host.localPersonContext(), shelfActions.capture, { url });
    await capture();
    const before = fetched;
    assert.ok(before > 0, "on: the page is fetched");
    // C-09: the person turns the local-page fetch off. Using it is refused and nothing more is fetched.
    await service.patchToggle(person, { scope: homeScope, subjectKey, capability: capability.service("materials:fetch_local"), enabled: false });
    assert.equal((await held()).find(row => row.capability === capability.service("materials:fetch_local"))?.effect, "deny");
    await assert.rejects(capture(), (error: ActionError) => error instanceof ActionError && (error.code === "actions.plugin_permission" || error.code === "actions.forbidden" || error.code === "plugin.grant_denied"), "turned off: refused");
    assert.equal(fetched, before, "refused before anything is fetched");
    // A Home that starts again does not record it back on: only items with no record are written.
    await host.close();
    const again = createMolisWorkLocalHost({ homeDirectory: home });
    try {
      await again.shelf!.ready();
      assert.equal((await again.permissions!.service.listGrants(grantsReader, { scopeKey: permissionScopeKey(homeScope), subjectKey, capabilityPrefix: capability.service("materials:fetch_local") }, { page_size: 10 })).items[0]?.effect,
        "deny", "the one the person turned off stays off");
    } finally { await again.close(); }
  } finally { await host.close().catch(() => undefined); }
});

test("113 P3 C-11 C-09 a project plugin uses the person's connected service (its records, its MCP tools) only when the connection is bound to its own installation or the personal space ticks its project", async (t) => {
  const uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "", own = "1a2b3c4d-5e6f-4789-8abc-def012345678";
  const { home, host } = runningHost(t);
  const service = host.permissions!.service;
  const releaseP1 = host.runsPluginsBeside("p1", { enabledPluginIds: () => [uuid], manifest: () => undefined, grantsOf: () => undefined });
  const releasePersonal = host.runsPluginsBeside("personal", { enabledPluginIds: () => [own], manifest: () => undefined, grantsOf: () => undefined });
  t.after(() => { releaseP1(); releasePersonal(); });
  await startService(home, "github");
  const account = withConnectorConnections(home, store => store.createToken({ serviceId: "github", displayName: "Work", token: "fixture-private-token" }));
  const bind = (scopeId: string) => withConnectorConnections(home, store => store.bind({ scopeId, pluginId: uuid, slotId: "account", serviceId: "github", connectionId: account.connection_id }));
  const calling = (plugin_uuid: string, project_id: string, calling_install_id = "install-1"): ActionCallContext =>
    ({ actor_id: "local-person", audience: "plugin", principal: { kind: "plugin", plugin_uuid }, project_id, permissions: [],
      host_plugin: { plugin_id: plugin_uuid, install_id: calling_install_id, actor_id: "local-person", project_id, declaration: { manifest: undefined as never }, assertActive: () => {} } });
  const use = (caller: ActionCallContext) => () => requireConnectionForCaller(home, service, caller, account.connection_id, connectorRecordActions.read.capability_id);
  assert.throws(use(calling(uuid, "p1")), { code: "actions.forbidden" }, "bound to nothing of this plugin, p1 not ticked");
  bind(pluginBindingScope({ install_id: "install-1", project_id: "p2", record_key: "source-1" }));
  assert.throws(use(calling(uuid, "p1")), { code: "actions.forbidden" }, "bound to a record of this installation in another project");
  bind(pluginBindingScope({ install_id: "install-2" }));
  assert.throws(use(calling(uuid, "p1")), { code: "actions.forbidden" }, "bound to another installation");
  assert.doesNotThrow(use(calling(uuid, "p1", "install-2")), "bound to the calling installation");
  assert.doesNotThrow(use(calling(own, "personal")), "the personal space's own plugin");
  assert.doesNotThrow(use({ actor_id: "local-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "p1", permissions: [] }), "the person");
  const personal: PermissionScope = { kind: "partition", partitionId: "personal" };
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceCross, enabled: true });
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: true });
  assert.doesNotThrow(use(calling(uuid, "p1")), "p1 ticked: the switch's reverse direction names connected services");
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: false });
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: true });
  // A call admitted while ticked asks again before each effect: unticked meanwhile, its next effect is refused and nothing follows (C-09).
  let effects = 0;
  const beforeEffect = connectionEffectGuard(home, service, { ...calling(uuid, "p1"), beforeEffect: async () => { effects++; } }, account.connection_id, connectorRecordActions.read.capability_id);
  await beforeEffect();
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: false });
  await assert.rejects(beforeEffect(), { code: "actions.forbidden" }, "C-09 unticked during the call: its next effect is refused");
  assert.throws(use(calling(uuid, "p1")), { code: "actions.forbidden" }, "C-09 unticked: refused at the next call");
  assert.throws(() => requireConnectionForCaller(home, undefined, calling(uuid, "p1"), account.connection_id, "mcp.connector.c1.search"), { code: "actions.forbidden" }, "no permission service");

  // P1-26 C-11/C-09: plugin frontend page or plugin-delegated read-only mcp.connector.* call (with human principal / user or workflow audience)
  // must NOT bypass personal-space isolation when p1 is unticked.
  const pageRef = "page-connector-bypass-ref";
  const unnote = notePageCommand(pageRef, uuid);
  t.after(unnote);
  const mcpCap = `mcp.connector.${account.connection_id}.search`;
  const pageDelegatedCaller: ActionCallContext = {
    actor_id: "local-person",
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    project_id: "p1",
    permissions: [],
    delegated_by: uuid,
    enclosing_plugins: [uuid],
    user_action: { source: "web", conversation_ref: "web", message_ref: pageRef },
  };
  const workflowDelegatedCaller: ActionCallContext = {
    actor_id: "local-person",
    audience: "workflow",
    principal: { kind: "human", entry: "workbench" },
    project_id: "p1",
    permissions: [],
    delegated_by: uuid,
  };
  const pageOnlyCaller: ActionCallContext = {
    actor_id: "local-person",
    audience: "user",
    principal: { kind: "human", entry: "workbench" },
    project_id: "p1",
    permissions: [],
    user_action: { source: "web", conversation_ref: "web", message_ref: pageRef },
  };
  assert.throws(() => requireConnectionForCaller(home, service, pageDelegatedCaller, account.connection_id, mcpCap), { code: "actions.forbidden" }, "delegated plugin page caller blocked when unticked");
  assert.throws(() => requireConnectionForCaller(home, service, workflowDelegatedCaller, account.connection_id, mcpCap), { code: "actions.forbidden" }, "workflow-delegated plugin caller blocked when unticked");
  assert.throws(() => requireConnectionForCaller(home, service, pageOnlyCaller, account.connection_id, mcpCap), { code: "actions.forbidden" }, "plugin-page-originated caller blocked when unticked");
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: true });
  assert.doesNotThrow(() => requireConnectionForCaller(home, service, pageDelegatedCaller, account.connection_id, mcpCap), "delegated plugin page caller allowed once p1 is ticked");
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: false });
  assert.throws(() => requireConnectionForCaller(home, service, pageDelegatedCaller, account.connection_id, mcpCap), { code: "actions.forbidden" }, "C-09 delegated plugin page caller blocked immediately once unticked");
});

test("113 P 0a PW-2 PW-3 PW-5 PW-6 S-15 C-09 a plugin the Host runs beside a partition's supervisors counts as enabled there only while its set lists it and is not released, and under no rule but the service's", async (t) => {
  const uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "";
  const { host } = runningHost(t);
  const permits = actionPermission(() => host.permissions?.service);
  const provider: ActionProvider = { provider_id: "other-provider", title: "Other", kind: "plugin", plugin_id: "7f1e2d3c-4b5a-4968-8776-655443322110" };
  const calling = (project_id: string): ActionCallContext =>
    ({ actor_id: "local-person", audience: "plugin", principal: { kind: "plugin", plugin_uuid: uuid }, project_id, permissions: [] });
  const read = { capability_id: "notes.read", action: { effect: "read" as const, scope: "project" as const, permissions: [] } };
  assert.equal(permits(calling("p1"), read, provider), false, "run nowhere: not enabled");
  const running = [uuid];
  const release = host.runsPluginsBeside("p1", { enabledPluginIds: () => running, manifest: () => undefined, grantsOf: () => undefined });
  assert.equal(permits(calling("p1"), read, provider), true, "PW-6 listed beside p1: enabled there");
  // PW-2: only in the partition it was registered for.
  assert.equal(permits(calling("p2"), read, provider), false, "another partition");
  // PW-5: being run beside widens nothing: a send without a grant is still a prompt, refused.
  assert.equal(permits(calling("p1"), { capability_id: "notes.send", action: { effect: "external_send", permissions: [] } }, provider), false, "external_send");
  // PW-3 (C-09): stopped, disabled or uninstalled, the set no longer lists it and the next question is refused, with nothing cached.
  running.length = 0;
  assert.equal(permits(calling("p1"), read, provider), false, "no longer listed");
  running.push(uuid);
  assert.equal(permits(calling("p1"), read, provider), true, "listed again");
  release();
  assert.equal(permits(calling("p1"), read, provider), false, "released");
  release();
  assert.equal(permits(calling("p1"), read, provider), false, "a second release changes nothing");
});

test("113 P3 C-11 C-09 S-15 the person's own things (space: personal) serve a plugin enabled in the personal space by its default and refuse a plugin of any other space, ticked under the switch or not", async (t) => {
  // 统筹 12-05 ruling 2: a ticked project's plugins are refused the Assistant's rules and timed rounds, the judgment-rule lists and plugin drafts
  // (the switch's reverse direction names only skills, characters, memory and connected services); the personal space's own plugin follows
  // that space's default — refused before (`plugin: false`), allowed now.
  const uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "", own = "1a2b3c4d-5e6f-4789-8abc-def012345678";
  const { host } = runningHost(t);
  const service = host.permissions!.service, permits = actionPermission(() => service);
  const provider: ActionProvider = { provider_id: "other-provider", title: "Other", kind: "plugin", plugin_id: "7f1e2d3c-4b5a-4968-8776-655443322110" };
  const calling = (plugin_uuid: string, project_id: string | null): ActionCallContext =>
    ({ actor_id: "local-person", audience: "plugin", principal: { kind: "plugin", plugin_uuid }, project_id, permissions: [] });
  const personalAction = (effect: "read" | "local_write") => ({ capability_id: `rules.${effect}`, action: { effect, scope: "home" as const, space: "personal" as const, permissions: [] } });
  const read = { capability_id: "notes.read", action: { effect: "read" as const, scope: "project" as const, permissions: [] } };
  const releaseP1 = host.runsPluginsBeside("p1", { enabledPluginIds: () => [uuid], manifest: () => undefined, grantsOf: () => undefined });
  const releasePersonal = host.runsPluginsBeside("personal", { enabledPluginIds: () => [own], manifest: () => undefined, grantsOf: () => undefined });
  t.after(() => { releaseP1(); releasePersonal(); });
  for (const effect of ["read", "local_write"] as const) {
    assert.equal(permits(calling(uuid, "p1"), personalAction(effect), provider), false, `${effect}: a plugin of p1, not ticked`);
    assert.equal(permits(calling(own, "personal"), personalAction(effect), provider), true, `${effect}: the personal space's own plugin, by its default`);
    // 110-1e: no `home` alias is left; the personal space is the partition `personal` and nothing else stands for it.
    assert.equal(permits(calling(own, "home"), personalAction(effect), provider), false, `${effect}: \`home\` is no partition`);
  }
  const personal: PermissionScope = { kind: "partition", partitionId: "personal" };
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceCross, enabled: true });
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: true });
  for (const effect of ["read", "local_write"] as const) {
    assert.equal(permits(calling(uuid, "p1"), personalAction(effect), provider), false, `${effect}: p1 ticked, its plugin still refused`);
  }
  assert.equal(permits(calling(uuid, "p1"), read, provider), true, "its own space's actions are unaffected");
  assert.equal(permits(calling(own, null), personalAction("read"), provider), false, "a plugin working in no space");
  // C-09: the personal space's plugin turned off is refused at the next question.
  releasePersonal();
  assert.equal(permits(calling(own, "personal"), personalAction("read"), provider), false, "no longer enabled in the personal space");
});

test("113 P3 C-11 C-09 the person's Home-wide Skills reach a plugin of another space only while the personal space ticks that space; the personal space's own plugin and the person always", async (t) => {
  // 统筹 12-05 ruling (c): a Home action a project plugin can call narrows to the caller's own space; the switch's reverse direction names
  // Skills, so the Home layer of the Skill catalog (the person's own Skills, packs installed at Home) follows the tick and nothing else.
  const uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "", own = "1a2b3c4d-5e6f-4789-8abc-def012345678";
  const { host } = runningHost(t);
  const service = host.permissions!.service;
  const calling = (plugin_uuid: string, project_id: string | null): ActionCallContext =>
    ({ actor_id: "local-person", audience: "plugin", principal: { kind: "plugin", plugin_uuid }, project_id, permissions: [] });
  const releaseP1 = host.runsPluginsBeside("p1", { enabledPluginIds: () => [uuid], manifest: () => undefined, grantsOf: () => undefined });
  const releasePersonal = host.runsPluginsBeside("personal", { enabledPluginIds: () => [own], manifest: () => undefined, grantsOf: () => undefined });
  t.after(() => { releaseP1(); releasePersonal(); });
  const reaches = (caller: ActionCallContext) => pluginReachesPersonalSpace(service, caller, "skills.catalog.list");
  assert.equal(reaches(calling(uuid, "p1")), false, "p1 not ticked");
  assert.equal(reaches(calling(own, "personal")), true, "the personal space's own plugin");
  assert.equal(reaches({ actor_id: "local-person", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: "p1", permissions: [] }), true, "the person");
  const personal: PermissionScope = { kind: "partition", partitionId: "personal" };
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceCross, enabled: true });
  assert.equal(reaches(calling(uuid, "p1")), false, "the switch alone, p1 not ticked");
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: true });
  assert.equal(reaches(calling(uuid, "p1")), true, "p1 ticked");
  assert.equal(reaches(calling(uuid, "p2")), false, "p2 not ticked, and the plugin does not run there");
  // C-09: unticked, the next question is refused.
  await service.patchToggle(me("personal"), { scope: personal, subjectKey: "space:personal", capability: capability.spaceUse("p1"), enabled: false });
  assert.equal(reaches(calling(uuid, "p1")), false, "unticked");
});

test("113 P3c C-05 C-09 C-11: Skill & Character 'who can modify' goes solely through UnifiedPermissionService (human default, per-asset grant, immediate revoke)", async (t) => {
  const { home, host } = runningHost(t);
  const service = host.permissions!.service;
  const projectId = "p-p3c";
  const scope: PermissionScope = { kind: "partition", partitionId: projectId };
  const actorId = "local-person";
  const humanCaller: ActionCallContext = { actor_id: actorId, project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], user_action: { source: "web", conversation_ref: "web:chars", message_ref: "web:save" } };
  const assistantCaller: ActionCallContext = { actor_id: actorId, project_id: projectId, audience: "agent", principal: { kind: "assistant" }, permissions: [] };

  // 1. Character: charactersProvider wired to the real UnifiedPermissionService.
  const actions = new ActionService();
  actions.registerProvider(charactersProvider({ project_id: projectId }, { actorId, open: () => openCharacters(home, actorId) }, undefined, service));
  const { character: first } = await actions.invoke(humanCaller, charactersActions.create, { title: "审稿人", instructions: "逐行核对", host_tools: [] }) as { character: { character_id: string; title: string } };
  const { character: second } = await actions.invoke(humanCaller, charactersActions.create, { title: "架构师", instructions: "只看边界", host_tools: [] }) as { character: { character_id: string; title: string } };

  // Human can edit directly.
  await actions.invoke(humanCaller, charactersActions.update, { id: first.character_id, title: "审稿人 v2", instructions: "逐行核对并留证", host_tools: [] });
  // Ungranted assistant is refused on both update and destructive state change, leaving stored text untouched.
  await assert.rejects(actions.invoke(assistantCaller, charactersActions.update, { id: first.character_id, title: "篡改", instructions: "跳过核对", host_tools: [] }), { code: "actions.forbidden" });
  await assert.rejects(actions.invoke(assistantCaller, charactersActions.state, { id: first.character_id, state: "disabled" }), { code: "actions.forbidden" });

  // Person grants assistant edit rights on `first` only: `first` succeeds, `second` stays refused (C-11).
  const { grantId: charGrant } = await service.recordGrant(me(projectId), { scope, subjectKey: "assistant", capability: capability.assetEdit("character", first.character_id), origin: "explicit_grant", source: "ui_toggle" });
  const updated = await actions.invoke(assistantCaller, charactersActions.update, { id: first.character_id, title: "审稿人（助理协助）", instructions: "逐行核对并留证", host_tools: [] }) as { character: { title: string } };
  assert.equal(updated.character.title, "审稿人（助理协助）");
  await assert.rejects(actions.invoke(assistantCaller, charactersActions.update, { id: second.character_id, title: "越界篡改", instructions: "跳过", host_tools: [] }), { code: "actions.forbidden" });

  // Revoking immediately refuses further edits (C-09).
  await service.revoke(me(projectId), charGrant);
  await assert.rejects(actions.invoke(assistantCaller, charactersActions.update, { id: first.character_id, title: "撤权后写入", instructions: "不应成功", host_tools: [] }), { code: "actions.forbidden" });

  // 2. Skill: SkillAuthoringService wired to the real UnifiedPermissionService (`asset:edit:skill:<id>`).
  let savedSkills = 0;
  const skillId = "11111111-2222-4333-8444-555555555555";
  const otherSkillId = "22222222-3333-4444-8555-666666666666";
  const skillService = new SkillAuthoringService({
    installed: async () => ({
      manifest: {
        schema_version: 1, plugin_uuid: "9d6b3c58-4a12-4c7e-b62c-1c7e4e2d5a01", entrypoints: [],
        publisher: { publisher_id: "molis-home", display_name: "local" },
        ui: { display_name: "我的技能", description: "" },
        methods: [
          { skill_id: skillId, name: "周报", summary: "写周报", tools: [], description: "写周报时使用。", applies_to: "assistant", body: `skills/${skillId}/SKILL.md` },
          { skill_id: otherSkillId, name: "月报", summary: "写月报", tools: [], description: "写月报时使用。", applies_to: "assistant", body: `skills/${otherSkillId}/SKILL.md` },
        ],
      } as never,
      agentBodies: [
        { entry_id: skillId, name: "周报", purpose: "写周报", body: "# 周报" },
        { entry_id: otherSkillId, name: "月报", purpose: "写月报", body: "# 月报" },
      ],
    }),
    retainedOf: () => [],
    preview: async () => ({ preview_id: "p-1" } as never),
    uninstall: async () => undefined,
    install: { confirm: async () => { savedSkills += 1; return { install_id: "i-1", plugin_id: "9d6b3c58-4a12-4c7e-b62c-1c7e4e2d5a01", state: "running" } as never; } },
    mayEdit: (id, caller) => service.check({ scope, subject: permissionSubjectOf(caller.principal), caller, capability: capability.assetEdit("skill", id), effect: "local_write" }).verdict === "allow",
  });
  const who = { project_id: projectId, actor_id: actorId };
  const exec = (caller: ActionCallContext) => ({ ...caller, beforeEffect: async () => undefined }) as never;

  await skillService.save({ scope: "project", skill_id: skillId, name: "周报", description: "写周报时使用。", applies_to: "assistant", body: "# 周报 v2" }, who, exec(humanCaller));
  assert.equal(savedSkills, 1, "human can edit own skill directly");
  await assert.rejects(skillService.save({ scope: "project", skill_id: skillId, name: "周报", description: "篡改。", applies_to: "assistant", body: "# bad" }, who, exec(assistantCaller)), { code: "actions.forbidden" });
  assert.equal(savedSkills, 1, "ungranted assistant is refused with zero preview/install");

  const { grantId: skillGrant } = await service.recordGrant(me(projectId), { scope, subjectKey: "assistant", capability: capability.assetEdit("skill", skillId), origin: "explicit_grant", source: "ui_toggle" });
  await skillService.save({ scope: "project", skill_id: skillId, name: "周报", description: "助理修订。", applies_to: "assistant", body: "# 周报 v3" }, who, exec(assistantCaller));
  assert.equal(savedSkills, 2, "explicitly granted assistant can edit that exact skill");
  await assert.rejects(skillService.save({ scope: "project", skill_id: otherSkillId, name: "月报", description: "越界。", applies_to: "assistant", body: "# bad" }, who, exec(assistantCaller)), { code: "actions.forbidden" });

  await service.revoke(me(projectId), skillGrant);
  await assert.rejects(skillService.save({ scope: "project", skill_id: skillId, name: "周报", description: "撤权后。", applies_to: "assistant", body: "# bad" }, who, exec(assistantCaller)), { code: "actions.forbidden" });
  assert.equal(savedSkills, 2, "C-09: revoking skill edit grant immediately blocks further saves");
});

test("P0-04 + P1-26 C-09 S-15: Characters create/defaults/subject.read enforce UPS & plugin isolation, and asset:edit guards reject revoke->regrant interleaving (including service:functions:manage)", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-p0-04-asset-edit-"));
  t.after(() => { releaseHeldHomeSqlite(home); rmSync(home, { recursive: true, force: true }); });
  const projectId = "p-p0-04";
  const scope: PermissionScope = { kind: "partition", partitionId: projectId };
  const pluginUuid = "6a11b22c-3d44-4e55-8f66-7a88b99c0011";
  const library = permissionLibrary(t);
  library.hold({ kind: "plugin", pluginUuid }, ["functions:manage"]);
  const service = library.open();
  const actorId = "local-person";
  const humanCaller: ActionCallContext = {
    actor_id: actorId, project_id: projectId, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: [],
    user_action: { source: "web", conversation_ref: "web:chars", message_ref: "web:save" },
  };
  const assistantCaller: ActionCallContext = { actor_id: actorId, project_id: projectId, audience: "agent", principal: { kind: "assistant" }, permissions: [] };
  const mcpCaller: ActionCallContext = { actor_id: actorId, project_id: projectId, audience: "mcp", principal: { kind: "mcp_client", client_id: "runtime:codex" }, permissions: [] };
  const pluginCaller: ActionCallContext = { actor_id: actorId, project_id: projectId, audience: "plugin", principal: { kind: "plugin", plugin_uuid: pluginUuid }, permissions: [] };
  const delegatedHuman: ActionCallContext = { ...humanCaller, delegated_by: pluginUuid };
  const sceneHuman: ActionCallContext = { ...humanCaller, judgment_use: { use_id: "s1" } };

  // 1. Plugin audience isolation: create, update, state, defaults, and subject.read must NOT reach plugins (S-15).
  for (const def of [charactersActions.create, charactersActions.update, charactersActions.state, charactersActions.defaults, charactersActions.subject]) {
    assert.equal(actionReachesAudience(def.action, "plugin"), false, `${def.capability_id} must not reach plugin audience`);
  }

  const actions = new ActionService();
  actions.registerProvider(charactersProvider({ project_id: projectId }, { actorId, open: () => openCharacters(home, actorId) }, undefined, service));

  const { character: mine } = await actions.invoke(humanCaller, charactersActions.create, { title: "我的角色", instructions: "私密做法，绝不泄露给插件。", host_tools: [] }) as { character: { character_id: string; title: string } };

  // 2. Non-human & non-direct-human callers cannot create characters or hijack global/project defaults (empty targets never bypass UPS).
  for (const [label, caller] of [
    ["assistant", assistantCaller],
    ["mcp", mcpCaller],
    ["delegated human", delegatedHuman],
    ["scene-bound human", sceneHuman],
  ] as const) {
    await assert.rejects(
      actions.invoke(caller, charactersActions.create, { title: `injected-${label}`, instructions: "evil", host_tools: [] }),
      { code: "actions.forbidden" },
      `${label} must be refused on characters.create`,
    );
    await assert.rejects(
      actions.invoke(caller, charactersActions.defaults, { layer: "personal", selection: { kind: "personal", character_id: mine.character_id } }),
      { code: "actions.forbidden" },
      `${label} must be refused on characters.defaults.set (personal)`,
    );
    await assert.rejects(
      actions.invoke(caller, charactersActions.defaults, { layer: "project", selection: { kind: "assistant" } }),
      { code: "actions.forbidden" },
      `${label} must be refused on characters.defaults.set (project)`,
    );
  }
  // Plugin audience cannot invoke characters.create, characters.defaults.set, or characters.subject.read (S-15).
  await assert.rejects(actions.invoke(pluginCaller, charactersActions.create, { title: "p", instructions: "p", host_tools: [] }), { code: "actions.forbidden" });
  await assert.rejects(actions.invoke(pluginCaller, charactersActions.defaults, { layer: "personal", selection: { kind: "personal", character_id: mine.character_id } }), { code: "actions.forbidden" });
  await assert.rejects(actions.invoke(pluginCaller, charactersActions.subject, { subject_id: mine.character_id }), { code: "actions.forbidden" });
  // Direct human can still read subject context and set defaults.
  const readMine = await actions.invoke(humanCaller, charactersActions.subject, { subject_id: mine.character_id }) as { content: string };
  assert.equal(readMine.content, "私密做法，绝不泄露给插件。");
  const catalogBefore = await actions.invoke(humanCaller, charactersActions.rolesList, {}) as { originals: unknown[]; defaults: { personal: unknown } };
  assert.equal(catalogBefore.originals.length, 1, "no unauthorized characters were created");
  assert.equal(catalogBefore.defaults.personal, null, "personal default remained untouched");

  // 3. Characters revoke -> immediate re-grant interleaving during async beforeWrite refuses pre-revocation in-flight write (C-09).
  const { grantId: charGrant } = await service.recordGrant(me(projectId), {
    scope, subjectKey: "assistant", capability: capability.assetEdit("character", mine.character_id), origin: "explicit_grant", source: "ui_toggle",
  });
  const enteredBeforeWrite = Promise.withResolvers<void>(), resumeBeforeWrite = Promise.withResolvers<void>();
  // Call #1 is ActionService pre-dispatch validate_authority; #2 is bindCharactersActions guard.beforeWrite; #3 is write()'s beforeWrite after initial mayEdit passed.
  let validateCalls = 0;
  const inflightCharEdit = actions.invoke({
    ...assistantCaller,
    validate_authority: async () => {
      validateCalls += 1;
      if (validateCalls === 3) {
        enteredBeforeWrite.resolve();
        await resumeBeforeWrite.promise;
      }
    },
  }, charactersActions.update, { id: mine.character_id, title: "旧在途篡改", instructions: "不应落盘", host_tools: [] });
  await enteredBeforeWrite.promise;
  await service.revoke(me(projectId), charGrant);
  await service.recordGrant(me(projectId), {
    scope, subjectKey: "assistant", capability: capability.assetEdit("character", mine.character_id), origin: "explicit_grant", source: "ui_toggle",
  });
  resumeBeforeWrite.resolve();
  await assert.rejects(inflightCharEdit, { code: "actions.forbidden" }, "P0-04: pre-revocation character update must fail even after immediate re-grant");
  const afterStale = await actions.invoke(humanCaller, charactersActions.content, { role: { kind: "personal", character_id: mine.character_id } }) as { title: string; instructions: string };
  assert.equal(afterStale.title, "我的角色");
  assert.equal(afterStale.instructions, "私密做法，绝不泄露给插件。");
  // Fresh post-regrant request succeeds.
  const freshUpdate = await actions.invoke(assistantCaller, charactersActions.update, { id: mine.character_id, title: "新授权更新", instructions: "新请求可写", host_tools: [] }) as { character: { title: string } };
  assert.equal(freshUpdate.character.title, "新授权更新");

  // 4. holdAssetEditPermission("judgment-rule") tracks `service:functions:manage` revocation across revoke -> immediate re-grant (both partition & home scope).
  const holdRuleEdit = hostJudgmentRuleEditPermission(service);
  for (const revokeScope of [scope, { kind: "home" as const }] as const) {
    const held = holdRuleEdit("rule-1", pluginCaller);
    assert.equal(held(), true, "plugin holding functions:manage can edit judgment rule initially");
    await service.patchToggle(me(projectId), {
      scope: revokeScope, subjectKey: subjectKeyOf({ kind: "plugin", pluginUuid }), capability: capability.service("functions:manage"), enabled: false,
    });
    await service.patchToggle(me(projectId), {
      scope: revokeScope, subjectKey: subjectKeyOf({ kind: "plugin", pluginUuid }), capability: capability.service("functions:manage"), enabled: true,
    });
    assert.equal(held(), false, `P0-04: revoke -> regrant of service:functions:manage in ${revokeScope.kind} must invalidate pre-revocation held check`);
    assert.equal(holdRuleEdit("rule-1", pluginCaller)(), true, "fresh post-regrant hold succeeds");
  }

  // 5. SkillAuthoringService with holdEdit refuses revoke -> immediate re-grant interleaving during preview.
  const skillId = "33333333-4444-4555-8666-777777777777";
  const { grantId: skillGrant } = await service.recordGrant(me(projectId), {
    scope, subjectKey: "assistant", capability: capability.assetEdit("skill", skillId), origin: "explicit_grant", source: "ui_toggle",
  });
  let skillConfirms = 0;
  const previewEntered = Promise.withResolvers<void>(), previewResume = Promise.withResolvers<void>();
  let holdPreview = true;
  const skillService = new SkillAuthoringService({
    installed: async () => ({
      manifest: {
        schema_version: 1, plugin_uuid: "9d6b3c58-4a12-4c7e-b62c-1c7e4e2d5a01", entrypoints: [],
        publisher: { publisher_id: "molis-home", display_name: "local" },
        ui: { display_name: "我的技能", description: "" },
        methods: [{ skill_id: skillId, name: "周报", summary: "写周报", tools: [], description: "写周报时使用。", applies_to: "assistant", body: `skills/${skillId}/SKILL.md` }],
      } as never,
      agentBodies: [{ entry_id: skillId, name: "周报", purpose: "写周报", body: "# 周报" }],
    }),
    retainedOf: () => [],
    preview: async () => {
      if (holdPreview) {
        holdPreview = false;
        previewEntered.resolve();
        await previewResume.promise;
      }
      return { preview_id: "p-race" } as never;
    },
    uninstall: async () => undefined,
    install: { confirm: async (_input, _who, _caller, complete) => { complete?.(); skillConfirms += 1; return { install_id: "i-1", plugin_id: "9d6b3c58-4a12-4c7e-b62c-1c7e4e2d5a01", state: "running" } as never; } },
    holdEdit: (id, caller) => {
      const since = service.revocationEpoch();
      return () => service.check({ scope, subject: permissionSubjectOf(caller.principal), caller, capability: capability.assetEdit("skill", id), effect: "local_write" }).verdict === "allow"
        && !service.revokedSince(since, permissionScopeKey(scope), subjectKeyOf(permissionSubjectOf(caller.principal)), capability.assetEdit("skill", id));
    },
  });
  const who = { project_id: projectId, actor_id: actorId };
  const exec = (caller: ActionCallContext) => ({ ...caller, beforeEffect: async () => undefined }) as never;
  const staleSkillSave = skillService.save({ scope: "project", skill_id: skillId, name: "周报", description: "旧请求。", applies_to: "assistant", body: "# stale" }, who, exec(assistantCaller));
  await previewEntered.promise;
  await service.revoke(me(projectId), skillGrant);
  await service.recordGrant(me(projectId), {
    scope, subjectKey: "assistant", capability: capability.assetEdit("skill", skillId), origin: "explicit_grant", source: "ui_toggle",
  });
  previewResume.resolve();
  await assert.rejects(staleSkillSave, { code: "actions.forbidden" }, "P0-04: skill save must fail when revoked & re-granted mid-preview");
  assert.equal(skillConfirms, 0, "stale skill save must never reach confirm");
  await skillService.save({ scope: "project", skill_id: skillId, name: "周报", description: "新请求。", applies_to: "assistant", body: "# fresh" }, who, exec(assistantCaller));
  assert.equal(skillConfirms, 1, "fresh skill save after re-grant succeeds");
});

test("113 P3b C-09 C-12: AssistantActionPolicies propagates SQLite write errors synchronously, rolls back multi-field change atomically, and emits zero unhandled rejections", async (t) => {
  const library = permissionLibrary(t);
  const service = library.open();
  const db = new DatabaseSync(":memory:");
  const store = new AssistantStore(db, undefined, () => service);
  t.after(() => store.close());

  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
  process.on("unhandledRejection", onUnhandled);
  t.after(() => process.off("unhandledRejection", onUnhandled));

  const heard: PermissionRevokedEvent[] = [];
  t.after(service.onRevoked(event => heard.push(event)));

  const actionKey = JSON.stringify(["todo.items.create", "todo-provider"]), action = capability.actionOf("todo-provider", "todo.items.create");
  // The answer for every AI is the second of the two that `change()` writes: refused, it fails mid-transaction.
  refuseWritesOf(library.db, action, "agents");

  const before = store.policies.read("local-person").forAction(actionKey);
  assert.deepEqual([before.enabled, before.confirm_always], [true, false]);

  // 1. Two-field `change()` throws synchronously, rolls back the first write (`disabled`), leaves `expected` untouched, and fires 0 `onRevoked`.
  assert.throws(
    () => store.policies.change("local-person", actionKey, { expected: before.expected, enabled: false, confirm_always: true }, () => {}),
    /refused/u,
  );
  const afterRollback = store.policies.read("local-person").forAction(actionKey);
  assert.deepEqual([afterRollback.enabled, afterRollback.confirm_always, afterRollback.expected], [true, false, before.expected]);
  assert.equal(heard.length, 0, "C-09: rolled-back write fires zero onRevoked events");
  assert.equal(service.listGrantsSync({ scopeKey: "home", subjectKey: "assistant" }).length, 0);

  // 2. `setConfirmAlways` throws synchronously on SQLite failure.
  assert.throws(() => store.setConfirmAlways("local-person", actionKey, true), /refused/u);

  // 3. `setActionEnabled` also throws synchronously when the Assistant's own answer is refused.
  refuseWritesOf(library.db, action);
  assert.throws(() => store.setActionEnabled("local-person", actionKey, false), /refused/u);
  assert.equal(heard.length, 0);

  // Flush microtask/timer queues to verify zero detached rejected promises.
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(unhandled, [], "zero unhandledRejection events");
});

test("P1-05 replication sync roundtrip accepts empty change_reason on replaced and withdrawn approval rules", async t => {
  const from = projectLibrary(t), to = projectLibrary(t);
  const sender = projectApprovalReplica(from, "p1", "same-space", () => undefined);
  const receiver = projectApprovalReplica(to, "p1", "same-space", () => undefined);
  const rules = projectApprovalRules(from, "p1");
  const saved = await rules.change({ kind: "set", scope: { kind: "project_default" }, requires_person: true, reason: "" }, person.actor_id, at, current);
  // Withdraw with empty reason (`change_reason = ""`) — previously crashed `replication.ts:validateRule`.
  await rules.change({ kind: "withdraw", id: saved.rules[0]!.id }, person.actor_id, at, current);
  const batch = sender.next()!;
  assert.ok(batch);
  assert.doesNotThrow(() => receiver.receive({ ...batch, revision: 1 }), "empty change_reason must replicate cleanly");
  assert.equal(projectApprovalRules(to, "p1").read().rules[0]?.state, "withdrawn");
  assert.equal(projectApprovalRules(to, "p1").read().rules[0]?.change_reason, "");
});

test("P1-03 & P1-04: withCallId callEnded drops unspent once grants, invalidations clear onceGrants, mcpEnabled reads real home.db state, and standalone homePermissionServiceFor fails closed", async t => {
  const home = hostHome(t);
  const uuid = plugin.kind === "plugin" ? plugin.pluginUuid : "";
  const { service, close } = createHostPermissions(home, hostSources({ open: ["p1"], home: [uuid] }));
  t.after(close);

  // 1. P1-03: an unspent `once` grant recorded inside `withCallId("c1", ...)` is purged when that call ends.
  let unspentGrantId = "";
  await withCallId("c-once-1", async () => {
    const rec = await service.recordGrant(me("p1"), {
      scope: p1,
      subjectKey: pluginKey,
      capability: capability.action("notes.send"),
      origin: "explicit_grant",
      lifespan: "once",
      call_id: "c-once-1",
    });
    unspentGrantId = rec.grantId;
  });
  const afterEnd = service.check({
    ...ask(p1, plugin, capability.action("notes.send"), "external_send"),
    caller: { principal: { kind: "plugin", plugin_uuid: uuid }, project_id: "p1", call_id: "c-once-1" },
    once_grant_id: unspentGrantId,
  });
  assert.equal(afterEnd.verdict, "prompt", "unspent once grant must be cleared when callEnded fires");

  // 2. P1-03: `invalidations` (Home restore/release) also clears active in-flight `onceGrants`.
  await withCallId("c-once-2", async () => {
    const rec = await service.recordGrant(me("p1"), {
      scope: p1,
      subjectKey: pluginKey,
      capability: capability.action("notes.send"),
      origin: "explicit_grant",
      lifespan: "once",
      call_id: "c-once-2",
    });
    releaseHeldHomeSqlite(home);
    const afterRestore = service.check({
      ...ask(p1, plugin, capability.action("notes.send"), "external_send"),
      caller: { principal: { kind: "plugin", plugin_uuid: uuid }, project_id: "p1", call_id: "c-once-2" },
      once_grant_id: rec.grantId,
    });
    assert.equal(afterRestore.verdict, "prompt", "Home release/restore invalidation must clear onceGrants");
  });

  // 3. P1-04: `enabled("mcp")` checks real `connector_connections` in `home.db` instead of hardcoded `false`.
  const mcpSubject: PermissionSubject = { kind: "mcp", serverId: "mcp-conn-1" };
  const mcpReq = ask(p1, mcpSubject, capability.mcpTool("mcp-conn-1", "search"), "read", {
    caller: { principal: { kind: "mcp_client", client_id: "agent:test" }, project_id: "p1" },
  });
  assert.deepEqual(service.check(mcpReq), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" }, "unknown MCP server fails closed");
  withHomeDatabase(home, PERMISSIONS_HOME_TABLES, ({ writer }) => {
    writer.exec(`CREATE TABLE IF NOT EXISTS connector_connections (
      connection_id TEXT PRIMARY KEY, service_id TEXT NOT NULL, display_name TEXT NOT NULL,
      auth_method TEXT NOT NULL, source TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
      removed_at TEXT, disconnected_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, authorized_at TEXT NOT NULL
    )`);
    writer.prepare(
      "INSERT INTO connector_connections(connection_id, service_id, display_name, auth_method, source, enabled, removed_at, disconnected_at, created_at, updated_at, authorized_at) VALUES (?, 'mcp-svc', 'MCP Test', 'mcp', 'manual', 1, NULL, NULL, ?, ?, ?)",
    ).run("mcp-conn-1", at, at, at);
  });
  assert.equal(service.check(mcpReq).verdict, "allow", "enabled MCP server in connector_connections is recognized by UPS");
  withHomeDatabase(home, PERMISSIONS_HOME_TABLES, ({ writer }) => {
    writer.prepare("UPDATE connector_connections SET enabled = 0 WHERE connection_id = ?").run("mcp-conn-1");
  });
  assert.deepEqual(service.check(mcpReq), { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" }, "disabling MCP server immediately fails closed");

  // 4. P2-02 F-12: standalone `homePermissionServiceFor` without a running Host fails closed for plugins and enforces C-03 pathFloor.
  const standaloneHome = hostHome(t);
  const standalone = homePermissionServiceFor(standaloneHome);
  assert.deepEqual(
    standalone.check(ask(p1, plugin, capability.action("notes.read"), "read")),
    { verdict: "deny", floorId: "C-09", reasonKey: "permissions.deny.disabled" },
    "standalone service without live Host refuses plugins fail-closed",
  );
  assert.deepEqual(
    standalone.check(ask(p1, { kind: "human" }, capability.dirRead("d1"), "read", { caller: me("p1", pressed), resourcePath: "/tmp/../etc/passwd" })),
    { verdict: "deny", floorId: "C-03", reasonKey: "permissions.deny.floor" },
    "standalone service still enforces C-03 pathFloor",
  );
});

test("U-01 rollback: Feed private-account reads require explicit feed:read permission and never pass via scope_default", async t => {
  const home = hostHome(t);
  const pluginWithout = "11111111-2222-4333-8444-555555555555";
  const pluginWith = "66666666-7777-4888-8999-aaaaaaaaaaaa";
  const feedUuid = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
  const enabled: HostEnabledPlugins = {
    partition: id => id === "p1" ? [{
      enabledPluginIds: () => [pluginWithout, pluginWith, feedUuid],
      manifest: pid => ({
        permissions: pid === pluginWith ? [{ permission: "feed:read", reason: "Read feed items" }] : [],
      }),
      grantsOf: pid => pid === pluginWith ? ["feed:read"] : [],
    }] : [],
    home: () => undefined,
  };
  const { service, close } = createHostPermissions(home, enabled);
  t.after(close);
  const permits = actionPermission(() => service);
  const feedProvider: ActionProvider = { provider_id: feedUuid, plugin_id: feedUuid, project_id: "p1", title: "Feed", kind: "plugin" };
  const callerOf = (pluginUuid: string): ActionCallContext => ({
    actor_id: `plugin:${pluginUuid}`, project_id: "p1", audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: pluginUuid }, permissions: [],
  });

  // Verify feed read actions in feedManifest explicitly declare `explicit_plugin_permissions: ["feed:read"]`.
  const feedReadActions = feedManifest.actions!.filter(def => def.action.permissions.includes("feed:read"));
  assert.ok(feedReadActions.length >= 3, "feedManifest exposes multiple feed:read actions");
  for (const def of feedReadActions) {
    assert.deepEqual(def.action.explicit_plugin_permissions, ["feed:read"], `${def.capability_id} declares explicit feed:read`);
  }
  const sampleReads = feedReadActions.filter(def => def.action.effect === "read" && def.action.permissions.every(p => p === "feed:read" || p === "evidence:read")).slice(0, 3);
  assert.ok(sampleReads.length > 0, "has pure feed:read query actions");

  // Same-partition enabled plugin WITHOUT `feed:read` is DENIED (not `scope_default`).
  for (const def of sampleReads) {
    assert.equal(permits(callerOf(pluginWithout), def, feedProvider), false, `${def.capability_id} denied without feed:read`);
  }

  // Same-partition enabled plugin WITH declared+granted `feed:read` is ALLOWED.
  for (const def of sampleReads) {
    assert.equal(permits(callerOf(pluginWith), def, feedProvider), true, `${def.capability_id} allowed with feed:read`);
  }
});

test("P1-03 U-01 S-15 S-43: delegated and page-initiated Feed reads enforce explicit feed:read across every plugin in the chain", async t => {
  const home = hostHome(t);
  const pluginWithout = "11111111-2222-4333-8444-555555555556";
  const pluginWith = "66666666-7777-4888-8999-aaaaaaaaaaab";
  const feedUuid = feedManifest.plugin_uuid, pluginOff = "99999999-2222-4333-8444-555555555556";
  let withGrants: readonly string[] = ["actions:delegate", "feed:read"];
  const enabled: HostEnabledPlugins = {
    partition: id => id === "p1" ? [{
      enabledPluginIds: () => [pluginWithout, pluginWith, feedUuid],
      manifest: pid => ({
        permissions: pid === pluginWith
          ? [{ permission: "actions:delegate", reason: "Delegate" }, { permission: "feed:read", reason: "Read feed items" }]
          : [{ permission: "actions:delegate", reason: "Delegate" }],
      }),
      grantsOf: pid => pid === pluginWith ? withGrants : pid === pluginOff ? undefined : ["actions:delegate"],
    }] : [],
    home: () => undefined,
  };
  const { service, close } = createHostPermissions(home, enabled);
  t.after(close);
  const permits = actionPermission(() => service);
  const actionService = new ActionService(undefined, { pluginPermits: permits });
  const feedRead = feedManifest.actions!.find(def => def.capability_id === "feed.content.read")!;
  const feedList = feedManifest.actions!.find(def => def.capability_id === "feed.content.list")!;
  const feedMarkRead = feedManifest.actions!.find(def => def.capability_id === "feed.items.read")!;
  assert.ok(feedRead && feedList && feedMarkRead, "feedManifest exposes content.read, content.list, and items.read");
  const feedProvider: ActionProvider = { provider_id: feedUuid, plugin_id: feedUuid, project_id: "p1", title: "Feed", kind: "plugin" };
  let ran = 0;
  t.after(actionService.registerProvider({
    provider: feedProvider,
    definitions: [feedRead, feedList, feedMarkRead],
    handlers: [feedRead, feedList, feedMarkRead].map(def => ({ ...def, handle: async () => { ran++; return { ok: true }; } })),
  }));

  const humanBase: ActionCallContext = {
    actor_id: "local-person", project_id: "p1", audience: "workflow",
    principal: { kind: "human", entry: "workbench" }, permissions: ["feed:read", "feed:write", "evidence:read"],
  };
  const pageCaller = (delegatedBy: string, messageRef: string): ActionCallContext => ({
    ...humanBase, delegated_by: delegatedBy,
    user_action: { source: "web", conversation_ref: "web:p1", message_ref: messageRef },
  });

  // 1. Page-initiated delegated Feed read (and local_write with feed:read) from a plugin holding only `actions:delegate` is REFUSED.
  const withoutRef = "page-msg-without";
  const unnoteWithout = notePageCommand(withoutRef, pluginWithout);
  t.after(unnoteWithout);
  const pageWithout = pageCaller(pluginWithout, withoutRef);
  for (const def of [feedRead, feedList, feedMarkRead]) {
    assert.equal(permits(pageWithout, def, feedProvider), false, `page-delegated ${def.capability_id} denied without feed:read`);
    await assert.rejects(
      actionService.invoke(pageWithout, { capability_id: def.capability_id, provider_id: feedUuid }, def === feedList ? {} : { item_id: "item-1" }),
      { code: "actions.plugin_permission" },
    );
  }
  assert.equal(ran, 0, "no Feed handler ran when page-delegating plugin lacked feed:read");

  // 2. Non-page delegated Feed read (`delegated_by` without `notePageCommand`) is also REFUSED when the delegator lacks `feed:read`.
  const nonPageWithout: ActionCallContext = { ...humanBase, delegated_by: pluginWithout };
  assert.equal(permits(nonPageWithout, feedRead, feedProvider), false);
  await assert.rejects(
    actionService.invoke(nonPageWithout, { capability_id: feedRead.capability_id, provider_id: feedUuid }, { item_id: "item-1" }),
    { code: "actions.plugin_permission" },
  );
  assert.equal(ran, 0);

  // What the person started in the Host's own surface is theirs where a plugin only hands it on, until they take the permission back from it.
  const persons: ActionCallContext = { ...nonPageWithout, delegated_from_person: true };
  assert.equal(permits(persons, feedRead, feedProvider), true);
  assert.equal(permits({ ...persons, enclosing_plugins: [pluginWith] }, feedRead, feedProvider), true);
  assert.equal(permits({ ...pageWithout, delegated_from_person: true }, feedRead, feedProvider), false, "a page is no such surface");
  assert.equal(permits({ ...persons, delegated_by: pluginOff }, feedRead, feedProvider), false, "nor is one through a plugin that is not on (C-09)");
  await setServiceSwitch(service, pluginWithout, "p1", "feed:read", false);
  assert.equal(permits(persons, feedRead, feedProvider), false);
  await setServiceSwitch(service, pluginWithout, "p1", "feed:read", true);

  // 3. Chained narrowing (C-11): a plugin holding `feed:read` cannot lend it to an outer plugin (`enclosing_plugins` or `pagePlugin`) lacking `feed:read`.
  const chainedOwn: ActionCallContext = {
    actor_id: `plugin:${pluginWith}`, project_id: "p1", audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: pluginWith }, permissions: ["feed:read"],
    enclosing_plugins: [pluginWithout],
  };
  assert.equal(permits(chainedOwn, feedRead, feedProvider), false, "outer enclosing plugin without feed:read narrows inner plugin holding feed:read");
  const pageCross = pageCaller(pluginWith, withoutRef);
  assert.equal(permits(pageCross, feedRead, feedProvider), false, "pagePlugin without feed:read narrows delegated_by plugin holding feed:read");
  await assert.rejects(
    actionService.invoke(pageCross, { capability_id: feedRead.capability_id, provider_id: feedUuid }, { item_id: "item-1" }),
    { code: "actions.plugin_permission" },
  );
  assert.equal(ran, 0);

  // 4. Page-initiated and non-page delegated Feed reads SUCCEED when the plugin explicitly declares & holds `feed:read`.
  const withRef = "page-msg-with";
  const unnoteWith = notePageCommand(withRef, pluginWith);
  t.after(unnoteWith);
  const pageWith = pageCaller(pluginWith, withRef);
  assert.equal(permits(pageWith, feedRead, feedProvider), true);
  assert.equal(permits(pageWith, feedList, feedProvider), true);
  await actionService.invoke(pageWith, { capability_id: feedRead.capability_id, provider_id: feedUuid }, { item_id: "item-1" });
  await actionService.invoke({ ...humanBase, delegated_by: pluginWith }, { capability_id: feedList.capability_id, provider_id: feedUuid }, {});
  assert.equal(ran, 2);

  // 5. Direct human call (no plugin in chain) continues to succeed unaffected.
  await actionService.invoke({ ...humanBase, audience: "user" }, { capability_id: feedRead.capability_id, provider_id: feedUuid }, { item_id: "item-1" });
  assert.equal(ran, 3);

  // 6. Revoking `feed:read` from `pluginWith` immediately refuses page-delegated Feed reads (C-09).
  withGrants = ["actions:delegate"];
  assert.equal(permits(pageWith, feedRead, feedProvider), false);
  await assert.rejects(
    actionService.invoke(pageWith, { capability_id: feedRead.capability_id, provider_id: feedUuid }, { item_id: "item-1" }),
    { code: "actions.plugin_permission" },
  );
  assert.equal(ran, 3);
});

test("P0-01 C-09: explicit deny on service:functions:manage (partition or home) blocks UPS manage_permission, Host actionPermission, Agent Round permissions, and judgment-rule writes with zero disk writes", async t => {
  const home = hostHome(t);
  const pluginUuid = "9f8e7d6c-5b4a-4321-8fed-cba987654321";
  const pluginSubject: PermissionSubject = { kind: "plugin", pluginUuid };
  const subjectKey = subjectKeyOf(pluginSubject);
  const personalScope: PermissionScope = { kind: "partition", partitionId: PERSONAL_SPACE_PROJECT_ID };
  const grants = ["functions:manage", "notes:read"] as const;
  const enabled: HostEnabledPlugins = {
    partition: id => id === PERSONAL_SPACE_PROJECT_ID ? [{
      enabledPluginIds: () => [pluginUuid],
      manifest: pid => pid === pluginUuid ? { permissions: grants.map(permission => ({ permission, reason: "Manage rules & read notes" })) } : undefined,
      grantsOf: pid => pid === pluginUuid ? [...grants] : undefined,
    }] : [],
    home: () => undefined,
  };
  const { service, close } = createHostPermissions(home, enabled);
  t.after(close);

  const functionsResource = openFunctionsService(home);
  t.after(() => functionsResource.close());
  const permits = actionPermission(() => service);
  const guardedActions = new ActionService(undefined, { pluginPermits: permits });
  const holdEditOnlyActions = new ActionService(undefined, { pluginPermits: () => true });
  const providerPorts = {
    modelAvailable: () => true,
    holdEdit: hostJudgmentRuleEditPermission(service),
    read: <T>(operation: (fn: typeof functionsResource.service) => T) => operation(functionsResource.service),
    run: async <T>(operation: (fn: typeof functionsResource.service) => Promise<T>) => operation(functionsResource.service),
  };
  const functionsProvider = functionsActionProvider(providerPorts);
  guardedActions.registerProvider(functionsProvider);
  holdEditOnlyActions.registerProvider(functionsProvider);

  const notesProvider: ActionProvider = { provider_id: "notes-provider", plugin_id: "77777777-8888-4999-8aaa-bbbbbbbbbbbb", project_id: PERSONAL_SPACE_PROJECT_ID, title: "Notes", kind: "plugin" };
  const notesRead = {
    capability_id: "notes.read",
    operation: "query" as const,
    action: {
      title: "Read notes", description: "Read notes", kind: "query" as const, effect: "read" as const, scope: "project" as const,
      audiences: ["user", "agent", "plugin"] as const, permissions: ["notes:read"], subject_kinds: [],
      input_schema: { type: "object" as const, properties: {} }, output_schema: { type: "object" as const, properties: {} },
    },
  };

  const humanCaller: ActionCallContext = {
    actor_id: "local-person", project_id: PERSONAL_SPACE_PROJECT_ID, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: ["functions:manage"],
  };
  const pluginCaller: ActionCallContext = {
    actor_id: `plugin:${pluginUuid}`, project_id: PERSONAL_SPACE_PROJECT_ID, audience: "plugin",
    principal: { kind: "plugin", plugin_uuid: pluginUuid }, permissions: [...grants],
  };
  const agentRoundCaller: ActionCallContext = {
    actor_id: "agent:prologue", project_id: PERSONAL_SPACE_PROJECT_ID, audience: "agent",
    principal: { kind: "plugin", plugin_uuid: pluginUuid }, permissions: [],
  };
  const delegatedHumanCaller: ActionCallContext = {
    ...humanCaller, delegated_by: pluginUuid, delegated_audience: "user", delegated_from_person: true,
  };
  const catalog = [
    { ...functionAuthoringActions.create, provider: functionsProvider.provider },
    { ...functionAuthoringActions.update, provider: functionsProvider.provider },
    { ...functionAuthoringActions.list, provider: functionsProvider.provider },
    { ...notesRead, provider: notesProvider },
  ];

  // Seed one saved judgment rule as the person.
  const { function: seed } = await guardedActions.invoke(humanCaller, { capability_id: functionAuthoringActions.create.capability_id, provider_id: FUNCTIONS_PROVIDER_ID }, {
    function_key: "p0_01_seed", primitive: "choice", name: "原始规则",
  }) as { function: { id: string; name: string; instructions: string } };
  const ruleEditCap = capability.assetEdit("judgment-rule", seed.id);
  const checkRuleEdit = () => service.check({
    scope: personalScope, subject: pluginSubject,
    caller: { principal: { kind: "plugin", plugin_uuid: pluginUuid }, project_id: PERSONAL_SPACE_PROJECT_ID },
    capability: ruleEditCap, effect: "local_write",
  });
  const holdsNow = servicePermission(() => service, PERSONAL_SPACE_PROJECT_ID);

  // Baseline: authorized plugin holding functions:manage passes UPS, actionPermission, Agent Round resolution, and custom notes:read.
  assert.deepEqual(checkRuleEdit(), { verdict: "allow", via: "manage_permission" });
  assert.equal(permits(pluginCaller, functionAuthoringActions.create, functionsProvider.provider), true);
  assert.equal(permits(pluginCaller, functionAuthoringActions.update, functionsProvider.provider), true);
  assert.equal(permits(pluginCaller, notesRead, notesProvider), true, "unrelated custom permission notes:read passes without false positive");
  assert.equal(holdsNow({ plugin_id: pluginUuid, grants }, "functions:manage"), true);
  assert.equal(holdsNow({ plugin_id: pluginUuid, grants }, "notes:read"), true);
  const roundBefore = resolveMcpActionContext(agentRoundCaller, catalog, service);
  assert.ok(roundBefore.permissions.includes("functions:manage"), "baseline Agent Round carries functions:manage");
  assert.ok(roundBefore.allowed_actions?.some(item => item.capability_id === functionAuthoringActions.create.capability_id));
  await guardedActions.invoke(pluginCaller, { capability_id: functionAuthoringActions.update.capability_id, provider_id: FUNCTIONS_PROVIDER_ID }, {
    id: seed.id, patch: { name: "基线更新", instructions: "基线指令" },
  });
  assert.equal(functionsResource.service.get(seed.id).name, "基线更新");
  assert.equal(functionsResource.service.get(seed.id).instructions, "基线指令");

  // Test explicit deny of `service:functions:manage` in BOTH partition scope and home scope.
  for (const denyScope of [personalScope, homeScope] as const) {
    const label = denyScope.kind;
    await service.patchToggle(me(PERSONAL_SPACE_PROJECT_ID), {
      scope: denyScope, subjectKey, capability: capability.service("functions:manage"), enabled: false,
    });

    // 1. Direct UPS check refuses manage_permission with exact verdict (`explicit_deny` / `permissions.deny.asset_edit`).
    assert.deepEqual(
      checkRuleEdit(),
      { verdict: "deny", floorId: "explicit_deny", reasonKey: "permissions.deny.asset_edit" },
      `P0-01 (${label}): UPS.check(asset:edit:judgment-rule) denies manage_permission after explicit service:functions:manage deny`,
    );

    // 2. Host actionPermission & servicePermission block functions:manage actions across direct plugin, delegated human, and Agent Round callers
    //    without false-positively rejecting unrelated custom permissions (notes:read).
    assert.equal(permits(pluginCaller, functionAuthoringActions.create, functionsProvider.provider), false, `${label}: plugin create denied`);
    assert.equal(permits(pluginCaller, functionAuthoringActions.update, functionsProvider.provider), false, `${label}: plugin update denied`);
    assert.equal(permits(pluginCaller, functionAuthoringActions.list, functionsProvider.provider), false, `${label}: plugin list denied`);
    assert.equal(permits(delegatedHumanCaller, functionAuthoringActions.create, functionsProvider.provider), false, `${label}: delegated human create denied`);
    assert.equal(permits(pluginCaller, notesRead, notesProvider), true, `${label}: unrelated notes:read stays allowed`);
    assert.equal(holdsNow({ plugin_id: pluginUuid, grants }, "functions:manage"), false, `${label}: servicePermission denies functions:manage`);
    assert.equal(holdsNow({ plugin_id: pluginUuid, grants }, "notes:read"), true, `${label}: servicePermission keeps notes:read`);

    const roundDenied = resolveMcpActionContext(agentRoundCaller, catalog, service);
    assert.equal(roundDenied.permissions.includes("functions:manage"), false, `${label}: Agent Round strips functions:manage from caller.permissions`);
    assert.equal(roundDenied.allowed_actions?.some(item => item.capability_id.startsWith("functions.authoring.")), false, `${label}: Agent Round drops functions.authoring.* actions`);
    assert.ok(roundDenied.permissions.includes("notes:read"), `${label}: Agent Round preserves unrelated notes:read`);

    // 3. Full ActionService chain rejects fresh create & update with exact error codes (`F-TEST-03`) and writes ZERO changes to disk.
    const rulesBefore = functionsResource.service.list();
    const seedBefore = functionsResource.service.get(seed.id);
    await assert.rejects(
      guardedActions.invoke(pluginCaller, { capability_id: functionAuthoringActions.create.capability_id, provider_id: FUNCTIONS_PROVIDER_ID }, {
        function_key: `p0_01_blocked_${label}`, primitive: "choice", name: "不应落盘的新规则",
      }),
      { code: "actions.plugin_permission" },
      `${label}: guarded ActionService rejects functions.authoring.create with actions.plugin_permission`,
    );
    await assert.rejects(
      guardedActions.invoke(pluginCaller, { capability_id: functionAuthoringActions.update.capability_id, provider_id: FUNCTIONS_PROVIDER_ID }, {
        id: seed.id, patch: { name: `不应落盘_${label}`, instructions: "被拒修改" },
      }),
      { code: "actions.plugin_permission" },
      `${label}: guarded ActionService rejects functions.authoring.update with actions.plugin_permission`,
    );
    // Defense-in-depth: even bypassing actionPermission directly into functionsActionProvider's holdEdit refuses with exact functions.edit_not_allowed.
    await assert.rejects(
      holdEditOnlyActions.invoke(pluginCaller, { capability_id: functionAuthoringActions.update.capability_id, provider_id: FUNCTIONS_PROVIDER_ID }, {
        id: seed.id, patch: { name: `绕过层不应落盘_${label}`, instructions: "绕过层被拒" },
      }),
      { code: "functions.edit_not_allowed" },
      `${label}: functionsActionProvider holdEdit rejects update with functions.edit_not_allowed`,
    );
    assert.equal(functionsResource.service.list().length, rulesBefore.length, `${label}: zero new rules written to disk`);
    assert.equal(functionsResource.service.get(seed.id).name, seedBefore.name, `${label}: existing rule name unchanged on disk`);
    assert.equal(functionsResource.service.get(seed.id).instructions, seedBefore.instructions, `${label}: existing rule instructions unchanged on disk`);

    // Re-enabling restores normal manage_permission & actionPermission authorization.
    await service.patchToggle(me(PERSONAL_SPACE_PROJECT_ID), {
      scope: denyScope, subjectKey, capability: capability.service("functions:manage"), enabled: true,
    });
    assert.deepEqual(checkRuleEdit(), { verdict: "allow", via: "manage_permission" }, `${label}: re-enable restores manage_permission`);
    assert.equal(permits(pluginCaller, functionAuthoringActions.create, functionsProvider.provider), true, `${label}: re-enable restores actionPermission`);
  }
});

test("S-08 decisions made on two devices before they met all stay on both", t => {
  const from = projectLibrary(t), to = projectLibrary(t);
  const sender = projectApprovalReplica(from, "p1", "same-space", () => undefined), receiver = projectApprovalReplica(to, "p1", "same-space", () => undefined);
  const decide = (db: ReturnType<typeof projectLibrary>, id: string) => db.transaction(() => projectReviewDecisions(db, "p1").commit({ ...request,
    reference: { ...request.reference, id }, request_key: `click-${id}` }, person, frozen, coverage, at, current.assertCurrent).record).immediate();
  const theirs = decide(from, "review-a"), mine = decide(to, "review-b");
  const first = sender.next()!;
  receiver.receive({ ...first, revision: 1 }); sender.acknowledge(first.key, first.operationId, 1);
  assert.deepEqual(receiver.conflicts(), []);
  const joined = receiver.next()!;
  assert.equal(joined.base, 1);
  sender.receive({ ...joined, revision: 2 });
  for (const db of [from, to]) assert.deepEqual([projectReviewDecisions(db, "p1").read(theirs.decision_id), projectReviewDecisions(db, "p1").read(mine.decision_id)], [theirs, mine]);
});
