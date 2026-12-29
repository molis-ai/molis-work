import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";
import { codingModule } from "./coding-piece.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

class Node extends EventTarget {
  constructor(readonly tag: string) { super(); }
  children: Node[] = [];
  parent?: Node;
  open = false; disabled = false; checked = false; textContent = ""; value = ""; className = ""; type = ""; title = "";
  dataset = {}; style = { setProperty() {} };
  append(...nodes: Node[]) { this.children.push(...nodes); for (const node of nodes) node.parent = this; }
  replaceChildren(...nodes: Node[]) { this.children = []; this.append(...nodes); }
  after(node: Node) { this.parent!.append(node); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); }
  querySelectorAll(selector: string): Node[] {
    return this.children.flatMap(child => [
      ...(child.tag === selector || "." + child.className === selector || selector === "[type=submit]" && child.type === "submit" ? [child] : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0]; }
  setAttribute() {}
  focus() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatchEvent(new Event("close")); }
  click() { if (!this.disabled) this.dispatchEvent(new Event("click")); }
  typeIn(value: string) { assert.ok(!this.disabled); this.value = value; this.dispatchEvent(new Event("input")); }
}

function page(locale: string) {
  let card: Node | undefined, current = "session";
  const messages: unknown[] = [];
  const document = { documentElement: {}, querySelector: () => card, createElement: (tag: string) => new Node(tag) };
  const store = new Map<string, string>();
  const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  const ctx = createContext({ document, window: {}, sessionStorage, location: { pathname: "/coding" }, CSS: { escape: (s: string) => s } });
  const packs = ["workbench", "coding"].map(prefix => shippedPagePack(prefix, locale));
  runInContext(pageTextScriptForPacks(locale, packs), ctx);
  const words = pageTextForPacks(locale, packs);
  const lifetime = { alive: true, listen: (node: Node, type: string, fn: EventListener) => node.addEventListener(type, fn) };
  const run = { phase: "running", ref: { run_id: "run" } };
  const node = { id: "step-1", state: "running", reports: [{ note: "Work in progress" }] };
  const board = { taskboard_id: "board", plan: 1, version: 4, nodes: [node] };
  const entry = { run_id: "run", revision: 2, board, plan: { content: { title: "Plan", steps: [{ title: "Step A", acceptance: "Check the result" }] } } };
  const ports = { lifetime, translate: words, current: () => current, status: (message: unknown) => messages.push(message) };
  return { ctx, words, messages, run, entry, ports, switchTo: (id: string) => { current = id; }, show: (view: Node) => { card = view; } };
}

const plan = codingModule("plan-progress");
function progress(locale = "zh") {
  const { ctx, words, messages, ports, run, entry, show, switchTo } = page(locale);
  const changes: unknown[] = [], reply = Promise.withResolvers<{ told: boolean }>();
  const client = runInContext(plan, ctx).planProgress({ ...ports, now: () => ({}), word: (value: string) => value, tasks: () => undefined,
    change: async (change: unknown) => { changes.push(structuredClone(change)); return reply.promise; },
    refresh: async () => { entry.board.version++; show(client.render(run, entry, true, true)); },
  });
  const card: Node = client.render(run, entry, true, true);
  show(card);
  const edit = (key: string) => {
    card.querySelectorAll("button").find(button => button.title === words(key))!.click();
    return card.querySelector("form")!.querySelectorAll("input");
  };
  const fields = edit("coding.board.progress-edit");
  fields[0]!.typeIn("45");
  fields[1]!.typeIn("Initial basis");
  const submit = () => card.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  submit();
  return { card, reply, changes, fields, messages, edit, submit, words, switchTo };
}

for (const locale of ["zh", "en", "ja"]) test("Coding B5: the step keeps later input, including a return to identical text — " + locale, async () => {
  const { card, reply, changes, fields, messages, submit, words } = progress(locale);
  submit();
  fields[1]!.typeIn("Later basis");
  if (locale === "ja") fields[1]!.typeIn("Initial basis");
  reply.resolve({ told: false });
  await setImmediate();
  assert.deepEqual(changes, [{ kind: "progress", node: "plan-1.step-1", progress: 0.45, basis: "Initial basis" }]);
  assert.equal(card.querySelector("form")?.querySelectorAll("input")[1], fields[1]);
  assert.equal(fields[1]!.value, locale === "ja" ? "Initial basis" : "Later basis");
  assert.deepEqual(messages, [words("common.board.saved") + " " + words("common.board.newer")]);
  submit();
  await setImmediate();
  assert.equal(changes.length, 2);
  assert.equal(card.querySelector("form"), undefined);
});

test("Coding B5: a late progress result keeps the newly opened estimate and needs another deliberate submit", async () => {
  const { reply, card, edit, changes, submit, messages, words } = progress();
  const next = edit("coding.board.estimate");
  next[0]!.typeIn("3");
  next[1]!.typeIn("The remaining case");
  reply.resolve({ told: true });
  await setImmediate();
  assert.deepEqual(messages, [words("common.board.told")]);
  assert.equal(card.querySelector("form")?.querySelectorAll("input")[1], next[1]);
  assert.equal(changes.length, 1);
  assert.equal(card.querySelector("[type=submit]")?.disabled, false);
  submit();
  await setImmediate();
  assert.deepEqual(changes[1], { kind: "estimate", node: "plan-1.step-1", story_points: 3, reason: "The remaining case" });
});

test("Coding B5: a failed change keeps the current words, an old session's status stays there", async () => {
  const failed = progress();
  failed.fields[1]!.typeIn("Different reason");
  failed.reply.reject(new Error("offline"));
  await setImmediate();
  assert.equal(failed.card.querySelector("form")?.querySelectorAll("input")[1]?.value, "Different reason");
  assert.equal(failed.card.querySelector("[type=submit]")?.disabled, false);
  assert.equal(failed.messages.length, 1);
  const left = progress();
  left.switchTo("other");
  left.reply.resolve({ told: true });
  await setImmediate();
  assert.deepEqual(left.messages, []);
});

const steps = codingModule("steps");

async function report(locale = "zh", unknown = false) {
  const { ctx, ports, words, run, entry } = page(locale);
  run.phase = "completed";
  const node = { ...entry.board.nodes[0]!, state: "succeeded", unknown_outcome: unknown };
  const board = { ...entry.board, nodes: [node] };
  const slots = new Map<string, Node>();
  const q = (selector: string) => {
    if (!slots.has(selector)) slots.set(selector, new Node(selector));
    return slots.get(selector)!;
  };
  const slot = (name: string) => q("[data-coding-step-" + name + "]");
  const posts: object[] = [];
  const verdict = { status: "needs-work", notes: "Earlier reason", revision: 1, taskboard_id: board.taskboard_id, board_version: board.version };
  const client = runInContext(steps, ctx).stepReports({ ...ports, q, refresh: async () => {},
    api: async (path: string, method: string, body: { action: string; notes: string }) => {
      if (method === "POST") {
        assert.equal(path, "/sessions/session/runs/run/steps/step-1");
        posts.push(structuredClone(body));
        verdict.status = body.action;
        verdict.notes = body.notes;
        return { verdict };
      }
      assert.equal(path, "/sessions/session");
      return { runs: [run], round_plans: [{ ...entry, board, verdicts: { "step-1": { ...verdict } } }] };
    } });
  const open = () => client.open("session", "run", "step-1");
  const reload = async () => { slot("refresh").click(); await setImmediate(); };
  await open();
  return { slot, posts, verdict, open, reload, words, node };
}

for (const action of ["accept", "reject"]) test("Coding B6: clearing an earlier reason survives rereading and reopening before " + action, async () => {
  const { slot, open, reload, posts } = await report();
  const notes = slot("notes");
  assert.equal(notes.value, "Earlier reason");
  notes.typeIn("");
  await reload();
  assert.equal(notes.value, "");
  slot("close").click();
  await open();
  assert.equal(notes.value, "");
  slot(action).click();
  await setImmediate();
  assert.deepEqual(posts, [{ action: action === "accept" ? "accepted" : "needs-work", notes: "", taskboard_id: "board", board_version: 4 }]);
});

test("Coding B6: an untouched field follows the saved reason, an unsent draft stays put", async () => {
  const { slot, reload, open, verdict, posts } = await report();
  verdict.notes = "The updated reason";
  await reload();
  const notes = slot("notes");
  assert.equal(notes.value, verdict.notes);
  notes.typeIn("A newer thought");
  verdict.notes = "A later reply";
  await reload();
  assert.equal(notes.value, "A newer thought");
  slot("reject").click();
  await setImmediate();
  slot("close").click();
  verdict.notes = "Reviewed in another window";
  await open();
  assert.equal(notes.value, verdict.notes);
  assert.deepEqual(posts, [{ action: "needs-work", notes: "A newer thought", taskboard_id: "board", board_version: 4 }]);
});

for (const locale of ["zh", "en", "ja"]) test("Coding B7: an unknown outcome waits for reconciliation before acceptance — " + locale, async () => {
  const { slot, node, words, reload, posts } = await report(locale, true);
  const state = () => slot("detail").querySelectorAll("p").map(node => node.textContent);
  assert.ok(state().includes(words("coding.board.state.unknown-outcome")));
  assert.ok(!state().includes(words("coding.step.state.succeeded")));
  assert.ok(slot("accept").disabled);
  assert.ok(!slot("reject").disabled);
  slot("accept").click();
  assert.equal(posts.length, 0);
  node.unknown_outcome = false;
  await reload();
  assert.ok(state().includes(words("coding.step.state.succeeded")));
  assert.ok(!slot("accept").disabled);
  slot("accept").click();
  await setImmediate();
  assert.deepEqual(posts, [{ action: "accepted", notes: "Earlier reason", taskboard_id: "board", board_version: 4 }]);
});

const plans = codingModule("plans");

function planEditor(locale = "zh") {
  const { ctx, ports, words, messages, switchTo } = page(locale);
  Object.assign(ctx, { HTMLTextAreaElement: class {}, structuredClone,
    molisWorkRequest: { show(node: Node, _error: unknown, text: string) { node.textContent = text; } } });
  const slots = new Map<string, Node>();
  const q = (selector: string) => {
    if (!slots.has(selector)) slots.set(selector, new Node(selector));
    return slots.get(selector)!;
  };
  const slot = (name: string) => q("[data-coding-plan" + (name ? "-" + name : "") + "]");
  const content = { title: "Plan A", steps: [
    { title: "Read", acceptance: "Listed", story_points: 4, estimate_source: "agent" },
    { title: "Draft", acceptance: "Ready" },
  ], blockers: "", change_reason: "" };
  const draft = { revision: 1, content, confirmed: null, source: { task: "Task", run_id: "run" } };
  const posts: { path: string; method: string; content: typeof content }[] = [];
  const reply = Promise.withResolvers<void>();
  const client = runInContext(plans, ctx).plansClient({ ...ports, q,
    api: async (path: string, method: string, body: { content: typeof content }) => {
      posts.push({ path, method, ...structuredClone(body) });
      if (posts.length === 1) await reply.promise;
      return { plan: { ...draft, revision: posts.length + 1, content: body.content } };
    },
  });
  const load = (id: string, title: string, revision = 1) => {
    switchTo(id);
    client.update(id, { ...draft, content: { ...content, title }, revision }, [], revision);
  };
  const open = () => {
    slot("").querySelectorAll("button").find(button => button.textContent === words("coding.plan.view-adjust"))!.click();
    assert.ok(slot("dialog").open);
  };
  const input = (label: string, index = 0) => slot("fields").querySelectorAll("label")
    .filter(node => node.querySelector("span")?.textContent === words(label))[index]!.querySelector("input")!;
  const type = (node: Node, text: string) => {
    node.typeIn(text);
    slot("form").dispatchEvent(new Event("input")); // EventTarget in this fixture has no parent bubbling.
  };
  const submit = () => slot("form").dispatchEvent(new Event("submit", { cancelable: true }));
  load("session", content.title);
  open();
  return { slot, words, messages, posts, reply, load, open, input, type, submit, client };
}

test("Coding B11: incomplete waits, estimates and reasons survive reopening and still have to be corrected to submit", async () => {
  const { slot, words, posts, reply, open, input, type, submit } = planEditor();
  const after = () => input("coding.plan.after-field", 1), points = () => input("coding.plan.points-field", 1);
  const reason = () => input("coding.plan.points-reason-field", 1);
  type(after(), "1, x");
  type(points(), "2x");
  type(reason(), "  keep both  spaces  ");
  slot("close").click();
  open();
  assert.deepEqual([after().value, points().value, reason().value], ["1, x", "2x", "  keep both  spaces  "]);
  submit();
  assert.equal(slot("error").textContent, words("coding.server.plan-after", { step: 2 }));
  type(after(), "1");
  submit();
  assert.equal(slot("error").textContent, words("coding.server.plan-story-points"));
  assert.equal(posts.length, 0);
  type(points(), "3");
  submit();
  reply.resolve();
  await setImmediate();
  assert.deepEqual(posts, [{ path: "/sessions/session/plan", method: "POST", content: { title: "Plan A", steps: [
    { title: "Read", acceptance: "Listed", story_points: 4, estimate_source: "agent" },
    { title: "Draft", acceptance: "Ready", after: [1], story_points: 3, estimate_source: "human", estimate_reason: "keep both  spaces" },
  ], blockers: "", change_reason: "" } }]);
  assert.equal(slot("dialog").open, false);
});

test("Coding B11: keep the reason before the points and the checkbox apart from the unfinished waits until deliberately discarded", () => {
  const { slot, words, posts, load, open, input, type } = planEditor();
  type(input("coding.plan.points-reason-field", 1), "Two paths");
  type(input("coding.plan.after-field", 1), "1, ");
  const check = input("coding.plan.no-wait", 1);
  check.checked = true;
  check.dispatchEvent(new Event("change"));
  load("other", "Another session");
  open();
  assert.equal(input("coding.plan.points-reason-field", 1).value, "");
  slot("close").click();
  load("session", "Another revision", 2);
  open();
  assert.equal(input("coding.plan.after-field", 1).disabled, true);
  assert.equal(input("coding.plan.after-field", 1).value, "1, ");
  assert.equal(input("coding.plan.points-reason-field", 1).value, "Two paths");
  assert.equal(slot("error").textContent, words("coding.plan.newer"));
  slot("close").click();
  open();
  slot("fields").querySelectorAll("button").find(button => button.textContent === words("coding.plan.discard", { revision: 2 }))!.click();
  assert.equal(input("coding.plan.title-field").value, "Another revision");
  assert.equal(input("coding.plan.points-reason-field", 1).value, "");
  slot("close").click();
  load("session", "Fresh", 3);
  open();
  assert.equal(input("coding.plan.title-field").value, "Fresh");
  assert.equal(slot("error").textContent, "");
  assert.equal(posts.length, 0);
});
