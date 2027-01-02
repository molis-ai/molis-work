import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { resetSecretStoreCache } from "@molis-ai/molis-work-storage";
import { ASSISTANT_PROACTIVE_SETTING, DEFAULT_ASSISTANT_PROACTIVE, type ProactiveChange, type ProactiveStanding, type ProactiveStart, type ProactiveStatus, type ProactiveSuggestion } from "@molis-ai/molis-work-contracts/services/assistant-proactive";
import { ensureSystemAgentService } from "@molis-ai/molis-work-app-local-host/testing";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { typedActionClient } from "./fixtures/typed-actions.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { seedConfiguredModels } from "./fixtures/configured-models.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";

type Block = { type: "text"; text: string } | { type: "tool_use"; name: string; input: object };
function reply(block: Block): Response {
  const events: string[] = [], emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: block.type === "text" ? { type: "text", text: "" } : { type: "tool_use", id: "call-1", name: block.name, input: {} } });
  emit("content_block_delta", { index: 0, delta: block.type === "text" ? { type: "text_delta", text: block.text } : { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: block.type === "text" ? "end_turn" : "tool_use", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}
const until = async <T>(read: () => Promise<T>, what: string): Promise<NonNullable<T>> => {
  for (let tries = 0; tries < 600; tries++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 50)); }
  throw new Error(`not reached: ${what}`);
};

test("117-5 opening a project has it looked over once, and what is said is answered, taken back or started from the page", { timeout: 120_000 }, async t => {
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior; resetSecretStoreCache(); });
  const asked: string[] = [];
  let found: object[] = [], misquoted: object[] = [], hands = 0;
  const endpoint = await loopbackModel(t, (_url: unknown, init?: { body?: string | Uint8Array }) => {
    const text = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array), { tools = [] } = JSON.parse(text) as { tools?: { name: string }[] };
    asked.push(text);
    const tool = hands === 2 ? undefined : tools.find(one => one.name === "report-round");
    if (!tool) return reply({ type: "text", text: "好的。" });
    return reply({ type: "tool_use", name: tool.name, input: { suggestions: hands++ ? found : misquoted } });
  });
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-assistant-proactive-")));
  await seedConfiguredModels(home, [{ provider_id: "local-only", model_id: "fixture-model" }], endpoint);
  const f = await serveHomeRuntime(t, { homeDirectory: home }), project = await f.project("河岸放映会", [builtinPluginUuid("pages")]), api = `/projects/${project.project_id}/api/assistant`;
  const ask = async <T>(path: string, body?: object): Promise<T> => {
    const response = await f.request(api + path, body ? { method: "POST", body } : {}), answer = await response.json() as T;
    assert.equal(response.status, 200, JSON.stringify(answer));
    return answer;
  };
  const stands = async () => (await ask<{ suggestions: ProactiveSuggestion[] }>("/proactive")).suggestions, change = <T = object>(body: ProactiveChange) => ask<T>("/proactive/change", body);
  const prefer = async (enabled: boolean) => {
    const { values } = await ask<{ values: { key: string; revision: string }[] }>("/preferences"), now = values.find(one => one.key === ASSISTANT_PROACTIVE_SETTING)!;
    await ask("/preferences", { key: now.key, layer: "personal", expected_revision: now.revision, change: { set: { ...DEFAULT_ASSISTANT_PROACTIVE, enabled } }, request_id: crypto.randomUUID() });
  };
  const person = await f.host.localPersonContext(project.reference), client = f.host.actionClient(project.reference);
  const page = async (title: string, markdown: string) => (await client.invoke(person, { capability_id: "pages.create" } as never, { title, markdown } as never) as { document: { id: string } }).document.id;
  const reminder = await page("志愿者提醒", "17:30 在南门集合。"), letter = await page("场地来信", "入口改到东门。");
  found = [{ kind: "reconcile-facts", words: "提醒里还写着南门，场地已改到东门", first_step: "把提醒改成东门", sources: [{ kind: "pages_document", id: reminder, quote: "在南门集合" }, { kind: "pages_document", id: letter, quote: "入口改到东门" }] }];
  misquoted = [{ ...found[0], sources: [{ kind: "pages_document", id: reminder, quote: "在北门集合" }] }];

  assert.deepEqual(await ask("/proactive/arrive", {}), { look: false, hold: "off" });
  // The project library writes its cards of the two documents with the same model, whenever it gets to them.
  const ofLook = () => asked.filter(body => body.includes('"report-round"'));
  assert.equal(ofLook().length, 0, "off, no look begins");
  await prefer(true);
  assert.deepEqual(await ask("/proactive/arrive", {}), { look: true });
  const [one] = await until(async () => { const now = await stands(); return now[0]?.unspoken ? now : undefined; }, "a suggestion, once its look is over");
  assert.deepEqual([one!.kind.name, one!.unspoken, one!.sources.map(source => [source.title, source.quote])], ["信息不一致", true, [["志愿者提醒", "在南门集合"], ["场地来信", "入口改到东门"]]]);
  assert.match(ofLook()[1]!, /does not say .{0,4}在北门集合/u, "the round is told what is wrong with what it handed in, and hands in again");
  const original = await until(async () => {
    const status = await ask<ProactiveStatus>("/proactive/status");
    return status.today.progress === "done" && status.today.tokens ? status : undefined;
  }, "the look submitted a report and its use is known");
  assert.deepEqual(await ask("/proactive/arrive", {}), { look: false, hold: "unchanged" }, "nothing changed since");
  assert.deepEqual((await ask<{ items: unknown[] }>("/works")).items, [], "the look is no conversation of the person's");
  const id = one!.suggestion_id, muted = one!.kind.skill, { known } = await ask<ProactiveStanding>("/proactive");
  assert.deepEqual(await ask(`/proactive?known=${known}`), { same: true });
  await change({ do: "kind", install_id: muted.install_id, skill_id: muted.skill_id, on: false });
  assert.deepEqual([(await ask<ProactiveStanding>(`/proactive?known=${known}`)).suggestions, await change({ do: "speak", suggestion_ids: [id], surface: null })], [[], { speaks: [] }], "its kind switched off in one window, it stands and speaks up in no other");
  await change({ do: "kind", install_id: muted.install_id, skill_id: muted.skill_id, on: true });

  const { all } = f.host.assistantStore!().notices;
  await change({ do: "pause", on: true });
  assert.deepEqual((await stands()).map(s => [s.suggestion_id, s.unspoken]), [[id, true]]);
  assert.deepEqual(await change({ do: "speak", suggestion_ids: [id], surface: null }), { speaks: [] }, "while the banner waited another window paused");
  await change({ do: "pause", on: false });
  all.saveQuietRule({ rule_id: "here", kind: "places", except: [], surfaces: ["pages"], enabled: true, created_at: new Date().toISOString() });
  assert.deepEqual(await change({ do: "speak", suggestion_ids: [id], surface: "pages" }), { speaks: [] }, "quiet with this page in front, and not used up by it");
  all.saveQuietRule({ rule_id: "all", kind: "pause", except: [], enabled: true, created_at: new Date().toISOString() });
  assert.deepEqual(await change({ do: "speak", suggestion_ids: [id], surface: "git" }), { speaks: [] });
  all.removeQuietRule("all");
  assert.deepEqual(await change({ do: "speak", suggestion_ids: [id, "made-up"], surface: "git" }), { speaks: [id] });
  assert.deepEqual(await change({ do: "speak", suggestion_ids: [id], surface: null }), { speaks: [] }, "one window says it, once");
  await change({ do: "decline", suggestion_id: id }); assert.deepEqual(await stands(), []);
  await change({ do: "reopen", suggestion_id: id }); assert.equal((await stands()).length, 1);
  const kind = async () => (await ask<ProactiveStatus>("/proactive/status")).kinds.find(each => each.skill_id === "reconcile-facts")!.on;
  await change({ do: "mute", suggestion_id: id }); assert.deepEqual([await stands(), await kind()], [[], false]);
  await change({ do: "unmute", suggestion_id: id }); assert.deepEqual([(await stands()).length, await kind()], [1, true]);
  await prefer(false); assert.deepEqual(await stands(), []);
  await prefer(true); assert.equal((await stands()).length, 1, "switched back on, what stood is there again");

  const { items: [runsHere] } = await client.invoke(person, { capability_id: "assistant.followups.running" } as never, {} as never) as { items: { open: { id: string } }[] };
  assert.equal((await ask<{ work: { unlisted?: true } }>(`/works/${runsHere!.open.id}`)).work.unlisted, true, "its row opens the conversation, which no list has");
  const runs = async () => (await client.invoke(person, { capability_id: "assistant.followups.running" } as never, {} as never) as { items: { when: object; state: string; last?: { state: string }; stop?: unknown }[] }).items.map(({ when, state, last, stop }) => [when, state, last?.state, Boolean(stop)]);
  assert.deepEqual(await runs(), [[{ on_open: true }, "on", "done", true]], "it is listed with everything else that runs by itself here");
  await client.invoke(person, { capability_id: "assistant.proactive.leave-out" } as never, {} as never);
  assert.deepEqual([await runs(), await stands()], [[[{ on_open: true }, "off", "done", false]], []]);
  await change({ do: "leave-out", project_id: project.project_id, out: false });
  assert.equal((await stands()).length, 1);

  const before = asked.length, started = await ask<ProactiveStart>("/proactive/start", { suggestion_id: id });
  assert.ok(started.state === "started");
  assert.deepEqual(await ask("/proactive/start", { suggestion_id: id }), started, "pressed twice, it is the same conversation");
  const view = await until(async () => { const now = await ask<{ work: { state: string }; rounds: { text: string }[] }>(`/works/${started.work_id}`); return now.work.state === "completed" ? now : undefined; }, "the round it started");
  assert.deepEqual([view.rounds.length, view.rounds[0]!.text], [1, "从建议开始\n提醒里还写着南门，场地已改到东门"]);
  const told = asked.slice(before).find(body => body.includes("把提醒改成东门"))!;
  assert.ok(told.includes(reminder), "the model gets what it rests on");
  assert.ok(!told.includes("从建议开始"), "and none of the page's own words");
  assert.deepEqual(await stands(), []);
  assert.deepEqual((await ask<{ items: { work_id: string; title: string }[] }>("/works")).items.map(work => [work.work_id, work.title.includes("从建议开始")]), [[started.work_id, false]]);

  const look = runsHere!.open.id;
  await ask("/send", { work_id: look, text: "请再说一遍", request_id: crypto.randomUUID() });
  const after = await until(async () => {
    const status = await ask<ProactiveStatus>("/proactive/status");
    return f.host.assistantStore!().usage.of(person.actor_id, [look]).rounds === 2 ? status : undefined;
  }, "both the original look and the person's reply reached the ledger");
  assert.deepEqual([after.today.tokens, after.per_look], [original.today.tokens, original.per_look]);
  assert.equal((await ask<{ items: { work_id: string }[] }>("/works")).items.filter(work => work.work_id === look).length, 1);
});

test("117-5 once a later look is over, the runtime keeps nothing of the one before, and its use still counts", { timeout: 120_000 }, async t => {
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior; resetSecretStoreCache(); });
  const endpoint = await loopbackModel(t, () => reply({ type: "text", text: "没有要说的。" }));
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-assistant-looks-")));
  await seedConfiguredModels(home, [{ provider_id: "local-only", model_id: "fixture-model" }], endpoint);
  const f = await serveHomeRuntime(t, { homeDirectory: home }), project = await f.project("两遍"), store = f.host.assistantStore!(), actor = (await f.host.localPersonContext(project.reference)).actor_id;
  store.preferences.set(actor, "proactive", JSON.stringify({ ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true }));
  const gate = store.proactiveGate(actor, () => "Asia/Shanghai"), looks = () => store.list(actor, { archived: "any" }).filter(work => work.look);
  const look = async () => {
    assert.deepEqual(await (await f.request(`/projects/${project.project_id}/api/assistant/proactive/arrive`, { method: "POST", body: {} })).json(), { look: true });
    await until(async () => !gate.underWay().length, "the look is over");
    return looks().sort((a, b) => a.created_at < b.created_at ? 1 : -1)[0]!;
  };
  const byHand = t.mock.method(f.host.observation!.layer, "handiwork");
  store.setSetting(actor, "lookback", JSON.stringify({ count: 2, unit: "hours" }));
  const from = Date.now() - 2 * 3_600_000;
  const first = await look(), lifecycle = ensureSystemAgentService(f.host, home).agentHost.adapter("prologue").sessionLifecycle!, ref = (work: { session_id: string | null }) => ({ runtime_id: "prologue", session_id: work.session_id! });
  assert.ok(await lifecycle.readOwner!(ref(first)));
  const start = byHand.mock.calls[0]!.arguments[1];
  assert.ok(from <= Date.parse(start) && Date.parse(start) <= Date.now() - 2 * 3_600_000, start);
  // As if it had been yesterday: the next one needs no change then.
  const db = new DatabaseSync(join(home, "home", "home.db"));
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  db.exec("PRAGMA busy_timeout=5000"); db.prepare("UPDATE assistant_looks SET day=date(day, '-1 day'), started_at=?").run(yesterday); db.close();
  store.setSetting(actor, "lookback", JSON.stringify({ count: 2, unit: "days" }));
  const second = await look();
  await until(async () => looks().length === 1, "the earlier conversation is gone");
  assert.deepEqual([looks()[0]!.work_id, await lifecycle.readOwner!(ref(first)), (await lifecycle.read(ref(second))).view.state], [second.work_id, undefined, "active"]);
  // Nobody had asked for its use before it went: it was counted on the way out.
  const { rounds, input } = store.usage.of(actor, [first.work_id]);
  assert.deepEqual([rounds, input > 0], [1, true], "what it used is still counted");
});

test("117-5 one whose source changed is withdrawn where the person presses Start, and a start that reaches no model leaves nothing behind", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("无模型", [builtinPluginUuid("pages")]), api = `/projects/${project.project_id}/api/assistant`;
  const person = await f.host.localPersonContext(project.reference), client = f.host.actionClient(project.reference), run = async <T>(capability_id: string, input: object) => await client.invoke(person, { capability_id } as never, input as never) as T;
  const { document } = await run<{ document: { id: string } }>("pages.create", { title: "提醒", markdown: "在南门集合。" });
  const { skills } = await run<{ skills: { ref: { skill_id: string }; name: string }[] }>("skills.catalog.list", { applies_to: "assistant" }), skill = skills.find(one => one.ref.skill_id === "reconcile-facts")!;
  const { passageOf } = await import("@molis-ai/molis-work-plugin-sdk"), store = f.host.assistantStore!(), gate = store.proactiveGate(person.actor_id, () => "Asia/Shanghai"), on = { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true };
  store.preferences.set(person.actor_id, "proactive", JSON.stringify(on));
  const begin = async () => { const begun = await gate.begin({ project_id: project.project_id, preference: { ...on, daily_suggestions: 9 }, opened: true, from: "2026-01-01T00:00:00.000Z", skills: true, held_until: null, changes: async () => ({ first_at: "2026-01-02T00:00:00.000Z", last_at: "2026-01-02T00:00:00.000Z" }), glance: async () => null }); assert.ok("look" in begun); return begun; };
  const answer = await begin();
  const say = (quote: string) => gate.keep(answer.look.look_id, [{ kind: { skill: skill.ref, name: skill.name }, words: "w", first_step: "s", occasions: [], sources: [{ subject: { kind: "pages_document", id: document.id }, title: "提醒", passage: passageOf(quote, { quote, mark: quote }) }] }], on)[0]!.suggestion_id;
  const stale = say("在北门集合。"), sound = say("在南门集合。"), post = (path: string, body: object) => f.request(api + path, { method: "POST", body });
  assert.deepEqual(await (await post("/proactive/start", { suggestion_id: stale })).json(), { state: "gone" });
  assert.equal(gate.suggestion(project.project_id, stale)!.answer, "withdrawn");
  const refused = await post("/proactive/start", { suggestion_id: sound });
  assert.match(String(((await refused.json()) as { code?: string }).code), /model/u, "no model is set up, and that is what it says");
  assert.equal(gate.suggestion(project.project_id, sound)!.answer, null, "it can be pressed again");
  assert.deepEqual(((await (await f.request(api + "/works")).json()) as { items: unknown[] }).items, []);
  // Whether the model has it was never heard: that conversation stays for the person to look into, and pressing again leads there.
  const open = await (await f.request(api + "/proactive")).json() as ProactiveStanding;
  assert.deepEqual(open.suggestions.map(one => [one.suggestion_id, one.sources.length]), [[sound, 1]]);
  const begun = store.create({ actor_id: person.actor_id, title: "w", scope: project.project_id, project_ref: project.reference } as never);
  store.requests.claimRequest(person.actor_id, `suggestion-${sound}`); store.requests.bindWork(person.actor_id, `suggestion-${sound}`, begun.work_id);
  assert.deepEqual(await (await post("/proactive/start", { suggestion_id: sound })).json(), { state: "unconfirmed", work_id: begun.work_id });
  assert.deepEqual([store.get(person.actor_id, begun.work_id).work_id, gate.suggestion(project.project_id, sound)!.answer], [begun.work_id, null]);
  const refresh = async (known: string) => (await (await f.request(api + "/proactive?known=" + known)).json()) as ProactiveStanding | { same: true };
  const pending = await refresh(open.known);
  assert.ok("suggestions" in pending, "binding changes an open card even though the suggestion id stays the same");
  assert.deepEqual(pending.suggestions.map(one => [one.suggestion_id, one.resume, one.sources.length]), [[sound, "unconfirmed", 0]]);
  for (const action of ["decline", "mute"]) {
    const stalePress = await post("/proactive/change", { do: action, suggestion_id: sound });
    assert.equal(stalePress.status, 409);
    assert.equal(gate.suggestion(project.project_id, sound)!.answer, null);
  }
  assert.deepEqual(await refresh(pending.known), { same: true }, "the kind is still on and the conversation still available");
  // The other window queued a banner while the evidence still held.
  const queued = say("在南门集合。");
  const before = await (await f.request(api + "/proactive")).json() as ProactiveStanding;
  assert.ok(before.suggestions.some(s => s.suggestion_id === queued));
  // It speaks up only once its look is over and writes nothing ahead for it any more.
  gate.end(answer.look.look_id, "done");
  await run("pages.update", { id: document.id, markdown: "改到东门集合。" });
  assert.deepEqual(await (await post("/proactive/change", { do: "speak", suggestion_ids: [queued, sound], surface: null })).json(), { speaks: [] });
  assert.equal(gate.suggestion(project.project_id, queued)!.answer, "withdrawn");
  const after = await (await f.request(api + "/proactive")).json() as ProactiveStanding;
  assert.deepEqual(after.suggestions.map(s => [s.suggestion_id, s.resume, s.unspoken]), [[sound, "unconfirmed", false]]);
  assert.deepEqual(await (await post("/proactive/start", { suggestion_id: sound })).json(), { state: "unconfirmed", work_id: begun.work_id });
  assert.deepEqual(store.list(person.actor_id).map(work => work.work_id), [begun.work_id], "no second conversation");
  // A late receipt can arrive after the original page closed. Opening that conversation settles the suggestion.
  const { work } = await (await f.request(api + "/works/" + begun.work_id)).json() as { work: AssistantWork };
  store.requests.finishRequest(person.actor_id, `suggestion-${sound}`, { work, outcome: "started" });
  const received = await refresh(after.known);
  assert.ok("suggestions" in received);
  assert.deepEqual(received.suggestions.map(one => [one.suggestion_id, one.resume]), [[sound, "started"]]);
  assert.deepEqual(await (await post("/proactive/start", { suggestion_id: sound })).json(), { state: "started", work_id: begun.work_id });
  assert.equal(gate.suggestion(project.project_id, sound)!.answer, "started");
  assert.deepEqual((await (await f.request(api + "/proactive")).json() as ProactiveStanding).suggestions, []);
  // The person says something in the conversation of a look under way: from there it is theirs, and it holds up no other.
  const { look: { look_id } } = await begin(), looked = store.create({ actor_id: person.actor_id, title: "看一遍", scope: project.project_id, project_ref: project.reference, look: { look_id } } as never);
  gate.runsIn(look_id, looked.work_id, null);
  assert.equal(gate.underWay().length, 1);
  await post("/send", { work_id: looked.work_id, text: "接着看", request_id: crypto.randomUUID() });
  assert.deepEqual([gate.underWay(), store.get(person.actor_id, looked.work_id).look], [[], undefined]);
  const elsewhere = await f.project("别的项目");
  assert.equal((await f.request(`/projects/${elsewhere.project_id}/api/assistant/proactive/change`, { method: "POST", body: { do: "decline", suggestion_id: sound } })).status, 404, "answered only where it was said");
});

test("117-5 the project's own suggestions stand there as one, speak up once and go when the person skips them", { timeout: 120_000 }, async t => {
  const f = await serveHomeRuntime(t), project = await f.project("项目建议"), api = `/projects/${project.project_id}/api/assistant`;
  const store = f.host.assistantStore!(), actor = (await f.host.localPersonContext(project.reference)).actor_id, at = new Date().toISOString();
  const get = async () => await (await f.request(api + "/proactive")).json() as ProactiveStanding, post = async (path: string, body: object) => (await f.request(api + path, { method: "POST", body })).json();
  const nothing = await get();
  assert.deepEqual([nothing.suggestions, nothing.project], [[], undefined]);
  assert.deepEqual(await (await f.request(`${api}/proactive?known=${nothing.known}`)).json(), { same: true });
  const work = store.create({ actor_id: actor, title: "项目建议", scope: project.project_id, project_ref: project.reference } as never);
  store.setSetting(actor, `host-card-work:automation:${project.project_id}`, work.work_id);
  store.addCard({ card_id: "offer-1", work_id: work.work_id, revision: 1, run_id: null, title: "开启", summary: "", provider: "", capability_title: "", effect: "local_write", runs_as: "person", from: { surface: "automation-recommendations" },
    reference: { capability_id: "automation.adoption.adopt", provider_id: "p" }, input: { adopt: ["a", "b"] }, input_schema: { type: "object", properties: { adopt: { type: "array", items: { type: "string" } } } }, editable: ["adopt"], missing: [],
    choices: { adopt: [{ value: "a", label: "读代码库的技能" }, { value: "b", label: "连接 GitHub" }] }, status: "ready", created_at: at, updated_at: at } as never);
  assert.deepEqual((await get()).project, { work_id: work.work_id, card_id: "offer-1", things: ["读代码库的技能", "连接 GitHub"], unspoken: true });
  const speak = { do: "speak", suggestion_ids: [], card_id: "offer-1", surface: null };
  assert.deepEqual([await post("/proactive/change", speak), await post("/proactive/change", speak)], [{ speaks: ["offer-1"] }, { speaks: [] }]);
  assert.equal((await get()).project!.unspoken, false);
  assert.notEqual((await get()).known, nothing.known);
  await post(`/works/${work.work_id}/cards/offer-1/dismiss`, {});
  assert.deepEqual(await get(), nothing);
});

test("117-5 a habit goes to the new round with only the verified work record references, without any document", { timeout: 120_000 }, async t => {
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior; resetSecretStoreCache(); });
  const asked: string[] = [];
  const endpoint = await loopbackModel(t, (_url: unknown, init?: { body?: string | Uint8Array }) => {
    asked.push(typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array));
    return reply({ type: "text", text: "先核对三次记录。" });
  });
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-assistant-habit-")));
  await seedConfiguredModels(home, [{ provider_id: "local-only", model_id: "fixture-model" }], endpoint);
  const f = await serveHomeRuntime(t, { homeDirectory: home }), project = await f.project("每周小结", [builtinPluginUuid("pages")]);
  const person = await f.host.localPersonContext(project.reference), client = typedActionClient(f.host.actionClient(project.reference));
  for (const title of ["第一周", "第二周", "第三周"]) await client.invoke(person, { capability_id: "pages.create" }, { title, markdown: "例会" });
  const { records } = await client.invoke(person, observationActions.recordsQuery, { fact: "action.call", use: "assistant", limit: 100 });
  const occasions = records.filter(r => r.detail.action === "pages.create").map(r => ({ record_id: r.record_id, at: r.occurred_at }));
  assert.equal(occasions.length, 3);
  const { skills } = await client.invoke(person, { capability_id: "skills.catalog.list" }, { applies_to: "assistant" }) as { skills: { ref: { skill_id: string }; name: string }[] };
  const skill = skills.find(s => s.ref.skill_id === "usual-step")!;
  const store = f.host.assistantStore!(), gate = store.proactiveGate(person.actor_id, () => "Asia/Shanghai"), on = { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true };
  store.preferences.set(person.actor_id, "proactive", JSON.stringify(on));
  const answer = await gate.begin({ project_id: project.project_id, preference: on, opened: true, from: "2026-01-01T00:00:00.000Z", skills: true, held_until: null, changes: async () => null, glance: async () => null });
  assert.ok("look" in answer);
  const [pending] = gate.keep(answer.look.look_id, [{ kind: { skill: skill.ref, name: skill.name }, words: "每周都在写小结", first_step: "核对三次记录", sources: [], occasions }], on);
  gate.end(answer.look.look_id, "done");
  const api = `/projects/${project.project_id}/api/assistant/proactive`;
  const start = async () => (await f.request(api + "/start", { method: "POST", body: { suggestion_id: pending!.suggestion_id } })).json() as Promise<ProactiveStart>;
  const started = await start();
  assert.equal(started.state, "started", JSON.stringify(started));
  // A title request may also carry the words. Only the actual suggestion event names the first step.
  const turn = await until(async () => asked.find(body => body.includes("核对三次记录") && body.includes("每周都在写小结")), "the habit in the actual model request");
  for (const { record_id, at } of occasions) assert.ok(turn.includes(record_id) && turn.includes(at), record_id);
  assert.deepEqual(await start(), started);
});

test("117-7 a project that stands open is looked over again once what the person changed has settled, and not for what the Assistant did", { timeout: 120_000 }, async t => {
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior; resetSecretStoreCache(); });
  const asked: string[] = [];
  let glance = "not_worth", handed_in = 0;
  const endpoint = await loopbackModel(t, (_url: unknown, init?: { body?: string | Uint8Array }) => {
    const text = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array), { tools = [] } = JSON.parse(text) as { tools?: { name: string; input_schema?: { properties?: object } }[] };
    asked.push(text);
    const judged = tools.find(one => one.input_schema?.properties && "look" in one.input_schema.properties), handed = tools.find(one => one.name === "report-round");
    return judged ? reply({ type: "tool_use", name: judged.name, input: { look: glance } }) : text.includes("open_now") ? reply({ type: "text", text: JSON.stringify({ look: glance }) })
      : handed && !handed_in++ ? reply({ type: "tool_use", name: handed.name, input: { suggestions: [], quiet: "in_hand" } }) : reply({ type: "text", text: "好的。" });
  });
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-assistant-settled-")));
  await seedConfiguredModels(home, [{ provider_id: "local-only", model_id: "fixture-model" }], endpoint);
  const f = await serveHomeRuntime(t, { homeDirectory: home }), project = await f.project("河岸放映会", [builtinPluginUuid("pages")]), store = f.host.assistantStore!(), person = await f.host.localPersonContext(project.reference), client = f.host.actionClient(project.reference);
  store.preferences.set(person.actor_id, "proactive", JSON.stringify({ ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true }));
  const gate = store.proactiveGate(person.actor_id, () => "Asia/Shanghai"), post = async (body: object) => await (await f.request(`/projects/${project.project_id}/api/assistant/proactive/arrive`, { method: "POST", body })).json() as { look: boolean; hold?: string; again_at?: string };
  const write = async (title: string) => { await client.invoke(person, { capability_id: "pages.create" } as never, { title, markdown: "正文。" } as never); };
  const shift = (sql: string, ...values: string[]) => { const db = new DatabaseSync(join(home, "home", "home.db")); db.exec("PRAGMA busy_timeout=5000"); try { return db.prepare(sql).run(...values); } finally { db.close(); } };
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  await write("方案");
  assert.deepEqual(await post({}), { look: true });
  await until(async () => !gate.underWay().length, "the first look is over");
  shift("UPDATE assistant_looks SET started_at=?", ago(180)); shift("UPDATE due_changes SET at=?", ago(200));
  assert.deepEqual(await post({ opened: false }), { look: false, hold: "unchanged" }, "what was there before that look is none of it");
  await write("场地来信");
  const waits = await post({ opened: false });
  assert.deepEqual([waits.look, waits.hold], [false, "settling"]);
  assert.ok(Math.abs(Date.parse(waits.again_at!) - Date.now() - 600_000) < 30_000, waits.again_at);
  shift("UPDATE due_changes SET at=? WHERE at > ?", ago(15), ago(60));
  assert.deepEqual(await post({ opened: false }), { look: false, hold: "not_worth" });
  const glanced = asked.filter(text => text.includes("open_now"));
  assert.equal(glanced.length, 1);
  assert.match(glanced[0]!, /场地来信/u);
  assert.match(glanced[0]!, /方案/u, "beside the names of what was worked on lately");
  assert.deepEqual(await post({ opened: false }), { look: false, hold: "unchanged" }, "and is not asked about again");
  const { today } = await (await f.request(`/projects/${project.project_id}/api/assistant/proactive/status`)).json() as ProactiveStatus;
  assert.deepEqual(today.places.map(({ title, said, quiet }) => [title, said, quiet]), [["河岸放映会", 0, "not_worth"]]);
  shift("UPDATE assistant_glances SET upto=?", ago(100)); glance = "worth";
  // The same change made by a conversation of the Assistant's does not set it off.
  shift("INSERT INTO due_change_works(seq, plugin_uuid, work, led) SELECT seq, 'system.assistant-waits', 'w1', 0 FROM due_changes WHERE at > ?", ago(60));
  assert.deepEqual(await post({ opened: false }), { look: false, hold: "unchanged" });
  shift("DELETE FROM due_change_works WHERE work='w1' AND plugin_uuid=?", "system.assistant-waits");
  assert.deepEqual(await post({ opened: false }), { look: true });
});

test("117-8 what a look writes ahead stands in its suggestion, and goes into the conversation the person starts with what changed since", { timeout: 120_000 }, async t => {
  const prior = process.env.MOLIS_WORK_SECRET_BACKEND;
  process.env.MOLIS_WORK_SECRET_BACKEND = "file";
  t.after(() => { if (prior === undefined) delete process.env.MOLIS_WORK_SECRET_BACKEND; else process.env.MOLIS_WORK_SECRET_BACKEND = prior; resetSecretStoreCache(); });
  const asked: string[] = [], looked: string[] = [];
  let found: object[] = [], drawn: object[] = [];
  const endpoint = await loopbackModel(t, (_url: unknown, init?: { body?: string | Uint8Array }) => {
    const text = typeof init?.body === "string" ? init.body : new TextDecoder().decode(init?.body as Uint8Array), { tools = [] } = JSON.parse(text) as { tools?: { name: string }[] };
    asked.push(text);
    const tool = tools.find(one => one.name === "report-round");
    if (!tool) return reply({ type: "text", text: "好的。" });
    looked.push(text);
    if (looked.length === 1) return reply({ type: "tool_use", name: tool.name, input: { suggestions: found } });
    const id = /suggestions\W+id\W+([0-9a-f-]{36})/u.exec(text)?.[1];
    return looked.length === 2 ? reply({ type: "tool_use", name: tool.name, input: { draft: { suggestion_id: id ?? "none", title: "周三例会议程", text: "1. 入口改到东门\n2. 18 人分三组", missing: ["11 月预算，项目里没找到"], next_step: "把议程放进周三的例会", sources: drawn } } }) : reply({ type: "text", text: "好的。" });
  });
  const home = await realpath(await mkdtemp(join(tmpdir(), "molis-assistant-drafts-")));
  await seedConfiguredModels(home, [{ provider_id: "local-only", model_id: "fixture-model" }], endpoint);
  const f = await serveHomeRuntime(t, { homeDirectory: home }), project = await f.project("河岸放映会", [builtinPluginUuid("pages")]), api = `/projects/${project.project_id}/api/assistant`;
  const ask = async <T>(path: string, body?: object): Promise<T> => {
    const response = await f.request(api + path, body ? { method: "POST", body } : {}), answer = await response.json() as T;
    assert.equal(response.status, 200, JSON.stringify(answer));
    return answer;
  };
  const { values } = await ask<{ values: { key: string; revision: string }[] }>("/preferences"), now = values.find(one => one.key === ASSISTANT_PROACTIVE_SETTING)!;
  await ask("/preferences", { key: now.key, layer: "personal", expected_revision: now.revision, change: { set: { ...DEFAULT_ASSISTANT_PROACTIVE, enabled: true } }, request_id: crypto.randomUUID() });
  const person = await f.host.localPersonContext(project.reference), client = f.host.actionClient(project.reference);
  const page = async (title: string, markdown: string) => (await client.invoke(person, { capability_id: "pages.create" } as never, { title, markdown } as never) as { document: { id: string } }).document.id;
  const notes = await page("上周例会记录", "下次先定入口。"), people = await page("志愿者名单", "一共 18 人。");
  found = [{ kind: "prepare-ahead", words: "周三 10:00 例会，议程还没写", first_step: "起草议程", sources: [{ kind: "pages_document", id: notes, quote: "下次先定入口" }] }];
  drawn = [{ kind: "pages_document", id: people }];
  assert.deepEqual(await ask("/proactive/arrive", {}), { look: true });
  const one = await until(async () => { const { suggestions: [first] } = await ask<ProactiveStanding>("/proactive"); return first?.unspoken ? first : undefined; }, "the suggestion, once its look is over");
  assert.deepEqual({ ...one.draft, written_at: "" }, { title: "周三例会议程", text: "1. 入口改到东门\n2. 18 人分三组", missing: ["11 月预算，项目里没找到"], next_step: "把议程放进周三的例会", changed: [], written_at: "" }, looked.at(-1));
  assert.ok(looked[0]!.includes("## What to have ready") && looked[0]!.includes("## Keep quiet when"), "the Skills come whole with the round: a name alone says neither when to keep quiet nor what to write");
  assert.deepEqual([one.unseen, await ask("/proactive/change", { do: "seen", suggestion_ids: [one.suggestion_id] }), (await ask<ProactiveStanding>("/proactive")).suggestions[0]!.unseen], [true, { ok: true }, undefined]);

  await client.invoke(person, { capability_id: "pages.update" } as never, { id: people, markdown: "一共 19 人。" } as never);
  const again = (await ask<ProactiveStanding>("/proactive")).suggestions[0]!;
  assert.deepEqual(again.draft?.changed, ["志愿者名单"], "the page names what says something else since");

  const before = asked.length, started = await ask<ProactiveStart>("/proactive/start", { suggestion_id: one.suggestion_id });
  assert.ok(started.state === "started");
  const view = await until(async () => { const work = await ask<{ work: { state: string }; rounds: { materials: { title: string }[] }[] }>(`/works/${started.work_id}`); return work.work.state === "completed" ? work : undefined; }, "the round it started");
  assert.deepEqual(view.rounds[0]!.materials.map(({ title }) => title), ["周三例会议程"], "the conversation shows that the draft came along");
  const told = asked.slice(before).find(body => body.includes("changed_since"))!;
  assert.ok(told.includes("18 人分三组") && told.includes("志愿者名单") && told.includes("11 月预算"), "the model gets the draft, what it was written from that changed, and what is missing");
  assert.ok(told.includes("把议程放进周三的例会"), "and what its card told the person comes next");
  const db = new DatabaseSync(join(home, "home", "home.db"), { readOnly: true });
  assert.deepEqual(db.prepare("SELECT COUNT(*) AS n FROM assistant_drafts").get(), Object.assign(Object.create(null), { n: 0 }), "and the list keeps no copy");
  db.close();
  // In the conversation it goes the way of any material: once what it was written from is gone, no later round has its words.
  await client.invoke(person, { capability_id: "pages.delete" } as never, { id: people } as never);
  const since = asked.length;
  await ask("/send", { work_id: started.work_id, text: "接着说说", request_id: crypto.randomUUID() });
  const later = await until(async () => { const body = asked.slice(since).find(text => text.includes("接着说说")); return body; }, "the next round");
  assert.ok(!later.includes("18 人分三组"), "a draft does not outlive its source there");
});
