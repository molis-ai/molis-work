import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { bindActionClient, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { withMolisWorkProjectCatalog } from "@molis-ai/molis-work-app-desktop";
import type { AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID, memoryActions, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { compactionAnswer } from "./fixtures/compaction.js";
import { asked, changeMemoryPrefsByPage } from "./fixtures/memory-prefs.js";
import { memoryServiceHome, storedText } from "./fixtures/memory-service-home.js";
import { createRunMemoryBinding } from "../horizontal/agent-host/dist/adapters/prologue-memory.js";
import { memoryExecutors } from "../horizontal/agent-host/dist/adapters/prologue-action-delegations.js";
import { MEMORY_TOOLS } from "../horizontal/agent-host/dist/gateway-prompts.js";
import { roundLookups } from "../horizontal/agent-host/dist/rounds/going-on.js";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";

// 116-4: a card an AI opens is brought by the runtime, whole, and stays with the conversation: given again as each later round starts, asked for anew.
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", CARDS = ["notices", "getting-around", "naming"].map(id => `system.assistant/conversation/${id}`);
type Block = { type?: string; text?: string };
/** The words of memories in a request, as often as they are said. */
const words = (request: CodingProviderRequest) => (request.messages as { content: string | Block[] }[]).flatMap(({ content }) => typeof content === "string" ? [content] : content.flatMap(block => block.type === "text" ? block.text ?? "" : []))
  .flatMap(text => text.split("\n").filter(line => line.startsWith('{"source":"memory-recall"')).map(line => (JSON.parse(line) as { text: string }).text));
const answers = (request: CodingProviderRequest) => JSON.stringify((request.messages as { content: string | Block[] }[]).flatMap(({ content }) => typeof content === "string" ? [] : content.filter(block => block.type === "tool_result")));

for (const who of ["assistant", "coding"] as const) test(`what ${who} opens is given whole however much it is, stays for the rounds after it and after a compaction, and is out once the person takes it back`, { timeout: 180_000 }, async t => {
  // More than the runtime gives of its own accord: twelve of them, about 5,000 characters. None shares a word with what is asked.
  const texts = CARDS.flatMap((card, at) => [1, 2, 3, 4].map(n => ({ card, text: `K${at}${n} ` + "说明".repeat(200) })));
  let look: string[] = [];
  const sent: CodingProviderRequest[] = [];
  const f = await codingProductHost(t, request => {
    const snapshot = compactionAnswer(request);
    if (snapshot) return cogniaModelResponse(snapshot);
    sent.push(request);
    const card_id = look.shift();
    return card_id ? cogniaScriptedResponse({ name: "list-memories", input: { card_id } }) : cogniaModelResponse("好了。");
  }, { memoryExtractAside: true }), project = f.project.project_id;
  const saved = await Promise.all(texts.map(async ({ card, text }) => ({ text, id: (await f.web.post<MemoryWriteResult>("/api/memory/items", { text, kind: "convention", spaces: [project], card_id: card })).memory!.memory_id })));
  const { say, compact } = who === "coding" ? await codingTalk(f) : assistantTalk(f);
  const round = async (cards: string[]) => { look = [...cards]; sent.length = 0; const view = await f.ended(await say("eins zwei")); assert.equal(view.phase, "completed", view.stop_reason ?? undefined); return [...sent]; };
  const all = texts.map(one => one.text).sort();

  const first = await round(CARDS);
  assert.deepEqual(first.map(request => words(request).length), [0, 4, 8, 12]);
  assert.deepEqual(words(first.at(-1)!).sort(), all, "each card whole, and nothing twice");
  assert.ok(!answers(first.at(-1)!).includes("说明说明"), "the tool's own answer stays in the conversation, so it does not have the words");
  const manager = bindActionClient(f.host.homeActionClient(), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
  const seen = async () => (await manager.invoke(memoryActions.list, {})).items.map(one => one.last_used?.at), opened = await seen();
  assert.ok(opened.every(Boolean));

  const again = await round([CARDS[0]!]);
  assert.deepEqual(again.map(request => words(request).sort()), [all, all], "the next round has them from the start, and opening one again says nothing twice");
  assert.match(answers(again[1]!), /given above/);
  assert.deepEqual(await seen(), opened, "given again is not looked up again");

  await f.web.post("/api/memory/forget", { memory_ids: [saved[0]!.id], operation_id: randomUUID() });
  await manager.invoke(memoryActions.change, { memory_id: saved[1]!.id, action: "update", text: "K02 换了说法" });
  const left = ["K02 换了说法", ...all.filter(text => text !== saved[0]!.text && text !== saved[1]!.text)].sort();
  assert.deepEqual(words((await round([]))[0]!).sort(), left, "one forgotten closes only itself, and one reworded is given as it is now");

  await compact();
  assert.deepEqual(words((await round([]))[0]!).sort(), left, "a compaction takes the conversation's text, not what it opened");
});

type Home = Awaited<ReturnType<typeof codingProductHost>>;
async function codingTalk(f: Home) {
  const path = `/api/plugins/${CODING}/sessions`, project = f.project.project_id;
  const { body: { session } } = await f.call<{ session: { session_id: string } }>(project, path, { title: "活动通知" });
  return {
    memories: `/api/memory/sessions/coding/${CODING}/${session.session_id}`,
    say: async (task: string) => {
      const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `${path}/${session.session_id}/runs`, { task, intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model", original_input: { input_id: randomUUID(), text: task } });
      assert.equal(started.status, 200, JSON.stringify(started.body));
      return started.body.run.ref;
    },
    compact: async () => assert.deepEqual((await f.call(project, `${path}/${session.session_id}/compact`, {})).body, { status: "compacted" }),
  };
}
function assistantTalk(f: Home) {
  const base = `/projects/${f.project.project_id}/api/assistant`;
  let work: string | undefined, session = "";
  return {
    say: async (text: string, context?: object) => {
      const sent = await f.web.post<AssistantSendResult>(`${base}/send`, { scope: f.project.project_id, text, request_id: randomUUID(), ...(work ? { work_id: work } : {}), ...(context ? { context } : {}) });
      work = sent.work.work_id; session = sent.work.session_id!;
      return { session_id: session, run_id: sent.run_id! };
    },
    work: () => work!,
    get memories() { return `/api/memory/sessions/assistant/${work!}`; },
    compact: async () => { await ensureSystemAgentService(f.host, f.home).agentHost.adapter("prologue").conversation!.compact({ runtime_id: "prologue", session_id: session }, { prompt: "", window_ratio: 0.8 }); },
  };
}

/** A Host whose model does what `script` says, one request after the other, and then answers. */
async function scripted(t: TestContext, window?: number) {
  const script: Parameters<typeof cogniaScriptedResponse>[0][] = [], sent: CodingProviderRequest[] = [], during: { at?: (request: number) => Promise<unknown> } = {};
  const f = await codingProductHost(t, async request => {
    const snapshot = compactionAnswer(request);
    if (snapshot) return cogniaModelResponse(snapshot);
    const at = sent.push(request);
    await during.at?.(at);
    const next = script.shift();
    return next ? cogniaScriptedResponse(next) : cogniaModelResponse("好了。");
  }, { memoryExtractAside: true });
  if (window) {
    await f.close();
    await withMolisWorkProjectCatalog({ homeDirectory: f.home }, catalog => { const provider = catalog.models.get("fixture")!; catalog.models.upsert({ ...provider, models: provider.models.map(row => ({ ...row, context_tokens: window })) }); });
    await f.restart();
  }
  const manager = () => bindActionClient(f.host.homeActionClient(), () => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: [...MEMORY_PERMISSIONS] }));
  const keep = async (text: string, card = CARDS[0]!) => (await f.web.post<MemoryWriteResult>("/api/memory/items", { text, kind: "convention", spaces: [f.project.project_id], card_id: card })).memory!.memory_id;
  const round = async (talk: { say(text: string): Promise<AgentRunRef> }, calls: typeof script, text = "eins zwei") => { script.push(...calls); sent.length = 0; return f.ended(await talk.say(text)); };
  return { f, sent, during, manager, keep, round };
}
/** Use is noted a moment after the answer. */
const until = async (holds: () => boolean) => { for (let tries = 0; tries < 100 && !holds(); tries++) await new Promise(resolve => setTimeout(resolve, 100)); assert.ok(holds()); };
const open = (card_id: string) => ({ name: "list-memories", input: { card_id } });

for (const who of ["assistant", "coding"] as const) test(`116-5: once the person had forgotten what ${who} learned here, it keeps nothing said before that in other words either, and is told why`, { timeout: 120_000 }, async t => {
  const SAID = "我对花生过敏，点菜一定避开", { f, sent, manager, round } = await scripted(t), talk = who === "coding" ? await codingTalk(f) : assistantTalk(f);
  await round(talk, [], SAID);
  const cleared = await f.call(f.project.project_id, talk.memories + "/clear", { operation_id: randomUUID() });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  await round(talk, [{ name: "remember", input: { text: "点菜避开花生", said: SAID } }], "接着刚才的说");
  assert.match(answers(sent.at(-1)!), /cleared at their request/);
  assert.deepEqual([(await manager().invoke(memoryActions.candidates, {})).candidates, (await manager().invoke(memoryActions.list, {})).items], [[], []]);
});

test("116-5: until a conversation is named, its first message is in no record of the memories it used", { timeout: 120_000 }, async t => {
  const { f, keep, round } = await scripted(t), talk = assistantTalk(f);
  await keep("别处没有的一条");
  await round(talk, [open(CARDS[0]!)], "门禁密码是 48210937，帮我写个通知");
  const { rounds } = await f.web.get<AssistantWorkView>(`/projects/${f.project.project_id}/api/assistant/works/${talk.work()}`);
  assert.deepEqual(rounds[0]!.memories_used?.used.map(one => one.text), ["别处没有的一条"]);
  await until(() => /"work_id":"work-/u.test(JSON.stringify(storedText(f.home, ["memory_events"])).replaceAll("\\", "")));
  assert.doesNotMatch(storedText(f.home, ["memory_events", "memory_pending"]), /48210937/u);
});

test("116-5: one kept in another plugin's work is opened as any other on its card, and looked at counts as used", { timeout: 120_000 }, async t => {
  const { f, sent, manager, keep, round } = await scripted(t), TEXT = "提交说明用英文写";
  await round(await codingTalk(f), [{ name: "remember", input: { text: TEXT, said: "以后" + TEXT, kind: "convention", card_id: CARDS[0]! } }], "以后" + TEXT);
  const [waiting] = (await manager().invoke(memoryActions.candidates, {})).candidates;
  await manager().invoke(memoryActions.accept, { candidate_id: waiting!.candidate_id, expected_version: waiting!.version });
  await keep("别处没有的一条");
  const talk = assistantTalk(f);
  assert.equal((await round(talk, [open(CARDS[0]!)])).phase, "completed");
  assert.ok(words(sent.at(-1)!).includes(TEXT));
  const { rounds } = await f.web.get<AssistantWorkView>(`/projects/${f.project.project_id}/api/assistant/works/${talk.work()}`);
  assert.deepEqual(rounds[0]!.memories_used?.used.map(one => one.text).sort(), [TEXT, "别处没有的一条"].sort(), "both were looked at, whichever way they came");
  assert.ok((await manager().invoke(memoryActions.list, {})).items.every(one => one.last_used));
});

test("116-5: what one is limited to is told where it is opened, and it comes along with a card that is always given; kept or suggested on a card used everywhere, it is said to be used everywhere", { timeout: 180_000 }, async t => {
  const { f, sent, manager, round } = await scripted(t), WORKING = "system.assistant/conversation/working", CARD = CARDS[0]!, talk = assistantTalk(f);
  const entry = (text: string, applies: object, card: string) => ({ text, kind: "preference" as const, source: "auto" as const, basis: "explicit" as const, applies, origin: "2026-11-20", expires_at: null, classification: { scenes: ["common"], lifecycle: "long-term" as const }, cards: [card] });
  await manager().invoke(memoryActions.import, { spaces: ["*"], package: { format: "molis.memory", version: 1, exported_at: "2026-12-01T00:00:00.000Z", redactions: [], categories: [],
    entries: [entry("把风险放在最前面", { task: "写项目周报时" }, CARD), entry("数字都带上单位", { task: "写报价单时" }, WORKING), entry("先给结论", {}, WORKING)] } });
  await round(talk, [open(CARD)], "给住户写个通知");
  assert.deepEqual(words(sent[0]!).sort(), ["先给结论", "数字都带上单位"].sort(), "all that is on the card");
  assert.match(answers(sent.at(-1)!), /\\?"when\\?":\\?"写项目周报时\\?"/);
  await f.web.post("/api/memory/cards", { action: "edit", id: CARD, everywhere: true });
  const SAID = "记住：给住户的通知最后都写前台电话 8080", remember = (card_id: string, text: string) => ({ name: "remember", input: { text, said: text, kind: "preference", card_id } });
  await round(talk, [remember(CARD, SAID)], SAID);
  assert.match(answers(sent.at(-1)!), /Everywhere: in every project and the personal space/);
  // Said in other words, it waits for the person; accepted, it is used everywhere all the same.
  await round(talk, [{ name: "remember", input: { text: "给住户的通知写上值班人", said: "通知上也写值班的人", kind: "preference", card_id: CARD } }], "通知上也写值班的人");
  assert.match(answers(sent.at(-1)!), /Everywhere: in every project and the personal space/);
  const { candidates: [waiting] } = await manager().invoke(memoryActions.candidates, {});
  assert.equal(waiting!.everywhere, true);
  assert.deepEqual((await manager().invoke(memoryActions.accept, { candidate_id: waiting!.candidate_id })).memory!.spaces, ["*"]);
  // Putting one right that is used everywhere: it stays so, whichever project that is said in.
  const { items } = await manager().invoke(memoryActions.list, {}), old = items.find(one => one.text === "给住户的通知写上值班人")!;
  await round(talk, [{ name: "remember", input: { text: "给住户的通知写上值班人和电话", said: "通知上值班人的电话也写", kind: "preference", replaces: old.memory_id } }], "通知上值班人的电话也写");
  assert.match(answers(sent.at(-1)!), /Everywhere: in every project and the personal space/);
  const { candidates: [correction] } = await manager().invoke(memoryActions.candidates, {});
  assert.deepEqual([correction!.supersedes, correction!.everywhere], [old.memory_id, true]);
  assert.deepEqual((await manager().invoke(memoryActions.accept, { candidate_id: correction!.candidate_id, expected_version: correction!.version, expected_target_version: old.version })).memory!.spaces, ["*"]);
  const HERE = "记住：周五的例会改到三点";
  await round(talk, [remember(CARDS[1]!, HERE)], HERE);
  assert.match(answers(sent.at(-1)!), /Only in this space/);
});

test("116-5: kept out while a round is at work, one that a pattern sums up leaves that round all it began with; from the next on the pattern is out too", { timeout: 180_000 }, async t => {
  const { f, sent, during, keep, round } = await scripted(t), talk = assistantTalk(f), SUM = "对外的文字都不写客户名字";
  const report = await keep("周报不写客户名字"); await keep("纪要不写客户名字"); await keep("通知先写时间地点");
  const ways = (rows: readonly { id: string; text: string }[]) => rows.filter(one => one.text.includes("客户名字")).map(one => one.id);
  await memoryHostFor(f.host)!.service.upkeep({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: null, consumer: "ui", person: true, operation_id: "night" },
    { asked: true, patterns: async asked => ({ patterns: [{ kind: "convention", text: SUM, rests_on: ways(asked.memories) }], file: [], new_cards: [] }) });
  await round(talk, [open(CARDS[0]!)]);
  during.at = async request => { if (request === 2) assert.equal((await f.call(f.project.project_id, talk.memories + "/skip", { memory_id: report, skip: true })).status, 200); };
  await round(talk, [open(CARDS[0]!), open(CARDS[0]!)]);
  assert.deepEqual(sent.map(request => words(request).length), [4, 4, 4]);
  during.at = undefined;
  await round(talk, []);
  assert.deepEqual(words(sent[0]!).sort(), ["纪要不写客户名字", "通知先写时间地点"].sort());
});

test("a card larger than a small window has room for stops neither the round that opens it nor the ones after it", { timeout: 180_000 }, async t => {
  // Small, with room beside what every round opens with for some of the card and not for all of it.
  const { f, sent, keep, round } = await scripted(t, 40_960);
  const texts = Array.from({ length: 40 }, (_, n) => `K${String(n).padStart(2, "0")} ` + "说".repeat(380));
  for (const text of texts) await keep(text);
  const talk = assistantTalk(f), first = await round(talk, [open(CARDS[0]!)]);
  assert.equal(first.phase, "completed", first.stop_reason ?? undefined);
  const brought = words(sent.at(-1)!), answered = answers(sent.at(-1)!);
  assert.ok(brought.length > 0 && brought.length < texts.length, "a tenth of the window is the runtime's to carry");
  assert.ok(texts.some(text => answered.includes(text)), "the rest is in the look-up's answer, shortened as any answer is");
  assert.ok(texts.some(text => !brought.includes(text) && !answered.includes(text)), "and not all of it fits");
  assert.ok(!brought.some(text => answered.includes(text)), "nothing twice");
  // The words the runtime brought are nowhere else once the round is over: they are the ones the next is given, not those the answer above still has.
  assert.equal((await round(talk, [], "zwoelf")).phase, "completed");
  assert.deepEqual(words(sent[0]!).filter(text => brought.includes(text)).sort(), [...brought].sort());
  // Opened when there was no room left: it is the latest, so it is the one the next round is given.
  await keep("LATER CARD", CARDS[1]!);
  const later = await round(talk, [open(CARDS[1]!)], "sechs");
  assert.equal(later.phase, "completed", later.stop_reason ?? undefined);
  await talk.compact();
  assert.equal((await round(talk, [], "sieben")).phase, "completed");
  assert.ok(words(sent[0]!).includes("LATER CARD"));
  for (const text of ["drei vier", "fuenf"]) {
    const next = await round(talk, [], text);
    assert.deepEqual([next.phase, sent.length], ["completed", 1], next.stop_reason ?? undefined);
  }
});

test("the directory and what a round opened share one tenth of the window: with many cards a small one still sends every round", { timeout: 180_000 }, async t => {
  // What the Assistant opens with nearly fills this window by itself. Neither the directory nor a memory brought is ever taken out to make room.
  const { f, sent, keep, round } = await scripted(t, 32_768);
  for (let at = 1; at < 13; at++) {
    const { id } = await f.web.post<{ id: string }>("/api/memory/cards", { action: "add-card", category_id: "system.assistant/conversation", name: `第 ${at} 类内容`, keeps: "这类内容的做法和约定。", open_when: "写或改这类内容之前，尤其是要给外面的人看的时候。" });
    await keep(`第 ${at} 张卡里的约定`, id);
  }
  for (let at = 0; at < 40; at++) await keep(`K${at} ` + "说".repeat(250));
  const talk = assistantTalk(f), first = await round(talk, [open(CARDS[0]!)]);
  assert.equal(first.phase, "completed", first.stop_reason ?? undefined);
  assert.ok(JSON.stringify(sent[0]).includes("第 12 类内容"), "the round was told of every card by name");
  assert.ok(words(sent.at(-1)!).some(text => text.startsWith("K")), "what is left of the tenth still brings some of the card");
  for (const text of ["zwoelf", "sieben"]) { const next = await round(talk, [], text); assert.equal(next.phase, "completed", next.stop_reason ?? undefined); }
});

test("MR-26 two cards opened in one round, with room for one: the next round is given the one whose words are in no answer", { timeout: 180_000 }, async t => {
  const { sent, keep, round, f } = await scripted(t, 64_000);
  const [here, there] = ["A", "B"].map(card => Array.from({ length: 15 }, (_, n) => `${card}${String(n).padStart(2, "0")} ` + "说".repeat(250))) as [string[], string[]];
  for (const text of here) await keep(text);
  for (const text of there) await keep(text, CARDS[1]!);
  const talk = assistantTalk(f), first = await round(talk, [open(CARDS[0]!), open(CARDS[1]!)]);
  assert.equal(first.phase, "completed", first.stop_reason ?? undefined);
  const brought = words(sent.at(-1)!), answered = answers(sent.at(-1)!);
  assert.deepEqual([here.every(text => brought.includes(text)), there.some(text => answered.includes(text))], [true, true], "the first is the runtime's to carry, and the second did not fit whole");
  assert.equal((await round(talk, [], "zwoelf")).phase, "completed");
  assert.deepEqual(brought.filter(text => !words(sent[0]!).includes(text)), []);
});

test("one reworded while a round has it does not keep the round from opening another card, and what a later round is only given again is not said to be looked at", { timeout: 180_000 }, async t => {
  const { f, sent, during, manager, keep, round } = await scripted(t), project = f.project.project_id;
  const first = await keep("OLD WORDS"), other = await keep("OTHER CARD", CARDS[1]!), talk = assistantTalk(f);
  during.at = async at => { if (at === 2) await manager().invoke(memoryActions.change, { memory_id: first, action: "update", text: "NEW WORDS" }); };
  const view = await round(talk, [open(CARDS[0]!), open(CARDS[1]!)]);
  during.at = undefined;
  assert.equal(view.phase, "completed", view.stop_reason ?? undefined);
  const last = sent.at(-1)!;
  assert.ok(words(last).includes("OTHER CARD") || answers(last).includes("OTHER CARD"));
  assert.ok(!words(last).includes("OLD WORDS"));
  await round(talk, [open(CARDS[0]!), open(CARDS[1]!)], "drei");
  await round(talk, [], "vier");
  assert.deepEqual(words(sent[0]!).sort(), ["NEW WORDS", "OTHER CARD"]);
  const { rounds } = await f.web.get<AssistantWorkView>(`/projects/${project}/api/assistant/works/${talk.work()}`);
  assert.equal(rounds.at(-1)!.memories_used, undefined);
  const coding = await codingTalk(f), looked = await round(coding, [open(CARDS[1]!)]), again = await round(coding, [], "zwei");
  assert.deepEqual([looked.memory_carried, again.memory_carried], [undefined, [other]]);
});

test("the recall action answers a round with the directory first, and with all that is on a card there is room for", { timeout: 120_000 }, async t => {
  const { f, sent, keep, round } = await scripted(t);
  for (let n = 0; n < 12; n++) await keep(`R${n}`);
  const recall = (input: object) => ({ name: "read-capability", input: { capability_id: memoryActions.recall.capability_id, provider_id: MEMORY_PROVIDER_ID, input } });
  const view = await round(await codingTalk(f), [recall({}), recall({ card_id: CARDS[0]! })]);
  assert.equal(view.phase, "completed", view.stop_reason ?? undefined);
  assert.deepEqual([words(sent.at(-2)!).length, words(sent.at(-1)!).length], [0, 12]);
  assert.ok(answers(sent.at(-2)!).includes(CARDS[0]!));
});

test("what a conversation opened is that conversation's and a branch's of it, and only while its reader may have it", { timeout: 60_000 }, async (t: TestContext) => {
  let clock = Date.parse("2026-12-28T00:00:00.000Z");
  const env = await memoryServiceHome(t, { projects: ["here", "there"], now: () => new Date(clock), answersTo: id => id === "branch" ? [["branch", "talk"]] : [[id]] }), service = await env.open();
  const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "ui", person: true };
  const talking = (session_id: string): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "assistant", session_id });
  const write = async (text: string, expires_at?: string) => (await service.write(person, { text, spaces: ["here"], ...(expires_at ? { expires_at } : {}) })).memory!.memory_id;
  const inOrder = async (session: string) => (await service.forRun(talking(session), {}))!.pinned.map(one => one.memory_id), given = async (session: string) => (await inOrder(session)).sort();
  const kept = await write("周报用短句"), forgotten = await write("海报用蓝色"), stopped = await write("封面用照片"), moved = await write("标题用问句"), dated = await write("这周先发草稿", "2026-12-29T00:00:00.000Z");
  await write("没有打开过的");
  service.noteOpened(LOCAL_PERSON_ACTOR_ID, "talk", [kept, forgotten]); service.noteOpened(LOCAL_PERSON_ACTOR_ID, "talk", [forgotten, stopped, moved, dated]);
  const all = [kept, forgotten, stopped, moved, dated].sort();
  assert.deepEqual([await given("talk"), await given("branch"), await given("other")], [all, all, []]);
  service.noteOpened(LOCAL_PERSON_ACTOR_ID, "talk", [kept]);
  assert.deepEqual(await inOrder("talk"), [kept, dated, moved, stopped, forgotten], "the latest opened first: as many are carried as there is room for");

  await service.forget({ ...person, operation_id: "take-back" }, [forgotten]);
  assert.ok(!(await given("talk")).includes(forgotten), "also while it may still be taken back");
  await service.change(person, { memory_id: stopped, action: "disable" });
  await service.change({ ...person, project_id: null }, { memory_id: moved, action: "spaces", spaces: ["there"] });
  clock = Date.parse("2026-12-30T00:00:00.000Z");
  assert.deepEqual(await given("talk"), [kept]);

  const other = await write("周报用长句");
  env.ledger().savePair(LOCAL_PERSON_ACTOR_ID, { pair_id: "pair", kind: "conflict", spaces: ["here"], why: "一长一短", created_at: new Date(clock).toISOString(), state: "pending",
    a: { memory_id: kept, text: "周报用短句", source: "manual" }, b: { memory_id: other, text: "周报用长句", source: "manual" } });
  const bound = { ...talking("talk"), spaces: ["here"], context_selection: true };
  assert.deepEqual((await service.list(bound, { query: "周报" })).items.map(one => one.conflicts_with), [[kept], [other]], "an AI is told which two say otherwise");
  service.saveConversation(person, "talk", { incognito: true, no_earlier: true });
  assert.deepEqual(await given("talk"), [], "nothing from before");
  service.saveConversation(person, "talk", { incognito: false, no_earlier: false });
  assert.deepEqual(await given("talk"), [kept], "the choice is kept beside it, not over it");
  await env.close();
});

for (const who of ["assistant", "coding"] as const) test(`kept out of a conversation of ${who}'s after a round had it, a memory is in no later request there; one given every time is in each of the others from its start`, { timeout: 180_000 }, async t => {
  const { f, sent, during, keep, round, manager } = await scripted(t), project = f.project.project_id, talk = async () => who === "coding" ? await codingTalk(f) : assistantTalk(f);
  const out = await keep("对外的通知先给赵敏看一遍"), here = await talk();
  await keep("通知先写时间地点");
  const told = async (one: typeof here, calls: Parameters<typeof round>[1] = []) => { const view = await round(one, calls); assert.equal(view.phase, "completed", view.stop_reason ?? undefined); return { requests: sent.map(request => words(request).sort()), view }; };
  const both = ["对外的通知先给赵敏看一遍", "通知先写时间地点"].sort(), rest = ["通知先写时间地点"];
  assert.deepEqual((await told(here, [open(CARDS[0]!)])).requests, [[], both]);
  assert.deepEqual((await told(here)).requests, [both], "carried into the next round");
  const skip = (memory_id: string, on: boolean) => f.call<{ skipped: string[] }>(project, here.memories + "/skip", { memory_id, skip: on });
  assert.deepEqual((await skip(out, true)).body, { skipped: [out] });
  assert.deepEqual((await told(here)).requests, [rest]);
  // Neither turning incognito on and off, nor opening the card again, nor having it given every time brings it back here.
  for (const incognito of [true, false]) assert.equal((await f.call(project, here.memories + "/conversation", { incognito })).status, 200);
  await manager().invoke(memoryActions.change, { memory_id: out, action: "always", always: true });
  assert.deepEqual((await told(here, [open(CARDS[0]!)])).requests, [rest, rest]);
  assert.ok(!JSON.stringify(sent.at(-1)!.messages).includes("赵敏"), "nor is it left in what was said before");
  const { requests, view } = await told(await talk());
  assert.deepEqual(requests, [["对外的通知先给赵敏看一遍"]], "a new conversation has it before looking anything up");
  assert.deepEqual([view.memory_recalled?.injected.map(one => one.memory_id), view.memory_carried], [[out], undefined], "and says so as its own, not as one carried along");
  assert.deepEqual((await skip(out, false)).body, { skipped: [] });
  assert.deepEqual((await told(here)).requests, [both], "let back in, it is given again");
  // Pressed while a round is at work, that round goes on with all it has: it is for the next one.
  during.at = async request => { if (request === 2) await skip(out, true); };
  assert.deepEqual((await told(here, [open(CARDS[0]!), open(CARDS[0]!)])).requests, [both, both, both]);
  during.at = undefined;
  assert.deepEqual((await told(here)).requests, [rest]);
  // With nothing let up by itself any more, what an earlier round was given still stands in the conversation: what is kept out is refused all the same.
  await skip(out, false); assert.deepEqual((await told(here)).requests, [both]); await skip(out, true);
  for (const scope of ["personal", "project"] as const) await changeMemoryPrefsByPage(asked(f, project), scope, { task_recall: false });
  assert.ok((await told(here)).requests.every(all => !all.includes("对外的通知先给赵敏看一遍")));
});

test("P0-1 hand_over fails closed on denied/unavailable/cancelled/non-budget failed receipts and mid-lookup revocation", async () => {
  const BODY = "PRIVATE_MEMORY_WORDING";
  const recipe = { scopes: [{ scope: "project" as const, owner: "here" }], allowEmpty: true, mode: "explicit" as const } as never;
  const dummyRun = { view: { phase: "running" }, control: { state: "running" }, state: { memory_recalled: { contexts: [] } } } as never;

  const runTool = (run: Parameters<Parameters<typeof memoryExecutors>[2]>[0], operationId: string) =>
    (async (call: { args: Record<string, unknown>; signal: AbortSignal; callId: string }) =>
      run(call.args, { signal: call.signal, callId: call.callId, dispatchWrite: async (_tool: string, fn: () => Promise<unknown>) => fn() } as never, operationId)) as never;

  for (const receipt of [
    { receiptId: "r1", outcome: "denied" as never, queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
    { receiptId: "r2", outcome: "unavailable" as const, queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
    { receiptId: "r3", outcome: "cancelled" as const, queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
    { receiptId: "r3b", outcome: "timeout" as const, queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
    { receiptId: "r4", outcome: "failed" as const, errorCode: "INTERNAL", queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
  ]) {
    let openedCalled = false;
    const binding = createRunMemoryBinding(recipe, () => undefined, () => {});
    binding.bind(dummyRun, { expand: async () => receipt } as never);
    const wrapped = binding.client({
      discover: async () => [],
      invoke: async () => assert.fail("unused"),
      memory: {
        list: async () => ({ items: [{ memory_id: "m1", used_in: "this_project", text: BODY, version: 1 }] }),
        opened: () => { openedCalled = true; },
      },
    });
    const executors = memoryExecutors("assistant", wrapped.memory, run => runTool(run, "op-1"), () => "feedback");
    await assert.rejects(
      executors[MEMORY_TOOLS.list]!({ args: { card_id: CARDS[0]! }, signal: new AbortController().signal, callId: "c1" } as never),
      (error: unknown) => (error as { code?: string }).code === "actions.unavailable" && !String((error as Error).message).includes(BODY),
      `outcome=${receipt.outcome} must fail closed without leaking plaintext`,
    );
    assert.equal(openedCalled, false, `outcome=${receipt.outcome} must not record opened`);
  }

  // Unaccounted none/queued IDs and STORAGE_CONFLICT without prior admitted memory must fail closed
  // with zero plaintext/opened/shown EVEN WHEN assertRoundMemories does not throw.
  for (const receipt of [
    { receiptId: "r5", outcome: "none" as const, queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
    { receiptId: "r5b", outcome: "queued" as const, queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
    { receiptId: "r7", outcome: "failed" as const, errorCode: "STORAGE_CONFLICT", queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
  ]) {
    let openedCalled = false, checkedAfter: string[] = [];
    const lookups = roundLookups(ids => { checkedAfter = [...ids]; }, () => { openedCalled = true; });
    const baseTools = lookups.through({
      list: async () => ({ items: [{ memory_id: "m1", used_in: "this_project", text: BODY, version: 1 }] }),
    });
    const binding = createRunMemoryBinding(recipe, () => undefined, () => {});
    binding.bind(dummyRun, { expand: async () => receipt } as never);
    const wrapped = binding.client({ discover: async () => [], invoke: async () => assert.fail("unused"), memory: baseTools });
    const executors = memoryExecutors("assistant", wrapped.memory, run => runTool(run, "op-unaccounted"), () => "feedback");
    await assert.rejects(
      executors[MEMORY_TOOLS.list]!({ args: { card_id: CARDS[0]! }, signal: new AbortController().signal, callId: "c-unaccounted" } as never),
      (error: unknown) => (error as { code?: string }).code === "actions.unavailable" && !String((error as Error).message).includes(BODY),
      `unaccounted/conflict receipt=${receipt.receiptId} must fail closed even when assertRoundMemories passes`,
    );
    assert.equal(openedCalled, false, `receipt=${receipt.receiptId} must not record opened`);
    checkedAfter = [];
    lookups.assertCurrent();
    assert.deepEqual(checkedAfter, [], `receipt=${receipt.receiptId} must not record shown`);
  }

  // STORAGE_CONFLICT with a prior admitted memory must still fail closed if the requested memory changed concurrently (e.g. memory.erase).
  {
    let listCalls = 0, openedCalled = false, checkedAfter: string[] = [];
    const runWithPrior = { view: { phase: "running" }, control: { state: "running" }, state: { memory_recalled: { contexts: [{ call_id: "c0", references: [{ memory_id: "m0" }] }] } } } as never;
    const lookups = roundLookups(ids => { checkedAfter = [...ids]; }, () => { openedCalled = true; });
    const baseTools = lookups.through({
      list: async () => ({ items: [{ memory_id: "m1", used_in: "this_project", text: ++listCalls === 1 ? BODY : "REDACTED", version: listCalls }] }),
    });
    const binding = createRunMemoryBinding(recipe, () => undefined, () => {});
    binding.bind(runWithPrior, { expand: async () => ({ receiptId: "r-erased", outcome: "failed" as const, errorCode: "STORAGE_CONFLICT", queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 }) } as never);
    const wrapped = binding.client({ discover: async () => [], invoke: async () => assert.fail("unused"), memory: baseTools });
    const executors = memoryExecutors("assistant", wrapped.memory, run => runTool(run, "op-erased"), () => "feedback");
    await assert.rejects(
      executors[MEMORY_TOOLS.list]!({ args: { card_id: CARDS[0]! }, signal: new AbortController().signal, callId: "c-erased" } as never),
      (error: unknown) => (error as { code?: string }).code === "actions.unavailable" && !String((error as Error).message).includes(BODY),
      "concurrent erase/change under STORAGE_CONFLICT must fail closed without leaking stale plaintext",
    );
    assert.equal(openedCalled, false);
    checkedAfter = [];
    lookups.assertCurrent();
    assert.deepEqual(checkedAfter, []);
  }

  // Legitimate budget-omitted (accounted in receipt.omitted) and CONTEXT_BUDGET_EXCEEDED receipts:
  // inline when standing, and fail closed with memory.forbidden when revoked mid-lookup.
  for (const receipt of [
    { receiptId: "r5-omitted", outcome: "none" as const, queued: [], omitted: [{ ref: { kind: "memory" as const, id: "m1", revision: 1 as const }, version: 1 }], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
    { receiptId: "r6", outcome: "failed" as const, errorCode: "CONTEXT_BUDGET_EXCEEDED", queued: [], omitted: [], tokens: 0, basis: "estimated" as const, remainingTokens: 0 },
  ]) {
    // Standing: allowed to inline.
    {
      let openedCalled = false, checkedAfter: string[] = [];
      const lookups = roundLookups(ids => { checkedAfter = [...ids]; }, () => { openedCalled = true; });
      const baseTools = lookups.through({
        list: async () => ({ items: [{ memory_id: "m1", used_in: "this_project", text: BODY, version: 1 }] }),
      });
      const binding = createRunMemoryBinding(recipe, () => undefined, () => {});
      binding.bind(dummyRun, { expand: async () => receipt } as never);
      const wrapped = binding.client({ discover: async () => [], invoke: async () => assert.fail("unused"), memory: baseTools });
      const executors = memoryExecutors("assistant", wrapped.memory, run => runTool(run, "op-ok"), () => "feedback");
      const out = await executors[MEMORY_TOOLS.list]!({ args: { card_id: CARDS[0]! }, signal: new AbortController().signal, callId: "c-ok" } as never) as string;
      assert.ok(out.includes(BODY), `standing ${receipt.receiptId} should inline text`);
      assert.equal(openedCalled, true);
      checkedAfter = [];
      lookups.assertCurrent();
      assert.deepEqual(checkedAfter, ["m1"], `standing ${receipt.receiptId} records shown/opened for roundLookups`);
    }

    // Revoked mid-lookup: fail closed with memory.forbidden.
    let revoked = false, openedCalled = false, checkedAfter: string[] = [];
    const lookups = roundLookups(ids => {
      checkedAfter = [...ids];
      if (revoked && ids.includes("m1")) throw Object.assign(new Error("revoked"), { code: "memory.forbidden" });
    }, () => { openedCalled = true; });
    const baseTools = lookups.through({
      list: async () => ({ items: [{ memory_id: "m1", used_in: "this_project", text: BODY, version: 1 }] }),
    });
    const binding = createRunMemoryBinding(recipe, () => undefined, () => {});
    binding.bind(dummyRun, {
      expand: async () => {
        revoked = true;
        return receipt;
      },
    } as never);
    const wrapped = binding.client({ discover: async () => [], invoke: async () => assert.fail("unused"), memory: baseTools });
    const executors = memoryExecutors("assistant", wrapped.memory, run => runTool(run, "op-2"), () => "feedback");
    await assert.rejects(
      executors[MEMORY_TOOLS.list]!({ args: { card_id: CARDS[0]! }, signal: new AbortController().signal, callId: "c2" } as never),
      (error: unknown) => (error as { code?: string }).code === "memory.forbidden" && !String((error as Error).message).includes(BODY),
    );
    assert.equal(openedCalled, false, "revoked memory must not be recorded in opened");
    revoked = false;
    checkedAfter = [];
    lookups.assertCurrent();
    assert.deepEqual(checkedAfter, [], "revoked memory must not be recorded in shown");
  }
});

test("one kept for a plugin's work alone is brought by the runtime while the person is on that plugin's page, and answered in the look-up elsewhere", { timeout: 120_000 }, async t => {
  const { f, sent, manager, round } = await scripted(t), text = "提交说明先写改了什么";
  await manager().invoke(memoryActions.write, { text, kind: "convention", spaces: [f.project.project_id], card_id: CARDS[1]!, applies: { plugin_ids: [CODING] } });
  const look = async (context?: object) => {
    const talk = assistantTalk(f), view = await round({ say: words => talk.say(words, context) }, [open(CARDS[1]!)]);
    assert.equal(view.phase, "completed", view.stop_reason ?? undefined);
    return [words(sent.at(-1)!).includes(text), answers(sent.at(-1)!).includes(text)];
  };
  assert.deepEqual(await look({ source: { surface: CODING, plugin_id: CODING, title: "Coding" }, captured_at: new Date().toISOString() }), [true, false], "the answer that stays in the conversation has not its words");
  assert.deepEqual(await look(), [false, true]);
});

test("P1-14 always-referenced memories do not write memory_uses or advance looked_at/last_used after a turn", { timeout: 120_000 }, async t => {
  const { f, sent, manager, keep, round } = await scripted(t), text = "动线上数据前先问我";
  const alwaysId = await keep(text);
  await manager().invoke(memoryActions.change, { memory_id: alwaysId, action: "always", always: true });
  const readItem = async () => (await manager().invoke(memoryActions.list, {})).items.find(one => one.memory_id === alwaysId)!;
  const before = await readItem();
  assert.equal(before.last_used, null, "never actively opened before the turn");

  const view = await round(assistantTalk(f), []);
  assert.equal(view.phase, "completed", view.stop_reason ?? undefined);
  assert.ok(words(sent[0]!).includes(text), "always memory is injected at round start");
  assert.deepEqual([view.memory_recalled?.injected.map(one => one.memory_id), view.memory_carried], [[alwaysId], undefined], "UI still treats it as this round's own");

  const after = await readItem();
  assert.equal(after.last_used, null, "always memory must not write a memory_uses receipt");
  assert.equal(after.looked_at, before.looked_at, "always memory must not advance looked_at on turn completion");
});
