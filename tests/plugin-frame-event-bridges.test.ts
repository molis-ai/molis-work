import assert from "node:assert/strict";
import test from "node:test";
import { installEvents } from "../plugins/native/dataset/src/browser/events.js";
import type { DatasetPage } from "../plugins/native/dataset/src/browser/types.js";
import { dialogsClient } from "../plugins/native/goals/src/browser/dialogs.js";
import { lifecycleClient } from "../plugins/native/goals/src/browser/lifecycle.js";
import { renderSourceWorkbench } from "../plugins/native/feed/src/browser/workbench.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { chinesePagePacks, installPageClientText } from "./fixtures/page-text-packs.js";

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
    elements: { namedItem: (name: string) => name === "reason" ? trashReason : null },
    setAttribute() {},
  };

  let createDialogOpen = true;
  const createSubmit = makeButton();
  const createError = { hidden: true, textContent: "" };
  let createSubmitHandler: ((event: { preventDefault(): void }) => Promise<void>) | undefined;
  let createFormReset = false;
  const createForm = {
    dataset: {} as Record<string, string>,
    elements: { namedItem: () => null },
    addEventListener(type: string, fn: (event: { preventDefault(): void }) => Promise<void>) {
      if (type === "submit") createSubmitHandler = fn;
    },
    querySelector: (selector: string) => selector === 'button[type="submit"]' ? createSubmit : null,
    reset() { createFormReset = true; },
  };
  const createDialog = {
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

    const dialogs = dialogsClient({
      dialog: createDialog as unknown as HTMLDialogElement,
      form: createForm as unknown as HTMLFormElement,
      route: path => "/projects/p1" + path,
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

    // 1. Create goal closes dialog, resets form, re-enables submit, refreshes in place, and selects the created Goal.
    dialogs.bindGoalCreateEvents();
    await createSubmitHandler?.({ preventDefault() {} });
    assert.equal(createDialogOpen, false);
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
