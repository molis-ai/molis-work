import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import * as goalsPlugin from "@molis-ai/molis-work-plugin-goals";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { goalPluginActions } from "@molis-ai/molis-work-plugin-goals/contract";
import type { GoalEventDecisionResult } from "@molis-ai/molis-work-plugin-goals/contract";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionDefinition, type ActionMetadata, type ActionReference, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { managementCaller, managementGoals } from "./goal-management-caller.js";
import { callAs, callerPlugin, issuedCaller, registerProbe, startProjectPlugins } from "./fixtures/plugin-callers.js";
import { goalApplicationOf } from "./fixtures/goal-application.js";
import { projectRulesPage, webGoalReviews } from "./fixtures/project-review-entry.js";
import { serveTestHost, openTestHome } from "./fixtures/test-home.js";
import { assertWrittenNowhere } from "./fixtures/written-nowhere.js";
import { hostOwnCall, hostOwnClient } from "./fixtures/principals.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/**
 * The ten writes that used to have a typed management door of their own. They are registered actions now, and a management caller
 * (the CLI, the management MCP) calls them like any other caller: the person on this machine is the writer. Each is shown with
 * the business fields it needs; the identity is looked at on top of them.
 */
type FormerDoor = { name: string; definition: ActionReference & { readonly action: ActionMetadata };
  call(client: BoundActionClient, input: object): Promise<unknown>; business: Record<string, unknown> };
const formerDoors = (goal_id: string, cursor: number): FormerDoor[] => [
  { name: "configure", definition: goalsActions.configure, call: (client, input) => client.invoke(goalsActions.configure, input as never), business: { goal_id, types: [] } },
  { name: "report", definition: goalsActions.report, call: (client, input) => client.invoke(goalsActions.report, input as never), business: { goal_id, events: [] } },
  { name: "progress", definition: goalsActions.progress, call: (client, input) => client.invoke(goalsActions.progress, input as never), business: { goal_id, based_on_cursor: cursor, summary: "进展" } },
  { name: "concern", definition: goalsActions.concern, call: (client, input) => client.invoke(goalsActions.concern, input as never), business: { goal_id, action: "open", title: "问题" } },
  { name: "request decision", definition: goalsActions.requestDecision, call: (client, input) => client.invoke(goalsActions.requestDecision, input as never), business: { goal_id, question: "是否继续？" } },
  { name: "cite decision", definition: goalsActions.citeDecision, call: (client, input) => client.invoke(goalsActions.citeDecision, input as never), business: { goal_id, decision_id: "d" } },
  { name: "agreement", definition: goalsActions.agree, call: (client, input) => client.invoke(goalsActions.agree, input as never), business: { goal_id } },
  { name: "closure", definition: goalsActions.close, call: (client, input) => client.invoke(goalsActions.close, input as never), business: { goal_id, kind: "complete", reason: "收尾" } },
  { name: "resume", definition: goalsActions.resume, call: (client, input) => client.invoke(goalsActions.resume, input as never), business: { goal_id, reason: "继续" } },
  { name: "note", definition: goalsActions.note, call: (client, input) => client.invoke(goalsActions.note, input as never), business: { goal_id, body: "便笺" } },
];

/**
 * The CLI and the management MCP are the management door. They have no caller identity of their own, so they record the person on
 * this machine; an actor_id or actor_kind carried in the arguments is dropped before the handler (batch 113 W1-b), never trusted.
 * Goals management writes are actions. The action caller supplies the project and identity,
 * so a foreign project stays a scope mismatch and an input cannot supply the writer.
 */
test("every management write records the person on this machine and never an identity in its arguments", async () => {
  const home = await mkdtemp(join(tmpdir(), "goal-management-identity-"));
  const project = await withCatalog({ homeDirectory: home }, async catalog => { const created = await catalog.createProject({ display_name: "Identity", actor_id: "user" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const actions = host.actionClient(ref), project_id = project.project_id, goal_id = "IDENTITY-GOAL";
  const management = managementGoals(actions, project_id);
  const cursor = async () => (await management.invoke(goalsActions.state, { goal_id })).goal_event_cursor;
  const event = (eventId: string) => host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.readEvent(project_id, goal_id, eventId));
  try {
    const intent = { goal_id, title: "管理入口", outcome: "记在本机这个人身上", idempotency_key: "create" };
    assert.equal((await management.invoke(goalsActions.create, intent)).replayed, false);
    assert.equal((await management.invoke(goalsActions.create, intent)).replayed, true, "the same key replays for the same person");
    const before = await cursor();

    for (const [definition, business] of [[goalsActions.create, { title: "目标" }], [goalsActions.decide, { goal_id, conclusion: "可以" }]] as const) {
      await assert.rejects(actions.invoke(managementCaller("foreign"), definition, { ...business, idempotency_key: "foreign", actor_id: "someone-else" } as never),
        { code: "actions.scope_mismatch" }, "the caller's project is checked before its input");
    }
    // The ten writes that are actions now: the input names neither who writes nor which project (both come from the management caller's
    // context; an identity added to it is dropped before the handler, batch 113 W1-b), and a context for a foreign project is a scope mismatch.
    for (const { name, definition, business } of formerDoors(goal_id, before)) {
      const schema = definition.action.input_schema as { properties?: Record<string, unknown> };
      assert.deepEqual(["actor_id", "actor_kind", "project_id"].filter(field => field in (schema.properties ?? {})), [], `${name}: its input does not name who writes`);
      await assert.rejects(actions.invoke(managementCaller("foreign", `foreign-${name}`), definition, { ...business, idempotency_key: `foreign-${name}` }),
        { code: "actions.scope_mismatch" }, `${name}: a foreign project is a scope mismatch`);
    }
    const forgedActive = { goal_id, reason: "当前", idempotency_key: "refused-active", actor_id: "someone-else" };
    await assert.rejects(actions.invoke(managementCaller("foreign"), goalsActions.active, forgedActive as never), { code: "actions.scope_mismatch" });
    const forgedCheck = { proposal_id: "p", idempotency_key: "refused-check", actor_id: "someone-else" };
    await assert.rejects(actions.invoke(managementCaller("foreign"), goalsActions.treeCheck, forgedCheck as never), { code: "actions.scope_mismatch" });
    // The progress action Coding uses has no project in its input; the management caller is the door there too.
    assert.equal(await cursor(), before, "a refused call writes nothing");

    // Without an identity the writer is the person on this machine, and the same key replays for that person.
    const note = { goal_id, body: "便笺", idempotency_key: "note" };
    const noted = await management.invoke(goalsActions.note, note);
    assert.equal(noted.recorded, true);
    const written = await event(noted.event_id);
    assert.equal(written.actor_id, LOCAL_PERSON_ACTOR_ID);
    assert.equal(written.actor_kind, "user");
    assert.equal((await management.invoke(goalsActions.note, note)).replayed, true);
    const progress = { goal_id, based_on_cursor: await cursor(), summary: "进展", idempotency_key: "progress" };
    assert.equal((await management.invoke(goalsActions.progress, progress)).progress_summary.actor_id, LOCAL_PERSON_ACTOR_ID);
    const record = { goal_id, based_on_cursor: await cursor(), summary: "再一条进展", idempotency_key: "record" };
    const recorded = await management.invoke(goalPluginActions.progress, record);
    assert.equal(recorded.progress_summary.actor_id, LOCAL_PERSON_ACTOR_ID);
    assert.equal((await management.invoke(goalPluginActions.progress, record)).replayed, true);

    // With an identity in the arguments the writer is still the person on this machine: the claimed one is dropped, never recorded.
    for (const identity of [{ actor_id: "someone-else" }, { actor_kind: "runtime" }, { actor_id: "someone-else", actor_kind: "runtime" }]) {
      const label = Object.keys(identity).join(" and ");
      const forgedNote = await management.invoke(goalsActions.note, { goal_id, body: `带${label}的便笺`, idempotency_key: `forged-note-${label}`, ...identity } as typeof note);
      const forgedWritten = await event(forgedNote.event_id);
      assert.deepEqual([forgedWritten.actor_id, forgedWritten.actor_kind], [LOCAL_PERSON_ACTOR_ID, "user"], `a note claiming ${label}`);
      const forgedProgress = { goal_id, based_on_cursor: await cursor(), summary: `带${label}的进展`, idempotency_key: `forged-progress-${label}`, ...identity };
      assert.equal((await management.invoke(goalsActions.progress, forgedProgress as typeof progress)).progress_summary.actor_id, LOCAL_PERSON_ACTOR_ID, `progress claiming ${label}`);
      const forgedRecord = { goal_id, based_on_cursor: await cursor(), summary: `带${label}的记录`, idempotency_key: `forged-record-${label}`, ...identity };
      assert.equal((await management.invoke(goalPluginActions.progress, forgedRecord as typeof record)).progress_summary.actor_id, LOCAL_PERSON_ACTOR_ID, `a record claiming ${label}`);
    }
    const forgedGoal = "IDENTITY-FORGED";
    await management.invoke(goalsActions.create, { goal_id: forgedGoal, title: "带身份新建", outcome: "记在本机这个人身上", idempotency_key: "forged-create", actor_id: "someone-else", actor_kind: "runtime" } as typeof intent);
    const created = (await management.invoke(goalsActions.events, { goal_id: forgedGoal })).events;
    assert.ok(created.length > 0 && created.every(row => row.actor_id === LOCAL_PERSON_ACTOR_ID), "a goal created claiming someone else is the person's");
    assertWrittenNowhere(home, "someone-else", "an identity claimed in the arguments");
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

// W3-07-5-01: fixed protocol literals, independent of the removed exports, all at version 1.
const RETIRED_GOALS_ENTRIES = [
  ["io.molis.work.local-host.board.initialize", "command"], ["io.molis.work.local-host.board.snapshot", "query"],
  ["io.molis.work.goals.events.create-intent", "command"], ["io.molis.work.goals.events.decide", "command"],
  ["io.molis.work.goals.submit-goal-tree-proposal", "command"], ["io.molis.work.goals.list-goal-tree-proposals", "query"],
  ["io.molis.work.goals.check-goal-tree-proposal", "command"], ["io.molis.work.goals.decide-goal-tree-proposal", "command"],
  ["io.molis.work.local-host.project.guidance", "query"], ["io.molis.work.local-host.goals.set-active", "command"],
  ["goals.context.list.v1", "query"], ["goals.context.read.v1", "query"],
  ["goals.progress.record.v1", "command"], ["goals.progress.receipt.v1", "query"],
] as const;

test("W3-07-5-01 / W3-07-8-02: all fourteen retired Goals literals refuse Host and SDK callers, including an unflagged descriptor", async () => {
  const home = await mkdtemp(join(tmpdir(), "goal-management-plugin-"));
  const project = await withCatalog({ homeDirectory: home }, async catalog => { const created = await catalog.createProject({ display_name: "Plugin", actor_id: "user" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const writer = callerPlugin("goalwriter", { "goals:read": true, "goals:write": true });
  // A plugin whose Manifest still lists every retired literal: listing one does not bring it back.
  const retired = callerPlugin("goalretired", {});
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, pluginFixtures: { project: [writer.definition, retired.definition] } });
  const typed = host.client(ref), project_id = project.project_id, goal_id = "PLUGIN-GOAL";
  const management = managementGoals(host.actionClient(ref), project_id);
  const event = (eventId: string) => host.withProject(ref, runtime => goalApplicationOf(runtime).goalEvents.readEvent(project_id, goal_id, eventId));
  try {
    await host.withProject(ref, () => undefined);
    // The caller the Host issued the writer plugin's session; a plugin's call presents it, and only it.
    const probe = registerProbe(host.actionRegistry(ref), "project");
    await startProjectPlugins(host, ref);
    const issued = await issuedCaller(probe, writer, project_id);
    const forged: HostPluginCaller = { ...issued, assertActive: () => {} };
    await management.invoke(goalsActions.create, { goal_id, title: "插件", outcome: "不能冒充本机这个人", idempotency_key: "create" });
    const before = await management.invoke(goalsActions.snapshot, {});
    // A descriptor with no action behind it: what an old caller still holding the literal would pass.
    const descriptors = RETIRED_GOALS_ENTRIES.map(([capability_id, operation]) => ({ capability_id, operation }) as ActionDefinition<unknown, unknown>);
    const sdk = retired.actions(project_id), control = { beforeEffect: async () => {} };
    for (const descriptor of descriptors) {
      for (const availability of [typed.availability(descriptor), sdk.availability(descriptor)]) {
        assert.equal(availability.available, false, descriptor.capability_id);
        assert.equal(!availability.available && availability.code, "actions.dependency_missing", descriptor.capability_id);
      }
      const input = { project_id, title: "不可复活", goal_id: "PLUGIN-SECOND", idempotency_key: "retired" };
      const callId = newCallId();
      await withCallId(callId, () => assert.rejects(hostOwnClient(host, ref).invoke(descriptor, input), { code: "actions.missing" }, descriptor.capability_id));
      const rows = host.callLog!.find(callId);
      assert.equal(rows.length, 1, "the refused call has one findable diagnostic row");
      assert.deepEqual([rows[0]!.code, rows[0]!.refused, rows[0]!.operation, rows[0]!.message], ["actions.missing", true, "unknown", undefined]);
      await assert.rejects(sdk.invoke(descriptor, input, control), { code: "actions.dependency_missing" }, descriptor.capability_id);
    }
    assert.deepEqual(await management.invoke(goalsActions.snapshot, {}), before, "retired entries write no Goal, active selection or proposal");
    assert.deepEqual(Object.values(goalsPlugin).filter(value => value && typeof value === "object" && "capability_id" in value
      && RETIRED_GOALS_ENTRIES.some(([id]) => id === (value as { capability_id: unknown }).capability_id)), [], "the package exports no retired descriptor");
    const second = () => host.withProject(ref, runtime => goalApplicationOf(runtime).goalQueries.getGoal(project_id, "PLUGIN-SECOND"));
    await assert.rejects(second(), { code: "goals.not_found" }, "the retired create entry left no record");

    // Reversible create/note record the plugin's actual caller, the person its session runs for; an identity in the input is dropped.
    const pluginCaller = callAs(issued, ["goals:read", "goals:write"]);
    await host.actionClient(ref).invoke(pluginCaller, goalsActions.create,
      { goal_id: "PLUGIN-SECOND", title: "再一个", idempotency_key: "plugin-intent" });
    assert.equal((await second()).goal_id, "PLUGIN-SECOND");
    const pluginCreated = await management.invoke(goalsActions.events, { goal_id: "PLUGIN-SECOND" });
    assert.equal(pluginCreated.events[0]!.actor_id, issued.actor_id, "reversible create records the real caller");
    const forgedNote = await host.actionClient(ref).invoke(pluginCaller, goalsActions.note,
      { goal_id, body: "伪造写作者", idempotency_key: "forged-plugin-note", actor_id: LOCAL_PERSON_ACTOR_ID } as never) as { event_id: string };
    assert.equal((await event(forgedNote.event_id)).actor_id, issued.actor_id, "the writer is the caller, never a name in the input");
    const pluginNote = await typedActionClient(host.actionClient(ref)).invoke(pluginCaller, goalsActions.note, { goal_id, body: "插件写的便笺", idempotency_key: "plugin-note" });
    assert.equal((await event(pluginNote.event_id)).actor_id, issued.actor_id);
    const noted = await management.invoke(goalsActions.note, { goal_id, body: "本机这个人写的便笺", idempotency_key: "note" });
    assert.equal((await event(noted.event_id)).actor_id, LOCAL_PERSON_ACTOR_ID);
    const cursor = (await management.invoke(goalsActions.state, { goal_id })).goal_event_cursor;
    await assert.rejects(host.actionClient(ref).invoke({ ...pluginCaller, host_plugin: forged },
      goalPluginActions.progress, { goal_id, based_on_cursor: cursor, summary: "伪造的插件身份", idempotency_key: "plugin-progress" }), { code: "host.plugin_caller_invalid" });
    assert.equal((await management.invoke(goalsActions.state, { goal_id })).goal_event_cursor, cursor);
    // PG-006: the progress record is not kept for a list of builtin plugins; a plugin that holds goals:write records it as itself.
    const recorded = await typedActionClient(host.actionClient(ref)).invoke(pluginCaller, goalPluginActions.progress, { goal_id, based_on_cursor: cursor, summary: "插件记下的进展", idempotency_key: "plugin-progress" });
    assert.equal(recorded.progress_summary.actor_id, issued.actor_id);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

/**
 * A project on a fresh Home, with the callers the approval rule is tried through: the management MCP, the person's Web
 * action client and a runtime's. `supported` makes a Goal whose one requirement the work supports and, unless `accepted` is false, the
 * person accepts through the Web (a report alone meets nothing, PWA-144), so the project's approval rule is the only thing left to
 * satisfy. The acceptance is not that approval (user decision 2026-11-05: accepting requirements and approving completion are separate).
 */
async function approvalProject(name: string) {
  const home = await mkdtemp(join(tmpdir(), `goal-management-${name}-`));
  const project = await withCatalog({ homeDirectory: home }, async catalog => { const created = await catalog.createProject({ display_name: name, actor_id: "user" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const project_id = project.project_id, management = managementGoals(host.actionClient(ref), project_id);
  const served = await serveTestHost(null, { home, host });
  const webReview = webGoalReviews(served.web, project_id);
  const rule = projectRulesPage(served, project_id);
  type DecideInput = typeof goalsActions.decide extends ActionDefinition<infer Input, infer _Output> ? Input : never;
  const decide = async (input: DecideInput) => {
    const output = await webReview.submit<GoalEventDecisionResult>(await webReview.prepare(goalsActions.decide, input));
    assert.ok(output.result);
    return output.result;
  };
  const runtime = bindActionClient(host.actionClient(ref), () => ({ actor_id: "runtime:closer", audit_actor_id: "runtime:closer:session",
    audience: "agent", principal: { kind: "assistant" }, project_id, permissions: ["goals:read", "goals:write", "attention:write"] }));
  const web = bindActionClient(host.actionClient(ref), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id,
    permissions: ["goals:read", "goals:write", "goals:decide", "attention:write"], user_action: { source: "web", conversation_ref: "web:approval", message_ref: "web:click" } }));
  const requirement = (goal_id: string) => `${goal_id}-requirement`;
  const supported = async (goal_id: string, { human = false, accepted = true } = {}) => {
    await runtime.invoke(goalsActions.create, { goal_id, title: "需要点头", outcome: "结果可以检查", idempotency_key: `create-${goal_id}`,
      requirements: [{ requirement_id: requirement(goal_id), statement: "结果可以检查", ...(human ? { human_decision_required: true } : {}) }] });
    await runtime.invoke(goalsActions.configure, { goal_id, idempotency_key: `configure-${goal_id}`,
      types: [{ type_id: "work", version: 1, name: "交付", purpose: "保留事实",
        fields: [{ field_id: "body", name: "正文", purpose: "原文", format: "longtext", required: true }] }],
      requirement_bindings: [{ type_id: "work", requirement_id: requirement(goal_id) }] });
    await runtime.invoke(goalsActions.report, { goal_id, idempotency_key: `report-${goal_id}`,
      events: [{ type_id: "work", type_version: 1, title: "交付", fields: { body: "已交付" } }] });
    if (accepted) await accept(goal_id, [requirement(goal_id)]);
  };
  // The person's acceptance and the requirements themselves are the platform's (contract-design §10), written here in the project's library.
  const accept = (goal_id: string, requirement_ids: string[]) => host.withProject(ref, open => goalApplicationOf(open).decide(project_id, goal_id, requirement_ids));
  const addRequirement = (goal_id: string, requirement_id: string, statement: string) => host.withProject(ref, open => {
    const goals = goalApplicationOf(open), view = goals.acceptanceView(project_id, goal_id);
    goals.setRequirements(project_id, goal_id, [...view.requirements.map(item => ({ requirement_id: item.id, statement: item.statement,
      human_decision_required: item.requires_person })), { requirement_id, statement }], view.round > 0);
  });
  const personOn = (goal_id: string) => host.withProject(ref, open => goalApplicationOf(open).acceptanceView(project_id, goal_id).requirements
    .find(item => item.id === requirement(goal_id))?.person);
  const closeInput = async (goal_id: string, idempotency_key: string) => {
    const state = await runtime.invoke(goalsActions.state, { goal_id });
    return { goal_id, kind: "complete" as const, result: "结果可以检查", reason: "试着完成", idempotency_key,
      expected_config_version: state.config.version, expected_agreement_version: state.agreement.version };
  };
  return { host, ref, management, project_id, runtime, web, decide, accept, addRequirement, personOn, rule, requirement, supported, closeInput,
    done: async () => { await served.close(); await host.close(); await rm(home, { recursive: true, force: true }); } };
}

const SELF_REPORTED = "goals.event_closure.requirement_unsupported";

/**
 * The management door records its closes as the person on this machine, a user. Under the project rule 「完成前必须你点头」 that is
 * still not the approval (specs/goal-closure-identity): neither is the Web's complete button or a runtime's close. What releases the
 * rule is a trusted user decision that authorizes completing, which the person makes in the workbench. An accepted requirement
 * is not it (user decision 2026-11-05: accepting requirements and approving completion are separate).
 */
test("under the project approval rule a close from the management door, the Web or a runtime is not the approval, and neither is an accepted requirement (user decision 2026-11-05)", async () => {
  const { host, ref, management, project_id, runtime, web, decide, accept, rule, requirement, supported, closeInput, done } = await approvalProject("approval");
  const closers = {
    runtime: async (goal_id: string, key: string) => runtime.invoke(goalsActions.close, await closeInput(goal_id, key)),
    web: async (goal_id: string, key: string) => web.invoke(goalsActions.close, await closeInput(goal_id, key)),
    management: async (goal_id: string, key: string) => management.invoke(goalsActions.close, await closeInput(goal_id, key)),
  };
  const APPROVAL_REQUIRED = "goals.event_closure.human_approval_required";
  try {
    // Without the rule the management door completes a supported and accepted Goal, so a refusal below is the rule's and not the door's.
    await supported("CONTROL");
    assert.equal((await closers.management("CONTROL", "close-control")).completion_applied, true);

    await rule.setDefault(true, "The project requires approval");
    await supported("DECIDED");
    for (const [name, close] of Object.entries(closers)) {
      const held = await close("DECIDED", `close-${name}`);
      assert.equal(held.completion_applied, false, `${name} clicking complete is not the approval`);
      assert.deepEqual(held.unmet_reasons.map(reason => reason.code), [APPROVAL_REQUIRED], name);
      if (name === "management") {
        // What makes the case worth pinning: the held close is recorded as the person on this machine, a user.
        const recorded = await host.withProject(ref, open => goalApplicationOf(open).goalEvents.readEvent(project_id, "DECIDED", held.event_id));
        assert.deepEqual([recorded.actor_id, recorded.actor_kind], [LOCAL_PERSON_ACTOR_ID, "user"]);
      }
    }
    // A decision from the person that authorizes complete releases it, for the same door that was held back before.
    await decide({ goal_id: "DECIDED", idempotency_key: "allow", conclusion: "可以完成",
      effects: [{ kind: "authorize_action", action: "complete" }], scope: { action: "complete" } });
    assert.equal((await closers.management("DECIDED", "close-management-after")).completion_applied, true);

    // The person's acceptance on the platform meets the requirement and does not release the rule: with no decision about
    // completing, the close stays held for the approval alone, and an authorization from the person then releases it.
    await supported("ACCEPTED", { accepted: false });
    assert.deepEqual((await closers.runtime("ACCEPTED", "close-before")).unmet_reasons.map(reason => reason.code), [SELF_REPORTED, APPROVAL_REQUIRED]);
    await accept("ACCEPTED", [requirement("ACCEPTED")]);
    const accepted = await closers.runtime("ACCEPTED", "close-after");
    assert.equal(accepted.completion_applied, false, "an accepted requirement is not the approval");
    assert.deepEqual(accepted.unmet_reasons.map(reason => reason.code), [APPROVAL_REQUIRED]);
    await decide({ goal_id: "ACCEPTED", idempotency_key: "allow-accepted", conclusion: "可以完成",
      effects: [{ kind: "authorize_action", action: "complete" }], scope: { action: "complete" } });
    assert.equal((await closers.runtime("ACCEPTED", "close-authorized")).completion_applied, true);
  } finally { await done(); }
});


/**
 * A plain acceptance of a requirement, the answer the protocol has a runtime ask for, says that requirement is met and nothing more. It
 * used to count as a nod of the same kind as an authorization to complete (specs/goal-closure-identity, the second decision of
 * 2026-10-09); the user decided on 2026-11-05 that accepting requirements and approving completion are separate, so under the rule it
 * releases nothing in any round or for any agreement. The three flows are the ones the review reproduced, on a real Host with the Web's
 * decision button.
 */
test("under the project approval rule a plain acceptance of a requirement from the Web is not the approval, in any round or for any agreement (user decision 2026-11-05: accepting requirements and approving completion are separate)", async () => {
  const { runtime, decide, accept: acceptOnPlatform, addRequirement, personOn, rule, requirement, supported, closeInput, done } = await approvalProject("accepted");
  const APPROVAL_REQUIRED = "goals.event_closure.human_approval_required";
  const accept = (goal_id: string, _key: string, requirement_ids: string[]) => acceptOnPlatform(goal_id, requirement_ids);
  const authorize = (goal_id: string, idempotency_key: string) => decide({ goal_id, idempotency_key,
    conclusion: "可以完成", effects: [{ kind: "authorize_action", action: "complete" }], scope: { action: "complete" } });
  const closeNow = async (goal_id: string, key: string) => runtime.invoke(goalsActions.close, await closeInput(goal_id, key));
  const reportAgain = (goal_id: string, _requirement_id: string, idempotency_key: string) => runtime.invoke(goalsActions.report, { goal_id, idempotency_key,
    events: [{ type_id: "work", type_version: 1, title: "交付", fields: { body: "又交付了" } }] });
  const heldFor = async (goal_id: string, key: string, reasons: string[], what: string) => {
    const closure = await closeNow(goal_id, key);
    assert.equal(closure.completion_applied, false, what);
    assert.deepEqual(closure.unmet_reasons.map(reason => reason.code), reasons, what);
  };
  const verdictOn = personOn;
  try {
    await rule.setDefault(true, "The project requires approval");

    // The round: the acceptance alone is held for the approval; authorized, it completes. Resumed and supported again, the requirement
    // is still accepted and the close is held again; accepting again changes nothing, an authorization in the new round releases it.
    await supported("ROUND", { accepted: false });
    await accept("ROUND", "accept-round", [requirement("ROUND")]);
    await heldFor("ROUND", "close-round-0", [APPROVAL_REQUIRED], "the acceptance alone");
    await authorize("ROUND", "authorize-round");
    assert.equal((await closeNow("ROUND", "close-round-1")).completion_applied, true);
    await runtime.invoke(goalsActions.resume, { goal_id: "ROUND", idempotency_key: "resume-round", reason: "还要再做一轮" });
    await reportAgain("ROUND", requirement("ROUND"), "report-round-2");
    assert.equal(await verdictOn("ROUND"), "accepted", "the requirement is still accepted");
    await heldFor("ROUND", "close-round-2", [APPROVAL_REQUIRED], "resumed, earlier acceptance");
    await accept("ROUND", "accept-round-again", [requirement("ROUND")]);
    await heldFor("ROUND", "close-round-2b", [APPROVAL_REQUIRED], "resumed, accepted again");
    await authorize("ROUND", "authorize-round-again");
    assert.equal((await closeNow("ROUND", "close-round-3")).completion_applied, true);

    // The agreement: the person adds a requirement in the platform's column and the work reports on it. The person accepts both, and
    // the acceptances still release nothing; an authorization for the agreement as it stands does.
    await supported("AGREEMENT", { accepted: false });
    await accept("AGREEMENT", "accept-agreement", [requirement("AGREEMENT")]);
    await addRequirement("AGREEMENT", "AGREEMENT-new", "新加的要求");
    await reportAgain("AGREEMENT", "AGREEMENT-new", "report-agreement-new");
    assert.equal(await verdictOn("AGREEMENT"), "accepted", "the requirement is still accepted");
    await heldFor("AGREEMENT", "close-agreement-0", [SELF_REPORTED, APPROVAL_REQUIRED], "requirement added, not yet accepted");
    await accept("AGREEMENT", "accept-agreement-new", ["AGREEMENT-new"]);
    await heldFor("AGREEMENT", "close-agreement-1", [APPROVAL_REQUIRED], "requirement added and accepted, earlier acceptance");
    await accept("AGREEMENT", "accept-agreement-again", [requirement("AGREEMENT")]);
    await heldFor("AGREEMENT", "close-agreement-1b", [APPROVAL_REQUIRED], "accepted again for the current agreement");
    await authorize("AGREEMENT", "authorize-agreement");
    assert.equal((await closeNow("AGREEMENT", "close-agreement-2")).completion_applied, true);

    // A requirement that needs the person's acceptance. The authorization is the nod the rule asks for, but the requirement still
    // needs its own acceptance; the two are separate, and with both the close goes through. Resumed with nothing new, it stays
    // accepted, and the rule asks for an authorization again.
    await supported("HUMAN", { human: true, accepted: false });
    await authorize("HUMAN", "authorize-human");
    await heldFor("HUMAN", "close-human-1", ["goals.event_closure.human_decision_required"], "authorized, the requirement not accepted");
    await accept("HUMAN", "accept-human", [requirement("HUMAN")]);
    assert.equal((await closeNow("HUMAN", "close-human-2")).completion_applied, true);
    await runtime.invoke(goalsActions.resume, { goal_id: "HUMAN", idempotency_key: "resume-human", reason: "还要再做一轮" });
    await reportAgain("HUMAN", requirement("HUMAN"), "report-human-2");
    assert.equal(await verdictOn("HUMAN"), "accepted", "the requirement stays accepted");
    await heldFor("HUMAN", "close-human-3", [APPROVAL_REQUIRED], "resumed, the acceptance and the authorization of the round before");
    await authorize("HUMAN", "authorize-human-again");
    assert.equal((await closeNow("HUMAN", "close-human-4")).completion_applied, true);
  } finally { await done(); }
});

/** Type errors a small caller gets from the built declarations. The test runner strips types, so the types are checked here. */
function typeErrors(source: string): string[] {
  const file = fileURLToPath(new URL("./goal-management-types.virtual.ts", import.meta.url));
  const options: ts.CompilerOptions = { noEmit: true, strict: true, skipLibCheck: true, target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, types: ["node"],
    typeRoots: [fileURLToPath(new URL("../node_modules/@types", import.meta.url))] };
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);
  host.getSourceFile = (name, ...rest) => name === file ? ts.createSourceFile(file, source, rest[0], true) : read(name, ...rest);
  return ts.getPreEmitDiagnostics(ts.createProgram([file], options, host))
    .filter(diagnostic => !diagnostic.file || diagnostic.file.fileName === file)
    .map(diagnostic => `line ${diagnostic.file ? ts.getLineAndCharacterOfPosition(diagnostic.file, diagnostic.start ?? 0).line + 1 : 0}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")}`);
}

const FREE_OF_IDENTITY = `
type Identity = "actor_id" | "actor_kind";
type KeysOf<Input> = Input extends readonly [infer First, ...unknown[]] ? keyof First : keyof Input;
type Free<Input> = [Extract<KeysOf<Input>, Identity>] extends [never] ? true : false;`;

/**
 * The host drops an actor_id or actor_kind in these entries' arguments, so a caller that follows the types must not be asked for
 * one. `GoalTreeProposalCheckInput` is the domain input and still names the actor, which the action handler derives from its trusted context.
 */
test("the management actions are typed without an identity, so a caller that follows the types is not refused", { timeout: 180_000 }, () => {
  const source = `
import type { ActionDefinition, BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
${FREE_OF_IDENTITY}
type Input<T> = T extends ActionDefinition<infer I, infer _O> ? I : never;
export const createFree: Free<Input<typeof goalsActions.create>> = true;
export const decideFree: Free<Input<typeof goalsActions.decide>> = true;
export const setActiveGoalFree: Free<Input<typeof goalsActions.active>> = true;
export const checkGoalTreeProposalFree: Free<Input<typeof goalsActions.treeCheck>> = true;
declare const client: BoundActionClient;
export const checked = client.invoke(goalsActions.treeCheck, { proposal_id: "x", idempotency_key: "k" });
// @ts-expect-error the call context supplies the actor, which the input refuses
export const forged: Input<typeof goalsActions.treeCheck> = { proposal_id: "x", idempotency_key: "k", actor_id: "someone" };
`;
  assert.deepEqual(typeErrors(source), []);
});

test("the type check flags an entry whose input still names who writes", { timeout: 180_000 }, () => {
  const errors = typeErrors(`${FREE_OF_IDENTITY}
export const named: Free<{ project_id: string; actor_id: string }> = true;
export const nested: Free<[{ project_id: string; actor_kind: "user" }]> = true;
export const clean: Free<{ project_id: string }> = true;
`);
  assert.deepEqual(errors.map(error => error.split(":")[0]), ["line 5", "line 6"], errors.join("\n"));
});

const proposalEntry = (key: string, name = "child") => ({ summary: "拆一个子目标", idempotency_key: key, items: [{ item_id: `${name}-item`, kind: "goal" as const, operation: "create" as const,
  payload: { goal_id: `${name}-goal`, title: "子目标", outcome: "结果" }, source_refs: ["runtime"], reason: "需要", confidence: 0.9 }] });

/**
 * Project guidance, a planning method and a structure proposal are written through the same management door as the event writes
 * (the CLI and the management MCP), so they follow the same rule: the person on this machine is recorded, and an identity in the
 * arguments is refused instead of trusted. A Runtime writes them through the registered actions, which take the identity from the
 * call context.
 */
test("a structure proposal written through the management door records the person on this machine", async () => {
  const home = await mkdtemp(join(tmpdir(), "goal-management-entries-"));
  const project = await withCatalog({ homeDirectory: home }, async catalog => { const created = await catalog.createProject({ display_name: "Entries", actor_id: "user" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  const project_id = project.project_id, management = managementGoals(host.actionClient(ref), project_id);
  const runtime = bindActionClient(host.actionClient(ref), () => ({ actor_id: "runtime:writer", audit_actor_id: "runtime:writer:session",
    audience: "agent", principal: { kind: "assistant" }, project_id, permissions: ["goals:read", "goals:write", "attention:write"], runtime_session_id: "session" }));
  try {
    // Structure proposal submit.
    const proposal = proposalEntry("proposal-submit");
    await assert.rejects(host.actionClient(ref).invoke(managementCaller("foreign"), goalsActions.treeSubmit, { ...proposal, actor_id: "someone-else" } as never), { code: "actions.scope_mismatch" });
    assert.deepEqual((await runtime.invoke(goalsActions.treeRead, {})).proposals, [], "a refused call writes nothing");
    const submitted = await management.invoke(goalsActions.treeSubmit, proposal);
    assert.equal(submitted.proposal.submitted_by, LOCAL_PERSON_ACTOR_ID);
    assert.equal(submitted.proposal.submitted_session_id, null, "the management door has no Runtime Session");
    assert.equal(submitted.replayed, false);
    assert.equal((await management.invoke(goalsActions.treeSubmit, proposal)).replayed, true, "the same key replays for the same person");
    // The Runtime's action with the same key is its own proposal under its own Session: no entry replays the other's.
    const viaTree = await runtime.invoke(goalsActions.treeSubmit, proposalEntry("proposal-submit", "runtime"));
    assert.equal(viaTree.replayed, false);
    assert.equal(viaTree.proposal.submitted_by, "runtime:writer:session");
    assert.equal(viaTree.proposal.submitted_session_id, "session");
    assert.notEqual(viaTree.proposal.proposal_id, submitted.proposal.proposal_id);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("structure submit takes a plugin's own action identity, never one claimed in its input", async () => {
  const home = await mkdtemp(join(tmpdir(), "goal-management-entries-plugin-"));
  const project = await withCatalog({ homeDirectory: home }, async catalog => { const created = await catalog.createProject({ display_name: "EntriesPlugin", actor_id: "user" }); catalog.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  // A proposal opens the decision reminder through the platform's Attention service, which asks its caller for `attention:write` (PG-094 S11).
  const writer = callerPlugin("goalproposer", { "goals:read": true, "goals:write": true, "attention:write": true });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, pluginFixtures: { project: [writer.definition] } });
  const project_id = project.project_id, actions = host.actionClient(ref), proposal = proposalEntry("plugin-submit");
  try {
    await host.withProject(ref, () => undefined);
    const probe = registerProbe(host.actionRegistry(ref), "project");
    await startProjectPlugins(host, ref);
    const issued = await issuedCaller(probe, writer, project_id);
    const caller = callAs(issued, ["goals:read", "goals:write", "attention:write"]);
    const bound = bindActionClient(actions, () => caller);
    const saved = await bound.invoke(goalsActions.treeSubmit, { ...proposal, actor_id: LOCAL_PERSON_ACTOR_ID } as typeof proposal);
    assert.equal(saved.proposal.submitted_by, issued.actor_id);
    assert.equal(saved.proposal.submitted_session_id, null);
    assert.equal((await bound.invoke(goalsActions.treeRead, { proposal_id: saved.proposal.proposal_id })).proposals[0]?.proposal_id, saved.proposal.proposal_id);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("the structure-submit action is typed without an identity", { timeout: 180_000 }, () => {
  const source = `
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
type Input<T> = T extends ActionDefinition<infer I, infer _O> ? I : never;
${FREE_OF_IDENTITY}
export const submitFree: Free<Input<typeof goalsActions.treeSubmit>> = true;
type SessionFree<Input> = "submitted_session_id" extends keyof Input ? false : true;
export const submitSessionFree: SessionFree<Input<typeof goalsActions.treeSubmit>> = true;
`;
  assert.deepEqual(typeErrors(source), []);
});

test("W3-07-8-02 Goal progress refuses a plugin caller the Host did not issue and keeps formal receipts scoped to their actual actor", async () => {
  const home = await mkdtemp(join(tmpdir(), "goal-progress-plugin-identity-"));
  const project = await withCatalog({ homeDirectory: home }, catalog => catalog.createProject({ display_name: "Identity", actor_id: "user" }));
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null }), goal_id = "IDENTITY-GOAL";
  const caller = { actor_id: "web-user", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: project.project_id, permissions: ["goals:read", "goals:write"] };
  const person = bindActionClient(host.actionClient(ref), () => caller);
  try {
    await person.invoke(goalsActions.create, { goal_id, title: "实际身份", idempotency_key: "create" });
    const before = (await person.invoke(goalsActions.state, { goal_id })).goal_event_cursor;
    const progress = { goal_id, based_on_cursor: before, summary: "报告已固定", idempotency_key: "progress-1" };
    const forged: HostPluginCaller = { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", install_id: "install-1", actor_id: caller.actor_id, project_id: caller.project_id,
      declaration: { manifest: {} as HostPluginCaller["declaration"]["manifest"] }, assertActive: () => {} };
    const plugin = { ...caller, audience: "plugin" as const, plugin_install_id: "install-1", host_plugin: forged };
    for (const definition of [goalPluginActions.contract, goalPluginActions.state, goalPluginActions.progress, goalPluginActions.receipt]) {
      const input = definition.capability_id === goalPluginActions.progress.capability_id ? progress : definition.capability_id === goalPluginActions.receipt.capability_id ? { goal_id, idempotency_key: progress.idempotency_key } : { goal_id };
      await assert.rejects(host.actionClient(ref).invoke(plugin, definition, input), { code: "host.plugin_caller_invalid" });
      await assert.rejects(host.actionClient(ref).invoke({ ...plugin, host_plugin: undefined }, definition, input), { code: "host.plugin_caller_invalid" });
    }
    assert.equal((await person.invoke(goalsActions.state, { goal_id })).goal_event_cursor, before, "refusals append no Goal event");
    const recorded = await person.invoke(goalPluginActions.progress, progress);
    assert.equal(recorded.progress_summary.actor_id, caller.actor_id);
    assert.equal((await person.invoke(goalPluginActions.progress, progress)).event_id, recorded.event_id);
    for (const identity of [{ actor_id: "intruder" }, { actor_kind: "runtime" }]) {
      const again = await person.invoke(goalPluginActions.progress, { ...progress, ...identity } as never);
      assert.deepEqual([again.event_id, again.progress_summary.actor_id], [recorded.event_id, caller.actor_id], JSON.stringify(identity));
    }
    assert.equal((await person.invoke(goalPluginActions.receipt, { goal_id, idempotency_key: progress.idempotency_key, actor_id: "intruder" } as never))?.event_id, recorded.event_id);
    assert.equal((await person.invoke(goalPluginActions.receipt, { goal_id, idempotency_key: progress.idempotency_key }))?.event_id, recorded.event_id);
    const other = bindActionClient(host.actionClient(ref), () => ({ ...caller, actor_id: "another-person" }));
    assert.equal(await other.invoke(goalPluginActions.receipt, { goal_id, idempotency_key: progress.idempotency_key }), null);
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("a plugin reaches an action as the plugin audience, so an action not offered to plugins stays out of its reach", async t => {
  const plugin = callerPlugin("typedport");
  const home = await openTestHome(t, { catalogPolicy: false, host: { pluginFixtures: { project: [plugin.definition] } } });
  const { host } = home, { reference, project_id } = await home.createProject("Typed port");
  await host.withProject(reference, () => undefined);
  const probe = registerProbe(host.actionRegistry(reference), "project");
  await startProjectPlugins(host, reference);
  let deletes = 0;
  const remove = { capability_id: "fixture.items.delete", operation: "command" as const, action: { title: "Delete", description: "Delete an item permanently", kind: "operation" as const, effect: "destructive" as const,
    scope: "project" as const, audiences: ["user" as const, "agent" as const], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } };
  const offered = { ...remove, capability_id: "fixture.items.list", action: { ...remove.action, title: "List", kind: "query" as const, effect: "read" as const, audiences: ["user" as const, "plugin" as const] }, operation: "query" as const };
  host.actionRegistry(reference).registerProvider({ provider: { provider_id: "fixture", title: "Fixture", kind: "system" }, definitions: [remove, offered],
    handlers: [{ capability_id: remove.capability_id, handle: () => { deletes++; return { ok: true }; } }, { capability_id: offered.capability_id, handle: () => ({ items: [] }) }] });
  const issued = await issuedCaller(probe, plugin, project_id);
  const settled = async (run: () => Promise<unknown>) => {
    const callId = newCallId();
    await withCallId(callId, run);
    return host.callLog!.find(callId).map(row => [row.title, row.ok, row.code, row.refused]);
  };
  const refused = (run: () => Promise<unknown>) => () => assert.rejects(run(), { code: "actions.forbidden" });
  assert.deepEqual(await settled(refused(() => host.actionClient(reference).invoke(callAs(issued, []), remove, {}))), [["Delete", false, "actions.forbidden", true]],
    "the action client settles the refusal once, by the action service, and never enters the handler");
  assert.equal(deletes, 0);
  assert.deepEqual(await host.actionClient(reference).invoke(callAs(issued, []), offered, {}), { items: [] }, "an action offered to plugins is still reachable");
  assert.deepEqual(await settled(async () => assert.deepEqual(await host.actionClient(reference).invoke(hostOwnCall(reference), remove, {}), { ok: true })), [["Delete", true, undefined, undefined]],
    "the Host's own call (principal system) reaches the handler");
  assert.equal(deletes, 1);
});
