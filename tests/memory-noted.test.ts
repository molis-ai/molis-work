import assert from "node:assert/strict";
import test from "node:test";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import type { MemoryKept } from "@molis-ai/molis-work-contracts/services/memory";
import { AssistantMemoryBridge } from "../horizontal/assistant/dist/assistant-memory-bridge.js";
import { pageText } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

// Under the latest answer: what was kept since the person last spoke, in one folded line, and what can be done about it there (116-4).
type Noted = typeof import("../apps/workbench/src/browser/memory/noted.js");
const { keptSince, notedLine, notedLines, notedSince } = browserModule("memory/noted", { t: { text: pageText("zh") }, Intl, URL }) as Noted;
const place = { project_id: "river", title: "河岸 <放映会>" };
const change = (memory_id: string, now: string[] | null | undefined, more: Partial<MemoryKept> = {}) => ({ change_id: "change-" + memory_id, kind: "auto_kept", memory_id, spaces: ["river"], text: "通知里别用感叹号", at: "2026-12-29T08:00:05.000Z", state: "active", undoable: true, ...(now === undefined ? {} : { now }), ...more }) as MemoryKept;
const words = (html: string) => html.replace(/<[^>]+>/gu, "|").replace(/\|+/gu, "|"), acts = (html: string) => [...html.matchAll(/data-memory-noted="(\w+)"/gu)].map(match => match[1]);
const line = (html: string) => words(/<summary[^>]*>(.*?)<\/summary>/u.exec(html)?.[1] ?? "").replaceAll("|", "");

test("one line, closed: one memory is named, several are counted, and none draws nothing", () => {
  assert.equal(notedLine([], place), "");
  const one = notedLine([change("a", ["river"])], place), two = notedLine([change("a", ["river"]), change("b", ["river"], { text: "先写时间" })], place);
  assert.equal(line(one), "已记录「通知里别用感叹号」"); assert.equal(line(two), "已记录 2 条记忆");
  for (const html of [one, two]) { assert.equal(html.match(/<details/gu)?.length, 1); assert.doesNotMatch(html, /<details open/u); }
  assert.match(words(two), /通知里别用感叹号.*先写时间/su, "opened, each is there in full");
  assert.match(notedLine([change("a", ["river"], { text: "<b>粗</b>" })], place), /已记录「&lt;b&gt;粗&lt;\/b&gt;」/u);
});

test("opened, it says where a memory is used now; only the person widens it, and it can be taken back", () => {
  const here = notedLine([change("a", ["river"])], place);
  assert.match(here, /已保存在「河岸 &lt;放映会&gt;」。/u); assert.deepEqual(acts(here), ["everywhere", "undo"]);
  const wide = notedLine([change("a", ["*"], { undoable: false })], place);
  assert.match(words(wide), /适用于所有空间。/u); assert.deepEqual(acts(wide), ["undo"], "nothing left to widen");
  assert.match(words(notedLine([change("a", [PERSONAL_SPACE_PROJECT_ID])], place)), /已保存在我的工作台。/u);
  assert.match(words(notedLine([change("a", ["river", "boat"])], place)), /适用于 2 个项目。/u);
  assert.match(words(notedLine([change("a", ["boat"])], place)), /适用于 1 个项目。/u, "moved to another project, it is not said to be in this one");
  assert.match(words(notedLine([change("a", undefined)], place)), /已保存在「/u, "not read just now, it is where it was kept");
  assert.deepEqual(acts(notedLine([change("a", ["river"], { kind: "auto_replaced", undoable: false })], place)), ["everywhere"], "changed since: no way back to the older one");
});

test("the line keeps to one line however long the words are, and counts only what is still kept", () => {
  assert.match(notedLine([change("a", ["river"], { text: "第一段\n\n第二段".repeat(40) })], place), /<div class="mw-process"[^>]* data-brief/u);
  const undone = change("a", ["river"], { state: "undone" });
  assert.equal(line(notedLine([undone], place)), "已撤销，没有记录"); assert.deepEqual(acts(notedLine([undone], place)), []);
  assert.equal(line(notedLine([undone, change("b", ["river"])], place)), "已记录 1 条记忆");
  assert.equal(line(notedLine([change("a", ["river"], { kind: "auto_replaced", state: "undone" })], place)), "这次更改当前未生效。", "the older one is back in force: it is not said that nothing is kept");
  const lost = (more: Partial<MemoryKept>) => words(notedLine([change("a", ["river"], { text: "", ...more })], place));
  assert.match(lost({ text_expired: true }), /已多次修改/u); assert.match(lost({ text_unreadable: true }), /暂时无法显示/u); assert.match(lost({}), /已被删除/u);
});

test("it stands under the latest answer once that is over, and counts from where the person last spoke", () => {
  const first = { run_id: "1", started_at: "2026-12-29T08:01:00.000Z", phase: "completed" } as const;
  const next = { ...first, run_id: "2", started_at: "2026-12-29T08:02:00.000Z" };
  assert.equal(notedSince([], "1"), undefined);
  assert.equal(notedSince([first, next], "1"), undefined, "the earlier answer no longer carries the line");
  assert.equal(notedSince([first, next], "2"), next.started_at);
  assert.equal(notedSince([first, { ...next, phase: "running" }], "2"), undefined, "their next message takes the line away");
  assert.equal(notedSince([first, next, { ...next, run_id: "3", written_by: "host", started_at: "later" },
    { ...next, run_id: "4", goes_on: true, started_at: "last" }], "4"), next.started_at);
  assert.equal(notedSince([{ ...first, written_by: "host", phase: "unknown" }], "1"), first.started_at);
});

test("only what was kept since the person last spoke, one for each memory in the order it was", () => {
  const since = "2026-12-29T08:00:00.000Z", at = (second: number) => `2026-12-29T08:00:0${second}.000Z`;
  const all = [change("c", ["river"], { at: at(4) }), change("b", ["river"], { at: at(3), change_id: "later", kind: "auto_replaced" }), change("b", ["river"], { at: at(2) }), change("old", ["river"], { at: "2026-12-29T07:59:59.999Z" })];
  const ids = (from: readonly MemoryKept[], at: string) => [...keptSince(from, at)].map(one => one.change_id);
  assert.deepEqual(ids(all, since), ["later", "change-c"]);
  for (const kind of ["auto_disabled", "removed", "merged", "edited", "spaces"] as const) assert.deepEqual(ids([change("a", ["river"], { kind })], since), [], kind);
  assert.deepEqual(ids(all, "2026-12-29T08:00:05.000Z"), [], "their next message begins anew");
  assert.deepEqual(ids([change("a", null)], since), [], "forgotten elsewhere, or taken in by another: nothing left to say of it");
  const again = [change("b", ["river"], { at: at(3), change_id: "later", kind: "auto_replaced", state: "undone" }), change("b", ["river"], { at: at(2) })];
  assert.deepEqual(ids(again, since), ["change-b"], "changed again and only that taken back: the first is what is kept");
});

test("what the night added has a line of its own under the answer, with the same ways to widen it and take it back", () => {
  const since = "2026-12-30T08:00:00.000Z", said = change("a", ["river"], { at: "2026-12-30T08:00:02.000Z" }), night = (id: string, more: Partial<MemoryKept> = {}) => change(id, ["river"], { at: "2026-12-30T04:00:00.000Z", night: true, text: "通知先写要做什么", ...more });
  const lines = (...all: MemoryKept[]) => [...notedLines(all, since, place).matchAll(/<summary[^>]*>(.*?)<\/summary>/gu)].map(match => match[1]!.replace(/<[^>]+>/gu, ""));
  assert.deepEqual(lines(said), ["已记录「通知里别用感叹号」"]);
  assert.deepEqual(lines(night("p")), ["夜间整理时记录了「通知先写要做什么」"]);
  assert.deepEqual(lines(night("p"), said, night("q")), ["已记录「通知里别用感叹号」", "夜间整理时记录了 2 条记忆"]);
  assert.deepEqual(acts(notedLines([night("p")], since, place)), ["everywhere", "undo"]);
  assert.deepEqual(lines(night("p", { now: null })), [], "forgotten elsewhere since");
  assert.deepEqual(lines(night("p", { change_id: "anew", kind: "auto_replaced", text: "通知先写要做什么、什么时候" }), night("p")), ["夜间整理时记录了「通知先写要做什么、什么时候」"], "written anew the next night, it is one memory");
});

test("the Assistant's page asks for the night's once for each latest answer, and again only when memories change", async () => {
  const asked: string[] = []; let drawn = 0, answer: MemoryKept[] = [change("n", ["river"], { night: true }), change("a", ["river"])];
  const { nightLine } = browserModule("memory/night-line", { t: { text: pageText("zh") }, URLSearchParams, encodeURIComponent, molisWorkRequest: async (path: string) => { asked.push(path); return { kept: answer, place: {} }; } }) as typeof import("../apps/workbench/src/browser/memory/night-line.js");
  const line = nightLine({ drawn: () => { drawn++; }, signal: new AbortController().signal }), work = { kind: "assistant", id: "w1", project_id: "river" }, since = "2026-12-30T08:00:00.000Z", settle = () => new Promise(done => setImmediate(done));
  assert.equal(line.under(work, since).length, 0);
  line.under(work, since); await settle();
  assert.deepEqual([[...line.under(work, since)].map(one => one.memory_id), drawn, asked], [["n"], 1, [`/projects/river/api/memory/sessions/assistant/w1/kept?since=${encodeURIComponent(since)}`]]);
  answer = []; await line.reload();
  assert.deepEqual([line.kept().length, asked.length], [0, 2]);
  line.under(work, "2026-12-30T09:00:00.000Z"); await settle();
  assert.equal(asked.length, 3, "their next message begins anew");
});

test("taken back, the same line brings it back until its minute is over; an answer that fails loses neither", async () => {
  const sent: string[] = [], timers: (() => void)[] = [], told: string[] = []; let fail = false, over = false, reloads = 0;
  const { keptSince: visible, notedLine: draw, notedAnswers } = browserModule("memory/noted", { t: { text: pageText("zh") }, Intl, URL, crypto, encodeURIComponent, document: { dispatchEvent: (event: { type: string }) => { told.push(event.type); } }, CustomEvent,
    window: { setTimeout: (run: () => void) => { timers.push(run); } } }) as Noted;
  // Forgotten, the service gives none of its words any more.
  const one = change("a", ["river"]), gone = change("a", null, { text: "" }), shown = (now: MemoryKept) => acts(draw(visible([now], ""), place));
  const lastRead = [one], overnight = [change("a", ["river"], { night: true }), change("b", ["river"], { night: true })];
  let painted = "";
  const { takeBack, keepAfterAll } = notedAnswers({ conversation: () => "river", kept: () => lastRead, nightly: () => overnight, reload: async () => {
    reloads++;
    painted = draw(visible(lastRead, ""), place);
    if (over) throw new Error("read offline");
  },
    post: async path => { sent.push(path); if (fail) throw new Error("offline"); return { forget_id: "gone-1", until: new Date(Date.now() + (over ? -1 : 60_000)).toISOString() }; } });
  await takeBack(one);
  assert.deepEqual([shown(gone), reloads, told, sent], [["again"], 1, ["molis-work:memory-changed"], ["/forget"]]);
  assert.equal(line(draw([gone], place)), "已撤销，没有记录"); assert.match(words(draw([gone], place)), /通知里别用感叹号/u, "which one can come back is still said");
  fail = true; await assert.rejects(keepAfterAll(one), /offline/); assert.deepEqual(shown(gone), ["again"]);
  fail = false; await keepAfterAll(one); assert.equal(sent.at(-1), "/forget/gone-1/undo"); assert.deepEqual(shown(one), ["everywhere", "undo"]);
  over = true;
  await assert.rejects(takeBack(one), /read offline/);
  timers.at(-1)!();
  assert.equal(painted, "", "neither the words nor the old actions reappear if both reads failed");
  assert.deepEqual(shown(gone), [], "its minute is over");
  assert.deepEqual(overnight.map(one => one.memory_id), ["b"], "the night must also drop those words, without losing its other memories");
  over = false;
  assert.equal(draw(visible([gone], ""), place), "", "the forgotten words are no longer shown either");
  await takeBack(change("b", ["river"], { kind: "auto_replaced" })); assert.equal(sent.at(-1), "/changes/change-b/undo", "what replaced an older one goes back to it");
});

for (const late of ["first timer", "restore receipt", "another conversation"]) {
  test("the minute to keep a memory belongs to each request: " + late, async () => {
    let now = Date.parse("2026-12-01T12:00:00.000Z"), count = 0;
    const timers: { run(): void; at: number }[] = [], requests: string[] = [], reads: string[] = [];
    const wait = Promise.withResolvers<void>();
    const { keptSince: visible, notedLine: draw, notedAnswers } = browserModule("memory/noted", {
      t: { text: pageText("zh") }, Intl, URL, crypto, CustomEvent, document: new EventTarget(),
      Date: class extends Date { static override now() { return now; } },
      window: { setTimeout(run: () => void, delay: number) { timers.push({ run, at: now + delay }); } },
    }) as Noted;
    const one = change("a", ["river"]);
    let work = "river";
    const line = (id: string) => acts(draw(visible([change(id, null)], ""), place));
    const { takeBack, keepAfterAll } = notedAnswers({
      conversation: () => work, kept: () => [one], reload: async () => { reads.push(work); },
      post: async path => {
        requests.push(path);
        if (path.endsWith("/undo")) {
          if (late === "restore receipt" && count === 1) await wait.promise;
          return {};
        }
        const result = { forget_id: "gone-" + ++count, until: new Date(now + 60_000).toISOString() };
        if (late === "another conversation" && count === 2) await wait.promise;
        return result;
      },
    });
    await takeBack(one);
    now += 10_000;
    const restored = keepAfterAll(one);
    if (late === "restore receipt") {
      const duplicate = keepAfterAll(one);
      assert.equal(requests.length, 2, "the other button does not submit the same request again");
      await duplicate;
      now = timers[0]!.at;
      timers[0]!.run();
    }
    else await restored;
    now += 20_000;
    const second = takeBack(one);
    if (late === "another conversation") {
      const duplicate = takeBack(one);
      assert.equal(requests.length, 3);
      await duplicate;
      work = "boat";
      wait.resolve();
      await second;
      assert.deepEqual(line("b"), []);
      assert.ok(!reads.includes("boat"));
      work = "river";
    } else await second;
    assert.deepEqual(line("a"), ["again"]);
    if (late === "restore receipt") { wait.resolve(); await restored; }
    else {
      const countBefore = reads.length;
      now = timers[0]!.at; timers[0]!.run();
      assert.equal(reads.length, countBefore, "the old timer must not refresh the newer receipt");
    }
    assert.ok(now < timers[1]!.at);
    assert.deepEqual(line("a"), ["again"]);
    await keepAfterAll(one);
    assert.deepEqual(requests, ["/forget", "/forget/gone-1/undo", "/forget", "/forget/gone-2/undo"]);
    assert.deepEqual(line("a"), []);
  });
}

test("a work a plugin carries is told what was kept in the plugin's conversation too, once each, the latest first", async () => {
  const asked: object[] = [], own = change("a", undefined, { at: "2026-12-29T08:00:01.000Z" }), there = change("b", undefined, { at: "2026-12-29T08:00:03.000Z" });
  const memory = { changes: async (_caller: unknown, filter: { work_id?: string; session_id?: string }) => { asked.push(filter); return filter.session_id ? [there, own] : [own]; }, list: async () => ({ items: [{ memory_id: "a", spaces: ["river"] }] }) };
  const bridge = new AssistantMemoryBridge({} as never, { memory: () => memory } as never, "person", new Map(), new Set(), {} as never);
  const work = { work_id: "w1", created_at: "2026-12-29T07:00:00.000Z", scope: { kind: "project", project_id: "river" }, session_id: "s1", executor: { kind: "plugin", runtime_session_id: "theirs" } };
  const { changes } = await bridge.memoryTrail(work as never, [], new Map());
  assert.deepEqual(changes.map(one => [one.memory_id, one.now]), [["b", null], ["a", ["river"]]]);
  assert.deepEqual(asked, [{ work_id: "w1", limit: 20 }, { session_id: "theirs", since: work.created_at, limit: 20 }]);
  asked.length = 0; await bridge.memoryTrail({ ...work, executor: { kind: "assistant" } } as never, [], new Map());
  assert.deepEqual(asked, [{ work_id: "w1", limit: 20 }], "its own rounds all name the work");
});

test("P2-3(4) aborting signal clears the 60s undo timeout and prevents detached reloads or memory-changed events", async () => {
  const cleared: number[] = [], fired: (() => void)[] = [], told: string[] = [];
  let reloads = 0, nextTimer = 1;
  const { notedAnswers } = browserModule("memory/noted", {
    t: { text: pageText("zh") }, Intl, URL, crypto, encodeURIComponent, CustomEvent,
    document: { dispatchEvent: (event: { type: string }) => { told.push(event.type); } },
    window: {
      setTimeout: (run: () => void) => { fired.push(run); return nextTimer++; },
      clearTimeout: (id: number) => { cleared.push(id); },
    },
  }) as Noted;
  const ac = new AbortController();
  const one = change("a", ["river"]);
  const { takeBack } = notedAnswers({
    signal: ac.signal,
    conversation: () => "river", kept: () => [one],
    reload: async () => { reloads++; },
    post: async () => ({ forget_id: "gone-abort", until: new Date(Date.now() + 60_000).toISOString() }),
  });

  await takeBack(one);
  assert.equal(reloads, 1);
  assert.equal(told.length, 1);
  assert.equal(fired.length, 1);

  ac.abort();
  assert.deepEqual(cleared, [1], "pending 60s undo timer must be cleared on abort");
  // Even if a stale timer callback were invoked after abort, it must be a no-op.
  fired[0]!();
  assert.equal(reloads, 1, "aborted view must not reload");
  assert.equal(told.length, 1, "aborted view must not dispatch molis-work:memory-changed");
});

test("User Decision 5 memory card renders naming empty guidance and always-reference usage notice at threshold", () => {
  type Page = typeof import("../apps/workbench/src/browser/memory/page.js");
  type Words = typeof import("../apps/workbench/src/browser/memory/words.js");
  const zh = pageText("zh");
  const text = (key: string, args?: Record<string, string | number>) => {
    if (key === "workbench.memory-page.naming-empty") return "还没有命名习惯。可以直接告诉助理，例如「以后对话名写成『事｜要点』」。";
    if (key === "workbench.memory-page.always-usage-notice") return `已设置 ${args?.count} 条「每次都参考」的记忆，都会随每轮对话发送，可能会增加模型用量。`;
    return zh(key, args as never);
  };
  const { ALWAYS_USAGE_NOTICE_AT, NAMING_CARD_ID } = browserModule("memory/words", { t: { text }, Intl, URL }) as Words;
  const { cardHtml } = browserModule("memory/page", { t: { text }, Intl, URL }) as Page;
  const emptyState = { category: "", query: undefined, selected: new Set<string>(), opened: new Set<string>(), adding: undefined, choosing: undefined };

  const namingEmpty = cardHtml(NAMING_CARD_ID, "命名习惯", [], emptyState, undefined, true, 0);
  assert.match(namingEmpty, /还没有命名习惯。可以直接告诉助理，例如「以后对话名写成『事｜要点』」。/u);
  const genericEmpty = cardHtml("system.assistant/conversation/notices", "写通知", [], emptyState, undefined, true, 0);
  assert.match(genericEmpty, /此卡片中还没有记忆。/u);

  const row = (n: number) => ({
    memory_id: `m-${n}`, version: 1, text: `规则 ${n}`, cards: ["c1"], spaces: ["*"], kind: "convention", source: "manual",
    basis: "explicit", state: "active" as const, state_reason: null, expires_at: null, always: true as const,
    looked_at: "2026-12-29T00:00:00.000Z", character: null, said: null,
  });
  const below = cardHtml("c1", "写通知", [row(1)], emptyState, undefined, true, ALWAYS_USAGE_NOTICE_AT - 1);
  assert.match(below, /data-memory-always-group/u);
  assert.doesNotMatch(below, /data-memory-always-notice/u);

  const atThreshold = cardHtml("c1", "写通知", [row(1)], emptyState, undefined, true, ALWAYS_USAGE_NOTICE_AT);
  assert.match(atThreshold, /data-memory-always-notice/u);
  assert.match(atThreshold, new RegExp(`已设置 ${ALWAYS_USAGE_NOTICE_AT} 条「每次都参考」`, "u"));

  // What goes along with its card is in use every day, though no AI ever has to look it up.
  const noted = (n: number, looked_at: string) => ({ ...row(n), always: undefined, source: "auto" as const, looked_at }), rows = [noted(1, "2000-01-01T00:00:00.000Z"), noted(2, new Date().toISOString())];
  assert.match(cardHtml("c1", "工作方式", rows, emptyState, undefined, true), /近期未使用/u);
  const given = cardHtml("c1", "工作方式", rows, emptyState, undefined, true, 0, true);
  assert.doesNotMatch(given, /近期未使用/u); assert.match(given, /data-memory-card-always/u);
});

test("P2-6(1) kit selection applyBatch stops posting setState once disposed or kit changes", async () => {
  type Selection = typeof import("../apps/workbench/src/browser/kit/selection.js");
  const requests: string[] = [];
  let onFirstRequest: (() => void) | undefined;
  const { selectionAction } = browserModule("kit/selection", {
    t: { text: (key: string) => key },
    molisWorkRequest: async (url: string, opts: { body: { skill_id: string; state: string } }) => {
      requests.push(`${url}:${opts.body.skill_id}:${opts.body.state}`);
      onFirstRequest?.();
      return { skill: { ref: { install_id: "inst", skill_id: opts.body.skill_id }, state: opts.body.state } };
    },
  }) as Selection;
  const makeSkill = (id: string) => ({ kind: "skill", skill: { ref: { install_id: "inst", skill_id: id }, state: "manual" } });
  const kit = { byKey: new Map([["k1", makeSkill("s1")], ["k2", makeSkill("s2")], ["k3", makeSkill("s3")]]) };
  let draws = 0, says = 0;
  const rt = {
    disposed: false,
    project: "p1",
    kit,
    view: { kind: "skill", busy: false, batch: new Set(["k1", "k2", "k3"]) },
    body: { querySelector: () => null },
    search: { value: "", focus: () => {} },
    draw: () => { draws++; },
    say: () => { says++; },
    fail: () => {},
    reload: async () => {},
  };
  onFirstRequest = () => { rt.disposed = true; };
  await selectionAction(rt as never, "batch-state", "auto");
  assert.equal(requests.length, 1, "must stop sending setState POSTs after rt.disposed becomes true");
  assert.equal(says, 0, "must not announce batch-saved after disposal");
  assert.equal(draws, 1, "must not redraw after disposal");
});

test("P2-3(2) & P2-8(1) mountPast preserves page 2+ results on past-again and guards keydown with IME", async () => {
  type Past = typeof import("../apps/workbench/src/browser/memory/past.js");
  const requests: string[] = [];
  const win = new EventTarget() as EventTarget & { setTimeout: typeof setTimeout };
  win.setTimeout = setTimeout;
  const doc = new EventTarget() as EventTarget & { body: { dataset: Record<string, string> }; activeElement: unknown };
  doc.body = { dataset: { projectId: "river" } };
  doc.activeElement = null;
  const foundBox = { innerHTML: "", contains: () => false, querySelectorAll: () => [] };
  const statusBox = { textContent: "" };
  const findInput = { value: "memo", matches: (sel: string) => sel === "[data-past-find]", focus: () => {} };
  const root = Object.assign(new EventTarget(), {
    innerHTML: "",
    scrollTop: 0,
    contains: () => false,
    querySelector: (sel: string) => sel === "[data-past-found]" ? foundBox : sel === "[data-past-status]" ? statusBox : sel === "[data-past-find]" ? findInput : null,
    querySelectorAll: () => [],
  });
  const hit = (id: string, at: string) => ({
    conversation: id, outside: true, project_id: "river", title: id, with: "Codex",
    last_activity_at: at, passages: [{ round: "r1", who: "person", text: `memo ${id}` }], more: 0,
  });
  let outsideCalls = 0;
  const { mountPast } = browserModule("memory/past", {
    t: { text: pageText("zh") }, Intl, URL, URLSearchParams, encodeURIComponent, AbortController, AbortSignal, performance,
    clearTimeout, window: win, document: doc, format: { list: (items: string[]) => items.join("、"), date: (iso: string) => iso.slice(5, 10) },
    molisWorkRequest: async (url: string) => {
      requests.push(url);
      const params = new URL(url, "http://local").searchParams;
      if (params.get("from") === "molis") return { conversations: [], next_cursor: null, sources: [{ name: "Molis", looked: "all" }] };
      outsideCalls++;
      if (outsideCalls === 1) return { conversations: [hit("p1", "2026-12-29T08:03:00.000Z")], next_cursor: "cursor-p2", sources: [{ name: "Codex", outside: "codex", looked: "partly", reason: "time", left: 1 }] };
      if (params.get("cursor") === "cursor-p2") return { conversations: [hit("p2", "2026-12-29T08:02:00.000Z")], next_cursor: "cursor-p3", sources: [{ name: "Codex", outside: "codex", looked: "partly", reason: "time", left: 1 }] };
      if (params.get("cursor") === "cursor-p3") return { conversations: [hit("p3", "2026-12-29T08:01:00.000Z")], next_cursor: null, sources: [{ name: "Codex", outside: "codex", looked: "all" }] };
      // past-again reloads page 1 without cursor
      return { conversations: [hit("p1-fresh", "2026-12-29T08:04:00.000Z")], next_cursor: "cursor-p2", sources: [{ name: "Codex", outside: "codex", looked: "all" }] };
    },
  }) as Past;

  const ev = (type: string, props: Record<string, unknown> = {}) => {
    const event = new Event(type);
    for (const [k, v] of Object.entries(props)) Object.defineProperty(event, k, { value: v, configurable: true });
    return event;
  };
  let backed = 0;
  const stop = mountPast(root as never, { query: "memo", back: () => { backed++; }, openItem: () => {} });
  const flush = () => new Promise<void>(resolve => setImmediate(resolve));
  await flush();
  assert.match(foundBox.innerHTML, /outside p1/u);

  const clickAct = (act: string, arg: string) => {
    const btn = { dataset: { memoryAct: act, memoryArg: arg }, closest: () => btn };
    root.dispatchEvent(ev("click", { target: btn }));
  };
  clickAct("past-more", "outside");
  await flush();
  assert.match(foundBox.innerHTML, /outside p1/u);
  assert.match(foundBox.innerHTML, /outside p2/u);

  // Clicking past-again must NOT wipe page 2 or reset the page-2 cursor back to page 1.
  clickAct("past-again", "outside");
  await flush();
  assert.match(foundBox.innerHTML, /outside p1-fresh/u);
  assert.match(foundBox.innerHTML, /outside p1/u);
  assert.match(foundBox.innerHTML, /outside p2/u, "page 2 results must remain after past-again");

  clickAct("past-more", "outside");
  await flush();
  assert.match(foundBox.innerHTML, /outside p3/u, "past-more after past-again must keep advancing from page 2 cursor");

  // IME guard: Escape/Enter during composition or immediate compositionend tail must be ignored.
  const callsBeforeIme = requests.length;
  root.dispatchEvent(ev("compositionstart"));
  root.dispatchEvent(ev("keydown", { key: "Escape", target: findInput, preventDefault() {}, stopPropagation() {} }));
  root.dispatchEvent(ev("keydown", { key: "Enter", target: findInput, preventDefault() {}, stopPropagation() {} }));
  assert.equal(backed, 0, "Escape during IME composition must not exit past view");
  assert.equal(requests.length, callsBeforeIme, "Enter during IME composition must not re-search");

  const now = performance.now();
  root.dispatchEvent(ev("compositionend", { timeStamp: now, target: { closest: () => null } }));
  root.dispatchEvent(ev("keydown", { key: "Escape", timeStamp: now + 10, target: findInput, preventDefault() {}, stopPropagation() {} }));
  assert.equal(backed, 0, "Escape in IME tail window must not exit past view");

  root.dispatchEvent(ev("keydown", { key: "Escape", timeStamp: now + 600, target: findInput, preventDefault() {}, stopPropagation() {} }));
  assert.equal(backed, 1, "Escape after IME tail window closes past view");
  stop();
});
