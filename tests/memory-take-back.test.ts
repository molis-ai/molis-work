import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryCaller, MemoryService } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome, originalMemorySources } from "./fixtures/memory-service-home.js";

// Forgetting can be taken back for a minute, and is decided all the same: nobody reads the memory from the first moment, and closing the app
// leaves it forgotten (MR-31, decision 122 ④).
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui", person: true };
const assistant: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "project-a", consumer: "assistant", current_scene: "assistant" };

async function home(t: Parameters<typeof memoryServiceHome>[0]) {
  let at = Date.parse("2026-12-24T08:00:00.000Z");
  const originals = originalMemorySources(["project-a"]);
  const f = await memoryServiceHome(t, { projects: ["project-a"], now: () => new Date(at), sources: originals.port });
  const read = async (service: MemoryService) => ({ person: (await service.list(person)).items.map(item => item.text), ai: (await service.list(assistant, { card_id: "unfiled" })).items.map(item => item.text),
    recalled: (await service.recall(assistant, { card_id: "unfiled" })).items.map(item => item.text), exported: (await service.exportPackage(person)).entries.map(item => item.text) });
  return { ...f, originals, read, later: (ms: number) => { at += ms; } };
}

test("a forgotten memory is read by nobody at once, and taken back within the minute it is exactly as it was", { timeout: 60_000 }, async t => {
  const f = await home(t), service = await f.open(), text = "通知先写时间";
  const kept = (await service.write(person, { text, spaces: ["*"], kind: "convention" })).memory!, other = (await service.write(person, { text: "用短句", spaces: ["*"], kind: "convention" })).memory!;
  const before = (await f.raw(person).list()).find(item => item.memory_id === kept.memory_id);
  const forgetting = await service.forget({ ...person, operation_id: "forget-1" }, [kept.memory_id]);
  assert.deepEqual([forgetting.memory_ids, forgetting.until], [[kept.memory_id], "2026-12-24T08:01:00.000Z"]);
  assert.deepEqual(await service.forget({ ...person, operation_id: "forget-1" }, [kept.memory_id]), forgetting, "sent again it is one forgetting");
  assert.deepEqual(await f.read(service), { person: [other.text], ai: [other.text], recalled: [other.text], exported: [other.text] });
  await assert.rejects(service.history(person, kept.memory_id), { code: "memory.not_found" });
  await assert.rejects(service.change(person, { action: "update", memory_id: kept.memory_id, text: "改一下" }), { code: "memory.not_found" });
  assert.equal(service.forgettingPhase().cleanupPending(kept.memory_id), true, "the store hands it to no AI that names it");
  assert.throws(() => service.takeBack(assistant, forgetting.forget_id), { code: "memory.forbidden" });
  f.later(59_000);
  assert.deepEqual((await service.resumeUnfinished(person)).finished, 0, "nothing is removed while it can be taken back");
  assert.deepEqual(service.takeBack(person, forgetting.forget_id), { memory_ids: [kept.memory_id] });
  assert.deepEqual((await f.raw(person).list()).find(item => item.memory_id === kept.memory_id), before);
  assert.equal(service.forgettingPhase().cleanupPending(kept.memory_id), false);
});

test("its minute over, it is removed for good and nothing brings it back; the app closed in between, it is removed when it opens", { timeout: 60_000 }, async t => {
  const f = await home(t); let service = await f.open();
  const [first, second] = [(await service.write(person, { text: "露台侧门密码 2580", spaces: ["*"], kind: "fact" })).memory!, (await service.write(person, { text: "尽量坐地铁", spaces: ["project-a"], kind: "preference" })).memory!];
  const one = await service.forget(person, [first.memory_id]);
  f.later(60_000);
  assert.deepEqual((await service.resumeUnfinished(person)).finished, 1);
  assert.throws(() => service.takeBack(person, one.forget_id), { code: "memory.conflict", text_key: "workbench.memory.error.forgotten-for-good" });
  assert.deepEqual((await f.raw(person).list()).map(item => item.memory_id), [second.memory_id]);
  assert.deepEqual((await service.changes(person)).filter(change => change.memory_id === first.memory_id).map(change => [change.kind, change.text])[0], ["removed", ""]);
  const two = await service.forget(person, [second.memory_id]);
  await f.close(); f.later(1_000); service = await f.open();
  assert.deepEqual((await service.list(person)).items, [], "opened again, it is not there before anything is finished");
  assert.equal((await service.resumeUnfinished(person)).finished, 1);
  assert.throws(() => service.takeBack(person, two.forget_id), { code: "memory.conflict" });
  assert.deepEqual(await f.raw(person).list(), []);
});

test("what it was learned from teaches nothing while it is leaving, and again only once it is taken back", { timeout: 60_000 }, async t => {
  const f = await home(t), service = await f.open(), said = "回答先给结论", source = f.originals.add("session:work:answers", said);
  const kept = (await service.write({ ...assistant, session_id: undefined }, { text: said, said }, { originals: [said], sources: [source] })).memory!;
  assert.equal(service.sourceAllowed(LOCAL_PERSON_ACTOR_ID, [source]), true);
  const { forget_id } = await service.forget(person, [kept.memory_id]);
  assert.equal(service.sourceAllowed(LOCAL_PERSON_ACTOR_ID, [source]), false);
  service.takeBack(person, forget_id);
  assert.equal(service.sourceAllowed(LOCAL_PERSON_ACTOR_ID, [source]), true);
});

test("several words are erased in one go, and who may use a memory changes beside where it is used and can be undone", { timeout: 60_000 }, async t => {
  const f = await home(t), service = await f.open(), wide = (await service.write(person, { text: "侧门密码 2580，后门密码 2580-9", spaces: ["*"], kind: "fact" })).memory!;
  const erased = (await service.change(person, { action: "erase", memory_id: wide.memory_id, passage: ["2580", "2580-9"] })).memory!;
  assert.equal(erased.text, "侧门密码 ••••，后门密码 ••••");
  await assert.rejects(service.change(person, { action: "erase", memory_id: erased.memory_id, passage: ["侧门", "不在里面"] }), { code: "memory.invalid" });
  const narrowed = await service.change(person, { action: "spaces", memory_id: erased.memory_id, spaces: ["*"], character: { id: "writer", title: "文案" } });
  assert.deepEqual([narrowed.memory!.character_id, narrowed.memory!.character_title, narrowed.memory!.spaces], ["writer", "文案", ["*"]]);
  assert.deepEqual((await service.recall(assistant, { card_id: "unfiled" })).items, [], "without that Character it is not used");
  await service.undo(person, narrowed.change.change_id);
  assert.equal((await service.list(person)).items[0]!.character_id, null);
});
