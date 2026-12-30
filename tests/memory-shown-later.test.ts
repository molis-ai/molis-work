import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { memoryInputSource, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome, originalMemorySources } from "./fixtures/memory-service-home.js";

// What an AI in another conversation may be shown of an earlier one (116-4): not what was said in 无痕, nor a message a forgotten memory rests on.
const actor_id = LOCAL_PERSON_ACTOR_ID;
const person: MemoryCaller = { actor_id, project_id: "project-a", consumer: "ui", person: true };

test("words said in 无痕, or before it was turned off, are shown to no later conversation, its AI's answers no more than the person's", { timeout: 60_000 }, async t => {
  const service = await (await memoryServiceHome(t, { projects: ["project-a"] })).open(), before = new Date(Date.now() - 60_000).toISOString(), input = { kind: "original" as const, input_id: "in-1" };
  const shown = (at: string) => [service.mayBeShownLater({ actor_id, session_id: "talk", at, input }), service.mayBeShownLater({ actor_id, session_id: "talk", at })];
  assert.deepEqual(shown(before), [true, true]);
  service.saveConversation(person, "talk", { incognito: true, no_earlier: false });
  assert.deepEqual(shown(new Date().toISOString()), [false, false]);
  service.saveConversation(person, "talk", { incognito: false, no_earlier: false });
  assert.deepEqual([shown(before), shown(new Date(Date.now() + 1000).toISOString())], [[false, false], [true, true]]);
  assert.equal(service.mayBeShownLater({ actor_id, session_id: "other", at: before }), true, "it is one conversation's choice");
});

test("a message the memory they forgot rests on is shown no more; the others of that conversation are", { timeout: 60_000 }, async t => {
  const at = new Date(Date.now() - 60_000).toISOString(), input = { kind: "supplement" as const, input_id: "in-1" };
  const sources = originalMemorySources(["project-a"]), { event_id, version } = memoryInputSource({ actor_id, session_id: "talk", ...input }), text = "通知先写时间";
  sources.add(event_id, text);
  const service = await (await memoryServiceHome(t, { projects: ["project-a"], sources: sources.port })).open();
  const { memory } = await service.write(person, { spaces: ["project-a"], text, kind: "preference" }, { originals: [text], sources: [{ event_id, version }] });
  const shown = (input_id: string) => service.mayBeShownLater({ actor_id, session_id: "talk", at, input: { ...input, input_id } });
  assert.deepEqual([shown("in-1"), shown("in-2")], [true, true]);
  await service.forget(person, [memory!.memory_id]);
  assert.deepEqual([shown("in-1"), shown("in-2")], [false, true]);
});
