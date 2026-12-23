import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { UiPageDrafts } from "@molis-ai/molis-work-contracts/platform/ui";
import { DraftStore } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type { IssueImage, IssuesPage, Scope } from "../plugins/native/issues/src/browser/types.js";

// The Issues browser modules read `globalThis.t` once at module load time.
Reflect.set(globalThis, "t", {
  text: (key: string, args?: Record<string, unknown>) => (args ? `${key}:${JSON.stringify(args)}` : key),
});
const { installImages, removeIssueImage } = await import("../plugins/native/issues/src/browser/images.js");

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
