import { holdPageRequest, pageRequest } from "./fixtures/page-request.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";

import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createUiFailureView } from "@molis-ai/molis-work-ui-host";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { chinesePagePacks, installPageClientText, pageTextForPacks } from "./fixtures/page-text-packs.js";

// LOGIC-08: the placement bar asks the open form to store editor edits before it moves the form.

interface Node {
  hidden: boolean; textContent: string; value: string; className: string; innerHTML: string; disabled: boolean; inert: boolean;
  type: string; checked: boolean; placeholder: string; title: string; id: string; htmlFor: string; maxLength: number;
  dataset: Record<string, string>; style: Record<string, string>; children: Node[];
  listeners: Record<string, (event: unknown) => void>; onchange?: () => void;
  classList: { toggle(): void; add(): void; remove(): void; contains(): boolean };
  setAttribute(name?: string, value?: string): void; getAttribute(name?: string): string | null; hasAttribute(name: string): boolean; removeAttribute(name?: string): void;
  isConnected: boolean; remove(): void;
  toggleAttribute(name: string, force?: boolean): boolean;
  append(...nodes: Node[]): void; replaceChildren(...nodes: Node[]): void;
  querySelector(selector?: string): Node | null; querySelectorAll(selector?: string): Node[];
  closest(selector?: string): Node | null; matches(selector?: string): boolean; contains(): boolean; focus(): void; click(): void; scrollIntoView(): void;
  addEventListener(type: string, fn: (event: unknown) => void): void; removeEventListener(): void;
  showModal(): void; close(): void;
  readonly offsetWidth: number;
  readonly lastElementChild: Node;
}
function element(parts = new Map<string, Node>()): Node {
  const attrs = new Map<string, string>();
  const node = {
    hidden: false, textContent: "", value: "", className: "", innerHTML: "", disabled: false, inert: false,
    type: "button", checked: false, placeholder: "", title: "", id: "", htmlFor: "", maxLength: 0,
    dataset: {}, style: {}, children: [] as Node[], listeners: {} as Record<string, (event: unknown) => void>,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute(name = "", value = "") { attrs.set(name, String(value)); },
    getAttribute(name = "") { return attrs.get(name) ?? null; },
    removeAttribute(name = "") { attrs.delete(name); },
    hasAttribute(name: string) { return attrs.has(name); },
    toggleAttribute(name: string, force = !attrs.has(name)) {
      if (force) attrs.set(name, ""); else attrs.delete(name);
      return force;
    },
    isConnected: true, remove() { this.isConnected = false; },
    append(...nodes: Node[]) { node.children.push(...nodes); },
    replaceChildren(...nodes: Node[]) { node.children = nodes.flat(); },
    querySelector(selector = ""): Node | null {
      if (!parts.has(selector)) parts.set(selector, element());
      return parts.get(selector)!;
    },
    querySelectorAll(): Node[] { return []; },
    closest(): Node | null { return null; },
    // The form client script asks `event.target.matches(selector)` on change events; like closest/contains, the fake node matches nothing.
    matches: () => false,
    contains: () => false, focus() {}, click() {}, scrollIntoView() {},
    addEventListener(type: string, fn: (event: unknown) => void) { node.listeners[type] = fn; },
    removeEventListener() {}, showModal() {}, close() {},
    offsetWidth: 0,
    get childElementCount() { return node.children.length; },
    get lastElementChild(): Node { return node.children.at(-1) ?? node; },
  };
  return node;
}

test("LOGIC-08 moving the open form stores its unsaved editor edits first", async t => {
  const packs = chinesePagePacks("form");
  t.after(installPageClientText("zh", packs));
  t.after(installTextForTest({ locale: "zh", packs }));
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const form = { id: "f1", project_id: "p", title: "试用反馈", description: "", status: "draft", questions: [], version: 3, updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z" };
  const lifetime = new AbortController();
  let refresh!: (event: RefreshEvent) => Promise<void>;
  let abortWhileReading: AbortController | undefined;
  const second = { ...form, id: "f0", title: "另一份" };
  const boundary = JSON.stringify([form.updated_at, form.id]);
  const parts = new Map<string, Node>();
  const bench = element(parts);
  const saved = { document: globalThis.document, window: (globalThis as { window?: unknown }).window, molisWorkRequest: (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest };
  const windowListeners = new Map<string, Array<(event: { type: string; detail?: unknown }) => void>>();
  try {
    Object.assign(globalThis, {
      document: {
        querySelector: (selector: string) => selector === "[data-form=workbench]" ? bench : null,
        createElement: () => element(),
        createTextNode: (text: string) => ({ textContent: text }),
        addEventListener() {},
      },
      window: {
        addEventListener(type: string, fn: (event: { type: string; detail?: unknown }) => void) {
          const list = windowListeners.get(type) ?? []; list.push(fn); windowListeners.set(type, list);
        },
        dispatchEvent(event: { type: string; detail?: unknown }) { for (const fn of windowListeners.get(event.type) ?? []) fn(event); },
      },
      molisWorkRequest: async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
        const method = init?.method ?? "GET";
        calls.push({ method, url, body: init?.body });
        if (method === "GET") abortWhileReading?.abort();
        if (url.includes("/forms/f0")) return { form: second };
        if (url.includes("/forms/f1")) return { form: { ...form, title: String(init?.body?.title ?? form.title).trim(), version: method === "POST" ? form.version + 1 : form.version } };
        const query = new URL(url, "http://localhost").searchParams;
        if (query.get("cursor") === boundary) return { items: [second], next_cursor: null, ai_available: false };
        if (Number(query.get("page_size")) > 50) return { items: [form, second], next_cursor: null, ai_available: false };
        return { items: [form], next_cursor: boundary, ai_available: false };
      },
    });
    const factory = Function(`return (${pageClientScript("form")})`)() as (host: { root: Node; scope: { signal: AbortSignal; own(fn: () => void): void }; onRefresh(fn: typeof refresh): () => void; translate: (text: string) => string; projectId: () => string; pluginId: string; route: (path: string) => string; pluginRoute: (path: string) => string }) => void;
    factory({ root: bench, scope: { signal: lifetime.signal, own: fn => lifetime.signal.addEventListener("abort", fn) },
      onRefresh(fn) { refresh = fn; return () => {}; }, translate: pageTextForPacks("zh", packs), projectId: () => "p", pluginId: "320281a5-951e-4d88-8059-982a0578e75e", route: path => "/shell" + path, pluginRoute: path => "/plugin" + path });
    for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
    const more = parts.get("[data-form-more]")!;
    assert.equal(more.hidden, false);
    more.closest = selector => selector === "button" || selector === "[data-form-more]" ? more : null;
    bench.listeners.click?.({ target: more });
    await refresh({ signal: lifetime.signal, trigger: "manual" });
    assert.ok(calls.length && calls.every(call => call.url.startsWith("/plugin/forms")));
    const listReads = calls.map(call => new URL(call.url, "http://localhost").searchParams);
    assert.ok(listReads.some(query => query.get("cursor") === boundary), "the button continues at the returned cursor");
    assert.ok(Number(listReads.at(-1)?.get("page_size")) > Number(listReads[0]?.get("page_size")), "manual refresh keeps both expanded pages");
    assert.equal(parts.get("[data-form-rows]")!.children.length, 2);

    const row = element();
    row.dataset.formId = "f1";
    row.closest = (selector?: string) => selector === "button" || selector === "[data-form-id]" ? row : null;
    await bench.listeners.click?.({ target: row, preventDefault() {}, stopPropagation() {} });
    for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
    assert.equal(parts.get("[data-form-title]")!.value, "试用反馈", "the form is open");
    const title = parts.get("[data-form-title]")!;
    title.value = "改过的问卷";
    title.closest = (selector?: string) => selector?.includes("data-form-title") ? title : null;
    bench.listeners.input?.({ target: title });
    calls.length = 0;
    await refresh({ signal: lifetime.signal, trigger: "invalidated", target: { subjects: [{ kind: "form", id: "f1" }] } });
    assert.deepEqual(calls.map(call => new URL(call.url, "http://localhost").pathname), ["/plugin/forms/f1"]);
    assert.equal(title.value, "改过的问卷", "a peer refresh keeps the unsaved title");
    const beforeAbort = parts.get("[data-form-rows]")!.children[0];
    abortWhileReading = new AbortController();
    await refresh({ signal: abortWhileReading.signal, trigger: "invalidated", target: { subjects: [{ kind: "form", id: "f0" }] } });
    assert.equal(parts.get("[data-form-rows]")!.children[0], beforeAbort, "an aborted response does not repaint the list");
    abortWhileReading = undefined;

    const settle: Array<Promise<unknown>> = [];
    for (const fn of windowListeners.get("molis:placement-flush") ?? []) fn({ type: "molis:placement-flush", detail: { mode: "move", object: { kind: "form", id: "f1" }, settle } });
    await Promise.all(settle);
    const savedCall = calls.find(call => call.body?.title === "改过的问卷");
    assert.ok(savedCall, "the editor title is stored before the move");

    const flush = async () => {
      const waits: Array<Promise<unknown>> = [];
      for (const fn of windowListeners.get("molis:placement-flush") ?? []) fn({ type: "molis:placement-flush", detail: { mode: "move", object: { kind: "form", id: "f1" }, settle: waits } });
      await Promise.all(waits);
    };
    title.value = "改过的问卷 ";
    bench.listeners.input?.({ target: title });
    await flush();
    assert.equal(calls.at(-1)?.body?.title, undefined, "the space before the next word is no change to send");
    assert.equal(title.value, "改过的问卷 ", "and stays in the field");
  } finally {
    lifetime.abort();
    Object.assign(globalThis, saved);
  }
});

test("P1-21 & P2 Form client recovers from saveError on edit, unblocks back/delete, drops stale editorSeq save, and wires draft-flush", async t => {
  const packs = chinesePagePacks("form");
  t.after(installPageClientText("zh", packs));
  t.after(installTextForTest({ locale: "zh", packs }));
  const formA = { id: "f1", project_id: "p", title: "表单 A", description: "", status: "draft", questions: [], version: 1, updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z" };
  const formB = { id: "f2", project_id: "p", title: "表单 B", description: "", status: "draft", questions: [], version: 1, updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z" };
  const lifetime = new AbortController();
  const parts = new Map<string, Node>();
  const bench = element(parts);
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const flushTimers = () => { for (const [id, fn] of [...timers]) { timers.delete(id); fn(); } };
  const settleMicro = async () => { for (let i = 0; i < 12; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const docListeners = new Map<string, Array<(event: { type: string; detail?: unknown }) => void>>();
  const saved = {
    document: globalThis.document,
    window: (globalThis as { window?: unknown }).window,
    molisWorkRequest: (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  let failSave = false;
  let holdSave: { promise: Promise<unknown>; resolve: (value: unknown) => void } | null = null;
  let holdDraft: { promise: Promise<unknown>; resolve: (value: unknown) => void } | null = null;
  let draftStage = 0;
  let interactionSubmit: (() => void) | null = null;
  let version = 1;
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  const confirmCalls: string[] = [];
  let confirmAnswer = true;
  const dialog = bench.querySelector("[data-form-confirm]")!;
  const confirmText = element(), confirmButton = element();
  dialog.querySelector = selector => selector === "[data-confirm-text]" ? confirmText : selector === "[data-confirm-ok]" ? confirmButton : null;
  class FakeHTMLElement {
    dataset: Record<string, string> = {};
  }
  try {
    Object.assign(globalThis, {
      HTMLElement: FakeHTMLElement,
      requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
      setTimeout: ((fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; }) as unknown as typeof setTimeout,
      clearTimeout: ((id: number) => { timers.delete(id); }) as unknown as typeof clearTimeout,
      document: {
        querySelector: (selector: string) => selector === "[data-form=workbench]" ? bench : null,
        createElement: (tag?: string) => {
          if (tag === "template") {
            const first = new FakeHTMLElement();
            return { innerHTML: "", content: { firstElementChild: first } };
          }
          return element();
        },
        createTextNode: (text: string) => ({ textContent: text }),
        addEventListener(type: string, fn: (event: { type: string; detail?: unknown }) => void) {
          const list = docListeners.get(type) ?? []; list.push(fn); docListeners.set(type, list);
        },
        removeEventListener() {},
      },
      window: { addEventListener() {}, dispatchEvent() {} },
      molisWorkRequest: Object.assign(async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
        const method = init?.method ?? "GET";
        calls.push({ method, url, body: init?.body });
        if (url.includes("/forms/f1/draft-questions")) {
          draftStage += 1;
          if (draftStage === 1) return { status: "needs_input", interaction: { interaction_id: "i1", view: { id: "q-i1", kicker: "", title: "Which?", fields: [], footer: { note: "", actions: [] } } } };
          return holdDraft ? await holdDraft.promise : { status: "done", form: { ...formA, title: "AI 生成表单", version: version + 5 } };
        }
        if (url.includes("/forms/f1/delete")) return { deleted: true };
        if (url.includes("/forms/f1")) {
          if (method === "POST") {
            if (failSave) throw Object.assign(new Error(pageTextForPacks("zh", packs)("common.error.too-large")), { status: 413, code: "http.too_large", callId: "form-save-refusal" });
            if (holdSave) return await holdSave.promise;
            version += 1;
            return { form: { ...formA, title: String(init?.body?.title ?? formA.title), version } };
          }
          return { form: { ...formA, version } };
        }
        if (url.includes("/forms/f2")) return { form: formB };
        return { items: [formA, formB], next_cursor: null, ai_available: true };
      }, pageRequest({
        origin: "http://localhost", token: () => "", newKey: () => "test", fetch: async () => { throw new Error("Unexpected request"); },
        readText: pageTextForPacks("zh", packs),
      }, () => element())),
    });
    const factory = Function(`return (${pageClientScript("form")})`)() as (host: Record<string, unknown>) => void;
    factory({
      root: bench,
      scope: { signal: lifetime.signal, own: (fn: () => void) => lifetime.signal.addEventListener("abort", fn) },
      onRefresh: () => () => {},
      translate: pageTextForPacks("zh", packs),
      projectId: () => "p",
      pluginId: "320281a5-951e-4d88-8059-982a0578e75e",
      route: (path: string) => path,
      pluginRoute: (path: string) => path,
      interaction: (_el: unknown, opts: { onSubmit: () => void }) => {
        interactionSubmit = opts.onSubmit;
        return { read: () => ({ q0: "客户回访" }), destroy() {}, focusField() {}, showErrors() {} };
      },
      confirmBox: async (dialog: Node, _ok: Node, run?: () => Promise<unknown>) => {
        confirmCalls.push(dialog.querySelector("[data-confirm-text]")?.textContent ?? "");
        if (!confirmAnswer) return false;
        if (run) await run();
        return true;
      },
    });
    await settleMicro();

    const openRow = async (id: string) => {
      const row = element();
      row.dataset.formId = id;
      row.closest = (selector?: string) => selector === "button" || selector === "[data-form-id]" ? row : null;
      await bench.listeners.click?.({ target: row, preventDefault() {}, stopPropagation() {} });
      await settleMicro();
    };
    await openRow("f1");
    const title = parts.get("[data-form-title]")!;
    const kept = parts.get("[data-form-kept]")!;
    title.closest = (selector?: string) => selector?.includes("data-form-title") ? title : null;

    // 1. Trigger 413 saveError -> data-draft-kept removed; fresh edit clears saveError and saves cleanly.
    failSave = true;
    title.value = "超长草稿";
    bench.listeners.input?.({ target: title });
    flushTimers();
    await settleMicro();
    assert.equal(kept.hasAttribute("data-draft-kept"), false, "saveError clears data-draft-kept");
    const note = parts.get("[data-form-note]")!;
    assert.equal(note.textContent.trim(), pageTextForPacks("zh", packs)("common.error.too-large"));
    assert.ok(note.children.some(child => child.getAttribute("data-molis-call-id") === "form-save-refusal"), "the save refusal carries its diagnostic ID");

    failSave = false;
    title.value = "缩短后的草稿";
    bench.listeners.input?.({ target: title });
    flushTimers();
    await settleMicro();
    assert.equal(kept.hasAttribute("data-draft-kept"), true, "fresh edit clears saveError and restores data-draft-kept");
    assert.ok(calls.some(c => c.method === "POST" && c.body?.title === "缩短后的草稿"));

    // 2. saveOnDraftFlush wires molis-work:draft-flush to save().
    title.value = "切语言前草稿";
    bench.listeners.input?.({ target: title });
    const flushWait: Promise<unknown>[] = [];
    for (const fn of docListeners.get("molis-work:draft-flush") ?? []) fn({ type: "molis-work:draft-flush", detail: { waitUntil: (p: Promise<unknown>) => flushWait.push(p) } });
    await Promise.all(flushWait);
    assert.ok(calls.some(c => c.method === "POST" && c.body?.title === "切语言前草稿"), "draft-flush persists unsaved form draft");

    // 3. Back while saveError is active asks discard-confirm and closes editor instead of trapping.
    failSave = true;
    title.value = "再次失败";
    bench.listeners.input?.({ target: title });
    flushTimers();
    await settleMicro();
    const backBtn = element();
    backBtn.closest = (selector?: string) => selector === "button" || selector === "[data-form-back]" ? backBtn : null;
    await bench.listeners.click?.({ target: backBtn, preventDefault() {}, stopPropagation() {} });
    await settleMicro();
    assert.equal(parts.get("[data-form-stage-workspace]")!.hidden, true, "back after confirm exits failed-save editor");
    assert.ok(confirmCalls.length >= 1, "back asked discard confirmation");

    // 4. A failed save neither forces deletion nor makes the user retry the save before deleting.
    await openRow("f1");
    failSave = true;
    title.value = "待删除失败稿";
    bench.listeners.input?.({ target: title });
    flushTimers();
    await settleMicro();
    calls.length = 0;
    confirmAnswer = false;
    const delBtn = element();
    delBtn.closest = (selector?: string) => selector === "button" || selector === "[data-form-delete]" ? delBtn : null;
    await bench.listeners.click?.({ target: delBtn, preventDefault() {}, stopPropagation() {} });
    await settleMicro();
    const deletion = pageTextForPacks("zh", packs)("form.dialog.delete-confirm", { title: "待删除失败稿" });
    assert.equal(confirmCalls.at(-1), deletion, "the dialog identifies the form and the impact of deletion");
    assert.equal(confirmButton.textContent, pageTextForPacks("zh", packs)("form.action.delete"));
    assert.equal(calls.some(c => c.method === "POST"), false, "cancelling neither saves nor deletes");
    assert.equal(parts.get("[data-form-stage-workspace]")!.hidden, false);
    assert.equal(title.value, "待删除失败稿");
    assert.equal(note.hidden, false);
    assert.equal(note.textContent.trim(), pageTextForPacks("zh", packs)("common.error.too-large"));
    confirmAnswer = true;
    await bench.listeners.click?.({ target: delBtn, preventDefault() {}, stopPropagation() {} });
    await settleMicro();
    assert.deepEqual(confirmCalls.slice(-2), [deletion, deletion], "each delete needs confirmation");
    assert.ok(calls.some(c => c.url.includes("/forms/f1/delete")), "delete succeeds despite saveError");
    const writes = calls.filter(c => c.method === "POST").map(c => new URL(c.url, "http://localhost"));
    assert.deepEqual(writes.map(url => url.pathname), ["/forms/f1/delete"]);
    assert.equal(writes[0]?.searchParams.get("project_id"), "p");
    assert.equal(parts.get("[data-form-stage-workspace]")!.hidden, true, "only a confirmed deletion closes the editor");
    assert.equal(writes.some(url => url.pathname === "/forms/f1"), false, "delete does not invoke save before deleting");

    // 5. What is typed while the model drafts stays: the drafted questions come in beside it, after the save already out is answered.
    failSave = false;
    await openRow("f1");
    const aiBtn = element();
    aiBtn.closest = (selector?: string) => selector === "button" || selector === "[data-form-generate-ai]" ? aiBtn : null;
    await bench.listeners.click?.({ target: aiBtn, preventDefault() {}, stopPropagation() {} });
    await settleMicro();
    const submitDraft = interactionSubmit as (() => void) | null;
    assert.ok(submitDraft, "draft-questions opened interactive clarification");
    let resolveDraft!: (v: unknown) => void;
    holdDraft = { promise: new Promise(resolve => { resolveDraft = resolve; }), resolve: v => resolveDraft(v) };
    submitDraft();
    let resolveLateSave!: (v: unknown) => void;
    holdSave = { promise: new Promise(resolve => { resolveLateSave = resolve; }), resolve: v => resolveLateSave(v) };
    // User edits while draft-questions is running, firing an autosave POST that stays in flight.
    title.value = "发出的旧编辑";
    bench.listeners.input?.({ target: title });
    flushTimers();
    await settleMicro();
    // The draft is answered first; the form it added to is shown once the earlier save is settled.
    resolveDraft({ status: "done", form: { ...formA, title: "AI 生成的新表单", version: version + 10 } });
    holdDraft = null;
    await settleMicro();
    assert.equal(title.value, "发出的旧编辑");
    resolveLateSave({ form: { ...formA, title: "较早的一版", version: version + 1 } });
    holdSave = null;
    await settleMicro();
    assert.equal(title.value, "发出的旧编辑", "neither answer replaces what the person typed");
    assert.equal(parts.get("[data-form-editor-title]")!.textContent, "AI 生成的新表单", "the page stands on the newer of the two");
  } finally {
    lifetime.abort();
    Object.assign(globalThis, saved);
  }
});

test("P2-10 Form: disposes saveTimer/autosave on abort, supersedes slow A->B row clicks with choose/unchoose, and shows save error on cancelled discard", async t => {
  const packs = chinesePagePacks("form");
  t.after(installPageClientText("zh", packs));
  t.after(installTextForTest({ locale: "zh", packs }));
  const formA = { id: "f1", project_id: "p", title: "表单 A", description: "", status: "draft", questions: [], version: 1, updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z" };
  const formB = { id: "f2", project_id: "p", title: "表单 B", description: "", status: "draft", questions: [], version: 1, updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z" };
  const formC = { id: "f3", project_id: "p", title: "表单 C", description: "", status: "draft", questions: [], version: 1, updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z" };
  const lifetime = new AbortController();
  const parts = new Map<string, Node>();
  const bench = element(parts);
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const settleMicro = async () => { for (let i = 0; i < 12; i += 1) await new Promise(resolve => setImmediate(resolve)); };
  const saved = {
    document: globalThis.document,
    window: (globalThis as { window?: unknown }).window,
    molisWorkRequest: (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  };
  let autosaveDisposed = 0;
  const readsA: Array<{ resolve: (value: unknown) => void; signal?: AbortSignal }> = [];
  const readsC: Array<{ resolve: (value: unknown) => void; signal?: AbortSignal }> = [];
  let failSave = false;
  let confirmAnswer = false;
  let confirmCount = 0;
  const posts: string[] = [];
  const created = { ...formC, id: "f-new", title: "新建表单" };
  const afterWrite = Promise.withResolvers<void>();
  const reads: string[] = [];
  const receipts: unknown[] = [];
  let createUnknown = false, createdOnce = false, listOffline = false;
  const readText = pageTextForPacks("zh", packs);
  const view = createUiFailureView({ createElement: () => element(), copy: async () => {}, readText, setTimeout, clearTimeout: id => clearTimeout(id as ReturnType<typeof setTimeout>) });
  let clickRecovery!: (event: { target: unknown }) => void;
  view.install({ documentElement: { dataset: {} }, addEventListener(_type, listener) { clickRecovery = listener; } });
  class FakeHTMLElement {
    dataset: Record<string, string> = {};
  }
  try {
    Object.assign(globalThis, {
      HTMLElement: FakeHTMLElement,
      requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
      setTimeout: ((fn: () => void) => { const id = nextTimer++; timers.set(id, fn); return id; }) as unknown as typeof setTimeout,
      clearTimeout: ((id: number) => { timers.delete(id); }) as unknown as typeof clearTimeout,
      document: {
        querySelector: (selector: string) => selector === "[data-form=workbench]" ? bench : null,
        createElement: () => element(),
        createTextNode: (text: string) => ({ textContent: text }),
        addEventListener() {},
        removeEventListener() {},
      },
      window: {
        addEventListener() {},
        dispatchEvent(event: CustomEvent) { if (event.type === "molis:placement-result") receipts.push(event.detail); },
        molisAutosave: (_line: unknown, _save: () => Promise<unknown>) => ({
          markDirty() {},
          flush: async () => {},
          dispose() { autosaveDisposed += 1; },
        }),
      },
      molisWorkRequest: Object.assign(async (url: string, init?: { method?: string; signal?: AbortSignal; body?: Record<string, unknown> }) => {
        const method = init?.method ?? "GET";
        const pathname = new URL(url, "http://localhost").pathname;
        if (method === "POST") {
          posts.push(url);
          if (pathname === "/forms") {
            if (createUnknown) throw Object.assign(new Error(readText("form.error.request")), { recovery: "check_result" });
            createdOnce = true;
            return { form: created };
          }
          if (failSave) throw Object.assign(new Error(pageTextForPacks("zh", packs)("common.error.too-large")), { status: 413, code: "http.too_large", callId: "leave-save-err" });
          return { form: { ...formB, title: String(init?.body?.title ?? formB.title), version: formB.version + 1 } };
        }
        if (pathname === "/forms/f1") {
          return await new Promise(resolve => { readsA.push({ resolve, signal: init?.signal }); });
        }
        if (pathname === "/forms/f2") return { form: formB };
        if (pathname === "/forms/f3") {
          return await new Promise(resolve => { readsC.push({ resolve, signal: init?.signal }); });
        }
        if (pathname === "/forms/f-new") return { form: created };
        reads.push(pathname);
        if (createdOnce) await afterWrite.promise;
        if (listOffline) throw Object.assign(new Error(readText("form.list.failed-hint")), { recovery: "retry" });
        return { items: createdOnce ? [created, formA, formB, formC] : [formA, formB, formC], next_cursor: null, ai_available: false };
      }, view),
    });
    const factory = Function(`return (${pageClientScript("form")})`)() as (host: Record<string, unknown>) => void;
    factory({
      root: bench,
      scope: {
        get alive() { return !lifetime.signal.aborted; },
        signal: lifetime.signal,
        own: (fn: () => void) => lifetime.signal.addEventListener("abort", fn, { once: true }),
      },
      onRefresh: () => () => {},
      translate: pageTextForPacks("zh", packs),
      projectId: () => "p",
      pluginId: "320281a5-951e-4d88-8059-982a0578e75e",
      route: (path: string) => path,
      pluginRoute: (path: string) => path,
      confirmBox: async () => {
        confirmCount += 1;
        return confirmAnswer;
      },
    });
    await settleMicro();

    const clickRow = (id: string) => {
      const row = element();
      row.dataset.formId = id;
      row.closest = (selector?: string) => selector === "button" || selector === "[data-form-id]" ? row : null;
      return bench.listeners.click?.({ target: row, preventDefault() {}, stopPropagation() {} });
    };

    // 1. Fast A -> B row clicks supersede slow A immediately via work.choose.
    void clickRow("f1");
    await settleMicro();
    assert.equal(readsA.length, 1, "slow GET /forms/f1 is in flight");
    const holdReadA = readsA[0]!;
    assert.equal(holdReadA.signal?.aborted, false);

    await clickRow("f2");
    await settleMicro();
    assert.equal(holdReadA.signal?.aborted, true, "clicking B aborts slow A read via choose()");
    assert.equal(parts.get("[data-form-title]")!.value, "表单 B", "B opened without waiting for A");
    // Even if slow A resolves late, it must not overwrite B.
    holdReadA.resolve({ form: formA });
    await settleMicro();
    assert.equal(parts.get("[data-form-title]")!.value, "表单 B");

    // 2. Cancelled discard in leaveEditing when save fails displays the visible save failure note.
    const title = parts.get("[data-form-title]")!;
    title.closest = (selector?: string) => selector?.includes("data-form-title") ? title : null;
    failSave = true;
    confirmAnswer = false;
    title.value = "离开时保存失败的标题";
    bench.listeners.input?.({ target: title });
    const note = parts.get("[data-form-note]")!;
    note.hidden = true;
    note.textContent = "";
    const backBtn = element();
    backBtn.closest = (selector?: string) => selector === "button" || selector === "[data-form-back]" ? backBtn : null;
    await bench.listeners.click?.({ target: backBtn, preventDefault() {}, stopPropagation() {} });
    await settleMicro();
    assert.equal(confirmCount, 1, "asked whether to discard unsaved edits");
    assert.equal(parts.get("[data-form-stage-workspace]")!.hidden, false, "cancelling discard keeps editor open");
    assert.equal(note.hidden, false, "save failure note stays visible after cancelling discard");
    assert.equal(note.textContent.trim(), pageTextForPacks("zh", packs)("common.error.too-large"));
    assert.ok(note.children.some(child => child.getAttribute("data-molis-call-id") === "leave-save-err"));

    // 3. Clicking back/create while a slow row click is in flight cancels the pending choose via unchoose().
    failSave = false;
    confirmAnswer = true;
    await bench.listeners.click?.({ target: backBtn, preventDefault() {}, stopPropagation() {} });
    await settleMicro();
    void clickRow("f3");
    await settleMicro();
    assert.equal(readsC.length, 1);
    const holdReadC = readsC[0]!;
    assert.equal(holdReadC.signal?.aborted, false);
    const newBtn = element();
    newBtn.closest = (selector?: string) => selector === "button" || selector === "[data-form-new]" ? newBtn : null;
    const newPosts = () => posts.filter(url => new URL(url, "http://localhost").pathname === "/forms").length;
    listOffline = true;
    await bench.listeners.click?.({ target: newBtn, preventDefault() {}, stopPropagation() {} });
    await settleMicro();
    assert.equal(holdReadC.signal?.aborted, true, "create calls unchoose() and cancels pending row read");
    assert.equal(parts.get("[data-form-title]")!.value, "新建表单", "a confirmed form opens while its list is still loading");
    assert.deepEqual(receipts, [{ verb: "created", title: created.title, object: { kind: "form", id: created.id } }]);
    afterWrite.resolve();
    await settleMicro();
    assert.equal(newPosts(), 1);
    assert.equal(note.hidden, false);
    assert.ok(note.children.some(child => child.dataset.refreshList !== undefined), "retry the read in the open form");
    holdReadC.resolve({ form: formC });
    await settleMicro();
    assert.equal(parts.get("[data-form-title]")!.value, "新建表单");

    // The error is visible on return. The shared recovery control repeats only the directory read.
    await bench.listeners.click?.({ target: backBtn });
    await settleMicro();
    assert.equal(parts.get("[data-form-stage-workspace]")!.hidden, true);
    const rows = parts.get("[data-form-rows]")!;
    assert.equal(rows.children[0]?.getAttribute("role"), "alert");
    assert.equal(parts.get("[data-form-empty]")!.hidden, true);
    const useRecovery = async (button: Node, step: string) => {
      assert.equal(button.getAttribute("data-molis-failure-step"), step);
      button.closest = selector => selector === "[data-molis-failure-step]" ? button : null;
      const start = reads.length;
      clickRecovery({ target: button });
      await settleMicro();
      assert.deepEqual(reads.slice(start), ["/forms"]);
    };
    listOffline = false;
    await useRecovery(rows.children[0]!.querySelector("p")!.children[0]!.children[0]!, "retry");
    assert.equal(newPosts(), 1);
    assert.equal(rows.children[0]!.children[0]!.dataset.formId, created.id);
    createUnknown = true;
    await bench.listeners.click?.({ target: newBtn });
    await settleMicro();
    const directoryError = parts.get("[data-form-directory-error]")!;
    assert.equal(directoryError.hidden, false);
    assert.equal(directoryError.textContent.trim(), readText("form.error.request"));
    assert.equal(receipts.length, 1, "an unconfirmed write produces no success receipt");
    await useRecovery(directoryError.children[0]!.children[0]!, "check_result");
    assert.equal(newPosts(), 2, "checking an unknown result does not repeat the write");
    assert.equal(directoryError.hidden, true);
    await clickRow(created.id);
    await settleMicro();
    assert.equal(title.value, created.title);

    // 4. Unmount aborts lifetime -> clears queued saveTimer and disposes autosave controller.
    const disposedBefore = autosaveDisposed;
    const postsBeforeAbort = posts.length;
    title.value = "卸载前排队草稿";
    bench.listeners.input?.({ target: title });
    assert.ok(timers.size > 0, "edit queued a saveTimer");
    lifetime.abort();
    assert.equal(timers.size, 0, "abort clears pending saveTimer");
    assert.equal(autosaveDisposed, disposedBefore + 1, "abort disposes active autosave controller");
    assert.equal(posts.length, postsBeforeAbort, "no save POST fired after abort");
  } finally {
    lifetime.abort();
    Object.assign(globalThis, saved);
  }
});

test("P1-21 & P2-9 Form: data-stage-new checks fresh version on create, clears on table link & 409 discard-changed, closes on delete, and guards submitPreview/importAnswers across form switches", async t => {
  const packs = chinesePagePacks("form");
  t.after(installPageClientText("zh", packs));
  t.after(installTextForTest({ locale: "zh", packs }));
  const baseForm = (id: string, title: string, version = 1) => ({
    id, project_id: "p", title, description: "", status: "draft",
    questions: [{ id: "q1", type: "text", title: "问题一", required: false, order: 1 }],
    version, updated_at: "2026-10-16T00:00:00.000Z", created_at: "2026-10-16T00:00:00.000Z",
  });
  let listForms = [baseForm("f1", "已有表单")];
  let fresh: ReturnType<typeof baseForm>;
  const writes: string[] = [];
  const submitted: unknown[] = [];
  const submit = Promise.withResolvers<unknown>(), imported = Promise.withResolvers<unknown>();
  let opening: ReturnType<typeof holdPageRequest> | undefined;
  const lifetime = new AbortController();
  const parts = new Map<string, Node>();
  const bench = element(parts), label = element();
  bench.querySelector("[data-form-table-automatic]")!.closest = () => label;
  const settle = () => new Promise<void>(resolve => setImmediate(resolve));
  const saved = {
    document: globalThis.document,
    window: (globalThis as { window?: unknown }).window,
    Option: (globalThis as { Option?: unknown }).Option,
    molisWorkRequest: (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest,
  };
  let confirmError: unknown = null;
  try {
    Object.assign(globalThis, {
      Option: class FakeOption { constructor(public text = "", public value = "") {} },
      document: {
        querySelector: (selector: string) => selector === "[data-form=workbench]" ? bench : null,
        createElement: () => element(),
        createTextNode: (text: string) => ({ textContent: text }),
        createDocumentFragment: () => element(),
        addEventListener() {},
        removeEventListener() {},
      },
      window: { addEventListener() {}, dispatchEvent() {} },
      molisWorkRequest: Object.assign(async (url: string, init?: { method?: string; body?: Record<string, unknown> }) => {
        const method = init?.method ?? "GET";
        const pathname = new URL(url, "http://localhost").pathname;
        if (pathname === "/forms" && method === "POST") {
          listForms.unshift(fresh);
          return { form: baseForm(fresh.id, "") };
        }
        if (pathname === "/forms" && method === "GET") return { items: listForms, next_cursor: null, ai_available: false };
        if (method === "POST") writes.push(pathname);
        if (pathname === "/forms/f-409/delete") throw Object.assign(new Error("discard changed"), { status: 409, code: "form.conflict" });
        if (pathname === "/forms/f-del/delete") {
          bench.removeAttribute("data-stage-new");
          listForms = listForms.filter(row => row.id !== "f-del");
          return { deleted: true };
        }
        if (pathname.endsWith("/table") && method === "GET") {
          return { link: null, tables: [{ provider_id: "ds", item_id: "t1", title: "数据表", provider_title: "Dataset" }], stations: [], waiting: 0 };
        }
        if (pathname.endsWith("/table") && method === "POST") {
          return { link: { provider_id: "ds", item_id: "t1", title: "数据表", state: "ready", automatic: false }, tables: [], stations: [], waiting: 0 };
        }
        if (pathname.endsWith("/results")) {
          return { items: [], next_cursor: null, analysis: { submission_count: 0, statistics: { sources: [], answers: [] } } };
        }
        if (pathname.endsWith("/submit")) {
          submitted.push((init?.body?.answers as { q1?: unknown } | undefined)?.q1);
          return submit.promise;
        }
        if (pathname.endsWith("/answers")) return imported.promise;
        const form = listForms.find(row => pathname === "/forms/" + row.id);
        if (form && method === "GET") { await opening?.wait(); return { form }; }
        throw new Error("Unexpected request " + method + " " + pathname);
      }, pageRequest({
        origin: "http://localhost", token: () => "", newKey: () => "test", fetch: async () => { throw new Error("Unexpected request"); },
        readText: pageTextForPacks("zh", packs),
      }, () => element())),
    });
    const factory = Function(`return (${pageClientScript("form")})`)() as (host: Record<string, unknown>) => void;
    factory({
      root: bench,
      scope: { signal: lifetime.signal, own: (fn: () => void) => lifetime.signal.addEventListener("abort", fn) },
      onRefresh: () => () => {},
      translate: pageTextForPacks("zh", packs),
      projectId: () => "p",
      pluginId: "320281a5-951e-4d88-8059-982a0578e75e",
      route: (path: string) => path,
      pluginRoute: (path: string) => path,
      confirmBox: async (_dialog: Node, _ok: Node, run?: () => Promise<unknown>) => {
        confirmError = null;
        if (run) {
          try { await run(); }
          catch (error) { confirmError = error; return false; }
        }
        return true;
      },
    });
    await settle();
    const click = async (selector: string) => {
      const button = element();
      if (selector === "[data-form-delete]") button.setAttribute("data-stage-discard-new", "");
      button.closest = sel => sel === "button" || sel === selector ? button : null;
      bench.listeners.click!({ target: button, preventDefault() {}, stopPropagation() {} });
      await settle();
    };
    const create = async (id: string, latest = baseForm(id, "")) => {
      fresh = latest;
      await click("[data-form-new]");
      assert.equal(bench.hasAttribute("data-stage-new"), latest.version === 1);
    };
    const open = async (itemId: string, panel: string) => {
      bench.listeners["molis-work:select-item"]!({ detail: { itemId, panel }, preventDefault() {} });
      await settle();
    };
    const title = parts.get("[data-form-title]")!;
    await create("f-stale", baseForm("f-stale", "他人已改", 2));
    assert.equal(title.value, "他人已改");
    await create("f-409");
    await click("[data-form-delete]");
    assert.ok(confirmError);
    assert.equal(bench.hasAttribute("data-stage-new"), false, "discard conflict clears the stale affordance");
    await create("f-del");
    await click("[data-form-delete]");
    assert.equal(parts.get("[data-form-stage-workspace]")!.hidden, true, "deletion closes even if the mark changed in flight");

    await create("f-tbl");
    await open("f-tbl", "results");
    const targetSelect = parts.get("[data-form-table-target]")!;
    targetSelect.value = JSON.stringify(["ds", "t1"]);
    targetSelect.listeners.change!({});
    await settle();
    assert.equal(bench.hasAttribute("data-stage-new"), false, "linking a table changes the new form");

    // Selecting a form queues behind the write. Its receipt belongs to the previous form only.
    const note = parts.get("[data-form-note]")!;
    const trial = () => parts.get("[data-form-pane=preview]")!.listeners.submit!({ preventDefault() {} });
    const current = () => JSON.parse(bench.getAttribute("data-assistant-context")!).object.id;
    await open("f1", "preview");
    const preview = parts.get("[data-form-preview]")!;
    preview.querySelectorAll = selector => selector === "[data-answer-id]"
      ? preview.children.flatMap(field => field.children).filter(input => input.dataset.answerId) : [];
    preview.querySelectorAll("[data-answer-id]")[0]!.value = "上午";
    trial();
    await settle();
    assert.deepEqual(writes, ["/forms/f-409/delete", "/forms/f-del/delete", "/forms/f-tbl/table", "/forms/f1/submit"]);
    await open("f-tbl", "results");
    assert.equal(title.value, "已有表单");
    assert.equal(current(), "f1");
    assert.deepEqual(submitted, ["上午"]);
    submit.resolve({ ok: true });
    await settle();
    assert.equal(current(), "f-tbl");
    assert.equal(title.value, "");
    assert.equal(note.textContent, "");

    const input = bench.querySelector("[data-form-import-files]")!;
    let reads = 0, picks = 0;
    input.click = () => { picks++; };
    const chooseFile = async () => {
      Object.assign(input, { files: [{ name: "a.json", text: async () => { reads++; return "{}"; } }] });
      input.listeners.change?.({});
      input.onchange?.();
      await settle();
    };
    await click("[data-form-import]");
    await chooseFile();
    assert.equal(writes.at(-1), "/forms/f-tbl/answers");
    await open("f1", "editor");
    assert.equal(title.value, "");
    imported.resolve({ imported: 1, skipped: 0, rejected: [] });
    await settle();
    assert.equal(title.value, "已有表单");
    assert.equal(note.textContent, "");

    // Opening the next form is already in the queue when the file picker returns.
    await open("f-tbl", "results");
    await click("[data-form-import]");
    opening = holdPageRequest(t);
    await open("f1", "results");
    assert.ok(opening.waiting());
    await chooseFile();
    opening.release();
    await settle();
    assert.equal(title.value, "已有表单");

    // Even revisiting the same form is a new editor. A late file selection belongs to the old one.
    await click("[data-form-import]");
    await open("f-tbl", "results");
    await open("f1", "results");
    await chooseFile();
    assert.deepEqual(writes.filter(path => path.endsWith("/answers")), ["/forms/f-tbl/answers"]);
    assert.equal(picks, 3);
    assert.equal(reads, 1, "stale file selections are not read");

    await open("f1", "preview");
    const switching = open("f-tbl", "editor");
    trial();
    await switching;
    assert.equal(current(), "f-tbl");
    assert.deepEqual(submitted, ["上午"], "the old trial cannot submit to the newly opened form");
  } finally {
    lifetime.abort();
    Object.assign(globalThis, saved);
  }
});
