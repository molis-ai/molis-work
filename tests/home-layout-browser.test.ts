import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import type { BackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { SURFACES_PROVIDER_ID, type HomeBlock, type HomeLayout, type HomeLayoutState, type SurfaceBlockOffer } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { createAsking } from "../apps/workbench/src/browser/home/asking.js";
import { arrangedBlocks, changesBetween, placesOf, withoutChange } from "../apps/workbench/src/browser/home/proposal.js";
import { goingHtml, goingTasks } from "../apps/workbench/src/browser/home/going.js";
import { inkPath } from "@molis-ai/molis-work-plugin-sdk/browser";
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
  assert.equal(inkPath([10, 20]), "M10 20l.01 0");
  assert.equal(inkPath([0, 0, 10, 0]), "M0 0L10 0");
  assert.equal(inkPath([0, 0, 10, 0, 10, 10]), "M0 0Q10 0 10 5L10 10");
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
    location: loc, history: { replaceState() {}, pushState() {} }, setInterval: () => 0, clearInterval() {},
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
    molisWorkRequest: async () => ({ sessions: [], sources: [], total: 0 }),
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
  homeView.installLanguageText("en", [{ owner: "workbench", locale: "en", messages: { "workbench.position.could-not-read": "Couldn’t load this item." } }]);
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
  asking.dispose();
  assert.deepEqual([said.at(-1), said.filter(line => line === "dismissed").length, saves.length], ["dismissed", 1, 1], "every change left out is a suggestion not taken");
});

test("P1-19 consecutive drags/resizes while an earlier layout save is still in flight update DOM order immediately, clear inline style.order, and resist stale save replies", async t => {
  const resolveDir = fileURLToPath(new URL("../apps/workbench/src/browser", import.meta.url));
  const homeBundle = buildSync({
    stdin: {
      contents: `export * from "./project-home.js"; export { bindArranging } from "./home/arrange.js"; export { installLanguageText } from "./appearance-view.js";`,
      resolveDir,
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    globalName: "molisWorkHomeView",
  }).outputFiles[0]!.text;

  class CellEl extends EventTarget {
    tagName: string;
    ownerDocument: unknown;
    parentElement: CellEl | null = null;
    children: CellEl[] = [];
    attrs = new Map<string, string>();
    className = "";
    style: Record<string, string> = {};
    hidden = false;
    open = false;
    textContent = "";
    innerHtmlValue = "";
    offsetLeft = 0;
    offsetTop = 0;
    offsetWidth = 300;
    offsetHeight = 120;
    constructor(tag: string, ownerDocument: unknown) {
      super();
      this.tagName = tag.toUpperCase();
      this.ownerDocument = ownerDocument;
    }
    get isConnected(): boolean {
      for (let cur: CellEl | null = this; cur; cur = cur.parentElement) if (cur === doc.body) return true;
      return false;
    }
    get firstChild(): CellEl | null { return this.children[0] ?? null; }
    get firstElementChild(): CellEl | null { return this.children[0] ?? null; }
    get nextSibling(): CellEl | null { return this.nextElementSibling; }
    get nextElementSibling(): CellEl | null {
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
        const clean = part.replace(/^:scope\s*>\s*/u, "");
        if (clean === "[data-home-cell][data-home-width]") return this.attrs.has("data-home-cell") && this.attrs.has("data-home-width");
        if (clean === "[data-home-cell]") return this.attrs.has("data-home-cell");
        if (clean === "[data-home-grip]") return this.attrs.has("data-home-grip");
        if (clean === "[data-home-resize]") return this.attrs.has("data-home-resize");
        if (clean === "[data-home-group]") return this.attrs.has("data-home-group");
        if (clean === "[data-home-peek-error]") return this.attrs.has("data-home-peek-error");
        if (clean === "[data-home-control]" || clean === '[data-home-control="retry-peek"]') {
          return clean === "[data-home-control]" ? this.attrs.has("data-home-control") : this.attrs.get("data-home-control") === "retry-peek";
        }
        if (clean === "[hidden]") return this.hidden;
        if (clean === "button") return this.tagName === "BUTTON";
        if (clean.startsWith("[data-home-grip=\"")) return this.attrs.get("data-home-grip") === clean.slice(17, -2);
        return false;
      });
    }
    isEqualNode(other: CellEl | null): boolean {
      if (!other || this.tagName !== other.tagName || this.attrs.size !== other.attrs.size || this.children.length !== other.children.length) return false;
      for (const [k, v] of this.attrs) if (other.attrs.get(k) !== v) return false;
      return this.children.every((child, idx) => child.isEqualNode(other.children[idx] ?? null));
    }
    closest(selector: string): CellEl | null {
      for (let cur: CellEl | null = this; cur; cur = cur.parentElement) if (cur.matches(selector)) return cur;
      return null;
    }
    contains(target: unknown): boolean {
      for (let cur = target as CellEl | null; cur; cur = cur.parentElement) if (cur === this) return true;
      return false;
    }
    insertBefore(node: CellEl, before: CellEl | null) {
      node.remove();
      node.parentElement = this;
      const idx = before ? this.children.indexOf(before) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      return node;
    }
    append(...nodes: CellEl[]) { for (const node of nodes) this.insertBefore(node, null); }
    appendChild(node: CellEl) { return this.insertBefore(node, null); }
    before(...nodes: CellEl[]) { if (this.parentElement) for (const node of nodes) this.parentElement.insertBefore(node, this); }
    replaceChildren(...nodes: CellEl[]) {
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
    querySelectorAll(selector: string): CellEl[] {
      if (selector.startsWith(":scope > ")) {
        const rest = selector.slice(":scope > ".length);
        return this.children.filter(child => child.matches(rest));
      }
      const out: CellEl[] = [];
      const walk = (el: CellEl) => {
        for (const child of el.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector: string): CellEl | null { return this.querySelectorAll(selector)[0] ?? null; }
    getBoundingClientRect() { return { left: this.offsetLeft, top: this.offsetTop, width: this.offsetWidth, height: this.offsetHeight, right: this.offsetLeft + this.offsetWidth, bottom: this.offsetTop + this.offsetHeight }; }
    getAnimations() { return []; }
    animate() {}
    setPointerCapture() {}
    hasPointerCapture() { return false; }
    releasePointerCapture() {}
    focus() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
  }

  const parseCells = (html: string, ownerDoc: unknown): CellEl[] => {
    const out: CellEl[] = [];
    const re = /<div\b[^>]*class="home-cell[^"]*"[^>]*data-home-cell="([^"]+)"[^>]*data-home-width="([^"]+)"[^>]*>/gu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(html)) !== null) {
      const cell = new CellEl("div", ownerDoc);
      cell.setAttribute("class", "home-cell");
      cell.setAttribute("data-home-cell", m[1]!);
      cell.setAttribute("data-home-width", m[2]!);
      const grip = new CellEl("button", ownerDoc);
      grip.setAttribute("class", "home-cell__grip");
      grip.setAttribute("data-home-grip", m[1]!);
      cell.appendChild(grip);
      out.push(cell);
    }
    return out;
  };

  const loc = { origin: "http://127.0.0.1:4310", pathname: "/projects/proj-1/", search: "", hash: "", href: "http://127.0.0.1:4310/projects/proj-1/" };
  const win = Object.assign(new EventTarget(), {
    location: loc, history: { replaceState() {}, pushState() {} }, setInterval: () => 0, clearInterval() {},
    molisReflow: (_list: unknown, change: () => void) => change(),
    requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
    cancelAnimationFrame() {},
  });
  const doc = Object.assign(new EventTarget(), {
    documentElement: Object.assign(new CellEl("html", null), { lang: "en" }),
    hidden: false,
    activeElement: null as CellEl | null,
    location: loc,
    defaultView: win,
    body: null as CellEl | null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement(tag: string) {
      if (tag === "template") {
        let parsed: CellEl[] = [];
        return {
          set innerHTML(next: string) { parsed = parseCells(next, doc); },
          content: { querySelectorAll: () => [], get children() { return parsed; } },
        };
      }
      return new CellEl(tag, doc);
    },
  });
  doc.body = new CellEl("body", doc);
  const root = new CellEl("section", doc);
  const groups = new CellEl("div", doc);
  const status = new CellEl("div", doc);
  const margin = new CellEl("aside", doc);
  const version = new CellEl("div", doc);
  const peek = new CellEl("dialog", doc);
  const peekContent = new CellEl("div", doc);
  doc.body.appendChild(root);
  root.append(groups, status, margin, version, peek);
  peek.appendChild(peekContent);
  peek.querySelector = (sel: string) => sel === "[data-home-peek-content]" ? peekContent : CellEl.prototype.querySelector.call(peek, sel);
  root.querySelector = (sel: string) => ({
    "[data-home-groups]": groups,
    "[data-home-status]": status,
    "[data-home-margin]": margin,
    "[data-home-version]": version,
    "[data-home-peek]": peek,
  })[sel] ?? CellEl.prototype.querySelector.call(root, sel);

  class FakeMutationObserver { observe() {} disconnect() {} takeRecords() { return []; } }
  const textFn = Object.assign((key: string) => key, { text: (key: string) => key });
  const shownErrors: Array<{ el: CellEl; fallback?: string }> = [];
  const ctx = vm.createContext({
    window: win, document: doc, location: loc, history: win.history,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    HTMLElement: CellEl, Element: CellEl, Node: CellEl,
    HTMLInputElement: class {}, HTMLSelectElement: class {}, HTMLTextAreaElement: class {},
    MutationObserver: FakeMutationObserver,
    CustomEvent, Event, AbortController, AbortSignal, DOMException, URL, URLSearchParams, crypto,
    CSS: { escape: (v: string) => v },
    getComputedStyle: () => ({ gridTemplateColumns: "1fr 1fr 1fr 1fr 1fr 1fr", getPropertyValue: () => "" }),
    getSelection: () => ({ isCollapsed: true }),
    requestAnimationFrame: win.requestAnimationFrame,
    cancelAnimationFrame: win.cancelAnimationFrame,
    t: textFn,
    molisWorkRequest: Object.assign(async () => ({ sessions: [], sources: [], total: 0 }), {
      show: (el: CellEl, _error: unknown, fallback?: string) => {
        el.textContent = fallback ?? "failed";
        shownErrors.push({ el, fallback });
      },
    }),
    molisText: {
      locale: () => "en",
      text: (ref: { key?: string } | string) => typeof ref === "string" ? ref : ref.key ?? "",
      html: (ref: { key?: string } | string) => typeof ref === "string" ? ref : ref.key ?? "",
      date: (iso: string) => iso,
      number: (n: number) => String(n),
    },
    queueMicrotask, setTimeout, clearTimeout, console,
  });
  vm.runInContext(homeBundle, ctx);

  const initialBlocks: HomeBlock[] = [
    { id: "a", kind: "text", body: "Alpha" },
    { id: "b", kind: "text", body: "Beta" },
    { id: "c", kind: "text", body: "Gamma" },
  ];
  const homeDisplay = {
    slot: { kind: "home" },
    groups: [],
    corrections_revision: 0,
    layout: { can_undo: false, layout: { blocks: initialBlocks } },
    pieces: {},
    display: { owners: {}, rows: [] },
  };
  const savedPayloads: HomeLayout[] = [];
  const pendingSaves: Array<{ layout: HomeLayout; resolve(value: unknown): void }> = [];
  let failClick = false;
  const homeView = vm.runInContext("molisWorkHomeView", ctx) as {
    installLanguageText(locale: string, packs: readonly unknown[]): void;
    mountHome(host: Record<string, unknown>): { sync(): Promise<void>; dispose(): void };
    bindArranging(groups: unknown, port: Record<string, unknown>): { dispose(): void };
  };
  homeView.installLanguageText("en", [{ owner: "workbench", locale: "en", messages: { "workbench.position.could-not-read": "Couldn’t load this item." } }]);
  const handle = homeView.mountHome({
    shown: () => true,
    root,
    read: async (suffix: string, body: { layout?: { change: string; layout?: HomeLayout } }) => {
      if (suffix === "/click") {
        if (failClick) throw Object.assign(new Error("boom"), { status: 500 });
        return {
          kind: "peek",
          row: {
            owner: "plugin-a",
            subject: { kind: "task", id: "t-1" },
            declaration: { fields: [] },
            read: { state: "unreadable" },
          },
        };
      }
      if (body.layout?.change === "save" && body.layout.layout) {
        savedPayloads.push(body.layout.layout);
        const deferred = Promise.withResolvers<unknown>();
        pendingSaves.push({ layout: body.layout.layout, resolve: deferred.resolve });
        return deferred.promise;
      }
      return homeDisplay;
    },
    navigationFrom: () => () => false,
    market() {}, picker() {}, write() {},
    settingsHref: (section: string) => `/settings/${section}`,
    offers: () => ({ refresh() {}, clear() {} }),
    projectKey: "proj-1",
    translate: (key: string) => key,
    receipt() {}, changed() {},
    offerApi: async () => ({}),
    words: async () => {},
    keepWords: async () => {},
  });
  t.after(() => handle.dispose());
  await handle.sync();

  const domOrder = () => groups.querySelectorAll(":scope > [data-home-cell][data-home-width]").map(cell => cell.dataset.homeCell);
  const inlineOrders = () => groups.children.map(child => child.style.order ?? "");
  assert.deepEqual(domOrder(), ["a", "b", "c"]);

  // Move 1: move "c" up before "b" via keyboard grip -> Save 1 starts in-flight.
  const grip = (id: string) => groups.querySelector(`[data-home-grip="${id}"]`)!;
  const keyMove = (id: string, key: string) => {
    const ev = Object.assign(new Event("keydown"), { key, metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
    Object.defineProperty(ev, "target", { value: grip(id) });
    groups.dispatchEvent(ev);
  };
  keyMove("c", "ArrowUp");
  assert.deepEqual(domOrder(), ["a", "c", "b"], "1st move updates DOM child order immediately");
  assert.deepEqual(inlineOrders(), ["", "", ""], "no stale inline style.order after 1st move");
  assert.equal(pendingSaves.length, 1, "Save 1 is in flight");

  // Move 2 while Save 1 is STILL in flight: move "c" up again before "a".
  keyMove("c", "ArrowUp");
  assert.deepEqual(domOrder(), ["c", "a", "b"], "2nd consecutive move during in-flight Save 1 updates DOM order immediately");
  assert.deepEqual(inlineOrders(), ["", "", ""], "no stale inline style.order after 2nd move");

  // Move 3 while Save 1 is STILL in flight: move "b" up before "a".
  keyMove("b", "ArrowUp");
  assert.deepEqual(domOrder(), ["c", "b", "a"], "3rd consecutive move during in-flight Save 1 updates DOM order immediately");
  assert.deepEqual(inlineOrders(), ["", "", ""]);
  assert.equal(pendingSaves.length, 1, "Save 2/3 remain serialized behind Save 1 in inTurn");

  // Now resolve Save 1 with its older layout ["a", "c", "b"]: MUST NOT revert the newer optimistic DOM ["c", "b", "a"]!
  pendingSaves.shift()!.resolve({ layout: savedPayloads[0], can_undo: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(domOrder(), ["c", "b", "a"], "completing superseded Save 1 must not clobber optimistic DOM order");
  assert.equal(pendingSaves.length, 1, "Save 2 started after Save 1 finished");

  // Drain Save 2 & Save 3.
  pendingSaves.shift()!.resolve({ layout: savedPayloads[1], can_undo: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(domOrder(), ["c", "b", "a"]);
  assert.equal(pendingSaves.length, 1, "Save 3 started after Save 2 finished");
  pendingSaves.shift()!.resolve({ layout: savedPayloads[2], can_undo: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(domOrder(), ["c", "b", "a"]);
  assert.deepEqual(Array.from(savedPayloads.at(-1)!.blocks).filter(b => ["a", "b", "c"].includes(b.id)).map(b => b.id), ["c", "b", "a"]);

  // Also test arrange.ts commit() fallback when a caller defers `drawn`: pointer drag commits DOM order & clears style.order immediately on drop.
  const isolatedGroups = new CellEl("div", doc);
  doc.body.appendChild(isolatedGroups);
  const mkCell = (id: string, top: number) => {
    const cell = new CellEl("div", doc);
    cell.setAttribute("data-home-cell", id);
    cell.setAttribute("data-home-width", "6");
    cell.offsetTop = top;
    cell.offsetHeight = 100;
    const g = new CellEl("button", doc);
    g.setAttribute("data-home-grip", id);
    cell.appendChild(g);
    isolatedGroups.appendChild(cell);
    return { cell, g };
  };
  mkCell("x", 0);
  const c2 = mkCell("y", 120);
  // Keep dynamic slot positioned at c2's initial slot so dragging c2 up to y=10 crosses onto c1.
  const origCreateEl = doc.createElement.bind(doc);
  doc.createElement = (tag: string) => {
    const el = origCreateEl(tag) as CellEl;
    if (tag === "div") el.offsetTop = 120;
    return el;
  };
  const deferredEdits: unknown[] = [];
  const arr = homeView.bindArranging(isolatedGroups, {
    blocks: () => [{ id: "x", kind: "text", body: "" }, { id: "y", kind: "text", body: "" }],
    edit: (change: unknown) => { deferredEdits.push(change); /* intentionally do NOT call drawn synchronously */ },
    open() {},
    customizing: () => true,
    rest() {},
  });
  t.after(() => arr.dispose());
  const pdown = Object.assign(new Event("pointerdown"), { button: 0, isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 50, clientY: 160, preventDefault() {} });
  Object.defineProperty(pdown, "target", { value: c2.g });
  isolatedGroups.dispatchEvent(pdown);
  doc.dispatchEvent(Object.assign(new Event("pointermove"), { pointerId: 1, clientX: 50, clientY: 10 }));
  doc.dispatchEvent(Object.assign(new Event("pointerup"), { pointerId: 1, clientX: 50, clientY: 10 }));
  assert.equal(deferredEdits.length, 1);
  assert.deepEqual(isolatedGroups.children.map(n => n.dataset.homeCell), ["y", "x"], "arrange.ts commits DOM order immediately even when port.edit defers drawn");
  assert.deepEqual(isolatedGroups.children.map(n => n.style.order ?? ""), ["", ""], "arrange.ts clears inline style.order on drop");
});

test("P2-9③ peek retry error renders inside <dialog data-home-peek> rather than behind the inert backdrop [data-home-status]", async t => {
  const resolveDir = fileURLToPath(new URL("../apps/workbench/src/browser", import.meta.url));
  const homeBundle = buildSync({
    stdin: {
      contents: `export * from "./project-home.js"; export { installLanguageText } from "./appearance-view.js";`,
      resolveDir,
      loader: "ts",
    },
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "molisWorkHomeView",
  }).outputFiles[0]!.text;

  class PeekEl extends EventTarget {
    tagName: string; ownerDocument: unknown; parentElement: PeekEl | null = null; children: PeekEl[] = [];
    attrs = new Map<string, string>(); className = ""; style: Record<string, string> = {};
    hidden = false; open = false; textContent = ""; innerHtmlValue = "";
    constructor(tag: string, ownerDocument: unknown) { super(); this.tagName = tag.toUpperCase(); this.ownerDocument = ownerDocument; }
    get isConnected(): boolean { for (let c: PeekEl | null = this; c; c = c.parentElement) if (c === doc.body) return true; return false; }
    get firstElementChild() { return this.children[0] ?? null; }
    get nextElementSibling(): PeekEl | null { const i = this.parentElement?.children.indexOf(this) ?? -1; return i >= 0 ? this.parentElement!.children[i + 1] ?? null : null; }
    get attributes() { return [...this.attrs.entries()].map(([name, value]) => ({ name, value })); }
    get dataset(): Record<string, string | undefined> {
      return new Proxy({}, {
        get: (_t, p: string) => this.attrs.get("data-" + p.replace(/[A-Z]/gu, c => "-" + c.toLowerCase())),
        set: (_t, p: string, v: string) => { this.attrs.set("data-" + p.replace(/[A-Z]/gu, c => "-" + c.toLowerCase()), String(v)); return true; },
      });
    }
    get innerHTML() { return this.innerHtmlValue; }
    set innerHTML(next: string) {
      this.innerHtmlValue = next;
      this.children = [];
      for (const m of next.matchAll(/data-home-control="([^"]+)"/gu)) {
        const btn = new PeekEl("button", this.ownerDocument);
        btn.setAttribute("data-home-control", m[1]!);
        this.appendChild(btn);
      }
    }
    get outerHTML() { return `<${this.tagName.toLowerCase()}>${this.innerHtmlValue}</${this.tagName.toLowerCase()}>`; }
    getAttribute(n: string) { return this.attrs.get(n) ?? null; }
    setAttribute(n: string, v: string) { this.attrs.set(n, String(v)); if (n === "class") this.className = String(v); }
    removeAttribute(n: string) { this.attrs.delete(n); }
    hasAttribute(n: string) { return this.attrs.has(n); }
    toggleAttribute(n: string, f?: boolean) { const on = f ?? !this.attrs.has(n); if (on) this.attrs.set(n, ""); else this.attrs.delete(n); return on; }
    classList = { add() {}, remove() {}, toggle() { return true; }, contains: () => false };
    matches(sel: string) {
      return sel.split(",").map(s => s.trim()).some(p => {
        if (p === "[data-home-control]") return this.attrs.has("data-home-control");
        if (p === '[data-home-control="retry-peek"]') return this.attrs.get("data-home-control") === "retry-peek";
        if (p === "[data-home-peek-error]") return this.attrs.has("data-home-peek-error");
        if (p === "[data-home-row-peek]") return this.attrs.has("data-home-row-peek");
        if (p === '[data-home-row-peek], [data-home-row-open]') return this.attrs.has("data-home-row-peek");
        if (p === ".mw-presentation__row-title" || p === '.mw-presentation__row-title[aria-haspopup="dialog"]') return this.className.includes("mw-presentation__row-title");
        if (p === "[hidden]") return this.hidden;
        if (p === "p") return this.tagName === "P";
        return false;
      });
    }
    isEqualNode() { return false; }
    closest(sel: string): PeekEl | null { for (let c: PeekEl | null = this; c; c = c.parentElement) if (c.matches(sel)) return c; return null; }
    contains(t: unknown): boolean { for (let c = t as PeekEl | null; c; c = c.parentElement) if (c === this) return true; return false; }
    insertBefore(n: PeekEl, b: PeekEl | null) { n.remove(); n.parentElement = this; const i = b ? this.children.indexOf(b) : -1; if (i >= 0) this.children.splice(i, 0, n); else this.children.push(n); return n; }
    append(...ns: PeekEl[]) { for (const n of ns) this.insertBefore(n, null); }
    appendChild(n: PeekEl) { return this.insertBefore(n, null); }
    before(...ns: PeekEl[]) { if (this.parentElement) for (const n of ns) this.parentElement.insertBefore(n, this); }
    replaceChildren(...ns: PeekEl[]) { for (const c of [...this.children]) c.parentElement = null; this.children = []; for (const n of ns) this.appendChild(n); }
    remove() { if (!this.parentElement) return; const i = this.parentElement.children.indexOf(this); if (i >= 0) this.parentElement.children.splice(i, 1); this.parentElement = null; }
    querySelectorAll(sel: string): PeekEl[] { const out: PeekEl[] = []; const w = (e: PeekEl) => { for (const c of e.children) { if (c.matches(sel)) out.push(c); w(c); } }; w(this); return out; }
    querySelector(sel: string): PeekEl | null { return this.querySelectorAll(sel)[0] ?? null; }
    focus() {}
    showModal() { this.open = true; }
    close() { this.open = false; }
  }
  const loc = { origin: "http://127.0.0.1:4310", pathname: "/projects/proj-1/", search: "", hash: "", href: "http://127.0.0.1:4310/projects/proj-1/" };
  const win = Object.assign(new EventTarget(), { location: loc, history: { replaceState() {}, pushState() {} }, setInterval: () => 0, clearInterval() {} });
  const doc = Object.assign(new EventTarget(), {
    documentElement: new PeekEl("html", null), hidden: false, activeElement: null, location: loc, defaultView: win, body: null as PeekEl | null,
    querySelector: () => null, querySelectorAll: () => [],
    createElement(tag: string) {
      if (tag === "template") {
        let parsed: PeekEl[] = [];
        return {
          set innerHTML(next: string) {
            const rowMatch = /data-home-row-peek="([^"]+)"/u.exec(next);
            if (!rowMatch) { parsed = []; return; }
            const row = new PeekEl("div", doc);
            row.setAttribute("data-home-row-peek", rowMatch[1]!.replace(/&quot;/gu, '"'));
            const title = new PeekEl("span", doc);
            title.setAttribute("class", "mw-presentation__row-title");
            row.appendChild(title);
            parsed = [row];
          },
          content: { querySelectorAll: () => [], get children() { return parsed; } },
        };
      }
      return new PeekEl(tag, doc);
    },
  });
  doc.body = new PeekEl("body", doc);
  const root = new PeekEl("section", doc), groups = new PeekEl("div", doc), status = new PeekEl("div", doc);
  const margin = new PeekEl("aside", doc), version = new PeekEl("div", doc), peek = new PeekEl("dialog", doc), peekContent = new PeekEl("div", doc);
  doc.body.appendChild(root); root.append(groups, status, margin, version, peek); peek.appendChild(peekContent);
  peek.querySelector = (s: string) => s === "[data-home-peek-content]" ? peekContent : PeekEl.prototype.querySelector.call(peek, s);
  root.querySelector = (s: string) => ({ "[data-home-groups]": groups, "[data-home-status]": status, "[data-home-margin]": margin, "[data-home-version]": version, "[data-home-peek]": peek })[s] ?? PeekEl.prototype.querySelector.call(root, s);

  const ctx = vm.createContext({
    window: win, document: doc, location: loc, history: win.history,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    HTMLElement: PeekEl, Element: PeekEl, Node: PeekEl,
    HTMLInputElement: class {}, HTMLSelectElement: class {}, HTMLTextAreaElement: class {},
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    CustomEvent, Event, AbortController, AbortSignal, DOMException, URL, URLSearchParams, crypto,
    CSS: { escape: (v: string) => v }, getSelection: () => ({ isCollapsed: true }),
    t: Object.assign((k: string) => k, { text: (k: string) => k }),
    molisWorkRequest: Object.assign(async () => ({ sessions: [], sources: [], total: 0 }), { show: (el: PeekEl, _e: unknown, fb?: string) => { el.textContent = fb ?? "failed"; } }),
    molisText: { locale: () => "en", text: (r: { key?: string } | string) => typeof r === "string" ? r : r.key ?? "", html: (r: { key?: string } | string) => typeof r === "string" ? r : r.key ?? "", date: (s: string) => s, number: String },
    queueMicrotask, setTimeout, clearTimeout, console,
  });
  vm.runInContext(homeBundle, ctx);
  const homeView = vm.runInContext("molisWorkHomeView", ctx) as {
    installLanguageText(locale: string, packs: readonly unknown[]): void;
    mountHome(host: Record<string, unknown>): { sync(): Promise<void>; dispose(): void };
  };
  homeView.installLanguageText("en", [{ owner: "workbench", locale: "en", messages: { "workbench.position.could-not-read": "Couldn’t load this item." } }]);
  let clickCount = 0;
  const okRow = {
    owner: "plugin-a",
    subject: { kind: "task", id: "t-1" },
    declaration: { kind: "task", version: 1, title: { literal: "Tasks" }, fields: [{ key: "title", role: "title", kind: "text", label: { literal: "Title" } }], forms: ["row"] },
    read: { state: "ok", values: { title: "Task 1" } },
  };
  const unreadableRow = { ...okRow, read: { state: "unreadable" } };
  const handle = homeView.mountHome({
    shown: () => true, root,
    read: async (suffix: string) => {
      if (suffix === "/click") {
        clickCount += 1;
        if (clickCount === 1) return { kind: "peek", row: unreadableRow };
        throw Object.assign(new Error("server unavailable"), { status: 503 });
      }
      return {
        slot: { kind: "home" },
        groups: [{ id: "g1", kind: "plugin", owner_plugin_id: "plugin-a", state: "ok", items: [{ owner_plugin_id: "plugin-a", subject: { kind: "task", id: "t-1" }, form: "row", actions: [{ ref: "peek" }] }] }],
        corrections_revision: 0,
        display: { owners: { "plugin-a": { name: "Plugin A", icon: "package" } }, rows: [okRow] },
      };
    },
    navigationFrom: () => () => false, market() {}, picker() {}, write() {},
    settingsHref: () => "#", offers: () => ({ refresh() {}, clear() {} }),
    projectKey: "proj-1", translate: (k: string) => k, receipt() {}, changed() {},
    offerApi: async () => ({}), words: async () => {}, keepWords: async () => {},
  });
  t.after(() => handle.dispose());
  await handle.sync();

  // Click the row to open the peek modal showing unreadable state + retry button.
  const rowTitle = groups.querySelector('.mw-presentation__row-title[aria-haspopup="dialog"]');
  assert.ok(rowTitle, `expected rowTitle, groups children=${groups.children.length}`);
  const openClick = new Event("click");
  Object.defineProperty(openClick, "target", { value: rowTitle });
  root.dispatchEvent(openClick);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(peek.open, true, `clickCount=${clickCount}, status=${status.innerHTML}, peekHtml=${peekContent.innerHTML}`);
  const retryButton = peekContent.querySelector('[data-home-control="retry-peek"]');
  assert.ok(retryButton, "unreadable peek renders retry-peek button");

  // Click retry inside the modal dialog -> fails with 503 -> error MUST appear inside peekContent, NOT behind backdrop in status!
  const retryClick = new Event("click");
  Object.defineProperty(retryClick, "target", { value: retryButton });
  root.dispatchEvent(retryClick);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(peek.open, true);
  const modalError = peekContent.querySelector("[data-home-peek-error]");
  assert.ok(modalError, "retry error must render inside <dialog data-home-peek>");
  assert.equal(modalError.getAttribute("role"), "alert");
  assert.equal(modalError.textContent, "Couldn’t load this item.");
  assert.equal(status.innerHTML, "", "status behind inert modal backdrop must remain untouched");
});

test("P2-6③ createClientLoader localizes load failures via common.error.unavailable and evicts failed/null/throwing loads so retries succeed", async () => {
  const { createClientLoader } = await import("../apps/workbench/src/browser/client-loader.js");
  const scripts: Array<{ src: string; onload?: () => void; onerror?: () => void; removed: boolean; remove(): void }> = [];
  const savedDoc = (globalThis as { document?: unknown }).document;
  const savedT = (globalThis as { t?: unknown }).t;
  (globalThis as { t?: unknown }).t = { text: (key: string) => key === "common.error.unavailable" ? "服务暂时不可用" : key };
  (globalThis as { document?: unknown }).document = {
    createElement: () => {
      const s = { src: "", removed: false, remove() { this.removed = true; } };
      scripts.push(s);
      return s;
    },
    head: { append() {} },
  };
  try {
    let mode: "error" | "null" | "throw" | "ok" = "error";
    const load = createClientLoader("/assets/test-client.js", () => {
      if (mode === "null") return undefined as unknown as { ok: true };
      if (mode === "throw") throw new Error("raw init crash");
      return { ok: true as const };
    }, "Hardcoded English must not surface");

    // 1. Network error -> localized error & evicted cache.
    const p1 = load();
    scripts.at(-1)!.onerror!();
    await assert.rejects(p1, err => (err as Error).message === "服务暂时不可用");
    assert.equal(scripts.at(-1)!.removed, true);

    // 2. Null export on onload -> localized error & evicted cache.
    mode = "null";
    const p2 = load();
    scripts.at(-1)!.onload!();
    await assert.rejects(p2, err => (err as Error).message === "服务暂时不可用");
    assert.equal(scripts.at(-1)!.removed, true);

    // 3. Init throws synchronously on onload -> localized error & evicted cache.
    mode = "throw";
    const p3 = load();
    scripts.at(-1)!.onload!();
    await assert.rejects(p3, err => (err as Error).message === "服务暂时不可用");
    assert.equal(scripts.at(-1)!.removed, true);

    // 4. Retry succeeds cleanly and caches the resolved client.
    mode = "ok";
    const p4 = load();
    scripts.at(-1)!.onload!();
    assert.deepEqual(await p4, { ok: true });
    assert.equal(scripts.length, 4);
    assert.deepEqual(await load(), { ok: true });
    assert.equal(scripts.length, 4, "resolved client remains cached");
  } finally {
    (globalThis as { document?: unknown }).document = savedDoc;
    (globalThis as { t?: unknown }).t = savedT;
  }
});

test("mountHome cleans up shell-event stream and timers if initialization throws halfway through, isolates rollback errors, and avoids double-dispose", async () => {
  const resolveDir = fileURLToPath(new URL("../apps/workbench/src/browser", import.meta.url));
  const homeBundle = buildSync({
    stdin: {
      contents: `export { mountHome } from "./project-home.js";`,
      resolveDir,
      loader: "ts",
    },
    bundle: true,
    write: false,
    platform: "browser",
    format: "iife",
    globalName: "molisWorkHomeView",
  }).outputFiles[0]!.text;

  const activeTimers = new Set<number>();
  let nextTimerId = 1;
  const fakeSetTimeout = () => {
    const id = nextTimerId++;
    activeTimers.add(id);
    return id;
  };
  const fakeClearTimeout = (id?: number) => {
    if (id !== undefined) activeTimers.delete(id);
  };

  class StubEl extends EventTarget {
    ownerDocument: unknown;
    parentElement: StubEl | null = null;
    dataset: Record<string, string> = {};
    hidden = false;
    open = false;
    innerHTML = "";
    textContent = "";
    isConnected = true;
    classList = { add() {}, remove() {}, toggle() { return true; }, contains: () => false };
    constructor(ownerDocument: unknown) { super(); this.ownerDocument = ownerDocument; }
    closest() { return null; }
    contains() { return false; }
    querySelector(_sel: string): StubEl | null { return null; }
    querySelectorAll() { return []; }
    replaceChildren() {}
    setAttribute() {}
    removeAttribute() {}
    toggleAttribute() { return false; }
    close() { this.open = false; }
  }

  const makeHarness = (withInterval: boolean) => {
    const loc = { origin: "http://127.0.0.1:4310", pathname: "/projects/proj-1/", search: "", hash: "", href: "http://127.0.0.1:4310/projects/proj-1/" };
    const win = Object.assign(new EventTarget(), {
      location: loc,
      history: { replaceState() {}, pushState() {} },
      molisShellStreams: undefined as Map<string, unknown> | undefined,
      ...(withInterval ? { setInterval: () => 0, clearInterval() {} } : {}),
    });
    const doc = Object.assign(new EventTarget(), {
      documentElement: { lang: "en" },
      hidden: false,
      activeElement: null,
      location: loc,
      defaultView: win,
      body: null as StubEl | null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => new StubEl(doc),
    });
    doc.body = new StubEl(doc);
    const root = new StubEl(doc), groups = new StubEl(doc), status = new StubEl(doc);
    const margin = new StubEl(doc), version = new StubEl(doc), peek = new StubEl(doc), peekContent = new StubEl(doc);
    peek.querySelector = (sel: string) => sel === "[data-home-peek-content]" ? peekContent : null;
    root.querySelector = (sel: string) => ({
      "[data-home-groups]": groups,
      "[data-home-status]": status,
      "[data-home-margin]": margin,
      "[data-home-version]": version,
      "[data-home-peek]": peek,
    })[sel] ?? null;

    const ctx = vm.createContext({
      window: win,
      document: doc,
      location: loc,
      history: win.history,
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      HTMLElement: StubEl,
      Element: StubEl,
      Node: StubEl,
      HTMLInputElement: class {},
      HTMLSelectElement: class {},
      HTMLTextAreaElement: class {},
      MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
      CustomEvent,
      Event,
      AbortController,
      AbortSignal,
      DOMException,
      URL,
      URLSearchParams,
      crypto,
      CSS: { escape: (v: string) => v },
      t: Object.assign((k: string) => k, { text: (k: string) => k }),
      molisWorkRequest: { show() {} },
      queueMicrotask,
      setTimeout: fakeSetTimeout,
      clearTimeout: fakeClearTimeout,
      console,
    });
    vm.runInContext(homeBundle, ctx);
    const homeView = vm.runInContext("molisWorkHomeView", ctx) as {
      mountHome(host: Record<string, unknown>): { dispose(): void };
    };
    return { win, root, homeView };
  };

  // 1. Mid-mount throw (exact f522dde13d missing-setInterval failure) + a throwing later cleanup during rollback:
  // rollback must isolate the secondary throw, still close molisShellStreams and offers, and rethrow the original TypeError.
  const failing = makeHarness(false);
  const origRemove = failing.root.removeEventListener.bind(failing.root);
  failing.root.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) => {
    origRemove(type, listener, options);
    if (type === "molis-work:view-refresh") throw new Error("secondary cleanup failure");
  }) as typeof failing.root.removeEventListener;
  let rollbackOffersCleared = 0;
  assert.throws(() => failing.homeView.mountHome({
    shown: () => true,
    root: failing.root,
    read: async () => ({}),
    navigationFrom: () => () => false,
    market() {},
    settingsHref: () => "#",
    offers: () => ({ refresh() {}, clear() { rollbackOffersCleared += 1; throw new Error("offers clear failure"); } }),
    projectKey: "proj-1",
    translate: (k: string) => k,
    receipt() {},
    changed() {},
    offerApi: async () => ({}),
    words: async () => {},
  }), /setInterval/);

  // Flush microtasks from the aborted shell-event-stream connect() so any leaked reconnect timer would surface.
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(failing.win.molisShellStreams, "shell-event stream map was instantiated before the mid-mount throw");
  assert.equal(failing.win.molisShellStreams.size, 0, "failed mountHome must close and remove its shell-event stream even when a later cleanup throws");
  assert.equal(rollbackOffersCleared, 1, "failed mountHome must still roll back host.offers()");
  assert.equal(activeTimers.size, 0, "failed mountHome must leave zero pending reconnect timers");

  // 2. Normal mount + dispose() tears down each resource at most once (no double offers.clear()).
  const normal = makeHarness(true);
  let normalOffersCleared = 0;
  const mounted = normal.homeView.mountHome({
    shown: () => false,
    root: normal.root,
    read: async () => ({}),
    navigationFrom: () => () => false,
    market() {},
    settingsHref: () => "#",
    offers: () => ({ refresh() {}, clear() { normalOffersCleared += 1; } }),
    projectKey: "proj-1",
    translate: (k: string) => k,
    receipt() {},
    changed() {},
    offerApi: async () => ({}),
    words: async () => {},
  });
  assert.ok(normal.win.molisShellStreams, "shell-event stream map instantiated on normal mount");
  assert.equal(normal.win.molisShellStreams.size, 1, "shell-event stream is active before dispose()");
  mounted.dispose();
  assert.equal(normalOffersCleared, 1, "normal dispose() must invoke offers.clear() once, not twice");
  assert.equal(normal.win.molisShellStreams.size, 0, "normal dispose() closes shell-event stream");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(activeTimers.size, 0, "normal dispose() leaves zero pending timers");
});

test("P1-13 project-home.ts readSessions clears on 401/403, guards stale replies and drop(), and reacts to scope-changed and BroadcastChannel", async t => {
  const resolveDir = fileURLToPath(new URL("../apps/workbench/src/browser", import.meta.url));
  const homeBundle = buildSync({
    stdin: { contents: `export * from "./project-home.js"; export { installLanguageText } from "./appearance-view.js";`, resolveDir, loader: "ts" },
    bundle: true, write: false, platform: "browser", format: "iife", globalName: "molisWorkHomeView",
  }).outputFiles[0]!.text;

  class HomeEl extends EventTarget {
    tagName: string; ownerDocument: unknown; parentElement: HomeEl | null = null; children: HomeEl[] = [];
    attrs = new Map<string, string>(); className = ""; style: Record<string, string> = {};
    hidden = false; open = false; textContent = ""; innerHtmlValue = "";
    constructor(tag: string, ownerDocument: unknown) { super(); this.tagName = tag.toUpperCase(); this.ownerDocument = ownerDocument; }
    get isConnected(): boolean { for (let c: HomeEl | null = this; c; c = c.parentElement) if (c === doc.body) return true; return false; }
    get firstElementChild(): HomeEl | null { return this.children[0] ?? null; }
    get nextElementSibling(): HomeEl | null { if (!this.parentElement) return null; const i = this.parentElement.children.indexOf(this); return i >= 0 ? this.parentElement.children[i + 1] ?? null : null; }
    get attributes() { return [...this.attrs.entries()].map(([name, value]) => ({ name, value })); }
    get dataset(): Record<string, string | undefined> {
      return new Proxy({}, {
        get: (_t, prop: string) => this.attrs.get("data-" + prop.replace(/[A-Z]/gu, c => "-" + c.toLowerCase())),
        set: (_t, prop: string, val: string) => { this.attrs.set("data-" + prop.replace(/[A-Z]/gu, c => "-" + c.toLowerCase()), String(val)); return true; },
      });
    }
    get innerHTML() { return this.innerHtmlValue; }
    set innerHTML(next: string) { this.innerHtmlValue = next; }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, String(value)); if (name === "class") this.className = String(value); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    classList = {
      add: (...n: string[]) => { this.className = [...new Set([...this.className.split(/\s+/u).filter(Boolean), ...n])].join(" "); },
      remove: (...n: string[]) => { this.className = this.className.split(/\s+/u).filter(c => c && !n.includes(c)).join(" "); },
      toggle: (n: string, f?: boolean) => { if (f === false) this.classList.remove(n); else this.classList.add(n); return true; },
      contains: (n: string) => this.className.split(/\s+/u).includes(n),
    };
    matches(sel: string) {
      return sel.split(",").map(s => s.trim()).some(part => {
        if (part === '[data-home-group="sessions"]') return this.attrs.get("data-home-group") === "sessions";
        if (part === "[data-home-group]") return this.attrs.has("data-home-group");
        return false;
      });
    }
    isEqualNode(other: HomeEl | null) { return Boolean(other && this.tagName === other.tagName && this.innerHtmlValue === other.innerHtmlValue && this.attrs.get("data-home-group") === other.attrs.get("data-home-group")); }
    closest(sel: string) { for (let c: HomeEl | null = this; c; c = c.parentElement) if (c.matches(sel)) return c; return null; }
    contains(target: unknown) { for (let c = target as HomeEl | null; c; c = c.parentElement) if (c === this) return true; return false; }
    insertBefore(node: HomeEl, before: HomeEl | null) { node.remove(); node.parentElement = this; const i = before ? this.children.indexOf(before) : -1; if (i >= 0) this.children.splice(i, 0, node); else this.children.push(node); return node; }
    appendChild(node: HomeEl) { return this.insertBefore(node, null); }
    replaceChildren(...nodes: HomeEl[]) { for (const c of [...this.children]) c.parentElement = null; this.children = []; for (const n of nodes) this.appendChild(n); }
    remove() { if (!this.parentElement) return; const i = this.parentElement.children.indexOf(this); if (i >= 0) this.parentElement.children.splice(i, 1); this.parentElement = null; }
    querySelectorAll(sel: string): HomeEl[] { const out: HomeEl[] = []; const walk = (el: HomeEl) => { for (const c of el.children) { if (c.matches(sel)) out.push(c); walk(c); } }; walk(this); return out; }
    querySelector(sel: string): HomeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
    focus() {} close() { this.open = false; }
  }

  const channels = new Set<FakeBroadcastChannel>();
  class FakeBroadcastChannel extends EventTarget {
    closed = false;
    constructor(readonly name: string) { super(); channels.add(this); }
    postMessage(data: unknown) {
      for (const peer of channels) if (peer !== this && !peer.closed && peer.name === this.name) peer.dispatchEvent(Object.assign(new Event("message"), { data }));
    }
    close() { this.closed = true; channels.delete(this); }
  }

  const loc = { origin: "http://127.0.0.1:4310", pathname: "/projects/proj-1/", search: "", hash: "", href: "http://127.0.0.1:4310/projects/proj-1/" };
  const win = Object.assign(new EventTarget(), {
    location: loc, history: { replaceState() {}, pushState() {} }, setInterval: () => 1, clearInterval() {}, BroadcastChannel: FakeBroadcastChannel,
  });
  const doc = Object.assign(new EventTarget(), {
    documentElement: { lang: "en", dataset: { theme: "light", resolvedTheme: "light", uiSkin: "paper" } },
    hidden: false, visibilityState: "visible", activeElement: null, location: loc, defaultView: win, body: null as HomeEl | null,
    querySelector: () => null, querySelectorAll: () => [],
    createElement(tag: string) {
      if (tag === "template") {
        let parsed: HomeEl[] = [];
        return {
          set innerHTML(next: string) {
            parsed = [];
            const re = /<section\b[^>]*data-home-group="([^"]+)"[^>]*>([\s\S]*?)<\/section>/gu;
            let m: RegExpExecArray | null;
            while ((m = re.exec(next)) !== null) {
              const section = new HomeEl("section", doc);
              section.setAttribute("data-home-group", m[1]!);
              section.innerHTML = m[2]!;
              parsed.push(section);
            }
          },
          content: { querySelectorAll: () => [], get children() { return parsed; } },
        };
      }
      return new HomeEl(tag, doc);
    },
  });
  doc.body = new HomeEl("body", doc);
  const root = new HomeEl("section", doc), groups = new HomeEl("div", doc), status = new HomeEl("div", doc);
  const margin = new HomeEl("aside", doc), version = new HomeEl("div", doc), peek = new HomeEl("dialog", doc), peekContent = new HomeEl("div", doc);
  doc.body.appendChild(root); root.appendChild(groups); root.appendChild(status); root.appendChild(margin); root.appendChild(version); root.appendChild(peek); peek.appendChild(peekContent);
  peek.querySelector = (sel: string) => sel === "[data-home-peek-content]" ? peekContent : null;
  root.querySelector = (sel: string) => ({ "[data-home-groups]": groups, "[data-home-status]": status, "[data-home-margin]": margin, "[data-home-version]": version, "[data-home-peek]": peek })[sel] ?? null;

  const sessionPayload = (title: string) => ({
    sessions: [{
      session_key: "sk-1", title, activity: "idle", last_activity_at: "2026-12-30T01:00:00Z",
      identity: { native_id: "n-1" },
      tool: { entry_id: "claude-code", display_name: "Claude Code" },
      news: { new_count: 2, new_from: "p1", skipped: false, lost_at: null, total: 2 },
    }],
    sources: [], total: 1,
  });

  let nextSessionsCall: (signal?: AbortSignal) => Promise<unknown> = async () => sessionPayload("Fix auth");
  const signals: Array<AbortSignal | undefined> = [];
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve)); };

  const ctx = vm.createContext({
    window: win, document: doc, location: loc, history: win.history,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    HTMLElement: HomeEl, Element: HomeEl, Node: HomeEl, HTMLInputElement: class {}, HTMLSelectElement: class {}, HTMLTextAreaElement: class {},
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
    BroadcastChannel: FakeBroadcastChannel, CustomEvent, Event, AbortController, AbortSignal, DOMException, URL, URLSearchParams, crypto,
    CSS: { escape: (v: string) => v },
    t: Object.assign((k: string) => k, { text: (k: string) => k }),
    molisText: { locale: () => "en", text: (r: { key?: string } | string) => typeof r === "string" ? r : r.key ?? "", html: (r: { key?: string } | string) => typeof r === "string" ? r : r.key ?? "", date: (s: string) => s, number: String },
    molisWorkRequest: Object.assign(async (_url: string, opts?: { signal?: AbortSignal }) => {
      signals.push(opts?.signal);
      return nextSessionsCall(opts?.signal);
    }, { show() {} }),
    queueMicrotask, setTimeout, clearTimeout, console,
  });
  vm.runInContext(homeBundle, ctx);
  const homeView = vm.runInContext("molisWorkHomeView", ctx) as {
    installLanguageText(locale: string, packs: readonly unknown[]): void;
    mountHome(host: Record<string, unknown>): { sync(invalidate?: boolean): Promise<void>; dispose(): void };
  };
  homeView.installLanguageText("en", [shippedPagePack("workbench", "en")]);
  const display = {
    slot: { kind: "home" }, groups: [], corrections_revision: 0,
    layout: { can_undo: false, layout: { blocks: [{ id: "platform:sessions", kind: "platform", block: "sessions" }] } },
    display: { owners: {}, rows: [] },
  };
  const handle = homeView.mountHome({
    shown: () => !doc.hidden, root, read: async () => display, navigationFrom: () => () => false, market() {}, picker() {}, write() {},
    settingsHref: () => "#", offers: () => ({ refresh() {}, clear() {} }), projectKey: "proj-1",
    translate: (k: string) => k, receipt() {}, changed() {}, offerApi: async () => ({}), words: async () => {},
  });
  t.after(() => handle.dispose());

  // 1. Initial sync renders sessions block.
  await handle.sync();
  await flush();
  assert.ok(groups.querySelector('[data-home-group="sessions"]'), "sessions block renders when project has unread sessions");

  // 2. 403 refusal clears sessions and removes the sessions block from DOM.
  nextSessionsCall = async () => { throw Object.assign(new Error("forbidden"), { status: 403 }); };
  await handle.sync();
  await flush();
  assert.equal(groups.querySelector('[data-home-group="sessions"]'), null, "403 must clear stale sessions from Home");

  // 3. Re-populate, then start a slow readSessions and dispatch molis-work:sessions-scope-changed:
  // the slow request must be aborted, DOM cleared immediately, and late resolution ignored.
  nextSessionsCall = async () => sessionPayload("Before revoke");
  await handle.sync();
  await flush();
  assert.ok(groups.querySelector('[data-home-group="sessions"]'));

  const slow = Promise.withResolvers<unknown>();
  let callCount = 0;
  nextSessionsCall = async () => ++callCount === 1 ? slow.promise : { sessions: [], sources: [], total: 0 };
  void handle.sync();
  await flush();
  const slowSignal = signals.at(-1)!;
  assert.equal(slowSignal.aborted, false);
  doc.dispatchEvent(new Event("molis-work:sessions-scope-changed"));
  assert.equal(slowSignal.aborted, true, "scope-changed aborts in-flight readSessions");
  assert.equal(groups.querySelector('[data-home-group="sessions"]'), null, "scope-changed clears sessions immediately");
  slow.resolve(sessionPayload("Stale slow reply"));
  await flush();
  assert.equal(groups.querySelector('[data-home-group="sessions"]'), null, "stale slow reply must not repaint after scope-changed");

  // 4. BroadcastChannel("molis-work:sessions-changed") "scope" message from another tab clears & reloads.
  nextSessionsCall = async () => sessionPayload("Other tab revoke");
  await handle.sync();
  await flush();
  assert.ok(groups.querySelector('[data-home-group="sessions"]'));
  nextSessionsCall = async () => { throw Object.assign(new Error("unauthorized"), { status: 401 }); };
  const otherTab = new FakeBroadcastChannel("molis-work:sessions-changed");
  otherTab.postMessage("scope");
  otherTab.close();
  await flush();
  assert.equal(groups.querySelector('[data-home-group="sessions"]'), null, "BroadcastChannel scope invalidation clears sessions");

  // 5. dispose() (cancel -> drop) aborts in-flight readSessions and closes BroadcastChannel.
  const hanging = Promise.withResolvers<unknown>();
  nextSessionsCall = async () => hanging.promise;
  void handle.sync();
  await flush();
  const hangingSignal = signals.at(-1)!;
  handle.dispose();
  assert.equal(hangingSignal.aborted, true, "dispose aborts in-flight readSessions");
  assert.equal(channels.size, 0, "dispose closes BroadcastChannel");
});

test("P2-7③ sessions/entry.ts handles offline background poll without toast spam, recovers on online, clears stale banner, and keeps buttons enabled", async t => {
  const sessionsBundle = buildSync({
    entryPoints: [fileURLToPath(new URL("../apps/workbench/src/browser/sessions/entry.ts", import.meta.url))],
    bundle: true, write: false, platform: "browser", format: "iife",
  }).outputFiles[0]!.text;

  class SessEl extends EventTarget {
    tagName: string; ownerDocument: unknown; parentElement: SessEl | null = null; children: SessEl[] = [];
    attrs = new Map<string, string>(); className = ""; hidden = false; open = false; disabled = false; value = "";
    textContent = ""; innerHtmlValue = ""; tabIndex = 0; scrollTop = 0; scrollHeight = 0; clientHeight = 0;
    onclick: ((e: unknown) => void) | null = null;
    constructor(tag: string, ownerDocument: unknown) { super(); this.tagName = tag.toUpperCase(); this.ownerDocument = ownerDocument; }
    get isConnected(): boolean { for (let c: SessEl | null = this; c; c = c.parentElement) if (c === doc.body) return true; return false; }
    get dataset(): Record<string, string | undefined> {
      return new Proxy({}, {
        get: (_t, prop: string) => this.attrs.get("data-" + prop.replace(/[A-Z]/gu, c => "-" + c.toLowerCase())),
        set: (_t, prop: string, val: string) => { this.attrs.set("data-" + prop.replace(/[A-Z]/gu, c => "-" + c.toLowerCase()), String(val)); return true; },
      });
    }
    get innerHTML() { return this.innerHtmlValue; }
    set innerHTML(next: string) {
      this.innerHtmlValue = next;
      if (next.includes("data-sessions-retry")) {
        this.replaceChildren();
        this.appendChild(new SessEl("p", this.ownerDocument));
        const retry = new SessEl("button", this.ownerDocument);
        retry.setAttribute("data-sessions-retry", "");
        this.appendChild(retry);
      }
    }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attrs.set(name, String(value)); }
    removeAttribute(name: string) { this.attrs.delete(name); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    toggleAttribute(name: string, force?: boolean) { const on = force ?? !this.attrs.has(name); if (on) this.attrs.set(name, ""); else this.attrs.delete(name); return on; }
    classList = { add() {}, remove() {}, toggle() { return true; }, contains() { return false; } };
    matches(sel: string) {
      return sel.split(",").map(s => s.trim()).some(part => {
        if (part.startsWith("[") && part.endsWith("]")) return this.attrs.has(part.slice(1, -1));
        if (part === "button" || part === "p") return this.tagName === part.toUpperCase();
        return false;
      });
    }
    closest(sel: string) { for (let c: SessEl | null = this; c; c = c.parentElement) if (c.matches(sel)) return c; return null; }
    contains(target: unknown) { for (let c = target as SessEl | null; c; c = c.parentElement) if (c === this) return true; return false; }
    appendChild(node: SessEl) { node.parentElement = this; this.children.push(node); return node; }
    append(...nodes: Array<SessEl | string>) { for (const n of nodes) if (typeof n !== "string") this.appendChild(n); }
    replaceChildren(...nodes: SessEl[]) { for (const c of this.children) c.parentElement = null; this.children = []; for (const n of nodes) this.appendChild(n); }
    querySelectorAll(sel: string): SessEl[] {
      const out: SessEl[] = [];
      const walk = (el: SessEl) => { for (const c of el.children) { if (c.matches(sel)) out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    querySelector(sel: string): SessEl | null { return this.querySelectorAll(sel)[0] ?? null; }
    showModal() { this.open = true; } close() { this.open = false; } focus() {}
  }

  const intervals: Array<{ id: number; ms: number; fn: () => void }> = [];
  let nextTimer = 1;
  const loc = { origin: "http://127.0.0.1:4310", pathname: "/projects/proj-1/", search: "", hash: "", href: "http://127.0.0.1:4310/projects/proj-1/" };
  const win = Object.assign(new EventTarget(), {
    location: loc,
    setInterval(fn: () => void, ms: number) { const id = nextTimer++; intervals.push({ id, ms, fn }); return id; },
    clearInterval(id: number) { const idx = intervals.findIndex(one => one.id === id); if (idx >= 0) intervals.splice(idx, 1); },
  });
  const doc = Object.assign(new EventTarget(), {
    hidden: false, visibilityState: "visible", activeElement: null, location: loc, defaultView: win, body: null as SessEl | null,
    querySelector: (sel: string) => doc.body?.querySelector(sel) ?? null,
    querySelectorAll: (sel: string) => doc.body?.querySelectorAll(sel) ?? [],
    createElement: (tag: string) => new SessEl(tag, doc),
  });
  doc.body = new SessEl("body", doc);
  doc.body.dataset.projectId = "proj-1";
  doc.body.dataset.routePrefix = "/projects/proj-1";
  const attrDialog = new SessEl("dialog", doc);
  attrDialog.setAttribute("data-sessions-attribution-dialog", "");
  for (const attr of ["data-sessions-attr-form", "data-sessions-attr-session", "data-sessions-attr-select", "data-sessions-attr-error", "data-sessions-attr-cancel", "data-sessions-attr-submit"]) {
    const child = new SessEl("div", doc); child.setAttribute(attr, ""); attrDialog.appendChild(child);
  }
  doc.body.appendChild(attrDialog);

  const makeSurface = () => {
    const root = new SessEl("section", doc);
    doc.body!.appendChild(root);
    const makeChild = (tag: string, attr: string) => { const el = new SessEl(tag, doc); el.setAttribute(attr, ""); root.appendChild(el); return el; };
    const sourcesEl = makeChild("dialog", "data-sessions-sources");
    const sourcesList = new SessEl("div", doc); sourcesList.setAttribute("data-sources-list", ""); sourcesEl.appendChild(sourcesList);
    makeChild("button", "data-sources-toggle");
    makeChild("div", "data-sessions-body");
    makeChild("div", "data-sessions-detail");
    makeChild("select", "data-sessions-tool-filter");
    makeChild("input", "data-sessions-search");
    makeChild("div", "data-sessions-droid-bar");
    makeChild("p", "data-sessions-droid-hint");
    makeChild("span", "data-sessions-unfiled-count");
    makeChild("div", "data-sessions-handoff");
    makeChild("div", "data-sessions-follow");
    makeChild("div", "data-sessions-undo");
    makeChild("div", "data-sessions-attention");
    const staleEl = makeChild("div", "data-sessions-stale");
    makeChild("div", "data-sessions-intro-help");
    const refreshBtn = makeChild("button", "data-sessions-refresh");
    return { root, staleEl, refreshBtn };
  };

  let offline = false, followCalls = 0, listCalls = 0;
  const toasts: Array<{ message: string; isError?: boolean }> = [];
  const scopeReply = {
    scope_revision: 1,
    sources: [{ entry_id: "claude-code", location_key: "loc", revision: 1, allowed: true, state: "complete", directories: { mode: "all" }, adapter: "available", connection_id: null, connections: [], session_count: 1 }],
    project_ai_reads: [{ current: true, allowed: true, revision: 1, decided_at: "2026-12-30T00:00:00Z", directories: [], project: { project_id: "proj-1", display_name: "Alpha" } }],
    tool_meta: [{ id: "claude-code", display_name: "Claude Code", vendor: "Anthropic", surface: "cli", region: "global", group: "connected", unsupported_kind: null, gap: null, can_tool_search: false, export_command: null }],
  };
  const listReply = {
    scope_revision: 1, next_cursor: null, total: 1, unfiled_count: 0,
    sources: scopeReply.sources,
    sessions: [{
      session_key: "sk-1", title: "Session One", activity: "idle", attribution_revision: 1, last_activity_at: "2026-12-30T01:00:00Z",
      tool: { entry_id: "claude-code", display_name: "Claude Code" },
      attribution: { state: "manual", project: { project_id: "proj-1", display_name: "Alpha" } },
      news: { new_count: 0, new_from: null, skipped: false, lost_at: null, total: 1 },
    }],
  };

  const ctx = vm.createContext({
    window: win, document: doc, location: loc,
    HTMLElement: SessEl, Element: SessEl, Node: SessEl, HTMLDialogElement: SessEl, HTMLButtonElement: SessEl, HTMLInputElement: SessEl,
    CustomEvent, Event, AbortController, AbortSignal, DOMException, URL, URLSearchParams, crypto,
    CSS: { escape: (v: string) => v },
    t: Object.assign((k: string) => k, { text: (k: string) => k }),
    format: { date: (s: string) => s, number: String },
    molisText: { locale: () => "en", text: (r: { key?: string } | string) => typeof r === "string" ? r : r.key ?? "", html: (r: { key?: string } | string) => typeof r === "string" ? r : r.key ?? "", date: (s: string) => s, number: String },
    molisShowToast: (message: string, isError?: boolean) => { toasts.push({ message, isError }); },
    molisWorkRequest: Object.assign(async (url: string) => {
      if (offline) throw Object.assign(new Error("offline"), { status: 0 });
      if (url.includes("/api/sessions/scope")) return scopeReply;
      if (url.includes("/api/sessions/list")) { listCalls++; return listReply; }
      if (url.includes("/api/sessions/follow")) { followCalls++; return { following: true, since: "2026-12-30T00:00:00Z", checked_at: "2026-12-30T01:00:00Z", sessions: 1, skipped: 0, unfiled: 0, project_ai_read: true }; }
      if (url.includes("/api/sessions/organize")) return { suggestions: [], revision: 1 };
      return {};
    }, { show() {}, text: (e: unknown) => e instanceof Error ? e.message : String(e) }),
    queueMicrotask, setTimeout, clearTimeout, console,
  });
  vm.runInContext(sessionsBundle, ctx);
  const factory = vm.runInContext("molisWorkbenchPluginFactories.sessions", ctx) as (host: Record<string, unknown>) => void;
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve)); };

  // 1. Mount online, verify follow timer is registered.
  const s1 = makeSurface(), ac1 = new AbortController();
  t.after(() => ac1.abort());
  factory({ root: s1.root, showToast: (m: string, e?: boolean) => toasts.push({ message: m, isError: e }), mountPluginClient: () => ({ signal: ac1.signal }) });
  await flush();
  assert.equal(s1.root.hasAttribute("data-stale"), false);
  const followTimer = intervals.find(one => one.ms === 30_000);
  assert.ok(followTimer, "follow 30s background timer is registered");

  // 2. Go offline and fire the 30s background poll twice: stale banner shows once, ZERO toast spam, follow skipped, buttons stay enabled.
  offline = true;
  const followBeforeOffline = followCalls;
  followTimer.fn();
  await flush();
  followTimer.fn();
  await flush();
  assert.equal(s1.root.hasAttribute("data-stale"), true, "offline background poll marks surface stale");
  assert.ok(s1.staleEl.innerHTML.length > 0, "stale banner is rendered");
  assert.equal(toasts.length, 0, "offline 30s background polls must not spam error toasts");
  assert.equal(followCalls, followBeforeOffline, "failed background list read skips follow.refresh()");
  assert.equal(s1.refreshBtn.disabled, false, "data-stale must not disable surface buttons");

  // 3. Come back online: `online` event triggers recovery recheck, refreshes list & follow, and clears stale banner.
  offline = false;
  const listBeforeOnline = listCalls;
  win.dispatchEvent(new Event("online"));
  await flush();
  assert.equal(s1.root.hasAttribute("data-stale"), false, "online recovery clears data-stale");
  assert.equal(s1.staleEl.innerHTML, "", "online recovery clears stale banner HTML");
  assert.ok(listCalls > listBeforeOnline && followCalls > followBeforeOffline, "online recovery refreshes list and follow");

  // 4. Initial mount while offline fails scopeRead, then `online` event recovers cleanly.
  offline = true;
  const s2 = makeSurface(), ac2 = new AbortController();
  t.after(() => ac2.abort());
  factory({ root: s2.root, showToast: (m: string, e?: boolean) => toasts.push({ message: m, isError: e }), mountPluginClient: () => ({ signal: ac2.signal }) });
  await flush();
  const listBeforeInitialRecovery = listCalls;
  offline = false;
  win.dispatchEvent(new Event("online"));
  await flush();
  assert.ok(listCalls > listBeforeInitialRecovery, "online event recovers even when initial scopeRead failed offline");
});
