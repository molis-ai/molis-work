import assert from "node:assert/strict";
import test from "node:test";

import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { createMaterialRecentUses, MATERIAL_RECENT_USES_SCHEMA_SQL } from "@molis-ai/molis-work-service-materials";
import { openTestSqlite } from "@molis-ai/molis-work-test-kit/sqlite";

const ref = (n: number): MaterialRef => ({ subject: { kind: "workspace_file", id: `workspace-a:notes/${n}.md` }, pin: { mode: "current", read_revision: `size:${n}` } });

test("SSC-12 「最近用过」 keeps every reference per caller, newest first, and a reference used again moves to the front", () => {
  const db = openTestSqlite(":memory:");
  try {
    db.exec(MATERIAL_RECENT_USES_SCHEMA_SQL);
    const recent = createMaterialRecentUses(db, "test-project");
    const person = { kind: "user", id: "user-1" } as const, plugin = { kind: "plugin", id: "goals" } as const;
    for (let n = 1; n <= 25; n += 5) recent.record(person, [1, 2, 3, 4, 5].map(step => ref(n + step - 1)), "2026-11-08T00:00:00.000Z");
    const listed = recent.page(person).items;
    assert.deepEqual(listed, Array.from({ length: 25 }, (_, i) => ref(25 - i)));
    const first = recent.page(person, { page_size: 20 });
    assert.deepEqual(first.items, listed.slice(0, 20));
    assert.ok(first.next_cursor);
    assert.throws(() => recent.page(plugin, { cursor: first.next_cursor }), { code: "actions.input_invalid" });
    assert.throws(() => createMaterialRecentUses(db, "other-project").page(person, { cursor: first.next_cursor }), { code: "actions.input_invalid" });
    assert.deepEqual(recent.page(person, { page_size: 20, cursor: first.next_cursor }), { items: listed.slice(20), next_cursor: null });
    assert.deepEqual(listed[0], ref(25), "the last one recorded is the newest");
    assert.deepEqual(listed.at(-1), ref(1));
    recent.record(person, [ref(10)], "2026-11-08T00:01:00.000Z");
    assert.deepEqual(recent.page(person).items[0], ref(10));
    assert.equal(recent.page(person).items.length, 25, "used again: moved, not added");
    assert.deepEqual(recent.page(plugin).items, [], "each caller has its own");
    recent.record(plugin, [ref(1)], "2026-11-08T00:02:00.000Z");
    assert.deepEqual(recent.page(plugin).items, [ref(1)]);
    assert.equal(recent.page(person).items.length, 25);
  } finally {
    db.close();
  }
});
