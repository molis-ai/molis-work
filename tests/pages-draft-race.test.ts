import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";

import { editedBlocks } from "../plugins/native/pages/src/editor-block-ids.js";
import { fakeLifetime } from "./fixtures/fake-client-lifetime.js";
import { mountPagesClient, pagesHost } from "./fixtures/pages-host.js";
import { chinesePagePacks, installPageClientText, pageTextForPacks } from "./fixtures/page-text-packs.js";

const words = pageTextForPacks("zh", chinesePagePacks("pages"));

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
        return selector === targetSelector ? { dataset, closest: () => null } : null;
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
    if (parsed.pathname.endsWith("/pin")) return json({ error: "a pin should not run" }, 500);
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
        confirmSave: async () => "confirmed",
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
    if (parsed.pathname.endsWith("/pin")) return json({ artifact: { version_uuid: crypto.randomUUID() }, ordinal: 1, recovered: false });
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
    assert.equal(calls.some((call) => call.includes("/pin")), false);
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
        confirmSave: async () => "confirmed",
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
    assert.equal(statusEl.textContent, words("pages.realtime.read-only"));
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
    assert.equal(statusEl.textContent, words("pages.realtime.read-only"), "remember() preserves read-only status instead of fake Saved");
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

/** A mounted Pages page over stored documents: the frame elements it finds, an editor whose body is one string, and its timers in hand. */
async function openStage(t: TestContext, documents: Map<string, Stored>, options: {
  refuse?(id: string, method: string): Response | undefined;
  confirm?: string;
  goals?: { enabled: boolean; read(): Promise<unknown> };
} = {}) {
  const parts = new Map<string, FakeNode>(), posts: Array<{ path: string; body: Record<string, unknown> }> = [], timers = new Map<number, () => void>();
  const workbench = element(), windowEvents = new EventTarget(), unreadable: string[] = [], questions: string[] = [], downloads: Array<{ name: string; blob: Blob }> = [];
  const part = (selector: string) => parts.get(selector) ?? parts.set(selector, element()).get(selector)!;
  Object.assign(workbench, { querySelector: part, querySelectorAll: () => [],
    dispatchEvent: (event: CustomEvent<{ itemId: string }>) => { if (event.type === "molis-work:item-unreadable") unreadable.push(event.detail.itemId); return true; } });
  const saved = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, fetch: globalThis.fetch, document: globalThis.document, window: globalThis.window };
  let editorBody = "", change = () => {}, timerId = 0;
  let project = "original", destroyed = 0;
  const life = fakeLifetime();
  Object.assign(globalThis, {
    setTimeout: (fn: () => void) => { timers.set(++timerId, fn); return timerId; },
    clearTimeout: (id?: number) => { if (id) timers.delete(id); },
    document: { querySelector: () => workbench, createElement: () => element(), addEventListener() {}, activeElement: null, body: { dataset: { routePrefix: "" } } },
    window: {
      addEventListener: windowEvents.addEventListener.bind(windowEvents), dispatchEvent: windowEvents.dispatchEvent.bind(windowEvents),
      editor: {
        bindComments: () => async () => {}, mountPagesLanding: () => ({ report() {} }), emptyDoc: () => "", canShow: () => true, endPagesTransients() {},
        mount: (_host: unknown, mounted: { doc: string; onChange: () => void }) => { editorBody = mounted.doc; change = mounted.onChange; return { id: "editor" }; },
        destroy() { destroyed += 1; },
        setDoc: (_editor: unknown, doc: string) => { editorBody = doc; }, getDoc: () => editorBody, editedBlocks: (body: string, base: string) => body === base ? null : [],
        toMarkdown: (body: string) => body, absorb: (_editor: unknown, _from: string, to: string) => { editorBody = to; },
      },
    },
    fetch: async (url: string, init?: RequestInit) => {
      const path = new URL(url, "http://pages.test").pathname, method = init?.method ?? "GET", id = decodeURIComponent(path.split("/pages/")[1] ?? "");
      if (path.endsWith("/pages/folders")) return json({ items: [], next_cursor: null });
      if (path.endsWith("/pages/templates")) return json({ items: [], next_cursor: null, unreadable: 0, default_missing: false });
      if (path === "/api/board") return json({ goals: [] });
      const refused = options.refuse?.(id, method);
      if (refused) return refused;
      const body = init?.body ? JSON.parse(String(init.body)) as Partial<Stored> : {};
      if (method === "POST") posts.push({ path: id, body });
      if (!id && method === "POST") {
        const made = { id: "made", title: body.title ?? "", body: body.body ?? "", goal_id: "", fixed_ordinal: 0, version: 1 };
        documents.set(made.id, made);
        return json({ document: made });
      }
      if (!id) return json({ items: [...documents.values()], next_cursor: null });
      const current = documents.get(id);
      if (!current) return json({ error: "missing", code: "pages.not_found" }, 404);
      if (method === "POST") documents.set(id, { ...current, ...(body.title !== undefined ? { title: body.title.trim() } : {}), ...(body.body !== undefined ? { body: body.body } : {}),
        ...(body.goal_id !== undefined ? { goal_id: body.goal_id } : {}), version: current.version + 1 });
      return json({ document: documents.get(id) });
    },
  });
  const restoreText = installPageClientText("zh", chinesePagePacks("pages"));
  t.after(() => { restoreText(); Object.assign(globalThis, saved); });
  // The host's box: the person presses the button whose answer is `confirm`; the box's own work runs inside it.
  const confirmBox = async (dialog: { returnValue: string; querySelector(selector: string): FakeNode }, _ok: unknown, run?: () => Promise<unknown>) => {
    questions.push(dialog.querySelector("[data-leave-text]").textContent);
    dialog.returnValue = options.confirm ?? "cancel";
    if (options.confirm !== "ok") return false;
    await run?.();
    return true;
  };
  part("[data-pages-leave]").querySelector = part as unknown as FakeNode["querySelector"];
  mountPagesClient(pagesHost(life, { root: workbench, projectId: () => project, confirmBox,
    surfaceFor: (kind: string) => kind === "goal" && options.goals?.enabled ? { plugin_id: "goals" } : null,
    invokeAction: async ({ capability_id }: { capability_id: string }) => {
      assert.equal(capability_id, "goals.collection.read");
      return options.goals!.read();
    },
    download: async (blob: Blob, name: string) => { downloads.push({ name, blob }); return true; } }));
  await flush();
  return {
    part, posts, workbench, windowEvents, unreadable, questions, downloads, options, title: part("[data-pages-title]"), body: () => editorBody,
    switchProject(id: string) { project = id; }, unload: () => life.unload(), destroyed: () => destroyed,
    press: async (selector: string, dataset: Record<string, string> = {}) => { await workbench.listeners.click(click(selector, dataset)); await flush(); },
    select: async (itemId: string) => { workbench.listeners["molis-work:select-item"](new CustomEvent("molis-work:select-item", { detail: { itemId } })); await flush(); },
    write: (body: string) => { editorBody = body; change(); },
    typeTitle(value: string) { part("[data-pages-title]").value = value; part("[data-pages-title]").listeners.input({ isTrusted: false }); },
    pause: async () => { const due = [...timers.values()]; timers.clear(); for (const fn of due) fn(); await flush(); },
  };
}

interface Stored { id: string; title: string; body: string; goal_id: string; fixed_ordinal: number; version: number }
const stored = (...ids: string[]) => new Map(ids.map(id => [id, { id, title: id, body: id + " stored", goal_id: "", fixed_ordinal: 0, version: 1 }]));

test("retrying a failed goal list keeps the linked goal and unsaved edits, then offers current goals only", async t => {
  const documents = stored("A");
  documents.get("A")!.goal_id = "V1";
  const response = Promise.withResolvers<unknown>();
  let reads = 0;
  const stage = await openStage(t, documents, { goals: { enabled: true, async read() {
    if (++reads < 3) throw new Error("unavailable");
    return response.promise;
  } } });
  await stage.press("button[data-page-id]", { pageId: "A" });
  await stage.press("[data-pages-more]");
  const retry = stage.part("[data-pages-goals-retry]"), goal = stage.part("[data-pages-goal]");
  assert.equal(reads, 1);
  assert.equal(retry.hidden, false);
  assert.equal(goal.value, "V1");
  assert.equal(goal.children.at(-1)?.disabled, true);
  stage.typeTitle("计划  第二版 ");
  stage.write("第一行\n第二行");
  await retry.listeners.click({});
  assert.equal(reads, 2);
  assert.equal(retry.hidden, false);
  assert.equal(goal.value, "V1");
  const loading = retry.listeners.click({});
  await flush();
  const repeated = retry.listeners.click({});
  stage.write("第一行\n第二行\n继续写");
  response.resolve({ goals: [{ goal: { goal_id: "V1", title: "原目标" } }, { goal: { goal_id: "V2", title: "另一个目标" } }],
    archived_goals: [{ goal: { goal_id: "V3", title: "已归档" } }] });
  await Promise.all([loading, repeated]);
  assert.equal(reads, 3);
  assert.equal(retry.hidden, true);
  assert.equal(goal.value, "V1");
  assert.deepEqual(goal.children.map(option => [option.value, option.textContent, option.disabled]),
    [["", words("pages.goal.none"), false], ["V1", "原目标", false], ["V2", "另一个目标", false]]);
  assert.equal(stage.title.value, "计划  第二版 ");
  assert.equal(stage.body(), "第一行\n第二行\n继续写");
  assert.equal(stage.posts.length, 0);
  goal.value = "V2";
  goal.listeners.change({});
  await flush();
  assert.equal(stage.posts.length, 1);
  assert.equal(documents.get("A")?.goal_id, "V2");
  assert.equal(documents.get("A")?.body, stage.body());
  assert.equal(documents.get("A")?.title, "计划  第二版");
});

test("a goal retry does not undo a pending unlink or retry a failed save", async t => {
  const documents = stored("A");
  documents.get("A")!.goal_id = "V1";
  let reads = 0, saves = 0;
  const stage = await openStage(t, documents, {
    goals: { enabled: true, async read() {
      if (++reads === 1) throw new Error("unavailable");
      return { goals: [{ goal: { goal_id: "V1", title: "原目标" } }] };
    } },
    refuse(id, method) {
      if (id === "A" && method === "POST") { saves++; return json({ error: "保存失败" }, 500); }
    },
  });
  await stage.press("button[data-page-id]", { pageId: "A" });
  const goal = stage.part("[data-pages-goal]");
  goal.value = "";
  goal.listeners.change({});
  await flush();
  const note = stage.part("[data-pages-note]");
  assert.equal(note.hidden, false);
  const error = note.textContent;
  await stage.part("[data-pages-goals-retry]").listeners.click({});
  assert.equal(reads, 2);
  assert.equal(saves, 1);
  assert.equal(note.hidden, false);
  assert.equal(note.textContent, error);
  assert.equal(goal.value, "");
  assert.equal(goal.children.at(-1)?.textContent, "原目标");
  assert.equal(documents.get("A")?.goal_id, "V1");
});

test("a goal retry finishes against the currently open document", async t => {
  const documents = stored("A", "B");
  documents.get("B")!.goal_id = "B-goal";
  const response = Promise.withResolvers<unknown>();
  let reads = 0;
  const stage = await openStage(t, documents, { goals: { enabled: true, async read() {
    if (++reads === 1) throw new Error("unavailable");
    return response.promise;
  } } });
  await stage.press("button[data-page-id]", { pageId: "A" });
  const loading = stage.part("[data-pages-goals-retry]").listeners.click({});
  await flush();
  await stage.press("button[data-page-id]", { pageId: "B" });
  stage.write("只属于 B");
  response.resolve({ goals: [{ goal: { goal_id: "B-goal", title: "B 的目标" } }] });
  await loading;
  assert.equal(reads, 2);
  assert.equal(stage.part("[data-pages-goal]").value, "B-goal");
  assert.equal(stage.part("[data-pages-goal]").children.at(-1)?.textContent, "B 的目标");
  assert.equal(stage.body(), "只属于 B");
  assert.equal(stage.posts.length, 0);
});

for (const enabled of [true, false]) test("an empty goal list needs no retry, Goals enabled: " + enabled, async t => {
  let reads = 0;
  const stage = await openStage(t, stored("A"), { goals: { enabled, async read() { reads++; return { goals: [] }; } } });
  await stage.press("button[data-page-id]", { pageId: "A" });
  await stage.press("[data-pages-more]");
  assert.equal(reads, enabled ? 1 : 0);
  assert.equal(stage.part("[data-pages-goals-retry]").hidden, true);
  assert.equal(stage.part("[data-pages-goal-field]").hidden, !enabled);
  assert.deepEqual(stage.part("[data-pages-goal]").children.map(option => option.value), [""]);
  assert.equal(stage.posts.length, 0);
});

test("a queued draft stays with its original project and expires on unmount", async t => {
  const stage = await openStage(t, stored("A"));
  await stage.press("button[data-page-id]", { pageId: "A" });
  stage.write("未发出的第一稿");
  stage.switchProject("another");
  await stage.pause();
  assert.equal(stage.posts.length, 0);
  assert.equal(stage.part("[data-pages-note]").textContent, words("pages.error.project-changed"));
  assert.equal(stage.body(), "未发出的第一稿");
  stage.switchProject("original");
  stage.write("仅发给原项目");
  await stage.pause();
  assert.deepEqual(stage.posts.map(post => [post.path, post.body.body]), [["A", "仅发给原项目"]]);
  stage.write("还有改动");
  stage.unload();
  assert.equal(stage.destroyed(), 1);
  await stage.pause();
  assert.equal(stage.posts.length, 1);
});

test("a pause after a space in the title keeps the space, and what is saved next does not send the title again", async t => {
  const documents = stored("A"), stage = await openStage(t, documents);
  await stage.press("button[data-page-id]", { pageId: "A" });
  stage.typeTitle("Weekly ");
  await stage.pause();
  assert.equal(documents.get("A")?.title, "Weekly");
  assert.equal(stage.title.value, "Weekly ", "the next word is still to come");
  stage.write("more");
  await stage.pause();
  assert.equal(stage.posts.at(-1)?.body.title, undefined, "a title renamed elsewhere meanwhile is not put back");
  stage.typeTitle(stage.title.value + "report");
  await stage.pause();
  assert.equal(documents.get("A")?.title, "Weekly report");
});

const TOO_LARGE = () => json({ error: "正文太大", code: "pages.too_large" }, 413);
const refuseA = (id: string, method: string) => id === "A" && method === "POST" ? TOO_LARGE() : undefined;

test("a save that is refused does not hold the person in the document: they stay, take the words along or give them up, and are asked once", async t => {
  const documents = stored("A", "B"), stage = await openStage(t, documents, { refuse: refuseA });
  // The frame's reload check includes typed fields even after their editor is hidden.
  let titleKept: boolean | undefined;
  Object.assign(stage.title, { toggleAttribute(name: string, kept: boolean) { if (name === "data-draft-kept") titleKept = kept; } });
  await stage.press("button[data-page-id]", { pageId: "A" });
  stage.typeTitle("A report");
  stage.write("A edited");
  await stage.press("button[data-page-id]", { pageId: "B" });
  assert.deepEqual(stage.questions, ["正文太大"], "the reason is in the question");
  assert.equal(stage.body(), "A edited", "staying keeps the draft in the editor");
  assert.equal(titleKept, false, "staying still warns before reload");

  stage.options.confirm = "discard";
  await stage.press("[data-pages-new]");
  assert.equal(stage.questions.length, 2, "making a document and opening it is one leaving, asked once");
  assert.equal(stage.body(), "");
  assert.equal(documents.get("A")?.body, "A stored");

  await stage.press("button[data-page-id]", { pageId: "A" });
  stage.typeTitle("A report");
  stage.write("A again");
  stage.options.confirm = "ok";
  await stage.press("[data-pages-back]");
  assert.equal(stage.part("[data-pages-stage-workspace]").hidden, true, "back to the list");
  assert.equal(stage.downloads[0]?.name, "A report.md");
  assert.match(await stage.downloads[0]!.blob.text(), /A again/u);
  assert.equal(titleKept, true, "after taking the file home the closed editor no longer warns");
});

test("a document deleted elsewhere is kept as a new one, and its failure is never put on the document being opened", async t => {
  const documents = stored("A", "B"), stage = await openStage(t, documents);
  await stage.press("button[data-page-id]", { pageId: "A" });
  documents.delete("A");
  stage.write("A edited");
  await stage.select("B");
  assert.equal(stage.body(), "A edited");
  assert.deepEqual(stage.unreadable, [], "B can be read");
  stage.options.confirm = "ok";
  await stage.select("B");
  assert.equal(stage.body(), "B stored");
  const made = documents.get("made")!;
  assert.deepEqual([made.title, Object.values(made.body).join("")], ["A", "A edited"], "the page's body is an object, this one's a string");
  assert.deepEqual(stage.unreadable, []);
  await stage.select("gone");
  assert.deepEqual(stage.unreadable, ["gone"]);
});

test("deleting a document that is already gone closes it", async t => {
  const documents = stored("A"), stage = await openStage(t, documents, { confirm: "ok" });
  await stage.press("button[data-page-id]", { pageId: "A" });
  documents.delete("A");
  await stage.press("[data-pages-delete]");
  assert.equal(stage.part("[data-pages-stage-workspace]").hidden, true);
});

test("closing the window asks while words are unsaved", async t => {
  const stage = await openStage(t, stored("A"));
  await stage.press("button[data-page-id]", { pageId: "A" });
  const leaving = () => { const event = new Event("beforeunload", { cancelable: true }); stage.windowEvents.dispatchEvent(event); return event.defaultPrevented; };
  assert.equal(leaving(), false);
  stage.write("A edited");
  assert.equal(leaving(), true);
  await stage.pause();
  assert.equal(leaving(), false);
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}
