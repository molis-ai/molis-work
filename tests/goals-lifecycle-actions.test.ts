import { pageText } from "./fixtures/page-text.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { undoInput } from "./fixtures/declared-undo.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { withMolisWorkProjectCatalog as withCatalog } from "@molis-ai/molis-work-app-desktop";
import { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import { molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host/testing";
import { goalsActions } from "@molis-ai/molis-work-plugin-goals";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { createSingleHomeTestWebServer as createMolisWorkWebServer } from "./fixtures/local-web-core.js";
import { goalApplicationOf, boardSnapshot } from "./fixtures/goal-application.js";

// The plugin runs over its own connection to the project's library and writes its events under its own names, so a trigger that makes
// an append fail is an ordinary one (a TEMP trigger lives on the Host's connection alone) on the name the platform stores.

async function recordDelivery(actions: BoundActionClient, goal_id: string) {
  await actions.invoke(goalsActions.configure, { goal_id, idempotency_key: `config-${goal_id}`,
    types: [{ type_id: "delivery", version: 1, name: "Delivery", purpose: "Actual result", fields: [{ field_id: "body", name: "Body", purpose: "Evidence", format: "text", required: true }] }],
    requirement_bindings: [{ type_id: "delivery", requirement_id: "delivered" }] });
  await actions.invoke(goalsActions.report, { goal_id, idempotency_key: `report-${goal_id}`, events: [{ type_id: "delivery", type_version: 1,
    title: "Delivered result", fields: { body: "The agreed result is available" } }] });
}

/** The report is the reporter's own word (PWA-144): the person accepts the delivered requirement on the platform (contract-design §10). */
async function acceptDelivery(host: MolisWorkLocalHost, ref: ReturnType<typeof molisWorkHostProjectReference>, project_id: string, goal_id: string) {
  await host.withProject(ref, r => goalApplicationOf(r).decide(project_id, goal_id, ["delivered"]));
}

for (const graph of [
  { types: ["part_of", "part_of", "part_of"], code: "goals.planning.part_of_cycle" },
  { types: ["depends_on", "depends_on", "depends_on"], code: "goals.planning.dependency_cycle" },
  { types: ["part_of", "part_of", "depends_on"], code: "goals.planning.execution_cycle" },
] as const) test(`W2-18-GOALS-01/02 restore isolates ${graph.code} without deadlocking the Goal and rolls back atomically on event write failure`, async t => {
  const home = await mkdtemp(join(tmpdir(), "goal-restore-cycle-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Restore graph", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  t.after(async () => { await host.closeProject(ref); await host.close(); await rm(home, { recursive: true, force: true }); });
  const caller: ActionCallContext = { actor_id: "runtime:restore", project_id: project.project_id, audience: "agent", principal: { kind: "assistant" }, permissions: ["goals:read", "goals:write"] };
  const actions = bindActionClient(host.actionClient(ref), () => caller);
  for (const goal_id of ["A", "B", "C"]) await actions.invoke(goalsActions.create, { goal_id, title: goal_id, outcome: "Keep the graph valid", requirements: [], idempotency_key: "create-" + goal_id });
  const add = (from_goal_id: string, to_goal_id: string, type: typeof graph.types[number], key: string) => host.withProject(ref, r => goalApplicationOf(r).goals.commands.addRelation(project.project_id,
    { from_goal_id, to_goal_id, type, reason: "Observed graph" }, { actor_id: caller.actor_id, idempotency_key: key }));
  const ca = await add("C", "A", graph.types[0], "C-A"), ab = await add("A", "B", graph.types[1], "A-B");
  await actions.invoke(goalsActions.trash, { goal_id: "A", trashed: true, reason: "Confirmed removal", idempotency_key: "trash-A" });
  const currentEdge = graph.code === "goals.planning.execution_cycle"
    ? await add("C", "B", graph.types[2], "C-B")
    : await add("B", "C", graph.types[2], "B-C");
  const state = () => host.withProject(ref, r => {
    const goalsDb = goalApplicationOf(r).goalsStore;
    return {
      graph: boardSnapshot(r.store, project.project_id), cursor: goalsDb.eventCursor(project.project_id),
      trash: goalsDb.db.prepare("SELECT * FROM goal_trash_records ORDER BY trash_record_id").all(),
      relations: goalsDb.db.prepare("SELECT * FROM goal_trash_relation_records ORDER BY relation_id, trash_record_id").all(),
      receipts: goalsDb.db.prepare("SELECT * FROM idempotency_records WHERE project_id = ? AND actor_id = ? ORDER BY operation, idempotency_key").all(project.project_id, caller.actor_id),
    };
  });
  const before = await state(), restore = { goal_id: "A", trashed: false, reason: "Restore the original Goal", idempotency_key: "restore-A" };
  await host.withProject(ref, r => goalApplicationOf(r).goalsStore.db.exec("CREATE TRIGGER reject_restore BEFORE INSERT ON events WHEN NEW.type = '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:goal.restored_from_trash' BEGIN SELECT RAISE(ABORT, 'injected restore append failure'); END"));
  await assert.rejects(actions.invoke(goalsActions.trash, restore), /injected restore append failure/);
  assert.deepEqual(await state(), before, "an owner event failure rolls back both the restored acyclic edge and the Goal");
  await host.withProject(ref, r => goalApplicationOf(r).goalsStore.db.exec("DROP TRIGGER reject_restore"));
  const restored = await actions.invoke(goalsActions.trash, restore);
  assert.equal(restored.goal.trashed_at, null); assert.equal(restored.replayed, false);
  assert.equal((await actions.invoke(goalsActions.trashed, {})).items.some(goal => goal.goal_id === "A"), false);
  assert.equal(restored.restored_relation_ids.length, 1);
  assert.equal(restored.pending_relation_ids.length, 1);
  assert.deepEqual([...restored.restored_relation_ids, ...restored.pending_relation_ids].sort(), [ca.relation_id, ab.relation_id].sort());
  const [restoredId] = restored.restored_relation_ids;
  const [isolatedId] = restored.pending_relation_ids;
  const after = await state();
  const relById = new Map(after.graph.relations.map(rel => [rel.relation_id, rel]));
  assert.equal(relById.get(restoredId!)?.state, "active");
  assert.equal(relById.get(isolatedId!)?.state, "inactive");
  assert.equal(relById.get(currentEdge.relation_id)?.state, "active");
  const trashRelById = new Map((after.relations as Array<{ relation_id: string; restored_at: string | null }>).map(row => [row.relation_id, row]));
  assert.ok(trashRelById.get(restoredId!)?.restored_at);
  assert.equal(trashRelById.get(isolatedId!)?.restored_at, null);
  assert.deepEqual(await host.withProject(ref, r => goalApplicationOf(r).goals.planning.validateBoardGraph(project.project_id).issues), [], "active graph remains acyclic after isolating cyclic historical edge");
  await host.closeProject(ref);
  assert.deepEqual(await state(), after, "reopening the real database retains the restored Goal and isolated cyclic edge");
  assert.equal((await actions.invoke(goalsActions.trash, restore)).replayed, true);
  assert.deepEqual(await state(), after, "retry records no duplicate restore event or relation change");
});

// R2-01/R2-03: owner refusal codes change; archived/trash event facts, receipts and recovery stay intact.
test("lifecycle actions preserve old receipts, active Goal, relations, history, rollback and restart", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-lifecycle-actions-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Lifecycle", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const denied = new Set<string>();
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, actionAvailability: (_caller, action) =>
    denied.has(action.capability_id) ? { available: false, code: "actions.plugin_disabled", reason: "Lifecycle disabled", text_key: "common.error.plugin-disabled" } : { available: true } });
  const caller: ActionCallContext = { actor_id: "runtime:lifecycle", project_id: project.project_id, audience: "agent", principal: { kind: "assistant" }, permissions: ["goals:read", "goals:write"] };
  const client = host.actionClient(ref), bound = bindActionClient(client, () => caller);
  const snapshot = () => host.withProject(ref, r => boardSnapshot(r.store, project.project_id));
  const active = { goal_id: "left", reason: "Continue this Goal", idempotency_key: "active-original" };
  const trash = { goal_id: "left", trashed: true, reason: "User confirmed trash", idempotency_key: "trash-original" };
  try {
    for (const goal_id of ["left", "right", "done"]) await bound.invoke(goalsActions.create, { goal_id, title: goal_id, outcome: "Deliver the agreed work",
      requirements: goal_id === "done" ? [{ requirement_id: "delivered", statement: "The agreed result is available" }] : [], idempotency_key: `create-${goal_id}` });
    const relation = await host.withProject(ref, r => goalApplicationOf(r).goals.commands.addRelation(project.project_id,
      { from_goal_id: "left", to_goal_id: "right", type: "extends", reason: "Related work" }, { actor_id: caller.actor_id, idempotency_key: "relation" }));
    const note = await bound.invoke(goalsActions.note, { goal_id: "left", body: "Preserve this complete history", idempotency_key: "history" });
    const oldActive = await host.withProject(ref, r => goalApplicationOf(r).setActiveGoal(project.project_id,
      { goal_id: active.goal_id, reason: active.reason }, { actor_id: caller.actor_id, idempotency_key: active.idempotency_key }));
    assert.deepEqual(await bound.invoke(goalsActions.active, active), { ...oldActive, replayed: true });
    const before = await snapshot();
    await assert.rejects(client.invoke({ ...caller, permissions: ["goals:read"] }, goalsActions.trash, trash), { code: "actions.forbidden" });
    await assert.rejects(client.invoke({ ...caller, project_id: "foreign" }, goalsActions.active, active), { code: "actions.scope_mismatch" });
    await assert.rejects(client.invoke({ ...caller, project_id: "foreign" }, goalsActions.trashed, {}), { code: "actions.scope_mismatch" });
    assert.deepEqual(await snapshot(), before);

    // Fail after the owner has changed placement, relations and the current Goal pointer.
    await host.withProject(ref, r => goalApplicationOf(r).goalsStore.db.exec(`CREATE TRIGGER reject_trash BEFORE INSERT ON events
      WHEN NEW.type = '1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:goal.trashed' BEGIN SELECT RAISE(ABORT, 'injected trash append failure'); END`));
    await assert.rejects(bound.invoke(goalsActions.trash, trash), /injected trash append failure/);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await host.withProject(ref, r => (goalApplicationOf(r).goalsStore.db.prepare("SELECT COUNT(*) AS n FROM goal_trash_records WHERE goal_id = 'left'").get() as { n: number }).n), 0);
    await host.withProject(ref, r => goalApplicationOf(r).goalsStore.db.exec("DROP TRIGGER reject_trash"));
    const { idempotency_key, ...oldInput } = trash;
    const oldTrash = await host.withProject(ref, r => goalApplicationOf(r).goals.lifecycle.setTrashed(project.project_id, oldInput, { actor_id: caller.actor_id, idempotency_key }));
    assert.deepEqual(await bound.invoke(goalsActions.trash, trash), { ...oldTrash, replayed: true });
    // P1-07: archiving and restoring via goals.archive.set succeed without a reason.
    const archivedNoReason = await bound.invoke(goalsActions.archive, { goal_id: "right", archived: true, idempotency_key: "archive-no-reason" });
    assert.ok(archivedNoReason.goal.archived_at);
    const unfinished = (await bound.invoke(goalsActions.collection, {})).archived_goals.find(item => item.goal.goal_id === "right");
    assert.equal(unfinished?.status, "archived");
    assert.equal(unfinished?.display_status, "continue");
    const unarchivedNoReason = await bound.invoke(goalsActions.archive, { goal_id: "right", archived: false, reason: "", idempotency_key: "unarchive-no-reason" });
    assert.equal(unarchivedNoReason.goal.archived_at, null);
    assert.equal(oldTrash.active_goal_cleared, true);
    assert.deepEqual(oldTrash.deactivated_relation_ids, [relation.relation_id]);
    assert.equal((await snapshot()).board.active_goal_id, null);
    const trashed = await bound.invoke(goalsActions.trashed, {});
    assert.deepEqual(trashed.items, [oldTrash.goal]);
    const trashedDocument = await bound.invoke(goalsActions.document, { goal_id: "left" });
    assert.ok(trashedDocument.timeline.items.some(item => item.event_id === note.event_id));
    assert.equal(trashedDocument.relations.find(r => r.relation_id === relation.relation_id)?.state, "inactive");
    await assert.rejects(bound.invoke(goalsActions.trash, { ...trash, reason: "Different request" }), { code: "goals.request.idempotency_key_reused" });
    await assert.rejects(bound.invoke(goalsActions.active, { ...active, idempotency_key: "active-trashed" }), { code: "goals.goal.trashed" });
    await bound.invoke(goalsActions.trash, { ...trash, goal_id: "right", idempotency_key: "trash-right" });
    const leftRestored = await bound.invoke(goalsActions.trash, { ...trash, trashed: false, reason: "Restore left", idempotency_key: "restore-left" });
    assert.equal(leftRestored.goal.trashed_at, null);
    assert.deepEqual(leftRestored.pending_relation_ids, [relation.relation_id]);
    const rightRestored = await bound.invoke(goalsActions.trash, { ...trash, goal_id: "right", trashed: false, idempotency_key: "restore-right" });
    assert.deepEqual(rightRestored.restored_relation_ids, [relation.relation_id]);
    assert.equal((await snapshot()).relations.find(r => r.relation_id === relation.relation_id)?.state, "active");
    assert.equal(((await bound.invoke(goalsActions.event, { goal_id: "left", event_id: note.event_id }))?.payload as { body: string }).body, "Preserve this complete history");
    // W1-b: an actor in the input is dropped, so the call is the plain one under the caller's own identity, and its retry replays it.
    const activated = await bound.invoke(goalsActions.active, { goal_id: "done", reason: "Finish this Goal", actor_id: "forged-actor", idempotency_key: "active-done" } as never);
    assert.doesNotMatch(JSON.stringify(activated), /forged-actor/u);
    assert.deepEqual(await bound.invoke(goalsActions.active, { goal_id: "done", reason: "Finish this Goal", idempotency_key: "active-done" }), { ...activated, replayed: true });
    await recordDelivery(bound, "done");
    await acceptDelivery(host, ref, project.project_id, "done");
    const state = await bound.invoke(goalsActions.state, { goal_id: "done" });
    const closed = await bound.invoke(goalsActions.close, { goal_id: "done", kind: "complete", result: "Delivered the agreed work", reason: "Delivered", expected_config_version: state.config.version,
      expected_agreement_version: state.agreement.version, idempotency_key: "complete" });
    assert.equal(closed.work_status, "completed", JSON.stringify(closed));
    const archived = await bound.invoke(goalsActions.archive, { goal_id: "done", archived: true, reason: "Organize completed work", idempotency_key: "archive" });
    assert.equal(archived.goal.fulfillment_state, "satisfied"); assert.ok(archived.goal.archived_at);
    const finished = (await bound.invoke(goalsActions.collection, {})).archived_goals.find(item => item.goal.goal_id === "done");
    assert.equal(finished?.display_status, "completed");
    const archivedDocument = await bound.invoke(goalsActions.document, { goal_id: "done" });
    assert.equal(archivedDocument.state.work_status, "completed"); assert.equal(archivedDocument.transfer.kind, "reopen_event_completed");
    await assert.rejects(bound.invoke(goalsActions.active, { ...active, goal_id: "done", idempotency_key: "active-archived" }), { code: "goals.goal.archived" });
    const restored = await bound.invoke(goalsActions.archive, { goal_id: "done", archived: false, reason: "Show completed work", idempotency_key: "unarchive" });
    assert.equal(restored.goal.archived_at, null); assert.equal(restored.goal.fulfillment_state, "satisfied");

    denied.add(goalsActions.active.capability_id); denied.add(goalsActions.trash.capability_id); denied.add(goalsActions.trashed.capability_id);
    await assert.rejects(bound.invoke(goalsActions.active, { ...active, idempotency_key: "denied" }), { code: "actions.plugin_disabled" });
    await assert.rejects(bound.invoke(goalsActions.trash, { ...trash, idempotency_key: "denied" }), { code: "actions.plugin_disabled" });
    await assert.rejects(bound.invoke(goalsActions.trashed, {}), { code: "actions.plugin_disabled" });
    const final = await snapshot();
    await host.close();
    const restarted = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
    try {
      assert.deepEqual(await restarted.withProject(ref, r => boardSnapshot(r.store, project.project_id)), final);
      assert.deepEqual(await restarted.actionClient(ref).invoke(caller, goalsActions.trash, trash), { ...oldTrash, replayed: true });
      assert.deepEqual(await restarted.withProject(ref, r => boardSnapshot(r.store, project.project_id)), final, "replaying a historical receipt must not trash a restored Goal again");
    } finally { await restarted.close(); }
  } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("where a goal is kept, which one is active and a new goal are taken back by their undo, never over a later change", async t => {
  const home = await mkdtemp(join(tmpdir(), "goals-restore-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Restore", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null });
  t.after(async () => { await host.close(); await rm(home, { recursive: true, force: true }); });
  const permissions = ["goals:read", "goals:write"], project_id = project.project_id;
  const agent = bindActionClient(host.actionClient(ref), () => ({ actor_id: "runtime:restore", project_id, audience: "agent", principal: { kind: "assistant" }, permissions }));
  const person = bindActionClient(host.actionClient(ref), () => ({ actor_id: "user", project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions }));
  const board = () => host.withProject(ref, r => boardSnapshot(r.store, project_id));
  const goal = async (goal_id: string) => (await board()).goals.find(item => item.goal_id === goal_id)!;
  const create = (goal_id: string, more: object = {}) => agent.invoke(goalsActions.create, { goal_id, title: goal_id, idempotency_key: "create-" + goal_id, ...more });
  await create("A"); await create("B");
  const key = () => ({ idempotency_key: randomUUID() });

  // Which goal is active: back to the one before, and to none.
  const first = await agent.invoke(goalsActions.active, { goal_id: "A", ...key() }), second = await agent.invoke(goalsActions.active, { goal_id: "B", ...key() });
  const firstBack = undoInput(goalsActions.active, goalsActions.restore, first);
  await assert.rejects(person.invoke(goalsActions.restore, firstBack), { code: "goals.goal.changed_since", text_key: "goals.error.undo-changed" });
  await person.invoke(goalsActions.restore, undoInput(goalsActions.active, goalsActions.restore, second));
  assert.equal((await board()).board.active_goal_id, "A");
  await person.invoke(goalsActions.restore, firstBack);
  assert.equal((await board()).board.active_goal_id, null);

  // Archive and trash give the goal its place and the active mark back; a second undo, or one after a later change, is refused.
  await agent.invoke(goalsActions.active, { goal_id: "A", ...key() });
  const archived = undoInput(goalsActions.archive, goalsActions.restore, await agent.invoke(goalsActions.archive, { goal_id: "A", archived: true, ...key() }));
  await person.invoke(goalsActions.restore, archived);
  assert.deepEqual([(await goal("A")).archived_at, (await board()).board.active_goal_id], [null, "A"]);
  await assert.rejects(person.invoke(goalsActions.restore, archived), { code: "goals.goal.changed_since" });
  const trashed = undoInput(goalsActions.trash, goalsActions.restore, await agent.invoke(goalsActions.trash, { goal_id: "A", trashed: true, ...key() }));
  await person.invoke(goalsActions.restore, trashed);
  assert.deepEqual([(await goal("A")).trashed_at, (await board()).board.active_goal_id], [null, "A"]);

  // A new goal goes to the trash with the links it was made with, unless something was recorded on it since.
  await person.invoke(goalsActions.discard, undoInput(goalsActions.create, goalsActions.discard, await create("C", { parent_goal_id: "B" })));
  assert.ok((await goal("C")).trashed_at);
  const kept = undoInput(goalsActions.create, goalsActions.discard, await create("D"));
  await person.invoke(goalsActions.note, { goal_id: "D", body: "Started on this", ...key() });
  await assert.rejects(person.invoke(goalsActions.discard, kept), { code: "goals.goal.changed_since" });
  const parent = undoInput(goalsActions.create, goalsActions.discard, await create("E"));
  await create("F", { parent_goal_id: "E" });
  await assert.rejects(person.invoke(goalsActions.discard, parent), { code: "goals.goal.changed_since" });
});

test("Web lifecycle routes obey live policy and the user's confirmation", async () => {
  const home = await mkdtemp(join(tmpdir(), "goals-lifecycle-http-"));
  const project = await withCatalog({ homeDirectory: home }, async c => { const created = await c.createProject({ display_name: "Lifecycle HTTP", actor_id: "user" }); c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: "user" }); return created; });
  const ref = molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path });
  const denied = new Set<string>();
  const host = new MolisWorkLocalHost({ homeDirectory: home, membersWithoutCatalog: "every shipped plugin", completeText: null, actionAvailability: (_caller, action) =>
    denied.has(action.capability_id) ? { available: false, code: "actions.plugin_disabled", reason: "Lifecycle disabled", text_key: "common.error.plugin-disabled" } : { available: true } });
  const token = "lifecycle-control-token-0123456789";
  const server = createMolisWorkWebServer({ homeDirectory: home, localHost: host, controlToken: token });
  const bound = bindActionClient(host.actionClient(ref), () => ({ actor_id: "user", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: project.project_id, permissions: ["goals:read", "goals:write"] }));
  try {
    await bound.invoke(goalsActions.create, { goal_id: "web-goal", title: "Web lifecycle", outcome: "Deliver the web work",
      requirements: [{ requirement_id: "delivered", statement: "The agreed result is available" }], idempotency_key: "create" });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); assert.ok(address && typeof address === "object");
    const origin = `http://127.0.0.1:${address.port}`, base = `${origin}/projects/${project.project_id}/api/plugins/1bb0edb2-133e-4ec8-a8aa-f6461b1ba891/goals/web-goal`;
    const request = (path: string, body: unknown, authorized = true) => fetch(base + path, { method: "POST",
      headers: { origin, "content-type": "application/json", "x-molis-work-idempotency-key": randomUUID(), ...(authorized ? { "x-molis-work-control-token": token } : {}) }, body: JSON.stringify(body) });
    assert.equal((await request("/active", { reason: "Current" }, false)).status, 403);
    assert.equal((await request("/active", {})).status, 200);
    const trash = { trashed: true };
    for (const [path, action, body] of [["/active", goalsActions.active, {}], ["/archive", goalsActions.archive, { archived: true }], ["/trash", goalsActions.trash, trash]] as const) {
      denied.add(action.capability_id);
      const response = await request(path, body); assert.equal(response.status, 403);
      // The refusal's own reason never reaches the person: the body carries the shared words for the code.
      const refusal = await response.json() as { error: string; code: string };
      assert.equal(refusal.code, "actions.plugin_disabled");
      assert.equal(refusal.error, pageText("zh")("common.error.plugin-disabled"));
    }
    denied.clear();
    const saved = await request("/trash", trash); assert.equal(saved.status, 200);
    assert.equal((await saved.json() as { status: string }).status, "trashed");
    assert.equal((await bound.invoke(goalsActions.trashed, {})).items[0]?.trashed_by, "web-user");
    const restored = await request("/trash", { ...trash, trashed: false }); assert.equal(restored.status, 200);
    assert.equal((await restored.json() as { status: string }).status, "restored");
    await recordDelivery(bound, "web-goal");
    await acceptDelivery(host, ref, project.project_id, "web-goal");
    const state = await bound.invoke(goalsActions.state, { goal_id: "web-goal" });
    const closed = await bound.invoke(goalsActions.close, { goal_id: "web-goal", kind: "complete", result: "Delivered the web work", reason: "Complete", expected_config_version: state.config.version,
      expected_agreement_version: state.agreement.version, idempotency_key: "close" });
    assert.equal(closed.work_status, "completed", JSON.stringify(closed));
    const archived = await request("/archive", { archived: true }); assert.equal(archived.status, 200, await archived.clone().text());
    assert.equal((await archived.json() as { goal: { archived_by: string } }).goal.archived_by, "web-user");
    assert.equal((await request("/archive", { archived: false })).status, 200);
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await host.close(); await rm(home, { recursive: true, force: true }); }
});

test("Goals active succeeds without reason and trash succeeds without user_confirmed", async t => {
  const goalsHome = await mkdtemp(join(tmpdir(), "goals-lifecycle-no-reason-"));
  const goalProj = await withCatalog({ homeDirectory: goalsHome }, async c => {
    const created = await c.createProject({ display_name: "Goals No Reason", actor_id: LOCAL_PERSON_ACTOR_ID });
    c.addProjectPlugin({ project_id: created.project_id, plugin_id: builtinPluginUuid("goals"), actor_id: LOCAL_PERSON_ACTOR_ID });
    return created;
  });
  const goalRef = molisWorkHostProjectReference({ projectId: goalProj.project_id, databasePath: goalProj.database_path });
  const host = new MolisWorkLocalHost({ homeDirectory: goalsHome, membersWithoutCatalog: "every shipped plugin", completeText: null });
  // Its files go once nothing writes them any more: hooks run in the order they were added, and a Host whose Home was removed under it keeps the process alive.
  t.after(async () => { try { await host.closeProject(goalRef); await host.close(); } finally { await rm(goalsHome, { recursive: true, force: true }); } });
  const goalCaller: ActionCallContext = {
    actor_id: LOCAL_PERSON_ACTOR_ID, project_id: goalProj.project_id, audience: "user",
    principal: { kind: "human", entry: "workbench" }, permissions: ["goals:read", "goals:write"],
  };
  const goalActions = bindActionClient(host.actionClient(goalRef), () => goalCaller);
  await goalActions.invoke(goalsActions.create, { goal_id: "g1", title: "Goal 1", outcome: "Done", requirements: [], idempotency_key: "c1" });
  const activeRes = await goalActions.invoke(goalsActions.active, { goal_id: "g1", idempotency_key: "a1" });
  assert.equal(activeRes.active_goal_id, "g1");
  const trashRes = await goalActions.invoke(goalsActions.trash, { goal_id: "g1", trashed: true, idempotency_key: "t1" });
  assert.equal(trashRes.status, "trashed");
});
