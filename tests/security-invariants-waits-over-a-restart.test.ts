/**
 * S-27 for what the Assistant waits for when the Host is started again (120-4): a look goes on by the stored record of what that round was given and what the
 * conversation may do now, whichever is less. What the person took back meanwhile ends it for good. The whole Host is closed and opened on the same Home here.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { runningPartitionPlatformServices } from "@molis-ai/molis-work-app-local-host/testing";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { type Call, conversation, type Reply, until, waitFor } from "./fixtures/assistant-conversation.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { projectPluginRevision } from "@molis-ai/molis-work-test-kit/local-host-http";
import { toldNow } from "./fixtures/told-now.js";

const TODO = builtinPluginUuid("todo"), READS = JSON.stringify(["todo.items.get", TODO]), READER = JSON.stringify(["todo.item.subject.read", TODO]);
const watch = (id: string): Call => ({ name: "change-reversible", input: { capability_id: "assistant.waits.watch", provider_id: "system.assistant.rules", input: { waits_for: "投影仪确认好", kind: "todo_item", id, states: ["done"] } } });
const arrived = (said: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.change-arrived", params: { change_id: [...said.matchAll(/change_id\\*":\s*\\*"([\w-]+)/gu)].at(-1)![1] } }], onFailure: "continue", reason: "投影仪" } });
/** Asks the to-do itself where it stands, at every look, as the round could with its own tool. */
const asks = (id: string): Call => ({ name: "board-wait", input: { on: [{ kind: "external", checker: "molis.action-query", params: { tool: "read-capability", input: { capability_id: "todo.items.get", provider_id: TODO, input: { id } },
  status: { path: ["item", "status"], satisfied: ["done"], pending: ["open"] } } }], onFailure: "continue", reason: "投影仪" } });

async function world(t: Parameters<typeof conversation>[0], script: (id: () => string) => Reply[]) {
  let id = "";
  const c = await conversation(t, script(() => id), undefined, { plugins: [TODO] });
  let { f } = c;
  const call = async <T>(capability_id: string, input: object) => await f.host.actionClient(c.project.reference).invoke(await f.host.localPersonContext(c.project.reference), { capability_id, provider_id: TODO }, input) as T;
  id = (await call<{ item: { id: string } }>("todo.items.create", { title: "确认投影仪" })).item.id;
  await c.say("投影仪确认好就通知大家。");
  await c.stands(1, "waiting");
  const store = () => f.host.assistantStore!();
  return { ...c, call, store, restarts: async () => { f = await c.restarts(); }, done: () => call("todo.items.status", { id, status: "done" }),
    lets: (action: string, may: boolean) => store().setActionEnabled(LOCAL_PERSON_ACTOR_ID, action, may),
    told: () => toldNow(store().notices).flatMap(({ text }) => "key" in text ? [text.key] : []),
    plugin: async (on: boolean) => { await f.web[on ? "post" : "delete"](`/api/settings/projects/${encodeURIComponent(c.project.project_id)}/plugins`, { plugin_id: TODO, expected_revision: await projectPluginRevision(f.web, c.project.project_id) }); },
    quiet: () => runningPartitionPlatformServices(f.home)!.timer.fire(new Date(Date.now() + 120_000)) };
}

test("S-27 after the Host was started again a file is looked for in the folder that round was given, and the conversation goes on once it is there", { timeout: 300_000 }, async t => {
  const file = await conversation(t, [waitFor("report.txt"), "等着。", "读到了。"]);
  await file.say("report.txt 到了就读一下。");
  await file.stands(1, "waiting");
  await file.restarts();
  await file.arrives("report.txt");
  assert.equal((await file.stands(2, "completed")).rounds[1]!.turns.at(-1)!.text, "读到了。");
});

test("S-27 after the Host was started again a query is asked only by what that round was given", { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => asks(id()), "等它勾掉。", "可以通知大家了。"]);
  await c.restarts();
  await c.done();
  assert.equal((await c.stands(2, "completed")).rounds[1]!.turns.at(-1)!.text, "可以通知大家了。");
});

test("S-27 C-09 what the person took back is out of what a wait was given for good: the query is asked no more after the Host was started again, also once they give it again", { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => asks(id()), "等它勾掉。"]);
  await c.restarts();
  // Both before any look: what stands at the next one is as it was when the round began.
  c.lets(READS, false); c.lets(READS, true);
  await c.done();
  const last = await until("the look to be refused", async () => { const look = await c.look(); return look?.checker_error ? look : undefined; }, c.look, 90_000);
  assert.deepEqual([last.status, last.checker_error], ["unknown", "agent.collaboration_check_refused"]);
  assert.equal((await c.read()).rounds.length, 1, "nothing goes on");
});

for (const restarted of [false, true]) test(`S-27 C-09 a wait for a change is over as the person takes back what it is read with${restarted ? ", also after the Host was started again" : ""}: they are told, and giving it again does not bring it back`, { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => watch(id()), arrived, "等它勾掉。"]);
  if (restarted) await c.restarts();
  c.lets(READER, false);
  await until("the wait to be over", async () => (await c.waits()).length === 0);
  await until("the person to be told", () => c.told().includes("workbench.assistant-notice.waited-revoked"));
  c.lets(READER, true);
  await c.done();
  await c.quiet();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([(await c.read()).rounds.length, c.store().changeWaits.of(c.id())], [1, []]);
});

test("S-27 a plugin that is off is no permission taken back: what it keeps is not there yet, and the wait goes on once it is on again", { timeout: 300_000 }, async t => {
  const c = await world(t, id => [() => watch(id()), arrived, "等它勾掉。", "可以通知大家了。"]);
  await c.done();
  await c.plugin(false);
  await c.restarts();
  // The Assistant is there by the time it answers.
  await c.read();
  await c.quiet();
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual([(await c.waits()).length, c.told()], [1, []]);
  await c.plugin(true);
  await c.quiet();
  assert.equal((await c.stands(2, "completed")).rounds[1]!.turns.at(-1)!.text, "可以通知大家了。");
});
