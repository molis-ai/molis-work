import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LocalProjectDatabase } from "@molis-ai/molis-work-app-local-host";
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { HomeLayout, HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import {
  createHomeCustomPages, createHomeLayouts, HOME_CUSTOM_PAGES_JOURNAL, HOME_CUSTOM_PAGES_SCHEMA_SQL, HOME_LAYOUT_JOURNAL,
  homeCustomPageOwner, homeLayoutOwner, homeLayoutRowOverridesAsCorrections,
  type ExtendedHomeLayout, type HomeCustomPageAsset,
} from "@molis-ai/molis-work-service-surfaces";
import { homeBlocks, editLayout, rowOverridesOf } from "../apps/workbench/dist/browser/project-home-layout.js";
import { buildCustomPageBlockSrcdoc } from "../apps/workbench/dist/browser/project-home-custom-block.js";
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

test("HOME-0B User 12-06 #13: newly installed plugins append to end and show by default, and can be hidden in Adjust", () => {
  const p1 = "11111111-1111-4111-8111-111111111111";
  const p2 = "22222222-2222-4222-8222-222222222222";
  const p3 = "33333333-3333-4333-8333-333333333333";
  const defaults = homeBlocks(null, [p1, p2]);
  assert.deepEqual(defaults.slice(-2), [
    { kind: "plugin", plugin_id: p1 },
    { kind: "plugin", plugin_id: p2 },
  ], "default layout appends plugins at end with hidden omitted (visible by default)");

  const saved: HomeLayout = { blocks: [{ kind: "platform", block: "next" }, { kind: "plugin", plugin_id: p1, hidden: true }] };
  const afterInstall = homeBlocks(saved, [p1, p3]);
  const added = afterInstall.at(-1);
  assert.deepEqual(added, { kind: "plugin", plugin_id: p3 }, "newly installed plugin appends at end and shows by default");
  const hidden = editLayout(afterInstall, { kind: "toggle", index: afterInstall.length - 1 });
  assert.ok(hidden);
  assert.deepEqual(hidden.blocks.at(-1), { kind: "plugin", plugin_id: p3, hidden: true }, "person can hide it in Adjust");
});

test("HOME-CUT1B row_overrides fold per-item home corrections into home_layouts with undo, reset & per-actor sync", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    const subject = { kind: "todo", id: "t-1" };
    const blocks = homeBlocks(null, []);
    const withHidden = editLayout(blocks, { kind: "row-hide", subject });
    assert.ok(withHidden);
    assert.deepEqual(rowOverridesOf(withHidden), [{ subject, hidden: true }]);
    const saved = await mine.save(withHidden, active, now);
    assert.deepEqual(rowOverridesOf(saved.layout), [{ subject, hidden: true }]);
    assert.deepEqual(homeLayoutRowOverridesAsCorrections(saved.layout), [
      { subject, correction: "remove", form: null, position: null },
    ]);
    const withForm = editLayout(blocks, { kind: "row-form", subject, form: "card" }, rowOverridesOf(saved.layout));
    assert.ok(withForm);
    await mine.save(withForm, active, now);
    assert.deepEqual(homeLayoutRowOverridesAsCorrections(mine.read().layout), [
      { subject, correction: "remove", form: null, position: null },
      { subject, correction: "form", form: "card", position: null },
    ]);
    // Undo brings back the previous layout including previous row_overrides.
    const undone = await mine.undo(active, now);
    assert.deepEqual(rowOverridesOf(undone.layout), [{ subject, hidden: true }]);
    // Per-actor replication preserves row_overrides and custom_page blocks.
    const extended: ExtendedHomeLayout = {
      blocks: [
        { kind: "custom_page", block_id: "cb-1", asset_id: "asset-1", title: "Weekly board" },
        { kind: "platform", block: "next" },
      ],
      row_overrides: [{ subject, form: "card", pinned_position: 0 }],
    };
    await mine.save(extended as unknown as HomeLayout, active, now);
    const db = first.db as unknown as ReplicaDatabase;
    const owner = homeLayoutOwner(db, "project-a", "first");
    assert.deepEqual(owner.read()?.layout, extended);
    // Rejects duplicate row_override subjects.
    await assert.rejects(
      mine.save({ blocks: [], row_overrides: [{ subject, hidden: true }, { subject, form: "card" }] } as unknown as HomeLayout, active, now),
      { code: "actions.input_invalid" },
    );
  } finally { close(); }
});

test("HOME-CUT2 custom page block assets isolate per actor (C-11), sync per actor (C-12), and render in strict sandboxed srcdoc (C-05/C-10)", async () => {
  const { first, close } = databases();
  try {
    first.db.exec(HOME_CUSTOM_PAGES_SCHEMA_SQL);
    const alice = createHomeCustomPages(first.db, { actor_id: "alice" });
    const bob = createHomeCustomPages(first.db, { actor_id: "bob" });
    const saved = await alice.save({
      asset_id: "board-1",
      title: "Sprint Board",
      html: '<div id="app">Hello</div><iframe src="https://evil.example"></iframe><script>alert(1)</script>',
      css: "#app { color: var(--ink); }",
      js: 'window.molisCustomBlock.onRefresh(() => {});',
    }, active, now);
    assert.equal(saved.asset_id, "board-1");
    assert.equal(bob.read("board-1"), null, "C-11: another actor in the same project cannot read alice's custom block");
    assert.equal(alice.list().length, 1);

    const db = first.db as unknown as ReplicaDatabase;
    const key = JSON.stringify(["project-a", HOME_CUSTOM_PAGES_JOURNAL, "project-a"]);
    const aliceSync = homeCustomPageOwner(db, "project-a", "alice");
    const bobSync = homeCustomPageOwner(db, "project-a", "bob");
    assert.deepEqual(aliceSync.read(), [saved]);
    assert.equal(bobSync.read(), null);
    const remote: HomeCustomPageAsset[] = [{ ...saved, title: "Updated Board", updated_at: "2026-12-06T02:00:00.000Z" }];
    aliceSync.apply(key, remote);
    assert.equal(alice.read("board-1")?.title, "Updated Board");
    assert.equal(bob.read("board-1"), null);

    // C-05/C-10 srcdoc isolation: strips forbidden inline script/iframe tags from HTML body, enforces hash-only script-src without unsafe-eval/unsafe-inline, and exposes zero 4800px cap.
    const doc = await buildCustomPageBlockSrcdoc({ asset: saved, origin: "http://127.0.0.1:4310", challenge: "ch-1" });
    assert.doesNotMatch(doc.csp, /unsafe-inline|unsafe-eval/u);
    assert.match(doc.csp, /default-src 'none'/u);
    assert.match(doc.csp, /connect-src 'none'/u);
    assert.doesNotMatch(doc.html, /evil\.example/u, "forbidden nested iframe stripped from data HTML");
    assert.doesNotMatch(doc.html, /alert\(1\)/u, "inline script stripped from data HTML");
    assert.match(doc.html, /molisCustomBlock/u);
    assert.doesNotMatch(doc.html, /4800/u, "no 4800px height cap in custom page block bridge");
    await alice.remove("board-1", active);
    assert.equal(alice.read("board-1"), null);
  } finally { close(); }
});
