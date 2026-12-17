import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { UI_REQUEST_CLIENT_SCRIPT } from "@molis-ai/molis-work-ui-host";
import { pageText, pageTextScript } from "./fixtures/page-text.js";

class Part {
  readonly dataset: Record<string, string> = {};
  readonly attrs: Record<string, string> = {};
  readonly children: (Part | string)[] = [];
  readonly style = {};
  readonly classList = new Set<string>();
  readonly nodes = new Map<string, Part>();
  textContent = "";
  append(...children: (Part | string)[]) { this.children.push(...children); }
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  querySelector(key: string): Part {
    if (!this.nodes.has(key)) this.nodes.set(key, new Part());
    return this.nodes.get(key)!;
  }
  closest(selector: string) { return this.attrs[selector.slice(1, -1)] === undefined ? null : this; }
  contains() { return false; }
  matches() { return false; }
  addEventListener() {}
}

// Only the transport and document are fixtures. The page, the handoff, the reread and both halves of the request client run together.
const script = buildSync({ stdin: { resolveDir: process.cwd(), contents: `
  import { createPage } from "./plugins/native/workflows/src/browser/page.ts";
  import { resumeRun } from "./plugins/native/workflows/src/browser/handoff.ts";
  const page = createPage({ pluginRoute: path => path, route: path => path, scope: { signal } }, root);
  Object.assign(page.ui, { instance, stations, ai: true });
  globalThis.finished = resumeRun(page, 0);
` }, bundle: true, platform: "browser", write: false }).outputFiles[0]!.text;

async function handoff(recovery: "open_model_settings" | "check_result" | "abort") {
  const words = pageText("zh", "workflows");
  const stations = ["source", "destination"].map(plugin => ({ plugin, station_id: plugin, label: plugin, icon: "file-text", supported: true, receives: true }));
  const instance = {
    workflow_id: "flow", instance_id: "run", current: 0, status: "active", title: "交接", updated_at: "2026-01-01T00:00:00Z",
    chain: { stations, links: [{ kind: "ai", instructions: "整理" }] },
    steps: stations.map(({ plugin }) => ({ plugin, status: "waiting" })),
  };
  const requests: string[] = [];
  const root = new Part();
  let click: (event: { target: Part }) => void;
  const context = vm.createContext({
    root, instance, stations, Element: Part, signal: new AbortController().signal, crypto, URL,
    document: { documentElement: new Part(), createElement: () => new Part(), querySelector: () => null,
      addEventListener(type: string, listener: typeof click) { if (type === "click") click = listener; } },
    navigator: { platform: "" }, window: { matchMedia: () => ({ matches: true }) }, location: { origin: "https://example.org" },
    setTimeout() {}, clearTimeout() {},
    fetch: async (url: string, { method }: { method: string }) => {
      requests.push(method + " " + new URL(url).pathname);
      if (method === "GET") return Response.json({ instance, workflow_title: "流程", ai_available: false });
      if (recovery === "abort") throw new DOMException("Cancelled", "AbortError");
      const error = recovery === "check_result" ? words("common.request-client.we-can-t-tell-whether-finished-refresh-page") : words("workflows.ready.no-model");
      return Response.json({ error, message: "developer detail", call_id: "12345678-handoff", recovery }, { status: 409 });
    },
  });
  vm.runInContext(pageTextScript("zh", "workflows") + UI_REQUEST_CLIENT_SCRIPT + script, context);
  await context.finished;
  const toast = root.children.find((part): part is Part => part instanceof Part && part.dataset.failureToast !== undefined);
  return { toast, requests, words, click: (target: Part) => click({ target }) };
}

test("Workflows shows one recovery and the full call ID when the model disappears during an AI handoff", async () => {
  const { toast, requests, words } = await handoff("open_model_settings");
  assert.deepEqual(requests, ["POST /workflows/instances/run/continue", "GET /workflows/instances/run"]);
  assert.ok(toast);
  assert.ok(toast.classList.has("is-visible"));
  assert.equal(toast.textContent.trim(), words("workflows.ready.no-model"));
  const controls = toast.children.filter((part): part is Part => part instanceof Part);
  assert.equal(controls.length, 2);
  assert.equal(controls[0]!.attrs["data-molis-failure-step"], "open_model_settings");
  assert.equal(controls[0]!.attrs.href, "/settings/models");
  assert.equal(controls[0]!.textContent, words("common.recovery.open-model-settings"));
  assert.equal(controls[1]!.attrs["data-molis-call-id"], "12345678-handoff");
});

test("Workflows checks an unknown result on the same run without resending the handoff", async () => {
  const { toast, requests, words, click } = await handoff("check_result");
  assert.ok(toast);
  const controls = toast.children.filter((part): part is Part => part instanceof Part && !!part.attrs["data-molis-failure-step"]);
  assert.equal(controls.length, 1);
  assert.equal(controls[0]!.attrs["data-molis-failure-step"], "check_result");
  assert.equal(controls[0]!.textContent, words("common.recovery.check-result"));
  click(controls[0]!);
  assert.deepEqual(requests, ["POST /workflows/instances/run/continue", "GET /workflows/instances/run", "GET /workflows/instances/run"]);
});

test("Workflows leaves cancellation quiet", async () => {
  const { toast, requests } = await handoff("abort");
  assert.equal(toast, undefined);
  assert.deepEqual(requests, ["POST /workflows/instances/run/continue"]);
});

test("Workflows binds listeners to scope.signal, disconnects MutationObserver on scope.own, and escapes dynamic selectors", () => {
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        export { workflowsClient } from "./plugins/native/workflows/src/browser/client.ts";
        export { drawFlow } from "./plugins/native/workflows/src/browser/flow.ts";
      `,
    },
    bundle: true, platform: "browser", format: "iife", globalName: "wf", write: false,
  }).outputFiles[0]!.text;

  const listenerOptions: Array<{ target: string; type: string; signal?: AbortSignal; capture?: boolean }> = [];
  const queriedSelectors: string[] = [];
  let observerDisconnected = 0;

  class MockNode {
    dataset: Record<string, string> = {};
    attrs: Record<string, string> = {};
    hidden = true;
    innerHTML = "";
    textContent = "";
    value = "";
    open = false;
    focused = false;
    firstElementChild: MockNode | null = null;
    readonly children: MockNode[] = [];
    readonly listeners = new Map<string, Array<(event: unknown) => void>>();
    readonly nodes = new Map<string, MockNode>();
    readonly classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
    readonly style: Record<string, string> = {};
    readonly label: string;
    constructor(label: string) { this.label = label; }
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
    removeAttribute(k: string) { delete this.attrs[k]; }
    hasAttribute(k: string) { return k in this.attrs; }
    append(...items: MockNode[]) { this.children.push(...items); }
    replaceChildren(...items: MockNode[]) { this.children.length = 0; this.children.push(...items); }
    focus() { this.focused = true; }
    scrollIntoView() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
    matches() { return false; }
    contains() { return false; }
    closest() { return null; }
    querySelector(sel: string): MockNode {
      queriedSelectors.push(sel);
      if (!this.nodes.has(sel)) this.nodes.set(sel, new MockNode(sel));
      return this.nodes.get(sel)!;
    }
    querySelectorAll() { return []; }
    addEventListener(type: string, fn: (event: unknown) => void, opts?: boolean | { signal?: AbortSignal; capture?: boolean }) {
      const normalized = typeof opts === "object" && opts ? opts : { capture: Boolean(opts) };
      listenerOptions.push({ target: this.label, type, signal: normalized.signal, capture: normalized.capture });
      (this.listeners.get(type) ?? this.listeners.set(type, []).get(type)!).push(fn);
    }
  }

  class FakeMutationObserver {
    observe() {}
    disconnect() { observerDisconnected += 1; }
  }

  const controller = new AbortController();
  const cleanups: Array<() => void> = [];
  const root = new MockNode("root");
  const docListeners: Array<{ type: string; signal?: AbortSignal }> = [];
  const winListeners: Array<{ type: string; signal?: AbortSignal }> = [];
  const escapedCalls: string[] = [];
  const cssEscape = (value: string) => {
    escapedCalls.push(value);
    return value.replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
  };

  const context = vm.createContext({
    Element: MockNode,
    HTMLElement: MockNode,
    MutationObserver: FakeMutationObserver,
    CSS: { escape: cssEscape },
    crypto, URL,
    document: {
      documentElement: new MockNode("html"),
      body: new MockNode("body"),
      activeElement: null,
      createElement: () => new MockNode("el"),
      querySelector: () => null,
      addEventListener(type: string, _fn: unknown, opts?: { signal?: AbortSignal }) {
        docListeners.push({ type, signal: opts?.signal });
      },
    },
    window: {
      matchMedia: () => ({ matches: true }),
      addEventListener(type: string, _fn: unknown, opts?: { signal?: AbortSignal }) {
        winListeners.push({ type, signal: opts?.signal });
      },
    },
    navigator: { platform: "" },
    location: { origin: "https://example.org" },
    sessionStorage: { getItem: () => null, setItem() {} },
    setTimeout() { return 1; }, clearTimeout() {},
  });

  const wf = vm.runInContext(pageTextScript("zh", "workflows") + UI_REQUEST_CLIENT_SCRIPT + bundle + "\nwf", context) as {
    workflowsClient: (host: unknown) => void;
    drawFlow: (page: unknown) => void;
  };
  wf.workflowsClient({
    root,
    pluginId: "wf",
    route: (p: string) => p,
    pluginRoute: (p: string) => p,
    readRefusal: () => null,
    scope: { signal: controller.signal, own: (fn: () => void) => cleanups.push(fn) },
    onRefresh: () => () => {},
    view: { embed: () => ({ ready: Promise.resolve(), dispose() {} }) },
  });

  assert.equal(docListeners.some(l => l.type === "molis-work:model-ready" && l.signal === controller.signal), true,
    "document model-ready listener must use host.scope.signal");
  assert.equal(winListeners.some(l => l.type === "resize" && l.signal === controller.signal), true,
    "window resize listener must use host.scope.signal");
  assert.equal(listenerOptions.some(l => l.target === "root" && l.type === "scroll" && l.capture === true && l.signal === controller.signal), true,
    "root scroll listener must keep capture and use host.scope.signal");
  assert.equal(listenerOptions.some(l => l.target === "root" && l.type === "molis-work:select-item" && l.signal === controller.signal), true,
    "root select-item listener must use host.scope.signal");

  // Run scope.own cleanups and verify MutationObserver disconnects.
  for (const cleanup of cleanups) cleanup();
  assert.equal(observerDisconnected, 1, "scope.own cleanup must disconnect MutationObserver");

  // Trigger pop-events map-source change with special characters in field name -> CSS.escape applied.
  const pop = root.nodes.get("[data-wf-pop]")!;
  pop.dataset.mode = "step";
  const fieldName = 'arg"one]';
  const selectTarget = new MockNode("origin");
  selectTarget.dataset.wfMapSource = fieldName;
  selectTarget.value = "value";
  selectTarget.closest = ((sel: string) => sel === "[data-wf-map-source]" ? selectTarget : null) as never;
  // Trigger flow.ts patchChain focus restore with special characters in station_id -> CSS.escape applied.
  const chainEl = new MockNode("chain");
  const editorEl = new MockNode("editor");
  editorEl.dataset.id = "flow-1";
  editorEl.nodes.set("[data-wf-chain]", chainEl);
  const viewEl = new MockNode("view");
  viewEl.nodes.set(".wf-editor", editorEl);
  const specialStationId = 'st"1]';
  wf.drawFlow({
    root, view: viewEl, host: { pluginId: "wf" },
    edits: new Map(), pendingEdits: new Map(), focusNext: specialStationId,
    ui: {
      workflow: { workflow_id: "flow-1", title: "T", revision: 1, stations: [{ station_id: specialStationId, plugin: "todo" }], links: [] },
      stations: [{ plugin: "todo", label: "Todo", icon: "list", supported: true, receives: true }],
      instances: [], runsCursor: null, runsTotal: 0, openLink: null, openGap: null, returnTo: null, ai: false,
    },
  });
  assert.equal(escapedCalls.includes(specialStationId), true, "flow.ts must escape focusId with CSS.escape");
  assert.equal(queriedSelectors.includes(`[data-station-id="${cssEscape(specialStationId)}"]`), true);

  // Verify pop-events change handler escapes data-wf-map-source/value field name.
  queriedSelectors.length = 0;
  escapedCalls.length = 0;
  for (const fn of pop.listeners.get("change") ?? []) {
    try { fn({ target: selectTarget }); } catch { /* ui.stepDraft is null when mounted without opening step */ }
  }
  const pop2Root = new MockNode("pop2");
  const pop2 = pop2Root.querySelector("[data-wf-pop]");
  pop2.dataset.mode = "step";
  const popScript = buildSync({
    stdin: { resolveDir: process.cwd(), contents: 'export { wirePopover } from "./plugins/native/workflows/src/browser/pop-events.ts";' },
    bundle: true, platform: "browser", format: "iife", globalName: "pe", write: false,
  }).outputFiles[0]!.text;
  const pe = vm.runInContext(pageTextScript("zh", "workflows") + popScript + "\npe", context) as { wirePopover: (page: unknown) => void };
  pe.wirePopover({
    pop: pop2, root: pop2Root, host: { scope: { signal: controller.signal } },
    ui: { stepDraft: { ref: { capability_id: "c", provider_id: "p" }, title: "Step", mapping: {} }, actionSteps: [] },
  });
  for (const fn of pop2.listeners.get("change") ?? []) fn({ target: selectTarget });
  assert.equal(escapedCalls.includes(fieldName), true, "pop-events.ts must escape field name with CSS.escape");
  assert.equal(queriedSelectors.includes(`[data-wf-map-value="${cssEscape(fieldName)}"]`), true);
});
