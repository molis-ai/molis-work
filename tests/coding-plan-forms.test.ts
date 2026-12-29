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
  disabled = false; textContent = ""; value = ""; className = ""; type = ""; title = "";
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
  click() { if (!this.disabled) this.dispatchEvent(new Event("click")); }
  typeIn(value: string) { assert.ok(!this.disabled); this.value = value; this.dispatchEvent(new Event("input")); }
}

function page(locale: string) {
  let card: Node | undefined, current = "session";
  const messages: unknown[] = [];
  const document = { documentElement: {}, querySelector: () => card, createElement: (tag: string) => new Node(tag) };
  const ctx = createContext({ document, window: {}, CSS: { escape: (s: string) => s } });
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
