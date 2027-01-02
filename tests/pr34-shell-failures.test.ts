import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import type { AcceptanceDecideRequest, AcceptanceReadRequest } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { ACCEPTANCE_SCHEMA_SQL, openAcceptance } from "@molis-ai/molis-work-module-acceptance";
import { openSqliteConnection } from "@molis-ai/molis-work-storage";
import { createUiFailureView, type UiViewElement } from "@molis-ai/molis-work-ui-host";
import { pageTextScriptForPacks, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserBundle, browserModule } from "./fixtures/workbench-browser-module.js";
import { FakeDocument, FakeElement, FakeEvent, type FakeListener } from "./fixtures/fake-page.js";

const enMessages = (
  JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/en.json", import.meta.url), "utf8")) as {
    messages: Record<string, string | { plural_arg: string; forms: Record<string, string> }>;
  }
).messages;

function makeText(valuesByKey = enMessages) {
  return (key: string, values?: Record<string, string | number>): string => {
    const entry = valuesByKey[key];
    assert.ok(entry !== undefined, `missing locale key: ${key}`);
    const template =
      typeof entry === "string"
        ? entry
        : (entry.forms[Number(values?.[entry.plural_arg]) === 1 ? "one" : "other"] ?? entry.forms.other ?? "");
    return template.replace(/\{([A-Za-z_]\w*)\}/g, (_match, name: string) => String(values?.[name] ?? ""));
  };
}

class FakeStorage {
  readonly data = new Map<string, string>();
  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

function makeRealm(
  document: FakeDocument,
  requestImpl: (url: string, init?: Record<string, unknown>) => Promise<unknown>,
  extra: Record<string, unknown> = {},
) {
  const readText = makeText();
  const failureView = createUiFailureView({
    createElement: (tag) => document.createElement(tag) as unknown as UiViewElement,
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
  const windowListeners = new Map<string, FakeListener[]>();
  const addEventListener = (type: string, listener: FakeListener) => {
    const list = windowListeners.get(type) ?? [];
    list.push(listener);
    windowListeners.set(type, list);
  };
  const removeEventListener = (type: string, listener: FakeListener) => {
    windowListeners.set(
      type,
      (windowListeners.get(type) ?? []).filter((fn) => fn !== listener),
    );
  };
  const location = {
    origin: "http://127.0.0.1:4173",
    href: "http://127.0.0.1:4173/projects/p1/",
    pathname: "/projects/p1/",
    search: "",
    hash: "",
    assign(next: string) {
      this.href = next;
    },
  };
  const realm: Record<string, unknown> = {
    document,
    t: { text: readText },
    listArg: (items: string[]) => items.join(", "),
    molisWorkRequest,
    molisWorkControlHeaders: () => ({}),
    CustomEvent: FakeEvent,
    Event: FakeEvent,
    Element: FakeElement,
    HTMLElement: FakeElement,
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
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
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
    addEventListener,
    removeEventListener,
    dispatchEvent: (event: FakeEvent) => {
      for (const fn of windowListeners.get(event.type) ?? []) fn(event);
      return true;
    },
    console,
    Promise,
    ...extra,
  };
  realm.globalThis = realm;
  realm.window = realm;
  return { realm, readText, molisWorkRequest, location };
}

const flush = async (turns = 6) => {
  for (let i = 0; i < turns; i += 1) await Promise.resolve();
};

test("review notes stay with each requirement through switching, accepting another and seeing a new delivery", async t => {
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
  const document = new FakeDocument(), sent: AcceptanceDecideRequest[] = [];
  document.body.innerHTML = "<section data-acceptance-column></section>";
  const column = document.querySelector("[data-acceptance-column]")!;
  const reads: (string | null)[] = [];
  const { realm, molisWorkRequest } = makeRealm(document, async (url, init) => {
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
  const words = pageTextScriptForPacks("en", [shippedPagePack("workbench", "en")]);
  const { installAcceptance } = runInNewContext(words + "\n" + browserBundle("browser/work-acceptance"), realm);
  const review = installAcceptance((path: string) => path, molisWorkRequest, () => {});
  const card = review.overview(document.createElement("div"), () => [subject]);
  document.dispatchEvent(new FakeEvent("molis:acceptance-review-requested", { detail: { subject } }));
  await settled();
  const reviewItem = (id: string) => {
    const row = '[data-requirement="' + id + '"] ';
    column.querySelector(row + "[data-acceptance-return]")!.click();
    return column.querySelector(row + "textarea")!;
  };
  const note = "Keep the north gate\nAdd the west gate";
  reviewItem("map").value = note;
  reviewItem("hours").value = "Add Saturday";
  assert.equal(reviewItem("map").value, note);
  assert.equal(reviewItem("hours").value, "Add Saturday");
  column.querySelector("[data-acceptance-cancel]")!.click();
  assert.equal(reviewItem("hours").value, "");
  reviewItem("map");
  column.querySelector("[data-acceptance-accept]")!.click();
  await settled();
  assert.deepEqual(sent.shift(), { subject, version: "map-1", accepts: [{ id: "hours", version: 1 }], returns: [] });
  assert.equal(service.read(person, { subjects: [subject] }).views[0]!.requirements.find(item => item.id === "hours")?.person, "accepted");
  assert.equal(column.querySelector("textarea")?.value, note);
  await service.deliver(person, { subject, version: "map-2", touches: ["map"] }, ports);
  card.update();
  await settled();
  assert.deepEqual(reads, ["map-1", "map-2"]);
  assert.ok(column.querySelector(".work-reqs-version")!.textContent.includes("map-1"));
  column.querySelector("[data-acceptance-note-send]")!.click();
  await settled();
  assert.deepEqual(sent, [{ subject, version: "map-1", accepts: [], returns: [{ id: "map", version: 1, note }] }]);
  const read = () => service.read(person, { subjects: [subject] }).views[0]!.requirements[0]!;
  assert.equal(read().person, "pending");
  assert.ok(column.querySelector("[role=alert]")?.textContent);
  assert.ok(column.querySelector(".work-reqs-version")!.textContent.includes("map-2"));
  assert.equal(column.querySelector("textarea")!.value, note);
  column.querySelector("[data-acceptance-note-send]")!.click();
  await settled();
  assert.deepEqual(sent.map(item => item.version), ["map-1", "map-2"]);
  assert.equal(read().decision?.note, note);
});

test("package-install maps plugin.upgrade_required to live keys and preserves callId via molisWorkRequest.show", async () => {
  const document = new FakeDocument();
  const surface = document.createElement("div");
  document.body.append(surface);
  const posted: Array<Record<string, unknown>> = [];
  const replies: Array<() => Promise<unknown>> = [
    async () => {
      throw Object.assign(new Error("raw server detail"), {
        code: "plugin.upgrade_required",
        callId: "call-upgrade-123456789",
      });
    },
    async () => {
      throw Object.assign(new Error("same package detail"), {
        code: "plugin.upgrade_required",
        callId: "call-same-987654321",
        body: { text_key: "workbench.installed.error.same-package" },
      });
    },
    async () => {
      throw Object.assign(new Error("no id detail"), { code: "plugin.package_invalid" });
    },
    // Keeping what they try: the sheet for it is read and the press fails; then the read fails.
    async () => ({ name: "Expenses", target: { installation_generation: "one" } }),
    async () => {
      throw Object.assign(new Error("raw keep detail"), { code: "plugin.execution_failed" });
    },
    async () => {
      throw Object.assign(new Error("raw read detail"), { code: "actions.unavailable" });
    },
  ];
  let idx = 0;
  const { realm, readText } = makeRealm(document, () => replies[idx++]!());
  const mod = browserModule("plugin-frame/package-install", realm) as {
    pagePackageInstall: (
      port: { postMessage(msg: Record<string, unknown>): void },
      scope: { alive: boolean; visible: boolean; own(fn: () => void): void },
      areas: { open(opts: { mount(el: FakeElement): void }): { surface: FakeElement; redraw(html: string): void; close(): void; gate(): null; layout(): void } },
      pageId: string,
      route: (path: string) => string,
      translate: typeof readText,
      owner: () => string,
      open: (surface: string) => void,
      settings: () => void,
    ) => (msg: Record<string, unknown>) => void;
  };
  const areas = {
    open(opts: { mount(el: FakeElement): void }) {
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
    { postMessage: (msg) => posted.push(msg) },
    { alive: true, visible: true, own() {} },
    areas,
    "page-1",
    (path) => path,
    readText,
    () => "Demo",
    () => {},
    () => {},
  );
  assert.equal(enMessages["common.package-install.version-refused"], undefined);

  send({ type: "package-install-open", id: 1, target: { bundle: {} } });
  await flush();
  const firstFailure = surface.querySelector('.install-sheet__result[data-tone="bad"] > p')!;
  assert.match(firstFailure.textContent, new RegExp(readText("workbench.installed.error.confirm-upgrade").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(firstFailure.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-upgrade-123456789");

  send({ type: "package-install-open", id: 2, target: { bundle: {} } });
  await flush();
  const secondFailure = surface.querySelector('.install-sheet__result[data-tone="bad"] > p')!;
  assert.match(secondFailure.textContent, new RegExp(readText("workbench.installed.error.same-package").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(secondFailure.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-same-987654321");

  send({ type: "package-install-open", id: 3, target: { bundle: {} } });
  await flush();
  const thirdFailure = surface.querySelector('.install-sheet__result[data-tone="bad"] > p')!;
  assert.equal(thirdFailure.querySelector("[data-molis-call-id]"), null);

  const keep = "5f0c7a52-1f6b-4b0e-9a55-3f6d0f6a7c11", said = () => [surface.querySelector('.install-sheet__result[data-tone="bad"] > h3')!.textContent, surface.querySelector('.install-sheet__result[data-tone="bad"] > p')!.textContent];
  send({ type: "package-install-open", id: 4, target: { keep } });
  await flush();
  surface.querySelector('[data-framed-control="keep"]')!.dispatchEvent(new FakeEvent("click", { bubbles: true, cancelable: true }));
  await flush();
  const notKept = readText("workbench.package-install-card.not-kept");
  assert.deepEqual(said(), [notKept, readText("workbench.package-install-card.still-on-trial")], "nothing was being installed, and what they try is as it was");
  send({ type: "package-install-open", id: 5, target: { keep } });
  await flush();
  assert.deepEqual(said(), [notKept, readText("common.error.unavailable")]);
});

test("pane-clones surfaces non-abort artifact fragment failure with callId and retry", async () => {
  const document = new FakeDocument();
  const panesEl = document.createElement("div");
  const pool = document.createElement("div");
  const surface = document.createElement("div");
  surface.setAttribute("data-work-surface", "artifacts");
  surface.setAttribute("data-artifact-stage-shell", "");
  const directory = document.createElement("div");
  directory.setAttribute("data-artifact-directory", "");
  const detailWrap = document.createElement("div");
  detailWrap.hidden = true;
  const detail = document.createElement("div");
  detail.setAttribute("data-artifact-detail", "");
  detailWrap.append(detail);
  surface.append(directory, detailWrap);
  panesEl.append(surface);
  document.body.append(panesEl, pool);

  let mode: "fail" | "abort" | "ok" = "fail";
  const { realm } = makeRealm(document, async () => {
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
      loadArtifactClone: (node: FakeElement, path: string, refresh?: boolean) => Promise<boolean | undefined>;
    };
  };
  const clones = mod.createClones({
    panesEl,
    pool,
    plugins: { selectItem() {} },
    host: { route: (p: string) => "/projects/p1" + p },
    removedPlugin: () => false,
    panes: {},
    ops: {},
    systemTabs: {},
    state: { panes: [] },
  });

  assert.equal(await clones.loadArtifactClone(surface, "/artifacts"), false);
  const alert = directory.querySelector('[role="alert"]');
  assert.ok(alert);
  assert.equal(alert.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-clone-11112222");

  mode = "ok";
  const retryBtn = alert.children.find((el) => el.tagName === "BUTTON")!;
  assert.ok(retryBtn);
  retryBtn.click();
  await flush(10);
  assert.equal(directory.querySelector('[role="alert"]'), null);
  assert.equal(directory.textContent, "Loaded dir");

  // Abort leaves no alert box.
  directory.replaceChildren();
  mode = "abort";
  assert.equal(await clones.loadArtifactClone(surface, "/artifacts/versions/v2", true), false);
  assert.equal(directory.querySelector('[role="alert"]'), null);

  // Embedded clone displays failure inside detail and hides directory.
  const hostWrap = document.createElement("div");
  hostWrap.setAttribute("data-plugin-embedded", "artifacts");
  hostWrap.append(surface);
  panesEl.append(hostWrap);
  mode = "fail";
  assert.equal(await clones.loadArtifactClone(surface, "/artifacts/versions/v3", true), false);
  assert.equal(directory.hidden, true);
  assert.equal(detailWrap.hidden, false);
  assert.equal(detail.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-clone-11112222");
});

test("tab-workspace openSource clears openingSource on failure or empty target and toasts callId", async () => {
  const document = new FakeDocument();
  const root = document.createElement("div");
  root.setAttribute("data-tab-workspace", "");
  const panesEl = document.createElement("div");
  panesEl.setAttribute("data-tab-panes", "");
  const pool = document.createElement("div");
  pool.setAttribute("data-surface-pool", "");
  const toast = document.createElement("div");
  toast.setAttribute("data-toast", "");
  document.body.append(root, panesEl, pool, toast);

  let nextRequest: () => Promise<unknown> = async () => ({});
  const { realm, readText } = makeRealm(document, (url) => {
    if (url.includes("/api/mainline/open")) return nextRequest();
    return Promise.resolve({});
  });
  const mod = browserModule("shell/tab-workspace", realm) as {
    createTabWorkspace: (host: Record<string, unknown>) => { state(): unknown };
  };
  mod.createTabWorkspace({
    prepareSurface() {},
    mountMaterialsClone: () => null,
    mountHomeClone: () => undefined,
    returned() {},
    discussionObjects: { ensure() {}, refresh() {} },
    showToast() {},
    route: (p: string) => "/projects/p1" + p,
    translate: readText,
    getSurface: () => "home",
    setWorkSurface() {},
    setDirectory() {},
    setWorkspaceMode() {},
    setMobileView() {},
    getProjectId: () => "p1",
    openEntry() {},
  });
  const storage = realm.localStorage as FakeStorage;
  const itemsKey = "molis-work-tab-workspace:p1:by-item";

  // Failure clears openingSource, persists without it, and shows callId toast.
  nextRequest = async () => {
    throw Object.assign(new Error("Mainline down"), { callId: "call-open-src-555" });
  };
  document.dispatchEvent(new FakeEvent("molis-work:work-item-changed", { detail: { item_id: "item-1", source: { kind: "doc", id: "d1" } } }));
  await flush();
  assert.equal(JSON.parse(storage.getItem(itemsKey)!)["item-1"].openingSource, undefined);
  assert.equal(toast.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-open-src-555");

  // Valid empty response clears openingSource without toast.
  toast.textContent = "";
  toast.classList.remove("is-visible", "is-error");
  nextRequest = async () => ({});
  document.dispatchEvent(new FakeEvent("molis-work:work-item-changed", { detail: { item_id: "item-2", source: { kind: "doc", id: "d2" } } }));
  await flush();
  assert.equal(JSON.parse(storage.getItem(itemsKey)!)["item-2"].openingSource, undefined);
  assert.equal(toast.querySelector("[data-molis-call-id]"), null);
  assert.equal(toast.classList.contains("is-visible"), false);

  // Stale rejection does not clear the newer item's openingSource or toast.
  let rejectOld!: (err: unknown) => void;
  let resolveNew!: (val: unknown) => void;
  let call = 0;
  nextRequest = () =>
    new Promise((resolve, reject) => {
      call += 1;
      if (call === 1) rejectOld = reject;
      else resolveNew = resolve;
    });
  document.dispatchEvent(new FakeEvent("molis-work:work-item-changed", { detail: { item_id: "item-3", source: { kind: "doc", id: "d3" } } }));
  document.dispatchEvent(new FakeEvent("molis-work:work-item-changed", { detail: { item_id: "item-4", source: { kind: "doc", id: "d4" } } }));
  rejectOld(Object.assign(new Error("Old failure"), { callId: "call-stale-999" }));
  await flush();
  assert.equal(JSON.parse(storage.getItem(itemsKey)!)["item-4"].openingSource, true);
  assert.equal(toast.querySelector("[data-molis-call-id]"), null);
  resolveNew({});
  await flush();
  assert.equal(JSON.parse(storage.getItem(itemsKey)!)["item-4"].openingSource, undefined);

  // AbortError clears openingSource for the active item without toasting.
  nextRequest = async () => {
    throw new DOMException("Cancelled", "AbortError");
  };
  document.dispatchEvent(new FakeEvent("molis-work:work-item-changed", { detail: { item_id: "item-5", source: { kind: "doc", id: "d5" } } }));
  await flush();
  assert.equal(JSON.parse(storage.getItem(itemsKey)!)["item-5"].openingSource, undefined);
  assert.equal(toast.classList.contains("is-visible"), false);
});

test("a saved layout from another version opens with its tabs, and the page keeps the session history; one without its panes starts empty", () => {
  const tabs = [{ id: "t1", plugin: "notes", kind: "plugin", title: "Notes" }, { id: "t2", plugin: "notes", kind: "item", itemId: "a", title: "A" }];
  const layout = (panes: unknown) => ({ panes, layout: { direction: "row", sizes: [1], tree: { paneId: "p" } }, focusedPaneId: "p", exclusive: null, solo: null, side: { id: "side", blocks: [], recent: [], open: false, width: null }, density: "compact" });
  const history = JSON.stringify({ p: { stack: ["t1", "t2"], index: 1 } });
  const open = (saved: unknown) => {
    const document = new FakeDocument();
    for (const [tag, name] of [["div", "data-tab-workspace"], ["div", "data-tab-panes"], ["div", "data-surface-pool"]] as const) {
      const node = document.createElement(tag);
      node.setAttribute(name, "");
      document.body.append(node);
    }
    const { realm, readText } = makeRealm(document, () => Promise.resolve({}));
    const local = realm.localStorage as FakeStorage, session = realm.sessionStorage as FakeStorage;
    local.setItem("molis-work-tab-workspace:p1", JSON.stringify(saved));
    session.setItem("molis-work-tab-history:p1", history);
    const mod = browserModule("shell/tab-workspace", realm) as { createTabWorkspace: (host: Record<string, unknown>) => { state(): { panes: { tabs: { id: string }[] }[] }; restore(): void } };
    const workspace = mod.createTabWorkspace({
      prepareSurface() {}, mountMaterialsClone: () => null, mountHomeClone: () => undefined, returned() {}, discussionObjects: { ensure() {}, refresh() {} }, showToast() {},
      route: (p: string) => "/projects/p1" + p, translate: readText, getSurface: () => "home", setWorkSurface() {}, setDirectory() {}, setWorkspaceMode() {}, setMobileView() {}, getProjectId: () => "p1", openEntry() {},
    });
    workspace.restore();
    return { shown: workspace.state().panes.flatMap(pane => pane.tabs.map(tab => tab.id)), history: session.getItem("molis-work-tab-history:p1"), saved: JSON.parse(local.getItem("molis-work-tab-workspace:p1")!) as Record<string, unknown> };
  };
  const kept = open(layout([{ id: "p", tabs, activeTabId: "t2", groups: [], viewPlugin: "notes", pinnedRow: 2 }]));
  assert.equal(kept.shown.join(), "t1,t2");
  assert.ok(kept.history?.includes("t2"));
  assert.equal("density" in kept.saved, false, "the next save writes only what this version knows");
  const broken = open(layout([{ id: "p", activeTabId: null, groups: [], viewPlugin: null }]));
  assert.equal(broken.shown.length, 0);
});

test("plugin-workbench fetches artifact handler bytes via molisWorkRequest and refuses empty dispatch on failure", async () => {
  const document = new FakeDocument();
  const market = document.createElement("div");
  market.setAttribute("data-work-surface", "market");
  const selector = document.createElement("select");
  selector.setAttribute("data-market-project", "");
  const trigger = document.createElement("button");
  trigger.setAttribute("data-market-project-trigger", "");
  const popover = document.createElement("div");
  popover.setAttribute("data-market-project-popover", "");
  const projectLabel = document.createElement("span");
  projectLabel.setAttribute("data-market-project-label", "");
  const projectOptions = document.createElement("div");
  projectOptions.setAttribute("data-market-project-options", "");
  const projectCheck = document.createElement("template");
  projectCheck.setAttribute("data-market-project-check", "");
  const status = document.createElement("div");
  status.setAttribute("data-market-status", "");
  const retry = document.createElement("button");
  retry.setAttribute("data-market-retry", "");
  market.append(selector, trigger, popover, projectLabel, projectOptions, projectCheck, status, retry);
  const eventsRoot = document.createElement("div");
  eventsRoot.setAttribute("data-plugin-events", "");
  const marketBody = document.createElement("div");
  marketBody.className = "plugin-market-body";
  market.append(eventsRoot, marketBody);
  const artifacts = document.createElement("div");
  artifacts.setAttribute("data-work-surface", "artifacts");
  const directory = document.createElement("div");
  directory.setAttribute("data-artifact-directory", "");
  const detail = document.createElement("div");
  detail.setAttribute("data-artifact-detail", "");
  const fileHost = document.createElement("div");
  fileHost.setAttribute("data-artifact-file-name", "report.bin");
  fileHost.setAttribute("data-artifact-file-url", "/projects/p1/api/artifacts/file");
  const openBtn = document.createElement("button");
  openBtn.setAttribute("data-artifact-file-open", "");
  openBtn.setAttribute("data-handler-mode", "import");
  openBtn.setAttribute("data-handler-surface", "target-plugin");
  fileHost.append(openBtn);
  detail.append(fileHost);
  artifacts.append(directory, detail);

  const toast = document.createElement("div");
  toast.setAttribute("data-toast", "");
  document.body.append(market, artifacts, toast);

  let bareFetchCalls = 0;
  let requestMode: "http-500" | "network" | "abort" | "ok" = "http-500";
  const dispatched: unknown[] = [];
  document.addEventListener("molis-work:open-file", (event) => dispatched.push(event.detail));

  const { realm, readText } = makeRealm(
    document,
    async () => {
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
    route: (p: string) => "/projects/p1" + p,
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

  openBtn.click();
  await flush(12);
  assert.equal(bareFetchCalls, 0);
  assert.equal(dispatched.length, 0);
  assert.equal(toast.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-art-500");

  toast.textContent = "";
  toast.classList.remove("is-visible", "is-error");
  requestMode = "network";
  openBtn.click();
  await flush(12);
  assert.equal(dispatched.length, 0);
  assert.equal(toast.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-art-net");

  toast.textContent = "";
  toast.classList.remove("is-visible", "is-error");
  requestMode = "abort";
  openBtn.click();
  await flush(12);
  assert.equal(dispatched.length, 0);
  assert.equal(toast.classList.contains("is-visible"), false);

  requestMode = "ok";
  openBtn.click();
  await flush(12);
  assert.equal(dispatched.length, 1);
  assert.equal((dispatched[0] as { file: { content_base64: string; size_bytes: number } }).file.content_base64, "QUJD");
  assert.equal((dispatched[0] as { file: { size_bytes: number } }).file.size_bytes, 3);
});

test("initialization surfaces repair size limit, repair callId, and sessions-open-scope rejections", async () => {
  const document = new FakeDocument();
  document.body.setAttribute("data-project-id", "p1");
  document.body.setAttribute("data-project-title", "Demo");
  const workspace = document.createElement("div");
  workspace.setAttribute("data-workspace", "");
  workspace.setAttribute("data-tab-workspace", "");
  const panesEl = document.createElement("div");
  panesEl.setAttribute("data-tab-panes", "");
  const pool = document.createElement("div");
  pool.setAttribute("data-surface-pool", "");
  const treePane = document.createElement("div");
  treePane.setAttribute("data-directory-pane", "");
  const treeResizer = document.createElement("div");
  treeResizer.setAttribute("data-tree-resizer", "");
  const toast = document.createElement("div");
  toast.setAttribute("data-toast", "");
  const workBar = document.createElement("div");
  workBar.setAttribute("data-work-bar", "");
  const market = document.createElement("div");
  market.setAttribute("data-work-surface", "market");
  for (const attr of [
    "data-market-project",
    "data-market-project-trigger",
    "data-market-project-popover",
    "data-market-project-label",
    "data-market-project-options",
    "data-market-project-check",
    "data-market-status",
    "data-market-retry",
    "data-plugin-events",
  ]) {
    market.append(document.createElement(attr === "data-market-project-check" ? "template" : "div"));
    market.children.at(-1)!.setAttribute(attr, "");
  }
  const marketBody = document.createElement("div");
  marketBody.className = "plugin-market-body";
  market.append(marketBody);
  const stage = document.createElement("div");
  stage.setAttribute("data-work-surface", "broken-plugin");
  stage.setAttribute("data-project-plugin-unavailable", "workbench");
  const repairWrap = document.createElement("div");
  const form = document.createElement("form");
  form.setAttribute("data-package-repair", "project");
  form.setAttribute("data-installation", JSON.stringify({ plugin_id: "broken-plugin" }));
  const submit = document.createElement("button");
  submit.setAttribute("type", "submit");
  const note = document.createElement("p");
  note.setAttribute("role", "status");
  note.hidden = true;
  form.append(submit, note);
  repairWrap.append(form);
  stage.append(repairWrap);
  const scopeBtn = document.createElement("button");
  scopeBtn.setAttribute("data-sessions-open-scope", "tools");
  const head = document.head;
  workspace.append(panesEl, pool, stage);
  document.body.append(workspace, treePane, treeResizer, toast, workBar, market, scopeBtn);
  void head;

  let repairRequests = 0;
  let repairError: unknown = null;
  const { realm, readText } = makeRealm(
    document,
    async (url) => {
      if (url.includes("/api/plugin-trust/installed/repair")) {
        repairRequests += 1;
        if (repairError) throw repairError;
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
    mountPluginClient: (el: FakeElement) =>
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

  // Oversized repair package is rejected with exact 64 MiB limit message, never calling the Host.
  let chosenFile: { size: number; text(): Promise<string> } | undefined = {
    size: 64 * 1024 * 1024 + 1,
    text: async () => "{}",
  };
  Object.defineProperty(form, "elements", { value: { bundle: { files: [chosenFile] } }, configurable: true });
  form.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
  await flush(10);
  assert.equal(repairRequests, 0);
  assert.equal(note.hidden, false);
  assert.equal(submit.disabled, false);
  assert.equal(note.textContent, readText("workbench.plugin-cli.error.bundle-invalid", { limit: 64 }));

  // Server failure preserves callId in repair note.
  chosenFile = { size: 100, text: async () => '{"manifest":{}}' };
  Object.defineProperty(form, "elements", { value: { bundle: { files: [chosenFile] } }, configurable: true });
  repairError = Object.assign(new Error("Replaced"), { code: "plugin.install_replaced", callId: "call-repair-888" });
  form.dispatchEvent(new FakeEvent("submit", { bubbles: true, cancelable: true }));
  await flush(10);
  assert.equal(repairRequests, 1);
  assert.match(note.textContent, new RegExp(readText("workbench.unavailable-plugin-stage.installation-changed").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.equal(note.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-repair-888");

  // Uncaught rejection from molisOpenSessionsScope is caught and toasted with callId.
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.once("unhandledRejection", onUnhandled);
  scopeBtn.click();
  await flush();
  const script = document.head.querySelector("script");
  assert.ok(script);
  script.onload?.();
  await flush(12);
  process.removeListener("unhandledRejection", onUnhandled);
  assert.equal(unhandled.length, 0);
  assert.equal(toast.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-scope-777");
});

test("side-tools files search keeps callId via molisWorkRequest.show alongside retry button", async () => {
  const document = new FakeDocument();
  const root = document.createElement("div");
  root.setAttribute("data-side-files-root", "");
  for (const attr of [
    "data-side-files-list",
    "data-side-files-filter",
    "data-side-files-browse",
    "data-side-files-preview",
    "data-side-files-body",
    "data-side-files-title",
    "data-side-files-meta",
    "data-side-files-card",
    "data-side-materials-tools",
    "data-side-materials-held",
    "data-side-materials-problem",
  ]) {
    const el = document.createElement(attr === "data-side-files-filter" ? "input" : "div");
    el.setAttribute(attr, "");
    root.append(el);
  }
  const openBtn = document.createElement("button");
  openBtn.setAttribute("data-side-files-action", "open");
  const backBtn = document.createElement("button");
  backBtn.setAttribute("data-side-files-action", "back");
  root.append(openBtn, backBtn);
  document.body.append(root);

  const timers: Array<() => void> = [];
  let searchMode: "fail" | "empty" | "abort" = "fail";
  const { realm, readText } = makeRealm(
    document,
    async (url) => {
      if (url.includes("/api/knowledge/search")) {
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
    route: (path: string) => "/projects/p1" + path,
    kit: {
      renderFilePreview: () => "",
      materialsReader: () => ({ open: async () => false, close() {}, say() {} }),
    },
  });

  const filter = root.querySelector("[data-side-files-filter]")!;
  const list = root.querySelector("[data-side-files-list]")!;
  filter.value = "roadmap";
  filter.dispatchEvent(new FakeEvent("input"));
  timers.pop()!();
  await flush(10);

  const alert = list.querySelector('p[role="alert"]');
  assert.ok(alert);
  assert.equal(alert.querySelector("[data-molis-call-id]")?.getAttribute("data-molis-call-id"), "call-search-444");
  const retryBtn = alert.querySelector('[data-side-files-action="retry-search"]');
  assert.ok(retryBtn);

  // Abort during search does not render fake empty results.
  searchMode = "abort";
  retryBtn.click();
  timers.pop()!();
  await flush(10);
  assert.notEqual(list.textContent, readText("workbench.side-panel-files.nothing-found"));
  assert.equal(list.querySelector('[role="alert"]'), null);

  // Retry succeeding with empty list renders empty state without alert or stale callId.
  searchMode = "empty";
  filter.dispatchEvent(new FakeEvent("input"));
  timers.pop()!();
  await flush(10);
  assert.equal(list.querySelector('p[role="alert"]'), null);
  assert.equal(list.querySelector("[data-molis-call-id]"), null);
  assert.equal(list.textContent, readText("workbench.side-panel-files.nothing-found"));
});
