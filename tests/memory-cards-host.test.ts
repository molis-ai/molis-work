import assert from "node:assert/strict";
import test from "node:test";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { pluginSubjectKey, type PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { MEMORY_PERMISSIONS, memoryActions, type MemoryBoard, type MemoryCardReader, type MemoryCategory, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { recordInstallConsent } from "@molis-ai/molis-work-app-local-host/testing";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { recordEnabledPluginConsent } from "../apps/local-host/dist/permission-host.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { person } from "./fixtures/home-runtime.js";
import { openTestHome } from "./fixtures/test-home.js";

// The categories a Home really has: the Assistant's, and what installed plugins declare in their Manifests; who opens a card is the permission service's.
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8" as PluginUuid, TALK = "system.assistant/conversation";

test("a new Home has the Assistant's cards and Coding's, in the person's language, and what is written says which card it is on", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), { categories } = await f.web.get<{ categories: MemoryCategory[] }>("/api/memory/board");
  assert.deepEqual(categories.map(one => [one.category_id, one.name, one.from?.name, one.cards.map(card => card.name)]), [
    [TALK, "对话", "助理", ["关于你", "写通知", "工作方式", "命名习惯", "出行"]],
    [`${CODING}/coding`, "Coding", "Coding", ["项目约定", "回复风格"]]]);
  assert.deepEqual(categories[1]!.cards.map(card => [card.suggests_everywhere, card.everywhere, card.ai_adds]), [[false, false, true], [true, false, true]], "Coding only suggests it; nothing is switched on");
  const saved = await f.web.post<MemoryWriteResult>("/api/memory/items", { text: "通知先写时间和入口", card_id: `${TALK}/notices` });
  assert.deepEqual(saved.memory!.cards, [`${TALK}/notices`]);
  const { id } = await f.web.post<{ id: string }>("/api/memory/cards", { action: "add-category", name: "放映" });
  const renamed = await f.web.post<{ categories: MemoryCategory[] }>("/api/memory/cards", { action: "edit", id, name: "放映会" });
  assert.deepEqual(renamed.categories.at(-1)!.name, "放映会");
});

test("who opens a card is shown with why, and closing one is asked at the next read", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), project = await f.createProject("甲", [CODING]), notices = `${TALK}/notices`;
  const readers = async () => (await f.web.get<{ readers: MemoryCardReader[] }>(`/api/memory/card-readers?card=${encodeURIComponent(notices)}`)).readers;
  const coding = async () => (await readers()).find(one => one.reader === CODING);
  assert.deepEqual((await readers())[0], { reader: "assistant", name: "助理", opens: true, because: "own", reason: null });
  assert.deepEqual(await coding(), { reader: CODING, name: "Coding", opens: true, because: "asked", reason: "遵循你向助理说明过的编码习惯与偏好。" });
  const own = bindActionClient(f.host.homeActionClient(), () => person(MEMORY_PERMISSIONS));
  await own.invoke(memoryActions.write, { spaces: ["*"], text: "通知先写时间", kind: "convention", card_id: notices });
  const service = memoryHostFor(f.host)!.service;
  const given = async () => (await service.list({ actor_id: person([]).actor_id, project_id: project.project_id, consumer: "agent", plugin_id: CODING, current_scene: "common" }, { card_id: notices })).items.map(item => item.text);
  assert.deepEqual(await given(), ["通知先写时间"]);
  const closed = await f.web.post<{ readers: MemoryCardReader[] }>("/api/memory/card-readers", { card_id: notices, reader: CODING, opens: false });
  assert.deepEqual([closed.readers.find(one => one.reader === CODING)!.opens, closed.readers.find(one => one.reader === CODING)!.because, await given()], [false, "person", []]);
  // Opened again it gives what it gave before: more is agreed to only where a plugin is installed.
  const { memory: lives } = await own.invoke(memoryActions.write, { spaces: ["*"], text: "我在上海", kind: "fact", card_id: notices });
  const again = await f.web.post<{ readers: MemoryCardReader[] }>("/api/memory/card-readers", { card_id: notices, reader: CODING, opens: true });
  assert.deepEqual([again.readers.find(one => one.reader === CODING)!.opens, again.readers.find(one => one.reader === CODING)!.because, await given()], [true, "asked", ["通知先写时间"]]);

  // Nor does a card switched on by itself, in a category closed to it as a whole, give more than any card.
  await f.host.permissions!.service.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: null }, { scope: { kind: "home" }, subjectKey: pluginSubjectKey(CODING as PluginUuid), capability: capability.memoryCard(TALK), enabled: false });
  assert.deepEqual(await given(), []);
  await f.web.post("/api/memory/card-readers", { card_id: notices, reader: CODING, opens: true });
  assert.deepEqual(await given(), ["通知先写时间"]);

  // What a page suggests is the platform's own AI reading, under the Assistant's switch: what is closed to the Assistant is closed to it.
  const suggested = async () => (await own.invoke(memoryActions.recall, { card_id: notices })).items.map(item => item.text);
  assert.ok((await suggested()).includes("通知先写时间"));
  await f.web.post("/api/memory/card-readers", { card_id: notices, reader: "assistant", opens: false });
  assert.deepEqual(await suggested(), []);
  assert.ok((await own.invoke(memoryActions.list, {})).items.some(item => item.memory_id === lives!.memory_id), "the person's own page has them all");
});

test("the person's own Characters are named for whom a memory may be kept, with no project open; one put away is not", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), characters = async () => (await f.web.get<MemoryBoard>("/api/memory/board")).characters;
  assert.deepEqual(await characters(), [], "there are none: that is not the same as not read");
  const people = openCharacters(f.home, LOCAL_PERSON_ACTOR_ID); t.after(() => people.close());
  const [mina, old] = ["米娜", "旧角色"].map(title => people.service.create({ title, instructions: "照她的口吻写。", host_tools: null }));
  people.service.setState(old!.character_id, "disabled");
  assert.deepEqual(await characters(), [{ id: mina!.character_id, title: "米娜" }]);
});

test("the categories a plugin asks to read are agreed at its install and nowhere else", { timeout: 60_000 }, async t => {
  const f = await openTestHome(t), permissions = f.host.permissions!.service, plugin = "36c0caec-8f06-4e7a-b6a8-e3842d06334e" as PluginUuid;
  const asks = { plugin_uuid: plugin, permissions: [], memory: { reads: [{ provider_id: "system.assistant", category_id: "conversation", reason: "To write as the person likes." }] } };
  const agreed = (id: string) => permissions.memoryCard(TALK, [pluginSubjectKey(id as PluginUuid)]);
  assert.equal(agreed(plugin), undefined);
  await recordInstallConsent(permissions as never, asks as never, null, { principal: { kind: "human", entry: "workbench" }, project_id: null });
  assert.equal(agreed(plugin), "allow");
  // Closed since, installing it again does not open it.
  await permissions.patchToggle({ principal: { kind: "human", entry: "workbench" }, project_id: null }, { scope: { kind: "home" }, subjectKey: pluginSubjectKey(plugin), capability: capability.memoryCard(TALK), enabled: false });
  await recordInstallConsent(permissions as never, asks as never, null, { principal: { kind: "human", entry: "workbench" }, project_id: null });
  assert.equal(agreed(plugin), "deny");
  // Coding came with the app: turning it on in a project agrees to what that page says, which is not this.
  recordEnabledPluginConsent(permissions as never, f.home, { principal: { kind: "human", entry: "workbench" }, project_id: PERSONAL_SPACE_PROJECT_ID }, [CODING]);
  assert.equal(agreed(CODING), undefined);
});
