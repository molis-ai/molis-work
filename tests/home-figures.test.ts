import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import type { HomeBlock, HomeLayout, SurfaceBlockRequest, SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const bundle = buildSync({
  stdin: {
    contents: 'export { mountHome } from "./project-home.js"; export { installLanguageText } from "./appearance-view.js";',
    resolveDir: fileURLToPath(new URL("../apps/workbench/src/browser", import.meta.url)), loader: "ts",
  },
  bundle: true, write: false, platform: "browser", format: "iife", globalName: "home",
}).outputFiles[0]!.text;

const figure = (value: number | null, choice = "rows"): SurfaceBlockResult => ({
  state: "ok", title: { literal: "Invoices" }, gives: "value", owner_prefix: "dataset", looks: ["figure"],
  answer: { as_of: "2026-12-27T08:00:00.000Z", value, choice, choices: [
    { id: "rows", label: { literal: "Rows" } }, { id: "column:cost", label: { literal: "Cost" } },
  ] },
});

// The real home controller and renderer. Capture the column handed to DOM reconciliation and deliver presses and changes on its controls.
async function page(t: TestContext, locale = "en") {
  const dataset = shippedPagePack("dataset", locale), words = shippedPagePack("workbench", locale);
  let column = "";
  class Node extends EventTarget {
    isConnected = true;
    get ownerDocument() { return doc; }
    children = [];
    dataset: Record<string, string> = {};
    classList = { toggle() {}, contains: () => false };
    querySelector(name: string): Node | null { return elements.get(name) ?? null; }
    querySelectorAll() { return []; }
    closest(name: string) { return name.includes("[data-home-control]") && this.dataset.homeControl ? this : null; }
    contains() { return false; }
    matches() { return false; }
    replaceChildren() {}
    send(event: string, target: Node) { this.dispatchEvent(Object.defineProperty(new Event(event), "target", { value: target })); }
  }
  class Select extends Node { value = ""; }
  class Observer { observe() {} disconnect() {} }
  const elements = new Map(["groups", "status", "margin", "peek", "peek-content"].map(name => ["[data-home-" + name + "]", new Node()]));
  const root = new Node(), location = new URL("http://localhost/projects/p/"), window = Object.assign(new EventTarget(), { location });
  const doc = Object.assign(new EventTarget(), {
    location, defaultView: window, documentElement: { lang: locale, dataset: {} }, body: new Node(), querySelector: () => null, querySelectorAll: () => [],
    createElement: (tag: string) => tag === "template" ? { content: new Node(), set innerHTML(html: string) { column = html; } } : new Node(),
  });
  const home = vm.runInNewContext(bundle + "\nhome", {
    window, document: doc, location, innerWidth: 1200, HTMLElement: Node, Element: Node, Node, HTMLInputElement: class {}, HTMLSelectElement: Select, HTMLTextAreaElement: class {},
    MutationObserver: Observer, IntersectionObserver: Observer, crypto, CustomEvent, AbortController, AbortSignal, DOMException, URL, URLSearchParams, TextEncoder, TextDecoder,
    CSS: { escape: (word: string) => word }, queueMicrotask, requestAnimationFrame: (run: () => void) => { queueMicrotask(run); return 1; }, setTimeout, clearTimeout, console,
  }) as {
    installLanguageText(locale: string, packs: readonly unknown[]): void;
    mountHome(port: object): { sync(): Promise<void>; dispose(): void };
  };
  home.installLanguageText(locale, [words, dataset]);
  const block: HomeBlock = { kind: "figure", id: "fig", plugin_id: dataset.owner, block_id: "figure", subject: { kind: "dataset", id: "invoices" }, choice: "rows" };
  let layout: HomeLayout = { blocks: [block] }, before = layout;
  const requests: string[] = [], saves: HomeLayout[] = [];
  const source = {
    save: async () => {},
    read: async (choice: string): Promise<SurfaceBlockResult> => choice === "rows" ? figure(31) : figure(728, choice),
  };
  const handle = home.mountHome({
    root, shown: () => true, projectKey: "p", words: async () => {}, offers: () => ({ refresh() {}, clear() {} }),
    read: async (_suffix: string, body: { available?: boolean; layout?: { change: string; layout: HomeLayout }; figures?: { id: string; block: SurfaceBlockRequest }[] }) => {
      if (body.available) return { blocks: [] };
      if (body.layout) {
        if (body.layout.change === "undo") [before, layout] = [layout, before];
        else {
          assert.equal(body.layout.change, "save");
          saves.push(body.layout.layout); await source.save(); before = layout; layout = body.layout.layout;
        }
        return { layout, can_undo: true };
      }
      if (body.figures) {
        const choice = body.figures[0]!.block.choice!;
        requests.push(choice);
        return { figures: { fig: await source.read(choice) } };
      }
      return { slot: { kind: "home" }, groups: [], corrections_revision: 0, layout: { layout, can_undo: true }, display: { owners: {}, rows: [] } };
    },
  });
  t.after(() => handle.dispose());
  const click = (homeControl: string) => {
    assert.ok(column.includes('data-home-control="' + homeControl + '"') || homeControl === "adjust", homeControl);
    const button = new Node(); button.dataset.homeControl = homeControl;
    root.send("click", button);
  };
  const choose = (value: string) => {
    assert.ok(column.includes('data-home-cell-variant="fig"'));
    const field = new Select(); field.value = value; field.dataset.homeCellVariant = "fig";
    elements.get("[data-home-groups]")!.send("change", field);
  };
  await setImmediate();
  assert.deepEqual(requests, ["rows"]);
  click("adjust"); await setImmediate(); click("cell:open:fig");
  const refresh = async () => { await handle.sync(); await setImmediate(); };
  return { click, choose, source, requests, saves, refresh, html: () => column, word: pageTextForPacks(locale, [words, dataset]) };
}

test("a later figure choice is read even when the preceding width change cannot be saved", async t => {
  const view = await page(t), pending = Promise.withResolvers<void>();
  view.source.save = () => pending.promise;
  view.click("cell:set:fig:width:3");
  view.choose("column:cost");
  pending.reject(new Error("Offline"));
  await setImmediate();
  assert.equal(view.saves.length, 1);
  assert.deepEqual(view.requests, ["rows", "column:cost"]);
  assert.ok(view.html().includes('value="column:cost" selected'));
  assert.ok(view.html().includes(">728<"));
  assert.ok(!view.html().includes(">31<"));
});

test("putting a figure back rereads it even if its earlier refresh is still on the way", async t => {
  const view = await page(t), earlier = Promise.withResolvers<SurfaceBlockResult>();
  view.source.read = () => earlier.promise;
  await view.refresh();
  view.click("cell:hide:fig"); await setImmediate();
  assert.ok(!view.html().includes(">31<"));
  view.source.read = async () => figure(17);
  view.click("cell:show:fig"); await setImmediate();
  earlier.resolve(figure(42)); await setImmediate();
  assert.ok(view.html().includes(">17<"));
  assert.ok(!view.html().includes(">42<"));
  assert.deepEqual(view.requests, ["rows", "rows", "rows"]);
  assert.equal(view.saves.length, 2);
});

test("removing then undoing a figure reads its current state, including deletion", async t => {
  const view = await page(t);
  view.click("cell:remove:fig"); await setImmediate();
  assert.ok(!view.html().includes(">31<"));
  view.source.read = async () => ({ state: "deleted" });
  view.click("layout:undo"); await setImmediate();
  assert.ok(view.html().includes(view.word("common.presentation.deleted")));
  assert.ok(!view.html().includes(">31<"));
  assert.deepEqual(view.requests, ["rows", "rows"]);
  assert.equal(view.saves.length, 1);
});

test("a changed column never borrows the previous value while loading and distinguishes zero from no data", async t => {
  const view = await page(t), changed = Promise.withResolvers<SurfaceBlockResult>();
  view.source.read = () => changed.promise;
  view.choose("column:cost"); await setImmediate();
  assert.ok(!view.html().includes(">31<"));
  changed.resolve(figure(0, "column:cost")); await setImmediate();
  const missing = view.word("common.presentation.block.missing");
  assert.ok(view.html().includes(">0<"));
  assert.ok(!view.html().includes(missing));
  view.source.read = async choice => figure(null, choice);
  await view.refresh();
  assert.ok(view.html().includes(missing));
  assert.ok(!view.html().includes(">0<"));
  assert.deepEqual(view.requests, ["rows", "column:cost", "column:cost"]);
  assert.equal(view.saves.length, 1);
});

test("the same source keeps its column picker while loading so another selection wins", async t => {
  const view = await page(t), earlier = Promise.withResolvers<SurfaceBlockResult>();
  view.source.read = () => earlier.promise;
  view.choose("column:cost"); await setImmediate();
  assert.ok(view.html().includes('value="column:cost" selected'));
  view.source.read = async () => figure(28);
  view.choose("rows"); await setImmediate();
  earlier.resolve(figure(728, "column:cost")); await setImmediate();
  assert.deepEqual(view.requests, ["rows", "column:cost", "rows"]);
  assert.ok(view.html().includes('value="rows" selected'));
  assert.ok(view.html().includes(">28<"));
  assert.ok(!view.html().includes(">728<"));
  assert.equal(view.saves.length, 2);
});

for (const locale of ["zh", "en", "ja"]) test("an interrupted refresh identifies the previous result and lets the person retry in " + locale, async t => {
  const view = await page(t, locale);
  view.source.read = async () => { throw new Error("Offline"); };
  await view.refresh();
  assert.ok(view.html().includes(">31<"));
  assert.ok(view.html().includes(view.word("workbench.home.figure.stale")));
  assert.ok(view.html().includes(view.word("workbench.home.word.reread")));
  view.source.read = async () => figure(18);
  view.click("cell:refresh:fig"); await setImmediate();
  assert.ok(view.html().includes(">18<"));
  assert.ok(!view.html().includes(view.word("workbench.home.figure.stale")));
  assert.deepEqual(view.requests, ["rows", "rows", "rows"]);
  assert.equal(view.saves.length, 0);
});

test("a source that can no longer be read replaces the previous result, even after a temporary failure", async t => {
  const view = await page(t);
  view.source.read = async () => { throw new Error("Offline"); };
  await view.refresh();
  view.source.read = async () => ({ state: "unreadable" });
  await view.refresh();
  assert.ok(view.html().includes(view.word("common.presentation.unreadable")));
  assert.ok(!view.html().includes(">31<"));
  assert.ok(!view.html().includes(view.word("workbench.home.figure.stale")));
  view.source.read = async () => figure(29);
  view.click("cell:refresh:fig"); await setImmediate();
  assert.ok(view.html().includes(">29<"));
  view.source.read = async () => { throw Object.assign(new Error("Gone"), { status: 404 }); };
  await view.refresh();
  assert.ok(!view.html().includes(">29<"));
  assert.ok(view.html().includes(view.word("common.presentation.unreadable")));
  assert.equal(view.saves.length, 0);
});
