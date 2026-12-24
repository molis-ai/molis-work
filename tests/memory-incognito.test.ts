import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryBoard, MemoryConversation, MemoryRound, MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { roundMaterial } from "./fixtures/round-parts.js";
import { memoryServiceHome, originalMemorySources, scriptedMemoryExtraction } from "./fixtures/memory-service-home.js";

// 无痕 (116-3): what one conversation leaves in the person's memory, and what its AI is given of it. The person's own pages are never in it.
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", PROJECT = "project-q4";
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, consumer: "ui", person: true };
const talking = (session_id: string, extra: Partial<MemoryCaller> = {}): MemoryCaller => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, consumer: "assistant", session_id, spaces: ["*", PROJECT], work: { work_id: `work-${session_id}`, title: "周报" }, ...extra });
const SECRET = { code: "memory.off", text_key: "workbench.memory.error.incognito" };

async function home(t: TestContext) {
  const sources = originalMemorySources([PROJECT]), model = scriptedMemoryExtraction();
  const env = await memoryServiceHome(t, { projects: [PROJECT], projectTitle: async () => "Q4 plan", sources: sources.port, generate: model.generate });
  return { service: await env.open(), sources, model };
}

test("in 无痕 an AI keeps nothing, however it asks; it still reads, may forget, and the person's own page is as always", { timeout: 60_000 }, async t => {
  const { service } = await home(t), quiet = talking("quiet"), open = talking("open");
  const known = (await service.write(person, { spaces: [PROJECT], text: "周报先写风险" })).memory!, off = (await service.write(person, { spaces: [PROJECT], text: "周报用表格" })).memory!;
  await service.change(person, { memory_id: off.memory_id, action: "disable" });
  assert.deepEqual(service.saveConversation(person, "quiet", { incognito: true, no_earlier: false }), { incognito: true, no_earlier: false });
  assert.throws(() => service.saveConversation(quiet, "quiet", { incognito: false, no_earlier: false }), { code: "memory.forbidden" }, "no AI turns it off");

  const asked = { text: "周报用短句", said: "周报用短句" }, refused = await service.write(quiet, asked, { originals: [asked.said] });
  assert.deepEqual([refused.outcome, refused.incognito, refused.memory, refused.candidate], ["refused", true, null, null]);
  await assert.rejects(service.propose(quiet, { text: asked.text, kind: "convention", basis: "explicit", why: "说过", from: "work" }), SECRET);
  await assert.rejects(service.offer(quiet, { text: asked.text, kind: "convention", basis: "explicit", why: "说过", from: "work" }), SECRET);
  await assert.rejects(service.change(quiet, { memory_id: off.memory_id, action: "enable" }), SECRET);
  assert.deepEqual([(await service.list(person)).items.map(one => one.text).sort(), await service.candidates(person)], [["周报先写风险", "周报用表格"], []]);
  assert.deepEqual((await service.recall(quiet, { query: "写周报 风险" })).items.map(one => one.text), ["周报先写风险"], "what was kept before is still used");
  assert.equal((await service.change(quiet, { memory_id: known.memory_id, action: "disable" })).memory!.state, "disabled", "taking one back leaves nothing new behind");

  assert.equal((await service.write(open, asked, { originals: [asked.said] })).outcome, "written", "the conversation next to it is not in it");
  assert.equal((await service.write(person, { spaces: [PROJECT], text: "自己写的" })).outcome, "written");
});

test("with nothing from before either, its AI is given no memory at all, by any way of asking", { timeout: 60_000 }, async t => {
  const { service } = await home(t), quiet = talking("quiet"), query = { query: "写周报 风险" };
  const { memory_id } = (await service.write(person, { spaces: ["*"], text: "周报先写风险" })).memory!;
  service.saveConversation(person, "quiet", { incognito: true, no_earlier: true });
  assert.deepEqual(service.bindableSpaces(quiet), []);
  const run = await service.forRun({ ...quiet, spaces: undefined }, query);
  assert.deepEqual([run?.spaces, run?.task], [[], false], "a round started in it binds nothing");
  // A round already running when the person chose it holds the spaces it was started with: its next read is refused.
  await assert.rejects(service.recall(quiet, query)); await assert.rejects(service.list(quiet));
  assert.deepEqual((await service.recall(talking("open"), query)).items.map(one => one.memory_id), [memory_id]);
  assert.deepEqual((await service.list(person)).items.map(one => one.memory_id), [memory_id]);
  assert.deepEqual(service.saveConversation(person, "quiet", { incognito: false, no_earlier: true }), { incognito: false, no_earlier: false }, "it is a choice inside 无痕 only");
  assert.deepEqual((await service.recall(quiet, query)).items.map(one => one.memory_id), [memory_id]);
});

test("nothing is learned from it, and what was said in it is not learned after it is turned off", { timeout: 60_000 }, async t => {
  const { service, sources, model } = await home(t), text = "以后周报都把风险放最前面";
  model.set([{ text, kind: "convention", basis: "explicit", quote: text }]);
  const learn = async (caller: MemoryCaller) => (await service.learnFromWork(caller, { said: [text], sources: [sources.add(randomUUID(), text)] })).learned.map(one => one.outcome);
  service.saveConversation(person, "quiet", { incognito: true, no_earlier: false });
  assert.deepEqual([service.worthLearning(talking("quiet"), [text]), await learn(talking("quiet"))], [false, []]);
  const during = new Date(Date.now() - 1000).toISOString();
  service.saveConversation(person, "quiet", { incognito: false, no_earlier: false });
  assert.deepEqual(await learn(talking("quiet", { said_at: during })), [], "a round that ends later was still said in it");
  assert.deepEqual(await learn(talking("quiet", { said_at: new Date(Date.now() + 1000).toISOString() })), ["candidate"]);
});

const toolsOf = (request: CodingProviderRequest) => (request.tools ?? []).map(tool => tool.name).filter(name => name === "remember" || name === "list-memories");
type Host = Awaited<ReturnType<typeof codingProductHost>>;
async function finished(f: Host, workId: string): Promise<AssistantWorkView> {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) {
    const { body } = await f.call<AssistantWorkView>(f.project.project_id, `/api/assistant/works/${workId}`);
    assert.ok(body.work, JSON.stringify(body)); if (body.work.state === "completed") return body;
  }
  throw new Error("The round did not end");
}

test("chosen before the first message, it holds from that message on; the AI is told, and turned off in the conversation the next round keeps again", { timeout: 120_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("好的。"), { memoryExtractAside: true }), project = f.project.project_id;
  const send = (body: object) => f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, ...body });
  await f.web.post("/api/memory/items", { text: "回答先给结论", kind: "convention", spaces: ["*"] });
  const sent = await send({ text: "记住：周报用短句", remembering: { incognito: true, no_earlier: true } });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const { work_id } = sent.body.work, view = await finished(f, work_id), first = f.requests.at(-1)!;
  assert.deepEqual([view.remembering, toolsOf(first)], [{ incognito: true, no_earlier: true }, []]);
  assert.deepEqual(roundMaterial(JSON.stringify(first), "memory-off"), { formation: false, suggestions: false, incognito: true, no_earlier: true });
  assert.ok(!JSON.stringify(first).includes("回答先给结论"));
  assert.ok(!f.providerRequests.some(body => body.includes("memory.extract")), "nothing is learned from it");

  const choose = (body: unknown) => f.call<AssistantWorkView>(project, `/api/assistant/works/${work_id}/remembering`, body);
  assert.equal((await choose({ incognito: "yes" })).status, 400);
  const off = await choose({ incognito: false });
  assert.deepEqual([off.status, off.body.remembering], [200, { incognito: false, no_earlier: false }]);
  assert.equal((await send({ work_id, text: "再看一遍" })).status, 200);
  await finished(f, work_id);
  assert.deepEqual(toolsOf(f.requests.at(-1)!).sort(), ["list-memories", "remember"]);
});

test("a work Coding carries is in it too: what Coding's AI asks to keep is refused and says why, and either page shows and changes the same choice", { timeout: 120_000 }, async t => {
  let tried = false, told = "";
  const f = await codingProductHost(t, request => {
    const messages = JSON.stringify(request.messages);
    if (messages.includes('"tool_result"')) told ||= messages;
    if (tried || !toolsOf(request).includes("remember")) return cogniaModelResponse("好的。");
    tried = true;
    return cogniaScriptedResponse({ name: "remember", input: { text: "改完先跑测试", said: "记住：改完先跑测试" } });
  }, { memoryExtractAside: true }), project = f.project.project_id;
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text: "记住：改完先跑测试", executor: { kind: "plugin", plugin_id: CODING }, mode: "discuss", remembering: { incognito: true } });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const { work_id, executor } = sent.body.work, view = await finished(f, work_id), session = (executor as { session_id: string }).session_id;
  assert.deepEqual(view.remembering, { incognito: true, no_earlier: false });
  assert.ok(tried, "Coding's AI had the tool"); assert.match(told, /made this conversation incognito/);
  assert.deepEqual([(await f.web.get<MemoryBoard>("/api/memory/board")).rows, await memoryHostFor(f.host)!.service.candidates({ ...person, project_id: project })], [[], []]);

  const base = `/api/memory/sessions/coding/${CODING}/${session}`, round = async () => (await f.call<MemoryRound>(project, base + "/round")).body.conversation;
  assert.deepEqual(await round(), { incognito: true, no_earlier: false });
  const next = await f.call<{ conversation: MemoryConversation }>(project, base + "/conversation", { incognito: true, no_earlier: true });
  assert.deepEqual([next.status, next.body.conversation, await round()], [200, { incognito: true, no_earlier: true }, { incognito: true, no_earlier: true }]);
  assert.equal((await f.call(project, base + "/conversation", { no_earlier: true })).status, 400);
  assert.notEqual((await f.call(f.other.project_id, base + "/conversation", { incognito: false })).status, 200, "another project's page does not change it");
  // What the person notes on the conversation's own page is theirs, not the AI's.
  const own = await f.call<MemoryWriteResult>(project, base + "/items", { text: "这次先不动样式", kind: "convention", classification: { scenes: ["coding"], lifecycle: "session" }, expires_at: "2099-01-01T00:00:00.000Z", operation_id: randomUUID() });
  assert.deepEqual([own.status, own.body.outcome], [200, "written"]);
});
