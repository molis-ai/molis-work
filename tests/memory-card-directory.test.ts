import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionDefinition, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition } from "@molis-ai/molis-work-contracts/platform/plugin";
import { agentHostCapabilities, type AgentMemoryDirectory, type AgentRunRef, type AgentRunView, type AgentStartInput } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import { MEMORY_UNFILED, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import type { MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { memoryExecutors } from "../horizontal/agent-host/dist/adapters/prologue-action-delegations.js";
import { memoryDirectoryText } from "../horizontal/agent-host/dist/adapters/prologue-memory-values.js";
import { feedbackFor } from "../horizontal/agent-host/dist/gateway-prompts.js";
import { withinCharacter } from "../horizontal/agent-host/dist/rounds/going-on.js";
import { agentPrompt, bodiesOf, declarationsOf } from "./fixtures/agent-prompts.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { savePrefs } from "./fixtures/memory-prefs.js";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";
import { recordingTextModel, type ModelWire } from "./fixtures/recording-text-model.js";
import { openTestHome } from "./fixtures/test-home.js";

// 116-4: a round is told which cards hold something it may read here, never what is on them, and its AI opens the ones the work is about.
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", card = (id: string) => `system.assistant/conversation/${id}`;
const [NOTICES, NAMING] = [card("notices"), card("naming")];
type Told = { categories: { category: string; cards?: { card_id: string; name: string; open_when: string }[]; cards_not_listed?: number }[]; unfiled: boolean };
/** Every directory these messages hold, the oldest first. */
const directories = (messages: unknown): Told[] => {
  const found: Told[] = [], walk = (value: unknown): void => {
    if (typeof value === "string") { const at = value.indexOf('{"source":"memory-cards"'); if (at >= 0) { found.push(JSON.parse(value.slice(at)) as Told); return; }
      const inner = value.indexOf("\n{"); if (inner >= 0) try { walk(JSON.parse(value.slice(inner + 1))); } catch { /* prose */ } }
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") Object.values(value).forEach(walk);
  };
  walk(messages); return found;
};
const named = (told: Told | undefined) => told?.categories.flatMap(one => one.cards ?? []).map(one => one.card_id).sort();

for (const who of ["assistant", "coding"] as const) test(`what ${who} starts with is the cards, not what is on them: it opens one in words the person never used, and is told again only when the cards change`, { timeout: 180_000 }, async t => {
  const RULE = "部署用蓝绿发布", sent: CodingProviderRequest[] = [];
  let look: string[] = [];
  const f = await codingProductHost(t, request => {
    // Only what the conversation itself sends: what runs beside it may ask the model at any time.
    if (!request.tools?.some(tool => tool.name === "read-capability")) return cogniaModelResponse("{}");
    sent.push(request);
    const card_id = look.shift();
    return card_id ? cogniaScriptedResponse({ name: "list-memories", input: { card_id } }) : cogniaModelResponse("好了。");
  }, { memoryExtractAside: true }), project = f.project.project_id;
  const keep = async (text: string, card_id: string) => (await f.web.post<MemoryWriteResult>("/api/memory/items", { text, kind: "convention", spaces: [project], card_id })).memory!.memory_id;
  await keep(RULE, NOTICES);
  const say = who === "coding" ? await codingTalk(f) : assistantTalk(f);
  const round = async (cards: string[] = []) => { look = [...cards]; sent.length = 0; const view = await f.ended(await say("上线怎么弄")); assert.equal(view.phase, "completed", view.stop_reason ?? undefined); return [...sent]; };

  const [first, opened] = await round([NOTICES]), [told] = directories(first!.messages);
  assert.deepEqual([named(told), told!.unfiled], [[NOTICES], false]);
  const line = told!.categories[0]!.cards![0]!;
  assert.deepEqual([Object.keys(line).sort(), line.open_when.length > 0], [["card_id", "name", "open_when"], true], "when to open it, and not how much is on it");
  assert.ok(!JSON.stringify(first).includes(RULE), "nor what");
  assert.ok(!JSON.stringify(first!.system).includes("memory-cards"), "as data, never as the system's words");
  assert.ok(JSON.stringify(opened!.messages).includes(RULE), "no word of it was in the question");

  await keep("发布前先发通知", NOTICES);
  assert.equal(directories((await round())[0]!.messages).length, 1, "one more on a card changes nothing of what is told");
  await keep("版本名用月份", NAMING);
  const again = directories((await round())[0]!.messages);
  assert.deepEqual(again.map(named), [[NOTICES], [NAMING, NOTICES].sort()], "the new one holds");
  await f.web.post("/api/memory/readers", { scope: "project", reader: who === "coding" ? "plugins" : "assistant", allowed: false });
  const closed = await round();
  assert.equal(directories(closed[0]!.messages).length, 2);
  assert.match(JSON.stringify(closed[0]!.messages), /Nothing is given under this name now/u, "closed to it, what it was told holds no more");
});

type Home = Awaited<ReturnType<typeof codingProductHost>>;
async function codingTalk(f: Home) {
  const path = `/api/plugins/${CODING}/sessions`, { body: { session } } = await f.call<{ session: { session_id: string } }>(f.project.project_id, path, { title: "上线" });
  return async (task: string) => {
    const started = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, `${path}/${session.session_id}/runs`, { task, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body)); return started.body.run.ref;
  };
}
function assistantTalk(f: Home) {
  let work: string | undefined;
  return async (text: string) => {
    const sent = await f.web.post<AssistantSendResult>(`/projects/${f.project.project_id}/api/assistant/send`, { scope: f.project.project_id, text, request_id: randomUUID(), ...(work ? { work_id: work } : {}) });
    work = sent.work.work_id; return { session_id: sent.work.session_id!, run_id: sent.run_id! };
  };
}

test("MR-15 MR-22 a round is told of a card, and opens one, only where something on it may be read and comes up by itself, and every such memory is on a card it is told of", async t => {
  const f = await memoryServiceHome(t, { projects: ["here", "there"] }), service = await f.open();
  const person = (project_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "ui", person: true });
  const reader = (project_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id, consumer: "assistant", current_scene: "assistant" });
  const own = await service.changeCards(person("there"), { action: "add-category", name: "收购谈判", keeps: "谈判的事", open_when: "谈到收购" });
  const secret = (await service.changeCards(person("there"), { action: "add-card", category_id: own.id!, name: "报价底线", keeps: "底线", open_when: "谈到报价" })).id!;
  const { id: work } = await service.changeCards(person("here"), { action: "add-category", name: "做事", keeps: "怎么做", open_when: "做事时" });
  const card = async (name: string) => (await service.changeCards(person("here"), { action: "add-card", category_id: work!, name, keeps: name, open_when: `写${name}` })).id!;
  // One after the other: a directory names cards in the order they were made.
  const notices = await card("通知"), naming = await card("命名");
  const write = async (project: string, space: string, text: string, card_id?: string) => (await service.write(person(project), { spaces: [space], text, ...(card_id ? { card_id } : {}) })).memory!.memory_id;
  await write("there", "there", "报价不低于八百万", secret);
  const kept = [await write("here", "here", "通知先写时间", notices), await write("here", "*", "文件名用英文", naming), await write("here", "here", "周五不开会")];
  const { directory, spaces } = (await service.forRun(reader("here"), {}))!;
  assert.deepEqual([directory!.cards.map(one => one.card_id).sort(), directory!.unfiled], [[naming, notices].sort(), true]);
  assert.doesNotMatch(JSON.stringify(directory), /收购|报价/u, "a card of another project is not named here");
  const reached = await Promise.all([...directory!.cards.map(one => one.card_id), MEMORY_UNFILED].map(async card_id => (await service.list({ ...reader("here"), spaces, purpose: "task" }, { card_id })).items.map(one => one.memory_id)));
  assert.deepEqual([...new Set(reached.flat())].sort(), [...kept].sort());
  // Kept from coming up by itself here: the round is told of what is used everywhere alone, and finds the rest, by card or by words, only as the person asks what is kept.
  savePrefs(service, person("here"), "project", { task_recall: false });
  const quiet = (await service.forRun(reader("here"), {}))!;
  assert.deepEqual([quiet.directory!.cards.map(one => one.card_id), quiet.directory!.unfiled], [[naming], false]);
  const asked = async (request: { card_id?: string; query?: string; asked_for?: boolean }) => { const { items, directory } = await service.list({ ...reader("here"), spaces: quiet.spaces, purpose: "task" }, request); return [items.map(one => one.memory_id), directory!.cards.map(one => one.card_id), directory!.unfiled]; };
  assert.deepEqual([await asked({ card_id: notices }), await asked({ card_id: MEMORY_UNFILED }), await asked({}), await asked({ query: "通知" })], Array.from({ length: 4 }, () => [[], [naming], 0]));
  assert.deepEqual([await asked({ card_id: notices, asked_for: true }), await asked({ query: "通知", asked_for: true })], Array.from({ length: 2 }, () => [[kept[0]], [notices, naming], 1]));
});

test("what is kept cannot be read as a round starts: it starts all the same, says so and may still look", async t => {
  const f = await memoryServiceHome(t, { projects: ["here"] }), service = await f.open(), reader: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "assistant", current_scene: "assistant" };
  await service.write({ ...reader, consumer: "ui", person: true }, { spaces: ["here"], text: "周五不开会" });
  const { directory, ...whole } = (await service.forRun(reader, {}))!, broken = new Error("The store is busy"), told: unknown[] = [];
  assert.ok(directory);
  const failing = t.mock.method((service as unknown as { filing: { of(caller: MemoryCaller): unknown } }).filing, "of", () => { throw broken; });
  await assert.rejects(service.forRun(reader, {}), broken);
  assert.deepEqual([await service.forRun(reader, {}, error => { told.push(error); }), told], [{ ...whole, unread: true }, [broken]]);
  failing.mock.restore();
});

test("MR-10 of a thousand memories on a card this project's own come first, then the newest, a page at a time, and each page says how many there are in all", async () => {
  const line = (memory_id: string, used_in: "this_project" | "everywhere" | "another_project", day: number) => ({ memory_id, used_in, text: `说法 ${memory_id}`, noted_at: `2026-12-${String(day).padStart(2, "0")}` });
  const items = [line("z-own", "this_project", 1), line("a-other", "another_project", 28), ...Array.from({ length: 1000 }, (_, at) => line(`m${String(at).padStart(4, "0")}`, "everywhere", 1 + at % 28))];
  const signal = new AbortController().signal, run = memoryExecutors("reader", { list: async () => ({ items: [...items] }) }, execute => ((_name: string, args: string) => execute(JSON.parse(args), { signal } as never, "op")) as never, feedbackFor())["list-memories"] as unknown as (name: string, args: string) => Promise<string>;
  const page = async (input: object) => JSON.parse(await run("list-memories", JSON.stringify({ card_id: "notices", ...input }))) as { items: { memory_id: string; noted_at: string }[]; items_in_all?: number; next_cursor: string | null };
  const first = await page({}), all = [...first.items];
  assert.deepEqual([first.items.length, first.items_in_all, first.items[0]!.memory_id], [40, 1002, "z-own"]);
  for (let next = first.next_cursor; next;) { const more = await page({ cursor: next }); all.push(...more.items); next = more.next_cursor; }
  assert.deepEqual([all.length, all.at(-1)!.memory_id, new Set(all.map(one => one.memory_id)).size], [1002, "a-other", 1002]);
  const days = all.slice(1, -1).map(one => one.noted_at);
  assert.deepEqual(days, [...days].sort().reverse());
});

test("the look-up is a Character's whatever tools it names, by name alone: it is not among the actions it sees and nobody is offered it", async () => {
  const at = (provider_id: string, capability_id: string) => ({ capability_id, provider: { provider_id } }) as ActionView, look = at("system.memory", "memory.list"), write = at("system.memory", "memory.write"), own = at(PLAIN, "plain.reads"), all = [look, write, own];
  const ref = (view: ActionView) => ({ capability_id: view.capability_id, provider_id: view.provider.provider_id });
  const held = withinCharacter({ discover: async () => all, discoverOne: async (one: ActionReference) => all.find(view => view.capability_id === one.capability_id), invoke: async () => "done", offer: async () => "offered" } as never, { action_tools: [ref(own)] as never });
  assert.deepEqual(await held.discover(), [own]);
  assert.deepEqual([await held.discoverOne!(ref(look)), await held.discoverOne!(ref(write)), await held.invoke(ref(look) as never, {})], [look, undefined, "done"]);
  await assert.rejects(async () => held.invoke(ref(write) as never, {}), { code: "agent.role_execution_exceeded" });
  await assert.rejects(async () => held.offer!({ reference: ref(look) } as never), { code: "agent.role_execution_exceeded" });
});

test("MR-17 a directory too long for its share of the round names the categories and how many cards each has, and says so of every one", () => {
  const cards = (count: number): AgentMemoryDirectory => ({ unfiled: true, cards: Array.from({ length: count }, (_, at) => ({ card_id: `own/${at}`, category: at % 3 ? "项目" : "生活", name: `第 ${at} 张卡`, open_when: "准备和这件事有关的内容，需要按以前说好的做法来写的时候" })) });
  const told = (count: number) => JSON.parse(memoryDirectoryText(cards(count))) as Told;
  assert.deepEqual(told(12).categories.map(one => [one.category, one.cards?.length]), [["生活", 4], ["项目", 8]]);
  assert.deepEqual(told(300), { source: "memory-cards", categories: [{ category: "生活", cards_not_listed: 100 }, { category: "项目", cards_not_listed: 200 }], unfiled: true });
});

const PLAIN = "5b0c9d8e-7f6a-4b12-8c3d-4e5f6a7b8c91";
const reads: ActionDefinition = { capability_id: "plain.reads", operation: "query", action: { title: "Reads", description: "Reads the plain figures", kind: "query", effect: "read", scope: "project", audiences: ["user", "agent"], permissions: [], subject_kinds: [], input_schema: { type: "object" }, output_schema: { type: "object" } } } as never;
const talk: ActionDefinition = { ...reads, capability_id: "plain.talk", operation: "command", action: { ...reads.action, kind: "operation", effect: "local_write", permissions: ["agent:run"] } } as never;
/** An Agent with one action of its own, fixed for each round, and none of the platform's gateway. */
function plain(): PluginDefinition {
  const prompts = [agentPrompt("plain", "You read the plain figures.")];
  return { manifest: { plugin_uuid: PLAIN, name: "Plain", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }], capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
    permissions: [{ permission: "agent:run", reason: "Read the figures" }], actions: [reads, talk], prompts: declarationsOf(prompts), agent: { roles: [{ role_id: "reader", name: "Reader", execution: "read-only", prompts: ["plain"], host_tools: [] }] } }, prompt_bodies: bodiesOf(prompts),
    start: async context => ({ actions: [{ ...reads, handle: async () => ({ figure: 7 }) }, { ...talk, handle: async (_caller: ActionCallContext, input: unknown) => {
      const actions = context.services!.actions!, session = await actions.invoke(agentHostCapabilities.createSession, ["prologue", { title: "Figures", role_id: "reader" } as never]);
      return actions.invoke(agentHostCapabilities.startRun, ["prologue", { session, role_id: "reader", ...input as object } as unknown as AgentStartInput]);
    } }] }) } as PluginDefinition;
}

test("MR-25 an Agent whose tools are fixed opens cards with the look-up alone, and is given neither where there is nothing to open", { timeout: 120_000 }, async (t: TestContext) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-plain-agent-"))), sent: ModelWire[] = [], RULE = "数字都写成表格";
  let look: object[] = [], answer = "Done.";
  await recordingTextModel(t, home, body => { if (!JSON.stringify(body.system).includes("plain figures")) return "Title"; sent.push(body); const next = look.shift(); return next ? cogniaScriptedResponse(next as never) : answer; });
  const f = await openTestHome(t, { homeDirectory: home, host: { completeText: undefined, pluginFixtures: { project: [plain()] } } });
  t.after(() => rm(home, { recursive: true, force: true }));
  const adapter = (await (async () => { const system = ensureSystemAgentService(f.host, home); await system.ready; return system; })()).agentHost.adapter("prologue");
  const project = await f.createProject("Figures", []), person: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["agent:run"] };
  const round = async (steps: object[], more: object = {}) => {
    look = steps; sent.length = 0;
    const { ref } = await f.host.actionClient(project.reference).invoke(person, { ...talk, provider_id: PLAIN }, { task: "Read the figures.", ...more }) as { ref: AgentRunRef };
    for (const end = Date.now() + 30_000; ; await new Promise(resolve => setTimeout(resolve, 25))) {
      const view: AgentRunView = await adapter.read(ref);
      if (["completed", "failed", "cancelled"].includes(view.phase)) { assert.equal(view.phase, "completed", view.stop_reason ?? undefined); return { view, tools: (sent[0]!.tools as { name: string }[] | undefined ?? []).map(one => one.name) }; }
      assert.ok(Date.now() < end, view.phase);
    }
  };
  const fixed = { action_tools: [{ capability_id: reads.capability_id, provider_id: PLAIN }] }, empty = await round([], fixed);
  assert.deepEqual([empty.tools.includes("list-memories"), directories(sent[0]!.messages)], [false, []]);
  const { memory_id } = (await f.web.post<MemoryWriteResult>(`/projects/${project.project_id}/api/memory/items`, { text: RULE, kind: "convention", spaces: [project.project_id], card_id: NOTICES })).memory!;
  answer = `In a table, as ${memory_id} says.`;
  for (const more of [fixed, { action_gateway: false }]) {
    const { view, tools } = await round([{ name: "list-memories", input: { card_id: NOTICES } }], more);
    assert.deepEqual([tools.filter(name => /memor|remember|capabilit/u.test(name)), named(directories(sent[0]!.messages)[0])], [["list-memories"], [NOTICES]], "and nothing else of what the gateway holds");
    assert.ok(JSON.stringify(sent[1]!.messages).includes(RULE) && JSON.stringify(sent[1]!.messages).includes(memory_id), "with its id, as the tool's answer speaks of it by that");
    assert.ok(view.memory_recalled?.contexts.some(one => one.references.some(ref => ref.memory_id === memory_id)));
    const said = view.turns.at(-1)!.text;
    assert.ok(said.startsWith("In a table") && !said.includes(memory_id), said);
  }
  // The cards cannot be read as the round starts: it says so and still has the look-up.
  const { service } = memoryHostFor(f.host)!, failing = t.mock.method((service as unknown as { filing: { of(caller: MemoryCaller): unknown } }).filing, "of", () => { throw new Error("The store is busy"); });
  const unread = await round([], fixed);
  failing.mock.restore();
  assert.deepEqual([unread.tools.includes("list-memories"), directories(sent[0]!.messages), /Memory cards[^]{0,400}unavailable/u.test(JSON.stringify(sent[0]!.messages))], [true, [], true]);
});
