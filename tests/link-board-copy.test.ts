import assert from "node:assert/strict";
import test from "node:test";
import { projectBoardCopy } from "../apps/workbench/src/browser/link-kit/project-copy.js";

test("LKT-09 project snapshots contain only the shared drawing and its referenced images", () => {
  const page = { id: "p_one", name: "Sketch", kind: "normal", order: 0, elements: [
    { id: "note", type: "note", clock: 1, text: "visible note", authorId: "private", votes: ["private"], voteClocks: { private: 1 } },
    { id: "card", type: "card", clock: 2, widgetId: "core.todo_conclusion", data: {
      todos: [{ id: "todo", text: "visible card", sourceUttId: "private", owner: "Jan", due: "Friday", done: true }],
      conclusions: [{ id: "conclusion", text: "visible conclusion", sourceUttId: "private", atMs: 190000 }],
    }, isAI: true, meta: {
      producerId: "private", aiSuggest: { value: "private" }, sources: [{ uttId: "private", text: "private" }],
    } },
    { id: "image", type: "image", clock: 3, blobHash: "included", mime: "image/png", title: "picture" },
    { id: "edge", type: "edge", clock: 4, from: { id: "note" }, to: { id: "card" }, label: "visible edge" },
  ] };
  const saved = JSON.stringify({
    format: "molis-link-whiteboard", docVersion: 3, activePageId: page.id, pages: [page],
    aiMeta: { producerName: "private" }, transcript: [{ speakerName: "private", text: "private" }],
    blobs: { included: { data: "image-bytes", mime: "image/png" }, omitted: { data: "private" } },
  });
  const copy = projectBoardCopy(saved);
  assert.equal(copy.includes("private"), false);
  const shared = JSON.parse(copy);
  assert.equal(shared.pages[0].elements[0].text, "visible note");
  assert.deepEqual(shared.pages[0].elements[1].data, {
    todos: [{ id: "todo", text: "visible card", owner: "Jan", due: "Friday", done: true }],
    conclusions: [{ id: "conclusion", text: "visible conclusion" }],
  });
  assert.equal(JSON.parse(saved).pages[0].elements[1].data.conclusions[0].atMs, 190000);
  assert.equal(shared.pages[0].elements[3].to.id, "card");
  assert.deepEqual(shared.blobs, { included: { data: "image-bytes", mime: "image/png" } });
  assert.equal(copy, projectBoardCopy(saved), "retries carry the same bytes");
  assert.throws(() => projectBoardCopy(saved.replace('"docVersion":3', '"docVersion":4')), { name: "Error", message: "Unsupported board" });
});
