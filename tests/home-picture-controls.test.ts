import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { HomePiece, HomePictureKept } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { homeController } from "./fixtures/home-controller.js";

const note = "New  caption  説明";
const asset = (name: string) => ({ asset: name, media_type: "image/png" });
const piece = (id: string, source = id): HomePiece => ({
  piece_id: id, created_at: "2026-12-27T08:00:00.000Z",
  content: { kind: "picture", ...asset(source), pixel_width: 60, pixel_height: 30, alt: "Original " + id },
});

async function pictures(t: TestContext, locale = "en") {
  const view = await homeController(t, locale, { blocks: [
    { kind: "piece", id: "first", piece_id: "original" }, { kind: "piece", id: "second", piece_id: "other" },
  ] }, [piece("original"), piece("other"), piece("remote"), piece("reworded", "original")]);
  const first = Promise.withResolvers<HomePictureKept>(), uploads = new Map<string, AbortSignal>();
  view.source.keep = async (file, signal) => {
    uploads.set(file.name, signal);
    return file.name === "A.png" ? first.promise : asset(file.name);
  };
  async function select(name?: string, id = "first") {
    view.click("own:replace:" + id); view.file(name); await setImmediate();
  }
  async function finishFirst(error?: Error) {
    if (error) first.reject(error); else first.resolve(asset("A.png"));
    await setImmediate();
  }
  return { ...view, finishFirst, uploads, select };
}

for (const change of ["removed", "replaced", "hidden", "replaced during Done", "reworded on refresh"]) test("a caption in progress when the picture is " + change, async t => {
  const view = await pictures(t);
  const hidden = change === "hidden", removed = change === "removed", refresh = change === "reworded on refresh";
  const remote = { kind: "piece" as const, id: "first", piece_id: hidden ? "original" : refresh ? "reworded" : "remote", ...(hidden ? { hidden: true as const } : {}) };
  view.caption("first", note, true);
  view.away({ blocks: removed ? [] : [remote] });
  if (refresh) await view.refresh();
  else {
    view.invalidate();
    if (change !== "replaced during Done") await setImmediate();
  }
  assert.equal(view.focused(), note);
  view.pressDone(); view.click("layout:done"); await setImmediate();
  if (!removed) assert.equal(view.picture("first").alt, "Original " + remote.piece_id);
  assert.deepEqual(view.calls, refresh ? [] : ["read"]);
  assert.ok(view.html().includes(note));
  if (hidden) {
    view.click("layout:retry"); await setImmediate();
    assert.equal(view.block("first")?.hidden, true);
    assert.deepEqual(view.picture("first"), { asset: "original", alt: note });
  } else {
    view.click("layout:save-new"); await setImmediate();
    assert.deepEqual(view.block("first"), removed ? undefined : remote);
    assert.deepEqual(view.saved().map(b => b.body), [note]);
  }
  assert.deepEqual(view.calls, refresh ? ["read", "save"] : ["read", "read", "save"]);
});

for (const [failed, current, copy] of [
  ["title", "original", false], ["caption", "original", false], ["caption", "reworded", true], ["replacement", "original", true],
] as const) test("abandoning a failed " + failed + " keeps only the new caption on rereading the " + current + " picture", async t => {
  const view = await pictures(t);
  view.source.save = async () => { throw new Error("Offline"); };
  if (failed === "replacement") await view.select("B.png");
  else { view.write("first", "discarded", { title: failed === "title", caption: failed === "caption" }); await setImmediate(); }
  view.source.save = async () => {};
  if (current !== "original") view.away({ blocks: [{ kind: "piece", id: "first", piece_id: current }] });
  view.click("layout:abandon");
  view.caption("first", note, true); await setImmediate();
  assert.ok(view.html().includes(note) && !view.html().includes("discarded"));
  assert.deepEqual(view.calls, ["save", "read"]);
  view.click(copy ? "layout:save-new" : "layout:retry"); await setImmediate();
  assert.deepEqual(view.picture("first"), { asset: "original", alt: copy ? "Original " + current : note });
  assert.equal(view.block("first")?.name, undefined);
  assert.deepEqual(view.saved().map(b => b.body), copy ? [note] : []);
});

test("a caption still belongs to the same picture after a second failed save", async t => {
  const view = await pictures(t);
  view.source.save = async () => { throw new Error("Offline"); };
  view.caption("first", note); await setImmediate();
  view.click("layout:retry"); await setImmediate();
  view.away({ blocks: [{ kind: "piece", id: "first", piece_id: "remote" }] });
  view.click("layout:retry"); await setImmediate();
  assert.deepEqual(view.calls, ["save", "read", "save", "read"]);
  view.click("layout:discard"); await setImmediate();
  assert.deepEqual(view.picture("first"), { asset: "remote", alt: "Original remote" });
  assert.ok(!view.html().includes(note));
});

for (const locale of ["zh", "en", "ja"]) test("the newer picture and its caption survive an earlier success in " + locale, async t => {
  const view = await pictures(t, locale);
  await view.select("A.png");
  await view.select("B.png");
  view.caption("first", note); await setImmediate();
  await view.finishFirst();
  assert.deepEqual(view.picture("first"), { asset: "B.png", alt: note });
  assert.ok(view.html().includes("asset=B.png") && view.html().includes(note));
  assert.deepEqual(view.calls, ["save", "save"]);
  assert.deepEqual(view.released, ["A.png", "B.png"]);
  assert.equal(view.uploads.get("A.png")?.aborted, true);
  assert.equal(view.uploads.get("B.png")?.aborted, false);
});

test("an older failure cannot announce an error after a newer picture is in place", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  await view.select("B.png");
  await view.finishFirst(new Error("Offline"));
  assert.deepEqual(view.receipts, []);
  assert.ok(!view.html().includes("A.png"));
  assert.equal(view.picture("first").asset, "B.png");
});

test("cancelling the chooser does not abandon the first file or a caption edited while waiting", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  await view.select();
  view.caption("first", note); await setImmediate();
  await view.finishFirst();
  assert.equal(view.uploads.get("A.png")?.aborted, false);
  assert.deepEqual(view.picture("first"), { asset: "A.png", alt: note });
  assert.deepEqual(view.calls, ["save", "save"]);
});

test("a failed newer selection leaves the original in place and only reports that file", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  view.source.keep = async () => { throw new Error("Offline"); };
  await view.select("B.png");
  await view.finishFirst();
  assert.deepEqual(view.picture("first"), { asset: "original", alt: "Original original" });
  assert.deepEqual(view.calls, []);
  assert.equal(view.receipts.length, 1);
  assert.ok(view.receipts[0]!.includes("B.png"));
  assert.ok(view.html().includes("B.png"));
});

test("removing and undoing a picture never reattaches a pending replacement", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  view.click("cell:remove:first"); await setImmediate();
  view.click("layout:undo"); await setImmediate();
  await view.finishFirst();
  assert.equal(view.picture("first").asset, "original");
  assert.deepEqual(view.calls, ["save", "undo"]);
  assert.equal(view.uploads.get("A.png")?.aborted, true);
});

test("a different picture in the same position cannot receive an old selection", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  view.away({ blocks: [{ kind: "piece", id: "first", piece_id: "remote" }] });
  await view.refresh();
  await view.finishFirst();
  assert.deepEqual(view.picture("first"), { asset: "remote", alt: "Original remote" });
  assert.deepEqual(view.calls, []);
});

test("another block may finish first without cancelling this one", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  view.click("cell:open:second");
  await view.select("B.png", "second");
  await view.finishFirst();
  assert.equal(view.picture("first").asset, "A.png");
  assert.equal(view.picture("second").asset, "B.png");
  assert.deepEqual(view.calls, ["save", "save"]);
});

test("a superseded decode releases its bitmap and never uploads", async t => {
  const view = await pictures(t), pending = Promise.withResolvers<void>();
  view.source.decode = async file => { if (file.name === "A.png") await pending.promise; };
  await view.select("A.png");
  await view.select("B.png");
  pending.resolve(); await setImmediate();
  assert.deepEqual([...view.uploads.keys()], ["B.png"]);
  assert.deepEqual(view.released, ["B.png", "A.png"]);
  assert.equal(view.picture("first").asset, "B.png");
});

async function savingTitle(t: TestContext) {
  const view = await pictures(t), pending = Promise.withResolvers<void>();
  view.source.save = () => pending.promise;
  view.write("first", "Photo", { title: true });
  return { view, pending };
}

for (const receipt of ["pending", "failed", "saved"]) test("a refresh keeps both fields while typing a caption with the title " + receipt, async t => {
  const { view, pending } = await savingTitle(t), held = Promise.withResolvers<void>();
  view.caption("first", note, true);
  if (receipt !== "saved") view.away({ blocks: [] });
  view.source.reload = () => held.promise;
  const refreshing = view.refresh();
  if (receipt !== "pending") { pending.resolve(); await setImmediate(); }
  held.resolve(); await refreshing;
  assert.equal(view.focused(), note);
  assert.ok(view.html().includes("Photo"));
  if (receipt === "pending") {
    pending.resolve(); await setImmediate();
    assert.equal(view.focused(), note);
  }
  view.pressDone(); view.click("layout:done"); await setImmediate();
  if (receipt === "saved") {
    assert.deepEqual(view.picture("first"), { asset: "original", alt: note });
    assert.equal(view.block("first")?.name, "Photo");
    assert.deepEqual(view.calls, ["save", "save"]);
    return;
  }
  view.click("layout:retry"); await setImmediate();
  assert.deepEqual(view.calls, ["save", "read"]);
  view.click("layout:save-new"); await setImmediate();
  assert.deepEqual(view.saved().map(b => [b.name, b.body]), [["Photo", note]]);
  assert.equal(view.block("first"), undefined);
  assert.deepEqual(view.calls, ["save", "read", "read", "save"]);
});

for (const before of [true, false]) test("a caption queued " + (before ? "before" : "after") + " a replacement changes only the caption", async t => {
  const { view, pending } = await savingTitle(t);
  if (before) view.caption("first", note);
  await view.select("B.png");
  if (!before) view.caption("first", note);
  pending.resolve(); await setImmediate();
  assert.deepEqual(view.picture("first"), { asset: "B.png", alt: note });
  assert.deepEqual(view.calls, ["save", "save", "save"]);
});

test("a replacement already queued must yield to the last actual choice", async t => {
  const { view, pending } = await savingTitle(t);
  await view.select("A.png");
  await view.finishFirst();
  await view.select("B.png");
  pending.resolve(); await setImmediate();
  assert.deepEqual(view.picture("first"), { asset: "B.png", alt: "Original original" });
  assert.deepEqual(view.calls, ["save", "save"]);
});

test("a replacement chooser opened for a removed picture cannot write to a restored copy", async t => {
  const view = await pictures(t);
  view.click("own:replace:first");
  view.away({ blocks: [{ kind: "piece", id: "first", piece_id: "remote" }] });
  await view.refresh();
  view.file("B.png"); await setImmediate();
  assert.equal(view.picture("first").asset, "remote");
  assert.equal(view.uploads.size, 0);
  assert.deepEqual(view.calls, []);
});

test("adding a picture while a replacement is pending keeps both files and their own captions", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  view.click("add:picture"); view.file("added.png"); await setImmediate();
  const added = view.saves.at(-1)?.blocks.find(b => b.kind === "piece" && !["first", "second"].includes(b.id));
  assert.ok(added);
  view.caption(added.id, note); await setImmediate();
  await view.finishFirst();
  assert.deepEqual(view.picture("first"), { asset: "A.png", alt: "Original original" });
  assert.deepEqual(view.picture(added.id), { asset: "added.png", alt: note });
  assert.deepEqual(view.calls, ["save", "save", "save"]);
});
