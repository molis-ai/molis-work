// QEA-26: Todo organizer public actions, replay and adopted records after migration to the shared binder.
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionError, bindActionClient, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_NOTICE, promptCallData, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginModelRequest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { InvalidateTarget } from "@molis-ai/molis-work-contracts/platform/refresh";
import { checkPrologueLocalStructure } from "@molis-ai/molis-work-service-agent-host";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { TodoOrganizer, TODO_BATCH_SUBJECT_KIND, TODO_PLUGIN_ID, type TodoCandidateDecision, TODO_ACTION_PERMISSIONS, createTodoActionHandlers, organizeParts, passageFound, todoActions, todoManifest, todoOrganizeActions as organize } from "@molis-ai/molis-work-plugin-todo";
import { MiniElement } from "./fixtures/mini-element.js";
import { openTodoStore } from "./fixtures/plugin-home-stores.js";

import { simulatedPrincipal } from "./fixtures/principals.js";
import { createTextReader, installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { batchNoteRef } from "../plugins/native/todo/dist/shared.js";
import { chinesePagePacks, pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

/** Todo's words in Chinese for one test; the returned function puts the previous text context back. */
const inChinese = () => installTextForTest({ locale: "zh", packs: chinesePagePacks("todo") });
const TODAY = "2026-09-28";

// W2-18-TODO-DATE-01: assertions below exercise extraction, protected-field adoption and owner readback.
const MAIL = { title: "张总：新版方案", subject: { kind: "feed_item", id: "mail-1" }, received_at: "2026-09-28T09:00:00+08:00",
  text: "小王你好，请周五前发新版方案，预算等小李确认。另外，下周的团建改到周四，大家知悉。" };

type Model = (prompt: PromptCall) => string | Promise<string>;
/** Todo in each partition it is used in (batch 108): its own library and instance; the personal space unless a caller names a project. */
function fixture(t: { after(fn: () => void): void }, model: Model | null, invalidate?: (target?: InvalidateTarget) => void) {
  const home = mkdtempSync(join(tmpdir(), "todo-organize-"));
  const prompts: PromptCall[] = [];
  const deliveries: Array<PluginModelRequest["text_materials"]> = [];
  const partitions = new Map<string, { store: ReturnType<typeof openTodoStore>; service: ActionService }>();
  const open = (project_id: string) => {
    let partition = partitions.get(project_id);
    if (!partition) {
      const store = openTodoStore(home, undefined, project_id), service = new ActionService();
      service.registerProvider({ provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
        definitions: [...todoManifest.actions!], handlers: createTodoActionHandlers({ ...ownPartitionStores(run => run(store)), today: () => TODAY, ...(invalidate ? { ui: { invalidate } } : {}),
          ...(model ? { complete: async (prompt, { output, text_materials }) => {
            const wire = { prompt_id: prompt.prompt_id, data: promptCallData(prompt).text };
            prompts.push(wire); deliveries.push(text_materials);
            assert.ok(output.name);
            const raw = await model(wire);
            try {
              const { value } = checkPrologueLocalStructure(raw, output.schema);
              return { value, text: "" };
            } catch { return { text: raw, json_invalid: true as const }; }
          } } : {}) }) });
      partitions.set(project_id, partition = { store, service });
    }
    return partition;
  };
  t.after(() => { for (const { store } of partitions.values()) store.close(); rmSync(home, { recursive: true, force: true }); });
  const as = (project_id: string, audience: ActionCallContext["audience"] = "user",
    control: Pick<ActionCallContext, "signal" | "on_progress" | "validate_authority"> = {}) =>
    bindActionClient(open(project_id).service, () => ({ ...control, actor_id: audience === "user" ? "web-user" : "assistant", project_id, audience, principal: simulatedPrincipal(audience), permissions: [...TODO_ACTION_PERMISSIONS] }));
  return { as, home, store: open("personal").store, storeOf: (project_id: string) => open(project_id).store, me: as("personal"), agent: as("personal", "agent"),
    inA: as("project-a"), agentA: as("project-a", "agent"), inB: as("project-b"), prompts, deliveries };
}

/** What a model would answer for the example in spec 6.6, plus one invented passage that must not survive. */
const exampleAnswer = (existing?: { id: string; relation: string; changes?: Record<string, unknown> }) => JSON.stringify({
  candidates: [
    { ref: "c1", kind: "request", title: "发送新版方案", why: "张总要求周五前收到", owner: { who: "你", stated: true },
      due: { date: "2026-10-02", time: null, phrase: "周五前", when: { kind: "weekday", weekday: 5, time: null } }, suggested_date: null, topic: "Q4 方案",
      evidence: [{ material: 1, excerpt: "请周五前发新版方案" }], uncertain: ["发给谁没写，推测是张总"], depends_on: ["c2"], existing: existing ?? null },
    { ref: "c2", kind: "waiting", title: "等待小李确认预算", why: "预算要小李确认", owner: { who: "小李", stated: true }, due: { date: null, time: null, phrase: null },
      waiting: { who: "小李", what: "确认预算" }, evidence: [{ material: 1, excerpt: "预算等小李确认" }], uncertain: [], depends_on: [] },
    { ref: "c3", kind: "suggestion", title: "今天催小李确认预算", why: "预算确认影响周五交付", owner: { who: "你", stated: false },
      due: { date: "2026-09-28", time: null, phrase: "今天", when: { kind: "days", offset: 0, time: null } }, evidence: [{ material: 1, excerpt: "预算等小李确认" }], uncertain: [], depends_on: [] },
    { ref: "c4", kind: "request", title: "准备季度汇报", why: "编的", owner: { who: "你", stated: true }, due: { date: null, time: null, phrase: null },
      evidence: [{ material: 1, excerpt: "请在月底前准备季度汇报材料" }], uncertain: [], depends_on: [] },
  ],
  reference_only: [{ summary: "下周团建改到周四（通知）", material: 1 }],
});

test("Todo review clears the inherited deadline time when the date is removed", async t => {
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [{ kind: "request", title: "Review",
    evidence: [{ material: 1, excerpt: "Review Friday at noon" }], due: { phrase: "Friday at noon", when: { kind: "weekday", weekday: 5, time: "12:00" } } }] }));
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ ...MAIL, text: "Review Friday at noon" }] });
  const one = batch.candidates[0]!;
  assert.equal(one.due_time, "12:00");
  const applied = await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: one.candidate_id, action: "add", edits: { due_date: null } }] });
  const { item } = await f.me.invoke(todoActions.get, { id: applied.results[0]!.item_id! });
  assert.deepEqual([item.due_date, item.due_time], [null, null]);
});

test("Todo organizer keeps generated refs distinct from literal ones and contacts whole", async t => {
  const names = ["ask", "ask", "ask#1"];
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: names.map((ref, i) => ({
    ref, kind: "waiting", title: "Contact " + i, depends_on: i ? [] : ["ask#1"],
    waiting: { who: "Lee", what: "Review", address: i === 0 ? "lee@example.org" : "slee@example.org" },
    evidence: [{ material: 1, excerpt: "Review" }],
  })) }));
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "Mail", text: "Review <slee@example.org>" }] });
  const [first, second, third] = batch.candidates;
  assert.deepEqual(batch.candidates.map(c => c.waiting?.address), [null, "slee@example.org", "slee@example.org"]);
  assert.notEqual(first!.candidate_id, third!.candidate_id);
  assert.notEqual(first!.candidate_id, second!.candidate_id);
  assert.deepEqual(first!.depends_on, [third!.candidate_id]);
});

test("Todo organizer cannot cite materials outside the current call", async t => {
  let first = true;
  const f = fixture(t, () => {
    if (!first) return JSON.stringify({ reference_only: [], candidates: [] });
    first = false;
    return JSON.stringify({ reference_only: [{ material: 2, summary: "Wrong source" }], candidates: [{ kind: "request", title: "Verify", evidence: [{ material: 2, excerpt: "Same words" }] }] });
  });
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "First", text: "a".repeat(40_000) }, { title: "Second", text: "Same words" }] });
  assert.equal(f.prompts.length, 2);
  assert.deepEqual(batch.reference_only, []);
  assert.deepEqual(batch.candidates[0]!.evidence, []);
  assert.ok(batch.candidates[0]!.unverified);
});

test("Repeated titles keep only the sourced draft, in either call order, and mixed quotes stay unverified", async t => {
  const materials = [{ title: "First", text: "First ".padEnd(40_000, "a") }, { title: "Second", text: "Second" }];
  for (const material of [1, 2]) {
    let call = 0;
    const f = fixture(t, () => {
      call++;
      return JSON.stringify({ reference_only: [], candidates: [
        { kind: "request", title: "Review", why: "From " + call, evidence: [{ material, excerpt: materials[material - 1]!.title }] },
        { kind: "request", title: "Verify", evidence: [{ material: call, excerpt: "First" }] },
      ] });
    });
    const { batch } = await f.me.invoke(organize.extract, { materials });
    assert.equal(call, 2);
    const [review, verify] = batch.candidates;
    assert.deepEqual([review!.selected, review!.why, review!.evidence.map(item => item.material)], [true, "From " + material, [material]]);
    assert.deepEqual([verify!.selected, verify!.unverified], [false, true]);
  }
});

test("Todo suggestions never replace a title or notes with JSON null, but keep literal text", async t => {
  for (const mode of ["original", "manually edited", "literal"] as const) {
    let answer = "";
    const f = fixture(t, () => answer);
    const { item } = await f.me.invoke(todoActions.create, { title: "Check totals", notes: "Use  June\\nFigures" });
    const prior = mode === "manually edited"
      ? (await f.me.invoke(todoActions.update, { id: item.id, title: "Check expenses", notes: "Keep  this" })).item : item;
    const value = mode === "literal" ? "null" : null;
    const date = "2026-10-02";
    const text = "Check expenses on " + date + (value ? " using the label null" : "");
    answer = JSON.stringify({ reference_only: [], candidates: [{
      kind: "request", title: "Check expenses", owner: { who: "Lee", stated: true }, evidence: [{ material: 1, excerpt: text }],
      existing: { id: prior.id, relation: "update", changes: { title: value, notes: value, planned_date: date } },
    }] });
    const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "Mail", text }] });
    const suggestion = batch.candidates[0]!;
    assert.equal(suggestion.selected, true);
    await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: suggestion.candidate_id, action: "update" }] });
    const saved = (await f.me.invoke(todoActions.get, { id: prior.id })).item;
    assert.deepEqual([saved.title, saved.notes, saved.planned_date], [value ?? prior.title, value ?? prior.notes, date], mode);
    assert.deepEqual(suggestion.existing?.protected, [], mode);
    assert.deepEqual(suggestion.existing?.changes, value ? { title: value, notes: value, planned_date: date } : { planned_date: date }, mode);
  }
});

test("W2-18-TODO-DATE-01: new and existing todos use the same literal date and time despite contradictory model dates", async t => {
  for (const mode of ["new", "existing", "protected", "accepted"] as const) {
    let answer = "";
    const f = fixture(t, () => answer);
    const before = mode === "new" ? null : (await f.agent.invoke(todoActions.create, {
      title: "发送方案", due_date: "2026-10-05", due_time: "18:00",
    })).item;
    if (mode === "protected" || mode === "accepted") await f.me.invoke(todoActions.update, { id: before!.id, due_date: "2026-10-06", due_time: "19:00" });
    const material = { title: "工程约定", text: "请在10月2日上午10点发送方案。", received_at: "2026-09-28T09:00:00+08:00" };
    answer = JSON.stringify({ reference_only: [], candidates: [{ ref: "literal", kind: "request", title: "发送方案", owner: { who: "你", stated: true },
      due: { date: "2030-01-01", time: "22:00", phrase: "10月2日上午10点", when: { kind: "date", year: null, month: 10, day: 2, time: "10:00" } }, evidence: [{ material: 1, excerpt: material.text }],
      existing: before ? { id: before.id, relation: "update", changes: { due_date: "2031-01-01", due_time: "23:00" } } : null }] });
    const { batch } = await f.me.invoke(organize.extract, { materials: [material] });
    const candidate = batch.candidates[0]!;
    assert.deepEqual([candidate.due_date, candidate.due_time], ["2026-10-02", "10:00"], mode);
    if (mode === "existing") assert.deepEqual(candidate.existing?.changes, { due_date: "2026-10-02", due_time: "10:00" });
    if (mode === "protected" || mode === "accepted") {
      assert.deepEqual(candidate.existing?.changes, {});
      assert.deepEqual(candidate.existing?.protected, [{ field: "due_date", value: "2026-10-02" }, { field: "due_time", value: "10:00" }]);
    }
    const applied = await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: candidate.candidate_id,
      action: before ? "update" : "add", ...(mode === "accepted" ? { accept_protected: ["due_date", "due_time"] } : {}) }] });
    const id = before?.id ?? applied.results[0]!.item_id!;
    const readback = await f.me.invoke(todoActions.get, { id }), stored = readback.item;
    if (before) assert.deepEqual(["due_date", "due_time"].map(field => readback.history.items.find(change => Object.hasOwn(change.after, field))?.after[field]), [stored.due_date, stored.due_time], mode);
    else assert.deepEqual(readback.history.items.find(change => change.kind === "create")?.after, { title: "发送方案" });
    assert.deepEqual([stored.due_date, stored.due_time], mode === "protected" ? ["2026-10-06", "19:00"] : ["2026-10-02", "10:00"], mode);
    const reviewed = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch.candidates[0]!;
    assert.equal(reviewed.decision?.item_id, id);
    assert.equal(JSON.stringify(reviewed).includes("2031-01-01"), false);
  }
});

test("W2-18-TODO-DATE-01: a date-only phrase adds no invented clock time; unprotected time is cleared and protected time needs acceptance", async t => {
  for (const protect of [false, true]) {
    let answer = "";
    const f = fixture(t, () => answer);
    const existing = (await f.agent.invoke(todoActions.create, { title: "发送方案", due_date: "2026-10-05", due_time: "18:00" })).item;
    if (protect) await f.me.invoke(todoActions.update, { id: existing.id, due_time: "19:00" });
    answer = JSON.stringify({ reference_only: [], candidates: [{ ref: "date-only", kind: "request", title: "发送方案", owner: { who: "你", stated: true },
      due: { date: "2030-01-01", time: "22:00", phrase: "10月2日", when: { kind: "date", year: null, month: 10, day: 2, time: null } }, evidence: [{ material: 1, excerpt: "请10月2日发方案" }],
      existing: { id: existing.id, relation: "update", changes: { due_date: "2031-01-01", due_time: "23:00" } } }] });
    const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "日期约定", text: "请10月2日发方案", received_at: "2026-09-28T09:00:00+08:00" }] });
    const candidate = batch.candidates[0]!;
    assert.deepEqual([candidate.due_date, candidate.due_time], ["2026-10-02", null]);
    assert.deepEqual(candidate.existing?.changes, protect ? { due_date: "2026-10-02" } : { due_date: "2026-10-02", due_time: null });
    assert.deepEqual(candidate.existing?.protected, protect ? [{ field: "due_time", value: null }] : []);
    await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: candidate.candidate_id, action: "update" }] });
    const stored = (await f.me.invoke(todoActions.get, { id: existing.id })).item;
    assert.deepEqual([stored.due_date, stored.due_time], ["2026-10-02", protect ? "19:00" : null]);
  }
});

test("W2-18-TODO-DATE-01: missing or ambiguous date evidence cannot overwrite an existing deadline", async t => {
  t.after(inChinese()); // the notes on a candidate are Todo's words, read here in Chinese
  for (const phrase of ["周五前", "下次会前", "模型编造的日期"]) {
    let answer = "";
    const f = fixture(t, () => answer);
    const existing = (await f.agent.invoke(todoActions.create, { title: "发送方案", due_date: "2026-10-05", due_time: "18:00" })).item;
    const text = phrase === "模型编造的日期" ? "请发送方案" : `请${phrase}发送方案`;
    answer = JSON.stringify({ reference_only: [], candidates: [{ ref: "uncertain", kind: "request", title: "发送方案", owner: { who: "你", stated: true },
      due: { date: "2030-01-01", time: "22:00", phrase, when: phrase === "周五前" ? { kind: "weekday", weekday: 5, time: null } : null }, evidence: [{ material: 1, excerpt: text }],
      existing: { id: existing.id, relation: "same", changes: { due_date: "2031-01-01", due_time: "23:00" } } }] });
    const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "待核对日期", text, received_at: null }] });
    const candidate = batch.candidates[0]!;
    assert.deepEqual([candidate.due_date, candidate.due_time, candidate.existing?.changes, candidate.existing?.protected], [null, null, {}, []]);
    await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: candidate.candidate_id, action: "merge" }] });
    const stored = (await f.me.invoke(todoActions.get, { id: existing.id })).item;
    assert.deepEqual([stored.due_date, stored.due_time], ["2026-10-05", "18:00"]);
  }
});

test("passages must really be in the material; small spacing and punctuation differences still match", () => {
  assert.equal(passageFound("请周五前发新版方案", MAIL.text), true);
  assert.equal(passageFound("请 周五前 发新版方案。", MAIL.text), true);
  assert.equal(passageFound("请在月底前准备季度汇报材料", MAIL.text), false);
  assert.equal(passageFound("下午核对报表上午提交合同", "上午提交合同，下午核对报表"), false);
});

test("organizing the spec example: BP todo unverified candidates listed and unselected, unstated dates only suggested, relation kept, suggestion unselected, reference listed", async t => {
  t.after(inChinese());
  const f = fixture(t, () => exampleAnswer());
  const { batch } = await f.agent.invoke(organize.extract, { materials: [MAIL], request: "帮我整理这些材料里需要我做的事" });
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(JSON.parse(f.prompts[0]!.data.split("\n")[0]!), { request: "帮我整理这些材料里需要我做的事" });
  assert.deepEqual(givenMaterials(f.prompts[0]!).map(row => row.text), [MAIL.text]);
  assert.equal(f.prompts[0]!.prompt_id, "todo.organize.basic");
  assert.equal(batch.origin, "assistant");
  assert.deepEqual(batch.candidates.map(candidate => [candidate.kind, candidate.title, candidate.selected, candidate.unverified ?? false]), [
    ["request", "发送新版方案", true, false], ["waiting", "等待小李确认预算", true, false], ["suggestion", "今天催小李确认预算", false, false],
    ["request", "准备季度汇报", false, true]], "a passage not found word for word keeps its candidate, marked unverified and not preselected");
  const [send, wait, nudge, invented] = batch.candidates;
  assert.deepEqual(invented!.evidence, [{ material: 1, excerpt: "请在月底前准备季度汇报材料" }], "what the model quoted is shown for the person to check");
  assert.deepEqual([send!.due_date, send!.due_phrase], ["2026-10-02", "周五前"]);
  assert.deepEqual(send!.depends_on, [wait!.candidate_id]);
  assert.equal(nudge!.due_date, null, "原文没写“今天催”，日期只作建议");
  assert.equal(nudge!.suggested_date, "2026-09-28");
  assert.ok(nudge!.uncertain.some(line => line.includes("推测")));
  assert.deepEqual(batch.reference_only, [{ summary: "下周团建改到周四（通知）", material: 1 }]);
  assert.equal(batch.notes.some(note => note.includes("略去")), false, "nothing is left out for lack of a passage");
  assert.equal(batch.materials[0]!.subject?.id, "mail-1");
});

test("applying choices: added with sources and waiting state, linked by dependency, ignored remembered; the same mail again brings nothing back; undo removes it all", async t => {
  t.after(inChinese());
  const f = fixture(t, () => exampleAnswer());
  const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
  const [send, wait, nudge, unverified] = batch.candidates;
  // BP todo unverified: the candidate whose passage was not found word for word is listed too, and decided like the others.
  const applied = await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [
    { candidate_id: send!.candidate_id, action: "add", edits: { planned_date: "2026-10-01" } },
    { candidate_id: wait!.candidate_id, action: "add" },
    { candidate_id: nudge!.candidate_id, action: "ignore", ignore_reason: "不需要" },
    { candidate_id: unverified!.candidate_id, action: "ignore", ignore_reason: "原文没有" },
  ] });
  assert.equal(applied.batch.status, "done");
  const items = (await f.me.invoke(todoActions.list, { view: "all" })).items;
  const sent = items.find(item => item.title === "发送新版方案")!, waiting = items.find(item => item.title === "等待小李确认预算")!;
  assert.deepEqual([sent.due_date, sent.planned_date, sent.status], ["2026-10-02", "2026-10-01", "open"]);
  assert.deepEqual([waiting.status, waiting.waiting?.who], ["waiting", "小李"]);
  assert.equal(sent.sources[0]!.excerpt, "请周五前发新版方案");
  assert.equal(sent.sources[0]!.subject?.id, "mail-1");
  assert.deepEqual(sent.links.map(link => [link.relation, link.subject.id]), [["blocked_by", waiting.id]]);
  await assert.rejects(f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: send!.candidate_id, action: "add" }] }),
    { code: "todo.conflict", text_key: "todo.error.candidate-decided", text_args: { title: send!.title } });

  const again = await f.me.invoke(organize.extract, { materials: [MAIL] });
  assert.deepEqual(again.batch.candidates, [], "处理过和忽略过的不再列出");
  assert.equal(again.batch.title, "", "unnamed batch stores empty title instead of baked locale text");
  assert.deepEqual(again.batch.note_entries, [
    { kind: "ignored_again", count: 2 },
    { kind: "handled_again", count: 2 },
  ]);
  assert.ok(again.batch.notes.includes("已跳过之前忽略的 2 项"));
  assert.ok(again.batch.notes.includes("已跳过待办中已有的 2 项"));

  const undone = await f.me.invoke(todoActions.revert, { batch_id: applied.change_batch_id });
  assert.equal(undone.removed_ids.length, 2);
  assert.equal((await f.me.invoke(todoActions.list, { view: "all" })).items.length, 0);
  const reopened = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch;
  assert.equal(reopened.status, "open", "撤销以后，加入的和忽略的都回到待确认");
  assert.deepEqual(reopened.candidates.map(candidate => candidate.decision?.action ?? null), [null, null, null, null]);
});

test("an existing todo: the same thing merges sources, a hand-edited date stays the person's unless they take the new one, maybe-done completes only when chosen", async t => {
  let answer = "";
  const f = fixture(t, () => answer);
  const existing = (await f.me.invoke(todoActions.create, { title: "发送新版方案", due_date: "2026-10-05" })).item;
  await f.me.invoke(todoActions.update, { id: existing.id, due_date: "2026-10-06" });
  answer = exampleAnswer({ id: existing.id, relation: "update", changes: { due_date: "2026-10-02" } });
  const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
  const send = batch.candidates.find(candidate => candidate.title === "发送新版方案")!;
  assert.equal(send.existing?.relation, "conflict");
  assert.deepEqual(send.existing?.protected, [{ field: "due_date", value: "2026-10-02" }]);
  assert.equal(send.selected, false, "冲突默认不动");
  await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: send.candidate_id, action: "update" }] });
  let item = (await f.me.invoke(todoActions.get, { id: existing.id })).item;
  assert.equal(item.due_date, "2026-10-06", "不选就保留你改过的日期");
  assert.equal(item.sources.length, 2, "补上这封邮件作为来源");

  answer = JSON.stringify({ reference_only: [], candidates: [{ ref: "c1", kind: "request", title: "发送新版方案", why: "张总确认收到", owner: { who: "你", stated: true },
    due: { date: null, phrase: null }, evidence: [{ material: 1, excerpt: "方案已收到，谢谢" }], existing: { id: existing.id, relation: "maybe_done", reason: "张总回信说收到了" } }] });
  const reply = { title: "张总：收到", text: "方案已收到，谢谢。", subject: { kind: "feed_item", id: "mail-2" } };
  const second = (await f.me.invoke(organize.extract, { materials: [reply] })).batch;
  assert.equal(second.candidates[0]!.existing?.relation, "maybe_done");
  assert.equal((await f.me.invoke(todoActions.get, { id: existing.id })).item.status, "open", "疑似完成只是提议");
  await f.me.invoke(organize.apply, { id: second.batch_id, decisions: [{ candidate_id: second.candidates[0]!.candidate_id, action: "complete" }] });
  item = (await f.me.invoke(todoActions.get, { id: existing.id })).item;
  assert.equal(item.status, "done");
});

test("TDF-05 a conflict shows the other changes that accepting it writes, including when the edited date is kept", async t => {
  const script = buildSync({ entryPoints: ["plugins/native/todo/src/browser/review.ts"], bundle: true,
    platform: "browser", format: "iife", globalName: "review", write: false }).outputFiles[0]!.text;
  let answer = "";
  const f = fixture(t, () => answer);
  const notes = "Add  Q4 + Q1";
  for (const relation of ["conflict", "maybe_done"]) {
    const { item } = await f.me.invoke(todoActions.create, { title: "原方案", notes: "Q4" });
    await f.me.invoke(todoActions.update, { id: item.id, due_date: "2026-10-06" });
    answer = JSON.stringify({ reference_only: [], candidates: [{ kind: "request", title: "核对预算", owner: { who: "我", stated: true },
      due: { phrase: "周五前", when: { kind: "weekday", weekday: 5 } }, evidence: [{ material: 1, excerpt: "请周五前发新版方案" }],
      existing: { id: item.id, relation, changes: { notes } } }] });
    const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
    const candidate = batch.candidates[0]!;
    const updates = relation === "conflict";
    assert.equal(candidate.existing?.relation, relation);
    if (updates) assert.equal(candidate.selected, false);
    const displayed: [string, boolean, boolean][] = [];
    let decisions: TodoCandidateDecision[] = [];
    for (const locale of ["zh", "en", "ja"]) {
      const text = pageTextForPacks(locale, ["workbench", "todo"].map(owner => shippedPagePack(owner, locale)));
      const review = runInNewContext(script + "\nreview", { t: { text }, format: { list: { text: (parts: string[]) => parts.join(" ") } },
        document: { createElement: (tag: string) => new MiniElement(tag) } });
      const reviewEl = new MiniElement("div");
      const page = { host: { scope: { signal: new AbortController().signal } }, state: { batches: [batch], closingBatches: new Set(), choices: new Map() }, el: { reviewEl }, settled: (draw: () => void) => draw(),
        dayLabel: (day: string) => day, timeLabel: () => "", renderReview() {} };
      review.installReview(page);
      page.renderReview();
      const option = text("todo.review.protected", { field: text("todo.field.due-date"), value: "2026-10-02" });
      displayed.push([locale, reviewEl.textContent.includes(notes), reviewEl.textContent.includes(option)]);
      review.choiceFor(page, batch, candidate).picked = true;
      decisions = review.keptDecisions(page, batch);
    }
    await f.me.invoke(organize.apply, { id: batch.batch_id, decisions });
    const { item: saved } = await f.me.invoke(todoActions.get, { id: item.id });
    assert.deepEqual([saved.notes, saved.due_date, saved.status], [updates ? notes : "Q4", "2026-10-06", updates ? "open" : "done"]);
    assert.deepEqual(displayed, ["zh", "en", "ja"].map(locale => [locale, updates, updates]));
  }
});

test("a field the person edits after the review was made stays theirs: the review shows it held back, applying takes the material's value only when they choose, and the decided candidate records what was done", async t => {
  const modes = ["untouched", "edited", "edited and taken", "set to the material's value", "merged only"] as const;
  /** What each choice leaves in the decided candidate's record: its relation, the changes written, the fields kept as the person's, and the todo's due date. */
  const recorded = {
    "untouched": ["update", { due_date: "2026-10-02" }, [], "2026-10-02"],
    "edited": ["conflict", {}, [{ field: "due_date", value: "2026-10-02" }], "2026-10-20"],
    "edited and taken": ["update", { due_date: "2026-10-02" }, [], "2026-10-02"],
    "set to the material's value": ["same", {}, [], "2026-10-02"],
    "merged only": ["same", {}, [], "2026-10-05"],
  } as const;
  for (const mode of modes) {
    let answer = "";
    const f = fixture(t, () => answer);
    const existing = (await f.me.invoke(todoActions.create, { title: "发送新版方案", due_date: "2026-10-05" })).item;
    answer = exampleAnswer({ id: existing.id, relation: "update", changes: { due_date: "2026-10-02" } });
    const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
    const send = batch.candidates.find(candidate => candidate.title === "发送新版方案")!;
    assert.deepEqual([send.existing?.relation, send.existing?.changes, send.existing?.protected, send.selected], ["update", { due_date: "2026-10-02" }, [], true], mode);
    if (mode === "edited" || mode === "edited and taken" || mode === "set to the material's value") {
      await f.me.invoke(todoActions.update, { id: existing.id, due_date: mode === "set to the material's value" ? "2026-10-02" : "2026-10-20" });
    }
    const reread = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch.candidates.find(candidate => candidate.candidate_id === send.candidate_id)!;
    if (mode === "edited" || mode === "edited and taken") {
      assert.deepEqual([reread.existing?.relation, reread.existing?.changes, reread.existing?.protected, reread.selected],
        ["conflict", {}, [{ field: "due_date", value: "2026-10-02" }], false], `${mode}: the person's later edit is shown as theirs`);
    } else if (mode === "set to the material's value") {
      assert.deepEqual([reread.existing?.relation, reread.existing?.changes, reread.existing?.protected], ["same", {}, []], "nothing left to ask for");
    }
    // The client that still holds the review as first read sends the same choice either way.
    const applied = await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: send.candidate_id,
      action: mode === "merged only" ? "merge" : "update", ...(mode === "edited and taken" ? { accept_protected: ["due_date"] } : {}) }] });
    const item = (await f.me.invoke(todoActions.get, { id: existing.id })).item;
    const [relation, changes, kept, due] = recorded[mode];
    assert.equal(item.due_date, due, mode);
    // The review of a decided candidate is the record of what was done, not of what the batch once asked for.
    for (const decided of [applied.batch, (await f.me.invoke(organize.get, { id: batch.batch_id })).batch]) {
      const done = decided.candidates.find(candidate => candidate.candidate_id === send.candidate_id)!;
      assert.deepEqual([done.existing?.relation, done.existing?.changes, done.existing?.protected], [relation, changes, kept], `${mode}: the decided candidate records what was applied`);
      assert.equal(done.decision?.item_id, existing.id, mode);
    }
  }
});

async function joinExtraction(f: ReturnType<typeof fixture>, request_id: string, control: Pick<ActionCallContext, "signal" | "validate_authority"> = {}) {
  const waiting = Promise.withResolvers<void>();
  const client = f.as("project-a", "user", { ...control, on_progress: event => { if (event.stage === "waiting") waiting.resolve(); } });
  const result = client.invoke(organize.extract, { materials: [MAIL], request_id });
  await Promise.race([waiting.promise, result.then(() => assert.fail("the original call is still at the model"))]);
  return { result };
}

test("concurrent organizer retries check their own cancellation, permissions and the current saved batch", { timeout: 10_000 }, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const checking = Promise.withResolvers<void>(), checked = Promise.withResolvers<void>();
  const f = fixture(t, async () => { entered.resolve(); await release.promise; return exampleAnswer(); });
  const request_id = "concurrent";
  const first = f.inA.invoke(organize.extract, { materials: [MAIL], request_id });
  await entered.promise;
  const stop = new AbortController();
  const cancelled = await joinExtraction(f, request_id, { signal: stop.signal });
  let revoked = false, recheck = false;
  const denied = await joinExtraction(f, request_id, { validate_authority: () => {
    if (revoked) throw new ActionError("actions.forbidden", "revoked while waiting", { text_key: "" });
  } });
  const retry = await joinExtraction(f, request_id, { validate_authority: async () => {
    if (recheck) { checking.resolve(); await checked.promise; }
  } });
  stop.abort(new ActionError("actions.cancelled", "cancel this retry alone", { text_key: "" }));
  await assert.rejects(cancelled.result, { code: "actions.cancelled" });
  assert.equal(f.prompts.length, 1);
  assert.deepEqual((await f.inA.invoke(organize.list, { status: "all" })).items, []);
  revoked = true;
  recheck = true;
  const refused = assert.rejects(denied.result, { code: "actions.forbidden" });
  release.resolve();
  const original = await first;
  assert.equal(original.replayed, false);
  assert.equal(original.batch.status, "open");
  await Promise.all([refused, checking.promise]);
  const { batch } = await f.inA.invoke(organize.close, { id: original.batch.batch_id });
  checked.resolve();
  const current = await retry.result;
  assert.equal(current.replayed, true);
  assert.equal(current.batch.status, "done");
  assert.deepEqual(current.batch, batch);
  assert.equal(f.prompts.length, 1);
  assert.deepEqual((await f.inA.invoke(organize.list, { status: "all" })).items.map(row => row.batch_id), [batch.batch_id]);
  assert.deepEqual((await f.inA.invoke(todoActions.list, {})).items, []);
});

test("a failed organizer call releases retries without another model call until the person retries", { timeout: 10_000 }, async t => {
  t.after(inChinese());
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let calls = 0;
  const f = fixture(t, async () => {
    if (++calls === 1) { entered.resolve(); await release.promise; throw new Error("first model unavailable"); }
    return exampleAnswer();
  });
  const input = { materials: [MAIL], request_id: "try-again" };
  const first = f.inA.invoke(organize.extract, input);
  await entered.promise;
  const waiting = await joinExtraction(f, input.request_id);
  release.resolve();
  await Promise.all([assert.rejects(first, /first model unavailable/u),
    assert.rejects(waiting.result, { code: "todo.not_found", text_key: "todo.review.result-unavailable" })]);
  assert.equal(calls, 1);
  assert.deepEqual((await f.inA.invoke(organize.list, { status: "all" })).items, []);
  const saved = await f.inA.invoke(organize.extract, input);
  assert.equal(saved.replayed, false);
  const replay = await f.inA.invoke(organize.extract, input);
  assert.equal(replay.replayed, true);
  assert.equal(replay.batch.batch_id, saved.batch.batch_id);
  assert.equal(calls, 2);
});

test("an extract request id belongs to the caller and partition that chose it: another caller reusing it organizes afresh", { timeout: 10_000 }, async t => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let calls = 0;
  const f = fixture(t, async () => {
    if (++calls === 1) { entered.resolve(); await release.promise; }
    return exampleAnswer();
  });
  const blocked = f.inA.invoke(organize.extract, { materials: [MAIL], request_id: "r-shared" });
  await entered.promise;
  const other = await f.inB.invoke(organize.extract, { materials: [MAIL], request_id: "r-shared" });
  assert.equal(other.replayed, false);
  const assistant = await f.agentA.invoke(organize.extract, { materials: [MAIL], request_id: "r-shared" });
  const independent = await Promise.all([1, 2].map(() => f.inA.invoke(organize.extract, { materials: [MAIL] })));
  assert.notEqual(independent[0]!.batch.batch_id, independent[1]!.batch.batch_id);
  release.resolve();
  const mine = await blocked;
  assert.notEqual(other.batch.batch_id, mine.batch.batch_id);
  assert.deepEqual([assistant.replayed, assistant.batch.origin], [false, "assistant"]);
  assert.notEqual(assistant.batch.batch_id, mine.batch.batch_id);
  const retry = await f.inA.invoke(organize.extract, { materials: [MAIL], request_id: "r-shared" });
  assert.deepEqual([retry.replayed, retry.batch.batch_id], [true, mine.batch.batch_id], "the caller's own retry still replays");
  assert.equal(calls, 5);
});

test("a batch saved before request ids were kept per caller holds the raw id: it no longer matches (a retry organizes afresh) and the batch itself still lists, opens and applies", async t => {
  const f = fixture(t, () => exampleAnswer());
  const old = await f.me.invoke(organize.extract, { materials: [MAIL], request_id: "r-before" });
  // How such a row looks in a Home that kept the caller's id as it came.
  f.store.database().run("UPDATE todo_batches SET request_id = ? WHERE batch_id = ?", ["r-before", old.batch.batch_id]);
  assert.deepEqual((await f.me.invoke(organize.list, { status: "all" })).items.map(batch => batch.batch_id), [old.batch.batch_id]);
  assert.equal((await f.me.invoke(organize.get, { id: old.batch.batch_id })).batch.batch_id, old.batch.batch_id);
  const again = await f.me.invoke(organize.extract, { materials: [MAIL], request_id: "r-before" });
  assert.deepEqual([again.replayed, again.batch.batch_id === old.batch.batch_id], [false, false], "an old retry is a new request: it does not dedupe");
  const retry = await f.me.invoke(organize.extract, { materials: [MAIL], request_id: "r-before" });
  assert.deepEqual([retry.replayed, retry.batch.batch_id], [true, again.batch.batch_id], "and from then on it is kept under the caller's key");
  const [send] = old.batch.candidates;
  const applied = await f.me.invoke(organize.apply, { id: old.batch.batch_id, decisions: [{ candidate_id: send!.candidate_id, action: "add" }] });
  assert.equal(applied.results[0]!.action, "added");
});

test("organizing needs a model, replays a request, and keeps a project's batches in that project", async t => {
  t.after(inChinese());
  const none = fixture(t, null);
  const directory = await none.me.discover();
  assert.equal(directory.find(view => view.capability_id === "todo.organize.extract")!.availability.available, false);
  const f = fixture(t, () => exampleAnswer());
  const first = await f.inB.invoke(organize.extract, { materials: [MAIL], request_id: "r-1" });
  const replay = await f.inB.invoke(organize.extract, { materials: [MAIL], request_id: "r-1" });
  assert.equal(replay.replayed, true);
  assert.equal(replay.batch.batch_id, first.batch.batch_id);
  assert.equal(f.prompts.length, 1);
  assert.equal((await f.inB.invoke(organize.list, {})).items.length, 1);
  assert.equal((await f.agentA.invoke(organize.list, {})).items.length, 0);
  await assert.rejects(f.agentA.invoke(organize.get, { id: first.batch.batch_id }), { code: "todo.not_found" });
  const context = await f.inB.invoke(organize.subject, { subject_id: first.batch.batch_id });
  assert.equal(context.open?.id, "batch:" + first.batch.batch_id);
  assert.match(context.content, /\[要你处理\] 发送新版方案/u);
});

test("B2 T3 (Q4): when one part's replies stay unusable or its model call fails, the organized parts are kept and that part's materials are marked to organize again", async t => {
  const materials = [{ title: "甲", text: "甲".repeat(40_000) }, { title: "乙", text: "乙".repeat(40_000) }];
  let calls = 0;
  const f = fixture(t, () => ++calls === 1 ? JSON.stringify({ candidates: [], reference_only: [{ summary: "甲只是参考", material: 1 }] }) : "没有 JSON");
  const { batch } = await f.me.invoke(organize.extract, { materials });
  assert.equal(f.prompts.length, 2, "C12: one call per part; the second part's unusable reply is kept and marked, not paid for again");
  assert.deepEqual(batch.materials.map(material => material.read), ["read", "failed"]);
  assert.deepEqual(batch.materials.map(material => [material.note, material.failure]), [["", null], ["", "other"]],
    "the unorganized material stores why as a code, no wording: the page says it, and that it can be organized again, in the person's language");
  assert.deepEqual(batch.reference_only.map(entry => entry.summary), ["甲只是参考"], "the part that worked is kept");
  // BP todo raw reply kept: the answer that could not be read is kept for the person to read, next to the mark.
  assert.deepEqual(batch.raw_replies, [{ materials: [2], text: "没有 JSON", json_invalid: true }]);
  const wrongShape = JSON.stringify({ candidates: [{ title: "missing the kind" }], reference_only: [] });
  const none = fixture(t, () => wrongShape);
  const unread = (await none.me.invoke(organize.extract, { materials })).batch;
  assert.deepEqual(unread.materials.map(material => material.read), ["failed", "failed"], "no part could be read: every material is marked");
  assert.deepEqual(unread.raw_replies, [{ materials: [1], text: wrongShape, json_invalid: true }, { materials: [2], text: wrongShape, json_invalid: true }], "and every answer is still there to read");
  assert.equal((await none.me.invoke(organize.list, {})).items.length, 1);
  const empty = fixture(t, () => "  ");
  const blank = (await empty.me.invoke(organize.extract, { materials })).batch;
  assert.deepEqual(blank.raw_replies?.map(reply => reply.text), ["  ", "  "]);
  // A model call that fails on a later part (the provider errors or times out) marks that part the same way, without asking again.
  let tries = 0;
  const flaky = fixture(t, () => { if (++tries > 1) throw Object.assign(new Error("provider down"), { code: "actions.connection_required" }); return JSON.stringify({ candidates: [], reference_only: [{ summary: "甲只是参考", material: 1 }] }); });
  const kept = (await flaky.me.invoke(organize.extract, { materials })).batch;
  assert.equal(flaky.prompts.length, 2);
  assert.deepEqual(kept.materials.map(material => material.read), ["read", "failed"]);
  assert.equal(kept.materials[1]!.failure, "other", "a failed connection is neither quota nor permission");
  assert.deepEqual(kept.reference_only.map(entry => entry.summary), ["甲只是参考"]);
  // The page can say why: a used-up model quota and a model the caller may not use are told apart from the rest.
  for (const [kind, failure] of [["rate_limited", "quota"], ["forbidden", "permission"]] as const) {
    let attempts = 0;
    const refused = fixture(t, () => { if (++attempts > 1) throw new ActionError("agent_host.refused", "refused", { text_key: "", kind }); return JSON.stringify({ candidates: [], reference_only: [] }); });
    assert.deepEqual((await refused.me.invoke(organize.extract, { materials })).batch.materials.map(material => material.failure), [null, failure]);
  }
  // Every part failing that way reports the model's own error, with no batch.
  const down = fixture(t, () => { throw Object.assign(new Error("provider down"), { code: "actions.connection_required" }); });
  await assert.rejects(down.me.invoke(organize.extract, { materials }), { code: "actions.connection_required" });
  assert.equal((await down.me.invoke(organize.list, {})).items.length, 0);
});

test("125-5 one part of an answer that does not fit costs that part only: a number written as text, an empty wait, and two candidates under one ref", async t => {
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [
    { ref: "1", kind: "request", title: "发送新版方案", owner: { who: "你", stated: true }, due: { date: "2026-10-02", time: "", phrase: "周五前", when: { kind: "weekday", weekday: "5", offset: "", day: null } }, existing: {}, evidence: [{ material: 1, excerpt: "请周五前发新版方案" }] },
    { ref: "1", kind: "waiting", title: "等待小李确认预算", owner: { who: "小李", stated: true }, waiting: {}, due: {}, evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
    { ref: "c3", kind: "suggestion", title: "催小李", depends_on: ["1"], evidence: [{ material: 1, excerpt: "预算等小李确认" }] },
  ] }));
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "张总来信", text: "请周五前发新版方案，预算等小李确认。", received_at: "2026-09-30T09:00:00+08:00" }] });
  assert.deepEqual([batch.raw_replies ?? [], batch.candidates.map(one => [one.title, one.waiting?.who ?? null, one.due_date, one.depends_on])],
    [[], [["发送新版方案", null, "2026-10-02", []], ["等待小李确认预算", "小李", null, []], ["催小李", null, null, []]]], "nothing says which of the two the third waits for");
});

test("125-5 a date that was said and cannot be read is told, never passed over: no day and hour of the reader's own, and an update stays one", async t => {
  const text = "投标书今天下午三点半前交。合同改到周五下午三点。海报计划改到下周。", received_at = "2026-09-30T09:00:00+08:00", stated = { who: "你", stated: true };
  let id = "";
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [
    { ref: "c1", kind: "request", title: "交投标书", owner: stated, due: { phrase: "今天下午三点半前", date: "9/30", when: { kind: "days" } }, evidence: [{ material: 1, excerpt: "投标书今天下午三点半前交" }] },
    { ref: "c2", kind: "request", title: "改合同", owner: stated, due: { phrase: "周五下午三点", date: "2026-10-02", when: { kind: "weekday", weekday: 5, time: "下午三点" } }, evidence: [{ material: 1, excerpt: "合同改到周五下午三点" }], existing: { id, relation: "update", changes: { planned_date: "" } } },
  ] }));
  id = (await f.agent.invoke(todoActions.create, { title: "改合同", due_date: "2026-10-01", due_time: "10:00" })).item.id;
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "周会", text, received_at }] });
  assert.deepEqual(batch.candidates.map(one => [one.title, one.due_date, one.due_time, one.suggested_date, one.uncertain.length, one.existing?.changes ?? null]),
    [["交投标书", null, null, null, 1, null], ["改合同", null, null, "2026-10-02", 1, {}]], "each says which words it could not read, and the ten o'clock it had stays");
});

test("125-5 the hour is read as models write it, and a to-do the model points at is that to-do, whatever it leaves out about it", async t => {
  let id = "";
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [
    { ref: "c1", kind: "request", title: "改合同", owner: { who: "你", stated: true }, due: { phrase: "周五下午三点", when: { kind: "weekday", weekday: 5, time: "15:00:00" } }, evidence: [{ material: 1, excerpt: "合同改到周五下午三点" }], existing: { id } },
    { ref: "c2", kind: "waiting", title: "等王磊的报价", owner: { who: "王磊", stated: true }, waiting: { who: "", what: "报价" }, evidence: [{ material: 1, excerpt: "王磊的报价还没来" }] },
    { ref: "c3", kind: "waiting", title: "等李宁盖章", owner: { who: "你", stated: true }, waiting: { who: "李宁" }, evidence: [{ material: 1, excerpt: "等李宁盖章" }] },
  ] }));
  id = (await f.agent.invoke(todoActions.create, { title: "改合同", due_date: "2026-10-01", due_time: "10:00" })).item.id;
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "周会", text: "合同改到周五下午三点。王磊的报价还没来。等李宁盖章。", received_at: "2026-09-30T09:00:00+08:00" }] });
  const [contract, ...waits] = batch.candidates;
  assert.deepEqual([contract!.existing?.item_id, contract!.existing?.relation, contract!.existing?.changes], [id, "update", { due_date: "2026-10-02", due_time: "15:00" }], "not a second one beside it");
  assert.deepEqual(waits.map(one => [one.waiting?.who, one.waiting?.what]), [["王磊", "报价"], ["李宁", "等李宁盖章"]]);
});

test("one long material keeps the candidates from its successful part when the next call fails", async t => {
  let calls = 0;
  const f = fixture(t, () => {
    if (++calls === 1) return exampleAnswer();
    throw new ActionError("agent_host.refused", "quota", { text_key: "", kind: "rate_limited" });
  });
  const material = { ...MAIL, text: MAIL.text + "附".repeat(40_000) };
  const { batch } = await f.me.invoke(organize.extract, { materials: [material] });
  const saved = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch;
  assert.equal(calls, 2);
  assert.deepEqual(saved.materials.map(m => [m.read, m.failure]), [["truncated", "quota"]]);
  assert.equal(saved.truncated, undefined, "partial material coverage is not a model output limit");
  assert.equal(saved.candidates[0]!.title, "发送新版方案");
  assert.deepEqual(saved.candidates[0]!.evidence, [{ material: 1, excerpt: "请周五前发新版方案" }]);
});

test("organizing keeps a prose-wrapped answer whole in the saved review batch", async t => {
  const raw = `  Before the list.\n${exampleAnswer()}\nAfter the list.  `;
  const f = fixture(t, () => raw);
  const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
  const saved = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch;
  assert.deepEqual(saved.candidates, []);
  assert.deepEqual(saved.raw_replies, [{ materials: [1], text: raw, json_invalid: true }]);
  assert.equal(saved.materials[0]?.read, "failed");
});

test("the model's reading of a date phrase is counted against when the material was written; its ambiguity note is kept as a suggestion", async t => {
  t.after(inChinese()); // Monday starts the week, so Sunday Sep 27 belongs to the preceding week.
  const { readDueWhen, todoDateExpression } = await import("@molis-ai/molis-work-plugin-todo");
  const when = (value: Record<string, unknown>) => todoDateExpression({ time: null, ambiguity: null, ...value })!;
  const monday = "2026-09-28T09:12:00+08:00", sunday = "2026-09-27T16:00:00+08:00";
  assert.deepEqual(readDueWhen("周四上午10点", when({ kind: "weekday", weekday: 4, time: "10:00" }), monday, "2026-09-28"), { date: "2026-10-01", time: "10:00", ambiguous: null });
  assert.deepEqual(readDueWhen("today before I leave", when({ kind: "days", offset: 0 }), monday, "2026-09-28"), { date: "2026-09-28", time: null, ambiguous: null });
  assert.equal(readDueWhen("今天下班前", when({ kind: "days", offset: 0 }), "2026-09-28T10:05:00+08:00", "2026-09-28")?.date, "2026-09-28", "按写信人的当地日期读，不换算到本机时区");
  // "下周一" said on a Sunday: the model says which day it described and what else it could be; that note decides, not a word list.
  const ambiguity = "Could also mean 10/5.";
  const nextMonday = readDueWhen("来週の月曜まで", when({ kind: "week", offset: 1, weekday: 1, ambiguity }), sunday, "2026-09-28")!;
  assert.deepEqual([nextMonday.date, nextMonday.ambiguous], ["2026-09-28", ambiguity]);
  assert.equal(readDueWhen("下周一前", when({ kind: "week", offset: 1, weekday: 1 }), sunday, "2026-09-28")!.ambiguous, null, "no note from the model, no ambiguity invented");
  assert.ok(readDueWhen("周五前", when({ kind: "weekday", weekday: 5 }), null, "2026-09-28")!.ambiguous, "a relative day with no material time to count from is not a due date");
  assert.deepEqual(readDueWhen("10月2日", when({ kind: "date", year: null, month: 10, day: 2 }), null, "2026-09-28"), { date: "2026-10-02", time: null, ambiguous: null });
  assert.equal(readDueWhen("2月30日", when({ kind: "date", year: null, month: 2, day: 30 }), monday, "2026-09-28"), null);
});

test("weekday numbers stay fixed while the active calendar sets the start of week zero", async () => {
  const { readDueWhen, todoDateExpression } = await import("@molis-ai/molis-work-plugin-todo");
  const monday = todoDateExpression({ kind: "week", offset: 1, weekday: 1, time: null, ambiguity: null })!;
  for (const [locale, date] of [["zh", "2026-09-28"], ["en", "2026-10-05"], ["ja", "2026-10-05"]] as const) {
    withPagePacks(locale, [shippedPagePack("todo", locale)], () => {
      const due = readDueWhen("Next Monday", monday, "2026-09-27T16:00:00-08:00", "2026-09-28");
      assert.equal(due?.date, date, locale);
    });
  }
});

test("a due phrase the model reads with two fair meanings becomes a suggestion with the model's note, in its own words", async t => {
  t.after(installTextForTest({ locale: "en-US", packs: [shippedPagePack("todo", "en")] }));
  const ambiguity = "Written on a Sunday: may mean Sep 28 or Oct 5.";
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [{ ref: "c1", kind: "request", title: "Send the deck", owner: { who: "你", stated: true },
    due: { date: "2026-09-28", phrase: "by next Monday", when: { kind: "week", offset: 1, weekday: 1, time: null }, ambiguity },
    evidence: [{ material: 1, excerpt: "Please send the deck by next Monday." }] }] }));
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "Mail", text: "Please send the deck by next Monday.", received_at: "2026-09-27T16:00:00+08:00" }] });
  const candidate = batch.candidates[0]!;
  // In a Sunday-first calendar Sep 28 is still this week. Count from the phrase even when the model gave that date.
  assert.deepEqual([candidate.due_date, candidate.suggested_date], [null, "2026-10-05"]);
  assert.ok(candidate.uncertain.includes(ambiguity));
});

test("a stated due date that differs from an existing todo is an update, or a conflict when the person set that date, even if the model says same", async t => {
  let answer = "";
  const f = fixture(t, () => answer);
  const mine = (await f.me.invoke(todoActions.create, { title: "发送新版方案", due_date: "2026-10-05" })).item;
  await f.me.invoke(todoActions.update, { id: mine.id, due_date: "2026-10-06" });
  const theirs = (await f.agent.invoke(todoActions.create, { title: "等待小李确认预算", due_date: "2026-10-09" })).item;
  answer = JSON.stringify({ reference_only: [], candidates: [
    { ref: "c1", kind: "request", title: "发送新版方案", owner: { who: "你", stated: true }, due: { date: "2026-10-02", phrase: "周五前", when: { kind: "weekday", weekday: 5, time: null } }, evidence: [{ material: 1, excerpt: "请周五前发新版方案" }], existing: { id: mine.id, relation: "same" } },
    { ref: "c2", kind: "waiting", title: "等待小李确认预算", owner: { who: "小李", stated: true }, due: { date: "2026-10-02", phrase: "周五前", when: { kind: "weekday", weekday: 5, time: null } }, evidence: [{ material: 1, excerpt: "预算等小李确认" }], existing: { id: theirs.id, relation: "same" } },
  ] });
  const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
  assert.deepEqual(batch.candidates.map(candidate => [candidate.existing?.relation, candidate.existing?.changes, candidate.existing?.protected]), [
    ["conflict", {}, [{ field: "due_date", value: "2026-10-02" }]],
    ["update", { due_date: "2026-10-02" }, []],
  ]);
});

test("two candidates about the same existing todo become one: the one that says what changes, with both passages", async t => {
  let answer = "";
  const f = fixture(t, () => answer);
  const mine = (await f.me.invoke(todoActions.create, { title: "发送新版方案", due_date: "2026-10-05" })).item;
  answer = JSON.stringify({ reference_only: [], candidates: [
    { ref: "c1", kind: "suggestion", title: "把发送新版方案的截止日期改到周五", owner: { who: "你", stated: false }, due: { date: null, phrase: null }, evidence: [{ material: 1, excerpt: "请周五前发新版方案" }], existing: { id: mine.id, relation: "same" } },
    { ref: "c2", kind: "request", title: "发送新版方案", owner: { who: "你", stated: true }, due: { date: "2026-10-02", phrase: "周五前", when: { kind: "weekday", weekday: 5, time: null } }, evidence: [{ material: 1, excerpt: "预算等小李确认" }], existing: { id: mine.id, relation: "update", changes: { due_date: "2026-10-02" } } },
    { ref: "c3", kind: "waiting", title: "等待小李确认预算", owner: { who: "小李", stated: true }, due: { date: null, phrase: null }, evidence: [{ material: 1, excerpt: "预算等小李确认" }], depends_on: ["c1"] },
  ] });
  const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
  const about = batch.candidates.filter(candidate => candidate.existing?.item_id === mine.id);
  assert.equal(about.length, 1, "同一件已有待办只留一项");
  assert.deepEqual([about[0]!.title, about[0]!.existing!.relation, about[0]!.existing!.changes], ["发送新版方案", "update", { due_date: "2026-10-02" }]);
  assert.deepEqual(about[0]!.evidence.map(entry => entry.excerpt).sort(), ["请周五前发新版方案", "预算等小李确认"]);
  assert.equal(batch.candidates.length, 2);
  assert.deepEqual(batch.candidates[1]!.depends_on, [about[0]!.candidate_id]);
  await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: about[0]!.candidate_id, action: "ignore" }] });
  const again = (await f.me.invoke(organize.extract, { materials: [MAIL] })).batch;
  assert.deepEqual(again.note_entries, [{ kind: "ignored_again", count: 1 }]);
  assert.deepEqual(again.candidates.map(c => [c.title, c.depends_on]), [["等待小李确认预算", []]]);
});

test("same title, different to-dos: each gets its own evidence and ignore decision", async t => {
  const title = "确认预算", both = "等小李和小张确认预算", lines = ["门店确认预算", "总部确认预算", both];
  const materials = [{ ...MAIL, text: lines.join("\n") }];
  const ids: string[] = [];
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [...lines, both].map((excerpt, i) => ({
    title, evidence: [{ material: 1, excerpt }], ...(i < 2 ? { kind: "request", existing: { id: ids[i], relation: "same" } }
      : { kind: "waiting", waiting: { who: i === 2 ? "小李" : "小张", what: title } }),
  })) }));
  for (const notes of ["门店", "总部"]) ids.push((await f.me.invoke(todoActions.create, { title, notes })).item.id);
  const read = async () => (await f.me.invoke(organize.extract, { materials })).batch;
  const batch = await read();
  assert.deepEqual(batch.candidates.map(c => c.existing?.item_id ?? c.waiting?.who), [...ids, "小李", "小张"]);
  const [first, second, li] = batch.candidates;
  const { results } = await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [
    { candidate_id: first!.candidate_id, action: "merge" }, { candidate_id: second!.candidate_id, action: "ignore" },
    { candidate_id: li!.candidate_id, action: "add" },
  ] });
  for (const id of ids) assert.deepEqual((await f.me.invoke(todoActions.get, { id })).item.sources.map(s => s.excerpt), id === ids[0] ? ["", lines[0]] : [""]);
  assert.equal((await f.me.invoke(todoActions.get, { id: results[2]!.item_id! })).item.waiting?.who, "小李");
  for (const id of [ids[0]!, results[2]!.item_id!]) {
    await f.me.invoke(todoActions.status, { id, status: "done" });
    await f.me.invoke(todoActions.archive, { id, archived: true });
  }
  assert.deepEqual((await read()).candidates.map(c => c.waiting?.who), ["小张"]);
});

test("relative dates use the quoted message, and identical quotes on different days need confirmation", async t => {
  t.after(inChinese());
  const excerpt = "明天交报价", second = "[2026-09-29 09:40] 小李：明天交报价。";
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [{ ref: "price", kind: "commitment", title: "交报价",
    owner: { who: "小李", stated: true }, due: { phrase: "明天", when: { kind: "days", offset: 1 }, date: "2026-10-01" },
    evidence: [{ material: 1, excerpt }] }] }));
  const extract = async (text: string) => (await f.me.invoke(organize.extract, { materials: [{ title: "群聊", text, received_at: null }] })).batch.candidates[0]!;
  for (const text of [
    second,
    "[2026-09-27 11:20] 小王：明天发周报。\n" + second,
    second + "\n[2026-09-30 11:20] 小王：明天发周报。",
    "[2026-09-29 09:40] 小李：按 2026-09-18 的单价，明天交报价。",
  ]) {
    const row = await extract(text);
    assert.deepEqual([row.evidence[0]!.excerpt, row.due_date, row.uncertain], [excerpt, "2026-09-30", []]);
  }
  const repeated = await extract("[2026-09-27 09:40] 小李：明天交报价。\n" + second);
  assert.deepEqual([repeated.evidence[0]!.excerpt, repeated.due_date, repeated.due_time], [excerpt, null, null]);
  assert.ok(repeated.uncertain.length > 0);
});

test("only dated quotes about the deadline conflict across materials, and a wait still starts on its earliest request", async t => {
  t.after(inChinese());
  const excerpt = "明天交报价";
  let other = "先核对含税价";
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [{ ref: "price", kind: "waiting", title: "等报价",
    owner: { who: "小李", stated: true }, due: { phrase: "明天", when: { kind: "days", offset: 1 } },
    evidence: [{ material: 1, excerpt }, { material: 2, excerpt: other }] }] }));
  const read = async (text: string) => (await f.me.invoke(organize.extract, { materials: [
    { title: "群聊", text: "[2026-09-29 09:40] 小李：明天交报价。" }, { title: "邮件", text },
  ] })).batch.candidates[0]!;
  const only = await read("[2026-09-27 11:20] 小王：明天发周报。先核对含税价。");
  assert.deepEqual([only.due_phrase, only.due_date, only.uncertain], ["明天", "2026-09-30", []]);
  other = excerpt;
  const both = await read("[2026-09-27 11:20] 小李：明天交报价。\n[2026-09-28 10:00] 小李：明天交报价。");
  assert.deepEqual([both.due_phrase, both.due_date, both.waiting?.since], ["明天", null, "2026-09-27"]);
  assert.ok(both.uncertain.length > 0);
});

test("a wait starts on the quoted message's day, including when the quote starts with its timestamp", async t => {
  t.after(inChinese());
  const message = "[2026-09-27 09:40] 小李：明天交报价。";
  const plain = "2026-09-27 09:40 小李：明天交报价。";
  const withDeadline = "[2026-09-27 09:40] 小李：2026-09-28 交报价。";
  for (const [text, excerpt] of [
    [message, message],
    [plain, plain],
    ["[2026-09-22 10:15] 小王：会议结束。\n" + message, message],
    [withDeadline, withDeadline],
    [withDeadline, "2026-09-28 交报价。"],
    [withDeadline, "交报价。"],
  ] as const) {
    const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [{ ref: "price", kind: "waiting", title: "等报价",
      owner: { who: "小李", stated: true }, evidence: [{ material: 1, excerpt }] }] }));
    const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "群聊", text, received_at: null }] });
    const candidate = batch.candidates[0]!;
    const applied = await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: candidate.candidate_id, action: "add" }] });
    const { item } = await f.me.invoke(todoActions.get, { id: applied.results[0]!.item_id! });
    assert.deepEqual([candidate.waiting?.since, item.waiting?.since], ["2026-09-27", "2026-09-27"], text);
  }
});

test("the time a phrase was written comes from the material itself: the chat line's stamp, the mail header, the date at the top", async () => {
  const { phraseWrittenAt } = await import("@molis-ai/molis-work-plugin-todo");
  const received_at = "2026-10-05T10:00:00+08:00";
  assert.equal(phraseWrittenAt({ text: "上次盘点于 2026-09-01 完成。明天提交汇总", received_at }, "明天"), received_at);
  const chat = "[2026-09-27 22:10] 阿杰: 收到\n[2026-09-28 09:40] 小王: 好的，我今天下班前把会议纪要发群里。";
  assert.equal(phraseWrittenAt({ text: chat, received_at: null }, "今天下班前"), "2026-09-28T09:40");
  assert.equal(phraseWrittenAt({ text: "Q4 规划会纪要（2026年9月27日）\n小王下周三前整理竞品对比。", received_at: null }, "下周三前"), "2026-09-27T12:00");
  assert.equal(phraseWrittenAt({ text: "请周五前发方案。", received_at: "2026-09-28T09:00:00+08:00" }, "周五前"), "2026-09-28T09:00:00+08:00");
  assert.equal(phraseWrittenAt({ text: "请周五前发方案。", received_at: null }, "周五前"), null);
});

test("a phrase no rule can read (“这周”) never becomes a due date on the model's word", async t => {
  t.after(inChinese());
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [{ ref: "c1", kind: "waiting", title: "等阿杰给报价", owner: { who: "阿杰", stated: true },
    due: { date: "2026-09-28", phrase: "这周" }, evidence: [{ material: 1, excerpt: "报价我这周搞定" }] }] }));
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "群聊", text: "[2026-09-28 09:41] 阿杰: 报价我这周搞定" }] });
  assert.deepEqual([batch.candidates[0]!.due_date, batch.candidates[0]!.suggested_date], [null, "2026-09-28"]);
  assert.ok(batch.candidates[0]!.uncertain.some(line => line.includes("只是估计")));
});

test("RAC-1677: organizing preserves full AI candidate titles past 200 characters and tells titles apart by their first 120 whole characters", async t => {
  // Decision 70: candidate titles are never silently truncated at 200 characters; adopting them (and linking dependent todos) keeps the full title.
  const wide = (count: number) => "🟢".repeat(count);
  const name = "a" + wide(119), source = "a" + wide(199), twin = "b".repeat(119), longTitle = "a" + wide(250);
  const passage = [{ material: 1, excerpt: "请周五前发新版方案" }];
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [
    { ref: "long", kind: "request", title: longTitle, evidence: passage },
    { ref: "one", kind: "request", title: twin + "\u{20000}", evidence: passage, depends_on: ["long"] },
    { ref: "two", kind: "request", title: twin + "\u{20001}", evidence: passage },
  ] }));
  const { batch } = await f.me.invoke(organize.extract, { title: name, materials: [{ title: source, text: MAIL.text }] });
  assert.equal(batch.title, name, "the batch keeps its 120-character name whole");
  assert.equal(batch.materials[0]!.title, source, "a material keeps its 200-character name whole");
  assert.equal(batch.candidates[0]!.title, longTitle, "a candidate's title past 200 characters is kept whole without truncation");
  assert.deepEqual(batch.candidates.slice(1).map(candidate => candidate.title), [twin + "\u{20000}", twin + "\u{20001}"],
    "two titles that differ in their 120th character stay two candidates");
  const applied = await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [
    { candidate_id: batch.candidates[0]!.candidate_id, action: "add" },
    { candidate_id: batch.candidates[1]!.candidate_id, action: "add" },
  ] });
  const adopted = (await f.me.invoke(todoActions.get, { id: applied.results[0]!.item_id! })).item;
  const dependent = (await f.me.invoke(todoActions.get, { id: applied.results[1]!.item_id! })).item;
  assert.equal(adopted.title, longTitle, "adopted todo keeps the full >200-character title");
  assert.equal(dependent.links[0]!.title, longTitle, "dependency link carries the full >200-character target title");
});

test("RAC-1678: adopting a candidate keeps its whole why as the source's reason, and ignoring one keeps the person's whole reason", async t => {
  // Exercise the former limits with a non-BMP character that uses two UTF-16 units.
  const wide = (count: number) => "🟢".repeat(count);
  const why = "a" + wide(499), reason = "a" + wide(99);
  const passage = [{ material: 1, excerpt: "请周五前发新版方案" }];
  const f = fixture(t, () => JSON.stringify({ reference_only: [], candidates: [
    { ref: "add", kind: "request", title: "发送新版方案", why, evidence: passage },
    { ref: "skip", kind: "request", title: "准备季度汇报", why: "顺带一提", evidence: passage },
  ] }));
  const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
  const [added, skipped] = batch.candidates;
  const applied = await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [
    { candidate_id: added!.candidate_id, action: "add" }, { candidate_id: skipped!.candidate_id, action: "ignore", ignore_reason: reason }] });
  const { item } = await f.me.invoke(todoActions.get, { id: applied.results[0]!.item_id! });
  assert.deepEqual(item.sources.map(source => source.reason), [why], "the added todo's source keeps the 500-character why as its reason");
  const reviewed = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch.candidates[1]!;
  assert.equal(reviewed.decision?.reason, reason, "the ignored candidate keeps its 100-character reason whole");
});

// T-222: organizing shares the materials of one request among model calls by counting each in whole characters, as it reads them. A 🟢 is one
// character but two UTF-16 units; a family of three people joined by zero-width joiners is five characters (code points) and eight units.
/** What the model was given in one call, read back from the one JSON line between BEGIN_ and END_ in the prompt's data (RAC-1698 and T-222 read the
 * same line; `other` is that text without its 🟢, which RAC-1698 alone checks). */
const givenMaterials = (prompt: PromptCall) => {
  const lines = prompt.data.split("\n");
  const { materials } = JSON.parse(lines[lines.findIndex(line => line.startsWith("BEGIN_MATERIALS_")) + 1]!) as { materials: { material: number; text: string; piece?: string }[] };
  return materials.map(entry => ({ material: entry.material, characters: [...entry.text].length, units: entry.text.length,
    other: [...entry.text].filter(character => character !== "🟢").join(""), text: entry.text, piece: entry.piece ?? null }));
};

test("RAC-1698: organizing reads every character of a long material: it goes in pieces, one call each, that join back into the material, with no half character (decision 91)", async t => {
  // One 🟢 is one character but two UTF-16 units. The first material is "a" and 60000 of them, longer than one call; the second fits one call.
  const long = { title: "六万零一个字的材料", text: "a" + "🟢".repeat(60_000) }, whole = { title: "四万个字的材料", text: "🟢".repeat(40_000) };
  const f = fixture(t, () => JSON.stringify({ candidates: [], reference_only: [] }));
  const { batch } = await f.me.invoke(organize.extract, { materials: [long, whole] });
  const calls = f.prompts.map(givenMaterials);
  assert.deepEqual(calls.map(call => call.map(entry => [entry.material, entry.piece])), [[[1, "1/2"]], [[1, "2/2"]], [[2, null]]], "the long material is two pieces, the other goes whole");
  assert.equal(calls[0]![0]!.text + calls[1]![0]!.text, long.text, "the pieces joined are the whole material");
  assert.ok(calls.flat().every(entry => entry.units === [...entry.text].join("").length && !/[\uD800-\uDBFF]$/u.test(entry.text)), "no piece ends in half a character");
  assert.equal(calls[2]![0]!.text, whole.text);
  assert.deepEqual(batch.materials.map(material => material.read), ["read", "read"], "both were read whole");
});

test("A split material cannot verify an unseen passage, date or address when its other piece failed", async t => {
  const quote = "Get confirmation from Lee", address = "lee@example.org";
  const f = fixture(t, wire => {
    const [piece] = givenMaterials(wire);
    if (piece!.piece === "2/2") throw new Error("unavailable");
    return JSON.stringify({ reference_only: [], candidates: [
      { kind: "request", title: "Get confirmation", evidence: [{ material: 1, excerpt: quote }] },
      { kind: "waiting", title: "Review numbers", evidence: [{ material: 1, excerpt: "Review numbers" }],
        waiting: { who: "Lee", what: "Review", address }, due: { date: "2026-09-29", phrase: "tomorrow", when: { kind: "days", offset: 1 } } },
    ] });
  });
  const text = "Review numbers ".padEnd(40_000, "a") + " " + quote + " tomorrow <" + address + ">";
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "Mail", text, received_at: MAIL.received_at }] });
  assert.deepEqual(f.prompts.map(prompt => givenMaterials(prompt)[0]!.text.includes(quote)), [false, true]);
  assert.equal(batch.materials[0]!.read, "truncated");
  const [unseen, seen] = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch.candidates;
  assert.deepEqual([unseen!.selected, unseen!.unverified, unseen!.evidence], [false, true, [{ material: 1, excerpt: quote }]]);
  assert.deepEqual([seen!.selected, seen!.due_date, seen!.suggested_date, seen!.waiting?.address], [true, null, "2026-09-29", null]);
  const applied = await f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id: seen!.candidate_id, action: "add" }] });
  const { item } = await f.me.invoke(todoActions.get, { id: applied.results[0]!.item_id! });
  assert.deepEqual([item.due_date, item.due_time, item.waiting?.contact], [null, null, null]);
});

test("A split material dates the quote in this piece, including a leading stamp before the cut", async t => {
  const quote = "Review tomorrow";
  const line = "[2026-09-21 09:00] " + quote + "\n[2026-09-27 11:00] ";
  // The first call receives an earlier copy of the quote, and the beginning of the second message.
  const text = line + "🟢".repeat(40_000 - line.length) + quote;
  for (const received_at of [null, "2026-09-25T17:00:00+02:00"]) {
    const f = fixture(t, wire => JSON.stringify({ reference_only: [], candidates: givenMaterials(wire)[0]!.piece === "1/2" ? [] : [
      { kind: "waiting", title: "Review", evidence: [{ material: 1, excerpt: quote }],
        due: { phrase: "tomorrow", when: { kind: "days", offset: 1 } } },
    ] }));
    const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "Chat", text, received_at }] });
    assert.equal(givenMaterials(f.prompts[1]!)[0]!.text, quote);
    const candidate = batch.candidates[0]!;
    assert.deepEqual([candidate.selected, candidate.waiting?.since, candidate.due_date],
      received_at ? [true, "2026-09-25", "2026-09-26"] : [true, "2026-09-27", "2026-09-28"]);
  }
});

test("A split material never treats the cut as a mailbox boundary", async t => {
  const address = "lee@example.org";
  const left = "Review ".padEnd(40_000 - address.length, " ") + address;
  for (const [text, part] of [[left + ".com", "1/2"], ["s".repeat(40_000) + address + " Review", "2/2"]] as const) {
    const f = fixture(t, wire => JSON.stringify({ reference_only: [], candidates: givenMaterials(wire)[0]!.piece !== part ? [] : [
      { kind: "waiting", title: "Review", evidence: [{ material: 1, excerpt: "Review" }], waiting: { who: "Lee", what: "Review", address } },
    ] }));
    const { batch } = await f.me.invoke(organize.extract, { materials: [{ title: "Mail", text }] });
    assert.equal(batch.candidates[0]!.waiting?.address, null);
  }
});

test("an earlier piece cannot back a later call, even when both succeed and the material number is unchanged", async t => {
  const first = "Request approval <lee@example.org>", second = "Review tomorrow <chen@example.org>";
  const text = first + "🟢".repeat(30_000) + "\n" + second.repeat(400);
  const f = fixture(t, wire => JSON.stringify({ reference_only: [], candidates: givenMaterials(wire)[0]!.piece !== "2/2" ? [] : [
    { kind: "request", title: "Approval", evidence: [{ material: 2, excerpt: first }] },
    { kind: "waiting", title: "Review", evidence: [{ material: 2, excerpt: "Review tomorrow" }],
      waiting: { who: "Chen", what: "Review", address: "chen@example.org" }, due: { phrase: "tomorrow", when: { kind: "days", offset: 1 } } },
  ] }));
  const { batch } = await f.me.invoke(organize.extract, { materials: [
    { title: "Other", text: first, read: "failed" }, { title: "Mail", text, received_at: MAIL.received_at },
  ] });
  assert.deepEqual(f.prompts.map(wire => givenMaterials(wire)[0]!.material), [2, 2]);
  assert.equal(givenMaterials(f.prompts[1]!)[0]!.text, second.repeat(400));
  const [unseen, seen] = batch.candidates;
  assert.deepEqual([unseen!.selected, unseen!.unverified], [false, true]);
  assert.deepEqual([seen!.selected, seen!.evidence[0]!.material, seen!.due_date, seen!.waiting?.address], [true, 2, "2026-09-29", "chen@example.org"]);
});

test("a long material with line breaks is split after a line break, and nothing is lost", () => {
  const lines = Array.from({ length: 3000 }, (_, index) => `第 ${index} 行：请周五前回复 🟢`);
  const text = lines.join("\n");
  const parts = organizeParts([ofText(text)]);
  assert.ok(parts.length > 1, "it is longer than one call");
  assert.equal(parts.map(part => part[0]!.text).join(""), text, "the pieces joined are the material");
  assert.ok(parts.slice(0, -1).every(part => part[0]!.text.endsWith("\n")), "each piece but the last ends at a line break");
});

const ofText = (text: string, extra: { title?: string; read?: "failed" } = {}) => ({ title: extra.title ?? "材料", text, ...(extra.read ? { read: extra.read } : {}) });
const emoji = (count: number) => ofText("🟢".repeat(count));
const plain = (count: number, character = "x") => ofText(character.repeat(count));
const family = (count: number) => ofText("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}".repeat(count));
const nothing = () => JSON.stringify({ candidates: [], reference_only: [] });

const indexes = (parts: ReturnType<typeof organizeParts>) => parts.map(part => part.map(piece => piece.index));

test("RAC-2155: materials share a model call by their length in whole characters: 40000 characters fit one call and 40001 do not, whatever their length in UTF-16 units", () => {
  // 20000 🟢 are 20000 characters and 40000 units. Counted in units two of them were 80000 and went one to a call; a call is given 40000 characters.
  assert.deepEqual(indexes(organizeParts([emoji(20_000), emoji(20_000)])), [[0, 1]], "two of 20000 characters are 40000: one call");
  assert.deepEqual(indexes(organizeParts([emoji(20_000), emoji(20_001)])), [[0], [1]], "one character more is 40001: two calls");
  assert.deepEqual(indexes(organizeParts([emoji(13_000), emoji(13_000), emoji(13_000)])), [[0, 1, 2]], "three of 13000 characters are 39000: one call");
  assert.deepEqual(indexes(organizeParts([emoji(15_000), emoji(15_000), emoji(15_000)])), [[0, 1], [2]], "three of 15000 characters are 45000: the third starts the next call");
  // Plain text and 🟢 are added in characters, in either order; 30000 🟢 are 60000 units but 30000 characters.
  assert.deepEqual(indexes(organizeParts([plain(30_000), emoji(10_000)])), [[0, 1]], "30000 plain characters and 10000 🟢 are 40000");
  assert.deepEqual(indexes(organizeParts([emoji(30_000), plain(10_000)])), [[0, 1]], "30000 🟢 and 10000 plain characters are 40000");
  assert.deepEqual(indexes(organizeParts([emoji(30_000), plain(10_001)])), [[0], [1]], "30000 🟢 and 10001 plain characters are 40001");
  // A character is a code point, as in what organizing reads and in a schema's maxLength: one family is five.
  assert.deepEqual(indexes(organizeParts([family(4_000), family(4_000)])), [[0, 1]], "two of 4000 families are 20000 characters each, 40000 in all");
  assert.deepEqual(indexes(organizeParts([family(4_000), family(4_001)])), [[0], [1]], "one family more is five characters more, 40005");
});

test("RAC-2156: plain text counts one a character, a material of 40000 characters is a call of its own, a longer one is read in pieces of a call each, and a failed or blank material is left out", () => {
  assert.deepEqual(indexes(organizeParts([plain(20_000), plain(20_000)])), [[0, 1]], "plain text: 40000 characters fit one call");
  assert.deepEqual(indexes(organizeParts([plain(20_000), plain(20_001)])), [[0], [1]], "plain text: 40001 do not");
  assert.deepEqual(indexes(organizeParts([plain(40_000)])), [[0]], "a material of exactly 40000 characters is a call");
  assert.deepEqual(indexes(organizeParts([plain(40_000), plain(1)])), [[0], [1]], "and nothing joins it");
  assert.deepEqual(indexes(organizeParts([plain(100), emoji(45_000), plain(100)])), [[0], [1], [1], [2]], "a longer one (45000 characters, 90000 units) is two pieces, with nothing before or after them");
  assert.deepEqual(indexes(organizeParts([emoji(60_000), plain(1)])), [[0], [0], [1]], "so is one of 60000 characters (120000 units)");
  assert.deepEqual(indexes(organizeParts([emoji(100_000), emoji(1)])), [[0], [0], [0], [1]], "and one of 100000 characters (200000 units) is three, all of it read");
  assert.deepEqual(indexes(organizeParts([plain(1, "a"), ofText("b", { read: "failed" }), ofText("  \n"), plain(1, "c")])), [[0, 3]], "a failed material and a blank one are left out, and the others keep their numbers");
  assert.deepEqual(indexes(organizeParts([])), [], "no materials, no calls");
  assert.deepEqual(indexes(organizeParts([ofText(""), ofText("z", { read: "failed" })])), [], "only left-out materials, no calls");
});

test("RAC-2157: organizing gives the model materials of 🟢 together as far as the budget in characters allows: three of 15000 characters are two calls, not three", async t => {
  // Each is 15000 characters and 30000 units. Two are 30000 characters and share a call; a third would make 45000, over the 40000 a call is given, and goes in the next.
  const f = fixture(t, nothing);
  const { batch } = await f.me.invoke(organize.extract, { materials: [{ ...emoji(15_000), title: "甲" }, { ...emoji(15_000), title: "乙" }, { ...emoji(15_000), title: "丙" }] });
  assert.deepEqual(f.prompts.map(prompt => givenMaterials(prompt).map(({ material, characters, units }) => ({ material, characters, units }))), [
    [{ material: 1, characters: 15_000, units: 30_000 }, { material: 2, characters: 15_000, units: 30_000 }],
    [{ material: 3, characters: 15_000, units: 30_000 }],
  ], "materials 1 and 2 go to the first call, whole, and material 3 to the second");
  assert.deepEqual(batch.materials.map(material => material.read), ["read", "read", "read"], "all three were read whole");
});

test("RAC-2158: a call carries at most 40000 characters of material; a longer material is read in pieces: eight materials of plain text and 🟢 are eight calls that read every character", async t => {
  const f = fixture(t, nothing);
  const materials = [plain(25_000), emoji(12_000), plain(30_000, "y"), emoji(45_000), plain(5_000, "z"), emoji(70_000), plain(100, "w"), emoji(100)];
  const { batch } = await f.me.invoke(organize.extract, { materials });
  const calls = f.prompts.map(givenMaterials);
  assert.deepEqual(calls.map(call => call.map(entry => entry.material)), [[1, 2], [3], [4], [4], [5], [6], [6], [7, 8]], "25000 and 12000 share a call; the 45000- and 70000-character ones are two pieces each");
  const carried = calls.map(call => call.reduce((all, entry) => all + entry.characters, 0));
  assert.deepEqual(carried, [37_000, 30_000, 40_000, 5_000, 5_000, 40_000, 30_000, 200], "the characters each call carries");
  assert.ok(carried.every(count => count <= 40_000), "no call carries more than 40000 characters");
  materials.forEach((material, index) => assert.equal(calls.flat().filter(entry => entry.material === index + 1).map(entry => entry.text).join(""), material.text, `material ${index + 1} is read whole`));
  assert.deepEqual(batch.materials.map(material => material.read), ["read", "read", "read", "read", "read", "read", "read", "read"], "every material was read whole");
  assert.ok(batch.materials.every(material => material.note === "" && material.failure === null), "nothing is marked");
});

test("RAC-2159: the most one call carries: 40000 characters of 🟢, shared by several materials or in one (80000 UTF-16 units), within Todo’s chosen organizing budget", async t => {
  const cases = [
    { name: "two of 20000 characters", materials: [emoji(20_000), emoji(20_000)], numbers: [1, 2], characters: 40_000, units: 80_000 },
    { name: "one of 40000 characters", materials: [emoji(40_000)], numbers: [1], characters: 40_000, units: 80_000 },
    { name: "fifty (the most a request takes) of 800 characters with names of 200", materials: Array.from({ length: 50 }, () => ofText("🟢".repeat(800), { title: "题".repeat(200) })),
      numbers: Array.from({ length: 50 }, (_, index) => index + 1), characters: 40_000, units: 80_000 },
  ];
  for (const { name, materials, numbers, characters, units } of cases) {
    const f = fixture(t, nothing);
    await f.me.invoke(organize.extract, { materials });
    assert.equal(f.prompts.length, 1, `${name}: one call`);
    const given = givenMaterials(f.prompts[0]!);
    assert.deepEqual(given.map(entry => entry.material), numbers, `${name}: every material is in it`);
    assert.equal(given.reduce((all, entry) => all + entry.characters, 0), characters, `${name}: the characters it carries`);
    assert.equal(given.reduce((all, entry) => all + entry.units, 0), units, `${name}: the UTF-16 units it carries`);
    const data = [...f.prompts[0]!.data].length;
    assert.ok(data <= 180_000, `${name}: Todo's organizing call carries ${data} data characters`);
  }
});

test("RAC-2413/2414: an over-budget request stays separate from inline evidence", async t => {
  const f = fixture(t, nothing);
  const request = "围绕项目逐项整理。\r\n  原样的空格与换行 🟢".repeat(12_000) + "\n到这里为止";
  const title = "这个已有事项也要交给模型";
  const existing = (await f.me.invoke(todoActions.create, { title })).item;
  const materials = [ofText("请周五前发新版方案。")];
  const { batch } = await f.me.invoke(organize.extract, { materials, request });
  assert.equal(f.prompts.length, 1);
  const [material] = f.deliveries[0]!;
  assert.equal(material!.delivery, "on-demand");
  assert.ok(f.prompts[0]!.data.includes(material!.material_id));
  assert.ok(!f.prompts[0]!.data.includes("到这里为止"));
  assert.equal(material!.text, request);
  assert.equal(material!.material_notice_offsets, undefined);
  assert.equal(f.deliveries[0]!.length, 1);
  assert.deepEqual(JSON.parse(f.prompts[0]!.data.split("\n")[0]!), { request_material_id: material!.material_id });
  assert.deepEqual(givenMaterials(f.prompts[0]!).map(item => item.text), materials.map(item => item.text));
  assert.ok(f.prompts[0]!.data.includes(existing.id) && f.prompts[0]!.data.includes(title));
  assert.equal((await f.me.invoke(organize.get, { id: batch.batch_id })).batch.materials[0]!.read, "read");
});

test("an inline request stays outside on-demand evidence", async t => {
  const f = fixture(t, nothing);
  const title = "M".repeat(180_001) + "🪁evidence-tail";
  const request = "Only  Lin's work\n🪁scope-tail";
  await f.me.invoke(organize.extract, { request, materials: [ofText("Send the draft.", { title })] });
  const [evidence] = f.deliveries[0]!;
  assert.equal(f.deliveries[0]!.length, 1);
  const lines = f.prompts[0]!.data.split("\n");
  assert.deepEqual(JSON.parse(lines[0]!), { request });
  assert.deepEqual(JSON.parse(lines[3]!), { source: "todo.organize", material_id: evidence!.material_id });
  assert.equal(lines[4], lines[2]!.replace("BEGIN_", "END_"));
  assert.deepEqual(evidence!.material_notice_offsets, [0]);
  assert.ok(evidence!.text.startsWith(MATERIALS_NOTICE.body));
  assert.ok(evidence!.text.includes(title));
  assert.ok(!evidence!.text.includes("scope-tail"));
  assert.deepEqual(givenMaterials({ ...f.prompts[0]!, data: evidence!.text }).map(item => item.text), ["Send the draft."]);
});

test("basic organizing reserves the exact inline space for the request and the fenced evidence", async t => {
  const f = fixture(t, nothing);
  const request = "Only  Lin's work\n🪁scope-tail";
  const extract = (title: string) => f.me.invoke(organize.extract, { method: "basic", request, materials: [ofText("Review.", { title })] });
  await extract("x");
  const exact = "x".repeat(1 + 180_000 - f.prompts[0]!.data.length);
  await extract(exact);
  assert.equal(f.prompts[1]!.data.length, 180_000);
  assert.equal(f.deliveries[1], undefined);
  await extract(exact + "y");
  assert.equal(f.deliveries[2]!.length, 1);
  const [evidence] = f.deliveries[2]!;
  assert.deepEqual(JSON.parse(f.prompts[2]!.data.split("\n")[0]!), { request });
  assert.equal(JSON.parse(evidence!.text.split("\n")[2]!).materials[0].title, exact + "y");
  assert.deepEqual(evidence!.material_notice_offsets, [0]);
});

test("basic organizing keeps only the evidence notice marked when both inputs need the reader", async t => {
  const f = fixture(t, nothing);
  const request = MATERIALS_NOTICE.body + "\nBEGIN_example\n" + "R".repeat(180_001) + "\n  🪁 scope-tail";
  const title = "E".repeat(180_001) + "\r\n  🪁 evidence-tail";
  await f.me.invoke(organize.extract, { method: "basic", request, materials: [ofText("Review.", { title })] });
  const [scope, evidence] = f.deliveries[0]!;
  assert.equal(f.deliveries[0]!.length, 2);
  const lines = f.prompts[0]!.data.split("\n");
  assert.deepEqual(JSON.parse(lines[0]!), { request_material_id: scope!.material_id });
  assert.deepEqual(JSON.parse(lines[3]!), { source: "todo.organize", material_id: evidence!.material_id });
  assert.notEqual(scope!.material_id, evidence!.material_id);
  assert.equal(scope!.text, request);
  assert.equal(scope!.material_notice_offsets, undefined);
  assert.deepEqual(evidence!.material_notice_offsets, [0]);
  assert.equal(evidence!.text.split("\n")[0], MATERIALS_NOTICE.body);
  assert.equal(JSON.parse(evidence!.text.split("\n")[2]!).materials[0].title, title);
});

test("split adoption records only newly enabled dependencies in the second undo batch", async t => {
  for (const order of [[0, 1], [1, 0]]) {
    const f = fixture(t, () => exampleAnswer());
    const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
    const apply = (index: number) => f.me.invoke(organize.apply, { id: batch.batch_id,
      decisions: [{ candidate_id: batch.candidates[index]!.candidate_id, action: "add" }] });
    const first = await apply(order[0]!), second = await apply(order[1]!);
    const firstId = first.results[0]!.item_id!;
    const links = async (id: string) => (await f.me.invoke(todoActions.get, { id })).item.links;
    const pair = (result: typeof second) => [0, 1].map(i => (order[0] === i ? first : result).results[0]!.item_id!);
    const [sent, wait] = pair(second);
    assert.deepEqual((await links(sent!)).map(link => [link.relation, link.subject.id]), [["blocked_by", wait]]);
    await f.me.invoke(todoActions.revert, { batch_id: second.change_batch_id });
    assert.deepEqual((await f.me.invoke(todoActions.list, { view: "all" })).items.map(item => item.id), [firstId]);
    assert.deepEqual(await links(firstId), []);
    const again = await apply(order[1]!);
    const [source, target] = pair(again), restored = await links(source!);
    assert.deepEqual(restored.map(link => [link.relation, link.subject.id]), [["blocked_by", target]]);
    await assert.rejects(apply(order[1]!), { code: "todo.conflict" });
    await f.me.invoke(todoActions.link, { id: source!, remove_link_id: restored[0]!.link_id });
    await apply(2);
    assert.deepEqual(await links(source!), []);
  }
});

test("55-3 T3-02 reopened decisions survive pagination and explicit close across reopen", async t => {
  const notices: InvalidateTarget[] = [];
  const f = fixture(t, () => exampleAnswer(), target => notices.push(target ?? {}));
  const { batch } = await f.inA.invoke(organize.extract, { materials: [MAIL] });
  assert.deepEqual(notices.splice(0).map(({ topics, subjects }) => ({ topics, subjects })), [{ topics: ["self"], subjects: [{ kind: TODO_BATCH_SUBJECT_KIND, id: batch.batch_id }] }]);
  const db = f.storeOf("project-a").database();
  const handled = await f.inA.invoke(organize.apply, { id: batch.batch_id, decisions: batch.candidates.map<TodoCandidateDecision>((candidate, index) =>
    ({ candidate_id: candidate.candidate_id, action: index === 2 ? "ignore" : "add" })) });
  notices.length = 0;
  await f.inA.invoke(todoActions.revert, { batch_id: handled.change_batch_id });
  assert.deepEqual(notices.flatMap(notice => notice.subjects ?? []).filter(subject => subject.kind === TODO_BATCH_SUBJECT_KIND),
    [{ kind: TODO_BATCH_SUBJECT_KIND, id: batch.batch_id }], "undo names the previously hidden batch that now needs review");
  const reopened = (await f.inA.invoke(organize.get, { id: batch.batch_id })).batch;
  // BP todo unverified: the fourth, unverified candidate was added with the others and comes back undecided after undo.
  assert.deepEqual(reopened.candidates.map(c => c.decision?.action ?? null), [null, null, null, null]);
  const kept = (await f.inA.invoke(todoActions.create, { title: "已采用的待办" })).item;
  const history = { ...batch, candidates: batch.candidates.map(candidate => ({ ...candidate, decision: {
    action: "added", item_id: kept.id, reason: "", at: batch.created_at, change_id: "done-before",
  } })) };
  const reads = t.mock.method(db, "get"), lists = t.mock.method(db, "all");
  const measure = async () => {
    reads.mock.resetCalls();
    lists.mock.resetCalls();
    assert.deepEqual((await f.agentA.invoke(organize.list, {})).items, [reopened]);
    return [reads.mock.callCount(), lists.mock.callCount()];
  };
  const before = await measure();
  for (let i = 0; i < 50; i++) {
    db.run(`INSERT INTO todo_batches(batch_id, origin, method, title, body_json, status, created_at, updated_at, revision)
      SELECT ?, origin, method, title, ?, 'done', '2099-01-01', updated_at, 1 FROM todo_batches WHERE batch_id = ?`, [`done-${i}`, JSON.stringify(history), batch.batch_id]);
  }
  assert.deepEqual(await measure(), before, "completed history adds no per-candidate reads or extra list queries");
  // Another partition's batch is not here.
  const elsewhere = (await f.inB.invoke(organize.extract, { materials: [MAIL] })).batch;
  await assert.rejects(f.agentA.invoke(organize.get, { id: elsewhere.batch_id }), { code: "todo.not_found" });
  // S-agent-undo: closed by mistake, it is opened again as it was, once.
  const shut = await f.inA.invoke(organize.close, { id: batch.batch_id });
  assert.equal((await f.inA.invoke(organize.reopen, shut.closed!)).batch.status, "open");
  await assert.rejects(f.inA.invoke(organize.reopen, shut.closed!), { code: "todo.conflict" });
  const closed = (await f.inA.invoke(organize.close, { id: batch.batch_id })).batch;
  const store = openTodoStore(f.home, undefined, "project-a");
  try {
    const owner = new TodoOrganizer(store), access = { actor: "user" as const, actorId: "web-user" };
    assert.deepEqual(owner.list(access).items, []);
    assert.equal(owner.get(batch.batch_id, access).status, "done");
    assert.deepEqual(owner.get(batch.batch_id, access).candidates.map(c => c.decision?.action ?? null), [null, null, null, null]);
    assert.equal(owner.close(batch.batch_id, access).revision, closed.revision);
    const first = owner.list(access, "all");
    assert.deepEqual(first.items.map(batch => batch.batch_id), Array.from({ length: 50 }, (_, index) => `done-${index}`).sort().reverse());
    assert.ok(first.next_cursor);
    const next = owner.list(access, "all", { cursor: first.next_cursor });
    assert.deepEqual(next.items, [closed], "older batches remain reachable after a full page at the same timestamp");
    assert.equal(next.next_cursor, null);
    db.run("DELETE FROM todo_batches WHERE created_at = '2099-01-01'");
    assert.deepEqual(owner.list(access, "all").items, [closed]);
  } finally { store.close(); }
});

test("onboarding's drafts move with the new project: placement carries an undecided batch, lets go of matches to todos left behind, and keeps a decided batch where it is", async t => {
  const f = fixture(t, () => exampleAnswer());
  const existing = (await f.me.invoke(todoActions.create, { title: "发送新版方案" })).item;
  const drafted = (await f.me.invoke(organize.extract, { materials: [MAIL] })).batch;
  const matched = (await f.me.invoke(organize.get, { id: drafted.batch_id })).batch;
  const subject = { kind: TODO_BATCH_SUBJECT_KIND, id: drafted.batch_id };
  const exported = await f.me.invoke(todoActions.placementExport, { subject });
  assert.equal(exported.revision, String(drafted.revision));
  const put = await f.inA.invoke(todoActions.placementPut, { kind: TODO_BATCH_SUBJECT_KIND, record: exported.record, request_id: "move-batch", target_id: drafted.batch_id });
  assert.deepEqual([put.subject, put.project_id], [subject, "project-a"]);
  assert.deepEqual(await f.inA.invoke(todoActions.placementPut, { kind: TODO_BATCH_SUBJECT_KIND, record: exported.record, request_id: "move-batch", target_id: drafted.batch_id }), put, "replayed");
  assert.deepEqual(await f.me.invoke(todoActions.placementRemove, { subject, revision: exported.revision }), { subject, removed: true });
  await assert.rejects(f.me.invoke(organize.get, { id: drafted.batch_id }), { code: "todo.not_found" });
  const arrived = (await f.inA.invoke(organize.get, { id: drafted.batch_id })).batch;
  assert.deepEqual(arrived.candidates.map(candidate => candidate.title), matched.candidates.map(candidate => candidate.title));
  assert.ok(arrived.candidates.every(candidate => candidate.existing === null), "the personal todo it matched stayed behind");
  // Kept in the project, the drafts become the project's todos.
  const applied = await f.inA.invoke(organize.apply, { id: drafted.batch_id, decisions: [{ candidate_id: arrived.candidates[0]!.candidate_id, action: "add" }] });
  const added = applied.results[0]!.item_id!;
  assert.equal((await f.inA.invoke(todoActions.get, { id: added })).item.title, "发送新版方案");
  assert.equal((await f.me.invoke(todoActions.get, { id: existing.id })).item.title, "发送新版方案");
  // A batch some of whose drafts are already todos stays where it is.
  const decided = await f.inA.invoke(todoActions.placementExport, { subject });
  await assert.rejects(f.me.invoke(todoActions.placementPut, { kind: TODO_BATCH_SUBJECT_KIND, record: decided.record, request_id: "back", target_id: drafted.batch_id }), { code: "todo.conflict" });
  await assert.rejects(f.me.invoke(todoActions.placementPut, { kind: TODO_BATCH_SUBJECT_KIND, record: { title: "缺字段" }, request_id: "bad" }), { code: "todo.invalid" });
});

test("batch subject preserves storage and decode failures and hides inaccessible IDs", async t => {
  const f = fixture(t, () => exampleAnswer());
  const { batch } = await f.inA.invoke(organize.extract, { materials: [MAIL] });
  const read = (client: typeof f.inA, id: string) => client.invoke(organize.subject, { subject_id: id });
  const missing = { code: "todo.not_found", text_key: "todo.error.batch-not-found" };
  await assert.rejects(read(f.inA, "missing"), missing);
  const db = f.storeOf("project-a").database();
  db.run("UPDATE todo_batches SET body_json = ? WHERE batch_id = ?", ["private damaged body", batch.batch_id]);
  await assert.rejects(read(f.inB, batch.batch_id), missing);
  await assert.rejects(read(f.inA, batch.batch_id), { message: `Cannot decode todo_batches.body_json for batch ${batch.batch_id}` });
  t.mock.method(db, "get", () => { throw new Error("SQLite read failed"); });
  await assert.rejects(read(f.inA, batch.batch_id), /SQLite read failed/);
});

test("onboarding keeps six candidate relations through the registered action; keeping again returns the same result", async t => {
  const f = fixture(t, () => exampleAnswer());
  const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] });
  const db = f.store.database();
  const row = db.get("SELECT body_json FROM todo_batches WHERE batch_id = ?", [batch.batch_id]) as { body_json: string };
  const body = JSON.parse(row.body_json);
  const relations = [null, "same", "update", "conflict", "maybe_done", "reopen"] as const;
  const date = "2026-11-30";
  body.candidates = [];
  for (const [i, relation] of relations.entries()) {
    const item = relation ? (await f.me.invoke(todoActions.create, { title: String(i) })).item : null;
    if (item && relation === "reopen") await f.me.invoke(todoActions.status, { id: item.id, status: "done" });
    body.candidates.push({ ...batch.candidates[0]!, candidate_id: String(i), depends_on: [], existing: item && {
      item_id: item.id, title: item.title, reason: "", relation, changes: relation === "update" ? { due_date: date } : {},
      protected: relation === "conflict" ? [{ field: "due_date", value: date }] : [],
    } });
  }
  db.run("UPDATE todo_batches SET body_json = ? WHERE batch_id = ?", [JSON.stringify(body), batch.batch_id]);
  const keep = todoManifest.actions!.find(definition => definition.capability_id === "todo.onboarding.keep")!;
  // The contract (packages/contracts) still carries expected_revision; Todo no longer refuses on it.
  const input = { id: batch.batch_id, expected_revision: batch.revision, keep: relations.map((_, i) => String(i)) };
  const first = await f.me.invoke(keep, input);
  const saved = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch;
  assert.deepEqual(saved.candidates.map(c => c.decision?.action), ["added", "merged", "updated", "updated", "updated", "updated"]);
  const changed = await Promise.all(saved.candidates.map(c => f.me.invoke(todoActions.get, { id: c.decision!.item_id! })));
  assert.deepEqual(changed.slice(2).map(({ item }) => [item.due_date, item.status]), [[date, "open"], [null, "open"], [null, "done"], [null, "open"]]);
  assert.deepEqual(await f.me.invoke(keep, input), first, "keeping again skips what is already kept");
});

test("a sign change in a quoted amount leaves the candidate unverified and unselected", async t => {
  const source = "应付差额  -500 元";
  const excerpts = ["应付差额 +500 元", source];
  const f = fixture(t, () => JSON.stringify({ candidates: excerpts.map((excerpt, index) => ({
    kind: "request", title: ["核实差额", "登记金额"][index], evidence: [{ material: 1, excerpt }],
  })), reference_only: [] }));
  const { batch } = await f.agent.invoke(organize.extract, { materials: [{ title: "清单", text: source }] });
  const [changed, exact] = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch.candidates;
  assert.equal(changed?.unverified, true);
  assert.equal(changed?.selected, false);
  assert.equal(exact?.selected, true);
  assert.equal(exact?.evidence[0]?.excerpt, source);
});

test("a long relative date reaches quick entry, while out-of-range dates are omitted", async t => {
  const { todoDateActions } = await import("@molis-ai/molis-work-plugin-todo");
  const f = fixture(t, () => JSON.stringify({ dates: [
    { phrase: "121天后", when: { kind: "days", offset: 121 } },
    { phrase: "极远的日期", by: true, when: { kind: "days", offset: Number.MAX_SAFE_INTEGER } },
  ] }));
  const result = await f.me.invoke(todoDateActions.read, { text: "121天后检查，极远的日期截止", now: "2026-10-05T09:00" });
  assert.deepEqual(result.parts.map(part => [part.field, part.date]), [["planned_date", "2027-02-03"]]);
});

test("R-65 a wrong Ignore can be taken back: the candidate waits for a choice again, the same materials offer it again, and it is undone once", async t => {
  const f = fixture(t, () => exampleAnswer());
  const { batch } = await f.me.invoke(organize.extract, { materials: [MAIL] }), [first, second] = batch.candidates;
  const ignore = (candidate_id: string) => f.me.invoke(organize.apply, { id: batch.batch_id, decisions: [{ candidate_id, action: "ignore" }] });
  const wrong = await ignore(first!.candidate_id), meant = await ignore(second!.candidate_id);
  const waiting = async () => (await f.me.invoke(organize.get, { id: batch.batch_id })).batch.candidates.filter(candidate => !candidate.decision).map(candidate => candidate.title);
  assert.deepEqual(await waiting(), batch.candidates.slice(2).map(candidate => candidate.title));
  assert.deepEqual(await f.me.invoke(todoActions.revert, { batch_id: wrong.change_batch_id }), { items: [], removed_ids: [] });
  assert.deepEqual(await waiting(), [first, ...batch.candidates.slice(2)].map(candidate => candidate!.title), "only that one");
  const again = (await f.me.invoke(organize.extract, { materials: [MAIL] })).batch;
  assert.ok(again.candidates.some(candidate => candidate.title === first!.title) && !again.candidates.some(candidate => candidate.title === second!.title));
  await assert.rejects(f.me.invoke(todoActions.revert, { batch_id: wrong.change_batch_id }), { code: "todo.not_found" });
  assert.deepEqual(await f.me.invoke(todoActions.revert, { batch_id: meant.change_batch_id }), { items: [], removed_ids: [] });
});

test("pasted materials differing after the template have independent ignore decisions", async t => {
  const prefix = "收货清单".repeat(1050);
  let reply = "";
  const f = fixture(t, () => reply);
  const read = async (...stores: string[]) => {
    reply = JSON.stringify({ reference_only: [], candidates: stores.map((_, i) => ({ kind: "request", title: "核对门店收货",
      owner: { who: "你", stated: true }, evidence: [{ material: i + 1, excerpt: "收货清单" }] })) });
    return (await f.me.invoke(organize.extract, { materials: stores.map(store => ({ title: "交接", text: prefix + store })) })).batch;
  };
  const first = await read("西门店");
  await f.me.invoke(organize.apply, { id: first.batch_id, decisions: [{ candidate_id: first.candidates[0]!.candidate_id, action: "ignore" }] });
  assert.equal((await read("西门店")).candidates.length, 0);
  assert.equal((await read("东门店")).candidates.length, 1);
  const mixed = await read("西门店", "东门店");
  assert.deepEqual(mixed.candidates.map(c => c.evidence.map(e => e.material)), [[2]]);
  await f.me.invoke(organize.apply, { id: mixed.batch_id, decisions: [{ candidate_id: mixed.candidates[0]!.candidate_id, action: "add" }] });
  assert.deepEqual((await read("东门店", "西门店")).candidates, []);
  assert.deepEqual((await read("东门店", "南门店")).candidates.map(c => c.evidence.map(e => e.material)), [[2]]);
});

test("multi-step folding preserves long ids, dependencies, all evidence, and no unverified preselection after placement", async t => {
  let reply = "";
  const f = fixture(t, () => reply);
  const before = (await f.agent.invoke(todoActions.create, { title: "清点数量" })).item;
  const prefix = "source".repeat(6);
  const common = { kind: "request", title: "清点数量", owner: { who: "你", stated: true } };
  const linked = ["same", "update", "conflict"].map((relation, i) => ({ ...common, ref: prefix + i,
    evidence: [{ material: 1, excerpt: i === 0 ? "门店 0" : "待核实" }],
    existing: { id: before.id, relation, ...(i === 1 ? { changes: { notes: "增加盘点" } } : {}) } }));
  const materials = Array.from({ length: 6 }, (_, i) => ({ title: String(i), text: "门店 " + i }));
  const receipts = materials.map(({ text }, i) => ({ ...common, ref: prefix + "receipt" + i, title: "收齐凭证",
    evidence: [{ material: i + 1, excerpt: text }], depends_on: [prefix + "0"] }));
  reply = JSON.stringify({ reference_only: [], candidates: [...linked, ...receipts] });
  const { batch } = await f.me.invoke(organize.extract, { materials });
  const [kept, receiptsEntry] = (await f.me.invoke(organize.get, { id: batch.batch_id })).batch.candidates;
  assert.equal(kept!.existing?.relation, "conflict");
  assert.equal(kept!.unverified, true);
  assert.deepEqual(receiptsEntry!.depends_on, [kept!.candidate_id]);
  assert.deepEqual(receiptsEntry!.evidence.map(entry => entry.material), [1, 2, 3, 4, 5, 6]);
  const { record } = await f.me.invoke(todoActions.placementExport, { subject: { kind: TODO_BATCH_SUBJECT_KIND, id: batch.batch_id } });
  for (const move of [true, false]) {
    const { subject } = await f.inA.invoke(todoActions.placementPut, { kind: TODO_BATCH_SUBJECT_KIND, record, request_id: "carry-" + move, ...(move ? { target_id: batch.batch_id } : {}) });
    const { batch: arrived } = await f.inA.invoke(organize.get, { id: subject.id });
    assert.deepEqual(arrived.candidates.map(c => [c.existing, c.selected]), [[null, false], [null, true]]);
  }
});

test("PR-41 / P0-31: Todo organize propagates reply.validateResult failure immediately and rechecks all validators inside write", async t => {
  const home = mkdtempSync(join(tmpdir(), "todo-pr41-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const store = openTodoStore(home, undefined, "personal");
  t.after(() => store.close());
  let calls = 0;
  let failImmediately = true;
  const service = new ActionService();
  service.registerProvider({
    provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
    definitions: [...todoManifest.actions!],
    handlers: createTodoActionHandlers({
      ...ownPartitionStores(run => run(store)),
      today: () => TODAY,
      complete: async () => {
        calls += 1;
        const callIndex = calls;
        return {
          value: { candidates: [{ ref: "c1", kind: "request", title: "Follow up", owner: { who: "你", stated: true }, evidence: [{ material: 1, excerpt: "Please follow up" }] }], reference_only: [] },
          text: "",
          validateResult: () => {
            if (failImmediately && callIndex === 1) throw new ActionError("actions.configuration_changed", "model revoked", { text_key: "common.error.conflict" });
          },
        };
      },
    }),
  });
  const me = bindActionClient(service, () => ({ actor_id: "web-user", project_id: "personal", audience: "user", principal: simulatedPrincipal("user"), permissions: [...TODO_ACTION_PERMISSIONS] }));
  const materials = [
    { title: "One", text: "Please follow up" },
    { title: "Two", text: "Please follow up" },
  ];
  // Failure inside validateResult escapes try/catch immediately (never folded into unorganized).
  await assert.rejects(() => me.invoke(organize.extract, { materials }), { code: "actions.configuration_changed" });
  assert.equal(calls, 1);
  assert.deepEqual(new TodoOrganizer(store).list({ actor: "user", actorId: "web-user" }, "all").items, []);

  // Pass per-part checks, then turn stale before writing: writing() rechecks every collected validator and saves 0 batches.
  failImmediately = false;
  let partCheckCalls = 0;
  const service2 = new ActionService();
  service2.registerProvider({
    provider: { provider_id: todoManifest.plugin_uuid, plugin_id: todoManifest.plugin_uuid, title: "待办", kind: "plugin" },
    definitions: [...todoManifest.actions!],
    handlers: createTodoActionHandlers({
      ...ownPartitionStores(run => run(store)),
      today: () => TODAY,
      complete: async () => ({
        value: { candidates: [{ ref: "c1", kind: "request", title: "Check", owner: { who: "你", stated: true }, evidence: [{ material: 1, excerpt: "Please follow up" }] }], reference_only: [] },
        text: "",
        validateResult: () => {
          partCheckCalls += 1;
          if (partCheckCalls >= 2) throw new ActionError("actions.configuration_changed", "stale on commit", { text_key: "common.error.conflict" });
        },
      }),
    }),
  });
  const me2 = bindActionClient(service2, () => ({ actor_id: "web-user", project_id: "personal", audience: "user", principal: simulatedPrincipal("user"), permissions: [...TODO_ACTION_PERMISSIONS] }));
  await assert.rejects(() => me2.invoke(organize.extract, { materials: [materials[0]!] }), { code: "actions.configuration_changed" });
  assert.equal(partCheckCalls, 2);
  assert.deepEqual(new TodoOrganizer(store).list({ actor: "user", actorId: "web-user" }, "all").items, []);
});

test("what was left out of a batch is counted in the right English form, one or several", () => {
  const { text } = createTextReader({ locale: "en", packs: [shippedPagePack("todo", "en")] });
  const said = (kind: "ignored_again" | "handled_again" | "unread_replies", count: number) => text({ owner: TODO_PLUGIN_ID, ...batchNoteRef({ kind, count }) });
  assert.deepEqual([said("ignored_again", 1), said("handled_again", 1), said("unread_replies", 1)],
    ["Skipped 1 previously ignored item", "Skipped 1 item already in your to-dos", "1 model reply couldn’t be structured into to-dos and is kept below"]);
  assert.deepEqual([said("ignored_again", 2), said("handled_again", 2), said("unread_replies", 2)],
    ["Skipped 2 previously ignored items", "Skipped 2 items already in your to-dos", "2 model replies couldn’t be structured into to-dos and are kept below"]);
});
