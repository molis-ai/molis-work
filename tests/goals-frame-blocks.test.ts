import assert from "node:assert/strict";
import test from "node:test";
import type { UiFrameBlockTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { createFrameAssetPicker } from "../plugins/native/goals/src/browser/frame-surface.js";
import { fillBody, type FrameBlock } from "../plugins/native/goals/src/browser/frame-blocks.js";
import { frameContainerClient } from "../plugins/native/goals/src/browser/frame-container.js";
import { GOALS_PLUGIN_ID } from "../plugins/native/goals/src/identity.js";

// A minimal DOM: enough of an element for a frame block's article, its body and a read reply's template.
class FakeElement {
  readonly dataset: Record<string, string> = {};
  className = "";
  textContent = "";
  innerHTML = "";
  isConnected = true;
  children: unknown[] = [];
  constructor(private readonly found?: FakeElement) {}
  replaceChildren(...nodes: unknown[]) { this.children = nodes; }
  querySelector() { return this.found ?? null; }
  get content() { return { querySelector: () => new FakeElement(), firstElementChild: null }; }
}

const withFakeDocument = (t: test.TestContext) => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const saved = { document: scope.document, t: scope.t };
  scope.document = { createElement: () => new FakeElement(), querySelectorAll: () => [] };
  scope.t = { text: (key: string) => key };
  t.after(() => { scope.document = saved.document; scope.t = saved.t; });
};

const block: FrameBlock = { id: "block-1", kind: "notes", itemId: "note-1", readingSurface: "notes", readingObject: "note-1", title: "Note", x: 0, y: 0 };

test("91B-0b board choices stay in their place while the same Goal keeps its camera across places in one project", t => {
  const scope = globalThis as unknown as Record<string, unknown>;
  const saved = { document: scope.document, window: scope.window, localStorage: scope.localStorage, sessionStorage: scope.sessionStorage, CSS: scope.CSS, t: scope.t, Element: scope.Element };
  t.after(() => { Object.assign(scope, saved); });
  const local = new Map<string, string>(), session = new Map<string, string>();
  const storage = (values: Map<string, string>) => ({
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
  });
  Object.assign(scope, {
    localStorage: storage(local), sessionStorage: storage(session),
    CSS: { escape: String }, t: { text: (key: string) => key }, Element: EventTarget,
  });
  const mount = (project: string, place: string, ids = ["A", "B"]) => {
    const nodes = new Map<string, ReturnType<typeof node>>();
    function node() {
      return Object.assign(new EventTarget(), {
        hidden: false, dataset: {} as Record<string, string>, style: {} as Record<string, string>,
        querySelector: (selector: string): EventTarget | null => nodes.get(selector) ?? null,
        querySelectorAll: () => [], closest: () => null, replaceChildren() {},
      });
    }
    for (const name of ["goal-canvas-shell", "goal-frame-surface", "frame-canvas", "frame-world", "frame-picker", "frame-picker-search", "frame-picker-kind", "frame-picker-list"]) {
      nodes.set("[data-" + name + "]", node());
    }
    const shell = nodes.get("[data-goal-canvas-shell]")!;
    scope.document = Object.assign(node(), { body: { dataset: { boardView: "current" } } });
    scope.window = new EventTarget();
    const container = frameContainerClient({
      get placeKey() { return place; }, getProjectId: () => project, getSurface: () => GOALS_PLUGIN_ID,
      visibleGoals: () => ids.map(goal_id => ({ goal: { goal_id, title: goal_id } })),
      showToast() {}, frameAssets: async () => ({ list: async () => [], resolve: async asset => asset, drag: async () => undefined }),
      setWorkSurface() {},
      setWorkspaceMode() {}, setMobileView() {}, applySelection() {}, locateGraphNode() {}, readBlock: async () => assert.fail("no block is open"),
    });
    return {
      container, shell, move(to: string) { place = to; container.restore(); },
      pan() { nodes.get("[data-frame-canvas]")!.dispatchEvent(Object.assign(new Event("wheel"), { deltaX: 40, deltaY: 10 })); },
      camera() { return nodes.get("[data-frame-world]")!.style.transform; },
    };
  };
  const first = mount("project", "right");
  first.container.showList();
  first.move("left");
  first.container.showCanvas();
  first.container.showGoalFrame("A");
  const initial = first.camera();
  first.pan();
  const moved = first.camera();
  assert.notEqual(moved, initial);
  first.move("right");
  assert.equal(first.container.isFrameTabActive(), false);
  assert.equal(first.shell.dataset.boardView, "list");
  first.container.showKanban();
  first.move("left");
  assert.equal(first.shell.dataset.boardView, "canvas");
  const copy = mount("project", "right");
  assert.equal(copy.shell.dataset.boardView, "kanban");
  copy.container.showGoalFrame("A");
  assert.equal(copy.camera(), moved);
  copy.container.showGoalFrame("B");
  assert.equal(copy.camera(), initial);
  const persistentKeys = local.size;
  const fresh = mount("project", "new");
  assert.equal(fresh.shell.dataset.boardView, "kanban");
  fresh.container.showCanvas();
  assert.equal(local.size, persistentKeys, "a new place adds no persistent layout key");
  session.clear();
  const restarted = mount("project", "right");
  assert.equal(restarted.shell.dataset.boardView, "canvas");
  restarted.container.showGoalFrame("A");
  assert.equal(restarted.camera(), moved);
  const other = mount("other", "left");
  assert.equal(other.shell.dataset.boardView, "list");
  other.container.showGoalFrame("A");
  assert.equal(other.camera(), initial);

  const ids = ["list", "canvas", "kanban", "constructor", "__proto__"];
  const overlap = mount("overlap", "right", ids);
  overlap.container.showKanban();
  for (const id of ids) {
    assert.equal(overlap.container.showGoalFrame(id), true);
    assert.equal(overlap.container.isFrameTabActive(), true);
    assert.equal(overlap.container.isKanbanTabActive(), false);
    assert.equal(overlap.camera(), initial);
    overlap.pan();
    assert.equal(overlap.camera(), moved);
    overlap.container.releaseFrame();
    assert.equal(overlap.container.isKanbanTabActive(), true);
  }
  const restored = ids.pop()!;
  overlap.container.sync();
  assert.equal(overlap.container.showGoalFrame(restored), false);
  ids.push(restored);
  assert.equal(overlap.container.showGoalFrame(restored), true);
  assert.equal(overlap.camera(), moved, "showing a goal again reloads its saved camera");
});

// BL-frame-container-double-read: a frame redraw rebuilds every block's article while an opened block's body is still being
// read. The new body joins the read under way; once that read settles, opening the block again asks the owner afresh.
test("BL-frame-container-double-read a redraw during a block read does not read its owner again", async t => {
  withFakeDocument(t);
  const reads: UiFrameBlockTarget[] = [];
  const pending: Array<(html: string) => void> = [];
  const answer = (html: string) => { for (const resolve of pending.splice(0)) resolve(html); };
  const readBlock = (target: UiFrameBlockTarget) => { reads.push(target); return new Promise<string>(resolve => { pending.push(resolve); }); };
  const before = new FakeElement(new FakeElement());
  const after = new FakeElement(new FakeElement());
  const first = fillBody(before as unknown as HTMLElement, block, readBlock);
  const redrawn = fillBody(after as unknown as HTMLElement, block, readBlock);
  answer("<article data-frame-reading></article>");
  await Promise.all([first, redrawn]);
  assert.deepEqual(reads, [{ kind: "stage", surface: "notes", objectId: "note-1" }], "both bodies share one read");
  const body = (article: FakeElement) => article.querySelector() as FakeElement;
  assert.equal(body(after).dataset.loaded, "notes:note-1", "the redrawn body shows the shared reply");

  const again = fillBody(new FakeElement(new FakeElement()) as unknown as HTMLElement, block, readBlock, true);
  answer("<article data-frame-reading></article>");
  await again;
  assert.equal(reads.length, 2, "a settled read is not reused");
});

test("frame blocks with the same ID use their own reader even during a pending read", async t => {
  withFakeDocument(t);
  const one = new FakeElement(new FakeElement()) as unknown as HTMLElement;
  const two = new FakeElement(new FakeElement()) as unknown as HTMLElement;
  const pending = Promise.withResolvers<string>();
  const first = fillBody(one, block, () => pending.promise);
  let calls = 0;
  const second = fillBody(two, block, async () => { calls++; return '<article data-frame-reading>Second</article>'; });
  pending.resolve('<article data-frame-reading>First</article>');
  await Promise.all([first, second]);
  assert.equal(calls, 1);
});

test("switching a frame block to an artifact ignores a late stage reply and reopens only on retry", async t => {
  withFakeDocument(t);
  const body = new FakeElement();
  const article = new FakeElement(body) as unknown as HTMLElement;
  const artifact: FrameBlock = { id: "block-1", kind: "artifact", itemId: "version-1", title: "Brief", x: 0, y: 0 };
  const pending = Promise.withResolvers<string>();
  const requests: UiFrameBlockTarget[] = [];
  const read = (target: UiFrameBlockTarget) => {
    requests.push(target);
    return target.kind === "stage" ? pending.promise : Promise.resolve('<article data-frame-reading>Brief</article>');
  };
  const old = fillBody(article, block, read);
  await fillBody(article, artifact, read);
  const current = body.children[0];
  assert.ok(current);
  assert.equal(body.dataset.loaded, "artifact:version-1");
  pending.resolve("<article data-frame-reading>Older record</article>");
  await old;
  assert.equal(body.children[0], current, "an older reply cannot overwrite the selected version");
  await fillBody(article, artifact, read);
  assert.deepEqual(requests, [{ kind: "stage", surface: "notes", objectId: "note-1" }, { kind: "artifact", version_uuid: "version-1" }]);
  await fillBody(article, artifact, read, true);
  assert.notEqual(body.children[0], current);
  assert.equal(requests.length, 3);
});

test("a refused frame block shows a retry without bypassing the frame service", async t => {
  withFakeDocument(t);
  const scope = globalThis as unknown as Record<string, unknown>;
  const previous = scope.molisWorkRequest;
  let requests = 0;
  const error = new Error("unavailable");
  scope.molisWorkRequest = Object.assign(() => assert.fail("a frame read must use the scoped service"), {
    show: (_node: unknown, reason: unknown) => assert.equal(reason, error),
  });
  t.after(() => { scope.molisWorkRequest = previous; });
  const body = new FakeElement();
  const article = new FakeElement(body) as unknown as HTMLElement;
  const read = async () => {
    if (++requests === 1) throw error;
    return "<article data-frame-reading></article>";
  };
  await fillBody(article, block, read);
  assert.equal(body.dataset.loaded, undefined);
  assert.equal((body.children[1] as FakeElement).dataset.frameBlockRetry, "");
  await fillBody(article, block, read, true);
  assert.equal(requests, 2);
  assert.equal(body.dataset.loaded, "notes:note-1");
});

test("Goal frame picker adds just the latest choice and keeps a failed choice available", async t => {
  class Part {
    open = false;
    disabled = false;
    isConnected = true;
    value = "";
    dataset = {};
    children: Part[] = [];
    listeners = new Map<string, (event: { isTrusted: boolean }) => void>();
    addEventListener(key: string, fn: (event: { isTrusted: boolean }) => void) { this.listeners.set(key, fn); }
    emit(key: string) { if (!this.disabled) this.listeners.get(key)?.({ isTrusted: true }); }
    showModal() { this.open = true; }
    close() { this.open = false; setImmediate(() => this.emit("close")); }
    checkVisibility() { return true; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 400 }; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
    append(...nodes: Part[]) { this.children.push(...nodes); }
    replaceChildren(...nodes: Part[]) { for (const old of this.children) old.isConnected = false; this.children = nodes; }
    setAttribute() {}
    focus() {}
  }
  const before = { document: globalThis.document, t: globalThis.t, requestAnimationFrame: globalThis.requestAnimationFrame };
  t.after(() => { Object.assign(globalThis, before); });
  Object.assign(globalThis, { document: { createElement: () => new Part(), querySelectorAll: () => [] },
    t: { text: (key: string) => key }, requestAnimationFrame: queueMicrotask });
  const surface = new Part() as unknown as HTMLElement;
  const turn = () => new Promise<void>(resolve => setImmediate(resolve));
  for (const action of ["first reply", "second reply", "both replies", "choose first again", "close", "search", "source", "earlier failure", "retry"]) {
    await t.test(action, async () => {
      const picker = new Part(), list = new Part(), search = new Part(), source = new Part();
      const saved: string[] = [], notices: string[] = [];
      const replies: PromiseWithResolvers<void>[] = [];
      const open = createFrameAssetPicker(surface, surface, surface, picker as unknown as HTMLDialogElement,
        search as unknown as HTMLInputElement, source as unknown as HTMLSelectElement, list as unknown as HTMLElement, {
          showToast: message => { notices.push(message); }, readBlock: async () => assert.fail("no reading"),
          frameAssets: async () => ({
            list: async () => ["A", "B"].map(id => ({ kind: "feed", id, title: id, caption: "", source: { sourceId: id } })),
            async resolve(asset) { const ready = Promise.withResolvers<void>(); replies.push(ready); await ready.promise; return asset; },
            drag: async () => undefined,
          }),
        }, () => "goal", () => "goal", () => 1, () => ({ blocks: [], camera: { x: 0, y: 0, z: 1 }, expanded: "" }),
        () => asset => { saved.push(asset.id); return true; });
      await open(surface, surface);
      const choose = async (index: number) => { list.children[index]!.emit("click"); await turn(); };
      await choose(0);
      if (action === "close") picker.close();
      else if (action === "search") { search.value = "B"; search.emit("input"); }
      else if (action === "source") { source.value = "feed"; source.emit("change"); }
      else await choose(1);
      if (action === "first reply") { replies[0]!.resolve(); await turn(); assert.deepEqual(saved, []); }
      if (action === "earlier failure") { replies[0]!.reject(new Error("offline")); await turn(); }
      if (action === "second reply") { replies[1]!.resolve(); await turn(); }
      if (action === "choose first again") { await choose(0); assert.equal(replies.length, 3); }
      if (action === "retry") {
        replies[1]!.reject(new Error("offline")); await turn();
        assert.equal(picker.open, true);
        assert.equal(notices.length, 1);
        assert.equal(list.children[1]!.disabled, false);
        await choose(1);
      }
      for (const pending of replies) pending.resolve();
      await turn();
      assert.deepEqual(saved, ["search", "source", "close"].includes(action) ? [] : action === "choose first again" ? ["A"] : ["B"]);
      assert.equal(notices.length, action === "retry" ? 1 : 0);
    });
  }
});
