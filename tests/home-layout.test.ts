import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { HomeLayout, HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { createHomeLayouts, HOME_LAYOUT_JOURNAL, homeLayoutOwner } from "@molis-ai/molis-work-service-surfaces";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// The person's home layout (batch 113 home cut 1; user 12-06: one layout per person, a change takes effect at once, undo goes back one
// step, 「恢复默认」 brings the default back). Each person's row is theirs: another person in the same project, another project and the
// sync of another person's devices neither read nor change it.

const now = () => "2026-12-06T00:00:00.000Z";
const active = { beforeEffect: async () => undefined, current: () => undefined };
const arranged: HomeLayout = { blocks: [
  { kind: "platform", block: "next", count: 5 },
  { kind: "plugin", plugin_id: "a7d1c0de-0000-4000-8000-000000000001", form: "card", count: 2 },
  { kind: "text", block_id: "week", title: "本周重点", body: "<b>先交周报</b>" },
  { kind: "platform", block: "since", hidden: true },
] };
const moved: HomeLayout = { blocks: [arranged.blocks[1]!, arranged.blocks[0]!] };

function databases() {
  const directory = mkdtempSync(join(tmpdir(), "home-layout-"));
  const first = new LocalProjectDatabase(join(directory, "first.db")), other = new LocalProjectDatabase(join(directory, "other.db"));
  return { first, other, close() { first.close(); other.close(); rmSync(directory, { recursive: true, force: true }); } };
}

test("HOME-L1 a saved layout is in effect at once; undo goes back one step and again comes forward; 恢复默认 is the default and can be undone once", async () => {
  const { first, other, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    assert.deepEqual(mine.read(), { layout: null, can_undo: false });
    assert.deepEqual(await mine.undo(active, now), { layout: null, can_undo: false }, "with nothing to go back to an undo changes nothing");
    assert.deepEqual(await mine.save(arranged, active, now), { layout: arranged, can_undo: true });
    assert.deepEqual(await mine.save(moved, active, now), { layout: moved, can_undo: true });
    assert.deepEqual(await mine.undo(active, now), { layout: arranged, can_undo: true }, "undo is the arrangement before the last change");
    assert.deepEqual(await mine.undo(active, now), { layout: moved, can_undo: true }, "pressed again it comes forward to where it was");
    assert.deepEqual(await mine.reset(active, now), { layout: null, can_undo: true });
    assert.deepEqual(await mine.undo(active, now), { layout: moved, can_undo: true }, "恢复默认 can itself be undone");

    // Another person in the same project and the same person in another project keep their own.
    for (const elsewhere of [createHomeLayouts(first.db, { actor_id: "second" }), createHomeLayouts(other.db, { actor_id: "first" })])
      assert.deepEqual(elsewhere.read(), { layout: null, can_undo: false });
  } finally { close(); }
});

test("HOME-L2 a layout is checked for its shape only: a block named twice or a count below one is not a layout; any number of blocks is", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    for (const layout of [
      { blocks: [{ kind: "platform", block: "next" }, { kind: "platform", block: "next", hidden: true }] },
      { blocks: [{ kind: "plugin", plugin_id: "p", count: 0 }] },
      { blocks: [{ kind: "text", block_id: "t", title: "x" }] },
    ]) await assert.rejects(mine.save(layout as HomeLayout, active, now), { code: "actions.input_invalid" });
    assert.deepEqual(mine.read(), { layout: null, can_undo: false }, "a refused save changes nothing");
    const many: HomeLayout = { blocks: Array.from({ length: 60 }, (_, index) => ({ kind: "text" as const, block_id: "t" + index, title: "", body: "" })) };
    assert.equal((await mine.save(many, active, now)).layout?.blocks.length, 60);
  } finally { close(); }
});

test("HOME-L3 the sync of one person's devices reads only that person's row and replaces only that row", async () => {
  const { first, close } = databases();
  try {
    await createHomeLayouts(first.db, { actor_id: "first" }).save(arranged, active, now);
    await createHomeLayouts(first.db, { actor_id: "second" }).save(moved, active, now);
    const db = first.db as unknown as ReplicaDatabase, key = JSON.stringify(["project-a", HOME_LAYOUT_JOURNAL, "project-a"]);
    const owner = homeLayoutOwner(db, "project-a", "first");
    assert.deepEqual(owner.read(), { layout: arranged, previous: { layout: null }, updated_at: now() });
    assert.throws(() => owner.key(JSON.stringify(["project-b", HOME_LAYOUT_JOURNAL, "project-b"])), { code: "actions.input_invalid" });

    owner.apply(key, { layout: moved, updated_at: "2026-12-06T01:00:00.000Z" });
    assert.deepEqual(createHomeLayouts(first.db, { actor_id: "first" }).read(), { layout: moved, can_undo: false }, "what arrives replaces the row whole");
    assert.deepEqual(createHomeLayouts(first.db, { actor_id: "second" }).read(), { layout: moved, can_undo: true });
    owner.apply(key, null);
    assert.deepEqual(createHomeLayouts(first.db, { actor_id: "first" }).read(), { layout: null, can_undo: false });
    assert.deepEqual(homeLayoutOwner(db, "project-a", "second").read()?.layout, moved, "the other person's row is untouched");
    assert.throws(() => owner.apply(key, { layout: { blocks: [{ kind: "plugin" }] }, updated_at: now() }), { code: "actions.input_invalid" });
  } finally { close(); }
});

test("HOME-L4 the home read carries the person's layout, and the page saves, undoes and resets it through the layout actions", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Layout");
  await f.host.withProject(project.reference, () => undefined);
  const post = async <T>(body: unknown, status = 200) => {
    const response = await f.request("/projects/" + project.project_id + "/api/host/surface-home", { method: "POST", body });
    const value = await response.json() as T;
    assert.equal(response.status, status, JSON.stringify(value));
    return value;
  };
  assert.deepEqual((await post<{ layout?: HomeLayoutState }>({})).layout, { layout: null, can_undo: false });
  assert.deepEqual(await post({ layout: { change: "save", layout: arranged } }), { layout: arranged, can_undo: true });
  assert.deepEqual((await post<{ layout?: HomeLayoutState }>({})).layout, { layout: arranged, can_undo: true }, "the next read draws the saved layout");
  assert.deepEqual(await post({ layout: { change: "reset" } }), { layout: null, can_undo: true });
  assert.deepEqual(await post({ layout: { change: "undo" } }), { layout: arranged, can_undo: true });
  await post({ layout: { change: "save", layout: { blocks: [{ kind: "plugin", plugin_id: "p", count: 0 }] } } }, 400);
  await post({ layout: { change: "move" } }, 400);
  assert.deepEqual((await post<{ layout?: HomeLayoutState }>({})).layout, { layout: arranged, can_undo: true }, "a refused change leaves the layout as it was");
});
