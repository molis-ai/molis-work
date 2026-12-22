import assert from "node:assert/strict";
import test from "node:test";

import { editedBlocks } from "../plugins/native/pages/src/editor-block-ids.js";
import { mountPagesLanding } from "../plugins/native/pages/src/landing-editor.js";
import { fakeLifetime } from "./fixtures/fake-client-lifetime.js";
import { mountPagesClient, pagesHost } from "./fixtures/pages-host.js";
import { chinesePagePacks, installPageClientText } from "./fixtures/page-text-packs.js";

interface FakeNode {
  hidden: boolean;
  disabled: boolean;
  textContent: string;
  value: string;
  title: string;
  className: string;
  innerHTML: string;
  draggable: boolean;
  dataset: Record<string, string>;
  style: Record<string, string>;
  children: FakeNode[];
  listeners: Record<string, (event: unknown) => void | Promise<void>>;
  classList: { toggle(): void; add(): void; remove(): void };
  setAttribute(): void;
  getAttribute(): null;
  append(...nodes: FakeNode[]): void;
  replaceChildren(...nodes: FakeNode[]): void;
  querySelector(): null;
  querySelectorAll(): FakeNode[];
  closest(): null;
  contains(): boolean;
  focus(): void;
  select(): void;
  removeEventListener(): void;
  addEventListener(type: string, fn: (event: unknown) => void): void;
  showModal(): void;
  close(): void;
  readonly lastElementChild: FakeNode;
}

function element(): FakeNode {
  const node = {
    hidden: true,
    disabled: false,
    textContent: "",
    value: "",
    title: "",
    className: "",
    innerHTML: "",
    draggable: false,
    dataset: {},
    style: {},
    children: [] as FakeNode[],
    listeners: {} as FakeNode["listeners"],
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute() {},
    getAttribute() { return null; },
    append(...nodes: FakeNode[]) { node.children.push(...nodes); },
    replaceChildren(...nodes: FakeNode[]) { node.children = nodes.flat(); },
    querySelector() { return element(); },
    querySelectorAll() { return [] as FakeNode[]; },
    closest() { return null; },
    contains() { return false; },
    focus() {},
    select() {},
    removeEventListener() {},
    addEventListener(type: string, fn: (event: unknown) => void) { node.listeners[type] = fn; },
    showModal() {},
    close() {},
    get lastElementChild(): FakeNode { return node.children.at(-1) ?? (node as unknown as FakeNode); },
  };
  return node as unknown as FakeNode;
}

function click(targetSelector: string, dataset: Record<string, string>) {
  return {
    target: {
      nodeType: 1,
      closest(selector: string) {
        return selector === targetSelector ? { dataset } : null;
      },
    },
    preventDefault() {},
    stopPropagation() {},
  };
}

async function flush() {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

test("Pages 省略只有默认属性差异的正文，保留移动、删除和协作进度", () => {
  const blocks = ["A", "B"].map(id => ({ type: "paragraph", attrs: { id } }));
  const base = { type: "doc", content: blocks };
  const normalized = { ...base, content: blocks.map(({ type, attrs }) => ({ type, attrs: { ...attrs, note: "" } })) };
  assert.equal(editedBlocks(normalized, base), null);
  assert.equal(editedBlocks(normalized, { ...base, room_checkpoint: "old" }), null);
  assert.deepEqual(editedBlocks({ ...base, content: [...blocks].reverse() }, base), []);
  assert.deepEqual(editedBlocks({ ...base, content: blocks.slice(0, 1) }, base), []);
  assert.deepEqual(editedBlocks({ ...base, room_checkpoint: "new" }, { ...base, room_checkpoint: "old" }), []);
});

test("Pages 切换文档和关联目标时保留未保存的编辑", async t => {
  const posts: Array<{ url: string; body: { title?: string; body?: string } }> = [];
  const documents = new Map<string, { id: string; title: string; body: string; goal_id: string; fixed_ordinal: number }>([
    ["A", { id: "A", title: "A", body: "A stored", goal_id: "", fixed_ordinal: 0 }],
    ["B", { id: "B", title: "B", body: "B stored", goal_id: "", fixed_ordinal: 0 }],
  ]);
  const view = { setProps() {} };
  const ended: string[] = [];
  let editorBody = "";
  let change: (() => void) | null = null;
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const previousTimeout = globalThis.setTimeout;
  const previousClear = globalThis.clearTimeout;
  globalThis.setTimeout = ((fn: () => void) => {
    const id = ++timerId;
    timers.set(id, fn);
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: number) => { if (id) timers.delete(id); }) as typeof clearTimeout;

  const workbench = element();
  const rows = element();
  const titleInput = element();
  const titleEl = element();
  const statusEl = element();
  const note = element();
  const parts = new Map<string, FakeNode>([
    ["[data-pages=directory]", element()],
    ["[data-pages-rows]", rows],
    ["[data-pages-empty]", element()],
    ["[data-pages-search-empty]", element()],
    ["[data-pages-search]", element()],
    ["[data-pages-stage-workspace]", element()],
    ["[data-pages-editor-title]", titleEl],
    ["[data-pages-editor-status]", statusEl],
    ["[data-pages-title]", titleInput],
    ["[data-pages-goal]", element()],
    ["[data-pages-star-editor]", element()],
    ["[data-pages-editor]", element()],
    ["[data-pages-note]", note],
    ["[data-pages-confirm]", element()],
    ["[data-pages-name]", element()],
    ["[data-pages-template-dialog]", element()],
    ["[data-pages-more-menu]", element()],
    ["[data-pages-more]", element()],
    ["[data-pages-create-menu]", element()],
    ["[data-pages-create-more]", element()],
    ["[data-pages-move-menu]", element()],
  ]);
  workbench.querySelector = ((selector: string) => {
    const found = parts.get(selector);
    if (found) return found;
    const created = element();
    parts.set(selector, created);
    return created;
  }) as unknown as FakeNode["querySelector"];
  workbench.querySelectorAll = (() => []) as FakeNode["querySelectorAll"];
  workbench.addEventListener = (type: string, fn: (event: unknown) => void) => { workbench.listeners[type] = fn; };
  const documentStub = {
    querySelector: (selector: string) => selector === "[data-pages=workbench]" ? workbench : null,
    createElement: () => element(),
    addEventListener() {},
    activeElement: null as FakeNode | null,
    body: { dataset: { routePrefix: "" } },
  };
  const windowStub = { addEventListener: EventTarget.prototype.addEventListener.bind(new EventTarget()),
    // The platform's save line, without its timers: it says what the page's own write came to.
    molisAutosave: (_line: unknown, save: () => Promise<unknown>, { onStateChange }: { onStateChange(state: string): void }) => ({
      markDirty: () => onStateChange("dirty"), dispose() {},
      flush: () => save().then(() => onStateChange("saved"), () => onStateChange("error")),
    }),
    editor: {
      bindComments: () => async () => {}, mountPagesLanding: () => ({ report() {} }),
      emptyDoc: () => "empty", canShow: () => true,
      mount: (_host: unknown, options: { doc: string; onChange: () => void }) => {
        editorBody = options.doc;
        change = options.onChange;
        return { id: "editor", view };
      },
      endPagesTransients(current: unknown) { assert.equal(current, view); ended.push(editorBody); },
      setDoc: (_editor: unknown, doc: string) => { editorBody = doc; },
      getDoc: () => editorBody, editedBlocks: () => [],
    },
  };
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  Object.assign(globalThis, { document: documentStub, window: windowStub });
  const fetchStub = (async (url: string, init?: RequestInit) => {
    const parsed = new URL(url, "http://pages.test");
    const payload = init?.body ? JSON.parse(String(init.body)) as { title?: string; body?: string; goal_id?: string } : {};
    if (init?.method === "POST") posts.push({ url: parsed.pathname, body: payload });
    if (parsed.pathname === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages" && (!init?.method || init.method === "GET")) {
      return json({ items: [...documents.values()], next_cursor: null });
    }
    if (parsed.pathname.endsWith("/pages/folders")) return json({ items: [], next_cursor: null });
    if (parsed.pathname === "/api/board") return json({ goals: [] });
    const id = decodeURIComponent(parsed.pathname.split("/").pop() || "");
    if (parsed.pathname.endsWith("/promote")) return json({ error: "promote should not run" }, 500);
    const current = documents.get(id);
    if (!current) return json({ error: "missing" }, 404);
    if (init?.method === "POST") {
      const next = { ...current, title: payload.title ?? current.title, body: payload.body ?? current.body, goal_id: payload.goal_id ?? current.goal_id };
      documents.set(id, next);
      return json({ document: next });
    }
    return json({ document: current });
  }) as typeof fetch;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = fetchStub;
  const restoreText = installPageClientText("zh", chinesePagePacks("pages"));
  try {
    const host = pagesHost(fakeLifetime(), { root: workbench, mountPluginClient: undefined });
    mountPagesClient(host);
    await flush();
    await workbench.listeners.click(click("button[data-page-id]", { pageId: "A" }));
    await flush();
    assert.equal(editorBody, "A stored");
    editorBody = "A edited";
    titleInput.value = "A edited title";
    (change as (() => void) | null)?.();
    assert.equal(posts.length, 0);
    await workbench.listeners.click(click("button[data-page-id]", { pageId: "B" }));
    await flush();
    assert.equal(timers.size, 0);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/A");
    assert.equal(posts[0].body.body, "A edited");
    assert.equal(posts[0].body.title, "A edited title");
    assert.deepEqual(ended, ["A edited"]);
    assert.equal(editorBody, "B stored");
    assert.equal(documents.get("A")?.body, "A edited");
    assert.equal(documents.get("B")?.body, "B stored");

    let releaseSave: () => void = () => {};
    const blocked = new Promise<void>((resolve) => { releaseSave = resolve; });
    editorBody = "B edited";
    (change as (() => void) | null)?.();
    const pending = [...timers.values()];
    assert.equal(pending.length, 1);
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const parsed = new URL(url, "http://pages.test");
      if (init?.method === "POST" && parsed.pathname === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/B") {
        const payload = JSON.parse(String(init.body)) as { title?: string; body?: string };
        posts.push({ url: parsed.pathname, body: payload });
        await blocked;
        const next = { ...documents.get("B")!, title: payload.title ?? "B", body: payload.body ?? "B" };
        documents.set("B", next);
        return json({ document: next });
      }
      return fetchStub(url, init);
    }) as typeof fetch;
    pending[0]();
    await flush();
    const switched = workbench.listeners.click(click("button[data-page-id]", { pageId: "A" }));
    await flush();
    assert.deepEqual(ended, ["A edited"], "keep the current document active until its save completes");
    assert.equal(editorBody, "B edited", "在途保存完成前不能切走正在保存的文档");
    assert.equal(posts.at(-1)?.body.body, "B edited");
    releaseSave();
    await switched;
    await flush();
    assert.equal(documents.get("B")?.body, "B edited");
    assert.equal(posts.some((post) => post.url === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/A" && post.body.body === "B edited"), false);
    assert.deepEqual(ended, ["A edited", "B edited"]);
    assert.equal(editorBody, "A edited");
    editorBody = "A again";
    (change as (() => void) | null)?.();
    for (const fn of timers.values()) fn();
    await flush();
    assert.equal(posts.at(-1)?.url, "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/A");
    assert.equal(posts.at(-1)?.body.body, "A again");

    await t.test("目标变更带上尚未自动保存的编辑，并保留请求期间继续输入的内容", async () => {
      const goal = parts.get("[data-pages-goal]")!;
      const response = Promise.withResolvers<void>();
      globalThis.fetch = async (url, init) => {
        if (init?.method === "POST") await response.promise;
        return fetchStub(url, init);
      };
      const edit = (title: string, body: string) => {
        titleInput.value = title;
        editorBody = body;
        change!();
      };
      edit("关联前", "第一段");
      goal.value = "V1";
      goal.listeners.change({});
      await flush();
      edit("关联中", "第一段和第二段");
      response.resolve();
      await flush();
      assert.equal(documents.get("A")?.goal_id, "V1");
      assert.equal(documents.get("A")?.title, "关联前");
      assert.equal(documents.get("A")?.body, "第一段");
      assert.equal(titleInput.value, "关联中");
      assert.equal(editorBody, "第一段和第二段");
      for (const fn of timers.values()) fn();
      await flush();
      assert.equal(documents.get("A")?.title, "关联中");
      assert.equal(documents.get("A")?.body, "第一段和第二段");
      assert.equal(documents.get("A")?.goal_id, "V1");

      goal.value = "";
      goal.listeners.change({});
      await flush();
      assert.equal(documents.get("A")?.goal_id, "");
      assert.equal(posts.at(-1)?.body.title, undefined);
      assert.equal(posts.at(-1)?.body.body, undefined);
    });

    await t.test("关联请求失败后继续编辑会重试关联，成功后清掉对应的错误", async () => {
      const goal = parts.get("[data-pages-goal]")!;
      globalThis.fetch = async (url, init) => init?.method === "POST"
        ? json({ error: "磁盘满了" }, 500) : fetchStub(url, init);
      goal.value = "V2";
      goal.listeners.change({});
      await flush();
      assert.equal(statusEl.dataset.mwState, "failed");
      assert.equal(note.hidden, false);
      assert.equal(documents.get("A")?.goal_id, "");

      globalThis.fetch = fetchStub;
      editorBody = "恢复后的内容";
      change!();
      for (const fn of timers.values()) fn();
      await flush();
      assert.equal(documents.get("A")?.goal_id, "V2");
      assert.equal(documents.get("A")?.body, "恢复后的内容");
      assert.equal(statusEl.dataset.mwState, "saved");
      assert.equal(note.hidden, true);
    });

    await t.test("团队文档连接期间关联目标与编辑器同时禁用，连接就绪后恢复", async () => {
      const goal = parts.get("[data-pages-goal]")!;
      const sent = posts.length;
      let lock!: (locked: boolean) => void;
      Object.assign(host, { realtime: {} });
      Object.assign(windowStub.editor, {
        connectPageEditor(_view: unknown, _host: unknown, _id: string, setReadOnly: typeof lock) {
          lock = setReadOnly;
          lock(true);
          return () => {};
        },
        confirmedForSave: async () => true,
      });
      await workbench.listeners.click(click("button[data-page-id]", { pageId: "B" }));
      assert.equal(titleInput.disabled, true);
      assert.equal(goal.disabled, true);
      lock(false);
      assert.equal(titleInput.disabled, false);
      assert.equal(goal.disabled, false);
      assert.equal(posts.length, sent);
      goal.value = "V1";
      goal.listeners.change({});
      await flush();
      assert.equal(documents.get("B")?.goal_id, "V1");
      lock(true);
      assert.equal(goal.disabled, true);
    });
  } finally {
    restoreText();
    globalThis.setTimeout = previousTimeout;
    globalThis.clearTimeout = previousClear;
    globalThis.fetch = previousFetch;
    Object.assign(globalThis, { document: previousDocument, window: previousWindow });
  }
});

test("Pages 保存失败时不发布、不关闭、不切走草稿", async () => {
  const calls: string[] = [];
  const documents = [{ id: "A", title: "A", body: "stored", goal_id: "", fixed_ordinal: 0, starred: false }];
  let editorBody = "";
  let change: (() => void) | null = null;
  const timers = new Map<number, () => void>();
  let timerId = 0;
  const previousTimeout = globalThis.setTimeout;
  const previousClear = globalThis.clearTimeout;
  const previousFetch = globalThis.fetch;
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  globalThis.setTimeout = ((fn: () => void) => {
    const id = ++timerId;
    timers.set(id, fn);
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: number) => { if (id) timers.delete(id); }) as typeof clearTimeout;
  const workbench = element();
  const titleInput = element();
  const note = element();
  const parts = new Map<string, FakeNode>([
    ["[data-pages=directory]", element()],
    ["[data-pages-rows]", element()],
    ["[data-pages-empty]", element()],
    ["[data-pages-search-empty]", element()],
    ["[data-pages-search]", element()],
    ["[data-pages-stage-workspace]", element()],
    ["[data-pages-editor-title]", element()],
    ["[data-pages-editor-status]", element()],
    ["[data-pages-title]", titleInput],
    ["[data-pages-goal]", element()],
    ["[data-pages-star-editor]", element()],
    ["[data-pages-editor]", element()],
    ["[data-pages-note]", note],
    ["[data-pages-confirm]", element()],
    ["[data-pages-name]", element()],
    ["[data-pages-template-dialog]", element()],
    ["[data-pages-more-menu]", element()],
    ["[data-pages-more]", element()],
    ["[data-pages-create-menu]", element()],
    ["[data-pages-create-more]", element()],
    ["[data-pages-move-menu]", element()],
  ]);
  workbench.querySelector = ((selector: string) => {
    const found = parts.get(selector);
    if (found) return found;
    const created = element();
    parts.set(selector, created);
    return created;
  }) as unknown as FakeNode["querySelector"];
  workbench.querySelectorAll = (() => []) as FakeNode["querySelectorAll"];
  const documentStub = {
    querySelector: (selector: string) => selector === "[data-pages=workbench]" ? workbench : null,
    createElement: () => element(),
    addEventListener() {},
    activeElement: null,
    body: { dataset: { routePrefix: "" } },
  };
  Object.assign(globalThis, {
    document: documentStub,
    window: { addEventListener: EventTarget.prototype.addEventListener.bind(new EventTarget()),
      editor: {
      bindComments: () => async () => {}, mountPagesLanding: () => ({ report() {} }),
        emptyDoc: () => "empty", canShow: () => true,
        mount: (_host: unknown, options: { doc: string; onChange: () => void }) => {
          editorBody = options.doc;
          change = options.onChange;
          return { id: "editor" };
        },
        endPagesTransients() {},
        setDoc: (_editor: unknown, doc: string) => { editorBody = doc; },
        getDoc: () => editorBody, editedBlocks: () => [],
      },
    },
  });
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const parsed = new URL(url, "http://pages.test");
    calls.push(`${init?.method || "GET"} ${parsed.pathname}`);
    if (parsed.pathname === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages" && (!init?.method || init.method === "GET")) return json({ items: documents, next_cursor: null });
    if (parsed.pathname.endsWith("/pages/folders")) return json({ items: [], next_cursor: null });
    if (parsed.pathname === "/api/board") return json({ goals: [] });
    if (init?.method === "POST" && parsed.pathname === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages/A") return json({ error: "磁盘满了" }, 500);
    if (parsed.pathname.endsWith("/promote")) return json({ document: { ...documents[0], fixed_ordinal: 1 }, artifact: { version_uuid: crypto.randomUUID() }, ordinal: 1, recovered: false });
    return json({ document: documents[0] });
  }) as typeof fetch;
  const restoreText = installPageClientText("zh", chinesePagePacks("pages"));
  try {
    mountPagesClient(pagesHost(fakeLifetime(), { root: workbench, mountPluginClient: undefined }));
    await flush();
    await workbench.listeners.click(click("button[data-page-id]", { pageId: "A" }));
    editorBody = "unsaved";
    titleInput.value = "unsaved title";
    (change as (() => void) | null)?.();
    await workbench.listeners.click(click("[data-pages-promote]", {}));
    await flush();
    assert.equal(editorBody, "unsaved");
    assert.equal(titleInput.value, "unsaved title");
    assert.equal(note.textContent, "磁盘满了");
    assert.equal(calls.some((call) => call.includes("/promote")), false);
    await workbench.listeners.click(click("[data-pages-back]", {}));
    await flush();
    assert.equal(parts.get("[data-pages-stage-workspace]")?.hidden, false);
    assert.equal(editorBody, "unsaved");
  } finally {
    restoreText();
    globalThis.setTimeout = previousTimeout;
    globalThis.clearTimeout = previousClear;
    globalThis.fetch = previousFetch;
    Object.assign(globalThis, { document: previousDocument, window: previousWindow });
  }
});

test("P1-59: 只读团队文档收到外部刷新后保持锁定与只读状态文案，不回落成假已保存", async () => {
  let version = 1;
  let editorBody = "v1 body";
  let lastEditable: (() => boolean) | undefined;
  let lock!: (locked: boolean) => void;
  let refresh!: (event: { target?: { topics?: string[]; subjects?: Array<{ kind: string; id: string }> } }) => Promise<void>;
  const documents = new Map([
    ["RO", { id: "RO", title: "Shared", body: "v1 body", goal_id: "", fixed_ordinal: 0, starred: false, version: 1, updated_at: "2026-12-19T00:00:00.000Z" }],
  ]);
  const workbench = element();
  const titleInput = element();
  const goal = element();
  const statusEl = element();
  const parts = new Map<string, FakeNode>([
    ["[data-pages=directory]", element()],
    ["[data-pages-rows]", element()],
    ["[data-pages-empty]", element()],
    ["[data-pages-search-empty]", element()],
    ["[data-pages-search]", element()],
    ["[data-pages-stage-workspace]", element()],
    ["[data-pages-editor-title]", element()],
    ["[data-pages-editor-status]", statusEl],
    ["[data-pages-title]", titleInput],
    ["[data-pages-goal]", goal],
    ["[data-pages-star-editor]", element()],
    ["[data-pages-editor]", element()],
    ["[data-pages-note]", element()],
    ["[data-pages-confirm]", element()],
    ["[data-pages-name]", element()],
    ["[data-pages-template-dialog]", element()],
    ["[data-pages-more-menu]", element()],
    ["[data-pages-more]", element()],
    ["[data-pages-create-menu]", element()],
    ["[data-pages-create-more]", element()],
    ["[data-pages-move-menu]", element()],
  ]);
  workbench.querySelector = ((selector: string) => {
    const found = parts.get(selector);
    if (found) return found;
    const created = element();
    parts.set(selector, created);
    return created;
  }) as unknown as FakeNode["querySelector"];
  workbench.querySelectorAll = (() => []) as FakeNode["querySelectorAll"];
  const previousFetch = globalThis.fetch;
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  Object.assign(globalThis, {
    document: {
      querySelector: (selector: string) => selector === "[data-pages=workbench]" ? workbench : null,
      createElement: () => element(),
      addEventListener() {},
      activeElement: null,
      body: { dataset: { routePrefix: "" } },
    },
    window: {
      addEventListener: EventTarget.prototype.addEventListener.bind(new EventTarget()),
      editor: {
        bindComments: () => async () => {},
        mountPagesLanding: () => ({ report() {} }),
        emptyDoc: () => "empty",
        canShow: () => true,
        mount: (_host: unknown, options: { doc: string }) => {
          editorBody = options.doc;
          return {
            id: "editor",
            view: {
              setProps(props: { editable?: () => boolean }) {
                if (props.editable) lastEditable = props.editable;
              },
            },
          };
        },
        absorb(_editor: unknown, _prior: unknown, next: string) { editorBody = next; },
        endPagesTransients() {},
        setDoc: (_editor: unknown, doc: string) => { editorBody = doc; },
        getDoc: () => editorBody,
        editedBlocks: () => [],
        connectPageEditor(_view: unknown, _host: unknown, _id: string, setReadOnly: typeof lock) {
          lock = setReadOnly;
          lock(true);
          return () => {};
        },
        confirmedForSave: async () => true,
      },
    },
  });
  globalThis.fetch = (async (url: string) => {
    const parsed = new URL(url, "http://pages.test");
    if (parsed.pathname === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages") {
      return json({ items: [...documents.values()], next_cursor: null });
    }
    if (parsed.pathname.endsWith("/pages/folders")) return json({ items: [], next_cursor: null });
    if (parsed.pathname === "/api/board") return json({ goals: [] });
    return json({ document: documents.get("RO") });
  }) as typeof fetch;
  const restoreText = installPageClientText("zh", chinesePagePacks("pages"));
  try {
    const host = pagesHost(fakeLifetime(), {
      root: workbench,
      mountPluginClient: undefined,
      realtime: {},
      onRefresh(fn: typeof refresh) { refresh = fn; return () => {}; },
    });
    mountPagesClient(host);
    await flush();
    await workbench.listeners.click(click("button[data-page-id]", { pageId: "RO" }));
    await flush();
    assert.equal(lastEditable?.(), false);
    assert.equal(titleInput.disabled, true);
    assert.equal(goal.disabled, true);
    assert.equal(statusEl.textContent, "只读");
    assert.equal(statusEl.dataset.mwState, undefined);

    version = 2;
    documents.set("RO", { ...documents.get("RO")!, version, body: "v2 remote body", title: "Shared v2" });
    await refresh({ target: { topics: ["self"], subjects: [{ kind: "pages_document", id: "RO" }] } });
    await flush();
    assert.equal(editorBody, "v2 remote body");
    assert.equal(titleInput.value, "Shared v2");
    assert.equal(lastEditable?.(), false, "remember() keeps ProseMirror read-only");
    assert.equal(titleInput.disabled, true, "remember() keeps title input disabled");
    assert.equal(goal.disabled, true, "remember() keeps goal select disabled");
    assert.equal(statusEl.textContent, "只读", "remember() preserves read-only status instead of fake Saved");
    assert.equal(statusEl.dataset.mwState, undefined);
  } finally {
    restoreText();
    globalThis.fetch = previousFetch;
    Object.assign(globalThis, { document: previousDocument, window: previousWindow });
  }
});

test("Pages 卸载时断开 ResizeObserver 并停止捕获 document scroll 回调", async () => {
  const documents = [
    { id: "A", title: "A", body: "A stored", goal_id: "", fixed_ordinal: 0, version: 1, updated_at: "2026-12-20T00:00:00Z" },
    { id: "B", title: "B", body: "B stored", goal_id: "", fixed_ordinal: 0, version: 1, updated_at: "2026-12-20T00:00:00Z" },
  ];
  const workbench = element();
  const rows = element();
  const listNote = element();
  const selectionBar = element();
  let barTop = 100;
  Object.assign(selectionBar, {
    getBoundingClientRect: () => ({ left: 0, right: 200, top: barTop, bottom: barTop + 40, width: 200, height: 40 }),
  });
  const focusEvents: unknown[] = [];
  Object.assign(workbench, {
    dispatchEvent(event: Event) {
      if (event.type === "molis:surface-focus") focusEvents.push((event as CustomEvent).detail);
      return true;
    },
  });
  const parts = new Map<string, FakeNode>([
    ["[data-pages=directory]", element()],
    ["[data-pages-rows]", rows],
    ["[data-pages-list-note]", listNote],
    ["[data-pages-selection]", selectionBar],
    ["[data-pages-empty]", element()],
    ["[data-pages-search-empty]", element()],
    ["[data-pages-search]", element()],
    ["[data-pages-stage-workspace]", element()],
    ["[data-pages-editor-title]", element()],
    ["[data-pages-editor-status]", element()],
    ["[data-pages-title]", element()],
    ["[data-pages-goal]", element()],
    ["[data-pages-star-editor]", element()],
    ["[data-pages-editor]", element()],
    ["[data-pages-note]", element()],
    ["[data-pages-confirm]", element()],
    ["[data-pages-name]", element()],
    ["[data-pages-template-dialog]", element()],
    ["[data-pages-more-menu]", element()],
    ["[data-pages-more]", element()],
    ["[data-pages-create-menu]", element()],
    ["[data-pages-create-more]", element()],
    ["[data-pages-move-menu]", element()],
  ]);
  workbench.querySelector = ((selector: string) => {
    const found = parts.get(selector);
    if (found) return found;
    const created = element();
    parts.set(selector, created);
    return created;
  }) as unknown as FakeNode["querySelector"];
  workbench.querySelectorAll = (() => []) as FakeNode["querySelectorAll"];

  const docEvents = new EventTarget();
  const scrollRegistrations: Array<{ capture?: boolean; signal?: AbortSignal }> = [];
  const documentStub = {
    querySelector: (selector: string) => selector === "[data-pages=workbench]" ? workbench : null,
    createElement: () => element(),
    addEventListener(type: string, fn: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions | boolean) {
      if (type === "scroll" && opts && typeof opts === "object") scrollRegistrations.push(opts);
      docEvents.addEventListener(type, fn, opts);
    },
    dispatchEvent: (event: Event) => docEvents.dispatchEvent(event),
    activeElement: null,
    body: { dataset: { routePrefix: "" } },
  };
  const observed: unknown[] = [];
  const resizeCallbacks: Array<() => void> = [];
  let disconnectCount = 0;
  class FakeResizeObserver {
    constructor(cb: () => void) { resizeCallbacks.push(cb); }
    observe(target: unknown) { observed.push(target); }
    disconnect() { disconnectCount += 1; }
  }
  const controller = new AbortController();
  const owned: Array<() => void> = [];
  const dispose = () => {
    controller.abort();
    for (const cleanup of owned.splice(0)) cleanup();
  };

  const previousFetch = globalThis.fetch;
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const previousResizeObserver = globalThis.ResizeObserver;
  Object.assign(globalThis, {
    document: documentStub,
    ResizeObserver: FakeResizeObserver,
    window: {
      innerHeight: 900,
      addEventListener: EventTarget.prototype.addEventListener.bind(new EventTarget()),
      editor: {
        bindComments: () => async () => {},
        mountPagesLanding: () => ({ report() {} }),
        emptyDoc: () => "empty",
        canShow: () => true,
        mount: () => ({ id: "editor", view: { setProps() {} } }),
        endPagesTransients() {},
        setDoc() {},
        getDoc: () => "",
        editedBlocks: () => [],
      },
    },
  });
  globalThis.fetch = (async (url: string) => {
    const parsed = new URL(url, "http://pages.test");
    if (parsed.pathname === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages") {
      return json({ items: documents, next_cursor: null });
    }
    if (parsed.pathname.endsWith("/pages/folders")) return json({ items: [], next_cursor: null });
    if (parsed.pathname === "/api/board") return json({ goals: [] });
    return json({ document: documents[0] });
  }) as typeof fetch;
  const restoreText = installPageClientText("zh", chinesePagePacks("pages"));
  try {
    const host = pagesHost(fakeLifetime(), {
      root: workbench,
      mountPluginClient: () => ({
        signal: controller.signal,
        own(cleanup: () => void) { owned.push(cleanup); return cleanup; },
      }),
    });
    mountPagesClient(host);
    await flush();

    assert.equal(scrollRegistrations.length, 1);
    assert.equal(scrollRegistrations[0]?.capture, true);
    assert.equal(scrollRegistrations[0]?.signal, controller.signal);
    assert.deepEqual(observed, [rows, listNote]);
    assert.equal(disconnectCount, 0);

    await workbench.listeners.click({ ...click("button[data-page-id]", { pageId: "A" }), metaKey: true });
    await workbench.listeners.click({ ...click("button[data-page-id]", { pageId: "B" }), metaKey: true });
    const countAfterPick = focusEvents.length;
    assert.ok(countAfterPick > 0);

    barTop = 140;
    documentStub.dispatchEvent(new Event("scroll"));
    assert.equal(focusEvents.length, countAfterPick + 1, "scroll updates focus while mounted");

    barTop = 180;
    assert.equal(resizeCallbacks.length, 1);
    resizeCallbacks[0]!();
    assert.equal(focusEvents.length, countAfterPick + 2, "ResizeObserver updates focus while mounted");

    dispose();
    assert.equal(disconnectCount, 1, "unmount disconnects ResizeObserver");

    barTop = 220;
    documentStub.dispatchEvent(new Event("scroll"));
    assert.equal(focusEvents.length, countAfterPick + 2, "aborting lifetime stops document scroll callback");
  } finally {
    restoreText();
    globalThis.fetch = previousFetch;
    Object.assign(globalThis, { document: previousDocument, window: previousWindow, ResizeObserver: previousResizeObserver });
  }
});

test("unmounting Pages unbinds window/document listeners in events, document, and landing-editor and cancels pending saveTimer", async () => {
  const docA = { id: "doc-a", title: "Doc A", body: { type: "doc", content: [] }, version: 1, folder_id: "", starred: false, updated_at: "2026-12-20T00:00:00.000Z" };
  const workbench = element();
  const titleInput = element();
  const workspace = element();
  workspace.hidden = true;
  const parts = new Map<string, FakeNode>([
    ["[data-pages-rows]", element()],
    ["[data-pages-folders]", element()],
    ["[data-pages-templates]", element()],
    ["[data-pages-empty]", element()],
    ["[data-pages-list-note]", element()],
    ["[data-pages-selection]", element()],
    ["[data-pages-selection-count]", element()],
    ["[data-pages-stage-workspace]", workspace],
    ["[data-pages-editor-title]", element()],
    ["[data-pages-save-status]", element()],
    ["[data-pages-title]", titleInput],
    ["[data-pages-editor]", element()],
    ["[data-pages-note]", element()],
    ["[data-pages-confirm]", element()],
    ["[data-pages-name]", element()],
    ["[data-pages-template-dialog]", element()],
    ["[data-pages-more-menu]", element()],
    ["[data-pages-more]", element()],
    ["[data-pages-create-menu]", element()],
    ["[data-pages-create-more]", element()],
    ["[data-pages-move-menu]", element()],
  ]);
  workbench.querySelector = ((selector: string) => {
    const found = parts.get(selector);
    if (found) return found;
    const created = element();
    parts.set(selector, created);
    return created;
  }) as unknown as FakeNode["querySelector"];
  workbench.querySelectorAll = (() => []) as FakeNode["querySelectorAll"];
  Object.assign(workbench, { dispatchEvent: () => true });

  const docEvents = new EventTarget();
  const winEvents = new EventTarget();
  const docListenerSignals: Array<{ type: string; signal?: AbortSignal }> = [];
  const winListenerSignals: Array<{ type: string; signal?: AbortSignal }> = [];
  const documentStub = {
    querySelector: (selector: string) => selector === "[data-pages=workbench]" ? workbench : null,
    createElement: () => element(),
    addEventListener(type: string, fn: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions | boolean) {
      docListenerSignals.push({ type, signal: typeof opts === "object" ? opts?.signal : undefined });
      docEvents.addEventListener(type, fn, opts);
    },
    dispatchEvent: (event: Event) => docEvents.dispatchEvent(event),
    activeElement: null,
    body: { dataset: { routePrefix: "" }, append() {} },
  };
  const windowStub = {
    innerHeight: 900,
    addEventListener(type: string, fn: EventListenerOrEventListenerObject, opts?: AddEventListenerOptions | boolean) {
      winListenerSignals.push({ type, signal: typeof opts === "object" ? opts?.signal : undefined });
      winEvents.addEventListener(type, fn, opts);
    },
    dispatchEvent: (event: Event) => winEvents.dispatchEvent(event),
    editor: null as unknown,
  };
  const controller = new AbortController();
  const owned: Array<() => void> = [];
  const dispose = () => {
    controller.abort();
    for (const cleanup of owned.splice(0)) cleanup();
  };

  let runCommandCalls = 0;
  let landingSignal: AbortSignal | undefined;
  let postSaveCalls = 0;
  let clearedTimers = 0;
  const scheduled = new Map<number, () => void>();
  let nextTimerId = 100;

  const previousFetch = globalThis.fetch;
  const previousDocument = globalThis.document;
  const previousWindow = globalThis.window;
  const previousSetTimeout = globalThis.setTimeout;
  const previousClearTimeout = globalThis.clearTimeout;
  const previousResizeObserver = globalThis.ResizeObserver;

  windowStub.editor = {
    bindComments: () => async () => {},
    mountPagesLanding: (port: Parameters<typeof mountPagesLanding>[0]) => {
      landingSignal = port.signal;
      return mountPagesLanding(port);
    },
    emptyDoc: () => ({ type: "doc", content: [] }),
    canShow: () => true,
    mount: () => ({
      id: "editor",
      view: {
        dom: element(),
        hasFocus: () => false,
        setProps() {},
        coordsAtPos: () => ({ left: 0, top: 0, bottom: 16 }),
        state: { doc: { content: { size: 0 }, eq: () => true, textBetween: () => "", forEach: () => {} }, selection: { empty: true, from: 0, to: 0 } },
      },
      runCommand: async () => { runCommandCalls += 1; },
    }),
    endPagesTransients() {},
    setDoc() {},
    getDoc: () => docA.body,
    editedBlocks: () => null,
  };

  Object.assign(globalThis, {
    document: documentStub,
    window: windowStub,
    ResizeObserver: class { observe() {} disconnect() {} },
    setTimeout: ((fn: () => void) => {
      const id = ++nextTimerId;
      scheduled.set(id, fn);
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout,
    clearTimeout: ((id: ReturnType<typeof setTimeout>) => {
      const num = Number(id);
      if (scheduled.delete(num)) clearedTimers += 1;
    }) as typeof clearTimeout,
  });

  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const parsed = new URL(url, "http://pages.test");
    if (init?.method === "POST" && parsed.pathname.endsWith("/pages/doc-a")) {
      postSaveCalls += 1;
      return json({ document: { ...docA, title: titleInput.value, version: 2 } });
    }
    if (parsed.pathname === "/api/plugins/94020ba8-1177-4976-a21a-f2ee58b702e2/pages") {
      return json({ items: [docA], next_cursor: null });
    }
    if (parsed.pathname.endsWith("/pages/folders")) return json({ items: [], next_cursor: null });
    if (parsed.pathname === "/api/board") return json({ goals: [] });
    return json({ document: docA });
  }) as typeof fetch;

  const restoreText = installPageClientText("zh", chinesePagePacks("pages"));
  try {
    const host = pagesHost(fakeLifetime(), {
      root: workbench,
      mountPluginClient: () => ({
        signal: controller.signal,
        own(cleanup: () => void) { owned.push(cleanup); return cleanup; },
      }),
    });
    mountPagesClient(host);
    await flush();

    // Verify all global listeners registered by events.ts, document.ts, and landing-editor.ts carry the lifetime signal.
    assert.equal(landingSignal, controller.signal, "bindLanding passes page.lifetime.signal into mountPagesLanding");
    const chosenListeners = winListenerSignals.filter(entry => entry.type === "molis:assistant-context-action-chosen");
    assert.equal(chosenListeners.length, 2, "both bindLanding and landing-editor register assistant-context-action-chosen");
    for (const entry of chosenListeners) assert.equal(entry.signal, controller.signal);
    const flushListeners = winListenerSignals.filter(entry => entry.type === "molis:placement-flush");
    assert.equal(flushListeners.length, 1);
    assert.equal(flushListeners[0]?.signal, controller.signal);
    const keydownListeners = docListenerSignals.filter(entry => entry.type === "keydown");
    assert.ok(keydownListeners.length >= 2, "menus and landing-editor register document keydown listeners");
    for (const entry of keydownListeners) assert.equal(entry.signal, controller.signal);

    // Open doc-a and dirty its title so a 400ms saveTimer is pending.
    await workbench.listeners.click(click("button[data-page-id]", { pageId: "doc-a" }));
    await flush();
    titleInput.value = "Edited before unmount";
    await titleInput.listeners.input({});
    assert.equal(scheduled.size, 1, "typing arms debounced saveTimer");

    // While mounted, placement-flush sees the dirty open document.
    const settleWhileMounted: unknown[] = [];
    winEvents.dispatchEvent(new CustomEvent("molis:placement-flush", {
      detail: { mode: "move", object: { kind: "pages_document", id: "doc-a" }, settle: settleWhileMounted },
    }));
    assert.equal(settleWhileMounted.length, 1);
    await Promise.all(settleWhileMounted);
    await flush();
    assert.equal(postSaveCalls, 1);

    // Dirty again so a fresh saveTimer is pending at unmount time.
    titleInput.value = "Edited right before unmount";
    await titleInput.listeners.input({});
    assert.equal(scheduled.size, 1);

    // Unmount: clears saveTimer and removes all window/document listeners.
    dispose();
    assert.equal(scheduled.size, 0, "abort handler clears pending saveTimer");
    assert.ok(clearedTimers >= 1);

    // Post-unmount events must be no-ops (no orphan saves or editor commands).
    const settleAfterUnmount: unknown[] = [];
    winEvents.dispatchEvent(new CustomEvent("molis:placement-flush", {
      detail: { mode: "move", object: { kind: "pages_document", id: "doc-a" }, settle: settleAfterUnmount },
    }));
    assert.equal(settleAfterUnmount.length, 0, "placement-flush listener detached on unmount");

    const actionEvent = new CustomEvent("molis:assistant-context-action-chosen", {
      cancelable: true,
      detail: {
        plugin_id: host.pluginId,
        scope: "object",
        object: { kind: "pages_document", id: "doc-a" },
        apply: "replace",
        title: "Polish",
        prepare: async () => ({ input: { id: "doc-a", command: "polish" } }),
      },
    });
    winEvents.dispatchEvent(actionEvent);
    await flush();
    assert.equal(actionEvent.defaultPrevented, false, "assistant-context-action-chosen detached on unmount");
    assert.equal(runCommandCalls, 0);
    assert.equal(postSaveCalls, 1, "no orphan save POST fires after unmount");
  } finally {
    restoreText();
    globalThis.fetch = previousFetch;
    Object.assign(globalThis, {
      document: previousDocument,
      window: previousWindow,
      setTimeout: previousSetTimeout,
      clearTimeout: previousClearTimeout,
      ResizeObserver: previousResizeObserver,
    });
  }
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
