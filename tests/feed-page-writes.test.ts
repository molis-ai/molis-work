import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { itemTabs } from "./fixtures/plugin-item-tabs.js";
import { FEED_PLUGIN_ID } from "../plugins/native/feed/src/constants.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createFunctionsService, createJudgmentProvider, type JudgmentQuestion } from "@molis-ai/molis-work-module-judgment-rules";
import { chinesePagePacks, pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

/**
 * The Feed page's writes, driven through the page's own entry (`browser/factory.ts`). A write is the person's and not the view's:
 * opening another source, another message or another tab does not cancel it, every step of it runs, and its outcome is told.
 */

/** Enough of a DOM for the page: attributes, a tree, and the attribute selectors the page asks with. A redraw keeps the nodes a test holds. */
class Node {
  readonly children: Node[] = [];
  parent: Node | null = null;
  textContent = "";
  innerHTML = "";
  value = "";
  defaultValue = "";
  disabled = false;
  inert = false;
  isConnected = true;
  tabIndex = 0;
  scrollTop = 0;
  private readonly attrs = new Map<string, string>();
  readonly classList = { toggle: () => {}, add: () => {}, remove: () => {} };
  readonly style = { setProperty: () => {} };
  readonly ownerDocument = { hasFocus: () => false, activeElement: null, defaultView: null };
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(readonly tag = "div", attrs: Record<string, string> = {}, children: Node[] = []) {
    for (const [name, value] of Object.entries(attrs)) this.attrs.set(name, value);
    for (const child of children) this.append(child);
  }

  get dataset(): Record<string, string | undefined> {
    const name = (key: string | symbol) => "data-" + String(key).replace(/[A-Z]/g, letter => "-" + letter.toLowerCase());
    return new Proxy({} as Record<string, string | undefined>, {
      get: (_, key) => this.attrs.get(name(key)),
      set: (_, key, value) => { this.attrs.set(name(key), String(value)); return true; },
      deleteProperty: (_, key) => { this.attrs.delete(name(key)); return true; },
    });
  }
  get hidden(): boolean { return this.attrs.has("hidden"); }
  set hidden(value: boolean) { if (value) this.attrs.set("hidden", ""); else this.attrs.delete("hidden"); }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
  get childNodes(): Node[] { return []; }
  setAttribute(name: string, value: string) { this.attrs.set(name, value); }
  getAttribute(name: string) { return this.attrs.get(name) ?? null; }
  removeAttribute(name: string) { this.attrs.delete(name); }
  hasAttribute(name: string) { return this.attrs.has(name); }
  append(...nodes: Array<Node | string>) { for (const node of nodes) if (node instanceof Node) { node.parent = this; this.children.push(node); } else this.textContent += node; }
  prepend(...nodes: Array<Node | string>) { this.textContent = nodes.join("") + this.textContent; }
  before(node: Node) { node.parent = this.parent; this.parent?.children.splice(this.parent.children.indexOf(this), 0, node); }
  after(node: Node) { this.parent?.append(node); }
  replaceChildren() {}
  replaceWith() {}
  remove() { this.parent?.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; }
  addEventListener(type: string, handler: (event: unknown) => void) { this.listeners.set(type, [...this.listeners.get(type) ?? [], handler]); }
  removeEventListener() {}
  dispatch(type: string, event: unknown) { for (const handler of this.listeners.get(type) ?? []) handler(event); }
  contains(node: unknown): boolean { return node === this || this.children.some(child => child.contains(node)); }
  matches(selector: string): boolean { return split(selector, ",").some(part => matchesPath(this, split(part, " "))); }
  closest(selector: string): Node | null { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  querySelectorAll(selector: string): Node[] {
    return this.children.flatMap(child => [...child.matches(selector) ? [child] : [], ...child.querySelectorAll(selector)]);
  }
  querySelector(selector: string): Node | null { return this.querySelectorAll(selector)[0] ?? null; }
  focus() {}
  scrollIntoView() {}
  getAnimations() { return []; }
  reportValidity() { return true; }
  reset() {}
}
class SelectNode extends Node {
  options: Array<{ value: string; selected: boolean; defaultSelected: boolean }> = [];
  constructor(attrs: Record<string, string>, values: readonly string[], chosen: string, drawn = chosen) {
    super("select", attrs);
    this.options = values.map(value => ({ value, selected: value === chosen, defaultSelected: value === drawn }));
    this.value = chosen;
  }
}
class FormNode extends Node {
  override reset() {
    for (const input of this.querySelectorAll("input,select,textarea")) {
      input.value = input instanceof SelectNode ? input.options.find(option => option.defaultSelected)?.value ?? "" : input.defaultValue;
    }
  }
}

/** Splits on a separator that is not inside brackets or parentheses. */
function split(selector: string, separator: "," | " "): string[] {
  const parts: string[] = [];
  let depth = 0, part = "";
  for (const char of selector) {
    if (char === "[" || char === "(") depth++;
    if (char === "]" || char === ")") depth--;
    if (char === separator && !depth) { parts.push(part); part = ""; } else part += char;
  }
  parts.push(part);
  return parts.map(value => value.trim()).filter(Boolean);
}
function matchesPath(node: Node, path: readonly string[]): boolean {
  if (!matchesCompound(node, path.at(-1)!)) return false;
  const above = path.slice(0, -1);
  if (!above.length) return true;
  for (let parent = node.parent; parent; parent = parent.parent) if (matchesPath(parent, above)) return true;
  return false;
}
function matchesCompound(node: Node, compound: string): boolean {
  const attribute = (name: string, value: string | undefined) => node.hasAttribute(name) && (value === undefined || node.getAttribute(name) === value);
  let rest = compound;
  while (rest) {
    const not = /^:not\(\[([\w-]+)(?:="([^"]*)")?\]\)/.exec(rest), attr = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest);
    const cls = /^\.([\w-]+)/.exec(rest), tag = /^[a-z][a-z0-9]*/.exec(rest), enabled = /^:enabled/.exec(rest);
    const found = not ?? attr ?? cls ?? tag ?? enabled;
    assert.ok(found, "the test DOM reads " + compound);
    if (not && attribute(not[1]!, not[2])) return false;
    if (attr && !attribute(attr[1]!, attr[2])) return false;
    if (cls && !node.getAttribute("class")?.split(" ").includes(cls[1]!)) return false;
    if (tag && node.tag !== tag[0]) return false;
    if (enabled && node.disabled) return false;
    rest = rest.slice(found[0].length);
  }
  return true;
}

interface Sent { url: string; method: string; body: unknown; signal?: AbortSignal; answer(value: unknown): void; refuse(error: unknown): void }

const settle = async () => { for (let turn = 0; turn < 4; turn++) await new Promise(resolve => setImmediate(resolve)); };

type FeedClient = (host: unknown) => void;
let client: Promise<FeedClient> | undefined;
let bundleDirectory: string | undefined;
function loadClient(): Promise<FeedClient> {
  return client ??= (async () => {
    bundleDirectory = mkdtempSync(join(tmpdir(), "feed-page-writes-"));
    process.once("exit", () => { if (bundleDirectory) rmSync(bundleDirectory, { recursive: true, force: true }); });
    const path = join(bundleDirectory, "factory.mjs");
    const bundled = buildSync({ entryPoints: [fileURLToPath(new URL("../plugins/native/feed/src/browser/factory.ts", import.meta.url))],
      bundle: true, format: "esm", platform: "browser", write: false });
    writeFileSync(path, bundled.outputFiles[0]!.text);
    return (await import(pathToFileURL(path).href) as { default: FeedClient }).default;
  })();
}

/** The page's words stay their keys, so an assertion names which sentence was said and not how it reads. */
const words = { text: (key: string, args?: Record<string, unknown>) => args ? key + " " + JSON.stringify(args) : key };

async function feedPage(t: TestContext, controls: Node[], invokeAction: (ref: { capability_id: string }, input: Record<string, unknown>) => Promise<unknown> = async () => ({})) {
  const sent: Sent[] = [], toasts: string[] = [], named: string[][] = [];
  const reads = { count: 0, failures: 0, filters: [] as string[] }, opened: Array<{ id: string; panel: string }> = [];
  const molisWorkRequest = Object.assign((url: string, options: { method?: string; body?: unknown; signal?: AbortSignal }) => new Promise((resolve, reject) => {
    options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    sent.push({ url, method: options.method ?? "GET", body: options.body, signal: options.signal, answer: resolve, refuse: reject });
  }), {
    text: (error: unknown) => error instanceof Error ? error.message : "failed",
    show: (node: Node, error: unknown) => { node.textContent = error instanceof Error ? error.message : "failed"; },
  });
  const storage = new Map<string, string>();
  const webStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value), removeItem: (key: string) => void storage.delete(key) };
  const globals: Record<string, unknown> = {
    t: words, molisWorkRequest, Node, Element: Node, HTMLElement: Node, HTMLInputElement: class extends Node {}, HTMLTextAreaElement: class extends Node {},
    HTMLSelectElement: SelectNode, HTMLFormElement: FormNode, HTMLDetailsElement: class extends Node {}, InputEvent: class {},
    CSS: { escape: (value: string) => value }, sessionStorage: webStorage, localStorage: webStorage, window: { setTimeout, addEventListener: () => {} },
    matchMedia: () => ({ matches: true }),
    document: {
      documentElement: { hasAttribute: () => false }, hasFocus: () => false, activeElement: null,
      createElement: (tag: string) => tag === "template" ? { set innerHTML(_: string) {}, content: { get firstElementChild() { return new Node("section"); } } } : new Node(tag),
    },
  };
  const before = new Map(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  const restoreText = installTextForTest({ locale: "zh", packs: chinesePagePacks("feed") });
  t.after(() => {
    restoreText();
    for (const [key, previous] of before) if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key);
  });

  // The sources in the menu: choosing one is how the person moves on within Feed.
  const tasks = ["source-1", "source-2"].map(id => new Node("button", { "data-feed-task": id }, [new Node("strong")]));
  const root = new Node("div", {}, [...tasks, ...controls]);
  const data = {
    snapshot: { sources: [], items: [], facets: [], runs: [], run_cursors: {}, out_rules: [], set_aside: {}, missing: {}, next_cursor: null },
    source_messages: {}, source_catalog: [], connector_auth: { github: { bound: false }, gmail: { bound: false } },
    attention_entries: [], source_presentations: {}, rule_authoring_here: false,
  };
  const need = Promise.withResolvers<{ status: string }>();
  const host = {
    root,
    scope: { alive: true, visible: true, signal: new AbortController().signal, assertCurrent: () => {}, own: () => () => {}, whenVisible: () => () => {} },
    view: { initial: { data }, readData: async ({ input }: { input: { filter?: string } }) => {
      reads.count++;
      if (input.filter) reads.filters.push(input.filter);
      if (reads.failures) { reads.failures--; throw new Error("offline"); }
      return { data };
    } },
    route: (path: string) => path, pluginRoute: (path: string) => path, mount: { surface: "workbench" }, placeKey: "tab-1", search: "",
    showToast: (message: string) => void toasts.push(message), invalidate: () => {}, openView: (view: { id: string; panel: string }) => void opened.push(view), openItem: () => {}, openPlugin: () => {}, recordSelected: (...record: string[]) => void named.push(record),
    connectionSlot: async () => null, connectionNeed: () => need.promise, confirm: async () => true,
    invokeAction, actionAvailability: async () => ({ available: true }),
  };
  const mount = await loadClient();
  mount(host);
  await settle();
  const event = (target: Node, extra: Record<string, unknown> = {}) => ({ target, preventDefault: () => {}, ...extra });
  return {
    host, root, sent, toasts, reads, need, named, opened,
    remount: (controls: Node[]) => mount({ ...host, root: new Node("div", {}, controls) }),
    click: async (target: Node) => { root.dispatch("click", event(target)); await settle(); },
    submit: async (form: Node) => { root.dispatch("submit", event(form)); await settle(); },
    /** The person opens another source: the page lets go of every read it was making for the one before. */
    moveOn: async () => { root.dispatch("molis-work:select-item", event(root, { detail: { view: "source-2", intent: "open" } })); await settle(); },
    /** The request that was sent last, checked to be the one expected and still under way. */
    underWay(method: string, url: string): Sent {
      const request = sent.at(-1);
      assert.equal(request && request.method + " " + request.url, method + " " + url);
      assert.equal(request!.signal?.aborted ?? false, false, "moving on does not cancel a write");
      return request!;
    },
  };
}

const syncButton = () => new Node("button", { "data-feed-source-sync": "source-1" });

test("a failed search does not claim an empty result and retries the current filter, even when the last list was empty", async t => {
  const search = new Node("input", { "data-feed-search": "" }), unread = new Node("button", { "data-feed-quick": "unread" });
  const count = new Node("span", { "data-feed-result-count": "" });
  const none = new Node("strong", { "data-feed-no-results": "" });
  const empty = new Node("div", { "data-feed-empty": "" }, [none]);
  const reason = new Node("span", { "data-feed-read-reason": "" }), retry = new Node("button", { "data-feed-retry-list": "" });
  const error = new Node("div", { "data-feed-refresh-error": "", hidden: "" }, [reason, retry]);
  const page = await feedPage(t, [new Node("div", { "data-feed-list": "" }, [search, unread, count, empty, error])]);
  const before = page.reads.count;
  page.reads.failures = 2;
  search.value = "第 3 组";
  for (const button of [unread, retry]) {
    await page.click(button);
    assert.equal(empty.hidden, true, "this query has not returned any results yet");
    assert.equal(count.hidden, true);
    assert.equal(error.hidden, false);
    assert.ok(reason.textContent.includes("offline"));
    assert.equal(retry.disabled, false);
  }
  await page.click(retry);
  assert.equal(page.reads.count, before + 3);
  assert.equal(page.reads.filters.length, before + 3);
  for (const filter of page.reads.filters.slice(before)) {
    assert.equal(JSON.parse(filter).unread, "true");
    assert.equal(JSON.parse(filter).search, "第 3 组");
  }
  assert.equal(search.value, "第 3 组");
  assert.equal(error.hidden, true);
  assert.equal(count.hidden || empty.hidden || none.hidden, false, "the recovered empty result is visible");
  assert.deepEqual(page.sent, []);
  assert.deepEqual(page.toasts, []);
});

test("an earlier message stays readable during a failed filter change without being counted as a new match", async t => {
  const search = new Node("input", { "data-feed-search": "" }), unread = new Node("button", { "data-feed-quick": "unread" });
  const count = new Node("span", { "data-feed-result-count": "" });
  const reason = new Node("span", { "data-feed-read-reason": "" });
  const error = new Node("div", { "data-feed-refresh-error": "", hidden: "" }, [reason]);
  const row = new Node("button", { "data-feed-entry-id": "old", "data-feed-entry-title": "Earlier" });
  const pager = new Node("button", { "data-feed-page": "", hidden: "" });
  const page = await feedPage(t, [new Node("div", { "data-feed-list": "" }, [search, unread, count, error, row, pager])]);
  page.reads.failures = 1;
  search.value = "later";
  await page.click(unread);
  assert.equal(error.hidden || row.hidden, false);
  assert.equal(count.hidden, true);
  assert.ok(reason.textContent.includes("offline"));
  assert.equal(page.root.querySelector("[data-feed-entry-id]"), row);
  assert.equal(row.dataset.feedEntryTitle, "Earlier");
  assert.deepEqual(page.toasts, []);
});

test("a pull keeps running after the person opens another source, and its result is told and drawn", async t => {
  const button = syncButton(), page = await feedPage(t, [button]);
  await page.click(button);
  const pull = page.underWay("POST", "/sources/source-1/sync");
  await page.moveOn();
  assert.equal(pull.signal?.aborted ?? false, false, "opening another source does not cancel the pull");
  const drawn = page.reads.count;
  pull.answer({ created: 2, deduped: 1 });
  await settle();
  assert.deepEqual(page.toasts, ['feed.sources.pull-complete-created-new-deduped-deduplicated {"created":2,"deduped":1}']);
  assert.ok(page.reads.count > drawn, "what is on screen now is read again");
});

test("a pull that fails after the person moved on is said in a toast and the screen is read again", async t => {
  const button = syncButton(), page = await feedPage(t, [button]);
  await page.click(button);
  const pull = page.underWay("POST", "/sources/source-1/sync");
  await page.moveOn();
  const drawn = page.reads.count;
  pull.refuse(new Error("the source did not answer"));
  await settle();
  assert.deepEqual(page.toasts, ["the source did not answer"]);
  assert.ok(page.reads.count > drawn);
});

test("retrying the messages that were not read in asks the pull for them, and only that button does", async t => {
  const pull = new Node("button", { "data-source-runtime-action": "sync", "data-source-id": "source-1" });
  const retry = new Node("button", { "data-source-runtime-action": "sync", "data-source-retry-set-aside": "", "data-source-id": "source-1" });
  const page = await feedPage(t, [pull, retry]);
  await page.click(retry);
  const asked = page.underWay("POST", "/sources/source-1/sync");
  assert.deepEqual(asked.body, { retry_set_aside: true });
  asked.answer({ created: 1, deduped: 0 });
  await settle();
  await page.click(pull);
  assert.deepEqual(page.underWay("POST", "/sources/source-1/sync").body, {});
});

test("the missing-message retry stays with the chosen source, refreshes the count and reports blocked messages", async t => {
  const button = new Node("button", { "data-source-runtime-action": "retry", "data-source-id": "source-1" });
  const page = await feedPage(t, [button]);
  await page.click(button);
  await page.click(button);
  const asked = page.underWay("POST", "/sources/source-1/retry");
  assert.deepEqual(asked.body, {});
  assert.equal(page.sent.length, 1);
  await page.moveOn();
  const reads = page.reads.count;
  asked.answer({ recovered: 2, blocked: 1, conflicts: 0, set_aside: 0 });
  await settle();
  assert.ok(page.reads.count > reads);
  assert.deepEqual(page.toasts, ['feed.sources.retry-recovered {"count":2} feed.sources.retry-blocked {"count":1}']);
  await page.click(button);
  page.underWay("POST", "/sources/source-1/retry").answer({ recovered: 0, blocked: 1, conflicts: 0, set_aside: 0 });
  await settle();
  assert.equal(page.toasts.at(-1), 'feed.sources.retry-blocked {"count":1}');
  await page.click(button);
  page.underWay("POST", "/sources/source-1/retry").answer({ recovered: 0, blocked: 0, conflicts: 1, set_aside: 0 });
  await settle();
  assert.equal(page.toasts.at(-1), 'feed.sources.retry-conflicts {"count":1}');
  await page.click(button);
  const next = page.underWay("POST", "/sources/source-1/retry");
  const beforeError = page.reads.count;
  next.refuse(new Error("authorization required"));
  await settle();
  assert.equal(button.disabled, false);
  assert.equal(page.toasts.at(-1), "authorization required");
  assert.ok(page.reads.count > beforeError);
  await page.click(button);
  page.underWay("POST", "/sources/source-1/retry").answer({ recovered: 1, blocked: 0, conflicts: 0, set_aside: 0 });
  await settle();
  assert.equal(page.toasts.at(-1), 'feed.sources.retry-recovered {"count":1}');
});

test("after switching sources, both retry receipts still name the source that was clicked", async t => {
  const attrs = { "data-source-id": "source-1", "data-source-name": "Ops A" };
  const local = new Node("button", { ...attrs, "data-source-runtime-action": "retry" });
  const poll = new Node("button", { ...attrs, "data-source-runtime-action": "sync", "data-source-retry-set-aside": "" });
  const page = await feedPage(t, [local, poll]);
  await page.click(local);
  await page.moveOn();
  page.underWay("POST", "/sources/source-1/retry").answer({ recovered: 1, blocked: 0, conflicts: 0, set_aside: 0 });
  await settle();
  await page.click(poll);
  page.underWay("POST", "/sources/source-1/sync").answer({ created: 1, deduped: 0 });
  await settle();
  assert.equal(page.toasts.length, 2);
  for (const message of page.toasts) assert.ok(message.includes("Ops A"));
});

test("a pull after the service forgot the position asks for a new one, from the settings and from the header", async t => {
  const lost = new Node("button", { "data-source-runtime-action": "sync", "data-source-rebuild": "", "data-source-id": "source-1" });
  const page = await feedPage(t, [lost]);
  await page.click(lost);
  assert.deepEqual(page.underWay("POST", "/sources/source-1/sync").body, { mode: "rebuild_cursor" });
});

test("adding a source still sets how often it pulls after the person moved on", async t => {
  const register = new Node("button", { "data-feed-source-register": "web_query" });
  const query = new Node("textarea", { "data-feed-source-value": "web_query" });
  query.value = "agent\n  os";
  const frequency = new SelectNode({ "data-feed-create-frequency": "" }, ["0", "360"], "360", "0");
  const form = new FormNode("form", { "data-feed-add-form": "" }, [register, new Node("textarea", { "data-feed-add-name": "" }), query, frequency]);
  const page = await feedPage(t, [form]);
  await page.submit(form);
  const create = page.underWay("POST", "/sources");
  assert.deepEqual(create.body, { kind: "web_query", name: "", query: query.value });
  await page.moveOn();
  create.answer({ source: { source_id: "new-source" } });
  await settle();
  const schedule = page.underWay("PUT", "/sources/new-source/schedule");
  assert.deepEqual(schedule.body, { mode: "interval", enabled: true, interval_minutes: 360 });
  schedule.answer({});
  await settle();
  assert.deepEqual(page.toasts, ["feed.sources.source-added"]);
  assert.equal(form.dataset.createdSourceId, undefined, "the form is free for the next source");
});

async function addSourcePage(t: TestContext) {
  const register = new Node("button", { "data-feed-source-register": "" });
  const pick = new Node("button", { "data-feed-choose-kind": "web_query" });
  const query = new Node("textarea", { "data-feed-source-value": "web_query" });
  const name = new Node("textarea", { "data-feed-add-name": "" });
  const frequency = new SelectNode({ "data-feed-create-frequency": "" }, ["0", "60", "360"], "360", "0");
  const status = new Node("p", { "data-feed-add-error": "" });
  const form = new FormNode("form", { "data-feed-add-form": "" }, [
    name, new Node("label", { "data-feed-setup-kind": "web_query" }, [query]), frequency, status,
  ]);
  const chooseAccount = new Node("button", { "data-feed-choose-kind": "gmail" });
  const addAccount = new Node("button", { type: "submit" });
  const accountName = new Node("textarea", { "data-feed-account-name": "" });
  const accountForm = new FormNode("form", { "data-feed-add-account": "gmail" }, [accountName, addAccount]);
  const accountStatus = new Node("p", { "data-feed-source-error": "" });
  const dialog = new Node("section", { "data-feed-sources-dialog": "" }, [
    pick, form, register, chooseAccount, new Node("article", { "data-feed-setup-kind": "gmail" }, [accountForm]), accountStatus,
  ]);
  const page = await feedPage(t, [dialog]);
  await page.click(pick);
  query.value = "agent\n  OS";
  name.value = "项目周报";
  return { page, pick, form, query, name, frequency, register, status, chooseAccount, accountForm, addAccount, accountName, accountStatus };
}

test("a saved source with a schedule retries the list only, including after another failed read", async t => {
  const { page, form, query, name, frequency, register, status } = await addSourcePage(t);
  await page.submit(form);
  page.underWay("POST", "/sources").answer({ source: { source_id: "source-1" } });
  await settle();
  page.reads.failures = 2;
  const before = page.reads.count;
  page.underWay("PUT", "/sources/source-1/schedule").answer({});
  await settle();
  for (const attempts of [1, 2]) {
    assert.deepEqual([name.value, query.value, frequency.value], ["项目周报", "agent\n  OS", "360"]);
    assert.equal(register.textContent, "feed.ui.reload-source-list");
    assert.equal(register.disabled, false);
    assert.equal(status.hidden, false);
    assert.ok(status.textContent.includes("feed.sources.source-added") && status.textContent.includes("offline"));
    assert.equal(page.reads.count, before + attempts);
    assert.equal(page.opened.length, 0);
    await page.submit(form);
  }
  assert.deepEqual(page.sent.map(({ method, url }) => [method, url]), [["POST", "/sources"], ["PUT", "/sources/source-1/schedule"]]);
  assert.deepEqual(page.opened.map(view => [view.id, view.panel]), [["source-1", "messages"]]);
  assert.equal(query.value, "");
});

test("an account source saved before a failed refresh reopens its settings without creating another source", async t => {
  const { page, chooseAccount, accountForm, addAccount, accountName, accountStatus } = await addSourcePage(t);
  await page.click(chooseAccount);
  accountName.value = "My\n  mail";
  await page.submit(accountForm);
  page.reads.failures = 1;
  page.underWay("POST", "/sources/accounts").answer({ source: { source_id: "source-1" } });
  await settle();
  assert.equal(accountName.value, "My\n  mail");
  assert.equal(addAccount.textContent, "feed.ui.reload-source-list");
  assert.ok(accountStatus.textContent.includes("feed.sources.source-added"));
  await page.submit(accountForm);
  assert.equal(page.sent.length, 1);
  assert.deepEqual(page.opened.map(view => [view.id, view.panel]), [["source-1", "settings"]]);
});

test("a failed schedule retries that schedule, then a failed refresh retries only the list", async t => {
  const { page, form, register, status } = await addSourcePage(t);
  await page.submit(form);
  page.underWay("POST", "/sources").answer({ source: { source_id: "source-1" } });
  await settle();
  page.underWay("PUT", "/sources/source-1/schedule").refuse(new Error("Try again"));
  await settle();
  assert.equal(register.textContent, "feed.ui.save-pull-schedule");
  assert.ok(status.textContent.includes("feed.sources.source-added-pull-schedule-wasn-t-saved"));
  await page.submit(form);
  page.reads.failures = 1;
  page.underWay("PUT", "/sources/source-1/schedule").answer({});
  await settle();
  assert.equal(register.textContent, "feed.ui.reload-source-list");
  await page.submit(form);
  assert.deepEqual(page.sent.map(r => r.method), ["POST", "PUT", "PUT"]);
  assert.equal(page.opened[0]?.id, "source-1");
});

for (const scheduleFails of [false, true]) test("a late source receipt leaves the next draft and its frequency alone, schedule " + (scheduleFails ? "failed" : "saved"), async t => {
  const { page, form, pick, query, name, frequency, register } = await addSourcePage(t);
  await page.submit(form);
  const first = page.underWay("POST", "/sources");
  await page.moveOn();
  await page.click(pick);
  name.value = "Next";
  query.value = "new\n  words";
  frequency.value = "0";
  page.root.dispatch("input", { target: query });
  page.root.dispatch("change", { target: frequency });
  first.answer({ source: { source_id: "source-1" } });
  await settle();
  const scheduled = page.underWay("PUT", "/sources/source-1/schedule");
  assert.deepEqual(scheduled.body, { mode: "interval", enabled: true, interval_minutes: 360 });
  if (scheduleFails) scheduled.refuse(new Error("Try again")); else scheduled.answer({});
  await settle();
  assert.deepEqual([name.value, query.value, frequency.value], ["Next", "new\n  words", "0"]);
  assert.equal(page.opened.length, 0);
  assert.equal(register.textContent, "feed.sources.add-source");
  await page.submit(form);
  assert.deepEqual(page.underWay("POST", "/sources").body, { kind: "web_query", name: "Next", query: "new\n  words" });
});

for (const minutes of [0, 60]) test("reopening Add before the old schedule fails keeps the next source separate, frequency " + minutes, async t => {
  const { page, form, pick, query, name, frequency, register } = await addSourcePage(t);
  query.value = "apple";
  await page.submit(form);
  page.underWay("POST", "/sources").answer({ source: { source_id: "source-1" } });
  await settle();
  const firstSchedule = page.underWay("PUT", "/sources/source-1/schedule");
  await page.moveOn();
  const add = new Node("button", { "data-feed-add-toggle": "" });
  page.root.append(add);
  await page.click(add);
  await page.click(pick);
  page.reads.failures = 2;
  firstSchedule.refuse(new Error("Schedule offline"));
  await settle();
  assert.equal(register.textContent, "feed.sources.add-source");
  assert.equal(form.inert || query.disabled || name.disabled || frequency.disabled, false);
  name.value = "Second";
  query.value = "pear";
  frequency.value = String(minutes);
  page.root.dispatch("input", { target: query });
  page.root.dispatch("change", { target: frequency });
  page.reads.failures = 0;
  await page.submit(form);
  const next = page.underWay("POST", "/sources");
  assert.deepEqual(next.body, { kind: "web_query", name: "Second", query: "pear" });
  next.answer({ source: { source_id: "source-2" } });
  await settle();
  if (minutes) {
    const schedule = page.underWay("PUT", "/sources/source-2/schedule");
    assert.deepEqual(schedule.body, { mode: "interval", enabled: true, interval_minutes: minutes });
    schedule.answer({});
    await settle();
  }
  assert.deepEqual(page.sent.filter(r => r.url === "/sources/source-1/schedule").map(r => r.body),
    [{ mode: "interval", enabled: true, interval_minutes: 360 }]);
  assert.equal(page.sent.length, minutes ? 4 : 3);
  assert.deepEqual(page.opened.map(view => view.id), ["source-2"]);
});

test("an earlier registration still schedules its source while a later one awaits only a list read", async t => {
  const { page, form, pick, query, frequency, register } = await addSourcePage(t);
  await page.submit(form);
  const first = page.underWay("POST", "/sources");
  await page.moveOn();
  await page.click(pick);
  query.value = "different query";
  frequency.value = "0";
  page.root.dispatch("input", { target: query });
  await page.submit(form);
  page.reads.failures = 1;
  page.underWay("POST", "/sources").answer({ source: { source_id: "source-2" } });
  await settle();
  assert.equal(register.textContent, "feed.ui.reload-source-list");
  first.answer({ source: { source_id: "source-1" } });
  await settle();
  const scheduled = page.underWay("PUT", "/sources/source-1/schedule");
  assert.deepEqual(scheduled.body, { mode: "interval", enabled: true, interval_minutes: 360 });
  scheduled.answer({});
  await settle();
  assert.equal(query.value, "different query");
  await page.submit(form);
  assert.deepEqual(page.opened.map(view => [view.id, view.panel]), [["source-2", "messages"]]);
  assert.equal(page.sent.length, 3);
});

function sourceSettings() {
  const name = new Node("input", { "data-source-config-field": "name" });
  name.value = "Release notes";
  name.defaultValue = "Releases";
  const frequency = new SelectNode({ "data-source-schedule-frequency": "" }, ["manual", "60"], "60", "manual");
  const save = new Node("button", { "data-source-config-save": "", "data-source-id": "source-1" });
  const status = new Node("p", { "data-source-action-status": "" });
  return { save, area: new Node("div", { "data-source-settings": "source-1" }, [name, frequency, save, status]) };
}

test("both parts of a source's settings are saved after the person moved on", async t => {
  const { save, area } = sourceSettings(), page = await feedPage(t, [area]);
  const description = new Node("textarea", { "data-source-config-field": "description" });
  description.value = description.defaultValue = "Line one\n  Second line";
  const endpoint = new Node("input", { "data-source-config-field": "feed_url", "data-source-value": "" });
  endpoint.defaultValue = endpoint.value = "https://example.com/feed";
  area.append(description, endpoint, new SelectNode({ "data-source-config-field": "scope" }, ["all", "unread"], "unread"));
  await page.click(save);
  const details = page.underWay("PATCH", "/sources/source-1");
  assert.deepEqual(details.body, { name: "Release notes" });
  await page.moveOn();
  details.answer({});
  await settle();
  const schedule = page.underWay("PUT", "/sources/source-1/schedule");
  assert.deepEqual(schedule.body, { mode: "interval", enabled: true, interval_minutes: 60 });
  schedule.answer({});
  await settle();
  assert.deepEqual(page.toasts, ["feed.sources.source-settings-saved"]);
});

test("a settings part that fails after the person moved on says which part was not saved", async t => {
  const { save, area } = sourceSettings(), page = await feedPage(t, [area]);
  await page.click(save);
  page.underWay("PATCH", "/sources/source-1").answer({});
  await settle();
  const schedule = page.underWay("PUT", "/sources/source-1/schedule");
  await page.moveOn();
  schedule.refuse(new Error("not allowed"));
  await settle();
  assert.deepEqual(page.toasts, ["feed.sources.details-saved-schedule-not-saved not allowed"]);
});

function captureComposer() {
  const name = new Node("input", { "data-feed-out-rule-name": "" });
  const keyword = new Node("input", { "data-feed-out-rule-contains": "" });
  const description = new Node("textarea", { "data-feed-rule-instructions": "" });
  const natural = new Node("button", { "data-feed-rule-mode": "natural" });
  const treatment = new SelectNode({ "data-feed-out-rule-admission": "" }, ["suggest", "inbox"], "suggest");
  const preview = new Node("button", { "data-feed-rule-preview-run": "" });
  const results = new Node("div", { "data-feed-rule-preview": "", hidden: "" });
  const save = new Node("button", { "data-feed-out-rule-create": "" });
  const status = new Node("p", { "data-feed-rule-status": "", hidden: "" });
  const composer = new Node("section", { "data-feed-rule-composer": "" }, [name, keyword, description, natural, treatment, preview, results, save, status]);
  const section = new Node("section", { "data-feed-out-rules": "source-1" }, [composer]);
  return { name, keyword, description, natural, treatment, preview, results, save, status, section };
}

test("editing a capture keyword clears its old preview and does not run again until asked", async t => {
  const { section, keyword, preview, results, status, save } = captureComposer();
  const page = await feedPage(t, [section]);
  const run = async (contains: string) => {
    await page.click(preview);
    const request = page.underWay("POST", "/out-rules/preview");
    assert.deepEqual(request.body, { source_id: "source-1", contains });
    request.answer({ samples: [{ item_id: "a", title: "Release", input: "Release", matched: contains === "Release" }] });
    await settle();
    assert.equal(results.hidden, false);
    assert.equal(status.hidden, false);
  };
  keyword.value = "Release";
  await run(keyword.value);
  keyword.value = "Bug";
  page.root.dispatch("input", { target: keyword });
  assert.equal(results.hidden, true);
  assert.equal(status.hidden, true);
  assert.equal(page.sent.length, 1);
  await run(keyword.value);
  await page.click(save);
  page.underWay("POST", "/out-rules").answer({});
  await settle();
  assert.equal(keyword.value, "");
  assert.equal(results.hidden, true);
  assert.equal(status.hidden, true);
});

test("a capture rule receipt keeps the next keyword, treatment and restorable draft after a round trip", async t => {
  const { section, name, keyword, treatment, save } = captureComposer();
  const page = await feedPage(t, [section]);
  keyword.value = "old";
  await page.click(save);
  const first = page.underWay("POST", "/out-rules");
  await page.moveOn();
  await page.click(page.root.querySelector('[data-feed-task="source-1"]')!);
  name.value = "Second draft";
  keyword.value = "  New  words ";
  treatment.value = "inbox";
  page.root.dispatch("input", { target: keyword });
  page.root.dispatch("change", { target: treatment });
  first.answer({});
  await settle();
  assert.deepEqual([name.value, keyword.value, treatment.value], ["Second draft", "  New  words ", "inbox"]);
  const restored = captureComposer();
  page.remount([restored.section]);
  assert.deepEqual([restored.name.value, restored.keyword.value, restored.treatment.value], ["Second draft", "  New  words ", "inbox"]);
  assert.equal(page.sent.length, 1);
  await page.click(save);
  const next = page.underWay("POST", "/out-rules");
  assert.deepEqual(next.body, { name: "Second draft", contains: "New  words", source_id: "source-1", admission: "inbox", judgment: null });
  next.answer({});
  await settle();
  assert.equal(keyword.value, "");
});

for (const locale of ["zh", "en", "ja"]) {
  test("the natural rule asks only about the match shown in preview and keeps the chosen treatment in " + locale, async t => {
    const home = mkdtempSync(join(tmpdir(), "feed-rule-preview-")), asked: JudgmentQuestion[] = [];
    const service = createFunctionsService({ home, provider: createJudgmentProvider({ available: () => true, ask: async request => {
      const [key] = Object.keys(request.questions);
      asked.push(request.questions[key!]!);
      return { model: "local-fixture", answers: { [key!]: { holds: request.state === "one" } } };
    } }) });
    t.after(() => { service.close(); rmSync(home, { recursive: true, force: true }); });
    const text = pageTextForPacks(locale, [shippedPagePack("workbench", locale), shippedPagePack("feed", locale)]);
    t.mock.method(words, "text", text);
    const { section, natural, preview, save, results, description, treatment } = captureComposer();
    const page = await feedPage(t, [section], async (ref, input) => {
      switch (ref.capability_id) {
        case "functions.authoring.create": return { function: service.create(input) };
        case "functions.authoring.update": return { function: service.update(String(input.id), input.patch as Parameters<typeof service.update>[1]) };
        case "functions.authoring.preview": return { function: await service.preview(String(input.id), String(input.input)) };
        default: return assert.fail(ref.capability_id);
      }
    });
    await page.click(natural);
    const instructions = "Keep all  routine notices\n  including duplicates.";
    description.value = instructions;
    treatment.value = "inbox";
    await page.click(preview);
    page.underWay("POST", "/out-rules/preview").answer({ samples: ["one", "two"].map(input => ({ item_id: input, title: input, input })) });
    await settle();
    const labels = results.querySelectorAll("[data-match]");
    assert.deepEqual(labels.map(row => row.dataset.match), ["true", "false"]);
    const expected = { type: "holds", instructions, yes: labels[0]!.textContent, no: labels[1]!.textContent };
    assert.deepEqual(asked, [expected, expected]);
    await page.click(save);
    const submit = page.underWay("POST", "/out-rules"), [saved] = service.list();
    assert.deepEqual(submit.body, { source_id: "source-1", name: instructions, admission: "inbox", contains: "",
      judgment: { capability_id: "functions.rule." + saved!.function_key, provider_id: "system.functions" } });
    submit.answer({});
    await settle();
    assert.deepEqual((await service.invoke(saved!.function_key, "one")).suggested_behavior_ids, ["inbox.admit"]);
    assert.deepEqual((await service.invoke(saved!.function_key, "two")).suggested_behavior_ids, ["feed.open"]);
    assert.deepEqual(asked, [expected, expected, expected, expected]);
  });
}

test("rebuilding a deleted judgment retries the pressed description, never the next draft", async t => {
  const { section, natural, description, save } = captureComposer();
  const delayed = Promise.withResolvers<never>();
  const updates: string[] = [], created: unknown[] = [];
  const page = await feedPage(t, [section], async (ref, input) => {
    if (ref.capability_id === "functions.authoring.create") created.push(input.function_key);
    else {
      assert.equal(ref.capability_id, "functions.authoring.update");
      updates.push((input.patch as { instructions: string }).instructions);
      if (updates.length === 1) return delayed.promise;
    }
    return { function: { id: "fn-" + created.length, function_key: created.at(-1) } };
  });
  await page.click(natural);
  const original = "First\n  rule", later = "Second\n  rule";
  description.value = original;
  page.root.dispatch("input", { target: description });
  await page.click(save);
  assert.deepEqual(updates, [original]);
  await page.moveOn();
  await page.click(page.root.querySelector('[data-feed-task="source-1"]')!);
  description.value = later;
  page.root.dispatch("input", { target: description });
  delayed.reject(Object.assign(new Error("Gone"), { code: "functions.not_found" }));
  await settle();
  assert.deepEqual(updates, [original, original]);
  const first = page.underWay("POST", "/out-rules");
  assert.equal((first.body as { name: string }).name, original);
  first.answer({});
  await settle();
  assert.equal(description.value, later);
  const restored = captureComposer();
  page.remount([restored.section]);
  assert.equal(restored.description.value, later);
  assert.equal(page.sent.length, 1);
  await page.click(save);
  assert.deepEqual(updates, [original, original, later]);
  assert.notEqual(created[2], created[1], "the new draft must not update the judgment used by the enabled rule");
  assert.equal(created.length, 3);
  page.underWay("POST", "/out-rules").answer({});
  await settle();
});

async function naturalRulePage(t: TestContext, delay: "update" | "preview" = "update") {
  const { section, description, natural, save, preview, results } = captureComposer();
  const functions = new Map<string, string>();
  const pending = Promise.withResolvers<void>();
  const previews: string[] = [];
  const page = await feedPage(t, [section], async (ref, input) => {
    const id = String(input.function_key ?? input.id);
    const fn = { id, function_key: id };
    switch (ref.capability_id) {
      case "functions.authoring.create": functions.set(id, ""); break;
      case "functions.authoring.update": {
        const { instructions } = input.patch as { instructions: string };
        functions.set(id, instructions);
        if (delay === "update" && instructions === "B") await pending.promise;
        break;
      }
      case "functions.authoring.preview":
        previews.push(functions.get(id)!);
        if (delay === "preview" && functions.get(id) === "B") await pending.promise;
        return { function: { ...fn, last_preview: { outcome: "ok", holds: true } } };
      default: throw new Error("Unexpected authoring action " + ref.capability_id);
    }
    return { function: fn };
  });
  const edit = (value: string) => {
    description.value = value;
    page.root.dispatch("input", { target: description });
  };
  const tryRule = async (value: string) => {
    await page.click(natural);
    edit(value);
    await page.click(preview);
    page.underWay("POST", "/out-rules/preview").answer({ samples: [{ item_id: "a", title: "Entry", input: "Entry" }] });
    await settle();
  };
  const saveRule = async () => {
    await page.click(save);
    const request = page.underWay("POST", "/out-rules");
    const { name, judgment } = request.body as { name: string; judgment: { capability_id: string } };
    return { request, name, instructions: () => functions.get(judgment.capability_id.slice("functions.rule.".length)) };
  };
  await tryRule("A");
  assert.equal(results.hidden, false);
  assert.deepEqual(previews, ["A"]);
  return { page, pending, edit, tryRule, saveRule, functions, results, previews };
}

for (const delay of ["update", "preview"] as const) for (const receipt of ["late", "lost"]) {
  test("a " + receipt + " Feed " + delay + " reply cannot bind the next save to the wrong instructions", async t => {
    const { page, pending, edit, tryRule, saveRule, functions, results, previews } = await naturalRulePage(t, delay);
    await tryRule("B");
    assert.ok([...functions.values()].includes("B"), "the update took effect before its reply");
    if (receipt === "late") {
      await page.moveOn();
      await page.click(page.root.querySelector('[data-feed-task="source-1"]')!);
    } else {
      pending.reject(new Error("Lost reply"));
      await settle();
    }
    edit("A");
    const enabled = await saveRule();
    assert.equal(enabled.name, "A");
    assert.equal(enabled.instructions(), "A");
    enabled.request.answer({});
    pending.resolve();
    await settle();
    assert.equal(results.hidden, true);
    const requested = delay === "update" ? ["A"] : ["A", "B"];
    assert.deepEqual(previews, requested, "saving does not call the model again");
    await tryRule("C");
    assert.deepEqual(previews, [...requested, "C"]);
    assert.equal(enabled.instructions(), "A", "another preview cannot update the enabled judgment");
  });
}

test("a missing Feed save reply cannot make a new preview change the enabled judgment", async t => {
  const { saveRule, functions, tryRule, previews } = await naturalRulePage(t);
  const enabled = await saveRule();
  assert.equal(functions.size, 1, "saving reuses the confirmed preview");
  assert.equal(enabled.instructions(), "A");
  enabled.request.refuse(new Error("Lost reply"));
  await settle();
  await tryRule("C");
  assert.deepEqual(previews, ["A", "C"]);
  assert.equal(enabled.instructions(), "A");
});

test("a different judgment selection drops the previous preview without calling a model again", async t => {
  const { section, preview, status, results } = captureComposer();
  const composer = preview.parent!;
  const existing = new Node("button", { "data-feed-rule-mode": "existing" });
  const refs = ["one", "two"].map(capability_id => JSON.stringify({ provider_id: "provider", capability_id }));
  const select = new SelectNode({ "data-feed-out-rule-function-key": "" }, refs, refs[0]!);
  composer.append(existing, select);
  const page = await feedPage(t, [section]);
  await page.click(existing);
  // The page keeps the currently selected option while refreshing the catalog.
  page.underWay("GET", "/out-rules/judgments");
  await page.click(preview);
  page.underWay("POST", "/out-rules/preview").answer({ samples: [{ item_id: "a", title: "Entry", input: "Entry", matched: true }] });
  await settle();
  const judge = page.underWay("POST", "/out-rules/preview-judgment");
  assert.deepEqual(judge.body, { judgment: JSON.parse(refs[0]!), item_id: "a" });
  judge.answer({ status: "ok", suggested_behavior_ids: [] });
  await settle();
  assert.equal(results.hidden, false);
  const sent = page.sent.length;
  select.value = refs[1]!;
  page.root.dispatch("change", { target: select });
  assert.equal(status.hidden, true);
  assert.equal(results.hidden, true);
  assert.equal(page.sent.length, sent);
  section.hidden = true;
  await page.moveOn();
});

test("running the rules over a source's messages goes through every page after the person moved on", async t => {
  const run = new Node("button", { "data-feed-out-rules-evaluate": "source-1" });
  const page = await feedPage(t, [new Node("section", { "data-feed-out-rules": "source-1" }, [run])]);
  await page.click(run);
  const first = page.sent.at(-1)!;
  assert.match(first.url, /^\/snapshot\?/);
  await page.moveOn();
  const filter = (url: string) => JSON.parse(new URL(url, "https://example.test").searchParams.get("filter")!);
  assert.deepEqual(filter(first.url), { source_id: "source-1" });
  const messages = Array.from({ length: 50 }, (_, i) => ({ item_id: "first-" + i }));
  first.answer({ feed_items: messages, next_cursor: "page-2" });
  await settle();
  const batch = page.underWay("POST", "/out-rules/evaluate");
  assert.deepEqual(batch.body, { item_ids: messages.map(message => message.item_id) });
  batch.answer({});
  await settle();
  const second = page.sent.at(-1)!;
  assert.match(second.url, /cursor=page-2/);
  assert.deepEqual(filter(second.url), filter(first.url));
  second.answer({ feed_items: [{ item_id: "b" }], next_cursor: null });
  await settle();
  const last = page.underWay("POST", "/out-rules/evaluate");
  assert.deepEqual(last.body, { item_ids: ["b"] });
  last.answer({});
  await settle();
  assert.deepEqual(page.toasts, ["feed.rule-authoring.existing-messages-processed"]);
});

test("the first pull after connecting an account reports its result after the person moved on", async t => {
  const submit = new Node("button", { type: "submit" });
  const form = new FormNode("form", { "data-feed-add-account": "github" }, [submit, new Node("input", { "data-feed-account-name": "" })]);
  const region = new Node("div", { "data-plugin-record-slot": JSON.stringify({ slot_id: "github", record_key: "source-2" }) }, [new Node("p", { "data-feed-connection-status": "" })]);
  const dialog = new Node("section", { "data-feed-sources-dialog": "" }, [new Node("section", { "data-feed-task-config": "source-2" }, [region])]);
  const page = await feedPage(t, [form, dialog]);
  await page.submit(form);
  page.underWay("POST", "/sources/accounts").answer({ source: { source_id: "source-2" } });
  await settle();
  page.need.resolve({ status: "connected" });
  await settle();
  const pull = page.underWay("POST", "/sources/source-2/sync");
  // The person goes back to every message while the first pull runs.
  page.root.dispatch("molis-work:select-item", { target: page.root, preventDefault: () => {}, detail: { view: "source-1", intent: "open" } });
  await settle();
  assert.equal(pull.signal?.aborted ?? false, false);
  pull.answer({ created: 3, deduped: 0 });
  await settle();
  assert.deepEqual(page.toasts, ['feed.sources.pull-complete-created-new-deduped-deduplicated {"created":3,"deduped":0}']);
});

test("a source opened from a notification, the search or the running panel is chosen as in the source menu, and names its tab", async t => {
  const page = await feedPage(t, []);
  page.root.querySelectorAll("[data-feed-task]")[1]!.children[0]!.textContent = "River notes";
  const open = async (itemId: string) => { page.root.dispatch("molis-work:select-item", { target: page.root, preventDefault: () => {}, detail: { itemId, intent: "open" } }); await settle(); };
  await open("source-2");
  assert.equal(page.root.dataset.selectedSource, "source-2");
  assert.deepEqual(page.named, [["source-2", "River notes"]]);
  // A message is still looked for among all of them.
  await open("feeditem-1");
  assert.equal(page.root.dataset.selectedSource, "all");
  assert.equal(page.named.length, 1);
});

test("a source with a long name keeps its original name and reports its id to the tab", async t => {
  const page = await feedPage(t, []), bridge = itemTabs(FEED_PLUGIN_ID);
  page.host.recordSelected = bridge.recordSelected;
  const atLimit = "🧭".repeat(UI_ITEM_TITLE_LIMIT / 2);
  for (const [index, name, label] of [[0, atLimit, atLimit], [1, atLimit + "路", words.text("feed.ui.source")], [0, "News", "News"]] as const) {
    const source = page.root.querySelectorAll("[data-feed-task]")[index]!, title = source.children[0]!;
    title.textContent = name;
    const itemId = source.dataset.feedTask!;
    page.root.dispatch("molis-work:select-item", { target: page.root, preventDefault() {}, detail: { itemId, intent: "open" } });
    await settle();
    assert.equal(page.root.dataset.selectedSource, itemId);
    assert.equal(title.textContent, name);
    assert.deepEqual(bridge.selected.at(-1), [itemId, label]);
  }
});

test("the latest Saved or status choice controls the list through a failure, retry and reopening", async t => {
  const controls = () => {
    const quick = (value: string) => new Node("button", { "data-feed-quick": value });
    const option = (kind: string, value: string) => new Node("button", { "data-feed-filter-option": kind, "data-feed-filter-value": value });
    const status = new SelectNode({ "data-feed-status-filter": "" }, ["active", "archived", "saved"], "active");
    const sort = new SelectNode({ "data-feed-sort": "" }, ["newest", "title"], "newest");
    const search = new Node("input", { "data-feed-search": "" });
    const saved = quick("saved"), all = quick("all"), unread = quick("unread"), ignored = option("status", "archived"), byTitle = option("sort", "title");
    const retry = new Node("button", { "data-feed-retry-list": "" });
    const error = new Node("div", { "data-feed-refresh-error": "", hidden: "" }, [new Node("span", { "data-feed-read-reason": "" }), retry]);
    const list = new Node("div", { "data-feed-list": "" }, [search, saved, all, unread, status, sort, ignored, byTitle, error]);
    return { list, search, saved, all, unread, ignored, byTitle, retry, error };
  };
  const first = controls(), page = await feedPage(t, [first.list]);
  first.search.value = "orchard";
  await page.click(first.byTitle);
  await page.click(first.saved);
  const expect = (status: string, unread = false) => assert.deepEqual(JSON.parse(page.reads.filters.at(-1)!), { status, search: "orchard", sort: "title", ...(unread ? { unread: "true" } : {}) });
  expect("saved");
  page.reads.failures = 1;
  await page.click(first.ignored);
  expect("archived");
  assert.equal(first.error.hidden, false);
  await page.click(first.retry);
  expect("archived");
  assert.equal(first.error.hidden, true);
  assert.equal(first.saved.getAttribute("aria-pressed"), "false");
  assert.equal(first.ignored.getAttribute("aria-checked"), "true");
  await page.click(first.unread);
  expect("archived", true);
  await page.click(first.saved);
  expect("saved");
  assert.equal(first.ignored.getAttribute("aria-checked"), "false");
  const second = controls();
  const reads = page.reads.count;
  page.remount([second.list]);
  await settle();
  assert.ok(page.reads.count > reads);
  expect("saved");
  assert.equal(second.saved.getAttribute("aria-pressed"), "true");
  assert.equal(second.ignored.getAttribute("aria-checked"), "false");
  assert.equal(second.search.value, "orchard");
  assert.deepEqual(page.sent, []);
});

for (const [action, receipt] of [
  ["sync", "feed.sources.pull-complete-created-new-deduped-deduplicated"],
  ["pause", "feed.sources.source-paused-messages-history-retained"],
  ["resume", "feed.sources.source-resumed"],
  ["disconnect", "feed.sources.account-disconnected-no-further-pulls-will-run"],
  ["retry", "feed.sources.retry-recovered"],
] as const) test("a source receipt survives a failed read and retry only reads the list: " + action, async t => {
  const { area } = sourceSettings();
  const button = new Node("button", { "data-source-runtime-action": action, "data-source-id": "source-1" });
  area.append(button);
  const page = await feedPage(t, [area]);
  await page.click(button);
  page.reads.failures = 2;
  page.underWay("POST", "/sources/source-1/" + action).answer({ created: 1, recovered: 1 });
  await settle();
  const status = area.querySelector("[data-source-action-status]")!;
  assert.ok(page.toasts[0]?.startsWith(receipt));
  assert.equal(status.hidden, false);
  assert.ok(status.textContent.includes("offline"));
  const reads = page.reads.count;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const retry = status.querySelector("button")!;
    assert.equal(retry.textContent, "feed.ui.reload-source-list");
    await page.click(retry);
    assert.equal(page.reads.count, reads + attempt);
    assert.equal(page.sent.length, 1);
    assert.equal(area.querySelector("[data-source-config-field]")?.value, "Release notes");
    assert.equal(status.hidden, attempt === 2);
  }
});

test("the first pull receipt survives a failed read without offering to reconnect or pulling twice", async t => {
  const form = new FormNode("form", { "data-feed-add-account": "github" }, [new Node("button", { type: "submit" }), new Node("input", { "data-feed-account-name": "" })]);
  const region = new Node("div", { "data-plugin-record-slot": JSON.stringify({ slot_id: "github", record_key: "source-2" }) }, [new Node("p", { "data-feed-connection-status": "" })]);
  const status = new Node("p", { "data-source-action-status": "" });
  const area = new Node("div", { "data-source-settings": "source-2" }, [region, status]);
  const dialog = new Node("section", { "data-feed-sources-dialog": "" }, [new Node("section", { "data-feed-task-config": "source-2" }, [area])]);
  const page = await feedPage(t, [form, dialog]);
  await page.submit(form);
  page.underWay("POST", "/sources/accounts").answer({ source: { source_id: "source-2" } });
  await settle();
  page.need.resolve({ status: "connected" });
  await settle();
  page.reads.failures = 1;
  page.underWay("POST", "/sources/source-2/sync").answer({ created: 3, deduped: 0 });
  await settle();
  assert.deepEqual(page.toasts, ['feed.sources.pull-complete-created-new-deduped-deduplicated {"created":3,"deduped":0}']);
  assert.ok(region.querySelector("[data-feed-connection-need]"));
  const before = page.reads.count;
  await page.click(status.querySelector("button")!);
  assert.equal(page.reads.count, before + 1);
  assert.deepEqual(page.sent.map(s => s.url), ["/sources/accounts", "/sources/source-2/sync"]);
});

test("a failed source read after choosing an account does not ask for another connection", async t => {
  const picker = new Node("button", { "data-feed-account-picker": "" });
  const region = new Node("div", { "data-plugin-record-slot": JSON.stringify({ slot_id: "github", record_key: "source-2" }), "data-feed-source-disabled": "" }, [picker]);
  const status = new Node("p", { "data-source-action-status": "" });
  const area = new Node("div", { "data-source-settings": "source-2" }, [region, status]);
  const page = await feedPage(t, [area]);
  await page.moveOn();
  let choices = 0;
  Object.assign(page.host, { connectionSlot: async ({ mode }: { mode: string }) => {
    if (mode === "choose") choices++;
    return { connection_id: "local", label: "Local" };
  } });
  page.reads.failures = 1;
  await page.click(picker);
  assert.deepEqual(page.toasts, ["feed.sources.account-saved-source-disconnected-choose-resume-source-before"]);
  const before = page.reads.count;
  await page.click(status.querySelector("button")!);
  assert.equal(page.reads.count, before + 1);
  assert.equal(choices, 1);
  assert.deepEqual(page.sent, []);
});

test("a source settings receipt survives a failed read without repeating either write", async t => {
  const { area, save } = sourceSettings(), page = await feedPage(t, [area]);
  await page.click(save);
  page.underWay("PATCH", "/sources/source-1").answer({});
  await settle();
  page.reads.failures = 1;
  page.underWay("PUT", "/sources/source-1/schedule").answer({});
  await settle();
  assert.deepEqual(page.toasts, ["feed.sources.source-settings-saved"]);
  const before = page.reads.count;
  await page.click(area.querySelector("[data-source-action-status] button")!);
  assert.equal(page.reads.count, before + 1);
  assert.equal(page.sent.length, 2);
});

for (const history of ["retain_history", "delete_local_history"]) test("source removal confirmation and read recovery: " + history, async t => {
  const remove = new Node("button", { "data-source-delete": history, "data-source-id": "source-1" });
  const area = new Node("div", { "data-source-settings": "source-1" }, [new Node("p", { "data-source-action-status": "" }), remove]);
  const retry = new Node("button", { "data-feed-retry-list": "" });
  const error = new Node("div", { "data-feed-refresh-error": "", hidden: "" }, [new Node("span", { "data-feed-read-reason": "" }), retry]);
  const page = await feedPage(t, [area, error]);
  let asked = 0;
  page.host.confirm = async () => ++asked === 2;
  const local = history === "delete_local_history";
  if (local) {
    await page.click(remove);
    assert.deepEqual(page.sent, []);
    assert.deepEqual(page.toasts, []);
  }
  await page.click(remove);
  const deletion = page.underWay("DELETE", "/sources/source-1");
  assert.deepEqual(deletion.body, { history_decision: history });
  page.reads.failures = 1;
  deletion.answer({});
  await settle();
  assert.deepEqual(page.toasts, [local ? "feed.journal.deleted-with-history" : "feed.sources.source-deleted-history-kept"]);
  assert.equal(error.hidden, false);
  await page.click(retry);
  assert.equal(error.hidden, true);
  assert.equal(asked, local ? 2 : 0);
  assert.equal(page.sent.length, 1);
});
