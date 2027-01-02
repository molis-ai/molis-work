import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import type { PartitionLabel } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { runInNewContext } from "node:vm";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserBundle, browserModule } from "./fixtures/workbench-browser-module.js";

const item = (id: string) => ({ hit_id: id, subject: { kind: "note", id }, title: id, plugin_title: "Letters", partition_label: null });
const page = (ids: string[], next_cursor: string | null = null) => ({ hits: ids.map(item), sources: [], next_cursor });
const memories = (text: string) => ({ items: [{ memory_id: "mine", text }] });

function palette(locale: string, home = false) {
  const packs = [shippedPagePack("workbench", locale)];
  const input = Object.assign(new EventTarget(), { value: "", removeAttribute() {}, setAttribute() {}, focus() {} });
  const list = Object.assign(new EventTarget(), { innerHTML: "", querySelectorAll: () => [], querySelector: () => null });
  const status = { textContent: "", dataset: {} as { mwState?: string } };
  const bar = Object.assign(new EventTarget(), { querySelectorAll: () => [] });
  const dialog = Object.assign(new EventTarget(), { open: true, querySelector: () => null });
  const nodes = new Map<string, unknown>([
    ["[data-global-search-dialog]", dialog], ["[data-global-search-form]", new EventTarget()],
    ["[data-global-search]", input], ["[data-global-search-results]", list],
    ["[data-global-search-status]", status], ["[data-global-search-scopes]", bar],
  ]);
  if (!home) nodes.set("[data-side-memory]", {});
  const document = Object.assign(new EventTarget(), {
    documentElement: {}, querySelector: (selector: string) => nodes.get(selector), querySelectorAll: () => [], body: { hasAttribute: () => false },
  });
  const pages: { body: { query: string; scope: string; cursor?: string }; reply: PromiseWithResolvers<unknown> }[] = [];
  const memory: PromiseWithResolvers<unknown>[] = [], choices: string[] = [];
  const request = (path: string, init: { body: typeof pages[number]["body"] }) => {
    const reply = Promise.withResolvers<unknown>();
    if (path.startsWith("/api/memory/page?")) memory.push(reply);
    else { assert.equal(path, "/api/search/query"); pages.push({ body: init.body, reply }); }
    return reply.promise;
  };
  let debounce!: () => void;
  const { createGlobalSearch } = runInNewContext(
    pageTextScriptForPacks(locale, packs) + "\n" + browserBundle("browser/shell/global-search"), {
      window: {}, document, setTimeout(fn: () => void) { debounce = fn; }, clearTimeout() {},
      molisWorkRequest: Object.assign(request, { show: (node: typeof status, error: Error) => { node.textContent = error.message; } }),
    },
  ) as { createGlobalSearch(host: unknown): void };
  createGlobalSearch({
    home, projectId: home ? "" : "project-x", route: (p: string) => p,
    ...home ? { createProject: (name: string) => choices.push(name) } : { askAssistant: (text: string) => choices.push(text) },
  });
  function press(key: string, scope?: string) {
    const event = new Event("click", { cancelable: true });
    Object.defineProperty(event, "target", { value: { closest: (selector: string) =>
      selector === "[data-global-search-" + key + "]" ? { dataset: { globalSearchScopeOption: scope } } : null } });
    (scope ? bar : list).dispatchEvent(event);
  }
  return {
    input, pages, memory, choices, list, status, press, text: pageTextForPacks(locale, packs),
    type(words: string) { input.value = words; input.dispatchEvent(new Event("input")); if (words) debounce(); },
    project() { press("scope-option", "project"); debounce(); },
    close() { dialog.open = false; dialog.dispatchEvent(new Event("close")); },
  };
}

for (const locale of ["zh", "en", "ja"]) {
  test("a partial search is not empty and can retry memory in " + locale, async () => {
    const p = palette(locale), query = "台本 draft";
    p.type(query);
    p.pages[0]!.reply.resolve(page([]));
    await setImmediate();
    assert.equal(p.status.dataset.mwState, "running");
    assert.ok(!p.list.innerHTML.includes("global-search-empty"));
    p.memory[0]!.reject(new Error("offline"));
    await setImmediate();
    assert.equal(p.status.dataset.mwState, "partial");
    assert.ok(p.status.textContent.includes(p.text("workbench.memory-page.title")));
    assert.ok(p.list.innerHTML.includes("data-global-search-retry"));
    assert.ok(!p.list.innerHTML.includes("data-global-search-ask"));
    assert.ok(!p.list.innerHTML.includes(p.text("workbench.global-search.no-matching-items")));
    p.press("retry");
    p.memory[1]!.resolve(memories("Unreleased draft"));
    await setImmediate();
    assert.ok(p.list.innerHTML.includes("Unreleased draft"));
    assert.equal(p.input.value, query);
    assert.equal(p.pages.length, 1);
    assert.equal(p.status.textContent, "");
    assert.deepEqual(p.choices, []);
  });

  test("offering to create a project does not contradict a content match in " + locale, async () => {
    const p = palette(locale, true);
    p.type("台本");
    p.pages[0]!.reply.resolve(page(["台本のアイデア"]));
    await setImmediate();
    assert.ok(p.list.innerHTML.includes("台本のアイデア"));
    assert.ok(p.list.innerHTML.includes("data-global-search-create"));
    assert.ok(!p.list.innerHTML.includes(p.text("workbench.global-search.no-content-matches")));
    assert.deepEqual(p.choices, []);
    assert.equal(p.memory.length, 0);
  });
}

test("the search palette groups the same plugin's results by the labels on the hits, including Home", async () => {
  const p = palette("en", true);
  const hit = (id: string, partition_label: PartitionLabel | null) =>
    ({ ...item(id), plugin_title: "Notes", project_id: partition_label?.partition_id ?? null, partition_label });
  p.type("note");
  p.pages[0]!.reply.resolve({ hits: [hit("a", { kind: "project", partition_id: "p", title: "Editorial" }),
    hit("b", { kind: "personal", partition_id: "personal" }), hit("c", null)], sources: [] });
  await setImmediate();
  assert.deepEqual(p.pages.map(({ body }) => body.query), ["note"]);
  for (const place of ["Editorial", "My Workbench", "Home"]) {
    assert.ok(p.list.innerHTML.includes("<h3>Notes · " + place + "</h3>"), p.list.innerHTML);
  }
});

test("two more pages and a failed read keep earlier matches and the pending memory search", async () => {
  const p = palette("en");
  p.type("rehearsal");
  p.pages[0]!.reply.resolve(page(["Studio 1"], "page2"));
  await setImmediate();
  p.press("more");
  p.press("more");
  assert.equal(p.pages.length, 2);
  p.pages[1]!.reply.resolve(page(["Studio 2"], "page3"));
  await setImmediate();
  p.press("more");
  p.pages[2]!.reply.reject(new Error("offline"));
  p.memory[0]!.resolve(memories("Studio 4"));
  await setImmediate();
  assert.equal(p.status.dataset.mwState, "failed");
  assert.ok(p.list.innerHTML.includes("data-global-search-retry"));
  for (const n of [1, 2, 4]) assert.ok(p.list.innerHTML.includes("Studio " + n));
  p.press("retry");
  p.pages[3]!.reply.resolve(page(["Studio 3"]));
  await setImmediate();
  assert.deepEqual(p.pages.map(p => p.body.cursor), [undefined, "page2", "page3", "page3"]);
  for (const n of [1, 2, 3, 4]) assert.ok(p.list.innerHTML.includes("Studio " + n));
  assert.equal(p.memory.length, 1);
  assert.equal(p.status.textContent, "");
});

test("memory results follow only the current input, scope and open dialog", async () => {
  const p = palette("en");
  p.type("draft");
  p.type("edition");
  p.project();
  assert.deepEqual(p.pages.map(p => [p.body.query, p.body.scope]), [["draft", "everywhere"], ["edition", "everywhere"], ["edition", "project"]]);
  p.memory[2]!.resolve({ items: [] });
  p.pages[2]!.reply.resolve(page([]));
  await setImmediate();
  assert.ok(p.list.innerHTML.includes("data-global-search-widen"));
  assert.ok(p.list.innerHTML.includes("data-global-search-ask"));
  for (const n of [1, 0]) {
    p.memory[n]!.resolve(memories("Earlier memory"));
    p.pages[n]!.reply.resolve(page(["Earlier letter"]));
  }
  await setImmediate();
  assert.ok(!p.list.innerHTML.includes("Earlier"));
  p.type("clear");
  p.type("");
  p.memory[3]!.resolve(memories("Cleared memory"));
  p.pages[3]!.reply.resolve(page(["Cleared letter"]));
  await setImmediate();
  assert.ok(!p.list.innerHTML.includes("Cleared"));
  p.type("close");
  p.close();
  p.memory[4]!.resolve(memories("Closed memory"));
  p.pages[4]!.reply.resolve(page(["Closed letter"]));
  await setImmediate();
  assert.ok(!p.list.innerHTML.includes("Closed"));
  assert.deepEqual(p.choices, []);
});

test("retrying two unread sources keeps the available hits and asks each source once", async () => {
  const p = palette("ja");
  p.type("録音");
  p.pages[0]!.reply.resolve({ ...page(["録音 1"]), sources: [{ title: "Series", state: "failed" }] });
  p.memory[0]!.reject(new Error("offline"));
  await setImmediate();
  assert.equal(p.status.dataset.mwState, "partial");
  assert.ok(p.status.textContent.includes("Series"));
  assert.ok(p.list.innerHTML.includes("録音 1"));
  p.press("retry");
  assert.ok(p.list.innerHTML.includes("録音 1"));
  p.memory[1]!.resolve(memories("録音 2"));
  p.pages[1]!.reply.resolve(page(["録音 1", "録音 3"]));
  await setImmediate();
  for (const n of [1, 2, 3]) assert.ok(p.list.innerHTML.includes("録音 " + n));
  assert.equal(p.memory.length, 2);
  assert.equal(p.pages.length, 2);
  assert.equal(p.status.textContent, "");
  assert.ok(!p.list.innerHTML.includes("data-global-search-retry"));
});

function locate(parts: string[], words: string) {
  const stages: string[] = [], picked: string[] = [];
  let tick!: () => void, now = 0;
  const root = {
    dataset: { workSurface: "letters", paneTab: "letter" }, isConnected: true,
    closest: () => null, getClientRects: () => [{}], scrollIntoView() {},
  };
  const nodes = parts.map(nodeValue => ({ nodeValue, parentElement: root }));
  const document = Object.assign(new EventTarget(), {
    createTreeWalker() {
      const walk = nodes.values();
      return { nextNode: () => walk.next().value };
    },
    createRange() {
      let start = 0, end = 0, text = "";
      return {
        setStart(node: typeof nodes[number], at: number) { text = node.nodeValue; start = at; },
        setEnd(node: typeof nodes[number], at: number) {
          assert.ok(at <= node.nodeValue.length, "the selection ends inside the original text");
          end = at;
        },
        toString: () => text.slice(start, end),
      };
    },
    defaultView: { getSelection: () => ({ removeAllRanges() {}, addRange(range: Range) { picked.push(String(range)); } }) },
  });
  const { createSearchLocator } = browserModule("shell/global-search-locate", {
    document, CustomEvent, NodeFilter: { SHOW_TEXT: 4 }, Date: { now: () => now },
    setTimeout(fn: () => void) { tick = fn; }, clearTimeout() {},
  });
  const host = { itemTabs: ["letters"], recordRoot: () => root };
  const locator = createSearchLocator(host, false, () => {}, () => ({ rows: [], views: {} }));
  locator.here({ surface: "letters", owner: "letters", id: "letter" }, "letter", "Draft", words, (stage: string) => stages.push(stage));
  now = 5100;
  tick();
  assert.deepEqual(nodes.map(node => node.nodeValue), parts);
  return { stages, picked };
}

test("the search highlight follows the original letters even when lowercasing changes their length", () => {
  for (const [parts, words, expected] of [
    [["İstanbul draft."], "draft", "draft"],
    [["İstanbul draft"], "draft", "draft"],
    [["Info İ"], "İ", "İ"],
    [["İİ 🗂️ 日程变更"], "日程", "日程"],
    [["İstanbul", "本日の予定"], "予定", "予定"],
    [["Edited DrAfT."], "DRAFT", "DrAfT"],
  ] as const) assert.deepEqual(locate([...parts], words), { stages: ["visible", "highlighted"], picked: [expected] });
});

test("an absent word or two fragments in different nodes leave the visible document unmarked", () => {
  for (const parts of [["İstanbul dr", "aft."], ["予定", "説明"]]) {
    assert.deepEqual(locate(parts, "draft"), { stages: ["visible", "degraded"], picked: [] });
  }
});
