import assert from "node:assert/strict";
import test from "node:test";
import { pullStripHtml } from "../plugins/native/coding/src/browser/main/pull-strip.js";
import { withPageText } from "./fixtures/page-text.js";

type Pull = Parameters<typeof pullStripHtml>[0];
const pull = (more: Partial<Pull> = {}): Pull => ({ surface: "s", item_id: "pull:18", number: 18, title: "Pickup", open_threads: 0, checks: { failed: 0, running: 0, total: 8 }, moved: false, ...more });
const said = (more?: Partial<Pull>) => withPageText("zh", ["coding"], () => pullStripHtml(pull(more))).replaceAll(/<svg[\s\S]*?<\/svg>/gu, "").replaceAll(/<[^>]+>/gu, " ").replaceAll(/\s+/gu, " ").trim();

// 115-9 ④: under a conversation's title, the pull request its folder is on and what is still to do there.
test("the strip says which pull request the branch is and what is left, and nothing it does not know", () => {
  assert.equal(said(), "#18 检查都过了");
  assert.equal(said({ checks: { failed: 2, running: 1, total: 8 }, open_threads: 1 }), "#18 2 项检查没过 1 条讨论没处理");
  assert.equal(said({ checks: { failed: 0, running: 1, total: 8 } }), "#18 检查在跑");
  assert.equal(said({ checks: null }), "#18", "a repository with no checks");
  assert.equal(said({ checks: { failed: 2, running: 0, total: 8 }, open_threads: 1, moved: true }), "#18 有新提交，打开看看", "what was read is of an older commit");
});
