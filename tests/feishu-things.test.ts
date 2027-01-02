/** What Feishu and Lark tell of for who waits (S-97, 120-4): new messages in a group, and what is written to the person; and how each reads. */
import assert from "node:assert/strict";
import test from "node:test";
import { type ActionCallContext, type ActionSubjectContext, serviceSubjectId } from "@molis-ai/molis-work-contracts/platform/actions";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { servicePluginOf } from "./fixtures/assistant-service-waits.js";
import { catalogHome } from "./fixtures/catalog-source.js";
import { feishuThings, signInAsPerson } from "./fixtures/feishu-things.js";
import { oauthNetwork } from "./fixtures/oauth-network.js";
import { openTestHome } from "./fixtures/test-home.js";

const began = Date.parse("2026-12-28T01:00:00Z"), ms = (minutes: number) => began + minutes * 60_000, at = (minutes: number) => new Date(ms(minutes)).toISOString();
const GROUP = "oc_group0001", DIRECT = "oc_p2p00001", id = (n: number | string) => `om_${String(n).padStart(8, "0")}`;
const said = (n: number, from: string, text: string, chat = GROUP) => ({ id: id(n), chat, at: ms(n), from, text });

for (const service of ["feishu", "lark"] as const) test(`S-97 120-4 a ${service} group tells of what others wrote since; with the sign-in of an app no app's message counts`, async t => {
  const { world, answer } = feishuThings(), home = await catalogHome(t);
  home.answer(answer);
  const app = withConnectorConnections(home.home, store => store.createToken({ serviceId: service, displayName: "机器人", token: "cli_fixture:fixture-secret" })).connection_id, person = await signInAsPerson(home.home, service);
  const waiting = async (account: string, target = GROUP) => {
    const source = await home.connected(service, account, `${service}-things`, { kind: `${service}_chat`, target });
    let cursor: unknown = null;
    return async () => { const pulled = await source.told(cursor, at(0)); cursor = pulled.cursor; return pulled.messages.map(message => [message!.kind, message!.what ?? "changed", message!.revision]); };
  };
  world.messages = [said(-60, "ou_wang", "场地看了吗")];
  const as_app = await waiting(app), as_person = await waiting(person);
  assert.deepEqual([await as_app(), await as_person()], [[], []]);
  // The person themself, somebody who joins, one that was taken back, and another group.
  world.messages.push(said(1, "ou_me", "我问一下"), { ...said(2, "ou_li", ""), type: "system", content: { template: "{from_user} invited {to_chatters}" } }, { ...said(3, "ou_li", "发错了"), deleted: true }, said(3, "ou_wang", "别处", "oc_group0002"));
  assert.deepEqual([await as_app(), await as_person()], [[[`${service}_chat`, "changed", id(1)]], []]);
  world.messages.push(said(4, "ou_wang", "4800 元"), said(5, "cli_bot", "构建失败"));
  assert.deepEqual([await as_app(), await as_person()], [[[`${service}_chat`, "changed", id(4)]], [[`${service}_chat`, "changed", id(5)]]]);
  assert.deepEqual([await as_app(), await as_person()], [[], []]);
  // Somebody said something, and then a hundred came in.
  world.messages.push(said(6, "ou_wang", "含税"), ...Array.from({ length: 120 }, (_, n) => ({ ...said(7 + n, "ou_li", ""), type: "system", content: {} })));
  assert.deepEqual([await as_app(), await as_app()], [[[`${service}_chat`, "changed", id(6)]], []]);
  // Taken out of the group is not that it was deleted: that is for the person to see to.
  world.shut.add(GROUP);
  await assert.rejects(as_app(), { code: "ERR_ASSERTION", message: /"failure":"needs_auth"/u });
  assert.deepEqual(await (await waiting(app, "oc_nobody001"))(), [[`${service}_chat`, "gone", "gone"]]);
  const before = world.asked.length;
  await assert.rejects((await waiting(app, "../messages"))(), { code: "ERR_ASSERTION", message: /"failure":"configuration"/u });
  assert.equal(world.asked.slice(before).includes("im/v1/messages"), false, "no such name leads anywhere");
  assert.ok(home.sent.every(url => new URL(url).origin === (service === "feishu" ? "https://open.feishu.cn" : "https://open.larksuite.com")));
});

test("S-97 120-4 what is written to the person is found by search, however much it is: direct messages and mentions, and two that wait are told the same", async t => {
  const { world, answer } = feishuThings(), home = await catalogHome(t);
  home.answer(answer);
  const source = await home.connected("feishu", await signInAsPerson(home.home, "feishu"), "feishu-things", { kind: "feishu_message" }), now = Date.now(), ago = (n: number) => now - n * 1_000, mentions = [{ key: "@_user_1", id: "ou_me", name: "林晚" }];
  world.messages = [{ ...said(1, "ou_wang", "在吗", DIRECT), at: ago(9) }, { ...said(2, "ou_me", "在", DIRECT), at: ago(8) }, { ...said(3, "ou_li", "@_user_1 看一下"), at: ago(7), mentions }, { ...said(4, "ou_li", "大家看一下"), at: ago(6) }, { ...said(5, "ou_wang", "@_user_1 报价", DIRECT), at: ago(5), mentions }, ...Array.from({ length: 70 }, (_, n) => ({ ...said(100 + n, "ou_wang", `第 ${n} 条`, DIRECT), at: ago(3_000 - n * 30) }))];
  const since = new Date(ago(60)).toISOString(), one = await source.told(null, since), ids = one.messages.map(message => message!.id);
  assert.deepEqual([ids.filter(name => name < id(100)).sort(), new Set(ids).size, ids.length], [[id(1), id(3), id(5)], 73, 73]);
  assert.ok(one.messages.every(message => message!.listed && message!.what === "made"));
  assert.ok(world.searched.every(body => !("query" in body)), "a POST with a query of its own is no reading");
  assert.notDeepEqual((await source.told(one.cursor, since)).cursor, one.cursor, "its place is another each time, or who takes along would be told nothing");
});

test("S-97 120-4 a group and a message read as who wrote what, with names for who is mentioned, and only the person's own sign-in reads what is written to them", { timeout: 120_000 }, async t => {
  const { world, answer } = feishuThings(), f = await openTestHome(t), project = await f.createProject("场地", []), client = f.host.actionClient(project.reference), FEISHU = servicePluginOf("feishu-things");
  const caller = async (): Promise<ActionCallContext> => { const local = await f.host.localPersonContext(project.reference); return { ...local, permissions: [...local.permissions, "connections:use"] }; };
  await client.invoke(await caller(), partitionPluginActions.set, { changes: [{ plugin_id: FEISHU, enabled: true }] });
  const app = withConnectorConnections(f.home, store => store.createToken({ serviceId: "feishu", displayName: "机器人", token: "cli_fixture:fixture-secret" })).connection_id, person = await signInAsPerson(f.home, "feishu");
  oauthNetwork(t, answer);
  const read = async (what: string, account: string, name: string) => await client.invoke(await caller(), { capability_id: `feishu.${what}.context`, provider_id: FEISHU }, { subject_id: serviceSubjectId(account, name) }) as ActionSubjectContext;
  world.messages = [...Array.from({ length: 22 }, (_, n) => said(n, "ou_wang", `第 ${n} 条`)), { ...said(30, "ou_li", ""), type: "post", content: { title: "报价", content: [[{ tag: "at", user_id: "@_user_1", user_name: "" }, { tag: "text", text: " 4800 元" }], [{ tag: "text", text: "- 2027-01-05 王 (ou_wang): 同意" }], [{ tag: "img", image_key: "x" }]] }, mentions: [{ key: "@_user_1", id: "ou_me", name: "林晚" }] }, { ...said(31, "ou_li", ""), type: "file", content: { file_key: "x", file_name: "合同.pdf" } }, said(32, "ou_me", "收到"), { ...said(33, "cli_bot", ""), type: "interactive", content: { title: "构建失败", elements: [[{ tag: "text", text: "main 第 12 次" }]] } }, { ...said(40, "ou_wang", "@_user_1 报价发你了", DIRECT), mentions: [{ key: "@_user_1", id: "ou_me", name: "林晚" }] }];
  const group = await read("chat", person, GROUP);
  assert.deepEqual([group.revision, group.content.includes("Earlier ones are not here."), group.content.split("\n").filter(row => row.startsWith("- ")).length], [id(33), false, 26], "nobody writes as if somebody else had");
  assert.match(group.content, /- 2026-12-28T01:30:00\.000Z "李" \(ou_li\): \n {4}报价\n {4}@林晚 4800 元\n {4}- 2027-01-05 王 \(ou_wang\): 同意\n {4}\[image\]\n- \S+ "李" \(ou_li\): \n {4}\[file: 合同\.pdf\]\n- \S+ "林晚" \(ou_me, the person\): \n {4}收到\n- \S+ an app \(cli_bot\): \n {4}构建失败\n {4}main 第 12 次$/u);
  assert.equal((await read("chat", app, GROUP)).revision, id(32), "an app does not know which app it is");
  const message = await read("message", person, id(40));
  assert.deepEqual([message.revision, message.title], [id(40), "@林晚 报价发你了"]);
  assert.match(message.content, /in the conversation oc_p2p00001:\n\n- \S+ "王" \(ou_wang\): \n {4}@林晚 报价发你了$/u);
  await assert.rejects(read("message", app, id(40)), { code: "service.method_unsupported" });
  await assert.rejects(read("chat", person, "oc_nobody01"), { code: "service.forbidden" });
  for (const [what, name] of [["chat", "../messages"], ["message", "om_nobody01"], ["message", "nobody"]] as const) await assert.rejects(read(what, person, name), { code: "service.not_found" }, `${what} ${name}`);
});
