/**
 * What a time that came may have changed with nobody there (S-agent-handover, decision 129 ⑨): the Assistant's round itself only reads, and hands on to the one
 * plugin the person chose for that schedule, while they let its work go there for good.
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AssistantScheduledHand } from "@molis-ai/molis-work-contracts/services/assistant-scheduled";
import { reportOnlyAuthority } from "@molis-ai/molis-work-service-assistant";
import { createScheduledWorks } from "../horizontal/assistant/dist/assistant-scheduled.js";
import { ASSISTANT_PLUGIN_ID, type AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { scheduleActions } from "@molis-ai/molis-work-plugin-schedule";
import { bench, HAND, PROJECT, there, theyAsk, until, type Call } from "./fixtures/assistant-bench.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { scheduleHome } from "./fixtures/schedule-home.js";
import { MAKER, TAKER } from "./fixtures/work-taker.js";

const KEEPER = "4bf2ba62-9fbf-4992-afb8-a439d8224336", OTHER = "c0e291ad-8f48-464e-b0b8-d86e558306a8", WORDS = "检查按钮，不是蓝色就改成蓝色", LINE = "nightly";
const call = (plugin_id = KEEPER, more: object = {}) => ({ actor_id: "web-user", project_id: PROJECT.project_id, audience: "plugin", principal: { kind: "plugin", plugin_uuid: plugin_id }, permissions: ["agent:run"],
  host_plugin: { plugin_id, install_id: "keeper", declaration: { manifest: { name: "Keeper" } } }, beforeEffect: async () => {}, ...more }) as unknown as ActionExecutionContext;
type Bench = Awaited<ReturnType<typeof bench>>;
const choose = (b: Bench, hand_to: AssistantScheduledHand | null = { plugin_id: TAKER }, { text = WORDS, line = LINE, by = "person" as "person" | null, plugin = KEEPER } = {}) => b.service.scheduled.arrange({ line, text, hand_to }, PROJECT.project_id, call(plugin), by ?? undefined);
const come = async (b: Bench, request_id: string, { text = WORDS, line = LINE, plugin = KEEPER } = {}) => (await b.service.scheduled.run({ request_id, title: "每晚检查", text, line }, PROJECT as never, call(plugin), () => undefined)).work_id;
const asked = (b: Bench) => until(() => b.queue.list(PROJECT.project_id, "pending")[0], "the card");
const answer = async (b: Bench, decision: "approve" | "reject", more: object = {}) => { const card = await asked(b); await b.queue.respond({ review_id: card.review_id, version: card.reference.version, actor_id: "web-user", decision, ...more } as never); return card; };
/** The person lets the Assistant's work go there for good, on the keeper's page. */
const letIt = async (b: Bench) => { const lets = b.service.scheduled.let({ line: LINE, title: "每晚检查" }, PROJECT.project_id, call(), "person"); await answer(b, "approve", { remember: "permanent" }); return lets; };
const rolesOf = async (b: Bench, id: string) => { const { session_id } = b.store.get("web-user", id), { runs } = await b.adapter.readSession({ runtime_id: "prologue", session_id: session_id! }); return (await Promise.all(runs.map(run => b.adapter.read(run)))).map(run => run.frozen.role_id); };
const refusedFor = (key: string) => (error: unknown) => error instanceof ActionError && error.text_key === key;
const once = (t: TestContext, script: Parameters<typeof bench>[1]) => bench(t, script);

test("S-agent-handover with nobody there a time hands the change to the plugin the person chose for it, looks at what came back, and asks nobody; its own rounds only read", { timeout: 90_000 }, async t => {
  const back: string[] = [], b = await once(t, { assistant: [() => HAND, () => "交给它了。", said => { back.push(said); return "按钮已经是蓝色。"; }, () => "你说。"], maker: [() => "蓝色好了。"] });
  assert.deepEqual(await choose(b), { lets: false });
  assert.deepEqual(await letIt(b), { lets: true });
  const id = await come(b, "one"), view = await b.ended(id, 2);
  assert.match(back[0]!, /蓝色好了/u);
  assert.deepEqual([b.taker.started.length, b.taker.opened.map(({ place }) => [place.role_id, place.workspace_id]), view.reviews, b.queue.list(PROJECT.project_id, "pending").length], [1, [["maker", "main"]], [], 0]);
  assert.deepEqual(await rolesOf(b, id), ["assistant-scheduled", "assistant-scheduled"], "the round the Host goes on with only reads as well");
  assert.deepEqual((await b.service.scheduled.read([id], PROJECT.project_id, KEEPER, { reply: true, lines: [LINE] })), { works: [{ work_id: id, state: "succeeded", reply: "按钮已经是蓝色。" }], arranged: [{ line: LINE, hand_to: { plugin_id: TAKER } }] });
  // From here on it is the person's conversation, with all one of theirs has.
  await b.say("再说说", id);
  await b.ended(id, 3);
  assert.equal((await rolesOf(b, id)).at(-1), "assistant");
});

test("S-agent-handover nobody is asked while a time's work goes on: what needs a yes it does not have is left undone, the round goes on and is told so", { timeout: 90_000 }, async t => {
  const heard: string[] = [], WRITE: Call = { name: "write", input: { path: "button.txt", text: "蓝" } };
  const b = await once(t, { assistant: [() => HAND, () => "交给它了。", () => "按钮没改成。"], maker: [() => WRITE, said => { heard.push(said); return "没写进去。"; }, () => WRITE, () => "这次写好了。"] });
  b.taker.changes = true;
  await choose(b); await letIt(b);
  const cards: string[] = [];
  b.queue.observeWaiting((request, waiting) => { if (waiting) cards.push(request.kind); });
  const id = await come(b, "one"), view = await b.ended(id, 2);
  assert.deepEqual([b.taker.started.length, cards, b.queue.list(PROJECT.project_id, "pending").length], [1, [], 0], "no card, and nothing waits");
  assert.match(heard[0]!, /nobody is asked during scheduled work/u);
  assert.equal((await b.part(id))?.state, "completed", JSON.stringify(view));
  const [refused] = b.queue.list(PROJECT.project_id, "rejected");
  assert.deepEqual([refused?.kind, b.queue.receipt(refused!.review_id)?.source], ["text-edit", { ...b.queue.receipt(refused!.review_id)?.source, kind: "policy", owner: "agent.nobody-asked" }], "on record as left undone, not as the person's no");
  // What they ask for there in their own words is theirs, and asked about as ever.
  await theyAsk(b, (await b.part(id))!.work_id, "那现在写吧");
  assert.equal((await asked(b)).kind, "text-edit");
  await answer(b, "approve");
  await until(async () => (await there(b, (await b.part(id))!.work_id)).at(-1)!.phase === "completed", "their round over");
});

test("S-agent-handover with nobody there work goes to no role but the chosen plugin's, and a part of it is sent on, never one of its own", { timeout: 90_000 }, async t => {
  const refused: string[] = [], told = (said: string) => { refused.push(/only to the plugin the person chose/u.test(said.slice(said.lastIndexOf('[{"content":'))) ? "refused" : "went"); };
  const to = (role?: string): Call => ({ name: "delegate-work", input: { title: "按钮", brief: "PAINT_THE_BUTTON", acceptance: "蓝色", ...(role ? { role } : {}) } });
  const b = await once(t, { assistant: [() => to("personal:editor"), said => { told(said); return to(); }, said => { told(said); return HAND; }, said => { told(said); return "交给它了。"; }, () => "好了。"], maker: [() => "蓝色好了。"] });
  await choose(b); await letIt(b);
  await b.ended(await come(b, "one"), 2);
  assert.deepEqual([refused[0], refused.at(-1), b.taker.opened.length], ["refused", "went", 1]);
});

test("S-agent-handover C-09 while the person does not let it, or takes it back, a time only looks; one that waits for its turn is not begun either", { timeout: 90_000 }, async t => {
  const held = Promise.withResolvers<void>(); t.after(() => held.resolve());
  const b = await once(t, { assistant: [() => HAND, () => "交给它了。", () => HAND, () => "也交给它了。", ...Array.from({ length: 4 }, () => () => "知道了。")], maker: [() => "只看了看。", async () => { await held.promise; return "蓝色好了。"; }, () => "不该开始。"] });
  await choose(b);
  const looked = await come(b, "before");
  await b.ended(looked, 1);
  assert.deepEqual([b.store.get("web-user", looked).scheduled_to, b.taker.opened.length], [undefined, 0], "the time is carried out all the same, and hands on nothing");
  await letIt(b);
  const first = await come(b, "one");
  await until(() => b.taker.started.length === 1, "the first at work");
  const second = await come(b, "two");
  await until(async () => (await b.part(second))?.state === "queued", "the second in line behind it");
  await b.takeBack();
  held.resolve();
  await until(async () => (await b.part(first))?.state === "completed", "the first over");
  await until(async () => (await b.part(second))?.state !== "queued", "the second decided");
  assert.equal(b.taker.started.length, 1, "nothing more goes out");
});

test("S-agent-handover what a time hands out waits for what the time before it did, also while that waits for the person", { timeout: 90_000 }, async t => {
  const b = await once(t, { assistant: [() => HAND, () => "交给它了。", () => HAND, () => "也交给它了。", () => "好了。", () => "好了。"], maker: [() => ({ name: "ask-user", input: { purpose: "person", why: "哪种蓝？" } }), () => "深蓝好了。", () => "第二遍也好了。"] });
  await choose(b); await letIt(b);
  const first = await come(b, "one"), { work_id } = await until(() => b.part(first), "the part"), question = async () => (await b.read(work_id)).rounds.at(-1)?.awaiting_input[0];
  await until(question, "the question");
  const second = await come(b, "two");
  await until(async () => (await b.part(second))?.state === "queued", "the second in line");
  const states = async () => (await b.service.scheduled.read([first, second], PROJECT.project_id, KEEPER)).works.map(one => one.state);
  assert.deepEqual([b.taker.started.length, await states()], [1, ["waiting", "running"]], "the schedule says which one waits for the person");
  await b.service.outcomes.answer(work_id, { run_id: (await b.read(work_id)).rounds.at(-1)!.run_id, pending_id: (await question())!.pending_id, text: "深一点的" }, { project_ref: PROJECT });
  await b.ended(second, 2);
  assert.equal(b.taker.started.length, 2);
});

test("S-agent-handover C-11 only the person or their Assistant chooses who makes a schedule's changes, for the words they chose it for, and no plugin has the choice of another's", { timeout: 90_000 }, async t => {
  const b = await once(t, { assistant: [], maker: Array.from({ length: 6 }, () => () => "只看了看。") }), handed = async (request: string, more: Parameters<typeof come>[2] = {}) => b.store.get("web-user", await come(b, request, more)).scheduled_to;
  await assert.rejects(choose(b, undefined, { by: null }), refusedFor("workbench.assistant.error.scheduled-hand-person"), "a plugin by itself, its Agent, an external tool, a workflow");
  await assert.rejects(b.service.scheduled.arrange({ line: LINE, text: WORDS, hand_to: { plugin_id: TAKER } }, PROJECT.project_id, call(KEEPER, { permissions: ["schedule:write"] }), "person"), refusedFor("common.error.forbidden"));
  await assert.rejects(choose(b, { plugin_id: TAKER, folder: "gone" }), refusedFor("workbench.assistant.error.scheduled-taker"));
  await assert.rejects(choose(b, { plugin_id: OTHER }), refusedFor("workbench.assistant.error.scheduled-taker"));
  assert.equal(await handed("none"), undefined, "nobody was chosen");
  await choose(b); await letIt(b);
  assert.deepEqual(await handed("chosen"), { plugin_id: TAKER, line: `${KEEPER}/${PROJECT.project_id}/${LINE}` });
  assert.equal(await handed("words", { text: "删掉所有按钮" }), undefined, "other words are another request");
  assert.equal(await handed("another", { plugin: OTHER }), undefined, "another plugin's schedule of the same name");
  b.taker.folders.push({ workspace_id: "docs", name: "docs" } as never);
  assert.equal(await handed("folders"), undefined, "which of several folders was never said");
  // Taking the choice back needs nobody.
  await choose(b, null, { by: null });
  assert.deepEqual((await b.service.scheduled.read([], PROJECT.project_id, KEEPER, { lines: [LINE] })).arranged, []);
});

test("S-agent-handover the card stands on the page of the plugin that keeps the times, offers the lasting yes alone, and gives the Assistant's own permission", { timeout: 60_000 }, async t => {
  const b = await once(t, { assistant: [], maker: [] }), ask = () => b.service.scheduled.let({ line: LINE, title: "每晚检查" }, PROJECT.project_id, call(), "person");
  await assert.rejects(ask(), refusedFor("workbench.assistant.error.scheduled-taker"), "nobody was chosen for it");
  await choose(b);
  await assert.rejects(b.service.scheduled.let({ line: LINE, title: "每晚检查" }, PROJECT.project_id, call(), undefined), refusedFor("workbench.assistant.error.scheduled-hand-person"));
  for (const said of ["reject", "approve"] as const) {
    const lets = ask(), card = await answer(b, said);
    assert.deepEqual([card.plugin_id, card.run, card.operation, (card.document as { lasting_only?: true }).lasting_only, await lets], [ASSISTANT_PLUGIN_ID, null, { operation_id: LINE, kind: "hand-work", asked_on: KEEPER }, true, { lets: false }], said);
  }
  const over = new AbortController(), left = b.service.scheduled.let({ line: LINE, title: "每晚检查" }, PROJECT.project_id, call(KEEPER, { signal: over.signal }), "person");
  await asked(b); over.abort();
  assert.deepEqual([await left, b.queue.list(PROJECT.project_id, "pending").length], [{ lets: false }, 0], "whoever asked is gone, and so is the card");
  assert.deepEqual(await letIt(b), { lets: true });
  assert.deepEqual([await ask(), (await b.service.scheduled.takers(PROJECT.project_id)).takers.map(one => [one.plugin_id, one.lets])], [{ lets: true }, [[TAKER, true]]], "what they let already is not asked about");
  await b.takeBack();
  assert.deepEqual((await b.service.scheduled.takers(PROJECT.project_id)).takers.map(one => one.lets), [false]);
});

test("S-push-standing what goes out from there is let with the same yes or left out of it, for the one repository the card names, and is asked once", { timeout: 60_000 }, async t => {
  const push = { plugin_id: TAKER, provider_id: "vcs", capability_id: "vcs.push", object: "github.com/team/work", place: "github.com/team/work" };
  for (const [remember, effect] of [["sends", "allow"], ["permanent", "ask"]] as const) {
    const b = await once(t, { assistant: [], maker: [] }), person = { principal: { kind: "human" as const, entry: "workbench" as const }, project_id: PROJECT.project_id, actor_id: "web-user", audience: "user" as const, permissions: [] }, asks: (string | null)[] = [];
    const kept = async () => (await b.queue.permissions.listGrants(person, { subjectKey: `plugin:${TAKER}` })).items.map(row => [row.capability, row.effect]);
    b.takers.sends = async (_space, _plugin, folder) => { asks.push(folder); return (await kept()).length ? undefined : { place: push.place, what: [["推送"]], sends: [push] }; };
    await choose(b);
    const lets = b.service.scheduled.let({ line: LINE, title: "每晚检查" }, PROJECT.project_id, call(), "person"), card = await asked(b), { document } = card;
    assert.ok(document.kind === "tool-operation" && document.sends?.place === push.place);
    assert.match(JSON.stringify(document.fields), /推送.*github\.com\/team\/work/u, "it says what and where");
    assert.deepEqual((await b.queue.readMany([card.review_id]))[0]!.decisions.keep, ["sends", "permanent"]);
    await answer(b, "approve", { remember });
    assert.deepEqual([await lets, await kept(), asks], [{ lets: true }, [[capability.actionOf("vcs", "vcs.push", push.object), effect]], [null]]);
    assert.deepEqual(await b.service.scheduled.let({ line: LINE, title: "每晚检查" }, PROJECT.project_id, call(), "person"), { lets: true }, "answered once, it is not asked again");
    assert.equal(b.queue.list(PROJECT.project_id, "pending").length, 0);
  }
});

test("S-agent-handover set in a conversation, the Assistant asks the person there", { timeout: 60_000 }, async t => {
  let work_id = "";
  const answers: unknown[] = [], b = await once(t, { assistant: [async () => {
    b.taker.folders.push({ workspace_id: "docs", name: "Docs" } as never);
    await choose(b, { plugin_id: TAKER, folder: "docs" }, {});
    answers.push(await b.service.scheduled.let({ line: LINE, title: "每晚检查" }, PROJECT.project_id, call(), { work_id }));
    return "设好了。";
  }], maker: [] });
  work_id = await b.say("每晚检查按钮，不对就让工坊改");
  const shown = JSON.stringify(await b.card(work_id));
  assert.match(shown, /Workshop/u);
  assert.match(shown, /Docs/u, "conversation handover approval card displays the chosen hand_to.folder");
  assert.equal((await b.read(work_id)).reviews[0]!.hand_over?.lasting_only, true);
  await b.allow(work_id);
  await b.ended(work_id, 1);
  assert.deepEqual([answers, MAKER.startsWith(`plugin:${TAKER}`)], [[{ lets: true }], true]);
});

test("S-agent-handover C-11 the Host tells from the running call who chooses who makes a task's changes: the person or their Assistant, and nobody behind or beside them", { timeout: 60_000 }, async t => {
  const f = await scheduleHome(t), OTHER = builtinPluginUuid("risk"), agent = { audience: "agent", permissions: ["schedule:read", "schedule:write"] };
  const work_id = (await f.web.post<{ work: AssistantWork }>(`/projects/${f.project.project_id}/api/assistant/send`, { text: "你好", request_id: "say-hello-1", scope: f.project.project_id })).work.work_id;
  // Nobody takes work in this project, so whoever may choose hears that, and whoever may not hears that first.
  const choose = async (more: object) => {
    try { await f.client.invoke({ ...f.person, ...more } as never, scheduleActions.create, { title: "每晚", instructions: "失败的测试修好", at: new Date(Date.now() + 3_600_000).toISOString(), hand_to: { plugin_id: builtinPluginUuid("coding") } }); return "chosen"; }
    catch (error) { return (error as { text_key?: string }).text_key; }
  };
  const may = "workbench.assistant.error.scheduled-taker", mayNot = "workbench.assistant.error.scheduled-hand-person";
  assert.deepEqual({
    "the person on the page": await choose({}),
    "their Assistant": await choose({ ...agent, principal: { kind: "assistant" }, audit_actor_id: `assistant:${work_id}` }),
    "the Assistant in no conversation": await choose({ ...agent, principal: { kind: "assistant" } }),
    "their Assistant in a conversation another plugin opened": await choose({ ...agent, principal: { kind: "assistant" }, audit_actor_id: `assistant:${work_id}`, answers_plugins: [OTHER] }),
    "another plugin's Agent": await choose({ ...agent, principal: { kind: "plugin", plugin_uuid: OTHER }, audit_actor_id: "agent:prologue:one" }),
    "a page of another plugin": await choose({ delegated_by: OTHER }),
    "an outside tool": await choose({ audience: "mcp", principal: { kind: "mcp_client", client_id: "outside" } }),
    "a workflow": await choose({ audience: "workflow", principal: { kind: "workflow", workflow_id: "nightly" } }),
  }, { "the person on the page": may, "their Assistant": may, "the Assistant in no conversation": mayNot, "their Assistant in a conversation another plugin opened": mayNot, "another plugin's Agent": mayNot, "a page of another plugin": mayNot, "an outside tool": mayNot, "a workflow": mayNot });
  assert.deepEqual((await f.client.invoke(f.person, scheduleActions.list, {})).items, [], "nothing is kept as a task that only looks when more was asked for");
});

test("S-agent-handover a time whose round hands its result in to its keeper hands nothing on, though the person chose and lets it", { timeout: 60_000 }, async t => {
  const b = await once(t, { assistant: [], maker: [] }), started: unknown[] = [];
  await choose(b); await letIt(b);
  const works = createScheduledWorks({ actorId: "web-user", store: b.store, takers: b.takers, reviews: async () => b.queue, partsAsk: async () => false, projectTitle: async () => "项目", pluginTitle: id => id, state: async () => "running", goesOnFromParts: async () => null, skills: async () => [], stop: async () => {},
    letAhead: async () => { throw new Error("nobody is asked"); }, round: async () => { throw new Error("nothing is read"); }, firstRun: async () => null, takenUp: () => {}, stillReads: () => true, reportTo: async () => ({ bind: async () => { throw new Error("no round runs"); }, reads_by: { permissions: [], ticks: [] }, without: [], takenBack: () => false }),
    start: async (work, _text, _materials, _context, intent, caller) => {
      await caller.beforeStart(); intent.handed?.();
      started.push([work.scheduled_to?.plugin_id, work.hands_in !== undefined, intent.report !== undefined, intent.not_handed]);
      b.store.addRound(work.work_id, { run_id: `run-${started.length}`, text: "", materials: [], context: null, started_at: "2026-12-14T01:00:00.000Z" } as never);
      return { work, run_id: `run-${started.length}` } as never;
    } } as Parameters<typeof createScheduledWorks>[0]);
  const run = (request_id: string, more: object = {}) => works.run({ request_id, title: "每晚检查", text: WORDS, line: LINE, ...more }, PROJECT as never, call(), () => undefined);
  await run("hands-on"); await run("hands-in", { report: { action: "keeper.take" } });
  assert.deepEqual(started, [[TAKER, false, false, undefined], [undefined, true, true, undefined]]);
  // Were both given to one round all the same, it would have the hand-in alone.
  const given = reportOnlyAuthority({ actions: async () => ({ discover: async () => [], discoverOne: async () => undefined, delegate: { chosen: () => ({ chose: true }) } }) } as never, { report: (async () => ({})) as never, chosen: { plugin_id: TAKER, line: LINE } });
  const client = await given.actions!("prologue" as never, { session: { session_id: "s" } } as never);
  assert.deepEqual([client.delegate, typeof client.bindRoundReport], [undefined, "function"]);
});
