import assert from "node:assert/strict";
import test from "node:test";
import { mountFiles } from "../apps/workbench/src/browser/side-tools/files/entry.js";
import { readPages } from "../apps/workbench/src/browser/side-tools/files/pages.js";

test("P2-9① side-files pages.ts uses localized workbench.side-panel-files.page-unavailable key when revision changes", async () => {
  const savedT = (globalThis as { t?: unknown }).t;
  const savedDoc = (globalThis as { document?: unknown }).document;
  (globalThis as { t?: unknown }).t = { text: (key: string) => key === "workbench.side-panel-files.page-unavailable" ? "这页已无法查看" : key };
  const makeNode = (tag = "div") => {
    const children: unknown[] = [];
    const attrs = new Map<string, string>();
    const node: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      textContent: "",
      disabled: false,
      hidden: false,
      scrollTop: 0,
      parentElement: null as unknown,
      children,
      append: (...items: unknown[]) => { children.push(...items); },
      replaceChildren: (...items: unknown[]) => { children.length = 0; children.push(...items); },
      setAttribute: (k: string, v: string) => { attrs.set(k, v); },
      removeAttribute: (k: string) => { attrs.delete(k); },
      remove() {},
      querySelector: (sel: string) => map[sel] ?? makeNode(),
      cloneNode: () => makeNode(),
      showModal() {},
      close() {},
      onclick: null as (() => void) | null,
    };
    return node;
  };
  const map: Record<string, ReturnType<typeof makeNode>> = {
    ".side-pages": makeNode(),
    ".side-page": makeNode(),
    output: makeNode(),
    footer: makeNode(),
    "[data-page-error]": makeNode(),
    "[data-file-prev]": makeNode("button"),
    "[data-file-next]": makeNode("button"),
    "[data-file-text]": makeNode("button"),
    "[data-file-zoom]": makeNode("button"),
    button: makeNode("button"),
  };
  (globalThis as { document?: unknown }).document = { createElement: (tag: string) => makeNode(tag) };
  try {
    const head = makeNode(), open = makeNode("button");
    open.parentElement = head;
    const body = makeNode();
    const failures: unknown[] = [];
    const handle = readPages(
      body as unknown as HTMLElement,
      {
        subject: { kind: "shelf_item", id: "deck-1" },
        revision: "rev-1",
        title: "Deck.pptx",
        media_type: "text/plain",
        encoding: "utf8",
        data: "Slide 1",
        truncated: false,
        page: { number: 1, total: 2 },
      },
      { open: open as unknown as HTMLElement, stamp: null },
      async () => ({
        subject: { kind: "shelf_item", id: "deck-1" },
        revision: "rev-2",
        title: "Deck.pptx",
        media_type: "text/plain",
        encoding: "utf8",
        data: "Slide 2",
        truncated: false,
        page: { number: 2, total: 2 },
      }),
      () => {},
      (_target, error) => { failures.push(error); },
    );
    (map["[data-file-next]"]!.onclick as () => void)();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(failures.length, 1);
    assert.equal((failures[0] as Error).message, "这页已无法查看");
    handle.dispose();
  } finally {
    (globalThis as { t?: unknown }).t = savedT;
    (globalThis as { document?: unknown }).document = savedDoc;
  }
});

test("P2-9② side-files entry.ts renders slide 1 immediately without blocking on pptx binary hydration and keeps it when hydration fails", async () => {
  const saved = {
    t: (globalThis as { t?: unknown }).t,
    document: (globalThis as { document?: unknown }).document,
    molisWorkRequest: (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest,
    molisFileHandlers: (globalThis as { molisFileHandlers?: unknown }).molisFileHandlers,
    ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver,
  };
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const makeEl = (tag = "div") => {
    let html = "";
    const children: unknown[] = [];
    const attrs = new Map<string, string>();
    const elListeners = new Map<string, Array<(event: unknown) => void>>();
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      hidden: false,
      disabled: false,
      value: "",
      title: "",
      textContent: "",
      scrollTop: 0,
      clientWidth: 360,
      dataset: {} as Record<string, string>,
      parentElement: null as unknown,
      children,
      get innerHTML() { return html; },
      set innerHTML(next: string) {
        html = next;
        children.length = 0;
        if (next.includes("<button")) children.push(makeEl("button"));
      },
      get childElementCount() { return children.length; },
      append: (...items: unknown[]) => { children.push(...items); },
      replaceChildren: (...items: unknown[]) => { children.length = 0; children.push(...items); },
      setAttribute: (k: string, v: string) => { attrs.set(k, v); },
      removeAttribute: (k: string) => { attrs.delete(k); },
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        elListeners.set(type, [...(elListeners.get(type) ?? []), fn]);
      },
      dispatch: (type: string, event: unknown) => {
        for (const fn of elListeners.get(type) ?? []) fn(event);
      },
      querySelector: (sel: string) => queryMap[sel] ?? null,
      querySelectorAll: () => [],
      cloneNode: () => makeEl(tag),
      remove() {},
      focus() {},
      showModal() {},
      close() {},
      onclick: null as (() => void) | null,
    };
    return el;
  };
  const openBtn = makeEl("button");
  const openHead = makeEl("div");
  openBtn.parentElement = openHead;
  const body = makeEl("div");
  const handlersBox = makeEl("div");
  const pageOutput = makeEl("output");
  const pageBody = makeEl("div");
  const queryMap: Record<string, ReturnType<typeof makeEl>> = {
    "[data-side-files-action=\"open\"]": openBtn,
    "[data-side-files-list]": makeEl("div"),
    "[data-side-files-filter]": makeEl("input"),
    "[data-side-files-browse]": makeEl("div"),
    "[data-side-files-preview]": makeEl("div"),
    "[data-side-files-body]": body,
    "[data-side-files-title]": makeEl("h2"),
    "[data-side-files-meta]": makeEl("div"),
    "[data-side-files-handlers]": handlersBox,
    "[data-side-files-card]": makeEl("div"),
    "[data-side-files-action=\"back\"]": makeEl("button"),
    "[data-side-files-icon]": makeEl("span"),
    "[data-side-materials-tools]": makeEl("div"),
    "[data-side-materials-held]": makeEl("div"),
    "[data-side-materials-problem]": makeEl("div"),
    ".side-pages": makeEl("div"),
    ".side-page": pageBody,
    output: pageOutput,
    footer: makeEl("footer"),
    "[data-page-error]": makeEl("div"),
    "[data-file-prev]": makeEl("button"),
    "[data-file-next]": makeEl("button"),
    "[data-file-text]": makeEl("button"),
    "[data-file-zoom]": makeEl("button"),
    button: makeEl("button"),
  };
  const root = makeEl("section");
  (globalThis as { t?: unknown }).t = { text: (key: string) => key };
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class { observe() {} disconnect() {} };
  (globalThis as { molisFileHandlers?: unknown }).molisFileHandlers = {
    match: () => [{ surface_id: "pptx-viewer", plugin_name: "Deck Viewer", handler: { preview_view: "deck" } }],
  };
  (globalThis as { document?: unknown }).document = {
    body: { dataset: {} },
    querySelector: (sel: string) => (sel === "[data-side-files-root]" ? root : null),
    createElement: (tag: string) => makeEl(tag),
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    dispatchEvent() {},
  };

  let rejectHydration!: (error: Error) => void;
  let hydrationRequested = false;
  let readFailureShown = false;
  const req = Object.assign(
    async (path: string) => {
      if (path.startsWith("/api/side/files/sources")) {
        return {
          sources: [{
            id: "shelf",
            plugin_id: "system.shelf",
            title: "Shelf",
            kinds: [{ kind: "shelf_item" }],
            state: "ready",
            page: {
              entries: [{
                title: "Quarterly.pptx",
                folder: [],
                media_type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
                paged: true,
                revision: "rev-1",
                subject: { kind: "shelf_item", id: "deck-1" },
              }],
              next_cursor: null,
            },
          }],
        };
      }
      if (path === "/api/knowledge/states") return { states: [], model_ready: true };
      if (path.startsWith("/api/knowledge/card")) return { card: null };
      if (path.startsWith("/api/side/files/content") && path.includes("&page=1")) {
        return {
          content: {
            subject: { kind: "shelf_item", id: "deck-1" },
            revision: "rev-1",
            title: "Quarterly.pptx",
            media_type: "text/plain",
            encoding: "utf8",
            data: "Slide one headline",
            truncated: false,
            page: { number: 1, total: 3 },
          },
        };
      }
      if (path.startsWith("/api/side/files/content") && !path.includes("&page=")) {
        hydrationRequested = true;
        return await new Promise((_resolve, reject) => { rejectHydration = reject; });
      }
      throw new Error(`unexpected request: ${path}`);
    },
    {
      show() { readFailureShown = true; },
    },
  );
  (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest = req;

  try {
    mountFiles({
      route: (path: string) => path,
      readText: (key: string) => key,
      kit: {
        renderFilePreview: () => "",
        materialsReader: () => ({ open: async () => false, close() {}, say() {} }),
      },
    } as never);

    // Load source + paged entry list.
    const refreshTarget = { nodeType: 1, closest: (sel: string) => (sel === "[data-side-files-action]" ? { dataset: { sideFilesAction: "refresh" } } : null) };
    (root.dispatch as (type: string, event: unknown) => void)("click", { target: refreshTarget });
    for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));

    // Click the .pptx entry row while binary hydration hangs.
    const rowTarget = {
      nodeType: 1,
      closest: (sel: string) =>
        sel === "[data-side-file]" ? { dataset: { source: "shelf", kind: "shelf_item", id: "deck-1" } } : null,
    };
    (root.dispatch as (type: string, event: unknown) => void)("click", { target: rowTarget });
    for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));

    // Slide 1 MUST already be rendered while full binary hydration is still pending.
    assert.equal(hydrationRequested, true, "background binary hydration should start when a pptx handler is installed");
    assert.equal(pageOutput.textContent, "1 / 3", "slide 1 counter renders immediately without waiting on binary hydration");
    assert.match(String(pageBody.textContent), /Slide one headline/, "slide 1 content renders immediately");

    // Failing binary hydration must NOT discard slide 1 or display a read failure.
    rejectHydration(new Error("binary download failed"));
    for (let i = 0; i < 6; i++) await new Promise(resolve => setImmediate(resolve));

    assert.equal(readFailureShown, false, "binary hydration failure must not show read failure");
    assert.equal(pageOutput.textContent, "1 / 3", "slide 1 counter remains intact after hydration failure");
    assert.match(String(pageBody.textContent), /Slide one headline/, "slide 1 preview remains intact after hydration failure");
  } finally {
    (globalThis as { t?: unknown }).t = saved.t;
    (globalThis as { document?: unknown }).document = saved.document;
    (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest = saved.molisWorkRequest;
    (globalThis as { molisFileHandlers?: unknown }).molisFileHandlers = saved.molisFileHandlers;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = saved.ResizeObserver;
  }
});
