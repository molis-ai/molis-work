import assert from "node:assert/strict";
import test from "node:test";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";
import { createContextLedger, createContextLedgerSchema, createContextMaterializer } from "@molis-ai/molis-work-module-context-ledger";
import type { ContextObjectRead, ObjectRef } from "@molis-ai/molis-work-contracts/modules/context-ledger";

const scope = { kind: "personal" as const, id: "project-a" };
const access = { actor_id: "test-reader", scope };
const goal: ObjectRef = { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "goal", id: "goal-a", version: null, scope };
const feed: ObjectRef = { module: "plugins", plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", object_type: "feed_item", id: "item-a", version: null, scope };
const artifact: ObjectRef = { module: "artifacts", id: crypto.randomUUID(), version: null, scope };

test("Context rebuild walks cyclic references once, preserves exact versions, and exposes missing/denied/stale sources", () => {
  const db = openTestSqlite(":memory:");
  try {
    createContextLedgerSchema(db);
    const ledger = createContextLedger(db, { authorize: () => true });
    const materializer = createContextMaterializer(ledger);
    for (const [key, source, target] of [["goal-feed", goal, feed], ["feed-goal", feed, goal],
      ["feed-artifact", feed, artifact]] as const) {
      ledger.commands.put(access, { key, source, target, type: "test.source", cause: "confirmed" });
    }
    const request = { roots: [goal], direction: "outgoing" as const, relation_types: ["test.source"], max_depth: 8, max_nodes: 10 };
    const calls: string[] = [];
    const read = (ref: ObjectRef): ContextObjectRead<string> => {
      calls.push(ref.id);
      return { state: "resolved", ref: ref.module === "artifacts" ? ref : { ...ref, version: ref.version ?? 3 }, value: `owner:${ref.id}` };
    };
    const result = materializer.rebuild(access, request, read);
    assert.deepEqual(calls, ["goal-a", "item-a", artifact.id]);
    assert.deepEqual(result.nodes.map((node) => [node.requested.id, node.state]),
      [["goal-a", "resolved"], ["item-a", "resolved"], [artifact.id, "resolved"]]);
    assert.equal(result.edges.length, 3);
    assert.equal(result.truncated, false);
    const snapshot = result.nodes[2]!;
    assert.deepEqual(snapshot.state === "resolved" && snapshot.ref, artifact);
    const stale = materializer.rebuild(access, { ...request, roots: [artifact] }, (ref) => ({
      state: "resolved", ref: { ...ref, id: crypto.randomUUID() }, value: "must-not-be-used",
    }));
    assert.deepEqual(stale.nodes, [{ requested: artifact, state: "stale" }]);
    for (const state of ["missing", "denied", "unavailable"] as const) {
      const unavailable = materializer.rebuild(access, request, () => ({ state }));
      assert.deepEqual(unavailable.nodes, [{ requested: goal, state }]);
      assert.deepEqual(unavailable.edges, [], "unreadable content cannot expand a traversal");
    }
    const limited = materializer.rebuild(access, { ...request, max_nodes: 1 }, read);
    assert.equal(limited.nodes.length, 1);
    assert.equal(limited.truncated, true);
    ledger.commands.remove(access, "feed-artifact", "source revoked");
    assert.deepEqual(materializer.rebuild(access, request, read).nodes.map((node) => node.requested.id), ["goal-a", "item-a"]);
  } finally { db.close(); }
});

test("Rebuild rejects unauthorized roots before content access and retries fresh owner state after failure", () => {
  const db = openTestSqlite(":memory:");
  try {
    createContextLedgerSchema(db);
    const ledger = createContextLedger(db, { authorize: (input) => input.actor_id === "test-reader" });
    const materializer = createContextMaterializer(ledger);
    const request = { roots: [goal], direction: "outgoing" as const, relation_types: [], max_depth: 0, max_nodes: 10 };
    let calls = 0;
    const read = (ref: ObjectRef): ContextObjectRead<string> => {
      calls++;
      return { state: "resolved", ref, value: "private content" };
    };
    assert.throws(() => materializer.rebuild({ ...access, actor_id: "intruder" }, request, read), { code: "context_ledger.access_denied" });
    assert.throws(() => materializer.rebuild(access, { ...request, roots: [goal, { ...feed,
      scope: { kind: "team_project" as never, id: "team-a" } }] }, read), { code: "context_ledger.scope_mismatch" });
    assert.equal(calls, 0);
    assert.throws(() => materializer.rebuild(access, request, () => { throw new Error("owner temporarily offline"); }), /temporarily offline/);
    // Discard the handler (and its view), then reconstruct from fresh owner content.
    const rebuilt = createContextMaterializer(ledger).rebuild(access, request, (ref) => ({
      state: "resolved", ref: { ...ref, version: 4 }, value: "current owner content",
    }));
    assert.equal(rebuilt.nodes[0]?.state === "resolved" && rebuilt.nodes[0].value, "current owner content");
    const wrongScope = materializer.rebuild(access, request, (ref) => ({ state: "resolved",
      ref: { ...ref, scope: { kind: "personal", id: "project-other" } }, value: "private other project",
    }));
    assert.deepEqual(wrongScope.nodes, [{ requested: goal, state: "stale" }]);
  } finally { db.close(); }
});

test("F-modules-server-11 materializer distinguishes same object id across different plugin_id values", () => {
  const db = openTestSqlite(":memory:");
  try {
    createContextLedgerSchema(db);
    const ledger = createContextLedger(db, { authorize: () => true });
    const materializer = createContextMaterializer(ledger);
    const sameIdGoal: ObjectRef = { module: "plugins", plugin_id: "1bb0edb2-133e-4ec8-a8aa-f6461b1ba891", object_type: "item", id: "shared-1", version: null, scope };
    const sameIdFeed: ObjectRef = { module: "plugins", plugin_id: "04e96c4f-993a-405f-8b01-d65d1b47ef51", object_type: "item", id: "shared-1", version: null, scope };
    ledger.commands.put(access, { key: "cross-plugin", source: sameIdGoal, target: sameIdFeed, type: "test.source", cause: "linked" });
    const seen: string[] = [];
    const result = materializer.rebuild(
      access,
      { roots: [sameIdGoal], direction: "outgoing", relation_types: ["test.source"], max_depth: 4, max_nodes: 10 },
      (ref) => { seen.push(`${ref.plugin_id}:${ref.id}`); return { state: "resolved", ref, value: `${ref.plugin_id}:${ref.id}` }; },
    );
    assert.deepEqual(seen, ["1bb0edb2-133e-4ec8-a8aa-f6461b1ba891:shared-1", "04e96c4f-993a-405f-8b01-d65d1b47ef51:shared-1"]);
    assert.equal(result.nodes.length, 2);
  } finally { db.close(); }
});
