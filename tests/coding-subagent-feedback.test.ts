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
  setAttribute() {}
  removeAttribute() {}
  focus() {}
}

function view() {
  let current = "s";
  const store = new Map<string, string>(), region = new Node("section");
  class Field extends Node {
    override focus() { document.activeElement = this; }
    setSelectionRange() {}
  }
  const document = { documentElement: {}, activeElement: null as Node | null, createElement: (tag: string) => tag === "textarea" ? new Field(tag) : new Node(tag) };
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
    generation: 1, itemTicket: 0, state: { sessions: [] }, sessionOnShow: true, drawn: "s", follow: { state: "following" }, offsets: new Map(),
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
  return { ...page, s, start, results, q, reads, failures, commands, block, command, queued, stop, earlier,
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
