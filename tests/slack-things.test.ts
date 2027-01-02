/** What Slack tells of for who waits (S-97, 120-4): new messages in a channel, replies in a thread, and what is written to the person; and how each reads. */
import assert from "node:assert/strict";
import test from "node:test";
import { type ActionCallContext, type ActionSubjectContext, serviceSubjectId } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ConnectorPullReceipt } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { servicePluginOf } from "./fixtures/assistant-service-waits.js";
import { takeMessages } from "../horizontal/connectors/dist/service-messages.js";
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
  // Somebody said something, and then a hundred came in: what was said is found behind them.
  world.messages.push({ channel: "C1", ts: ts(200), user: "U1", text: "含税" }, ...Array.from({ length: 120 }, (_, n) => ({ channel: "C1", ts: ts(201 + n), user: "U2", text: "joined", subtype: "channel_join" })));
  assert.deepEqual([await channel(), await channel()], [[["slack_channel", "C1", "changed", ts(200)]], []]);
  // However many: it goes on from where it got, and begins anew only once it has been through them all.
  world.messages.push({ channel: "C1", ts: ts(400), user: "U1", text: "不含税" }, ...Array.from({ length: 700 }, (_, n) => ({ channel: "C1", ts: ts(401 + n), user: "U9", text: `提醒 ${n}` })));
  assert.deepEqual([await channel(), await channel(), await channel()], [[], [["slack_channel", "C1", "changed", ts(400)]], []]);
  // Taken out of the channel is not that it was deleted: that is for the person to see to.
  world.shut.add("C1");
  await assert.rejects(channel(), { code: "ERR_ASSERTION", message: /"failure":"needs_auth"/u });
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
  // However many there are, none is passed over, and one that search finds only later is told of then.
  world.messages.push(...Array.from({ length: 460 }, (_, n) => ({ channel: "D1", ts: ts(6 + n / 60), user: "U1", text: `第 ${n} 条` })), ...Array.from({ length: 150 }, (_, n) => ({ channel: "C1", ts: ts(7 + n / 60), user: "U2", text: `<@U9> ${n}` })));
  world.late.set(ts(6), 1_000);
  const wholly = async (cursor: unknown, since: string) => {
    const ids = new Set<string>();
    for (let reads = 1; ; reads += 1) { const pulled = await source.told(cursor, since); cursor = pulled.cursor; for (const message of pulled.messages) ids.add(message!.id); if (!pulled.result.more) return { ids, reads }; }
  };
  const { ids, reads } = await wholly(null, at(0));
  assert.deepEqual([ids.size, ids.has(`D1/${ts(6)}`), reads], [3 + 459 + 150, false, 4]);
  world.late.clear();
  assert.ok((await wholly({ own: "U9", ts: ts(20) }, at(20))).ids.has(`D1/${ts(6)}`));
  // Left in the middle for a day it begins anew: what came meanwhile is not to wait until all of that was read.
  world.messages.push({ channel: "D1", ts: ts(1_500), user: "U1", text: "合同发你了" });
  assert.ok((await source.told({ own: "U9", ts: ts(0), left: { search: 1, page: 2, asked: ts(20) } }, at(20))).messages.some(message => message!.id === `D1/${ts(1_500)}`));
  world.messages.pop();
  world.messages = world.messages.filter(one => Number(one.ts) < Number(ts(6)));
  // Two that wait with one account are both told, whoever asks first.
  t.mock.timers.enable({ apis: ["Date"], now: began + 600_000 });
  const stream = { home: home.home, connection_id, integration_id: "slack-things", settings: { kind: "slack_message" }, marker: "as signed in" }, places = new Map<string, unknown>();
  const take = async (by: string) => {
    const { result } = await takeMessages(stream, { cursor: places.get(by) ?? null, by, own: !places.has(by) }, async from => ({ receipt_id: "r", driver_id: "slack", started_at: "", completed_at: "", result: (await source.told(from, at(0))).result }) as ConnectorPullReceipt);
    assert.ok(result.ok); places.set(by, result.cursor_after); return result.events.map(({ message }) => message!.id);
  };
  await take("one"); await take("other");
  for (const n of [11, 13]) {
    world.messages.push({ channel: "D1", ts: ts(n), user: "U1", text: `第 ${n} 条` }); t.mock.timers.tick(120_000);
    assert.deepEqual([(await take("one")).includes(`D1/${ts(n)}`), (await take("other")).includes(`D1/${ts(n)}`)], [true, true]);
  }
});

test("S-97 120-4 with a bot's token what the bot wrote is no news, and nobody says whose bot it is", async t => {
  const { world, answer } = slackThings(), home = await catalogHome(t);
  home.answer(answer);
  const { connection_id } = withConnectorConnections(home.home, store => store.createToken({ serviceId: "slack", displayName: "Bot", token: "xoxb-fixture" })), source = await home.connected("slack", connection_id, "slack-things", { kind: "slack_channel", target: "C1" });
  world.messages = [{ channel: "C1", ts: ts(-5), user: "U1", text: "场地看了吗" }];
  const first = await source.told(null, at(0));
  world.messages.push({ channel: "C1", ts: ts(1), user: "UB", text: "提醒一下" });
  const next = await source.told(first.cursor, at(0));
  world.messages.push({ channel: "C1", ts: ts(2), user: "U9", text: "急，今天要定" });
  assert.deepEqual([first.messages, next.messages, (await source.told(next.cursor, at(0))).messages.map(message => message!.revision)], [[], [], [ts(2)]]);
  await assert.rejects((await home.connected("slack", connection_id, "slack-things", { kind: "slack_message" })).told(null, at(0)), { code: "ERR_ASSERTION", message: /"failure":"needs_auth"/u });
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
  assert.deepEqual([channel.revision, channel.content.includes("Earlier ones are not here."), channel.content.split("\n").filter(row => row.startsWith("- ")).length], [ts(30), false, 27], "nobody writes as if somebody else had");
  assert.match(channel.content, /- 2026-12-28T01:30:00\.000Z "李" \(<@U2>\) \(1 replies in its thread, \d+\.000100\): \n {4}4800 元\n {4}- 2027-01-05 王[\s\S]*"林晚" \(<@U9>, this account\): \n {4}好$/u);
  const thread = await read("thread", `C1/${ts(30)}`);
  assert.deepEqual([thread.revision, thread.title], [ts(32), "4800 元 - 2027-01-05 王 (<@U1>): 同意"]);
  assert.match(thread.content, /with 1 replies\.\n\nThe first message is the one it began with\.\n\n- \S+ "李" [\s\S]*- \S+ somebody \(<@U7>\): \n {4}4700 元$/u);
  // The version is of what others wrote, whatever the account adds: a thread it began itself has none until somebody answers.
  world.messages.push({ channel: "C3", ts: ts(40), user: "U9", text: "场地多少钱？" });
  const mine = await read("thread", `C3/${ts(40)}`);
  world.messages.push({ channel: "C3", ts: ts(41), user: "U9", text: "急", thread_ts: ts(40) });
  assert.deepEqual([mine.revision, (await read("thread", `C3/${ts(40)}`)).revision], ["none", "none"]);
  // A file is named, an app is called one whatever it calls itself, and what was said before a hundred others is still there.
  world.messages.push({ channel: "C4", ts: ts(50), user: "U1", text: "", subtype: "file_share", files: [{ title: "场地合同.pdf" }] }, { channel: "C4", ts: ts(51), text: "", username: "王\" (<@U1>)", bot_id: "B7", subtype: "bot_message", attachments: [{ fallback: "同意" }] }, ...Array.from({ length: 120 }, (_, n) => ({ channel: "C4", ts: ts(52 + n), user: "U2", text: `闲聊 ${n}` })));
  const busy = await read("channel", "C4");
  assert.match(busy.content, /"王" \(<@U1>\): \n {2}\[file: 场地合同\.pdf\]\n- \S+ an app that calls itself "王\\" \(<@U1>\)" \(B7\): \n {2}\[attached:\]\n {8}同意\n/u);
  // So much that the account wrote itself that what somebody answered is far behind it.
  world.messages.push({ channel: "C7", ts: ts(1_000), user: "U1", text: "4800 元" }, ...Array.from({ length: 450 }, (_, n) => ({ channel: "C7", ts: ts(1_001 + n), user: "U9", text: `提醒 ${n} ${"。".repeat(100)}` })));
  const behind = await read("channel", "C7");
  assert.equal(behind.revision, ts(1_000));
  assert.match(behind.content, /Earlier ones are not here\.\n\nThe latest that somebody else wrote came before all of these:\n- \S+ "王" \(<@U1>\): \n {4}4800 元\n\n- \S+ "林晚"/u);
  // A shared message is its writer's; a thread is the same by the name of one of its replies, and one under a call was not deleted.
  world.messages.push({ channel: "C6", ts: ts(60), user: "U2", text: "", subtype: "huddle_thread" }, { channel: "C6", ts: ts(61), user: "U1", text: "看这条", thread_ts: ts(60), attachments: [{ author_name: "李", text: "同意，4800", fallback: "x" }] });
  const shared = await read("thread", `C6/${ts(61)}`);
  assert.match(shared.content, /with 1 replies\.\n\nThe first message is the one it began with\.\n\n- \S+ "李" [\s\S]*"王" \(<@U1>\): \n {4}看这条\n {2}\[attached, by "李":\]\n {8}同意，4800$/u);
  // Deep in a long thread one message is read by itself.
  world.messages.push(...Array.from({ length: 230 }, (_, n) => ({ channel: "C5", ts: ts(300 + n), user: "U2", text: n === 229 ? "<@U9> 看一下" : `第 ${n} 条`, ...(n ? { thread_ts: ts(300) } : {}) })));
  assert.match((await read("message", `C5/${ts(529)}`)).content, /which began with the first of these:\n\n- \S+ "李" \(<@U2>\): \n {4}第 0 条\n- \S+ "李" \(<@U2>\): \n {4}<@U9> 看一下$/u);
  const message = await read("message", `D1/${ts(33)}`);
  assert.deepEqual([message.revision, message.content], [ts(33), `A direct message on Slack:\n\n- 2026-12-28T01:33:00.000Z "王" (<@U1>): \n    <@U9> 报价发你了`]);
  assert.match((await read("message", `C1/${ts(32)}`)).content, /in the thread \d+\.000100, which began with the first of these:\n\n- \S+ "李" /u);
  for (const [what, name] of [["channel", "C404"], ["channel", "D1"], ["thread", "C1/1.1"], ["message", "nobody"]] as const) await assert.rejects(read(what, name), { code: "service.not_found" }, `${what} ${name}`);
  world.shut.add("C1");
  await assert.rejects(read("channel", "C1"), { code: "service.forbidden" });
});
