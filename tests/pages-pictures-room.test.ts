/// <reference path="../packages/plugin-sdk/tooling/hosted-browser-text.d.ts" />
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { JsonValue } from "@molis-ai/molis-work-contracts/platform/json";
import { pictureArrived, type PagesPictures } from "../plugins/native/pages/src/editor-pictures.js";
import { pictureSources } from "../plugins/native/pages/src/picture-refs.js";
import { readSharedPage } from "../plugins/native/pages/src/realtime-join.js";
import { createRoomPictures, picturePart } from "../plugins/native/pages/src/realtime-pictures.js";
import { dataUrl, noisePng } from "./fixtures/noise-png.js";

const refOf = (bytes: Uint8Array) => "picture:" + createHash("sha256").update(bytes).digest("hex");

/** One member's library, and a log everyone in the room reads in the same order. */
function member(held: readonly string[] = []) {
  const library = new Map(held.map(src => [refOf(Buffer.from(src.split(",")[1]!, "base64")), src]));
  const pictures: PagesPictures = {
    add: async src => { const ref = refOf(Buffer.from(src.split(",")[1]!, "base64")); library.set(ref, src); return ref; },
    read: async ref => { const src = library.get(ref); if (!src) throw new Error("not here"); return src; },
    missing: async refs => refs.filter(ref => !library.has(ref)),
    show() {}, arrived() {}, refused() {}, leftBehind() {}, failed() {},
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

  // Pasted from another space, a picture is in the text a moment before it is in the library: it is sent once it arrives.
  const late = dataUrl(noisePng(20, "late")), lateRef = refOf(noisePng(20, "late"));
  shown.push(lateRef);
  open.forEach(room => room.changed());
  await settle();
  assert.equal(log.length, parts);
  await alice.pictures.add(late); pictureArrived(lateRef);
  await settle();
  assert.equal(bob.library.get(lateRef), late);
  // Taken out of the text before someone joins, it is still theirs: an undo by another member brings it back without sending it again.
  shown.length = 0;
  const dora = member();
  join(dora.pictures).opened(true);
  await settle();
  assert.deepEqual([...dora.library.keys()].sort(), [ref, lateRef].sort());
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
