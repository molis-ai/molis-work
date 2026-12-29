import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { MiniElement } from "./fixtures/mini-element.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { chinesePagePacks, pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

async function panel(t: TestContext, request: object = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const root = new MiniElement("section"), document = new EventTarget();
  const field = () => root.querySelector("[data-make-find]")!;
  const targets = () => root.querySelector("[data-make-targets]")!;
  let previous: MiniElement | null;
  const text = pageTextForPacks("zh", chinesePagePacks());
  const realm = {
    Element: MiniElement, HTMLInputElement: MiniElement, window: new EventTarget(), AbortController, crypto, setTimeout, clearTimeout,
    matchMedia: () => ({ matches: false }), t: Object.assign(text, { text }), molisWorkRequest: { text: (error: Error) => error.message },
    document: Object.assign(document, { createElement: () => root, body: new MiniElement("body"), adoptedStyleSheets: [] }),
    listArg: (items: string[]) => items.join("、"),
    addEventListener() {}, innerWidth: 1200, innerHeight: 800, CSSStyleSheet: class { replaceSync() {} },
    molisWorkMake: undefined as { open(options: object): void } | undefined,
  };
  browserModule("contextual/make", realm);
  const searches = new Map<string, PromiseWithResolvers<object>>(), added: string[] = [], made: string[] = [];
  const search = (query: string) => {
    const answer = Promise.withResolvers<object>();
    searches.set(query, answer);
    return answer.promise;
  };
  realm.molisWorkMake!.open({
    rect: () => null, done() {}, failed: assert.fail, back() {},
    from: { focus: { targets: [{ text: "选中的原文" }] }, key: "test" },
    api: {
      draft: async () => ({ title: "创建", input: { title: "选中的原文" }, form: [
        { field: "title", label: "标题", value: "选中的原文", kind: "line", state: "ready" },
        { field: "link", label: "目标", value: "", kind: "object", state: "missing", required: true, item_kind: "goal" },
      ] }),
      find: (_focus: unknown, query: string) => search(query),
      references: (_kinds: unknown, query: string) => search(query),
      put: async (_focus: unknown, target: { subject: { id: string } }) => { added.push(target.subject.id); return {}; },
      make: async (_draft: unknown, rows: { link: string }[]) => { made.push(rows[0]!.link); return { made: [{}] }; },
    },
    ...request,
  });
  await settle();
  const click = (make: string, key = "") => {
    const button = root.querySelector(`[data-make="${make}"]${key ? `[data-key="${key}"]` : ""}`);
    if (!button && make === "take" && previous) root.dispatchEvent({ type: "click", target: previous });
    else { assert.ok(button, make); button.click(); }
  };
  const input = (node: MiniElement, value: string | boolean) => {
    if (typeof value === "string") node.value = value; else node.checked = value;
    node.dispatchEvent({ type: "input" });
  };
  const type = (value: string) => input(field(), value);
  const lookup = (value: string) => { type(value); t.mock.timers.runAll(); };
  const keydown = (key: string, target: MiniElement) => {
    const event = { type: "keydown", target, key, stopPropagation() {} };
    root.dispatchEvent(event);
  };
  const reply = async (query: string) => {
    searches.get(query)!.resolve({ targets: [{ subject: { id: query }, title: query, plugin_title: "文档", verb: "添加" }] });
    await settle();
    previous = root.querySelector("[data-make=take]");
  };
  const escape = () => keydown("Escape", root);
  const enter = () => {
    const target = root.querySelector("[data-make=take]");
    let focused = false;
    if (target) target.focus = () => { focused = true; };
    keydown("Enter", field());
    return focused;
  };
  const leave = () => document.dispatchEvent(new Event("molis-work:place-changed"));
  const keep = (at: number, checked: boolean) => input(root.querySelector(`[data-row="${at}"][data-keep]`)!, checked);
  const edit = (at: number, value: string) => input(root.querySelector(`[data-row="${at}"][data-field=title]`)!, value);
  const make = async () => { click("make"); await settle(); };
  return { targets, added, made, searches, lookup, click, type, enter, reply, root, keep, edit, escape, leave, make };
}

type Entry = { title: string; request_id: string };
type Card = { title: string; detail: string; actions: { label: string; run(): Promise<void> }[]; dismiss?(): void };

const line = (title: string, request_id: string) => ({
  input: { title, request_id }, form: [{ field: "title", value: title, label: "标题", kind: "line", state: "ready" }],
});

for (const split of [false, true]) test(`a lost to-do receipt survives editing away and back (${split ? "matching rows" : "one row"})`, async t => {
  const { openTodoStore } = await import("./fixtures/plugin-home-stores.js");
  const home = mkdtempSync(join(tmpdir(), "contextual-todo-")), store = openTodoStore(home, undefined, "alpha");
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const access = { actor: "user", actorId: "test" } as const, attempts: Entry[][] = [];
  const page = await panel(t, { api: {
    draft: async ({ request_id, several }: { request_id: string; several?: boolean }) => ({
      ...line("甲", request_id), title: "记成待办", multiple: true,
      items: several ? [line("甲", request_id + ":1"), line("甲", request_id + ":2")] : undefined,
    }),
    make: async (_: unknown, rows: Entry[]) => {
      attempts.push(Array.from(rows));
      if (attempts.length === 2) throw new Error("未能创建");
      const made = rows.map(row => ({ subject: { kind: "todo_item", id: store.create(row, access).item.id } }));
      if (attempts.length === 1) throw new Error("回执丢失");
      return { made };
    },
  } });
  if (split) { page.click("split"); await settle(); }
  await page.make();
  const saved = store.list(access);
  assert.deepEqual(saved.map(row => row.title), split ? ["甲", "甲"] : ["甲"]);
  assert.ok(page.root.textContent.includes("回执丢失"));
  page.edit(0, "乙"); await page.make();
  page.edit(0, "甲"); await page.make();
  assert.equal(page.root.isConnected, false);
  assert.deepEqual(store.list(access).map(row => row.id), saved.map(row => row.id));
  assert.deepEqual(attempts[1]!.map(row => row.title), split ? ["乙", "甲"] : ["乙"]);
  assert.notEqual(attempts[1]![0]!.request_id, attempts[0]![0]!.request_id);
  assert.deepEqual(attempts[2], attempts[0]);
});

async function splitMove(t: TestContext, onlySecond = false) {
  const cards: Card[] = [], attempts: Entry[][] = [], undos: string[] = [], dismissed: string[] = [];
  const text = pageTextForPacks("zh", chinesePagePacks());
  const card = (title: string, detail: string, actions: Card["actions"], _tone: string, dismiss?: () => void) => cards.push({ title, detail, actions, dismiss });
  const { createCards } = browserModule("contextual/choices", { t: { text }, molisPlacement: { card } });
  const lives = new Set<string>(), refused = new Set(["乙", "丙"]);
  const gate = Promise.withResolvers<void>();
  const original = "甲与乙与丙";
  const draft = (title: string) => ({
    title: "记下", provider_title: "随手记", ...line(title, crypto.randomUUID()), multiple: true,
    destinations: [{ key: "test", title: "记下", plugin_title: "随手记", multiple: true }, { key: "other", title: "添加", plugin_title: "待办" }],
  });
  const state = { changed: false, wait: false, offline: false };
  const api = {
    draft: async ({ several, key }: { several?: boolean; key: string }) => several
      ? { ...draft(original), items: ["甲", "乙", "丙", "不选择"].map(draft) } : draft(key === "other" ? "另一处" : original),
    make: async (_: unknown, rows: Entry[]) => {
      attempts.push(Array.from(rows));
      if (state.wait) await gate.promise;
      if (state.offline) throw new Error("读取失败");
      if (rows.length === 1 && refused.has(rows[0]!.title)) throw new Error("未能创建");
      return { made: rows.map(({ title }) => {
        if (refused.has(title)) return { error: "未能创建" };
        lives.add(title);
        return { subject: { kind: "note", id: title }, undo_token: title };
      }) };
    },
    undo: async (token: string) => {
      undos.push(token);
      if (state.changed && token === original || !lives.delete(token)) throw new Error("已修改");
    },
    dismissUndo: async (token: string) => { dismissed.push(token); },
  };
  const { finished, failed } = createCards(api, {}, assert.fail);
  const page = await panel(t, { api, done: finished, failed });
  const run = async (entry: Card, key: string) => {
    const action = entry.actions.find(item => item.label === text(key));
    assert.ok(action);
    await action.run();
    entry.dismiss?.();
    await settle();
  };
  await page.make();
  await run(cards.pop()!, "workbench.make.move");
  page.click("split");
  await settle();
  page.keep(3, false);
  if (onlySecond) { page.keep(0, false); page.keep(2, false); }
  await page.make();
  return { ...page, cards, text, run, lives, refused, attempts, gate, state, original, undos, dismissed };
}

test("moving a split waits for every originally checked row and retries only outstanding choices", async t => {
  const p = await splitMove(t);
  assert.deepEqual([...p.lives], [p.original, "甲"]);
  assert.deepEqual(p.undos, []);
  assert.ok(p.root.innerHTML.includes(p.text("workbench.make.move-progress", { made: 1, left: 2 })));
  assert.ok(p.root.innerHTML.includes(p.text("workbench.make.retry-n", { n: 2 })));
  assert.ok(!p.root.innerHTML.includes("不选择"));
  p.keep(1, false);
  p.state.offline = true;
  await p.make();
  assert.ok(p.root.innerHTML.includes("读取失败"));
  p.state.offline = false;
  p.refused.clear();
  await p.make();
  assert.deepEqual([...p.lives], [p.original, "甲", "乙"]);
  assert.ok(p.root.innerHTML.includes(p.text("workbench.make.move-progress", { made: 2, left: 1 })));
  assert.equal(p.root.querySelector("[data-keep]")?.checked, false);
  await p.make();
  assert.equal(p.attempts.length, 4);
  p.keep(0, true);
  await p.make();
  assert.deepEqual(p.attempts.map(rows => rows.map(row => row.title)), [[p.original], ["甲", "乙", "丙"], ["乙"], ["乙"], ["丙"]]);
  assert.equal(new Set([p.attempts[1]![1]!, p.attempts[2]![0]!, p.attempts[3]![0]!].map(row => row.request_id)).size, 1);
  assert.deepEqual(p.undos, [p.original]);
  assert.deepEqual([...p.lives], ["甲", "乙", "丙"]);
  const created = p.cards.at(-1)!;
  assert.equal(created.title, p.text("workbench.make.made-n", { n: 3 }));
  await p.run(created, "workbench.context-bus.undo");
  assert.deepEqual([...p.lives], []);
  assert.deepEqual(p.undos, [p.original, "甲", "乙", "丙"]);
  assert.deepEqual(p.dismissed, []);
});

test("a split with just one choice keeps that choice on a refused write", async t => {
  const p = await splitMove(t, true);
  assert.deepEqual(p.undos, []);
  assert.ok(p.root.innerHTML.includes("乙") && !p.root.innerHTML.includes("甲") && !p.root.innerHTML.includes("丙"));
  p.refused.clear();
  await p.make();
  assert.deepEqual(p.attempts.map(rows => rows.map(row => row.title)), [[p.original], ["乙"], ["乙"]]);
  assert.deepEqual([...p.lives], ["乙"]);
  assert.deepEqual(p.undos, [p.original]);
});

test("leaving a partial move returns separate receipts for the original and what was actually made", async t => {
  const p = await splitMove(t);
  p.escape();
  assert.deepEqual([...p.lives], [p.original, "甲"]);
  assert.equal(p.cards.length, 2);
  const first = p.cards.find(item => item.detail.startsWith(p.original))!;
  const partial = p.cards.find(item => item !== first)!;
  assert.ok(partial.detail.includes(p.text("workbench.make.move-kept")));
  await p.run(partial, "workbench.context-bus.undo");
  assert.deepEqual([...p.lives], [p.original]);
  assert.deepEqual(p.undos, ["甲"]);
  await p.run(first, "workbench.context-bus.undo");
  assert.deepEqual(p.undos, ["甲", p.original]);
  assert.deepEqual(p.dismissed, []);
});

test("a late successful retry after leaving the page does not remove the original or lose the new receipts", async t => {
  const p = await splitMove(t);
  p.refused.clear();
  p.state.wait = true;
  p.click("make");
  p.leave();
  p.gate.resolve();
  await settle();
  assert.deepEqual([...p.lives], [p.original, "甲", "乙", "丙"]);
  assert.deepEqual(p.undos, []);
  assert.equal(p.cards.length, 2);
  await p.run(p.cards.find(item => !item.detail.startsWith(p.original))!, "workbench.context-bus.undo");
  assert.deepEqual([...p.lives], [p.original]);
});

test("a changed original is kept with a clear result and its undo is tried only once after the split is complete", async t => {
  const p = await splitMove(t);
  p.state.changed = true;
  await p.make();
  assert.deepEqual(p.undos, []);
  p.refused.clear();
  await p.make();
  assert.deepEqual(p.undos, [p.original]);
  assert.deepEqual([...p.lives], [p.original, "甲", "乙", "丙"]);
  const created = p.cards.at(-1)!;
  assert.ok(created.detail.includes(p.text("workbench.make.first-stays")));
  await p.run(created, "workbench.context-bus.undo");
  assert.deepEqual([...p.lives], [p.original]);
  assert.deepEqual(p.undos, [p.original, "甲", "乙", "丙"]);
});

test("changing destinations after partial success ends the unfinished move and returns both undo choices", async t => {
  const p = await splitMove(t);
  p.click("to", "other");
  await settle();
  assert.deepEqual([...p.lives], [p.original, "甲"]);
  assert.equal(p.cards.length, 2);
  await p.make();
  assert.deepEqual([...p.lives], [p.original, "甲", "另一处"]);
  assert.deepEqual(p.undos, []);
  assert.equal(p.cards.length, 3);
  for (const card of p.cards) card.dismiss?.();
  assert.deepEqual(p.dismissed.sort(), [p.original, "甲", "另一处"].sort());
});

test("a retry can be edited without resending confirmed entries or removing the original on a lost response", async t => {
  const p = await splitMove(t);
  p.edit(0, "乙  确认时间");
  p.refused.clear();
  p.state.offline = true;
  await p.make();
  assert.deepEqual(p.undos, []);
  assert.ok(p.root.innerHTML.includes("乙  确认时间"));
  p.state.offline = false;
  await p.make();
  assert.deepEqual([...p.lives], ["甲", "乙  确认时间", "丙"]);
  assert.notEqual(p.attempts[1]![1]!.request_id, p.attempts[2]![0]!.request_id);
  assert.equal(p.attempts[2]![0]!.request_id, p.attempts[3]![0]!.request_id);
  assert.deepEqual(p.undos, [p.original]);
});

for (const entry of ["attach", "pick"]) test(`contextual ${entry} keeps the selection tied to the current search`, async t => {
  const page = await panel(t);
  page.click(entry);
  page.lookup("甲");
  await page.reply("甲");
  assert.ok(page.targets().textContent.includes("甲"));
  page.type("乙");
  assert.equal(page.enter(), false);
  page.click("take");
  assert.deepEqual(page.added, []);
  t.mock.timers.runAll();
  page.lookup("丙");
  await page.reply("乙");
  assert.ok(!page.targets().textContent.includes("乙"));
  await page.reply("丙");
  assert.ok(page.enter());
  page.click("take");
  if (entry === "pick") page.click("make");
  await settle();
  assert.deepEqual(entry === "attach" ? page.added : page.made, ["丙"]);
});

test("leaving the contextual search cancels a queued lookup and a late response cannot replace a later search", async t => {
  const page = await panel(t);
  page.click("attach");
  page.type("甲");
  page.click("back");
  t.mock.timers.runAll();
  assert.equal(page.searches.size, 0);
  page.click("attach");
  page.lookup("乙");
  page.click("back");
  page.click("attach");
  page.lookup("丙");
  await page.reply("丙");
  await page.reply("乙");
  page.click("take");
  assert.deepEqual(page.added, ["丙"]);
});

test("a failed search leaves no target, then a fresh search can be cleared and retried", async t => {
  const page = await panel(t);
  page.click("attach");
  page.lookup("甲");
  await page.reply("甲");
  page.lookup("乙");
  page.searches.get("乙")!.reject(new Error("离线"));
  await settle();
  assert.ok(page.targets().textContent.includes("离线"));
  page.click("take");
  assert.deepEqual(page.added, []);
  page.type("无");
  assert.ok(!page.targets().textContent.includes("离线"));
  t.mock.timers.runAll();
  page.searches.get("无")!.resolve({ targets: [] });
  await settle();
  assert.ok(page.targets().textContent.includes(pageTextForPacks("zh", chinesePagePacks())("workbench.make.find-none")));
  assert.equal(page.enter(), false);
  page.lookup("丙");
  await page.reply("丙");
  page.type("");
  assert.equal(page.enter(), false);
  page.lookup("乙");
  await page.reply("乙");
  page.click("take");
  assert.deepEqual(page.added, ["乙"]);
});

test("the creation panel shows unrenderable dates beside the field, leaves optional ones out and asks for required ones", () => {
  const text = pageTextForPacks("zh", chinesePagePacks());
  const ui = browserModule("contextual/make-view", { t: Object.assign(text, { text }) });
  const draft = (due_date: string, required = false, state = "missing") => ({
    input: { title: "交稿", due_date },
    form: [
      { field: "title", label: "标题", value: "交稿", kind: "line", state: "ready" },
      { field: "due_date", label: "截止日期", value: due_date, kind: "date", state, required },
    ],
  });
  const rows = [draft("2026-02-29"), draft("2026-09-31", true), draft("0000-01-01", false, "ready")].map(item => ui.rowOf(item));
  const render = (items: typeof rows) => ui.renderMakePanelHtml({ rows: items, destinations: [], off: [] });
  for (const row of rows) {
    const original = row.draft.input.due_date;
    assert.equal(row.values.due_date, "");
    assert.ok(render([row]).includes(original));
    assert.ok(render(rows).includes(original));
  }
  assert.equal(ui.incomplete(rows[0]), false);
  assert.deepEqual({ ...ui.sending(rows[0]) }, { title: "交稿" });
  assert.equal(ui.incomplete(rows[1]), true);
  rows[1].values.due_date = "2026-09-30";
  rows[1].touched.add("due_date");
  const edited = ui.reread(rows[1], draft("2026-13-01", true));
  assert.equal(ui.incomplete(edited), false);
  assert.equal(ui.sending(edited).due_date, "2026-09-30");
  assert.equal(ui.sending(ui.rowOf(draft("2024-02-29", false, "ready"))).due_date, "2024-02-29");
});

test("only entries that open a drafting panel show its possible charge on the bar, in More and on a move receipt", () => {
  const { viewOf } = browserModule("contextual/view");
  for (const language of ["zh", "en", "ja"]) {
    const text = pageTextForPacks(language, [shippedPagePack("workbench", language)]);
    const cost = text("workbench.make.selection-cost");
    const entry = { key: "a", title: "A", origin: "intake", provider_title: "Notes", source: { provider_id: "notes" }, available: true };
    const render = (delta: object = {}) => {
      const plan = { primary: ["a"], more: [], candidates: [{ ...entry, ...delta }] };
      const bar = viewOf({ plan, receipt: {} }, "judged", "other", text);
      return [bar.actions[0].badge, bar.more[0].items[0].note];
    };
    for (const hint of render()) assert.ok(hint.includes(cost) && hint.includes(entry.provider_title));
    for (const delta of [{ always_card: true }, { origin: "attach" }, { origin: "subject" }]) {
      assert.deepEqual(render(delta), ["Notes", "Notes"]);
    }
    const card: string[] = [];
    const document = new EventTarget();
    const { createCards, listenToStarters } = browserModule("contextual/choices", {
      document, CustomEvent, t: { text }, molisPlacement: { card: (_title: string, detail: string) => card.push(detail) },
    });
    const suggestions: string[] = [];
    document.addEventListener("molis:assistant-starters", event => suggestions.push((event as CustomEvent).detail.items[0].kind));
    listenToStarters(null, {}, { current: () => ({ focus: { context_id: "focus", plugin_id: "other" } }) },
      { plan: { context_id: "focus", primary: ["a"], more: [], candidates: [entry] } }, {}, assert.fail);
    document.dispatchEvent(new CustomEvent("molis:assistant-starters-request", { detail: { request_id: "ask" } }));
    assert.deepEqual(suggestions, [render()[0]]);
    const cards = createCards({}, {}, assert.fail);
    const receipt = { title: "A", detail: "原稿  🍵", made: [{}] };
    cards.finished(receipt);
    cards.finished({ ...receipt, elsewhere: assert.fail });
    assert.equal(card[0], receipt.detail);
    assert.ok(card[1]?.includes(receipt.detail) && card[1].includes(text("workbench.make.move-hint")));
  }
});

test("a draft names the material on the page, on split or retry, and leaves a lookup or missing model alone", () => {
  for (const language of ["zh", "en", "ja"]) {
    const text = pageTextForPacks(language, [shippedPagePack("workbench", language)]);
    const ui = browserModule("contextual/make-view", { t: Object.assign(text, { text }) });
    const row = ui.rowOf({ form: [{ kind: "line", field: "title", value: "原稿" }] });
    const render = (delta: object) => ui.renderMakePanelHtml({ rows: [row], said: "原稿", destinations: [], off: [], ...delta });
    const sentence = text("workbench.make.say-hint"), selection = text("workbench.make.selection-cost");
    for (const mode of [{ page: true, rows: [] }, { page: true, several: true }, { page: true, fallback: { reason: "failed" } }]) {
      assert.ok(render(mode).includes(sentence));
      assert.ok(!render(mode).includes(selection));
    }
    for (const mode of [{ focus: true }, { focus: true, several: true }, { focus: true, failure: "offline" }]) {
      assert.ok(render(mode).includes(selection));
      assert.ok(!render(mode).includes(sentence));
    }
    for (const mode of [{ focus: true, seek: { label: "Name", query: "" } }, { focus: true, fallback: { reason: "unconfigured" } }, { page: true }]) {
      assert.ok(!render(mode).includes(selection) && !render(mode).includes(sentence));
    }
  }
});
