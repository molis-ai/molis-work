import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import type { PagesBody } from "@molis-ai/molis-work-plugin-pages/contract";
import { PAGES_PLUGIN_ID, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import { pagesContentActions } from "../plugins/native/pages/src/content-actions.js";
import { MAX_BODY_CHARS, assertPagesBodySize } from "../plugins/native/pages/src/document.js";
import { MAX_PICTURE_BYTES, pictureSources } from "../plugins/native/pages/src/picture-refs.js";
import { sweepPictures } from "../plugins/native/pages/src/pictures.js";
import type { PagesPictures } from "../plugins/native/pages/src/editor-pictures.js";
import { createRoomPictures, picturePart } from "../plugins/native/pages/src/realtime-pictures.js";
import { readSharedPage } from "../plugins/native/pages/src/realtime-join.js";
import { dataUrl, noisePng } from "./fixtures/noise-png.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { pagesIn, servePages } from "./fixtures/pages-runtime.js";
import { partitionLibraryFile } from "./fixtures/plugin-home-stores.js";

const image = (src: string, alt = "图") => ({ type: "image", attrs: { src, alt } });
const text = (value: string) => ({ type: "paragraph", content: [{ type: "text", text: value }] });
const doc = (...content: object[]): PagesBody => ({ type: "doc", content });
const refOf = (bytes: Uint8Array) => "picture:" + createHash("sha256").update(bytes).digest("hex");
interface Answer { document: { id: string; version: number; body: PagesBody } }

test("a document holds several large pictures, and every way out of the library carries the pictures themselves", async t => {
  const runtime = await serveHomeRuntime(t), space = async (name: string) => pagesIn(runtime, await runtime.project(name, [PAGES_PLUGIN_ID]));
  const pages = await space("场地"), { http, request } = pages;
  // Each is about 3 MB: one of them alone was more than a whole document could hold.
  const first = noisePng(1000, "first"), second = noisePng(1000, "second");
  assert.ok(first.length > 2_900_000);
  const { document } = await http<Answer>("", { title: "场地", body: doc(text("前"), image(dataUrl(first)), image(dataUrl(second)), text("后")) });
  assert.deepEqual(pictureSources(document.body), [refOf(first), refOf(second)], "the body only refers to them");
  assert.ok(JSON.stringify((await http<Answer>("/" + document.id)).document.body).length < 2_000);

  const shown = await request("/pictures/" + refOf(first).slice(8));
  assert.equal(shown.headers.get("content-type"), "image/png");
  assert.ok(Buffer.from(await shown.arrayBuffer()).equals(first), "an <img> gets the very bytes");
  assert.equal((await http<{ src: string }>("/pictures/" + refOf(second).slice(8) + "?whole=1")).src, dataUrl(second));
  assert.equal((await request("/pictures/" + "0".repeat(64))).status, 404);

  // The page adds a picture first and saves only its reference; the same picture is kept once.
  assert.deepEqual(await http("/pictures", { src: dataUrl(first) }), { src: refOf(first) });
  const third = noisePng(40, "third"), { src } = await http<{ src: string }>("/pictures", { src: dataUrl(third) });
  const edited = await http<Answer>("/" + document.id, { body: doc(text("改过"), image(src), image(refOf(first))), read_version: document.version });
  assert.ok(pictureSources(edited.document.body).includes(src));
  assert.deepEqual((await http<{ missing: string[] }>("/pictures/missing", { srcs: [src, "picture:" + "1".repeat(64)] })).missing, ["picture:" + "1".repeat(64)]);

  const whole = pictureSources(edited.document.body).map(ref => dataUrl([first, second, third].find(bytes => refOf(bytes) === ref)!));
  const pinned = await http<{ artifact: { version_uuid: string } }>("/" + document.id + "/promote", {});
  const fixed = await http<{ body: PagesBody }>("/" + document.id + "/versions/content?version=" + pinned.artifact.version_uuid);
  assert.deepEqual(pictureSources(fixed.body), whole, "a fixed version holds its pictures");
  const { pictures } = await pages.bound.invoke(pagesContentActions.pictures!, { item_id: document.id });
  assert.deepEqual(pictures.map(picture => `data:${picture.media_type};base64,${picture.data}`), whole);

  const elsewhere = await space("另一个项目");
  const carried = await pages.bound.invoke(pagesActions.placementExport, { subject: { kind: "pages_document", id: document.id } });
  const put = await elsewhere.bound.invoke(pagesActions.placementPut, { kind: "pages_document", request_id: randomUUID(), record: carried.record });
  const copy = (await elsewhere.http<Answer>("/" + put.subject.id)).document;
  assert.deepEqual(pictureSources(copy.body), pictureSources(edited.document.body));
  assert.equal((await elsewhere.request("/pictures/" + refOf(first).slice(8))).status, 200, "and the other space has the bytes");
});

test("deleting a document deletes its pictures, except the ones another document shows; one taken out is kept for an undo", async t => {
  const pages = await servePages(t), { http, request } = pages;
  const shared = noisePng(30, "shared"), own = noisePng(30, "own"), removed = noisePng(30, "removed");
  const there = async (bytes: Buffer) => (await request("/pictures/" + refOf(bytes).slice(8))).status === 200;
  const one = (await http<Answer>("", { title: "一", body: doc(image(dataUrl(shared)), image(dataUrl(own))) })).document;
  const two = (await http<Answer>("", { title: "二", body: doc(image(dataUrl(shared)), image(dataUrl(removed))) })).document;
  await http("/" + one.id + "/delete", {});
  assert.deepEqual([await there(shared), await there(own)], [true, false]);
  await http("/" + two.id, { body: doc(image(refOf(shared))) });
  assert.equal(await there(removed), true, "an undo in the editor still finds it");

  const database = new DatabaseSync(partitionLibraryFile(pages.home, pages.project.project_id, PAGES_PLUGIN_ID));
  t.after(() => database.close());
  const sql: Parameters<typeof sweepPictures>[0] = { get: (query, values = []) => database.prepare(query).get(...values), all: (query, values = []) => database.prepare(query).all(...values),
    run: (query, values = []) => database.prepare(query).run(...values) };
  const day = (n: number) => new Date(Date.UTC(2026, 11, n));
  sweepPictures(sql, day(1)); assert.equal(await there(removed), true);
  sweepPictures(sql, day(14)); assert.equal(await there(removed), true);
  sweepPictures(sql, day(16)); assert.deepEqual([await there(removed), await there(shared)], [false, true]);
});

test("the text keeps its own limit whatever the pictures weigh, and a picture over the limit is refused with the reason", async t => {
  assertPagesBodySize(doc(image(dataUrl(noisePng(1000))), text("字")));
  assert.throws(() => assertPagesBodySize(doc(text("字".repeat(MAX_BODY_CHARS)))), { code: "pages.body_too_large" });
  const { request } = await servePages(t);
  const over = await request("/pictures", { src: dataUrl(Buffer.alloc(MAX_PICTURE_BYTES + 3)) });
  assert.equal(over.status, 400, await over.clone().text());
  assert.match(await over.text(), /32 MB/u);
  assert.equal((await request("/pictures", { src: dataUrl(Buffer.alloc(MAX_PICTURE_BYTES)) })).status, 200);
});

/** One member's library, and a log everyone in the room reads in the same order. */
function member(held: readonly string[] = []) {
  const library = new Map(held.map(src => [refOf(Buffer.from(src.split(",")[1]!, "base64")), src]));
  const pictures: PagesPictures = {
    add: async src => { const ref = refOf(Buffer.from(src.split(",")[1]!, "base64")); library.set(ref, src); return ref; },
    read: async ref => { const src = library.get(ref); if (!src) throw new Error("not here"); return src; },
    missing: async refs => refs.filter(ref => !library.has(ref)),
    show() {}, arrived() {}, refused() {}, failed() {},
  };
  return { library, pictures };
}

test("a picture reaches everyone in a shared document through the room, in parts, once, and also whoever joins later", async t => {
  Object.assign(globalThis, { document: new EventTarget() });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const src = dataUrl(noisePng(1100)), ref = refOf(noisePng(1100)), log: { id: string; value: JsonValue }[] = [];
  const open: ReturnType<typeof createRoomPictures>[] = [];
  const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await setImmediate(); };
  const join = (pictures: PagesPictures) => {
    const room = createRoomPictures({ submit(value) {
      const id = randomUUID();
      assert.ok(JSON.stringify(value).length < 2 * 1024 * 1024, "one frame of the room holds it");
      queueMicrotask(() => { log.push({ id, value }); for (const each of open) each.receive(id, picturePart(value)!); });
      return id;
    } }, pictures, () => [ref]);
    for (const { id, value } of log) room.receive(id, picturePart(value)!);
    open.push(room);
    return room;
  };
  const alice = member([src]), bob = member();
  join(bob.pictures).opened(true);
  await settle();
  assert.equal(log.length, 0, "who does not have it does not send it");
  join(alice.pictures).opened(true);
  await settle();
  assert.equal(bob.library.get(ref), src);
  const parts = log.length;
  assert.ok(parts > 1);

  const carol = member(), reader = member();
  join(carol.pictures).opened(true);
  join(reader.pictures).opened(false);
  await settle();
  assert.deepEqual([carol.library.get(ref), reader.library.get(ref)], [src, src]);
  assert.equal(log.length, parts, "what the log already holds is not sent again");
  open.forEach(room => room.close());
});

test("joining a shared document takes its text from the log and passes over the pictures", async () => {
  const src = "picture:" + "a".repeat(64), seed: JsonValue = { type: "doc", content: [{ type: "image", attrs: { src, alt: "图" } }] };
  const result = await readSharedPage({ realtime: { open(_room, _after, listen) {
    listen({ type: "op", seq: 1, id: "seed", participant: { kind: "human", userId: "a", id: "a" }, value: { seed, title: "共享" } });
    listen({ type: "op", seq: 2, id: "part", participant: { kind: "human", userId: "a", id: "a" }, value: { picture: { ref: src, part: 0, parts: 1, data: "data:" } } });
    listen({ type: "ready", readOnly: false } as Parameters<typeof listen>[0]);
    return { send() {}, close() {} };
  } } }, "room");
  assert.equal(result.body.room_checkpoint, "seed", "the place in the log is the last edit's");
  assert.deepEqual(pictureSources(result.body), [src]);
});
