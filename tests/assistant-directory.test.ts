import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { assistantWorkFixture } from "./fixtures/assistant-browser-contract.js";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const noop = () => {};
class Element extends EventTarget {
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: Element[] = [];
  parentElement?: Element;
  isConnected = true;
  disabled = false;
  hidden = false;
  value = "";
  className = "";
  textContent = "";
  onclick?: () => void;
  oninput?: (event: { isComposing: boolean }) => void;
  constructor(readonly tag: string) { super(); }
  click() { if (!this.disabled) this.onclick?.(); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  append(...nodes: Element[]) { for (const node of nodes) this.insertBefore(node, null); }
  insertBefore(node: Element, before: Element | null) {
    node.remove();
    node.parentElement = this;
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node);
  }
  remove() {
    const siblings = this.parentElement?.children;
    if (siblings) siblings.splice(siblings.indexOf(this), 1);
    this.parentElement = undefined;
  }
  replaceChildren(...nodes: Element[]) { [...this.children].forEach(node => node.remove()); this.append(...nodes); }
  get firstElementChild() { return this.children[0]!; }
  get lastElementChild() { return this.children.at(-1)!; }
  get nextElementSibling(): Element | undefined { const siblings = this.parentElement!.children; return siblings[siblings.indexOf(this) + 1]; }
  querySelectorAll(selector: string) { return selector === "[data-conversation]" ? this.children.filter(n => n.dataset.conversation) : []; }
  querySelector() { return null; }
  matches() { return false; }
  focus() {}
}

function directory(locale = "zh") {
  const say = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
  const document = Object.assign(new EventTarget(), { createElement: (tag: string) => new Element(tag), querySelector: () => null });
  let timer: (() => Promise<void>) | undefined;
  const { conversationDirectory } = assistantModule("works", {
    window: { setTimeout(run: () => Promise<void>) { timer = run; return 1; } }, clearTimeout() { timer = undefined; },
    AbortController, document, HTMLElement: Element,
  });
  const work = { ...assistantWorkFixture, archived: true, title: "旅程预算" };
  const session = { curId: null, works: [], signal: new AbortController().signal, project: { id: work.scope.project_id } };
  const archivePage = { items: [work], next_cursor: null };
  const server = { history: Promise.resolve(archivePage), search: Promise.resolve<string[]>([]) };
  const api = async (path: string) => {
    if (path === "/works?archived=true") return server.history;
    if (path === "/works/search") return { items: await server.search, next_cursor: null };
    assert.fail(path);
  };
  const instance = conversationDirectory({
    session, api, host: {}, say, store: { get: noop }, scoped: (key: string) => key, glyph: () => new Element("span"),
    start: noop, select: noop, mark: noop, describe: noop, draft: noop, archive: noop, restored: noop, problem: noop, refresh: noop,
  });
  instance.paint();
  const nav: Element = instance.nav;
  const archive = nav.children.find(node => "archives" in node.dataset)!;
  const rows = nav.children.find(node => node.className === "conversation-list")!;
  const tools = nav.children.find(node => node.className === "conversation-tools")!;
  const input = tools.children.find(node => node.tag === "input")!;
  const search = (query: string) => {
    if (input.hidden) tools.lastElementChild.click();
    const pending = Promise.withResolvers<string[]>();
    server.search = pending.promise;
    input.value = query;
    input.oninput!({ isComposing: false });
    const done = timer!();
    return async (ids: string[]) => { pending.resolve(ids); await done; };
  };
  return { archive, rows, server, archivePage, say, search, id: work.work_id };
}

test("an older search cannot settle the next one or let it add rows to a third result", async () => {
  const { archive, rows, search, id } = directory();
  archive.click();
  await setImmediate();
  const first = search("火车"), second = search("飞机");
  await first([id]);
  assert.equal(rows.getAttribute("aria-busy"), "true");
  const third = search("轮船");
  await third([]);
  assert.notEqual(rows.getAttribute("aria-busy"), "true");
  await second([id]);
  assert.equal(rows.children.some(row => row.tag === "button"), false);
});

test("a late archive list cannot finish a newer load or reopen a closed list", async () => {
  const { archive, rows, server, archivePage, say } = directory();
  const first = Promise.withResolvers<typeof archivePage>(), second = Promise.withResolvers<typeof archivePage>();
  server.history = first.promise;
  archive.click();
  archive.click();
  server.history = second.promise;
  archive.click();
  first.resolve(archivePage);
  await setImmediate();
  assert.equal(rows.lastElementChild.textContent, say("workbench.assistant-workspace.loading"));
  archive.click();
  second.resolve(archivePage);
  await setImmediate();
  assert.equal(archive.getAttribute("aria-pressed"), "false");
  assert.equal(rows.lastElementChild.textContent, say("workbench.assistant-island.no-work-yet-send-message-start-first-one"));
});
