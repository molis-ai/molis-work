import assert from "node:assert/strict";
import test from "node:test";
import type { HomePiece } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { renderComposerNotice } from "@molis-ai/molis-work-design-system";
import { homeController } from "./fixtures/home-controller.js";

const page = (id: string): HomePiece => ({
  piece_id: id, created_at: "2026-12-27T08:00:00.000Z",
  content: { kind: "page", asked: "original", html: "<p>" + id + "</p>", css: "", js: "" },
});
const layout = (piece_id: string) => ({ blocks: [{ id: "web", kind: "piece" as const, piece_id }] });

for (const locale of ["zh", "en", "ja"]) test("the cost notice follows the web block and the layout input before sending in " + locale, async t => {
  const view = await homeController(t, locale, layout("before"), [page("before")]);
  const shown = () => {
    const line = view.receiver()?.notice?.();
    assert.ok(line);
    assert.equal(line.tone, "info");
    assert.ok(renderComposerNotice("notice", line).includes(view.word("workbench.home.ask.cost")));
  };
  shown();
  view.click("cell:open:web");
  shown();
  view.click("layout:done");
  assert.equal(view.receiver(), undefined);
  assert.deepEqual(view.calls, []);
});
