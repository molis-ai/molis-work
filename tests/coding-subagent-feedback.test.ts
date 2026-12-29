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
  contains(node: Node) { return this.querySelectorAll(node.tag).includes(node); }
}

function view() {
  let current = "s";
  const store = new Map<string, string>(), region = new Node("section");
  class Field extends Node {
    focus() { document.activeElement = this; }
    setSelectionRange() {}
  }
  const document = { documentElement: {}, activeElement: null as Node | null, createElement: (tag: string) => tag === "textarea" ? new Field(tag) : new Node(tag) };
  const ctx = createContext({
    document, HTMLTextAreaElement: Field, location: { pathname: "/coding" },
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
  return { edit, show, button, field, reply, posts, rework, store, region, messages, document };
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
