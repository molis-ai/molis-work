/**
 * The Assistant waits for something that is to appear or change in a plugin and goes on by itself once it is here (120-4): the whole way, from the round that
 * begins to watch to the one that goes on, through the real change register, runtime, permissions and plugins. Only the model's replies are written here.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { assistantServiceFor, existingPartitionPluginHost, runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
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

test("120-4 a file that is not there yet is waited for by its path: the platform looks at the folder while somebody waits, also once it was started again, and what the file says is judged", { timeout: 240_000 }, async t => {
  const judged: string[] = [];
  let refused = "", resumed = "";
  const c = await world(t, [watch({ waits_for: "盖了章的报表", kind: "workspace_file", id: "../report.txt" }), said => { refused = said; return watch({ waits_for: "盖了章的报表", kind: "workspace_file", id: "out/report.txt" }); }, waits("盖了章的报表"), "等着。",
    said => { resumed = said; return "报表到了。"; }], said => { judged.push(said); return { w1: keyOf(said, "已盖章") ?? "none" }; });
  await c.say("报表导出来了就告诉我。");
  await c.stands(1, "waiting");
  assert.match(JSON.stringify((JSON.parse(refused) as unknown[]).at(-1)), /subject_unavailable/u, "a path that leads out of the folder names nothing");
  const f = await c.restarts(), look = async () => { await assistantServiceFor({ localHost: f.host, homeDirectory: f.home } as never).service.changeWaits.lookAfter(); await runningPartitionPlatformServices(f.home)!.timer.fire(new Date(Date.now() + 120_000)); };
  await c.read();
  await look();
  assert.deepEqual([judged.length, (await c.waits()).length], [0, 1]);
  await c.arrives("out/report.txt", "报表，已盖章");
  await look();
  await c.stands(2, "completed");
  assert.equal(judged.length, 1);
  assert.match(resumed, /workspace_file[\s\S]*out\/report\.txt/u);
});

test("120-4 a file the conversation writes itself while it waits for that file has nobody judge it, and one that somebody else changes after that does", { timeout: 240_000 }, async t => {
  const judged: string[] = [], c = await world(t, [watch({ waits_for: "定稿", kind: "workspace_file", id: "draft.md" }), waits("定稿"), "等着。", { name: "write", input: { path: "draft.md", text: "草稿，改过一个字" } }, "改好了。", "定稿了。"],
    said => { judged.push(said); return { w1: keyOf(said, "这是定稿") ?? "none" }; });
  const { service, store } = assistantServiceFor({ localHost: c.f.host, homeDirectory: c.f.home } as never), look = async () => { await service.changeWaits.lookAfter(); await c.quiet(); };
  await c.arrives("draft.md", "草稿");
  await c.say("等张三把 draft.md 定稿。");
  await c.stands(1, "waiting");
  await c.say("先改一个错字。");
  const asked = await until("the write or its question", async () => { const view = await c.read(); return view.reviews.length || view.rounds[1]?.phase === "completed" ? view : undefined; }, c.look);
  for (const { review_id, version } of asked.reviews) await service.outcomes.decide(asked.work.work_id, { review_id, version, decision: "approve" });
  await c.stands(2, "waiting");
  const told = () => { const { to, pending } = store.changeWaits.of(asked.work.work_id)[0]!; return [runningPartitionPlatformServices(c.f.home)!.due.lastOf(c.project.project_id, to as never)?.what, pending.length]; };
  await look();
  assert.deepEqual(told(), [undefined, 0], "its own change is no news to it");
  await c.arrives("draft.md", "这是定稿");
  await look();
  await c.stands(3, "completed");
  assert.equal(judged.length, 1);
});

test("120-4 another AI tool's session is waited for until it says more and stops, and one the project's AI may not read is not", { timeout: 240_000 }, async t => {
  let refused = "", resumed = "";
  const session = "codex:one", reads = (id: string) => watch({ waits_for: "那边有了新进展", kind: "external_session", id });
  const c = await world(t, [reads("codex:another"), said => { refused = said; return reads(session); }, waits("Codex 那边"), "等着。", said => { resumed = said; return "那边停下了。"; }], () => assert.fail("where it stands needs no model"));
  const { follows } = c.f.host.sessions!.service, known = follows.stands.bind(follows), { changeWaits } = assistantServiceFor({ localHost: c.f.host, homeDirectory: c.f.home } as never).service;
  // No other tool runs here: only how the one session stands is written.
  let stands = { total: 4, stopped: true };
  t.mock.method(follows, "stands", async (session_key: string, project_id: string) => session_key === session ? { ...stands, title: "修登录" } : await known(session_key, project_id));
  await c.say("Codex 那边有新进展就告诉我。");
  await c.stands(1, "waiting");
  assert.match(JSON.stringify((JSON.parse(refused) as unknown[]).at(-1)), /not_found|not followed/iu);
  const now = async (total: number, stopped: boolean) => { stands = { total, stopped }; await changeWaits.lookAfter(); await c.quiet(); };
  await now(6, false);
  assert.equal((await c.waits()).length, 1);
  await now(6, true);
  await c.stands(2, "completed");
  assert.match(resumed, /external_session[\s\S]*codex:one[\s\S]*修登录/u);
});
