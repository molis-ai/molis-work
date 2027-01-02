import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Script } from "node:vm";
import { setImmediate as settle } from "node:timers/promises";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { fakeFailureView } from "./fixtures/page-request.js";
import { MiniElement } from "./fixtures/mini-element.js";
import { fakeLifetime } from "./fixtures/fake-client-lifetime.js";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import { itemTabs } from "./fixtures/plugin-item-tabs.js";
import { FEED_PLUGIN_ID } from "../plugins/native/feed/src/constants.js";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { PERSONAL_SPACE_PROJECT_ID, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRuleRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { createFunctionsService, createJudgmentProvider, functionsActionProvider, type JudgmentQuestion } from "@molis-ai/molis-work-module-judgment-rules";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

/**
 * The Feed page's writes, driven through the page's own entry (`browser/factory.ts`). A write is the person's and not the view's:
 * opening another source, another message or another tab does not cancel it, every step of it runs, and its outcome is told.
 */

/** Keep the supplied controls when the page draws a fresh template. */
class Node extends MiniElement {
  defaultValue = "";
  readonly ownerDocument = { hasFocus: () => false, activeElement: null, defaultView: null };
  constructor(tag = "div", attrs: Record<string, string> = {}, children: Node[] = []) {
    super(tag);
    Object.assign(this.style, { setProperty() {} });
    for (const [name, value] of Object.entries(attrs)) this.setAttribute(name, value);
    this.append(...children);
  }
  prepend(...text: string[]) { this.insertBefore(Object.assign(new Node("span"), { textContent: text.join("") }), this.childNodes[0] ?? null); }
  before(node: Node) { this.parentNode?.insertBefore(node, this); }
  after(node: Node) { this.parentNode?.insertBefore(node, this.nextElementSibling); }
  override replaceChildren(...nodes: Array<MiniElement | string>) {
    if (nodes.length || this.tagName !== "BODY") super.replaceChildren(...nodes);
  }
  replaceWith() {}
  getAnimations() { return []; }
  reportValidity() { return true; }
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
  reset() {
    for (const input of this.querySelectorAll("input,select,textarea")) {
      input.value = input instanceof SelectNode ? input.options.find(option => option.defaultSelected)?.value ?? "" : (input as Node).defaultValue;
    }
  }
}

interface Sent { url: string; method: string; body: unknown; signal?: AbortSignal; answer(value: unknown): void; refuse(error: unknown): void }

async function finish(request: Sent, result: unknown) {
  if (result instanceof Error) request.refuse(result); else request.answer(result);
  await settle();
}

const client = new Script(pageClientScript("feed"));
const words = (key: string, args?: Record<string, unknown>) => args ? key + " " + JSON.stringify(args) : key;

async function feedPage(t: TestContext, controls: Node[], invokeAction: (ref: ActionReference, input: unknown) => Promise<unknown> = async () => ({}), locale?: string, onRequest?: (request: Sent) => void) {
  const checked: string[] = [];
  const sent: Sent[] = [], toasts: string[] = [], named: string[][] = [];
  const reads = { count: 0, failures: 0, filters: [] as string[] }, opened: Array<{ id: string; panel: string }> = [];
  const molisWorkRequest = Object.assign((url: string, options: { method?: string; body?: unknown; signal?: AbortSignal }) => new Promise((resolve, reject) => {
    options.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    const request = { url, method: options.method ?? "GET", body: structuredClone(options.body), signal: options.signal, answer: resolve, refuse: reject };
    sent.push(request);
    onRequest?.(request);
  }), fakeFailureView().view);
  const lifetime = fakeLifetime();
  t.after(() => lifetime.unload());
  const text = locale ? pageTextForPacks(locale, [shippedPagePack("workbench", locale), shippedPagePack("feed", locale)]) : words;
  const storage = new Map<string, string>();
  const webStorage = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => void storage.set(key, value), removeItem: (key: string) => void storage.delete(key) };
  const mount = client.runInNewContext({
    AbortController, AbortSignal, DOMException, URL, URLSearchParams, setTimeout, clearTimeout, crypto,
    t: Object.assign((key: string) => key, { text }), molisWorkRequest, Node, Element: Node, HTMLElement: Node, HTMLInputElement: class extends Node {}, HTMLTextAreaElement: class extends Node {},
    HTMLSelectElement: SelectNode, HTMLFormElement: FormNode, HTMLDetailsElement: class extends Node {}, InputEvent: class {},
    CSS: { escape: (value: string) => value }, sessionStorage: webStorage, localStorage: webStorage, window: { setTimeout, addEventListener: () => {} },
    matchMedia: () => ({ matches: true }),
    document: {
      documentElement: { hasAttribute: () => false }, hasFocus: () => false, activeElement: null,
      createElement: (tag: string) => tag === "template" ? { set innerHTML(_: string) {}, content: { get firstElementChild() { return new Node("section"); } } } : new Node(tag),
    },
  }) as (host: unknown) => void;

  // The sources in the menu: choosing one is how the person moves on within Feed.
  const tasks = ["source-1", "source-2"].map(id => new Node("button", { "data-feed-task": id }, [new Node("strong")]));
  const root = new Node("body", {}, [...tasks, ...controls]);
  const data = {
    snapshot: { sources: [], items: [], facets: [], runs: [], run_cursors: {}, out_rules: [], set_aside: {}, missing: {}, next_cursor: null },
    source_messages: {}, source_catalog: [], connector_auth: { github: { bound: false }, gmail: { bound: false } },
    attention_entries: [], source_presentations: {}, rule_authoring_here: false,
  };
  const need = Promise.withResolvers<{ status: string }>();
  const host = {
    root,
    scope: Object.assign(lifetime.mount(), { visible: true, signal: new AbortController().signal }),
    view: { initial: { data }, readData: async ({ input }: { input: { filter?: string } }) => {
      reads.count++;
      if (input.filter) reads.filters.push(input.filter);
      if (reads.failures) { reads.failures--; throw new Error("offline"); }
      return { data };
    } },
    route: (path: string) => path, pluginRoute: (path: string) => path, mount: { surface: "workbench" }, placeKey: "tab-1", search: "",
    showToast: (message: string) => void toasts.push(message), invalidate: () => {}, openView: (view: { id: string; panel: string }) => void opened.push(view), openItem: () => {}, openPlugin: () => {}, recordSelected: (...record: string[]) => void named.push(record),
    connectionSlot: async () => null, connectionNeed: () => need.promise, confirm: async () => true,
    invokeAction,
    async actionAvailability({ capability_id }: ActionReference) {
      checked.push(capability_id);
      return { available: capability_id !== "functions.authoring.preview", code: "actions.unavailable" };
    },
  };
  mount(host);
  await settle();
  const send = async (type: string, target: MiniElement, detail?: unknown) => {
    root.dispatchEvent({ type, target, detail });
    await settle();
  };
  return {
    host, root, sent, toasts, reads, need, named, opened, checked,
    remount: (controls: Node[]) => mount({ ...host, root: new Node("body", {}, controls) }),
    click: (target: MiniElement) => send("click", target),
    submit: (target: Node) => send("submit", target),
    edit(target: Node, value: string) {
      target.value = value;
      root.dispatchEvent({ type: target instanceof SelectNode ? "change" : "input", target });
    },
    /** The person opens another source: the page lets go of every read it was making for the one before. */
    moveOn: (view = "source-2") => send("molis-work:select-item", root, { view, intent: "open" }),
    open: (itemId: string) => send("molis-work:select-item", root, { itemId, intent: "open" }),
    async returnToSource() {
      await this.moveOn();
      await this.click(tasks[0]!);
    },
    async retryList(status: Node) {
      const retry = status.querySelector("button")!, before = reads.count, writes = sent.length;
      assert.equal(retry.textContent, status.closest("[data-feed-out-rules]") ? "feed.rule-authoring.reload-list" : "feed.ui.reload-source-list");
      await this.click(retry);
      assert.equal(reads.count, before + 1);
      assert.equal(sent.length, writes);
    },
    reply(url: string, result: unknown, method = "POST") { return finish(this.underWay(method, url), result); },
    /** The request that was sent last, checked to be the one expected and still under way. */
    underWay(method: string, url: string): Sent {
      const request = sent.at(-1);
      assert.equal(request && request.method + " " + request.url, method + " " + url);
      assert.equal(request!.signal?.aborted ?? false, false, "moving on does not cancel a write");
      return request!;
    },
  };
}

function sourceAction(action: string, attrs: Record<string, string> = {}) {
  return new Node("button", { "data-source-runtime-action": action, "data-source-id": "source-1", ...attrs });
}

function listError() {
  const reason = new Node("span", { "data-feed-read-reason": "" }), retry = new Node("button", { "data-feed-retry-list": "" });
  const error = new Node("div", { "data-feed-refresh-error": "", hidden: "" }, [reason, retry]);
  return { reason, retry, error };
}

function listControls(rows: Node[] = []) {
  const quick = (value: string) => new Node("button", { "data-feed-quick": value });
  const option = (kind: string, value: string) => new Node("button", { "data-feed-filter-option": kind, "data-feed-filter-value": value });
  const status = new SelectNode({ "data-feed-status-filter": "" }, ["active", "archived", "saved"], "active");
  const sort = new SelectNode({ "data-feed-sort": "" }, ["newest", "title"], "newest");
  const search = new Node("input", { "data-feed-search": "" }), count = new Node("span", { "data-feed-result-count": "" });
  const saved = quick("saved"), unread = quick("unread"), ignored = option("status", "archived"), byTitle = option("sort", "title");
  const { error, reason, retry } = listError();
  const list = new Node("div", { "data-feed-list": "" }, [search, saved, quick("all"), unread, status, sort, ignored, byTitle, count, error, ...rows]);
  return { list, search, saved, count, unread, ignored, byTitle, retry, error, reason };
}

for (const previous of ["empty", "earlier message"]) test("a failed search does not count the previous result: " + previous, async t => {
  const none = new Node("strong", { "data-feed-no-results": "" }), empty = new Node("div", { "data-feed-empty": "" }, [none]);
  const row = new Node("button", { "data-feed-entry-id": "old", "data-feed-entry-title": "Earlier" });
  const { list, search, unread, count, retry, error, reason } = listControls(previous === "empty" ? [empty]
    : [row, new Node("button", { "data-feed-page": "", hidden: "" })]);
  const page = await feedPage(t, [list]), before = page.reads.count;
  page.reads.failures = 2;
  search.value = "第 3 组";
  for (const button of [unread, retry]) {
    await page.click(button);
    assert.equal(count.hidden, true);
    assert.equal(error.hidden || retry.disabled, false);
    assert.ok(reason.textContent.includes("offline"));
    if (previous === "empty") assert.equal(empty.hidden, true);
    else {
      assert.equal(row.hidden, false);
      assert.equal(page.root.querySelector("[data-feed-entry-id]"), row);
      assert.equal(row.dataset.feedEntryTitle, "Earlier");
    }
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
  if (previous === "empty") assert.equal(count.hidden || empty.hidden || none.hidden, false);
  assert.deepEqual(page.sent, []);
  assert.deepEqual(page.toasts, []);
});

for (const success of [true, false]) test("a pull reports its " + (success ? "result" : "error") + " after the person moved on", async t => {
  const button = new Node("button", { "data-feed-source-sync": "source-1" }), page = await feedPage(t, [button]);
  await page.click(button);
  await page.moveOn();
  const drawn = page.reads.count;
  await page.reply("/sources/source-1/sync", success ? { created: 2, deduped: 1 } : new Error("the source did not answer"));
  assert.deepEqual(page.toasts, [success ? 'feed.sources.pull-complete-created-new-deduped-deduplicated {"created":2,"deduped":1}' : "the source did not answer"]);
  assert.ok(page.reads.count > drawn, "what is on screen now is read again");
});

test("only explicit retries request set-aside messages or rebuild the cursor, and each receipt names the clicked source", async t => {
  const named = { "data-source-name": "Ops A" };
  const local = sourceAction("retry", named), poll = sourceAction("sync", { ...named, "data-source-retry-set-aside": "" });
  const pull = sourceAction("sync"), rebuild = sourceAction("sync", { "data-source-rebuild": "" });
  const page = await feedPage(t, [local, poll, pull, rebuild]);
  await page.click(local);
  await page.moveOn();
  await page.reply("/sources/source-1/retry", { recovered: 1, blocked: 0, conflicts: 0, set_aside: 0 });
  for (const [button, body] of [[poll, { retry_set_aside: true }], [pull, {}], [rebuild, { mode: "rebuild_cursor" }]] as const) {
    await page.click(button);
    const asked = page.underWay("POST", "/sources/source-1/sync");
    assert.deepEqual(asked.body, body);
    await finish(asked, { created: 1, deduped: 0 });
  }
  assert.equal(page.toasts.length, 4);
  for (const message of page.toasts.slice(0, 2)) assert.ok(message.includes("Ops A"));
});

test("the missing-message retry stays with the chosen source, refreshes the count and reports blocked messages", async t => {
  const button = sourceAction("retry"), page = await feedPage(t, [button]);
  const result = { recovered: 0, blocked: 0, conflicts: 0, set_aside: 0 };
  for (const [answer, message] of [
    [{ ...result, recovered: 2, blocked: 1 }, 'feed.sources.retry-recovered {"count":2} feed.sources.retry-blocked {"count":1}'],
    [{ ...result, blocked: 1 }, 'feed.sources.retry-blocked {"count":1}'],
    [{ ...result, conflicts: 1 }, 'feed.sources.retry-conflicts {"count":1}'],
    [{ ...result, set_aside: 1 }, 'feed.sources.retry-set-aside {"count":1}'],
    [new Error("authorization required"), "authorization required"],
    [{ ...result, recovered: 1 }, 'feed.sources.retry-recovered {"count":1}'],
  ] as const) {
    const sent = page.sent.length;
    await page.click(button);
    await page.click(button);
    const asked = page.underWay("POST", "/sources/source-1/retry");
    assert.deepEqual(asked.body, {});
    assert.equal(page.sent.length, sent + 1);
    if (!sent) await page.moveOn();
    const before = page.reads.count;
    await finish(asked, answer);
    assert.equal(page.toasts.length, sent + 1);
    assert.equal(page.toasts.at(-1), message);
    assert.equal(button.disabled, false);
    assert.ok(page.reads.count > before);
  }
});

test("adding a source still sets how often it pulls after the person moved on", async t => {
  const { page, form, name, query, frequency, add, created } = await addSourcePage(t);
  name.value = "";
  query.value = "agent\n  os";
  const create = await add();
  assert.deepEqual(create.body, { kind: "web_query", name: "", query: query.value });
  await page.moveOn();
  page.edit(query, "release notes");
  await finish(await created(create, "new-source"), {});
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

async function addSourcePage(t: TestContext) {
  const register = new Node("button", { "data-feed-source-register": "" });
  const pick = new Node("button", { "data-feed-choose-kind": "web_query" });
  const query = new Node("textarea", { "data-feed-source-value": "web_query" });
  const name = new Node("textarea", { "data-feed-add-name": "" });
  const frequency = new SelectNode({ "data-feed-create-frequency": "" }, ["manual", "60", "360"], "360", "manual");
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
  const add = async () => {
    await page.submit(form);
    return page.underWay("POST", "/sources");
  };
  const write = (title: string, words: string, minutes: number) => {
    page.edit(name, title);
    page.edit(query, words);
    page.edit(frequency, minutes ? String(minutes) : "manual");
  };
  const created = async (request: Sent, id = "source-1", minutes = 360) => {
    await finish(request, { source: { source_id: id } });
    const schedule = page.underWay("PUT", `/sources/${id}/schedule`);
    assert.deepEqual(schedule.body, { mode: "interval", enabled: true, interval_minutes: minutes });
    return schedule;
  };
  return { page, pick, form, query, name, frequency, register, status, add, write, created, chooseAccount, accountForm, addAccount, accountName, accountStatus };
}

for (const schedule of ["saved", "rejected", "manual"]) test("a saved source retries only the unfinished step: " + schedule, async t => {
  const { page, form, query, name, frequency, register, status, add, created } = await addSourcePage(t);
  const first = await created(await add()), manual = schedule === "manual";
  const writes = ["POST /sources", "PUT /sources/source-1/schedule"];
  if (schedule !== "saved") {
    await finish(first, manual ? Object.assign(new Error("Disconnected"), { recovery: "check_result" }) : new Error("Try again"));
    assert.equal(register.textContent, "feed.ui.save-pull-schedule");
    assert.ok(status.textContent.includes(manual ? "Disconnected" : "feed.sources.source-added-pull-schedule-wasn-t-saved"));
    assert.equal(page.opened.length, 0);
    assert.equal(frequency.disabled, false);
    if (manual) page.edit(frequency, "manual");
    await page.submit(form);
    writes.push("PUT /sources/source-1/schedule");
    assert.deepEqual(page.underWay("PUT", first.url).body, manual ? { mode: "manual" } : first.body);
  }
  page.reads.failures = 2;
  const before = page.reads.count;
  await page.reply(first.url, {}, "PUT");
  for (const attempts of [1, 2]) {
    assert.deepEqual([name.value, query.value, frequency.value], ["项目周报", "agent\n  OS", manual ? "manual" : "360"]);
    assert.equal(register.textContent, "feed.ui.reload-source-list");
    assert.equal(register.disabled || status.hidden, false);
    assert.ok(status.textContent.includes("feed.sources.source-added") && status.textContent.includes("offline"));
    assert.equal(page.reads.count, before + attempts);
    assert.equal(page.opened.length, 0);
    await page.submit(form);
    assert.deepEqual(page.sent.map(r => r.method + " " + r.url), writes, "reloading the list must not repeat either write");
  }
  assert.deepEqual(page.opened.map(view => [view.id, view.panel]), [["source-1", "messages"]]);
  assert.equal(query.value, "");
});

test("an account source saved before a failed refresh reopens its settings without creating another source", async t => {
  const { page, chooseAccount, accountForm, addAccount, accountName, accountStatus } = await addSourcePage(t);
  await page.click(chooseAccount);
  accountName.value = "My\n  mail";
  await page.submit(accountForm);
  page.reads.failures = 1;
  await page.reply("/sources/accounts", { source: { source_id: "source-1" } });
  assert.equal(accountName.value, "My\n  mail");
  assert.equal(addAccount.textContent, "feed.ui.reload-source-list");
  assert.ok(accountStatus.textContent.includes("feed.sources.source-added"));
  await page.submit(accountForm);
  assert.equal(page.sent.length, 1);
  assert.deepEqual(page.opened.map(view => [view.id, view.panel]), [["source-1", "settings"]]);
});

for (const scheduleFails of [false, true]) test("a late source receipt leaves the next draft and its frequency alone, schedule " + (scheduleFails ? "failed" : "saved"), async t => {
  const { page, add, pick, write, query, name, frequency, register, created } = await addSourcePage(t);
  const first = await add();
  await page.moveOn();
  await page.click(pick);
  write("Next", "new\n  words", 0);
  await finish(await created(first), scheduleFails ? new Error("Try again") : {});
  assert.deepEqual([name.value, query.value, frequency.value], ["Next", "new\n  words", "manual"]);
  assert.equal(page.opened.length, 0);
  assert.equal(register.textContent, "feed.sources.add-source");
  assert.deepEqual((await add()).body, { kind: "web_query", name: "Next", query: "new\n  words" });
});

for (const minutes of [0, 60]) test("reopening Add before the old schedule fails keeps the next source separate, frequency " + minutes, async t => {
  const { page, form, pick, query, name, frequency, register, add, write, created } = await addSourcePage(t);
  query.value = "apple";
  const firstSchedule = await created(await add());
  await page.moveOn();
  const toggle = new Node("button", { "data-feed-add-toggle": "" });
  page.root.append(toggle);
  await page.click(toggle);
  await page.click(pick);
  page.reads.failures = 2;
  await finish(firstSchedule, new Error("Schedule offline"));
  assert.equal(register.textContent, "feed.sources.add-source");
  assert.equal(form.inert || query.disabled || name.disabled || frequency.disabled, false);
  write("Second", "pear", minutes);
  page.reads.failures = 0;
  const next = await add();
  assert.deepEqual(next.body, { kind: "web_query", name: "Second", query: "pear" });
  if (minutes) await finish(await created(next, "source-2", minutes), {});
  else await finish(next, { source: { source_id: "source-2" } });
  assert.deepEqual(page.sent.filter(r => r.url === "/sources/source-1/schedule").map(r => r.body),
    [{ mode: "interval", enabled: true, interval_minutes: 360 }]);
  assert.equal(page.sent.length, minutes ? 4 : 3);
  assert.deepEqual(page.opened.map(view => view.id), ["source-2"]);
});

test("an earlier registration still schedules its source while a later one awaits only a list read", async t => {
  const { page, form, pick, query, frequency, register, add, created } = await addSourcePage(t);
  const first = await add();
  await page.moveOn();
  await page.click(pick);
  page.edit(query, "different query");
  page.edit(frequency, "manual");
  await page.submit(form);
  page.reads.failures = 1;
  await page.reply("/sources", { source: { source_id: "source-2" } });
  assert.equal(register.textContent, "feed.ui.reload-source-list");
  await finish(await created(first), {});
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
  return { save, status, area: new Node("div", { "data-source-settings": "source-1" }, [name, frequency, save, status]) };
}

for (const move of ["details", "schedule"]) test("leaving while saving source " + move + " reports the result of both writes", async t => {
  const { save, area } = sourceSettings(), page = await feedPage(t, [area]);
  const description = new Node("textarea", { "data-source-config-field": "description" });
  description.value = description.defaultValue = "Line one\n  Second line";
  const endpoint = new Node("input", { "data-source-config-field": "feed_url", "data-source-value": "" });
  endpoint.defaultValue = endpoint.value = "https://example.com/feed";
  area.append(description, endpoint, new SelectNode({ "data-source-config-field": "scope" }, ["all", "unread"], "unread"));
  await page.click(save);
  if (move === "details") await page.moveOn();
  const details = page.underWay("PATCH", "/sources/source-1");
  assert.deepEqual(details.body, { name: "Release notes" });
  await finish(details, {});
  if (move === "schedule") await page.moveOn();
  const schedule = page.underWay("PUT", "/sources/source-1/schedule");
  assert.deepEqual(schedule.body, { mode: "interval", enabled: true, interval_minutes: 60 });
  await finish(schedule, move === "details" ? {} : new Error("not allowed"));
  assert.deepEqual(page.toasts, [move === "details" ? "feed.sources.source-settings-saved" : "feed.sources.details-saved-schedule-not-saved not allowed"]);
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
  const readStatus = new Node("p", { "data-source-action-status": "", hidden: "" });
  const section = new Node("section", { "data-feed-out-rules": "source-1" }, [readStatus, composer]);
  return { name, keyword, description, natural, treatment, preview, results, save, status, readStatus, section };
}

test("editing a capture keyword clears its old preview and does not run again until asked", async t => {
  const { section, keyword, preview, results, status, save } = captureComposer();
  const page = await feedPage(t, [section]);
  const run = async (contains: string) => {
    await page.click(preview);
    const request = page.underWay("POST", "/out-rules/preview");
    assert.deepEqual(request.body, { source_id: "source-1", contains });
    await finish(request, { samples: [{ item_id: "a", title: "Release", input: "Release", matched: contains === "Release" }] });
    assert.equal(results.hidden, false);
    assert.equal(status.hidden, false);
  };
  keyword.value = "Release";
  await run(keyword.value);
  page.edit(keyword, "Bug");
  assert.equal(results.hidden, true);
  assert.equal(status.hidden, true);
  assert.equal(page.sent.length, 1);
  await run(keyword.value);
  await page.click(save);
  await page.reply("/out-rules", {});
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
  await page.returnToSource();
  await page.click(save);
  assert.equal(page.sent.length, 1, "an in-flight keyword save still belongs to this source");
  name.value = "Second draft";
  page.edit(keyword, "  New  words ");
  page.edit(treatment, "inbox");
  await finish(first, {});
  assert.deepEqual([name.value, keyword.value, treatment.value], ["Second draft", "  New  words ", "inbox"]);
  const restored = captureComposer();
  page.remount([restored.section]);
  assert.deepEqual([restored.name.value, restored.keyword.value, restored.treatment.value], ["Second draft", "  New  words ", "inbox"]);
  assert.equal(page.sent.length, 1);
  await page.click(save);
  const next = page.underWay("POST", "/out-rules");
  const { request_id, ...submitted } = next.body as { request_id: string };
  assert.ok(request_id && request_id !== (first.body as { request_id: string }).request_id);
  assert.deepEqual(submitted, { name: "Second draft", contains: "New  words", source_id: "source-1", admission: "inbox", judgment: null });
  await finish(next, new Error("Lost receipt"));
  await page.click(save);
  const retry = page.underWay("POST", "/out-rules");
  assert.deepEqual(retry.body, next.body);
  await finish(retry, {});
  assert.equal(keyword.value, "");
});

/** Authoring replies can arrive late or get lost after the real rule service has committed. */
async function naturalRulePage(t: TestContext, { delay, hold = "B", locale }: { delay?: "get" | "update" | "preview" | "ask" | "validate"; hold?: string; locale?: string } = {}) {
  const editor = captureComposer(), pending = Promise.withResolvers<void>();
  const updates: string[] = [], created: string[] = [], asked: JudgmentQuestion[] = [], trials: unknown[] = [];
  // Let the initial preview finish its own version checks. Hold the next lookup of that preview.
  const afterPreview = delay === "get";
  if (afterPreview) delay = undefined;
  const home = mkdtempSync(join(tmpdir(), "feed-rule-preview-"));
  const service = createFunctionsService({ home, provider: createJudgmentProvider({ available: () => true, ask: async request => {
    const [key] = Object.keys(request.questions);
    asked.push(request.questions[key!]!);
    if (delay === "ask" && asked.at(-1)!.instructions === hold) await pending.promise;
    return { model: "local-fixture", answers: { [key!]: { holds: request.state === "one" } } };
  } }) });
  t.after(() => { service.close(); rmSync(home, { recursive: true, force: true }); });
  const actions = new ActionService(undefined, {
    pluginPermits: (caller, _action, provider) => caller.project_id === PERSONAL_SPACE_PROJECT_ID && provider.provider_id === "system.functions",
  });
  t.after(actions.registerProvider(functionsActionProvider({ read: run => run(service), run: run => run(service), modelAvailable: () => true, holdEdit: () => () => true,
    checkSave: async (_before, next) => {
      if (delay === "validate" && next.instructions === hold) { delay = undefined; await pending.promise; }
      return {};
    },
  })));
  const page = await feedPage(t, [editor.section], async (ref, input) => {
    const { function: record } = await actions.invoke({ actor_id: FEED_PLUGIN_ID, project_id: PERSONAL_SPACE_PROJECT_ID, audience: "plugin",
      principal: { kind: "plugin", plugin_uuid: FEED_PLUGIN_ID }, permissions: ["functions:manage", "functions:invoke"] },
      ref, structuredClone(input)) as { function: JudgmentRuleRecord };
    if (ref.capability_id === "functions.authoring.create") created.push(record.function_key);
    if (ref.capability_id === "functions.authoring.update") updates.push(record.instructions);
    if (delay && ref.capability_id === "functions.authoring." + delay && record.instructions === hold) {
      delay = undefined;
      await pending.promise;
    }
    return { function: record };
  }, locale, request => {
    if (request.url !== "/out-rules/preview-judgment") return;
    const { judgment, item_id } = request.body as { judgment: ActionReference; item_id: string };
    trials.push(request.body);
    service.invoke(judgment.capability_id.slice("functions.rule.".length), item_id, { record_history: false, signal: request.signal }).then(async result => {
      if (delay === "preview" && asked.at(-1)?.instructions === hold) { delay = undefined; await pending.promise; }
      request.answer(result);
    }).catch(request.refuse);
  });
  const edit = (value: string) => page.edit(editor.description, value);
  const tryRule = async (value: string, inputs = ["one"]) => {
    await page.click(editor.natural);
    edit(value);
    await page.click(editor.preview);
    await page.reply("/out-rules/preview", { samples: inputs.map(input => ({ item_id: input, title: input, input })) });
    if (afterPreview && value === hold) {
      assert.equal(editor.results.hidden, false);
      delay = "get";
    }
  };
  const submitted = () => {
    const request = page.underWay("POST", "/out-rules");
    const { name, judgment } = request.body as { name: string; judgment: { capability_id: string } };
    const key = judgment.capability_id.slice("functions.rule.".length);
    return { request, name, key, instructions: () => service.getByKey(key)?.instructions };
  };
  const saveRule = async () => { await page.click(editor.save); return submitted(); };
  const previews = () => asked.map(question => question.instructions);
  return { ...editor, page, pending, edit, tryRule, saveRule, submitted, service, asked, previews, trials, created, updates };
}

for (const locale of ["zh", "en", "ja"]) {
  test("the natural rule asks only about the match shown in preview and keeps the chosen treatment in " + locale, async t => {
    const { page, service, asked, tryRule, saveRule, results, treatment } = await naturalRulePage(t, { locale });
    const instructions = "Keep all  routine notices\n  including duplicates.";
    treatment.value = "inbox";
    await tryRule(instructions, ["one", "two"]);
    assert.ok(!page.checked.includes("functions.authoring.preview"), "P2-11: preview does not require a nonexistent action");
    const labels = results.querySelectorAll("[data-match]");
    assert.deepEqual(labels.map(row => row.dataset.match), ["true", "false"]);
    const expected = { type: "holds", instructions, yes: labels[0]!.textContent, no: labels[1]!.textContent };
    assert.deepEqual(asked, [expected, expected]);
    const { request } = await saveRule(), [saved] = service.list();
    const { request_id, ...submitted } = request.body as { request_id: string };
    assert.ok(request_id);
    assert.deepEqual(submitted, { source_id: "source-1", name: instructions, admission: "inbox", contains: "",
      judgment: { capability_id: "functions.rule." + saved!.function_key, provider_id: "system.functions" } });
    await finish(request, {});
    assert.deepEqual((await service.invoke(saved!.function_key, "one")).suggested_behavior_ids, ["inbox.admit"]);
    assert.deepEqual((await service.invoke(saved!.function_key, "two")).suggested_behavior_ids, ["feed.open"]);
    assert.deepEqual(asked, [expected, expected, expected, expected]);
  });
}

test("rebuilding a deleted judgment retries the pressed description, never the next draft", async t => {
  const original = "First\n  rule", later = "Second\n  rule";
  const { page, pending, edit, saveRule, updates, created, description, service, natural, save } = await naturalRulePage(t, { delay: "update", hold: original });
  await page.click(natural);
  edit(original);
  await page.click(save);
  assert.deepEqual(updates, [original]);
  await page.returnToSource();
  edit(later);
  service.delete(service.list()[0]!.id);
  pending.reject(Object.assign(new Error("Gone"), { code: "functions.not_found" }));
  await settle();
  assert.deepEqual(updates, [original, original]);
  const first = page.underWay("POST", "/out-rules");
  assert.equal((first.body as { name: string }).name, original);
  await finish(first, {});
  assert.equal(description.value, later);
  const restored = captureComposer();
  page.remount([restored.section]);
  assert.equal(restored.description.value, later);
  assert.equal(page.sent.length, 1);
  const next = await saveRule();
  assert.deepEqual(updates, [original, original, later]);
  assert.notEqual(created[2], created[1], "the new draft must not update the judgment used by the enabled rule");
  assert.equal(created.length, 3);
  assert.equal(next.instructions(), later);
  await finish(next.request, {});
});

async function previewedRule(t: TestContext, delay?: "update" | "preview") {
  const editor = await naturalRulePage(t, { delay });
  await editor.tryRule("A");
  assert.equal(editor.results.hidden, false);
  assert.deepEqual(editor.previews(), ["A"]);
  return editor;
}

for (const delay of ["update", "preview"] as const) for (const receipt of ["late", "lost"]) {
  test("a " + receipt + " Feed " + delay + " reply cannot bind the next save to the wrong instructions", async t => {
    const { page, pending, edit, tryRule, saveRule, service, results, previews } = await previewedRule(t, delay);
    await tryRule("B");
    assert.ok(service.list().some(rule => rule.instructions === "B"), "the update took effect before its reply");
    if (receipt === "late") {
      await page.returnToSource();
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
    assert.deepEqual(previews(), requested, "saving does not call the model again");
    await tryRule("C");
    assert.deepEqual(previews(), [...requested, "C"]);
    assert.equal(enabled.instructions(), "A", "another preview cannot update the enabled judgment");
  });
}

for (const [delay, preview, value, change = "edit"] of [
  [undefined, false, "A", "rename"], [undefined, false, "A"], [undefined, true, "A"], ["get", false, "A"], ["get", true, "B"], ["validate", true, "B"], ["update", false, "B"],
] as const) test("an external " + change + " " + (delay ? "during " + delay : "before lookup") + " survives " + (preview ? "previewing " : "saving ") + value, async t => {
  const { page, pending, save, submitted, saveRule, service, tryRule, previews, edit } = await naturalRulePage(t, { delay, hold: delay === "get" ? "A" : "B" });
  await tryRule("A");
  const { id } = service.list()[0]!;
  const external = () => service.update(id, change === "rename" ? { function_key: "returns" } : { instructions: "External" });
  if (!delay) external();
  if (preview) await tryRule(value);
  else { edit(value); await page.click(save); }
  if (delay) { external(); pending.resolve(); await settle(); }
  const enabled = preview ? await saveRule() : submitted();
  assert.equal(enabled.instructions(), value);
  if (change === "rename") {
    assert.equal(service.get(id).function_key, "returns");
    assert.notEqual(enabled.key, "returns");
    assert.equal(service.get(id).instructions, "A");
    assert.equal(service.list().length, 2, "an edit in Settings owns the renamed rule");
  } else assert.equal(service.get(id).instructions, "External");
  assert.deepEqual(previews(), preview ? ["A", value] : ["A"]);
  await finish(enabled.request, {});
});

test("a direct enable cannot bind a judgment edited before its update reply arrived", async t => {
  const { page, natural, edit, save, pending, service, submitted } = await naturalRulePage(t, { delay: "update", hold: "A" });
  await page.click(natural);
  edit("A");
  await page.click(save);
  const { id } = service.list()[0]!;
  service.update(id, { instructions: "External" });
  pending.resolve(); await settle();
  const enabled = submitted();
  assert.equal(enabled.instructions(), "A");
  assert.equal(service.get(id).instructions, "External");
  await finish(enabled.request, {});
});

test("leaving during the judgment lookup stops a preview before changing the rule", async t => {
  const { tryRule, pending, page, previews, service } = await naturalRulePage(t, { delay: "get", hold: "A" });
  await tryRule("A");
  await tryRule("B");
  await page.moveOn();
  pending.resolve();
  await settle();
  assert.deepEqual(service.list().map(rule => rule.instructions), ["A"]);
  assert.deepEqual(previews(), ["A"]);
});

for (const [change, delay] of [["edit", "ask"], ["delete", "ask"], ["edit", "preview"]] as const) test(
  "a judgment " + change + (delay === "ask" ? " during the model call" : " after the first result was sent") + " stops the batch without another model call", async t => {
  const { page, tryRule, service, description, results, pending, previews, trials, status } = await naturalRulePage(t, { delay });
  await tryRule("B", ["one", "two"]);
  const { id, function_key, last_preview } = service.list()[0]!;
  assert.equal(last_preview, null, "trying a subscription does not choose a saved example");
  if (change === "edit") service.update(id, { instructions: "External" });
  else service.delete(id);
  pending.resolve();
  await settle();
  assert.deepEqual(previews(), ["B"]);
  assert.deepEqual(trials, [{ judgment: { provider_id: "system.functions", capability_id: "functions.rule." + function_key }, item_id: "one" }]);
  assert.equal(page.sent.length, 2, "one list and one trial, no second model request");
  assert.equal(results.hidden, true);
  assert.equal(status.hidden, false);
  assert.equal(description.value, "B");
  if (change === "edit") {
    assert.equal(service.get(id).last_preview, null);
    await tryRule("B");
    assert.deepEqual(previews(), ["B", "B"]);
    assert.equal(results.hidden, false);
    assert.equal(service.get(id).instructions, "External");
  }
});

for (const state of ["enabled", "missing", "disabled", "edited"]) test("a lost enable reply checks the original judgment and rule: " + state, async t => {
  const { page, save, saveRule, service, description, previews, status } = await previewedRule(t);
  const { request } = await saveRule();
  const { judgment } = request.body as { judgment: ActionReference };
  await page.returnToSource();
  await page.click(save);
  assert.equal(page.sent.at(-1) === request, true, "no second submission during an in-flight enable");
  await finish(request, new Error("Lost reply"));
  await page.returnToSource();
  await page.click(save);
  const lookup = "/out-rules?request_id=" + (request.body as { request_id: string }).request_id;
  await page.reply(lookup, new Error("Offline"), "GET");
  assert.equal(description.value, "A");
  if (state === "edited") service.update(service.list()[0]!.id, { instructions: "External" });
  await page.click(save);
  const rule = { enabled: state !== "disabled", name: "A", admission: "suggest", match: { source_id: "source-1" }, judgment };
  await page.reply(lookup, { rules: state === "missing" ? [] : [rule] }, "GET");
  if (state === "missing") {
    const retry = page.underWay("POST", "/out-rules");
    assert.deepEqual(retry.body, request.body);
    await finish(retry, {});
  }
  const committed = state === "enabled" || state === "missing";
  assert.deepEqual(page.sent.filter(req => req.url === "/out-rules" || req.url === lookup).map(req => req.method), ["POST", "GET", "GET", ...state === "missing" ? ["POST"] : []]);
  assert.deepEqual(service.list().map(fn => fn.instructions), [state === "edited" ? "External" : "A"]);
  assert.deepEqual(previews(), ["A"]);
  assert.equal(description.value, committed ? "" : "A");
  assert.equal(status.hidden, committed);
  assert.equal(page.toasts.includes("feed.rule-authoring.rule-enabled-new-updated-messages"), committed);
});

test("a missing Feed save reply cannot make a new preview change the enabled judgment", async t => {
  const { saveRule, service, tryRule, previews } = await previewedRule(t);
  const enabled = await saveRule();
  assert.equal(service.list().length, 1, "saving reuses the confirmed preview");
  assert.equal(enabled.instructions(), "A");
  await finish(enabled.request, new Error("Lost reply"));
  await tryRule("C");
  assert.deepEqual(previews(), ["A", "C"]);
  assert.equal(enabled.instructions(), "A");
});

test("switching judgments clears the preview without another call, and a saved selection cannot be resubmitted on a failed read", async t => {
  const { section, preview, status, results, save, readStatus } = captureComposer();
  const composer = preview.parentNode!;
  const existing = new Node("button", { "data-feed-rule-mode": "existing" });
  const refs = ["one", "two"].map(capability_id => JSON.stringify({ provider_id: "provider", capability_id }));
  const select = new SelectNode({ "data-feed-out-rule-function-key": "" }, refs, refs[0]!);
  composer.append(existing, select);
  const page = await feedPage(t, [section]);
  await page.click(existing);
  // The page keeps the currently selected option while refreshing the catalog.
  page.underWay("GET", "/out-rules/judgments");
  await page.click(preview);
  await page.reply("/out-rules/preview", { samples: [{ item_id: "a", title: "Entry", input: "Entry", matched: true }] });
  const judge = page.underWay("POST", "/out-rules/preview-judgment");
  assert.deepEqual(judge.body, { judgment: JSON.parse(refs[0]!), item_id: "a" });
  await finish(judge, { status: "ok", suggested_behavior_ids: [] });
  assert.equal(results.hidden, false);
  const sent = page.sent.length;
  page.edit(select, refs[1]!);
  assert.equal(status.hidden, true);
  assert.equal(results.hidden, true);
  assert.equal(page.sent.length, sent);
  await page.click(save);
  const request = page.underWay("POST", "/out-rules");
  assert.deepEqual((request.body as { judgment: unknown }).judgment, JSON.parse(refs[1]!));
  page.reads.failures = 2;
  await finish(request, {});
  assert.equal(select.value, "");
  assert.deepEqual(page.toasts, ["feed.rule-authoring.rule-enabled-new-updated-messages"]);
  assert.ok(readStatus.textContent.includes("offline"));
  await page.click(save);
  assert.equal(page.sent.length, sent + 1);
  for (const attempt of [1, 2]) {
    await page.retryList(readStatus);
    assert.equal(readStatus.hidden, attempt === 2);
  }
  section.hidden = true;
  await page.moveOn();
});

test("preview and enable use the person's condition alone and reuse one rule", async t => {
  const { natural, preview, save, results, section, description } = captureComposer();
  const instructions = "收集所有退款申请\n  包括已经办完的", calls: [string, unknown][] = [];
  let key = "refunds";
  const page = await feedPage(t, [section], async ({ capability_id }, body) => {
    calls.push([capability_id, structuredClone(body)]);
    return { function: { id: "r1", function_key: key, updated_at: "v1", name: instructions, instructions } };
  });
  await page.click(natural); page.edit(description, instructions);
  await page.click(preview);
  await page.reply("/out-rules/preview", { samples: [{ item_id: "a", title: "已退款", input: "退款申请已办完" }] });
  const trial = page.underWay("POST", "/out-rules/preview-judgment");
  const judgment = { capability_id: "functions.rule.refunds", provider_id: "system.functions" };
  assert.deepEqual(trial.body, { item_id: "a", judgment });
  await finish(trial, { status: "ok", suggested_behavior_ids: ["inbox.admit"] });
  assert.equal(results.querySelector("[data-match]")?.dataset.match, "true");
  key = "returns"; // The provider now resolves the same revision under a different key.
  await page.click(save);
  assert.deepEqual((page.underWay("POST", "/out-rules").body as { judgment: unknown }).judgment, { ...judgment, capability_id: "functions.rule.returns" });
  assert.equal(calls[0]?.[0], "functions.authoring.create");
  assert.deepEqual(calls[1], ["functions.authoring.update", { id: "r1", reuse_preview_at: "v1", patch: {
    name: instructions, instructions, use_id: "feed.capture", use_owner: shippedPagePack("feed", "zh").owner,
    criteria: { true_description: "feed.rule-authoring.matches", false_description: "feed.rule-authoring.does-not-match" },
    subject_kinds: ["feed_item"], option_map: { true: "inbox.admit", false: "feed.open" },
  } }]);
  assert.deepEqual(calls.slice(2), Array(4).fill(["functions.authoring.get", { id: "r1" }]));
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
  await finish(first, { feed_items: messages, next_cursor: "page-2" });
  const batch = page.underWay("POST", "/out-rules/evaluate");
  assert.deepEqual(batch.body, { item_ids: messages.map(message => message.item_id) });
  await finish(batch, {});
  const second = page.sent.at(-1)!;
  assert.match(second.url, /cursor=page-2/);
  assert.deepEqual(filter(second.url), filter(first.url));
  await finish(second, { feed_items: [{ item_id: "b" }], next_cursor: null });
  const last = page.underWay("POST", "/out-rules/evaluate");
  assert.deepEqual(last.body, { item_ids: ["b"] });
  await finish(last, {});
  assert.deepEqual(page.toasts, ["feed.rule-authoring.existing-messages-processed"]);
});

function accountSettings(disabled = false) {
  const slot = JSON.stringify({ slot_id: "github", record_key: "source-2" });
  const picker = new Node("button", { "data-feed-account-picker": "" });
  const region = new Node("div", { "data-plugin-record-slot": slot }, [disabled ? picker : new Node("p", { "data-feed-connection-status": "" })]);
  if (disabled) region.dataset.feedSourceDisabled = "";
  const status = new Node("p", { "data-source-action-status": "" });
  return { picker, region, status, area: new Node("div", { "data-source-settings": "source-2" }, [region, status]) };
}

for (const move of [true, false]) test("the first pull after connecting reports its result after " + (move ? "leaving" : "a failed read"), async t => {
  const { region, status, area } = accountSettings();
  const form = new FormNode("form", { "data-feed-add-account": "github" }, [new Node("button", { type: "submit" }), new Node("input", { "data-feed-account-name": "" })]);
  const dialog = new Node("section", { "data-feed-sources-dialog": "" }, [new Node("section", { "data-feed-task-config": "source-2" }, [area])]);
  const page = await feedPage(t, [form, dialog]);
  await page.submit(form);
  await page.reply("/sources/accounts", { source: { source_id: "source-2" } });
  page.need.resolve({ status: "connected" });
  await settle();
  const pull = page.underWay("POST", "/sources/source-2/sync");
  if (move) await page.moveOn("source-1"); else page.reads.failures = 1;
  assert.equal(pull.signal?.aborted ?? false, false);
  await finish(pull, { created: 3, deduped: 0 });
  assert.deepEqual(page.toasts, ['feed.sources.pull-complete-created-new-deduped-deduplicated {"created":3,"deduped":0}']);
  if (!move) {
    assert.ok(region.querySelector("[data-feed-connection-need]"));
    await page.retryList(status);
  }
  assert.deepEqual(page.sent.map(s => s.url), ["/sources/accounts", "/sources/source-2/sync"]);
});

test("opening a source names its tab without changing the title or mistaking a message for a source", async t => {
  const page = await feedPage(t, []), bridge = itemTabs(FEED_PLUGIN_ID);
  const record = page.host.recordSelected;
  page.host.recordSelected = (...args) => { record(...args); bridge.recordSelected(...args); };
  const atLimit = "🧭".repeat(UI_ITEM_TITLE_LIMIT / 2);
  for (const [itemId, name, label] of [
    ["source-1", atLimit, atLimit], ["source-2", atLimit + "路", words("feed.ui.source")],
    ["source-1", "News", "News"], ["source-2", "River notes", "River notes"],
  ] as const) {
    const title = page.root.querySelector(`[data-feed-task="${itemId}"] strong`)!;
    title.textContent = name;
    await page.open(itemId);
    assert.equal(page.root.dataset.selectedSource, itemId);
    assert.equal(title.textContent, name);
    assert.deepEqual(bridge.selected.at(-1), [itemId, label]);
  }
  assert.deepEqual(bridge.selected, page.named);
  assert.equal(page.named.length, 4);
  await page.open("feeditem-1");
  assert.equal(page.root.dataset.selectedSource, "all");
  assert.equal(page.named.length, 4);
});

test("the latest Saved or status choice controls the list through a failure, retry and reopening", async t => {
  const first = listControls(), page = await feedPage(t, [first.list]);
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
  const second = listControls();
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
  ["settings", "feed.sources.source-settings-saved"],
] as const) test("a source receipt survives a failed read and retry only reads the list: " + action, async t => {
  const { area, save, status } = sourceSettings();
  const settings = action === "settings", button = settings ? save : sourceAction(action);
  if (!settings) area.append(button);
  const page = await feedPage(t, [area]);
  await page.click(button);
  if (settings) await page.reply("/sources/source-1", {}, "PATCH");
  page.reads.failures = 2;
  if (settings) await page.reply("/sources/source-1/schedule", {}, "PUT");
  else await page.reply("/sources/source-1/" + action, { created: 1, recovered: 1 });
  assert.equal(page.sent.length, settings ? 2 : 1);
  assert.equal(page.toasts.length, 1);
  if (settings) assert.deepEqual(page.toasts, [receipt]);
  else assert.ok(page.toasts[0]?.startsWith(receipt));
  assert.equal(status.hidden, false);
  assert.ok(status.textContent.includes("offline"));
  for (const attempt of [1, 2]) {
    await page.retryList(status);
    assert.equal(area.querySelector("[data-source-config-field]")?.value, "Release notes");
    assert.equal(status.hidden, attempt === 2);
  }
});

test("a failed source read after choosing an account does not ask for another connection", async t => {
  const { picker, status, area } = accountSettings(true);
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
  await page.retryList(status);
  assert.equal(choices, 1);
  assert.deepEqual(page.sent, []);
});

for (const history of ["retain_history", "delete_local_history"]) test("source removal confirmation and read recovery: " + history, async t => {
  const remove = new Node("button", { "data-source-delete": history, "data-source-id": "source-1" });
  const area = new Node("div", { "data-source-settings": "source-1" }, [new Node("p", { "data-source-action-status": "" }), remove]);
  const { error, retry } = listError();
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
  await finish(deletion, {});
  assert.deepEqual(page.toasts, [local ? "feed.journal.deleted-with-history" : "feed.sources.source-deleted-history-kept"]);
  assert.equal(error.hidden, false);
  await page.click(retry);
  assert.equal(error.hidden, true);
  assert.equal(asked, local ? 2 : 0);
  assert.equal(page.sent.length, 1);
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
