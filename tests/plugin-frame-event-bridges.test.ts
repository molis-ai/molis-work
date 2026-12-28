import assert from "node:assert/strict";
import { setMaxListeners } from "node:events";
import test from "node:test";
import { installEvents } from "../plugins/native/dataset/src/browser/events.js";
import type { DatasetPage } from "../plugins/native/dataset/src/browser/types.js";
import { dialogsClient } from "../plugins/native/goals/src/browser/dialogs.js";
import { lifecycleClient } from "../plugins/native/goals/src/browser/lifecycle.js";
import { renderSourceWorkbench } from "../plugins/native/feed/src/browser/workbench.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { handoffPageFiles } from "../apps/workbench/src/browser/plugin-frame/native-files.js";
import type { FrameDown, FrameHost, FramePack, FrameScope, FrameSurfaceBridge, FrameSurfaceBridgeConfig, FrameUp } from "../apps/workbench/src/browser/plugin-frame/types.js";
import { chinesePagePacks, installPageClientText, shippedPagePack } from "./fixtures/page-text-packs.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

test("PR-49 S4-3A-05: dataset events listener flushes unsaved edits on molis:placement-flush move only for matching dataset", async () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  const windowListeners = new Map<string, Array<(event: Event) => void>>();
  const docListeners = new Map<string, Array<(event: Event) => void>>();
  Object.assign(globalThis, {
    window: {
      addEventListener(type: string, fn: (event: Event) => void) {
        const list = windowListeners.get(type) ?? [];
        list.push(fn);
        windowListeners.set(type, list);
      },
      removeEventListener() {},
    },
    document: {
      addEventListener(type: string, fn: (event: Event) => void) {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener() {},
    },
  });

  try {
    let saves = 0;
    const controller = new AbortController();
    const page = {
      host: {},
      s: { selected: { id: "ds-1" }, editorSeq: 1, editRev: 1, savedRev: 0, saveError: null, saveRun: null, busy: false },
      scope: { signal: controller.signal, own() {} },
      loadList: async () => {},
      showFailure() {},
      closeEditor() {},
      save: async () => {
        saves += 1;
        return { id: "ds-1" };
      },
    } as unknown as DatasetPage;
    installEvents(page);

    const dispatch = (detail: unknown) => {
      for (const fn of windowListeners.get("molis:placement-flush") ?? []) {
        fn({ type: "molis:placement-flush", detail } as unknown as Event);
      }
    };

    const ignored: Promise<unknown>[] = [];
    dispatch({ mode: "copy", object: { kind: "dataset", id: "ds-1" }, settle: ignored });
    dispatch({ mode: "move", object: { kind: "form", id: "ds-1" }, settle: ignored });
    dispatch({ mode: "move", object: { kind: "dataset", id: "ds-other" }, settle: ignored });
    assert.equal(ignored.length, 0);
    assert.equal(saves, 0);

    const matching: Promise<unknown>[] = [];
    dispatch({ mode: "move", object: { kind: "dataset", id: "ds-1" }, settle: matching });
    assert.equal(matching.length, 1);
    await Promise.all(matching);
    assert.equal(saves, 1);
  } finally {
    Object.assign(globalThis, { window: prevWindow, document: prevDocument });
  }
});

test("PR-49 S4-2-P1-01: Goals dialogs and lifecycle close modals, unlock buttons, and refresh in place when navigate is a no-op", async t => {
  t.after(installPageClientText("zh", chinesePagePacks("goals")));
  const prevDoc = globalThis.document;
  const prevRequest = (globalThis as { molisWorkRequest?: unknown }).molisWorkRequest;
  const prevMatchMedia = (globalThis as { matchMedia?: unknown }).matchMedia;
  const prevRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
  const prevElements = {
    Element: (globalThis as { Element?: unknown }).Element,
    HTMLElement: (globalThis as { HTMLElement?: unknown }).HTMLElement,
    HTMLDetailsElement: (globalThis as { HTMLDetailsElement?: unknown }).HTMLDetailsElement,
    HTMLInputElement: (globalThis as { HTMLInputElement?: unknown }).HTMLInputElement,
    HTMLTextAreaElement: (globalThis as { HTMLTextAreaElement?: unknown }).HTMLTextAreaElement,
    HTMLSelectElement: (globalThis as { HTMLSelectElement?: unknown }).HTMLSelectElement,
    HTMLButtonElement: (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement,
  };
  class FakeElement {}
  class FakeHTMLElement extends FakeElement {}
  class FakeHTMLDetailsElement extends FakeHTMLElement {}
  class FakeHTMLInputElement extends FakeHTMLElement {}
  class FakeHTMLTextAreaElement extends FakeHTMLElement {}
  class FakeHTMLSelectElement extends FakeHTMLElement {}
  class FakeHTMLButtonElement extends FakeHTMLElement {}

  const makeButton = (dataset: Record<string, string> = {}) => ({
    disabled: false,
    textContent: "",
    dataset,
    getAttribute: () => null,
    closest: () => null,
  });

  const trashSubmit = makeButton();
  const trashCancel = makeButton();
  const trashError = { hidden: true, textContent: "" };
  const trashReason = { value: "", readOnly: false, placeholder: "" };
  let trashDialogOpen = false;
  const trashDialog = {
    get open() { return trashDialogOpen; },
    showModal() { trashDialogOpen = true; },
    close() { trashDialogOpen = false; },
    addEventListener() {},
    querySelector: () => ({ textContent: "" }),
    querySelectorAll: () => [trashCancel],
  };
  const trashForm = {
    dataset: {} as Record<string, string>,
    querySelector: () => null,
    elements: { namedItem: (name: string) => name === "reason" ? trashReason : null },
    setAttribute() {},
  };

  let createDialogOpen = true;
  const createSubmit = makeButton();
  const createError = { hidden: true, textContent: "" };
  let createSubmitHandler: ((event: { preventDefault(): void }) => Promise<void>) | undefined;
  let createFormReset = false;
  const createEvents = new EventTarget();
  const attrs = new Map<string, string>();
  const createForm = {
    inert: false,
    setAttribute(name: string, value: string) { attrs.set(name, value); },
    getAttribute(name: string) { return attrs.get(name) ?? null; },
    removeAttribute(name: string) { attrs.delete(name); },
    dataset: {} as Record<string, string>,
    elements: { namedItem: () => null },
    addEventListener(type: string, fn: (event: { preventDefault(): void }) => Promise<void>) {
      if (type === "submit") createSubmitHandler = fn;
    },
    querySelector: (selector: string) => selector === 'button[type="submit"]' ? createSubmit : null,
    reset() { createFormReset = true; },
  };
  const createDialog = {
    addEventListener: createEvents.addEventListener.bind(createEvents),
    get open() { return createDialogOpen; },
    showModal() { createDialogOpen = true; },
    close() { createDialogOpen = false; },
    querySelector: () => null,
  };

  const parts = new Map<string, unknown>([
    ["[data-create-error]", createError],
    ["[data-goal-trash-dialog]", trashDialog],
    ["[data-goal-trash-form]", trashForm],
    ["[data-goal-trash-error]", trashError],
    ["[data-goal-trash-submit]", trashSubmit],
  ]);

  const savedFormData = globalThis.FormData;
  Object.assign(globalThis, {
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    HTMLDetailsElement: FakeHTMLDetailsElement,
    HTMLInputElement: FakeHTMLInputElement,
    HTMLTextAreaElement: FakeHTMLTextAreaElement,
    HTMLSelectElement: FakeHTMLSelectElement,
    HTMLButtonElement: FakeHTMLButtonElement,
    requestAnimationFrame: () => 0,
    matchMedia: () => ({ matches: false }),
    FormData: class FakeFormData {
      constructor(_form: unknown) {}
      get() { return ""; }
      getAll() { return []; }
    },
    document: {
      querySelector: (selector: string) => parts.get(selector) ?? null,
    },
    molisWorkRequest: async (url: string) => {
      if (url.endsWith("/trash")) return { status: "trashed" };
      if (url.endsWith("/archive")) return { status: "archived" };
      if (url.endsWith("/goals")) return { goal_path: "/goals/G-new" };
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  try {
    const refreshed: Array<boolean | undefined> = [];
    const restored: string[] = [];
    const navigated: string[] = [];
    const selected: string[] = [];
    const kept: string[] = [];
    const draft = (what: string) => (form: unknown) => { kept.push(what + (form === createForm ? " create" : " trash " + trashForm.dataset.trashGoal)); };

    const dialogs = dialogsClient({
      dialog: createDialog as unknown as HTMLDialogElement,
      form: createForm as unknown as HTMLFormElement,
      route: path => "/projects/p1" + path,
      drafts: { save: draft("save"), clear: draft("clear"), restore: async form => { draft("restore")(form); } },
      refreshBoard: force => { refreshed.push(force); },
      updateRelationPreviews() {},
      clearCollectionUiState() {},
      clearCurrentGoalUiState() {},
      navigate: url => { navigated.push(url); },
      selectGoal: id => { selected.push(id); },
      showToast() {},
      showError() {},
      restored: id => { restored.push(id); },
    });

    // 0. A key that has made another Goal is given up, and what is written stays to be sent as a new one.
    dialogs.bindGoalCreateEvents();
    const answer = globalThis.molisWorkRequest;
    Object.assign(globalThis, { molisWorkRequest: Object.assign(async () => { throw Object.assign(new Error("reused"), { code: "goals.request.idempotency_key_reused", status: 409 }); }, { show() {} }) });
    createForm.dataset.idempotencyKey = "earlier";
    const sending = createSubmitHandler?.({ preventDefault() {} });
    assert.equal(createEvents.dispatchEvent(new Event("cancel", { cancelable: true })), false);
    assert.equal(createForm.inert, true);
    await sending;
    assert.equal(createForm.inert, false);
    assert.equal(createEvents.dispatchEvent(new Event("cancel", { cancelable: true })), true);
    assert.deepEqual([createForm.dataset.idempotencyKey, createDialogOpen, createFormReset, createError.hidden], [undefined, true, false, false]);
    assert.deepEqual(kept.splice(0), ["save create", "save create"]);
    Object.assign(globalThis, { molisWorkRequest: answer });

    // 1. Create goal closes dialog, resets form, re-enables submit, refreshes in place, and selects the created Goal.
    await createSubmitHandler?.({ preventDefault() {} });
    assert.equal(createDialogOpen, false);
    assert.deepEqual(kept.splice(0), ["save create", "clear create"]);
    assert.equal(createSubmit.disabled, false);
    assert.equal(createFormReset, true);
    assert.deepEqual(refreshed, [true]);
    assert.deepEqual(selected, ["G-new"]);
    assert.deepEqual(navigated, []);

    // 2. Trash goal closes dialog, clears pending/disabled buttons, notifies restored, and refreshes in place.
    const trigger = Object.assign(new FakeHTMLElement(), {
      isConnected: true,
      dataset: { goalId: "G-1", goalTitle: "Goal 1" },
      getAttribute: () => null,
      getClientRects: () => [],
      closest: () => null,
    });
    const opened = dialogs.handleGoalDialogClick({
      closest: (selector: string) => selector === "[data-open-goal-trash]" ? trigger : null,
    } as unknown as Element);
    assert.equal(opened, true);
    assert.equal(trashDialogOpen, true);
    await dialogs.handleGoalTrashSubmit(
      Object.assign(new FakeElement(), { closest: (selector: string) => selector === "[data-goal-trash-form]" ? trashForm : null }) as unknown as EventTarget,
      { preventDefault() {} } as unknown as Event,
    );
    assert.equal(trashDialogOpen, false);
    assert.deepEqual(kept, ["restore trash G-1", "clear trash G-1"]);
    assert.equal(trashSubmit.disabled, false);
    assert.equal(trashCancel.disabled, false);
    assert.deepEqual([...restored], ["G-1"]);
    assert.deepEqual([...refreshed], [true, true]);
    assert.deepEqual([...navigated], []);

    // 3. Lifecycle archive refreshes in place, notifies restored, and re-enables button.
    const archiveButton = makeButton({ goalArchive: "true", goalId: "G-2" });
    const lifecycle = lifecycleClient({
      route: path => "/projects/p1" + path,
      showError() {},
      navigate: (url: string) => { (navigated as string[]).push(url); },
      refreshBoard: (force?: boolean) => { (refreshed as Array<boolean | undefined>).push(force); },
      restored: (id: string) => { restored.push(id); },
    });
    await lifecycle.handleGoalLifecycleClick({
      closest: (selector: string) => selector === "[data-goal-archive]" ? archiveButton : null,
    } as unknown as Element);
    assert.equal(archiveButton.disabled, false);
    assert.deepEqual(restored, ["G-1", "G-2"]);
    assert.deepEqual(refreshed, [true, true, true]);
    assert.deepEqual(navigated, []);
  } finally {
    Object.assign(globalThis, {
      document: prevDoc,
      molisWorkRequest: prevRequest,
      matchMedia: prevMatchMedia,
      requestAnimationFrame: prevRaf,
      FormData: savedFormData,
      ...prevElements,
    });
  }
});

test("PR-49 S4-2-P1-13: Feed source detail button uses data-open-source-record instead of parent-only data-work-surface-open", t => {
  t.after(installTextForTest({ locale: "zh", packs: chinesePagePacks("feed") }));
  const html = renderSourceWorkbench({
    active: true,
    route_prefix: "/projects/p1",
    sources: [{
      source_id: "src-42",
      kind: "rss",
      sync_kind: "rss",
      name: "Release Feed",
      type_label: "RSS",
      ui_kind: "rss",
      description: "",
      messages: [],
      runs: [],
      account_label: "",
      status: "active",
      status_kind: "active",
      status_label: "Active",
      enabled: true,
      item_count: 0,
      ignored_count: 0,
      set_aside: 0,
      scope_label: "All",
      scope_options: [],
      schedule: { mode: "manual", enabled: true },
      schedule_label: "Manual",
      last_fetch_label: "",
      next_fetch_label: "",
      protocol_status: "",
      configured_endpoint: "",
      config: {},
      provider_id: "rss",
      rules: [],
    }],
    entries: [],
    source_catalog: [],
    providers: [],
    connectors: [],
    inbox_active: false,
    primitives: {
      escape: (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
      icon: () => "",
      plainText: (text: string) => text,
      formatDate: (text: string) => text,
    },
  } as unknown as Parameters<typeof renderSourceWorkbench>[0]);

  assert.ok(html.includes('data-open-source-record="src-42"'), "source detail button must route via data-open-source-record");
  assert.ok(!html.includes("data-work-surface-open="), "source detail button must not depend on parent-only data-work-surface-open");
});

test("B-07 S-30: shelfSurfaceBridge and shelfSettingsBridge grant capabilities strictly to system.shelf and allowlist Tauri commands", async () => {
  const invoked: string[] = [];
  let prefsRefreshed = 0;
  class MockCustomEvent {
    readonly type: string;
    readonly init?: { detail?: unknown };
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.init = init;
    }
  }
  const realm: Record<string, unknown> = {
    CustomEvent: MockCustomEvent,
    window: { dispatchEvent: () => { throw new Error("the settings bridge sends nothing into the page"); } },
    __TAURI__: { core: { invoke: async (name: string) => { invoked.push(name); return { status: name }; } } },
    molisWorkRefreshShelfPreferences: async () => { prefsRefreshed += 1; },
  };
  realm.globalThis = realm;
  const { shelfSurfaceBridge, shelfSettingsBridge } = browserModule("shelf-bridge", realm) as {
    shelfSurfaceBridge(pluginId: string): FrameSurfaceBridge | undefined;
    shelfSettingsBridge(pluginId: string): FrameSurfaceBridge | undefined;
  };

  for (const other of ["94020ba8-1177-4976-a21a-f2ee58b702e2", "system.assistant", "", "system.shelf.extra"]) {
    assert.equal(shelfSurfaceBridge(other), undefined, `non-shelf plugin ${other} gets no surface bridge`);
    assert.equal(shelfSettingsBridge(other), undefined, `non-shelf plugin ${other} gets no settings bridge`);
  }

  const surface = shelfSurfaceBridge("system.shelf");
  assert.deepEqual([...(surface?.events ?? [])], ["molis:shelf-refresh", "molis:shelf-notice"]);
  assert.equal(surface?.globalName, undefined);
  assert.equal(surface?.methods, undefined);

  const settings = shelfSettingsBridge("system.shelf");
  assert.equal(settings?.globalName, "molisShelfSettingsBridge");
  assert.deepEqual(Object.keys(settings?.methods ?? {}), ["invoke", "refreshPreferences"]);

  assert.deepEqual(await settings!.methods!.invoke!("shelf_hotkey_status"), { status: "shelf_hotkey_status" });
  assert.deepEqual(await settings!.methods!.invoke!("shelf_setup_status"), { status: "shelf_setup_status" });
  for (const bad of ["open_external_url", "files_open", "shelf_sync_device_preferences", "__proto__", 42, undefined]) {
    assert.equal(await settings!.methods!.invoke!(bad), null, `disallowed Tauri command ${String(bad)} is refused`);
  }
  assert.deepEqual(invoked, ["shelf_hotkey_status", "shelf_setup_status"]);

  await settings!.methods!.refreshPreferences!();
  assert.equal(prefsRefreshed, 1);
});

test("B-07 S-30: generic plugin-frame parent bridge rejects forged, uninjected, prototype-key, and disposed calls while relaying allowlisted events", async () => {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const win = {
    addEventListener(name: string, fn: (event: Event) => void) {
      let set = listeners.get(name);
      if (!set) { set = new Set(); listeners.set(name, set); }
      set.add(fn);
    },
    removeEventListener(name: string, fn: (event: Event) => void) { listeners.get(name)?.delete(fn); },
  };
  const { surfaceBridgeConfig, handleSurfaceBridgeMessage, relayFrameEvents } = browserModule("plugin-frame/parent-shell", {
    window: win,
  }) as {
    surfaceBridgeConfig(bridge: FrameHost["surfaceBridge"]): FrameSurfaceBridgeConfig | undefined;
    handleSurfaceBridgeMessage(msg: Extract<FrameUp, { type: "bridge" }>, bridge: FrameHost["surfaceBridge"], scope: FrameScope, port: MessagePort): void;
    relayFrameEvents(events: readonly string[] | undefined, scope: FrameScope, port: MessagePort, isReady: () => boolean): () => void;
  };

  assert.equal(surfaceBridgeConfig(undefined), undefined);
  assert.equal(surfaceBridgeConfig({ globalName: "__proto__", methods: { ok: () => 1 } }), undefined);
  const cleaned = surfaceBridgeConfig({
    globalName: "customBridge",
    methods: { ping: () => "pong", constructor: () => "bad" } as Record<string, () => unknown>,
    events: ["molis:shelf-refresh", "molis:shelf-refresh", "constructor", ""],
  });
  assert.equal(cleaned?.globalName, "customBridge");
  assert.deepEqual([...(cleaned?.methods ?? [])], ["ping"]);
  assert.deepEqual([...(cleaned?.events ?? [])], ["molis:shelf-refresh"]);

  const posted: FrameDown[] = [];
  const port = { postMessage(msg: FrameDown) { posted.push(msg); } } as unknown as MessagePort;
  const scope = {
    alive: true,
    listen(_target: EventTarget, name: string, fn: EventListener) {
      win.addEventListener(name, fn as (event: Event) => void);
      return () => win.removeEventListener(name, fn as (event: Event) => void);
    },
  } as unknown as FrameScope;

  let calls = 0;
  const bridge: FrameSurfaceBridge = {
    globalName: "customBridge",
    methods: {
      echo: (value) => { calls += 1; return value; },
      fail: async () => { calls += 1; throw new Error("boom"); },
    },
  };

  // Forged calls from a frame with no injected surfaceBridge are dropped completely.
  handleSurfaceBridgeMessage({ type: "bridge", id: 1, method: "echo", args: ["hi"] }, undefined, scope, port);
  // Prototype keys, unknown methods, bad ids, and oversized args are dropped even when a bridge is injected.
  for (const bad of [
    { type: "bridge" as const, id: 1, method: "toString", args: [] },
    { type: "bridge" as const, id: 1, method: "constructor", args: [] },
    { type: "bridge" as const, id: 1, method: "__proto__", args: [] },
    { type: "bridge" as const, id: 1, method: "unknown", args: [] },
    { type: "bridge" as const, id: 0, method: "echo", args: ["x"] },
    { type: "bridge" as const, id: -2, method: "echo", args: ["x"] },
    { type: "bridge" as const, id: 1.5, method: "echo", args: ["x"] },
    { type: "bridge" as const, id: 2, method: "echo", args: [1, 2, 3, 4, 5] },
  ]) {
    handleSurfaceBridgeMessage(bad, bridge, scope, port);
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 0);
  assert.equal(posted.length, 0);

  // Valid allowlisted calls succeed and failures settle to null instead of throwing.
  handleSurfaceBridgeMessage({ type: "bridge", id: 10, method: "echo", args: ["ok"] }, bridge, scope, port);
  handleSurfaceBridgeMessage({ type: "bridge", id: 11, method: "fail", args: [] }, bridge, scope, port);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [
    { type: "bridge-result", id: 10, value: "ok" },
    { type: "bridge-result", id: 11, value: null },
  ]);

  // Disposed scope suppresses late replies.
  posted.length = 0;
  let resolveSlow!: (v: string) => void;
  const slowBridge: FrameSurfaceBridge = {
    globalName: "customBridge",
    methods: { slow: () => new Promise<string>(resolve => { resolveSlow = resolve; }) },
  };
  handleSurfaceBridgeMessage({ type: "bridge", id: 12, method: "slow", args: [] }, slowBridge, scope, port);
  await new Promise(resolve => setImmediate(resolve));
  (scope as { alive: boolean }).alive = false;
  resolveSlow("late");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(posted.length, 0);

  // Event relay attaches zero listeners without allowlisted events, and buffers until ready when configured.
  (scope as { alive: boolean }).alive = true;
  relayFrameEvents(undefined, scope, port, () => true);
  assert.equal(listeners.size, 0);

  let ready = false;
  const flush = relayFrameEvents(["molis:shelf-refresh", "molis:shelf-notice"], scope, port, () => ready);
  for (const fn of listeners.get("molis:shelf-refresh") ?? []) fn({ detail: { item_ids: ["a"] } } as unknown as Event);
  assert.equal(posted.length, 0, "events before child ready stay queued");
  ready = true;
  flush();
  for (const fn of listeners.get("molis:shelf-notice") ?? []) fn({ detail: { message: "saved" } } as unknown as Event);
  assert.deepEqual(JSON.parse(JSON.stringify(posted)), [
    { type: "bridge-event", name: "molis:shelf-refresh", detail: { item_ids: ["a"] } },
    { type: "bridge-event", name: "molis:shelf-notice", detail: { message: "saved" } },
  ]);
});

test("B-07 S-30: mountHomePlugin injects shelfSurfaceBridge only for system.shelf", () => {
  const mountedHosts: Array<{ plugin: string; bridge: FrameSurfaceBridge | undefined }> = [];
  for (const pluginId of ["system.shelf", "94020ba8-1177-4976-a21a-f2ee58b702e2"]) {
    const config = JSON.stringify({
      route: "",
      side: false,
      projectId: "",
      projectTitle: "",
      pack: { id: pluginId, plugin_id: pluginId, bundle: pluginId, placeKey: `home:${pluginId}` },
    });
    const root = {};
    const parentRef = {};
    const { mountHomePlugin } = browserModule("shell/home-plugin", {
      window: { parent: parentRef },
      top: parentRef,
      parent: parentRef,
      location: { origin: "http://127.0.0.1:4173", assign() {} },
      t: { text: (k: string) => k },
      molisWorkControlHeaders: () => ({}),
      document: {
        body: { dataset: {} },
        addEventListener() {},
        querySelector(sel: string) {
          if (sel === "script[data-home-plugin-config]") return { textContent: config };
          if (sel === "[data-deferred-surface]") return root;
          return null;
        },
      },
      molisPluginFrames: {
        mount(_node: unknown, host: FrameHost, pack: { plugin_id: string }) {
          mountedHosts.push({ plugin: pack.plugin_id, bridge: host.surfaceBridge });
          return Promise.resolve();
        },
      },
    }) as { mountHomePlugin(mountClient: () => unknown): void };
    mountHomePlugin(() => ({}));
  }
  assert.equal(mountedHosts.length, 2);
  assert.deepEqual([...(mountedHosts[0]!.bridge?.events ?? [])], ["molis:shelf-refresh", "molis:shelf-notice"]);
  assert.equal(mountedHosts[1]!.bridge, undefined);
});

test("B-07 S-30: settings/plugins/frames injects shelfSettingsBridge only for non-static system.shelf settings frames", async () => {
  class StubNode {
    dataset: Record<string, string>;
    isConnected = true;
    constructor(dataset: Record<string, string>) {
      this.dataset = dataset;
    }
    matches(sel: string) { return sel === '[data-plugin-slot="workbench.settings"]' && this.dataset.pluginSlot === "workbench.settings"; }
    querySelectorAll() { return []; }
    querySelector() { return null; }
    removeAttribute() {}
    closest() { return null; }
    hasAttribute() { return false; }
  }
  const mounted: Array<{ pluginId: string; staticFlag: boolean; bridge: FrameSurfaceBridge | undefined }> = [];
  const doc = {
    body: { classList: { contains: () => false }, dataset: {} },
    addEventListener() {},
    querySelector: () => null,
  };
  const scope = { alive: true, dispose() {}, own() {}, whenVisible() { return () => {}; } };
  const realm: Record<string, unknown> = {
    HTMLElement: StubNode,
    document: doc,
    window: {},
    location: { origin: "http://127.0.0.1:4173" },
    t: { text: (k: string) => k },
    molisPluginFrames: {
      mount(_root: unknown, host: FrameHost, pack: FramePack) {
        mounted.push({ pluginId: pack.plugin_id, staticFlag: Boolean(pack.static), bridge: host.surfaceBridge });
        return Promise.resolve({ frame: {}, scope });
      },
    },
  };
  realm.globalThis = realm;
  const { install } = browserModule("settings/plugins/frames", realm) as {
    install(surfaces: Array<[string, FramePack]>, lifecycle: () => FrameHost["mountPluginClient"]): void;
  };
  install(
    [
      ["system.shelf", { id: "system.shelf", plugin_id: "system.shelf", bundle: "system.shelf" }],
      ["other-plugin", { id: "other-plugin", plugin_id: "94020ba8-1177-4976-a21a-f2ee58b702e2", bundle: "other-plugin" }],
    ],
    () => () => scope as unknown as FrameScope,
  );
  const mountSettingsFrames = realm.molisWorkMountSettingsFrames as (root: unknown) => void;
  mountSettingsFrames(new StubNode({ pluginSlot: "workbench.settings", pluginClient: "system.shelf", pluginOwner: "system.shelf" }));
  mountSettingsFrames(new StubNode({ pluginSlot: "workbench.settings", pluginClient: "system.shelf", pluginOwner: "system.shelf", pluginStatic: "true" }));
  mountSettingsFrames(new StubNode({ pluginSlot: "workbench.settings", pluginClient: "other-plugin", pluginOwner: "94020ba8-1177-4976-a21a-f2ee58b702e2" }));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(mounted.length, 3);
  assert.equal(mounted[0]!.bridge?.globalName, "molisShelfSettingsBridge");
  assert.deepEqual(Object.keys(mounted[0]!.bridge?.methods ?? {}), ["invoke", "refreshPreferences"]);
  assert.equal(mounted[1]!.bridge, undefined, "static settings frames never receive a host bridge");
  assert.equal(mounted[2]!.bridge, undefined, "non-shelf settings frames never receive the shelf settings bridge");
});

test("B-07 S-30: child startChild installs surfaceBridge only when configured, enforces bridge-event allowlist, and cleans up on dispose", async () => {
  const runChildCase = async (bridge?: FrameSurfaceBridgeConfig) => {
    let docRef: EventTarget;
    class FakeEl extends EventTarget {
      tagName: string;
      className = "";
      hidden = false;
      inert = false;
      isConnected = true;
      get ownerDocument() { return docRef; }
      attrs: Record<string, string> = {};
      dataset: Record<string, string> = {};
      style: Record<string, string> & { setProperty(k: string, v: string): void } = Object.assign({} as Record<string, string>, {
        setProperty(this: Record<string, string>, k: string, v: string) { this[k] = v; },
      });
      children: FakeEl[] = [];
      parentElement: FakeEl | null = null;
      constructor(tag = "div") { super(); this.tagName = tag.toUpperCase(); }
      setAttribute(k: string, v: string) { this.attrs[k] = String(v); }
      getAttribute(k: string) { return Object.hasOwn(this.attrs, k) ? this.attrs[k]! : null; }
      hasAttribute(k: string) { return Object.hasOwn(this.attrs, k); }
      removeAttribute(k: string) { delete this.attrs[k]; }
      append(...nodes: Array<FakeEl | string>) {
        for (const n of nodes) if (typeof n !== "string") { n.parentElement = this; this.children.push(n); }
      }
      remove() { if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this); }
      querySelector(sel: string): FakeEl | null {
        for (const c of this.children) { if (c.matches(sel)) return c; const hit = c.querySelector(sel); if (hit) return hit; }
        return null;
      }
      querySelectorAll() { return []; }
      matches(sel: string) { return sel === "[data-work-surface]" && "workSurface" in this.dataset; }
      closest() { return null; }
      contains(node: unknown): boolean { return node === this || this.children.some(c => c.contains(node)); }
      getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20 }; }
      focus() {}
    }

    const root = new FakeEl("div");
    root.dataset.workSurface = "probe";
    const body = new FakeEl("body");
    body.append(root);
    const head = new FakeEl("head");
    const docEl = new FakeEl("html");
    const doc = docRef = Object.assign(new EventTarget(), {
      body, head, documentElement: docEl,
      createElement: (tag: string) => new FakeEl(tag),
      querySelector: (sel: string) => sel === "[data-work-surface]" ? root : body.querySelector(sel),
      querySelectorAll: () => [],
    });
    const posted: FrameUp[] = [];
    const port = Object.assign(new EventTarget(), {
      start() {},
      postMessage(message: FrameUp) { posted.push(message); },
    });
    setMaxListeners(30, port);
    const scopeController = new AbortController();
    const scope = {
      alive: true, visible: true, signal: scopeController.signal,
      assertCurrent() {},
      fetch: async () => new Response("{}"),
      own(fn: () => void) { scopeController.signal.addEventListener("abort", fn, { once: true }); return () => {}; },
      dispose() { scope.alive = false; scopeController.abort(); },
      frame(cb: () => void) { cb(); return 1; },
      whenVisible() { return () => {}; },
      listen(target: EventTarget, name: string, cb: EventListener) { target.addEventListener(name, cb); return () => target.removeEventListener(name, cb); },
      observe() { return { disconnect() {}, observe() {} }; },
    };
    const dispatched: Array<{ type: string; detail: unknown }> = [];
    const winTarget = new EventTarget();
    const origDispatch = winTarget.dispatchEvent.bind(winTarget);
    const realm: Record<string, unknown> = {
      window: undefined, globalThis: undefined, document: doc, Element: FakeEl, HTMLElement: FakeEl,
      HTMLInputElement: FakeEl, HTMLTextAreaElement: FakeEl, HTMLAnchorElement: FakeEl, HTMLButtonElement: FakeEl,
      HTMLDialogElement: FakeEl, HTMLFormElement: FakeEl, HTMLSelectElement: FakeEl, HTMLImageElement: FakeEl, HTMLIFrameElement: FakeEl, SVGElement: FakeEl,
      Node: FakeEl,
      addEventListener: winTarget.addEventListener.bind(winTarget),
      removeEventListener: winTarget.removeEventListener.bind(winTarget),
      dispatchEvent: (event: Event) => {
        dispatched.push({ type: event.type, detail: (event as CustomEvent).detail });
        return origDispatch(event);
      },
      EventTarget, Event, CustomEvent, StorageEvent: class extends Event {},
      MessageEvent: class extends Event { data: unknown; constructor(type: string, init: { data?: unknown } = {}) { super(type); this.data = init.data; } },
      KeyboardEvent: class extends Event {}, PointerEvent: class extends Event {}, FocusEvent: class extends Event {},
      DOMException, AbortController, AbortSignal, URL, URLSearchParams, Headers, Response, Request, Blob, FormData,
      TextEncoder, TextDecoder, Intl, performance,
      MutationObserver: class { observe() {} disconnect() {} },
      ResizeObserver: class { observe() {} disconnect() {} },
      IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
      getComputedStyle: () => ({ getPropertyValue: () => "" }),
      scrollTo() {},
      history: { replaceState() {}, pushState() {} },
      CSS: { escape: (s: string) => s },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      requestAnimationFrame: (fn: () => void) => { fn(); return 1; },
      cancelAnimationFrame() {},
      navigator: {}, crypto, setTimeout, clearTimeout, queueMicrotask, console,
      location: { origin: "http://127.0.0.1:4173", href: "http://127.0.0.1:4173/", pathname: "/" },
      molisFrameUi: () => ({ mountPluginClient: () => scope, surfaceFocus() {}, interaction() {}, receipts: {} }),
      molisWorkbenchPluginFactories: { "probe-bundle": () => {} },
    };
    realm.window = realm;
    realm.globalThis = realm;
    const { startChild } = browserModule("plugin-frame/child", realm) as { startChild(p: unknown, c: unknown): Promise<void> };
    const startPromise = startChild(port, {
      pluginId: "probe", surface: "probe", bundle: "probe-bundle", origin: "http://127.0.0.1:4173",
      projectId: "proj-1", projectTitle: "Proj", routePrefix: "/projects/proj-1", side: false,
      placeKey: "tab-1", itemTab: null, mount: null, subjectSurfaces: {}, pluginTitles: {},
      bar: false, nativeFiles: false, shortcuts: [],
      storage: { localStorage: {}, sessionStorage: {} },
      text: { language: { tag: "zh", html_lang: "zh-CN", direction: "ltr", intl: "zh-CN" }, owner: "probe", packs: [shippedPagePack("workbench", "zh")] },
      ...(bridge ? { bridge } : {}),
    });
    await new Promise(resolve => setImmediate(resolve));
    const script = head.children[0] as FakeEl & { onload?: () => void };
    script.onload!();
    await startPromise;
    return { realm, port, posted, dispatched };
  };

  // 1. Without config.bridge, no global bridge is installed and bridge-event messages are ignored.
  const plain = await runChildCase(undefined);
  assert.equal(plain.realm.molisShelfSettingsBridge, undefined);
  plain.port.dispatchEvent(Object.assign(new Event("message"), { data: { type: "bridge-event", name: "molis:shelf-refresh", detail: { item_ids: ["x"] } } }));
  assert.deepEqual(plain.dispatched, []);

  // 2. With config.bridge, global methods proxy over port, allowlisted events dispatch, forged events drop, and dispose cleans up.
  const bridged = await runChildCase({
    globalName: "molisShelfSettingsBridge",
    methods: ["invoke", "notifyRefresh", "constructor"],
    events: ["molis:shelf-refresh"],
  });
  const api = bridged.realm.molisShelfSettingsBridge as Record<string, (...args: unknown[]) => Promise<unknown>>;
  assert.ok(api);
  assert.equal(typeof api.invoke, "function");
  assert.equal(typeof api.notifyRefresh, "function");
  assert.equal(Object.hasOwn(api, "constructor"), false);

  const pendingInvoke = api.invoke!("shelf_hotkey_status");
  const sent = bridged.posted.find(m => m.type === "bridge") as Extract<FrameUp, { type: "bridge" }> | undefined;
  assert.deepEqual(sent && JSON.parse(JSON.stringify(sent)), { type: "bridge", id: 1, method: "invoke", args: ["shelf_hotkey_status"] });
  bridged.port.dispatchEvent(Object.assign(new Event("message"), { data: { type: "bridge-result", id: 1, value: { ready: true } } }));
  assert.deepEqual(await pendingInvoke, { ready: true });

  bridged.port.dispatchEvent(Object.assign(new Event("message"), { data: { type: "bridge-event", name: "molis:shelf-refresh", detail: { item_ids: ["i-1"] } } }));
  bridged.port.dispatchEvent(Object.assign(new Event("message"), { data: { type: "bridge-event", name: "molis:assistant-message", detail: { forged: true } } }));
  bridged.port.dispatchEvent(Object.assign(new Event("message"), { data: { type: "bridge-event", name: "constructor", detail: null } }));
  assert.deepEqual(bridged.dispatched, [{ type: "molis:shelf-refresh", detail: { item_ids: ["i-1"] } }]);

  const pendingOnDispose = api.invoke!("shelf_setup_status");
  bridged.port.dispatchEvent(Object.assign(new Event("message"), { data: { type: "dispose" } }));
  assert.equal(await pendingOnDispose, null);
  assert.equal(bridged.realm.molisShelfSettingsBridge, undefined);
});

test("PG-113 a page registers an operation on its files with the Host before the shell is asked, and a refused registration asks nothing of it", async t => {
  const steps: unknown[] = [], posted: Array<{ id: number; error?: string }> = [];
  let register = async () => ({});
  const before = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, writable: true,
    value: { frameElement: null, __TAURI__: { core: { invoke: async (name: string) => { steps.push(name); } } } } });
  Object.assign(globalThis, { molisWorkRequest: async (path: string, options: { body: unknown; headers: unknown }) => { steps.push([path, options.body, options.headers]); return register(); } });
  t.after(() => {
    Reflect.deleteProperty(globalThis, "molisWorkRequest");
    if (before) Object.defineProperty(globalThis, "window", before); else Reflect.deleteProperty(globalThis, "window");
  });
  let current = true;
  const scope = { alive: true, assertCurrent() { if (!current) throw new Error("View closed"); } } as unknown as FrameScope;
  const port = { postMessage: (message: { id: number; error?: string }) => { posted.push(message); } } as unknown as MessagePort;
  const drag = (id: number) => handoffPageFiles(port, scope, "page-1", path => `/projects/p1${path}`, { type: "native-files", id, operation: "drag", paths: ["b.txt", "a.txt"], itemIds: ["one"] }, () => true);
  const registration = ["/projects/p1/api/host/plugin-page-files", { operation: "drag", paths: ["b.txt", "a.txt"] }, { "x-molis-plugin-page": "page-1" }];
  await drag(1);
  assert.deepEqual(steps.splice(0), [registration, "files_drag_out"]);
  register = async () => { throw new Error("Refused"); };
  await drag(2);
  assert.deepEqual(steps.splice(0), [registration]);
  register = async () => { current = false; return {}; };
  await drag(3);
  assert.deepEqual(steps.splice(0), [registration], "a page that closed meanwhile starts nothing");
  assert.deepEqual(posted.map(message => [message.id, message.error]), [[1, undefined], [2, "Refused"], [3, "View closed"]]);
});
