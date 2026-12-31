import assert from "node:assert/strict";
import test from "node:test";
import { mainlineItemActions, WORK_ITEM_KIND } from "@molis-ai/molis-work-contracts/services/mainline";
import { type RelationSuggestRequest, relationActions, RELATIONS_COMPARING } from "@molis-ai/molis-work-contracts/services/relations";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { MAINLINE_HOME_TABLES } from "@molis-ai/molis-work-service-mainline";
import { passageOf, readPassage } from "../horizontal/mainline/dist/suggestions.js";
import { relationsRig } from "./fixtures/relations-rig.js";

/*
 * What an assistant reads in two matters and says of them (122-3 ⑥): kept only when both sentences stand in the things it names, and told only as
 * long as they do. The plugin whose notes are read is one the platform has never heard of.
 */
const OPENS = "东门 18:30 开放，请提前准备预约码。", ENTERS = "请于 18:00 从东门入场，迟到不补票。";
const side = (thing: string, quote: string, mark: string) => ({ thing, quote, mark });
async function twoMatters(t: import("node:test").TestContext) {
  const f = await relationsRig(t), entry = await f.matter("更新入场指引"), signup = await f.matter("报名页加场次");
  const guide = f.note("guide", OPENS), page = f.note("page", ENTERS);
  await f.put(guide, entry); await f.put(page, signup);
  const differ = (more: Partial<RelationSuggestRequest> = {}): RelationSuggestRequest => ({ kind: "affected", words: "开放时间不一致", a: { item_id: entry, subject: guide, quote: OPENS, mark: "18:30" }, b: { item_id: signup, subject: page, quote: ENTERS, mark: "18:00" }, ...more });
  /** Without when it was found: a time of day may read like the times in the two sentences. */
  const kept = () => withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => JSON.stringify(writer.prepare("SELECT relation_id, item_a, item_b, said FROM mainline_suggestions").all())) ?? "";
  return { ...f, entry, signup, guide, page, differ, kept };
}

test("122-3 a sentence is known again by where it stood and what it adds up to, also after it moved, and not by a likeness of it", () => {
  const passage = passageOf(`开头。\n${OPENS}  完`, { quote: ` ${OPENS}`, mark: "18:30" })!;
  assert.ok(!JSON.stringify(passage).includes("东门"));
  for (const content of [`开头。 ${OPENS}`, `${OPENS}`, `前面多了一整段，字数也不一样了。\n\n${OPENS}\n后面也多了一段。`]) assert.deepEqual(readPassage(content, passage), { quote: OPENS, mark: "18:30" }, content);
  for (const content of ["", "短", OPENS.replace("18:30", "18:31"), OPENS.slice(1), `开头。 ${OPENS.replace("，", ",")}`]) assert.equal(readPassage(content, passage), undefined, content);
  assert.equal(passageOf(ENTERS, { quote: OPENS, mark: "18:30" }), undefined, "it is not said there");
  assert.equal(passageOf(OPENS, { quote: OPENS, mark: "19:00" }), undefined, "the words are not in the sentence");
  const long = `${"甲乙丙丁".repeat(50_000)}${OPENS}${"戊己".repeat(50_000)}`, began = performance.now();
  assert.deepEqual(readPassage(long, passage), { quote: OPENS, mark: "18:30" });
  assert.ok(performance.now() - began < 2_000, "a long thing is gone through once");
});

test("122-3 what an assistant read in two matters is told with both sentences, until one of them changes", { timeout: 90_000 }, async t => {
  const f = await twoMatters(t);
  const { relation_id, state } = await f.suggest(f.differ());
  assert.equal(state, "open");
  // Both have a note of their own, so nothing the platform saw relates them.
  const { relations: [told, ...rest] } = await f.find();
  assert.deepEqual(rest, []);
  assert.deepEqual([told!.relation_id, told!.kind, told!.state, told!.found_by, told!.reason, told!.evidence], [relation_id, "affected", "open", "assistant", { code: "read", words: "开放时间不一致" }, []]);
  assert.deepEqual(told!.read!.parts.map(({ item_id, subject, quote, mark }) => [item_id, subject, quote, mark]), [[f.entry, { ...f.guide, title: OPENS }, OPENS, "18:30"], [f.signup, { ...f.page, title: ENTERS }, ENTERS, "18:00"]]);
  assert.ok(!f.kept().includes("东门") && !f.kept().includes("18:"), "nothing of what the two things say is kept (MLN-12)");
  assert.deepEqual((await f.find({ subject: f.page })).relations.map(one => one.relation_id), [relation_id], "asked about either of the two things");
  assert.deepEqual((await f.find({ item_id: f.entry }, f.agent())).relations.map(one => one.relation_id), [relation_id]);

  await f.edit(f.person, "guide", `更新：${OPENS}`);
  assert.equal((await f.find()).relations[0]?.read?.parts[0].quote, OPENS, "something else in it changed");
  await f.edit(f.person, "guide", OPENS.replace("18:30", "18:00"));
  assert.deepEqual((await f.find()).relations, [], "the two agree now, and nobody is told that they did not");
  await f.edit(f.person, "guide", OPENS);
  assert.equal((await f.find()).relations.length, 1, "put back, it is as it was");

  // The same again, copied a little shorter, takes its place. One that says something else stands beside it.
  const shorter = await f.suggest(f.differ({ words: "开放和入场时间不同", a: { ...f.differ().a, quote: "东门 18:30 开放" } }));
  assert.notEqual(shorter.relation_id, relation_id);
  assert.deepEqual((await f.find()).relations.map(one => [one.relation_id, one.reason.words]), [[shorter.relation_id, "开放和入场时间不同"]]);
  await f.withdraw(shorter.relation_id);
  assert.deepEqual((await f.find()).relations, []);
  await assert.rejects(f.withdraw(shorter.relation_id), { code: "mainline.relation_changed" });
});

const share = async (f: Awaited<ReturnType<typeof twoMatters>>) => { const form = f.note("form", "报名表"); await f.put(form, f.entry); await f.put(form, f.signup); };
const openBoth = async (f: Awaited<ReturnType<typeof twoMatters>>) => { f.notes.state.opens = true; for (const id of ["guide", "page"]) await f.looked(id, [9, 6, 3].map(ago => new Date(Date.now() - ago * 86_400_000).toISOString())); };
for (const [what, stands, before] of [["share a thing", ["related", "both_use"], share], ["hold things they open together", ["together", "opened_together"], openBoth]] as const) test(`122-3 what an assistant read is told, and counted by the check, also between two matters that ${what}`, { timeout: 90_000 }, async t => {
  const f = await twoMatters(t);
  await before(f);
  const told = async () => (await f.find()).relations.map(({ kind, reason }) => [kind, reason.code]);
  assert.deepEqual(await told(), [stands]);
  const refOf = (prompt: string, title: string) => new RegExp(`"thing":"([^"]+)","title":"${title}`, "u").exec(prompt)![1]!;
  const { found } = await f.check(prompt => ({ relations: [{ kind: "affected", words: "开放时间不一致", a: side(refOf(prompt, OPENS), OPENS, "18:30"), b: side(refOf(prompt, ENTERS), ENTERS, "18:00") }] }));
  assert.equal(found, 1, "it is news: what was told until then does not stand for what was found");
  assert.deepEqual(await told(), [["affected", "read"]]);
  await f.decide({ relation_id: (await f.find()).relations[0]!.relation_id, choice: "dismiss" });
  assert.deepEqual(await told(), [stands]);
});

test("122-3 what does not stand in the two things is not kept", { timeout: 90_000 }, async t => {
  const f = await twoMatters(t), loose = f.note("loose", OPENS), { a, b } = f.differ();
  const refused: [string, Partial<RelationSuggestRequest>, string][] = [
    ["a sentence it does not say", { a: { ...a, quote: "东门 19:00 开放" } }, "mainline.quote_missing"], ["words that are not in the sentence", { a: { ...a, mark: "19:00" } }, "mainline.quote_missing"],
    ["the same matter twice", { b: { ...a } }, "actions.input_invalid"], ["a thing that is not in the matter", { a: { ...a, subject: loose } }, "mainline.subject_unreadable"],
    ["a thing of the other matter", { a: { ...a, subject: b.subject, quote: b.quote, mark: b.mark } }, "actions.input_invalid"], ["a matter that is not there", { a: { ...a, item_id: "nowhere" } }, "mainline.item_missing"]];
  for (const [why, more, code] of refused) await assert.rejects(f.suggest(f.differ(more)), { code }, why);
  await assert.rejects(f.suggest(f.differ(), { ...f.agent("s-1"), kept_from_ai: (subjects: readonly { id: string }[]) => subjects.filter(({ id }) => id === "page") } as never), { code: "mainline.subject_unreadable" }, "kept from AI");
  await assert.rejects(f.suggest(f.differ(), { ...f.agent("s-1"), audience: "plugin", principal: { kind: "plugin", plugin_id: "p", install_id: "i" } } as never), { code: "actions.forbidden" }, "a plugin");
  assert.equal(f.kept(), "[]");
});

test("122-3 the person's answer holds for as long as both say the same, and an order made of it stands without either", { timeout: 90_000 }, async t => {
  const f = await twoMatters(t), first = await f.suggest(f.differ());
  assert.deepEqual(await f.decide({ relation_id: first.relation_id, choice: "dismiss" }), { relation_id: first.relation_id, state: "dismissed" });
  assert.deepEqual((await f.find()).relations, []);
  assert.deepEqual(await f.suggest(f.differ({ words: "换个说法" })), { relation_id: first.relation_id, state: "settled" }, "it is not asked again");
  assert.deepEqual(await f.suggest(f.differ({ a: { ...f.differ().a, quote: "东门 18:30 开放" } })), { relation_id: first.relation_id, state: "settled" }, "nor for being copied shorter");
  await f.undo(first.relation_id);
  assert.deepEqual((await f.find()).relations.map(one => one.state), ["open"]);
  await assert.rejects(f.decide({ relation_id: first.relation_id, choice: "first", first: f.entry }), { code: "mainline.relation_changed" }, "two that disagree are not put one after the other");

  const waits = await f.suggest(f.differ({ kind: "order", words: "入场时间取决于开放时间" }));
  assert.deepEqual((await f.find()).relations.map(one => [one.kind, one.state, one.a.item_id]), [["order", "open", f.entry]]);
  await f.decide({ relation_id: waits.relation_id, choice: "first", first: f.entry });
  await f.edit(f.person, "guide", "东门全天开放。");
  await f.withdraw(waits.relation_id);
  const { relations: [order, ...rest] } = await f.find();
  assert.deepEqual([rest, order!.kind, order!.state, order!.a.item_id, order!.b.item_id], [[], "order", "linked", f.entry, f.signup]);
});

test("122-3 a suggestion goes with a matter that is taken out, comes back with it, and is not told of one that is done", { timeout: 90_000 }, async t => {
  const f = await twoMatters(t), { relation_id } = await f.suggest(f.differ()), ids = async () => (await f.find()).relations.map(one => one.relation_id);
  await f.client.invoke(f.person, mainlineItemActions.remove, { item_id: f.entry });
  assert.equal(f.kept(), "[]");
  await f.client.invoke(f.person, mainlineItemActions.restore, { item_id: f.entry });
  assert.deepEqual(await ids(), [relation_id]);
  await f.client.invoke(f.person, mainlineItemActions.complete, { item_id: f.signup, completed: true });
  assert.deepEqual(await ids(), []);
  await f.client.invoke(f.person, mainlineItemActions.complete, { item_id: f.signup, completed: false });
  assert.deepEqual(await ids(), [relation_id]);
});

test("122-3 checking reads every matter in turn, keeps only what stands there word for word, and counts what the person is told of", { timeout: 90_000 }, async t => {
  const f = await twoMatters(t), secret = await f.matter("体检"), hidden = f.note("hidden", "体检报告：一切正常"); await f.put(hidden, secret);
  const steps: string[] = [], asked: string[] = [], keptFromAi = (_project: string, subject: { id: string }) => subject.id === "hidden";
  const said = { relations: [
    { kind: "affected", words: "开放时间不一致", a: side("1.1", OPENS, "18:30"), b: side("2.1", ENTERS, "18:00") },
    { kind: "affected", words: "编出来的", a: side("1.1", "东门 20:00 开放", "20:00"), b: side("2.1", ENTERS, "18:00") },
    { kind: "order", words: "没有这样东西", a: side("9.9", OPENS, "18:30"), b: side("2.1", ENTERS, "18:00") },
    { kind: "order", words: "同一个事项", a: side("1.1", OPENS, "18:30"), b: side("1.1", OPENS, "18:30") }] };
  const answer = (prompt: string) => { asked.push(prompt); return said; };
  assert.deepEqual(await f.check(answer, { keptFromAi, on_progress: ({ stage }) => { steps.push(stage); } }), { checked: 3, compared: true, found: 1, unread: [] });
  assert.deepEqual(steps, [f.entry, f.signup, secret, RELATIONS_COMPARING]);
  assert.equal(asked.length, 1, "the model is asked once");
  assert.ok(asked[0]!.includes(OPENS) && asked[0]!.includes("更新入场指引") && !asked[0]!.includes("体检报告"), "what is kept from AI is not in it");
  const { relations: [told] } = await f.find();
  assert.equal(told!.reason.words, "开放时间不一致");

  await f.decide({ relation_id: told!.relation_id, choice: "dismiss" });
  assert.equal((await f.check(answer)).found, 0, "what they answered is not found anew");
  await assert.rejects(f.check(() => ({ relations: [{ kind: "related", words: "x" }] })), { code: "actions.output_invalid" });
  await f.client.invoke(f.person, mainlineItemActions.complete, { item_id: f.signup, completed: true });
  asked.length = 0;
  assert.deepEqual([await f.check(answer, { keptFromAi }), asked], [{ checked: 2, compared: false, found: 0, unread: [] }, []], "with one matter left to compare, no model is asked, and that is said");

  await assert.rejects(f.client.invoke(f.agent(), relationActions.check, {}), { code: "actions.forbidden" }, "only the person has everything read");
  const stopped = new AbortController(); stopped.abort(new Error("stop"));
  await assert.rejects(f.check(answer, { signal: stopped.signal }), /stop/u);
});

test("122-3 the same two sentences are one relation however often one answer says it, and a long reason is kept whole", { timeout: 90_000 }, async t => {
  const f = await twoMatters(t), a = side("1.1", OPENS, "18:30"), b = side("2.1", ENTERS, "18:00"), words = "Gate opening time and entry time do not agree on Saturday evening";
  const answer = () => ({ relations: [{ kind: "affected", words, a, b }, { kind: "contention", words: "同一扇门时间冲突", a: b, b: a }, { kind: "affected", words: "时间不同", a: side("1.1", "东门 18:30 开放", "18:30"), b }] });
  assert.equal((await f.check(answer)).found, 1);
  const { relations: [told, ...rest] } = await f.find();
  assert.deepEqual([rest, told!.reason.words], [[], words]);
  await f.decide({ relation_id: told!.relation_id, choice: "dismiss" });
  assert.deepEqual((await f.find()).relations, [], "answered once, it is answered");
  assert.equal((await f.check(answer)).found, 0);
});

test("122-3 what the check counts is what the person is told: not one of a matter that went meanwhile, nor behind an order they made", { timeout: 90_000 }, async t => {
  const f = await twoMatters(t), a = side("1.1", OPENS, "18:30"), b = side("2.1", ENTERS, "18:00"), answer = { relations: [{ kind: "affected", words: "开放时间不一致", a, b }] };
  const meanwhile = (run: () => Promise<unknown>) => () => (async (_prompt: string, options: { beforeDispatch?(): Promise<void> }) => { await options.beforeDispatch?.(); await run(); return { structured: answer, validateResult() {} }; }) as never;
  assert.equal((await f.check(() => null, { generation: meanwhile(() => f.client.invoke(f.person, mainlineItemActions.remove, { item_id: f.entry })) })).found, 0);
  assert.equal(f.kept(), "[]");
  await f.client.invoke(f.person, mainlineItemActions.restore, { item_id: f.entry });
  const waits = await f.suggest(f.differ({ kind: "order", words: "先定开放时间", a: { ...f.differ().a, mark: "预约码" } }));
  await f.decide({ relation_id: waits.relation_id, choice: "first", first: f.entry });
  await f.edit(f.person, "guide", OPENS.replace("18:30", "19:30"));
  assert.equal((await f.check(() => ({ relations: [{ kind: "affected", words: "开放时间不一致", a: side("1.1", OPENS.replace("18:30", "19:30"), "19:30"), b }] }))).found, 0);

  let kept = false; const asked: string[] = [];
  await assert.rejects(f.check(prompt => { asked.push(prompt); return answer; }, { keptFromAi: (_project, { id }) => kept && id === "guide", on_progress: ({ stage }) => { kept ||= stage === RELATIONS_COMPARING; } }), { code: "mainline.relation_changed" });
  assert.deepEqual(asked, [], "put away from AI after it was read, it is not sent");
});

test("122-3 a matter that could not be read is said to be one, and a thing that left its matter says nothing of it any more", { timeout: 90_000 }, async t => {
  const f = await twoMatters(t), { item } = await f.client.invoke(f.person, mainlineItemActions.create, { create_as: { kind: "note", name: "由笔记变成的事项" }, request_id: "r1" });
  await f.suggest(f.differ());
  f.notes.state.unreadable = true;
  const { unread, checked, compared } = await f.check(() => ({ relations: [] }));
  assert.deepEqual([checked, compared, unread.find(({ item_id }) => item_id === item.item_id)], [2, false, { item_id: item.item_id }]);
  f.notes.state.unreadable = false;
  assert.equal((await f.find()).relations.length, 1);
  await f.client.invoke(f.person, mainlineItemActions.holdsRelease, { subject: f.guide, target: { kind: WORK_ITEM_KIND, id: f.entry } });
  assert.deepEqual((await f.find()).relations, []);
  await f.put(f.guide, f.signup);
  assert.deepEqual((await f.find()).relations, [], "in the other one it is not what this one says");
});

test("122-3 an answer stays for as long as what it was given to: settling another one months later does not bring it back", { timeout: 90_000 }, async t => {
  const f = await twoMatters(t), old = await f.suggest(f.differ());
  await f.decide({ relation_id: old.relation_id, choice: "dismiss" });
  const age = (days: number, table: string, column: string) => withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => { writer.prepare(`UPDATE ${table} SET ${column} = ? WHERE relation_id = ?`).run(new Date(Date.now() - days * 86_400_000).toISOString(), old.relation_id); });
  await f.edit(f.person, "guide", `${OPENS} 寄存处设在东门。停车场在西侧。`); await f.edit(f.person, "page", `${ENTERS} 寄存处周日关闭。`);
  const another = async (quote: string) => { const { relation_id } = await f.suggest(f.differ({ words: "寄存处说法不同", a: { ...f.differ().a, quote, mark: quote }, b: { ...f.differ().b, quote: "寄存处周日关闭。", mark: "周日关闭" } })); await f.decide({ relation_id, choice: "dismiss" }); };
  age(80, "mainline_suggestions", "found_at"); age(95, "mainline_links", "decided_at");
  await another("寄存处设在东门。");
  assert.deepEqual((await f.find()).relations, []);
  age(92, "mainline_suggestions", "found_at");
  await another("停车场在西侧。");
  assert.deepEqual((await f.find()).relations, [], "both are too old to be told of");
});

test("122-3 suggesting a relation pointing at a plugin-done matter is rejected cleanly without saving", { timeout: 90_000 }, async t => {
  const f = await relationsRig(t), m1 = await f.matter("更新入场指引"), m3 = await f.bound("旧报名页");
  const guide = f.note("guide", OPENS), page = f.note("page", ENTERS);
  await f.put(guide, m1); await f.put(page, m3.item_id);
  const kept = () => withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => JSON.stringify(writer.prepare("SELECT relation_id FROM mainline_suggestions").all())) ?? "";
  const req: RelationSuggestRequest = { kind: "affected", words: "开放时间不一致", a: { item_id: m1, subject: guide, quote: OPENS, mark: "18:30" }, b: { item_id: m3.item_id, subject: page, quote: ENTERS, mark: "18:00" } };
  m3.says("done");
  await assert.rejects(f.suggest(req), { code: "mainline.item_missing" }, "plugin-done matter is rejected cleanly");
  assert.equal(kept(), "[]", "no stale suggestion saved for plugin-done matter");
  m3.says("open");
  const saved = await f.suggest(req);
  assert.equal(saved.state, "open");
  assert.deepEqual((await f.find()).relations.map(one => one.relation_id), [saved.relation_id]);
});

test("C-09 relation check re-checks kept_from_ai on a bound item.source in beforeDispatch even when source body is empty", { timeout: 90_000 }, async t => {
  const f = await relationsRig(t), { item: bound } = await f.client.invoke(f.person, mainlineItemActions.create, { create_as: { kind: "note", name: "机密项目代号" }, request_id: "empty-source" });
  const signup = await f.matter("报名页加场次"), guide = f.note("guide", OPENS), page = f.note("page", ENTERS);
  // Give the bound source note an empty body so it is omitted from matter.things while its title is still sent as work_item.
  f.notes.state.notes.set(bound.source!.id, { ...f.notes.state.notes.get(bound.source!.id)!, text: "" });
  await f.put(guide, bound.item_id); await f.put(page, signup);
  let kept = false;
  const asked: string[] = [];
  await assert.rejects(
    f.check(prompt => { asked.push(prompt); return { relations: [] }; }, {
      keptFromAi: (_project, { id }) => kept && id === bound.source!.id,
      on_progress: ({ stage }) => { kept ||= stage === RELATIONS_COMPARING; },
    }),
    { code: "mainline.relation_changed" },
  );
  assert.deepEqual(asked, [], "source.title must never reach the model once item.source is kept from AI");
});
