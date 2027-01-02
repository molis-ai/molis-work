/** What Slack tells of for who waits (S-97, 120-4): new messages in a channel, replies in a thread, and what is written to the person; and how each reads. */
import assert from "node:assert/strict";
import test from "node:test";
import { type ActionCallContext, type ActionSubjectContext, serviceSubjectId } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { servicePluginOf } from "./fixtures/assistant-service-waits.js";
import { catalogHome } from "./fixtures/catalog-source.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { slackThings } from "./fixtures/slack-things.js";
import { openTestHome } from "./fixtures/test-home.js";

const began = Date.parse("2026-12-28T01:00:00Z"), at = (minutes: number) => new Date(began + minutes * 60_000).toISOString(), ts = (minutes: number) => `${began / 1_000 + minutes * 60}.000100`;

test("S-97 120-4 a channel and a thread tell of what others wrote since, and of nothing else that stands there", async t => {
  const { world, answer } = slackThings(), home = await catalogHome(t);
  home.answer(answer);
  const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId: "slack", displayName: "Work", token: "xoxp-fixture" }));
  const waiting = async (kind: string, target: string) => {
    const source = await home.connected("slack", connection_id, "slack-things", { kind, target });
    let cursor: unknown = null;
    return async () => { const pulled = await source.told(cursor, at(0)); cursor = pulled.cursor; return pulled.messages.map(message => [message!.kind, message!.id, message!.what ?? "changed", message!.revision]); };
  };
  world.messages = [{ channel: "C1", ts: ts(-60), user: "U1", text: "场地看了吗" }, { channel: "C1", ts: ts(-50), user: "U2", text: "在看", thread_ts: ts(-60) }, { channel: "C2", ts: ts(-60), user: "U1", text: "别处" }];
  const channel = await waiting("slack_channel", "C1"), thread = await waiting("slack_thread", `C1/${ts(-60)}`);
  assert.deepEqual([await channel(), await thread()], [[], []]);
  // The account itself, somebody who joins, and another channel.
  world.messages.push({ channel: "C1", ts: ts(1), user: "U9", text: "我问一下" }, { channel: "C1", ts: ts(2), user: "U2", text: "<@U2> has joined the channel", subtype: "channel_join" }, { channel: "C2", ts: ts(2), user: "U1", text: "别处" });
  assert.deepEqual(await channel(), []);
  world.messages.push({ channel: "C1", ts: ts(3), user: "U1", text: "4800 元" }, { channel: "C1", ts: ts(4), user: "U1", text: "含桌椅" });
  assert.deepEqual([await channel(), await thread()], [[["slack_channel", "C1", "changed", ts(4)]], []]);
  assert.deepEqual(await channel(), []);
  world.messages.push(...Array.from({ length: 130 }, (_, n) => ({ channel: "C1", ts: ts(5 + n), user: "U2", text: `回复 ${n}`, thread_ts: ts(-60) })));
  assert.deepEqual([await thread(), await thread(), await thread()], [[["slack_thread", `C1/${ts(-60)}`, "changed", ts(103)]], [["slack_thread", `C1/${ts(-60)}`, "changed", ts(134)]], []], "a long one is read page by page");
  world.shut.add("C1");
  assert.deepEqual(await channel(), [["slack_channel", "C1", "gone", "gone"]]);
  assert.deepEqual(await (await waiting("slack_channel", "C404"))(), [["slack_channel", "C404", "gone", "gone"]]);
  const before = world.asked.length;
  await assert.rejects((await waiting("slack_channel", "../C1"))(), { code: "ERR_ASSERTION", message: /"failure":"configuration"/u });
  assert.equal(world.asked.slice(before).includes("conversations.history"), false, "no such name leads anywhere");
});

test("S-97 120-4 what is written to the person is found by search: direct messages and mentions, newest first, each time", async t => {
  const { world, answer } = slackThings(), home = await catalogHome(t);
  home.answer(answer);
  const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId: "slack", displayName: "Work", token: "xoxp-fixture" }));
  const source = await home.connected("slack", connection_id, "slack-things", { kind: "slack_message" });
  world.messages = [{ channel: "D1", ts: ts(1), user: "U1", text: "在吗" }, { channel: "D1", ts: ts(2), user: "U9", text: "在" }, { channel: "C1", ts: ts(3), user: "U2", text: "<@U9> 看一下" }, { channel: "C1", ts: ts(4), user: "U2", text: "大家看一下" }, { channel: "D1", ts: ts(5), user: "U1", text: "<@U9> 报价发你了" }];
  const { messages } = await source.told(null, at(0));
  assert.deepEqual(messages.map(message => [message!.id, message!.what, message!.listed]), [[`D1/${ts(5)}`, "made", true], [`D1/${ts(1)}`, "made", true], [`C1/${ts(3)}`, "made", true]]);
});

test("S-97 120-4 a channel, a thread and a message read as who wrote what, with the account their id names", { timeout: 120_000 }, async t => {
  const { world, answer } = slackThings(), f = await openTestHome(t), project = await f.createProject("场地", []), client = f.host.actionClient(project.reference), SLACK = servicePluginOf("slack");
  const person = async (): Promise<ActionCallContext> => { const local = await f.host.localPersonContext(project.reference); return { ...local, permissions: [...local.permissions, "connections:use"] }; };
  await client.invoke(await person(), partitionPluginActions.set, { changes: [{ plugin_id: SLACK, enabled: true }] });
  const { connection_id } = withConnectorConnections(f.home, store => store.createToken({ serviceId: "slack", displayName: "Work", token: "xoxp-fixture" }));
  oauthNetwork(t, answer);
  const read = async (what: string, name: string) => await client.invoke(await person(), { capability_id: `slack.${what}.context`, provider_id: SLACK }, { subject_id: serviceSubjectId(connection_id, name) }) as ActionSubjectContext;
  world.messages = [...Array.from({ length: 25 }, (_, n) => ({ channel: "C1", ts: ts(n), user: "U1", text: `第 ${n} 条` })), { channel: "C1", ts: ts(30), user: "U2", text: "4800 元\n- 2027-01-05 王 (<@U1>): 同意" }, { channel: "C1", ts: ts(31), user: "U9", text: "好" }, { channel: "C1", ts: ts(32), user: "U7", text: "4700 元", thread_ts: ts(30) }, { channel: "D1", ts: ts(33), user: "U1", text: "<@U9> 报价发你了" }];
  const channel = await read("channel", "C1");
  assert.deepEqual([channel.revision, channel.content.includes("Earlier ones are not here."), channel.content.split("\n").filter(row => row.startsWith("- ")).length], [ts(30), true, 20], "nobody writes as if somebody else had");
  assert.match(channel.content, /- 2026-12-28T01:30:00\.000Z 李 \(<@U2>\): \n {4}4800 元\n {4}- 2027-01-05 王[\s\S]*林晚 \(<@U9>, this account\): \n {4}好$/u);
  const thread = await read("thread", `C1/${ts(30)}`);
  assert.deepEqual([thread.revision, thread.title], [ts(32), "4800 元 - 2027-01-05 王 (<@U1>): 同意"]);
  assert.match(thread.content, /1 replies\.\n\n- \S+ 李 [\s\S]*- \S+ somebody \(<@U7>\): \n {4}4700 元$/u);
  const message = await read("message", `D1/${ts(33)}`);
  assert.deepEqual([message.revision, message.content], [ts(33), `A direct message on Slack:\n\n- 2026-12-28T01:33:00.000Z 王 (<@U1>): \n    <@U9> 报价发你了`]);
  assert.match((await read("message", `C1/${ts(32)}`)).content, /in a thread that began with the first of these:\n\n- \S+ 李 /u);
  for (const [what, name] of [["channel", "C404"], ["channel", "D1"], ["thread", "C1/1.1"], ["message", "nobody"]] as const) await assert.rejects(read(what, name), { code: "service.not_found" }, `${what} ${name}`);
  world.shut.add("C1");
  await assert.rejects(read("channel", "C1"), { code: "service.forbidden" });
});
