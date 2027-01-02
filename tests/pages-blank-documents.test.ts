import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { EditorState, type Transaction } from "prosemirror-state";
import { absorbBlocks, editedBlocks, hasSavedEdits } from "../plugins/native/pages/dist/editor-block-ids.js";
import { pagesManifest, pagesNodeJSON, pagesSchema, preparePagesImport } from "@molis-ai/molis-work-plugin-pages";
import { readMaterialUploads } from "@molis-ai/molis-work-service-materials";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import { fakeLifetime } from "./fixtures/fake-client-lifetime.js";
import { mountPagesClient, pagesHost } from "./fixtures/pages-host.js";
import { holdPageRequest } from "./fixtures/page-request.js";
import { chinesePagePacks, installPageClientText, pageTextForPacks } from "./fixtures/page-text-packs.js";

// BP pages blank documents stay: decision 70 (specs/slimming-and-unified-permissions/spec.md §5.4 B-1) replaces W2-18
// decision 6. A 「新建文档」 left with nothing written is kept, however the person leaves it; only the person deletes it.

interface FakeNode {
  hidden: boolean; textContent: string; value: string; title: string; className: string; innerHTML: string; draggable: boolean;
  dataset: Record<string, string>; style: Record<string, string>; children: FakeNode[];
  listeners: Record<string, (event: unknown) => void | Promise<void>>;
  classList: { toggle(): void; add(): void; remove(): void };
  setAttribute(name?: string, value?: string): void; getAttribute(): null; toggleAttribute(name: string, force?: boolean): boolean; append(...nodes: FakeNode[]): void; replaceChildren(...nodes: FakeNode[]): void;
  querySelector(selector?: string): FakeNode | null; querySelectorAll(): FakeNode[]; closest(): null; contains(): boolean;
  focus(): void; select(): void; removeEventListener(): void; showModal(): void; close(): void;
  addEventListener(type: string, fn: (event: unknown) => void): void;
  readonly lastElementChild: FakeNode;
}
function element(): FakeNode {
  const attrs = new Map<string, string>();
  const node: FakeNode = {
    hidden: true, textContent: "", value: "", title: "", className: "", innerHTML: "", draggable: false, dataset: {}, style: {}, children: [], listeners: {},
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute(name, value) { if (name !== undefined) attrs.set(name, String(value ?? "")); },
    getAttribute() { return null; },
    toggleAttribute(name, force) {
      const keep = force === undefined ? !attrs.has(name) : force;
      if (keep) attrs.set(name, ""); else attrs.delete(name);
      return keep;
    },
    append(...nodes) { node.children.push(...nodes); }, replaceChildren(...nodes) { node.children = nodes.flat(); },
    querySelector() { return element(); }, querySelectorAll() { return []; }, closest() { return null; }, contains() { return false; },
    focus() {}, select() {}, removeEventListener() {}, showModal() {}, close() {},
    addEventListener(type, fn) { node.listeners[type] = fn; },
    get lastElementChild() { return node.children.at(-1) ?? node; },
  };
  return node;
}
const click = (targetSelector: string, dataset: Record<string, string> = {}) => {
  const target = {
    nodeType: 1, dataset, getAttribute: () => null, setAttribute() {}, removeAttribute() {},
    getBoundingClientRect: () => ({ left: 0, right: 120, top: 0, bottom: 30, width: 120, height: 30 }),
    classList: { toggle() {}, add() {}, remove() {} },
    closest(selector: string) { return selector === targetSelector ? target : null; },
  };
  return { target, preventDefault() {}, stopPropagation() {} };
};
const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise(resolve => setImmediate(resolve)); };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const paragraph = (id: string, value: string) => ({
  type: "paragraph", attrs: { note: "", id }, ...(value ? { content: [{ type: "text", text: value }] } : {}),
});
const text = (value: string, ...following: ReturnType<typeof paragraph>[]) => ({ type: "doc", content: [paragraph("first", value), ...following] });
const EMPTY = text("");

interface Doc { id: string; folder_id?: string; title: string; body: unknown; version: number; goal_id: string; fixed_ordinal: number }

type EditorConfig = {
  doc: unknown;
  onChange: () => void;
  onCreateFromAi(input: { title: string; text: string; request_id: string }, current: () => boolean): Promise<boolean>;
};
async function mounted(t: TestContext, initial: Doc[], confirm: () => boolean | Promise<boolean> = () => true, project = "A") {
  const store = new Map<string, Doc>(initial.map(doc => [doc.id, doc]));
  const calls: Array<{ method: string; path: string; body: Record<string, unknown> }> = [], templates: Record<string, unknown>[] = [];
  let editorBody: unknown = EMPTY, editor: EditorConfig | undefined, created = 0, disposed = 0;
  const removed = { id: "f1", title: "参考资料".repeat(1050), document_ids: ["OLD"] };
  const toast = { message: "", undo: undefined as (() => void) | undefined }, restored: unknown[] = [];
  const runtime = { project, beforeConfirm: async () => {} };
  // Disposing a page must release its editor without deleting its draft.
  const lifetime = fakeLifetime({ close() { assert.fail("the page registered a closing action"); } });
  const saved = { fetch: globalThis.fetch, document: (globalThis as { document?: unknown }).document, window: (globalThis as { window?: unknown }).window };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const workbench = element(), rows = element(), titleInput = element(), note = element();
  // The workbench watches this attribute: a page that says it is back at its list is a record to forget.
  const attributes = new Map<string, string>();
  workbench.setAttribute = (name, value) => { attributes.set(String(name), String(value)); };
  (workbench as { getAttribute(name?: string): string | null }).getAttribute = name => attributes.get(String(name)) ?? null;
  const parts = new Map<string, FakeNode>([["[data-pages-rows]", rows], ["[data-pages-title]", titleInput], ["[data-pages-note]", note]]);
  workbench.querySelector = (selector?: string) => {
    const found = parts.get(selector ?? ""); if (found) return found;
    const made = element(); parts.set(selector ?? "", made); return made;
  };
  // The import dialog: its parts are the same nodes each time, so a test can reach the buttons the client listens on.
  const dialog = element(), dialogParts = new Map<string, FakeNode>(), importButton = element(), importedChecks = [element()];
  Object.assign(importedChecks[0]!, { checked: true, value: "doc-1" });
  dialog.querySelector = (selector?: string) => {
    let found = dialogParts.get(selector ?? ""); if (!found) { found = element(); dialogParts.set(selector ?? "", found); } return found;
  };
  const documents = element();
  documents.querySelectorAll = () => documents.children.length ? documents.children.map(card => card.children[0]!.children[0]!) : importedChecks;
  dialogParts.set("[data-pages-import-documents]", documents);
  const importPart = (name: string) => dialog.querySelector(`[data-pages-import-${name}]`)!;
  parts.set("[data-pages-import-dialog]", dialog);
  (workbench as { querySelectorAll(selector?: string): FakeNode[] }).querySelectorAll = selector => selector === "[data-pages-import]" ? [importButton] : [];
  const docListeners = new Map<string, Array<(event: unknown) => void>>();
  Object.assign(globalThis, {
    document: { querySelector: (selector: string) => selector === "[data-pages=workbench]" ? workbench : null, createElement: () => element(),
      addEventListener(type: string, fn: (event: unknown) => void) { const list = docListeners.get(type) ?? []; list.push(fn); docListeners.set(type, list); },
      dispatchEvent(event: { type: string }) { for (const fn of docListeners.get(event.type) ?? []) fn(event); },
      activeElement: null, hidden: false, body: { dataset: { routePrefix: "" } } },
    window: {
      listeners: new Map<string, Array<(event: { type?: string; detail?: unknown }) => void>>(),
      dispatchEvent(event: { type: string; detail?: unknown }) { for (const fn of this.listeners.get(event.type) ?? []) fn(event); },
      addEventListener(type: string, fn: (event: { type?: string; detail?: unknown }) => void) { const list = this.listeners.get(type) ?? []; list.push(fn); this.listeners.set(type, list); },
      editor: {
        emptyDoc: () => EMPTY, canShow: () => true,
        bindComments: () => async () => {}, mountPagesLanding: () => ({ report() {} }), // This fixture tests discard; real comments are covered by the editor/browser regressions.
        mount: (_host: unknown, given: EditorConfig) => { editorBody = given.doc; editor = given; return { id: "editor" }; },
        destroy() { disposed++; }, endPagesTransients() {}, setDoc: (_editor: unknown, doc: unknown) => { editorBody = doc; }, getDoc: () => editorBody, editedBlocks, hasSavedEdits,
        absorb(_editor: unknown, sent: unknown, saved: unknown) {
          const view = {
            state: EditorState.create({ doc: pagesSchema.nodeFromJSON(editorBody) }),
            dispatch(tr: Transaction) { this.state = this.state.apply(tr); },
          };
          if (absorbBlocks(view as Parameters<typeof absorbBlocks>[0], sent, saved)) editorBody = pagesNodeJSON(view.state.doc);
        },
      },
    },
  });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const parsed = new URL(url, "http://pages.test"), method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ method, path: parsed.pathname, body });
    if (parsed.pathname === "/api/board") return json({ goals: [] });
    if (parsed.pathname === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages") {
      if (method === "GET") return json({ items: [...store.values()], next_cursor: null });
      created += 1;
      const doc: Doc = { id: `N${created}`, title: String(body.title ?? (body.template_id ? "周报模板" : "")), body: body.body ?? (body.template_id ? text("模板正文") : EMPTY), version: 1, goal_id: "", fixed_ordinal: 0 };
      store.set(doc.id, doc);
      return json({ document: doc, creation_token: `only-this-creator-can-discard-new-${doc.id}` });
    }
    if (parsed.pathname === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/import") {
      created += 1;
      const doc: Doc = { id: `I${created}`, title: "导入的笔记", body: text("导入的正文"), version: 1, goal_id: "", fixed_ordinal: 0 };
      store.set(doc.id, doc);
      return json({ documents: [doc] });
    }
    if (method === "GET" && parsed.pathname.endsWith("/pages/folders")) return json({ items: [], next_cursor: null });
    if (method === "GET" && parsed.pathname.endsWith("/pages/templates")) return json({ items: templates, next_cursor: null, unreadable: 0, default_missing: false });
    if (parsed.pathname.includes("/folders/") && parsed.pathname.endsWith("/delete")) return json({ ok: true, removed });
    const [, id, action] = /^\/api\/plugins\/94020ba8-1177-4976-a21a-f2ee58b702e2\/pages\/([^/]+)(?:\/(.+))?$/.exec(parsed.pathname) ?? [];
    const current = store.get(decodeURIComponent(id ?? ""));
    if (!current) return json({ error: "missing" }, 404);
    if (action === "discard" && (current.version !== 1 || body.creation_token !== `only-this-creator-can-discard-new-${current.id}`)) {
      return json({ error: "改过了", code: "pages.conflict" }, 409);
    }
    if (method === "POST" && (action === "discard" || action === "delete")) {
      store.delete(current.id);
      return json({ ok: true });
    }
    if (method === "POST") {
      if (body.expected_version !== undefined && body.expected_version !== current.version) return json({ error: "改过了", code: "pages.conflict" }, 409);
      const next = { ...current, title: String(body.title ?? current.title), body: body.body ?? current.body, version: current.version + 1 };
      store.set(current.id, next);
      return json({ document: next });
    }
    return json({ document: current });
  }) as typeof fetch;
  const restoreText = installPageClientText("zh", chinesePagePacks("pages"));
  let onRefresh: (event: RefreshEvent) => void | Promise<void>;
  // The frame's shared confirmation box: its request (when it has one) runs first, as in the page.
  mountPagesClient(pagesHost(lifetime, { root: workbench, projectId: () => runtime.project, onRefresh(handler: typeof onRefresh) { onRefresh = handler; return () => {}; },
    showToast: (message: string, options: { undo?: () => void }) => Object.assign(toast, { message, undo: options.undo }),
    invokeAction: async (ref: { capability_id: string }, input: unknown) => {
      if (ref.capability_id === "goals.collection.read") return { goals: [] };
      restored.push({ ref, input });
    },
    confirmBox: async (_dialog: unknown, _ok: unknown, run?: () => Promise<unknown>) => {
      await runtime.beforeConfirm();
      if (!await confirm()) return false;
      await run?.();
      return true;
    } }));
  await flush();
  const fire = async (event: ReturnType<typeof click>) => { await workbench.listeners.click!(event); await flush(); };
  const submitImport = async () => {
    await importButton.listeners.click!({});
    await flush();
    await importPart("submit").listeners.click!({});
    await flush();
  };
  return {
    store, calls, templates, toast, removed, restored, titleInput, note, fire, parts, importButton, importPart, submitImport, lifetime, runtime, disposed: () => disposed,
    refresh: (target?: RefreshEvent["target"], signal = new AbortController().signal) => onRefresh({ trigger: target ? "invalidated" : "manual", target, signal }),
    editor: () => editorBody,
    createFromDraft: (input: Parameters<EditorConfig["onCreateFromAi"]>[0], current = () => true) => editor!.onCreateFromAi(input, current),
    /** The person types: the editor and title change, and the 400 ms autosave runs unless `wait` is false (it is still pending). */
    async write(next: { title?: string; body?: unknown }, wait = true) {
      if (next.title !== undefined) { titleInput.value = next.title; await titleInput.listeners.input?.({}); }
      if (next.body !== undefined) { editorBody = next.body; editor?.onChange(); }
      if (wait) t.mock.timers.tick(400);
      await flush();
    },
    elapse: async (ms: number) => { t.mock.timers.tick(ms); await flush(); },
    /** The workbench shows the page without an item (its Back button, the plugin's name on the tab strip, a tab that is not an item); `fold` is whether it then folds the page to its list, as applyPluginDefault does. */
    async workbenchSelectsNothing(fold: boolean) {
      workbench.listeners["molis-work:select-item"]!(new CustomEvent("molis-work:select-item", { detail: { itemId: null }, cancelable: true }));
      if (fold) workbench.setAttribute("data-expanded", "false");
      await flush();
    },
    /** Through the import dialog, as a person does it: 「导入」, 「导入所选文档」, then 「打开」 on the finished import. */
    async importAndOpen() {
      await submitImport();
      await importPart("open").listeners.click!({});
      await flush();
    },
    discards: () => calls.filter(call => call.path.endsWith("/discard")),
    restore() { restoreText(); t.mock.timers.reset(); Object.assign(globalThis, { fetch: saved.fetch, document: saved.document, window: saved.window }); },
    editorOpen: () => parts.get("[data-pages-stage-workspace]")?.hidden === false,
    expanded: () => attributes.get("data-expanded"),
    justCreated: () => Object.hasOwn(workbench.dataset, "stageNew"),
    /** What the surface tells the Assistant and the placement bar it has in hand (null before the page has said anything). */
    context: () => attributes.has("data-assistant-context") ? JSON.parse(attributes.get("data-assistant-context")!) as { plugin_id: string; object?: { kind: string; id: string; title: string } } : null,
  };
}
const existing = (id: string, title: string, body: unknown = EMPTY): Doc => ({ id, title, body, version: 4, goal_id: "", fixed_ordinal: 0 });

test("113-6 Pages reads only the named document, discards a revoked read and preserves an unsaved title and body", async t => {
  const a = existing("A", "Original", text("original")), b = existing("B", "Other");
  const page = await mounted(t, [a, b]);
  try {
    await page.fire(click("button[data-page-id]", { pageId: a.id }));
    const target = { topics: ["self"], subjects: [{ kind: "pages_document", id: a.id }] } as const;
    const start = page.calls.length;
    await page.refresh({ topics: ["view:comments"], subjects: target.subjects });
    await page.refresh({ topics: ["self"], subjects: [{ kind: "pages_generation", id: "receipt" }] });
    assert.equal(page.calls.length, start);
    const remote = { ...a, title: "Remote", body: text("remote"), version: a.version + 1 };
    page.store.set(a.id, remote);
    const originalFetch = globalThis.fetch;
    const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>(), abort = new AbortController();
    globalThis.fetch = async () => { started.resolve(); await release.promise; return json({ document: remote }); };
    const pending = Promise.resolve(page.refresh(target, abort.signal));
    await started.promise;
    abort.abort(); release.resolve();
    await Promise.allSettled([pending]);
    globalThis.fetch = originalFetch;
    assert.deepEqual([page.titleInput.value, page.editor()], [a.title, a.body]);

    await page.refresh(target);
    assert.deepEqual(page.calls.slice(start).map(call => call.path.split("/").at(-1)), [a.id]);
    assert.deepEqual([page.titleInput.value, page.editor()], [remote.title, remote.body]);
    await page.write({ title: "My draft", body: text("my words") }, false);
    page.store.set(a.id, { ...remote, title: "Remote again", version: remote.version + 1 });
    await page.refresh(target);
    assert.deepEqual([page.titleInput.value, page.editor()], ["My draft", text("my words")]);
    assert.ok(page.note.textContent, "the person can see the document was changed elsewhere");
    await page.write({});
    assert.equal(page.store.get(a.id)?.title, "My draft");
    assert.equal(page.note.textContent, "", "the hint clears after the draft is saved against the new revision");
  } finally { page.restore(); }
});

for (const action of ["star", "move", "delete folder", "placement"] as const) {
  test(`LOGIC-02 and LOGIC-03 save edits to the open document before ${action}`, async t => {
    const page = await documentPage(t, [{ ...existing("OLD", "原稿"), ...(action === "move" ? {} : { folder_id: "f1" }) }]);
    await page.select("OLD");
    await page.write({ title: "新标题" }, false);
    if (action === "star") await page.fire(click("[data-pages-star-editor]"));
    if (action === "move") {
      await page.fire(click("[data-pages-move]", { pagesMove: "OLD" }));
      await page.fire(click("[data-pages-move-to]", { pagesMoveTo: "folder-2" }));
    }
    if (action === "delete folder") await page.fire(click("[data-pages-folder-delete]", { pagesFolderDelete: "f1" }));
    if (action === "placement") {
      const settle: Promise<unknown>[] = [];
      window.dispatchEvent(new CustomEvent("molis:placement-flush", { detail: { mode: "move", object: { kind: "pages_document", id: "OLD" }, settle } }));
      assert.equal(settle.length, 1);
      await Promise.all(settle);
    }
    assert.equal(page.store.get("OLD")?.title, "新标题");
    assert.equal(page.calls.some(call => call.body.code === "pages.conflict"), false);
    if (action === "placement") return;
    const after = page.calls.findIndex(({ body, path }) => action === "star" ? body.starred === true : action === "move" ? body.folder_id === "folder-2" : path.endsWith("/folders/f1/delete"));
    const save = page.calls.findIndex(call => call.body.title === "新标题");
    assert.ok(save >= 0 && save < after);
    if (action === "delete folder") {
      assert.ok(page.toast.message.length <= 4000);
      page.toast.undo!();
      await flush();
      assert.deepEqual(page.restored, [{ ref: { capability_id: "pages.folders.restore" }, input: { folder: page.removed } }]);
    }
  });
}

test("a targeted folder refresh leaves an unnamed folder blank when renaming", async t => {
  const page = await documentPage(t);
  intercept("/folders/f1", () => json({ subject: { id: "f1", kind: "pages_folder" }, title: zh("pages.folder.untitled"), content: "" }));
  await page.refresh({ subjects: [{ kind: "pages_folder", id: "f1" }] });
  const dialog = page.parts.get("[data-pages-name]")! as FakeNode & { onclose(): void };
  const input = element();
  input.value = "stale";
  dialog.querySelector = selector => selector === "[data-name-input]" ? input : element();
  const pending = page.fire(click("[data-pages-folder-rename]", { pagesFolderRename: "f1" }));
  await flush();
  assert.equal(input.value, "");
  dialog.onclose();
  await pending;
});

const zh = pageTextForPacks("zh", chinesePagePacks("pages"));

async function documentPage(t: TestContext, initial: Doc[] = [], project?: string) {
  const page = await mounted(t, initial, undefined, project);
  t.after(page.restore);
  const receipts: Array<{ note?: string; object?: { id: string } }> = [];
  window.addEventListener("molis:placement-result", event => receipts.push((event as CustomEvent).detail));
  const select = (pageId: string) => page.fire(click("button[data-page-id]", { pageId }));
  const assertOpen = (doc: Pick<Doc, "title" | "body">) => {
    assert.equal(page.titleInput.value, doc.title);
    assert.deepEqual(page.editor(), doc.body);
  };
  return { ...page, select, assertOpen, receipts };
}

/** Intercept only the route under test. All other reads and writes still reach the mounted store. */
function intercept(path: string, reply: (send: () => Promise<Response>, init: RequestInit) => Promise<Response> | Response) {
  const request = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const send = () => request(url, init);
    return String(url).endsWith(path) ? reply(send, init ?? {}) : send();
  };
}

async function previewImport(page: Awaited<ReturnType<typeof mounted>>, source: string) {
  const original = globalThis.FileReader, send = globalThis.fetch;
  Object.assign(globalThis, { FileReader: class {
    result = "";
    onload!: () => void;
    async readAsDataURL(file: File) {
      this.result = "data:text/markdown;base64," + Buffer.from(await file.arrayBuffer()).toString("base64");
      this.onload();
    }
  } });
  try {
    const file = new File([source], "计划.md");
    const files = page.importPart("files");
    const read = Promise.withResolvers<void>();
    intercept("/pages/import/preview", async (_, init) => {
      const input = JSON.parse(String(init.body)) as { files: Array<{ name: string; data: string }> };
      const batch = await readMaterialUploads(input.files.map(item => ({ file_name: item.name, data_base64: item.data }))).finally(read.resolve);
      return json(preparePagesImport(batch));
    });
    await page.importButton.listeners.click!({});
    await flush();
    Object.assign(files, { files: [file] });
    await files.listeners.change!({});
    await read.promise;
    await flush();
  } finally {
    globalThis.fetch = send;
    if (original) globalThis.FileReader = original; else Reflect.deleteProperty(globalThis, "FileReader");
  }
}

test("the Pages import preview keeps inline words together, breaks visible and table columns separate", async t => {
  const page = await documentPage(t);
  const source = "甲**乙**丙  \n下一[行](https://example.test)\n\n| 项 | 值 |\n| --- | --- |\n| **A**B | 1 |\n| C | 2 |";
  await previewImport(page, source);
  const preview = (node: FakeNode): string => node.className === "pages-import-body" ? node.textContent : node.children.map(preview).join("");
  assert.equal(preview(page.importPart("documents")), "甲乙丙\n下一行\n项\t值\nAB\t1\nC\t2");
  assert.equal(page.store.size, 0);
});

test("opening an imported document uses the latest title, body and base for the next save", async t => {
  const page = await documentPage(t);
  const newer = existing("I1", "已经改过", text("新正文"));
  intercept("/pages/I1", (send, init) => {
    if (init.method === "GET") page.store.set("I1", newer);
    return send();
  });
  await page.importAndOpen();
  page.assertOpen(newer);
  await page.write({ title: "接着写" });
  assert.equal(page.store.get("I1")?.title, "接着写");
  assert.deepEqual(page.store.get("I1")?.body, newer.body);
  assert.equal(page.store.get("I1")?.version, newer.version + 1);
});

test("opening an imported document never substitutes a deleted first document or its receipt", async t => {
  const page = await documentPage(t);
  const second = existing("I2", "另一篇", text("第二篇的正文"));
  intercept("/pages/import", async send => {
    await send();
    const first = page.store.get("I1")!;
    page.store.delete(first.id);
    page.store.set(second.id, second);
    return json({ documents: [first, second] });
  });
  await page.importAndOpen();
  assert.equal(page.editorOpen(), false);
  assert.equal(page.importPart("status").textContent, zh("pages.import.imported-count", { count: 2 }));
  assert.equal(page.importPart("latest").textContent, zh("pages.error.not-found"));
  assert.equal(page.importPart("submit").hidden, true);
  assert.equal(page.importPart("open").textContent, zh("pages.import.retry-open"));
  assert.deepEqual([...page.store.values()], [second]);
  assert.deepEqual(page.calls.filter(call => call.method === "POST").map(call => call.path.split("/").pop()), ["import"]);
});

test("opening an imported document sees a refresh that arrived after the import completed", async t => {
  const page = await documentPage(t);
  await page.submitImport();
  const newer = existing("I1", "列表已经刷新", text("新内容"));
  page.store.set(newer.id, newer);
  await page.refresh({ topics: ["self"], subjects: [{ kind: "pages_document", id: newer.id }] });
  await page.importPart("open").listeners.click!({});
  page.assertOpen(newer);
});

function offlineImport(retry: () => Promise<void> | Response) {
  let reads = 0;
  intercept("/pages/I1", async (send, init) => {
    if (init.method === "GET") {
      if (++reads === 1) throw new TypeError("Offline");
      if (reads === 2) return (await retry()) ?? send();
    }
    return send();
  });
  return () => reads;
}

test("opening an imported document offline preserves the full original preview and retries only the read", async t => {
  const page = await documentPage(t);
  const source = "起".repeat(4000) + "全文末尾";
  await previewImport(page, source);
  const details = page.importPart("documents").children[0]?.lastElementChild;
  assert.ok(details, "the imported document has a preview");
  const content = details.lastElementChild;
  assert.equal(content.textContent, source.slice(0, 4000) + "…");
  const reads = offlineImport(() => json({}, 503));
  const submit = page.importPart("submit"), open = page.importPart("open");
  await submit.listeners.click!({});
  assert.equal(page.importPart("status").textContent, zh("pages.import.imported-count", { count: 1 }));
  assert.equal(submit.hidden, true);
  Object.assign(details, { open: true });
  await details.listeners.toggle?.({});
  assert.equal(content.textContent, source);
  assert.equal(details.children[0]?.textContent, zh("pages.import.preview-imported"));
  assert.equal(open.textContent, zh("pages.import.retry-open"));
  await open.listeners.click!({});
  assert.equal(page.editorOpen(), false);
  assert.ok(page.importPart("latest").textContent.startsWith(zh("pages.import.read-current-failed")));
  const newer = existing("I1", "恢复后", text("已更新"));
  page.store.set(newer.id, newer);
  const loading = open.listeners.click!({});
  await open.listeners.click!({});
  await loading;
  assert.equal(reads(), 3);
  assert.deepEqual(page.receipts.map(r => r.note), [zh("pages.import.imported-count", { count: 1 })]);
  page.assertOpen(newer);
  assert.deepEqual(page.calls.filter(call => call.method === "POST").map(call => call.path.split("/").pop()), ["import"]);
});

for (const change of ["selection", "project", "unload"]) test(`opening an imported document cancels a delayed retry on ${change}`, async t => {
  const original = existing("A", "另一个目标", text("保留此页"));
  const page = await documentPage(t, [original]);
  const retry = holdPageRequest(t);
  const reads = offlineImport(retry.wait);
  await page.submitImport();
  const opening = page.importPart("open").listeners.click!({});
  await flush();
  assert.equal(reads(), 2);
  if (change === "selection") await page.select(original.id);
  else if (change === "project") page.runtime.project = "B";
  else page.lifetime.unload();
  retry.release();
  await opening;
  if (change === "selection") page.assertOpen(original);
  else {
    assert.equal(page.editorOpen(), false);
    if (change === "project") assert.equal(page.importPart("latest").textContent, zh("pages.import.project-changed"));
  }
});

test("the discard route exists next to delete and maps to pages.discard", () => {
  assert.ok(pagesManifest.routes?.some(route => route.route_id === "pages.discard" && route.method === "POST" && route.path === "/pages/:id/discard"));
});

test("BP pages blank documents stay: a 「新建文档」 left with nothing written is kept however the person leaves it, and nothing is discarded", async t => {
  const page = await mounted(t, [existing("A", "周报", text("本周"))]);
  try {
    await page.fire(click("[data-pages-new]"));
    assert.equal(page.context()?.object?.id, "N1", "the open document is named while it is open");
    assert.equal(page.justCreated(), true);
    await page.fire(click("[data-pages-back]"));
    assert.equal(page.editorOpen(), false, "back to the list");
    assert.equal(page.context()?.object, undefined, "the closed document is not the object in hand");
    assert.equal(page.justCreated(), false);
    await page.fire(click("[data-pages-new]"));
    await page.fire(click("button[data-page-id]", { pageId: "A" }));
    assert.deepEqual(page.editor(), text("本周"), "another document opened");
    assert.equal(page.justCreated(), false);
    await page.fire(click("[data-pages-new]"));
    await page.fire(click("[data-pages-new]"));
    await page.workbenchSelectsNothing(true);
    await page.fire(click("[data-pages-new]"));
    page.lifetime.hideSurface(); await page.elapse(0);
    page.lifetime.showSurface(); await page.elapse(0);
    assert.equal(page.editorOpen(), true, "hiding the page leaves the editor as it was");
    await page.importAndOpen();
    await page.fire(click("[data-pages-new]"));
    page.lifetime.unload(); await page.elapse(0);
    assert.equal(page.disposed(), 1, "the editor and its floating controls are released once on unload");
    assert.deepEqual(page.discards(), [], "no leaving takes a document back");
    assert.deepEqual([...page.store.keys()].sort(), ["A", "I6", "N1", "N2", "N3", "N4", "N5", "N7"], "every blank document is still there");
    assert.equal(page.note.textContent, "");
  } finally { page.restore(); }
});

test("discarding an untouched document requires confirmation and uses the creator's receipt, never ordinary delete", async t => {
  let approved = false;
  const page = await mounted(t, [], () => approved);
  try {
    const send = globalThis.fetch;
    globalThis.fetch = async (url, init) => new URL(String(url)).pathname.endsWith("/pages/folders")
      ? new Response(null, { status: 503 }) : send(url, init);
    await page.fire(click("[data-pages-new]"));
    assert.equal(page.context()?.object?.id, "N1", "the document opens even if the directory is unavailable");
    await page.fire(click("[data-stage-discard-new]"));
    assert.ok(page.store.has("N1") && page.justCreated());
    assert.equal(page.discards().length, 0);
    approved = true;
    await page.fire(click("[data-stage-discard-new]"));
    assert.deepEqual(page.discards().map(call => call.body.creation_token), ["only-this-creator-can-discard-new-N1"]);
    assert.ok(!page.store.has("N1"));
    assert.equal(page.editorOpen(), false);
    assert.ok(!page.calls.some(call => call.path.endsWith("/delete")));
  } finally { page.restore(); }
});

test("a refresh that saw the new document pinned or removed wins over a late creation receipt", async t => {
  const page = await mounted(t, []), send = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      const reply = await send(url, init);
      if (init?.method === "POST" && String(url).endsWith("/pages")) {
        const { document: { id } } = await reply.clone().json() as { document: Doc };
        if (id === "N1") page.store.delete(id);
        else page.store.get(id)!.fixed_ordinal = 1;
        await page.refresh({ subjects: [{ kind: "pages_document", id }] });
      }
      return reply;
    };
    await page.fire(click("[data-pages-new]"));
    assert.equal(page.editorOpen(), false, "the removed document does not reopen");
    await page.fire(click("[data-pages-new]"));
    assert.equal(page.context()?.object?.id, "N2");
    assert.equal(page.justCreated(), false, "a saved version cannot be discarded as new");
  } finally { page.restore(); }
});

test("a new document edited elsewhere is kept even while discard is being confirmed", async t => {
  const shown = Promise.withResolvers<void>(), confirm = Promise.withResolvers<boolean>();
  const page = await mounted(t, [], () => { shown.resolve(); return confirm.promise; });
  try {
    await page.fire(click("[data-pages-new]"));
    const pending = page.fire(click("[data-stage-discard-new]"));
    await shown.promise;
    const changed = existing("N1", "另一窗口的标题", text("保留正文"));
    page.store.set(changed.id, changed);
    await page.refresh({ topics: ["self"], subjects: [{ kind: "pages_document", id: changed.id }] });
    assert.equal(page.justCreated(), false);
    confirm.resolve(true);
    await pending;
    assert.deepEqual([page.titleInput.value, page.editor()], [changed.title, changed.body]);
    assert.ok(page.store.has(changed.id));
    assert.equal(page.discards().length, 0);
    assert.ok(!page.calls.some(call => call.path.endsWith("/delete")));
  } finally { confirm.resolve(false); page.restore(); }
});

test("the owner can refuse discard before the editor receives a newer version", async t => {
  const page = await mounted(t, []);
  try {
    await page.fire(click("[data-pages-new]"));
    const changed = existing("N1", "后来写入", text("不能丢掉"));
    page.store.set(changed.id, changed);
    await page.fire(click("[data-stage-discard-new]"));
    assert.equal(page.discards().length, 1);
    assert.equal(page.justCreated(), false);
    assert.ok(page.editorOpen() && page.store.has(changed.id));
    await page.refresh();
    assert.deepEqual([page.titleInput.value, page.editor()], [changed.title, changed.body]);
    assert.ok(!page.calls.some(call => call.path.endsWith("/delete")));
  } finally { page.restore(); }
});

test("cancelling a new document deletion keeps it, and a late deletion cannot close the next draft", async t => {
  let approved = false, asked = 0;
  const page = await mounted(t, [existing("A", "周报", text("本周"))], () => { asked++; return approved; });
  const started = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  try {
    await page.fire(click("[data-pages-new]"));
    await page.fire(click("[data-pages-delete]"));
    assert.equal(asked, 1);
    assert.equal(page.context()?.object?.id, "N1");
    assert.equal(page.justCreated(), true);
    assert.ok(page.store.has("N1"));
    assert.ok(!page.calls.some(call => call.path.endsWith("/delete")));
    approved = true;
    const send = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith("/N1/delete")) { started.resolve(); await release.promise; }
      return send(url, init);
    };
    const pending = page.fire(click("[data-pages-delete]"));
    await started.promise;
    assert.equal(asked, 2);
    await page.fire(click("button[data-page-id]", { pageId: "A" }));
    await page.write({ title: "正在写", body: text("新内容") }, false);
    release.resolve();
    await pending;
    assert.ok(!page.store.has("N1"));
    assert.equal(page.calls.filter(call => call.path.endsWith("/delete")).length, 1);
    assert.equal(page.editorOpen(), true);
    assert.equal(page.context()?.object?.id, "A");
    assert.deepEqual([page.titleInput.value, page.editor()], ["正在写", text("新内容")]);
    await page.write({});
    assert.deepEqual([page.store.get("A")?.title, page.store.get("A")?.body], ["正在写", text("新内容")]);
  } finally { release.resolve(); page.restore(); }
});

test("a second press of 「新建文档」 before the first is answered makes no second document", async t => {
  const page = await mounted(t, [existing("A", "周报", text("本周"))]);
  try {
    await Promise.all([page.fire(click("[data-pages-new]")), page.fire(click("[data-pages-new]"))]);
    assert.deepEqual([...page.store.keys()].sort(), ["A", "N1"]);
    await page.fire(click("[data-pages-new]"));
    assert.deepEqual([...page.store.keys()].sort(), ["A", "N1", "N2"], "a later press makes another");
    await page.write({ title: "第一次协作" }, false);
    assert.equal(page.justCreated(), false, "the shortcut disappears before autosave, even when only the title changed");
  } finally { page.restore(); }
});

async function templatePage(t: TestContext, answer: "saved" | "offline" | "lost" | "empty" | "missing-key" = "saved") {
  const template = { ...existing("T", "我的模板", text("模板内容")), template_key: "tpl" };
  const page = await documentPage(t, [existing("A", "手头的稿子", text("正文")), template], "personal");
  page.templates.push({ id: "T", template_key: "tpl", source: "saved", title: template.title, summary: "模板内容", ordinal: 0, is_default: true });
  const dialog = Object.assign(page.parts.get("[data-pages-template-dialog]")!, { open: false });
  const status = element(), list = element(), reload = element();
  page.parts.set("[data-pages-template-list]", list);
  dialog.querySelector = selector => selector === "[data-pages-template-status]" ? status : selector === "[data-pages-template-reload]" ? reload : list;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; };
  const open = () => page.fire(click("[data-pages-templates]"));
  const edit = () => page.fire(click("[data-template-edit]", { templateEdit: template.id }));
  const toggle = () => page.fire(click("[data-template-default]", { templateDefault: template.id }));
  const retry = () => page.fire(click("[data-pages-template-reload]"));
  const pinned = () => {
    assert.ok(list.innerHTML.includes(template.title));
    return list.innerHTML.includes('aria-pressed="true"');
  };
  const writes: Array<{ template_key: string | null }> = [];
  intercept("/templates/default", (_, init) => {
    const saved = JSON.parse(String(init.body));
    writes.push(saved);
    if (answer === "offline") throw new TypeError("offline");
    page.templates[0]!.is_default = saved.template_key === template.template_key;
    if (answer === "lost") throw new TypeError("offline");
    if (answer === "empty") return new Response(null, { status: 204 });
    return json(answer === "missing-key" ? {} : saved);
  });
  const delay = (path: string, response?: Response) => {
    const hold = holdPageRequest(t);
    let first = true;
    intercept(path, async send => {
      if (!first) return send();
      first = false;
      const result = response ?? await send();
      await hold.wait();
      return result;
    });
    return hold;
  };
  return { ...page, template, dialog, status, open, edit, reload, toggle, retry, pinned, writes, delay };
}

for (const [action, path] of [["edit", "/pages/T"], ["new", "/pages/templates"], ["created", "/pages"]] as const) {
  test(`a delayed template ${action} leaves a later document and its unsaved typing in place`, async t => {
    const page = await templatePage(t);
    if (action === "edit") await page.open();
    const hold = page.delay(path);
    const pending = action === "edit" ? page.edit() : page.fire(click("[data-pages-new]"));
    await hold.started;
    await page.select("A");
    const draft = { title: "继续写", body: text("尚未保存") };
    await page.write(draft, false);
    hold.release();
    await pending;
    assert.equal(page.context()?.object?.id, "A");
    page.assertOpen(draft);
    assert.equal(page.store.get("A")?.title, "手头的稿子");
    assert.deepEqual(page.receipts.map(r => r.object?.id), action === "edit" ? [] : ["N1"]);
    assert.equal(page.store.size, action === "edit" ? 2 : 3);
    if (action !== "edit") assert.deepEqual(page.store.get("N1")?.body, text("模板正文"));
    await page.write({});
    assert.deepEqual(page.store.get("A")?.body, draft.body);
  });
}

test("a delayed template edit respects a return to the list, then a fresh request can open it", async t => {
  const page = await templatePage(t);
  await page.open();
  const hold = holdPageRequest(t);
  intercept("/pages/T", async send => { await hold.wait(); return send(); });
  const opening = page.edit();
  await hold.started;
  await page.workbenchSelectsNothing(true);
  hold.release();
  await opening;
  assert.equal(page.editorOpen(), false);
  await page.open();
  await page.edit();
  assert.equal(page.context()?.object?.id, "T");
  assert.deepEqual(page.editor(), page.template.body);
});

test("a delayed template edit failure does not put its error on a different document", async t => {
  const page = await templatePage(t);
  await page.open();
  const hold = page.delay("/pages/T", json({ error: "无法加载" }, 503));
  const opening = page.edit();
  await hold.started;
  await page.select("A");
  hold.release();
  await opening;
  assert.equal(page.context()?.object?.id, "A");
  assert.equal(page.note.textContent, "");
});

for (const moved of [false, true]) test(`a delayed template warning stays with the blank document after navigation=${moved}`, async t => {
  const page = await templatePage(t);
  const hold = page.delay("/pages/templates", json({ items: [], next_cursor: null, unreadable: 1, default_missing: true }));
  const pending = page.fire(click("[data-pages-new]"));
  await hold.started;
  if (moved) await page.select("A");
  hold.release();
  await pending;
  const warning = zh("pages.template.unreadable-blank");
  assert.equal(page.context()?.object?.id, moved ? "A" : "N1");
  assert.deepEqual(page.store.get("N1")?.body, EMPTY);
  assert.equal(page.note.textContent, moved ? "" : warning);
  if (moved) assert.deepEqual(page.receipts.map(r => r.note), [warning]);
});

for (const pinned of [false, true]) test(`default template saved from ${pinned} remains correct when the list fails; retry only reads`, async t => {
  const page = await templatePage(t);
  let reads = 0;
  page.templates[0]!.is_default = pinned;
  intercept("/pages/templates", send => ++reads === 2 ? json({ error: "列表暂时不可用" }, 503) : send());
  await page.open();
  assert.equal(page.pinned(), pinned);
  await page.toggle();
  assert.equal(page.pinned(), !pinned);
  assert.equal(page.status.textContent, zh("pages.template.saved-list-failed"));
  assert.equal(page.reload.hidden, false);
  await Promise.all([page.retry(), page.retry()]);
  assert.equal(page.pinned(), !pinned);
  assert.equal(page.reload.hidden, true);
  assert.equal(page.status.hidden, true);
  assert.equal(reads, 3);
  assert.deepEqual(page.writes, [{ template_key: pinned ? null : "tpl" }]);
  await page.toggle();
  assert.equal(page.pinned(), pinned);
  assert.deepEqual(page.writes[1], { template_key: pinned ? "tpl" : null });
});

for (const answer of ["offline", "lost", "empty", "missing-key"] as const) test(`default template keeps the last confirmed value until read back after ${answer}`, async t => {
  const page = await templatePage(t, answer);
  await page.open();
  await page.toggle();
  assert.equal(page.pinned(), true);
  assert.ok(!page.status.hidden && page.status.textContent);
  assert.notEqual(page.status.textContent, zh("pages.template.saved-list-failed"));
  assert.equal(page.reload.hidden, false);
  await page.retry();
  assert.equal(page.pinned(), answer === "offline");
  assert.equal(page.status.hidden, true);
  assert.equal(page.writes.length, 1);
});

test("default template survives a late list read after reopening the dialog", async t => {
  const page = await templatePage(t);
  await page.open();
  page.dialog.close();
  const hold = page.delay("/pages/templates");
  const earlier = page.open();
  await hold.started;
  await page.toggle();
  assert.equal(page.pinned(), false);
  hold.release();
  await earlier;
  assert.equal(page.pinned(), false);
  assert.equal(page.status.hidden, true);
});

test("「设为默认」 pressed twice goes out once, and a refusal is said in the window, or on the page when the window was closed meanwhile", async t => {
  const page = await mounted(t, [existing("A", "周报", text("本周"))]);
  try {
    page.templates.push({ id: "meeting-notes", template_key: "meeting-notes", source: "builtin", title: "会议纪要", summary: "", ordinal: null, is_default: false });
    const part = (selector: string) => page.parts.get(selector)!, dialog = Object.assign(part("[data-pages-template-dialog]"), { open: false });
    const status = element();
    dialog.querySelector = selector => selector === "[data-pages-template-status]" ? status : element();
    dialog.showModal = () => { dialog.open = true; };
    await page.fire(click("[data-pages-templates]"));
    assert.equal(status.hidden, true, "nothing is wrong before a pin is pressed");
    // The fake server knows no such route: every one of these is refused.
    const sent = () => page.calls.filter(call => call.path.endsWith("/templates/default")).map(call => call.body);
    const press = () => page.fire(click("[data-template-default]", { templateDefault: "meeting-notes" })), listNote = part("[data-pages-list-note]");
    await Promise.all([press(), press()]);
    assert.deepEqual(sent(), [{ template_key: "meeting-notes" }]);
    assert.ok(!status.hidden && status.textContent, "the window says why");
    assert.equal(listNote.hidden, true, "not the page it covers");
    const refused = press();
    dialog.open = false;
    await refused;
    assert.equal(sent().length, 2, "a later press goes out again");
    assert.ok(!listNote.hidden && listNote.textContent, "with the window gone the page says it");
  } finally { page.restore(); }
});

test("Pages sends a repeated create to its plugin path with the same draft request id", async t => {
  const page = await mounted(t, [existing("A", "Source")]);
  try {
    await page.fire(click("button[data-page-id]", { pageId: "A" }));
    const draft = { title: "Notes", text: "Keep these words\r\n\r\n\r\n  second paragraph", request_id: "pages-draft-save" };
    const send = globalThis.fetch, attempts: Array<{ path: string; key: string | null; id: string }> = [];
    globalThis.fetch = async (url, init) => {
      if (init?.method === "POST") {
        attempts.push({ path: new URL(String(url)).pathname, key: new Headers(init.headers).get("x-molis-work-idempotency-key"),
          id: JSON.parse(String(init.body)).request_id });
        if (attempts.length === 1) return new Response(null, { status: 503 });
      }
      return send(url, init);
    };
    await assert.rejects(page.createFromDraft(draft), { status: 503 });
    assert.equal(attempts.length, 1);
    assert.equal(await page.createFromDraft(draft, () => false), false);
    assert.equal(await page.createFromDraft(draft), true);
    const expected = { path: "/api/plugins/" + pagesManifest.plugin_uuid + "/pages", key: draft.request_id, id: draft.request_id };
    assert.deepEqual(attempts, [expected, expected]);
    assert.equal(page.store.get("N1")?.title, draft.title);
    assert.deepEqual(page.store.get("N1")?.body, { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: draft.text }] }] });
  } finally { page.restore(); }
});

test("the delete confirmation never grows to cover a later selection", async t => {
  const page = await documentPage(t, [existing("A", "first"), existing("B", "second"), existing("C", "third")]);
  const pick = (id: string) => page.fire(Object.assign(click("button[data-page-id]", { pageId: id }), { ctrlKey: true }));
  await pick("A");
  await pick("B");
  page.runtime.beforeConfirm = () => pick("C");
  await page.fire(click("[data-pages-star-picked], [data-pages-delete-picked]", { pagesDeletePicked: "" }));
  assert.deepEqual([...page.store.keys()], ["C"]);
  assert.deepEqual(page.calls.filter(call => call.path.endsWith("/delete")).map(call => call.path.split("/").at(-2)), ["A", "B"]);
});

test("late deletion of one document leaves a different open document intact", async t => {
  const page = await documentPage(t, [existing("A", "first"), existing("B", "second")]);
  await page.select("A");
  page.runtime.beforeConfirm = () => page.select("B");
  await page.fire(click("[data-pages-delete]"));
  assert.deepEqual([...page.store.keys()], ["B"]);
  assert.equal(page.context()?.object?.id, "B");
  assert.ok(page.editorOpen());
});

test("editing the body preserves a multiline title and a hidden goal, and a later project never receives this draft", async t => {
  const title = "first\r\n\r\n   second";
  const page = await documentPage(t, [{ ...existing("A", title), goal_id: "unavailable" }]);
  await page.select("A");
  const goals = page.parts.get("[data-pages-goal]")!;
  assert.equal(goals.value, "unavailable");
  assert.equal(goals.children.at(-1)?.textContent, zh("pages.goal.unavailable"));
  page.titleInput.value = title.replaceAll("\r\n", "\n");
  await page.write({ body: text("edited") });
  assert.equal(page.store.get("A")?.title, title);
  assert.deepEqual(page.store.get("A")?.body, text("edited"));
  assert.equal(page.store.get("A")?.goal_id, "unavailable");
  assert.equal(page.context()?.object?.title, title);
  assert.equal(page.calls.filter(call => call.method === "POST" && ("title" in call.body || "goal_id" in call.body)).length, 0);
  const count = page.calls.length;
  page.runtime.project = "B";
  await assert.rejects(page.createFromDraft({ title, text: "private to A", request_id: "draft-A" }), {
    message: zh("pages.error.project-changed"),
  });
  assert.equal(page.calls.length, count);
});

test("Pages checks an interrupted save before reverting a title, preserving a concurrent paragraph", async t => {
  const doc = existing("A", "Original", text("Before"));
  const page = await documentPage(t, [doc, existing("B", "Other")]);
  await page.select("A");
  let lost = true, offline = false;
  intercept("/pages/A", async (send, init) => {
    if (offline) throw new Error("Offline");
    const response = await send();
    if (lost && init.method === "POST") { lost = false; throw new Error("Lost reply"); }
    return response;
  });
  await page.write({ title: "Another" });
  const stored = page.store.get("A")!;
  assert.equal(stored.title, "Another");
  const body = text("Elsewhere");
  page.store.set("A", { ...stored, body, version: stored.version + 1 });
  offline = true;
  await page.write({ title: "Original" });
  assert.equal(page.titleInput.value, "Original");
  offline = false;
  await page.write({ title: "Original" });
  assert.deepEqual(page.calls.filter(call => call.path.endsWith("/pages/A") && call.method === "POST").map(call => call.body.title), ["Another", "Original"]);
  await page.select("B");
  await page.select("A");
  page.assertOpen({ title: "Original", body });
});

function interruptFirstWrite(committed: boolean) {
  let writes = 0;
  intercept("/pages/A", async (send, init) => {
    if (init.method !== "POST" || ++writes !== 1) return send();
    if (committed) await send();
    throw new Error("Lost reply");
  });
  return () => writes;
}

for (const operation of ["delete", "move"]) test(`Pages keeps a pending ${operation} when another writer made the same text edit`, async t => {
  const b = paragraph("b", "Second"), c = paragraph("c", "Third");
  const doc = existing("A", "Original", text("Before", b, c));
  const page = await documentPage(t, [doc, existing("B", "Other")]);
  await page.select("A");
  const writes = interruptFirstWrite(false);
  const draft = { body: operation === "delete" ? text("After", c) : text("After", c, b) };
  await page.write(draft);
  page.store.set(doc.id, { ...doc, version: doc.version + 1, body: text("After", b, c) });
  await page.select("B"); // leaving saves the pending draft, without asking the person to type again
  assert.equal(writes(), 2);
  assert.equal(page.context()?.object?.id, "B");
  const retry = page.calls.find(call => call.method === "POST" && call.path.endsWith("/pages/A"))!.body;
  assert.deepEqual([retry.read_version, retry.edited_blocks], [doc.version, ["first"]]);
  assert.deepEqual(page.store.get("A")!.body, draft.body);
  await page.select("A");
  page.assertOpen({ title: doc.title, ...draft });
});

for (const result of ["lost receipt", "concurrent addition", "failed edit undone locally"]) test(`Pages skips a redundant retry after a ${result}`, async t => {
  const committed = result !== "failed edit undone locally";
  const page = await documentPage(t, [existing("A", "Original", text("Before"))]);
  await page.select("A");
  const writes = interruptFirstWrite(committed);
  const draft = { title: "Draft", body: text("After") };
  await page.write(draft);
  const final = committed ? draft : { title: "Original", body: text("Before") };
  const expected = result === "concurrent addition" ? { ...final, body: text("After", paragraph("other", "Elsewhere")) } : final;
  if (result === "concurrent addition") {
    const saved = page.store.get("A")!;
    page.store.set("A", { ...saved, ...expected, version: saved.version + 1 });
  }
  await page.write(final);
  page.assertOpen(expected);
  assert.equal(writes(), 1);
  assert.equal(page.store.get("A")!.title, expected.title);
  assert.deepEqual(page.store.get("A")!.body, expected.body);
});

test("P1-09 lightweight title edit omits body and saveOnDraftFlush persists dirty drafts before reload", async t => {
  const page = await mounted(t, [existing("A", "原标题", text("原始正文"))]);
  try {
    await page.fire(click("button[data-page-id]", { pageId: "A" }));
    const beforeCalls = page.calls.length;
    await page.write({ title: "仅改标题" }, true);
    const titleSave = page.calls.slice(beforeCalls).find(call => call.method === "POST" && call.path.endsWith("/pages/A"));
    assert.ok(titleSave, "title-only edit persisted");
    assert.equal(titleSave!.body.title, "仅改标题");
    assert.equal("body" in titleSave!.body, false, "title-only edit omits body so concurrent block reorders are preserved");
    assert.equal("edited_blocks" in titleSave!.body, false, "title-only edit omits edited_blocks");

    // Draft flush (language/account switch before the 400ms debounce timer fires) flushes dirty draft via waitUntil.
    await page.write({ title: "切语言前未落盘" }, false);
    assert.equal(page.store.get("A")?.title, "仅改标题", "still debounced before flush");
    const pendingFlushes: Promise<unknown>[] = [];
    (globalThis.document as unknown as { dispatchEvent(event: { type: string; detail: { waitUntil(p: Promise<unknown>): void } }): void }).dispatchEvent({
      type: "molis-work:draft-flush",
      detail: { waitUntil(promise) { pendingFlushes.push(promise); } },
    });
    assert.equal(pendingFlushes.length, 1, "saveOnDraftFlush registered its in-flight flush promise");
    await Promise.all(pendingFlushes);
    await flush();
    assert.equal(page.store.get("A")?.title, "切语言前未落盘", "dirty draft was persisted before reload");
  } finally { page.restore(); }
});
