import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { ATTENTION_TABLE_SQL, type PluginAttentionDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { attentionEntries } from "@molis-ai/molis-work-plugin-sdk";
import { attentionContentDigest, effectiveAttention } from "@molis-ai/molis-work-module-attention-resumption";

const declaration: PluginAttentionDeclaration = { subjects: [{ type: "review", object_kind: "review", reasons: [{ id: "needs_decision" }] }] };

function ownerLibrary() {
  const db = new DatabaseSync(":memory:");
  db.exec(ATTENTION_TABLE_SQL);
  const writer = attentionEntries({
    get: (sql, params = []) => db.prepare(sql).get(...(params as never[])),
    run: (sql, params = []) => db.prepare(sql).run(...(params as never[])),
  }, declaration);
  return { db, writer };
}

test("D6 an owner's status writes are local saves: each one lands as a new revision and the last one is in effect", () => {
  const { writer } = ownerLibrary();
  const { entry } = writer.create({ subject_type: "review", subject_id: "r-1", reason: "needs_decision" });
  // Two writes from what was read before either landed: neither is refused.
  const first = writer.setStatus(entry.entry_id, "in_progress");
  const second = writer.setStatus(entry.entry_id, "done");
  assert.deepEqual([first.revision, second.revision], [entry.revision + 1, entry.revision + 2]);
  assert.equal(second.status, "done");
});

test("D6 an owner that raises an entry again after the person handled it is shown again; the person's handling is kept", () => {
  const { writer } = ownerLibrary();
  const { entry } = writer.create({ subject_type: "review", subject_id: "r-2", reason: "needs_decision" });
  const handled = { status: "done" as const, seen_revision: entry.revision, seen_incarnation: entry.incarnation,
    content_digest: attentionContentDigest(entry), by: "person", at: new Date().toISOString() };
  assert.equal(effectiveAttention("project", "owner", entry, handled).record.status, "done", "the person's handling is in effect");
  const raised = writer.setStatus(entry.entry_id, "open");
  assert.ok(raised.revision > handled.seen_revision, "the same status still makes a new revision");
  const shown = effectiveAttention("project", "owner", raised, handled).record;
  assert.equal(shown.status, "open");
  assert.equal(shown.handling?.status, "done");
});

test("D6 dropping the revision check keeps the status table and names the shared refusal words, not a plugin", () => {
  const { writer } = ownerLibrary();
  const { entry } = writer.create({ subject_type: "review", subject_id: "r-3", reason: "needs_decision" });
  writer.setStatus(entry.entry_id, "dismissed");
  // Not a stale-revision refusal: dismissed can only be reopened, whatever revision the writer read.
  assert.throws(() => writer.setStatus(entry.entry_id, "in_progress"), { code: "attention.invalid_transition" });
  assert.throws(() => writer.setStatus("missing-entry", "done"), (error: unknown) =>
    error instanceof ActionError && error.code === "attention.entry_not_found" && error.text_key === "workbench.attention.error.entry-missing");
});
