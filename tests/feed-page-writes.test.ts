import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSync } from "esbuild";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks, shippedPagePack } from "./fixtures/page-text-packs.js";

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
class FormNode extends Node {}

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

async function feedPage(
  t: TestContext,
  controls: Node[],
  invokeAction: (ref: { capability_id: string }, input: unknown) => Promise<unknown> = async () => ({}),
  actionAvailability: (ref: { capability_id: string }) => Promise<{ available: boolean; code?: string }> = async () => ({ available: true }),
) {
  const sent: Sent[] = [], toasts: string[] = [], named: string[][] = [];
  const reads = { count: 0 };
  const molisWorkRequest = Object.assign((url: string, options: { method?: string; body?: unknown; signal?: AbortSignal }) => new Promise((resolve, reject) => {
    options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    sent.push({ url, method: options.method ?? "GET", body: options.body, signal: options.signal, answer: resolve, refuse: reject });
  }), {
    text: (error: unknown) => error instanceof Error ? error.message : "failed",
    show: (node: Node, error: unknown) => { node.textContent = error instanceof Error ? error.message : "failed"; },
    toast: (node: Node, error: unknown) => { assert.equal(node.dataset.failureToast, ""); toasts.push((error as Error).message); },
  });
  const storage = new Map<string, string>();
  const webStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value), removeItem: (key: string) => void storage.delete(key) };
  const globals: Record<string, unknown> = {
    t: words, molisWorkRequest, Node, Element: Node, HTMLElement: Node, HTMLInputElement: class extends Node {}, HTMLTextAreaElement: class extends Node {},
    HTMLSelectElement: SelectNode, HTMLFormElement: FormNode, HTMLDetailsElement: class extends Node {}, InputEvent: class {},
    CSS: { escape: (value: string) => value }, sessionStorage: webStorage, localStorage: webStorage, window: { setTimeout, addEventListener: () => {} },
    matchMedia: () => ({ matches: true }),
    document: {
      documentElement: { hasAttribute: () => false }, body: new Node("body"), hasFocus: () => false, activeElement: null,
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
    snapshot: { sources: [], items: [], facets: [], runs: [], run_cursors: {}, out_rules: [], set_aside: {}, next_cursor: null },
    source_messages: {}, source_catalog: [], connector_auth: { github: { bound: false }, gmail: { bound: false } },
    attention_entries: [], source_presentations: {}, rule_authoring_here: false,
  };
  const need = Promise.withResolvers<{ status: string }>();
  const host = {
    root,
    scope: { alive: true, visible: true, signal: new AbortController().signal, assertCurrent: () => {}, own: () => () => {}, whenVisible: () => () => {} },
    view: { initial: { data }, readData: async () => { reads.count++; return { data }; } },
    route: (path: string) => path, pluginRoute: (path: string) => path, mount: { surface: "workbench" }, placeKey: "tab-1", search: "",
    showToast: (message: string) => void toasts.push(message), invalidate: () => {}, openView: () => {}, openItem: () => {}, openPlugin: () => {}, recordSelected: (...record: string[]) => void named.push(record),
    connectionSlot: async () => null, connectionNeed: () => need.promise, confirm: async () => true,
    invokeAction, actionAvailability,
  };
  (await loadClient())(host);
  await settle();
  const event = (target: Node, extra: Record<string, unknown> = {}) => ({ target, preventDefault: () => {}, ...extra });
  return {
    root, sent, toasts, reads, need, named,
    click: async (target: Node) => { root.dispatch("click", event(target)); await settle(); },
    submit: async (form: Node) => { root.dispatch("submit", event(form)); await settle(); },
    /** The person opens another source: the page lets go of every read it was making for the one before. */
    moveOn: async (view = "source-2") => { root.dispatch("molis-work:select-item", event(root, { detail: { view, intent: "open" } })); await settle(); },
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

test("a pull after the service forgot the position asks for a new one, from the settings and from the header", async t => {
  const lost = new Node("button", { "data-source-runtime-action": "sync", "data-source-rebuild": "", "data-source-id": "source-1" });
  const page = await feedPage(t, [lost]);
  await page.click(lost);
  assert.deepEqual(page.underWay("POST", "/sources/source-1/sync").body, { mode: "rebuild_cursor" });
});

test("adding the next source keeps both schedules with their source, including a retry", async t => {
  const register = new Node("button", { "data-feed-source-register": "web_query" });
  const query = new Node("input", { "data-feed-source-value": "web_query" });
  query.value = "agent os";
  const frequency = new SelectNode({ "data-feed-create-frequency": "" }, ["manual", "360"], "360", "manual");
  const form = new FormNode("form", { "data-feed-add-form": "" }, [register, new Node("input", { "data-feed-add-name": "" }), query, frequency]);
  const page = await feedPage(t, [form]);
  await page.submit(form);
  const create = page.underWay("POST", "/sources");
  await page.moveOn();
  query.value = "release notes";
  page.root.dispatch("input", { target: query });
  form.reset = () => { query.value = ""; };
  create.answer({ source: { source_id: "new-source" } });
  await settle();
  const schedule = page.underWay("PUT", "/sources/new-source/schedule");
  assert.deepEqual(schedule.body, { mode: "interval", enabled: true, interval_minutes: 360 });
  schedule.answer({});
  await settle();
  assert.deepEqual(page.toasts, ["feed.sources.source-added"]);
  assert.equal(form.dataset.createdSourceId, undefined, "the form is free for the next source");
  assert.equal(query.value, "release notes");
  await page.submit(form);
  const next = page.underWay("POST", "/sources");
  assert.deepEqual(next.body, { kind: "web_query", name: "", query: "release notes" });
  next.answer({ source: { source_id: "second" } });
  await settle();
  await page.moveOn("source-1");
  page.underWay("PUT", "/sources/second/schedule").refuse(new Error("no reply"));
  await settle();
  frequency.value = "manual";
  await page.submit(form);
  const retry = page.underWay("PUT", "/sources/second/schedule");
  assert.deepEqual(retry.body, { mode: "manual" });
  assert.equal(page.sent.length, 5, "two registrations and only one extra schedule write");
  retry.answer({});
  await settle();
  assert.equal(query.value, "");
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
  await page.click(save);
  const details = page.underWay("PATCH", "/sources/source-1");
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

test("preview and enable use the person's condition alone and reuse one rule", async t => {
  const natural = new Node("button", { "data-feed-rule-mode": "natural" }), preview = new Node("button", { "data-feed-rule-preview-run": "" });
  const instructions = "收集所有退款申请\n  包括已经办完的", field = new Node("textarea", { "data-feed-rule-instructions": "" });
  const save = new Node("button", { "data-feed-out-rule-create": "" }), calls: [string, unknown][] = [];
  let key = "refunds";
  const result = new Node("section", { "data-feed-rule-preview": "" });
  const editor = new Node("section", { "data-feed-rule-composer": "" }, [natural, field, preview, result, save]);
  const page = await feedPage(t, [new Node("section", { "data-feed-out-rules": "source-1" }, [editor])], async ({ capability_id }, body) => {
    calls.push([capability_id, body]);
    return { function: { id: "r1", function_key: key } };
  });
  await page.click(natural); field.value = instructions;
  await page.click(preview);
  page.underWay("POST", "/out-rules/preview").answer({ samples: [{ item_id: "a", title: "已退款", input: "退款申请已办完" }] });
  await settle();
  const trial = page.underWay("POST", "/out-rules/preview-judgment");
  const judgment = { capability_id: "functions.rule.refunds", provider_id: "system.functions" };
  assert.deepEqual(trial.body, { item_id: "a", judgment });
  trial.answer({ status: "ok", suggested_behavior_ids: ["inbox.admit"] });
  await settle();
  assert.equal(result.querySelector("[data-match]")?.dataset.match, "true");
  key = "returns"; // Renamed in Settings after the trial.
  await page.click(save);
  assert.deepEqual((page.underWay("POST", "/out-rules").body as { judgment: unknown }).judgment, { ...judgment, capability_id: "functions.rule.returns" });
  assert.equal(calls[0]?.[0], "functions.authoring.create");
  assert.deepEqual(calls.slice(1), [
    ["functions.authoring.update", { id: "r1", patch: { name: instructions, instructions, use_id: "feed.capture", use_owner: shippedPagePack("feed", "zh").owner,
      subject_kinds: ["feed_item"], option_map: { true: "inbox.admit", false: "feed.open" } } }],
    ["functions.authoring.get", { id: "r1" }],
  ]);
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

test("P2-11 natural-mode preview does not check dead functions.authoring.preview availability", async t => {
  const natural = new Node("button", { "data-feed-rule-mode": "natural" }), preview = new Node("button", { "data-feed-rule-preview-run": "" });
  const field = new Node("textarea", { "data-feed-rule-instructions": "" });
  const result = new Node("section", { "data-feed-rule-preview": "" });
  const editor = new Node("section", { "data-feed-rule-composer": "" }, [natural, field, preview, result]);
  const checked: string[] = [];
  const page = await feedPage(
    t,
    [new Node("section", { "data-feed-out-rules": "source-1" }, [editor])],
    async () => ({ function: { id: "r1", function_key: "refunds" } }),
    async ({ capability_id }) => {
      checked.push(capability_id);
      return { available: capability_id !== "functions.authoring.preview", code: "actions.unavailable" };
    },
  );
  await page.click(natural); field.value = "Match refund requests";
  await page.click(preview);
  page.underWay("POST", "/out-rules/preview").answer({ samples: [{ item_id: "a", title: "Refund #1" }] });
  await settle();
  page.underWay("POST", "/out-rules/preview-judgment").answer({ status: "ok", suggested_behavior_ids: ["inbox.admit"] });
  await settle();
  assert.equal(checked.includes("functions.authoring.preview"), false, "preview never checks dead functions.authoring.preview");
  assert.equal(result.querySelector("[data-match]")?.dataset.match, "true");
});

test("P2-11 createdSourceId stays escapable via back/close, clears on delete, and clears on 404 schedule failure", async t => {
  const back = new Node("button", { "data-feed-setup-back": "" });
  const close = new Node("button", { "data-feed-sources-close": "" });
  const addToggle = new Node("button", { "data-feed-add-toggle": "" });
  const register = new Node("button", { "data-feed-source-register": "web_query" });
  const name = new Node("input", { "data-feed-add-name": "" });
  const query = new Node("input", { "data-feed-source-value": "web_query" });
  const setupPanel = new Node("div", { "data-feed-setup-kind": "web_query" }, [query]);
  const frequency = new SelectNode({ "data-feed-create-frequency": "" }, ["manual", "60"], "60", "manual");
  const addError = new Node("p", { "data-feed-add-error": "" });
  const form = new FormNode("form", { "data-feed-add-form": "" }, [register, name, setupPanel, frequency, addError]);
  const del = new Node("button", { "data-source-delete": "keep_local_history", "data-source-id": "src-del" });
  const choices = new Node("section", { "data-feed-source-choices": "" });
  const setup = new Node("section", { "data-feed-source-setup": "" }, [back, form]);
  const dialog = new Node("section", { "data-feed-sources-dialog": "", "data-setup-kind": "web_query" }, [close, choices, setup]);
  let resets = 0;
  form.reset = () => { resets += 1; query.value = ""; name.value = ""; };
  const page = await feedPage(t, [addToggle, del, dialog]);

  // 1. After schedule save fails, back stays visible and clicking it clears createdSourceId and returns to choose.
  query.value = "first query";
  await page.submit(form);
  page.underWay("POST", "/sources").answer({ source: { source_id: "src-1" } });
  await settle();
  page.underWay("PUT", "/sources/src-1/schedule").refuse(Object.assign(new Error("temporary 500"), { status: 500 }));
  await settle();
  assert.equal(form.dataset.createdSourceId, "src-1");
  assert.equal(back.hidden, false, "back button stays visible so user can exit createdSourceId state");
  assert.equal(name.disabled, true);
  assert.equal(query.disabled, true);
  await page.click(back);
  assert.equal(form.dataset.createdSourceId, undefined, "going back clears createdSourceId");
  assert.equal(choices.hidden, false, "dialog returns to source choices");
  assert.equal(resets, 1);

  // 2. Deleting a source that matches createdSourceId clears createdSourceId.
  form.dataset.createdSourceId = "src-del";
  await page.click(del);
  page.underWay("DELETE", "/sources/src-del").answer({});
  await settle();
  assert.equal(form.dataset.createdSourceId, undefined, "deleting the created source clears createdSourceId");

  // 3. A 404 when retrying saveSchedule clears createdSourceId and re-enables inputs.
  query.value = "gone query";
  await page.submit(form);
  page.underWay("POST", "/sources").answer({ source: { source_id: "src-404" } });
  await settle();
  page.underWay("PUT", "/sources/src-404/schedule").refuse(Object.assign(new Error("temporary 500"), { status: 500 }));
  await settle();
  assert.equal(form.dataset.createdSourceId, "src-404");
  await page.submit(form);
  page.underWay("PUT", "/sources/src-404/schedule").refuse(Object.assign(new Error("Not found"), { status: 404 }));
  await settle();
  assert.equal(form.dataset.createdSourceId, undefined, "404 schedule failure clears createdSourceId");
  assert.equal(name.disabled, false, "name input is unlocked after 404");
  assert.equal(query.disabled, false, "detail input is unlocked after 404");
  assert.equal(register.textContent, "feed.sources.add-source", "button returns to Add source");
});
