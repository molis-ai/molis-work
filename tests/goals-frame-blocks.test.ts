import assert from "node:assert/strict";
import test from "node:test";
import type { UiFrameBlockTarget } from "@molis-ai/molis-work-contracts/platform/ui";
import { fillBody, type FrameBlock } from "../plugins/native/goals/src/browser/frame-blocks.js";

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
const route = (path: string) => path;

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
  const first = fillBody(before as unknown as HTMLElement, block, route, false, undefined, readBlock);
  const redrawn = fillBody(after as unknown as HTMLElement, block, route, false, undefined, readBlock);
  answer("<article data-frame-reading></article>");
  await Promise.all([first, redrawn]);
  assert.equal(reads.length, 1, "both bodies share one read");
  const body = (article: FakeElement) => article.querySelector() as FakeElement;
  assert.equal(body(after).dataset.loaded, "notes:note-1", "the redrawn body shows the shared reply");

  const again = fillBody(new FakeElement(new FakeElement()) as unknown as HTMLElement, block, route, true, undefined, readBlock);
  answer("<article data-frame-reading></article>");
  await again;
  assert.equal(reads.length, 2, "a settled read is not reused");
});
