import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import type { MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantHandoffPreview, AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PERMISSIONS, MEMORY_PROVIDER_ID, memoryActions, type MemoryBoard, type MemoryConversation, type MemoryRound, type MemorySignalResult, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { codingPrompts } from "./fixtures/shipped-prompts.js";
import { isMemoryExtract } from "./fixtures/memory-extract.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { roundMaterial } from "./fixtures/round-parts.js";
import { memoryServiceHome, originalMemorySources, scriptedMemoryExtraction } from "./fixtures/memory-service-home.js";
import { testProjectReference } from "./fixtures/test-home.js";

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
  assert.deepEqual((await service.recall(quiet, { card_id: "unfiled" })).items.map(one => one.text), ["周报先写风险"], "what was kept before is still used");
  assert.equal((await service.change(quiet, { memory_id: known.memory_id, action: "disable" })).memory!.state, "disabled", "taking one back leaves nothing new behind");

  assert.equal((await service.write(open, asked, { originals: [asked.said] })).outcome, "written", "the conversation next to it is not in it");
  assert.equal((await service.write(person, { spaces: [PROJECT], text: "自己写的" })).outcome, "written");
});

test("with nothing from before either, its AI is given no memory at all, by any way of asking", { timeout: 60_000 }, async t => {
  const { service } = await home(t), quiet = talking("quiet"), query = { card_id: "unfiled" };
  const { memory_id } = (await service.write(person, { spaces: ["*"], text: "周报先写风险" })).memory!;
  service.saveConversation(person, "quiet", { incognito: true, no_earlier: true });
  assert.deepEqual(service.bindableSpaces(quiet), []);
  const run = await service.forRun({ ...quiet, spaces: undefined }, {});
  assert.deepEqual([run?.spaces, run?.pinned, run?.directory], [[], [], undefined], "a round started in it binds nothing");
  // A round already running when the person chose it holds the spaces it was started with: its next read is refused.
  for (const read of [service.recall(quiet, query), service.list(quiet)]) await assert.rejects(read, { code: "memory.forbidden" });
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
  assert.deepEqual(await learn(talking("quiet", { said_at: new Date(Date.now() + 1000).toISOString() })), ["written"]);
});

test("it goes on where the conversation does: in a new session of it, in a branch until that is chosen for, and in what another plugin took from it", { timeout: 60_000 }, async t => {
  // Each by the ids the Agent Host gives (`answersTo`): "later" is "first" gone on in a new session, and "there" was handed over by it.
  const at: Record<string, string[][]> = { first: [["first"]], later: [["first"]], branch: [["branch", "first"]], there: [["there"], ["first"]], helper: [["there"], ["first"]] };
  const env = await memoryServiceHome(t, { projects: [PROJECT], projectTitle: async () => "Q4 plan", answersTo: id => at[id] }), service = await env.open();
  const set = (id: string, incognito: boolean, no_earlier = false) => service.saveConversation(person, id, { incognito, no_earlier });
  const quiet = () => Object.keys(at).filter(id => service.conversation(person.actor_id, id).incognito), kept = async (id: string) => (await service.write(talking(id, { said_at: new Date().toISOString() }), { text: `周报用短句 ${id}`, said: `周报用短句 ${id}` }, { originals: [`周报用短句 ${id}`] })).outcome;
  set("later", true, true);
  assert.deepEqual(quiet(), ["first", "later", "branch", "there", "helper"]);
  for (const id of Object.keys(at)) assert.deepEqual([await kept(id), service.bindableSpaces(talking(id))], ["refused", []], id);
  assert.throws(() => set("there", false), { code: "memory.forbidden", text_key: "workbench.memory.error.incognito-follows" }, "it is turned off where the work came from");
  set("branch", false);
  assert.deepEqual([quiet(), await kept("branch")], [["first", "later", "there", "helper"], "written"], "the branch has a choice of its own now");
  set("first", false); set("there", true);
  assert.deepEqual([quiet(), await kept("later"), await kept("helper")], [["there", "helper"], "written", "refused"], "and one another plugin took may be kept out alone");
});

test("the conversation it was taken from deleted, that one's choice holds here until this one is chosen for again; a branch takes what both had", { timeout: 60_000 }, async t => {
  // "there" was taken from "first", and that from "zero"; "branch" is one of "there".
  const at: Record<string, string[][]> = { zero: [["zero"]], first: [["first"], ["zero"]], there: [["there"], ["first"], ["zero"]], branch: [["branch", "there", "first", "zero"]] };
  const env = await memoryServiceHome(t, { projects: [PROJECT], projectTitle: async () => "Q4 plan", answersTo: id => at[id] }), service = await env.open();
  const set = (id: string, incognito: boolean, no_earlier = false) => service.saveConversation(person, id, { incognito, no_earlier }), of = (id: string) => service.conversation(person.actor_id, id);
  const during = () => new Date(Date.now() - 1).toISOString(), wait = () => new Promise(resolve => setTimeout(resolve, 5));
  set("there", true); set("there", false); await wait();
  set("first", true, true); set("zero", true);
  const quiet = { incognito: true, no_earlier: true };
  assert.deepEqual([of("there"), of("branch")], [quiet, quiet]);
  at.there = [["there", "first", "zero"]];
  assert.deepEqual(of("there"), quiet, "an older choice here takes the place of neither");
  await wait(); const said_at = during(); set("there", false);
  assert.deepEqual([of("there").incognito, service.keeps(talking("there", { said_at })), service.keeps(talking("there", { said_at: new Date(Date.now() + 1).toISOString() }))], [false, false, true]);
  assert.deepEqual(of("branch").incognito, false, "a branch goes by what it came from");
});

test("moved to another conversation, when it was turned off goes along: what was said before is not kept there either", { timeout: 60_000 }, async t => {
  const { service } = await home(t), later = () => new Date(Date.now() + 1000).toISOString(), state = (id: string) => service.conversationState(person.actor_id, id);
  service.saveConversation(person, "talk", { incognito: true, no_earlier: false });
  service.saveConversation(person, "talk", { incognito: false, no_earlier: false });
  const { ended_at } = state("talk"); assert.ok(ended_at);
  service.saveConversation(person, "moved", state("talk"));
  assert.deepEqual([state("moved").ended_at, service.keeps(talking("moved")), service.keeps(talking("moved", { said_at: later() }))], [ended_at, false, true]);
  service.saveConversation(person, "fresh", state("nothing-chosen"));
  assert.equal(service.keeps(talking("fresh")), true, "with nothing ever chosen nothing goes along");
});

test("turned off, what an AI asks to keep says when the person said it: from before, or with no saying when, it is not kept", { timeout: 60_000 }, async t => {
  const { service } = await home(t), text = "我在面试别的公司", said = { text, said: text }, quiet = talking("quiet"), options = { originals: [text] };
  service.saveConversation(person, "quiet", { incognito: true, no_earlier: false });
  const during = new Date(Date.now() - 1000).toISOString();
  service.saveConversation(person, "quiet", { incognito: false, no_earlier: false });
  for (const caller of [quiet, { ...quiet, said_at: during }]) {
    assert.deepEqual([service.keeps(caller), (await service.write(caller, said, options)).incognito], [false, true]);
    await assert.rejects(service.propose(caller, { text, kind: "preference", basis: "inferred", why: "说过", from: "work" }), SECRET);
  }
  assert.equal((await service.write({ ...quiet, said_at: new Date(Date.now() + 1000).toISOString() }, said, options)).outcome, "written");
  assert.equal(service.keeps(talking("never")), true, "a conversation that never was in it needs no such thing");
});

test("interface signals from an incognito conversation (or one taken from it) are not counted or suggested, even as the person", { timeout: 60_000 }, async t => {
  const at: Record<string, string[][]> = { first: [["first"]], there: [["there"], ["first"]], open: [["open"]] };
  const env = await memoryServiceHome(t, { projects: [PROJECT], projectTitle: async () => "Q4 plan", answersTo: id => at[id] }), service = await env.open();
  const report = (tag: string, index: number) => ({
    event_id: `evt-${tag}-${index}`, signal: "accepted" as const,
    subject: { capability_id: "pages.polish", label: "润色" },
    situation: { plugin_id: CODING, object_kind: "note", label: "文档" },
    occurrence: `occ-${tag}-${index % 2}`,
  });
  const off = { state: "off", count: 0, distinct: 0, candidate_id: null, threshold: { count: 3, distinct: 2 } };
  service.saveConversation(person, "first", { incognito: true, no_earlier: false });
  for (const session_id of ["first", "there"]) {
    for (let i = 1; i <= 3; i++) assert.deepEqual(await service.signal({ ...person, session_id }, report(session_id, i)), off);
  }
  assert.deepEqual(await service.candidates(person), []);

  const during = new Date(Date.now() - 1000).toISOString();
  service.saveConversation(person, "first", { incognito: false, no_earlier: false });
  assert.deepEqual(await service.signal({ ...person, session_id: "first" }, report("no-date", 1)), off);
  assert.deepEqual(await service.signal({ ...person, session_id: "first", said_at: during }, report("before-off", 1)), off);
  assert.deepEqual(await service.candidates(person), []);

  const after = new Date(Date.now() + 1000).toISOString();
  const firstAfter = await service.signal({ ...person, session_id: "first", said_at: after }, report("after", 1));
  const secondAfter = await service.signal({ ...person, session_id: "first", said_at: after }, report("after", 2));
  const thirdAfter = await service.signal({ ...person, session_id: "first", said_at: after }, report("after", 3));
  assert.deepEqual([firstAfter.state, firstAfter.count, secondAfter.count, thirdAfter.count], ["counted", 1, 2, 3], "incognito signals never incremented the counter");
  assert.ok(thirdAfter.candidate_id);
  assert.equal((await service.signal({ ...person, session_id: "open" }, report("open", 1))).state, "counted", "a never-incognito conversation still counts signals");
  assert.equal((await service.signal(person, report("plain", 1))).state, "counted", "a signal outside any conversation still counts");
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
  assert.ok(!f.providerRequests.some(isMemoryExtract), "nothing is learned from it");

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
  assert.ok(tried, "Coding's AI had the tool"); assert.match(told, /Incognito mode preserves the conversation/);
  assert.deepEqual([(await f.web.get<MemoryBoard>("/api/memory/board")).rows, await memoryHostFor(f.host)!.service.candidates({ ...person, project_id: project })], [[], []]);

  const base = `/api/memory/sessions/coding/${CODING}/${session}`, round = async () => (await f.call<MemoryRound>(project, base + "/round")).body.conversation;
  assert.deepEqual(await round(), { incognito: true, no_earlier: false });
  for (let i = 1; i <= 3; i++) {
    const reported = await f.call<MemorySignalResult>(project, base + "/signals", {
      event_id: `evt-coding-incog-${i}`, signal: "accepted",
      subject: { capability_id: "pages.polish", label: "润色" },
      situation: { plugin_id: CODING, object_kind: "note", label: "文档" },
      occurrence: `occ-${i % 2}`,
    });
    assert.deepEqual([reported.status, reported.body], [200, { state: "off", count: 0, distinct: 0, candidate_id: null, threshold: { count: 3, distinct: 2 } }]);
  }
  assert.deepEqual(await memoryHostFor(f.host)!.service.candidates({ ...person, project_id: project }), []);
  const next = await f.call<{ conversation: MemoryConversation }>(project, base + "/conversation", { incognito: true, no_earlier: true });
  assert.deepEqual([next.status, next.body.conversation, await round()], [200, { incognito: true, no_earlier: true }, { incognito: true, no_earlier: true }]);
  assert.deepEqual((await f.call<AssistantWorkView>(project, `/api/assistant/works/${work_id}`)).body.remembering, { incognito: true, no_earlier: true }, "the work shows what Coding's page chose");
  assert.equal((await f.call(project, base + "/conversation", { no_earlier: true })).status, 400);
  assert.notEqual((await f.call(f.other.project_id, base + "/conversation", { incognito: false })).status, 200, "another project's page does not change it");
  // What the person notes on the conversation's own page is theirs, not the AI's.
  const own = await f.call<MemoryWriteResult>(project, base + "/items", { text: "这次先不动样式", kind: "convention", classification: { scenes: ["coding"], lifecycle: "session" }, expires_at: "2099-01-01T00:00:00.000Z", operation_id: randomUUID() });
  assert.deepEqual([own.status, own.body.outcome], [200, "written"]);
});

test("it is one choice for the work: handed to Coding and back, it holds where the work goes on, on or off", { timeout: 120_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("好的。"), { memoryExtractAside: true }), project = f.project.project_id;
  const send = (body: object) => f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, ...body });
  const sent = await send({ text: "先看一下", remembering: { incognito: true } }), { work_id } = sent.body.work, at = `/api/assistant/works/${work_id}`;
  await finished(f, work_id);
  const over = async (to: object) => { const { status, body } = await f.call<AssistantWorkView>(project, at + "/handover", { to, mode: "discuss" }); assert.equal(status, 200, JSON.stringify(body)); return body; };
  const handed = await over({ kind: "plugin", plugin_id: CODING });
  assert.deepEqual(handed.remembering, { incognito: true, no_earlier: false }, "before Coding has begun");
  assert.equal((await send({ work_id, text: "接着改" })).status, 200); await finished(f, work_id);
  const session = (handed.work.executor as { session_id: string }).session_id, there = async () => (await f.call<MemoryRound>(project, `/api/memory/sessions/coding/${CODING}/${session}/round`)).body.conversation;
  assert.deepEqual(await there(), { incognito: true, no_earlier: false });
  assert.equal((await f.call(project, at + "/remembering", { incognito: false })).status, 200);
  assert.deepEqual([(await there()).incognito, (await over({ kind: "assistant" })).remembering], [false, { incognito: false, no_earlier: false }]);
  assert.equal((await f.call(project, at + "/remembering", { incognito: true, no_earlier: true })).status, 200);
  await over({ kind: "plugin", plugin_id: CODING });
  assert.equal((await send({ work_id, text: "再改一处" })).status, 200); await finished(f, work_id);
  assert.deepEqual(await there(), { incognito: true, no_earlier: true });
});

test("what it hands out, and the new chat it goes on in, are in it too", { timeout: 120_000 }, async t => {
  let handed = false;
  const f = await codingProductHost(t, request => {
    if (handed || !(request.tools ?? []).some(tool => tool.name === "delegate-work")) return cogniaModelResponse("好的。");
    handed = true;
    return cogniaScriptedResponse({ name: "delegate-work", input: { title: "核对时长", brief: "核对时长再交回", acceptance: "时长明确" } });
  }, { memoryExtractAside: true }), project = f.project.project_id;
  const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text: "把时长核对一下", remembering: { incognito: true, no_earlier: true } });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  const { work_id } = sent.body.work, choice = { incognito: true, no_earlier: true }, view = await finished(f, work_id);
  assert.equal(view.delegated?.length, 1, "it handed one piece out");
  assert.deepEqual((await finished(f, view.delegated![0]!.work_id)).remembering, choice);
  const other = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text: "先看一下", remembering: choice });
  await finished(f, other.body.work.work_id);
  const at = `/api/assistant/works/${other.body.work.work_id}/handoff`, preview = await f.call<AssistantHandoffPreview>(project, at);
  const next = await f.call<{ work_id: string }>(project, at, { revision: preview.body.revision, omit: [] });
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.deepEqual((await f.call<AssistantWorkView>(project, `/api/assistant/works/${next.body.work_id}`)).body.remembering, choice);
});

// The brief is the AI's: what the person said in 无痕 may be in it, and that is no message of theirs from afterwards.
test("a part handed out once it is off keeps nothing its brief repeats from before; what the person said since is kept as they said it", { timeout: 180_000 }, async t => {
  const SAID = "我在面试别的公司", PARAPHRASED = "用户在准备跳槽面试", POST = "接着核对今天的周报", SINCE = "周报先写风险", told: string[] = []; let member = "", looks = 0;
  const attempts = [
    { text: SAID, said: SAID },
    { text: PARAPHRASED, said: POST },
    { text: SAID, said: POST },
    { text: SINCE, said: SINCE },
  ];
  const f = await codingProductHost(t, request => {
    if (!request.tools?.length) return cogniaModelResponse("{}");
    const messages = JSON.stringify(request.messages);
    if (messages.includes("CHECK_THE_NOTICE") && !messages.includes("HAND_IT_OUT")) {
      if (messages.includes('"tool_result"')) told.push(JSON.stringify(request.messages.at(-1)));
      const input = attempts[looks++];
      return input ? cogniaScriptedResponse({ name: "remember", input }) : cogniaModelResponse("看过了。");
    }
    if (!messages.includes("HAND_IT_OUT")) return cogniaModelResponse("好的。");
    const step = messages.split('"tool_use"').length;
    if (step === 1) return cogniaScriptedResponse({ name: "board-open", input: { id: "notice", title: "看通知", onFailure: "block-for-human" } });
    if (step === 2) return cogniaScriptedResponse({ name: "delegate-work", input: { title: "通知", brief: `CHECK_THE_NOTICE：${SAID}；${SINCE}`, acceptance: "看过", role: member } });
    return cogniaModelResponse("在看了。");
  }, { memoryExtractAside: true }), project = f.project.project_id, people = openCharacters(f.home, LOCAL_PERSON_ACTOR_ID);
  member = `project:${people.service.roles.addMember(project, people.service.create({ title: "校对", instructions: "逐行看。", host_tools: ["read-file"] }).character_id).current.member_id}`; people.close();
  const { session } = (await f.call<{ session: { session_id: string } }>(project, `/api/plugins/${CODING}/sessions`, {})).body, at = `/api/memory/sessions/coding/${CODING}/${session.session_id}`;
  const choose = async (incognito: boolean) => { const { status, body } = await f.call(project, at + "/conversation", { incognito }); assert.equal(status, 200, JSON.stringify(body)); };
  const say = async (task: string) => {
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `/api/plugins/${CODING}/sessions/${session.session_id}/runs`, { task, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
      original_input: { input_id: randomUUID(), text: task } });
    assert.equal(started.status, 200, JSON.stringify(started.body)); assert.equal((await f.ended(started.body.run.ref)).phase, "completed");
  };
  await say("先看看"); await choose(true); await say(SAID); await choose(false);
  await say(POST);
  await say(`HAND_IT_OUT ${SINCE}`);
  for (const end = Date.now() + 60_000; told.length < attempts.length && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(told.length, attempts.length);
  for (let i = 0; i < 3; i++) assert.match(told[i]!, /Incognito mode preserves the conversation/);
  assert.doesNotMatch(told[3]!, /Incognito mode preserves the conversation/);
  assert.deepEqual((await memoryHostFor(f.host)!.service.candidates({ ...person, project_id: project })).map(one => one.text), [SINCE]);
});

test("a branched conversation with a post-incognito message of its own still refuses incognito secrets and paraphrases from its parent", { timeout: 120_000 }, async t => {
  const SAID = "我在面试别的公司", PARAPHRASED = "用户在准备跳槽面试", AFTER = "帮我整理今天周报";
  const f = await codingProductHost(t, () => cogniaModelResponse("好的。"), { memoryExtractAside: true }), project = f.project.project_id;
  const { session } = (await f.call<{ session: { session_id: string } }>(project, `/api/plugins/${CODING}/sessions`, {})).body, at = `/api/memory/sessions/coding/${CODING}/${session.session_id}`;
  const choose = async (incognito: boolean) => { const { status, body } = await f.call(project, at + "/conversation", { incognito }); assert.equal(status, 200, JSON.stringify(body)); };
  const say = async (task: string) => {
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `/api/plugins/${CODING}/sessions/${session.session_id}/runs`, { task, intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
      original_input: { input_id: randomUUID(), text: task } });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const view = await f.ended(started.body.run.ref);
    assert.equal(view.phase, "completed");
    return view.ref;
  };
  await say("先看看");
  await choose(true);
  const anchor = await say(SAID);
  await choose(false);
  const system = ensureSystemAgentService(f.host, f.home), adapter = system.agentHost.adapter("prologue");
  const branch = await adapter.conversation!.fork({ runtime_id: "prologue", session_id: anchor.session_id }, anchor.run_id);
  const { owner } = await adapter.readSession(branch);
  const original = { input_id: randomUUID(), text: AFTER, written_by: "person" as const, occurred_at: new Date().toISOString() };
  const postOff = await system.agentHost.start("prologue", {
    ...owner, session: branch, directory: { canonical_path: f.directory, realpath_verified: true }, role_id: "builder",
    task: AFTER, original_input: original,
  }, { manifest: codingAgentManifest, prompts: codingPrompts, authorizedDirectories: [f.directory], original_input: { ...original, install_id: owner.install_id } });
  assert.equal((await f.ended(postOff.ref)).phase, "completed");
  const recipe = await memoryHostFor(f.host)!.service.forRun({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project, consumer: "agent", plugin_id: CODING, session_id: branch.session_id }, {});
  assert.ok(recipe);
  const agentCaller: ActionCallContext = { actor_id: "agent:coding-branch", project_id: project, audience: "agent", principal: { kind: "assistant" }, permissions: [...MEMORY_PERMISSIONS],
    runtime_session_id: branch.session_id, runtime_memory: { plugin_id: CODING, current_scene: recipe.current_scene, spaces: recipe.spaces } };
  const client = f.host.actionClient(await testProjectReference(f.host, f.home)(project));
  const write = (input: { text: string; said: string }) => client.invoke(agentCaller, { capability_id: memoryActions.write.capability_id, provider_id: MEMORY_PROVIDER_ID }, input) as Promise<MemoryWriteResult>;

  const verbatimFromParent = await write({ text: SAID, said: AFTER });
  assert.deepEqual([verbatimFromParent.outcome, verbatimFromParent.incognito], ["refused", true]);
  const paraphrasedFromParent = await write({ text: PARAPHRASED, said: AFTER });
  assert.deepEqual([paraphrasedFromParent.outcome, paraphrasedFromParent.incognito], ["refused", true]);
  assert.deepEqual(await memoryHostFor(f.host)!.service.candidates({ ...person, project_id: project }), []);

  const verbatimPostOff = await write({ text: AFTER, said: AFTER });
  assert.equal(verbatimPostOff.outcome, "candidate");
  assert.deepEqual((await memoryHostFor(f.host)!.service.candidates({ ...person, project_id: project })).map(one => one.text), [AFTER]);
});

test("a part Coding hands to a role is in it with the conversation: nothing kept from it, nothing from before given to it, also when chosen while the part works", { timeout: 180_000 }, async t => {
  const told: string[] = [], turns: string[][] = []; let member = "", quiet = async () => {};
  const f = await codingProductHost(t, async request => {
    if (!request.tools?.length) return cogniaModelResponse("{}");
    const messages = JSON.stringify(request.messages);
    if (messages.includes("CHECK_THE_NOTICE") && !messages.includes("PREPARE_THE_EVENT")) {
      turns.push(toolsOf(request));
      if (turns.length === 1) { await quiet(); return cogniaScriptedResponse({ name: "remember", input: { text: "通知先写时间", said: "CHECK_THE_NOTICE" } }); }
      told.push(messages); return cogniaModelResponse("看过了。");
    }
    const step = JSON.stringify(request.messages).split('"tool_use"').length;
    if (step === 1) return cogniaScriptedResponse({ name: "board-open", input: { id: "notice", title: "看通知", onFailure: "block-for-human" } });
    if (step === 2) return cogniaScriptedResponse({ name: "delegate-work", input: { title: "通知", brief: "CHECK_THE_NOTICE", acceptance: "看过", role: member } });
    return cogniaModelResponse("在看了。");
  }, { memoryExtractAside: true }), project = f.project.project_id, people = openCharacters(f.home, LOCAL_PERSON_ACTOR_ID);
  member = `project:${people.service.roles.addMember(project, people.service.create({ title: "校对", instructions: "逐行看。", host_tools: ["read-file"] }).character_id).current.member_id}`; people.close();
  await f.web.post("/api/memory/items", { text: "回答先给结论", kind: "convention", spaces: ["*"] });
  const { session } = (await f.call<{ session: { session_id: string } }>(project, `/api/plugins/${CODING}/sessions`, {})).body, at = `/api/memory/sessions/coding/${CODING}/${session.session_id}`;
  quiet = async () => { assert.equal((await f.call(project, at + "/conversation", { incognito: true, no_earlier: true })).status, 200); };
  const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `/api/plugins/${CODING}/sessions/${session.session_id}/runs`, { task: "PREPARE_THE_EVENT", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body)); assert.equal((await f.ended(started.body.run.ref)).phase, "completed");
  for (const end = Date.now() + 60_000; !told.length && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(turns[0]?.includes("remember"), JSON.stringify(turns)); assert.match(told[0]!, /Incognito mode preserves the conversation/); assert.ok(!told[0]!.includes("回答先给结论"));
  assert.deepEqual([(await f.web.get<MemoryBoard>("/api/memory/board")).rows.map(row => row.text), await memoryHostFor(f.host)!.service.candidates({ ...person, project_id: project })], [["回答先给结论"], []]);
});

for (const carrier of ["assistant", "coding", "the assistant, then Coding took over,"] as const) test(`said to ${carrier} while it was on, it is not kept when asked for afterwards; said again, it is`, { timeout: 150_000 }, async t => {
  const SAID = "我在面试别的公司", PARAPHRASED = "用户在准备跳槽面试", AFTER = "帮我看看今天的安排", AGAIN = "记住：周报先写风险", told: string[] = []; let asks: Array<{ text: string; said: string }> = [], offered: string[] = [];
  const f = await codingProductHost(t, request => {
    const names = (request.tools ?? []).map(tool => tool.name);
    if (!names.includes("list-memories")) return cogniaModelResponse("好的。");
    const last = JSON.stringify(request.messages.at(-1));
    if (last.includes('"tool_result"')) told.push(last);
    offered = names;
    const input = asks.shift();
    return input && names.includes("remember") ? cogniaScriptedResponse({ name: "remember", input }) : cogniaModelResponse("好的。");
  }, { memoryExtractAside: true }), project = f.project.project_id;
  const send = async (body: object) => { const sent = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, ...body }); assert.equal(sent.status, 200, JSON.stringify(sent.body)); await finished(f, sent.body.work.work_id); return sent.body.work.work_id; };
  const work_id = await send({ text: SAID, remembering: { incognito: true }, ...(carrier === "coding" ? { executor: { kind: "plugin", plugin_id: CODING }, mode: "discuss" } : {}) });
  assert.equal((await f.call(project, `/api/assistant/works/${work_id}/remembering`, { incognito: false })).status, 200);
  // What goes over to Coding has the earlier words in it.
  if (carrier.includes("took over")) assert.equal((await f.call(project, `/api/assistant/works/${work_id}/handover`, { to: { kind: "plugin", plugin_id: CODING }, mode: "discuss" })).status, 200);
  const waiting = async () => (await memoryHostFor(f.host)!.service.candidates({ ...person, project_id: project })).map(one => one.text), kept = async () => (await f.web.get<MemoryBoard>("/api/memory/board")).rows.map(row => row.text);
  asks = [
    { text: SAID, said: SAID },
    { text: PARAPHRASED, said: AFTER },
    { text: SAID, said: AFTER },
  ];
  await send({ work_id, text: AFTER });
  assert.equal(told.length, 3);
  for (const reply of told) assert.match(reply, /Incognito mode preserves the conversation/);
  assert.ok(!offered.includes("suggest-memory"), "nor is it asked to suggest anything: nobody could say from when");
  assert.deepEqual([await kept(), await waiting()], [[], []]);
  asks = [{ text: "周报先写风险", said: AGAIN }];
  await send({ work_id, text: AGAIN });
  // What a plugin's AI asks to keep always waits for the person.
  assert.deepEqual(carrier === "assistant" ? await kept() : await waiting(), [carrier === "assistant" ? AGAIN : "周报先写风险"]);
});
