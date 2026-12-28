import { readSubjectContext, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import assert from "node:assert/strict";
import test from "node:test";

import { ActionError, subjectContext, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { KnowledgeCards, KnowledgeOrganizer, KnowledgeService, RoundBudget, knowledgeCatalog, KNOWLEDGE_HOME_TABLES, openKnowledgeCards } from "@molis-ai/molis-work-service-knowledge";
import { forgetHomeProject, registerHomeTables } from "@molis-ai/molis-work-storage";
import { person, referenceOwners } from "./fixtures/reference-owners.js";

// The card tables in home.db as the Host's list registers them (apps/local-host/src/home-stores.ts); this test opens no Host.
registerHomeTables(KNOWLEDGE_HOME_TABLES);

// specs/project-knowledge K1 (rest): long pieces read page by page, a round's fill of original text, and who read what.

const round = (call_id: string | undefined, permissions = ["goals:read", "pages:read", "search:read"]): ActionCallContext =>
  ({ ...person("a", permissions), audience: "agent", actor_id: "agent:coding", audit_actor_id: "assistant:w1", ...(call_id ? { call_id } : {}), runtime_session_id: "s1" });
const LONG = ["# 开头", "前言。".repeat(15_000), "", "# 很后面的一节", "这一节在第 45000 字之后。", "", "# 结尾", "完。"].join("\n");

async function fixture(t: import("node:test").TestContext, budget?: RoundBudget, at = "2026-10-19T08:00:00.000Z") {
  const f = await referenceOwners(t);
  const cards = openKnowledgeCards({ homeDirectory: f.home });
  t.after(() => cards.close());
  let now = at;
  const knowledge = new KnowledgeService({ search: (access, input) => f.search.query(access, input), cards, ...(budget ? { budget } : {}), clock: () => new Date(now) });
  const organizer = new KnowledgeOrganizer({ store: cards, catalog: async projectId => ({ pieces: knowledgeCatalog(f.index, projectId), unsettled: new Set<string>() }), writer: () => null });
  return { ...f, cards, knowledge, organizer, manage: new KnowledgeCards(cards, organizer), setNow: (value: string) => { now = value; } };
}

test("PMAT-06 a reader with a continuation is read page by page: sections past the first 32000 characters are outlined and read", async t => {
  const f = await fixture(t);
  f.pages.set("p1", { id: "p1", title: "长文档", body: LONG, version: 2 });
  const access = f.access(round(undefined));
  const outline = await f.knowledge.outline(access, { subject: { kind: "page", id: "p1" } });
  assert.deepEqual([outline.length, outline.owner_truncated], [LONG.length, false]);
  assert.deepEqual(outline.sections.map(section => section.title), ["开头", "很后面的一节", "结尾"]);
  const late = await f.knowledge.read(access, { subject: { kind: "page", id: "p1" }, anchor: "h2" });
  assert.match(late.text, /这一节在第 45000 字之后/u);
  assert.ok(late.start > 32_000);
  const long = "原".repeat(400_001) + "末尾";
  f.pages.set("p1", { id: "p1", title: "长资料", body: long, version: 3 });
  const tail = await f.knowledge.read(access, { subject: { kind: "page", id: "p1" }, offset: 400_001 });
  assert.deepEqual([tail.text, tail.remaining, tail.owner_truncated], ["末尾", 0, false]);
});

test("PMAT-06 a reader without a continuation gives its first page, and the read says the owner gave less than the whole piece", async t => {
  const f = await fixture(t);
  f.goals.set("g1", { id: "g1", title: "很长的目标", body: LONG.slice(0, 32_000), truncated: true, version: 9 });
  const outline = await f.knowledge.outline(f.access(round(undefined)), { subject: { kind: "goal", id: "g1" } });
  assert.deepEqual([outline.length, outline.owner_truncated], [32_000, true]);
  assert.deepEqual(outline.sections.map(section => section.title), ["开头"]);
});

test("PMAT-06 SLIM-20-L1-cursor subject continuations bind the caller, object and revision and preserve every character", () => {
  const whole = "a".repeat(40_000) + "b".repeat(10);
  const base = { subject: { kind: "page", id: "p" }, revision: "1", title: "t", content: whole };
  const caller = round("first");
  assert.deepEqual([subjectContext(base).content, subjectContext(base).next_cursor], [whole, null]);
  const first = subjectContextPage(base, { page_size: 32_000 }, caller);
  assert.deepEqual([first.content.length, first.truncated], [32_000, true]);
  assert.ok(first.next_cursor);
  const next = { cursor: first.next_cursor };
  const second = subjectContextPage(base, next, round("next"));
  assert.deepEqual([second.content.length, second.truncated, second.next_cursor], [8_010, false, null]);
  assert.equal(first.content + second.content, whole);
  for (const read of [
    () => subjectContextPage(base, { cursor: "999999" }, caller),
    () => subjectContextPage(base, { cursor: next.cursor + "x" }, caller),
    () => subjectContextPage(base, next, { ...caller, actor_id: "another-reader" }),
    () => subjectContextPage(base, next, { ...caller, project_id: "elsewhere" }),
    () => subjectContextPage({ ...base, subject: { ...base.subject, id: "other" } }, next, caller),
    () => subjectContextPage({ ...base, revision: "2" }, next, caller),
  ]) assert.throws(read, { code: "actions.input_invalid" });
});

test("P4 a read joined from pages keeps the owner's own cut: it still says it stops short and how much was left out", async () => {
  const base = { subject: { kind: "page", id: "p" }, revision: "1", title: "t", content: "a".repeat(25) };
  const caller = round("joined");
  const read = (cut: { truncated?: boolean; omitted?: number }) => readSubjectContext({
    invoke: async (_context, _reference, input) => subjectContextPage({ ...base, ...cut }, { page_size: 10, cursor: (input as { cursor?: string }).cursor ?? null }, caller),
  }, caller, base.subject, { capability_id: "pages.context", provider_id: "pages" });
  const cut = await read({ truncated: true, omitted: 7 });
  assert.deepEqual([cut.content, cut.truncated, cut.omitted, cut.next_cursor], [base.content, true, 7, null]);
  const whole = await read({});
  assert.deepEqual([whole.content, whole.truncated, "omitted" in whole], [base.content, false, false]);
});

test("PMAT-11 a round gets at most its fill of original text; the rest is left with how much remains, and another round starts fresh", async t => {
  const f = await fixture(t, new RoundBudget(5_000));
  f.pages.set("p1", { id: "p1", title: "长文档", body: LONG, version: 2 });
  const subject = { kind: "page", id: "p1" };
  const first = await f.knowledge.read(f.access(round("r1")), { subject, max_chars: 4_000 });
  assert.deepEqual([first.text.length, first.round_chars_left], [4_000, 1_000]);
  const second = await f.knowledge.read(f.access(round("r1")), { subject, offset: 4_000, max_chars: 4_000 });
  assert.deepEqual([second.text.length, second.round_chars_left, second.remaining > 0], [1_000, 0, true], "cut at the fill, and it says so");
  const third = await f.knowledge.read(f.access(round("r1")), { subject, offset: 5_000 });
  assert.deepEqual([third.text, third.round_chars_left], ["", 0]);
  const grep = await f.knowledge.grep(f.access(round("r1")), { pattern: "前言", subjects: [subject] });
  assert.deepEqual([grep.matches.length, grep.more, grep.round_chars_left], [0, true, 0], "lines found count toward the same fill");
  const other = await f.knowledge.read(f.access(round("r2")), { subject, max_chars: 4_000 });
  assert.deepEqual([other.text.length, other.round_chars_left], [4_000, 1_000]);
  const unnumbered = await f.knowledge.read(f.access(round(undefined)), { subject, max_chars: 12_000 });
  assert.deepEqual([unnumbered.text.length, unnumbered.round_chars_left], [12_000, null], "a call outside a round is bounded only by its own size");
});

test("PMAT-42 what the person, or a plugin's own code for them, reads in a round's operation counts against no round; an agent's reads still do", async t => {
  const f = await fixture(t, new RoundBudget(5_000));
  f.pages.set("p1", { id: "p1", title: "长文档", body: LONG, version: 2 });
  const subject = { kind: "page", id: "p1" };
  // Six pieces picked for one Coding round, read by the plugin in the request that starts it: each gets its whole page.
  for (const audience of ["plugin", "user"] as const) {
    const picked = { ...round("start-1"), audience };
    for (let index = 0; index < 3; index++) {
      const read = await f.knowledge.read(f.access(picked), { subject, offset: index * 4_000, max_chars: 4_000 });
      assert.deepEqual([read.text.length, read.round_chars_left], [4_000, null], `${audience} read ${index + 1}`);
    }
  }
  const agent = await f.knowledge.read(f.access(round("start-1")), { subject, max_chars: 4_000 });
  assert.deepEqual([agent.text.length, agent.round_chars_left], [4_000, 1_000], "the agent's own reads in that operation still count, from zero");
  assert.equal(agent.ref, null, "a piece with no card has no ref, which could not be looked up: its subject names it");
});

test("PMAT-12 each read and each piece grep found lines in leaves a receipt: who, which round, which revision, how much", async t => {
  const f = await fixture(t);
  f.pages.set("p1", { id: "p1", title: "试用说明", body: "第一行\n内测通行证 MW-0042\n第三行", version: 4 });
  await f.knowledge.read(f.access(round("r1")), { subject: { kind: "page", id: "p1" } });
  await f.knowledge.grep(f.access(round("r2")), { pattern: "内测通行证", subjects: [{ kind: "page", id: "p1" }, { kind: "goal", id: "g1" }] });
  const { receipts, total } = f.manage.receipts(person("a"), {});
  assert.equal(total, 2);
  assert.deepEqual(receipts.map(item => [item.via, item.subject.id, item.revision, item.call_id, item.actor_id, item.agent, item.runtime_session_id]),
    [["grep", "p1", "4", "r2", "agent:coding", "assistant:w1", "s1"], ["read", "p1", "4", "r1", "agent:coding", "assistant:w1", "s1"]],
    "newest first; the goal grep found nothing in leaves none");
  assert.equal(receipts[1]!.chars, "第一行\n内测通行证 MW-0042\n第三行".length);
  assert.equal(f.manage.receipts(person("a"), { subject: { kind: "goal", id: "g1" } }).total, 0);
});

test("PMAT-12 a read whose call is no longer current leaves no receipt and returns nothing", async t => {
  const f = await fixture(t);
  const revoked = { ...f.access(round("r1")), beforeEffect: async () => { throw new ActionError("actions.revoked", "已撤权", { text_key: "" }); } };
  await assert.rejects(() => f.knowledge.read(revoked, { subject: { kind: "page", id: "p1" } }), { code: "actions.revoked" });
  assert.equal(f.manage.receipts(person("a"), {}).total, 0);
});

test("PMAT-12 receipts survive time, later reads and reopening, and go with a deleted project", async t => {
  const f = await fixture(t);
  f.setNow("2026-09-01T00:00:00.000Z");
  await f.knowledge.read(f.access(round("old")), { subject: { kind: "page", id: "p1" } });
  const old = f.manage.receipts(person("a"), {}).receipts[0]!;
  f.cards.addReceipt({ ...old, project_id: "b" });
  f.setNow("2026-10-19T00:00:00.000Z");
  f.cards.addReceipt({ ...old, project_id: "b", call_id: "other", at: "2026-10-19T00:00:00.000Z" });
  assert.equal(f.cards.receipts("b", { limit: 1, offset: 0 }).total, 2);
  await f.knowledge.read(f.access(round("new")), { subject: { kind: "page", id: "p1" } });
  assert.deepEqual(f.manage.receipts(person("a"), {}).receipts.map(item => item.call_id), ["new", "old"]);
  // SLIM-20-L1h: later reads keep the earliest receipt.
  const saved = f.manage.receipts(person("a"), {}).receipts[0]!;
  for (let i = 0; i < 5_000; i++) f.cards.addReceipt({ ...saved, call_id: "lookup-" + i });
  const history = f.manage.receipts(person("a"), { limit: 5_001 });
  assert.equal(history.total, 5_002);
  assert.deepEqual([history.receipts[0]!.call_id, history.receipts.at(-1)!.call_id], ["lookup-4999", "new"]);
  assert.deepEqual(f.cards.list("a"), [], "no cards, but the receipts are cleared with the project");
  assert.equal(openKnowledgeCards({ homeDirectory: f.home }).receipts("a", { limit: 1, offset: 5_001 }).receipts[0]?.call_id, "old");
  forgetHomeProject(f.home, KNOWLEDGE_HOME_TABLES, "a");
  assert.equal(f.cards.receipts("b", { limit: 1, offset: 0 }).total, 2);
  assert.equal(f.cards.receipts("a", { limit: 10, offset: 0 }).total, 0);
});

for (const mode of ["read", "mixed"] as const) {
  test(`SYS-03 six concurrent ${mode} calls share one 60000-character round budget`, async t => {
    const budget = new RoundBudget(), f = await fixture(t, budget);
    f.pages.set("p1", { id: "p1", title: "并发读取", body: Array.from({ length: 30 }, () => "x".repeat(400)).join("\n"), version: 1 });
    const allChecked = Promise.withResolvers<void>();
    let checks = 0;
    const access = { ...f.access(round("parallel")), beforeEffect: async () => {
      if (++checks === 6) allChecked.resolve();
      await allChecked.promise;
    } };
    const subject = { kind: "page", id: "p1" };
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => mode === "mixed" && i % 2
      ? f.knowledge.grep(access, { subjects: [subject], pattern: "x", context_lines: 0, limit: 30 }).then(result => ({ chars: result.matches.reduce((sum, hit) => sum + [hit.text, ...hit.before, ...hit.after].join("\n").length, 0), left: result.round_chars_left }))
      : f.knowledge.read(access, { subject, max_chars: 12_000 }).then(result => ({ chars: result.text.length, left: result.round_chars_left }))));
    assert.equal(results.reduce((sum, result) => sum + result.chars, 0), 60_000);
    assert.deepEqual(results.map(result => result.left).sort((a, b) => a! - b!), [0, 0, 12_000, 24_000, 36_000, 48_000]);
    assert.equal(budget.left("parallel"), 0);
    assert.equal(f.cards.receipts("a", { limit: 10, offset: 0 }).receipts.reduce((sum, receipt) => sum + receipt.chars, 0), 60_000);
  });
}

test("SYS-03 a rejected read leaves its round's full budget for the next valid read", async t => {
  const budget = new RoundBudget(), f = await fixture(t, budget);
  const access = f.access(round("rejected"));
  await assert.rejects(f.knowledge.read({ ...access, beforeEffect: async () => { throw new ActionError("actions.revoked", "已撤权", { text_key: "" }); } }, { subject: { kind: "page", id: "p1" } }), { code: "actions.revoked" });
  assert.equal(budget.left("rejected"), 60_000);
  assert.equal(f.cards.receipts("a", { limit: 10, offset: 0 }).total, 0);
  assert.equal((await f.knowledge.read(access, { subject: { kind: "page", id: "p1" } })).round_chars_left, 60_000 - "试用手册".length);
});

test("A4-K read and grep recheck owner state after the receipt authority wait and write no late receipt", async t => {
  const f = await fixture(t);
  let state: "active" | "archived" = "active";
  const knowledge = new KnowledgeService({ cards: f.cards, search: (access, input) => f.search.query(access, input), sourceState: async () => state });
  for (const operation of ["read", "grep"] as const) {
    state = "active";
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const access = { ...f.access(round(`late-${operation}`)), beforeEffect: async () => { started.resolve(); await release.promise; } };
    const pending = operation === "read" ? knowledge.read(access, { subject: { kind: "page", id: "p1" } })
      : knowledge.grep(access, { pattern: "试用", subjects: [{ kind: "page", id: "p1" }] });
    const before = f.cards.receipts("a", { limit: 10, offset: 0 }).total;
    await started.promise; state = "archived"; release.resolve();
    if (operation === "read") await assert.rejects(pending, { code: "knowledge.unreadable" });
    else { const result = await pending; assert.ok("matches" in result); assert.deepEqual(result.matches, []); }
    assert.equal(f.cards.receipts("a", { limit: 10, offset: 0 }).total, before);
  }
});

test("D0036 subject pages count code points and never split emoji at a boundary", () => {
  const base = { subject: { kind: "note", id: "unicode" }, revision: "1", title: "😀".repeat(1001), content: "a".repeat(31999) + "😀" + "尾😀" };
  const caller = round(undefined);
  const first = subjectContextPage(base, { page_size: 32000 }, caller);
  assert.ok(first.next_cursor);
  const second = subjectContextPage(base, { cursor: first.next_cursor }, caller);
  assert.equal([...first.content].length, 32000);
  assert.ok(first.content.endsWith("😀"));
  assert.equal(second.content, "尾😀");
  assert.equal(first.content + second.content, base.content);
  assert.equal([...first.content, ...second.content].length, 32002);
  assert.equal(second.next_cursor, null);
  assert.equal(second.truncated, false);
  assert.equal(first.title, base.title);
});

test("D0036 knowledge consumes Unicode context pages with the same cursor unit as the owner", async t => {
  const f = await fixture(t);
  f.pages.set("unicode", { id: "unicode", title: "Unicode", body: "# First\n" + "a".repeat(31990) + "😀\n# End\n完整尾页😀", version: 1 });
  const access = f.access(round(undefined));
  const outline = await f.knowledge.outline(access, { subject: { kind: "page", id: "unicode" } });
  assert.equal(outline.owner_truncated, false);
  assert.deepEqual(outline.sections.map(section => section.title), ["First", "End"]);
  const ending = await f.knowledge.read(access, { subject: { kind: "page", id: "unicode" }, anchor: "h2" });
  assert.match(ending.text, /完整尾页😀/u);
});

test("read pages preserve whole characters and a short example fence stays in its longer code block", async t => {
  const f = await fixture(t);
  const subject = { kind: "page", id: "p1" };
  const access = f.access(round(undefined));
  f.pages.set("p1", { id: "p1", title: "P", body: "甲🙂乙", version: 2 });
  const read = (offset: number) => f.knowledge.read(access, { subject, offset, max_chars: 2 });
  const first = await read(0), second = await read(first.end), last = await read(second.end);
  assert.deepEqual([first.text, second.text, last.text], ["甲", "🙂", "乙"]);
  assert.deepEqual([first.remaining, second.remaining, last.remaining], [3, 1, 0]);
  f.pages.set("p1", { id: "p1", title: "P", version: 3,
    body: ["# Start", "~~~~md", "~~~", "# Example", "~~~~", "# End"].join("\n") });
  const outline = await f.knowledge.outline(access, { subject });
  assert.deepEqual(outline.sections.map(section => section.title), ["Start", "End"]);
});

for (const operation of ["read", "grep"] as const) {
  test("PMAT-12 exclusion during the final caller check leaves no text, receipt or usage for " + operation, async t => {
    const budget = new RoundBudget(), f = await fixture(t, budget);
    const subject = { kind: "page", id: "p1" };
    const base = f.access(round(operation));
    await f.search.query(base, { query: "试用", scope: "project", limit: 10 });
    await f.organizer.reconcile("a");
    assert.equal(f.cards.get("a", subject)?.excluded, false);
    let calls = 0;
    const access = { ...base, beforeEffect: async () => {
      if (++calls === 2) f.manage.exclude(person("a"), { subject, excluded: true });
    } };
    if (operation === "read") await assert.rejects(f.knowledge.read(access, { subject }), { code: "knowledge.excluded" });
    else {
      const value = await f.knowledge.grep(access, { subjects: [subject], pattern: "试用" });
      assert.deepEqual([value.matches, value.found, value.unread.map(item => item.subject)], [[], [], [subject]]);
    }
    assert.equal(f.cards.get("a", subject)?.excluded, true);
    assert.equal(f.manage.receipts(person("a"), {}).total, 0);
    assert.equal(budget.left(operation), 60_000);
  });
}

test("PMAT-43 a later source check cannot return a previously excluded result", async t => {
  const f = await fixture(t);
  const first = { kind: "page", id: "p1" }, last = { kind: "goal", id: "g1" };
  const access = f.access(round("list"));
  await f.search.query(access, { query: "试用", scope: "project", limit: 10 });
  await f.organizer.reconcile("a");
  const service = new KnowledgeService({ cards: f.cards, search: (asked, input) => f.search.query(asked, input),
    sourceState: async (_asked, subject) => {
      if (subject.id === last.id) f.manage.exclude(person("a"), { subject: first, excluded: true });
      return "active";
    },
  });
  const results = await service.activeResults(access, [{ subject: first }, { subject: last }]);
  assert.deepEqual(results, [{ subject: last }]);
});
