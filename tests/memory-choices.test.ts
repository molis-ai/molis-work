import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_UNFILED } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";

// 116-4 (plan §5.3, §5.4): what the person has every round given, and what they keep out of one conversation.
const PROJECT = "project-q4";
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, consumer: "ui", person: true };
const talking = (session_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, consumer: "assistant", session_id, work: { work_id: `work-${session_id}`, title: session_id } });

test("每次都参考: every round that may read a memory is given it from the start, by the person's choice alone, until they take it back", { timeout: 60_000 }, async t => {
  const env = await memoryServiceHome(t, { projects: [PROJECT, "elsewhere"] }), service = await env.open();
  const write = async (text: string, space = PROJECT) => (await service.write({ ...person, project_id: null }, { spaces: [space], text })).memory!;
  const rule = await write("动线上数据前先问我"), looked = await write("周报先写风险"), other = await write("别处的规矩", "elsewhere");
  const pinned = async (id = "talk") => (await service.forRun(talking(id), {}))!.pinned.map(one => [one.memory_id, !!one.always]);
  assert.deepEqual(await pinned(), []);
  const always = (memory_id: string, on: boolean, caller = { ...person, project_id: null } as MemoryCaller) => service.change(caller, { memory_id, action: "always", always: on });
  for (const by of [talking("talk"), { ...person, person: false, consumer: "plugin" as const }]) await assert.rejects(always(rule.memory_id, true, by), { code: "memory.forbidden" }, "no AI and no plugin chooses it");
  const set = (await always(rule.memory_id, true)).memory!; await always(other.memory_id, true);
  assert.deepEqual([set.always, set.text, set.source, set.version], [true, rule.text, rule.source, rule.version + 1], "nothing else of it changes");
  service.noteOpened(LOCAL_PERSON_ACTOR_ID, "talk", [rule.memory_id, looked.memory_id]);
  assert.deepEqual(await pinned(), [[rule.memory_id, true], [looked.memory_id, false]], "once, ahead of what this conversation opened; another project's stays there");
  assert.deepEqual(await pinned("new"), [[rule.memory_id, true]], "a conversation that opened nothing is given it too");
  // Kept through a rewording and a step back to earlier words; switched off, it is given to nobody.
  await service.change(person, { memory_id: rule.memory_id, action: "update", text: "动线上数据前一定先问我" });
  const back = (await service.change(person, { memory_id: rule.memory_id, action: "restore", version: rule.version })).memory!;
  assert.deepEqual([back.text, back.always], [rule.text, true]);
  await service.change(person, { memory_id: rule.memory_id, action: "disable" });
  assert.deepEqual(await pinned("new"), []);
  await service.change(person, { memory_id: rule.memory_id, action: "enable" });
  const { memory, change } = await always(rule.memory_id, false);
  assert.equal(memory!.always, undefined);
  assert.deepEqual(await pinned("new"), []);
  await service.undo(person, change.change_id);
  assert.deepEqual(await pinned("new"), [[rule.memory_id, true]], "taken back, it is as it was");
  await assert.rejects(always(rule.memory_id, true), { code: "memory.conflict" }, "a page that shows it as it no longer is");
});

test("本次对话不用: from its next round on one conversation is not given it and finds it on no card; the memory and every other conversation are as they were", { timeout: 60_000 }, async t => {
  const line: Record<string, string[][]> = { talk: [["talk"]], branch: [["branch", "talk"]], part: [["part"], ["talk"]] };
  const env = await memoryServiceHome(t, { projects: [PROJECT], answersTo: id => line[id] ?? [[id]] }); let service = await env.open();
  const write = async (text: string) => (await service.write(person, { spaces: [PROJECT], text })).memory!.memory_id;
  const skipped = await write("对外的通知先给赵敏看一遍"), kept = await write("通知先写时间地点");
  await service.change(person, { memory_id: skipped, action: "always", always: true });
  service.noteOpened(LOCAL_PERSON_ACTOR_ID, "talk", [skipped, kept]);
  const given = async (id: string) => (await service.forRun(talking(id), {}))!.pinned.map(one => one.memory_id);
  const found = async (id: string) => { const caller = { ...talking(id), spaces: ["*", PROJECT], purpose: "task" as const }; return [(await service.list(caller, { card_id: MEMORY_UNFILED })).items, (await service.recall(caller, { card_id: MEMORY_UNFILED })).items].map(all => all.map(one => one.memory_id).sort()); };
  assert.deepEqual(await given("talk"), [skipped, kept], "given a round already");
  assert.throws(() => service.skipInSession(talking("talk"), "talk", skipped, true), { code: "memory.forbidden" }, "no AI chooses it");
  assert.deepEqual(service.skipInSession(person, "talk", skipped, true), [skipped]);
  const without = async (id: string) => { assert.deepEqual(await given(id), id === "part" ? [] : [kept], id); assert.deepEqual(await found(id), [[kept], [kept]], id); };
  await without("talk");
  await without("branch"); await without("part");
  assert.deepEqual(await given("other"), [skipped]);
  assert.deepEqual(await found("other"), [[kept, skipped].sort(), [kept, skipped].sort()]);
  const item = (await service.list(person)).items.find(one => one.memory_id === skipped)!;
  assert.deepEqual([item.state, item.always], ["active", true]);
  // Turning 无痕 on and off leaves the choice, and so does starting the service again.
  service.saveConversation(person, "talk", { incognito: true, no_earlier: false }); service.saveConversation(person, "talk", { incognito: false, no_earlier: false });
  await env.close(); service = await env.open();
  await without("talk");
  // It goes along when the work moves to another conversation, which has a choice of its own from there.
  service.saveConversation(person, "moved", service.conversationState(LOCAL_PERSON_ACTOR_ID, "talk"));
  assert.deepEqual(service.skippedInSession(LOCAL_PERSON_ACTOR_ID, "moved"), [skipped]);
  assert.deepEqual(service.skipInSession(person, "branch", skipped, false), [], "used again in the branch");
  assert.deepEqual([service.skippedInSession(LOCAL_PERSON_ACTOR_ID, "talk"), await given("branch")], [[skipped], [skipped, kept]]);
  assert.deepEqual(service.skipInSession(person, "talk", skipped, false), []);
  assert.deepEqual(await given("talk"), [skipped, kept]);
});
