import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import { LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MEMORY_PROVIDER_ID, memoryActions, type MemoryCardAccess, type MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import type { AssistantSendResult, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { BroughtCategories, MemoryCaller, MemoryCardsPort } from "@molis-ai/molis-work-service-memory";
import { grantMcpAction } from "@molis-ai/molis-work-test-kit/local-host-http";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { memoryServiceHome, originalMemorySources, scriptedMemoryExtraction } from "./fixtures/memory-service-home.js";
import { createMemoryPromotion } from "../horizontal/memory/dist/forgetting.js";
import { createPrologueMemoryAuthority } from "../horizontal/agent-host/dist/adapters/prologue-memory-authority.js";
import { roundLookups } from "../horizontal/agent-host/dist/rounds/going-on.js";

// MR-20, MR-24: what the person closes or forgets while a round runs is out of its next model request, and the round goes on to its answer.
const CODING = "4195638c-0ef3-4d89-9f95-e97baad5e8c8", NOTICES = "system.assistant/conversation/notices", BODY = "通知先写时间";
type Home = Awaited<ReturnType<typeof codingProductHost>>;
const closing: Record<string, (f: Home, memory_id: string) => Promise<unknown>> = {
  "the memory is forgotten": (f, memory_id) => f.web.post("/api/memory/forget", { memory_ids: [memory_id], operation_id: randomUUID() }),
  "its card is closed to this reader": f => f.web.post("/api/memory/card-readers", { card_id: NOTICES, reader: CODING, opens: false }),
  "this reader is switched off": f => f.web.post(`/projects/${f.project.project_id}/api/memory/readers`, { scope: "project", reader: CODING, allowed: false }),
};
/** A Coding round whose model asks for what `calls` say, one after the other; `during` runs before the second is answered. */
async function round(t: TestContext, calls: readonly Parameters<typeof cogniaScriptedResponse>[0][], during: (f: Home, memory_id: string) => Promise<unknown>) {
  const turns: string[] = []; let kept = "";
  const f: Home = await codingProductHost(t, async (request: CodingProviderRequest) => {
    turns.push(JSON.stringify(request.messages));
    if (turns.length === 2) await during(f, kept);
    const call = calls[turns.length - 1];
    return call ? cogniaScriptedResponse(call) : cogniaModelResponse("核对完成。");
  }, { memoryExtractAside: true }), project = f.project.project_id;
  await grantMcpAction(f.web, { clientId: "agent:prologue", projectId: null, action: { capability_id: memoryActions.list.capability_id, provider_id: MEMORY_PROVIDER_ID } });
  kept = (await f.web.post<MemoryWriteResult>("/api/memory/items", { text: BODY, kind: "convention", spaces: [project], card_id: NOTICES })).memory!.memory_id;
  const created = await f.call<{ session: { session_id: string } }>(project, `/api/plugins/${CODING}/sessions`, { title: "活动通知" });
  const start = async () => {
    const started = await f.call<{ run: { ref: AgentRunRef } }>(project, `/api/plugins/${CODING}/sessions/${created.body.session.session_id}/runs`, {
      task: "核对项目记忆里通知怎么写。", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    return f.ended(started.body.run.ref);
  };
  return { f, turns, start };
}

/** What a look-up's answer in these messages has in it: a tool's result, not what a round is given as it starts. */
const looked = (messages: string) => (JSON.parse(messages) as { content: unknown }[]).some(({ content }) => Array.isArray(content) && content.some((one: { type?: string }) => one.type === "tool_result" && JSON.stringify(one).includes(BODY)));
/** Work whose first step is given to a sub-task, which looks something up twice; before its second answer `first` runs, then what it found is forgotten. */
async function handed(t: TestContext, plugin: string | null, child: string[], look: Parameters<typeof cogniaScriptedResponse>[0], seen = { parent: 0 }, first = async () => {}): Promise<Home> {
  let kept = "";
  const f: Home = await codingProductHost(t, async (request: CodingProviderRequest) => {
    if (!request.tools?.length) return cogniaModelResponse("{}");
    const messages = JSON.stringify(request.messages);
    if (messages.includes("HELPER_LOOKS") && !request.tools.some(tool => tool.name === "delegate-work")) {
      const at = child.push(messages);
      if (at === 2) { await first(); await f.web.post("/api/memory/forget", { memory_ids: [kept], operation_id: randomUUID() }); }
      return at < 4 ? cogniaScriptedResponse(look) : cogniaModelResponse("看过了。");
    }
    return ++seen.parent === 1 ? cogniaScriptedResponse({ name: "delegate-work", input: { subagent: { instruction: "HELPER_LOOKS：看看记着什么", idempotencyKey: "looks", ...(plugin ? {} : { background: true }) } } }) : cogniaModelResponse("好的。");
  }, { memoryExtractAside: true });
  kept = (await f.web.post<MemoryWriteResult>("/api/memory/items", { text: BODY, kind: "convention", spaces: [f.project.project_id], card_id: NOTICES })).memory!.memory_id;
  return f;
}

for (const [what, close] of Object.entries(closing)) test(`${what} while a round carries it: the next request is without it, and the round finishes`, { timeout: 60_000 }, async t => {
  const call = { name: "read-capability", input: { capability_id: memoryActions.list.capability_id, provider_id: MEMORY_PROVIDER_ID, input: { query: "通知" } } };
  const { turns, start } = await round(t, [call, call], close), view = await start();
  assert.equal(view.phase, "completed", view.stop_reason ?? undefined);
  assert.deepEqual(turns.map(one => one.includes(BODY)), [false, true, false]);
});

// What a look-up put into a tool's answer cannot be taken back out of the round (116-4 has the runtime put it in): the round goes no further.
for (const [what, close] of Object.entries(closing)) test(`${what} after the round looked it up: nothing more is sent, the round says it was cut off, and the next one goes on`, { timeout: 60_000 }, async t => {
  const look = { name: "list-memories", input: { query: "通知" } }, { turns, start } = await round(t, [look, look], close), view = await start();
  assert.deepEqual([view.phase, view.stop_category], ["failed", "interrupted"], view.stop_reason ?? undefined);
  assert.deepEqual(turns.map(one => one.includes(BODY)), [false, true], "the request after it was never sent");
  assert.equal((await start()).phase, "completed");
});

// MR-24: a sub-task looks up for itself, and the round it was handed out from may have ended, with another under way in the same conversation.
test("a sub-task of a Coding round that looked up what is then forgotten sends nothing more", { timeout: 120_000 }, async t => {
  const LOOK = { name: "list-memories", input: { query: "通知" } }, child: string[] = [], f = await handed(t, CODING, child, LOOK);
  const { body: { session } } = await f.call<{ session: { session_id: string } }>(f.project.project_id, `/api/plugins/${CODING}/sessions`, {});
  const started = await f.call<{ run: { ref: AgentRunRef } }>(f.project.project_id, `/api/plugins/${CODING}/sessions/${session.session_id}/runs`, { task: "派人看看记着什么", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  await f.ended(started.body.run.ref);
  assert.deepEqual(child.map(one => one.includes(BODY)), [false, true], "the request after it was never sent");
});

test("a helper that outlives its round is held to what it looked up, also once the next round has begun", { timeout: 120_000 }, async t => {
  const LOOK = { name: "list-memories", input: { query: "通知" } }, child: string[] = [], seen = { parent: 0 };
  let work = "";
  const f = await handed(t, null, child, LOOK, seen, async () => {
    for (const end = Date.now() + 30_000; seen.parent < 2 && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50));
    const next = seen.parent;
    await send({ work_id: work, text: "再说一句" });
    for (const end = Date.now() + 30_000; seen.parent === next && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(seen.parent > next, "the next round is under way");
  });
  const send = async (body: object) => { const sent = await f.call<AssistantSendResult>(f.project.project_id, "/api/assistant/send", { request_id: randomUUID(), scope: f.project.project_id, ...body }); assert.equal(sent.status, 200, JSON.stringify(sent.body)); return sent.body.work.work_id; };
  work = await send({ text: "派人看看记着什么" });
  for (const end = Date.now() + 60_000; child.length < 2 && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 50));
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 100))) {
    const { sdk_subtasks: found } = (await f.call<AssistantWorkView>(f.project.project_id, `/api/assistant/works/${work}`)).body;
    if (found && "children" in found && found.children.length && found.children.every(one => one.state !== "running")) break;
  }
  // What the look-up answered, not what a round is given as it starts.
  assert.deepEqual(child.map(one => looked(one)), [false, true], "nothing was sent after it was forgotten");
});

test("words taken out in the round itself do not stop it, and what is left of them is asked for from then on; a sub-task that looked them up has them still", async () => {
  const asked: (readonly string[])[] = [], call = {} as never, tools = { list: async () => ({ items: [] }), erase: async () => ({ erased: true, memory_id: "copy", text: "口令 ••••" }) };
  const lookups = roundLookups(ids => { asked.push([...ids].sort()); }), own = lookups.through(tools), child = lookups.through(tools, "sub-task");
  lookups.assertCurrent(); assert.deepEqual(asked, []);
  own.shown!(["password", "other"]); await own.erase!({ memory_id: "password", passage: "2580" }, call); lookups.assertCurrent();
  child.shown!(["password"]); lookups.assertCurrent();
  await own.erase!({ memory_id: "password", passage: "2580" }, call); lookups.assertCurrent();
  assert.deepEqual(asked, [["copy", "other"], ["copy", "other", "password"], ["copy", "other", "password"]]);
});

test("what a round looked up stands until the person takes it back from this reader; words they changed, and what the AI switched off, do not stop it", async t => {
  const env = await memoryServiceHome(t, { projects: ["here", "there"] }), service = await env.open();
  const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "ui", person: true }, mina = { id: "mina", title: "米娜" };
  const ai: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "assistant", session_id: "talk", spaces: ["*", "here"] };
  const write = async (text: string) => (await service.write(person, { text, spaces: ["here"] })).memory!.memory_id;
  const stands = (id: string, reader = ai) => { try { service.assertStands(reader, [id]); return true; } catch (error) { assert.equal((error as { code: string }).code, "memory.forbidden"); return false; } };
  const byAi = await write("周报用短句"), reworded = await write("海报用蓝色"), stopped = await write("封面用照片"), limited = await write("标题用问句");
  await service.change(ai, { memory_id: byAi, action: "disable" }); await service.change(person, { memory_id: reworded, action: "update", text: "海报用深蓝" });
  assert.deepEqual([stands(byAi), stands(reworded)], [true, true]);
  await service.forget({ ...person, operation_id: "forget-it" }, [byAi]);
  await service.change({ ...person, project_id: null }, { memory_id: reworded, action: "spaces", spaces: ["there"] });
  await service.change(person, { memory_id: stopped, action: "disable" });
  await service.change(person, { memory_id: limited, action: "spaces", spaces: ["here"], character: mina });
  assert.deepEqual([stands(byAi), stands(reworded), stands(stopped), stands(limited), stands(limited, { ...ai, character: mina })], [false, false, false, false, true]);
  await service.change(person, { memory_id: stopped, action: "enable" });
  assert.equal(stands(stopped), true, "switched on again it is given again");
});

test("assertStands stops a plugin reader on card downgrade full->usual and bridged fact move to personal, while keeping promoted preferences", { timeout: 60_000 }, async t => {
  const PERSONAL = PERSONAL_SPACE_PROJECT_ID;
  const opens = new Map<string, MemoryCardAccess>([[`${NOTICES} ${CODING}`, "full"]]);
  const brought: BroughtCategories[] = [{ provider_id: "system.assistant", name: "助理", categories: [{
    category_id: "conversation", suggests_everywhere: false, shown: { name: "会话", keeps: "会话", open_when: "会话" }, model: { keeps: "k", open_when: "o" },
    cards: [{ card_id: "notices", suggests_everywhere: false, shown: { name: "通知", keeps: "通知", open_when: "通知" }, model: { keeps: "k", open_when: "o" } }],
  }] }];
  const cards: MemoryCardsPort = { brought: () => brought, opens: (at, reader) => opens.get(`${at.card_id} ${reader.plugin_id ?? reader.consumer}`) ?? "usual", closed: at => [...opens].some(([key, open]) => key.startsWith(`${at.card_id} `) && open === "none") };
  const originals = originalMemorySources(["here"]), extraction = scriptedMemoryExtraction();
  const env = await memoryServiceHome(t, {
    projects: ["here", PERSONAL], cards, sources: originals.port, generate: extraction.generate,
    access: { crosses: project => project === "here", projects: () => ["here"] },
  }), service = await env.open();
  const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "ui", person: true };
  const plugin: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "agent", plugin_id: CODING, session_id: "talk", spaces: ["*", "here", PERSONAL] };
  const assistant: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "assistant", current_scene: "assistant" };
  const stands = (id: string, reader = plugin) => { try { service.assertStands(reader, [id]); return true; } catch (error) { assert.equal((error as { code: string }).code, "memory.forbidden"); return false; } };

  // 1) An experience used everywhere, on a card opened in full, stands until the card downgrades to usual; one of the project stands either way.
  const exp = (await service.write(person, { text: "上次部署前忘了清缓存", kind: "experience", spaces: ["*"], card_id: NOTICES })).memory!.memory_id;
  const here = (await service.write(person, { text: "这个项目的测试要先建索引", kind: "experience", spaces: ["here"], card_id: NOTICES })).memory!.memory_id;
  assert.deepEqual([stands(exp), stands(here)], [true, true]);
  opens.set(`${NOTICES} ${CODING}`, "usual");
  assert.equal(stands(exp), false, "downgrading full->usual revokes from a plugin round an experience that is not this project's");
  assert.equal(stands(here), true);
  assert.equal(stands(exp, { ...assistant, session_id: "talk", spaces: ["*", "here", PERSONAL] }), true, "assistant still reads experiences");

  // 2) A project's fact or experience stands while in the project, then stops once moved to personal (even when bridged).
  const fact = (await service.write(person, { text: "本项目使用 PostgreSQL 16", kind: "fact", spaces: ["here"] })).memory!.memory_id;
  assert.equal(stands(fact), true);
  for (const memory_id of [fact, here]) await service.change(person, { memory_id, action: "spaces", spaces: [PERSONAL] });
  assert.deepEqual([stands(fact), stands(here)], [false, false], "moving either to personal revokes it from a plugin round");

  // 3) Auto-promoted preference records memory_kind in recordPromoted so plugin assertStands does not false-fail.
  const quote = "以后代码评审意见都先写结论再列问题";
  extraction.set([{ text: quote, kind: "preference", basis: "explicit", quote }]);
  const { learned } = await service.learnFromWork({ ...assistant, operation_id: randomUUID() }, { said: [quote], sources: [originals.add(randomUUID(), quote)] });
  assert.equal(learned[0]?.outcome, "written");
  const promotedId = learned[0]!.memory_id!;
  assert.equal(service.lastKnown(promotedId).kind, "preference");
  assert.equal(stands(promotedId), true);

  // 4) What the log knows no kind of is nothing a plugin's AI is given, nor the Assistant at a piece of that plugin's work.
  const { memory_kind: _kind, ...unknown } = env.ledger().changesOf(promotedId)[0]!, assistantHere = { ...assistant, session_id: "talk", spaces: ["*", "here", PERSONAL] };
  env.ledger().saveChange({ ...unknown, change_id: "no-kind", memory_id: "no-kind" });
  assert.deepEqual([plugin, { ...assistantHere, for_plugin: CODING }, assistantHere].map(reader => stands("no-kind", reader)), [false, false, true]);
});

test("P1-14 assertStands enforces character_id across write, update/reclassify/renew, replace, partial erase, candidate accept, and promotion", { timeout: 60_000 }, async t => {
  let now = Date.parse("2026-11-04T08:00:00Z");
  const originals = originalMemorySources(["here"]), extraction = scriptedMemoryExtraction();
  const env = await memoryServiceHome(t, { projects: ["here"], sources: originals.port, generate: extraction.generate, now: () => new Date(now) }), service = await env.open();
  const mina = { id: "mina", title: "米娜" }, leo = { id: "leo", title: "里奥" };
  const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "ui", person: true, current_scene: "common", purpose: "management" };
  const baseAi: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "assistant", current_scene: "assistant", session_id: "talk", spaces: ["*", "here"] };
  const aiMina: MemoryCaller = { ...baseAi, character: mina }, aiLeo: MemoryCaller = { ...baseAi, character: leo };
  const stands = (id: string, reader: MemoryCaller) => {
    try { service.assertStands(reader, [id]); return true; }
    catch (error) { assert.equal((error as { code: string }).code, "memory.forbidden"); return false; }
  };
  const assertMinaOnly = (id: string, label: string) => {
    assert.equal(env.ledger().changesOf(id)[0]?.character_id, mina.id, `${label}: latest change records character_id`);
    assert.deepEqual([stands(id, aiMina), stands(id, aiLeo), stands(id, baseAi)], [true, false, false], label);
  };

  // 1) Direct write with for_character: true (writes.ts commitApproved created path).
  const written = await service.write(aiMina, { for_character: true, text: "米娜记住：开头先问好", said: "米娜记住：开头先问好" }, { originals: ["米娜记住：开头先问好"] });
  const writtenId = written.memory!.memory_id;
  assertMinaOnly(writtenId, "direct character write");

  // 2) Mutations: update, reclassify, disable/enable preserve character_id on the latest change record.
  await service.change(person, { memory_id: writtenId, action: "update", text: "米娜记住：开头简短问好" });
  assertMinaOnly(writtenId, "after update");
  await service.change(person, { memory_id: writtenId, action: "reclassify", kind: "preference", classification: { scenes: ["common"], lifecycle: "long-term" } });
  assertMinaOnly(writtenId, "after reclassify");
  await service.change(person, { memory_id: writtenId, action: "disable" });
  await service.change(person, { memory_id: writtenId, action: "enable" });
  assertMinaOnly(writtenId, "after disable/enable");

  // 2b) Renew on a short-term character memory preserves character_id.
  const shortTerm = await service.write(aiMina, { for_character: true, text: "米娜本周活动用蓝色", said: "米娜本周活动用蓝色", expires_at: new Date(now + 1000).toISOString() }, { originals: ["米娜本周活动用蓝色"] });
  const shortId = shortTerm.memory!.memory_id;
  assertMinaOnly(shortId, "short-term character write");
  now += 2000;
  await service.change(person, { memory_id: shortId, action: "renew", expires_at: new Date(now + 86_400_000).toISOString() });
  assertMinaOnly(shortId, "after renew");

  // 3) Replacement write (writes.ts commitApproved replaced path) preserves target's character_id.
  const toReplace = (await service.write(aiMina, { for_character: true, text: "米娜记住：先写结论", said: "米娜记住：先写结论" }, { originals: ["米娜记住：先写结论"] })).memory!.memory_id;
  const replaced = await service.write(person, { replaces: toReplace, text: "米娜记住：先写结论再列编号2580" });
  assert.equal(replaced.outcome, "replaced");
  const replacedId = replaced.memory!.memory_id;
  assertMinaOnly(replacedId, "replaced character write");

  // 4) Partial erase creates a successor carrying character_id (writes.ts erase path).
  const erased = await service.change(person, { action: "erase", memory_id: replacedId, passage: "2580" });
  assert.ok(erased.memory?.memory_id);
  assertMinaOnly(erased.memory.memory_id, "partial erase successor");

  // 5) Candidate accept preserves character_id (candidates.ts accept path).
  const candidate = await service.propose({ ...aiMina, operation_id: "char-cand" }, { text: "米娜待审批偏好", kind: "preference", basis: "inferred", why: "提过", from: "work", character_id: mina.id });
  const accepted = await service.accept(person, candidate.candidate_id, { expected_version: candidate.version });
  assertMinaOnly(accepted.memory!.memory_id, "accepted character candidate");

  // 6) Auto-promoted character memory (forgetting.ts recordPromoted path).
  const promoCand = await service.propose({ ...aiMina, operation_id: "char-promo-cand" }, { text: "米娜自动偏好", kind: "preference", basis: "explicit", why: "提过", from: "work", character_id: mina.id });
  const promotion = createMemoryPromotion({ ledger: env.ledger(), now: () => new Date(now), prefsIn: (actor, space) => service.prefsFor(actor, space === "*" ? "personal" : "project", space === "*" ? null : space), cardEverywhere: () => false });
  const promoMemId = "mem-promoted-mina";
  promotion.recordPromoted({ actor_id: LOCAL_PERSON_ACTOR_ID }, {
    operation_id: "promo-op-mina",
    candidate_id: promoCand.candidate_id,
    entry: {
      memory_id: promoMemId, version: 1, text: "米娜自动偏好", origin: "auto", tags: [], tombstoned: false,
      created_at_ms: now, updated_at_ms: now,
      meta: { kind: "preference", source: "auto", basis: "explicit", applies_when: { spaces: ["here"], characters: [mina.id] } },
    },
    policy: { policy: "molis-memory-gate", version: 1 },
    at: new Date(now).toISOString(),
  });
  assertMinaOnly(promoMemId, "recordPromoted character memory");
});

test("a round is held to what the person kept out of the conversation as it began; a helper gone on with later also to what they kept out since", async () => {
  const live = ["kept-out-first"], seen: (readonly string[] | undefined)[] = [];
  const at = (session_id: string) => ({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", consumer: "assistant", current_scene: "assistant", purpose: "task" as const, session_id, skipped: [...live] });
  const attempt = (skipped?: string[]) => ({ memory_context: { spaces: ["a"], consumer: "assistant", current_scene: "assistant", ...(skipped ? { skipped } : {}) } });
  const saved = { ref: { kind: "session", id: "talk", revision: 1 }, owner: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "a", plugin_id: "p", install_id: "i" }, attempts: [attempt([...live]), attempt()] };
  const memory = createPrologueMemoryAuthority({ callerForSession: async (_owner: unknown, id: string) => at(id), authorize: async (caller: { skipped?: readonly string[] }) => { seen.push(caller.skipped); return { allowed: true, current: () => true }; } } as never,
    { read: async () => saved } as never, { beforeEffect: async () => {}, assertCurrent() {} });
  const reads = (session: string) => async () => { await memory.authority.authorize({ operation: "read", context: memory.binding.context({ ...at(session), run_explicit: true, spaces: ["a"] }), refs: [{ kind: "memory", id: "m", revision: 1 }] } as never); return { run: { subscribe: () => () => {} } } as never; };
  live.push("kept-out-since");
  await memory.forAttempt("talk", 0, reads("talk"));
  await memory.forAttempt("talk", 0, reads("helper"), undefined, { kind: "session", id: "helper", revision: 1 } as never);
  await memory.forAttempt("talk", 1, reads("talk"));
  assert.deepEqual(seen, [["kept-out-first"], ["kept-out-first", "kept-out-since"], ["kept-out-first", "kept-out-since"]], "the last from a round that does not say what it began with");
  memory.close();
});

test("P0-1 assertStands rejects expired, auto-disabled, and removed memories while allowing renewed or re-enabled ones", { timeout: 60_000 }, async t => {
  let now = Date.parse("2026-12-28T08:00:00Z");
  const env = await memoryServiceHome(t, { projects: ["here"], now: () => new Date(now) }), service = await env.open();
  const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "ui", person: true };
  const ai: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "here", consumer: "assistant", session_id: "talk", spaces: ["*", "here"] };
  const stands = (id: string) => {
    try { service.assertStands(ai, [id]); return true; }
    catch (error) { assert.equal((error as { code: string }).code, "memory.forbidden"); return false; }
  };

  // 1) Short-term memory stands before expires_at, stops once expired, and stands again after renew.
  const shortTerm = (await service.write(person, { text: "这周发布前要核对版本号", spaces: ["here"], expires_at: new Date(now + 60_000).toISOString() })).memory!.memory_id;
  assert.equal(stands(shortTerm), true);
  now += 60_000;
  assert.equal(stands(shortTerm), false, "expired memory must fail assertStands");
  await service.change(person, { memory_id: shortTerm, action: "renew", expires_at: new Date(now + 120_000).toISOString() });
  assert.equal(stands(shortTerm), true, "renewed memory stands again until new expires_at");
  now += 120_000;
  assert.equal(stands(shortTerm), false, "renewed memory fails assertStands once its renewed expiry passes");

  // 2) auto_disabled and removed memories fail assertStands, and enabling an auto-disabled memory restores it.
  const autoDisabled = (await service.write(person, { text: "自动停用的习惯", spaces: ["here"] })).memory!.memory_id;
  assert.equal(stands(autoDisabled), true);
  const latest = env.ledger().changesOf(autoDisabled)[0]!;
  env.ledger().saveChange({ ...latest, change_id: randomUUID(), kind: "auto_disabled", by: "policy", at: new Date(now).toISOString() });
  assert.equal(stands(autoDisabled), false, "auto_disabled memory must fail assertStands");
  await service.change(person, { memory_id: autoDisabled, action: "enable" });
  assert.equal(stands(autoDisabled), true, "re-enabled memory stands again");

  const removed = (await service.write(person, { text: "已移除的条目", spaces: ["here"] })).memory!.memory_id;
  assert.equal(stands(removed), true);
  const latestRemoved = env.ledger().changesOf(removed)[0]!;
  env.ledger().saveChange({ ...latestRemoved, change_id: randomUUID(), kind: "removed", by: "person", at: new Date(now).toISOString() });
  assert.equal(stands(removed), false, "removed memory must fail assertStands");
});
