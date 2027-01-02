import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { DOM_EVENTS } from "@molis-ai/molis-work-contracts/platform/dom-events";
import type { HomeBlock, HomeLayout } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";

const UI_TEXT_SYMBOL = Symbol.for("molis.work.ui-text.v1");

const pageText = (locale: "en" | "zh", ...plugins: string[]) =>
  pageTextForPacks(locale, ["workbench", ...plugins].map(prefix => shippedPagePack(prefix, locale)));

const noop = () => {};
const flush = async (turns = 6) => {
  for (let i = 0; i < turns; i++) await new Promise<void>(resolve => setImmediate(resolve));
};

// ---------------------------------------------------------------------------
// P1-12: molis:assistant-open files in hasBrought & non-mutating new-draft check
// ---------------------------------------------------------------------------
test("P1-12 molis:assistant-open includes files in hasBrought and checks new-draft state before calling startNew", async () => {
  const t = { text: pageText("en") };
  const doc = new EventTarget();
  const win = new EventTarget();
  const notes: string[] = [];
  const started: boolean[] = [];
  const attached: File[] = [];
  const work = { work_id: "work-A", scope: { project_id: "proj-1" }, title: "Work A", state: "completed", draft: "", draft_revision: 0, revision: 1 };
  const newDraft: { sending?: true } = { sending: true };
  const draftAdapters = new Map<string, { sending?: true }>([["scoped:new-drafts", newDraft]]);
  let storedUnsent: string | null = null;
  let doneWhenReset = 0;

  const session: Record<string, unknown> = {
    signal: new AbortController().signal,
    works: [work],
    curId: "work-A",
    curEvent: null,
    project: { id: "proj-1" },
  };
  const targeting: Record<string, unknown> = {
    nextScope: "project",
    nextRemembering: { incognito: true },
    nextChar: null,
    nextDoneWhen: { another: () => { doneWhenReset += 1; }, leave: () => ({ words: () => "", given: noop, back: noop }), words: () => "" },
  };
  const tray = {
    files: [] as Array<{ text?: string }>,
    sel: null as { text: string; externalSession: boolean; included: boolean } | null,
    materialRevision: 0,
    background: null,
    removed: new Set<string>(),
    joined: new Set<string>(),
    delegatedMaterials: new WeakSet(),
  };

  const globals = { document: doc, window: win, crypto, CustomEvent, TextEncoder, File, t };
  const sender = browserModule("assistant/send", globals).createSend({
    initialMethod: async () => null,
    leaveCard: noop,
    entered: noop,
    said: noop,
    writeDoneWhen: noop,
    inPartition: (_: string, path: string) => path,
    drafts: { draftFor: () => newDraft, draftAdapters, writing: new Map() },
    paintList: noop,
    showError: noop,
    readText: t.text,
    getWork: () => work,
    choices: { selectedPartition: () => "proj-1" },
    materials: {
      pageContext: () => ({ source: { surface: "home" }, captured_at: "" }),
      includedSelection: () => (tray.sel?.included ? tray.sel : null),
      sendMaterials: () => [],
      takeMaterials: noop,
    },
    targeting,
    heading: { drawHead: noop, eventOf: () => null },
    scoped: (name: string) => "scoped:" + name,
    tray,
    host: { route: (path: string) => path, showToast: (text: string) => notes.push(text) },
    editorState: { sending: 0, itemScopeDismissed: false },
    remember: noop,
    setPanel: noop,
    conversation: { scrollOwner: noop, pending: { start: noop, settle: noop, draw: noop, clear: noop }, nearBottom: () => false },
    store: { get: () => storedUnsent, set: (_k: string, v: string | null) => { storedUnsent = v; } },
    api: async () => ({ work, submission_id: "s" }),
    session,
    reload: async () => {},
    streaming: () => false,
    renderer: { render: noop },
    poll: noop,
  });

  browserModule("assistant/page-messages", globals).createPageMessages({
    threadReply: { tidyThread: () => null },
    display: {},
    editorState: { sending: 0 },
    readText: t.text,
    host: { showToast: (text: string) => notes.push(text) },
    targeting,
    setWords: noop,
    composer: {
      getDraft: () => ({ sending: false }),
      askAssistant: noop,
      checkingReceipt: sender.checkingReceipt,
      addFiles: (files: File[]) => { attached.push(...files); return true; },
      bringFiles: () => null,
      unsent: async () => "",
      name: noop,
      say: async () => {},
    },
    listing: { loadWorks: async () => {}, problem: () => null },
    switchTo: async () => {},
    heading: {
      startNew: async (kept: boolean) => {
        started.push(kept);
        if (!kept) { targeting.nextRemembering = undefined; targeting.nextChar = undefined; }
        (targeting.nextDoneWhen as { another(): void }).another();
        session.curId = null;
      },
    },
    setPanel: noop,
    info: { detailsPane: null },
    input: { value: "", focus: noop },
    tray,
    materials: { paintMats: noop },
    reload: async () => {},
    refresh: async () => {},
    poll: noop,
    api: async () => ({}),
    session,
    adoptView: () => true,
    showWorkError: noop,
    showRound: noop,
    readRole: noop,
  });

  // 1. Refused materials handoff must NOT call startNew, switch off work-A, or clear nextDoneWhen.
  const blockedMat = new CustomEvent("molis:assistant-open", {
    cancelable: true,
    detail: { new: true, open: false, materials: [{ title: "Note", text: "Blocked" }] },
  });
  doc.dispatchEvent(blockedMat);
  assert.equal(blockedMat.defaultPrevented, false);
  assert.deepEqual(started, [], "startNew must not run when new-conversation draft is sending");
  assert.equal(session.curId, "work-A", "must stay on current conversation work-A");
  assert.equal(doneWhenReset, 0, "must not wipe in-flight nextDoneWhen");
  assert.deepEqual(tray.files, []);
  assert.equal(notes.at(-1), t.text("workbench.assistant-send.one-at-a-time"));

  // 2. Refused files handoff must also block before startNew.
  const blockedFile = new CustomEvent("molis:assistant-open", {
    cancelable: true,
    detail: { new: true, open: false, files: [new File(["hi"], "note.txt")] },
  });
  doc.dispatchEvent(blockedFile);
  assert.equal(blockedFile.defaultPrevented, false);
  assert.deepEqual(started, []);
  assert.equal(session.curId, "work-A");
  assert.equal(attached.length, 0);

  // 3. Pending receipt on "new" slot also refuses before startNew.
  delete newDraft.sending;
  storedUnsent = JSON.stringify({ id: "req-pending", submission_id: "sub-1", work: null, page: "other-page" });
  doc.dispatchEvent(new CustomEvent("molis:assistant-open", {
    cancelable: true,
    detail: { new: true, open: false, materials: [{ title: "Note", text: "Pending" }] },
  }));
  assert.deepEqual(started, []);
  assert.equal(session.curId, "work-A");
  assert.equal(notes.at(-1), t.text("workbench.assistant-send.pending-request"));

  // 4. Once idle, { new: true, files } calls startNew(true), preserving incognito and role.
  storedUnsent = null;
  const okFile = new CustomEvent("molis:assistant-open", {
    cancelable: true,
    detail: { new: true, open: false, files: [new File(["ok"], "spec.md")] },
  });
  doc.dispatchEvent(okFile);
  assert.equal(okFile.defaultPrevented, true);
  assert.deepEqual(started, [true], "files count as brought materials so startNew(true) preserves incognito/role");
  assert.deepEqual(targeting.nextRemembering, { incognito: true });
  assert.equal(targeting.nextChar, null);
  assert.equal(attached.map(f => f.name).join(","), "spec.md");
});

// ---------------------------------------------------------------------------
// P1-24②: ordinary send keeps unattached external-session selection (included: false)
// ---------------------------------------------------------------------------
test("P1-24② send.ts records materials.includedSelection() so ordinary send does not clear unattached selection", async () => {
  const t = { text: pageText("en") };
  const work = { work_id: "w-1", scope: { project_id: "p-1" }, title: "W", state: "completed", draft: "", draft_revision: 0, revision: 1 };
  const taken: Array<{ selection: unknown }> = [];
  const unattached = { text: "external quote", externalSession: true, included: false };
  const tray = {
    files: [] as unknown[],
    sel: unattached as { text: string; externalSession: boolean; included: boolean } | null,
    materialRevision: 0,
    background: null,
    removed: new Set<string>(),
    joined: new Set<string>(),
    delegatedMaterials: new WeakSet(),
  };
  const session = { signal: new AbortController().signal, works: [work], curId: "w-1", curEvent: null, view: { work, rounds: [] }, project: { id: "p-1" } };
  const globals = { t, crypto, document: new EventTarget(), window: new EventTarget() };
  const sender = browserModule("assistant/send", globals).createSend({
    initialMethod: async () => null,
    leaveCard: noop,
    entered: noop,
    said: noop,
    writeDoneWhen: noop,
    inPartition: (_: string, path: string) => path,
    drafts: { writing: new Map(), draftAdapters: new Map(), draftFor: () => ({}) },
    paintList: noop,
    showError: noop,
    readText: t.text,
    getWork: () => work,
    choices: { selectedPartition: () => "p-1" },
    materials: {
      pageContext: () => ({ source: { surface: "home" }, captured_at: "" }),
      includedSelection: () => (tray.sel?.included ? tray.sel : null),
      sendMaterials: () => [],
      takeMaterials: (sent: { selection: unknown }) => {
        taken.push({ selection: sent.selection });
        if (tray.sel === sent.selection) tray.sel = null;
      },
    },
    targeting: { nextScope: "project", nextDoneWhen: { leave: () => ({ words: () => "", given: noop, back: noop }), words: () => "" } },
    heading: { drawHead: noop, eventOf: () => null },
    scoped: String,
    tray,
    host: { route: (path: string) => path },
    editorState: { sending: 0, itemScopeDismissed: false },
    remember: noop,
    setPanel: noop,
    conversation: { scrollOwner: noop, pending: { start: noop, settle: noop, draw: noop, clear: noop }, nearBottom: () => false },
    store: { get: () => null, set: noop },
    api: async (_path: string, _method: string, body: { submission_id: string }) => ({ work, submission_id: body.submission_id, run_id: "r1" }),
    session,
    reload: async () => {},
    streaming: () => false,
    renderer: { render: noop },
    poll: noop,
  });

  await sender.post("hello");
  assert.equal(taken[0]?.selection, null, "unattached selection is not recorded as consumed");
  assert.equal(tray.sel, unattached, "unattached external-session selection stays intact after ordinary send");

  const attached = { text: "external quote", externalSession: true, included: true };
  tray.sel = attached;
  await sender.post("with selection");
  assert.equal(taken[1]?.selection, attached, "included selection IS consumed");
  assert.equal(tray.sel, null, "included selection is cleared once sent");
});

// ---------------------------------------------------------------------------
// P1-22 Part A: contextual/make.ts split-move 0-success & non-split aborted release
// ---------------------------------------------------------------------------
test("P1-22 Part A contextual/make.ts keeps move state on 0-success split and releases non-split aborted per-row errors", async () => {
  const en = pageText("en");
  const t = Object.assign((key: string, args?: Parameters<typeof en>[1]) => en(key, args), { text: en });

  class FakeMakeEl extends EventTarget {
    tagName: string;
    className = "";
    tabIndex = 0;
    disabled = false;
    checked = true;
    value = "";
    textContent = "";
    attrs = new Map<string, string>();
    children: FakeMakeEl[] = [];
    parentElement: FakeMakeEl | null = null;
    private html = "";
    constructor(tag: string) { super(); this.tagName = tag.toUpperCase(); }
    get dataset(): Record<string, string | undefined> {
      return new Proxy({}, {
        get: (_o, p: string) => this.attrs.get("data-" + p.replace(/[A-Z]/gu, c => "-" + c.toLowerCase())),
        set: (_o, p: string, v: string) => { this.attrs.set("data-" + p.replace(/[A-Z]/gu, c => "-" + c.toLowerCase()), String(v)); return true; },
      });
    }
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    getAttribute(name: string) { return this.attrs.get(name) ?? null; }
    hasAttribute(name: string) { return this.attrs.has(name); }
    get innerHTML() { return this.html; }
    set innerHTML(next: string) { this.html = next; }
    append(...nodes: FakeMakeEl[]) { for (const n of nodes) { n.parentElement = this; this.children.push(n); } }
    remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); this.parentElement = null; }
    contains(node: unknown): boolean { return node === this || this.children.some(c => c.contains(node)); }
    focus() {}
    matches(sel: string) {
      if (sel.startsWith("[data-make=")) return this.attrs.get("data-make") === sel.slice(11, -1);
      return false;
    }
    closest(sel: string): FakeMakeEl | null {
      if (sel === "[data-make]" && this.attrs.has("data-make")) return this;
      return this.parentElement?.closest(sel) ?? null;
    }
    querySelector(sel: string): FakeMakeEl | null {
      if (sel === "footer") return new FakeMakeEl("footer");
      return null;
    }
    querySelectorAll(): FakeMakeEl[] { return []; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 300, bottom: 200, width: 300, height: 200 }; }
    style: Record<string, string> = {};
  }

  const body = new FakeMakeEl("body");
  const doc = Object.assign(new EventTarget(), {
    body,
    activeElement: null as FakeMakeEl | null,
    adoptedStyleSheets: [] as unknown[],
    createElement: (tag: string) => new FakeMakeEl(tag),
  });
  const win = Object.assign(new EventTarget(), {
    innerWidth: 1200,
    innerHeight: 800,
    matchMedia: () => ({ matches: false }),
  });

  const globals: Record<string, unknown> = {
    document: doc,
    window: win,
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: win.addEventListener.bind(win),
    matchMedia: win.matchMedia,
    Element: FakeMakeEl,
    Node: FakeMakeEl,
    HTMLElement: FakeMakeEl,
    HTMLInputElement: class {},
    CSSStyleSheet: class { replaceSync() {} },
    CSS: { escape: (v: string) => v },
    CustomEvent,
    Event,
    AbortController,
    AbortSignal,
    crypto,
    setTimeout,
    clearTimeout,
    t,
    listArg: (items: string[]) => items.join(", "),
    molisWorkRequest: Object.assign(async () => ({}), { text: (err: unknown) => (err instanceof Error ? err.message : String(err)) }),
  };
  globals.globalThis = globals;
  browserModule("contextual/make", globals);
  const { open } = globals.molisWorkMake as { open(req: Record<string, unknown>): void };

  const draftItem = (title: string) => ({
    key: "todo:add",
    provider_id: "todo",
    provider_title: "Todo",
    intake_id: "add",
    title: "Add todo",
    verb: "Add todo",
    multiple: true,
    basis: "words",
    input: { title },
    form: [{ field: "title", label: "Title", kind: "text", required: true, value: title, state: "filled" }],
  });
  const clickMake = (panel: FakeMakeEl, act: string) => {
    const btn = new FakeMakeEl("button");
    btn.setAttribute("data-make", act);
    const ev = new Event("click");
    Object.defineProperty(ev, "target", { value: btn });
    panel.dispatchEvent(ev);
  };

  // Scenario 1: Split move with 0 successes must NOT show "0 created" progress and clicking "one" must NOT release move.
  let unusedCount = 0;
  const undone: string[] = [];
  let makeResponse: { made: Array<{ error?: string; undo_token?: string }> } = {
    made: [{ error: "row 1 rejected" }, { error: "row 2 rejected" }],
  };
  open({
    api: {
      draft: async (ask: { several?: boolean }) => ask.several
        ? { key: "todo:add", items: [draftItem("A"), draftItem("B")], destinations: [{ key: "todo:add", title: "Add todo", multiple: true }] }
        : { ...draftItem("A + B"), destinations: [{ key: "todo:add", title: "Add todo", multiple: true }] },
      make: async () => makeResponse,
      undo: async (token: string) => { undone.push(token); },
      find: async () => ({ targets: [] }),
      references: async () => ({ targets: [] }),
      put: async () => ({}),
    },
    rect: () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }),
    from: { focus: { context_id: "c1", plugin_id: "pages", activity: "selecting", granularity: "range", object: { kind: "pages_document", id: "d1" }, targets: [{ kind: "text_range", role: "paragraph", text: "A\nB" }], selection_text: "A\nB" }, key: "todo:add" },
    instead: ["orig-undo-1"],
    unused: () => { unusedCount += 1; },
    done: noop,
    failed: noop,
    back: noop,
  });
  await flush();
  const panel1 = body.children.at(-1)!;
  clickMake(panel1, "split");
  await flush();
  clickMake(panel1, "make");
  await flush();
  assert.equal(panel1.innerHTML.includes(en("workbench.make.move-progress", { made: 0, left: 2 })), false, "0-success split must not display move-progress for 0 items");
  // Switching back to single ("one") must NOT release state.move!
  clickMake(panel1, "one");
  await flush();
  assert.equal(unusedCount, 0, "0-success split must not release move when switching back to one");
  makeResponse = { made: [{ undo_token: "new-1" }] };
  clickMake(panel1, "make");
  await flush();
  assert.deepEqual(undone, ["orig-undo-1"], "original item is still replaced after recovering from 0-success split");

  // Scenario 2: Non-split move aborted while saving with per-row error must call unused() (no leak) and report failure.
  let unused2 = 0;
  const failed2: string[] = [];
  const makeGate = Promise.withResolvers<{ made: Array<{ error?: string }> }>();
  open({
    api: {
      draft: async () => draftItem("Single"),
      make: () => makeGate.promise,
      undo: async () => {},
      find: async () => ({ targets: [] }),
      references: async () => ({ targets: [] }),
      put: async () => ({}),
    },
    rect: () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }),
    from: { focus: { context_id: "c2", plugin_id: "pages", activity: "selecting", granularity: "range", object: { kind: "pages_document", id: "d1" }, targets: [{ kind: "text_range", role: "paragraph", text: "Single" }], selection_text: "Single" }, key: "todo:add" },
    instead: ["orig-undo-2"],
    unused: () => { unused2 += 1; },
    done: noop,
    failed: (msg: string) => { failed2.push(msg); },
    back: noop,
  });
  await flush();
  const panel2 = body.children.at(-1)!;
  clickMake(panel2, "make");
  // Navigate away while saving -> signal.aborted = true, close(false) defers release while state.saving is true.
  doc.dispatchEvent(new Event("molis-work:place-changed"));
  assert.equal(unused2, 0);
  makeGate.resolve({ made: [{ error: "validation failed" }] });
  await flush();
  assert.equal(unused2, 1, "aborted non-split per-row error must call release() / unused()");
  assert.equal(failed2.length, 1, "aborted non-split per-row error notifies unmade");

  // Scenario 3 (Part B invariant preserved): split move aborted with 100% success keeps original via release().
  let unused3 = 0;
  const undone3: string[] = [];
  const splitGate = Promise.withResolvers<{ made: Array<{ undo_token?: string }> }>();
  open({
    api: {
      draft: async (ask: { several?: boolean }) => ask.several ? { key: "todo:add", items: [draftItem("X"), draftItem("Y")] } : draftItem("XY"),
      make: () => splitGate.promise,
      undo: async (token: string) => { undone3.push(token); },
      find: async () => ({ targets: [] }),
      references: async () => ({ targets: [] }),
      put: async () => ({}),
    },
    rect: () => ({ left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }),
    from: { focus: { context_id: "c3", plugin_id: "pages", activity: "selecting", granularity: "range", object: { kind: "pages_document", id: "d1" }, targets: [{ kind: "text_range", role: "paragraph", text: "X\nY" }], selection_text: "X\nY" }, key: "todo:add" },
    instead: ["orig-undo-3"],
    unused: () => { unused3 += 1; },
    done: noop,
    failed: noop,
    back: noop,
  });
  await flush();
  const panel3 = body.children.at(-1)!;
  clickMake(panel3, "split");
  await flush();
  clickMake(panel3, "make");
  doc.dispatchEvent(new Event("molis-work:place-changed"));
  splitGate.resolve({ made: [{ undo_token: "x1" }, { undo_token: "y1" }] });
  await flush();
  assert.equal(unused3, 1, "Part B preserved: split aborted 100% success calls release()/unused()");
  assert.deepEqual(undone3, [], "Part B preserved: split aborted 100% success does not remove original");
});

// ---------------------------------------------------------------------------
// P1-23 & P2-9②: project-home.ts leave-page save failure receipt & post-dispose guard
// ---------------------------------------------------------------------------
test("P1-23 & P2-9② project-home.ts reports leave-page save failure via host.receipt and blocks post-dispose DOM writes", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  const uiTextProvider = Reflect.get(globalThis, UI_TEXT_SYMBOL);
  const bundle = buildSync({
    stdin: {
      resolveDir: fileURLToPath(new URL("../apps/workbench/src/browser", import.meta.url)),
      contents: `export * from "./project-home.js";`,
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "homeMod",
    write: false,
  }).outputFiles[0]!.text;
  const homeScript = new vm.Script(`${bundle}\nhomeMod;`);

  function createHomeEnv() {
    const win = Object.assign(new EventTarget(), {
      history: { replaceState() {}, pushState() {} },
      location: { href: "http://127.0.0.1/projects/proj-1/", origin: "http://127.0.0.1", pathname: "/projects/proj-1/", search: "" },
      requestAnimationFrame: (cb: FrameRequestCallback) => { cb(0); return 1; },
      cancelAnimationFrame() {},
      addEventListener: EventTarget.prototype.addEventListener,
    });
    class HomeEl extends EventTarget {
      tagName: string;
      ownerDocument: unknown;
      parentElement: HomeEl | null = null;
      children: HomeEl[] = [];
      attrs = new Map<string, string>();
      className = "";
      style: Record<string, string> = {};
      hidden = false;
      open = false;
      textContent = "";
      innerHtmlWrites = 0;
      private html = "";
      constructor(tag: string, ownerDocument: unknown) { super(); this.tagName = tag.toUpperCase(); this.ownerDocument = ownerDocument; }
      get isConnected(): boolean { for (let c: HomeEl | null = this; c; c = c.parentElement) if (c === doc.body) return true; return false; }
      get firstElementChild() { return this.children[0] ?? null; }
      get attributes() { return [...this.attrs.entries()].map(([name, value]) => ({ name, value })); }
      get dataset(): Record<string, string | undefined> {
        return new Proxy({}, {
          get: (_o, p: string) => this.attrs.get("data-" + p.replace(/[A-Z]/gu, c => "-" + c.toLowerCase())),
          set: (_o, p: string, v: string) => { this.attrs.set("data-" + p.replace(/[A-Z]/gu, c => "-" + c.toLowerCase()), String(v)); return true; },
          deleteProperty: (_o, p: string) => { this.attrs.delete("data-" + p.replace(/[A-Z]/gu, c => "-" + c.toLowerCase())); return true; },
        });
      }
      get innerHTML() { return this.html; }
      set innerHTML(next: string) {
        this.innerHtmlWrites += 1;
        this.html = next;
        this.children = [];
        for (const match of next.matchAll(/data-home-cell="([^"]+)"[^>]*data-home-width="([^"]+)"/gu)) {
          const cell = new HomeEl("div", this.ownerDocument);
          cell.setAttribute("data-home-cell", match[1]!);
          cell.setAttribute("data-home-width", match[2]!);
          const grip = new HomeEl("button", this.ownerDocument);
          grip.setAttribute("data-home-grip", match[1]!);
          cell.appendChild(grip);
          this.appendChild(cell);
        }
      }
      classList = {
        list: new Set<string>(),
        add: (...c: string[]) => { for (const x of c) this.classList.list.add(x); },
        remove: (...c: string[]) => { for (const x of c) this.classList.list.delete(x); },
        toggle: (c: string, force?: boolean) => { const on = force ?? !this.classList.list.has(c); if (on) this.classList.list.add(c); else this.classList.list.delete(c); return on; },
        contains: (c: string) => this.classList.list.has(c),
      };
      setAttribute(name: string, value: string) { this.attrs.set(name, value); }
      getAttribute(name: string) { return this.attrs.get(name) ?? null; }
      removeAttribute(name: string) { this.attrs.delete(name); }
      hasAttribute(name: string) { return this.attrs.has(name); }
      toggleAttribute(name: string, force?: boolean) { const on = force ?? !this.attrs.has(name); if (on) this.attrs.set(name, ""); else this.attrs.delete(name); return on; }
      isEqualNode(other: HomeEl | null) { return Boolean(other && this.tagName === other.tagName && this.html === other.html && this.attrs.get("data-home-cell") === other.attrs.get("data-home-cell")); }
      insertBefore(child: HomeEl, before: HomeEl | null) {
        child.remove();
        child.parentElement = this;
        const i = before ? this.children.indexOf(before) : -1;
        if (i >= 0) this.children.splice(i, 0, child); else this.children.push(child);
        return child;
      }
      remove() {
        if (!this.parentElement) return;
        const i = this.parentElement.children.indexOf(this);
        if (i >= 0) this.parentElement.children.splice(i, 1);
        this.parentElement = null;
      }
      appendChild(child: HomeEl) { return this.insertBefore(child, null); }
      append(...nodes: HomeEl[]) { for (const n of nodes) if (n instanceof HomeEl) this.appendChild(n); }
      replaceChildren(...nodes: HomeEl[]) { for (const c of [...this.children]) c.parentElement = null; this.children = []; for (const n of nodes) if (n instanceof HomeEl) this.appendChild(n); }
      contains(node: unknown): boolean { return node === this || this.children.some(c => c.contains(node)); }
      matches(sel: string): boolean {
        if (sel.includes(",")) return sel.split(",").some(p => this.matches(p.trim()));
        if (sel === "[hidden]") return this.hidden;
        if (sel === "[data-home-cell][data-home-width]") return this.attrs.has("data-home-cell") && this.attrs.has("data-home-width");
        const m = /^\[([\w-]+)(?:="([^"]*)")?\]$/u.exec(sel);
        if (m) return this.attrs.has(m[1]!) && (m[2] === undefined || this.attrs.get(m[1]!) === m[2]);
        return false;
      }
      closest(sel: string): HomeEl | null { for (let c: HomeEl | null = this; c; c = c.parentElement) if (c.matches(sel)) return c; return null; }
      querySelector(sel: string): HomeEl | null { return this.querySelectorAll(sel)[0] ?? null; }
      querySelectorAll(sel: string): HomeEl[] {
        const clean = sel.replace(/^:scope\s*>\s*/u, "");
        const out: HomeEl[] = [];
        const walk = (node: HomeEl) => { for (const c of node.children) { if (c.matches(clean)) out.push(c); walk(c); } };
        walk(this);
        return out;
      }
      focus() {}
      scrollIntoView() {}
      close() { this.open = false; }
      showModal() { this.open = true; }
    }
    const doc = Object.assign(new EventTarget(), {
      hidden: false,
      location: win.location,
      activeElement: null as HomeEl | null,
      body: null as unknown as HomeEl,
      documentElement: null as unknown as HomeEl,
      createElement: (tag: string) => {
        if (tag === "template") {
          let parsed: HomeEl[] = [];
          return {
            set innerHTML(next: string) {
              parsed = [];
              for (const match of next.matchAll(/data-home-cell="([^"]+)"[^>]*data-home-width="([^"]+)"/gu)) {
                const cell = new HomeEl("div", doc);
                cell.setAttribute("data-home-cell", match[1]!);
                cell.setAttribute("data-home-width", match[2]!);
                const grip = new HomeEl("button", doc);
                grip.setAttribute("data-home-grip", match[1]!);
                cell.appendChild(grip);
                parsed.push(cell);
              }
            },
            content: {
              querySelectorAll: () => [],
              get firstElementChild() { return parsed[0] ?? null; },
              get children() { return parsed; },
            },
          };
        }
        return new HomeEl(tag, doc);
      },
      querySelector: () => null,
      querySelectorAll: () => [],
    });
    doc.body = new HomeEl("body", doc);
    doc.documentElement = new HomeEl("html", doc);
    const root = new HomeEl("section", doc);
    const groups = new HomeEl("div", doc);
    const status = new HomeEl("div", doc);
    const margin = new HomeEl("div", doc);
    const version = new HomeEl("div", doc);
    const peek = new HomeEl("dialog", doc);
    const peekContent = new HomeEl("div", doc);
    peek.appendChild(peekContent);
    root.append(groups, status, margin, version, peek);
    doc.body.appendChild(root);
    peek.querySelector = (sel: string) => sel === "[data-home-peek-content]" ? peekContent : HomeEl.prototype.querySelector.call(peek, sel);
    root.querySelector = (sel: string) => ({
      "[data-home-groups]": groups,
      "[data-home-status]": status,
      "[data-home-margin]": margin,
      "[data-home-version]": version,
      "[data-home-peek]": peek,
    })[sel] ?? HomeEl.prototype.querySelector.call(root, sel);

    const ctx = vm.createContext({
      [UI_TEXT_SYMBOL]: uiTextProvider,
      window: win, document: doc, location: win.location, history: win.history,
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      HTMLElement: HomeEl, Element: HomeEl, Node: HomeEl,
      HTMLInputElement: class {}, HTMLSelectElement: class {}, HTMLTextAreaElement: class {},
      MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
      CustomEvent, Event, AbortController, AbortSignal, DOMException, URL, URLSearchParams, crypto,
      CSS: { escape: (v: string) => v },
      getComputedStyle: () => ({ gridTemplateColumns: "1fr 1fr 1fr 1fr 1fr 1fr", getPropertyValue: () => "" }),
      getSelection: () => ({ isCollapsed: true }),
      requestAnimationFrame: win.requestAnimationFrame,
      cancelAnimationFrame: win.cancelAnimationFrame,
      t: Object.assign((k: string) => k, { text: (k: string) => k }),
      molisWorkRequest: Object.assign(async () => ({ sessions: [], sources: [], total: 0 }), {
        show: (el: HomeEl, _e: unknown, fb?: string) => { el.textContent = fb ?? "failed"; },
      }),
      molisText: { locale: () => "en", text: (r: { key?: string } | string) => typeof r === "string" ? r : r.key ?? "", html: (r: { key?: string } | string) => typeof r === "string" ? r : r.key ?? "", date: (s: string) => s, number: String },
      queueMicrotask, setTimeout, clearTimeout, console,
    });
    const homeView = homeScript.runInContext(ctx) as {
      mountHome(host: Record<string, unknown>): { sync(): Promise<void>; dispose(): void };
    };
    return { win, doc, root, groups, status, homeView };
  }

  const initialBlocks: HomeBlock[] = [
    { id: "a", kind: "text", body: "Alpha" },
    { id: "b", kind: "text", body: "Beta" },
  ];
  const display = {
    slot: { kind: "home" },
    groups: [],
    corrections_revision: 0,
    layout: { can_undo: true, layout: { blocks: initialBlocks } },
    pieces: {},
    display: { owners: {}, rows: [] },
  };

  // P1-23: leave() -> cancel() -> clearView() must NOT increment layoutTurn so failed save still fires host.receipt.
  const env1 = createHomeEnv();
  const receipts1: string[] = [];
  let isShown = true;
  const save1 = Promise.withResolvers<unknown>();
  const h1 = env1.homeView.mountHome({
    shown: () => isShown,
    root: env1.root,
    read: async (_suffix: string, body: { layout?: { change: string; layout?: HomeLayout } }) => {
      if (body.layout?.change === "save") return save1.promise;
      return display;
    },
    navigationFrom: () => () => false,
    market() {}, picker() {}, write() {},
    settingsHref: () => "#",
    offers: () => ({ refresh() {}, clear() {} }),
    projectKey: "proj-1",
    translate: (k: string) => k,
    receipt: (msg: string) => { receipts1.push(msg); },
    changed() {},
    offerApi: async () => ({}),
    words: async () => {},
    keepWords: async () => {},
  });
  t.after(() => h1.dispose());
  const en = pageText("en");
  await h1.sync();
  const gripB = env1.groups.querySelector('[data-home-grip="b"]')!;
  assert.ok(gripB, "rendered cell b grip");
  const moveEv = Object.assign(new Event("keydown"), { key: "ArrowUp", metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
  Object.defineProperty(moveEv, "target", { value: gripB });
  env1.groups.dispatchEvent(moveEv);
  await flush();
  receipts1.length = 0; // clear "moved" receipt
  // Simulate leaving Project Home (triggers leave() -> cancel() -> clearView()).
  isShown = false;
  env1.doc.dispatchEvent(new Event("molis-work:place-changed"));
  // In-flight save now fails with 500.
  save1.reject(Object.assign(new Error("Internal error"), { status: 500 }));
  await flush();
  assert.ok(receipts1.includes(en("workbench.home.edit.unsaved")), `leave-page save failure must still raise host.receipt, got: ${JSON.stringify(receipts1)}`);

  // P2-9②: dispose() prevents post-dispose DOM writes, host.receipt, and rereadLayout().
  const env2 = createHomeEnv();
  const receipts2: string[] = [];
  let postDisposeReads = 0;
  let disposed = false;
  const save2 = Promise.withResolvers<unknown>();
  const h2 = env2.homeView.mountHome({
    shown: () => true,
    root: env2.root,
    read: async (_suffix: string, body: { layout?: { change: string } }) => {
      if (disposed) postDisposeReads += 1;
      if (body.layout?.change === "save") return save2.promise;
      return display;
    },
    navigationFrom: () => () => false,
    market() {}, picker() {}, write() {},
    settingsHref: () => "#",
    offers: () => ({ refresh() {}, clear() {} }),
    projectKey: "proj-1",
    translate: (k: string) => k,
    receipt: (msg: string) => { receipts2.push(msg); },
    changed() {},
    offerApi: async () => ({}),
    words: async () => {},
    keepWords: async () => {},
  });
  await h2.sync();
  const grip2 = env2.groups.querySelector('[data-home-grip="b"]')!;
  const ev2 = Object.assign(new Event("keydown"), { key: "ArrowUp", metaKey: false, ctrlKey: false, altKey: false, preventDefault() {} });
  Object.defineProperty(ev2, "target", { value: grip2 });
  env2.groups.dispatchEvent(ev2);
  await flush();
  receipts2.length = 0;
  h2.dispose();
  disposed = true;
  const statusWritesAtDispose = env2.status.innerHtmlWrites;
  const statusTextAtDispose = env2.status.textContent;
  save2.reject(Object.assign(new Error("boom"), { status: 500 }));
  await flush();
  assert.equal(env2.status.innerHtmlWrites, statusWritesAtDispose, "no status.innerHTML writes after dispose()");
  assert.equal(env2.status.textContent, statusTextAtDispose, "no status.textContent writes after dispose()");
  assert.deepEqual(receipts2, [], "no host.receipt after dispose()");
  assert.equal(postDisposeReads, 0, "no rereadLayout/sync after dispose()");
});

// ---------------------------------------------------------------------------
// P2-8④: work-line-layout.ts installStack guards Escape with createImeGuard()
// ---------------------------------------------------------------------------
test("P2-8④ work-line-layout.ts installStack ignores Escape during CJK IME composition and tail window", t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en")] }));
  class StackEl extends EventTarget {
    hidden = true;
    dataset: Record<string, string> = {};
    attrs = new Map<string, string>();
    innerHTML = "";
    title = "";
    ariaLabel = "";
    focused = false;
    setAttribute(name: string, value: string) { this.attrs.set(name, value); }
    hasAttribute(name: string) { return this.attrs.has(name); }
    contains(target: unknown) { return target === this; }
    closest() { return null; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    focus() { this.focused = true; }
  }
  const doc = Object.assign(new EventTarget(), {
    activeElement: null,
    querySelector: () => null,
  });
  const win = Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: true }),
  });
  const mod = browserModule("work-line-layout", {
    [UI_TEXT_SYMBOL]: Reflect.get(globalThis, UI_TEXT_SYMBOL),
    document: doc,
    window: win,
    HTMLElement: StackEl,
    Element: StackEl,
    performance,
    CSS: { escape: (v: string) => v },
    t: Object.assign((k: string) => k, { text: (k: string) => k }),
  });

  const state = new StackEl();
  const pop = new StackEl();
  const stack = new StackEl();
  const overview = new StackEl();
  const handle = mod.installStack({ state, pop, stack, overview }, {
    waiting: () => [],
    checking: () => "",
    running: () => 0,
    groups: () => [],
    issues: () => "",
    counted: noop,
    settled: (fn: () => void) => fn(),
  });

  const stampEvent = (type: string, props: Record<string, unknown>) => {
    const ev = new Event(type);
    for (const [k, v] of Object.entries(props)) Object.defineProperty(ev, k, { value: v, configurable: true });
    return ev;
  };

  handle.open();
  assert.equal(pop.hidden, false);

  // 1. Escape during active composition inside pop does NOT close pop (and stops propagation).
  doc.dispatchEvent(new Event("compositionstart"));
  let stopped = false;
  const escDuring = stampEvent("keydown", {
    key: "Escape",
    isComposing: true,
    keyCode: 229,
    defaultPrevented: false,
    preventDefault() {},
    stopPropagation() { stopped = true; },
  });
  pop.dispatchEvent(escDuring);
  assert.equal(stopped, true, "composing Escape inside pop stops propagation");
  assert.equal(pop.hidden, false, "pop remains open during active IME composition");

  // 2. Escape on document within macOS WKWebView compositionend tail window does NOT close pop.
  doc.dispatchEvent(stampEvent("compositionend", { timeStamp: 1000 }));
  const escTailDoc = stampEvent("keydown", {
    key: "Escape",
    isComposing: false,
    keyCode: 27,
    timeStamp: 1050,
    defaultPrevented: false,
    preventDefault() {},
    stopPropagation() {},
  });
  doc.dispatchEvent(escTailDoc);
  assert.equal(pop.hidden, false, "document Escape in IME tail window must not close pop");

  // 3. Escape inside pop in tail window also does NOT close pop.
  pop.dispatchEvent(stampEvent("keydown", {
    key: "Escape",
    isComposing: false,
    keyCode: 27,
    timeStamp: 1100,
    defaultPrevented: false,
    preventDefault() {},
    stopPropagation() {},
  }));
  assert.equal(pop.hidden, false, "pop Escape in IME tail window must not close pop");

  // 4. Plain Escape well after compositionend DOES close pop.
  doc.dispatchEvent(stampEvent("keydown", {
    key: "Escape",
    isComposing: false,
    keyCode: 27,
    timeStamp: 2500,
    defaultPrevented: false,
    preventDefault() {},
    stopPropagation() {},
  }));
  assert.equal(pop.hidden, true, "normal Escape after IME tail closes pop");
});

// ---------------------------------------------------------------------------
// P2-9④: dom-events.ts molis:surface-interaction detail doc
// ---------------------------------------------------------------------------
test("P2-9④ DOM_EVENTS documents molis:surface-interaction detail as number | null timestamp", () => {
  const entry = DOM_EVENTS.find(item => item.name === "molis:surface-interaction");
  assert.ok(entry);
  assert.equal(entry.detail, "number | null (interaction timestamp in ms, or null)");
});

// ---------------------------------------------------------------------------
// P2-10② Part X: account-tenants.ts threads AbortSignal from watchProvider
// ---------------------------------------------------------------------------
test("P2-10② account-tenants.ts threads watchProvider AbortSignal into AccountUi[6] and aborts wait on cancel", async () => {
  const en = pageText("en");
  const t = { text: en };
  class AccEl extends EventTarget {
    tagName: string;
    value = "";
    type = "";
    name = "";
    textContent = "";
    className = "";
    disabled = false;
    open = true;
    hidden = false;
    children: AccEl[] = [];
    options: AccEl[] = [];
    onsubmit: ((e: Event) => void) | null = null;
    onclick: (() => void) | null = null;
    constructor(tag: string) { super(); this.tagName = tag.toUpperCase(); }
    append(...nodes: AccEl[]) { for (const n of nodes) { this.children.push(n); if (this.tagName === "SELECT" && n.tagName === "OPTION") { this.options.push(n); if (!this.value) this.value = n.value; } } }
    prepend(...nodes: AccEl[]) { this.children.unshift(...nodes); }
    replaceChildren(...nodes: AccEl[]) { this.children = [...nodes]; }
    setAttribute() {}
    toggleAttribute() {}
    hasAttribute() { return false; }
    reset() {}
    focus() {}
    click() { this.onclick?.(); this.dispatchEvent(new Event("click")); }
    querySelector(): AccEl | null { return null; }
  }
  const waitSignals: Array<AbortSignal | undefined> = [];
  const doc = Object.assign(new EventTarget(), { createElement: (tag: string) => new AccEl(tag) });
  const win = { open: () => ({ opener: null, closed: false, location: { replace() {} }, close() {} }) };
  const mod = browserModule("account-tenants", {
    document: doc,
    window: win,
    globalThis: { t, molisWorkOpenExternalUrl: async () => {} },
    t,
    AbortController,
    AbortSignal,
    crypto,
    URL,
    Event,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });

  const form = new AccEl("form");
  const dialog = new AccEl("dialog");
  const message = new AccEl("p");
  const node = (tag: string, text = "", cls = "") => { const e = new AccEl(tag); e.textContent = text; e.className = cls; return e; };
  const field = () => new AccEl("input");
  const button = (label: string, action: () => void | Promise<void>, parent: AccEl = form) => {
    const b = new AccEl("button");
    b.textContent = label;
    b.onclick = () => { void action(); };
    parent.append(b);
    return b;
  };
  const request = async (path: string, _body?: unknown, _headers?: Record<string, string>, _method?: "PATCH", signal?: AbortSignal) => {
    if (path === "/login-methods") {
      return { version: 1, loginMethods: [{ type: "GOOGLE", bindingId: "b1", maskedLabel: "g@example.test", usableForLogin: true, verified: true }] };
    }
    if (path === "/reauthentications") return { handle: "tx-1", nextStep: "PROVIDER", challengeHandle: "", retryAfterSeconds: 60 };
    if (path === "/auth/transactions/tx-1/submit") return { handle: "tx-1", browserStartUrl: "https://auth.example.test/start" };
    if (path.endsWith("/wait")) {
      waitSignals.push(signal);
      return await new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
      });
    }
    return {};
  };
  const perform = async (run: () => Promise<void>) => { await run(); };
  const ui = [form, dialog, message, node, field, button, request, perform] as const;

  const dispose = mod.openAccountManagement(ui, { userId: "u1", displayName: "User", version: 1 }, async () => {});
  const findBtn = (key: string): AccEl | undefined => {
    const walk = (el: AccEl): AccEl | undefined => {
      if (el.tagName === "BUTTON" && el.textContent === key) return el;
      for (const c of el.children) { const hit = walk(c); if (hit) return hit; }
      return undefined;
    };
    return walk(form);
  };
  // Profile -> Login security -> Set password -> Start verification -> Open authorization.
  findBtn("workbench.account.login-security")!.click();
  await flush();
  findBtn("workbench.account.set-password")!.click();
  await flush();
  findBtn("workbench.account.start-verification")!.click();
  await flush();
  findBtn("workbench.account.open-authorization")!.click();
  await flush();

  assert.equal(waitSignals.length, 1, "watchProvider started /wait long-poll");
  assert.ok(waitSignals[0] instanceof AbortSignal, "AbortSignal was threaded through AccountUi[6]");
  assert.equal(waitSignals[0]!.aborted, false);

  dispose();
  assert.equal(waitSignals[0]!.aborted, true, "disposing verification aborts the in-flight /wait request");
});

// ---------------------------------------------------------------------------
// P2-10③ (cognia half): reading.ts clears & stops editing.kept on early return
// ---------------------------------------------------------------------------
test("P2-10③ cognia reading.ts clears and stops editing.kept when another view already holds the created material draft", async () => {
  const word = pageText("zh", "cognia");
  const script = buildSync({
    stdin: {
      resolveDir: join(process.cwd(), "plugins/native/cognia/src/browser"),
      contents: `export { installEditor } from "./reading.ts";`,
    },
    bundle: true,
    platform: "browser",
    format: "iife",
    globalName: "cogniaReading",
    write: false,
  }).outputFiles[0]!.text;

  class CogEl extends EventTarget {
    value = "";
    disabled = false;
    scrollTop = 0;
    hidden = false;
    textContent = "";
    innerHTML = "";
    children: CogEl[] = [];
    dataset: Record<string, string> = {};
    constructor(readonly name = "") { super(); }
    querySelector(sel: string): CogEl | null {
      if (sel === "[name=title]") return titleEl;
      if (sel === "[name=body]") return bodyEl;
      if (sel === "[name=domain_id]") return domainEl;
      if (sel === "[data-cognia-save]") return saveBtn;
      if (sel === "[data-cognia-editor]") return sheet;
      if (sel === "[data-cognia-notice]") return noticeEl;
      return new CogEl(sel);
    }
    querySelectorAll() { return []; }
    replaceChildren() {}
    setAttribute() {}
    removeAttribute() {}
    focus() {}
    requestSubmit() { this.dispatchEvent(new Event("submit")); }
  }
  const titleEl = new CogEl("title");
  titleEl.value = "New Title";
  const bodyEl = new CogEl("body");
  bodyEl.value = "New Body";
  const domainEl = new CogEl("domain_id");
  const saveBtn = new CogEl("save");
  const noticeEl = new CogEl("notice");
  const sheet = new CogEl("form");
  class FakeFormData {
    get(name: string) {
      if (name === "title") return titleEl.value;
      if (name === "body") return bodyEl.value;
      if (name === "domain_id") return domainEl.value;
      return null;
    }
  }

  const { installEditor } = vm.runInNewContext(`${script}\ncogniaReading`, {
    t: Object.assign((k: string) => word(k), { text: word }),
    navigator: { platform: "MacIntel" },
    window: new EventTarget(),
    document: { createElement: () => new CogEl(), querySelector: () => null },
    FormData: FakeFormData,
    Event,
    CustomEvent,
    AbortController,
    AbortSignal,
    Element: CogEl,
    HTMLElement: CogEl,
    HTMLFormElement: CogEl,
    HTMLButtonElement: CogEl,
    HTMLSelectElement: CogEl,
    HTMLTextAreaElement: CogEl,
    CSS: { escape: (v: string) => v },
    queueMicrotask,
    setTimeout,
    clearTimeout,
    molisWorkRequest: { show: noop, text: (e: unknown) => String(e) },
  }) as { installEditor(page: Record<string, unknown>): void };

  let cleared = 0;
  let stopped = 0;
  const page: Record<string, unknown> = {
    root: sheet,
    cur: null,
    draft: null,
    trail: [],
    fixedRevision: undefined,
    state: { materials: [], domains: [], sources: [], drafts: [], rechecks: [], ai_available: false, ai_unavailable_reason: null },
    editing: {
      id: null,
      saving: false,
      base: { title: "", body: "", domain: "" },
      follow: noop,
      kept: {
        clear: async () => { cleared += 1; },
        stop: () => { stopped += 1; },
        save: noop,
        restore: async () => false,
        note: "",
      },
    },
    drafts: {
      state: "ready",
      entry: (key: string) => key.includes("mat-99")
        ? { saved: Promise.resolve(), value: { fields: { title: "Other view draft" } } }
        : { saved: null, value: null },
    },
    work: {
      press: async (_btn: unknown, run: () => Promise<void>) => await run(),
      track: async (run: () => Promise<void>) => await run(),
    },
    host: { pluginId: "cognia", scope: { signal: new AbortController().signal, alive: true }, showToast: noop },
    api: async (path: string) => {
      if (path === "/materials") {
        // User keeps typing while the save is in flight so unsaved(page) stays true and putAway() does NOT run.
        bodyEl.value = "New Body + extra typed";
        return { material: { id: "mat-99", title: "New Title", body: "New Body", frontmatter: "", domain_id: null, revision: 1, hash: "h1", role: "material", source_id: "own", path: "" } };
      }
      if (path === "/materials/mat-99") {
        return { material: { id: "mat-99", title: "New Title", body: "New Body", frontmatter: "", domain_id: null, revision: 1, hash: "h1", role: "material", source_id: "own", path: "" }, current_revision: 1, outgoing: [], incoming: [], references: [] };
      }
      return { items: [], domains: [], sources: [], drafts: [], rechecks: [], next_cursor: null };
    },
  };

  installEditor(page);
  sheet.dispatchEvent(new Event("submit"));
  await flush(10);
  assert.equal(cleared, 1, "keepAfterSave must clear editing.kept ('material:new') before returning early");
  assert.equal(stopped, 1, "keepAfterSave must stop editing.kept before returning early");
});

// ---------------------------------------------------------------------------
// P1-20 & P2-10①: readOnly: true on work-acceptance.ts & plugin-frame/pickers.ts
// ---------------------------------------------------------------------------
test("P1-20 & P2-10① work-acceptance.ts and plugin-frame/pickers.ts mark read-only POSTs with readOnly: true", async () => {
  const seenCalls: Array<{ url: string; init: { readOnly?: boolean; body?: unknown } }> = [];
  const doc = Object.assign(new EventTarget(), {
    body: { dataset: { projectId: "p1" } },
    documentElement: { dataset: { knowledgePicker: "1" } },
    querySelector: () => null,
    createElement: () => ({
      addEventListener: noop,
      querySelector: () => null,
      closest: () => null,
      dataset: {},
      checkVisibility: () => false,
    }),
  });
  const accMod = browserModule("work-acceptance", {
    document: doc,
    window: new EventTarget(),
    CustomEvent,
    Event,
    crypto,
    queueMicrotask,
    t: Object.assign((k: string) => k, { text: (k: string) => k }),
    sessionStorage: { getItem: () => null, setItem: noop },
    localStorage: { getItem: () => null, setItem: noop },
  });
  const req = Object.assign(async (url: string, init: { readOnly?: boolean; body?: unknown }) => {
    seenCalls.push({ url, init });
    return { views: [{ version: 1, requirements: [] }] };
  }, { show: noop, toast: noop });
  const acc = accMod.installAcceptance((p: string) => p, req, noop);
  const slot = { hidden: true, innerHTML: "", contains: () => false, querySelector: () => null };
  const ov = acc.overview(slot, () => [{ provider_id: "p", subject: { kind: "doc", id: "1" } }]);
  ov.update();
  await flush();
  const readCall = seenCalls.find(c => c.url === "/api/acceptance/read");
  assert.ok(readCall, "/api/acceptance/read was requested");
  assert.equal(readCall.init.readOnly, true, "/api/acceptance/read must set readOnly: true");
  ov.destroy();

  // Verify plugin-frame/pickers.ts pageMaterialsPicker marks materials.read / knowledge.read readOnly: true.
  const pickerCalls: Array<{ url: string; init: { readOnly?: boolean } }> = [];
  const pickerDoc = Object.assign(new EventTarget(), { documentElement: { dataset: { knowledgePicker: "1" } } });
  const pickersMod = browserModule("plugin-frame/pickers", {
    document: pickerDoc, structuredClone,
    CustomEvent,
    Event,
    AbortController,
    t: Object.assign((k: string) => k, { text: (k: string) => k }),
    molisWorkRequest: async (url: string, init: { readOnly?: boolean }) => {
      pickerCalls.push({ url, init });
      return {};
    },
  });
  const posted: unknown[] = [];
  const port = { postMessage: (msg: unknown) => posted.push(msg) };
  const scope = {
    alive: true,
    visible: true,
    own: noop,
    whenVisible: noop,
    listen: (target: EventTarget, type: string, fn: EventListener) => target.addEventListener(type, fn),
  };
  let requestedId = "";
  pickerDoc.addEventListener("molis-work:knowledge-pick", (e: Event) => {
    requestedId = (e as CustomEvent<{ request_id: string }>).detail.request_id;
  });
  const handlePick = pickersMod.pageMaterialsPicker(port, scope, "page-1", (p: string) => p, noop, () => true);
  handlePick({ type: "knowledge-pick", request_id: "req-1", credential: "ok" });
  pickerDoc.dispatchEvent(new CustomEvent("molis-work:knowledge-picked", {
    detail: {
      request_id: requestedId,
      outcome: "confirmed",
      items: [{ title: "Doc", ref: { subject: { kind: "pages_document", id: "d1" }, pin: { mode: "current" } } }],
    },
  }));
  await flush();
  assert.equal(pickerCalls.length, 1);
  assert.equal(pickerCalls[0]!.init.readOnly, true, "pageMaterialsPicker readability check must set readOnly: true");
});
