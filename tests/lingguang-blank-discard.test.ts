import assert from "node:assert/strict";
import test from "node:test";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";

import { LINGGUANG_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-lingguang";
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
  setAttribute(name?: string, value?: string): void; getAttribute(): null; append(...nodes: FakeNode[]): void; replaceChildren(...nodes: FakeNode[]): void;
  querySelector(selector?: string): FakeNode | null; querySelectorAll(): FakeNode[]; closest(): null; contains(): boolean;
  focus(): void; select(): void; removeEventListener(): void; showModal(): void; close(): void;
  addEventListener(type: string, fn: (event: unknown) => void): void;
}
function element(): FakeNode {
  const node: FakeNode = {
    hidden: false, textContent: "", value: "", title: "", className: "", innerHTML: "", disabled: false, dataset: {}, style: {}, children: [], listeners: {},
    classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {}, getAttribute() { return null; },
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
const BRAINSTORM = "[data-lingguang-brainstorm], [data-lingguang-brainstorm-current]";
const flush = async () => { for (let i = 0; i < 12; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

interface Spark { id: string; project_id: string; title: string; body: string; source_kind: "manual"; status: "inbox" | "discarded"; created_at: string; updated_at: string }
const spark = (id: string, title: string, body = ""): Spark => ({ id, project_id: "p", title, body, source_kind: "manual", status: "inbox", created_at: "2026-10-09T00:00:00.000Z", updated_at: "2026-10-09T00:00:00.000Z" });

async function mounted(initial: Spark[], options: { onGet?: (spark: Spark) => Spark; /** Runs after the Host has answered a read: someone else writes to the spark before the page's next call. */ afterGet?: (store: Map<string, Spark>) => void;
  discard?: () => Response | null; /** What the Host answers when a file or a link is read. */ reading?: { text: string; title?: string } } = {}) {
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
  // The workbench watches this attribute: a page that says it is back at its list is a record to forget.
  const attributes = new Map<string, string>();
  workbench.setAttribute = (name, value) => { attributes.set(String(name), String(value)); };
  (workbench as { getAttribute(name?: string): string | null }).getAttribute = name => attributes.get(String(name)) ?? null;
  const parts = new Map<string, FakeNode>();
  const part = (selector: string) => { let found = parts.get(selector); if (!found) { found = element(); parts.set(selector, found); } return found; };
  workbench.querySelector = (selector?: string) => part(selector ?? "");
  part("[data-lingguang=directory]").contains = () => true;
  Object.assign(globalThis, {
    document: { querySelector: (selector: string) => selector === "[data-lingguang=workbench]" ? workbench : null, createElement: () => element(), addEventListener() {}, hidden: false },
    window: { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} },
    location: { search: "" },
  });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const parsed = new URL(url, "http://lingguang.test"), method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ method, path: parsed.pathname, body, keepalive: init?.keepalive });
    if (parsed.pathname === "/api/placement/describe") return json({ associations: [] });
    if (parsed.pathname === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks") {
      if (method === "GET") {
        const records = [...store.values()].filter(item => item.status === "inbox");
        const start = Number(parsed.searchParams.get("cursor") ?? 0), size = Number(parsed.searchParams.get("page_size") ?? 30);
        return json({ items: records.slice(start, start + size).map(({ body, ...item }) => ({ ...item, summary: body.split("\n")[0] })),
          next_cursor: start + size < records.length ? String(start + size) : null });
      }
      created += 1;
      const made = spark(`S${created}`, String(body.title ?? "未命名灵光"), String(body.body ?? ""));
      store.set(made.id, made);
      return json({ spark: made });
    }
    if (parsed.pathname === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/conversations") {
      const ids = body.spark_ids as string[];
      return json({ conversation: { id: "C1" }, sparks: ids.map(id => store.get(id)), messages: [] });
    }
    if (parsed.pathname === "/api/plugins/1664eed4-14e6-4a1d-816d-0583cff24bab/sparks/discard") {
      const refused = options.discard?.(); if (refused) return refused;
      // The Host's guard, the same as lingguang.update's: a spark that is no longer the copy the caller read is not discarded.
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
      clock += 1;
      const next = { ...current, title: String(body.title ?? current.title), body: String(body.body ?? current.body), updated_at: `2026-10-09T00:00:${String(clock).padStart(2, "0")}.000Z` };
      store.set(id, next);
      return json({ spark: next });
    }
    const answer = json({ spark: options.onGet ? options.onGet(current) : current });
    options.afterGet?.(store);
    return answer;
  }) as typeof fetch;
  const restoreText = installPageClientText("zh", chinesePagePacks("lingguang"));
  const factory = Function(`return (${LINGGUANG_CLIENT_FACTORY_SCRIPT})`)() as (host: ReturnType<typeof lingguangHost>) => void;
  let refresh: ((event: RefreshEvent) => void | Promise<void>) | undefined;
  factory(lingguangHost(lifetime, { onRefresh(handler: NonNullable<typeof refresh>) {
    refresh = handler;
    return () => { refresh = undefined; };
  } }));
  await flush();
  const fire = async (event: ReturnType<typeof click>) => { await workbench.listeners.click!(event); await flush(); };
  return {
    store, calls, fire, parts, part, lifetime,
    async refresh(event: RefreshEvent) { assert.ok(refresh); await refresh(event); },
    editorOpen: () => part("[data-lingguang-stage-workspace]").hidden === false,
    expanded: () => attributes.get("data-expanded"),
    /** What the surface tells the Assistant and the placement bar it has in hand (null before the page has said anything). */
    context: () => attributes.has("data-assistant-context") ? JSON.parse(attributes.get("data-assistant-context")!) as { plugin_id: string; object?: { kind: string; id: string }; unsaved?: boolean } : null,
    elapse: async () => { await flush(); },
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
    restore() { restoreText(); Object.assign(globalThis, { fetch: saved.fetch, document: saved.document, window: saved.window, location: saved.location }); },
  };
}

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
    await page.fire(click("[data-lingguang-id]", { lingguangId: "OLD" }));
    assert.deepEqual(page.discards().map(call => call.body.ids), [["S1"]]);
    await page.fire(click("[data-lingguang-capture]"));
    await page.fire(click("[data-lingguang-capture]"));
    assert.deepEqual(page.discards().map(call => call.body.ids), [["S1"], ["S2"]]);
    assert.deepEqual([...page.store.values()].filter(item => item.status === "inbox").map(item => item.id).sort(), ["OLD", "S3"]);
  } finally { page.restore(); }
});

test("a spark that was already there, even a blank one, is never discarded on leaving", async () => {
  const page = await mounted([spark("OLD", "未命名灵光")]);
  try {
    await page.fire(click("[data-lingguang-id]", { lingguangId: "OLD" }));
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
    await old.fire(click("[data-lingguang-id]", { lingguangId: "OLD" }));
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
      await page.fire(click("[data-lingguang-save-retry]"));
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
    await cleared.fire(click("[data-lingguang-save-retry]"));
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
  const page = await mounted([spark("OLD", "想法", "写下的正文")]);
  try {
    await page.fire(click("[data-lingguang-id]", { lingguangId: "OLD" }));
    const body = page.part("[data-lingguang-body]");
    const saveStatus = page.part("[data-lingguang-save-status]");
    body.value = "编辑器保留的输入";
    saveStatus.dataset.mwState = "failed";
    const before = [...page.calls];
    await page.workbenchSelectsNothing(true);
    page.part("[data-lingguang-stage-workspace]").hidden = true;
    await page.workbenchSelects("OLD");
    assert.equal(page.expanded(), "true");
    assert.equal(page.editorOpen(), true);
    assert.equal(body.value, "编辑器保留的输入");
    assert.equal(page.context()?.object?.id, "OLD");
    assert.equal(page.context()?.unsaved, true);
    assert.equal(saveStatus.dataset.mwState, "failed");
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
    await old.fire(click("[data-lingguang-id]", { lingguangId: "OLD" }));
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

// lingguang.discard carries the updated_at of the copy that decided, the same guard lingguang.update has: words another caller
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
    await page.write({ title: "" });
    await page.fire(click("[data-lingguang-save-retry]"));
    const saved = page.store.get("S1")!.updated_at;
    assert.notEqual(saved, "2026-10-09T00:00:00.000Z", "the save moved the spark's updated_at");
    page.lifetime.unload(); await page.elapse();
    assert.deepEqual(page.discards().map(call => [call.body.expected_updated_at, call.keepalive]), [[{ S1: saved }, true]]);
    assert.equal(page.store.get("S1")?.status, "discarded", "still blank, so it goes");
  } finally { page.restore(); }
});

test("RAC-135 the 转为待办 button carries the spark that is on screen and follows what is typed", async () => {
  const page = await mounted([spark("OLD", "想法", "第一行\n第二行")]);
  try {
    const button = page.part("[data-lingguang-todo]");
    assert.deepEqual(button.dataset, {}, "nothing is on screen before a spark is opened");
    await page.fire(click("[data-lingguang-id]", { lingguangId: "OLD" }));
    assert.deepEqual([button.dataset.contextId, button.dataset.contextTitle, button.dataset.contextText], ["OLD", "想法", "想法\n第一行\n第二行"]);
    await page.write({ title: "", body: "改成新的\n后面" });
    assert.deepEqual([button.dataset.contextId, button.dataset.contextTitle, button.dataset.contextText], ["OLD", "改成新的", "改成新的\n后面"], "a missing title is the body's first line");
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

test("RAC-1841 the 转为待办 button's title, taken from the body's first line, is cut at 80 characters, never half of one", async () => {
  // 80 units would end on half of the 40th 🟢 (U+1F7E2, two units each). lingguang.create counts characters, 80 of them, and the workbench takes a title up to
  // 200 units, so 80 characters (at most 160 units) arrive whole.
  const page = await mounted([spark("OLD", "想法", "第一行")]);
  try {
    const button = page.part("[data-lingguang-todo]");
    await page.fire(click("[data-lingguang-id]", { lingguangId: "OLD" }));
    await page.write({ title: "", body: "a" + "🟢".repeat(100) + "\n后面" });
    assert.equal(button.dataset.contextTitle, "a" + "🟢".repeat(79), "the first line cut at 80 characters: 'a' and 79 🟢");
    await page.write({ body: "🟢".repeat(80) + "尾" });
    assert.equal(button.dataset.contextTitle, "🟢".repeat(80), "80 characters are 160 units, all kept");
  } finally { page.restore(); }
});

test("RAC-1842 the 转为待办 button's text is cut at 3000 units and never ends on half of a character", async () => {
  // The workbench takes this text up to 4000 units (apps/workbench/src/browser/plugin-frame/intake.ts:26), so the bound stays 3000 units, not 3000 characters (up to
  // 6000 units, which it would cut again). Unit 3000 can fall between the two units of a 🟢 (U+1F7E2): that half is left out.
  const page = await mounted([spark("OLD", "想法", "第一行")]);
  try {
    const button = page.part("[data-lingguang-todo]");
    await page.fire(click("[data-lingguang-id]", { lingguangId: "OLD" }));
    const text = () => button.dataset.contextText!;
    await page.write({ title: "ab", body: "x".repeat(5000) });
    assert.deepEqual([text().length, text() === "ab\n" + "x".repeat(2997)], [3000, true], "plain text is cut at 3000 units");
    await page.write({ body: "🟢".repeat(2000) });
    assert.deepEqual([text().length, text() === "ab\n" + "🟢".repeat(1498)], [2999, true], "a cut between the two units of a 🟢 leaves that half out: 'ab', a line break and 1498 whole 🟢");
    await page.write({ title: "abc" });
    assert.deepEqual([text().length, text() === "abc\n" + "🟢".repeat(1498)], [3000, true], "a cut right after a whole 🟢 keeps all of it");
  } finally { page.restore(); }
});

test("RAC-1843 a file's reading is kept as a spark under the reading's own title cut at 80 characters, never half of one", async () => {
  // The Host gives a title of up to 200 characters; a spark's title is at most 80. 80 units would end on half of the 40th 🟢.
  const page = await mounted([], { reading: { text: "正文", title: "a" + "🟢".repeat(100) } });
  try {
    assert.equal(await titleKeptFrom(page, "笔记.md"), "a" + "🟢".repeat(79), "'a' and 79 🟢: 80 characters");
  } finally { page.restore(); }
});

test("RAC-1844 a file's reading with no title of its own is kept under the file's name cut at 80 characters, never half of one", async () => {
  // The name without its extension is 79 'a', a 🟢 and three more characters: unit 80 falls between the two units of the 🟢.
  const page = await mounted([], { reading: { text: "正文" } });
  try {
    assert.equal(await titleKeptFrom(page, "a".repeat(79) + "🟢尾尾尾.md"), "a".repeat(79) + "🟢", "79 'a' and the 🟢: 80 characters");
  } finally { page.restore(); }
});

test("Lingguang can open an off-page spark and refresh only the affected editor while respecting cancellation", async () => {
  const records = Array.from({ length: 32 }, (_, i) => spark("note-" + i, "Idea " + i, "Original"));
  const controller = new AbortController();
  let abortRead = false;
  const page = await mounted(records, { afterGet: () => { if (abortRead) controller.abort(); } });
  try {
    const more = page.part("[data-lingguang-more]");
    assert.equal(more.hidden, false);
    await page.workbenchSelects("note-31");
    assert.equal(page.context()?.object?.id, "note-31");
    const reads = () => page.calls.filter(call => call.method === "GET" && call.path.endsWith("/note-31")).length;
    const before = reads();
    const target = (id: string) => ({ subjects: [{ kind: "lingguang_spark", id }] });
    await page.refresh({ trigger: "invalidated", target: target("note-0"), signal: controller.signal });
    assert.equal(reads(), before, "another spark does not reread this editor");

    page.store.set("note-31", { ...records[31]!, body: "Edited elsewhere", updated_at: "2026-10-10T00:00:00.000Z" });
    abortRead = true;
    await page.refresh({ trigger: "invalidated", target: target("note-31"), signal: controller.signal });
    assert.ok(controller.signal.aborted, "the read was in flight");
    assert.equal(page.part("[data-lingguang-body]").value, "Original");
    abortRead = false;
    await page.refresh({ trigger: "manual", signal: new AbortController().signal });
    assert.equal(page.part("[data-lingguang-body]").value, "Edited elsewhere");
    await page.fire(click("[data-lingguang-more]"));
    assert.equal(more.hidden, true);
    assert.equal(page.context()?.object?.id, "note-31");
  } finally { page.restore(); }
});
