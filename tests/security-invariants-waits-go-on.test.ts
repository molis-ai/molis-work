/**
 * The rules by which a conversation goes on from something that appeared or changed (120-4): the person's unread words come first, the pause of what runs by
 * itself holds it back, it can do no more than the turn that waited, and the person sees and stops it. Only the model's replies are written here.
 */
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AssistantService, AssistantStore, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID, type SelfRunningCollection } from "@molis-ai/molis-work-contracts/platform/actions";
import { agentRoundOver } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { automaticActions } from "@molis-ai/molis-work-contracts/services/mainline";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { type Call, conversation, lists, type Reply, takesUp, until, waitFor } from "./fixtures/assistant-conversation.js";

const TODO = builtinPluginUuid("todo"), RULES = "system.assistant.rules", MAINLINE = "system.mainline";
const watch = (id: string): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: RULES, input: { waits_for: "投影仪确认好", kind: "todo_item", id, states: ["done"] } } });
const waits = (said: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: [...said.matchAll(/change_id\\*":\s*\\*"([\w-]+)/gu)].at(-1)![1] } }], onFailure: "continue", reason: "投影仪确认好" } });
const makes = (title: string): Call => ({ name: "change-reversible", input: { capability_id: "todo.items.create", provider_id: TODO, input: { title } } });
const lastAnswer = (said: string) => JSON.stringify((JSON.parse(said) as unknown[]).at(-1));

/** A conversation that waits for one to-do to be done: that is told without a model. */
async function waiting(t: Parameters<typeof conversation>[0], script: (id: () => string) => Reply[], before?: (c: Awaited<ReturnType<typeof conversation>>) => Promise<void>, helper?: () => Promise<string | Call>) {
  let id = "";
  const c = await conversation(t, script(() => id), helper, { plugins: [TODO], judge: () => assert.fail("its owner's word for it needs no model") }), { f, project } = c;
  const call = async <T>(provider_id: string, capability_id: string, input: object) => await f.host.actionClient(project.reference).invoke(await f.host.localPersonContext(project.reference), { capability_id, provider_id }, input) as T;
  ({ item: { id } } = await call<{ item: { id: string } }>(TODO, "todo.items.create", { title: "确认投影仪" }));
  await before?.(c);
  const platform = () => runningPartitionPlatformServices(f.home)!, store = f.host.assistantStore!();
  await c.say("投影仪确认好就通知大家。");
  await c.stands(1, "waiting");
  return { ...c, call, store, item: () => id, kept: () => store.changeWaits.of(c.id())[0], running: () => call<SelfRunningCollection>(RULES, "assistant.followups.running", {}).then(({ items }) => items.filter(one => one.id.startsWith("wait:"))),
    done: () => call(TODO, "todo.items.status", { id, status: "done" }), fire: (minutes: number) => platform().timer.fire(new Date(Date.now() + minutes * 60_000)),
    hold: (until: string | null) => call(MAINLINE, automaticActions.hold.capability_id, { until }) };
}

test("S-continuation-start 120-4 words of the person's that no turn has read come first: nothing goes on without them, they are not carried along, and with the next message both are there", { timeout: 180_000 }, async t => {
  const busy = Promise.withResolvers<void>();
  t.after(() => busy.resolve());
  let resumed = "";
  const c = await waiting(t, id => [() => watch(id()), waits, "等它勾掉。", async () => { await busy.promise; return "很久以前……"; }, said => { resumed = said; return "先不通知，只发给场务。"; }]);
  await c.say("先讲个长故事。");
  await until("the round to be at the model", () => c.seen.length === 4);
  await c.say("投影仪好了只告诉场务，别通知大家。");
  await c.stopReply();
  busy.resolve();
  await until("the words to be left unread", async () => (await c.read()).queued_inputs?.length === 1);
  await c.done(); await c.fire(3);
  await until("the person to be asked", async () => (await c.read()).work.state === "needs-check", async () => (await c.read()).work);
  const asks = await c.read();
  assert.deepEqual([asks.rounds.length, asks.queued_inputs?.map(({ text }) => text)], [2, ["投影仪好了只告诉场务，别通知大家。"]], "nothing began, and the words are where they were");
  await c.say("继续。");
  const done = await c.stands(3, "completed");
  assert.match(resumed, /投影仪好了只告诉场务，别通知大家。/u);
  assert.match(resumed, /What came of what this conversation waited for/u);
  assert.deepEqual([done.rounds[2]!.turns.at(-1)!.text, await c.waits()], ["先不通知，只发给场务。", []]);
});

test("S-continuation-start 120-4 a note of the Host's that waits unread is no word of the person's, and a queue that could not be read is asked for again", { timeout: 180_000 }, async t => {
  const c = await waiting(t, id => [() => watch(id()), waits, "等它勾掉。", "可以通知大家了。"]), adapter = c.agentHost.adapter("prologue"), read = adapter.readSession.bind(adapter);
  let asked = 0;
  t.mock.method(adapter, "readSession", async (...of: Parameters<typeof read>) => {
    const session = await read(...of);
    if (!c.kept()?.answer || session.latest_run && !agentRoundOver(session.latest_run)) return session;
    return { ...session, queued_inputs: asked++ ? [...session.queued_inputs ?? [], { input_id: "note", text: "", source: "host" as never }] : undefined };
  });
  await c.done(); await c.fire(3);
  await until("it to go on", async () => (await c.read()).rounds[1]?.phase === "completed", undefined, 90_000);
  assert.ok(asked > 1);
});

test("S-continuation-start S-27 120-4 while the person holds back what runs by itself nothing is looked at and nothing goes on, and once it is over the conversation goes on once", { timeout: 180_000 }, async t => {
  const c = await waiting(t, id => [() => watch(id()), waits, "等它勾掉。", "可以通知大家了。"]), later = new Date(Date.now() + 3_600_000).toISOString();
  await c.hold(later);
  await c.done(); await c.fire(3);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([c.kept()?.answer, (await c.read()).work.state], [undefined, "waiting"], "what came is not even looked at");
  // What was told a moment before the pause is not here yet either, to whoever looks.
  c.store.changeWaits.change(c.kept()!.change_id, row => ({ ...row, answer: { outcome: "arrived", at: new Date().toISOString(), object: { subject: { plugin_uuid: TODO, kind: "todo_item", id: "x" }, what: "changed", at: new Date().toISOString() } } }));
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([(await c.read()).rounds.length, (await c.read()).work.state, (await c.waits()).map(({ state }) => state)], [1, "waiting", ["waiting"]]);
  await c.hold(null); await c.fire(3);
  const done = await c.stands(2, "completed");
  assert.equal(done.rounds[1]!.turns.at(-1)!.text, "可以通知大家了。");
  await c.fire(90);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await c.read()).rounds.length, 2);
});

test("S-continuation-start 120-4 a pause that begins while the next turn is being prepared stops it, and what it waits for is listed and can be stopped until the pause is over", { timeout: 180_000 }, async t => {
  const c = await waiting(t, id => [() => watch(id()), waits, "等它勾掉。"]), { due } = runningPartitionPlatformServices(c.f.home)!, budgets = c.store.preferences.budgets.bind(c.store.preferences);
  // The last thing that is looked up before it begins.
  const paused = t.mock.method(c.store.preferences, "budgets", (...asked: Parameters<typeof budgets>) => { due.hold(c.project.project_id, new Date(Date.now() + 3_600_000).toISOString()); return budgets(...asked); }, { times: 1 });
  await c.done(); await c.fire(3);
  await until("it to be about to begin", () => paused.mock.callCount() === 1);
  await until("what is here to be kept for after the pause", () => due.readyAt({ install_id: "system.assistant-waits", plugin_id: "system.assistant-waits", partition_id: c.project.project_id }, `after-pause:${c.id()}`) !== null);
  const view = await c.read(), [row] = await c.running();
  assert.deepEqual([view.rounds.length, view.work.state, row?.title], [1, "waiting", "投影仪确认好"]);
  await c.call(RULES, "assistant.waits.stop", row!.stop!.input as object);
  assert.deepEqual([await c.running(), await c.waits()], [[], []]);
  await c.hold(null); await c.fire(5);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await c.read()).rounds.length, 1);
});

test("120-4 that pause holds back a wait on a file as well: what comes meanwhile has not come yet, and the conversation goes on once it is over", { timeout: 240_000 }, async t => {
  const c = await conversation(t, [waitFor("report.txt"), "等着。", "读到了。"]), hold = async (until: string | null) => { await c.f.host.actionClient(c.project.reference).invoke(await c.f.host.localPersonContext(c.project.reference), { capability_id: automaticActions.hold.capability_id, provider_id: MAINLINE }, { until }); };
  await c.say("report.txt 到了就读一下。");
  await c.stands(1, "waiting");
  await hold(new Date(Date.now() + 3_600_000).toISOString());
  const looked = async () => (await c.look())?.at;
  const before = await looked();
  await c.arrives("report.txt");
  await until("a look during the pause", async () => await looked() !== before, c.look, 90_000);
  assert.deepEqual([(await c.look())?.status, (await c.read()).rounds.length], ["pending", 1]);
  await hold(null);
  await until("the conversation to go on", async () => (await c.read()).rounds[1]?.phase === "completed", c.look, 90_000);
});

test("S-continuation-start 120-4 what the conversation handed out comes back during that pause as before, and is not told of what is here and held back", { timeout: 240_000 }, async t => {
  const back = Promise.withResolvers<void>(), told: string[] = [];
  t.after(() => back.resolve());
  const c = await waiting(t, id => [() => watch(id()), waits, "等它勾掉。",
    said => lists(said, "march"), takesUp("march"), { name: "delegate-work", input: { subagent: { instruction: "HELPER_TASK: check March.", idempotencyKey: "march", background: true } } }, "在查了。",
    said => { told.push(said); return "三月没问题。"; }, said => { told.push(said); return "可以通知大家了。"; }], undefined, async () => { await back.promise; return "March adds up."; });
  await c.say("再找人核对三月。");
  await until("the helper to be sent off", async () => (await c.read()).rounds[1]?.phase === "completed");
  await c.hold(new Date(Date.now() + 3_600_000).toISOString());
  c.store.changeWaits.change(c.kept()!.change_id, row => ({ ...row, answer: { outcome: "arrived", at: new Date().toISOString(), object: { subject: { plugin_uuid: TODO, kind: "todo_item", id: "x" }, what: "changed", at: new Date().toISOString() } } }));
  back.resolve();
  await until("the helper's result to be read", async () => (await c.read()).rounds[2]?.phase === "completed");
  assert.ok(!told[0]!.includes("What came of what this conversation waited for"));
  await c.hold(null); await c.fire(3);
  // The runtime looks again within a minute.
  await until("it to go on", async () => (await c.read()).rounds[3]?.phase === "completed", undefined, 90_000);
  assert.match(told[1]!, /What came of what this conversation waited for/u);
});

test("S-continuation-start 120-4 the turn that goes on may do what the one that waited could and may still be done now, whichever is less", { timeout: 240_000 }, async t => {
  const may = (c: Pick<Awaited<ReturnType<typeof conversation>>, "f">, capability_id: string, enabled: boolean) => c.f.host.assistantStore!().setActionEnabled(LOCAL_PERSON_ACTOR_ID, JSON.stringify([capability_id, TODO]), enabled);
  const told: string[] = [], hears = (next: Reply) => async (said: string) => { told.push(lastAnswer(said)); return typeof next === "function" ? await next(said) : next; };
  const archives = (id: string): Call => ({ name: "change-reversible", input: { capability_id: "todo.items.archive", provider_id: TODO, input: { id } } });
  const c = await waiting(t, id => [() => watch(id()), waits, "等它勾掉。", makes("多给的"), hears(() => archives(id())), hears("好。"), makes("本人让做的"), hears("记下了。")],
    async one => { may(one, "todo.items.create", false); });
  // One is let and one is taken back since. What is let since the conversation has from the person's next message on, and not by itself.
  may(c, "todo.items.create", true); may(c, "todo.items.archive", false);
  await c.done(); await c.fire(3);
  await c.stands(2, "completed");
  assert.deepEqual(told.map(said => /No capability with that exact identity is offered here.*nothing ran/u.test(said)), [true, true]);
  await c.say("那你记一条待办：本人让做的。");
  await c.stands(3, "completed");
  const { entries } = await c.call<{ entries: { title: string }[] }>(TODO, "todo.search.entries", { cursor: null, limit: 50 });
  assert.deepEqual(entries.map(({ title }) => title).sort(), ["本人让做的", "确认投影仪"]);
});

test("S-continuation-start 120-4 that holds for all that comes of it, a part it hands out and the turns after it, until the person speaks", { timeout: 300_000 }, async t => {
  const told: string[] = [], hears = (next: Reply) => async (said: string) => { told.push(lastAnswer(said)); return typeof next === "function" ? await next(said) : next; }, helps: (string | Call)[] = [makes("子任务多给的"), "没记成。"];
  const c = await waiting(t, id => [() => watch(id()), waits, "等它勾掉。",
    said => lists(said, "part"), takesUp("part"), { name: "delegate-work", input: { title: "记一条", brief: "HELPER_TASK: 记一条待办。", acceptance: "记好" } }, "交出去了。",
    makes("后一轮多给的"), hears("没记成。"), makes("本人让做的"), hears("记下了。")],
    async ({ f }) => { f.host.assistantStore!().setActionEnabled(LOCAL_PERSON_ACTOR_ID, JSON.stringify(["todo.items.create", TODO]), false); }, async () => helps.shift() ?? "没记成。");
  c.store.setActionEnabled(LOCAL_PERSON_ACTOR_ID, JSON.stringify(["todo.items.create", TODO]), true);
  await c.done(); await c.fire(3);
  await until("the turn after the part", async () => (await c.read()).rounds[2]?.phase === "completed", async () => (await c.read()).rounds.map(({ turns }) => turns.map(({ text }) => text)));
  const titles = async () => (await c.call<{ entries: { title: string }[] }>(TODO, "todo.search.entries", { cursor: null, limit: 50 })).entries.map(({ title }) => title).sort();
  assert.deepEqual([helps, await titles()], [[], ["确认投影仪"]], "neither the part nor the turn it came back to had what was let since");
  assert.match(told[0]!, /No capability with that exact identity is offered here/u);
  await c.say("那你记一条待办：本人让做的。");
  await until("the person's turn", async () => (await c.read()).rounds[3]?.phase === "completed");
  assert.deepEqual(await titles(), ["本人让做的", "确认投影仪"]);
});

test("S-partition-wake-scope 120-4 what the conversation changes itself, or has a part do, does not have it go on, and the same done by the person does", { timeout: 240_000 }, async t => {
  const judged: string[] = [], helps: (string | Call)[] = [makes("问小王要总价"), "记好了。"];
  const c = await conversation(t, [{ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: RULES, input: { waits_for: "小王的报价", kind: "todo_item" } } }, waits, "等着。",
    makes("问小王要报价"),
    // The step the wait hangs on is not this turn's: it lists one of its own for the part.
    said => lists(said, "total"), takesUp("total"), { name: "delegate-work", input: { title: "总价", brief: "HELPER_TASK: 记一条待办，问小王要总价。", acceptance: "记好" } }, "记下了，总价那条交出去了。", "都记好了。", "报价到了。"],
    async () => helps.shift() ?? "记好了。", { plugins: [TODO], judge: said => { judged.push(said); return { w1: /(t\d+)/u.exec(said.slice(said.indexOf("小王的报价：三万") - 400))?.[1] ?? "none" }; } }), { f, project } = c;
  const timer = () => runningPartitionPlatformServices(f.home)!.timer.fire(new Date(Date.now() + 180_000));
  await c.say("小王的报价到了告诉我。");
  await c.stands(1, "waiting");
  await c.say("先记一条待办：问小王要报价。再找人记一条：问小王要总价。");
  await until("the part to be back", async () => (await c.read()).rounds.at(-1)!.turns.at(-1)?.text === "都记好了。", async () => (await c.read()).rounds.map(({ phase }) => phase));
  const { db } = runningPartitionPlatformServices(f.home)!.due as unknown as { db: { prepare(sql: string): { all(...values: string[]): Record<string, unknown>[] } } };
  const made = () => db.prepare("SELECT DISTINCT c.subject_id FROM due_changes AS c JOIN due_change_works AS w USING (seq) WHERE c.subject_kind = 'todo_item' AND c.what = 'made' AND w.plugin_uuid = 'system.assistant-waits' AND w.work = ?").all(c.id()).length;
  assert.equal(made(), 2, "the platform keeps of both which conversation they come from");
  await timer();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([judged, f.host.assistantStore!().changeWaits.of(c.id())[0]!.pending], [[], []], "neither is anything that came");
  await f.host.actionClient(project.reference).invoke(await f.host.localPersonContext(project.reference), { capability_id: "todo.items.create", provider_id: TODO }, { title: "小王的报价：三万" });
  await timer();
  await until("it to go on", async () => (await c.read()).rounds.at(-1)!.turns.at(-1)?.text === "报价到了。");
  assert.equal(judged.length, 1);
  assert.ok(!/问小王要/u.test(judged[0]!));
});

test("R-46 120-4 what a conversation waits for is in the list of what runs by itself, and stopping it there has nothing go on; no model can", { timeout: 180_000 }, async t => {
  const c = await waiting(t, id => [() => watch(id()), waits, "等它勾掉。"]), [row] = await c.running();
  assert.deepEqual([row?.title, row?.when, row?.next_at, row?.state, row?.open], ["投影仪确认好", { awaits: "确认投影仪" }, null, "on", { kind: "item", surface: "assistant", id: c.id(), title: (await c.read()).work.title, label: row?.open?.label }]);
  const agent = { ...await c.f.host.localPersonContext(c.project.reference), audience: "agent" as const, principal: { kind: "assistant" as const } };
  // To an AI that reads the list what the person keeps from AI has no name, also not in what the conversation called it.
  const listed = async () => (await c.f.host.actionClient(c.project.reference).invoke(agent, { capability_id: "assistant.followups.running", provider_id: RULES }, {}) as SelfRunningCollection).items.find(({ id }) => id === row!.id)!;
  assert.equal((await listed()).title, "投影仪确认好");
  // Its card is made a moment after the to-do; no other refusal is waited out.
  await until("the to-do's card, to keep it from AI", () => c.call("system.knowledge", "knowledge.card.exclude", { subject: { kind: "todo_item", id: c.item() }, excluded: true })
    .then(() => true, (error: { code?: string }) => { if (error.code !== "knowledge.unknown") throw error; return false; }));
  const hidden = await listed();
  assert.ok(!/投影仪/u.test(hidden.title) && "awaits" in hidden.when && !/投影仪/u.test(hidden.when.awaits));
  await assert.rejects(c.f.host.actionClient(c.project.reference).invoke(agent, { capability_id: "assistant.waits.stop", provider_id: RULES }, row!.stop!.input), { code: "actions.forbidden" });
  assert.deepEqual(await c.call(MAINLINE, automaticActions.stop.capability_id, { source: { capability_id: "assistant.followups.running", provider_id: RULES }, id: row!.id }), { stopped: true, back: { capability_id: "assistant.waits.again", input: row!.stop!.input } });
  assert.deepEqual([await c.waits(), await c.running(), (await c.read()).work.state], [[], [], "completed"]);
  await assert.rejects(c.call(RULES, "assistant.waits.stop", row!.stop!.input as object), { code: "assistant.not_found" });
  await c.done(); await c.fire(3);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal((await c.read()).rounds.length, 1);
});

test("S-continuation-start 120-4 an account the person connects has the turn begin as theirs only where nothing else was waited for with it", async t => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), work = store.create({ actor_id: LOCAL_PERSON_ACTOR_ID, title: "报价", scope: "board", origin: null, project_ref: { project_id: "board", storage_key: "memory:project" } });
  store.update(LOCAL_PERSON_ACTOR_ID, work.work_id, null, { session_id: "s" }, false);
  store.addRound(work.work_id, { run_id: "r", text: "报价", materials: [], context: null, started_at: work.created_at });
  const account = { kind: "external", ref: "molis.connector-setup" }, quote = { kind: "external", ref: "molis.change-arrived", change_id: "c" };
  let conditions: Record<string, { conditions: object[] }> = {}, unread: object[] = [];
  const views = (id: string) => ({ session_id: "s", wait: { wait_id: id, session_id: "s", run_id: "r", for_rounds: ["r"], by: "agent", reason: "报价", state: "satisfied", ...conditions[id]! }, continuation: { state: "eligible", auto: true, request_key: "k", taskboard_id: "b", node_id: "n" } });
  const adapter = { readSession: async () => ({ latest_run: null, queued_inputs: unread }), collaboration: { read: async (_project: string, _session: string, id?: string) => (id ? [id] : Object.keys(conditions)).map(views) } };
  const service = new AssistantService(store, { personalSpace: async () => assert.fail(), host: async () => ({ adapter: () => adapter }) as never, authority: async () => assert.fail("not reached") }, LOCAL_PERSON_ACTOR_ID);
  t.after(() => service.close());
  const begun: unknown[] = [];
  service.dispatcher.dispatch = async (...[, , , , , , , , intent]: Parameters<typeof service.dispatcher.dispatch>) => { begun.push([intent?.persons_part === true, intent?.given !== undefined]); return { run_id: "next" } as never; };
  const goOn = async (waits: typeof conditions, ...together: string[]) => {
    conditions = waits; begun.length = 0;
    const answer = await service.continuations.startFor({ runtime_id: "prologue", project_id: "board", session_id: "s", owner: { plugin_id: ASSISTANT_PLUGIN_ID, install_id: ASSISTANT_INSTALL_ID }, request_key: "k", wait_id: "w", ...(together.length ? { together } : {}), taskboard_id: "b", node_id: "n", rounds_alone: 0 });
    return begun[0] ?? ("refused" in answer ? answer.refused.code : answer);
  };
  const alone = { w: { conditions: [account] } }, both = { w: { conditions: [account, quote] } }, beside = { w: { conditions: [account] }, v: { conditions: [quote] } };
  assert.deepEqual([await goOn(alone), await goOn(both), await goOn(beside, "v")], [[true, false], [false, true], [false, true]]);
  unread = [{ input_id: "q", text: "先别发。" }];
  assert.deepEqual([await goOn(alone), await goOn(both), await goOn(beside, "v")], [[true, false], "assistant.unread_words", "assistant.unread_words"]);
});
