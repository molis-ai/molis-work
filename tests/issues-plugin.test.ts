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
const { installCapture } = await import("../plugins/native/issues/src/browser/detail.js");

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

async function submission(t: TestContext, storage: SharedDraftStorage, fail: boolean) {
  const { page } = await mountIssuesImages(t, storage);
  const started = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const prepared: { description: string; images: IssueImage[] }[] = [];
  Object.assign(page.state, { pending: [], held: new Set() });
  Object.assign(page.el, { desc: { value: "First report", focus() {} } });
  Object.assign(page.composerDraft, { clear() {} });
  Object.assign(page, {
    render() {}, fit() {}, host: {},
    async api(path: string, data: typeof prepared[number]) {
      if (path === "name-draft") return { status: "needs_type", title: "Choose a type" };
      assert.equal(path, "prepare");
      prepared.push(data);
      if (prepared.length === 1) {
        started.resolve();
        await gate.promise;
        if (fail) throw new Error("Preparation failed");
      }
    },
  });
  installCapture(page);
  return { page, started: started.promise, release: gate.resolve, prepared };
}

for (const fail of [false, true]) {
  test("Issues keeps submitted screenshots out of the next report when preparation " + (fail ? "fails" : "is slow"), async t => {
    const first = shot("first.png", "first"), second = shot("second.png", "second");
    const storage = createSharedDrafts([first]);
    const { page, started, release, prepared } = await submission(t, storage, fail);
    const previous = page.submit();
    await started;
    if (fail) { release(); await previous; }
    page.el.desc.value = "Second report";
    await page.pictures(items => [...items, second]);
    await page.submit();
    release();
    await previous;
    assert.deepEqual(prepared.map(item => [item.description, item.images]), [
      ["First report", [first]], ["Second report", [second]],
    ]);
    assert.deepEqual(page.state.pending.map(item => [item.text, item.images]), [
      ["Second report", [second]], ["First report", [first]],
    ]);
    assert.deepEqual((await mountIssuesImages(t, storage)).state.images, []);
  });
}

test("Issues keeps screenshots added elsewhere and the same screenshot added again after submission", async t => {
  const first = shot("first.png", "first"), elsewhere = shot("other.png", "other");
  const storage = createSharedDrafts([first, first]);
  const { page, started, release, prepared } = await submission(t, storage, false);
  await (await new DraftStore(storage).update<IssueImage[]>(DRAFT_KEY, items => [...(items ?? []), elsewhere])).saved;
  const previous = page.submit();
  await started;
  await page.pictures(items => [...items, first]);
  release();
  await previous;
  assert.deepEqual(prepared[0]?.images, [first, first]);
  assert.deepEqual(page.state.images, [elsewhere, first]);
  assert.deepEqual((await mountIssuesImages(t, storage)).state.images, [elsewhere, first]);
});

test("Issues shows a local screenshot draft failure and keeps the pending report before asking a model", async t => {
  const first = shot("first.png", "first");
  const storage = createSharedDrafts([first]);
  const { page, release, prepared } = await submission(t, storage, false);
  storage.compareAndSwap = async () => { throw new Error("Cannot write"); };
  release();
  await page.submit();
  assert.deepEqual(prepared, []);
  assert.deepEqual(page.state.images, [first]);
  assert.deepEqual(page.state.pending[0]?.images, [first]);
  assert.deepEqual(page.state.pending[0]?.text, "First report");
  const note = page.state.pending[0]?.note;
  assert.equal(typeof note === "object" && "text" in note && "key" in note.text && note.text.key, "issues.shots.draft-unsaved");
  assert.deepEqual((await mountIssuesImages(t, storage)).state.images, [first]);
});

async function captured(t: TestContext, storage: SharedDraftStorage) {
  const { page } = await submission(t, storage, false);
  let undo: (() => Promise<void>) | undefined;
  const notices: string[] = [];
  Object.assign(page.state, { rows: [] });
  Object.assign(page.composerDraft, { save() {} });
  Object.assign(page, {
    toast(text: string, callback?: () => Promise<void>) { notices.push(text); if (callback) undo = callback; },
    async api(path: string, data: { draft_id: string }) {
      if (path === "name-draft") return { status: "saved", issue: { id: data.draft_id, title: "First report", creation_token: "test" } };
      if (path === "prepare" || path === "discard") return {};
      throw new Error(path);
    },
  });
  await page.submit();
  assert.ok(undo);
  return { page, undo, notices };
}

for (const images of [[], [shot("first.png", "first")]]) {
  test("Issues undo with " + images.length + " original screenshots keeps another window's next draft intact", async t => {
    const storage = createSharedDrafts(images);
    const { page, undo, notices } = await captured(t, storage);
    const next = [shot("other.png", "other")];
    await (await new DraftStore(storage).update<IssueImage[]>(DRAFT_KEY, () => next)).saved;
    await undo();
    assert.deepEqual((await mountIssuesImages(t, storage)).state.images, next);
    assert.equal(page.el.desc.value, "");
    assert.equal(notices.at(-1), "issues.capture.undone");
  });
}

test("Issues undo waits for screenshot restoration before reporting success", async t => {
  const storage = createSharedDrafts([shot("first.png", "first")]);
  const { undo, notices, page } = await captured(t, storage);
  const compare = storage.compareAndSwap;
  storage.compareAndSwap = async () => { throw new Error("Cannot restore attachments"); };
  await undo();
  assert.equal(notices.includes("issues.capture.undone-restored"), false);
  assert.equal(notices.at(-1), "issues.capture.undone-unsaved");
  assert.equal(page.el.desc.value, "First report");
  assert.deepEqual(page.state.images, [shot("first.png", "first")]);
  assert.equal(page.drafts.unsaved, true);
  storage.compareAndSwap = compare;
  await page.pictures(items => [...items, shot("second.png", "second")]);
  assert.equal(page.drafts.unsaved, false);
  assert.deepEqual((await mountIssuesImages(t, storage)).state.images, [shot("first.png", "first"), shot("second.png", "second")]);
});

test("Issues undo keeps text entered while its screenshot draft write is pending", async t => {
  const storage = createSharedDrafts([shot("first.png", "first")]);
  const { page, undo, notices } = await captured(t, storage);
  const entered = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const compare = storage.compareAndSwap;
  storage.compareAndSwap = async (...args) => {
    entered.resolve();
    await gate.promise;
    return compare(...args);
  };
  const restoring = undo();
  await entered.promise;
  page.el.desc.value = "Different report";
  gate.resolve();
  await restoring;
  assert.equal(page.el.desc.value, "Different report");
  assert.deepEqual(page.state.images, []);
  assert.deepEqual((await mountIssuesImages(t, storage)).state.images, []);
  assert.equal(notices.at(-1), "issues.capture.undone");
});
