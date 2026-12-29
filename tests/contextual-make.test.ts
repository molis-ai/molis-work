import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { chinesePagePacks, pageTextForPacks } from "./fixtures/page-text-packs.js";

async function panel(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  class Control {
    value = "";
    focused = false;
    readonly dataset: Record<string, string>;
    constructor(dataset: Record<string, string>) { this.dataset = dataset; }
    matches(selector: string) { return selector === "[data-make-find]" || selector === "input:not([type=checkbox])"; }
    closest() { return this; }
    focus() { this.focused = true; }
  }
  const field = new Control({}), take = new Control({ make: "take", at: "0" });
  const list = { innerHTML: "" };
  const handlers = new Map<string, (event: unknown) => void>();
  const root = {
    style: {}, offsetHeight: 150, innerHTML: "",
    setAttribute() {}, contains: () => false, remove() {}, querySelectorAll: () => [],
    querySelector(selector: string) {
      if (selector === "[data-make-targets]") return list;
      if (selector === "[data-make-find]") return field;
      if (selector === "[data-make=take]" && list.innerHTML.includes("<button")) return take;
      return null;
    },
    addEventListener(type: string, handle: (event: unknown) => void) { handlers.set(type, handle); },
  };
  const text = pageTextForPacks("zh", chinesePagePacks());
  const realm = {
    Element: Control, HTMLInputElement: Control, window: new EventTarget(), AbortController, crypto, setTimeout, clearTimeout,
    matchMedia: () => ({ matches: false }), t: Object.assign(text, { text }), molisWorkRequest: { text: (error: Error) => error.message },
    document: { createElement: () => root, body: { dataset: {}, append() {} }, adoptedStyleSheets: [], addEventListener() {} },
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
  });
  await settle();
  const click = (make: string) => handlers.get("click")!({ target: make === "take" ? take : new Control({ make, row: "0", field: "link" }) });
  const type = (text: string) => { field.value = text; handlers.get("input")!({ target: field }); };
  const enter = () => handlers.get("keydown")!({ key: "Enter", target: field, preventDefault() {} });
  const reply = async (query: string) => {
    searches.get(query)!.resolve({ targets: [{ subject: { id: query }, title: query, plugin_title: "文档", verb: "添加" }] });
    await settle();
  };
  return { list, added, made, searches, take, click, type, enter, reply };
}

for (const entry of ["attach", "pick"]) test(`contextual ${entry} keeps the selection tied to the current search`, async t => {
  const page = await panel(t);
  page.click(entry);
  page.type("甲");
  t.mock.timers.runAll();
  await page.reply("甲");
  assert.ok(page.list.innerHTML.includes("甲"));
  page.type("乙");
  page.enter();
  assert.equal(page.take.focused, false);
  page.click("take");
  assert.deepEqual(page.added, []);
  t.mock.timers.runAll();
  page.type("丙");
  t.mock.timers.runAll();
  await page.reply("乙");
  assert.ok(!page.list.innerHTML.includes("乙"));
  await page.reply("丙");
  page.enter();
  assert.ok(page.take.focused);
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
  page.type("乙");
  t.mock.timers.runAll();
  page.click("back");
  page.click("attach");
  page.type("丙");
  t.mock.timers.runAll();
  await page.reply("丙");
  await page.reply("乙");
  page.click("take");
  assert.deepEqual(page.added, ["丙"]);
});

test("a failed search leaves no target, then a fresh search can be cleared and retried", async t => {
  const page = await panel(t);
  page.click("attach");
  page.type("甲");
  t.mock.timers.runAll();
  await page.reply("甲");
  page.type("乙");
  t.mock.timers.runAll();
  page.searches.get("乙")!.reject(new Error("离线"));
  await settle();
  assert.ok(page.list.innerHTML.includes("离线"));
  page.click("take");
  assert.deepEqual(page.added, []);
  page.type("无");
  assert.ok(!page.list.innerHTML.includes("离线"));
  t.mock.timers.runAll();
  page.searches.get("无")!.resolve({ targets: [] });
  await settle();
  assert.ok(page.list.innerHTML.includes(pageTextForPacks("zh", chinesePagePacks())("workbench.make.find-none")));
  page.enter();
  assert.equal(page.take.focused, false);
  page.type("丙");
  t.mock.timers.runAll();
  await page.reply("丙");
  page.type("");
  page.enter();
  assert.equal(page.take.focused, false);
  page.type("乙");
  t.mock.timers.runAll();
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
