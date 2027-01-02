import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { LocalProjectDatabase, pluginPagesFor } from "@molis-ai/molis-work-app-local-host/testing";
import { defineSubjectContextAction, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { portableConfigProblem } from "@molis-ai/molis-work-sync-journal";
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { SURFACES_PROVIDER_ID, type HomeLayout, type HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import {
  createHomeLayouts, HOME_LAYOUT_JOURNAL, HOME_PIECES_JOURNAL, HOME_PIECE_MAX_BYTES, homePiecesOwner, homeLayoutOwner, homeLayoutRowOverridesAsCorrections,
} from "@molis-ai/molis-work-service-surfaces";
import { homeUsages } from "../apps/local-host/dist/surface-home-usages.js";
import { todoActions } from "@molis-ai/molis-work-plugin-todo";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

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

/** The arrangement without the name of the change that made it. */
const arrangedAs = ({ change_id: _change, ...state }: HomeLayoutState) => state;

test("HOME-L1 a saved layout is in effect at once; undo goes back one step and again comes forward; 恢复默认 is the default and can be undone once", async () => {
  const { first, other, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    assert.deepEqual(mine.read(), { layout: null, can_undo: false });
    assert.deepEqual(arrangedAs(await mine.undo(active, now)), { layout: null, can_undo: false }, "with nothing to go back to an undo changes nothing");
    assert.deepEqual(arrangedAs(await mine.save({ layout: arranged }, active, now)), { layout: arranged, can_undo: true });
    assert.deepEqual(arrangedAs(await mine.save({ layout: moved }, active, now)), { layout: moved, can_undo: true });
    assert.deepEqual(arrangedAs(await mine.undo(active, now)), { layout: arranged, can_undo: true }, "undo is the arrangement before the last change");
    assert.deepEqual(arrangedAs(await mine.undo(active, now)), { layout: moved, can_undo: true }, "pressed again it comes forward to where it was");
    assert.deepEqual(arrangedAs(await mine.reset(active, now)), { layout: null, can_undo: true });
    assert.deepEqual(arrangedAs(await mine.undo(active, now)), { layout: moved, can_undo: true }, "恢复默认 can itself be undone");

    // Named by its change, only that one is taken back.
    const { change_id } = await mine.save({ layout: arranged }, active, now);
    await mine.save({ layout: { blocks: [] } }, active, now);
    await assert.rejects(mine.undo(active, now, { change_id }), { code: "surfaces.layout_changed" });
    const last = await mine.reset(active, now);
    assert.deepEqual((await mine.undo(active, now, { change_id: last.change_id })).layout, { blocks: [] });
    assert.equal((await mine.save({ layout: { blocks: [] } }, active, now)).change_id, undefined, "nothing changed, nothing to take back");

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

test("Home preserves the last distinct layout on repeated requests through the page route", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Layout retry");
  await f.host.withProject(project.reference, () => undefined);
  const change = async (request: { change: "save"; layout: HomeLayout } | { change: "undo" | "reset" }) => {
    const response = await f.request("/projects/" + project.project_id + "/api/host/surface-home", { method: "POST", body: { layout: request } });
    const value = await response.json() as HomeLayoutState;
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  };
  await t.test("a new project has no layout to undo", async () => {
    assert.deepEqual(await change({ change: "reset" }), { layout: null, can_undo: false });
  });
  await t.test("retrying a save keeps the previous layout", async () => {
    await change({ change: "save", layout: arranged });
    await change({ change: "save", layout: moved });
    await change({ change: "save", layout: moved });
    assert.deepEqual((await change({ change: "undo" })).layout, arranged);
  });
  await t.test("retrying a reset still lets the user undo and redo it", async () => {
    await change({ change: "save", layout: arranged });
    await change({ change: "reset" });
    await change({ change: "reset" });
    assert.deepEqual((await change({ change: "undo" })).layout, arranged);
    assert.deepEqual((await change({ change: "undo" })).layout, null);
  });
});

test("a kept card runs only the action the person previewed, even when a piece id is used again", { timeout: 60_000 }, async t => {
  const home = await openTestHome(t), project = await home.createProject("Card", [builtinPluginUuid("todo")]);
  const client = home.host.actionClient(project.reference), me = await home.host.localPersonContext(project.reference);
  const capability_id = todoActions.create.capability_id;
  const provider_id = (await client.discover(me)).find(view => view.capability_id === capability_id)!.provider.provider_id;
  const path = "/projects/" + project.project_id + "/api/host/surface-home", where = { piece_id: "tasks", place: 0 };
  const save = (title: string) => home.web.post(path, { layout: { change: "save", layout: { blocks: [{ id: "my-card", kind: "piece", piece_id: where.piece_id }] },
    pieces: [{ piece_id: where.piece_id, content: { kind: "card", items: [
      { kind: "action", title: "Add", summary: "", reference: { provider_id, capability_id }, input: { title } },
    ] } }] } });
  const prepare = () => home.web.post<{ preview: string }>(path, { prepare: where });
  const titles = async () => (await typedActionClient(client).invoke(me, todoActions.list, { view: "all" })).items.map((item: { title: string }) => item.title);
  await save("Check the venue");
  const before = await prepare();
  // A piece stays immutable while it exists. Two distinct layouts can release it from both the page and its one undo step.
  await home.web.post(path, { layout: { change: "save", layout: { blocks: [] } } });
  await home.web.post(path, { layout: { change: "reset" } });
  await save("Check the date");
  await assert.rejects(home.web.post(path, { run: { ...where, preview: before.preview } }), { code: "actions.provider_changed" });
  await assert.rejects(home.web.post(path, { run: where }), { code: "actions.provider_changed" });
  assert.deepEqual(await titles(), []);
  const after = await prepare();
  assert.notEqual(after.preview, before.preview);
  await home.web.post(path, { run: { ...where, preview: after.preview } });
  assert.deepEqual(await titles(), ["Check the date"]);

  // Two windows keep different cards. A successful reply must mean the card is still on the page.
  const keep = (block_id: string) => home.host.surfaceHome(project.reference, {
    kind: "keep", block_id, name: block_id, content: { kind: "card", items: [
      { kind: "action", title: "Add", summary: "", reference: { provider_id, capability_id }, input: { title: block_id } },
    ] },
  }, "", new AbortController().signal, value => assert.deepEqual(value, { block_id }));
  const ids = ["first", "second"];
  const results = await Promise.allSettled(ids.map(keep));
  for (const [i, result] of results.entries()) {
    if (result.status === "fulfilled") assert.ok(result.value);
    else {
      assert.equal(result.reason.code, "actions.conflict");
      assert.ok(await keep(ids[i]!));
    }
  }
  const read = await home.web.post<HomeLayoutState>(path, { layout: { change: "read" } });
  assert.deepEqual(read.layout?.blocks.filter(block => block.kind === "piece").map(block => block.id).sort(), ["first", "my-card", "second"]);
  assert.deepEqual(await titles(), ["Check the date"]);
});

test("a queued save uses the layout at submission", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    const input = structuredClone(arranged);
    const ready = Promise.withResolvers<void>();
    const saved = mine.save({ layout: input }, { ...active, beforeEffect: () => ready.promise }, now);
    input.blocks.splice(0, 1);
    ready.resolve();
    assert.deepEqual((await saved).layout, arranged);
  } finally { close(); }
});

test("Home rechecks authority after reading the clock", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    await mine.save({ layout: arranged }, active, now);
    let authorized = true;
    await assert.rejects(mine.save({ layout: moved }, { ...active, current: () => { if (!authorized) throw new Error("revoked"); } },
      () => { authorized = false; return now(); }), { message: "revoked" });
    assert.deepEqual(mine.read().layout, arranged);
  } finally { close(); }
});

test("invalid replacement pieces leave the person's existing custom page and layout intact", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    const layout: HomeLayout = { blocks: [{ id: "map", kind: "piece", piece_id: "x" }] };
    const piece = { piece_id: "x", content: { kind: "page" as const, html: "<p>One</p>", css: "", js: "", asked: "Notes" } };
    const input = structuredClone(piece), ready = Promise.withResolvers<void>();
    const saved = mine.save({ layout, pieces: [input] }, { ...active, beforeEffect: () => ready.promise }, now);
    input.content.html = "<p>Two</p>";
    ready.resolve();
    const before = await saved;
    const more: HomeLayout = { blocks: [...layout.blocks, { id: "second", kind: "piece", piece_id: "y" }] };
    const repeated = { ...piece, piece_id: "y" };
    await assert.rejects(mine.save({ layout: more, pieces: [repeated, repeated] }, active, now), { code: "actions.input_invalid" });
    // An unchanged layout does not make an unrelated or duplicated attachment valid.
    for (const pieces of [[repeated], [piece, piece]]) {
      await assert.rejects(mine.save({ layout, pieces }, active, now), { code: "actions.input_invalid" });
    }
    assert.deepEqual(mine.read(), before);
    assert.deepEqual((await mine.undo(active, now)).layout, null);
    assert.deepEqual((await mine.undo(active, now)).layout, layout);
    const owner = homePiecesOwner(first.db as unknown as ReplicaDatabase, "project-a", "first", { accepts: () => false, again: () => assert.fail() });
    assert.throws(() => owner.apply(JSON.stringify(["project-a", HOME_PIECES_JOURNAL, "x"]), { content: {}, created_at: now() }), { code: "actions.input_invalid" });
    assert.deepEqual(mine.pieces(), [{ ...piece, created_at: now() }]);
    assert.deepEqual(mine.read(), before);
  } finally { close(); }
});

test("a layout received before its contents takes the missing item without losing the previous layout", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    const layout: HomeLayout = { blocks: [{ id: "map", kind: "piece", piece_id: "x" }] };
    const piece = { piece_id: "x", content: { kind: "page" as const, html: "<p>Here</p>", css: "", js: "", asked: "Map" } };
    const owner = homeLayoutOwner(first.db as unknown as ReplicaDatabase, "project-a", "first");
    owner.apply(JSON.stringify(["project-a", HOME_LAYOUT_JOURNAL]), { layout, previous: { layout: arranged }, updated_at: now() });
    assert.equal(mine.piece("x"), null);
    await mine.save({ layout, pieces: [piece] }, active, now);
    assert.deepEqual(mine.piece("x"), { ...piece, created_at: now() });
    assert.deepEqual((await mine.undo(active, now)).layout, arranged);
    assert.deepEqual((await mine.undo(active, now)).layout, layout);
  } finally { close(); }
});

test("queued Home corrections apply to the submitted row and unrelated resets preserve undo", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    const subject = { kind: "note", id: "one" };
    const ready = Promise.withResolvers<void>();
    const saved = mine.correct({ slot: { kind: "home" }, correction: "remove", subject }, { ...active, beforeEffect: () => ready.promise }, now);
    subject.id = "two";
    ready.resolve();
    assert.deepEqual((await saved).layout?.row_overrides, [{ subject: { kind: "note", id: "one" }, hidden: true }]);
    await mine.correct({ slot: { kind: "home" }, correction: "reset", subject }, active, now);
    assert.equal((await mine.undo(active, now)).layout, null);
  } finally { close(); }
});

test("a custom page cannot be written after the last authority check", async () => {
  const { first, close } = databases();
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" });
    const controller = new AbortController();
    await assert.rejects(mine.save({
      layout: { blocks: [{ id: "notes", kind: "piece", piece_id: "page" }] },
      pieces: [{ piece_id: "page", content: { kind: "page", html: "<p>Sample</p>", css: "", js: "", asked: "Notes" } }],
    }, { ...active, current: () => controller.signal.throwIfAborted() }, () => { controller.abort(); return now(); }), { name: "AbortError" });
    assert.equal(mine.piece("page"), null);
    assert.deepEqual(mine.read(), { layout: null, can_undo: false });
  } finally { close(); }
});

const drawingSave = (id: string) => ({
  layout: { blocks: [{ id: "event", kind: "piece" as const, piece_id: id }] },
  pieces: [{ piece_id: id, content: { kind: "page" as const, asked: id, html: "<p>" + id + "</p>", css: "", js: "" } }],
});
const replacing = { block_id: "event", piece_id: "Saturday" };

for (const removed of [false, true]) test("a delayed drawing cannot replace a " + (removed ? "removed" : "changed") + " block or take its undo", async () => {
  const { first, close } = databases();
  try {
    const home = createHomeLayouts(first.db, { actor_id: "first" });
    const starting = drawingSave("Saturday"), latest = removed ? { layout: { blocks: [] } } : drawingSave("Sunday");
    await home.save(starting, active, now);
    const writing = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const pending = home.save({ ...drawingSave("Large"), replacing }, {
      ...active, beforeEffect: () => { writing.resolve(); return resume.promise; },
    }, now);
    await writing.promise;
    await home.save(latest, active, now);
    resume.resolve();
    await assert.rejects(pending, { code: "actions.subject_changed" });
    assert.deepEqual(home.read().layout, latest.layout);
    assert.equal(home.piece("Large"), null);
    assert.deepEqual((await home.undo(active, now)).layout, starting.layout);
  } finally { close(); }
});

test("a generated block is applied to the current order and title through the real home route", { timeout: 60_000 }, async t => {
  const f = await serveHomeRuntime(t);
  const project = await f.project("Countdown");
  await f.host.withProject(project.reference, () => undefined);
  const change = async (request: object) => f.request("/projects/" + project.project_id + "/api/host/surface-home", {
    method: "POST", body: { layout: { change: "save", ...request } },
  });
  const initial = drawingSave("Saturday");
  const newer = { blocks: [{ id: "text", kind: "text", body: "My note" }, { ...initial.layout.blocks[0], name: "Trip" }] };
  assert.equal((await change(initial)).status, 200);
  assert.equal((await change({ layout: newer })).status, 200);
  const update = await change({ ...drawingSave("Large"), replacing });
  assert.equal(update.status, 200);
  const result = await update.json() as HomeLayoutState;
  assert.deepEqual(result.layout?.blocks, [newer.blocks[0], { ...newer.blocks[1], piece_id: "Large" }]);
  const stale = await change({ ...drawingSave("Old"), replacing });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json() as { code?: string }).code, "actions.subject_changed");
});

test("a drawing cannot restore a title the person removed during generation", async () => {
  const { first, close } = databases();
  try {
    const home = createHomeLayouts(first.db, { actor_id: "first" });
    const titled = drawingSave("Saturday"), result = drawingSave("Large");
    for (const input of [titled, result]) Object.assign(input.layout.blocks[0]!, { name: "Old title" });
    await home.save(titled, active, now);
    await home.save({ layout: drawingSave("Saturday").layout }, active, now);
    const updated = await home.save({ ...result, replacing }, active, now);
    assert.equal(updated.layout?.blocks[0]?.name, undefined);
    assert.deepEqual(updated.layout, drawingSave("Large").layout);
  } finally { close(); }
});

test("a retry that includes manual edits and a drawing can only save the layout just reviewed", async () => {
  const { first, close } = databases();
  try {
    const home = createHomeLayouts(first.db, { actor_id: "first" });
    const initial = drawingSave("Saturday");
    await home.save(initial, active, now);
    const latest = home.read().layout, large = drawingSave("Large");
    const retry = { ...large, reviewed_layout: latest, layout: { blocks: [...large.layout.blocks, { id: "note", kind: "text" as const, body: "Keep my words" }] } };
    const waiting = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const pending = home.save(retry, {
      ...active, beforeEffect: () => { waiting.resolve(); return resume.promise; },
    }, now);
    await waiting.promise;
    const sunday = drawingSave("Sunday");
    await home.save(sunday, active, now);
    resume.resolve();
    await assert.rejects(pending, { code: "actions.conflict" });
    assert.deepEqual(home.read().layout, sunday.layout);
    assert.equal(home.piece("Large"), null);
    assert.deepEqual((await home.undo(active, now)).layout, initial.layout);
    assert.deepEqual((await home.save(retry, active, now)).layout, retry.layout);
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

test("HOME-USES a card kept on the home names whose figure, action or object it has, taken off or hidden included; one action is found on the card alone", async () => {
  const { first, close } = databases(), home = mkdtempSync(join(tmpdir(), "home-usages-"));
  try {
    const mine = createHomeLayouts(first.db, { actor_id: "first" }), plugin_id = "a7d1c0de-0000-4000-8000-000000000001", other = "a7d1c0de-0000-4000-8000-000000000002";
    const manifest = { plugin_uuid: plugin_id, name: "报销", actions: [defineSubjectContextAction("receipts.claim.read", "claim", "报销单", [])], ui: { views: [{ view_id: "month", title: "本月", slot: "home" }] },
      presentation: { objects: [{ kind: "receipt", fields: [] }], overview: { capability_id: "receipts.overview" }, blocks: [{ id: "total", title: { literal: "合计" }, gives: "figure", capability_id: "receipts.total" }] } } as unknown as PluginManifest;
    const card = { piece_id: "card-1", content: { kind: "card" as const, items: [
      { kind: "action" as const, title: "记一笔", summary: "", reference: { capability_id: "receipts.add", provider_id: plugin_id }, input: {} },
      { kind: "figure" as const, plugin_id, block_id: "total", off: true as const }, { kind: "object" as const, subject: { kind: "receipt", id: "r1" } }, { kind: "figure" as const, plugin_id: other, block_id: "total" },
      // Read for others, with nothing said of how it looks.
      { kind: "object" as const, subject: { kind: "claim", id: "c1" } }, { kind: "object" as const, subject: { kind: "elsewhere", id: "e1" } } ] } };
    await mine.save({ layout: { blocks: [{ id: "kept", kind: "piece", piece_id: "card-1" }, { id: "drawn", kind: "view", plugin_id, view_id: "month" }, { id: "sum", hidden: true, kind: "figure", plugin_id, block_id: "total" }, { id: "else", kind: "plugin", plugin_id: other }] }, pieces: [card] }, active, now);
    const asked = (input: Parameters<typeof homeUsages>[0], on = true, known = true) => homeUsages(input, mine, known ? { manifest, home, on } : undefined, "zh")
      .map(({ usage_id, enabled, uses }) => [usage_id, enabled, ...(uses ?? []).map(({ kind, id }) => `${kind} ${id}`)]);
    const placed = [["kept:0", true, "action receipts.add"], ["kept:1", false, "block total"], ["kept:2", true, "object receipt"], ["kept:4", true, "object claim"], ["drawn", true, "view month"], ["sum", false, "block total"]];
    assert.deepEqual(asked({ plugin_id }), [...placed, ["plugin:" + plugin_id, true]]);
    assert.deepEqual(asked({ plugin_id }, false), placed, "where it is off its own block does not stand by itself");
    assert.deepEqual(asked({ plugin_id }, false, false).map(([id]) => id), ["kept:0", "kept:1", "drawn", "sum"], "with the plugin gone, what was placed still names it");
    assert.deepEqual(asked({ action: { capability_id: "receipts.add" } }), [["kept:0", true, "action receipts.add"]]);
    assert.deepEqual(homeUsages({ plugin_id }, mine, { manifest, home, on: true }, "zh").map(usage => usage.title.match(/「(.+)」/u)?.[1]), ["记一笔", "合计", "报销", "报销", "本月", "合计", "报销"]);
  } finally { close(); rmSync(home, { recursive: true, force: true }); }
});
