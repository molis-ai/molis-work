import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";

const script = buildSync({
  entryPoints: ["plugins/native/todo/src/browser/detail.ts"],
  bundle: true, platform: "browser", format: "iife", globalName: "detail", write: false,
}).outputFiles[0]!.text;

class Control extends EventTarget {
  value = "";
  hidden = true;
  focuses = 0;
  blurs = 0;
  dataset: Record<string, string> = {};
  style = { setProperty() {} };
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 1000, height: 900 }; }
  focus() { this.focuses++; }
  blur() { this.blurs++; this.dispatchEvent(new Event("change")); }
  setAttribute() {}
  toggleAttribute() {}
  children: Control[] = [];
  append(...nodes: Control[]) { this.children.push(...nodes); }
  replaceChildren(...nodes: Control[]) { this.children = nodes; }
  contains() { return true; }
  querySelector() { return new Control(); }
  querySelectorAll() { return []; }
}

function editor() {
  const controls = new Map<string, Control>();
  const $ = (name: string) => {
    if (!controls.has(name)) controls.set(name, new Control());
    return controls.get(name)!;
  };
  const workspace = $("workspace"), writes: string[] = [];
  const page = {
    el: { workspace }, $, field: $, dayDiff: () => 0,
    host: { scope: { signal: new AbortController().signal } },
    state: { selected: { id: "a", links: [] }, today: "2026-11-27", linkRelation: "related" },
    statusName: (name: string) => name,
    closePop() {},
    refreshLinkPool(_signal: AbortSignal): Promise<void> { throw new Error("not installed"); },
    popClick(_target: unknown): boolean { return false; },
  };
  const failures: { target: Control; error: unknown; retry?: () => void }[] = [];
  const detail = runInNewContext(script + "\ndetail", {
    molisWorkRequest: {
      show(target: Control, error: unknown, _text: string, steps?: { retry?: () => void }) { failures.push({ target, error, retry: steps?.retry }); },
    },
    t: { text: (key: string) => key }, CSS: { escape: (name: string) => name },
    window: { addEventListener() {} }, document: { createElement: () => new Control() }, URLSearchParams,
  });
  detail.installDetail(page);
  Object.assign(page, { paintDraft() {}, queueSave: (name: string) => writes.push(name) });
  const open = (name: string) => {
    const anchor = new Control();
    anchor.dataset.todoPopOpen = name;
    assert.ok(page.popClick({ closest: (selector: string) => selector === "[data-todo-pop-open]" ? anchor : null }));
    return anchor;
  };
  return { $, workspace, writes, open, failures, page };
}

test("TDF-09 confirming an input method candidate leaves the due or reminder time open until a plain Enter", () => {
  for (const name of ["due", "remind"]) {
    const { $, workspace, writes, open } = editor();
    $("due_date").value = "2026-11-28";
    $("remind_at").value = "2026-11-28T08:00";
    const anchor = open(name), time = $("[data-todo-time-input]"), panel = $('[data-todo-pop="date"]');
    const enter = (stamp: number, isComposing = false, keyCode = 13) => {
      const key = Object.assign(new Event("keydown", { cancelable: true }), { key: "Enter", isComposing, keyCode });
      Object.defineProperty(key, "timeStamp", { value: stamp });
      return time.dispatchEvent(key);
    };
    const stillEditing = () => {
      assert.equal(panel.hidden, false);
      assert.equal(time.blurs, 0);
      assert.equal(anchor.focuses, 0);
      assert.equal(time.value, "9：30");
      assert.deepEqual(writes, []);
    };
    time.value = "9：30";
    assert.equal(enter(10, true), true);
    stillEditing();
    assert.equal(enter(20, false, 229), true);
    stillEditing();
    workspace.dispatchEvent(Object.defineProperty(new Event("compositionend"), "timeStamp", { value: 30 }));
    assert.equal(enter(31), true);
    stillEditing();
    assert.equal(enter(1030), false);
    assert.equal(panel.hidden, true);
    assert.equal(time.blurs, 1);
    assert.equal(anchor.focuses, 1);
    assert.deepEqual(writes, [name === "due" ? "due_time" : "remind_at"]);
    assert.equal($(writes[0]!).value, name === "due" ? "09:30" : "2026-11-28T09:30");
  }
});

function linkEditor() {
  const { $, page, failures, open } = editor();
  const requests: (PromiseWithResolvers<unknown> & { path: string })[] = [];
  Object.assign(page, {
    request(method: string, path: string) {
      assert.equal(method, "GET");
      const read = { ...Promise.withResolvers<unknown>(), path };
      requests.push(read);
      return read.promise;
    },
    detailFailure(error: unknown) { failures.push({ target: $("detail"), error }); },
  });
  const input = $("[data-todo-link-search]"), list = $("[data-todo-link-list]");
  const search = (term: string) => { input.value = term; input.dispatchEvent(new Event("input")); };
  const results = () => list.children.map(row => row.dataset.todoLinkPick);
  open("link");
  return { $, page, failures, open, requests, search, input, list, results };
}

const settled = () => new Promise<void>(resolve => setImmediate(resolve));

test("TDF-10 stale reads in Link a to-do cannot show another query's results or an error on another to-do", async () => {
  const { page, failures, open, requests, search, results } = linkEditor();
  search("earlier");
  search("Invoice");
  requests[2]!.resolve({ items: [{ id: "b", title: "Invoice", status: "open" }], next_cursor: null });
  await settled();
  assert.deepEqual(results(), ["b"]);
  requests[1]!.reject(new Error("earlier search failed"));
  requests[0]!.resolve({ items: [], next_cursor: null });
  await settled();
  assert.deepEqual(results(), ["b"]);
  assert.equal(failures.length, 0);
  search("");
  page.closePop();
  requests[3]!.reject(new Error("panel closed"));
  await settled();
  assert.equal(failures.length, 0);
  open("link");
  page.closePop();
  page.state.selected = { id: "next", links: [] };
  open("link");
  requests[5]!.resolve({ items: [{ id: "a", title: "Quote", status: "open" }], next_cursor: null });
  requests[4]!.reject(new Error("previous to-do"));
  await settled();
  assert.deepEqual(results(), ["a"]);
  assert.equal(failures.length, 0);
});

test("TDF-10 retrying a link search keeps the relationship and already loaded rows", async () => {
  const { $, page, input, list, failures, requests, search, results } = linkEditor();
  requests[0]!.resolve({ items: [], next_cursor: null });
  search("報告");
  requests[1]!.resolve({ items: [{ id: "b", title: "報告 1", status: "open" }], next_cursor: "next" });
  await settled();
  list.children.at(-1)!.dispatchEvent(new Event("click"));
  const query = new URL(requests[2]!.path, "https://local.invalid").searchParams;
  assert.equal(query.get("cursor"), "next");
  assert.equal(query.get("q"), "報告");
  const error = new Error("page unavailable");
  requests[2]!.reject(error);
  await settled();
  const failure = failures[0]!;
  assert.equal(failure.error, error);
  assert.equal(failure.target, $("[data-todo-link-error]"));
  assert.equal(failure.target.hidden, false);
  assert.equal(input.value, "報告");
  assert.equal(page.state.linkRelation, "related");
  const relation = { dataset: { todoLinkRelation: "blocks" } };
  assert.ok(page.popClick({ closest: (selector: string) => selector === "[data-todo-link-relation]" ? relation : null }));
  assert.equal(page.state.linkRelation, "blocks");
  assert.deepEqual(results(), ["b", undefined]);
  failure.retry!();
  assert.equal(requests[3]!.path, requests[2]!.path);
  requests[3]!.resolve({ items: [{ id: "c", title: "報告 2", status: "open" }], next_cursor: null });
  await settled();
  assert.deepEqual(results(), ["b", "c"]);
  assert.equal(page.state.linkRelation, "blocks");
  assert.equal(failure.target.hidden, true);
  failure.retry!();
  assert.equal(requests.length, 4);
});

test("TDF-10 a stale refresh leaves a later search intact and a current failure still reaches the host", async () => {
  const { page, failures, requests, search, results } = linkEditor();
  requests[0]!.resolve({ items: [], next_cursor: null });
  await settled();
  const refresh = page.refreshLinkPool(new AbortController().signal);
  search("Invoice");
  requests[1]!.reject(new Error("stale refresh"));
  requests[2]!.resolve({ items: [{ id: "b", title: "Invoice", status: "open" }], next_cursor: null });
  await refresh;
  await settled();
  assert.deepEqual(results(), ["b"]);
  assert.equal(failures.length, 0);
  const current = page.refreshLinkPool(new AbortController().signal), error = new Error("current refresh");
  requests[3]!.reject(error);
  await assert.rejects(current, error);
  assert.equal(failures[0]!.error, error);
  assert.deepEqual(results(), ["b"]);
  search("");
  requests[4]!.resolve({ items: [{ id: "c", title: "Release", status: "open" }], next_cursor: null });
  await settled();
  assert.deepEqual(results(), ["c"]);
  assert.equal(failures[0]!.target.hidden, true);
  const controller = new AbortController();
  const aborted = page.refreshLinkPool(controller.signal);
  controller.abort();
  requests[5]!.reject(new Error("aborted"));
  await aborted;
  assert.equal(failures.length, 1);
  assert.deepEqual(results(), ["c"]);
});
