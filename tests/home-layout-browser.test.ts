import assert from "node:assert/strict";
import test from "node:test";
import type { HomeLayout } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { homeBlocks, editLayout, rowOverridesOf } from "../apps/workbench/src/browser/project-home-layout.js";
import { buildCustomPageBlockSrcdoc } from "../apps/workbench/src/browser/project-home-custom-block.js";

test("HOME-0B User 12-06 #13: newly installed plugins append to end and show by default, and can be hidden in Adjust", () => {
  const p1 = "11111111-1111-4111-8111-111111111111";
  const p2 = "22222222-2222-4222-8222-222222222222";
  const p3 = "33333333-3333-4333-8333-333333333333";
  const defaults = homeBlocks(null, [p1, p2]);
  assert.deepEqual(defaults.slice(-2), [
    { kind: "plugin", plugin_id: p1 },
    { kind: "plugin", plugin_id: p2 },
  ], "default layout appends plugins at end with hidden omitted (visible by default)");

  const saved: HomeLayout = { blocks: [{ kind: "platform", block: "next" }, { kind: "plugin", plugin_id: p1, hidden: true }] };
  const afterInstall = homeBlocks(saved, [p1, p3]);
  const added = afterInstall.at(-1);
  assert.deepEqual(added, { kind: "plugin", plugin_id: p3 }, "newly installed plugin appends at end and shows by default");
  const hidden = editLayout(afterInstall, { kind: "toggle", index: afterInstall.length - 1 });
  assert.ok(hidden);
  assert.deepEqual(hidden.blocks.at(-1), { kind: "plugin", plugin_id: p3, hidden: true }, "person can hide it in Adjust");
});

test("HOME-CUT1B browser layout editor updates and reads row_overrides cleanly", () => {
  const subject = { kind: "todo", id: "t-1" };
  const blocks = homeBlocks(null, []);
  const withHidden = editLayout(blocks, { kind: "row-hide", subject });
  assert.ok(withHidden);
  assert.deepEqual(rowOverridesOf(withHidden), [{ subject, hidden: true }]);
  const withForm = editLayout(blocks, { kind: "row-form", subject, form: "card" }, rowOverridesOf(withHidden));
  assert.ok(withForm);
  assert.deepEqual(rowOverridesOf(withForm), [{ subject, hidden: true, form: "card" }]);
});

test("HOME-CUT2 custom page block srcdoc enforces strict C-05/C-10 isolation with zero 4800px cap", async () => {
  const doc = await buildCustomPageBlockSrcdoc({
    asset: {
      asset_id: "board-1",
      title: "Sprint Board",
      html: '<div id="app">Hello</div><iframe src="https://evil.example"></iframe><script>alert(1)</script>',
      css: "#app { color: var(--ink); }",
      js: 'window.molisCustomBlock.onRefresh(() => {});',
      updated_at: "2026-12-06T01:00:00.000Z",
    },
    origin: "http://127.0.0.1:4310",
    challenge: "ch-1",
  });
  assert.doesNotMatch(doc.csp, /unsafe-inline|unsafe-eval/u);
  assert.match(doc.csp, /default-src 'none'/u);
  assert.match(doc.csp, /connect-src 'none'/u);
  assert.doesNotMatch(doc.html, /evil\.example/u, "forbidden nested iframe stripped from data HTML");
  assert.doesNotMatch(doc.html, /alert\(1\)/u, "inline script stripped from data HTML");
  assert.match(doc.html, /molisCustomBlock/u);
  assert.doesNotMatch(doc.html, /4800/u, "no 4800px height cap in custom page block bridge");
});
