import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { goalsActions, GOALS_PLUGIN_ID } from "@molis-ai/molis-work-plugin-goals";
import type { GoalTreeProposalDecisionResult, GoalTreeProposalItemInput } from "@molis-ai/molis-work-plugin-goals/contract";
import { ActionError, bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";
import { clientGrants } from "./fixtures/mcp-client-grants.js";
import { serveTestHost } from "./fixtures/test-home.js";
import { prepareGoalReview, webGoalReviews } from "./fixtures/project-review-entry.js";
import { callerPlugin, projectPluginCaller } from "./fixtures/plugin-callers.js";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { initializeBoard } from "./fixtures/goals-board.js";
import { goalApplicationOf, boardSnapshot } from "./fixtures/goal-application.js";
import { typedActionClient } from "./fixtures/typed-actions.js";
import type { FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { planSteps, prepareGoalsFragmentOffers } from "../plugins/native/goals/dist/fragment-offers.js";

const proposalInput = (prefix: string) => ({ summary: "Create a parent and child only after approval", idempotency_key: prefix,
  items: [
    ...["parent", "child"].map(id => ({ item_id: `${prefix}-${id}`, kind: "goal" as const, operation: "create" as const,
      payload: { goal_id: `${prefix}-${id}`, title: id, outcome: "Deliver real work" }, source_refs: ["conversation://tree"], reason: "New work", confidence: 1 })),
    { item_id: `${prefix}-relation`, kind: "relation", operation: "create", payload: { from_goal_id: `${prefix}-child`, to_goal_id: `${prefix}-parent`,
      type: "part_of", reason: "Part of the same result" }, source_refs: ["conversation://tree"], reason: "Define ownership", confidence: 1 },
  ] as GoalTreeProposalItemInput[] });

// R3-03: owner codes preserve atomic writes, authority refusals, replay and restart.
test("tree actions preserve proposals, protected authority, atomic materialization, old receipts and restart", async t => {
  const home = await mkdtemp(join(tmpdir(), "goals-tree-actions-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Tree", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const denied = new Set<string>();
  // A plugin that holds every Goals permission, started by the Host (S-15).
  const decider = callerPlugin("treedecider", { "goals:read": true, "goals:write": true, "goals:decide": true });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [decider.definition] }, actionAvailability: (_caller, view) =>
    denied.has(view.capability_id) ? { available: false, code: "actions.plugin_disabled", reason: "Tree disabled" } : { available: true } });
  const caller: ActionCallContext = { actor_id: "runtime:tree", audit_actor_id: "runtime:tree:session", runtime_session_id: "session",
    project_id: project.project_id, audience: "agent", principal: { kind: "assistant" }, permissions: ["goals:read", "goals:write", "attention:write"] };
  const client = typedActionClient(host.actionClient(ref)), bound = bindActionClient(client, () => caller);
  const trusted: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" },
    permissions: ["goals:read", "goals:write", "goals:decide", "attention:write"], user_action: { source: "management", conversation_ref: "conversation://tree",
      message_ref: "message://approve", whole_confirmation_prompted: true } };
  const snapshot = () => host.withProject(ref, r => boardSnapshot(r.store, project.project_id));
  const input = proposalInput("original");
  try {
    const served = await serveTestHost(t, { home, host });
    const review = webGoalReviews(served.web, project.project_id);
    await initializeBoard(host, ref);
    const empty = await snapshot();
    // I5-01: real Host submission retains its provenance issue, and rejection writes no facts. (A missing source or reason is no
    // longer one: BP goals proposal provenance takes such an item, marked.)
    const invalidItem = { ...input.items[0]!, requires_user_confirmation: false };
    const invalidInput = { ...input, items: [invalidItem], idempotency_key: "invalid-provenance" };
    const originalInvalid = structuredClone(invalidInput);
    await assert.rejects(bound.invoke(goalsActions.treeSubmit, invalidInput), (error: unknown) => {
      assert.ok(error instanceof ActionError);
      assert.equal(error.code, "goals.goal_tree_proposal.user_confirmation_required");
      assert.equal(error.kind, "invalid");
      assert.equal(actionHttpStatus(error), 400);
      assert.equal(error.message, "items[0].requires_user_confirmation: Goal Tree 提案的每个条目都必须等待用户确认，不能提前物化为正式事实");
      assert.equal(error.details?.path, "items[0].requires_user_confirmation");
      assert.deepEqual(error.details?.issues, [
        { code: "goals.goal_tree_proposal.user_confirmation_required", path: "items[0].requires_user_confirmation",
          message: "Goal Tree 提案的每个条目都必须等待用户确认，不能提前物化为正式事实", expected: "省略或 true" },
      ]);
      assert.equal(error.details?.recovery, "修正列出的字段后重试 goals.tree.submit；失败调用不会创建提案，无需切换接口。");
      return true;
    });
    assert.deepEqual(invalidInput, originalInvalid);
    assert.deepEqual(await snapshot(), empty);
    assert.deepEqual((await bound.invoke(goalsActions.treeRead, {})).proposals, []);
    const old = await host.withProject(ref, r => goalApplicationOf(r).goalTreeSubmission.submitGoalTreeProposal({ ...input,
      project_id: project.project_id, actor_id: caller.audit_actor_id!, submitted_session_id: caller.runtime_session_id }));
    assert.equal(old.proposal.submitted_session_id, "session");
    assert.deepEqual(await bound.invoke(goalsActions.treeSubmit, input), { ...old, replayed: true });
    // W1-b: a Runtime identity or Session in the input is dropped (both come from the trusted call context), so the call is answered as
    // the caller's plain one: it never replays the Runtime's proposal, and nothing is written.
    const outcome = (call: Promise<unknown>) => call.then(value => ({ value }), (error: { code?: string }) => ({ code: error.code }));
    const plainSubmit = await outcome(client.invoke(trusted, goalsActions.treeSubmit, input));
    assert.ok("code" in plainSubmit, JSON.stringify(plainSubmit));
    for (const identity of [{ actor_id: caller.audit_actor_id! }, { submitted_session_id: "session" }]) {
      assert.deepEqual(await outcome(client.invoke(trusted, goalsActions.treeSubmit, { ...input, ...identity } as never)), plainSubmit, JSON.stringify(identity));
    }
    assert.deepEqual(await bound.invoke(goalsActions.treeRead, { proposal_id: old.proposal.proposal_id }).then(read => read.proposals.map(item => item.proposal_id)), [old.proposal.proposal_id]);
    await assert.rejects(bound.invoke(goalsActions.treeSubmit, { ...input, summary: "Changed request" }), { code: "goals.request.idempotency_key_reused" });
    const proposal_id = old.proposal.proposal_id;
    const check = { proposal_id, idempotency_key: "check" };
    const checked = await bound.invoke(goalsActions.treeCheck, check);
    assert.deepEqual(checked.conflict_item_ids, []);
    // W1-b: the Runtime's identity beside the check is dropped; the person's check is their own, and its plain retry answers the same.
    const namedCheck = await outcome(client.invoke(trusted, goalsActions.treeCheck, { ...check, actor_id: caller.audit_actor_id! } as never));
    assert.deepEqual(await outcome(client.invoke(trusted, goalsActions.treeCheck, check)), namedCheck);
    const localCheck = { proposal_id, idempotency_key: "check-local" };
    const localChecked = await client.invoke(trusted, goalsActions.treeCheck, localCheck);
    assert.deepEqual(localChecked.conflict_item_ids, checked.conflict_item_ids);
    assert.deepEqual(await client.invoke(trusted, goalsActions.treeCheck, localCheck), localChecked);
    assert.deepEqual((await snapshot()).goals, empty.goals, "submission and check never materialize Goals");
    assert.deepEqual((await snapshot()).relations, empty.relations);
    const read = { proposal_id };
    assert.deepEqual(await bound.invoke(goalsActions.treeRead, read), await client.invoke(trusted, goalsActions.treeRead, read));
    // W1-b: an actor, Session or project in the input is dropped, so each is the caller's plain retry of its own proposal.
    for (const extra of [{ actor_id: "forged" }, { submitted_session_id: "forged" }, { project_id: "foreign" }]) {
      assert.deepEqual(await bound.invoke(goalsActions.treeSubmit, { ...input, ...extra } as never), { ...old, replayed: true }, JSON.stringify(extra));
    }
    await assert.rejects(client.invoke({ ...trusted, project_id: "foreign" }, goalsActions.treeRead, {}), { code: "actions.scope_mismatch" });
    await assert.rejects(client.invoke({ ...caller, project_id: "foreign" }, goalsActions.treeRead, {}), { code: "actions.scope_mismatch" });
    await assert.rejects(client.invoke({ ...caller, permissions: ["goals:read"] }, goalsActions.treeCheck, check), { code: "actions.forbidden" });
    const decision = { proposal_id, confirm_all_pending: true, reason: "Approve this exact structure", idempotency_key: "approve" };
    const authority = { actor_id: trusted.actor_id, authority_source: "management" as const,
      conversation_ref: trusted.user_action!.conversation_ref, message_ref: trusted.user_action!.message_ref, whole_confirmation_prompted: true };
    // The plugin's call carries the caller the Host issued its session, claiming the person's permissions and management entry.
    const asPlugin = await projectPluginCaller(host, ref, decider, trusted.permissions, { user_action: trusted.user_action });
    for (const audience of ["agent", "workflow", "mcp", "plugin"] as const) {
      const claimed = audience === "plugin" ? asPlugin : { ...trusted, audience };
      assert.equal((await client.discover(claimed)).some(v => v.capability_id === goalsActions.treeDecide.capability_id), false);
      await assert.rejects(client.invoke(claimed, goalsActions.treeDecide, decision), { code: "actions.forbidden" });
    }
    const view = (await host.inspectActions(trusted, ref)).find(v => v.capability_id === goalsActions.treeDecide.capability_id)!;
    // A model's client cannot hold a grant for the person's decision: the access settings never offer the action to the client, so the
    // request is refused as unknown and nothing is saved (the client's audience rule is pinned in mcp-action-grants.test.ts).
    await assert.rejects(served.grant("runtime:tree", project.project_id, [view]), { status: 404, code: "actions.missing" });
    assert.deepEqual((await clientGrants(host, "runtime:tree")).filter(row => row.capability === `action:${goalsActions.treeDecide.capability_id}`), [], "a refused grant leaves no record");
    await assert.rejects(client.invoke({ ...trusted, user_action: undefined }, goalsActions.treeDecide, decision), { code: "goals.goal_tree_proposal.untrusted_actor" });
    await assert.rejects(client.invoke({ ...trusted, user_action: { ...trusted.user_action!, source: "runtime_dialogue" } }, goalsActions.treeDecide, decision), { code: "goals.goal_tree_proposal.untrusted_actor" });
    // W3-07-5-01 / W1-b: the reviewed business draft cannot carry a source or an identity. An authority beside it is dropped before the
    // handler: a direct call is answered as the plain one (only the protected entry decides), and a prepared request carries the plain draft.
    const plainDecide = await outcome(client.invoke(trusted, goalsActions.treeDecide, decision));
    assert.ok("code" in plainDecide, JSON.stringify(plainDecide));
    const evidence = { conversation_ref: authority.conversation_ref, message_ref: authority.message_ref, whole_confirmation_prompted: true };
    for (const forged of [{ ...authority, actor_id: "another-person" }, { ...authority, authority_source: "web" as const }, { ...evidence, actor_kind: "runtime" }, authority]) {
      assert.doesNotMatch(JSON.stringify(await review.prepare(goalsActions.treeDecide, { ...decision, authority: forged } as typeof decision)),
        /another-person|"authority"|"runtime"/u, JSON.stringify(forged));
      assert.deepEqual(await outcome(client.invoke(trusted, goalsActions.treeDecide, { ...decision, authority: forged } as never)), plainDecide, JSON.stringify(forged));
    }
    const command = await review.prepare(goalsActions.treeDecide, decision);
    const before = await snapshot();
    // The plugin's own tables take no trigger (a statement with one is refused): the failure comes at the decision's event in Goals' own journal.
    await host.withProject(ref, r => goalApplicationOf(r).goalsStore.db.exec(`CREATE TRIGGER reject_tree_decision BEFORE INSERT ON events
      WHEN NEW.type = '${GOALS_PLUGIN_ID}:goal_tree_proposal.decided'
      BEGIN SELECT RAISE(ABORT, 'injected tree decision failure'); END`));
    await assert.rejects(review.submit(command), /injected tree decision failure/);
    assert.deepEqual(await snapshot(), before, "failed decision rolls back materialized Goals, relations and audits");
    await host.withProject(ref, r => goalApplicationOf(r).goalsStore.db.exec("DROP TRIGGER reject_tree_decision"));
    const { record, result: approved } = await review.submit<GoalTreeProposalDecisionResult<never>>(command);
    assert.ok(approved);
    assert.deepEqual(approved.applied_item_ids, ["original-parent", "original-child", "original-relation"]);
    assert.equal(approved.proposal.decisions[0]?.actor_id, trusted.actor_id);
    assert.deepEqual(await review.submit(command), { record, replayed: true });
    const revisionInput = proposalInput("revision");
    const pendingRevision = await bound.invoke(goalsActions.treeSubmit, revisionInput);
    const revisedDraft = {
      proposal_id: pendingRevision.proposal.proposal_id, idempotency_key: "revise-items", reason: "Revise one item and reject the others",
      decisions: [{ item_id: "revision-parent", decision: "revise", reason: "Change the proposed title",
        revised_item: { ...revisionInput.items[0]!, item_id: "revised-parent-item", payload: { goal_id: "revision-parent", title: "Corrected parent" } } as GoalTreeProposalItemInput },
      { item_id: "revision-child", decision: "reject", reason: "Not needed" }, { item_id: "revision-relation", decision: "reject", reason: "Not needed" }],
    };
    const { result: revised } = await review.submit<GoalTreeProposalDecisionResult<never>>(await review.prepare(goalsActions.treeDecide, revisedDraft));
    assert.ok(revised);
    assert.equal(revised.revision_proposals.length, 1);
    assert.deepEqual(revised.revised_item_ids, ["revision-parent"]);
    assert.deepEqual(revised.rejected_item_ids, ["revision-child", "revision-relation"]);
    assert.equal(revised.revision_proposals[0]?.items[0]?.payload.title, "Corrected parent");
    assert.equal(revised.revision_proposals[0]?.state, "pending");
    assert.equal((await bound.invoke(goalsActions.directoryItem, { goal_id: "revision-parent" })), null);
    const after = await snapshot();
    assert.ok(after.goals.some(g => g.goal_id === "original-child"));
    assert.ok(after.relations.some(r => r.from_goal_id === "original-child" && r.to_goal_id === "original-parent" && r.state === "active"));
    for (const definition of [goalsActions.treeSubmit, goalsActions.treeRead, goalsActions.treeCheck, goalsActions.treeDecide]) denied.add(definition.capability_id);
    await assert.rejects(client.invoke(trusted, goalsActions.treeRead, {}), { code: "actions.plugin_disabled" });
    await assert.rejects(client.invoke(trusted, goalsActions.treeSubmit, proposalInput("denied")), { code: "actions.plugin_disabled" });
    await assert.rejects(client.invoke(trusted, goalsActions.treeCheck, check), { code: "actions.plugin_disabled" });
    await assert.rejects(review.submit(command), { code: "actions.plugin_disabled" });
    assert.deepEqual(await snapshot(), after);
    await served.close();
    await host.close();
    const restarted = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, pluginFixtures: { project: [decider.definition] } });
    const next = await serveTestHost(t, { home, host: restarted });
    try {
      assert.deepEqual(await restarted.withProject(ref, r => boardSnapshot(r.store, project.project_id)), after);
      assert.deepEqual(await webGoalReviews(next.web, project.project_id).submit(command), { record, replayed: true });
      assert.equal((await bindActionClient(restarted.actionClient(ref), () => caller).invoke(goalsActions.treeSubmit, input)).replayed, true);
      assert.deepEqual(await restarted.withProject(ref, r => boardSnapshot(r.store, project.project_id)), after);
    } finally { await next.close(); await restarted.close(); }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("Web tree approval reaches action policy, preserves trusted provenance and leaves conflicts atomic", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-tree-http-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Tree HTTP", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  let denied = false;
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null, actionAvailability: (_caller, view) =>
    denied && view.capability_id === goalsActions.treeDecide.capability_id ? { available: false, code: "actions.plugin_disabled", reason: "Tree disabled" } : { available: true } });
  const token = "tree-control-token-012345678901234";
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  const actions = bindActionClient(host.actionClient(ref), () => ({ actor_id: "planner", audience: "agent", principal: { kind: "assistant" }, project_id: project.project_id, permissions: ["goals:read", "goals:write", "attention:write"] }));
  const snapshot = () => host.withProject(ref, r => boardSnapshot(r.store, project.project_id));
  try {
    const proposal = await actions.invoke(goalsActions.treeSubmit, proposalInput("web"));
    const id = proposal.proposal.proposal_id;
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`;
    // The body names the reviewed choice. The Host's one-time key is fresh for each request and names actual Web provenance.
    let lastHostKey = "";
    const request = (route: "request" | "decide", body: object, authorized = true) => {
      lastHostKey = randomUUID();
      return fetch(`${origin}/projects/${project.project_id}/api/project-approvals/${route}`, {
        method: "POST", headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": lastHostKey,
          ...(authorized ? { "x-molis-work-control-token": token } : {}) }, body: JSON.stringify(body) });
    };
    const decision = { proposal_id: id, confirm_all_pending: true, reason: "Approve from protected Web", idempotency_key: "web-decision" };
    const prepare = async (draft: typeof decision) => {
      const read = await request("request", prepareGoalReview(goalsActions.treeDecide, draft));
      assert.equal(read.status, 200, await read.clone().text());
      const { reference } = await read.json();
      return { reference, choice_id: "apply", request_key: draft.idempotency_key };
    };
    const before = await snapshot();
    const command = await prepare(decision);
    assert.equal((await request("decide", command, false)).status, 403);
    denied = true;
    const blocked = await request("decide", command); assert.equal(blocked.status, 403); assert.match(await blocked.text(), /Tree disabled/);
    assert.deepEqual(await snapshot(), before);
    denied = false;
    // W1-b: an authority or Runtime actor beside the approved command is dropped, so the decision is the person's own from the Web entry
    // (checked on each decision below) and the plain retry replays it.
    const response = await request("decide", { ...command, authority: { actor_id: "forged" }, runtime_actor_id: "forged" });
    assert.equal(response.status, 200, await response.clone().text());
    const { result, record } = await response.json() as { result: GoalTreeProposalDecisionResult<never>; record: unknown };
    assert.ok(result.proposal.decisions.length > 0 && result.proposal.decisions.every(d =>
      d.actor_id === LOCAL_PERSON_ACTOR_ID && d.authority_source === "web" && d.runtime_actor_id === null && d.message_ref === `web:${lastHostKey}`));
    assert.deepEqual(await (await request("decide", command)).json(), { record, replayed: true });
    const conflict = await actions.invoke(goalsActions.treeSubmit, proposalInput("conflict"));
    await actions.invoke(goalsActions.create, { goal_id: "conflict-child", title: "Created elsewhere", idempotency_key: "conflicting-create" });
    const beforeConflict = await snapshot();
    const failed = await request("decide", await prepare({ ...decision, proposal_id: conflict.proposal.proposal_id, idempotency_key: "conflict-decision" }));
    assert.equal(failed.status, 400);
    assert.deepEqual(await snapshot(), beforeConflict, "whole confirmation does not partially create the parent or relation");
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("F-goals-02: goals.tree.check preview never leaks requirements into platform acceptance", async t => {
  const home = await mkdtemp(join(tmpdir(), "goals-tree-preview-hang-"));
  const project = await withCatalog({ homeDirectory: home }, async c => {
    const created = await c.createProject({ display_name: "Tree Preview", actor_id: "user" });
    c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" });
    return created;
  });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, completeText: null });
  const caller: ActionCallContext = {
    actor_id: "runtime:tree-preview",
    audit_actor_id: "runtime:tree-preview:session",
    runtime_session_id: "session",
    project_id: project.project_id,
    audience: "agent", principal: { kind: "assistant" },
    permissions: ["goals:read", "goals:write", "attention:write"],
  };
  const bound = bindActionClient(host.actionClient(ref), () => caller);
  try {
    const served = await serveTestHost(t, { home, host });
    const review = webGoalReviews(served.web, project.project_id);
    await initializeBoard(host, ref);

    const submitted = await bound.invoke(goalsActions.treeSubmit, {
      summary: "Preview requirement isolation",
      idempotency_key: "preview-req-submit",
      items: [{
        item_id: "preview-req-goal",
        kind: "goal",
        operation: "create",
        payload: {
          goal_id: "PREVIEW-REQ-GOAL",
          title: "Preview requirement goal",
          outcome: "Only approved requirements enter acceptance",
          requirements: [{ requirement_id: "req-1", statement: "Initial preview statement", human_decision_required: false }],
        },
        source_refs: ["conversation://tree-preview"],
        reason: "Check preview isolation",
        confidence: 1,
      }],
    });
    const checked = await bound.invoke(goalsActions.treeCheck, {
      proposal_id: submitted.proposal.proposal_id,
      idempotency_key: "preview-req-check",
    });
    assert.deepEqual(checked.conflict_item_ids, []);

    // Previewing a proposal with requirements must leave platform acceptance empty.
    const afterCheck = await host.withProject(ref, r => goalApplicationOf(r).acceptanceView(project.project_id, "PREVIEW-REQ-GOAL"));
    assert.deepEqual(afterCheck.requirements, [], "goals.tree.check must not hang unapproved requirements in modules/acceptance");

    // Revising and approving the proposal must hang the revised requirement with requires_person = true.
    const revised = await review.submit<GoalTreeProposalDecisionResult<never>>(await review.prepare(goalsActions.treeDecide, {
      proposal_id: submitted.proposal.proposal_id,
      idempotency_key: "preview-req-revise",
      reason: "Tighten requirement before approval",
      decisions: [{
        item_id: "preview-req-goal",
        decision: "revise",
        reason: "Require person sign-off",
        revised_item: {
          item_id: "preview-req-goal-v2",
          kind: "goal",
          operation: "create",
          payload: {
            goal_id: "PREVIEW-REQ-GOAL",
            title: "Preview requirement goal",
            outcome: "Only approved requirements enter acceptance",
            requirements: [{ requirement_id: "req-1", statement: "Approved final statement", human_decision_required: true }],
          },
          source_refs: ["conversation://tree-preview"],
          reason: "Revised requirement",
          confidence: 1,
        },
      }],
    }));
    const revisionId = revised.result?.revision_proposals[0]?.proposal_id;
    assert.ok(revisionId, "revision proposal must be created");
    await bound.invoke(goalsActions.treeCheck, { proposal_id: revisionId, idempotency_key: "preview-req-check-v2" });
    const afterSecondCheck = await host.withProject(ref, r => goalApplicationOf(r).acceptanceView(project.project_id, "PREVIEW-REQ-GOAL"));
    assert.deepEqual(afterSecondCheck.requirements, [], "checking revised proposal must still leave acceptance empty");

    await review.submit(await review.prepare(goalsActions.treeDecide, {
      proposal_id: revisionId,
      confirm_all_pending: true,
      reason: "Approve revised requirement",
      idempotency_key: "preview-req-approve-v2",
    }));
    const afterApprove = await host.withProject(ref, r => goalApplicationOf(r).acceptanceView(project.project_id, "PREVIEW-REQ-GOAL"));
    assert.equal(afterApprove.requirements.length, 1);
    assert.equal(afterApprove.requirements[0]?.id, "req-1");
    assert.equal(afterApprove.requirements[0]?.statement, "Approved final statement");
    assert.equal(afterApprove.requirements[0]?.requires_person, true);
    await served.close();
  } finally {
    await host.close();
    await rm(home, { recursive: true, force: true });
  }
});

test("decision 91: a plan handed to Goals keeps every step whole, and the proposal and progress carry them uncut", () => {
  const long = "上线前把迁移脚本在预发环境跑通 😀 " + "并核对每一张表".repeat(200);
  const steps = ["访谈五位用户", long, ...Array.from({ length: 10 }, (_, index) => `第 ${index + 3} 步 😀`)];
  const input = (over: Partial<FragmentOffersInput["fragment"]>): FragmentOffersInput => ({ request_id: "plan-1", fragment: {
    object: { kind: "pages_document", id: "doc-1", version: 3, title: "留存计划" }, granularity: "blocks",
    targets: steps.map(text => ({ kind: "text_range", text })), ...over } });
  assert.deepEqual(planSteps(input({})), steps, "all twelve steps, the long one whole");
  const [breakdown] = prepareGoalsFragmentOffers(input({}), { cursor: () => 7 });
  const proposal = breakdown!.input as { narrative: { main_path: string[] }; items: Array<{ kind: string; payload: { title?: string } }> };
  assert.deepEqual(proposal.narrative.main_path, steps);
  assert.deepEqual(proposal.items.filter(item => item.kind === "goal").map(item => item.payload.title), steps);
  assert.ok(breakdown!.summary.includes(`“${long}”`), "the card names the long step whole");
  const done = "完成 😀\n" + "收尾".repeat(500);
  const progress = prepareGoalsFragmentOffers(input({ granularity: "block", belongs_to: { plugin_id: GOALS_PLUGIN_ID, kind: "goal", id: "G-1", title: "提升留存" },
    targets: [{ kind: "block", role: "task", text: done }] }), { cursor: () => 7 }).find(offer => offer.offer_id === "progress")!;
  assert.equal((progress.input as { summary: string }).summary, `完成：${done}`);
});
