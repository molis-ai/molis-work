import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";

import { inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import { workbench as inboxWorkbench } from "@molis-ai/molis-work-plugin-inbox/registration";
import { scheduleActions, scheduleManifest } from "@molis-ai/molis-work-plugin-schedule";
import { stageDataAction } from "@molis-ai/molis-work-app-workbench";
import { browserModule } from "./fixtures/workbench-browser-module.js";
import { pageTextScript } from "./fixtures/page-text.js";

type Listener = (event: { type: string; target?: unknown; detail?: unknown; submitter?: unknown; preventDefault(): void }) => void;

class RulesDomNode {
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  attributes = new Map<string, string>();
  classes = new Set<string>();
  classList = {
    add: (...names: string[]) => { for (const n of names) this.classes.add(n); },
    remove: (...names: string[]) => { for (const n of names) this.classes.delete(n); },
    toggle: (name: string, force?: boolean) => { if (force ?? !this.classes.has(name)) this.classes.add(name); else this.classes.delete(name); },
    contains: (name: string) => this.classes.has(name),
  };
  children: (RulesDomNode | string)[] = [];
  hidden = false;
  disabled = false;
  checked = false;
  inert = false;
  scrollTop = 0;
  textContent = "";
  value = "";
  placeholder = "";
  className = "";
  listeners = new Map<string, Listener[]>();
  nodes = new Map<string, RulesDomNode>();
  content?: { firstElementChild: RulesDomNode };
  addEventListener(type: string, fn: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  dispatchEvent(event: { type: string; target?: unknown; detail?: unknown; submitter?: unknown; preventDefault?: () => void }) {
    const normalized = { preventDefault() {}, target: this, ...event };
    for (const fn of this.listeners.get(event.type) ?? []) fn(normalized);
    return true;
  }
  querySelector(selector: string): RulesDomNode {
    let node = this.nodes.get(selector);
    if (!node) { node = new RulesDomNode(); this.nodes.set(selector, node); }
    return node;
  }
  querySelectorAll(selector: string): RulesDomNode[] {
    const found = this.nodes.get(selector);
    return found ? [found] : [];
  }
  matches(selector: string) { return selector === "[data-functions=workbench]"; }
  closest() { return null; }
  append(...items: (RulesDomNode | string)[]) { this.children.push(...items); }
  replaceChildren(...items: (RulesDomNode | string)[]) { this.children = [...items]; }
  setAttribute(k: string, v: string) { this.attributes.set(k, v); }
  removeAttribute(k: string) { this.attributes.delete(k); }
  getAttribute(k: string) { return this.attributes.get(k) ?? null; }
  focus() {}
  remove() {}
  showModal() { this.setAttribute("open", ""); }
  close() { this.removeAttribute("open"); }
  cloneNode(): RulesDomNode {
    const copy = new RulesDomNode();
    for (const [key] of this.nodes) copy.nodes.set(key, new RulesDomNode());
    return copy;
  }
}

interface RuleFixture {
  id: string;
  function_key: string;
  name: string;
  primitive: "choice";
  instructions: string;
  criteria: Array<{ key: string; description: string }>;
  use_id: string | null;
  use_owner: string | null;
  subject_kinds: string[];
  option_map: Record<string, string>;
  action_map: Record<string, unknown>;
  samples: Array<{ id: string; label: string; input: string }>;
  declared_by: null;
}

const makeRule = (id: string, name: string, function_key = id): RuleFixture => ({
  id, function_key, name, primitive: "choice", instructions: `${name} 的判断说明`,
  criteria: [{ key: "keep", description: "保留" }, { key: "skip", description: "跳过" }],
  use_id: null, use_owner: null, subject_kinds: ["note"], option_map: {}, action_map: {}, samples: [], declared_by: null,
});

function mountRulesHarness(options: {
  initialRules: RuleFixture[];
  initialUrl: string;
  onPost?: (path: string, body: unknown) => Promise<unknown>;
}) {
  let rules = options.initialRules.map(rule => ({ ...rule }));
  const calls: Array<{ method: string; path: string; body?: unknown }> = [];
  const timers = new Map<number, () => void>();
  let nextTimerId = 1;

  const bench = new RulesDomNode();
  const undoTemplate = new RulesDomNode();
  const alertProto = new RulesDomNode();
  alertProto.nodes.set("strong", new RulesDomNode());
  alertProto.nodes.set("p", new RulesDomNode());
  alertProto.nodes.set("[data-functions-undo-act]", new RulesDomNode());
  undoTemplate.content = { firstElementChild: alertProto };
  bench.nodes.set("template[data-functions-undo-alert]", undoTemplate);

  const molisWorkRequest = Object.assign(
    async (path: string, opts: { method?: string; body?: unknown } = {}) => {
      const method = opts.method ?? "GET";
      calls.push({ method, path, ...(opts.body !== undefined ? { body: opts.body } : {}) });
      if (path === "/api/functions/catalog") return { catalog: { subjects: [], destinations: [], options: [] } };
      if (path === "/api/functions" && method === "GET") return { functions: rules };
      if (method === "GET" && /^\/api\/functions\/[^/]+$/.test(path)) {
        const id = decodeURIComponent(path.slice("/api/functions/".length));
        return { function: rules.find(r => r.id === id) ?? rules[0] };
      }
      if (path.endsWith("/places")) return { places: [] };
      if (path === "/api/functions/namesakes") return { rules: [] };
      if (path.endsWith("/history")) return { judgments: [] };
      if (method === "POST" && options.onPost) {
        const custom = await options.onPost(path, opts.body);
        if (custom !== undefined) return custom;
      }
      if (path === "/api/functions" && method === "POST") {
        const created = makeRule(`rule-created-${rules.length + 1}`, `新建规则 ${rules.length + 1}`, `created_${rules.length + 1}`);
        rules = [created, ...rules];
        return { function: created };
      }
      if (method === "POST" && path.endsWith("/delete")) {
        const id = decodeURIComponent(path.slice("/api/functions/".length, -"/delete".length));
        const deleted = rules.find(r => r.id === id)!;
        rules = rules.filter(r => r.id !== id);
        return { function: deleted };
      }
      return {};
    },
    { show(el: RulesDomNode, error: unknown) { el.textContent = error instanceof Error ? error.message : String(error); } },
  );

  const page = createContext({
    document: {
      documentElement: {},
      createElement: () => new RulesDomNode(),
      createDocumentFragment: () => new RulesDomNode(),
      createTextNode: (text: string) => text,
      activeElement: null,
    },
    URL,
    CustomEvent: class { constructor(public type: string, init?: { detail?: unknown }) { this.detail = init?.detail; } detail?: unknown; },
    WeakMap, Map, Set, Array, Object, JSON, Promise, Number, String, Boolean, Error,
    setTimeout: (fn: () => void) => { const id = nextTimerId++; timers.set(id, fn); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    encodeURIComponent,
    molisWorkRequest,
  });
  runInContext(pageTextScript("zh"), page);
  const { mountRules } = browserModule("settings/judgment/entry", page) as { mountRules(host: unknown): void };

  let currentHref = options.initialUrl;
  mountRules({
    root: bench,
    page: { address: () => new URL(currentHref), replace: (url: URL) => { currentHref = url.href; } },
  });

  const flush = async () => { for (let i = 0; i < 6; i++) await settle(); };
  const flushTimers = async () => {
    const pending = [...timers.entries()];
    timers.clear();
    for (const [, fn] of pending) fn();
    await flush();
  };
  return { bench, calls, flush, flushTimers, setRules: (next: RuleFixture[]) => { rules = next; } };
}

test("判断规则列表在创建、删除、返回后重新 GET，并保住滚动位置", async () => {
  const first = makeRule("rule-1", "第一条规则");
  const { bench, calls, flush } = mountRulesHarness({
    initialRules: [first],
    initialUrl: "http://127.0.0.1/settings/judgment-rules?rule=rule-1",
  });
  await flush();

  const list = bench.querySelector("[data-functions=directory]");
  const countListReads = () => calls.filter(c => c.method === "GET" && c.path === "/api/functions").length;

  // 1. Back button closes editor, reloads list via GET /api/functions, and preserves scrollTop.
  list.scrollTop = 184;
  const beforeBack = countListReads();
  bench.querySelector("[data-functions-back]").dispatchEvent({ type: "click" });
  await flush();
  assert.equal(countListReads(), beforeBack + 1, "返回列表后应重新 GET 列表");
  assert.equal(list.scrollTop, 184, "返回重载后应保住列表滚动位置");
  assert.equal(bench.querySelector("[data-functions-stage-workspace]").hidden, true);

  // 2. Creating a rule reloads list and preserves scrollTop.
  list.scrollTop = 240;
  const beforeCreate = countListReads();
  bench.querySelector("[data-functions-create-form]").dispatchEvent({ type: "submit", submitter: { value: "choice" } });
  await flush();
  assert.equal(countListReads(), beforeCreate + 1, "创建后应重新 GET 列表");
  assert.equal(list.scrollTop, 240, "创建重载后应保住列表滚动位置");

  // 3. Deleting the open rule reloads list and preserves scrollTop.
  list.scrollTop = 312;
  const beforeDelete = countListReads();
  bench.querySelector("[data-functions-delete]").dispatchEvent({ type: "click" });
  await flush();
  assert.equal(countListReads(), beforeDelete + 1, "删除后应重新 GET 列表");
  assert.equal(list.scrollTop, 312, "删除重载后应保住列表滚动位置");
});

test("判断规则静默刷新保留当前表单不重挂编辑器，迟到保存响应不覆盖已切换规则", async () => {
  const rule1 = makeRule("rule-1", "规则一");
  let failSave = true;
  let holdSave: PromiseWithResolvers<RuleFixture> | null = null;
  let saveCalls = 0;

  const { bench, calls, flush, flushTimers } = mountRulesHarness({
    initialRules: [rule1],
    initialUrl: "http://127.0.0.1/settings/judgment-rules?rule=rule-1",
    async onPost(path) {
      if (path === "/api/functions/rule-1") {
        saveCalls += 1;
        if (failSave) throw Object.assign(new Error("validation failed"), { code: "functions.invalid" });
        if (holdSave) return { function: await holdSave.promise };
      }
      return undefined;
    },
  });
  await flush();

  const form = bench.querySelector("[data-functions-editor]");
  const nameInput = bench.querySelector("[data-functions-name]");
  const promptInput = bench.querySelector("[data-functions-instructions]");
  const titleEl = bench.querySelector("[data-functions-editor-title]");
  const saveStatus = bench.querySelector("[data-functions-save-status]");
  const list = bench.querySelector("[data-functions=directory]");
  const countListReads = () => calls.filter(c => c.method === "GET" && c.path === "/api/functions").length;

  // 1. Failed save silently refreshes the list (preserveForm) without overwriting the person's unsaved form fields.
  list.scrollTop = 96;
  nameInput.value = "未保存的新名称";
  promptInput.value = "未保存的新判断说明";
  const beforeFail = countListReads();
  form.dispatchEvent({ type: "input", target: { matches: () => false } });
  await flushTimers();
  assert.equal(saveCalls, 1);
  assert.equal(countListReads(), beforeFail + 1, "保存失败后静默刷新列表");
  assert.equal(list.scrollTop, 96, "静默刷新保住列表滚动位置");
  assert.equal(nameInput.value, "未保存的新名称", "静默刷新不能冲掉用户未保存的名称输入");
  assert.equal(promptInput.value, "未保存的新判断说明", "静默刷新不能冲掉用户未保存的说明输入");
  assert.equal(titleEl.textContent, "规则一", "preserveForm 时标题不随旧快照重挂");
  assert.equal(saveStatus.classList.contains("mw-status--attention"), true, "保存失败标记为待处理状态");

  // 2. Late save response for a rule the person has already left must not overwrite the newly open rule.
  failSave = false;
  holdSave = Promise.withResolvers<RuleFixture>();
  nameInput.value = "规则一延迟保存";
  form.dispatchEvent({ type: "input", target: { matches: () => false } });
  await flushTimers();
  assert.equal(saveCalls, 2);

  // Switch editor to a freshly copied rule while rule-1's save is still in flight.
  bench.querySelector("[data-functions-copy]").dispatchEvent({ type: "click" });
  await flush();
  const openedTitle = titleEl.textContent;
  const openedName = nameInput.value;
  assert.notEqual(openedName, "规则一延迟保存");

  // Now resolve the stale in-flight save for rule-1; the currently open copy must stay untouched.
  holdSave.resolve({ ...rule1, name: "迟到的规则一" });
  await flush();
  assert.equal(titleEl.textContent, openedTitle, "迟到的保存响应不能覆盖当前打开的规则标题");
  assert.equal(nameInput.value, openedName, "迟到的保存响应不能覆盖当前打开的规则表单");
});

test("工作台表面打开通过 owner 导航切换，不触发整页 location.reload()", async () => {
  let click!: (event: { target: unknown }) => Promise<void>;
  let opened = "", reloads = 0;
  const { bindEvents } = browserModule("shell/navigation-surfaces", {
    window: {}, document: { addEventListener(type: string, handler: typeof click) { if (type === "click") click = handler; } },
    location: { reload() { reloads++; } },
  });
  bindEvents({ navigation: { openSurfaceEntry(id: string) { opened = id; } } });
  const target = { nodeType: 1, closest: (selector: string) => selector === "[data-work-surface-open]" ? { dataset: { workSurfaceOpen: "feed" } } : null };
  await click({ target });
  assert.equal(opened, "feed");
  assert.equal(reloads, 0);
});

test("Inbox and Schedule isolated view refresh retain their presentation boundaries", () => {
  assert.ok(!(inboxManifest.routes ?? []).some((route) => route.route_id === "inbox.workbench"));
  assert.ok((inboxManifest.routes ?? []).every((route) => route.path.startsWith("/")));
  assert.ok(inboxWorkbench.contributions.some(({ descriptor }) => descriptor.surfaces?.some(item => item.target_slot_id === "workbench.main")));
  assert.equal(scheduleManifest.routes, undefined, "Schedule's page calls its actions; it has no HTTP of its own");
  assert.equal(stageDataAction(scheduleManifest)?.capability_id, scheduleActions.list.capability_id);
});
