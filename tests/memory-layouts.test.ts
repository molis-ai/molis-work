import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { type ActionCallContext, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { PAGES_SUBJECT_KIND, pagesActions } from "@molis-ai/molis-work-plugin-pages";
import type { HandledThing, LayoutsAsked, LayoutsTold, MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { memoryHostFor } from "../apps/local-host/dist/memory/memory-host.js";
import { partitionObjectsSynced } from "../apps/local-host/dist/partition-platform-services.js";
import { laidOutAnew } from "../horizontal/memory/dist/layouts.js";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { savePrefs } from "./fixtures/memory-prefs.js";
import { memoryServiceHome } from "./fixtures/memory-service-home.js";

// Decisions 103 and 164 从改排版里学: how the person lays out what an AI wrote, kept once several things were laid out the same way.

const PROJECT = "project-q4", PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const person: MemoryCaller = { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: PROJECT, consumer: "ui", person: true };
const HABIT = "一段只说一件事，长段拆成几段";
const ONE = "周三上午停水。停水从九点到十二点。请提前接好水，洗衣机别开。有问题找前台。", TWO = "周五晚上开会。会议七点开始。请带上名单，迟到的先打电话。有问题找前台。";
const split = (text: string) => text.replace(/。(?=.)/gu, "。\n\n");

const anew = (was: string, now: string) => laidOutAnew(was.split("\n"), now.split("\n"));
test("a stretch counts where it says the same, word for word, in another form: broken up, put together, made a list, other marks, other space", () => {
  assert.deepEqual(anew(ONE, split(ONE)), [{ was: ONE, now: split(ONE) }]);
  assert.deepEqual(anew(split(ONE), ONE), [{ was: split(ONE), now: ONE }]);
  assert.deepEqual(anew(`# 通知\n\n${ONE}\n\n谢谢`, `# 通知\n\n${split(ONE)}\n\n谢谢`), [{ was: ONE, now: split(ONE) }], "what stands around it is left out");
  assert.deepEqual(anew(`${ONE}\n\n${TWO}`, `## 停水\n\n${split(ONE)}\n\n新加的一段。\n\n${split(TWO)}`), [{ was: ONE, now: split(ONE) }, { was: TWO, now: split(TWO) }], "what the person added beside them is no part of it");
  assert.deepEqual(anew("带上：水、伞、名单", "带上：\n1. 水\n2. 伞\n3. 名单"), [{ was: "带上：水、伞、名单", now: "带上：\n1. 水\n2. 伞\n3. 名单" }]);
  assert.deepEqual(anew("**请准时到！**", "请准时到。"), [{ was: "**请准时到！**", now: "请准时到。" }]);
  assert.deepEqual(anew("- 水\n- 伞", "- 水\n\n- 伞"), [{ was: "- 水\n- 伞", now: "- 水\n\n- 伞" }], "only the space between two lines");
});

test("another word, a figure, a day, a 不 or a typo put right is about what it says, and so is anything in a text too long to compare", () => {
  for (const [was, now] of [[ONE, ONE], [ONE, TWO], [ONE, ""], ["", ONE], ["下周一上线，先在上海试点", "下周三上线，先在杭州试点"], ["Meet on Friday.\nBring the list.", "Meet on Monday.\nBring the list."], ["预算 12000 元", "预算 13000 元"], ["不需要提前报名。", "需要提前报名。"],
    ["截止：2027-01-03", "截止：2027-01-05"], ["请准备接好水", "请提前接好水"], [ONE, split(ONE).replace("九点", "十点")], ["谢谢\n水\n伞", "水\n伞"]] as const) assert.deepEqual(anew(was, now), [], now.slice(0, 20));
  const long = Array.from({ length: 2100 }, (_, at) => `第${at}行`).join("\n");
  assert.deepEqual(anew(long, long + "\n完"), []);
  assert.deepEqual(laidOutAnew([null, TWO], [...split(ONE).split("\n"), TWO]), [], "what somebody else wrote is nobody's to compare");
  for (const [was, now] of [["预算 1.5 万元", "预算 15 万元"], ["零下 -5 度", "零下 5 度"], ["-5 度", "5 度"], ["涨了 5%", "涨了 5"], ["来 1-2 人", "来 12 人"], ["1/12 交", "11/2 交"], ["¥300", "$300"], ["≥ 16 岁", "≤ 16 岁"], ["用 C++ 写", "用 C 写"], ["1.5 倍", "2.5 倍"],
    ["its name", "it's name"], ["alot of it", "a lot of it"], ["现在去吗？", "现在去。"], ["- [ ] 买菜", "- [x] 买菜"], ["- 买菜", "- ~~买菜~~"], ["1. 水\n2. 伞", "1. 名单\n2. 水\n3. 伞"], ["```\na == b\ni++\n```", "```\na != b\ni--\n```"], ["```\nx = 1\n```", "```\nx=1\n```"]] as const) assert.deepEqual(anew(was, now), [], `${was} → ${now}`);
});

test("a line that stands as it was is that line, whatever else says the same there", () => {
  assert.deepEqual(anew("开头\n\n- 预算\n- 分工", "## 预算\n\n开头\n\n## 分工\n\n- 预算\n- 分工"), []);
  assert.deepEqual(anew("- 预算\n- 分工\n\n## 预算\n\n三千元。\n\n## 分工\n\n小李买水。", "## 预算\n\n三千元。\n\n## 分工\n\n小李买水。"), [], "the list of what is in it was taken out");
  assert.deepEqual(anew("The water is off.\nBring a cup of it.", "- The water is off.\n- Bring a cup of it."), [{ was: "The water is off.", now: "- The water is off." }, { was: "Bring a cup of it.", now: "- Bring a cup of it." }]);
  assert.deepEqual(anew("水停了，9 点到 12 点。", "水停了，\n\n9点到12点"), [{ was: "水停了，9 点到 12 点。", now: "水停了，\n\n9点到12点" }], "the space beside a figure");
});

async function layouts(t: TestContext) {
  let at = Date.parse("2027-01-02T10:00:00.000Z"), nth = 0;
  const env = await memoryServiceHome(t, { projects: [PROJECT], now: () => new Date(at) }), service = await env.open(), asked: LayoutsAsked[] = [], hidden = new Set<string>(), model = { there: true };
  let answer: (data: LayoutsAsked) => LayoutsTold | null = data => ({ habit: { text: HABIT, shown_by: data.changes.map(one => one.id) } });
  const thing = (id: string, kind = "page"): HandledThing => ({ by: PLUGIN, project_id: PROJECT, kind, id });
  return { service, asked, hidden, model, thing, pass: (days: number) => { at += days * 86_400_000; }, tell: (next: typeof answer) => { answer = next; },
    /** An AI writes it, and the person lays it out another way. */
    lay: (id: string, was: string, now = split(was), kind = "page") => { service.wroteText(LOCAL_PERSON_ACTOR_ID, thing(id, kind), was, "all"); service.laidOut(LOCAL_PERSON_ACTOR_ID, thing(id, kind), { title: id, text: now }); },
    night: async () => { at += 86_400_000; asked.length = 0; await service.upkeep({ ...person, operation_id: `night-${nth++}` }, { keptFromAi: one => hidden.has(one.id), ...(model.there ? { layouts: { ask: async data => { asked.push(data); return answer(data); } } } : {}) }); } };
}

test("several things laid out the same way bring one memory at once, as the AI's guess; one alone does not, and taken back, the same ones do not bring it again", { timeout: 60_000 }, async t => {
  const { service, asked, lay, night } = await layouts(t);
  lay("停水", ONE); lay("停水", ONE, ONE); lay("停水", ONE);
  await night();
  assert.equal(asked.length, 0, "one thing, however often it was changed");
  lay("开会", TWO, split(TWO), "issue");
  await night();
  assert.deepEqual(asked.map(one => one.changes.map(({ kind, parts }) => [kind, parts.map(part => part.was)]).sort()), [[["issue", [TWO]], ["page", [ONE]]]], "whichever plugin keeps them, and no more of them than that");
  const [kept, ...rest] = (await service.list(person)).items;
  assert.deepEqual([kept!.text, kept!.kind, kept!.source, kept!.basis, kept!.spaces, rest], [HABIT, "preference", "auto", "inferred", [PROJECT], []]);
  const [change] = await service.changes(person, { limit: 1 });
  assert.ok(change!.by === "maintenance" && change!.undoable && change!.reason!.includes("停水"));
  await service.undo({ ...person, operation_id: "undo" }, change!.change_id);
  lay("垃圾", ONE.replaceAll("水", "气"));
  await night();
  assert.deepEqual([asked.length, (await service.list(person)).items], [0, []], "it takes others to bring it again");
});

test("put back, gone, older than ninety days, cleared, switched off or kept from AI by now, it teaches nothing and is held no longer, with a model there or not", { timeout: 60_000 }, async t => {
  const { service, asked, hidden, model, thing, pass, lay, night } = await layouts(t), ledger: MemoryLedgerPort = service["ports"].ledger;
  const rows = () => ["ai-wrote", "laid-out"].map(profile => ledger.prefsNotes(LOCAL_PERSON_ACTOR_ID, profile).length), both = () => { lay("a", ONE); lay("b", TWO); };
  both(); service.laidOut(LOCAL_PERSON_ACTOR_ID, thing("b"), { title: "b", text: TWO });
  lay("marks", "**注意事项**", "注意事项"); service.laidOut(LOCAL_PERSON_ACTOR_ID, thing("marks"), { title: "marks", text: "**注意事项**" }); service.dropText(thing("none")); assert.deepEqual(rows(), [3, 1], "marks taken out and put back"); service.dropText(thing("marks"));
  await night(); assert.deepEqual([asked.length, rows()], [0, [2, 1]], "put back");
  both(); service.dropText(thing("b"));
  await night(); assert.deepEqual([asked.length, rows()], [0, [1, 1]], "gone");
  model.there = false;
  both(); service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("c"), "另一份，本人没动过。", "all"); hidden.add("b"); hidden.add("c");
  await night(); assert.deepEqual(rows(), [1, 1], "kept from AI, also what the person never changed");
  hidden.clear(); both(); pass(91);
  await night(); assert.deepEqual(rows(), [0, 0], "older than ninety days");
  both(); pass(1); await service.clear({ ...person, operation_id: "clear" }, [PROJECT]);
  assert.deepEqual(rows(), [0, 0], "cleared, at once");
  both(); savePrefs(service, person, "project", { learn_from_ui: false });
  both(); await night(); assert.deepEqual(rows(), [0, 0], "switched off");
  savePrefs(service, person, "project", { learn_from_ui: true });
  service.laidOut(LOCAL_PERSON_ACTOR_ID, thing("a"), { title: "a", text: split(ONE) });
  assert.deepEqual(rows(), [0, 0], "what they did meanwhile is not learned from afterwards");
  model.there = true; both();
  await night(); assert.equal(asked.length, 1);
});

test("of a thing both wrote in, only the AI's lines count, as long as they stand; what was laid out anew before stays noted when the AI goes on", { timeout: 60_000 }, async t => {
  const { service, asked, thing, lay, night } = await layouts(t), ledger: MemoryLedgerPort = service["ports"].ledger;
  const noted = () => ledger.prefsNotes(LOCAL_PERSON_ACTOR_ID, "laid-out").flatMap(one => (one.body as { stretches: { was: string }[] }).stretches.map(({ was }) => was)), now = (id: string, text: string) => service.laidOut(LOCAL_PERSON_ACTOR_ID, thing(id), { title: id, text });
  // A page of the person's own, to which an AI added one paragraph.
  service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("a"), `${ONE}\n\n${TWO}`, [{ before: ONE, after: `${ONE}\n\n${TWO}` }]);
  now("a", `${split(ONE)}\n\n${TWO}`);
  assert.deepEqual(noted(), [], "their own paragraph, broken up by themselves");
  now("a", `${split(ONE)}\n\n${split(TWO)}`);
  assert.deepEqual(noted(), [TWO]);
  const THREE = "周日大扫除。九点在楼下集合。带上手套和水桶。";
  service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("a"), `${split(ONE)}\n\n${split(TWO)}\n\n${THREE}`, [{ before: "", after: THREE }]);
  now("a", `${split(ONE)}\n\n${split(TWO)}\n\n${THREE}改一句。`);
  assert.deepEqual(noted(), [TWO], "the AI went on, and the person changed what that says");
  // An AI that lays out its own lines anew leaves nothing for the person to have done.
  service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("b"), ONE, "all"); service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("b"), split(ONE), []);
  now("b", `${split(ONE)}\n\n好。`);
  assert.deepEqual(noted(), [TWO]);
  // One word put right in the person's own paragraph leaves it theirs; the same in its own leaves it the AI's, and so does another form it gave to theirs.
  const right = ONE.replace("请提前", "请先");
  service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("c"), right, [{ before: ONE, after: right }]); now("c", split(right));
  assert.deepEqual(noted(), [TWO]);
  service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("c"), ONE, "all"); service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("c"), right, [{ before: ONE, after: right }]); now("c", split(right));
  assert.deepEqual(noted(), [TWO, right]);
  service.dropText(thing("c")); service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("c"), split(ONE), [{ before: ONE, after: split(ONE) }]); now("c", ONE);
  assert.deepEqual(noted(), [TWO, split(ONE)]);
  service.dropText(thing("c"));
  // What a model was given and only took over, and a block of code of the person's above its own paragraph.
  service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("c"), `${TWO}\n\n${ONE}`, "all", [`材料\n${ONE}`]); now("c", `${TWO}\n\n${split(ONE)}`);
  assert.deepEqual(noted(), [TWO]);
  const code = "```ts\nconst a = 1;\n```";
  service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("c"), `${code}\n\n${ONE}`, [{ before: code, after: `${code}\n\n${ONE}` }]); now("c", `${code}\n\n${split(ONE)}`);
  assert.deepEqual(noted(), [TWO, ONE]);
  assert.ok(!JSON.stringify(ledger.prefsNotes(LOCAL_PERSON_ACTOR_ID, "ai-wrote")).includes("const a"));
  service.dropText(thing("c"));
  // Two forms of one line: which was taken out cannot be told.
  service.wroteText(LOCAL_PERSON_ACTOR_ID, thing("d"), "## 预算\n\n三千元。\n\n- 预算", [{ before: "## 预算\n\n三千元。", after: "## 预算\n\n三千元。\n\n- 预算" }]); now("d", "## 预算\n\n三千元。");
  assert.deepEqual(noted(), [TWO]);
  // However many there are, one question holds the latest of them, and no more than that.
  for (let at = 0; at < 60; at++) { const long = `${at}。` + "这一段说得很长。".repeat(140); lay(`many-${at}`, long, long.replaceAll("。", "。\n")); }
  assert.ok(ledger.prefsNotes(LOCAL_PERSON_ACTOR_ID, "laid-out").length <= 50);
  await night();
  assert.ok(asked[0]!.changes.length > 2 && JSON.stringify(asked[0]!.changes).length < 40_000, `${JSON.stringify(asked[0]!.changes).length}`);
});

test("what an AI writes in a page is read at once, as the page's own plugin gives it out, and what the person makes of it once they are done; of the person's own page only what it added, and in 无痕 nothing", { timeout: 90_000 }, async t => {
  const PAGES = builtinPluginUuid("pages"), f = await serveHomeRuntime(t, { completeText: async () => TWO }), { project_id, reference: project } = await f.project("住户", [PAGES]);
  const client = f.host.actionClient(project), hand = await f.host.localPersonContext(project), assistant: ActionCallContext = { ...hand, audience: "agent", principal: { kind: "assistant" } };
  const service = memoryHostFor(f.host)!.service, ledger: MemoryLedgerPort = service["ports"].ledger, mine = { ...person, project_id };
  const held = (id: string) => ledger.prefsNotes(LOCAL_PERSON_ACTOR_ID, "ai-wrote").filter(one => one.name.includes(id)).flatMap(one => (one.body as { lines: (string | null)[] }).lines.filter(line => line && !line.startsWith("#")));
  const noted = () => ledger.prefsNotes(LOCAL_PERSON_ACTOR_ID, "laid-out").map(one => one.body as { title: string; stretches: { was: string; now: string }[] });
  const settled = async (work: () => Promise<unknown>, after = 20_000) => { t.mock.timers.enable({ apis: ["setTimeout"] }); try { await work(); t.mock.timers.tick(after); } finally { t.mock.timers.reset(); } };
  const until = async (done: () => unknown, what: string) => { for (let left = 200; left; left -= 1) { if (done()) return; await new Promise(next => setTimeout(next, 25)); } assert.fail(what); };
  const create = async (caller: ActionCallContext, title: string, markdown: string) => (await client.invoke(caller, pagesActions.create, { title, markdown }) as { document: { id: string } }).document.id;
  const update = (caller: ActionCallContext, id: string, markdown: string) => client.invoke(caller, pagesActions.update, { id, markdown });
  let id = "", own = "";
  await settled(async () => { id = await create(assistant, "停水通知", ONE); }, 500);
  await until(() => held(id).length, "the AI's text is held");
  await settled(() => update(hand, id, split(ONE)));
  await until(() => noted().length, "what the person laid out anew is noted");
  assert.deepEqual(noted().map(({ title, stretches }) => [title, stretches]), [["停水通知", [{ was: ONE, now: split(ONE) }]]]);
  await settled(async () => { own = await create(hand, "本人写的", ONE); await update(assistant, own, `${ONE}\n\n${TWO}`); }, 500);
  await until(() => held(own).length, "what the AI added is held");
  assert.deepEqual(held(own), [TWO], "the person's own paragraph is not the AI's");
  service.saveConversation({ ...mine, operation_id: "quiet" }, "quiet", { incognito: true, no_earlier: true });
  const QUIET = "这一段是无痕里写的，不该留下。", asked = t.mock.method(service, "wroteText");
  await settled(() => update({ ...assistant, runtime_session_id: "quiet" }, own, `${ONE}\n\n${TWO}\n\n${QUIET}`), 500);
  await until(() => asked.mock.callCount(), "looked at");
  assert.deepEqual(held(own), [TWO]);
  // The next thing an AI does there tells of that alone.
  await settled(() => update(assistant, own, `${ONE}\n\n${TWO}\n\n${QUIET}\n\n最后一句。`), 500);
  await until(() => held(own).length === 2, "and the last one");
  assert.deepEqual(held(own), [TWO, "最后一句。"]);
  // What came in from another device meanwhile is nobody's doing here.
  let there = "";
  await settled(async () => { there = await create(assistant, "垃圾分类", ONE); }, 500);
  await until(() => held(there).length, "held");
  const before = noted().length;
  await settled(async () => { await update(hand, there, split(ONE)); partitionObjectsSynced(f.home, project_id, PAGES, [{ kind: PAGES_SUBJECT_KIND, id: there }]); });
  await until(() => !held(there).length, "none of its lines stands");
  assert.equal(noted().length, before);
  // A document a model made because the person asked for it is its text too; asked again, it is the person's as it stands by then.
  const asks = { request_id: "once", request_hash: "once", title: "开会通知", instructions: "写一份开会通知", inputs: [{ entry_plugin_uuid: builtinPluginUuid("inbox"), entry_id: "e", item_id: "i", revision: 1, title: "材料", body: "周五七点开会", url: null, source_label: "收件箱", captured_at: "2027-01-02T00:00:00Z", provenance: [] }] };
  const generate = () => client.invoke(hand, pagesActions.generate, asks) as Promise<{ document: { id: string }; replayed: boolean }>;
  let made = "";
  await settled(async () => { made = (await generate()).document.id; }, 500);
  await until(() => held(made).includes(TWO), "what a model wrote for the person is held");
  assert.ok(!held(made).some(line => line!.includes("周五七点开会")), "the material it was given is not its text");
  await update(hand, made, "本人重写的一段。");
  await settled(async () => { assert.equal((await generate()).replayed, true); }, 500);
  await until(() => !held(made).includes("本人重写的一段。"), "the person's own text is not the AI's");
  await until(() => asked.mock.calls.filter(one => (one.arguments[1] as HandledThing).id === made).length === 2, "looked at again");
  assert.deepEqual(held(made), []);
});
