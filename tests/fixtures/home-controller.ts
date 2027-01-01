import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { MiniElement } from "./mini-element.js";
import { browserBundle } from "./workbench-browser-module.js";
import { buildSync } from "esbuild";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { AgentSteerMode } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { HomeBlock, HomeLayout, HomeLayoutSave, HomePiece, HomePictureKept, SurfaceBlockRequest, SurfaceBlockResult } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeDrawAsk, HomeDrawing, SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { pageTextForPacks, shippedPagePack } from "./page-text-packs.js";

const bundle = browserBundle("browser/shell/subscribe") + ";\n" + buildSync({
  stdin: {
    contents: 'export { mountHome } from "./project-home.js"; export { barReceivers } from "./plugin-frame/bar-receivers.js"; export { installLanguageText } from "./appearance-view.js";',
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

// The real home controller and renderer. Capture both the layout toolbar and the column handed to DOM reconciliation and deliver presses and changes on its controls.
export async function homeController(t: TestContext, locale = "en", text?: HomeLayout, initial: HomePiece[] = [],
  rows?: Pick<SurfaceHomeDisplay, "groups" | "display" | "position">) {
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
    closest(name: string) { return (name.includes("[data-home-control]") && this.dataset.homeControl || name.includes("[data-presentation-action]") && this.dataset.presentationAction) ? this : null; }
    contains(child: Node) { return child instanceof Field; }
    matches() { return false; }
    private readonly attrs = new Map<string,string>();
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    replaceChildren() {}
    send(event: string, target: Node) { this.dispatchEvent(Object.defineProperty(new Event(event), "target", { value: target })); }
  }
  class Field extends Node {
    value = ""; defaultValue = ""; attributes: { name: string; value: string }[] = [];
    closest() { return null; }
    focus() { doc.activeElement = this; }
    matches(query = "") { return query.includes(this.attributes[0]!.name); }
  }
  class Area extends Field {}
  class Input extends Field {
    files: File[] = []; type = "text"; opened = false;
    click() { this.opened = true; }
  }
  const pick = new Input(), released: string[] = [], receipts: string[] = [];
  class Select extends Node { value = ""; }
  class Observer { observe() {} disconnect() {} }
  const elements = new Map(["groups", "status", "bar", "margin", "peek", "peek-content"].map(name => ["[data-home-" + name + "]", new Node()]));
  const molisShellStreams = new Map<string, { readers: Set<{ frame(frame: ShellEventFrame): void }> }>();
  const root = new Node(), location = new URL("http://localhost/projects/p/"), window = Object.assign(new EventTarget(), { location, molisShellStreams });
  const doc = Object.assign(new EventTarget(), {
    activeElement: null as Field | null, location, defaultView: window, documentElement: { lang: locale, dataset: {} }, body: new Node(), querySelector: () => null, querySelectorAll: () => [],
    createElement: (tag: string) => tag === "input" ? pick : tag === "template" ? { content: new Node(), set innerHTML(html: string) { replaceColumn(html); } } : new Node(),
  });
  const home = vm.runInNewContext(bundle + "\nhome", {
    window, document: doc, navigator: { platform: "MacIntel" }, location, innerWidth: 1200, HTMLElement: Node, Element: Node, Node, HTMLInputElement: Input, HTMLSelectElement: Select, HTMLTextAreaElement: Area,
    molisWorkRequest: Object.assign(async (url: string) => {
      assert.ok(url.endsWith("/api/sessions/list"), url);
      return { sessions: [], sources: [], total: 0 };
    }, { show: (at: Node, _error: unknown, text: string) => Object.assign(at, { textContent: text }) }),
    createImageBitmap: async (file: File) => { await source.decode(file); return { width: 60, height: 30, close: () => released.push(file.name) }; },
    MutationObserver: Observer, IntersectionObserver: Observer, crypto, Event, CustomEvent, AbortController, AbortSignal, DOMException, URL, URLSearchParams, TextEncoder, TextDecoder,
    CSS: { escape: (word: string) => word }, queueMicrotask, requestAnimationFrame: (run: () => void) => { queueMicrotask(run); return 1; }, setTimeout, clearTimeout, console,
  }) as {
    barReceivers: { front(): { options: {
      labels: { stop: string; stopTitle: string };
      notice?(): { text: string; tone: "info" | "readonly" } | null;
      submit(input: { text: string; delivery?: AgentSteerMode }): Promise<{ state: string; message?: string }>;
      delivery?(): Record<AgentSteerMode, { available: boolean }>;
      draft: { adapter: { read(): Promise<string>; write(words: string): Promise<void> } };
    } } | null };
    installLanguageText(locale: string, packs: readonly unknown[]): void;
    mountHome(port: object): { sync(): Promise<void>; dispose(): void };
  };
  home.installLanguageText(locale, [words, dataset]);
  const block: HomeBlock = { kind: "figure", id: "fig", plugin_id: dataset.owner, block_id: "figure", subject: { kind: "dataset", id: "invoices" }, choice: "rows" };
  let layout: HomeLayout = text ?? { blocks: [block] }, before = layout;
  const pieces = Object.fromEntries(initial.map(piece => [piece.piece_id, piece]));
  // The Host returns only pieces referenced by the current layout. An ordinary save already sent its pieces.
  const shown = () => {
    const attached = layout.blocks.flatMap(b => b.kind === "piece" && pieces[b.piece_id] ? [[b.piece_id, pieces[b.piece_id]]] : []);
    return attached.length ? { pieces: Object.fromEntries(attached) } : {};
  };
  const calls: string[] = [];
  const html = () => elements.get("[data-home-bar]")!.innerHTML + column;
  const status = () => elements.get("[data-home-status]")!.innerHTML;
  const requests: string[] = [], saves: HomeLayout[] = [], replacements: unknown[] = [];
  const source = {
    save: async () => {}, reload: async () => {}, wait: async () => {},
    draw: async (_ask: HomeDrawAsk, _signal: AbortSignal): Promise<HomeDrawing> => { throw new Error("Unexpected draw"); },
    decode: async (_file: File) => {},
    keep: async (file: File, _signal: AbortSignal): Promise<HomePictureKept> => ({ asset: file.name, media_type: file.type }),
    read: async (choice: string): Promise<SurfaceBlockResult> => choice === "rows" ? figure(31) : figure(728, choice),
  };
  const handle = home.mountHome({
    root, shown: () => true, projectKey: "p", words: async () => {}, offers: () => ({ refresh() {}, clear() {} }),
    keepPicture: (file: File, signal: AbortSignal) => source.keep(file, signal), receipt: (message: string) => receipts.push(message),
    read: async (_suffix: string, body: { draw?: HomeDrawAsk; available?: boolean; layout?: HomeLayoutSave & { change: string }; figures?: { id: string; block: SurfaceBlockRequest }[] }, signal: AbortSignal) => {
      if (body.draw) return source.draw(body.draw, signal);
      if (body.available) return { blocks: [] };
      if (body.layout) {
        calls.push(body.layout.change);
        if (body.layout.change !== "save") await source.wait();
        if (body.layout.change === "reset") [before, layout] = [layout, { blocks: [] }];
        else if (body.layout.change === "undo") [before, layout] = [layout, before];
        else if (body.layout.change !== "read") {
          assert.equal(body.layout.change, "save");
          saves.push(body.layout.layout); replacements.push(body.layout.replacing); await source.save();
          if (body.layout.reviewed_layout !== undefined && JSON.stringify(body.layout.reviewed_layout) !== JSON.stringify(layout))
            throw Object.assign(new Error("Another edit"), { code: "actions.conflict" });
          before = layout; layout = body.layout.layout;
          for (const piece of body.layout.pieces ?? []) pieces[piece.piece_id] = { ...piece, created_at: "2026-12-27T08:00:00.000Z" };
        }
        return { layout, can_undo: true, ...(body.layout.change === "save" && !body.layout.replacing ? {} : shown()) };
      }
      if (body.figures) {
        const choice = body.figures[0]!.block.choice!;
        requests.push(choice);
        return { figures: { fig: await source.read(choice) } };
      }
      const snapshot = { slot: { kind: "home" }, groups: [], corrections_revision: 0, ...shown(), layout: { layout, can_undo: true }, display: { owners: {}, rows: [] }, ...rows };
      await source.reload();
      return snapshot;
    },
  });
  t.after(() => { doc.activeElement = null; handle.dispose(); });
  const click = (homeControl: string) => {
    const row = column.includes('data-presentation-action="' + homeControl + '"');
    assert.ok(row || (html() + status()).includes('data-home-control="' + homeControl + '"') || homeControl === "adjust", homeControl);
    doc.activeElement = null;
    const button = new Node(); button.dataset[row ? "presentationAction" : "homeControl"] = homeControl;
    root.send("click", button);
  };
  const file = (name?: string) => {
    assert.ok(pick.opened, "a file chooser is open");
    pick.opened = false;
    pick.files = name ? [new File([], name, { type: "image/png" })] : [];
    pick.dispatchEvent(new Event(name ? "change" : "cancel"));
  };
  const piece = (id: string) => {
    const block = layout.blocks.find(entry => entry.id === id);
    return block?.kind === "piece" ? pieces[block.piece_id]?.content : undefined;
  };
  const picture = (id: string) => {
    const content = piece(id);
    assert.ok(content && content.kind === "picture");
    return { asset: content.asset, alt: content.alt };
  };
  const choose = (value: string) => {
    assert.ok(column.includes('data-home-cell-variant="fig"'));
    const field = new Select(); field.value = value; field.dataset.homeCellVariant = "fig";
    elements.get("[data-home-groups]")!.send("change", field);
  };
  // Use the rendered default, including the first newline the HTML parser drops after a textarea tag.
  function area(id: string, attribute: string) {
    const markup = new MiniElement("div");
    markup.innerHTML = column;
    const input = markup.querySelector(`[${attribute}="${id}"]`);
    if (!input) return null;
    const field = input.tagName === "INPUT" ? new Input() : new Area();
    field.dataset = { ...input.dataset };
    field.attributes = [{ name: attribute, value: id }];
    field.value = field.defaultValue = input.getAttribute("value") ?? input.textContent.replace(/^\n/u, "");
    return field;
  }
  function replaceColumn(html: string) {
    column = html;
    const active = doc.activeElement;
    if (!active) return;
    const { name, value } = active.attributes[0]!, selector = `[${name}="${value}"]`;
    const next = area(value, name);
    if (next?.defaultValue === active.defaultValue) return;
    active.isConnected = false; doc.activeElement = null;
    if (next) elements.set(selector, next); else elements.delete(selector);
  }
  const focus = (id: string, attribute = "data-home-cell-body") => {
    const field = area(id, attribute);
    assert.ok(field, "the text field is open");
    field.focus();
    return field;
  };
  const write = (id: string, value: string, options: { title?: boolean; caption?: boolean; focused?: boolean } = {}) => {
    const field = focus(id, options.title ? "data-home-cell-name" : options.caption ? "data-home-cell-caption" : undefined);
    field.value = value;
    if (!options.focused) doc.activeElement = null;
    elements.get("[data-home-groups]")!.send(options.focused ? "input" : "change", field);
  };
  const caption = (id: string, value: string, focused = false) => write(id, value, { caption: true, focused });
  await setImmediate();
  if (!text) assert.deepEqual(requests, ["rows"]);
  if (!rows) { click("adjust"); await setImmediate(); click("cell:open:" + (text?.blocks[0]?.id ?? "fig")); }
  const refresh = async () => { await handle.sync(); await setImmediate(); };
  return {
    pluginsChanged: () => doc.dispatchEvent(new CustomEvent("molis-work:plugins-changed", { detail: {} })),
    invalidate() {
      for (const stream of molisShellStreams.values()) for (const reader of stream.readers)
        reader.frame({ kind: "invalidate", plugin_uuid: "system.surfaces", partition_id: "p", topics: ["home"], seq: 1 });
    },
    pressDone() {
      const field = doc.activeElement;
      assert.ok(field);
      const button = new Node(); button.dataset.homeControl = "layout:done"; root.send("pointerdown", button);
      doc.activeElement = null;
      if (field.value !== field.defaultValue) elements.get("[data-home-groups]")!.send("change", field);
    },
    focus, focused: () => doc.activeElement?.value, block: (id: string) => layout.blocks.find(item => item.id === id),
    receiver: () => home.barReceivers.front()?.options, click, choose, file, caption, picture, piece, released, receipts, source, requests, saves, replacements, refresh, write, status, calls, html, word: pageTextForPacks(locale, [words, dataset]),
    away: (other: HomeLayout) => { before = layout; layout = other; }, saved: () => Array.from(layout.blocks).filter(b => b.kind === "text"),
  };
}
