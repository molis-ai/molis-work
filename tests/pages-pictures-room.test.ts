/// <reference path="../packages/plugin-sdk/tooling/hosted-browser-text.d.ts" />
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { EditorState } from "prosemirror-state";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { pictureSources } from "../plugins/native/pages/src/picture-refs.js";
import { sha256OfBase64 } from "../plugins/native/pages/src/picture-digest.js";
import { carriedPicturesPlugin, onPictureArrived, pictureArrived, type PagesPictures } from "../plugins/native/pages/src/editor-pictures.js";
import { insertImage } from "../plugins/native/pages/src/commands.js";
import { pagesSchema } from "../plugins/native/pages/src/schema.js";
import { readSharedPage } from "../plugins/native/pages/src/realtime-join.js";
import { createRoomPictures, picturePart } from "../plugins/native/pages/src/realtime-pictures.js";
import { dataUrl, noisePng } from "./fixtures/noise-png.js";

// The editor's own history, as the plugin installs it: the root package does not depend on it.
const { history, redo, undo } = await import(new URL("../plugins/native/pages/node_modules/prosemirror-history/dist/index.js", import.meta.url).href) as typeof import("../plugins/native/pages/node_modules/prosemirror-history/dist/index.js");
const refOf = (bytes: Uint8Array) => "picture:" + createHash("sha256").update(bytes).digest("hex");

/** One member's library, and a log everyone in the room reads in the same order. */
function member(held: readonly string[] = []) {
  const library = new Map(held.map(src => [refOf(Buffer.from(src.split(",")[1]!, "base64")), src]));
  const pictures: PagesPictures = {
    add: async src => { const ref = refOf(Buffer.from(src.split(",")[1]!, "base64")); library.set(ref, src); return ref; },
    read: async ref => { const src = library.get(ref); if (!src) throw new Error("not here"); return src; },
    missing: async refs => refs.filter(ref => !library.has(ref)),
    carry: src => src, show() {}, arrived() {}, refused() {}, leftBehind() {}, failed() {},
  };
  return { library, pictures };
}

test("a picture reaches everyone in a shared document through the room, in parts, once, and also whoever joins later", async t => {
  Object.assign(globalThis, { document: new EventTarget() });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const src = dataUrl(noisePng(1100)), ref = refOf(noisePng(1100)), shown = [ref], log: { id: string; value: JsonValue }[] = [];
  const open: ReturnType<typeof createRoomPictures>[] = [];
  const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await setImmediate(); };
  const join = (pictures: PagesPictures) => {
    const room = createRoomPictures({ submit(value) {
      const id = randomUUID();
      assert.ok(JSON.stringify(value).length < 2 * 1024 * 1024, "one frame of the room holds it");
      queueMicrotask(() => { log.push({ id, value }); for (const each of open) each.receive(id, picturePart(value)!); });
      return id;
    } }, pictures, () => shown);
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

  // One put in while everyone is here follows the edit that shows it.
  const late = dataUrl(noisePng(20, "late")), lateRef = await alice.pictures.add(late);
  shown.push(lateRef);
  open.forEach(room => room.changed());
  await settle();
  assert.equal(bob.library.get(lateRef), late);
  // Pasted by reference alone, nobody here has it; copied again with its bytes, it reaches everyone after all.
  const missed = dataUrl(noisePng(20, "missed")), missedRef = refOf(noisePng(20, "missed")), sent = log.length;
  shown.push(missedRef);
  open.forEach(room => room.changed());
  await settle();
  assert.equal(log.length, sent);
  await alice.pictures.add(missed); pictureArrived(missedRef);
  await settle();
  assert.equal(bob.library.get(missedRef), missed);
  // Taken out of the text before someone joins, it is still theirs: an undo by another member brings it back without sending it again.
  shown.length = 0;
  const dora = member();
  join(dora.pictures).opened(true);
  await settle();
  assert.deepEqual([...dora.library.keys()].sort(), [ref, lateRef, missedRef].sort());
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

test("the page's own digest of a picture is the library's, whatever its length", () => {
  for (const length of [0, 1, 2, 3, 54, 55, 56, 57, 63, 64, 65, 119, 120, 1_000_003]) {
    const bytes = Buffer.alloc(length, 7).map((byte, index) => byte * index);
    assert.equal(sha256OfBase64(Buffer.from(bytes).toString("base64")), createHash("sha256").update(bytes).digest("hex"), String(length));
  }
  for (const spare of ["iVBORw0KGg", "AAAAA", "/+8"]) assert.equal(sha256OfBase64(spare), createHash("sha256").update(Buffer.from(spare, "base64")).digest("hex"), spare);
});

test("a picture stands in the document by its reference from the edit that adds it, and undo and redo treat that as one step", async t => {
  const src = dataUrl(noisePng(12)), ref = refOf(noisePng(12)), { pictures } = member(), carried: string[] = [];
  let state = EditorState.create({ schema: pagesSchema, doc: pagesSchema.node("doc", null, [pagesSchema.node("paragraph")]),
    plugins: [history({ newGroupDelay: 0 }), carriedPicturesPlugin({ ...pictures, carry: given => { carried.push(given); return ref; } })] });
  const act = (tr: typeof state.tr) => { state = state.apply(tr); }, shown = () => pictureSources(state.doc.toJSON());
  act(state.tr.insertText("前", 1));
  act(insertImage(state, src)!);
  assert.deepEqual([shown(), carried], [[ref], [src]], "never its bytes, not even for a moment");
  act(state.tr.insertText("后", 2));
  assert.equal(carried.length, 1, "typing beside it does not take it out again");
  undo(state, act); assert.deepEqual([state.doc.textContent, shown()], ["前", [ref]]);
  undo(state, act); assert.deepEqual([state.doc.textContent, shown()], ["前", []]);
  redo(state, act); assert.deepEqual(shown(), [ref]);
  undo(state, act); undo(state, act); assert.equal(state.doc.textContent, "");

  // Put in again while it stands there without its bytes, it is announced, so the place that could not draw it does.
  Object.assign(globalThis, { document: new EventTarget() });
  t.after(() => { Reflect.deleteProperty(globalThis, "document"); });
  const arrived: string[] = [], stop = onPictureArrived(found => { arrived.push(found); });
  act(insertImage(state, src)!); await setImmediate(); assert.deepEqual(arrived, []);
  act(insertImage(state, src)!); await setImmediate(); assert.deepEqual(arrived, [ref]);
  stop();
});

test("spoofed or corrupted room picture chunks are rejected without poisoning completion or read-only peers", async t => {
  Object.assign(globalThis, { document: new EventTarget() });
  const realBytes = noisePng(24, "real"), realSrc = dataUrl(realBytes), ref = refOf(realBytes);
  const fakeSrc = dataUrl(noisePng(24, "spoofed")), mid = Math.floor(fakeSrc.length / 2);
  const shown = [ref], log: { id: string; value: JsonValue }[] = [];
  const open: ReturnType<typeof createRoomPictures>[] = [];
  const arrivedEvents: string[] = [];
  const stopArrived = onPictureArrived(found => { arrivedEvents.push(found); });
  t.after(() => { stopArrived(); open.forEach(room => room.close()); Reflect.deleteProperty(globalThis, "document"); });
  const settle = async () => { for (let turn = 0; turn < 20; turn += 1) await setImmediate(); };
  const join = (pictures: PagesPictures) => {
    const room = createRoomPictures({ submit(value) {
      const id = randomUUID();
      queueMicrotask(() => { log.push({ id, value }); for (const each of open) each.receive(id, picturePart(value)!); });
      return id;
    } }, pictures, () => shown);
    for (const { id, value } of log) room.receive(id, picturePart(value)!);
    open.push(room);
    return room;
  };
  const readOnlyPeer = () => {
    const arrived: Array<readonly [string, string]> = [];
    const base = member();
    const pictures: PagesPictures = {
      ...base.pictures,
      add: async () => { throw new Error("read-only"); },
      arrived: (givenRef, src) => { arrived.push([givenRef, src]); },
    };
    return { arrived, pictures };
  };
  const writable = member(), liveReader = readOnlyPeer(), earlyReader = readOnlyPeer();
  join(writable.pictures).opened(true);
  join(liveReader.pictures).opened(false);
  const preReadyRoom = join(earlyReader.pictures);

  // Deliver both single-part and multi-part spoofed payloads claiming ref.
  const spoofOps: Array<{ id: string; value: JsonValue }> = [
    { id: "spoof-1", value: { picture: { ref, part: 0, parts: 1, data: fakeSrc } } },
    { id: "spoof-2a", value: { picture: { ref, part: 0, parts: 2, data: fakeSrc.slice(0, mid) } } },
    { id: "spoof-2b", value: { picture: { ref, part: 1, parts: 2, data: fakeSrc.slice(mid) } } },
  ];
  for (const op of spoofOps) {
    log.push(op);
    for (const each of open) each.receive(op.id, picturePart(op.value)!);
  }
  preReadyRoom.opened(false);
  await settle();
  assert.equal(writable.library.has(ref), false, "writable peer rejects wrong-hash chunks");
  assert.equal(liveReader.arrived.length, 0, "live read-only peer never renders spoofed chunks");
  assert.equal(earlyReader.arrived.length, 0, "pre-ready read-only peer never keeps spoofed early chunks");
  assert.equal(arrivedEvents.length, 0, "no arrival event fires for rejected chunks");

  // An honest peer joining after the spoofed ops still sends the genuine bytes, and every peer accepts them.
  const honest = member([realSrc]);
  join(honest.pictures).opened(true);
  await settle();
  assert.equal(writable.library.get(ref), realSrc);
  assert.deepEqual(liveReader.arrived, [[ref, realSrc]]);
  assert.deepEqual(earlyReader.arrived, [[ref, realSrc]]);
  assert.ok(arrivedEvents.includes(ref));
  open.forEach(room => room.close());
});
