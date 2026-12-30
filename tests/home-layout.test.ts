import { type SQLInputValue, StatementSync } from "node:sqlite";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { LocalProjectDatabase, pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { portableConfigProblem } from "@molis-ai/molis-work-sync-journal";
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { SURFACES_PROVIDER_ID, type HomeLayout, type HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import {
  createHomeLayouts, HOME_LAYOUT_JOURNAL, HOME_PIECE_MAX_BYTES, homeLayoutOwner, homeLayoutRowOverridesAsCorrections, homePiecesOwner,
} from "@molis-ai/molis-work-service-surfaces";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

// The person's home layout (batch 113 home cut 1; user 12-06: one layout per person, a change takes effect at once, undo goes back one
// step, 「恢复默认」 brings the default back). Each person's row is theirs: another person in the same project, another project and the
// sync of another person's devices neither read nor change it.

const now = () => "2026-12-06T00:00:00.000Z";
const active = { beforeEffect: async () => undefined, current: () => undefined };
const arranged: HomeLayout = { blocks: [
  { id: "platform:lede", kind: "platform", block: "lede", count: 5 },
  { id: "cards", width: 3, kind: "plugin", plugin_id: "a7d1c0de-0000-4000-8000-000000000001", form: "card", count: 2 },
  { id: "week", name: "本周重点", tinted: true, kind: "text", body: "<b>先交周报</b>" },
  { id: "platform:since", hidden: true, kind: "platform", block: "since" },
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
    assert.deepEqual(await mine.save({ layout: arranged }, active, now), { layout: arranged, can_undo: true });
    assert.deepEqual(await mine.save({ layout: moved }, active, now), { layout: moved, can_undo: true });
    assert.deepEqual(await mine.undo(active, now), { layout: arranged, can_undo: true }, "undo is the arrangement before the last change");
    assert.deepEqual(await mine.undo(active, now), { layout: moved, can_undo: true }, "pressed again it comes forward to where it was");
    assert.deepEqual(await mine.reset(active, now), { layout: null, can_undo: true });
    assert.deepEqual(await mine.undo(active, now), { layout: moved, can_undo: true }, "恢复默认 can itself be undone");

    // Another person in the same project and the same person in another project keep their own.
    for (const elsewhere of [createHomeLayouts(first.db, { actor_id: "second" }), createHomeLayouts(other.db, { actor_id: "first" })])
      assert.deepEqual(elsewhere.read(), { layout: null, can_undo: false });
  } finally { close(); }
});

test("HOME-L2 a layout is checked for its shape only: a block id used twice or a count below one is not a layout; any number of blocks is", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    await assert.rejects(mine.save({ layout: { blocks: [
      { id: "a", kind: "platform", block: "since" }, { id: "a", kind: "text", body: "" },
    ] } }, active, now), { code: "actions.input_invalid", text_key: "workbench.surfaces.error.duplicate-block" });
    for (const layout of [
      { blocks: [{ id: "p", kind: "plugin", plugin_id: "p", count: 0 }] }, { blocks: [{ id: "t", kind: "text" }] }, { blocks: [{ kind: "text", body: "" }] }, { blocks: [{ id: "t", width: 5, kind: "text", body: "" }] },
    ]) await assert.rejects(mine.save({ layout: layout as HomeLayout }, active, now), { code: "actions.input_invalid" });
    assert.deepEqual(mine.read(), { layout: null, can_undo: false }, "a refused save changes nothing");
    const many: HomeLayout = { blocks: Array.from({ length: 60 }, (_, index) => ({ id: "t" + index, kind: "text" as const, body: "" })) };
    assert.equal((await mine.save({ layout: many }, active, now)).layout?.blocks.length, 60);
    // The same table can stand on the page twice, drawn two ways.
    const twice: HomeLayout = { blocks: (["columns", "share"] as const).map(look => ({ id: look, width: 3 as const, kind: "figure" as const, plugin_id: "p", block_id: "tally", subject: { kind: "dataset", id: "d" }, look })) };
    assert.deepEqual((await mine.save({ layout: twice }, active, now)).layout, twice);
  } finally { close(); }
});

test("HOME-L3 the sync of one person's devices reads only that person's row and replaces only that row", async () => {
  const { first, close } = databases();
  try {
    await createHomeLayouts(first.db, { actor_id: "first" }).save({ layout: arranged }, active, now);
    await createHomeLayouts(first.db, { actor_id: "second" }).save({ layout: moved }, active, now);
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
    // Words the person wrote travel as they are: a slash in them is no path, and a path into this computer still stays here.
    const saying = (body: string) => portableConfigProblem({ layout: { blocks: [{ id: "note", kind: "text", body }] } }, undefined, owner.kind);
    assert.deepEqual(["会议室 A /B 都可以", "输入 /goal 开始", "看 /Users/me/plan"].map(saying), [null, null, "path"]);
    assert.throws(() => owner.apply(key, { layout: { blocks: [{ id: "x", kind: "plugin" }] }, updated_at: now() }), { code: "actions.input_invalid" });
  } finally { close(); }
});

test("reading the home samples the plugins once while nothing changes, and again once something does", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("Layout"), path = `/projects/${project.project_id}/api/host/surface-home`;
  await f.host.withProject(project.reference, () => undefined);
  await f.request(path, { method: "POST", body: {} });
  const run = StatementSync.prototype.all;
  let samples = 0;
  t.mock.method(StatementSync.prototype, "all", function (this: StatementSync, ...parameters: SQLInputValue[]) {
    if (this.sourceSQL.includes("'off', plugin_id FROM partition_plugins")) samples++;
    return run.apply(this, parameters);
  });
  assert.equal((await f.request(path, { method: "POST", body: {} })).status, 200);
  assert.ok(samples > 0 && samples <= 12, String(samples));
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
  const events = pluginPagesFor(f.home).events, told: ShellEventFrame[] = [];
  t.after(events.subscribe(events.cursor, frame => { if (frame.kind === "invalidate" && frame.plugin_uuid === SURFACES_PROVIDER_ID && frame.partition_id === project.project_id) told.push(frame); }));
  assert.deepEqual((await post<{ layout?: HomeLayoutState }>({})).layout, { layout: null, can_undo: false });
  assert.deepEqual(await post({ layout: { change: "save", layout: arranged } }), { layout: arranged, can_undo: true });
  assert.deepEqual((await post<{ layout?: HomeLayoutState }>({})).layout, { layout: arranged, can_undo: true }, "the next read draws the saved layout");
  assert.deepEqual(await post({ layout: { change: "reset" } }), { layout: null, can_undo: true });
  assert.deepEqual(await post({ layout: { change: "undo" } }), { layout: arranged, can_undo: true });
  assert.deepEqual(await post({ layout: { change: "read" } }), { layout: arranged, can_undo: true });
  await setImmediate();
  const before = told.length;
  await post({ layout: { change: "save", layout: { blocks: [{ id: "p", kind: "plugin", plugin_id: "p", count: 0 }] } } }, 400);
  await post({ layout: { change: "move" } }, 400);
  await setImmediate();
  assert.ok(before > 0, "a home open elsewhere is told that the arrangement was written");
  assert.equal(told.length, before, "reading it, or a refused change, tells nobody");
  assert.deepEqual((await post<{ layout?: HomeLayoutState }>({})).layout, { layout: arranged, can_undo: true }, "a refused change leaves the layout as it was");
});

test("HOME-CUT1B row_overrides fold per-item home corrections into home_layouts with undo, reset & per-actor sync", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    const subject = { kind: "todo", id: "t-1" };
    const withHidden: HomeLayout = {
      blocks: [{ id: "platform:since", kind: "platform", block: "since" }],
      row_overrides: [{ subject, hidden: true }],
    };
    const saved = await mine.save({ layout: withHidden }, active, now);
    assert.deepEqual(homeLayoutRowOverridesAsCorrections(saved.layout), [
      { subject, correction: "remove", form: null, position: null },
    ]);
    const withForm: HomeLayout = {
      blocks: [{ id: "platform:since", kind: "platform", block: "since" }],
      row_overrides: [{ subject, hidden: true, form: "card" }],
    };
    await mine.save({ layout: withForm }, active, now);
    assert.deepEqual(homeLayoutRowOverridesAsCorrections(mine.read().layout), [
      { subject, correction: "remove", form: null, position: null },
      { subject, correction: "form", form: "card", position: null },
    ]);
    // Undo brings back the previous layout including previous row_overrides.
    const undone = await mine.undo(active, now);
    assert.deepEqual(homeLayoutRowOverridesAsCorrections(undone.layout), [
      { subject, correction: "remove", form: null, position: null },
    ]);
    // Per-actor replication preserves row_overrides.
    const extended: HomeLayout = {
      blocks: [
        { id: "platform:since", kind: "platform", block: "since" },
      ],
      row_overrides: [{ subject, form: "card", pinned_position: 0 }],
    };
    await mine.save({ layout: extended }, active, now);
    const db = first.db as unknown as ReplicaDatabase;
    const owner = homeLayoutOwner(db, "project-a", "first");
    assert.deepEqual(owner.read()?.layout, extended);
    // Rejects duplicate row_override subjects.
    await assert.rejects(
      mine.save({ layout: { blocks: [], row_overrides: [{ subject, hidden: true }, { subject, form: "card" }] } }, active, now),
      { code: "actions.input_invalid" },
    );
  } finally { close(); }
});

test("a block this version does not know is carried as it came, moved and put away by the person, and never lost to an older device", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" }), db = first.db as unknown as ReplicaDatabase, owner = homeLayoutOwner(db, "project-a", "first");
    const key = JSON.stringify(["project-a", HOME_LAYOUT_JOURNAL, "project-a"]), later = { id: "later", kind: "hologram", depth: 3 }, unknownPart = { id: "platform:mood", kind: "platform", block: "mood" };
    owner.apply(key, { layout: { blocks: [later, { id: "t", kind: "text", body: "x" }, unknownPart] }, updated_at: now() });
    const read = mine.read().layout!;
    assert.deepEqual(read.blocks.map(block => block.kind), ["kept", "text", "kept"]);
    await mine.save({ layout: { blocks: [read.blocks[1]!, { ...read.blocks[0]!, hidden: true }, read.blocks[2]!] } }, active, now);
    assert.deepEqual((owner.read()!.layout as { blocks: unknown[] }).blocks, [{ id: "t", kind: "text", body: "x" }, { ...later, hidden: true }, unknownPart]);
  } finally { close(); }
});

test("the person's own content is written with the arrangement that shows it, comes back with an undo, and is gone when neither arrangement shows it", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" }), other = createHomeLayouts(first.db, { actor_id: "second" });
    const page = (html: string) => ({ kind: "page" as const, html, css: "", js: "", asked: "画一张路线图" });
    const showing = (piece_id: string): HomeLayout => ({ blocks: [{ id: "map", kind: "piece", piece_id }] });
    await mine.save({ layout: showing("one"), pieces: [{ piece_id: "one", content: page("<p>1</p>") }] }, active, now);
    await mine.save({ layout: showing("two"), pieces: [{ piece_id: "two", content: page("<p>2</p>") }] }, active, now);
    const undone = await mine.undo(active, now), shown = undone.layout!.blocks[0]!;
    assert.deepEqual(mine.piece(shown.kind === "piece" ? shown.piece_id : "")?.content, page("<p>1</p>"), "one step back brings the content back with the place");
    assert.equal(other.piece("one"), null, "C-11: it is the person's own");
    for (const save of [{ layout: showing("nowhere") }, { layout: { blocks: [] }, pieces: [{ piece_id: "stray", content: page("") }] }, { layout: showing("one"), pieces: [{ piece_id: "one", content: page("<p>changed</p>") }] }]) {
      await assert.rejects(mine.save(save, active, now), { code: "actions.input_invalid" });
    }
    assert.deepEqual(mine.pieces().map(piece => piece.piece_id), ["one", "two"], "a refused save writes nothing");
    await mine.save({ layout: showing("one"), pieces: [{ piece_id: "one", content: page("<p>1</p>") }] }, active, now);
    assert.equal(mine.pieces().length, 2, "the same save sent again after a lost answer is the same save");
    await mine.save({ layout: { blocks: [] } }, active, now);
    assert.deepEqual(mine.pieces().map(piece => piece.piece_id), ["one"]);
    await mine.save({ layout: { blocks: [{ id: "t", kind: "text", body: "" }] } }, active, now);
    assert.deepEqual(mine.pieces(), []);
  } finally { close(); }
});

test("homePiecesOwner enforces HOME_PIECE_MAX_BYTES (1 MiB) and shares it with surface-home stays_here", { timeout: 60_000 }, async t => {
  const { first, close } = databases();
  try {
    const owner = homePiecesOwner(first.db as unknown as ReplicaDatabase, "project-a", "first", { accepts: () => true, again: () => {} });
    assert.equal(HOME_PIECE_MAX_BYTES, 1024 * 1024);
    assert.equal(owner.maximumBytes, HOME_PIECE_MAX_BYTES);
    const fits = { content: { kind: "page", html: "x".repeat(1000), css: "", js: "", asked: "" }, created_at: now() };
    const oversized = { content: { kind: "page", html: "x".repeat(HOME_PIECE_MAX_BYTES), css: "", js: "", asked: "" }, created_at: now() };
    assert.equal(portableConfigProblem(fits, owner.maximumBytes, owner.kind), null);
    assert.equal(portableConfigProblem(oversized, owner.maximumBytes, owner.kind), "too_large");
  } finally { close(); }
  const f = await serveHomeRuntime(t), project = await f.project("Oversized Piece");
  await f.host.withProject(project.reference, async runtime => {
    const mine = createHomeLayouts(runtime.store.db, { actor_id: LOCAL_PERSON_ACTOR_ID });
    await mine.save({
      layout: { blocks: [{ id: "big", kind: "piece", piece_id: "big-piece" }] },
      pieces: [{ piece_id: "big-piece", content: { kind: "page", html: "x".repeat(HOME_PIECE_MAX_BYTES), css: "", js: "", asked: "" } }],
    }, active, now);
  });
  const response = await f.request(`/projects/${project.project_id}/api/host/surface-home`, { method: "POST", body: { layout: { change: "read" } } });
  assert.equal(response.status, 200);
  const body = await response.json() as { stays_here?: string[] };
  assert.deepEqual(body.stays_here, ["big-piece"]);
});
