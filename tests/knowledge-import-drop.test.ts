import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserBundle } from "./fixtures/workbench-browser-module.js";

class Element {
  dataset = {};
  textContent = "";
  className = "";
  classList = { add: (name: string) => { this.className = name; } };
  disabled = false;
  children: Element[] = [];
  events: Record<string, (event?: unknown) => void> = {};
  constructor(readonly fragment = false) {}
  setAttribute() {}
  removeAttribute() {}
  close() {}
  addEventListener(name: string, fn: (event?: unknown) => void) { this.events[name] = fn; }
  click() { this.events.click?.(); }
  append(...nodes: Element[]) { this.children.push(...nodes); }
  insertBefore(node: Element, before: Element | null) {
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, ...(node.fragment ? node.children : [node]));
  }
  replaceChildren(...nodes: Element[]) { this.children = nodes.flatMap(node => node.fragment ? node.children : [node]); }
  querySelector(key: string): Element | null { return key === "small" ? this.children[1] : null; }
  querySelectorAll() { return []; }
}

const file = (name: string, text = name) => ({
  name, isFile: true, file: (read: (f: File) => void) => read(new File([text], name)),
});
const unreadable = { name: "B.txt", isFile: true, file: (_read: unknown, fail: () => void) => fail() };

function fixture(locale = "en", wait?: Promise<void>) {
  const packs = [shippedPagePack("workbench", locale)];
  const fields = new Map<string, Element>();
  const at = (name: string) => {
    if (!fields.has(name)) fields.set(name, new Element());
    return fields.get(name)!;
  };
  const field = (name: string) => at("[data-knowledge-import-" + name + "]");
  const dialog = field("dialog"), list = field("picked"), submit = field("submit");
  dialog.querySelector = key => key === "input[name=kind]:checked" ? null : at(key);
  const sent: string[] = [];
  const { bindKnowledgeImport } = runInNewContext(
    pageTextScriptForPacks(locale, packs) + "\n" + browserBundle("browser/knowledge/picker"), {
      window: {}, TextDecoder, TextEncoder,
      document: { body: { dataset: {} }, documentElement: {}, createElement: () => new Element(), createDocumentFragment: () => new Element(true) },
      molisWorkRequest: Object.assign(async (path: string, { body }: { body: { content: string } }) => {
        assert.equal(path, "/api/artifacts/import");
        sent.push(body.content);
        if (sent.length === 1) await wait;
        return { warnings: [], reused: false };
      }, { text: (error: Error) => error.message }),
    },
  ) as { bindKnowledgeImport(root: unknown): void };
  bindKnowledgeImport({ querySelector: at });
  const rows = (failed: boolean) => list.children.filter(row => (row.className === "is-failed") === failed);
  return {
    sent, submit, status: field("status"), words: pageTextForPacks(locale, packs),
    names: () => rows(false).map(row => row.children[0].textContent),
    errors: () => rows(true).map(row => row.children.map(cell => cell.textContent)),
    pending: () => list.children.filter(row => !row.className).map(row => row.children[0].textContent),
    done: () => list.children.filter(row => row.className === "is-done").map(row => row.children[0].textContent),
    async drop(...entries: (object | null)[]) {
      const items = entries.map(entry => ({ kind: "file", webkitGetAsEntry: () => {
        if (entry instanceof Error) throw entry;
        return entry;
      } }));
      field("drop").events.drop({ preventDefault() {}, dataTransfer: { types: ["Files"], items } });
      await setImmediate();
    },
    cancel() { at("footer [data-knowledge-import-close]").click(); },
    save() {
      assert.equal(submit.disabled, false);
      const done = Promise.withResolvers<void>();
      at("[data-side-files-action=refresh]").events.click = () => done.resolve();
      submit.click();
      return done.promise;
    },
  };
}

for (const locale of ["zh", "en", "ja"]) test("a failed file leaves its siblings selectable in " + locale, async () => {
  const view = fixture(locale);
  await view.drop(file("old.txt"));
  await view.drop(file("A.txt"), unreadable, file("C.txt"), file(".hidden"));
  assert.deepEqual(view.names(), ["old.txt", "A.txt", "C.txt"]);
  assert.deepEqual(view.errors(), [["B.txt", view.words("workbench.import.drop-unreadable")]]);
  assert.ok(view.status.textContent.includes(view.words("workbench.import.count-count-chosen", { count: 3 })));
  assert.ok(view.status.textContent.includes(view.words("workbench.import.drop-incomplete")));
  assert.equal(view.sent.length, 0);
  await view.save();
  assert.deepEqual(view.sent, ["old.txt", "A.txt", "C.txt"]);
  assert.equal(view.submit.disabled, true);
  assert.equal(view.errors().length, 1);
  await view.drop(file("B.txt", "first"), file("B.txt", "second"));
  assert.equal(view.errors().length, 0);
  await view.save();
  assert.deepEqual(view.sent, ["old.txt", "A.txt", "C.txt", "first", "second"]);
});

test("a folder read that stops partway retains already read children and later roots", async () => {
  const view = fixture();
  let batch = 0;
  const folder = {
    isDirectory: true, name: "June", createReader: () => ({
      readEntries(next: (items: object[]) => void, fail: () => void) {
        if (batch++ === 0) next([file("A.txt"), unreadable]);
        else fail();
      },
    }),
  };
  await view.drop(folder, file("C.txt"));
  assert.deepEqual(view.names(), ["June/A.txt", "C.txt"]);
  assert.deepEqual(view.errors().map(row => row[0]), ["June/B.txt", "June/"]);
  await view.save();
  assert.deepEqual(view.sent, ["A.txt", "C.txt"]);
});

test("an unavailable drop entry is identified even when the browser supplies no path", async () => {
  const view = fixture();
  await view.drop(file("A.txt"), null, new Error("unavailable"), file("D.txt"));
  assert.deepEqual(view.names(), ["A.txt", "D.txt"]);
  assert.deepEqual(view.errors().map(row => row[0]), [2, 3].map(n => view.words("workbench.import.dropped-item", { n })));
  await view.save();
  assert.deepEqual(view.sent, ["A.txt", "D.txt"]);
});

test("an unreadable selection can't be imported and cancel ignores late files and errors", async () => {
  const view = fixture();
  await view.drop(unreadable);
  assert.equal(view.errors().length, 1);
  assert.equal(view.submit.disabled, true);
  let resume!: () => void;
  const late = { name: "late.txt", isFile: true, file(read: (f: File) => void) { resume = () => read(new File(["late"], this.name)); } };
  await view.drop(late, unreadable);
  view.cancel();
  await view.drop(file("new.txt"));
  resume();
  await setImmediate();
  assert.deepEqual(view.names(), ["new.txt"]);
  assert.equal(view.errors().length, 0);
  await view.save();
  assert.deepEqual(view.sent, ["new.txt"]);
});

test("an older drop finishing late cannot clear another drop's unreadable entries", async () => {
  const view = fixture();
  let resume!: () => void;
  const first = { name: "A.txt", isFile: true, file(read: (f: File) => void) { resume = () => read(new File(["first"], this.name)); } };
  await view.drop(first);
  await view.drop(unreadable, file("C.txt"));
  resume();
  await setImmediate();
  assert.deepEqual(view.errors().map(row => row[0]), ["B.txt"]);
  assert.deepEqual(view.names(), ["C.txt", "A.txt"]);
  assert.equal(view.sent.length, 0);
});

test("dropping files during import leaves the active result in place and only queues readable files", async () => {
  const hold = Promise.withResolvers<void>();
  const view = fixture("en", hold.promise);
  await view.drop(file("old.txt"));
  const saving = view.save();
  await view.drop(unreadable, file("new.txt"));
  assert.deepEqual(view.names(), ["old.txt"]);
  hold.resolve();
  await saving;
  assert.deepEqual(view.sent, ["old.txt"]);
  assert.deepEqual(view.done(), ["old.txt"]);
  assert.deepEqual(view.pending(), ["new.txt"]);
  assert.deepEqual(view.errors().map(row => row[0]), ["B.txt"]);
  assert.ok(view.status.textContent.includes(view.words("workbench.import.drop-incomplete")));
  await view.save();
  assert.deepEqual(view.sent, ["old.txt", "new.txt"]);
});

test("a stopped batch still shows the untouched selection and new same-name files before the next press", async () => {
  const hold = Promise.withResolvers<void>();
  const view = fixture("zh", hold.promise);
  await view.drop(file("one.txt"), file("two.txt"));
  const saving = view.save();
  await setImmediate();
  assert.deepEqual(view.sent, ["one.txt"]);
  await view.drop(file("new.txt", "added 1"), unreadable, file("new.txt", "added 2"));
  view.cancel();
  hold.resolve();
  await saving;
  assert.deepEqual(view.done(), ["one.txt"]);
  assert.deepEqual(view.pending(), ["two.txt", "new.txt", "new.txt"]);
  assert.deepEqual(view.errors().map(row => row[0]), ["B.txt"]);
  assert.deepEqual(view.sent, ["one.txt"]);
  await view.save();
  assert.deepEqual(view.sent, ["one.txt", "two.txt", "added 1", "added 2"]);
});

test("a refused file keeps its own error while the later selection is shown, then retries after the new file", async () => {
  const hold = Promise.withResolvers<void>();
  const view = fixture("ja", hold.promise);
  await view.drop(file("one.txt"), file("two.txt"));
  const saving = view.save();
  await view.drop(file("next.txt"));
  hold.reject(new Error("offline"));
  await saving;
  assert.deepEqual(view.sent, ["one.txt", "two.txt"]);
  assert.deepEqual(view.done(), ["two.txt"]);
  assert.deepEqual(view.errors(), [["one.txt", "offline"]]);
  assert.deepEqual(view.pending(), ["next.txt"]);
  await view.save();
  assert.deepEqual(view.sent, ["one.txt", "two.txt", "next.txt", "one.txt"]);
  assert.deepEqual(view.errors(), []);
});
