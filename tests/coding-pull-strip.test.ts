import assert from "node:assert/strict";
import test from "node:test";
import { pullStripHtml } from "../plugins/native/coding/src/browser/main/pull-strip.js";
import { renderStateRing } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withPageText } from "./fixtures/page-text.js";

type Pull = Parameters<typeof pullStripHtml>[0];
const pull = (more: Partial<Pull> = {}): Pull => ({ surface: "s", item_id: "pull:18", number: 18, title: "Pickup", open_threads: 0, state: "ready", checks: { failed: 0 }, checks_unreadable: false, moved: false, read_at: "2026-12-23T09:00:00Z", ...more });
const drawn = (more?: Partial<Pull>) => withPageText("zh", ["coding"], () => pullStripHtml(pull(more)));
const said = (more?: Partial<Pull>) => drawn(more).replaceAll(/<svg[\s\S]*?<\/svg>/gu, "").replaceAll(/<[^>]+>/gu, " ").replaceAll(/\s+/gu, " ").trim();

// 115-9 ④: under a conversation's title, the pull request its folder is on and what is still to do there.
test("the strip says which pull request the branch is and what is left, and nothing it does not know", () => {
  const cases: [Partial<Pull>, string, boolean][] = [
    [{}, "#18 可以合并", true],
    [{ state: "failed", checks: { failed: 2 }, open_threads: 1 }, "#18 2 项检查未通过 1 条未处理讨论", false],
    [{ state: "threads", open_threads: 3 }, "#18 3 条未处理讨论", false],
    [{ state: "running" }, "#18 检查进行中", false],
    // The checks passed, and it is not done all the same.
    [{ state: "changes" }, "#18 有人要求修改", false],
    [{ state: "conflict" }, "#18 和目标分支有冲突", false],
    [{ state: "behind" }, "#18 落后于目标分支", false],
    [{ state: "waiting" }, "#18 等待中", false],
    [{ state: "draft" }, "#18 草稿", false],
    [{ state: "waiting", checks: null, checks_unreadable: true }, "#18 等待中 无法读取检查结果", false],
    [{ checks: null, checks_unreadable: true }, "#18 可以合并 无法读取检查结果", false],
    [{ state: "failed", checks: { failed: 2 }, open_threads: 1, moved: true }, "#18 有新提交，点击查看", false],
  ];
  const done = (html: string) => html.includes(withPageText("zh", ["coding"], () => renderStateRing({ state: "done", size: 14 })));
  for (const [more, words, finished] of cases) assert.deepEqual([said(more), done(drawn(more))], [words, finished], JSON.stringify(more));
});
