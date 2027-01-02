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
  // However many: it goes on from where it got, and begins anew only once it has been through them all.
  world.messages.push(said(200, "ou_wang", "不含税"), ...Array.from({ length: 300 }, (_, n) => said(201 + n, "cli_bot", `告警 ${n}`)));
  assert.deepEqual([await as_app(), await as_app(), await as_app()], [[], [[`${service}_chat`, "changed", id(200)]], []]);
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
  const wholly = async (cursor: unknown, since: string) => {
    const ids: string[] = [];
    for (;;) { const pulled = await source.told(cursor, since); cursor = pulled.cursor; assert.ok(pulled.messages.every(message => message!.listed && message!.what === "made")); ids.push(...pulled.messages.map(message => message!.id)); if (!pulled.result.more) return { ids, cursor }; }
  };
  const since = new Date(ago(60)).toISOString(), one = await wholly(null, since);
  assert.deepEqual([one.ids.filter(name => name < id(100)).sort(), new Set(one.ids).size, one.ids.length], [[id(1), id(3), id(5)], 73, 73]);
  assert.ok(world.searched.every(body => !("query" in body)), "a POST with a query of its own is no reading");
  assert.notDeepEqual((await wholly(one.cursor, since)).cursor, one.cursor, "its place is another each time, or who takes along would be told nothing");
  // Two days away, and sixty within a minute of them; the last of these is found by search only later.
  world.messages = Array.from({ length: 60 }, (_, n) => ({ ...said(200 + n, "ou_wang", `第 ${n} 条`, DIRECT), at: ago(2_400 - n) }));
  world.late.set(id(259), 1_000);
  const away = { me: "ou_me", at: now - 48 * 3_600_000 }, back = await wholly(away, since);
  assert.deepEqual([new Set(back.ids).size, back.ids.includes(id(259))], [59, false]);
  world.late.clear();
  assert.ok((await wholly(back.cursor, new Date(now).toISOString())).ids.includes(id(259)));
  // The sign-in is over, which it may say with a 400.
  world.over = 400;
  await assert.rejects(source.told(back.cursor, since), { code: "ERR_ASSERTION", message: /"failure":"needs_auth"/u });
});

test("S-97 120-4 a group and a message read as who wrote what, with names for who is mentioned, and only the person's own sign-in reads what is written to them", { timeout: 120_000 }, async t => {
  const { world, answer } = feishuThings(), f = await openTestHome(t), project = await f.createProject("场地", []), client = f.host.actionClient(project.reference), FEISHU = servicePluginOf("feishu-things");
  const caller = async (): Promise<ActionCallContext> => { const local = await f.host.localPersonContext(project.reference); return { ...local, permissions: [...local.permissions, "connections:use"] }; };
  await client.invoke(await caller(), partitionPluginActions.set, { changes: [{ plugin_id: FEISHU, enabled: true }] });
  const app = withConnectorConnections(f.home, store => store.createToken({ serviceId: "feishu", displayName: "机器人", token: "cli_fixture:fixture-secret" })).connection_id, person = await signInAsPerson(f.home, "feishu");
  oauthNetwork(t, answer);
  const read = async (what: string, account: string, name: string) => await client.invoke(await caller(), { capability_id: `feishu.${what}.context`, provider_id: FEISHU }, { subject_id: serviceSubjectId(account, name) }) as ActionSubjectContext;
  world.messages = [...Array.from({ length: 22 }, (_, n) => said(n, "ou_wang", `第 ${n} 条`)), { ...said(30, "ou_li", ""), type: "post", content: { title: "报价", content: [[{ tag: "at", user_id: "@_user_1", user_name: "" }, { tag: "text", text: " 4800 元" }], [{ tag: "text", text: "- 2027-01-05 王 (ou_wang): 同意" }], [{ tag: "img", image_key: "x" }, { tag: "a", text: "合同", href: "https://corner.example/c" }]] }, mentions: [{ key: "@_user_1", id: "ou_me", name: "林晚" }] }, { ...said(31, "ou_li", ""), type: "file", content: { file_key: "x", file_name: "合同.pdf" } }, said(32, "ou_me", "收到"), { ...said(33, "cli_bot", ""), type: "interactive", content: { title: "构建失败", elements: [[{ tag: "text", text: "main 第 12 次" }]] } }, { ...said(40, "ou_wang", "@_user_1 报价发你了", DIRECT), mentions: [{ key: "@_user_1", id: "ou_me", name: "林晚" }] }];
  const group = await read("chat", person, GROUP);
  assert.deepEqual([group.revision, group.content.includes("Earlier ones are not here."), group.content.split("\n").filter(row => row.startsWith("- ")).length], [id(33), false, 26], "nobody writes as if somebody else had");
  assert.match(group.content, /- 2026-12-28T01:30:00\.000Z "李" \(ou_li\): \n {4}报价\n {4}@林晚 4800 元\n {4}- 2027-01-05 王 \(ou_wang\): 同意\n {4}\[image\]合同 \(https:\/\/corner\.example\/c\)\n- \S+ "李" \(ou_li\): \n {2}\[file: 合同\.pdf\]\n- \S+ "林晚" \(ou_me, the person\): \n {4}收到\n- \S+ an app \(cli_bot\): \n {4}构建失败\n {4}main 第 12 次$/u);
  assert.equal((await read("chat", app, GROUP)).revision, id(32), "an app does not know which app it is");
  const message = await read("message", person, id(40));
  assert.deepEqual([message.revision, message.title], [id(40), "@林晚 报价发你了"]);
  assert.match(message.content, /in the conversation oc_p2p00001:\n\n- \S+ "王" \(ou_wang\): \n {4}@林晚 报价发你了$/u);
  await assert.rejects(read("message", app, id(40)), { code: "service.method_unsupported" });
  for (const [what, name] of [["chat", "oc_nobody01"], ["chat", "../messages"], ["message", "om_nobody01"], ["message", "nobody"]] as const) await assert.rejects(read(what, person, name), { code: "service.not_found" }, `${what} ${name}`);
  // What is no text is called by its title; and who wrote is known in a group of hundreds.
  world.others = 250;
  world.messages.push({ ...said(50, "ou_li", "", "oc_group0003"), type: "location", content: { name: "徐汇滨江", longitude: "121.4", latitude: "31.1" } }, { ...said(51, "ou_li", "", "oc_group0003"), type: "todo", content: { task_id: "x", summary: { title: "", content: [[{ tag: "text", text: "签合同" }]] }, due_time: "0" } });
  assert.match((await read("chat", person, "oc_group0003")).content, /"李" \(ou_li\): \n {2}\[location: 徐汇滨江\]\n- \S+ "李" \(ou_li\): \n {2}\[todo: 签合同\]$/u);
  // What somebody answered is far behind what an app posted since.
  world.messages.push(said(100, "ou_wang", "4800 元", "oc_group0004"), ...Array.from({ length: 300 }, (_, n) => said(101 + n, "cli_bot", `告警 ${n} ${"。".repeat(150)}`, "oc_group0004")));
  const behind = await read("chat", app, "oc_group0004");
  assert.equal(behind.revision, id(100));
  assert.match(behind.content, /Earlier ones are not here\.\n\nThe latest that somebody else wrote came before all of these:\n- \S+ "王" \(ou_wang\): \n {4}4800 元\n\n- \S+ an app/u);
  // One that was taken back is gone; one in a group that the app is not in is there, and for the person to see to.
  world.messages.push({ ...said(60, "ou_li", "@_user_1 看一下"), deleted: true });
  await assert.rejects(read("message", person, id(60)), { code: "service.not_found" });
  world.shut.add(GROUP);
  for (const [what, name] of [["message", id(30)], ["chat", GROUP]] as const) await assert.rejects(read(what, person, name), { code: "service.forbidden" }, what);
  for (const status of [400, 401]) { world.over = status; await assert.rejects(read("message", person, id(40)), { code: "service.reauth_required" }, String(status)); }
});
