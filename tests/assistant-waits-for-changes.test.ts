/**
 * The Assistant waits for something that is to appear or change in a plugin and goes on by itself once it is here (120-4): the whole way, from the round that
 * begins to watch to the one that goes on, through the real change register, runtime, permissions and plugins. Only the model's replies are written here.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { existingPartitionPluginHost, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { type Call, conversation, listed, type Reply, until, withdraw } from "./fixtures/assistant-conversation.js";

const TODO = builtinPluginUuid("todo"), PAGES = builtinPluginUuid("pages");
const watch = (input: object): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: "system.assistant.rules", input } });
const changeId = (said: string) => [...said.matchAll(/change_id\\*":\s*\\*"([\w-]+)/gu)].at(-1)?.[1];
const waits = (reason: string) => (said: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: changeId(said) ?? "none" } }], onFailure: "continue", reason } });
/** What the judgment was given of one thing: the key it stands under. */
const keyOf = (said: string, words: string) => /(t\d+)/u.exec(said.slice(0, said.indexOf(words)).split("kind").at(-2) ?? "")?.[1];

async function world(t: Parameters<typeof conversation>[0], script: Reply[], judge?: (said: string) => Record<string, string>) {
  const c = await conversation(t, script, undefined, { plugins: [TODO, PAGES], ...(judge ? { judge } : {}) }), { f, project } = c;
  const call = async <T>(provider_id: string, capability_id: string, input: object) => await f.host.actionClient(project.reference).invoke(await f.host.localPersonContext(project.reference), { capability_id, provider_id }, input) as T;
  return { ...c, call, /** As if it had been quiet for two minutes. */ quiet: () => runningPartitionPlatformServices(f.home)!.timer.fire(new Date(Date.now() + 120_000)),
    usage: async () => (await c.read()).usage };
}

test("120-4 something else that comes does not have the conversation go on, and for half an hour no model is asked again", { timeout: 180_000 }, async t => {
  const judged: string[] = [];
  const c = await world(t, [watch({ waits_for: "小王的报价，写明总价", kind: "todo_item" }), waits("小王的报价"), "报价到了我就更新预算表。", "四。"],
    said => { judged.push(said); return { w1: said.includes("三万") ? keyOf(said, "三万") ?? "none" : "none" }; });
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  assert.deepEqual((await c.waits()).map(one => one.for), ["小王的报价"]);
  // The person talks about something else meanwhile, and something else comes.
  await c.say("二加二？");
  await c.stands(2, "waiting");
  const before = (await c.usage())!;
  await c.call(TODO, "todo.items.create", { title: "买茶歇" });
  await c.quiet();
  await until("the first judgment", () => judged.length === 1);
  const after = await until("what it used", async () => { const usage = (await c.usage())!; return usage.tokens > before.tokens ? usage : undefined; });
  assert.deepEqual([before.rounds, after.rounds], [2, 2], "the judgment is in what the conversation used, and is no round of it");
  assert.equal((await c.read()).rounds.length, 2, "nothing goes on for what is not it");
  // Within half an hour no model is asked again; what comes meanwhile waits.
  await c.call(TODO, "todo.items.create", { title: "小王的报价：总价三万" });
  await c.quiet();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(judged.length, 1);
});

test("120-4 the one that comes is read by the conversation again: it is told which object it is, as material and not as the person's words", { timeout: 180_000 }, async t => {
  let resumed = "";
  const c = await world(t, [watch({ waits_for: "小王的报价，写明总价", kind: "todo_item" }), waits("小王的报价"), "报价到了我就更新预算表。", said => { resumed = said; return "报价到了，总价三万。"; }],
    said => ({ w1: keyOf(said, "三万") ?? "none" }));
  await c.say("小王的报价到了，就更新预算表。");
  await c.stands(1, "waiting");
  await c.call(TODO, "todo.items.create", { title: "买茶歇" });
  const { item } = await c.call<{ item: { id: string } }>(TODO, "todo.items.create", { title: "小王的报价：总价三万" });
  // The project and its plugins sleep by the time it is quiet: to be read, what came has its plugin started.
  const plugins = existingPartitionPluginHost(c.f.home)!;
  await c.f.host.closeProject(c.project.reference); await plugins.stopPlugin(undefined);
  assert.equal(plugins.platform(TODO, c.project.project_id), undefined);
  await c.quiet();
  const done = await c.stands(2, "completed");
  assert.equal(done.rounds[1]!.turns.at(-1)!.text, "报价到了，总价三万。");
  assert.match(resumed, new RegExp(`What came of what this conversation waited for[\\s\\S]*${item.id}`, "u"));
  assert.deepEqual(await c.waits(), []);
});

test("120-4 a to-do that is done ends its wait without a model, and one that is deleted has the conversation say so", { timeout: 180_000 }, async t => {
  const told: string[] = [], ids: string[] = [];
  const c = await world(t, [() => watch({ waits_for: "投影仪确认好", kind: "todo_item", id: ids[0]!, states: ["done"] }), waits("投影仪确认好"), "等它勾掉。", said => { told.push(said); return "可以通知大家了。"; },
    () => watch({ waits_for: "场地定下来", kind: "todo_item", id: ids[1]!, states: ["done"] }), waits("场地定下来"), "等它。", said => { told.push(said); return "那条待办被删了，要不要继续等？"; }]);
  for (const title of ["确认投影仪", "定场地"]) ids.push((await c.call<{ item: { id: string } }>(TODO, "todo.items.create", { title })).item.id);
  await c.say("投影仪确认好就通知大家。");
  await c.stands(1, "waiting");
  await c.call(TODO, "todo.items.status", { id: ids[0]!, status: "done" });
  await c.quiet();
  await c.stands(2, "completed");
  assert.match(told[0]!, /outcome\\*":\\*"here/u);
  await c.say("场地定下来再告诉我。");
  await c.stands(3, "waiting");
  await c.call(TODO, "todo.items.delete", { id: ids[1]! });
  await c.quiet();
  const done = await c.stands(4, "completed");
  assert.match(told[1]!, /outcome\\*":\\*"deleted/u);
  assert.equal(done.rounds[3]!.turns.at(-1)!.text, "那条待办被删了，要不要继续等？");
});

test("120-4 a wait the person calls off takes its watch along, and no conversation waits by another's", { timeout: 180_000 }, async t => {
  const judged: string[] = [];
  let other = "", refused = "";
  const c = await world(t, [watch({ waits_for: "小王的报价", kind: "todo_item" }), waits("小王的报价"), "等着。", said => withdraw(listed(said).at(-1)!.id), "不等了。",
    watch({ waits_for: "海报", kind: "todo_item" }), said => { other = changeId(said)!; return waits("海报")(said); }, "等着。",
    () => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: other } }], onFailure: "continue", reason: "别人的" } }), said => { refused = said; return "等不了。"; }],
    said => { judged.push(said); return { w1: "none" }; });
  await c.say("小王的报价到了告诉我。");
  await c.stands(1, "waiting");
  await c.say("不用等报价了。");
  await c.stands(2, "completed");
  await c.call(TODO, "todo.items.create", { title: "小王的报价：三万" });
  await c.quiet();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([judged, (await c.read()).rounds.length], [[], 2], "nothing is looked at, and nothing goes on");
  c.another();
  await c.say("海报好了告诉我。");
  await c.stands(1, "waiting");
  c.another();
  await c.say("也等一下那个。");
  await c.stands(1, "completed");
  assert.match(JSON.stringify((JSON.parse(refused) as unknown[]).at(-1)), /EFFECT_NOT_AUTHORIZED.*Nothing was run/u);

  assert.deepEqual(await c.waits(), []);
});

test("S-partition-wake-scope 120-4 what the conversation changes itself does not have it go on, and the same done by the person does", { timeout: 180_000 }, async t => {
  const judged: string[] = [];
  const makes = (title: string): Call => ({ name: "change-reversible", input: { capability_id: "todo.items.create", provider_id: TODO, input: { title } } });
  const c = await world(t, [watch({ waits_for: "小王的报价", kind: "todo_item" }), waits("小王的报价"), "等着。", makes("问小王要报价"), "记下了。", "报价到了。"],
    said => { judged.push(said); return { w1: keyOf(said, "小王的报价：三万") ?? "none" }; });
  await c.say("小王的报价到了告诉我。");
  await c.stands(1, "waiting");
  await c.say("先记一条待办：问小王要报价。");
  await c.stands(2, "waiting");
  const db = (runningPartitionPlatformServices(c.f.home)!.due as unknown as { db: { prepare(sql: string): { all(): Record<string, unknown>[] } } }).db;
  await until("the register has it", () => db.prepare("SELECT 1 FROM due_changes AS c JOIN due_change_works AS w USING (seq) WHERE c.subject_kind = 'todo_item' AND c.what = 'made' AND w.plugin_uuid = 'system.assistant-waits'").all().length === 1);
  await c.quiet();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([judged, c.f.host.assistantStore!().changeWaits.of(c.id())[0]!.pending], [[], []], "its own to-do is nothing that came");
  await c.call(TODO, "todo.items.create", { title: "小王的报价：三万" });
  await c.quiet();
  await c.stands(3, "completed");
  assert.equal(judged.length, 1);
  assert.ok(!judged[0]!.includes("问小王要报价"));
});
