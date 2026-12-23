import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { SURFACES_PROVIDER_ID, type HomeLayout, type HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { homeBlocks, editLayout, rowOverridesOf } from "../apps/workbench/src/browser/project-home-render.js";
import { buildCustomPageBlockSrcdoc } from "../apps/workbench/src/browser/project-home-custom-block.js";

test("HOME-0B User 12-06 #13: newly installed plugins append to end and show by default, and can be hidden in Adjust", () => {
  const p1 = "11111111-1111-4111-8111-111111111111";
  const p2 = "22222222-2222-4222-8222-222222222222";
  const p3 = "33333333-3333-4333-8333-333333333333";
  const defaults = homeBlocks(null, [p1, p2]);
  assert.deepEqual(defaults.slice(-2), [
    { kind: "plugin", plugin_id: p1 },
    { kind: "plugin", plugin_id: p2 },
  ], "default layout appends plugins at end with hidden omitted (visible by default)");

  const saved: HomeLayout = { blocks: [{ kind: "platform", block: "next" }, { kind: "plugin", plugin_id: p1, hidden: true }] };
  const afterInstall = homeBlocks(saved, [p1, p3]);
  const added = afterInstall.at(-1);
  assert.deepEqual(added, { kind: "plugin", plugin_id: p3 }, "newly installed plugin appends at end and shows by default");
  const hidden = editLayout(afterInstall, { kind: "toggle", index: afterInstall.length - 1 });
  assert.ok(hidden);
  assert.deepEqual(hidden.blocks.at(-1), { kind: "plugin", plugin_id: p3, hidden: true }, "person can hide it in Adjust");
});

test("HOME-CUT1B browser layout editor updates and reads row_overrides cleanly", () => {
  const subject = { kind: "todo", id: "t-1" };
  const blocks = homeBlocks(null, []);
  const withHidden = editLayout(blocks, { kind: "row-hide", subject });
  assert.ok(withHidden);
  assert.deepEqual(rowOverridesOf(withHidden), [{ subject, hidden: true }]);
  const withForm = editLayout(blocks, { kind: "row-form", subject, form: "card" }, rowOverridesOf(withHidden));
  assert.ok(withForm);
  assert.deepEqual(rowOverridesOf(withForm), [{ subject, hidden: true, form: "card" }]);
});

test("HOME-CUT2 custom page block srcdoc enforces strict C-05/C-10 isolation with zero 4800px cap", async () => {
  const doc = await buildCustomPageBlockSrcdoc({
    asset: {
      asset_id: "board-1",
      title: "Sprint Board",
      html: '<div id="app">Hello</div><iframe src="https://evil.example"></iframe><script>alert(1)</script>',
      css: "#app { color: var(--ink); }",
      js: 'window.molisCustomBlock.onRefresh(() => {});',
    },
    origin: "http://127.0.0.1:4310",
    challenge: "ch-1",
  });
  assert.doesNotMatch(doc.csp, /unsafe-inline|unsafe-eval/u);
  assert.match(doc.csp, /default-src 'none'/u);
  assert.match(doc.csp, /connect-src 'none'/u);
  assert.doesNotMatch(doc.html, /evil\.example/u, "forbidden nested iframe stripped from data HTML");
  assert.doesNotMatch(doc.html, /alert\(1\)/u, "inline script stripped from data HTML");
  assert.match(doc.html, /molisCustomBlock/u);
  assert.doesNotMatch(doc.html, /4800/u, "no 4800px height cap in custom page block bridge");
});

test("ui-04 production project-home.ts entry lazy-mounts custom_page blocks into iframe.home-custom-block__frame on viewport intersection", async t => {
  const resolveDir = fileURLToPath(new URL("../apps/workbench/src/browser", import.meta.url));
  const homeBundle = buildSync({
    stdin: {
      contents: `export * from "./project-home.js"; export { installLanguageText } from "./appearance-view.js";`,
      resolveDir,
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    globalName: "molisWorkHomeView",
  }).outputFiles[0]!.text;

  // Minimal DOM supporting `<section data-home-custom-block><div data-home-custom-slot>` reconciliation & iframe mounting.
  class MiniEl extends EventTarget {
    tagName: string;
    ownerDocument: unknown;
    parentElement: MiniEl | null = null;
    children: MiniEl[] = [];
    attrs = new Map<string, string>();
    className = "";
    style: Record<string, string> = {};
    srcdoc = "";
    hidden = false;
    open = false;
    textContent = "";
    innerHtmlValue = "";
    constructor(tag: string, ownerDocument: unknown) {
      super();
      this.tagName = tag.toUpperCase();
      this.ownerDocument = ownerDocument;
    }
    get isConnected(): boolean {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur === doc.body) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    get firstElementChild(): MiniEl | null { return this.children[0] ?? null; }
    get nextElementSibling(): MiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? this.parentElement.children[idx + 1] ?? null : null;
    }
    get attributes() { return [...this.attrs.entries()].map(([name, value]) => ({ name, value })); }
    get dataset(): Record<string, string | undefined> {
      return new Proxy({}, {
        get: (_target, prop: string) => this.attrs.get("data-" + prop.replace(/[A-Z]/gu, c => "-" + c.toLowerCase())),
        set: (_target, prop: string, value: string) => {
          this.attrs.set("data-" + prop.replace(/[A-Z]/gu, c => "-" + c.toLowerCase()), String(value));
          return true;
        },
      });
    }
    get innerHTML() { return this.innerHtmlValue; }
    set innerHTML(next: string) { this.innerHtmlValue = next; }
    get outerHTML() {
      const a = [...this.attrs.entries()].map(([k, v]) => ` ${k}="${v}"`).join("");
      return `<${this.tagName.toLowerCase()}${a}>${this.innerHtmlValue}</${this.tagName.toLowerCase()}>`;
    }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) {
      this.attrs.set(name, String(value));
      if (name === "class") this.className = String(value);
    }
    removeAttribute(name: string) { this.attrs.delete(name); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    toggleAttribute(name: string, force?: boolean) {
      const on = force ?? !this.attrs.has(name);
      if (on) this.attrs.set(name, ""); else this.attrs.delete(name);
      return on;
    }
    classList = {
      add: (...names: string[]) => { this.className = [...new Set([...this.className.split(/\s+/u).filter(Boolean), ...names])].join(" "); },
      remove: (...names: string[]) => { this.className = this.className.split(/\s+/u).filter(c => c && !names.includes(c)).join(" "); },
      toggle: (name: string, force?: boolean) => { if (force === false) this.classList.remove(name); else this.classList.add(name); return true; },
      contains: (name: string) => this.className.split(/\s+/u).includes(name),
    };
    matches(selector: string): boolean {
      return selector.split(",").map(s => s.trim()).some(part => {
        if (part === "[data-home-custom-block]") return this.attrs.has("data-home-custom-block");
        if (part === "[data-home-custom-slot]") return this.attrs.has("data-home-custom-slot");
        if (part === "[data-home-group]") return this.attrs.has("data-home-group");
        if (part === "iframe.home-custom-block__frame") return this.tagName === "IFRAME" && this.classList.contains("home-custom-block__frame");
        if (part === "[hidden]") return this.hidden;
        return false;
      });
    }
    isEqualNode(other: MiniEl | null): boolean {
      if (!other || this.tagName !== other.tagName) return false;
      if (this.children.length !== other.children.length) return false;
      if (this.attrs.size !== other.attrs.size) return false;
      for (const [k, v] of this.attrs) if (other.attrs.get(k) !== v) return false;
      return this.children.every((child, idx) => child.isEqualNode(other.children[idx] ?? null));
    }
    closest(selector: string): MiniEl | null {
      for (let cur: MiniEl | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
      return null;
    }
    contains(target: unknown): boolean {
      for (let cur = target as MiniEl | null; cur; cur = cur.parentElement) if (cur === this) return true;
      return false;
    }
    insertBefore(node: MiniEl, before: MiniEl | null) {
      node.remove();
      node.parentElement = this;
      const idx = before ? this.children.indexOf(before) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      return node;
    }
    appendChild(node: MiniEl) { return this.insertBefore(node, null); }
    replaceChildren(...nodes: MiniEl[]) {
      for (const child of [...this.children]) child.parentElement = null;
      this.children = [];
      for (const node of nodes) this.appendChild(node);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    querySelectorAll(selector: string): MiniEl[] {
      const out: MiniEl[] = [];
      const walk = (el: MiniEl) => {
        for (const child of el.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector: string): MiniEl | null { return this.querySelectorAll(selector)[0] ?? null; }
    focus() {}
    close() { this.open = false; }
  }

  const parseCustomSections = (html: string, ownerDoc: unknown): MiniEl[] => {
    const out: MiniEl[] = [];
    const re = /<section\b[^>]*data-home-group="([^"]+)"[^>]*data-home-custom-block="([^"]+)"[^>]*data-home-custom-asset="([^"]+)"[^>]*>[\s\S]*?<div\b[^>]*data-home-custom-slot="([^"]+)"[^>]*><\/div><\/section>/gu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const section = new MiniEl("section", ownerDoc);
      section.setAttribute("data-home-group", m[1]!);
      section.setAttribute("data-home-custom-block", m[2]!);
      section.setAttribute("data-home-custom-asset", m[3]!);
      const slot = new MiniEl("div", ownerDoc);
      slot.setAttribute("class", "home-custom-block__slot");
      slot.setAttribute("data-home-custom-slot", m[4]!);
      section.appendChild(slot);
      out.push(section);
    }
    return out;
  };

  const loc = { origin: "http://127.0.0.1:4310", pathname: "/projects/proj-1/", search: "", hash: "", href: "http://127.0.0.1:4310/projects/proj-1/" };
  const win = Object.assign(new EventTarget(), { location: loc, history: { replaceState() {}, pushState() {} } });
  const doc = Object.assign(new EventTarget(), {
    documentElement: { lang: "en", dataset: { theme: "light", resolvedTheme: "light", uiSkin: "paper" } },
    hidden: false,
    activeElement: null,
    location: loc,
    defaultView: win,
    body: null as unknown as MiniEl,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement(tag: string) {
      if (tag === "template") {
        let parsed: MiniEl[] = [];
        return {
          set innerHTML(next: string) { parsed = parseCustomSections(next, doc); },
          content: {
            querySelectorAll: () => [],
            get children() { return parsed; },
          },
        };
      }
      return new MiniEl(tag, doc);
    },
  });
  doc.body = new MiniEl("body", doc);
  const root = new MiniEl("section", doc);
  const groups = new MiniEl("div", doc);
  const status = new MiniEl("div", doc);
  const margin = new MiniEl("aside", doc);
  const version = new MiniEl("div", doc);
  const peek = new MiniEl("dialog", doc);
  const peekContent = new MiniEl("div", doc);
  doc.body.appendChild(root);
  root.appendChild(groups);
  root.appendChild(status);
  root.appendChild(margin);
  root.appendChild(version);
  root.appendChild(peek);
  peek.appendChild(peekContent);
  peek.querySelector = (sel: string) => sel === "[data-home-peek-content]" ? peekContent : null;
  root.querySelector = (sel: string) => ({
    "[data-home-groups]": groups,
    "[data-home-status]": status,
    "[data-home-margin]": margin,
    "[data-home-version]": version,
    "[data-home-peek]": peek,
  })[sel] ?? null;

  const observed = new Set<MiniEl>();
  const observerState: { cb: ((entries: Array<{ target: MiniEl; isIntersecting: boolean }>) => void) | null } = { cb: null };
  class FakeIntersectionObserver {
    constructor(cb: (entries: Array<{ target: MiniEl; isIntersecting: boolean }>) => void) { observerState.cb = cb; }
    observe(target: MiniEl) { observed.add(target); }
    unobserve(target: MiniEl) { observed.delete(target); }
    disconnect() { observed.clear(); }
  }
  class FakeMutationObserver { observe() {} disconnect() {} takeRecords() { return []; } }

  const textFn = Object.assign((key: string) => key, { text: (key: string) => key });
  const ctx = vm.createContext({
    window: win,
    document: doc,
    location: loc,
    history: win.history,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    HTMLElement: MiniEl,
    Element: MiniEl,
    Node: MiniEl,
    HTMLInputElement: class {},
    HTMLSelectElement: class {},
    HTMLTextAreaElement: class {},
    IntersectionObserver: FakeIntersectionObserver,
    MutationObserver: FakeMutationObserver,
    MessageChannel,
    CustomEvent,
    Event,
    AbortController,
    AbortSignal,
    DOMException,
    URL,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    btoa,
    crypto,
    CSS: { escape: (v: string) => v },
    t: textFn,
    molisText: {
      locale: () => "en",
      text: (ref: { key?: string } | string) => typeof ref === "string" ? ref : ref.key ?? "",
      html: (ref: { key?: string } | string) => typeof ref === "string" ? ref : ref.key ?? "",
      date: (iso: string) => iso,
      number: (n: number) => String(n),
    },
    queueMicrotask,
    setTimeout,
    clearTimeout,
    console,
  });
  vm.runInContext(homeBundle, ctx);

  const homeDisplay = {
    slot: { kind: "home" },
    groups: [],
    corrections_revision: 0,
    layout: {
      can_undo: false,
      layout: {
        blocks: [{ kind: "custom_page", block_id: "blk-1", asset_id: "sprint-board", title: "Sprint Board" }],
      },
    },
    custom_pages: {
      "sprint-board": {
        asset_id: "sprint-board",
        title: "Sprint Board",
        html: '<div id="board">Sprint 42</div><script>alert(1)</script>',
        css: "#board { padding: 8px; }",
        js: "window.molisCustomBlock.onRefresh(() => {});",
        updated_at: "2026-12-08T00:00:00.000Z",
      },
    },
    display: { owners: {}, rows: [] },
  };

  const homeView = vm.runInContext("molisWorkHomeView", ctx) as {
    installLanguageText(locale: string, packs: readonly unknown[]): void;
    mountHome(host: Record<string, unknown>): { sync(invalidate?: boolean): Promise<void>; dispose(): void };
  };
  homeView.installLanguageText("en", [{ owner: "workbench", locale: "en", messages: {} }]);
  let kept: HomeLayoutState = homeDisplay.layout as HomeLayoutState;
  const layoutReads: string[] = [];
  const handle = homeView.mountHome({
    shown: () => !doc.hidden,
    root,
    read: async (_path: string, body: { layout?: { change: string } }) => {
      if (!body.layout) return { ...homeDisplay, layout: kept };
      layoutReads.push(body.layout.change);
      return kept;
    },
    navigationFrom: () => () => false,
    market() {},
    picker() {},
    write() {},
    settingsHref: (section: string) => `/settings/${section}`,
    offers: () => ({ refresh() {}, clear() {} }),
    projectKey: "proj-1",
    translate: (key: string) => key,
    receipt() {},
    changed() {},
    offerApi: async () => ({}),
    words: async () => {},
  });
  t.after(() => handle.dispose());

  await handle.sync();
  const slot = groups.querySelector("[data-home-custom-slot]");
  assert.ok(slot, "project-home.ts renders the custom_page block placeholder slot");
  assert.equal(observed.has(slot), true, "custom_page slot is registered with IntersectionObserver for lazy mounting");
  assert.equal(groups.querySelector("iframe.home-custom-block__frame"), null, "iframe is not mounted before entering the viewport");

  assert.ok(observerState.cb);
  observerState.cb([{ target: slot, isIntersecting: true }]);
  const waitUntil = async (fn: () => boolean) => {
    const deadline = Date.now() + 2000;
    while (!fn()) {
      assert.ok(Date.now() < deadline, "timed out waiting for iframe.home-custom-block__frame to mount");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  await waitUntil(() => groups.querySelector("iframe.home-custom-block__frame") !== null);

  const iframe = groups.querySelector("iframe.home-custom-block__frame")!;
  assert.equal(iframe.getAttribute("sandbox"), "allow-scripts allow-forms");
  assert.equal(iframe.getAttribute("referrerpolicy"), "no-referrer");
  assert.equal(iframe.dataset.homeCustomFrame, "sprint-board");
  assert.match(iframe.srcdoc, /default-src (?:'|&#039;)none(?:'|&#039;)/u);
  assert.match(iframe.srcdoc, /connect-src (?:'|&#039;)none(?:'|&#039;)/u);
  assert.doesNotMatch(iframe.srcdoc, /unsafe-inline|unsafe-eval/u);
  assert.doesNotMatch(iframe.srcdoc, /alert\(1\)/u);

  // Repainting with the same asset keeps the mounted iframe intact (reconcileSurfaceRows preserves [data-home-custom-slot]).
  await handle.sync();
  assert.equal(groups.querySelector("iframe.home-custom-block__frame"), iframe, "same custom_page asset keeps its live iframe across repaints");

  // The assistant, another tab or another device arranged the home: the open page draws that before it can save its old copy over it.
  const readers = [...(win as unknown as { molisShellStreams: Map<string, { readers: Set<{ frame(frame: ShellEventFrame): void }> }> }).molisShellStreams.values()].flatMap(stream => [...stream.readers]);
  const arrangedElsewhere = (seq: number) => { for (const reader of readers) reader.frame({ kind: "invalidate", plugin_uuid: SURFACES_PROVIDER_ID, partition_id: "proj-1", topics: ["home"], seq }); };
  arrangedElsewhere(1);
  await waitUntil(() => layoutReads.length === 1);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(groups.querySelector("iframe.home-custom-block__frame"), iframe, "a notice of the arrangement already shown changes nothing");
  kept = { can_undo: true, layout: { blocks: [{ kind: "custom_page", block_id: "blk-1", asset_id: "sprint-board", title: "Sprint Board", hidden: true }] } };
  arrangedElsewhere(2);
  await waitUntil(() => groups.querySelector("[data-home-custom-slot]") === null);
  assert.deepEqual(layoutReads, ["read", "read"]);

  handle.dispose();
  assert.equal(groups.querySelector("iframe.home-custom-block__frame"), null, "dispose() tears down mounted custom_page iframes");
});
