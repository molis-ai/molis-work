import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import type { HomeBlock, HomeLayout, SurfaceBlockRequest, SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { pageTextForPacks, shippedPagePack } from "./page-text-packs.js";

const bundle = buildSync({
  stdin: {
    contents: 'export { mountHome } from "./project-home.js"; export { installLanguageText } from "./appearance-view.js";',
    resolveDir: fileURLToPath(new URL("../../apps/workbench/src/browser", import.meta.url)), loader: "ts",
  },
  bundle: true, write: false, platform: "browser", format: "iife", globalName: "home",
}).outputFiles[0]!.text;

export const figure = (value: number | null, choice = "rows"): SurfaceBlockResult => ({
  state: "ok", title: { literal: "Invoices" }, gives: "value", owner_prefix: "dataset", looks: ["figure"],
  answer: { as_of: "2026-12-27T08:00:00.000Z", value, choice, choices: [
    { id: "rows", label: { literal: "Rows" } }, { id: "column:cost", label: { literal: "Cost" } },
  ] },
});

// The real home controller and renderer. Capture the column handed to DOM reconciliation and deliver presses and changes on its controls.
export async function homeController(t: TestContext, locale = "en", text?: HomeLayout) {
  const dataset = shippedPagePack("dataset", locale), words = shippedPagePack("workbench", locale);
  let column = "";
  class Node extends EventTarget {
    innerHTML = "";
    isConnected = true;
    get ownerDocument() { return doc; }
    children = [];
    dataset: Record<string, string> = {};
    classList = { toggle() {}, contains: () => false };
    querySelector(name: string): Node | null { return elements.get(name) ?? null; }
    querySelectorAll() { return []; }
    closest(name: string) { return name.includes("[data-home-control]") && this.dataset.homeControl ? this : null; }
    contains(child: Node) { return child instanceof Area; }
    matches() { return false; }
    getAttribute() { return null; }
    replaceChildren() {}
    send(event: string, target: Node) { this.dispatchEvent(Object.defineProperty(new Event(event), "target", { value: target })); }
  }
  class Area extends Node {
    value = ""; defaultValue = ""; attributes: { name: string; value: string }[] = [];
    closest() { return null; }
    matches(query = "") { return query.includes("data-home-cell-body"); }
  }
  class Select extends Node { value = ""; }
  class Observer { observe() {} disconnect() {} }
  const elements = new Map(["groups", "status", "margin", "peek", "peek-content"].map(name => ["[data-home-" + name + "]", new Node()]));
  const root = new Node(), location = new URL("http://localhost/projects/p/"), window = Object.assign(new EventTarget(), { location });
  const doc = Object.assign(new EventTarget(), {
    activeElement: null as Area | null, location, defaultView: window, documentElement: { lang: locale, dataset: {} }, body: new Node(), querySelector: () => null, querySelectorAll: () => [],
    createElement: (tag: string) => tag === "template" ? { content: new Node(), set innerHTML(html: string) { column = html; } } : new Node(),
  });
  const home = vm.runInNewContext(bundle + "\nhome", {
    window, document: doc, location, innerWidth: 1200, HTMLElement: Node, Element: Node, Node, HTMLInputElement: class {}, HTMLSelectElement: Select, HTMLTextAreaElement: Area,
    MutationObserver: Observer, IntersectionObserver: Observer, crypto, CustomEvent, AbortController, AbortSignal, DOMException, URL, URLSearchParams, TextEncoder, TextDecoder,
    CSS: { escape: (word: string) => word }, queueMicrotask, requestAnimationFrame: (run: () => void) => { queueMicrotask(run); return 1; }, setTimeout, clearTimeout, console,
  }) as {
    installLanguageText(locale: string, packs: readonly unknown[]): void;
    mountHome(port: object): { sync(): Promise<void>; dispose(): void };
  };
  home.installLanguageText(locale, [words, dataset]);
  const block: HomeBlock = { kind: "figure", id: "fig", plugin_id: dataset.owner, block_id: "figure", subject: { kind: "dataset", id: "invoices" }, choice: "rows" };
  let layout: HomeLayout = text ?? { blocks: [block] }, before = layout;
  const calls: string[] = [];
  const status = () => elements.get("[data-home-status]")!.innerHTML;
  const requests: string[] = [], saves: HomeLayout[] = [];
  const source = {
    save: async () => {}, wait: async () => {},
    read: async (choice: string): Promise<SurfaceBlockResult> => choice === "rows" ? figure(31) : figure(728, choice),
  };
  const handle = home.mountHome({
    root, shown: () => true, projectKey: "p", words: async () => {}, offers: () => ({ refresh() {}, clear() {} }),
    read: async (_suffix: string, body: { available?: boolean; layout?: { change: string; layout: HomeLayout }; figures?: { id: string; block: SurfaceBlockRequest }[] }) => {
      if (body.available) return { blocks: [] };
      if (body.layout) {
        calls.push(body.layout.change);
        if (body.layout.change !== "save") await source.wait();
        if (body.layout.change === "read") return { layout, can_undo: true };
        if (body.layout.change === "reset") [before, layout] = [layout, { blocks: [] }];
        else if (body.layout.change === "undo") [before, layout] = [layout, before];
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
  t.after(() => { doc.activeElement = null; handle.dispose(); });
  const click = (homeControl: string) => {
    assert.ok((column + status()).includes('data-home-control="' + homeControl + '"') || homeControl === "adjust", homeControl);
    doc.activeElement = null;
    const button = new Node(); button.dataset.homeControl = homeControl;
    root.send("click", button);
  };
  const choose = (value: string) => {
    assert.ok(column.includes('data-home-cell-variant="fig"'));
    const field = new Select(); field.value = value; field.dataset.homeCellVariant = "fig";
    elements.get("[data-home-groups]")!.send("change", field);
  };
  const write = (id: string, value: string, options: { title?: boolean; focused?: boolean } = {}) => {
    const attribute = options.title ? "data-home-cell-name" : "data-home-cell-body";
    assert.ok(column.includes(attribute + '="' + id + '"'), "the text field is open");
    const field = new Area();
    field.dataset[options.title ? "homeCellName" : "homeCellBody"] = id;
    field.attributes = [{ name: attribute, value: id }]; field.value = value;
    doc.activeElement = options.focused ? field : null;
    elements.get("[data-home-groups]")!.send(options.focused ? "input" : "change", field);
  };
  await setImmediate();
  if (!text) assert.deepEqual(requests, ["rows"]);
  click("adjust"); await setImmediate(); click("cell:open:" + (text?.blocks[0]?.id ?? "fig"));
  const refresh = async () => { await handle.sync(); await setImmediate(); };
  return {
    click, choose, source, requests, saves, refresh, write, status, calls, html: () => column, word: pageTextForPacks(locale, [words, dataset]),
    away: (other: HomeLayout) => { before = layout; layout = other; }, saved: () => Array.from(layout.blocks).filter(b => b.kind === "text"),
  };
}
