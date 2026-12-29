import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { codingModule } from "./coding-piece.js";
import { chinesePagePacks, pageTextForPacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";

const code = codingModule("subagents");
const packs = chinesePagePacks("coding"), translate = pageTextForPacks("zh", packs);
const child = { state: "completed", role_id: "worker", role_name: "Worker", task: "Review", subagent_id: "c" };

// Exercise the real redraw and listeners, including replacing a focused feedback field during an outstanding request.
class Node extends EventTarget {
  constructor(readonly tag: string) { super(); }
  children: Node[] = [];
  dataset: Record<string, string> = {};
  classList = { add() {} };
  open = false; hidden = false; disabled = false; readOnly = false; textContent = ""; value = "";
  append(...children: Node[]) { this.children.push(...children); }
  prepend(text: string) { this.textContent = text + this.textContent; }
  replaceChildren(...children: Node[]) { this.children = children; }
  querySelectorAll(selector: string): Node[] {
    return this.children.flatMap(node => [
      ...(node.tag === selector || selector === "details[open]" && node.tag === "details" && node.open ? [node] : []),
      ...node.querySelectorAll(selector),
    ]);
  }
  contains(node: Node | null) { return !!node && this.querySelectorAll(node.tag).includes(node); }
  querySelector() { return null; }
  toggleAttribute() {}
  attributes = new Map<string, string>();
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute() {}
  focus() {}
  after(node: Node) { this.next = node; }
  next?: Node;
  select() {}
  remove() {}
}

function view() {
  let current = "s";
  const store = new Map<string, string>(), region = new Node("section");
  class Field extends Node {
    override focus() { document.activeElement = this; }
    setSelectionRange() {}
  }
  const document = Object.assign(new EventTarget(), { documentElement: {}, activeElement: null as Node | null, createElement: (tag: string) => tag === "textarea" ? new Field(tag) : new Node(tag) });
  const ctx = createContext({
    document, window: {}, HTMLTextAreaElement: Field, location: { pathname: "/coding" },
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
  });
  runInContext(pageTextScriptForPacks("zh", packs), ctx);
  const factory = runInContext(code, ctx).subagentGroups as (ports: object) => { update(id: string, groups: object[]): void };
  const posts: { path: string; body: { action: string; notes: string } }[] = [], rework: string[] = [], messages: unknown[] = [];
  const reply = Promise.withResolvers<void>();
  const lifetime = { alive: true, listen: (node: Node, type: string, fn: EventListener) => node.addEventListener(type, fn) };
  const panel = factory({
    lifetime, q: () => region, current: () => current, translate, roleName: () => child.role_name, status: (value: unknown) => messages.push(value),
    api: async (path: string, method: string, body: typeof posts[number]["body"]) => {
      assert.equal(method, "POST");
      posts.push({ path, body });
      await reply.promise;
    },
    prepareRework: async (_id: string, _run: string, _child: unknown, notes: string) => { rework.push(notes); },
    refresh: async () => show(current, "r", { verdict: { status: posts[0]!.body.action, notes: posts[0]!.body.notes } }),
  });
  function show(id = "s", run = "r", extra = {}) {
    current = id;
    panel.update(id, [{ run_id: run, children: [{ ...child, ...extra }] }]);
  }
  show();
  region.children.at(-1)!.open = true;
  const field = () => region.querySelectorAll("textarea")[0] as Field;
  const edit = (text: string) => {
    const box = field();
    assert.ok(!box.disabled && !box.readOnly);
    box.focus();
    box.value = text;
    box.dispatchEvent(new Event("input"));
  };
  const button = (key = "coding.sub.accept") => region.querySelectorAll("button").find(node => node.textContent === translate(key))!;
  return { edit, show, button, field, reply, posts, rework, store, region, messages, document, panel, ctx, lifetime,
    select(id: string) { current = id; }, current: () => current };
}

for (const action of ["accepted", "needs-work"]) {
  test(action + " only acknowledges the words submitted, through a redraw and another edit", async () => {
    const page = view();
    page.edit("A");
    page.button(action === "accepted" ? "coding.sub.accept" : "coding.sub.rework").dispatchEvent(new Event("click"));
    assert.ok(page.button().disabled && page.button("coding.sub.rework").disabled);
    page.edit(" A updated!\n原文 ");
    page.show("s", "r", { task: "Updated assignment" });
    assert.equal(page.document.activeElement, page.field());
    assert.equal(page.field().value, " A updated!\n原文 ");
    page.reply.resolve();
    await setImmediate();
    assert.deepEqual(page.posts.map(({ path, body }) => [path, body.action, body.notes]), [["/sessions/s/runs/r/subagents/c", action, "A"]]);
    assert.deepEqual(page.rework, action === "accepted" ? [] : ["A"]);
    assert.equal(page.field().value, " A updated!\n原文 ");
    assert.ok(page.region.children.at(-1)!.open && !page.button().disabled);
    page.button().dispatchEvent(new Event("click"));
    await setImmediate();
    assert.equal(page.posts[1]!.body.notes, " A updated!\n原文 ");
    assert.equal(page.field().value, "");
    assert.equal(page.store.size, 0);
  });
}

test("editing back to the submitted words is still a new draft", async () => {
  const page = view();
  page.edit("A");
  page.button().dispatchEvent(new Event("click"));
  page.edit("B");
  page.edit("A");
  page.reply.resolve();
  await setImmediate();
  assert.equal(page.field().value, "A");
});

test("a lost reply leaves the draft and re-enables the decision even if a refresh shows acceptance", async () => {
  const page = view();
  page.edit("A");
  page.button().dispatchEvent(new Event("click"));
  page.reply.reject(new Error("lost"));
  await setImmediate();
  assert.equal(page.posts.length, 1);
  assert.equal(page.field().value, "A");
  assert.equal(page.button().disabled, false);
  page.edit("B");
  assert.equal(page.field().value, "B");
});

test("the same child id on a different run or session owns its own pending state and draft", async () => {
  const page = view();
  page.edit("A");
  page.button().dispatchEvent(new Event("click"));
  page.edit("after submit");
  page.show("s", "other");
  assert.equal(page.field().value, "");
  assert.equal(page.button().disabled, false);
  page.edit("other run");
  page.show("next");
  assert.equal(page.field().value, "");
  assert.equal(page.button().disabled, false);
  page.edit("next session");
  page.reply.resolve();
  await setImmediate();
  assert.equal(page.field().value, "next session");
  assert.equal(page.messages.length, 0);
  page.show("s", "other");
  assert.equal(page.field().value, "other run");
  page.show();
  assert.equal(page.field().value, "after submit");
  assert.equal(page.button().disabled, false);
});

// Keep the real select → first read → open results path. Hold only the page request, before any new session data arrives.
const selection = codingModule("main/select"), reader = codingModule("main/read"), clicks = codingModule("main/click");
function switching() {
  const page = view(), { ctx, panel, lifetime } = page;
  const reads: string[] = [], commands: string[] = [], failures: unknown[] = [], block = Promise.withResolvers<object>();
  const command = Promise.withResolvers<object>(), earlier = Promise.withResolvers<object>();
  ctx.molisWorkRequest = Object.assign((url: string, options: { method: string }) => {
    if (options.method === "POST") { commands.push(url); return command.promise; }
    reads.push(url);
    return url.startsWith("/sessions/s?") ? earlier.promise : block.promise;
  }, { show: (_place: unknown, error: unknown) => failures.push(error) });
  const { openCodingItem } = runInContext(selection, ctx);
  const { renderQueued, readCurrent } = runInContext(reader, ctx);
  const { onClick } = runInContext(clicks, ctx);
  const nodes = new Map([["[data-coding-subagents]", page.region]]);
  const q = (selector: string) => {
    if (!nodes.has(selector)) nodes.set(selector, new Node("div"));
    return nodes.get(selector)!;
  };
  const noop = () => {};
  const s = {
    generation: 1, itemTicket: 0, state: { sessions: [{ session_id: "s", title: "Original" }, { session_id: "next", title: "Next title" }] }, sessionOnShow: true, drawn: "s", follow: { state: "following" }, offsets: new Map(),
    get current() { return page.current(); }, set current(id: string) { page.select(id); },
    choiceDialogs: [], freshRuns: new Set(), freshSentText: new Set(), records: [],
    lastData: { session: { session_id: "s" } }, read: { id: "s", title: "Old" }, windowRuns: [],
    subagentGroups: [{ run_id: "r", children: [child, { ...child, subagent_id: "running", state: "running" }] }],
  };
  const scope = {
    s, q, root: new Node("body"), lifetime, turns: new Node("div"),
    host: { messages: { send: noop }, projectId: () => "p", pluginRoute: (url: string) => url, showNetwork: noop },
    refs: {
      subagents: panel, changeReview: { active: () => false, close: noop }, drawHome: noop, composerModels: { controls: noop },
      draft: { flush: async () => {}, release: noop, choicesAsOf: noop, owns: () => false },
      mail: { reset: noop }, citations: { leave: noop }, historyFolds: { reset: noop }, subtaskRecord: { show: noop },
      plans: { update: noop }, stepReports: { sync: noop },
    },
  };
  renderQueued(scope, "s", null);
  q("[data-coding-result]").textContent = "old run details";
  q("[data-coding-changed-list]").append(new Node("button"));
  const queued = q("[data-coding-queued]"), stop = queued.querySelectorAll("button")[0]!;
  assert.equal(stop.textContent, translate("coding.queued.stop-subtasks"));
  const start = (id: string): Promise<void> => openCodingItem(scope, id);
  const results = async () => {
    const button = { closest: () => button, matches: (selector: string) => selector === "[data-coding-results-open]", dataset: {} };
    await onClick(scope, { target: button });
    assert.equal(scope.root.dataset.codingResults, "true");
  };
  return { ...page, scope, onClick, s, start, results, q, reads, failures, commands, block, command, queued, stop, earlier,
    refresh: (): Promise<string> => readCurrent(scope) };
}

test("opening results while the new session loads or after it fails never offers the old decisions", async () => {
  const page = switching();
  const accept = page.button();
  page.edit("The old draft");
  const pending = page.start("next");
  if (!page.reads.length) await pending;
  assert.ok(page.reads[0]?.startsWith("/sessions/next?"));
  await page.results();
  assert.equal(page.region.querySelectorAll("button").length, 0);
  assert.equal(page.queued.querySelectorAll("button").length, 0);
  assert.equal(page.s.lastData, null);
  assert.equal(page.s.read, null);
  assert.notEqual(page.q("[data-coding-result]").textContent, "old run details");
  assert.equal(page.q("[data-coding-changed-list]").children.length, 0);
  accept.dispatchEvent(new Event("click"));
  page.stop.dispatchEvent(new Event("click"));
  assert.equal(page.posts.length, 0);
  assert.equal(page.commands.length, 0);
  page.block.reject(new Error("new session unavailable"));
  await pending;
  assert.ok(page.failures.length);
  assert.equal(page.region.querySelectorAll("button").length, 0);
  assert.equal(page.queued.querySelectorAll("button").length, 0);
  page.show("next");
  assert.equal(page.field().value, "");
  page.show();
  assert.equal(page.field().value, "The old draft");
  accept.dispatchEvent(new Event("click"));
  assert.equal(page.posts.length, 0, "a detached button does not come back to life when the session is visited again");
  page.button().dispatchEvent(new Event("click"));
  page.reply.resolve();
  await setImmediate();
  assert.equal(page.posts[0]!.body.notes, "The old draft");
});

test("a read already under way in the previous session cannot refill the panel", async () => {
  const page = switching(), refresh = page.refresh();
  assert.ok(page.reads[0]?.startsWith("/sessions/s?"));
  const pending = page.start("next");
  assert.ok(page.reads[1]?.startsWith("/sessions/next?"));
  page.earlier.resolve({ session: { session_id: "s" }, runs: [], subagents: [{ run_id: "r", children: [child] }] });
  assert.equal(await refresh, "gone");
  await page.results();
  assert.equal(page.s.read, null);
  assert.equal(page.region.querySelectorAll("button").length, 0);
  page.block.reject(new Error("new session unavailable"));
  await pending;
  assert.equal(page.region.querySelectorAll("button").length, 0);
});

test("the page cannot act for another session even before the old controls are detached", async () => {
  const page = switching();
  page.select("next");
  page.button().dispatchEvent(new Event("click"));
  page.stop.dispatchEvent(new Event("click"));
  assert.deepEqual(page.posts, []);
  assert.deepEqual(page.commands, []);
});

test("late rework and queue replies do not write into a newly selected session", async () => {
  const page = switching();
  page.edit("A");
  page.button("coding.sub.rework").dispatchEvent(new Event("click"));
  page.stop.dispatchEvent(new Event("click"));
  assert.deepEqual(page.commands, ["/sessions/s/queued"]);
  assert.equal(page.posts.length, 1);
  const pending = page.start("next");
  if (!page.reads.length) await pending;
  page.reply.resolve();
  page.command.resolve({});
  await setImmediate();
  assert.deepEqual(page.rework, []);
  assert.deepEqual(page.messages, []);
  assert.deepEqual(page.failures, []);
  assert.equal(page.q("[data-coding-status]").textContent, "");
  assert.equal(page.region.querySelectorAll("button").length, 0);
  page.block.reject(new Error("new session unavailable"));
  await pending;
});

const composer = codingModule("main/mount-submit");
function headerPage() {
  const page = switching(), { scope, ctx, q } = page;
  const { mountComposer } = runInContext(composer, ctx), { renderPriority } = runInContext(reader, ctx);
  Object.assign(scope, { input: new Node("textarea"), readText: translate });
  Object.assign(scope.host, { returns: { arrived: async () => null } });
  Object.assign(scope.s, { ports: { status() {} } });
  mountComposer(scope);
  const priority = q("[data-coding-priority]");
  renderPriority(scope, "s", false);
  const writes: { path: string; on: boolean; reply: PromiseWithResolvers<object> }[] = [];
  const ask = ctx.molisWorkRequest;
  ctx.molisWorkRequest = Object.assign((path: string, options: { method: string; body: { on: boolean } }) => {
    if (path === "/state") return Promise.reject(new Error("session list unavailable"));
    if (options.method !== "POST") return ask(path, options);
    const reply = Promise.withResolvers<object>();
    writes.push({ path, on: options.body.on, reply });
    return reply.promise;
  }, ask);
  const press = () => priority.dispatchEvent(new Event("click"));
  const loaded = (on: boolean) => renderPriority(scope, page.s.current, on);
  return { ...page, priority, press, loaded, writes };
}

test("the old priority command is unavailable while the next read is pending and after it fails", async () => {
  const page = headerPage(), pending = page.start("next");
  page.press();
  assert.equal(page.writes.length, 0);
  assert.ok(page.priority.disabled);
  page.block.reject(new Error("new session unavailable"));
  await pending;
  page.press();
  assert.equal(page.writes.length, 0);
  page.loaded(true);
  assert.ok(!page.priority.disabled);
  page.press();
  assert.deepEqual(page.writes.map(write => [write.path, write.on]), [["/sessions/next/priority", false]]);
  page.writes[0]!.reply.resolve({ priority: false, notified: [] });
  await setImmediate();
  assert.equal(page.priority.getAttribute("aria-checked"), "false");
  assert.ok(!page.priority.disabled);
});

for (const saved of [true, false]) {
  test("an old priority " + (saved ? "reply" : "error") + " cannot replace or unlock the new session's decision", async () => {
    const page = headerPage();
    page.press();
    page.press();
    assert.equal(page.writes.length, 1);
    const pending = page.start("next");
    page.loaded(false);
    assert.ok(!page.priority.disabled);
    page.press();
    assert.deepEqual(page.writes.map(write => write.path), ["/sessions/s/priority", "/sessions/next/priority"]);
    if (saved) page.writes[0]!.reply.resolve({ priority: true, notified: [], paths: [] });
    else page.writes[0]!.reply.reject(new Error("old write failed"));
    await setImmediate();
    assert.equal(page.priority.getAttribute("aria-checked"), "false");
    assert.ok(page.priority.disabled);
    assert.deepEqual(page.failures, []);
    assert.equal(page.q("[data-coding-status]").textContent, "");
    page.writes[1]!.reply.resolve({ priority: true, notified: [], paths: [] });
    await setImmediate();
    assert.equal(page.priority.getAttribute("aria-checked"), "true");
    assert.ok(!page.priority.disabled);
    page.block.reject(new Error("read unavailable"));
    await pending;
  });
}

test("returning before a priority write lands keeps that conversation busy until its reply", async () => {
  const page = headerPage();
  page.press();
  const pending = page.start("next");
  page.loaded(true);
  const back = page.start("s");
  page.loaded(false);
  assert.ok(page.priority.disabled);
  page.press();
  assert.equal(page.writes.length, 1);
  page.writes[0]!.reply.resolve({ priority: true, notified: [], paths: [] });
  await setImmediate();
  assert.equal(page.priority.getAttribute("aria-checked"), "true");
  assert.ok(!page.priority.disabled);
  page.earlier.reject(new Error("read unavailable"));
  page.block.reject(new Error("read unavailable"));
  await Promise.all([pending, back]);
});

test("a priority request with a lost reply checks the mark without repeating the notification", async () => {
  const page = headerPage();
  page.press();
  page.writes[0]!.reply.reject(new Error("reply lost"));
  await setImmediate();
  assert.equal(page.writes.length, 1);
  assert.equal(page.reads.length, 1);
  assert.ok(page.reads[0]?.startsWith("/sessions/s?"));
  page.earlier.reject(new Error("read unavailable"));
  await setImmediate();
  assert.equal(page.writes.length, 1);
});

function titles() {
  const page = headerPage(), { scope, ctx, onClick, q } = page;
  const changes: string[] = [], tabs: string[] = [], reply = Promise.withResolvers<object>();
  const ask = ctx.molisWorkRequest;
  ctx.molisWorkRequest = Object.assign((path: string, options: { method: string; body: { title: string } }) => {
    if (options.method !== "PATCH") return ask(path, options);
    changes.push(options.body.title);
    return reply.promise;
  }, ask);
  Object.assign(scope.host, { openItem: (_plugin: string, id: string, name: string) => tabs.push(id + ": " + name) });
  const title = q("[data-coding-title]"), status = q("[data-coding-status]");
  title.textContent = "Original";
  const button = q("[data-coding-rename]");
  Object.assign(button, { closest: () => button, matches: (selector: string) => selector === "[data-coding-rename]" });
  const editTitle = async () => {
    await onClick(scope, { target: button });
    return button.next!;
  };
  const rename = async () => {
    const input = await editTitle();
    input.value = "New title 🦊";
    input.dispatchEvent(new Event("blur"));
  };
  const saved = () => reply.resolve({ session: { session_id: "s", title: "New title 🦊", untitled: false } });
  return { ...page, changes, tabs, rename, title, status, editTitle, saved, failed: () => reply.reject(new Error("save failed")) };
}

test("a saved session name survives a failed list refresh and reopening the editor", async () => {
  const page = titles();
  page.edit("Unsent assessment");
  await page.rename();
  page.saved();
  await setImmediate();
  assert.deepEqual(page.changes, ["New title 🦊"]);
  assert.equal(page.failures.length, 1);
  assert.equal(page.title.textContent, "New title 🦊");
  assert.equal(page.s.read.title, "New title 🦊");
  assert.equal((await page.editTitle()).value, "New title 🦊");
  assert.equal(page.field().value, "Unsent assessment");
  assert.deepEqual(page.tabs, ["s: New title 🦊"]);
});

test("a failed name write restores the original name and reports the words that did not save", async () => {
  const page = titles();
  await page.rename();
  page.failed();
  await setImmediate();
  assert.deepEqual(page.changes, ["New title 🦊"]);
  assert.equal(page.title.textContent, "Original");
  assert.ok(page.status.textContent.includes("New title 🦊"));
  assert.equal((await page.editTitle()).value, "Original");
  assert.equal(page.tabs.length, 0);
});

test("a late save never relabels another session, even if its first read fails", async () => {
  const page = titles();
  await page.rename();
  const pending = page.start("next");
  assert.equal(page.title.textContent, "Next title");
  page.saved();
  await setImmediate();
  assert.equal(page.title.textContent, "Next title");
  assert.equal(page.tabs.length, 0);
  assert.equal(page.failures.length, 0);
  page.block.reject(new Error("new session unavailable"));
  await pending;
  assert.equal(page.title.textContent, "Next title");
});

function archivePage() {
  const page = headerPage(), { scope, ctx, onClick, q, s } = page;
  const writes: { archived: boolean; path: string; reply: PromiseWithResolvers<object> }[] = [];
  const actions: (() => void)[] = [];
  const state = Object.assign(s, { archived: { read: true, rows: [] as { session_id: string }[], loading: false, next_cursor: null } });
  const ask = ctx.molisWorkRequest;
  ctx.molisWorkRequest = Object.assign((path: string, options: { method: string; body: { archive: boolean } }) => {
    if (options.method !== "PATCH") return ask(path, options);
    const reply = Promise.withResolvers<object>();
    writes.push({ archived: options.body.archive, path, reply });
    return reply.promise;
  }, ask);
  Object.assign(scope.host, { showToast: (_message: string, options: { undo(): void }) => actions.push(options.undo) });
  const button = q("[data-coding-archive]");
  Object.assign(button, { closest: () => button, matches: (selector: string) => selector === "[data-coding-archive]" });
  const archive = (): Promise<void> => onClick(scope, { target: button });
  const complete = (index: number) => {
    const write = writes[index]!;
    write.reply.resolve({ session: { session_id: "s", title: "Original", state: "idle", archived: write.archived, updated_at: new Date().toISOString() } });
  };
  const lists = () => [state.state.sessions, state.archived.rows].map(rows => Array.from(rows, row => row.session_id));
  return { ...page, archive, actions, complete, writes, lists };
}

test("archive and undo keep the confirmed session list and the unsubmitted draft when both list refreshes fail", async () => {
  const page = archivePage();
  page.edit("Still deciding");
  const archiving = page.archive();
  page.complete(0);
  await archiving;
  assert.equal(page.failures.length, 1);
  assert.equal(page.actions.length, 1);
  assert.deepEqual(page.lists(), [["next"], ["s"]]);
  page.actions[0]!();
  page.actions[0]!();
  assert.deepEqual(page.writes.map(write => [write.path, write.archived]), [["/sessions/s", true], ["/sessions/s", false]]);
  page.complete(1);
  await setImmediate();
  assert.equal(page.failures.length, 2);
  assert.deepEqual(page.lists(), [["s", "next"], []]);
  page.show();
  assert.equal(page.field().value, "Still deciding");
});

test("a failed archive leaves the conversation in place and offers no undo", async () => {
  const page = archivePage();
  const saving = page.archive();
  page.writes[0]!.reply.reject(new Error("archive failed"));
  await saving;
  assert.equal(page.actions.length, 0);
  assert.deepEqual(page.lists(), [["s", "next"], []]);
  assert.equal(page.current(), "s");
});

test("a failed undo leaves the archived conversation available for a later restore", async () => {
  const page = archivePage(), archiving = page.archive();
  page.complete(0);
  await archiving;
  page.actions[0]!();
  page.writes[1]!.reply.reject(new Error("restore failed"));
  await setImmediate();
  assert.deepEqual(page.lists(), [["next"], ["s"]]);
  assert.equal(page.writes.length, 2);
});

test("an older list arriving after undo cannot remove the restored conversation", async () => {
  const page = archivePage(), old = Promise.withResolvers<object>();
  const ask = page.ctx.molisWorkRequest;
  let reads = 0;
  page.ctx.molisWorkRequest = Object.assign((path: string, options: object) => path === "/state" && !reads++ ? old.promise : ask(path, options), ask);
  Object.assign(page.s, { creating: true, configurations: new Map() });
  Object.assign(page.scope.turns, { hasAttribute: () => false });
  Object.assign(page.lifetime, { visible: true });
  Object.assign(page.scope.refs.composerModels, { fill() {} });
  const archiving = page.archive();
  page.complete(0);
  await setImmediate();
  assert.equal(reads, 1);
  page.actions[0]!();
  page.complete(1);
  await setImmediate();
  assert.deepEqual(page.lists(), [["s", "next"], []]);
  old.resolve({ sessions: [{ session_id: "next", title: "Next title" }], workspaces: [], models: [], runtimes: [] });
  await archiving;
  await setImmediate();
  assert.equal(reads, 2);
  assert.deepEqual(page.failures.map(error => (error as Error).message), ["session list unavailable"]);
  assert.deepEqual(page.lists(), [["s", "next"], []]);
  assert.equal(page.writes.length, 2);
});
