import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { type TestContext } from "node:test";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { WORKFLOWS_PLUGIN_ID, type RunView, type Workflow, type WorkflowRun, type WorkflowStep } from "@molis-ai/molis-work-plugin-workflows";
import { MiniElement, parseMiniHtml } from "./fixtures/mini-element.js";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { chinesePagePacks, pageTextScriptForPacks } from "./fixtures/page-text-packs.js";

function loadDrawFlow() {
  const bundle = buildSync({
    stdin: {
      contents: `export { drawFlow } from "./plugins/native/workflows/src/browser/draw.ts";`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    bundle: true,
    format: "iife",
    globalName: "workflowsDrawMod",
    platform: "browser",
    write: false,
  });
  let rendered = "";
  const context = vm.createContext({
    URL,
    CSS: { escape: (value: string) => value.replace(/["\\]/g, "\\$&") },
    Element: class {},
    HTMLElement: class {},
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    document: {
      activeElement: null,
      documentElement: {},
      createElement: () => ({
        set innerHTML(html: string) { rendered = html; },
        content: { querySelectorAll: () => [], childNodes: [] },
      }),
    },
    queueMicrotask,
  });
  vm.runInContext(pageTextScriptForPacks("zh", chinesePagePacks("workflows")) + bundle.outputFiles[0]!.text, context);
  const { drawFlow } = context.workflowsDrawMod as { drawFlow(page: unknown): void };
  return (href: string, label: string, imported = true, past = false): string => {
    rendered = "";
    const step = {
      step_id: "step-1",
      type: "ability" as const,
      title: "记一行",
      group: "账本",
      action: { capability_id: "ledger.rows.put", provider_id: "ledger" },
      input: {},
    };
    const flow: Workflow = {
      workflow_id: "wf-1",
      title: "测试流程",
      steps: [step],
      revision: 1,
      created_at: "2026-12-22T00:00:00.000Z",
      updated_at: "2026-12-22T00:00:00.000Z",
    };
    const run: WorkflowRun = {
      run_id: "run-1",
      workflow_id: "wf-1",
      title: "测试流程",
      state: "done",
      definition: [step],
      steps: [{
        step_id: "step-1",
        state: "done",
        ended_at: "2026-12-22T00:00:01.000Z",
        presentation: { summary: "已记入", link: { label, href } },
        undo: { reference: { capability_id: "ledger.rows.undo", provider_id: "ledger" }, input: { id: "row-1" } },
      }],
      created_at: "2026-12-22T00:00:00.000Z",
      updated_at: "2026-12-22T00:00:01.000Z",
    };
    drawFlow({
      held: new Map(),
      view: { contains: () => false, querySelector: () => null, childNodes: [], appendChild() {} },
      ui: {
        loaded: true, list: [], listCursor: null, flow, gaps: {}, auto: null, asking: null, timing: false, ai: true,
        past, asked: false, busy: false, undo: null,
        run: { run, steps: [{ id: "step-1", title: "账本 · 记一行", state: "done" }], imported, items: {} },
        runs: [], runsCursor: null, folds: {}, opened: null,
        abilities: [], objects: null, sources: [], rest: [], roles: null, rules: null, menu: null, within: null, query: "",
      },
    });
    return rendered;
  };
}

test("only a local run offers undo, and history does not promise the current start conditions", () => {
  const render = loadDrawFlow();
  const imported = render("/entries/1", "条目", true, true);
  const local = render("/entries/1", "条目", false, true);
  assert.ok(local.includes('data-wf="undo-step"'));
  assert.ok(!imported.includes('data-wf="undo-step"'));
  assert.ok(!local.includes('data-about="start"') && !imported.includes('data-about="start"'));
  assert.ok(render("/entries/1", "条目", false, false).includes('data-about="start"'));
});

test("P2-5 C-05: drawFlow renders presentation.link as <a href> only for internal paths and falls back to plain text for unsafe URLs", () => {
  const renderLink = loadDrawFlow();

  const internalHtml = renderLink("/projects/p1/pages/doc-1", "打开文档");
  assert.match(internalHtml, /<a class="wf-link" href="\/projects\/p1\/pages\/doc-1">打开文档<\/a>/u);

  for (const unsafe of [
    "https://evil.example",
    "javascript:alert(1)",
    "//evil.example/path",
    "/\\evil.example",
    "/projects/p1/has space",
    "/projects/p1/has\nnewline",
    "data:text/html,<script>alert(1)</script>",
  ]) {
    const html = renderLink(unsafe, "<b>点这里</b>");
    assert.doesNotMatch(html, /<a\b/iu, `unsafe href ${unsafe} must never render an <a> tag`);
    assert.doesNotMatch(html, /wf-link/u, `unsafe href ${unsafe} must not render wf-link anchor`);
    assert.equal(html.includes(unsafe), false, `unsafe href ${unsafe} must never appear in rendered markup`);
    assert.match(html, /<span class="wf-low">&lt;b&gt;点这里&lt;\/b&gt;<\/span>/u, `unsafe href ${unsafe} renders escaped plain span`);
  }
});

// ── P1-22 & P2-9①: real workflowsClient concurrency, readback failure, AbortError, and useStored races ──

class WorkflowsElement extends MiniElement {
  override set innerHTML(html: string) {
    this.replaceChildren(...parseMiniHtml<MiniElement>(html, tag => new WorkflowsElement(tag)));
  }
  override append(...nodes: Array<MiniElement | string>) {
    super.append(...nodes.map(node => {
      if (typeof node !== "string") return node;
      const text = new WorkflowsElement("#TEXT");
      text.textContent = node;
      return text;
    }));
  }
  get innerText(): string { return this.textContent; }
  set innerText(value: string) { this.textContent = value; }
  get content(): WorkflowsElement { return this; }
  getAttributeNames(): string[] { return [...this.attrs.keys()]; }
  cloneNode(): WorkflowsElement {
    const copy = new WorkflowsElement(this.tagName);
    for (const [k, v] of this.attrs) copy.attrs.set(k, v);
    if (this.tagName === "#TEXT") copy.textContent = this.textContent;
    return copy;
  }
  isEqualNode(other: MiniElement | null): boolean {
    if (!other || other.tagName !== this.tagName) return false;
    if (this.tagName === "#TEXT") return this.textContent === other.textContent;
    if (this.attrs.size !== other.attrs.size) return false;
    for (const [k, v] of this.attrs) if (other.attrs.get(k) !== v) return false;
    if (this.childNodes.length !== other.childNodes.length) return false;
    return this.childNodes.every((child, idx) => (child as WorkflowsElement).isEqualNode(other.childNodes[idx] ?? null));
  }
  appendChild(node: WorkflowsElement): WorkflowsElement { this.append(node); return node; }
  replaceWith(node: WorkflowsElement): void {
    this.parentNode?.insertBefore(node, this);
    this.remove();
  }
  before(...nodes: Array<WorkflowsElement | string>): void {
    for (const node of nodes) {
      if (typeof node === "string") {
        const text = new WorkflowsElement("#TEXT");
        text.textContent = node;
        this.parentNode?.insertBefore(text, this);
      } else {
        this.parentNode?.insertBefore(node, this);
      }
    }
  }
  override dispatchEvent(event: { type: string; detail?: unknown; target?: MiniElement; currentTarget?: MiniElement; button?: number; key?: string; altKey?: boolean; defaultPrevented?: boolean; preventDefault?: () => void }) {
    let prevented = false;
    const target = event.target ?? this;
    for (let cur: MiniElement | null = this; cur; cur = cur.parentElement) {
      for (const listener of [...cur.listeners.get(event.type) ?? []]) {
        listener({
          ...event,
          get defaultPrevented() { return prevented; },
          preventDefault() { prevented = true; event.preventDefault?.(); },
          target,
          currentTarget: cur,
        });
      }
    }
    return !prevented;
  }
}

interface Deferred<T = unknown> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}
function deferred<T = unknown>(): Deferred<T> {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flushTurns(turns = 12): Promise<void> {
  for (let i = 0; i < turns; i++) await new Promise<void>(resolve => setImmediate(resolve));
}

function makeHttpError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status });
}

interface WorkflowsCall {
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
}

function mountWorkflowsClientHarness(
  t: TestContext,
  handler: (call: WorkflowsCall, signal?: AbortSignal) => unknown | Promise<unknown>,
) {
  const body = new WorkflowsElement("body");
  const root = new WorkflowsElement("section");
  body.append(root);

  const timers = new Map<number, () => void>();
  let nextTimerId = 1;
  const calls: WorkflowsCall[] = [];
  const toasts: unknown[] = [];
  const scopeController = new AbortController();
  const cleanups: Array<() => void> = [];
  t.after(() => {
    scopeController.abort();
    for (const stop of cleanups.splice(0)) stop();
    timers.clear();
  });

  const doc = {
    body,
    documentElement: new WorkflowsElement("html"),
    activeElement: body as MiniElement | null,
    createElement: (tag: string) => new WorkflowsElement(tag),
    addEventListener: (type: string, listener: (e: Record<string, unknown>) => void, opts?: { signal?: AbortSignal }) => body.addEventListener(type, listener, opts),
    removeEventListener: (type: string, listener: (e: Record<string, unknown>) => void) => body.removeEventListener(type, listener),
  };

  const storage = new Map<string, string>();
  const win = {
    matchMedia: () => ({ matches: true }),
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    molisAnnounce: () => {},
  };

  const molisWorkRequest = Object.assign(
    async (url: string, options: { method?: "GET" | "POST"; body?: Record<string, unknown>; signal?: AbortSignal } = {}) => {
      const method = options.method ?? "GET";
      const parsed = new URL(url, "http://localhost");
      const relative = parsed.pathname.replace(/^\/workflows/, "") + parsed.search;
      const call: WorkflowsCall = { method, path: relative, body: options.body };
      calls.push(call);
      return await handler(call, options.signal);
    },
    {
      text: (error: unknown, fallback?: string) => (error as { message?: string } | null)?.message || fallback || "Request failed",
      show: (target: MiniElement, error: unknown, fallback?: string) => { target.textContent = (error as { message?: string } | null)?.message || fallback || "Request failed"; },
      toast: (_target: MiniElement, error: unknown) => { toasts.push(error); },
    },
  );

  const context = vm.createContext({
    window: win,
    document: doc,
    sessionStorage: win.sessionStorage,
    Element: WorkflowsElement,
    HTMLElement: WorkflowsElement,
    HTMLInputElement: class extends WorkflowsElement {},
    HTMLTextAreaElement: class extends WorkflowsElement {},
    HTMLButtonElement: class extends WorkflowsElement {},
    HTMLFormElement: class extends WorkflowsElement {},
    MutationObserver: class { observe() {} disconnect() {} },
    CustomEvent: class { constructor(public type: string, public init?: { detail?: unknown }) {} get detail() { return this.init?.detail; } },
    Event: class { constructor(public type: string, public init?: { bubbles?: boolean }) {} },
    DOMException,
    AbortController,
    AbortSignal,
    URL,
    URLSearchParams,
    CSS: { escape: (value: string) => value.replace(/["\\]/g, "\\$&") },
    crypto: { randomUUID },
    structuredClone,
    queueMicrotask,
    requestAnimationFrame: (cb: () => void) => cb(),
    setTimeout: (cb: () => void) => { const id = nextTimerId++; timers.set(id, cb); return id; },
    clearTimeout: (id: number) => { timers.delete(id); },
    molisWorkRequest,
    format: { date: (iso: string) => iso },
    say: { text: (ref: { key?: string } | string) => typeof ref === "string" ? ref : ref.key ?? "" },
  });
  Object.assign(win, { molisWorkRequest, document: doc });

  vm.runInContext(pageTextScriptForPacks("zh", chinesePagePacks("workflows")), context);
  const mount = vm.runInContext(pageClientScript("workflows"), context) as (host: unknown) => void;

  const host = {
    pluginId: WORKFLOWS_PLUGIN_ID,
    root,
    route: (suffix: string) => suffix,
    pluginRoute: (suffix: string) => suffix,
    readRefusal: () => null,
    bindDirectoryPage: () => {},
    recordSelected: () => {},
    onRefresh: () => () => {},
    showToast: (text: string) => { toasts.push(text); },
    openItem: () => {},
    openBeside: () => {},
    sendCard: async () => ({ status: "cancelled" }),
    grantCard: async () => ({ status: "cancelled" }),
    returns: { arrived: async () => null },
    reviews: { show: async () => {} },
    invokeAction: async () => ({}),
    actionAvailability: async () => ({ available: false }),
    scope: {
      signal: scopeController.signal,
      own(stop: () => void) { cleanups.push(stop); },
    },
  };

  mount(host);
  return {
    root,
    calls,
    toasts,
    timers,
    abortScope: () => { scopeController.abort(); for (const stop of cleanups.splice(0)) stop(); },
    fireAllTimers: () => { for (const [id, cb] of [...timers]) { timers.delete(id); cb(); } },
    contextAttr: () => JSON.parse(root.getAttribute("data-assistant-context") ?? "{}") as { unsaved?: boolean; object?: { id?: string } },
  };
}

function fixtureWorkflow(id: string, title: string, revision = 1): Workflow {
  const steps: WorkflowStep[] = [
    { step_id: "step-1", type: "ability", title: "Step One", group: "Desk", action: { capability_id: "desk.one", provider_id: "desk" }, input: {} },
    { step_id: "step-2", type: "ability", title: "Step Two", group: "Desk", action: { capability_id: "desk.two", provider_id: "desk" }, input: {} },
  ];
  return { workflow_id: id, title, steps, revision, created_at: "2026-12-30T00:00:00.000Z", updated_at: "2026-12-30T00:00:00.000Z" };
}

function editTitleAndBlur(root: MiniElement, nextTitle: string): void {
  const titleEl = root.querySelector("[data-wf-title]");
  assert.ok(titleEl, "title element must be rendered");
  titleEl.textContent = nextTitle;
  titleEl.dispatchEvent({ type: "input" });
  titleEl.dispatchEvent({ type: "focusout" });
}

test("P1-22: stored() drains concurrent E2 edit + readback before start() and never runs with stale revision or skipped gaps", async t => {
  const state = { flow: fixtureWorkflow("wf-1", "Initial", 1), gaps: {} as Record<string, string[]> };
  const postGates: Array<Deferred<Workflow>> = [];
  const readGates: Array<Deferred<{ workflow: Workflow; gaps: Record<string, string[]>; auto: null; ai_available: boolean }>> = [];
  let holdPosts = false, holdReads = false;
  let runPosts = 0;

  const h = mountWorkflowsClientHarness(t, async call => {
    if (call.method === "GET" && call.path.startsWith("?page_size=")) return { items: [{ ...state.flow, run_count: 0, last_run: null }], next_cursor: null };
    if (call.method === "GET" && call.path.startsWith("/abilities")) return { items: [], objects: [], roles: null, next_cursor: null };
    if (call.method === "GET" && call.path.startsWith("/judgments")) return { items: [], next_cursor: null };
    if (call.method === "GET" && call.path.startsWith("/wf-1/runs")) return { items: [], next_cursor: null, total: 0 };
    if (call.method === "GET" && call.path === "/wf-1") {
      if (holdReads) { const gate = deferred<{ workflow: Workflow; gaps: Record<string, string[]>; auto: null; ai_available: boolean }>(); readGates.push(gate); return await gate.promise; }
      return { workflow: state.flow, gaps: state.gaps, auto: null, ai_available: true };
    }
    if (call.method === "POST" && call.path === "/wf-1") {
      const next: Workflow = {
        ...state.flow,
        ...(call.body?.title !== undefined ? { title: String(call.body.title) } : {}),
        ...(call.body?.steps !== undefined ? { steps: call.body.steps as WorkflowStep[] } : {}),
        revision: state.flow.revision + 1,
      };
      if (holdPosts) {
        const gate = deferred<Workflow>();
        postGates.push(gate);
        const saved = await gate.promise;
        state.flow = saved;
        return { workflow: saved };
      }
      state.flow = next;
      return { workflow: next };
    }
    if (call.method === "POST" && call.path === "/wf-1/runs") {
      runPosts++;
      const run: RunView = {
        run: { run_id: `run-${runPosts}`, workflow_id: "wf-1", title: state.flow.title, state: "done", definition: state.flow.steps, steps: [], created_at: "2026-12-30T00:00:01.000Z", updated_at: "2026-12-30T00:00:01.000Z" },
        steps: [], imported: false, items: {},
      };
      return run;
    }
    throw new Error(`unexpected ${call.method} ${call.path}`);
  });

  await flushTurns();
  h.root.querySelector('[data-wf-open="wf-1"]')?.click();
  await flushTurns();

  // Hold POSTs and GET readbacks. Trigger E1 (title edit), then while E1 is in flight trigger E2 (step move clears ui.gaps = {}), then press Start.
  holdPosts = true;
  holdReads = true;
  editTitleAndBlur(h.root, "Edit E1");
  await flushTurns();
  assert.equal(postGates.length, 1, "E1 POST is in flight");

  // E2 arrives via Alt+ArrowDown on step-1 (calls change() -> sets ui.gaps = {} and queues E2 save while E1 is still in flight).
  const step1 = h.root.querySelector('[data-wf-step="step-1"]') as WorkflowsElement | null;
  assert.ok(step1);
  step1.dispatchEvent({ type: "keydown", key: "ArrowDown", altKey: true });
  await flushTurns();

  h.root.querySelector('[data-wf="start"]')?.click();
  await flushTurns();
  assert.equal(runPosts, 0, "start() must wait while E1 and E2 are still in flight");

  // Resolve E1 POST -> E2 POST starts next; still zero runs!
  postGates[0]!.resolve({ ...state.flow, title: "Edit E1", revision: 2 });
  await flushTurns();
  assert.equal(postGates.length, 2, "E2 POST starts after E1 POST");
  assert.equal(runPosts, 0, "start() must NOT fire after E1 resolves while E2 is pending");

  // Resolve E2 POST -> E2 GET readback starts; still zero runs!
  const swappedSteps = [state.flow.steps[1]!, state.flow.steps[0]!];
  postGates[1]!.resolve({ ...state.flow, title: "Edit E1", steps: swappedSteps, revision: 3 });
  await flushTurns();
  assert.equal(readGates.length, 1, "E2 GET readback is now in flight");
  assert.equal(runPosts, 0, "start() must NOT fire before E2 GET readback completes");

  // E2 readback reports a real gap -> nothingMissing() MUST block start() (zero runs!).
  state.gaps = { "step-2": ["missing required field"] };
  readGates[0]!.resolve({ workflow: state.flow, gaps: state.gaps, auto: null, ai_available: true });
  await flushTurns();
  assert.equal(runPosts, 0, "start() must respect E2's refreshed gaps and refuse to run");

  // Fix gaps and run again -> once save + readback settle with empty gaps, start() posts /runs with latest revision.
  holdPosts = false;
  holdReads = false;
  state.gaps = {};
  editTitleAndBlur(h.root, "Edit E3 Ready");
  await flushTurns();
  h.root.querySelector('[data-wf="start"]')?.click();
  await flushTurns();
  assert.equal(runPosts, 1, "start() runs once all saves and readbacks succeed with empty gaps");
  assert.equal(state.flow.title, "Edit E3 Ready");
});

test("P1-22: non-unload AbortError and GET readback failure mark unsaved and block start(); switching workflow during stored() aborts run", async t => {
  const flows = new Map<string, Workflow>([
    ["wf-1", fixtureWorkflow("wf-1", "One", 1)],
    ["wf-2", fixtureWorkflow("wf-2", "Two", 1)],
  ]);
  let postMode: "ok" | "abort" | "hold" = "ok";
  let getMode: "ok" | "fail-500" | "gaps" = "ok";
  let postCount = 0, runPosts = 0;
  const gates: { post: Deferred<Workflow> | null } = { post: null };

  const h = mountWorkflowsClientHarness(t, async call => {
    if (call.method === "GET" && call.path.startsWith("?page_size=")) {
      return { items: [...flows.values()].map(f => ({ ...f, run_count: 0, last_run: null })), next_cursor: null };
    }
    if (call.method === "GET" && call.path.startsWith("/abilities")) return { items: [], objects: [], roles: null, next_cursor: null };
    if (call.method === "GET" && call.path.startsWith("/judgments")) return { items: [], next_cursor: null };
    if (call.method === "GET" && /^\/wf-[12]\/runs/.test(call.path)) return { items: [], next_cursor: null, total: 0 };
    if (call.method === "GET" && /^\/wf-[12]$/.test(call.path)) {
      const id = call.path.slice(1);
      if (id === "wf-1" && getMode === "fail-500") throw makeHttpError(500, "Readback failed");
      return { workflow: flows.get(id)!, gaps: id === "wf-1" && getMode === "gaps" ? { "step-1": ["missing"] } : {}, auto: null, ai_available: true };
    }
    if (call.method === "POST" && call.path === "/wf-1") {
      postCount++;
      if (postMode === "abort") throw new DOMException("Request timed out", "AbortError");
      const current = flows.get("wf-1")!;
      const next: Workflow = { ...current, ...(call.body?.title !== undefined ? { title: String(call.body.title) } : {}), revision: current.revision + 1 };
      if (postMode === "hold") {
        gates.post = deferred<Workflow>();
        const saved = await gates.post.promise;
        flows.set("wf-1", saved);
        return { workflow: saved };
      }
      flows.set("wf-1", next);
      return { workflow: next };
    }
    if (call.method === "POST" && /^\/wf-[12]\/runs$/.test(call.path)) { runPosts++; throw new Error("should not run"); }
    throw new Error(`unexpected ${call.method} ${call.path}`);
  });

  await flushTurns();
  h.root.querySelector('[data-wf-open="wf-1"]')?.click();
  await flushTurns();

  // 1. Non-unload AbortError during POST marks workflow unsaved and blocks start().
  postMode = "abort";
  editTitleAndBlur(h.root, "Aborted Save");
  await flushTurns();
  assert.ok(h.root.querySelector("[data-wf-unsaved]"), "non-unload AbortError must show unsaved banner");
  assert.equal(h.contextAttr().unsaved, true, "assistant context marks unsaved on non-unload AbortError");
  h.root.querySelector('[data-wf="start"]')?.click();
  await flushTurns();
  assert.equal(runPosts, 0, "start() must not run after non-unload AbortError");

  // 2. POST succeeds, then GET /:id readback fails with 500 -> marks unsaved, retries GET without re-POSTing, blocks start().
  postMode = "ok";
  getMode = "fail-500";
  const postsBeforeReadbackTest = postCount;
  h.root.querySelector('[data-wf="save-again"]')?.click();
  await flushTurns();
  assert.equal(postCount, postsBeforeReadbackTest + 1, "POST ran once for the pending patch");
  assert.ok(h.root.querySelector("[data-wf-unsaved]"), "GET readback failure must show unsaved banner");
  h.root.querySelector('[data-wf="start"]')?.click();
  await flushTurns();
  assert.equal(postCount, postsBeforeReadbackTest + 1, "retrying readback failure must NOT send a duplicate POST");
  assert.equal(runPosts, 0, "start() must NEVER run with unverified gaps when GET readback failed");

  // Recover GET readback with gaps -> banner clears, gaps are restored and still block start().
  getMode = "gaps";
  h.root.querySelector('[data-wf="save-again"]')?.click();
  await flushTurns();
  assert.equal(h.root.querySelector("[data-wf-unsaved]"), null, "banner clears once readback succeeds");
  h.root.querySelector('[data-wf="start"]')?.click();
  await flushTurns();
  assert.equal(runPosts, 0, "restored gaps still block start()");

  // 3. Switching workflow while stored() is awaiting save returns false and never posts /runs.
  getMode = "ok";
  postMode = "hold";
  editTitleAndBlur(h.root, "Pending Before Switch");
  await flushTurns();
  h.root.querySelector('[data-wf="start"]')?.click();
  await flushTurns();
  h.root.querySelector('[data-wf-open="wf-2"]')?.click();
  await flushTurns();
  assert.ok(gates.post);
  gates.post.resolve({ ...flows.get("wf-1")!, title: "Pending Before Switch", revision: flows.get("wf-1")!.revision + 1 });
  await flushTurns();
  assert.equal(runPosts, 0, "switching workflows while stored() is waiting must never post /runs");
  assert.equal(h.contextAttr().object?.id, "wf-2");
});

test("P2-9①: useStored() cancels pending debounce timer, ignores double-click, and prevents late in-flight save failure from resurrecting edits", async t => {
  const state = { flow: fixtureWorkflow("wf-1", "Stored Title", 1) };
  let postBehavior: "refuse-400" | "hold-then-refuse" = "refuse-400";
  let holdNextGet = false;
  let postCount = 0, getCount = 0;
  const gates: {
    post: Deferred<never> | null;
    get: Deferred<{ workflow: Workflow; gaps: Record<string, string[]>; auto: null; ai_available: boolean }> | null;
  } = { post: null, get: null };

  const h = mountWorkflowsClientHarness(t, async call => {
    if (call.method === "GET" && call.path.startsWith("?page_size=")) return { items: [{ ...state.flow, run_count: 0, last_run: null }], next_cursor: null };
    if (call.method === "GET" && call.path.startsWith("/abilities")) return { items: [], objects: [], roles: null, next_cursor: null };
    if (call.method === "GET" && call.path.startsWith("/judgments")) return { items: [], next_cursor: null };
    if (call.method === "GET" && call.path.startsWith("/wf-1/runs")) return { items: [], next_cursor: null, total: 0 };
    if (call.method === "GET" && call.path === "/wf-1") {
      getCount++;
      if (holdNextGet) {
        holdNextGet = false;
        gates.get = deferred();
        return await gates.get.promise;
      }
      return { workflow: state.flow, gaps: {}, auto: null, ai_available: true };
    }
    if (call.method === "POST" && call.path === "/wf-1") {
      postCount++;
      if (postBehavior === "hold-then-refuse") {
        gates.post = deferred<never>();
        return await gates.post.promise;
      }
      throw makeHttpError(400, "Title rejected");
    }
    throw new Error(`unexpected ${call.method} ${call.path}`);
  });

  await flushTurns();
  h.root.querySelector('[data-wf-open="wf-1"]')?.click();
  await flushTurns();

  // Trigger a 400 refused save so [data-wf="use-stored"] appears.
  editTitleAndBlur(h.root, "Refused Title");
  await flushTurns();
  assert.ok(h.root.querySelector('[data-wf="use-stored"]'), "400 refusal renders use-stored button");

  // (a) Type more without blur so page.typed debounce timer is armed, then click use-stored -> timer is cancelled and ZERO POST is sent!
  const titleEl = h.root.querySelector("[data-wf-title]")!;
  titleEl.textContent = "Discarded Draft";
  titleEl.dispatchEvent({ type: "input" });
  assert.equal(h.timers.size, 1, "debounce timer is armed before useStored");
  const postsBeforeUseStored = postCount;
  h.root.querySelector('[data-wf="use-stored"]')?.click();
  await flushTurns();
  h.fireAllTimers();
  await flushTurns();
  assert.equal(postCount, postsBeforeUseStored, "useStored() must cancel page.typed without submitting the discarded draft");
  assert.equal(h.root.querySelector("[data-wf-title]")?.textContent, "Stored Title");
  assert.equal(h.root.querySelector("[data-wf-unsaved]"), null);

  // (b) Double-clicking use-stored does not throw TypeError or trigger duplicate GETs.
  editTitleAndBlur(h.root, "Refused Twice");
  await flushTurns();
  holdNextGet = true;
  const getsBeforeDoubleClick = getCount;
  const useStoredBtn = h.root.querySelector('[data-wf="use-stored"]')!;
  useStoredBtn.click();
  useStoredBtn.click();
  await flushTurns();
  assert.equal(getCount, getsBeforeDoubleClick + 1, "second click on use-stored is a safe no-op");
  assert.ok(gates.get);
  gates.get.resolve({ workflow: state.flow, gaps: {}, auto: null, ai_available: true });
  await flushTurns();
  assert.equal(h.toasts.length, 0, "no TypeError failure toast on double-click");

  // (c) Late failure of an in-flight save retry after useStored() must NOT resurrect page.held or unsaved banner.
  editTitleAndBlur(h.root, "Refused In-Flight");
  await flushTurns();
  postBehavior = "hold-then-refuse";
  h.root.querySelector('[data-wf="save-again"]')?.click();
  await flushTurns();
  assert.ok(gates.post, "save retry POST is in flight");
  h.root.querySelector('[data-wf="use-stored"]')?.click();
  await flushTurns();
  gates.post.reject(makeHttpError(400, "Stale refusal"));
  await flushTurns();
  assert.equal(h.root.querySelector("[data-wf-unsaved]"), null, "stale in-flight failure must not resurrect unsaved banner");
  assert.equal(h.contextAttr().unsaved, undefined, "stale in-flight failure must not resurrect unsaved context");
  assert.equal(h.root.querySelector("[data-wf-title]")?.textContent, "Stored Title");
});
