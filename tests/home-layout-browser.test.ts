import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { buildSync } from "esbuild";
import type { BackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { SURFACES_PROVIDER_ID, type HomeBlock, type HomeLayout, type HomeLayoutState, type SurfaceBlockOffer } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { createAsking } from "../apps/workbench/src/browser/home/asking.js";
import { arrangedBlocks, changesBetween, placesOf, withoutChange } from "../apps/workbench/src/browser/home/proposal.js";
import { goingHtml, goingTasks } from "../apps/workbench/src/browser/home/going.js";
import { strokePath } from "../apps/workbench/src/browser/home/ink.js";
import { homeBlocks } from "@molis-ai/molis-work-contracts/services/home-blocks";
import { editLayout, rowOverridesOf, type LayoutEdit } from "../apps/workbench/src/browser/home/layout.js";
import { buildCustomPageBlockSrcdoc } from "../apps/workbench/src/browser/project-home-custom-block.js";

test("HOME-0B User 12-06 #13: newly installed plugins append to end and show by default, and can be hidden in Adjust", () => {
  const p1 = "11111111-1111-4111-8111-111111111111";
  const p2 = "22222222-2222-4222-8222-222222222222";
  const p3 = "33333333-3333-4333-8333-333333333333";
  const defaults = homeBlocks(null, [p1, p2]);
  assert.deepEqual(defaults.slice(-2), [{ id: "plugin:" + p1, kind: "plugin", plugin_id: p1 }, { id: "plugin:" + p2, kind: "plugin", plugin_id: p2 }]);
  const saved: HomeLayout = { blocks: [{ id: "platform:since", kind: "platform", block: "since" }, { id: "mine", hidden: true, kind: "plugin", plugin_id: p1 }] };
  const afterInstall = homeBlocks(saved, [p1, p3]);
  assert.deepEqual(afterInstall.at(-1), { id: "plugin:" + p3, kind: "plugin", plugin_id: p3 }, "newly installed plugin appends at end and shows by default");
  assert.equal(afterInstall.filter(block => block.kind === "plugin" && block.plugin_id === p1).length, 1, "one the person put away does not come back by itself");
  assert.deepEqual(editLayout(afterInstall, { kind: "set", id: "plugin:" + p3, change: { hidden: true } })?.blocks.at(-1), { id: "plugin:" + p3, hidden: true, kind: "plugin", plugin_id: p3 });
});

test("each change to the arrangement touches one block, and one that names nothing or does not belong to the block changes nothing", () => {
  const blocks = homeBlocks({ blocks: [{ id: "a", kind: "text", body: "" }, { id: "b", width: 4, kind: "text", body: "" }, { id: "c", kind: "figure", plugin_id: "p", block_id: "x" }] }, []);
  const after = (change: LayoutEdit) => editLayout(blocks, change)?.blocks.filter(block => block.id.length === 1).map(block => `${block.id}${block.width ?? 6}`).join(" ");
  assert.equal(after({ kind: "place", id: "c", before: "a" }), "c6 a6 b4");
  assert.equal(after({ kind: "place", id: "c", before: "a", widths: { a: 3, c: 3 } }), "c3 a3 b4", "with the widths of those that make way for it");
  assert.equal(after({ kind: "widths", widths: { b: 6, a: 2 } }), "a2 b6 c6");
  assert.equal(after({ kind: "set", id: "a", change: { hidden: true }, widths: { b: 6 } }), "a6 b6 c6", "the row it leaves is full again");
  assert.equal(after({ kind: "place", id: "a", before: null }), "b4 c6 a6");
  assert.equal(after({ kind: "set", id: "b", change: { width: 2 } }), "a6 b2 c6");
  assert.equal(after({ kind: "remove", id: "b" }), "a6 c6");
  assert.deepEqual(editLayout(blocks, { kind: "set", id: "b", change: { width: 6, name: "本周" } })?.blocks[1], { id: "b", name: "本周", kind: "text", body: "" }, "a whole row is what a block does by itself");
  for (const change of [{ kind: "remove", id: "platform:since" }, { kind: "set", id: "gone", change: {} }, { kind: "set", id: "a", change: { look: "share" } }, { kind: "set", id: "c", change: { body: "x" } }, { kind: "add", blocks: [blocks[0]!] }, { kind: "piece", id: "a", piece_id: "x" }, { kind: "widths", widths: { gone: 3 } }] as LayoutEdit[]) {
    assert.equal(editLayout(blocks, change), null, JSON.stringify(change));
  }
  const drawn = editLayout(blocks, { kind: "add", before: "b", blocks: [{ id: "d", kind: "piece", piece_id: "one" }, { id: "e", kind: "piece", piece_id: "two" }] })!;
  assert.deepEqual(drawn.blocks.slice(0, 4).map(block => block.id), ["a", "d", "e", "b"], "several stand in the order they were given");
  assert.deepEqual(editLayout(drawn.blocks, { kind: "piece", id: "d", piece_id: "three" })?.blocks[1], { id: "d", kind: "piece", piece_id: "three" });
  assert.ok(editLayout([...blocks, { id: "p1", kind: "plugin", plugin_id: "p" }, { id: "p2", kind: "plugin", plugin_id: "p" }], { kind: "remove", id: "p2" }), "a second copy can go");
});

test("what is under way stands with what waits for the person first, says what it waits on, and leaves out what ended", t => {
  const task = (id: string, more: Partial<BackgroundTaskRow>): BackgroundTaskRow => ({ id, subject: { kind: "work", id }, title: id, state: "running", details: [], waiting: false, updated_at: "2026-12-27T01:00:00.000Z",
    executor: { kind: "assistant", label: "助理" }, serves: [], scope: "project", commands: [], decisions: [], open: { kind: "item", surface: "assistant", id, title: id, label: "打开" },
    source: { provider_id: "p", capability_id: "c" }, origin: { surface: "assistant", title: "助理", icon: "chat" }, ...more } as BackgroundTaskRow);
  const shown = goingTasks([task("later", { updated_at: "2026-12-27T05:00:00.000Z", step: { text: "在等<b>场地方</b>回信" } }), task("done", { state: "done" }), task("ask", { waiting: true, state: "approval", decisions: [{ id: "d", ask: "放行 2 个依赖？", changes: [], answers: [] }] }), task("closed", { open: null })]);
  assert.deepEqual(shown.map(row => row.id), ["ask", "later", "closed"]);
  t.after(installTextForTest({ locale: "zh", packs: [shippedPagePack("workbench", "zh")] }));
  const html = goingHtml(shown, "进行中的对话", 2, false);
  assert.match(html, /放行 2 个依赖？/u);
  assert.match(html, /在等&lt;b&gt;场地方&lt;\/b&gt;回信/u, "C-05: what an owner says is text");
  assert.match(html, /data-home-control="more:platform:going"/u);
  assert.doesNotMatch(html, /data-home-going="closed"/u);
  assert.doesNotMatch(goingHtml(shown, "", 5, false), /data-home-control="going:closed"/u, "one with nowhere to open is not a button");
  assert.equal(goingHtml([], "", 5, false), "");
});

test("a suggestion is what the page would become, and each of its changes can be left out", () => {
  const blocks: HomeBlock[] = [{ id: "since", kind: "platform", block: "since" }, { id: "todo", kind: "plugin", plugin_id: "todo" }, { id: "note", kind: "text", body: "周四前定" }, { id: "old", hidden: true, kind: "text", body: "旧" }, { id: "later", kind: "kept", value: { kind: "hologram" } }];
  const offer = { plugin_id: "dataset", block_id: "tally", title: { literal: "分布" }, gives: "series", of: "dataset" } as unknown as SurfaceBlockOffer;
  const listed = placesOf([...blocks, { id: "bare", kind: "platform", block: "going" } as const].map(block => ({ block, title: block.id, holds: "", empty: block.id === "bare" })), [{ offer, name: "分布 · 报名", looks: ["columns", "share"], about: { id: "d1", label: "报名" } }]);
  assert.deepEqual(listed.places.map(place => [place.ref, place.name, place.stands]), [["b1", "since", true], ["b2", "todo", true], ["b3", "note", true], ["b4", "old", false], ["b6", "bare", false], ["o1", "分布 · 报名", false]], "one this version cannot show is not offered");
  const after = arrangedBlocks(blocks, { in_order: true, blocks: [{ ref: "o1", look: "share", width: 3 }, { ref: "b2", look: "card", width: 3 }], away: ["b1", "b6"], why: "" }, listed), added = after[0]!;
  assert.deepEqual(added, { id: added.id, width: 3, kind: "figure", plugin_id: "dataset", block_id: "tally", subject: { kind: "dataset", id: "d1" }, name: "报名", look: "share" });
  assert.deepEqual(after.slice(1).map(block => [block.id, Boolean(block.hidden)]), [["todo", false], ["since", true], ["note", false], ["old", true], ["later", false]]);
  const changes = changesBetween(blocks, after);
  assert.deepEqual(changes, [{ kind: "added", id: added.id }, { kind: "changed", id: "todo" }, { kind: "away", id: "since" }], "putting one away is not a new order for the others");
  assert.deepEqual(withoutChange(blocks, after, changes[0]!).map(block => block.id), ["todo", "since", "note", "old", "later"]);
  assert.deepEqual(withoutChange(blocks, after, changes[1]!).find(block => block.id === "todo"), blocks[1]);
  assert.equal(withoutChange(blocks, after, changes[2]!).find(block => block.id === "since")!.hidden, undefined);

  // The person went on while it was thought about: a block is taken as it is now, what they added stays, and what they removed does not come back.
  const since = [{ ...blocks[1]!, name: "本周" }, blocks[4]!, { id: "new", kind: "text", body: "刚写的" }] as HomeBlock[];
  const later = arrangedBlocks(since, { in_order: true, blocks: [{ ref: "b3" }, { ref: "b2", look: "card" }], away: [], why: "" }, listed);
  assert.deepEqual(later.map(block => [block.id, block.name]), [["todo", "本周"], ["later", undefined], ["new", undefined]]);

  const kept = arrangedBlocks(blocks, { in_order: false, blocks: [{ ref: "b3", width: 3 }, { ref: "b4" }], away: [], why: "" }, listed);
  assert.deepEqual(kept.map(block => block.id), blocks.map(block => block.id), "a change of width moves nothing");
  assert.deepEqual(changesBetween(blocks, kept), [{ kind: "changed", id: "note" }, { kind: "added", id: "old" }]);
  const turned = arrangedBlocks(blocks, { in_order: true, blocks: [{ ref: "b3" }], away: [], why: "" }, listed), moved = changesBetween(blocks, turned);
  assert.deepEqual(moved, [{ kind: "moved", id: "" }]);
  assert.deepEqual(changesBetween(blocks, withoutChange(blocks, turned, moved[0]!)), []);
  assert.deepEqual(changesBetween(blocks, arrangedBlocks(blocks, { in_order: false, blocks: [], away: [], why: "" }, listed)), []);
});

test("a stroke is a line through its points, and one point is a dot", () => {
  assert.equal(strokePath({ points: [10, 20] }), "M10 20l.01 0");
  assert.equal(strokePath({ points: [0, 0, 10, 0] }), "M0 0L10 0");
  assert.equal(strokePath({ points: [0, 0, 10, 0, 10, 10] }), "M0 0Q10 0 10 5L10 10");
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
  const themeValues = new Map([["--ink", "#241905"], ["--accent", "#937b64"], ["--line", "none"], ["--private", "#001100"]]);
  const win = Object.assign(new EventTarget(), {
    location: loc, history: { replaceState() {}, pushState() {} },
  });
  const doc = Object.assign(new EventTarget(), {
    documentElement: { lang: "en", dataset: { theme: "light", resolvedTheme: "light", uiSkin: "paper" } },
    hidden: false,
    activeElement: null,
    location: loc,
    defaultView: win,
    body: null as MiniEl | null,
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
    CSS: { escape: (v: string) => v, supports: (key: string, value: string) => key === "color" && value.startsWith("#") },
    getComputedStyle: () => ({ getPropertyValue: (name: string) => themeValues.get(name) ?? "", fontFamily: "sans-serif", colorScheme: "light" }),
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
  browserModule("shell/subscribe", ctx);
  vm.runInContext(homeBundle, ctx);

  const homeDisplay = {
    slot: { kind: "home" },
    groups: [],
    corrections_revision: 0,
    layout: {
      can_undo: false,
      layout: {
        blocks: [{ id: "blk-1", name: "Sprint Board", kind: "piece", piece_id: "sprint-board" }],
      },
    },
    pieces: {
      "sprint-board": { piece_id: "sprint-board", created_at: "2026-12-08T00:00:00.000Z", content: { kind: "page", asked: "",
        html: '<div id="board">Sprint 42</div><script>alert(1)</script>', css: "#board { padding: 8px; }", js: "window.molisCustomBlock.onRefresh(() => {});" } },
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

  // Run the shipped inline bridge as an isolated document. The first paint
  // receives public color roles only, before a MessagePort reply can arrive.
  const applied = new Map<string, string>();
  const documentElement = { style: { setProperty: (name: string, value: string) => applied.set(name, value) }, getBoundingClientRect: () => ({ height: 120 }) };
  const script = iframe.srcdoc.split("<script>")[1]!.split("</script>")[0]!;
  const bridgeDoc = Object.assign(new EventTarget(), { documentElement, body: { scrollHeight: 120 } });
  const bridgeWin = Object.assign(new EventTarget(), { parent: { postMessage() {} } }) as EventTarget & { parent: { postMessage(): void }; molisCustomBlock?: { invokeAction(ref: unknown, input: unknown): Promise<unknown> } };
  const sentMessages: unknown[] = [];
  let helloOnMessage: ((event: { data: unknown; ports: unknown[] }) => void) | null = null;
  vm.runInNewContext(script, {
    document: bridgeDoc,
    window: bridgeWin,
    navigator: {},
    MessageChannel: class {
      port1 = { start() {}, close() {}, set onmessage(fn: ((event: { data: unknown; ports: unknown[] }) => void) | null) { helloOnMessage = fn; } };
      port2 = {};
    },
  });
  assert.deepEqual(applied, new Map([
    ["--ink", "#241905"], ["--accent", "#937b64"], ["--mist", "color-mix(in srgb, #241905 4%, transparent)"],
    ["--font", "sans-serif"], ["--scheme", "light"],
  ]));
  // P2-2: Without navigator.userActivation, the bridge fails closed (pressed: false) until a trusted pointerdown/keydown occurs.
  assert.ok(bridgeWin.molisCustomBlock && helloOnMessage);
  const channel = { start() {}, postMessage: (msg: unknown) => { sentMessages.push(msg); }, onmessage: null as ((event: { data: unknown }) => void) | null };
  (helloOnMessage as (event: { data: unknown; ports: unknown[] }) => void)({ data: { type: "molis-custom-block-connect" }, ports: [channel] });
  const listeners = new Map<string, Set<(event: { isTrusted: boolean }) => void>>();
  const origAdd = bridgeWin.addEventListener.bind(bridgeWin);
  // Capture listeners installed by the bridge via a lightweight EventTarget-compatible stub on a second VM run.
  const sentMessages2: unknown[] = [];
  let hello2: ((event: { data: unknown; ports: unknown[] }) => void) | null = null;
  const bridgeWin2 = {
    parent: { postMessage() {} },
    addEventListener(type: string, fn: (event: { isTrusted: boolean }) => void) {
      let set = listeners.get(type); if (!set) listeners.set(type, set = new Set()); set.add(fn);
    },
    molisCustomBlock: undefined as { invokeAction(ref: unknown, input: unknown): Promise<unknown> } | undefined,
  };
  void origAdd;
  vm.runInNewContext(script, {
    document: bridgeDoc,
    window: bridgeWin2,
    navigator: {},
    MessageChannel: class {
      port1 = { start() {}, close() {}, set onmessage(fn: ((event: { data: unknown; ports: unknown[] }) => void) | null) { hello2 = fn; } };
      port2 = {};
    },
  });
  const channel2 = { start() {}, postMessage: (msg: unknown) => { sentMessages2.push(msg); }, onmessage: null as ((event: { data: unknown }) => void) | null };
  (hello2 as unknown as (event: { data: unknown; ports: unknown[] }) => void)({ data: { type: "molis-custom-block-connect" }, ports: [channel2] });
  void bridgeWin2.molisCustomBlock!.invokeAction({ provider_id: "p", capability_id: "c" }, {}).catch(() => {});
  for (const fn of listeners.get("pointerdown") ?? []) fn({ isTrusted: false });
  void bridgeWin2.molisCustomBlock!.invokeAction({ provider_id: "p", capability_id: "c" }, {}).catch(() => {});
  for (const fn of listeners.get("pointerdown") ?? []) fn({ isTrusted: true });
  void bridgeWin2.molisCustomBlock!.invokeAction({ provider_id: "p", capability_id: "c" }, {}).catch(() => {});
  const invokePosts = sentMessages2.filter((m): m is { type: string; pressed: boolean } => Boolean(m && typeof m === "object" && (m as { type?: string }).type === "invokeAction"));
  assert.deepEqual(invokePosts.map(m => m.pressed), [false, false, true], "bridge fails closed without UserActivation and accepts only trusted input");

  // Repainting with the same asset keeps the mounted iframe intact (reconcileSurfaceRows preserves [data-home-custom-slot]).
  await handle.sync();
  assert.equal(groups.querySelector("iframe.home-custom-block__frame"), iframe, "same custom_page asset keeps its live iframe across repaints");

  // The assistant, another tab or another device arranged the home: the open page draws that before it can save its old copy over it.
  const shell: EventTarget & { molisShellStreams?: Map<string, { readers: Set<{ frame(frame: ShellEventFrame): void }> }> } = win;
  assert.ok(shell.molisShellStreams);
  const readers = [...shell.molisShellStreams.values()].flatMap(stream => [...stream.readers]);
  const arrangedElsewhere = (seq: number) => { for (const reader of readers) reader.frame({ kind: "invalidate", plugin_uuid: SURFACES_PROVIDER_ID, partition_id: "proj-1", topics: ["home"], seq }); };
  arrangedElsewhere(1);
  await waitUntil(() => layoutReads.length === 1);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(groups.querySelector("iframe.home-custom-block__frame"), iframe, "a notice of the arrangement already shown changes nothing");
  kept = { can_undo: true, layout: { blocks: [{ id: "blk-1", name: "Sprint Board", hidden: true, kind: "piece", piece_id: "sprint-board" }] } };
  arrangedElsewhere(2);
  await waitUntil(() => groups.querySelector("[data-home-custom-slot]") === null);
  assert.deepEqual(layoutReads, ["read", "read"]);

  handle.dispose();
  assert.equal(groups.querySelector("iframe.home-custom-block__frame"), null, "dispose() tears down mounted custom_page iframes");
});

test("121-3: a suggested arrangement is listed once however often it is drawn, and only what stood in it when the person agreed was taken", async () => {
  const blocks: HomeBlock[] = [{ id: "a", kind: "text", body: "" }, { id: "b", kind: "text", body: "" }, { id: "c", kind: "text", body: "" }];
  const said: string[] = [], back: string[] = [], saves: HomeBlock[][] = [], ids = (items: readonly { id: string }[]) => items.map(item => item.id).join(" ");
  const answer = { blocks: [{ ref: "b1", width: 3 }, { ref: "b2", width: 3 }], in_order: false, away: ["b3"], why: "" };
  let next = (): unknown => answer;
  const asking = createAsking({
    records: () => ({ subject: (kind, id) => ({ kind, id }), interaction: list => ({ presented: items => said.push(`${list}: ${ids(items)}`), viewed: () => said.push("viewed"),
      chosen: (item, index) => said.push(`took ${index} ${item.id}`), dismissed: () => said.push("dismissed") }) }),
    read: async <Output>() => next() as Output, here: () => true, blocks: () => blocks, places: () => placesOf(blocks.map(block => ({ block, title: block.id, holds: "", empty: false })), []),
    content: () => undefined, data: () => ({ items: [], project: "" }) as never, put: () => {}, save: next => { saves.push(next); }, reason: String, redraw: () => { asking?.proposal(); }, pressed: () => false, proposed: () => {}, returned: request => { back.push(request); }, fault: () => "1", asks: () => {},
  });
  await asking.arrange("排一下");
  asking.proposal(); asking.proposal();
  asking.leaveOut(0);
  assert.deepEqual([said, saves.length], [["home-arrange: changed:a changed:b away:c"], 0], "drawn again and one left out: still one listing, nothing taken");
  asking.agree();
  assert.deepEqual(said.splice(0).slice(1), ["took 0 changed:b", "took 1 away:c"]);
  assert.equal(saves.length, 1);
  await asking.arrange("再排一下"); await asking.arrange("换一种"); asking.drop(); asking.drop();
  assert.deepEqual(said.splice(0).filter(line => !line.startsWith("home-arrange")), ["dismissed", "dismissed"], "asked again, then closed: each suggestion is let go once");
  // Asked to go on from the one that stands: what it suggested stays, with the new answer on top, and one taking takes both.
  const answers = [{ blocks: [{ ref: "b1", width: 3 }], in_order: false, away: [], why: "一" }, { blocks: [{ ref: "b2", width: 4 }], in_order: false, away: [], why: "二" }];
  next = () => answers.shift()!;
  await asking.arrange("先改一处"); await asking.arrange("再改一处");
  assert.deepEqual([asking.proposal()!.why, asking.proposal()!.blocks.map(block => block.width)], ["二", [3, 4, undefined]]);
  asking.drop(); said.length = 0; next = () => answer;
  await asking.arrange("排一下"); for (let left = 0; left < 3; left++) asking.leaveOut(0);
  // Words nothing came of go back to where they were written; ones that were followed by others do not.
  assert.deepEqual(back, []);
  next = () => { throw new Error("refused"); };
  await asking.arrange("排不出来");
  next = () => new Promise(() => {});
  void asking.arrange("先说的"); void asking.arrange("后说的"); asking.stop();
  assert.deepEqual(back, ["排不出来", "后说的"]);
  const held = Promise.withResolvers<typeof answer>();
  next = () => held.promise;
  const arranging = asking.arrange("A  首页\nB");
  asking.drop();
  asking.drop();
  held.resolve(answer);
  await arranging;
  assert.deepEqual(back, ["排不出来", "后说的", "A  首页\nB"]);
  assert.equal(asking.arranging(), null);
  assert.equal(asking.proposal(), null);
  asking.dispose();
  assert.deepEqual([said.at(-1), said.filter(line => line === "dismissed").length, saves.length], ["dismissed", 1, 1], "every change left out is a suggestion not taken");
});
