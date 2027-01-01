import { undoInput } from "./fixtures/declared-undo.js";
import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { createContextLedger, createContextLedgerSchema } from "@molis-ai/molis-work-module-context-ledger";
import { createGoalsDeliverableActionHandlers, goalsArtifactInputActions, goalsDeliverableActions, type GoalDeliverable } from "@molis-ai/molis-work-plugin-goals";
import type { PluginInvalidateTarget } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";

import { simulatedPrincipal } from "./fixtures/principals.js";
// specs/artifact-positioning A5c: the assistant, Coding, workflows and MCP propose deliverables; only the person records them.
test("deliverables from anyone but the person are proposals the person confirms or turns down", async () => {
  const db = openTestSqlite(":memory:");
  createContextLedgerSchema(db);
  const ledger = createContextLedger(db, { authorize: () => true });
  const firstId = "9e41426d-e76b-45fb-94d4-34ea215a1571", secondId = "40affac2-b30f-4cbc-af1d-a0f1a2a72fdc";
  const versions = new Map([[firstId, { title: "计划", version: 1 }], [secondId, { title: "计划终稿", version: 2 }]]);
  const pinned: string[] = [], changes: PluginInvalidateTarget[] = [], told: string[] = [];
  const actions = new ActionService();
  actions.registerProvider({ provider: { provider_id: "goals", title: "Goals", kind: "plugin", project_id: "project" },
    definitions: [...Object.values(goalsDeliverableActions), ...Object.values(goalsArtifactInputActions)], handlers: createGoalsDeliverableActionHandlers({ projectId: "board", goalExists: id => id === "G1", ledger, invalidate: target => changes.push(target), changed: goal => told.push(goal),
      read: body => body(), write: async (caller, body) => { await caller.beforeEffect(); return body(); },
      readArtifact: async (_caller, ref) => versions.has(ref.version_uuid) ? { ...versions.get(ref.version_uuid)!, artifact_type_id: "doc", availability: "available", lifecycle_state: "active" } : null,
      pin: async (_caller, subject) => { pinned.push(subject.id); return { version_uuid: secondId }; },
      pinnableKinds: async () => ["pages_document"], boundObjects: async () => ({ items: [], next_cursor: null }) }) });
  const caller = (audience: ActionCallContext["audience"]): ActionCallContext => ({ actor_id: audience === "user" ? "web-user" : "assistant", audience, principal: simulatedPrincipal(audience), project_id: "project", permissions: ["goals:read", "goals:write", "context-ledger:write", "artifacts:read"] });
  const person = caller("user"), assistant = caller("agent");
  const list = async () => (await actions.invoke(person, goalsDeliverableActions.list, { goal_id: "G1" }) as Page<GoalDeliverable>).items
    .map(item => [item.reference.version_uuid, item.proposed, item.reason]);

  // The assistant proposes, with its reason; a repeat returns the same proposal. Nothing is delivered yet.
  const proposed = await actions.invoke(assistant, goalsDeliverableActions.add, { goal_id: "G1", reference: { version_uuid: firstId }, reason: "这是验收时用的版本" }) as { deliverable: GoalDeliverable; replayed: boolean };
  assert.deepEqual([proposed.deliverable.proposed, proposed.deliverable.reason, proposed.replayed], [true, "这是验收时用的版本", false]);
  assert.equal((await actions.invoke(assistant, goalsDeliverableActions.add, { goal_id: "G1", reference: { version_uuid: firstId } }) as { replayed: boolean }).replayed, true);
  assert.deepEqual(told, ["G1"], "whoever waits for the Goal is told once, with the write");
  assert.deepEqual(changes, [{ topics: ["view:stage"], subjects: [{ kind: "goal", id: "G1" }], objects: "same" }], "the first link reached its Goal and the replay sent no second notification");
  assert.deepEqual(await list(), [[firstId, true, "这是验收时用的版本"]]);
  assert.equal(ledger.query.list({ actor_id: "web-user", scope: { kind: "personal", id: "board" } }, { type: "goal.output" }).length, 0, "a proposal is not a goal.output");

  // The person confirms it: it becomes a deliverable and the proposal is retired.
  const confirmed = await actions.invoke(person, goalsDeliverableActions.add, { goal_id: "G1", reference: { version_uuid: firstId } }) as { deliverable: GoalDeliverable };
  assert.equal(confirmed.deliverable.proposed, false);
  assert.deepEqual(await list(), [[firstId, false, null]]);

  // The assistant cannot take back a confirmed deliverable; it can pin and propose another version.
  await assert.rejects(actions.invoke(assistant, goalsDeliverableActions.remove, { goal_id: "G1", reference: { version_uuid: firstId } }), { code: "goals.deliverable_confirmed" });
  const pinnedProposal = await actions.invoke(assistant, goalsDeliverableActions.pin, { goal_id: "G1", subject: { kind: "pages_document", id: "doc-1" } }) as { deliverable: GoalDeliverable };
  assert.deepEqual([pinned, pinnedProposal.deliverable.proposed], [["doc-1"], true]);
  assert.deepEqual(await list(), [[firstId, false, null], [secondId, true, null]]);

  const first = await actions.invoke(person, goalsDeliverableActions.list, { goal_id: "G1", page_size: 1 }) as Page<GoalDeliverable>;
  assert.deepEqual(first.items.map(item => item.reference.version_uuid), [firstId]);
  assert.ok(first.next_cursor);
  const last = await actions.invoke(person, goalsDeliverableActions.list, { goal_id: "G1", cursor: first.next_cursor, page_size: 1 }) as Page<GoalDeliverable>;
  assert.deepEqual(last.items.map(item => [item.reference.version_uuid, item.proposed]), [[secondId, true]]);
  assert.equal(last.next_cursor, null);

  // The person turns the proposal down; their own deliverable stays.
  assert.equal((await actions.invoke(person, goalsDeliverableActions.remove, { goal_id: "G1", reference: { version_uuid: secondId } }) as { removed: boolean }).removed, true);
  assert.deepEqual(await list(), [[firstId, false, null]]);
  const afterRemoval = [...changes];
  assert.deepEqual(await actions.invoke(person, goalsDeliverableActions.remove, { goal_id: "G1", reference: { version_uuid: secondId } }), { removed: false });
  assert.deepEqual(changes, afterRemoval, "removing an absent link leaves other panes alone");
  // The same proposal boundary applies to deliverables and artifact inputs. Only the link changes.
  const target = { goal_id: "G1", reference: { version_uuid: secondId } };
  for (const role of [goalsDeliverableActions, goalsArtifactInputActions]) {
    const visible = async () => (await actions.invoke(person, role.list, { goal_id: "G1" }) as Page<GoalDeliverable>).items
      .filter(item => item.reference.version_uuid === secondId).map(({ proposed, reason }) => ({ proposed, reason }));
    await actions.invoke(assistant, role.add, target);
    assert.deepEqual(await visible(), [{ proposed: true, reason: null }]);
    assert.equal((await actions.invoke(assistant, role.remove, target) as { removed: boolean }).removed, true);
    assert.deepEqual(await visible(), []);
    await actions.invoke(assistant, role.add, { ...target, reason: "Check this version" });
    const other = { ...assistant, actor_id: "other-assistant" };
    await assert.rejects(actions.invoke(other, role.remove, target), { code: "actions.forbidden" });
    assert.deepEqual(await visible(), [{ proposed: true, reason: "Check this version" }]);
    assert.equal((await actions.invoke(assistant, role.remove, target) as { removed: boolean }).removed, true);
    assert.deepEqual(await visible(), []);
    await actions.invoke(person, role.add, target);
    await assert.rejects(actions.invoke(assistant, role.remove, target),
      { code: role === goalsDeliverableActions ? "goals.deliverable_confirmed" : "goals.artifact_input_confirmed" });
    assert.deepEqual(await visible(), [{ proposed: false, reason: null }]);
    assert.equal((await actions.invoke(person, role.remove, target) as { removed: boolean }).removed, true);
    assert.deepEqual(await visible(), []);
  }
  assert.deepEqual(await list(), [[firstId, false, null]]);

  // Each is taken back by the undo it declares: a proposal, its withdrawal, and nothing the person settled since.
  for (const role of [goalsDeliverableActions, goalsArtifactInputActions]) {
    const visible = async () => (await actions.invoke(person, role.list, { goal_id: "G1" }) as Page<GoalDeliverable>).items
      .filter(item => item.reference.version_uuid === secondId).map(({ proposed, reason }) => ({ proposed, reason }));
    const withdraw = undoInput(role.add as typeof goalsDeliverableActions.add, role.remove, await actions.invoke(assistant, role.add, { ...target, reason: "Look here" }) as never);
    const putBack = undoInput(role.remove, goalsDeliverableActions.restore, await actions.invoke(person, role.remove, withdraw) as never);
    assert.deepEqual(await visible(), []);
    assert.deepEqual(await actions.invoke(person, goalsDeliverableActions.restore, putBack), { restored: 1 });
    assert.deepEqual(await visible(), [{ proposed: true, reason: "Look here" }]);
    await assert.rejects(actions.invoke(person, goalsDeliverableActions.restore, putBack), { code: "actions.conflict" });
    await new Promise(resolve => setTimeout(resolve, 2));
    await actions.invoke(person, role.add, target);
    await assert.rejects(actions.invoke(person, role.remove, withdraw), { code: "actions.conflict", text_key: "goals.error.undo-changed" });
    assert.deepEqual(await visible(), [{ proposed: false, reason: null }]);
  }
  db.close();
});
