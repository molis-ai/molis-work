import { pageText, withPageText } from "./fixtures/page-text.js";
import assert from "node:assert/strict";
import test from "node:test";

import { reportHtml } from "../plugins/native/coding/dist/browser/rich-text.js";
import { codingUsageSummary } from "../plugins/native/coding/dist/words.js";

type Usage = Parameters<typeof codingUsageSummary>[0];
const report = (value: Parameters<typeof reportHtml>[0]) => withPageText("zh", ["coding"], () => reportHtml(value));
// Coding's renderers word stable keys; the page words them through the shipped table (the default language, Chinese, here).
const zh = pageText("zh", "coding");
const said = (usage: Usage, locale: "zh" | "ja" = "zh") => withPageText(locale, ["coding"], () => codingUsageSummary(usage));

test("报告带出处——没有出处的报告只是让人凭信的一段文字", () => {
  const html = report({ title: "三种失败路径", body_markdown: "正文", run_id: "run-3" });
  assert.match(html, /三种失败路径/);
  assert.match(html, /来自本轮执行 run-3/);
  assert.match(html, /<p[^>]*>正文<\/p>/);
});

test("报告标题被转义", () => {
  const html = report({ title: '<img src=x onerror="alert(1)">', body_markdown: "ok", run_id: "r" });
  assert.equal(html.includes("<img src=x"), false);
  assert.match(html, /&lt;img src=x/);
});

test("运行时没报用量时显示未知，绝不显示 0", () => {
  const text = said({ tokens: { input: 0, output: 0 }, unavailable_reason: "unreported" });
  assert.ok(text.includes(zh("common.agent.usage.unreported")));
  assert.match(text, /输入未知/);
  assert.doesNotMatch(text, /\d/, "显示 0 会被读成「这一轮不花钱」");
});

test("报了用量就如实显示，有费用才显示费用", () => {
  const withCost = said({ tokens: { input: 191, output: 30 }, cost_usd: 0.0123 });
  assert.match(withCost, /输入 191/);
  assert.match(withCost, /输出 30/);
  assert.match(withCost, /\$0\.0123/);

  assert.doesNotMatch(said({ tokens: { input: 5, output: 1 } }), /\$/, "不知道费用就不显示费用");
});

test("中断后已知字段仍可读，缺失字段不把占位零当消耗", () => {
  const text = said({
    tokens: { input: 1234, output: 0, cached_input: 0, cache_creation: 42 }, cost_usd: 0.019,
    coverage: { input: "partial", output: "unknown", cached_input: "reported", cache_creation: "estimated", cost_usd: "partial" },
    unavailable_reason: "interrupted",
  });
  assert.match(text, /输入 1234（已知小计）/);
  assert.match(text, /输出未知/);
  assert.doesNotMatch(text, /输出 0/);
  assert.match(text, /缓存读取 0（已记录）/);
  assert.match(text, /缓存写入 42（估算）/);
  assert.match(text, /费用 \$0\.0190（已知小计）/);
  assert.ok(text.includes(zh("common.agent.usage.interrupted")));
});

test("a saved usage reason is rendered in the reader's current language", () => {
  const key = "common.agent.usage.interrupted", ja = pageText("ja", "coding");
  assert.notEqual(ja(key), zh(key));
  assert.ok(said({ tokens: { input: 0, output: 0 }, unavailable_reason: "interrupted" }, "ja").includes(ja(key)));
});

test("non-finite, negative or unknown-coverage placeholders render as unknown instead of known", () => {
  const invalid = said({ tokens: { input: Number.NaN, output: -1 }, cost_usd: Number.POSITIVE_INFINITY });
  assert.match(invalid, /输入未知/);
  assert.match(invalid, /输出未知/);
  assert.doesNotMatch(invalid, /\$|NaN|-1/);

  const placeholderCost = said({ tokens: { input: 99, output: 88 }, cost_usd: 0.5,
    coverage: { input: "unknown", output: "unknown", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" } });
  assert.match(placeholderCost, /输入未知/);
  assert.doesNotMatch(placeholderCost, /\d/);
});
