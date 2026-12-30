import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { INBOX_DATABASE, inboxManifest, readInboxJudgmentSlot, restoreInboxJudgmentSlot, saveInboxJudgmentSlot } from "@molis-ai/molis-work-plugin-inbox";

/** FI-6 P3, 124-3a: which rule Inbox judges with is Inbox's own row in the project's library. Used end to end in `inbox-judgments.test.ts`. */
function slots() {
  const db = new DatabaseSync(":memory:");
  db.exec(INBOX_DATABASE.schema);
  const sql = {
    get: (statement: string, ...parameters: unknown[]) => db.prepare(statement).get(...parameters as never[]),
    run: (statement: string, ...parameters: unknown[]) => db.prepare(statement).run(...parameters as never[]),
  };
  return {
    db,
    slot: {
      get: () => readInboxJudgmentSlot(sql),
      save: (value: Parameters<typeof saveInboxJudgmentSlot>[1]) => saveInboxJudgmentSlot(sql, value),
      restore: (value: Parameters<typeof restoreInboxJudgmentSlot>[1]) => restoreInboxJudgmentSlot(sql, value),
    },
  };
}
const rule = { capability_id: "functions.rule.one", provider_id: "system.functions" };

test("RAC-518: Inbox declares the table and the permission it stores with, and nothing else of Functions' store", () => {
  assert.equal(inboxManifest.databases?.partition, INBOX_DATABASE);
  assert.equal(inboxManifest.permissions.filter(permission => permission.permission === "storage:private").length, 1);
  const { db } = slots();
  assert.deepEqual((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map(row => row.name), ["inbox_judgment_slots"]);
});

test("RAC-518: the last save wins, its revision moves only when something changed, and only the rule's reference is stored", () => {
  const { db, slot } = slots();
  assert.equal(slot.get(), null);
  assert.equal(slot.save({ rule: { ...rule, extra: "dropped" } as typeof rule, enabled: true }), true);
  const first = slot.get()!;
  assert.deepEqual({ rule: first.rule, enabled: first.enabled }, { rule, enabled: true });
  assert.equal(slot.save({ rule, enabled: true }), false, "saving what it already is writes nothing");
  assert.equal(slot.get()!.revision, first.revision);
  assert.equal(slot.save({ rule, enabled: false }), true);
  assert.notEqual(slot.get()!.revision, first.revision, "an answer asked before it was switched off can be told from a current one");
  const other = { ...rule, capability_id: "functions.rule.two" };
  slot.save({ rule: other, enabled: true });
  assert.deepEqual([slot.get()!.rule, slot.get()!.enabled], [other, true]);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM inbox_judgment_slots").get() as { n: number }).n, 1);
});

test("one change of the rule is undone to exactly what it replaced, and not once the rule was changed again", () => {
  const { slot } = slots(), other = { ...rule, capability_id: "functions.rule.two" };
  slot.save({ rule, enabled: true });
  const first = slot.get()!;
  slot.save({ rule: other, enabled: true });
  slot.restore({ revision: slot.get()!.revision, before: first });
  assert.deepEqual(slot.get(), first, "with its revision, so the suggestions made for it hold again");
  slot.save({ rule, enabled: false });
  assert.throws(() => slot.restore({ revision: first.revision, before: null }), { code: "inbox.conflict" });
  assert.equal(slot.get()!.enabled, false);
  slot.restore({ revision: slot.get()!.revision, before: null });
  assert.equal(slot.get(), null, "no rule had been chosen before");
});
