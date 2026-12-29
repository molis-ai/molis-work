import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserBundle } from "./fixtures/workbench-browser-module.js";

class Part {
  nodeType = 1;
  dataset: Record<string, string> = {};
  textContent = "";
  events: Record<string, (event: unknown) => void> = {};
  children: Part[] = [];
  parent?: Part;
  attributes = new Map<string, string>();
  contains(child: Part) { return this.children.includes(child); }
  closest() { return this; }
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  getAttribute(key: string) { return this.attributes.get(key) ?? null; }
  removeAttribute(key: string) { this.attributes.delete(key); }
  querySelectorAll() { return this.children; }
  querySelector(key: string) {
    return key === "[data-stage-materials-passages]"
      ? this.children.find(part => part.getAttribute("data-stage-materials-passages") !== null) : null;
  }
  addEventListener(key: string, fn: (event: unknown) => void) { this.events[key] = fn; }
  append(...nodes: Part[]) { for (const node of nodes) node.parent = this; this.children.push(...nodes); }
  replaceChildren(...nodes: Part[]) { this.children = []; this.append(...nodes); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(part => part !== this); }
  focus() {}
  scrollIntoView() {}
  insertAdjacentHTML() {}
}

async function open(text: string, locale = "en", next?: string) {
  const packs = [shippedPagePack("workbench", locale)];
  const body = new Part(), tools = new Part();
  const subject = { kind: "workspace_file", id: "folder:notes.txt" };
  const fixed = { subject, pin: { mode: "snapshot", version: { version_uuid: "the-quote" } } };
  const saved = Promise.withResolvers<void>();
  const captures: { start: number; end: number; cursor?: string }[] = [], delivered: { title: string; ref: unknown }[] = [];
  let selection: unknown = null;
  const { materialsReader } = runInNewContext(
    pageTextScriptForPacks(locale, packs) + "\n" + browserBundle("browser/materials/reader"), {
      getSelection: () => selection,
      document: {
        documentElement: {}, createElement: () => new Part(),
        createRange() {
          let prefix = "";
          return { setStart() {}, setEnd(node: Part, at: number) { prefix = node.textContent.slice(0, at); }, toString: () => prefix };
        },
      },
    },
  ) as { materialsReader(options: unknown): { open(data: unknown): Promise<boolean> } };
  const reader = materialsReader({
    name: "stage-materials", body, tools, held: new Part(), problem: new Part(), esc: (s: string) => s,
    take: (item: typeof delivered[number]) => delivered.push(item),
    async post(path: string, args: typeof captures[number]) {
      if (path === "/api/materials/read") {
        const first = !args.cursor;
        return {
          text: first ? text : next, read_revision: "size:2500000",
          window: first ? { start: 0, cursor: "first", next_cursor: "second" } : { start: text.length, cursor: "second", next_cursor: null },
        };
      }
      assert.equal(path, "/api/materials/capture");
      captures.push(args);
      await saved.promise;
      return { ref: fixed };
    },
  });
  const file = { subject, title: "notes.txt", encoding: "utf8", media_type: "text/plain",
    revision: next ? "size:2500000" : "whole", data: next ? "placeholder" : text };
  await reader.open({ file, isCurrent: () => true });
  return {
    captures, fixed, delivered, saved, tools, words: pageTextForPacks(locale, packs),
    select(startOffset: number, endOffset: number, index = 0) {
      const block = body.children[index];
      selection = { anchorNode: block, focusNode: block, isCollapsed: false,
        getRangeAt: () => ({ startContainer: block, endContainer: block, startOffset, endOffset }) };
    },
    press(value: string) {
      const target = new Part();
      target.setAttribute("data-stage-materials", value);
      tools.events.click({ target });
    },
  };
}

for (const choice of ["selection", "keyboard"]) test("only the chosen passage is handed over via " + choice, async () => {
  const text = "Plans\n\nSouth and North";
  const view = await open(text);
  view.press("quote");
  const box = view.tools.children[0];
  assert.deepEqual(box.children.map(row => row.textContent), ["Plans", "South and North"]);
  view.press("add");
  assert.equal(view.delivered.length, 0);
  if (choice === "selection") {
    view.select(text.indexOf("North"), text.length);
    view.press("quote");
  } else {
    for (const key of ["ArrowDown", "Enter"]) box.events.keydown({ key, preventDefault() {} });
  }
  view.press("add");
  assert.equal(view.delivered.length, 0);
  assert.equal(view.captures.length, 1);
  const { start, end } = view.captures[0];
  assert.equal(text.slice(start, end), choice === "selection" ? "North" : "South and North");
  view.saved.resolve();
  await setImmediate();
  view.press("add");
  assert.deepEqual(view.delivered.map(item => item.ref), [view.fixed]);
  assert.equal(view.tools.children.length, 0);
});

for (const locale of ["zh", "en", "ja"]) {
  test("a full CRLF belongs to the selected line in " + locale, async () => {
    const text = "First\r\nSecond\r\nThird";
    const start = text.indexOf("Second"), end = text.indexOf("Third");
    const view = await open(text, locale);
    view.saved.resolve();
    for (const limit of [end, end + 1]) {
      view.select(start, limit);
      view.press("quote");
      await setImmediate();
      view.press("add");
      const line = limit === end ? view.words("workbench.env.line", { n: 2 }) : view.words("workbench.materials-reader.lines-b", { a: 2, b: 3 });
      assert.ok(view.delivered.at(-1)!.title.endsWith(line));
      assert.equal(view.captures.at(-1)!.start, start);
      assert.equal(view.captures.at(-1)!.end, limit);
    }
  });

  test("excerpts count characters but retain absolute UTF-16 offsets in " + locale, async () => {
    const first = "🪁 starts here ", second = "A🪁Z";
    const view = await open(first, locale, second);
    view.press("next");
    await setImmediate();
    view.saved.resolve();
    for (const [index, start, end, n] of [[1, 1, 3, 1], [0, 0, 4, 3]]) {
      view.select(start, end, index);
      view.press("quote");
      await setImmediate();
      view.press("add");
      const captured = view.captures.at(-1)!;
      assert.equal(captured.cursor, index ? "second" : "first");
      assert.equal((first + second).slice(captured.start, captured.end), index ? "🪁" : "🪁 s");
      assert.ok(view.delivered.at(-1)!.title.endsWith(view.words("workbench.materials-reader.excerpt", { n })));
    }
  });
}
