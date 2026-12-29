import assert from "node:assert/strict";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import test from "node:test";

import type { AssistantPluginMessage } from "@molis-ai/molis-work-contracts/services/assistant";
import { mergeWritten } from "@molis-ai/molis-work-plugin-sdk/merge";
import { createRefreshHandlers } from "@molis-ai/molis-work-plugin-sdk/refresh";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { LINGGUANG_PLUGIN_ID } from "@molis-ai/molis-work-plugin-lingguang";
import { fakeLifetime } from "./fixtures/fake-client-lifetime.js";
import { lingguangHost } from "./fixtures/lingguang-host.js";
import { chinesePagePacks, installPageClientText } from "./fixtures/page-text-packs.js";

// W2-18 decision 6, 灵光 side: 「记下第一条灵光」 makes a spark at once; one left with nothing written is thrown away with
// the existing lingguang.discard when the person leaves it (back to the list, another spark, another new spark, the workbench
// hiding the page for another plugin, the page going away). A spark that already existed, went into a brainstorm, or has
// anything written in it (as the server sees it when the person leaves), is never touched.

interface FakeNode {
  hidden: boolean; textContent: string; value: string; title: string; className: string; innerHTML: string; disabled: boolean;
  dataset: Record<string, string>; style: Record<string, string>; children: FakeNode[];
  listeners: Record<string, (event: unknown) => void | Promise<void>>;
  classList: { toggle(): void; add(): void; remove(): void };
  setAttribute(name?: string, value?: string): void; toggleAttribute(name?: string, force?: boolean): boolean; getAttribute(): null; append(...nodes: FakeNode[]): void; replaceChildren(...nodes: FakeNode[]): void;
  querySelector(selector?: string): FakeNode | null; querySelectorAll(): FakeNode[]; closest(): null; contains(): boolean;
  focus(): void; select(): void; removeEventListener(): void; showModal(): void; close(): void;
  addEventListener(type: string, fn: (event: unknown) => void): void;
}
function element(): FakeNode {
  const node: FakeNode = {
    hidden: false, textContent: "", value: "", title: "", className: "", innerHTML: "", disabled: false, dataset: {}, style: {}, children: [], listeners: {},
    classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {}, toggleAttribute(_name, force) { return force ?? false; }, getAttribute() { return null; },
    append(...nodes) { node.children.push(...nodes); }, replaceChildren(...nodes) { node.children = nodes.flat(); },
    querySelector() { return element(); }, querySelectorAll() { return []; }, closest() { return null; }, contains() { return false; },
    focus() {}, select() {}, removeEventListener() {}, showModal() {}, close() {},
    addEventListener(type, fn) { node.listeners[type] = fn; },
  };
  return node;
}
const click = (targetSelector: string, dataset: Record<string, string> = {}) => ({
  target: { nodeType: 1, closest: (selector: string) => selector === targetSelector ? { dataset } : null }, preventDefault() {}, stopPropagation() {},
});
const BRAINSTORM = "[data-lingguang-brainstorm-current]";
/** A row of the list, as the list's own selection (`bindListboxSelection`) meets it. */
class Row {
  constructor(readonly dataset: Record<string, string>, readonly list: FakeNode) {}
  matches() { return false; }
  closest(selector: string) { return selector === '[role="option"]' ? this : selector === '[role="listbox"]' ? this.list : null; }
}
const flush = async () => { for (let i = 0; i < 12; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Spark { id: string; project_id: string; title: string; body: string; source_kind: "manual"; status: "inbox" | "discarded"; created_at: string; updated_at: string }
const spark = (id: string, title: string, body = ""): Spark => ({ id, project_id: "p", title, body, source_kind: "manual", status: "inbox", created_at: "2026-10-09T00:00:00.000Z", updated_at: "2026-10-09T00:00:00.000Z" });

async function mounted(initial: Spark[], options: { onGet?: (spark: Spark) => Spark; /** Runs after the Host has answered a read: someone else writes to the spark before the page's next call. */ afterGet?: (store: Map<string, Spark>) => void;
  history?: readonly { role: string; body: string }[];
  beforeAnswer?: (path: string, method: string) => Promise<void>;
  list?: () => Response | null;
  discard?: () => Response | null; /** What the Host answers to a save; null saves it. */ update?: () => Response | null; /** What the Host answers when a file or a link is read. */ reading?: { text: string; title?: string }; describe?: () => Response | null } = {}) {
  const store = new Map<string, Spark>(initial.map(item => [item.id, item]));
  const calls: Array<{ method: string; path: string; body: Record<string, unknown>; keepalive?: boolean; stored_updated_at?: Record<string, string> }> = [];
  let created = 0, clock = 0;
  const lifetime = fakeLifetime({ close(action) {
    assert.equal(action.reference.capability_id, "lingguang.revert");
    const input = action.input as {id: string; expected_updated_at: string};
    workbench.setAttribute("data-expanded", "false");
    const context = JSON.parse(attributes.get("data-assistant-context") || "{}"); delete context.object; delete context.unsaved;
    workbench.setAttribute("data-assistant-context", JSON.stringify(context));
    part("[data-lingguang-stage-workspace]").hidden = true;
    void fetch("/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/discard", {method:"POST",body:JSON.stringify({ids:[input.id],expected_updated_at:{[input.id]:input.expected_updated_at}}),keepalive:true});
  } });
  const saved = { fetch: globalThis.fetch, document: (globalThis as { document?: unknown }).document, window: (globalThis as { window?: unknown }).window,
    location: (globalThis as { location?: unknown }).location, molis: (globalThis as { molisWorkControlHeaders?: unknown }).molisWorkControlHeaders };
  const workbench = element();
  const offers: AssistantPluginMessage[] = [];
  // The workbench watches this attribute: a page that says it is back at its list is a record to forget.
  const attributes = new Map<string, string>();
  workbench.setAttribute = (name, value) => { attributes.set(String(name), String(value)); };
  (workbench as { getAttribute(name?: string): string | null }).getAttribute = name => attributes.get(String(name)) ?? null;
  const parts = new Map<string, FakeNode>();
  const part = (selector: string) => { let found = parts.get(selector); if (!found) { found = element(); parts.set(selector, found); } return found; };
  workbench.querySelector = (selector?: string) => part(selector ?? "");
  part("[data-lingguang=directory]").contains = () => true;
  const documentListeners: Record<string, (event: unknown) => void> = {}, windowListeners: Record<string, (event: unknown) => void> = {};
  Object.assign(globalThis, {
    document: { querySelector: (selector: string) => selector === "[data-lingguang=workbench]" ? workbench : null, createElement: () => element(), addEventListener(type: string, fn: (event: unknown) => void) { documentListeners[type] = fn; }, hidden: false },
    window: { dispatchEvent(event: CustomEvent<AssistantPluginMessage>) { if (event.type === "molis:assistant-message") offers.push(event.detail); }, addEventListener(type: string, fn: (event: unknown) => void) { windowListeners[type] = fn; } },
    location: { search: "" },
  });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const parsed = new URL(url, "http://lingguang.test"), method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ method, path: parsed.pathname, body, keepalive: init?.keepalive });
    if (options.beforeAnswer) await options.beforeAnswer(parsed.pathname, method);
    if (parsed.pathname === "/api/placement/describe") return options.describe?.() ?? json({ associations: [] });
    if (parsed.pathname === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks") {
      if (method === "GET") return options.list?.() ?? json({ items: [...store.values()].filter(item => item.status === "inbox"), next_cursor: null });
      created += 1;
      const made = spark(`S${created}`, String(body.title ?? ""), String(body.body ?? ""));
      store.set(made.id, made);
      return json({ spark: made });
    }
    if (parsed.pathname === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/conversations") {
      const ids = body.spark_ids as string[];
      return json({ conversation: { id: "C1", spark_ids: ids }, sparks: ids.map(id => store.get(id)), messages: options.history ?? [] });
    }
    if (parsed.pathname === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/discard") {
      const refused = options.discard?.(); if (refused) return refused;
      // The Host does not discard a spark that is no longer the copy the caller read.
      const ids = body.ids as string[], expected = body.expected_updated_at as Record<string, string> | undefined;
      calls.at(-1)!.stored_updated_at = Object.fromEntries(ids.map(id => [id, store.get(id)!.updated_at]));
      if (expected && ids.some(id => store.get(id)!.updated_at !== expected[id])) return json({ error: "这条灵光已在别处修改", code: "lingguang.conflict" }, 409);
      for (const id of ids) store.set(id, { ...store.get(id)!, status: "discarded" });
      return json({ ok: true });
    }
    if (parsed.pathname.endsWith("/sparks/material") || parsed.pathname.endsWith("/sparks/source")) {
      // The reading routes answer in NDJSON; the last line is the reading (packages/ui-host/src/request-client.ts, `stream`).
      return new Response(JSON.stringify({ type: "result", result: options.reading ?? null }) + "\n", { headers: { "content-type": "application/x-ndjson" } });
    }
    const id = decodeURIComponent(parsed.pathname.split("/").pop() ?? "");
    const current = store.get(id);
    if (!current) return json({ error: "missing" }, 404);
    if (method === "POST") {
      const refused = options.update?.(); if (refused) return refused;
      clock += 1;
      const read = body.read as { body: string } | undefined, written = String(body.body ?? current.body);
      const title = body.undo_title_from !== undefined && body.undo_title_from !== current.title ? current.title : String(body.title ?? current.title).trim();
      const next = { ...current, title, body: read ? mergeWritten({ base: read.body, mine: written, theirs: current.body }) : written,
        updated_at: `2026-10-09T00:00:${String(clock).padStart(2, "0")}.000Z` };
      store.set(id, next);
      return json({ spark: next, previous: current });
    }
    const answer = json({ spark: options.onGet ? options.onGet(current) : current });
    options.afterGet?.(store);
    return answer;
  }) as typeof fetch;
  // The page's own timers (the 400 ms autosave) end with its test: one left running would later save into the next test's
  // store, which reuses the same spark ids (an earlier test's words landing on its S1).
  const timers = new Set<ReturnType<typeof setTimeout>>(), realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((handler: (...args: unknown[]) => void, ms?: number, ...rest: unknown[]) => {
    const timer = realSetTimeout(() => { timers.delete(timer); handler(...rest); }, ms);
    timers.add(timer);
    return timer;
  }) as typeof setTimeout;
  const packs = chinesePagePacks("lingguang"), restoreWords = installPageClientText("zh", packs), restoreParts = installTextForTest({ locale: "zh", packs });
  const restoreText = () => { restoreParts(); restoreWords(); };
  const css = { escape: (value: string) => value.replace(/["\\]/gu, "\\$&") };
  const factory = Function("CSS", "Element", `return (${pageClientScript("lingguang")})`)(css, Row) as (host: ReturnType<typeof lingguangHost>) => void;
  const delivery = createRefreshHandlers(new AbortController().signal, () => {}, error => { throw error; });
  let handled = Promise.resolve();
  const onRefresh = (handler: Parameters<typeof delivery.onRefresh>[0]) =>
    delivery.onRefresh(event => { handled = Promise.resolve(handler(event)); return handled; });
  const toasts: Array<{ message: string; undo?: () => void }> = [];
  factory(lingguangHost(lifetime, { root: workbench, onRefresh, showToast: (message: string, shown?: { undo?: () => void }) => { toasts.push({ message, undo: shown?.undo }); } }));
  await flush();
  const fire = async (event: ReturnType<typeof click>) => { await workbench.listeners.click!(event); await flush(); };
  return {
    store, calls, fire, parts, part, lifetime, offers, toasts,
    async refresh() { delivery.receive({ trigger: "invalidated" }); await handled; },
    editorOpen: () => part("[data-lingguang-stage-workspace]").hidden === false,
    expanded: () => attributes.get("data-expanded"),
    /** What the surface tells the Assistant and the placement bar it has in hand (null before the page has said anything). */
    context: () => attributes.has("data-assistant-context") ? JSON.parse(attributes.get("data-assistant-context")!) as { plugin_id: string; object?: { kind: string; id: string }; unsaved?: boolean } : null,
    elapse: async () => { await flush(); },
    /** The person presses a row of the list. */
    async openRow(id: string) {
      const list = part("[data-lingguang-rows]");
      await list.listeners.click!({ target: new Row({ lingguangId: id }, list), button: 0, preventDefault() {} });
      await flush();
    },
    /** The placement bar is about to act on a spark: what the page asks it to wait for. */
    placementWaits(mode: string, id: string): Promise<unknown>[] {
      const settle: Promise<unknown>[] = [];
      windowListeners["molis:placement-flush"]!({ detail: { mode, object: { kind: "lingguang_spark", id }, settle } });
      return settle;
    },
    /** What is typed goes out now instead of after the pause, as before a reload. */
    async saveNow() {
      const writes: Promise<unknown>[] = [];
      documentListeners["molis-work:draft-flush"]!({ detail: { waitUntil: (write: Promise<unknown>) => { writes.push(write); } } });
      await Promise.all(writes);
      await flush();
    },
    /** The workbench shows the page without an item (its Back button, the plugin's name on the tab strip, a tab that is not an item); `fold` is whether it then folds the page to its list, as applyPluginDefault does. */
    async workbenchSelectsNothing(fold: boolean) {
      workbench.listeners["molis-work:select-item"]!({ detail: { itemId: null } });
      if (fold) workbench.setAttribute("data-expanded", "false");
      await flush();
    },
    async workbenchSelects(itemId: string) {
      await workbench.listeners["molis-work:select-item"]!({ detail: { itemId }, preventDefault() {} });
      await flush();
    },
    /** The person types in the title or the body; the autosave runs before they leave (the client saves first). */
    async write(next: { title?: string; body?: string }) {
      if (next.title !== undefined) part("[data-lingguang-title]").value = next.title;
      if (next.body !== undefined) part("[data-lingguang-body]").value = next.body;
      await part("[data-lingguang-stage-workspace]").listeners.input?.({ target: { closest: () => ({}) } });
    },
    discards: () => calls.filter(call => call.path === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/discard"),
    restore() {
      for (const timer of timers) clearTimeout(timer);
      globalThis.setTimeout = realSetTimeout;
      restoreText(); Object.assign(globalThis, { fetch: saved.fetch, document: saved.document, window: saved.window, location: saved.location });
    },
  };
}

test("The page hands off the selected spark and recent discussion as sourced materials, separate from the person's request", async () => {
  const selected = spark("S1", "窓辺", "A line from the idea.\r\n  第二行");
  const recent = Array.from({ length: 6 }, (_, index) => ({
    role: index % 2 ? "assistant" : "user", body: "Turn #" + index + "\n  記録を残す。",
  }));
  const page = await mounted([selected], { history: [{ role: "user", body: "Earlier turn" }, ...recent] });
  try {
    await page.workbenchSelects(selected.id);
    await page.fire(click(BRAINSTORM));
    await page.fire(click("[data-lingguang-ask-bring]"));
    const request = "What changed?  保留原文";
    page.part("[data-lingguang-ask-input]").value = request;
    await page.part("[data-lingguang-ask]").listeners.submit!({ preventDefault() {} });
    assert.deepEqual(page.offers.map(({ purpose, text }) => [purpose, text]), [["suggest", ""], ["delegate", request]]);
    for (const offer of page.offers) {
      assert.equal(offer.source.surface, LINGGUANG_PLUGIN_ID);
      assert.deepEqual(offer.object, { kind: "lingguang_spark", id: selected.id, title: selected.title, version: selected.updated_at });
      assert.equal(offer.materials?.length, 2);
      const [idea, discussion] = offer.materials!;
      assert.equal(idea!.text, selected.title + "\n" + selected.body);
      for (const turn of recent) assert.ok(discussion!.text.includes(turn.body));
      assert.ok(!discussion!.text.includes("Earlier turn"));
    }
  } finally { page.restore(); }
});

test("Lingguang keeps Assistant materials and drafts with the idea they came from", async () => {
  const first = spark("A", "Window", "South facing"), other = spark("B", "Lamp", "At sunset");
  const page = await mounted([first, other], { history: [{ role: "user", body: "Private discussion about A" }] });
  try {
    const ask = page.part("[data-lingguang-ask-input]");
    await page.openRow(first.id);
    await page.fire(click(BRAINSTORM));
    await page.fire(click("[data-lingguang-text]"));
    await page.fire(click("[data-lingguang-ask-bring]"));
    assert.equal(page.offers[0]!.materials?.length, 2, "the text tab can include the brainstorm just viewed");
    const note = "A only\n  Keep these details.";
    ask.value = note;
    await page.fire(click("[data-lingguang-back]"));
    await page.openRow(other.id);
    await page.fire(click("[data-lingguang-ask-bring]"));
    const offer = page.offers[1]!;
    assert.equal(offer.object?.id, other.id);
    assert.deepEqual(offer.materials?.map(item => item.text), ["Lamp\nAt sunset"]);
    assert.equal(ask.value, "");
    await page.openRow(first.id);
    assert.equal(ask.value, note);
    await page.fire(click("[data-lingguang-ask-bring]"));
    assert.equal(page.offers.at(-1)?.text, "");
    assert.equal(ask.value, note, "attaching without sending keeps the unsubmitted request here");
  } finally { page.restore(); }
});

test("Lingguang leaves the next Assistant request intact while the first one waits for a save", async () => {
  const page = await mounted([spark("A", "Window")]);
  try {
    await page.openRow("A");
    const ask = page.part("[data-lingguang-ask-input]");
    ask.value = "Which direction?\n  Keep the original.";
    await page.write({ body: "South" });
    const pending = page.part("[data-lingguang-ask]").listeners.submit!({ preventDefault() {} });
    ask.value = "Another question";
    await pending;
    assert.deepEqual(page.offers.map(offer => offer.text), ["Which direction?\n  Keep the original."]);
    assert.equal(ask.value, "Another question");
  } finally { page.restore(); }
});

test("Lingguang reselecting the open row keeps the unsaved editor", async () => {
  const page = await mounted([spark("A", "Window", "Original")]);
  try {
    await page.openRow("A");
    await page.write({ body: "Draft" });
    await page.openRow("A");
    assert.equal(page.part("[data-lingguang-body]").value, "Draft");
    await page.saveNow();
    assert.equal(page.store.get("A")!.body, "Draft");
  } finally { page.restore(); }
});

for (const delayed of ["A", "conversations"]) {
  test(`Lingguang keeps the current idea when an earlier ${delayed} read finishes`, async () => {
    const hold = Promise.withResolvers<void>();
    const page = await mounted([spark("A", "Window"), spark("B", "Lamp")], {
      beforeAnswer: async path => { if (path.endsWith("/sparks/" + delayed)) await hold.promise; },
      history: [{ role: "user", body: "Private discussion about A" }],
    });
    try {
      await page.openRow("A");
      const opening = delayed === "conversations" ? page.fire(click(BRAINSTORM)) : null;
      await page.elapse();
      assert.ok(page.calls.some(call => call.path.endsWith("/sparks/" + delayed)));
      await page.openRow("B");
      assert.equal(page.context()?.object?.id, "B");
      hold.resolve();
      await opening;
      await page.elapse();
      assert.equal(page.context()?.object?.id, "B");
      assert.equal(page.part("[data-lingguang-pane=editor]").hidden, false);
      assert.equal(page.part("[data-lingguang-title]").value, "Lamp");
      await page.write({ body: "Warm light" });
      await page.saveNow();
      assert.equal(page.store.get("B")!.body, "Warm light");
    } finally { hold.resolve(); page.restore(); }
  });
}

for (const failed of [false, true]) {
  test("Lingguang saves typing during a brainstorm request before showing the talk, failed=" + failed, async () => {
    const opening = Promise.withResolvers<void>(), saving = Promise.withResolvers<void>();
    let fail = failed;
    const page = await mounted([spark("A", "Window", "First line")], {
      beforeAnswer: async (path, method) => {
        if (path.endsWith("/sparks/conversations")) await opening.promise;
        if (method === "POST" && path.endsWith("/sparks/A")) await saving.promise;
      },
      update: () => fail ? json({ error: "Save failed" }, 503) : null,
    });
    try {
      await page.openRow("A");
      const talk = page.fire(click(BRAINSTORM));
      await page.elapse();
      assert.ok(page.calls.some(call => call.path.endsWith("/sparks/conversations")));
      await page.write({ body: "First line\n  继续写" });
      opening.resolve();
      await page.elapse();
      assert.equal(page.part("[data-lingguang-pane=editor]").hidden, false);
      assert.ok(page.calls.some(call => call.method === "POST" && call.path.endsWith("/sparks/A")));
      const last = "First line\n  继续写\n待っている間";
      await page.write({ title: "Two windows", body: last });
      saving.resolve();
      await talk;
      if (failed) {
        assert.equal(page.part("[data-lingguang-pane=editor]").hidden, false);
        assert.equal(page.part("[data-lingguang-note]").hidden, false);
        assert.equal(page.context()?.unsaved, true);
        assert.equal(page.store.get("A")?.body, "First line");
        assert.equal(page.part("[data-lingguang-body]").value, last);
        fail = false;
        await page.fire(click(BRAINSTORM));
      }
      assert.equal(page.part("[data-lingguang-pane=chat]").hidden, false);
      assert.equal(page.context()?.unsaved, undefined);
      assert.equal(page.store.get("A")?.body, last);
      assert.equal(page.store.get("A")?.title, "Two windows");
      await page.fire(click("[data-lingguang-back]"));
      await page.openRow("A");
      assert.equal(page.part("[data-lingguang-body]").value, last);
      assert.equal(page.part("[data-lingguang-title]").value, "Two windows");
    } finally { opening.resolve(); saving.resolve(); page.restore(); }
  });
}

for (const next of ["select", "return", "edit", "file", "hide"]) {
  test("Lingguang a late create keeps the newer choice and draft, " + next, async () => {
    const hold = Promise.withResolvers<void>();
    const page = await mounted([spark("A", "Window", "First line")], {
      beforeAnswer: async (path, method) => { if (method === "POST" && path.endsWith("/sparks")) await hold.promise; },
      reading: { text: "Note\n  from the file" },
    });
    try {
      if (next === "edit") await page.openRow("A");
      const create = next === "file" ? titleKeptFrom(page, "Reading.md") : page.fire(click("[data-lingguang-capture]"));
      await page.elapse();
      assert.ok(page.calls.some(call => call.method === "POST" && call.path.endsWith("/sparks")));
      if (next !== "edit" && next !== "hide") await page.openRow("A");
      const last = "First line\n  New draft";
      if (next === "hide") { page.lifetime.hideSurface(); await page.elapse(); page.lifetime.showSurface(); }
      else await page.write({ body: last });
      if (next === "return") await page.fire(click("[data-lingguang-back]"));
      hold.resolve();
      await create;
      await page.elapse();
      if (next === "return" || next === "hide") assert.equal(page.context()?.object, undefined);
      else {
        assert.equal(page.context()?.object?.id, "A");
        assert.equal(page.part("[data-lingguang-body]").value, last);
      }
      await page.saveNow();
      assert.equal(page.store.get("A")?.body, next === "hide" ? "First line" : last);
      if (next === "file") {
        assert.equal(page.store.get("S1")?.status, "inbox");
        await page.openRow("S1");
        assert.ok(page.part("[data-lingguang-body]").value.startsWith("Note\n  from the file"));
      } else assert.equal(page.store.get("S1")?.status, "discarded");
    } finally { hold.resolve(); page.restore(); }
  });
}

test("Lingguang opens the created idea even when the next list read fails", async () => {
  let offline = false;
  const page = await mounted([], { list: () => offline ? json({ error: "List unavailable" }, 503) : null });
  try {
    offline = true;
    await page.fire(click("[data-lingguang-capture]"));
    assert.equal(page.context()?.object?.id, "S1");
    await page.write({ body: "Stay in this idea" });
    offline = false;
    await page.fire(click("[data-lingguang-back]"));
    await page.openRow("S1");
    assert.equal(page.part("[data-lingguang-body]").value, "Stay in this idea");
    assert.equal(page.calls.filter(c => c.method === "POST" && c.path.endsWith("/sparks")).length, 1);
  } finally { page.restore(); }
});

test("BCDR-01 BCDR-03 a scoped refresh updates an open spark, preserves typing and stops on unload", async () => {
  const page = await mounted([spark("S1", "Spark", "Original")]);
  try {
    await page.workbenchSelects("S1");
    const body = page.part("[data-lingguang-body]");
    page.store.set("S1", { ...page.store.get("S1")!, body: "Another view's edit", updated_at: "2026-10-10" });
    await page.refresh();
    assert.equal(body.value, "Another view's edit");
    await page.write({ body: "Still typing" });
    page.store.set("S1", { ...page.store.get("S1")!, body: "Concurrent edit", updated_at: "2026-10-11" });
    await page.refresh();
    assert.equal(body.value, "Still typing");
    page.lifetime.unload();
    const requests = page.calls.length;
    await page.refresh();
    assert.equal(page.calls.length, requests);
  } finally { page.restore(); }
});

test("a new spark left blank is discarded when the person goes back to the list, without asking", async () => {
  const page = await mounted([spark("OLD", "想法", "有内容")]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    assert.equal(page.store.get("S1")?.status, "inbox", "made at once, as before");
    await page.fire(click("[data-lingguang-back]"));
    assert.equal(page.discards().length, 1);
    assert.deepEqual(page.discards()[0]!.body, { ids: ["S1"], expected_updated_at: { S1: "2026-10-09T00:00:00.000Z" } }, "asked at the copy it was judged by, so a write made elsewhere since would refuse it");
    assert.deepEqual(page.discards()[0]!.stored_updated_at, { S1: "2026-10-09T00:00:00.000Z" });
    assert.equal(page.store.get("S1")?.status, "discarded");
    assert.equal(page.store.get("OLD")?.status, "inbox");
  } finally { page.restore(); }
});

test("a new spark with a body is kept, and so is one that only got a title", async () => {
  const page = await mounted([]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    await page.write({ body: "刚冒出来的想法" });
    await page.fire(click("[data-lingguang-back]"));
    await page.fire(click("[data-lingguang-capture]"));
    await page.write({ title: "只有标题" });
    await page.fire(click("[data-lingguang-back]"));
    assert.equal(page.discards().length, 0);
    assert.deepEqual([...page.store.values()].map(item => item.status), ["inbox", "inbox"]);
  } finally { page.restore(); }
});

test("opening another spark or making another new one also leaves the blank one", async () => {
  const page = await mounted([spark("OLD", "想法", "有内容")]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    await page.openRow("OLD");
    assert.deepEqual(page.discards().map(call => call.body.ids), [["S1"]]);
    await page.fire(click("[data-lingguang-capture]"));
    await page.fire(click("[data-lingguang-capture]"));
    assert.deepEqual(page.discards().map(call => call.body.ids), [["S1"], ["S2"]]);
    assert.deepEqual([...page.store.values()].filter(item => item.status === "inbox").map(item => item.id).sort(), ["OLD", "S3"]);
  } finally { page.restore(); }
});

test("a spark that was already there, even a blank one, is never discarded on leaving", async () => {
  const page = await mounted([spark("OLD", "")]);
  try {
    await page.openRow("OLD");
    assert.equal(page.part("[data-lingguang-editor-title]").textContent, "未命名想法", "display renders localized placeholder for empty title");
    assert.equal(page.part("[data-lingguang-title]").value, "", "title input stays empty rather than injecting localized placeholder");
    await page.fire(click("[data-lingguang-back]"));
    assert.equal(page.discards().length, 0);
  } finally { page.restore(); }
});

test("it is the server's copy that decides: a spark written elsewhere meanwhile is kept", async () => {
  const page = await mounted([], { onGet: current => ({ ...current, body: "助理刚替你记了一句" }) });
  try {
    await page.fire(click("[data-lingguang-capture]"));
    await page.fire(click("[data-lingguang-back]"));
    assert.equal(page.discards().length, 0);
    assert.equal(page.store.get("S1")?.status, "inbox");
  } finally { page.restore(); }
});

test("a failed tidy-up is silent: the spark stays and the person still gets back to the list", async () => {
  const page = await mounted([], { discard: () => json({ error: "暂时丢不掉" }, 503) });
  try {
    await page.fire(click("[data-lingguang-capture]"));
    await page.fire(click("[data-lingguang-back]"));
    assert.equal(page.discards().length, 1);
    assert.equal(page.store.get("S1")?.status, "inbox");
    assert.equal(page.part("[data-lingguang-note]").textContent, "");
    assert.equal(page.part("[data-lingguang-stage-workspace]").hidden, true);
  } finally { page.restore(); }
});

test("a spark that went into a brainstorm is in use: leaving it does not throw it away", async () => {
  const page = await mounted([]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    await page.fire(click(BRAINSTORM));
    assert.deepEqual(page.calls.filter(call => call.path === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/conversations").map(call => call.body.spark_ids), [["S1"]]);
    await page.fire(click("[data-lingguang-back]"));
    assert.equal(page.discards().length, 0);
    assert.equal(page.calls.some(call => call.method === "GET" && call.path === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/S1"), false, "it is not even read: it was never going to be thrown away");
    assert.equal(page.store.get("S1")?.status, "inbox");
    // The same when it is left by the page being hidden while the chat is open.
    await page.fire(click("[data-lingguang-capture]"));
    await page.fire(click(BRAINSTORM));
    page.lifetime.hideSurface(); await page.elapse();
    assert.equal(page.discards().length, 0);
    assert.equal(page.store.get("S2")?.status, "inbox");
    page.lifetime.unload(); await page.elapse();
    assert.equal(page.discards().length, 0, "the closing registration was withdrawn when the brainstorm opened");
  } finally { page.restore(); }
});

test("when the workbench hides the page for another plugin, the blank spark is thrown away and the editor is closed", async () => {
  const page = await mounted([spark("OLD", "想法", "有内容")]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    assert.equal(page.editorOpen(), true);
    page.lifetime.hideSurface(); await page.elapse();
    assert.deepEqual(page.discards().map(call => call.body.ids), [["S1"]]);
    assert.equal(page.discards()[0]!.keepalive, undefined, "an ordinary call: the page is still here");
    assert.ok(page.calls.findIndex(call => call.method === "GET" && call.path === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/S1") < page.calls.indexOf(page.discards()[0]!), "the Host's copy was read first");
    assert.equal(page.editorOpen(), false, "what comes back is the list");
    assert.equal(page.store.get("S1")?.status, "discarded");
    assert.equal(page.store.get("OLD")?.status, "inbox");
    page.lifetime.showSurface(); await page.elapse();
    assert.equal(page.discards().length, 1);
  } finally { page.restore(); }
});

test("hiding the page leaves alone a spark with words, one that was already there, and one written to elsewhere meanwhile", async () => {
  const written = await mounted([]);
  try {
    await written.fire(click("[data-lingguang-capture]"));
    await written.write({ body: "刚冒出来的想法" });
    written.lifetime.hideSurface(); await written.elapse();
    assert.equal(written.discards().length, 0);
    assert.equal(written.editorOpen(), true, "words on screen: nothing is closed under the person");
  } finally { written.restore(); }
  const old = await mounted([spark("OLD", "")]);
  try {
    await old.openRow("OLD");
    old.lifetime.hideSurface(); await old.elapse();
    assert.equal(old.discards().length, 0);
    assert.equal(old.editorOpen(), true);
  } finally { old.restore(); }
  const elsewhere = await mounted([], { onGet: current => ({ ...current, body: "助理刚替你记了一句" }) });
  try {
    await elsewhere.fire(click("[data-lingguang-capture]"));
    elsewhere.lifetime.hideSurface(); await elsewhere.elapse();
    assert.equal(elsewhere.discards().length, 0);
    assert.equal(elsewhere.store.get("S1")?.status, "inbox");
  } finally { elsewhere.restore(); }
});

test("words saved and then erased inside the save delay: the erasure is saved before the spark is judged, so it is blank and goes", async () => {
  // The judgement reads the Host's copy. Closing the editor without saving first would throw away the erasure and judge the old words.
  for (const leave of ["hide", "back"] as const) {
    const page = await mounted([]);
    try {
      await page.fire(click("[data-lingguang-capture]"));
      await page.write({ body: "存过的话" });
      await page.saveNow();
      assert.equal(page.store.get("S1")?.body, "存过的话", "typed and saved");
      await page.write({ body: "" });
      assert.equal(page.store.get("S1")?.body, "存过的话", "erased on screen, its save still waiting out the delay");
      if (leave === "hide") { page.lifetime.hideSurface(); await page.elapse(); } else await page.fire(click("[data-lingguang-back]"));
      assert.equal(page.store.get("S1")?.body, "", `${leave}: the erasure was saved first`);
      assert.deepEqual(page.discards().map(call => call.body.ids), [["S1"]], leave);
      assert.equal(page.store.get("S1")?.status, "discarded", leave);
      assert.equal(page.editorOpen(), false, leave);
    } finally { page.restore(); }
  }
});

test("a tab or window that is only hidden is not leaving", async () => {
  const page = await mounted([]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    page.lifetime.hideDocument(); await page.elapse();
    page.lifetime.showDocument(); await page.elapse();
    assert.equal(page.discards().length, 0);
    assert.equal(page.editorOpen(), true);
    assert.equal(page.store.get("S1")?.status, "inbox");
  } finally { page.restore(); }
});

test("a failed tidy-up on hiding is silent: the spark stays", async () => {
  const page = await mounted([], { discard: () => json({ error: "暂时丢不掉" }, 503) });
  try {
    await page.fire(click("[data-lingguang-capture]"));
    page.lifetime.hideSurface(); await page.elapse();
    assert.equal(page.discards().length, 1);
    assert.equal(page.store.get("S1")?.status, "inbox");
    assert.equal(page.part("[data-lingguang-note]").textContent, "");
  } finally { page.restore(); }
});

test("when the page goes away, the blank spark is thrown away with a call that outlives the page, judged by the copy the page last saw", async () => {
  const page = await mounted([]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    page.lifetime.unload(); await page.elapse();
    assert.deepEqual(page.discards().map(call => [call.body.ids, call.keepalive]), [[["S1"], true]]);
    assert.equal(page.calls.some(call => call.method === "GET" && call.path === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/S1"), false, "no time to read the Host's copy first");
    assert.equal(page.store.get("S1")?.status, "discarded");
    // The workbench keeps the record open in a page so a reload reopens it, and forgets it when the page reports it is back at its
    // list (data-expanded false). A reopen of a spark that was just thrown away would show 「这条灵光已丢掉或不存在」 on every reload.
    assert.equal(page.editorOpen(), false);
    assert.equal(page.expanded(), "false", "the editor is closed with the discard, so the workbench forgets the record to reopen");
  } finally { page.restore(); }
  // Words saved a moment ago and then cleared on screen: the copy last saved still has them, so it stays.
  const cleared = await mounted([]);
  try {
    await cleared.fire(click("[data-lingguang-capture]"));
    await cleared.write({ body: "存过的话" });
    await cleared.saveNow();
    assert.equal(cleared.store.get("S1")?.body, "存过的话", "saved");
    await cleared.write({ body: "" });
    cleared.lifetime.unload(); await cleared.elapse();
    assert.equal(cleared.discards().length, 0);
    assert.equal(cleared.expanded(), "true", "nothing was thrown away, so the record stays to be reopened");
    assert.equal(cleared.editorOpen(), true);
  } finally { cleared.restore(); }
  const written = await mounted([]);
  try {
    await written.fire(click("[data-lingguang-capture]"));
    await written.write({ body: "屏幕上有字" });
    written.lifetime.unload(); await written.elapse();
    assert.equal(written.discards().length, 0);
    assert.equal(written.expanded(), "true");
  } finally { written.restore(); }
  const refused = await mounted([], { discard: () => json({ error: "暂时丢不掉" }, 503) });
  try {
    await refused.fire(click("[data-lingguang-capture]"));
    refused.lifetime.unload(); await refused.elapse();
    assert.equal(refused.discards().length, 1);
    assert.equal(refused.store.get("S1")?.status, "inbox", "refused: it stays, in the list the page comes back as");
    assert.equal(refused.expanded(), "false");
    assert.equal(refused.part("[data-lingguang-note]").textContent, "", "and nothing is said about it");
  } finally { refused.restore(); }
});

test("once the editor is closed the surface stops naming the spark as the current object: back, hidden and going away alike", async () => {
  // The workbench reads this attribute to decide whether a record is already open (its Back and reload reopening); the placement
  // bar and the Assistant read it for the object in hand.
  const page = await mounted([]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    assert.equal(page.context()?.object?.id, "S1", "named while it is open");
    await page.fire(click("[data-lingguang-back]"));
    assert.equal(page.store.get("S1")?.status, "discarded");
    assert.equal(page.context()?.object, undefined, "back to the list");
    assert.equal(page.context()?.plugin_id, "1664eed4-14e6-4a1d-816d-0583cff24bab");
    await page.fire(click("[data-lingguang-capture]"));
    assert.equal(page.context()?.object?.id, "S2");
    page.lifetime.hideSurface(); await page.elapse();
    assert.equal(page.store.get("S2")?.status, "discarded");
    assert.equal(page.context()?.object, undefined, "hidden by the workbench");
    page.lifetime.showSurface();
    await page.fire(click("[data-lingguang-capture]"));
    assert.equal(page.context()?.object?.id, "S3");
    page.lifetime.unload(); await page.elapse();
    assert.equal(page.store.get("S3")?.status, "discarded");
    assert.equal(page.context()?.object, undefined, "the page going away");
  } finally { page.restore(); }
});

test("the workbench's own ways back to the list (its Back button, the plugin's name on the tab strip) also leave the blank spark", async () => {
  // It says "no item" with a select-item event and then folds the page (data-expanded false, the editor hidden) without asking the
  // plugin to close its editor; the plugin was left with a blank spark selected behind the list.
  const page = await mounted([spark("OLD", "想法", "有内容")]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    assert.equal(page.context()?.object?.id, "S1");
    await page.workbenchSelectsNothing(true);
    assert.deepEqual(page.discards().map(call => call.body.ids), [["S1"]]);
    assert.equal(page.store.get("S1")?.status, "discarded");
    assert.equal(page.store.get("OLD")?.status, "inbox");
    assert.equal(page.editorOpen(), false);
    assert.equal(page.expanded(), "false");
    assert.equal(page.context()?.object, undefined, "and the spark thrown away is not the object in hand");
    assert.equal(page.part("[data-lingguang-note]").textContent, "");
    await page.workbenchSelectsNothing(true);
    assert.equal(page.discards().length, 1, "saying it again takes nothing more");
  } finally { page.restore(); }
});

test("the workbench saying 「no item」 without folding the page leaves the blank spark where it is", async () => {
  const page = await mounted([]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    await page.workbenchSelectsNothing(false);
    assert.equal(page.discards().length, 0);
    assert.equal(page.editorOpen(), true);
    assert.equal(page.expanded(), "true");
    assert.equal(page.store.get("S1")?.status, "inbox");
  } finally { page.restore(); }
});

test("QEA-143 selecting the retained spark shows its folded editor without replacing its input", async () => {
  const page = await mounted([spark("OLD", "想法", "写下的正文")], { update: () => json({ error: "暂时存不上" }, 503) });
  try {
    await page.openRow("OLD");
    const body = page.part("[data-lingguang-body]");
    await page.write({ body: "编辑器保留的输入" });
    await page.saveNow();
    assert.equal(page.context()?.unsaved, true, "the save failed and the words are only on screen");
    const before = [...page.calls];
    await page.workbenchSelectsNothing(true);
    page.part("[data-lingguang-stage-workspace]").hidden = true;
    await page.workbenchSelects("OLD");
    assert.equal(page.expanded(), "true");
    assert.equal(page.editorOpen(), true);
    assert.equal(body.value, "编辑器保留的输入");
    assert.equal(page.context()?.object?.id, "OLD");
    assert.equal(page.context()?.unsaved, true);
    await page.workbenchSelects("OLD");
    assert.deepEqual(page.calls, before);
    assert.equal(page.store.get("OLD")?.body, "写下的正文");
  } finally { page.restore(); }
});

test("when the workbench folds the page, a spark with words, one that was already there, one written to elsewhere, one in a brainstorm and a refused discard all stay", async () => {
  const written = await mounted([]);
  try {
    await written.fire(click("[data-lingguang-capture]"));
    await written.write({ body: "刚冒出来的想法" });
    await written.workbenchSelectsNothing(true);
    assert.equal(written.discards().length, 0);
    assert.equal(written.store.get("S1")?.status, "inbox");
  } finally { written.restore(); }
  const old = await mounted([spark("OLD", "")]);
  try {
    await old.openRow("OLD");
    await old.workbenchSelectsNothing(true);
    assert.equal(old.discards().length, 0);
  } finally { old.restore(); }
  const elsewhere = await mounted([], { onGet: current => ({ ...current, body: "助理刚替你记了一句" }) });
  try {
    await elsewhere.fire(click("[data-lingguang-capture]"));
    await elsewhere.workbenchSelectsNothing(true);
    assert.equal(elsewhere.discards().length, 0);
    assert.equal(elsewhere.store.get("S1")?.status, "inbox");
  } finally { elsewhere.restore(); }
  const brainstorm = await mounted([]);
  try {
    await brainstorm.fire(click("[data-lingguang-capture]"));
    await brainstorm.fire(click(BRAINSTORM));
    await brainstorm.workbenchSelectsNothing(true);
    assert.equal(brainstorm.discards().length, 0);
    assert.equal(brainstorm.store.get("S1")?.status, "inbox");
  } finally { brainstorm.restore(); }
  const refused = await mounted([], { discard: () => json({ error: "暂时丢不掉" }, 503) });
  try {
    await refused.fire(click("[data-lingguang-capture]"));
    await refused.workbenchSelectsNothing(true);
    assert.equal(refused.discards().length, 1);
    assert.equal(refused.store.get("S1")?.status, "inbox");
    assert.equal(refused.editorOpen(), false);
    assert.equal(refused.part("[data-lingguang-note]").textContent, "");
  } finally { refused.restore(); }
});

// lingguang.discard carries the updated_at of the copy that decided. Words another caller
// (the Assistant, another window, MCP) wrote after that copy was read keep the spark, on every way of leaving.
const ELSEWHERE = "2026-10-09T01:00:00.000Z";
const writtenElsewhere = (store: Map<string, Spark>) => store.set("S1", { ...store.get("S1")!, body: "助理刚替你记了一句", updated_at: ELSEWHERE });

test("words another caller wrote between the page's read and its discard keep the spark, whichever way the person leaves", async () => {
  // The read and the discard are two calls: the Host's copy decided at the first, and it has changed by the second.
  for (const leave of ["back", "hide", "fold", "next"] as const) {
    let leaving = false, landed = false;
    const page = await mounted([], { afterGet: store => {
      if (leaving && !landed) { landed = true; writtenElsewhere(store); }
    } });
    try {
      await page.fire(click("[data-lingguang-capture]"));
      assert.equal(page.store.get("S1")?.body, "");
      leaving = true;
      if (leave === "back") await page.fire(click("[data-lingguang-back]"));
      else if (leave === "hide") { page.lifetime.hideSurface(); await page.elapse(); }
      else if (leave === "fold") await page.workbenchSelectsNothing(true);
      else await page.fire(click("[data-lingguang-capture]"));
      assert.equal(landed, true, `${leave}: the Host's copy was read`);
      assert.equal(page.discards().length >= 1, true, `${leave}: the page did ask`);
      assert.deepEqual(page.discards()[0]!.body.expected_updated_at, { S1: "2026-10-09T00:00:00.000Z" }, `${leave}: at the copy it had read`);
      assert.equal(page.store.get("S1")?.status, "inbox", `${leave}: refused, the spark is kept`);
      assert.equal(page.store.get("S1")?.body, "助理刚替你记了一句", leave);
      assert.equal(page.part("[data-lingguang-note]").textContent, "", `${leave}: nothing is said about a refused tidy-up`);
    } finally { page.restore(); }
  }
});

test("when the page goes away, words another caller wrote after the page's last read keep the spark: the Host refuses a discard of a copy that changed", async () => {
  const page = await mounted([]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    writtenElsewhere(page.store);
    page.lifetime.unload(); await page.elapse();
    assert.deepEqual(page.discards().map(call => [call.body, call.keepalive]), [[{ ids: ["S1"], expected_updated_at: { S1: "2026-10-09T00:00:00.000Z" } }, true]],
      "asked once, with keepalive, at the copy the page last saw");
    assert.equal(page.store.get("S1")?.status, "inbox", "refused: the spark and its words stay");
    assert.equal(page.store.get("S1")?.body, "助理刚替你记了一句");
    assert.equal(page.part("[data-lingguang-note]").textContent, "", "and nothing is said about it");
  } finally { page.restore(); }
});

test("when the page goes away, the discard is asked at the updated_at the page's own last save returned, not the one the spark was made with", async () => {
  // An erased title is saved (and given the Host's own empty-title fill-in) before the spark is still blank: the copy the page last saw is that save's answer.
  const page = await mounted([]);
  try {
    await page.fire(click("[data-lingguang-capture]"));
    await page.write({ body: "先写一点" });
    await page.saveNow();
    await page.write({ body: "" });
    await page.saveNow();
    const saved = page.store.get("S1")!.updated_at;
    assert.notEqual(saved, "2026-10-09T00:00:00.000Z", "the save moved the spark's updated_at");
    page.lifetime.unload(); await page.elapse();
    assert.deepEqual(page.discards().map(call => [call.body.expected_updated_at, call.keepalive]), [[{ S1: saved }, true]]);
    assert.equal(page.store.get("S1")?.status, "discarded", "still blank, so it goes");
  } finally { page.restore(); }
});

test("a move of the open spark waits for what is typed, and a save that fails stops it", async () => {
  let refuse = false;
  const page = await mounted([spark("OLD", "想法", "第一行")], { update: () => refuse ? json({ error: "暂时存不上" }, 503) : null });
  try {
    await page.openRow("OLD");
    await page.write({ body: "移动前刚写的" });
    assert.equal(page.placementWaits("link", "OLD").length + page.placementWaits("move", "ELSE").length, 0, "only a move of this spark waits");
    await Promise.all(page.placementWaits("move", "OLD"));
    assert.equal(page.store.get("OLD")?.body, "移动前刚写的");
    refuse = true;
    await page.write({ body: "存不上的" });
    await assert.rejects(Promise.all(page.placementWaits("move", "OLD")), /暂时存不上/);
    assert.equal(page.part("[data-lingguang-body]").value, "存不上的");
  } finally { page.restore(); }
});

/** The person picks a file: the page reads it (the Host answers with `options.reading`) and keeps it as a spark. The title the page asked the Host to make that spark with. */
async function titleKeptFrom(page: Awaited<ReturnType<typeof mounted>>, name: string): Promise<string | undefined> {
  const input = page.part("[data-lingguang-file]");
  Object.assign(input, { files: [{ name, size: 6, arrayBuffer: async () => new TextEncoder().encode("内容").buffer }] });
  await input.listeners.change!({});
  const made = () => page.calls.find(call => call.method === "POST" && call.path === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks");
  for (let turn = 0; turn < 20 && !made(); turn += 1) await page.elapse();
  await page.elapse();
  return made()?.body.title as string | undefined;
}

test("RAC-1843 a file's reading is kept as a spark under the reading's whole title", async () => {
  const page = await mounted([], { reading: { text: "正文", title: "a" + "🟢".repeat(300) } });
  try {
    assert.equal(await titleKeptFrom(page, "笔记.md"), "a" + "🟢".repeat(300), "the whole title");
  } finally { page.restore(); }
});

test("RAC-1844 a file's reading with no title of its own is kept under the file's whole name without its extension", async () => {
  const page = await mounted([], { reading: { text: "正文" } });
  try {
    assert.equal(await titleKeptFrom(page, "a".repeat(79) + "🟢尾尾尾.md"), "a".repeat(79) + "🟢尾尾尾", "the whole name");
  } finally { page.restore(); }
});

test("P1-73 brainstorm labels user messages with handover.me instead of action.capture", async () => {
  const selected = spark("S1", "Window", "Light");
  const page = await mounted([selected], { history: [{ role: "user", body: "My thought" }, { role: "assistant", body: "Model reply" }] });
  try {
    await page.workbenchSelects(selected.id);
    await page.fire(click(BRAINSTORM));
    const messages = page.part("[data-lingguang-messages]").children;
    assert.equal(messages.length, 2);
    assert.equal(messages[0]!.children[0]!.textContent, "我");
    assert.equal(messages[1]!.children[0]!.textContent, "灵光");
  } finally { page.restore(); }
});

test("P1-73 ask form catches save rejection without unhandled promise or handover", async () => {
  const page = await mounted([spark("S1", "Title", "Body")]);
  const savedFetch = globalThis.fetch;
  const savedRequest = (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest;
  try {
    await page.workbenchSelects("S1");
    await page.write({ body: "Unsaved edit" });
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const parsed = new URL(url, "http://lingguang.test");
      if (init?.method === "POST" && parsed.pathname.endsWith("/sparks/S1")) return json({ error: "Save failed" }, 500);
      return savedFetch(url, init);
    }) as typeof fetch;
    (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest = {
      show(target: { textContent: string }, _error: unknown, fallback: string) { target.textContent = fallback; },
    };
    page.part("[data-lingguang-ask-input]").value = "Summarize this";
    await page.part("[data-lingguang-ask]").listeners.submit!({ preventDefault() {} });
    assert.equal(page.offers.length, 0);
    assert.equal(page.part("[data-lingguang-note]").hidden, false);
    assert.equal(page.part("[data-lingguang-note]").textContent, "保存失败");
  } finally {
    (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest = savedRequest;
    page.restore();
  }
});

test("P1-73 pressing Escape on the ask form hides it and resets aria-expanded to false", async () => {
  const page = await mounted([spark("S1", "Title", "Body")]);
  try {
    const toggle = page.part("[data-lingguang-ask-toggle]");
    const aria = new Map<string, string>();
    toggle.setAttribute = (name?: string, value?: string) => { if (name !== undefined && value !== undefined) aria.set(name, value); };
    page.part("[data-lingguang-ask]").hidden = true;
    await page.fire(click("[data-lingguang-ask-toggle]"));
    assert.equal(page.part("[data-lingguang-ask]").hidden, false);
    assert.equal(aria.get("aria-expanded"), "true");
    await page.part("[data-lingguang-ask]").listeners.keydown!({ key: "Escape" });
    assert.equal(page.part("[data-lingguang-ask]").hidden, true);
    assert.equal(aria.get("aria-expanded"), "false");
  } finally { page.restore(); }
});

test("P1-73 saving an empty title keeps the untitled fallback in editor header and list row", async () => {
  const page = await mounted([spark("S1", "原标题", "正文")]);
  try {
    const rowsEl = page.part("[data-lingguang-rows]");
    rowsEl.querySelector = (selector?: string) => {
      if (selector !== '[data-lingguang-id="S1"]') return null;
      const row = rowsEl.children[0]?.children[0];
      if (!row) return null;
      row.querySelector = (inner?: string) => inner === "[data-lingguang-preview]" ? row.children[0]?.children[0] ?? null : null;
      return row;
    };
    await page.workbenchSelects("S1");
    await page.write({ title: "", body: "" });
    await page.saveNow();
    assert.equal(page.store.get("S1")?.title, "");
    assert.equal(page.part("[data-lingguang-editor-title]").textContent, "未命名想法");
    const preview = rowsEl.children[0]?.children[0]?.children[0]?.children[0];
    assert.equal(preview?.textContent, "未命名想法");
    assert.equal(preview?.title, "未命名想法");
  } finally { page.restore(); }
});

test("P1-73 annotateFates retries after a transient describe failure instead of caching empty", async () => {
  let describeCalls = 0;
  const page = await mounted([spark("S1", "Idea", "Body")], {
    describe: () => {
      describeCalls += 1;
      return describeCalls === 1
        ? json({ error: "transient" }, 500)
        : json({ associations: [{ type: "derived_into", target: { kind: "object", plugin: { title: "Pages" } } }] });
    },
  });
  try {
    assert.equal(describeCalls, 1);
    const rowsEl = page.part("[data-lingguang-rows]");
    rowsEl.querySelectorAll = (selector?: string) => selector === "[data-lingguang-fate]" ? rowsEl.children.map(item => item.children[0]!.children[2]!) : [];
    await page.refresh();
    await page.elapse();
    assert.equal(describeCalls, 2);
    const fate = rowsEl.children[0]!.children[0]!.children[2]!;
    assert.equal(fate.textContent, "已转为「Pages」");
    assert.equal(fate.hidden, false);
  } finally { page.restore(); }
});

test("P2-4 Lingguang leaveEditing confirms discard on save failure across back, pick, capture and openWanted", async () => {
  let failUpdate = true;
  const page = await mounted([spark("OLD1", "第一条", "原文一"), spark("OLD2", "第二条", "原文二")], {
    update: () => failUpdate ? json({ error: "暂时存不上" }, 503) : null,
  });
  const g = globalThis as unknown as { molisWorkRequest?: ((...args: unknown[]) => unknown) & Record<string, unknown> };
  const savedRequest = g.molisWorkRequest;
  try {
    g.molisWorkRequest = Object.assign(
      (...args: unknown[]) => savedRequest!(...args),
      savedRequest,
      { show(target: { textContent: string }, _error: unknown, fallback: string) { target.textContent = fallback; } },
    );
    const dialog = page.part("[data-lingguang-confirm]") as FakeNode & { returnValue?: string };
    const confirmText = element(), confirmOk = element();
    dialog.querySelector = (sel?: string) => sel === "[data-confirm-text]" ? confirmText : sel === "[data-confirm-ok]" ? confirmOk : element();
    const prompts: Array<{ text: string; ok: string; answer: "ok" | "cancel" }> = [];
    let nextAnswer: "ok" | "cancel" = "cancel";
    dialog.showModal = () => {
      prompts.push({ text: confirmText.textContent, ok: confirmOk.textContent, answer: nextAnswer });
      dialog.returnValue = nextAnswer;
      void dialog.listeners.close?.({});
    };

    // 1. back: save fails -> shows failure & asks; Cancel stays on editor; second back in failed state asks without redundant POST and OK leaves.
    await page.openRow("OLD1");
    await page.write({ body: "未保存修改" });
    nextAnswer = "cancel";
    await page.fire(click("[data-lingguang-back]"));
    assert.equal(page.editorOpen(), true, "cancelling discard keeps editor open");
    assert.equal(page.part("[data-lingguang-body]").value, "未保存修改");
    assert.equal(page.part("[data-lingguang-note]").hidden, false, "save failure stays visible on cancel");
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0]!.ok, "放弃并离开");

    const postsBeforeSecondBack = page.calls.filter(c => c.method === "POST" && c.path.endsWith("/sparks/OLD1")).length;
    nextAnswer = "ok";
    await page.fire(click("[data-lingguang-back]"));
    assert.equal(page.editorOpen(), false, "confirming discard returns to list");
    assert.equal(page.calls.filter(c => c.method === "POST" && c.path.endsWith("/sparks/OLD1")).length, postsBeforeSecondBack, "already-failed save asks directly without redundant POST");
    assert.equal(page.store.get("OLD1")?.body, "原文一");

    // 2. pick: switching rows asks and leaves only when confirmed.
    await page.openRow("OLD1");
    await page.write({ body: "切行未保存" });
    nextAnswer = "cancel";
    await page.openRow("OLD2");
    assert.equal(page.context()?.object?.id, "OLD1", "cancelling keeps OLD1 open");
    nextAnswer = "ok";
    await page.openRow("OLD2");
    assert.equal(page.context()?.object?.id, "OLD2", "confirming discard switches to OLD2");

    // 3. capture: creating a new spark asks and creates only when confirmed.
    await page.write({ body: "新建前未保存" });
    const createsBefore = page.calls.filter(c => c.method === "POST" && c.path.endsWith("/sparks")).length;
    nextAnswer = "cancel";
    await page.fire(click("[data-lingguang-capture]"));
    assert.equal(page.calls.filter(c => c.method === "POST" && c.path.endsWith("/sparks")).length, createsBefore);
    assert.equal(page.context()?.object?.id, "OLD2");
    nextAnswer = "ok";
    await page.fire(click("[data-lingguang-capture]"));
    assert.equal(page.calls.filter(c => c.method === "POST" && c.path.endsWith("/sparks")).length, createsBefore + 1);
    assert.equal(page.context()?.object?.id, "S1");

    // 4. openWanted: deep link to another spark asks and switches when confirmed.
    failUpdate = true;
    await page.openRow("OLD1");
    await page.write({ body: "外链切入未保存" });
    nextAnswer = "cancel";
    await page.workbenchSelects("OLD2");
    assert.equal(page.context()?.object?.id, "OLD1");
    nextAnswer = "ok";
    await page.workbenchSelects("OLD2");
    assert.equal(page.context()?.object?.id, "OLD2");
  } finally {
    g.molisWorkRequest = savedRequest;
    page.restore();
  }
});

test("P3 Lingguang reverting edits back to the saved copy clears the save line without flashing Saved", async () => {
  const page = await mounted([spark("S1", "标题", "原文")]);
  const win = (globalThis as unknown as { window: Record<string, unknown> }).window;
  const states: string[] = [];
  let flushes = 0;
  win.molisAutosave = (_target: unknown, save: () => Promise<unknown>, options: { onStateChange?: (state: string) => void }) => ({
    markDirty() { states.push("dirty"); options.onStateChange?.("dirty"); },
    flush() {
      flushes += 1;
      return save().then(() => { states.push("saved"); options.onStateChange?.("saved"); }, () => { states.push("error"); options.onStateChange?.("error"); });
    },
    dispose() { states.push("disposed"); },
  });
  try {
    await page.openRow("S1");
    states.length = 0;
    flushes = 0;
    await page.write({ body: "原文加字" });
    assert.deepEqual(states, ["dirty"]);
    assert.equal(page.part("[data-lingguang-save-status]").dataset.mwState, "unsaved");

    // Revert back to the original body before save runs: save line resets quietly with zero "saved" flash and zero POSTs.
    await page.write({ body: "原文" });
    await page.saveNow();
    assert.equal(flushes, 0, "unchanged revert must not flush autosave into a Saved flash");
    assert.equal(states.includes("saved"), false);
    assert.equal(page.part("[data-lingguang-save-status]").dataset.mwState, undefined);
    assert.equal(page.calls.filter(c => c.method === "POST" && c.path.endsWith("/sparks/S1")).length, 0);
  } finally { page.restore(); }
});

test("D6 a line written elsewhere while the person types is kept with theirs, said, and taken out again in one press", async () => {
  const page = await mounted([spark("S1", "Idea", "one\ntwo\n")]);
  const elsewhere = (next: Partial<Spark>) => page.store.set("S1", { ...page.store.get("S1")!, ...next, updated_at: "2026-10-10T00:00:00.000Z" });
  try {
    await page.workbenchSelects("S1");
    const body = page.part("[data-lingguang-body]"), title = page.part("[data-lingguang-title]");
    await page.write({ body: "one mine\ntwo\n" });
    elsewhere({ body: "one\ntwo\nfrom the assistant\n" });
    await page.saveNow();
    assert.equal(page.store.get("S1")!.body, "one mine\ntwo\nfrom the assistant\n");
    assert.equal(body.value, "one mine\ntwo\nfrom the assistant\n", "what came in is on the page, so the next save does not take it out");
    assert.deepEqual(page.toasts.map(toast => toast.message), ["正文已在其他位置修改，双方的更改已自动合并保留。"]);

    await page.write({ body: body.value + "typed since\n" });
    page.toasts[0]!.undo!();
    await page.saveNow();
    assert.equal(page.store.get("S1")!.body, "one mine\ntwo\ntyped since\n", "only the other place's line goes");
    assert.equal(page.toasts.length, 1);

    await page.write({ title: "My title" });
    elsewhere({ title: "Their title" });
    await page.saveNow();
    assert.equal(page.store.get("S1")!.title, "My title");
    assert.match(page.toasts[1]!.message, /Their title/u);
    page.toasts[1]!.undo!();
    await page.saveNow();
    assert.deepEqual([page.store.get("S1")!.title, title.value], ["Their title", "Their title"]);
  } finally { page.restore(); }
});

for (const leave of [false, true]) {
  test(`Lingguang one undo restores both a title and a body after simultaneous edits, leave=${leave}`, async () => {
    const page = await mounted([spark("A", "Original", "one\ntwo\n")]);
    try {
      await page.openRow("A");
      await page.write({ title: "My title", body: "one mine\ntwo\n" });
      page.store.set("A", { ...page.store.get("A")!, title: "Other title", body: "one\ntwo\nother\n" });
      await page.saveNow();
      const saved = () => [page.store.get("A")!.title, page.store.get("A")!.body];
      assert.deepEqual(saved(), ["My title", "one mine\ntwo\nother\n"]);
      assert.equal(page.toasts.length, 1);
      if (leave) await page.fire(click("[data-lingguang-back]"));
      page.toasts[0]!.undo!();
      await page.elapse();
      await page.saveNow();
      assert.deepEqual(saved(), ["Other title", "one mine\ntwo\n"]);
    } finally { page.restore(); }
  });
}

for (const view of ["editor", "list", "reopen", "talk"]) {
  test("Lingguang merge undo keeps a later title and body in the " + view, async () => {
    const page = await mounted([spark("A", "Original", "one\ntwo\n")]);
    try {
      await page.openRow("A");
      await page.write({ title: "My title", body: "one mine\ntwo\n" });
      page.store.set("A", { ...page.store.get("A")!, title: "Other title", body: "one\ntwo\nother\n" });
      await page.saveNow();
      if (view === "list" || view === "reopen") await page.fire(click("[data-lingguang-back]"));
      if (view === "reopen") await page.openRow("A");
      if (view === "talk") await page.fire(click(BRAINSTORM));
      const kept = page.store.get("A")!, later = "Titre\n  in another tab";
      page.store.set("A", { ...kept, title: later, body: kept.body + "later\n", updated_at: "2026-10-10T00:00:00.000Z" });
      page.toasts[0]!.undo!();
      await page.elapse();
      await page.saveNow();
      assert.equal(page.store.get("A")?.title, later);
      assert.equal(page.store.get("A")?.body, "one mine\ntwo\nlater\n");
      if (view === "list") await page.openRow("A");
      if (view === "talk") {
        assert.equal(page.part("[data-lingguang-pane=chat]").hidden, false);
        await page.fire(click("[data-lingguang-text]"));
      }
      assert.equal(page.part("[data-lingguang-title]").value, later);
      assert.equal(page.part("[data-lingguang-body]").value, "one mine\ntwo\nlater\n");
    } finally { page.restore(); }
  });
}

test("Lingguang merge undo protects a later rename on retry and allows the next manual edit", async () => {
  let fail = false;
  const page = await mounted([spark("A", "Original")], { update: () => fail ? json({ error: "Save failed" }, 503) : null });
  try {
    await page.openRow("A");
    await page.write({ title: "Mine" });
    page.store.set("A", { ...page.store.get("A")!, title: "Theirs" });
    await page.saveNow();
    fail = true;
    page.toasts[0]!.undo!();
    await page.saveNow();
    assert.equal(page.context()?.unsaved, true);
    assert.equal(page.part("[data-lingguang-title]").value, "Theirs");
    page.store.set("A", { ...page.store.get("A")!, title: "In the meantime" });
    fail = false;
    await page.saveNow();
    assert.equal(page.store.get("A")?.title, "In the meantime");
    assert.equal(page.part("[data-lingguang-title]").value, "In the meantime");
    await page.write({ title: "New manual title" });
    await page.saveNow();
    assert.equal(page.store.get("A")?.title, "New manual title");
  } finally { page.restore(); }
});

test("Lingguang merge undo of an empty title does not erase a later rename on the next body edit", async () => {
  const page = await mounted([spark("A", "Original")]);
  try {
    await page.openRow("A");
    const title = page.part("[data-lingguang-title]");
    Object.assign(title, { selectionStart: 0, selectionEnd: 0, setSelectionRange() {} });
    Object.assign(globalThis.document, { activeElement: title });
    await page.write({ title: "Mine" });
    page.store.set("A", { ...page.store.get("A")!, title: "" });
    await page.saveNow();
    page.store.set("A", { ...page.store.get("A")!, title: "Later" });
    page.toasts[0]!.undo!();
    await page.saveNow();
    assert.equal(title.value, "Later");
    await page.write({ body: "A line" });
    await page.saveNow();
    assert.equal(page.store.get("A")?.title, "Later");
  } finally { page.restore(); }
});

test("Lingguang merge undo fits the frame toast and restores the entire long title", async () => {
  const page = await mounted([spark("A", "Original")]);
  try {
    const long = "Original words\n  " + "🌙".repeat(2_000) + " end";
    await page.openRow("A");
    await page.write({ title: "Mine" });
    page.store.set("A", { ...page.store.get("A")!, title: long });
    await page.saveNow();
    assert.ok(page.toasts[0]!.message.length <= 4_000);
    page.toasts[0]!.undo!();
    await page.saveNow();
    assert.equal(page.store.get("A")?.title, long);
  } finally { page.restore(); }
});

test("D6 words typed while a save is out are merged by the next one, and a title renamed elsewhere stands when the person did not touch it", async () => {
  const page = await mounted([spark("S1", "Idea", "one\n")]);
  try {
    await page.workbenchSelects("S1");
    const body = page.part("[data-lingguang-body]");
    await page.write({ body: "one\nmine\n" });
    page.store.set("S1", { ...page.store.get("S1")!, title: "Renamed", body: "theirs\none\n" });
    const sent = page.calls.length, [saving] = page.placementWaits("move", "S1");
    while (page.calls.length === sent) await Promise.resolve();
    await page.write({ body: "one\nmine\nmore\n" });
    await saving;
    assert.equal(body.value, "one\nmine\nmore\n", "what is being typed is not replaced");
    await page.saveNow();
    assert.equal(page.store.get("S1")!.body, "theirs\none\nmine\nmore\n");
    assert.equal(body.value, "theirs\none\nmine\nmore\n");
    assert.equal(page.store.get("S1")!.title, "Renamed");
    assert.equal(page.part("[data-lingguang-title]").value, "Renamed");
  } finally { page.restore(); }
});
