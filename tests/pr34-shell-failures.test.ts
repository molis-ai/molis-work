import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import type { AcceptanceDecideRequest, AcceptanceReadRequest } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { ACCEPTANCE_SCHEMA_SQL, openAcceptance } from "@molis-ai/molis-work-module-acceptance";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createUiFailureView } from "@molis-ai/molis-work-ui-host";
import { MiniElement, parseMiniHtml } from "./fixtures/mini-element.js";
import { pageTextForPacks, pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserBundle, browserModule } from "./fixtures/workbench-browser-module.js";

const pack = shippedPagePack("workbench", "en");
const words = pageTextForPacks("en", [pack]);
const readText: typeof words = (key, args) => {
  assert.ok(Object.hasOwn(pack.messages, key), `missing locale key: ${key}`);
  return words(key, args);
};
const route = (path: string) => "/projects/p1" + path;
const diagnostic = (node: MiniElement) => node.querySelector("[data-molis-call-id]")?.dataset.molisCallId;

// MiniElement bubbles through its ancestors. Include the document for the shell's
// delegated handlers and carry the detail of native CustomEvents across the VM.
class ShellDocument extends MiniElement {
  readonly documentElement = this.createElement("html");
  readonly head = this.createElement("head");
  readonly body = this.createElement("body");
  activeElement = this.body;
  constructor(html = "") {
    super("#document");
    this.append(this.documentElement);
    this.documentElement.append(this.head, this.body);
    this.body.innerHTML = html;
  }
  createElement(tag: string) { return new ShellElement(tag, this); }
  createDocumentFragment() { return this.createElement("#fragment"); }
  hasFocus() { return true; }
  getElementById(id: string) { return this.querySelector("#" + id); }
  override dispatchEvent(event: Parameters<MiniElement["dispatchEvent"]>[0] | CustomEvent) {
    return super.dispatchEvent(event instanceof CustomEvent ? { type: event.type, detail: event.detail } : event);
  }
}

class ShellElement extends MiniElement {
  readonly nodeType = 1;
  readonly content?: ShellElement;
  selectionStart = 0;
  selectionEnd = 0;
  setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
  elements: Record<string, unknown> = {};
  onload?: () => void;
  constructor(tag: string, readonly ownerDocument: ShellDocument) {
    super(tag);
    if (this.tagName === "TEMPLATE") this.content = ownerDocument.createDocumentFragment();
    Object.assign(this.style, {
      setProperty: (key: string, value: string) => { this.style[key] = value; },
      getPropertyValue: (key: string) => this.style[key] ?? "",
      removeProperty: (key: string) => { delete this.style[key]; },
    });
  }
  cloneNode(deep = false) {
    const copy = this.ownerDocument.createElement(this.tagName);
    for (const [key, value] of this.attrs) copy.setAttribute(key, value);
    if (deep) copy.innerHTML = this.innerHTML;
    return copy;
  }
  get firstElementChild() { return this.children[0] ?? null; }
  override get innerHTML() { return this.content?.innerHTML ?? super.innerHTML; }
  override set innerHTML(html: string) {
    const parsed = parseMiniHtml(html, tag => this.ownerDocument.createElement(tag));
    (this.content ?? this).replaceChildren(...parsed.childNodes);
  }
  override querySelector(selector: string) { return super.querySelector(selector) as ShellElement | null; }
  override focus() { this.ownerDocument.activeElement = this; }
}

class FakeStorage {
  private readonly data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

function makeRealm(
  document: ShellDocument,
  requestImpl: (url: string, init?: Record<string, unknown>) => Promise<unknown>,
  extra: Record<string, unknown> = {},
) {
  const failureView = createUiFailureView({
    createElement: (tag) => document.createElement(tag),
    copy: async () => {},
    readText,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  const molisWorkRequest = Object.assign(requestImpl, {
    text: failureView.text,
    show: failureView.show,
    toast: failureView.toast,
    headers: () => ({}),
    token: () => "tok",
  });
  const events = new EventTarget();
  const location = Object.assign(new URL("http://127.0.0.1:4173/projects/p1/"), {
    assign(next: string) { location.href = next; },
  });
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const realm = {
    document,
    t: { text: readText },
    listArg,
    molisWorkRequest,
    molisWorkControlHeaders: () => ({}),
    CustomEvent,
    Event,
    Element: ShellElement,
    HTMLElement: ShellElement,
    DOMException,
    AbortController,
    AbortSignal,
    URL,
    URLSearchParams,
    Response,
    Headers,
    Error,
    TypeError,
    Uint8Array,
    btoa,
    atob,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "\\$&") },
    ResizeObserver: Observer,
    MutationObserver: Observer,
    IntersectionObserver: Observer,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    performance: { getEntriesByType: () => [], now: () => 0 },
    history: { state: null, replaceState() {}, pushState() {} },
    innerWidth: 1280,
    innerHeight: 800,
    navigator: { platform: "MacIntel", userAgent: "Mac", clipboard: { writeText: async () => {} } },
    localStorage: new FakeStorage(),
    sessionStorage: new FakeStorage(),
    location,
    setTimeout: (cb: () => void, ms?: number) => {
      const id = setTimeout(cb, ms);
      id.unref?.();
      return id;
    },
    clearTimeout,
    setInterval: (cb: () => void, ms?: number) => {
      const id = setInterval(cb, ms);
      id.unref?.();
      return id;
    },
    clearInterval,
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    console,
    Promise,
    ...extra,
  };
  return Object.assign(realm, { globalThis: realm, window: realm });
}

test("returning one item keeps the note through accepting another and seeing a new delivery", async t => {
  const db = openSqliteConnection(":memory:");
  t.after(() => db.close());
  db.exec("CREATE TABLE project_root(project_id TEXT PRIMARY KEY); INSERT INTO project_root VALUES ('p1')");
  db.exec(ACCEPTANCE_SCHEMA_SQL);
  const service = openAcceptance(db, "p1"), person = { project_id: "p1", actor_id: "me", person: true, session: null };
  const subject = { provider_id: "events", subject: { kind: "task", id: "venue" } };
  const ports = { artifactReadable: async () => false, checkRun: async () => "none" as const, stopped: () => false };
  service.set(person, { subject, requirements: [
    { id: "map", statement: "Mark the entrances", requires_person: true },
    { id: "hours", statement: "Include the opening hours", requires_person: true },
  ] });
  await service.deliver(person, { subject, version: "map-1" }, ports);
  const document = new ShellDocument(), sent: AcceptanceDecideRequest[] = [];
  document.body.innerHTML = "<section data-acceptance-column></section>";
  const column = document.querySelector("[data-acceptance-column]")!;
  const reads: (string | null)[] = [];
  const realm = makeRealm(document, async (url, init) => {
    if (url === "/api/acceptance/read") {
      const result = service.read(person, init!.body as AcceptanceReadRequest);
      reads.push(result.views[0]!.version);
      return result;
    }
    assert.equal(url, "/api/acceptance/decide");
    const decision = init!.body as AcceptanceDecideRequest;
    sent.push(structuredClone(decision));
    return service.decide(person, decision);
  }, { queueMicrotask });
  const script = pageTextScriptForPacks("en", [pack]);
  const { installAcceptance } = runInNewContext(script + "\n" + browserBundle("browser/work-acceptance"), realm);
  const review = installAcceptance((path: string) => path, realm.molisWorkRequest, () => {});
  const card = review.overview(document.createElement("div"), () => [subject]);
  document.dispatchEvent(new CustomEvent("molis:acceptance-review-requested", { detail: { subject } }));
  await flush();
  column.querySelector("[data-acceptance-return]")!.click();
  const note = "Keep the north gate\nAdd the west gate";
  column.querySelector("textarea")!.value = note;
  column.querySelector("[data-acceptance-accept]")!.click();
  await flush();
  assert.deepEqual(sent.shift(), { subject, version: "map-1", accepts: [{ id: "hours", version: 1 }], returns: [] });
  assert.equal(service.read(person, { subjects: [subject] }).views[0]!.requirements.find(item => item.id === "hours")?.person, "accepted");
  assert.equal(column.querySelector("textarea")?.value, note);
  await service.deliver(person, { subject, version: "map-2", touches: ["map"] }, ports);
  card.update();
  await flush();
  assert.deepEqual(reads, ["map-1", "map-2"]);
  assert.ok(column.querySelector(".work-reqs-version")!.textContent.includes("map-1"));
  column.querySelector("[data-acceptance-note-send]")!.click();
  await flush();
  assert.deepEqual(sent, [{ subject, version: "map-1", accepts: [], returns: [{ id: "map", version: 1, note }] }]);
  const read = () => service.read(person, { subjects: [subject] }).views[0]!.requirements[0]!;
  assert.equal(read().person, "pending");
  assert.ok(column.querySelector("[role=alert]")?.textContent);
  assert.ok(column.querySelector(".work-reqs-version")!.textContent.includes("map-2"));
  assert.equal(column.querySelector("textarea")!.value, note);
  column.querySelector("[data-acceptance-note-send]")!.click();
  await flush();
  assert.deepEqual(sent.map(item => item.version), ["map-1", "map-2"]);
  assert.equal(read().decision?.note, note);
});

test("package-install maps plugin.upgrade_required to live keys and preserves callId via molisWorkRequest.show", async () => {
  const document = new ShellDocument();
  const surface = document.createElement("div");
  document.body.append(surface);
  let failure: Error;
  let trial = false;
  const realm = makeRealm(document, async (_url, init) => {
    if (trial && (init?.body as { operation: string }).operation === "trial")
      return { name: "Expenses", target: { installation_generation: "one" } };
    throw failure;
  });
  const mod = browserModule("plugin-frame/package-install", realm) as {
    pagePackageInstall: (
      port: { postMessage(msg: Record<string, unknown>): void },
      scope: { alive: boolean; visible: boolean; own(fn: () => void): void },
      sheets: typeof areas,
      pageId: string,
      route: (path: string) => string,
      translate: typeof readText,
      owner: () => string,
      open: (surface: string) => void,
      settings: () => void,
    ) => (msg: Record<string, unknown>) => void;
  };
  const areas = {
    open(opts: { mount(el: ShellElement): void }) {
      const area = {
        surface,
        redraw(html: string) {
          surface.innerHTML = html;
        },
        close() {},
        gate: () => null,
        layout() {},
      };
      queueMicrotask(() => opts.mount(surface));
      return area;
    },
  };
  const send = mod.pagePackageInstall(
    { postMessage() {} },
    { alive: true, visible: true, own() {} },
    areas,
    "page-1",
    (path) => path,
    readText,
    () => "Demo",
    () => {},
    () => {},
  );
  assert.equal(pack.messages["common.package-install.version-refused"], undefined);

  for (const [index, { error, key, callId }] of [
    {
      error: Object.assign(new Error("raw server detail"), { code: "plugin.upgrade_required", callId: "call-upgrade-123456789" }),
      key: "workbench.installed.error.confirm-upgrade",
      callId: "call-upgrade-123456789",
    },
    {
      error: Object.assign(new Error("same package detail"), {
        code: "plugin.upgrade_required",
        callId: "call-same-987654321",
        body: { text_key: "workbench.installed.error.same-package" },
      }),
      key: "workbench.installed.error.same-package",
      callId: "call-same-987654321",
    },
    {
      error: Object.assign(new Error("no id detail"), { code: "plugin.package_invalid" }),
      key: "common.package-install.package-invalid",
    },
  ].entries()) {
    failure = error;
    send({ type: "package-install-open", id: index + 1, target: { bundle: {} } });
    await flush();
    const result = surface.querySelector('.install-sheet__result[data-tone="bad"] > p')!;
    assert.ok(result.textContent.includes(readText(key)));
    assert.equal(diagnostic(result), callId);
  }

  const keep = "5f0c7a52-1f6b-4b0e-9a55-3f6d0f6a7c11", said = () => [surface.querySelector('.install-sheet__result[data-tone="bad"] > h3')!.textContent, surface.querySelector('.install-sheet__result[data-tone="bad"] > p')!.textContent];
  trial = true;
  failure = Object.assign(new Error("raw keep detail"), { code: "plugin.execution_failed" });
  send({ type: "package-install-open", id: 4, target: { keep } });
  await flush();
  surface.querySelector('[data-framed-control="keep"]')!.click();
  await flush();
  const notKept = readText("workbench.package-install-card.not-kept");
  assert.deepEqual(said(), [notKept, readText("workbench.package-install-card.still-on-trial")], "nothing was being installed, and what they try is as it was");
  trial = false;
  failure = Object.assign(new Error("raw read detail"), { code: "actions.unavailable" });
  send({ type: "package-install-open", id: 5, target: { keep } });
  await flush();
  assert.deepEqual(said(), [notKept, readText("common.error.unavailable")]);
});

test("pane-clones surfaces non-abort artifact fragment failure with callId and retry", async () => {
  const document = new ShellDocument();
  const panesEl = document.createElement("div");
  const pool = document.createElement("div");
  panesEl.innerHTML = `
    <div data-work-surface="artifacts" data-artifact-stage-shell>
      <div data-artifact-directory></div>
      <div hidden><div data-artifact-detail></div></div>
    </div>`;
  document.body.append(panesEl, pool);
  const surface = panesEl.querySelector("[data-work-surface]")!;
  const directory = surface.querySelector("[data-artifact-directory]")!;
  const detail = surface.querySelector("[data-artifact-detail]")!;

  let mode: "fail" | "abort" | "ok" = "fail";
  const realm = makeRealm(document, async () => {
    if (mode === "fail") {
      throw Object.assign(new Error("Artifacts offline"), { callId: "call-clone-11112222" });
    }
    if (mode === "abort") {
      throw new DOMException("Aborted", "AbortError");
    }
    return '<div data-artifact-directory><p>Loaded dir</p></div><div data-artifact-detail><div data-artifact-id="a1"></div></div>';
  });
  const mod = browserModule("shell/pane-clones", realm) as {
    createClones: (ws: Record<string, unknown>) => {
      loadArtifactClone: (node: ShellElement, path: string, refresh?: boolean) => Promise<boolean | undefined>;
    };
  };
  const clones = mod.createClones({
    panesEl,
    pool,
    plugins: { selectItem() {} },
    host: { route },
    removedPlugin: () => false,
    panes: {},
    ops: {},
    systemTabs: {},
    state: { panes: [] },
  });

  assert.equal(await clones.loadArtifactClone(surface, "/artifacts"), false);
  const alert = directory.querySelector('[role="alert"]');
  assert.ok(alert);
  assert.equal(diagnostic(alert), "call-clone-11112222");

  mode = "ok";
  const retryBtn = alert.children.find((el) => el.tagName === "BUTTON")!;
  assert.ok(retryBtn);
  retryBtn.click();
  await flush();
  assert.equal(directory.querySelector('[role="alert"]'), null);
  assert.equal(directory.textContent, "Loaded dir");
  assert.equal(detail.querySelector("[data-artifact-id]")?.dataset.artifactId, "a1");

  // Abort leaves no alert box.
  directory.replaceChildren();
  mode = "abort";
  assert.equal(await clones.loadArtifactClone(surface, "/artifacts/versions/v2", true), false);
  assert.equal(directory.querySelector('[role="alert"]'), null);
  assert.equal(detail.querySelector('[role="alert"]'), null);
  assert.equal(detail.querySelector("[data-artifact-id]")?.dataset.artifactId, "a1");

  // Embedded clone displays failure inside detail and hides directory.
  const hostWrap = document.createElement("div");
  hostWrap.setAttribute("data-plugin-embedded", "artifacts");
  hostWrap.append(surface);
  panesEl.append(hostWrap);
  mode = "fail";
  assert.equal(await clones.loadArtifactClone(surface, "/artifacts/versions/v3", true), false);
  assert.equal(directory.hidden, true);
  assert.equal(detail.parentElement!.hidden, false);
  assert.equal(diagnostic(detail), "call-clone-11112222");
});

const panesAndPool = `<div data-tab-panes></div><div data-surface-pool hidden></div>`;
const layoutKey = "molis-work-tab-workspace:p1";
const historyKey = "molis-work-tab-history:p1";

function mountTabs(saved?: { layout: unknown; history: string }) {
  const document = new ShellDocument(`<div data-tab-workspace>${panesAndPool}</div><div data-toast></div>`);
  const requests: PromiseWithResolvers<unknown>[] = [];
  const realm = makeRealm(document, async url => {
    if (!url.includes("/api/mainline/open")) return {};
    const request = Promise.withResolvers();
    requests.push(request);
    return request.promise;
  });
  const { localStorage: local, sessionStorage: session } = realm;
  if (saved) {
    local.setItem(layoutKey, JSON.stringify(saved.layout));
    session.setItem(historyKey, saved.history);
  }
  const mod = browserModule("shell/tab-workspace", realm) as {
    createTabWorkspace(host: Record<string, unknown>): {
      state(): { panes: { tabs: { id: string }[]; activeTabId?: string }[] };
      restore(): void;
      goHistory(delta: number): void;
    };
  };
  const workspace = mod.createTabWorkspace({
    prepareSurface() {},
    mountMaterialsClone: () => null,
    mountHomeClone: () => undefined,
    returned() {},
    discussionObjects: { ensure() {}, refresh() {} },
    showToast() {},
    route,
    translate: readText,
    getSurface: () => "home",
    setWorkSurface() {},
    setDirectory() {},
    setWorkspaceMode() {},
    setMobileView() {},
    getProjectId: () => "p1",
    openEntry() {},
  });
  const change = (item_id: string | null, source?: { kind: string; id: string }) =>
    document.dispatchEvent(new CustomEvent("molis-work:work-item-changed", { detail: { item_id, source } }));
  return { workspace, change, requests, local, session, toast: document.body.querySelector("[data-toast]")! };
}

test("tab-workspace openSource clears openingSource on failure or empty target and toasts callId", async () => {
  const { change, requests, local, toast } = mountTabs();
  const opening = (id: number) => JSON.parse(local.getItem(layoutKey + ":by-item")!)["item-" + id].openingSource;
  const open = (id: number) => {
    change("item-" + id, { kind: "doc", id: "d" + id });
    assert.equal(requests.length, 1);
    const request = requests.shift()!;
    assert.equal(opening(id), true);
    return request;
  };

  open(1).reject(Object.assign(new Error("Mainline down"), { callId: "call-open-src-555" }));
  await flush();
  assert.equal(opening(1), undefined);
  assert.equal(diagnostic(toast), "call-open-src-555");

  toast.textContent = "";
  toast.classList.remove("is-visible", "is-error");
  open(2).resolve({});
  await flush();
  assert.equal(opening(2), undefined);
  assert.equal(diagnostic(toast), undefined);
  assert.equal(toast.classList.contains("is-visible"), false);

  // The old failure must leave the new item in progress without a stale toast.
  const old = open(3);
  const current = open(4);
  old.reject(Object.assign(new Error("Old failure"), { callId: "call-stale-999" }));
  await flush();
  assert.equal(opening(4), true);
  assert.equal(diagnostic(toast), undefined);
  assert.equal(toast.classList.contains("is-visible"), false);
  current.resolve({});
  await flush();
  assert.equal(opening(4), undefined);

  open(5).reject(new DOMException("Cancelled", "AbortError"));
  await flush();
  assert.equal(opening(5), undefined);
  assert.equal(toast.classList.contains("is-visible"), false);
  assert.equal(requests.length, 0);
});

test("a saved layout from another version opens with its tabs, and the page keeps the session history; one without its panes starts empty", () => {
  const tabs = [
    { id: "list", plugin: "notes", kind: "plugin", title: "Notes" },
    { id: "t1", plugin: "notes", kind: "item", itemId: "b", title: "B" },
    { id: "t2", plugin: "notes", kind: "item", itemId: "a", title: "A" },
  ];
  const history = JSON.stringify({ p: { stack: ["t1", "t2"], index: 1 } });
  const open = (pane: object) => {
    const layout = {
      panes: [{ id: "p", groups: [], ...pane }],
      layout: { direction: "row", sizes: [1], tree: { paneId: "p" } },
      focusedPaneId: "p", exclusive: null, solo: null,
      side: { id: "side", blocks: [], recent: [], open: false, width: null },
      density: "compact",
    };
    const view = mountTabs({ layout, history });
    view.workspace.restore();
    return view;
  };

  const { change, workspace, local, session } = open({ tabs, activeTabId: "t2", viewPlugin: "notes", pinnedRow: 2 });
  change("travel");
  assert.equal(session.getItem(historyKey), history, "a matter has its own history");
  change(null);
  workspace.goHistory(-1);
  const panes = workspace.state().panes;
  assert.equal(panes[0]?.activeTabId, "t1", "Back still returns to the previous project tab");
  assert.equal(panes.flatMap(pane => pane.tabs.map(tab => tab.id)).join(), "list,t1,t2");
  assert.deepEqual(JSON.parse(session.getItem(historyKey)!), { p: { stack: ["t1", "t2"], index: 0 } });
  assert.equal("density" in JSON.parse(local.getItem(layoutKey)!), false, "the next save writes only what this version knows");
  workspace.goHistory(1);
  assert.equal(workspace.state().panes[0]?.activeTabId, "t2");

  const broken = open({ activeTabId: null, viewPlugin: null });
  assert.equal(broken.workspace.state().panes.flatMap(pane => pane.tabs).length, 0);
});

const market = `
  <div data-work-surface="market">
    <select data-market-project></select>
    <button data-market-project-trigger></button>
    <div data-market-project-popover></div>
    <span data-market-project-label></span>
    <div data-market-project-options></div>
    <template data-market-project-check></template>
    <div data-market-status></div>
    <button data-market-retry></button>
    <div data-plugin-events></div>
    <div class="plugin-market-body"></div>
  </div>
  <div data-toast></div>`;

test("plugin-workbench fetches artifact handler bytes via molisWorkRequest and refuses empty dispatch on failure", async () => {
  const document = new ShellDocument(`
    ${market}
    <div data-work-surface="artifacts">
      <div data-artifact-directory></div>
      <div data-artifact-detail>
        <div data-artifact-file-name="report.bin" data-artifact-file-url="/projects/p1/api/artifacts/file">
          <button data-artifact-file-open data-handler-mode="import" data-handler-surface="target-plugin"></button>
        </div>
      </div>
    </div>`);
  const openBtn = document.querySelector("[data-artifact-file-open]")!;
  const toast = document.querySelector("[data-toast]")!;
  let bareFetchCalls = 0;
  let reads = 0;
  let requestMode: "http-500" | "network" | "abort" | "ok";
  const dispatched: unknown[] = [];
  document.addEventListener("molis-work:open-file", (event) => dispatched.push(event.detail));

  const realm = makeRealm(
    document,
    async url => {
      if (url !== "/projects/p1/api/artifacts/file") return { updates: [] };
      reads++;
      if (requestMode === "http-500") {
        return new Response(JSON.stringify({ error: "Storage offline", code: "storage.down", call_id: "call-art-500" }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      if (requestMode === "network") {
        throw Object.assign(new Error("Network lost"), { callId: "call-art-net" });
      }
      if (requestMode === "abort") {
        throw new DOMException("Aborted", "AbortError");
      }
      return new Response(new Uint8Array([65, 66, 67]), { status: 200 });
    },
    {
      fetch: async () => {
        bareFetchCalls += 1;
        throw new Error("bare fetch must not be called");
      },
    },
  );
  const mod = browserModule("shell/plugin-workbench", realm) as { createPluginWorkbench: (host: Record<string, unknown>) => unknown };
  mod.createPluginWorkbench({
    route,
    translate: readText,
    projectId: "p1",
    setSurface() {},
    setMobileView() {},
    openTabItem() {},
    openPlugin() {},
    saveUiState() {},
    mountPluginClient() {},
    membership: { sync() {}, tracked() { return []; } },
    executors: () => null,
  });

  const open = async (mode: typeof requestMode) => {
    toast.textContent = "";
    toast.classList.remove("is-visible", "is-error");
    requestMode = mode;
    const before = reads;
    openBtn.click();
    await flush();
    assert.equal(reads, before + 1);
    assert.equal(bareFetchCalls, 0);
  };
  for (const [mode, id] of [["http-500", "call-art-500"], ["network", "call-art-net"], ["abort", undefined]] as const) {
    await open(mode);
    assert.equal(dispatched.length, 0);
    assert.equal(diagnostic(toast), id);
    assert.equal(toast.classList.contains("is-visible"), mode !== "abort");
  }

  await open("ok");
  assert.equal(dispatched.length, 1);
  const sent = dispatched[0] as { file: { content_base64: string; size_bytes: number }; mode: string; surfaceId: string };
  assert.equal(sent.mode, "import");
  assert.equal(sent.surfaceId, "target-plugin");
  assert.equal(sent.file.content_base64, "QUJD");
  assert.equal(sent.file.size_bytes, 3);
});

test("initialization surfaces repair size limit, repair callId, and sessions-open-scope rejections", async t => {
  const document = new ShellDocument(`
    <div data-workspace data-tab-workspace>
      ${panesAndPool}
      <div data-work-surface="broken-plugin" data-project-plugin-unavailable="workbench">
        <div>
          <form data-package-repair="project" data-installation='{"plugin_id":"broken-plugin"}'>
            <button type="submit"></button>
            <p role="status" hidden></p>
          </form>
        </div>
      </div>
    </div>
    <div data-directory-pane></div>
    <div data-tree-resizer></div>
    <div data-work-bar></div>
    ${market}
    <button data-sessions-open-scope="tools"></button>`);
  document.body.dataset.projectId = "p1";
  document.body.dataset.projectTitle = "Demo";
  const form = document.body.querySelector("[data-package-repair]")!;
  const submit = form.querySelector('button[type="submit"]')!;
  const note = form.querySelector('[role="status"]')!;
  const toast = document.querySelector("[data-toast]")!;
  const scopeBtn = document.querySelector("[data-sessions-open-scope]")!;

  let repairRequests = 0;
  const realm = makeRealm(
    document,
    async (url) => {
      if (url.includes("/api/plugin-trust/installed/repair")) {
        repairRequests += 1;
        throw Object.assign(new Error("Replaced"), { code: "plugin.install_replaced", callId: "call-repair-888" });
      }
      return {};
    },
    {
      molisOpenSessionsScope: async () => {
        throw Object.assign(new Error("Scope read failed"), { callId: "call-scope-777" });
      },
    },
  );
  const mod = browserModule("shell/initialization", realm) as { mountShell: (ui: Record<string, unknown>) => void };
  mod.mountShell({
    mountPluginClient: (el: ShellElement) =>
      el === document.body
        ? { alive: true, visible: true, signal: new AbortController().signal, own() {}, observe() {}, timeout: () => 0, clearTimeout() {} }
        : null,
    relay() {},
    renderFilePreview: () => "",
    interaction: () => () => {},
    receipts: () => ({}),
    toolbar: () => ({ hide() {}, show() {}, element: document.createElement("div") }),
    connectors() {},
    packs: [],
  });

  const repair = async (size: number) => {
    form.elements = { bundle: { files: [{ size, text: async () => '{"manifest":{}}' }] } };
    let prevented = false;
    form.dispatchEvent({ type: "submit", preventDefault: () => { prevented = true; } });
    assert.ok(prevented);
    await flush();
    assert.equal(note.hidden, false);
    assert.equal(submit.disabled, false);
  };
  await repair(64 * 1024 * 1024 + 1);
  assert.equal(repairRequests, 0);
  assert.equal(note.textContent, readText("workbench.plugin-cli.error.bundle-invalid", { limit: 64 }));

  await repair(100);
  assert.equal(repairRequests, 1);
  assert.ok(note.textContent.includes(readText("workbench.unavailable-plugin-stage.installation-changed")));
  assert.equal(diagnostic(note), "call-repair-888");

  // Uncaught rejection from molisOpenSessionsScope is caught and toasted with callId.
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.once("unhandledRejection", onUnhandled);
  t.after(() => { process.removeListener("unhandledRejection", onUnhandled); });
  scopeBtn.click();
  await flush();
  const script = document.head.querySelector("script");
  assert.ok(script?.onload);
  script.onload();
  await flush();
  assert.equal(unhandled.length, 0);
  assert.equal(diagnostic(toast), "call-scope-777");
});

test("side-tools files search keeps callId via molisWorkRequest.show alongside retry button", async () => {
  const document = new ShellDocument(`
    <div data-side-files-root>
      <div data-side-files-list></div>
      <input data-side-files-filter>
      <div data-side-files-browse></div>
      <div data-side-files-preview></div>
      <div data-side-files-body></div>
      <div data-side-files-title></div>
      <div data-side-files-meta></div>
      <div data-side-files-card></div>
      <div data-side-materials-tools></div>
      <div data-side-materials-held></div>
      <div data-side-materials-problem></div>
      <button data-side-files-action="open"></button>
      <button data-side-files-action="back"></button>
    </div>`);
  const timers: Array<() => void> = [];
  let searches = 0;
  let searchMode: "fail" | "empty" | "abort" = "fail";
  const realm = makeRealm(
    document,
    async (url) => {
      if (url.includes("/api/knowledge/search")) {
        searches++;
        if (searchMode === "fail") {
          throw Object.assign(new Error("Search unavailable"), { callId: "call-search-444" });
        }
        if (searchMode === "abort") {
          throw new DOMException("Aborted", "AbortError");
        }
        return { cards: [] };
      }
      return { sources: [], pages: {} };
    },
    {
      setTimeout: (cb: () => void) => {
        timers.push(cb);
        return timers.length;
      },
      clearTimeout: () => {},
    },
  );
  const mod = browserModule("side-tools/files/entry", realm) as { mountFiles: (host: Record<string, unknown>) => void };
  mod.mountFiles({
    readText,
    route,
    kit: {
      renderFilePreview: () => "",
      materialsReader: () => ({ open: async () => false, close() {}, say() {} }),
    },
  });

  const filter = document.querySelector("[data-side-files-filter]")!;
  const list = document.querySelector("[data-side-files-list]")!;
  const runSearch = async () => {
    const before = searches;
    timers.pop()!();
    await flush();
    assert.equal(searches, before + 1);
  };
  filter.value = "roadmap";
  filter.dispatchEvent({ type: "input" });
  await runSearch();

  const alert = list.querySelector('p[role="alert"]');
  assert.ok(alert);
  assert.equal(diagnostic(alert), "call-search-444");
  const retryBtn = alert.querySelector('[data-side-files-action="retry-search"]');
  assert.ok(retryBtn);

  // Abort during search does not render fake empty results.
  searchMode = "abort";
  retryBtn.click();
  await runSearch();
  assert.notEqual(list.textContent, readText("workbench.side-panel-files.nothing-found"));
  assert.equal(list.querySelector('[role="alert"]'), null);

  // Retry succeeding with empty list renders empty state without alert or stale callId.
  searchMode = "empty";
  filter.dispatchEvent({ type: "input" });
  await runSearch();
  assert.equal(list.querySelector('p[role="alert"]'), null);
  assert.equal(list.querySelector("[data-molis-call-id]"), null);
  assert.equal(list.textContent, readText("workbench.side-panel-files.nothing-found"));
});
