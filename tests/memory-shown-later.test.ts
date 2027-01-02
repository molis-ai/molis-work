import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryInputSource, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome, originalMemorySources } from "./fixtures/memory-service-home.js";

// What an AI in another conversation may be shown of an earlier one (116-4): not what was said in 无痕, nor a message a forgotten memory rests on.
const actor_id = LOCAL_PERSON_ACTOR_ID;
const person: MemoryCaller = { actor_id, project_id: "project-a", consumer: "ui", person: true };

test("words said in 无痕, or before it was turned off, are shown to no later conversation, its AI's answers no more than the person's", { timeout: 60_000 }, async t => {
  const service = await (await memoryServiceHome(t, { projects: ["project-a"] })).open(), before = new Date(Date.now() - 60_000).toISOString(), input = { session_id: "talk", kind: "original" as const, input_id: "in-1" };
  const shown = (at: string) => [service.mayBeShownLater({ actor_id, session_id: "talk", at, inputs: [input] }), service.mayBeShownLater({ actor_id, session_id: "talk", at, inputs: [] })];
  assert.deepEqual(shown(before), [true, true]);
  service.saveConversation(person, "talk", { incognito: true, no_earlier: false });
  assert.deepEqual(shown(new Date().toISOString()), [false, false]);
  service.saveConversation(person, "talk", { incognito: false, no_earlier: false });
  assert.deepEqual([shown(before), shown(new Date(Date.now() + 1000).toISOString())], [[false, false], [true, true]]);
  assert.equal(service.mayBeShownLater({ actor_id, session_id: "other", at: before, inputs: [] }), true, "it is one conversation's choice");
});

test("a message the memory they forgot rests on is shown no more, nor what answered it among others; the rest of that conversation is", { timeout: 60_000 }, async t => {
  const at = new Date(Date.now() - 60_000).toISOString(), input = { session_id: "talk", kind: "supplement" as const, input_id: "in-1" };
  const sources = originalMemorySources(["project-a"]), { event_id, version } = memoryInputSource({ actor_id, ...input }), text = "通知先写时间";
  sources.add(event_id, text);
  const service = await (await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port })).open();
  const { memory } = await service.write(person, { spaces: ["project-a"], text, kind: "preference" }, { originals: [text], sources: [{ event_id, version }] });
  // A round that went on in a later session answers what was sent in this one.
  const shown = (...ids: string[]) => service.mayBeShownLater({ actor_id, session_id: "talk-2", at, inputs: ids.map(input_id => ({ ...input, input_id })) });
  const forgotten = () => [service.forgottenFrom(actor_id, ["talk-2", "talk"]), service.forgottenFrom(actor_id, ["talk-2"])];
  assert.deepEqual([shown("in-1"), shown("in-2"), shown("in-2", "in-1"), forgotten()], [true, true, true, [false, false]]);
  await service.forget(person, [memory!.memory_id]);
  assert.deepEqual([shown("in-1"), shown("in-2"), shown("in-2", "in-1"), forgotten()], [false, true, false, [true, false]]);
});

test("116-5: a message behind a memory they keep out of one conversation is not found for that one in an earlier conversation either, and is for the others", { timeout: 60_000 }, async t => {
  const at = new Date(Date.now() - 60_000).toISOString(), input = { session_id: "talk", kind: "original" as const, input_id: "in-1" };
  const sources = originalMemorySources(["project-a"]), { event_id, version } = memoryInputSource({ actor_id, ...input }), text = "通知先写时间";
  sources.add(event_id, text);
  const service = await (await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port })).open();
  const { memory } = await service.write(person, { spaces: ["project-a"], text, kind: "preference" }, { originals: [text], sources: [{ event_id, version }] });
  const shown = (asking: string) => [service.mayBeShownLater({ actor_id, session_id: "talk", at, inputs: [input], asking }), service.mayBeShownLater({ actor_id, session_id: "talk", at, inputs: [{ ...input, input_id: "in-2" }], asking }), !service.forgottenFrom(actor_id, ["talk"], asking)];
  service.skipInSession(person, "now", memory!.memory_id, true);
  assert.deepEqual([shown("now"), shown("another")], [[false, true, false], [true, true, true]]);
  service.skipInSession(person, "now", memory!.memory_id, false);
  assert.deepEqual(shown("now"), [true, true, true]);
});
