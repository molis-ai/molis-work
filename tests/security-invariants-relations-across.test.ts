import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { ActionClient, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { mainlineItemActions, WORK_ITEM_KIND } from "@molis-ai/molis-work-contracts/services/mainline";
import type { RelationSuggestRequest } from "@molis-ai/molis-work-contracts/services/relations";
import { decideRelation, findRelations, type JoinedProjects, keepRead, MAINLINE_HOME_TABLES, type MatterText, type RelationPorts, undoRelation, withdrawRelation } from "@molis-ai/molis-work-service-mainline";
import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import { relationPorts } from "../apps/local-host/dist/relation-ports.js";
import { relationsRig } from "./fixtures/relations-rig.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

/*
 * What is kept and told of matters of two projects (122-3 ⑥, specs/work-mainline/contract-design.md §14), where the other project goes away, does not
 * answer or is taken out at the worst moment. Which projects are joined is the test's own to say; reading them for a model is in the security tests.
 */
const MINE = "周六 15:00 开会，需要投影仪。", THEIRS = "周六 14:00–18:00 使用投影仪。";
async function across(t: TestContext) {
  const f = await relationsRig(t), there = f.project("B"), theirs = typedActionClient(f.host.actionClient(there)), them = { ...f.person, project_id: there.project_id }, project = { project_id: there.project_id, title: "河岸开放日" };
  const own = await f.matter("召开验收会"), mine = f.note("mine", MINE), other = f.note("theirs", THEIRS); await f.put(mine, own);
  const its = (await theirs.invoke(them, mainlineItemActions.create, { name: "布置放映区" })).item.item_id; await theirs.invoke(them, mainlineItemActions.holdsBind, { subject: other, target: { kind: WORK_ITEM_KIND, id: its } });
  const state = { joined: true, withheld: false, client: theirs as ActionClient, signal: undefined as AbortSignal | undefined }, items = { homeDirectory: f.home, declarations: async () => [] };
  const open = (): JoinedProjects => ({ open: state.joined ? [{ project, client: state.client, caller: { ...them, query_only: true, beforeEffect: async () => {}, ...(state.signal ? { signal: state.signal } : {}) } as ActionExecutionContext }] : [], asleep: [], refused: [], withheld: [], still: async () => ({ joined: new Set(state.joined && !state.withheld ? [project.project_id] : []), withheld: new Set(state.withheld ? [project.project_id] : []) }) });
  const ports: RelationPorts = { ...relationPorts({ observation: f.host.observation!, agents: async () => undefined, manifests: async () => [f.notes.definition.manifest] }), joined: (_caller, _reading, work) => work(open()) };
  const me = (more: Partial<ActionExecutionContext> = {}) => ({ ...f.person, beforeEffect: async () => {}, ...more }) as ActionExecutionContext;
  const text = (item_id: string, title: string, id: string, content: string, more: Partial<MatterText> = {}): MatterText => ({ item_id, title, unread: false, things: [{ subject: { kind: "note", id }, title: id, content }], ...more });
  const texts = [text(own, "召开验收会", "mine", MINE), text(its, "布置放映区", "theirs", THEIRS, { project })];
  const overlap: RelationSuggestRequest = { kind: "contention", words: "投影仪的使用时间重叠", a: { item_id: own, subject: mine, quote: MINE, mark: "15:00" }, b: { item_id: its, subject: other, quote: THEIRS, mark: "14:00–18:00" } };
  /** Another matter of this space, with something the first one is told to differ from. */
  const poster = async () => { const id = await f.matter("更新海报"); await f.put(f.note("poster", "海报写周六 16:00 开会。"), id); texts.push(text(id, "更新海报", "poster", "海报写周六 16:00 开会。")); return { kind: "affected", words: "开会时间不一致", a: overlap.a, b: { item_id: id, subject: { kind: "note", id: "poster" }, quote: "海报写周六 16:00 开会。", mark: "16:00" } } satisfies RelationSuggestRequest; };
  return { ...f, own, its, state, theirs, me, overlap, poster,
    keep: (found: RelationSuggestRequest[] = [overlap], more?: Partial<ActionExecutionContext>, allowed?: () => void) => keepRead(me(more), f.client, items, ports, texts, found, open(), allowed),
    told: async (more?: Partial<ActionExecutionContext>) => { const { relations, missing, across } = await findRelations(me(more), f.client, items, ports, { across: true }); return { relations: [...relations, ...across!.relations], missing: [...missing, ...across!.missing] }; },
    within: () => findRelations(me(), f.client, items, ports, {}), undo: (relation_id: string, more: Partial<ActionExecutionContext>) => undoRelation(me(more), items, { relation_id }), withdraw: (relation_id: string, more: Partial<ActionExecutionContext>) => withdrawRelation(me(more), items, { relation_id }),
    answer: (relation_id: string, more: Partial<ActionExecutionContext>, choice: "first" | "dismiss" = "dismiss") => decideRelation(me(more), f.client, items, ports, { relation_id, choice, ...(choice === "first" ? { first: own } : {}) }),
    /** Reading what is theirs goes this way from now on. */
    reads: (how: () => Promise<never>) => { state.client = { discover: caller => theirs.discover(caller), discoverOne: (caller, ref) => theirs.discoverOne(caller, ref), invoke: (caller, ref, input) => JSON.stringify(input).includes("theirs") ? how() : theirs.invoke(caller, ref, input) }; },
    kept: () => withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => writer.prepare("SELECT said FROM mainline_suggestions").all() as { said: string }[]) ?? [] };
}

test("122-3 a project that closes or does not answer while it is read leaves out what is of it, and nothing of this space's own", { timeout: 90_000 }, async t => {
  for (const how of ["closes", "is silent"] as const) await t.test(how, async t => {
    const f = await across(t), differ = await f.poster();
    assert.equal(await f.keep([f.overlap, differ]), 2);
    const gone = new AbortController(); f.state.signal = gone.signal;
    f.reads(() => { gone.abort(new Error("project closing")); return how === "closes" ? Promise.reject(new Error("project closing")) : new Promise<never>(() => {}); });
    const { relations, missing } = await f.told();
    assert.deepEqual([relations.map(({ reason }) => reason.words), missing.map(({ code }) => code)], [["开会时间不一致"], ["unread"]]);
    // The same while what a check found is being kept.
    assert.equal(await f.keep([{ ...differ, words: "两处的开会时间不同" }]), 1);
    assert.equal(f.kept().length, 2, "what could not be looked at stays as it was");
  });
});

test("C-09 a project taken out while the last thing is asked leaves nothing of the check, and is not told of", { timeout: 90_000 }, async t => {
  const f = await across(t);
  await assert.rejects(f.keep([f.overlap, await f.poster()], { beforeEffect: async () => { f.state.joined = false; } }), { code: "mainline.relation_changed" });
  assert.deepEqual(f.kept(), [], "neither of what else it found");
  f.state.joined = true; await f.keep();
  assert.equal((await f.told()).relations.length, 1);
  // Taken out while it is read to be told: it is asked again before anything is said, though both sentences are still there.
  f.state.client = { discover: caller => f.theirs.discover(caller), discoverOne: (caller, ref) => f.theirs.discoverOne(caller, ref), invoke: async (caller, ref, input) => { const answer = await f.theirs.invoke(caller, ref, input); f.state.joined = false; return answer; } };
  assert.deepEqual((await f.told()).relations, []);
});

test("122-3 the next check takes away what was kept of a project that is not joined any more, also when it finds nothing", { timeout: 90_000 }, async t => {
  const f = await across(t); await f.keep(); f.state.joined = false;
  assert.equal(await f.keep([]), 0);
  assert.deepEqual(f.kept(), []);
});

test("122-3 where only the Assistant may not read any more, what the person was told stays theirs", { timeout: 90_000 }, async t => {
  const f = await across(t); await f.keep(); f.state.withheld = true; f.state.joined = false;
  assert.equal(await f.keep([await f.poster()]), 1);
  assert.equal(f.kept().length, 2);
});

test("S-mainline-own-line nothing of another project is read to tell of it unless the person's page asks for that", { timeout: 90_000 }, async t => {
  const f = await across(t), differ = await f.poster(); await f.keep([f.overlap, differ]);
  let read = 0; f.reads(async () => { read += 1; throw new Error("not to be read"); });
  const { relations, across: beyond } = await f.within();
  assert.deepEqual([relations.map(({ reason }) => reason.words), beyond, read], [["开会时间不一致"], undefined, 0]);
  await f.told(); assert.equal(read, 1);
});

test("C-09 what the Assistant may not read any more is asked last, before anything is kept", { timeout: 90_000 }, async t => {
  const f = await across(t), refuse = () => { throw new Error("refused meanwhile"); };
  for (const found of [[f.overlap], []]) await assert.rejects(f.keep(found, {}, refuse), /refused meanwhile/u);
  assert.deepEqual(f.kept(), []);
});

test("S-mainline-own-line whoever is not told of a relation between projects learns nothing by its id", { timeout: 90_000 }, async t => {
  const f = await across(t); await f.keep();
  const [one] = (await f.told()).relations, assistant = { audience: "agent", principal: { kind: "assistant" } } as const;
  for (const choice of ["first", "dismiss"] as const) for (const id of [one!.relation_id, "nothing"]) await assert.rejects(f.answer(id, assistant, choice), { code: "mainline.relation_changed" }, `${choice} ${id}`);
  await assert.rejects(f.answer(one!.relation_id, {}, "first"), { code: "actions.input_invalid" });
  assert.equal((await f.answer(one!.relation_id, {})).state, "dismissed");
  for (const how of [f.undo, f.withdraw]) await assert.rejects(how(one!.relation_id, assistant), { code: "mainline.relation_changed" });
  assert.deepEqual([(await f.told()).relations, f.kept().length], [[], 1], "the person's answer holds");
  // What it answered says something else now and is not kept any more; the answer still says that it is about another project.
  f.note("theirs", "周日 14:00–18:00 使用投影仪。"); await f.keep([]);
  assert.equal(f.kept().length, 0);
  await assert.rejects(f.undo(one!.relation_id, assistant), { code: "mainline.relation_changed" });
  const answers = () => withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => writer.prepare("SELECT relation_id FROM mainline_links").all().length);
  assert.equal(answers(), 1);
  withHomeDatabase(f.home, MAINLINE_HOME_TABLES, ({ writer }) => { MAINLINE_HOME_TABLES.forgetProject!.forget(writer, f.project("B").project_id); });
  assert.equal(answers(), 0, "deleted with that project");
});

test("122-3 cross-project keepRead scopes subject identity by partition so same (kind, id) in another project is kept", { timeout: 90_000 }, async t => {
  const f = await across(t), there = f.project("B"), them = { ...f.person, project_id: there.project_id }, project = { project_id: there.project_id, title: "河岸开放日" };
  const sharedText = `${MINE} ${THEIRS}`, shared = f.note("same-id", sharedText);
  await f.put(shared, f.own);
  await f.theirs.invoke(them, mainlineItemActions.holdsBind, { subject: shared, target: { kind: WORK_ITEM_KIND, id: f.its } });
  const items = { homeDirectory: f.home, declarations: async () => [] };
  const open = (): JoinedProjects => ({ open: [{ project, client: f.theirs, caller: { ...them, query_only: true, beforeEffect: async () => {} } as ActionExecutionContext }], asleep: [], refused: [], withheld: [], still: async () => ({ joined: new Set([project.project_id]), withheld: new Set() }) });
  const ports: RelationPorts = { ...relationPorts({ observation: f.host.observation!, agents: async () => undefined, manifests: async () => [f.notes.definition.manifest] }), joined: (_caller, _reading, work) => work(open()) };
  const secondOwn = await f.matter("本地二号事项");
  await f.put(shared, secondOwn);
  const texts: MatterText[] = [
    { item_id: f.own, title: "召开验收会", unread: false, things: [{ subject: shared, title: "same-id", content: sharedText }] },
    { item_id: secondOwn, title: "本地二号事项", unread: false, things: [{ subject: shared, title: "same-id", content: sharedText }] },
    { item_id: f.its, title: "布置放映区", project, unread: false, things: [{ subject: shared, title: "same-id", content: sharedText }] },
  ];
  const samePartitionSameSubject: RelationSuggestRequest = { kind: "contention", words: "同项目同对象", a: { item_id: f.own, subject: shared, quote: MINE, mark: "15:00" }, b: { item_id: secondOwn, subject: shared, quote: THEIRS, mark: "14:00–18:00" } };
  const crossPartitionSameSubject: RelationSuggestRequest = { kind: "contention", words: "跨项目同编号对象", a: { item_id: f.own, subject: shared, quote: MINE, mark: "15:00" }, b: { item_id: f.its, subject: shared, quote: THEIRS, mark: "14:00–18:00" } };
  assert.equal(await keepRead(f.me(), f.client, items, ports, texts, [samePartitionSameSubject], open()), 0, "same (kind, id) within the same partition is still dropped");
  assert.equal(await keepRead(f.me(), f.client, items, ports, texts, [crossPartitionSameSubject], open()), 1, "same (kind, id) in a different partition is kept");
  assert.deepEqual((await f.told()).relations.map(({ reason }) => reason.words).filter(words => words !== undefined), ["跨项目同编号对象"]);
});
