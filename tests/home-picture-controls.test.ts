import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import type { HomePiece, HomePictureKept } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { homeController } from "./fixtures/home-controller.js";

const note = "New  caption  説明";
const asset = (name: string) => ({ asset: name, media_type: "image/png" });
const piece = (id: string): HomePiece => ({
  piece_id: id, created_at: "2026-12-27T08:00:00.000Z",
  content: { kind: "picture", ...asset(id), pixel_width: 60, pixel_height: 30, alt: "Original " + id },
});

async function pictures(t: TestContext, locale = "en") {
  const view = await homeController(t, locale, { blocks: [
    { kind: "piece", id: "first", piece_id: "original" }, { kind: "piece", id: "second", piece_id: "other" },
  ] }, [piece("original"), piece("other"), piece("remote")]);
  const first = Promise.withResolvers<HomePictureKept>(), uploads = new Map<string, AbortSignal>();
  view.source.keep = async (file, signal) => {
    uploads.set(file.name, signal);
    return file.name === "A.png" ? first.promise : asset(file.name);
  };
  async function select(name?: string, id = "first") {
    view.click("own:replace:" + id); view.file(name); await setImmediate();
  }
  return { ...view, first, uploads, select };
}

for (const locale of ["zh", "en", "ja"]) test("the newer picture and its caption survive an earlier success in " + locale, async t => {
  const view = await pictures(t, locale);
  await view.select("A.png");
  await view.select("B.png");
  view.caption("first", note); await setImmediate();
  view.first.resolve(asset("A.png")); await setImmediate();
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
  view.first.reject(new Error("Offline")); await setImmediate();
  assert.deepEqual(view.receipts, []);
  assert.ok(!view.html().includes("A.png"));
  assert.equal(view.picture("first").asset, "B.png");
});

test("cancelling the chooser does not abandon the first file or a caption edited while waiting", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  await view.select();
  view.caption("first", note); await setImmediate();
  view.first.resolve(asset("A.png")); await setImmediate();
  assert.equal(view.uploads.get("A.png")?.aborted, false);
  assert.deepEqual(view.picture("first"), { asset: "A.png", alt: note });
  assert.deepEqual(view.calls, ["save", "save"]);
});

test("a failed newer selection leaves the original in place and only reports that file", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  view.source.keep = async () => { throw new Error("Offline"); };
  await view.select("B.png");
  view.first.resolve(asset("A.png")); await setImmediate();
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
  view.first.resolve(asset("A.png")); await setImmediate();
  assert.equal(view.picture("first").asset, "original");
  assert.deepEqual(view.calls, ["save", "undo"]);
  assert.equal(view.uploads.get("A.png")?.aborted, true);
});

test("a different picture in the same position cannot receive an old selection", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  view.away({ blocks: [{ kind: "piece", id: "first", piece_id: "remote" }] });
  await view.refresh();
  view.first.resolve(asset("A.png")); await setImmediate();
  assert.deepEqual(view.picture("first"), { asset: "remote", alt: "Original remote" });
  assert.deepEqual(view.calls, []);
});

test("another block may finish first without cancelling this one", async t => {
  const view = await pictures(t);
  await view.select("A.png");
  view.click("cell:open:second");
  await view.select("B.png", "second");
  view.first.resolve(asset("A.png")); await setImmediate();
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

for (const before of [true, false]) test("a caption queued " + (before ? "before" : "after") + " a replacement changes only the caption", async t => {
  const view = await pictures(t), pending = Promise.withResolvers<void>();
  view.source.save = () => pending.promise;
  view.write("first", "Photo", { title: true });
  if (before) view.caption("first", note);
  await view.select("B.png");
  if (!before) view.caption("first", note);
  pending.resolve(); await setImmediate();
  assert.deepEqual(view.picture("first"), { asset: "B.png", alt: note });
  assert.deepEqual(view.calls, ["save", "save", "save"]);
});

test("a replacement already queued must yield to the last actual choice", async t => {
  const view = await pictures(t), pending = Promise.withResolvers<void>();
  view.source.save = () => pending.promise;
  view.write("first", "Photo", { title: true });
  await view.select("A.png");
  view.first.resolve(asset("A.png")); await setImmediate();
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
  view.first.resolve(asset("A.png")); await setImmediate();
  assert.deepEqual(view.picture("first"), { asset: "A.png", alt: "Original original" });
  assert.deepEqual(view.picture(added.id), { asset: "added.png", alt: note });
  assert.deepEqual(view.calls, ["save", "save", "save"]);
});
