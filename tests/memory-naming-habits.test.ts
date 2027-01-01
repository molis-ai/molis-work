import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { type ActionCallContext, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { fencedMaterials, type PromptNamed } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { AssistantSendResult } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryCardReader, MemoryLedgerPort, MemoryNamed, MemoryReaderCards, MemoryWriteResult } from "@molis-ai/molis-work-contracts/services/memory";
import { PLUGIN_INSTALL_PERMISSIONS, pluginInstallActions } from "@molis-ai/molis-work-app-local-host/testing";
import { hostTextGeneration } from "@molis-ai/molis-work-service-models";
import { HABITS_FIELD, MEMORY_HABITS } from "@molis-ai/molis-work-service-prompts";
import type { PreparedPrompt } from "@molis-ai/molis-work-service-prompts";
import { materialPrompt, promptRequest } from "../apps/local-host/dist/agent-definitions/instructions.js";
import { ASSISTANT_WORK_TITLE } from "../apps/local-host/dist/agent-definitions/system-prompts.js";
import { goingByHabits } from "../apps/local-host/dist/memory/memory-habits.js";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { namedThingChanged, namedThingGone } from "../apps/local-host/dist/memory/named-things.js";
import { bodiesOf, declarationsOf, instructionPrompt } from "./fixtures/agent-prompts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { codeBundle, PACKAGE_PLUGIN_ID } from "./fixtures/code-package.js";
import { servicesCode } from "./fixtures/code-package-services.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { CODING_SESSION_TITLE_ANSWER, isCodingSessionTitle } from "./fixtures/coding-session-title.js";
import { untilSetup } from "./fixtures/connector-assistant-model.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { isWorkTitle, WORK_TITLE_ANSWER } from "./fixtures/work-title.js";

// A name the platform has written goes by what the person said of how they like things named (116-4): declared on the prompt, one card of it,
// and the same for the Assistant, a shipped plugin and one the platform never saw.
const TALK = "system.assistant/conversation", NAMING = `${TALK}/naming`, CODING = builtinPluginUuid("coding"), ISSUES = builtinPluginUuid("issues");
const DECLARED = { provider_id: "system.assistant", category_id: "conversation", card_id: "naming", reason: "Names sheets the way you like" };

/** What a request was given of the person's habits: undefined where it has no such field at all. */
function habitsIn(...texts: string[]): string[] | undefined {
  const strings = (value: unknown): string[] => typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
  for (const text of texts.flatMap(raw => { try { return strings(JSON.parse(raw)); } catch { return [raw]; } }))
    for (const [, , json] of text.matchAll(/^BEGIN_([\w-]+)\n([^\n]+)\nEND_\1$/gmu)) {
      const found = (JSON.parse(json!) as Record<string, unknown>)[HABITS_FIELD];
      if (found) return found as string[];
    }
  return undefined;
}
const readersOf = (web: { get<T>(path: string): Promise<T> }, card: string) =>
  web.get<{ readers: MemoryCardReader[] }>(`/api/memory/card-readers?card=${encodeURIComponent(card)}`).then(answer => answer.readers);

test("an issue is named by the one card its prompt declares, until the person closes it to Issues", { timeout: 60_000 }, async t => {
  const asked: { data: string; system: string }[] = [];
  let before = async () => {};
  const f = await serveHomeRuntime(t, { completeText: async (data, options) => { await before(); options?.assertDispatchCurrent?.(); asked.push({ data, system: String(options?.system ?? "") }); return JSON.stringify({ status: "named", title: "保存没有反应", type: "bug" }); } });
  const space = await f.personal([ISSUES]);
  const post = async <T>(path: string, body: unknown) => {
    const response = await f.request(`/projects/${space.project_id}/api/plugins/${ISSUES}/${path}`, { method: "POST", body });
    assert.equal(response.status, 200, await response.clone().text()); return await response.json() as T;
  };
  const keep = async (text: string, kind: string, card_id: string) => (await f.web.post<MemoryWriteResult>("/api/memory/items", { text, kind, card_id, spaces: ["*"] })).memory!.memory_id;
  await keep("标题先写页面名", "preference", NAMING);
  await keep("我在上海办公", "fact", NAMING);
  await keep("通知先写时间", "preference", `${TALK}/notices`);
  const name = async () => {
    const draft_id = randomUUID();
    await post("prepare", { draft_id, description: "点保存没反应" });
    await post("name-draft", { draft_id });
    return asked.at(-1)!;
  };
  const first = await name();
  assert.deepEqual(habitsIn(first.data), ["标题先写页面名"], "its preferences alone, and of that card alone");
  assert.ok(first.data.includes("点保存没反应") && first.system.includes(MEMORY_HABITS.body), "beside the report, with how to use them");

  // Editing one that is saved is the same call for the same issue.
  const { items } = await (await f.request(`/projects/${space.project_id}/api/plugins/${ISSUES}/list`)).json() as { items: { id: string }[] };
  await post("suggest-name", { id: items[0]!.id, description: "点保存还是没反应" });
  assert.deepEqual(habitsIn(asked.at(-1)!.data), ["标题先写页面名"]);
  await post("suggest-name", { description: "点保存还是没反应" });
  assert.equal(habitsIn(asked.at(-1)!.data), undefined, "a call that does not say what it names is given none");

  // Issues has no AI of its own: it is on this card's list and on no other's.
  const issues = async (card: string) => (await readersOf(f.web, card)).find(one => one.reader === ISSUES);
  assert.deepEqual(await issues(NAMING), { reader: ISSUES, name: (await issues(NAMING))!.name, opens: true, because: "asked", reason: "生成问题标题时，按你的命名习惯处理" });
  assert.equal(await issues(`${TALK}/notices`), undefined);
  const listed = async () => { const { opens, closed, only } = (await f.web.get<{ who: MemoryReaderCards[] }>("/api/memory/choices?scope=personal")).who.find(one => one.reader === ISSUES)!; return [opens, closed, only]; };
  assert.deepEqual(await listed(), [["对话"], [], ["命名习惯"]]);
  await f.web.post("/api/memory/card-readers", { card_id: NAMING, reader: ISSUES, opens: false });
  const shut = await name();
  assert.deepEqual([habitsIn(shut.data), shut.system.includes(MEMORY_HABITS.body), (await issues(NAMING))!.opens], [undefined, false, false], "closed, the next name is found as before");
  assert.deepEqual(await listed(), [[], [NAMING], []]);
  await f.web.post("/api/memory/card-readers", { card_id: NAMING, reader: ISSUES, opens: true });
  assert.deepEqual(habitsIn((await name()).data), ["标题先写页面名"]);
  // Closed as the call is on its way: it goes out without.
  const sent = asked.length;
  before = async () => { before = async () => {}; await f.web.post("/api/memory/card-readers", { card_id: NAMING, reader: ISSUES, opens: false }); };
  assert.deepEqual([habitsIn((await name()).data), asked.length], [undefined, sent + 1]);
  await f.web.post("/api/memory/card-readers", { card_id: NAMING, reader: ISSUES, opens: true });
  await f.web.post("/api/memory/readers", { scope: "personal", reader: ISSUES, allowed: false });
  assert.equal(habitsIn((await name()).data), undefined, "nor when it may use no memories at all");
});

test("the Assistant's and Coding's conversations are named by it too, and one that is to use nothing from before is not", { timeout: 120_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("好的。"), { memoryExtractAside: true }), project = f.project.project_id;
  await f.web.post("/api/memory/items", { text: "对话名写成动词开头", kind: "preference", card_id: NAMING, spaces: ["*"] });
  const titles = (is: (raw: string) => boolean) => f.providerRequests.filter(is);
  const send = (body: object) => f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, ...body });
  assert.equal((await send({ text: "核对放映时长" })).status, 200);
  assert.deepEqual(habitsIn(await untilSetup(async () => titles(isWorkTitle)[0], "the work's title")), ["对话名写成动词开头"]);
  assert.equal((await send({ text: "核对第二场时长", remembering: { incognito: true, no_earlier: true } })).status, 200);
  assert.equal(habitsIn(await untilSetup(async () => titles(isWorkTitle)[1], "the second work's title")), undefined);

  const { session: { session_id } } = await f.web.post<{ session: { session_id: string } }>(`/projects/${project}/api/plugins/${CODING}/sessions`, {});
  const started = await f.call<{ run: { ref: Parameters<typeof f.ended>[0] } }>(project, `/api/plugins/${CODING}/sessions/${session_id}/runs`,
    { task: "看看登录重试", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.deepEqual(habitsIn(await untilSetup(async () => titles(isCodingSessionTitle)[0], "the session's title")), ["对话名写成动词开头"]);

  /** What a prompt that goes by the card is given, for what it says it names. */
  const given = async (names: PromptNamed, project_id: string | null = project, runtime_session_id?: string) => {
    let lines: readonly string[] | undefined;
    await goingByHabits(f.home, { plugin_id: CODING, project_id, ...(runtime_session_id ? { call: { audience: "agent", principal: { kind: "assistant" }, runtime_session_id } } : {}) },
      settle => settle({ goes_by: { cards: [DECLARED], names }, withHabits: (found: readonly string[]) => { lines = found; } } as unknown as PreparedPrompt));
    return lines;
  };
  const here = { kind: "coding_session", id: session_id };
  assert.deepEqual(await given(here), ["对话名写成动词开头"]);
  assert.deepEqual([await given({ ...here, id: randomUUID() }), await given(here, f.other.project_id), await given(here, randomUUID())], [[], [], []], "one nobody can find may be one that is to be given nothing");
  assert.deepEqual(await given({ kind: "note", id: "n-1" }), ["对话名写成动词开头"], "what is no conversation has no such choice");
  assert.equal((await f.call(project, `/api/memory/sessions/coding/${CODING}/${session_id}/conversation`, { incognito: true, no_earlier: false })).status, 200);
  assert.deepEqual(await given(here), ["对话名写成动词开头"], "incognito alone keeps nothing, and still reads");
  assert.equal((await f.call(project, `/api/memory/sessions/coding/${CODING}/${session_id}/conversation`, { incognito: true, no_earlier: true })).status, 200);
  assert.deepEqual(await given(here), []);
  const { session_id: asking } = started.body.run.ref;
  assert.deepEqual([await given({ kind: "note", id: "n-1" }, project, asking), await given({ kind: "note", id: "n-1" })], [[], ["对话名写成动词开头"]], "what its AI has named from there goes by its choice as well");
});

test("over the network, one taken back before the request leaves is not in it, and one taken back after costs no second request", { timeout: 120_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("好的。"), { memoryExtractAside: true }), project = f.project.project_id;
  await f.web.post("/api/memory/items", { text: "对话名写成动词开头", kind: "preference", card_id: NAMING, spaces: ["*"] });
  const { body: { work } } = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, text: "核对放映时长" });
  const titles = () => f.providerRequests.filter(isWorkTitle), opens = (on: boolean) => f.web.post("/api/memory/card-readers", { card_id: NAMING, reader: "assistant", opens: on });
  await untilSetup(async () => titles()[0], "its own title");
  const uncaught: unknown[] = [], hear = (error: unknown) => { uncaught.push(error); };
  process.on("uncaughtException", hear); t.after(() => process.off("uncaughtException", hear));
  const generate = hostTextGeneration({ homeDirectory: f.home })!;
  /** Named again, with the card closed the first time `when` holds, as the Host asks before each request and once more on the answer. */
  const name = async (when: (sent: number) => boolean) => {
    const from = titles().length;
    let closed = false;
    const answer = await goingByHabits(f.home, { project_id: project }, async settle => {
      const prompt = materialPrompt(f.home, ASSISTANT_WORK_TITLE, fencedMaterials({ request: "核对放映时长" }, "OWN"), undefined, undefined, { kind: "assistant_work", id: work.work_id });
      await settle(prompt);
      return generate(prompt.user, promptRequest(prompt, { maxOutputTokens: "model-window", beforeDispatch: async () => { if (!closed && when(titles().length - from)) { closed = true; await opens(false); } } }));
    });
    assert.ok(closed && answer.value); await opens(true);
    return titles().slice(from).map(raw => habitsIn(raw));
  };
  assert.deepEqual(await name(sent => sent === 0), [undefined], "one request, without them");
  assert.deepEqual(await name(sent => sent === 1), [["对话名写成动词开头"]], "the answer that was paid for is kept");
  assert.deepEqual(uncaught, []);
});

test("a package the platform never saw only declares it, and its install says so before anything is agreed", { timeout: 90_000 }, async t => {
  const asked: string[] = [], instruction = instructionPrompt("sheet-name", "Name the sheet.");
  const f = await serveHomeRuntime(t, { completeText: async data => { asked.push(data); return "放映表"; } });
  const project = await f.project("放映"), person = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, permissions: PLUGIN_INSTALL_PERMISSIONS,
    project_id: project.project_id, user_action: { source: "management" as const, conversation_ref: "habits:install", message_ref: "habits:confirm" } };
  await f.web.post("/api/memory/items", { text: "表格名带日期", kind: "convention", card_id: NAMING, spaces: ["*"] });
  const bundle = codeBundle(undefined, (files, manifest) => {
    const add = manifest.actions!.find(one => one.operation === "command")!, { input_schema: _input, output_schema: _output, ...action } = add.action;
    files["index.mjs"] = servicesCode({ [add.capability_id]: `return (await services.model.complete({ prompt_id: "sheet-name", data: "九月放映", names: { kind: "sheet", id: "s-1" } })).text;` });
    for (const [id, body] of Object.entries(bodiesOf([instruction]))) files[`prompts/${id}.md`] = body;
    return { ...manifest, permissions: [...manifest.permissions, { permission: "model:invoke", reason: "Names the sheets" }], actions: [{ ...add, action: { ...action, permissions: ["model:invoke"], scheduling: "concurrent", input_schema: { type: "object", properties: {} } } }],
      prompts: declarationsOf([instruction]).map(one => ({ ...one, memory_cards: [DECLARED] })) };
  });
  const client = f.host.actionClient(project.reference);
  const preview = await client.invoke(person, { capability_id: pluginInstallActions.preview.capability_id }, { bundle }) as { preview_id: string; memory?: { goes_by: unknown[] } };
  assert.deepEqual(preview.memory, { brings: [], reads: [], goes_by: [{ card: "命名习惯", reason: DECLARED.reason }] });
  await client.invoke(person, { capability_id: pluginInstallActions.confirm.capability_id }, { preview_id: preview.preview_id, consent: true });
  const asPerson = { ...person, permissions: ["model:invoke"] }, name = async () => {
    const view = (await client.discover(asPerson)).find(one => one.provider.plugin_id === PACKAGE_PLUGIN_ID && one.operation === "command")!;
    assert.equal(await client.invoke(asPerson, { capability_id: view.capability_id, provider_id: view.provider.provider_id }, {}), "放映表");
    return habitsIn(asked.at(-1)!);
  };
  assert.deepEqual(await name(), ["表格名带日期"]);
  const [mine] = (await readersOf(f.web, NAMING)).filter(one => one.reader === PACKAGE_PLUGIN_ID);
  assert.deepEqual([mine!.opens, mine!.because, mine!.reason], [true, "asked", DECLARED.reason]);
  await f.web.post("/api/memory/card-readers", { card_id: NAMING, reader: PACKAGE_PLUGIN_ID, opens: false });
  assert.equal(await name(), undefined);
});

const titleOf = (answer: string) => (JSON.parse(answer) as { title: string }).title;
test("what an AI named by a habit is shown beside it and where the name is changed, until either is gone; never of what was said in 无痕", { timeout: 120_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("好的。"), { memoryExtractAside: true }), project = f.project.project_id, title = titleOf(WORK_TITLE_ANSWER), coding = titleOf(CODING_SESSION_TITLE_ANSWER);
  const keep = async (text: string) => (await f.web.post<MemoryWriteResult>("/api/memory/items", { text, kind: "preference", card_id: NAMING, spaces: ["*"] })).memory!.memory_id;
  const send = async (body: object) => { const { status, body: { work } } = await f.call<AssistantSendResult>(project, "/api/assistant/send", { request_id: randomUUID(), scope: project, ...body }); assert.equal(status, 200); return work; };
  const names = async (id: string) => (await f.web.get<{ names: MemoryNamed[] }>(`/api/memory/items/${id}/names`)).names;
  const named = (thing: object, name: string) => f.web.get<{ memory_ids: string[] }>(`/projects/${project}/api/memory/named?${new URLSearchParams({ ...thing, name })}`).then(answer => answer.memory_ids);
  const titled = (count: number) => untilSetup(async () => f.providerRequests.filter(isWorkTitle)[count - 1], "a title asked for");

  await send({ text: "还没有习惯时说的" }); await titled(1);
  const habit = await keep("对话名写成「事｜要点」"), other = await keep("名字里不写日期");
  assert.deepEqual(await names(habit), [], "nothing is noted of a name given without any");
  const work = await send({ text: "核对放映时长" }); await titled(2);
  const [given] = await untilSetup(async () => { const found = await names(habit); return found.length ? found : undefined; }, "the name");
  assert.deepEqual([given!.name, given!.by, (await names(other)).map(one => one.name)], [title, "助理", [title]]);
  const thing = { kind: "assistant_work", id: work.work_id };
  assert.deepEqual([(await named(thing, title)).toSorted(), await named(thing, "你自己起的"), await named({ ...thing, by: CODING }, title)], [[habit, other].toSorted(), [], []], "only while it still has that name, and only its own");

  await send({ text: "悄悄说的", remembering: { incognito: true, no_earlier: false } }); await titled(3);
  const { session: { session_id } } = await f.web.post<{ session: { session_id: string } }>(`/projects/${project}/api/plugins/${CODING}/sessions`, {});
  assert.equal((await f.call(project, `/api/plugins/${CODING}/sessions/${session_id}/runs`, { task: "看看登录重试", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" })).status, 200);
  await untilSetup(async () => (await names(habit)).length === 2 || undefined, "Coding's name");
  assert.deepEqual((await names(habit)).map(one => [one.name, one.by]), [[coding, "Coding"], [title, "助理"]], "the latest first, and none from 无痕");

  // Forgotten, a habit takes along what is said of it; the other still says it.
  await f.web.post("/api/memory/change", { memory_id: habit, action: "remove", operation_id: randomUUID() });
  await untilSetup(async () => (await named(thing, title)).length === 1 || undefined, "forgetting it");
  assert.deepEqual(await named(thing, title), [other]);
  // Renamed by the person, it is no longer a name the thing has.
  assert.equal((await f.call(project, `/api/assistant/works/${work.work_id}/rename`, { title: "我自己起的" })).status, 200);
  assert.deepEqual((await names(other)).map(one => one.name), [coding]);

  // Its plugin does not answer: the names are shown as they were given, after a moment.
  const context = t.mock.method(f.host, "localPersonContext", () => new Promise<never>(() => {})), from = Date.now(), slow = memoryHostFor(f.host)!.namesOf(other);
  assert.deepEqual((await slow).map(one => one.name), [coding]);
  assert.ok(context.mock.callCount() > 0 && Date.now() - from < 10_000);
  context.mock.restore();

  // 无痕 turned on while the name is on its way: it is given, and not noted.
  const quiet = await send({ text: "说到一半才想起" }); await titled(4);
  const again = async (before: () => Promise<unknown>) => goingByHabits(f.home, { project_id: project }, async settle => {
    const prompt = materialPrompt(f.home, ASSISTANT_WORK_TITLE, fencedMaterials({ request: "说到一半才想起" }, "OWN"), undefined, undefined, { kind: "assistant_work", id: quiet.work_id });
    await settle(prompt); await before();
    return "说到一半";
  }, undefined, answer => answer);
  const noted = () => memoryHostFor(f.host)!.service.namesBy(LOCAL_PERSON_ACTOR_ID, other).map(one => one.name);
  await again(async () => {});
  assert.ok(noted().includes("说到一半"));
  namedThingGone(f.home, { by: null, project_id: project, kind: "assistant_work", id: quiet.work_id });
  await again(() => f.call(project, `/api/assistant/works/${quiet.work_id}/remembering`, { incognito: true, no_earlier: false }));
  assert.ok(!noted().includes("说到一半"));

  // Renamed once it is in 无痕, a conversation teaches nothing of names either; the one renamed before does.
  const service = memoryHostFor(f.host)!.service, late = await send({ text: "后来才悄悄说" }); await titled(5);
  await untilSetup(async () => service.nameGiven(LOCAL_PERSON_ACTOR_ID, { by: null, project_id: project, kind: "assistant_work", id: late.work_id }) || undefined, "its name");
  assert.equal((await f.call(project, `/api/assistant/works/${late.work_id}/remembering`, { incognito: true, no_earlier: false })).status, 200);
  assert.equal((await f.call(project, `/api/assistant/works/${late.work_id}/rename`, { title: "悄悄改的" })).status, 200);
  await f.web.post("/api/memory/upkeep", {});
  assert.deepEqual(service["ports"].ledger.prefsNotes(LOCAL_PERSON_ACTOR_ID, "renamed").map((one: { body: unknown }) => (one.body as { now: string }).now), ["我自己起的"]);
});

test("an issue's name is told while the issue has it; one only put to the person, or of an issue taken back, is not", { timeout: 60_000 }, async t => {
  let title = "保存｜没有反应";
  const f = await serveHomeRuntime(t, { completeText: async () => JSON.stringify({ status: "named", title, type: "bug" }) }), space = await f.personal([ISSUES]);
  const post = async <T>(path: string, body: unknown) => { const response = await f.request(`/projects/${space.project_id}/api/plugins/${ISSUES}/${path}`, { method: "POST", body }); assert.equal(response.status, 200, await response.clone().text()); return await response.json() as T; };
  const habit = (await f.web.post<MemoryWriteResult>("/api/memory/items", { text: "写成「事｜要点」", kind: "preference", card_id: NAMING, spaces: ["*"] })).memory!.memory_id;
  const names = async () => (await f.web.get<{ names: MemoryNamed[] }>(`/api/memory/items/${habit}/names`)).names.map(one => one.name);
  const record = async () => { const draft_id = randomUUID(); await post("prepare", { draft_id, description: "点保存没反应" }); return (await post<{ issue: { id: string; creation_token: string } }>("name-draft", { draft_id })).issue; };
  const kept = await record();
  assert.deepEqual(await names(), ["保存｜没有反应"]);
  title = "只是建议";
  await post("suggest-name", { id: kept.id, description: "点保存还是没反应" });
  assert.deepEqual(await names(), ["保存｜没有反应"], "what is only put to the person takes nothing's place");
  title = "记错了｜这条";
  const wrong = await record();
  assert.deepEqual(await names(), ["记错了｜这条", "保存｜没有反应"]);
  await post("discard", { id: wrong.id, creation_token: wrong.creation_token });
  assert.deepEqual(await names(), ["保存｜没有反应"]);
  assert.deepEqual(memoryHostFor(f.host)!.service.namesBy(LOCAL_PERSON_ACTOR_ID, habit).map(one => one.name), ["保存｜没有反应"], "nothing of it is left");
});

test("what the person calls an issue an AI named is noted once they are done with it; called otherwise by an AI, it is no name of theirs", { timeout: 60_000 }, async t => {
  let title = "保存按钮点了没有反应的问题";
  const f = await serveHomeRuntime(t, { completeText: async () => JSON.stringify({ status: "named", title, type: "bug" }) }), space = await f.personal([ISSUES]);
  const post = async <T>(path: string, body: unknown) => { const response = await f.request(`/projects/${space.project_id}/api/plugins/${ISSUES}/${path}`, { method: "POST", body }); assert.equal(response.status, 200, await response.clone().text()); return await response.json() as T; };
  const record = async () => { const draft_id = randomUUID(); await post("prepare", { draft_id, description: "点保存没反应" }); return (await post<{ issue: { id: string } }>("name-draft", { draft_id })).issue.id; };
  const service = memoryHostFor(f.host)!.service, thing = (id: string) => ({ by: ISSUES, project_id: space.project_id, kind: "issue", id }), ledger: MemoryLedgerPort = service["ports"].ledger;
  const notes = () => ledger.prefsNotes(LOCAL_PERSON_ACTOR_ID, "renamed").map(one => (one.body as { was: string; now: string }));
  const settled = async (work: () => Promise<unknown>) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try { await work(); t.mock.timers.tick(20_000); } finally { t.mock.timers.reset(); }
  };
  const id = await record();
  assert.ok(service.nameGiven(LOCAL_PERSON_ACTOR_ID, thing(id), title));
  await settled(async () => { await post("update", { id, title: "保存" }); await post("update", { id, title: "保存｜没反应" }); });
  for (let left = 100; left && !notes().length; left -= 1) await new Promise(done => setTimeout(done, 50));
  assert.deepEqual(notes(), [{ was: title, now: "保存｜没反应" }]);
  // An AI that changes something else of it leaves the name the person's.
  const byAi = () => namedThingChanged(f.home, thing(id), { principal: { kind: "assistant" } } as ActionCallContext), read = t.mock.method(f.host, "observeProjectActivity");
  await settled(async () => { byAi(); });
  await untilSetup(async () => read.mock.callCount() > 0 || undefined, "asking what it is called");
  await new Promise(done => setTimeout(done, 300));
  assert.equal(notes().length, 1);
  await settled(async () => { await post("update", { id, title: "另起的名字" }); byAi(); });
  for (let left = 100; left && notes().length; left -= 1) await new Promise(done => setTimeout(done, 50));
  assert.deepEqual([notes(), service.nameGiven(LOCAL_PERSON_ACTOR_ID, thing(id))], [[], false]);
});

test("a conversation in Coding renamed by the person counts too, and not once it was in 无痕", { timeout: 120_000 }, async t => {
  const f = await codingProductHost(t, () => cogniaModelResponse("好的。"), { memoryExtractAside: true }), project = f.project.project_id, service = memoryHostFor(f.host)!.service, ledger: MemoryLedgerPort = service["ports"].ledger;
  const notes = () => ledger.prefsNotes(LOCAL_PERSON_ACTOR_ID, "renamed").map(one => (one.body as { now: string }).now);
  const begin = async () => {
    const { session: { session_id } } = await f.web.post<{ session: { session_id: string } }>(`/projects/${project}/api/plugins/${CODING}/sessions`, {});
    assert.equal((await f.call(project, `/api/plugins/${CODING}/sessions/${session_id}/runs`, { task: "看看登录重试", intent: "execute", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model" })).status, 200);
    await untilSetup(async () => service.nameGiven(LOCAL_PERSON_ACTOR_ID, { by: CODING, project_id: project, kind: "coding_session", id: session_id }) || undefined, "its name");
    return session_id;
  };
  const rename = async (session_id: string, title: string) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    // Written in two goes; the first is told of by the time the second is answered.
    try { for (const one of [title.slice(0, 2), title]) assert.equal((await f.onPage(project, `/api/plugins/${CODING}/sessions/${session_id}`, { title: one }, "PATCH")).status, 200); t.mock.timers.tick(20_000); } finally { t.mock.timers.reset(); }
  };
  const quiet = await begin(), other = await begin();
  assert.equal((await f.call(project, `/api/memory/sessions/coding/${CODING}/${quiet}/conversation`, { incognito: true, no_earlier: false })).status, 200);
  await rename(quiet, "悄悄起的");
  await rename(other, "登录｜重试");
  await untilSetup(async () => notes().length || undefined, "the new name");
  await new Promise(done => setTimeout(done, 300));
  assert.deepEqual(notes(), ["登录｜重试"]);
});
