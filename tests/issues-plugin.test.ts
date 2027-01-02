import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { DraftStore } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FakeDocument, type FakeElement } from "./fixtures/fake-page.js";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import type { IssueImage, IssuesPage, IssueSummary, Pending, Scope } from "../plugins/native/issues/src/browser/types.js";

// The Issues browser modules read `globalThis.t` and `globalThis.say` once at module load time.
Object.assign(globalThis, {
  t: Object.assign(
    (key: string) => `[${key}]`,
    { text: (key: string, args?: Record<string, unknown>) => (args ? `[${key}:${JSON.stringify(args)}]` : `[${key}]`) },
  ),
  say: { text: (ref: { key: string }) => `[${ref.key}]` },
});
installTextForTest({ locale: "zh", packs: [shippedPagePack("workbench", "zh")] });
const { installImages, removeIssueImage } = await import("../plugins/native/issues/src/browser/images.js");
const { installList } = await import("../plugins/native/issues/src/browser/list.js");
const { renderIssuesWorkbench } = await import("../plugins/native/issues/src/browser/workbench.js");
const { invalidNamingNote, issueNoteText } = await import("../plugins/native/issues/src/browser/note.js");

const DRAFT_KEY = "issue-draft-pictures";

interface SharedDraftStorage extends UiPageDrafts {
  readonly saved: Map<string, string>;
  casConflicts: number;
}

function createSharedDrafts(initial?: IssueImage[]): SharedDraftStorage {
  const saved = new Map<string, string>();
  if (initial !== undefined) saved.set(DRAFT_KEY, JSON.stringify(initial));
  const storage: SharedDraftStorage = {
    saved,
    casConflicts: 0,
    async read(key: string) { return saved.get(key) ?? null; },
    async write(key: string, value: string | null) {
      if (value === null) saved.delete(key); else saved.set(key, value);
    },
    async compareAndSwap(key: string, expected: string | null, value: string | null) {
      if ((saved.get(key) ?? null) !== expected) {
        storage.casConflicts += 1;
        return false;
      }
      if (value === null) saved.delete(key); else saved.set(key, value);
      return true;
    },
  };
  return storage;
}

interface FakeButton {
  hasAttribute(name: string): boolean;
  closest(selector: string): unknown;
  focus(): void;
}

interface FakeFigure {
  parentElement: FakeThumbsBox | null;
  readonly removeButton: FakeButton;
  readonly nextElementSibling: FakeFigure | null;
  readonly previousElementSibling: FakeFigure | null;
  closest(selector: string): unknown;
  contains(node: unknown): boolean;
  querySelector(selector: string): FakeButton | null;
  remove(): void;
}

interface FakeThumbsBox {
  children: FakeFigure[];
  readonly childElementCount: number;
  innerHTML: string;
}

function createFakeForm() {
  const tip = {
    textContent: "",
    classes: new Set<string>(),
    classList: {
      toggle(name: string, force?: boolean) {
        const on = force === undefined ? !tip.classes.has(name) : force;
        if (on) tip.classes.add(name); else tip.classes.delete(name);
      },
      add(name: string) { tip.classes.add(name); },
    },
  };
  return {
    tip,
    querySelector(selector: string) {
      if (selector === "[data-issue-tip]") return tip;
      return null;
    },
  };
}

function createFakeThumbsBox(ownerForm: unknown): FakeThumbsBox {
  let html = "";
  const makeFigure = (): FakeFigure => {
    const figure: FakeFigure = {
      parentElement: box,
      removeButton: {
        hasAttribute: (name: string) => name === "data-remove",
        closest(selector: string) {
          if (selector === "button") return figure.removeButton;
          if (selector === "figure") return figure;
          if (selector === "form") return ownerForm;
          return null;
        },
        focus() {},
      },
      get nextElementSibling() {
        const index = box.children.indexOf(figure);
        return index >= 0 ? (box.children[index + 1] ?? null) : null;
      },
      get previousElementSibling() {
        const index = box.children.indexOf(figure);
        return index > 0 ? (box.children[index - 1] ?? null) : null;
      },
      closest(selector: string) { return selector === "form" ? ownerForm : null; },
      contains() { return false; },
      querySelector(selector: string) { return selector === "[data-remove]" ? figure.removeButton : null; },
      remove() {
        const index = box.children.indexOf(figure);
        if (index >= 0) box.children.splice(index, 1);
        figure.parentElement = null;
      },
    };
    return figure;
  };
  const box: FakeThumbsBox = {
    children: [],
    get childElementCount() { return box.children.length; },
    get innerHTML() { return html; },
    set innerHTML(next: string) {
      html = next;
      const count = (next.match(/<figure>/gu) ?? []).length;
      box.children = Array.from({ length: count }, makeFigure);
    },
  };
  return box;
}

function installBrowserGlobals(t: TestContext): void {
  const hadDocument = Object.hasOwn(globalThis, "document");
  const prevDocument = Reflect.get(globalThis, "document");
  const hadWindow = Object.hasOwn(globalThis, "window");
  const prevWindow = Reflect.get(globalThis, "window");
  Reflect.set(globalThis, "document", { activeElement: null });
  Reflect.set(globalThis, "window", {});
  t.after(() => {
    if (hadDocument) Reflect.set(globalThis, "document", prevDocument); else Reflect.deleteProperty(globalThis, "document");
    if (hadWindow) Reflect.set(globalThis, "window", prevWindow); else Reflect.deleteProperty(globalThis, "window");
  });
}

async function mountIssuesImages(t: TestContext, storage: SharedDraftStorage) {
  installBrowserGlobals(t);
  const listeners = new Map<unknown, Map<string, Array<(event: unknown) => void>>>();
  const root = { querySelectorAll: () => [] };
  const composer = createFakeForm();
  const editor = createFakeForm();
  const thumbs = createFakeThumbsBox(composer);
  const editShots = createFakeThumbsBox(editor);
  const files = { files: [], value: "", click() {} };
  const previewImg = {};
  const previewBox = { querySelector: (selector: string) => (selector === "img" ? previewImg : null), scrollTo() {} };
  const preview = { querySelector: (selector: string) => (selector === "[data-issue-picture]" ? previewBox : null) };
  const elements: Record<string, unknown> = {
    thumbs,
    "edit-shots": editShots,
    files,
    preview,
    zoom: { hidden: false, textContent: "" },
  };
  const runs: Promise<unknown>[] = [];
  const failures: unknown[] = [];
  const drafts = new DraftStore(storage);
  const scope = {
    alive: true,
    listen(target: EventTarget, name: string, callback: (event: Event) => void) {
      let byEvent = listeners.get(target);
      if (!byEvent) { byEvent = new Map(); listeners.set(target, byEvent); }
      let list = byEvent.get(name);
      if (!list) { list = []; byEvent.set(name, list); }
      list.push(callback as (event: unknown) => void);
      return () => {};
    },
    own() { return () => {}; },
    timeout() { return 0; },
    clearTimeout() {},
  } as unknown as Scope;

  const state = {
    images: [] as IssueImage[],
    edits: [] as IssueImage[],
    current: null,
    editing: false,
    importing: 0,
    restoring: true,
  };
  const page = {
    scope,
    drafts,
    state,
    el: { root, composer, editor, detail: { hidden: true } },
    composerDraft: { restore: async () => false },
    $: (key: string) => {
      const found = elements[key];
      if (!found) throw new Error(`missing fake element: ${key}`);
      return found;
    },
    ready() {},
    run(work: () => Promise<unknown>) {
      const done = Promise.resolve().then(work).catch((error: unknown) => { failures.push(error); });
      runs.push(done);
    },
  } as unknown as IssuesPage;

  installImages(page);
  // Wait for initial draft restore (`restored` microtask chain).
  for (let i = 0; i < 6 && state.restoring; i += 1) await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(state.restoring, false);

  return {
    page,
    state,
    thumbs,
    failures,
    async clickRemove(index: number) {
      const figure = thumbs.children[index];
      assert.ok(figure, `expected thumbnail figure at index ${index}`);
      for (const listener of listeners.get(root)?.get("click") ?? []) {
        listener({ target: figure.removeButton });
      }
      while (runs.length) {
        const batch = runs.splice(0);
        await Promise.all(batch);
      }
    },
  };
}

const shot = (name: string, payload: string): IssueImage => ({
  name,
  data_url: `data:image/png;base64,${Buffer.from(payload).toString("base64")}`,
});

test("P2-5c deleting a screenshot stays deleted after a concurrent-view DraftStore CAS retry parses fresh clones", async (t) => {
  const first = shot("first.png", "png-first");
  const second = shot("second.png", "png-second");
  const addedElsewhere = shot("elsewhere.png", "png-elsewhere");
  const storage = createSharedDrafts([first, second]);
  const view1 = await mountIssuesImages(t, storage);
  assert.deepEqual(view1.state.images, [first, second]);
  assert.equal(view1.thumbs.childElementCount, 2);

  // Another view updates the shared draft before view 1's delete CAS runs, forcing DraftStore.update to retry on JSON.parse clones.
  const view2 = new DraftStore(storage);
  await (await view2.update<IssueImage[]>(DRAFT_KEY, (items) => [...(items ?? []), addedElsewhere])).saved;

  await view1.clickRemove(0);
  assert.deepEqual(view1.failures, []);
  assert.equal(storage.casConflicts, 1, "delete must exercise the DraftChanged CAS retry path");
  assert.deepEqual(view1.state.images, [second, addedElsewhere]);
  assert.deepEqual(JSON.parse(storage.saved.get(DRAFT_KEY) ?? "null"), [second, addedElsewhere]);
  assert.equal(view1.thumbs.childElementCount, 2);
});

test("P2-5c CAS retry still deletes the screenshot when another view shifted its index", async (t) => {
  const first = shot("first.png", "png-first");
  const second = shot("second.png", "png-second");
  const prependedElsewhere = shot("prepended.png", "png-prepended");
  const storage = createSharedDrafts([first, second]);
  const view1 = await mountIssuesImages(t, storage);

  const view2 = new DraftStore(storage);
  await (await view2.update<IssueImage[]>(DRAFT_KEY, (items) => [prependedElsewhere, ...(items ?? [])])).saved;

  await view1.clickRemove(0);
  assert.deepEqual(view1.failures, []);
  assert.equal(storage.casConflicts, 1);
  assert.deepEqual(view1.state.images, [prependedElsewhere, second]);
  assert.deepEqual(JSON.parse(storage.saved.get(DRAFT_KEY) ?? "null"), [prependedElsewhere, second]);
});

test("P2-5c deleting one of two identical screenshots removes only one copy even across a CAS retry", async (t) => {
  const dupA = shot("dup.png", "same-bytes");
  const other = shot("other.png", "other-bytes");
  const dupB = shot("dup.png", "same-bytes");
  const addedElsewhere = shot("added.png", "added-bytes");
  const storage = createSharedDrafts([dupA, other, dupB]);
  const view1 = await mountIssuesImages(t, storage);

  const view2 = new DraftStore(storage);
  await (await view2.update<IssueImage[]>(DRAFT_KEY, (items) => [...(items ?? []), addedElsewhere])).saved;

  // Delete the second copy (index 2); only that copy is removed and the earlier identical screenshot stays intact.
  await view1.clickRemove(2);
  assert.deepEqual(view1.failures, []);
  assert.equal(storage.casConflicts, 1);
  assert.deepEqual(view1.state.images, [dupA, other, addedElsewhere]);
  assert.deepEqual(JSON.parse(storage.saved.get(DRAFT_KEY) ?? "null"), [dupA, other, addedElsewhere]);

  // Deleting one of two identical screenshots after another view removed an earlier item (shifting index out of range) still removes only one copy.
  const shiftedStorage = createSharedDrafts([dupA, other, dupB]);
  const shiftedView = await mountIssuesImages(t, shiftedStorage);
  await (await new DraftStore(shiftedStorage).update<IssueImage[]>(DRAFT_KEY, () => [dupA, dupB])).saved;
  await shiftedView.clickRemove(2);
  assert.deepEqual(shiftedView.failures, []);
  assert.equal(shiftedStorage.casConflicts, 1);
  assert.deepEqual(shiftedView.state.images, [dupA]);
  assert.deepEqual(JSON.parse(shiftedStorage.saved.get(DRAFT_KEY) ?? "null"), [dupA]);

  // Deleting an image already removed by another view leaves unrelated screenshots intact.
  assert.deepEqual(removeIssueImage([other], dupA, 0), [other]);
});

test("104-1b the Issues page note keeps a refused reply's facts and names the platform's sentence for a cut-short one", () => {
  const text = '  {"status":"named",\r\n"title":"保存  🟢 后内容消失  ';
  const cut = JSON.parse(JSON.stringify(invalidNamingNote({ body: { code: "issues.model_reply_invalid", error: "", details: { json_invalid: true, text, truncated: true } } })));
  assert.deepEqual(cut, { reply: text, json_invalid: true as const, truncated: true as const });
  assert.equal(issueNoteText(cut), "[common.model.answer-truncated]");
  const invalid = invalidNamingNote({ body: { code: "issues.model_reply_invalid", error: "", details: { json_invalid: true, text } } });
  assert.deepEqual(invalid, { reply: text, json_invalid: true });
  assert.equal(issueNoteText(invalid), "[issues.naming.incomplete-answer]");
  const validCutText = '{"status":"named","title":"Half cut","type":"bug"}';
  const validCut = invalidNamingNote({ body: { code: "issues.model_reply_invalid", error: "", details: { json_invalid: false, text: validCutText, truncated: true } } });
  assert.deepEqual(validCut, { reply: validCutText, truncated: true });
  assert.equal(issueNoteText(validCut), "[common.model.answer-truncated]");
});

type ShowCall = { target: FakeElement; error: unknown; fallback: string; actions?: { retry?: () => void; check_result?: () => void } };

function withFakeGlobals(t: TestContext, overrides: Record<string, unknown>): void {
  const saved = new Map<string, { had: boolean; value: unknown }>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, { had: Object.hasOwn(globalThis, key), value: Reflect.get(globalThis, key) });
    Reflect.set(globalThis, key, value);
  }
  t.after(() => {
    for (const [key, entry] of saved) {
      if (entry.had) Reflect.set(globalThis, key, entry.value);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
}

function makeListPage(dom: FakeDocument, api: IssuesPage["api"]) {
  const controller = new AbortController();
  const list = dom.createElement("ol");
  list.setAttribute("aria-busy", "true");
  const listError = dom.createElement("p");
  listError.hidden = true;
  const more = dom.createElement("button");
  more.hidden = true;
  const elements: Record<string, FakeElement> = { list, "list-error": listError, more };
  const root = dom.createElement("div");
  root.append(listError, list, more);
  const page = {
    el: { root, list, desc: dom.createElement("textarea") },
    state: {
      rows: [] as IssueSummary[], next: null as string | null, pending: [] as Pending[],
      current: null, editing: false, saving: false, images: [], edits: [],
      fresh: null, dirtyRows: new Set<string>(), readEpoch: 0, reported: "",
      importing: 0, restoring: false, review: null, held: new Set<string>(),
    },
    host: { status() {} },
    scope: { alive: true, signal: controller.signal, assertCurrent() {} },
    mac: true,
    $: (key: string) => elements[key]!,
    api,
    remember() {},
    run: (work: () => Promise<unknown>) => { void work(); },
  } as unknown as IssuesPage;
  installList(page);
  return { page, list, listError, more };
}

test("P1-69 workbench declares a hidden list error banner alongside the list", (t) => {
  const dom = new FakeDocument("zh");
  withFakeGlobals(t, { document: dom, window: { addEventListener() {} } });
  const root = dom.createElement("div") as unknown as HTMLElement;
  renderIssuesWorkbench(root, true);
  assert.ok(root.hasAttribute("data-issue-side"));
  renderIssuesWorkbench(root, false);
  assert.equal(root.hasAttribute("data-issue-side"), false);
  assert.match(root.innerHTML, /data-issue-list-error[^>]*\bhidden\b/);
  const listIndex = root.innerHTML.search(/\bdata-issue-list(?=[\s>])/);
  assert.ok(listIndex > root.innerHTML.indexOf("data-issue-list-error"));
});

test("P1-69 refreshList preserves pending drafts and saved rows on 500 and hides the banner after retry succeeds", async (t) => {
  const dom = new FakeDocument("zh");
  const shows: ShowCall[] = [];
  withFakeGlobals(t, {
    document: dom,
    window: { addEventListener() {} },
    CSS: { escape: (value: string) => value },
    molisWorkRequest: {
      show(target: FakeElement, error: unknown, fallback: string, actions?: ShowCall["actions"]) {
        shows.push({ target, error, fallback, actions });
      },
    },
  });
  let fail = true;
  const saved: IssueSummary = {
    id: "saved-1", title: "Saved title", type: "bug", description: "Saved description", image_count: 0, submitter_id: "owner",
    entered_via: "manual", created_at: "2026-12-19T10:00:00.000Z", updated_at: "2026-12-19T10:00:00.000Z",
    version: 1, context: { recorded_at: "2026-12-19T10:00:00.000Z", page: null, caller: { actor_id: "owner", audience: "user" } },
  };
  const draft: Pending = {
    id: "draft-1", text: "Unsaved draft words", images: [], page: null,
    state: "attention", kind: "failed", note: { text: { owner: "1af96624-4c5a-46a1-a53e-e5e5c6fdb973", key: "issues.capture.failed" } },
  };
  const { page, list, listError, more } = makeListPage(dom, async () => {
    if (fail) throw Object.assign(new Error("Internal Server Error"), { status: 500 });
    return { items: [saved], next_cursor: null } as never;
  });

  // Blank initial failure keeps the centered error inside the list.
  await page.refreshList(page.scope.signal);
  assert.equal(list.hasAttribute("aria-busy"), false);
  assert.equal(list.children.length, 1);
  assert.equal(list.children[0]?.className, "issues-empty");
  assert.equal(listError.hidden, true);
  assert.equal(more.hidden, true);
  assert.equal(shows.at(-1)?.target, list.children[0]);

  // Background refresh failure with an unsaved draft and loaded row keeps both clickable rows and shows the retry banner.
  shows.length = 0;
  page.state.pending = [draft];
  page.state.rows = [saved];
  page.state.next = "cursor-2";
  await page.refreshList(page.scope.signal);
  assert.equal(list.hasAttribute("aria-busy"), false);
  assert.match(list.innerHTML, /data-issue-id="draft-1"[^>]*data-state="held"/);
  assert.match(list.innerHTML, /Unsaved draft words/);
  assert.match(list.innerHTML, /data-issue-id="saved-1"/);
  assert.equal(list.querySelectorAll("[data-issue-id]").length, 2, "error line must not replace the rendered list rows");
  assert.equal(more.hidden, false, "pagination state stays intact on transient refresh failure");
  assert.equal(listError.hidden, false);
  assert.equal(shows.at(-1)?.target, listError);
  assert.equal(typeof shows.at(-1)?.actions?.retry, "function");

  // Retry succeeds: banner clears and hides, refreshed rows render.
  fail = false;
  shows.at(-1)!.actions!.retry!();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(listError.hidden, true);
  assert.equal(listError.children.length, 0);
  assert.equal(more.hidden, true);
  assert.match(list.innerHTML, /data-issue-id="draft-1"/);
  assert.match(list.innerHTML, /data-issue-id="saved-1"/);
});

test("P2-9 Issues filter guards IME Escape, clears stale filter text on empty/reload, and uses .mw-input", async (t) => {
  const makeControl = () => {
    const target = new EventTarget();
    const attrs = new Map<string, string>();
    return Object.assign(target, {
      hidden: true, value: "", textContent: "", innerHTML: "",
      dataset: {} as Record<string, string>,
      focused: 0,
      focus() { this.focused += 1; },
      setAttribute(k: string, v: string) { attrs.set(k, v); },
      getAttribute(k: string) { return attrs.get(k) ?? null; },
      removeAttribute(k: string) { attrs.delete(k); },
      contains: () => false,
      closest: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      replaceChildren() {},
    });
  };
  const filter = makeControl(), find = makeControl(), status = makeControl(), recent = makeControl(), list = makeControl(), more = makeControl(), listError = makeControl();
  const doc = Object.assign(new EventTarget(), { activeElement: filter as unknown });
  withFakeGlobals(t, {
    document: doc,
    window: new EventTarget(),
    format: { date: (s: string) => s },
  });

  let renderedHtml = "";
  const fakeWorkbench = { dataset: {} as Record<string, string>, toggleAttribute() {}, set innerHTML(v: string) { renderedHtml = v; }, get innerHTML() { return renderedHtml; } };
  renderIssuesWorkbench(fakeWorkbench as unknown as HTMLElement, true);
  assert.match(renderedHtml, /<input class="mw-input" type="search" data-issue-filter\b/u, "side filter input includes .mw-input");

  recent.hidden = false;
  recent.querySelector = ((sel: string) => sel === "[data-issue-filter]" ? filter : sel === "[data-issue-find]" ? find : sel === "[role=status]" ? status : null) as never;
  const root = Object.assign(makeControl(), {
    querySelector: (sel: string) => sel === ".issues-recent" ? recent : null,
  });
  const ac = new AbortController();
  const state = {
    rows: [{ id: "i1", title: "Alpha", type: "bug", created_at: new Date().toISOString(), image_count: 0 }],
    next: null, pending: [] as unknown[], fresh: null as string | null, reported: "",
  };
  let nextItems = state.rows;
  const page: Record<string, unknown> = {
    el: { root, list, desc: makeControl() },
    state,
    host: { status() {} },
    mac: true,
    scope: { signal: ac.signal, alive: true, assertCurrent() {} },
    $: (k: string) => k === "more" ? more : listError,
    remember() {},
    api: async () => ({ items: nextItems, next_cursor: null }),
  };
  installList(page as never);

  // Open filter and type a query.
  find.dispatchEvent(new Event("click"));
  assert.equal(filter.hidden, false);
  assert.equal(find.getAttribute("aria-expanded"), "true");
  filter.value = "alpha";
  filter.dispatchEvent(new Event("input"));

  // WebKit IME compositionend tail must suppress Escape so IME cancel does not close the filter.
  const stamped = (type: string, timeStamp: number, extra: Record<string, unknown> = {}) => {
    const event = Object.assign(new Event(type), extra);
    Object.defineProperty(event, "timeStamp", { value: timeStamp });
    return event;
  };
  const now = performance.now();
  filter.dispatchEvent(stamped("compositionstart", now));
  filter.dispatchEvent(stamped("compositionend", now + 5));
  filter.dispatchEvent(stamped("keydown", now + 20, { key: "Escape", isComposing: false }));
  assert.equal(filter.hidden, false, "IME compositionend tail Escape must not close filter");
  assert.equal(filter.value, "alpha");

  // Emptying the list must clear stale filter text and reset hidden/aria-expanded.
  state.rows = [];
  (page.render as () => void)();
  assert.equal(recent.hidden, true);
  assert.equal(filter.hidden, true, "empty list hides filter");
  assert.equal(filter.value, "", "empty list clears stale filter text");
  assert.equal(find.getAttribute("aria-expanded"), "false");

  // Reloading list while filter is not focused clears stale filter text too.
  state.rows = [{ id: "i1", title: "Alpha", type: "bug", created_at: new Date().toISOString(), image_count: 0 }];
  (page.render as () => void)();
  find.dispatchEvent(new Event("click"));
  filter.value = "stale";
  doc.activeElement = root;
  nextItems = [{ id: "i2", title: "Beta", type: "bug", created_at: new Date().toISOString(), image_count: 0 }];
  await (page.refreshList as (signal: AbortSignal) => Promise<void>)(ac.signal);
  assert.equal(filter.hidden, true, "full reload while blurred resets filter");
  assert.equal(filter.value, "", "full reload clears stale filter text");
  ac.abort();
});
