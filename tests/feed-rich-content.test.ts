import assert from "node:assert/strict";
import test from "node:test";

import type { FeedItemRecord } from "@molis-ai/molis-work-plugin-feed";
import { renderRichText, richPlainText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { renderPersistedFeedItemDetail } from "./workbench-renderer-fixture.js";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { pageText } from "./fixtures/page-text.js";

const MIXED_BODY = `Bumps [eslint](https://github.com/eslint/eslint) from 9.39.5 to 10.8.1.

<details open><summary>Release notes</summary><p><em>Sourced from <a href="https://github.com/eslint/eslint/releases">eslint releases</a>.</em></p>
<blockquote><h2>v10.8.1</h2><h3>Bug Fixes</h3><ul><li><a href="https://github.com/eslint/eslint/commit/18eb0a7"><code>18eb0a7</code></a> fix ASI hazard</li></ul></blockquote></details>

| Package | Version |
| --- | --- |
| eslint | 10.8.1 |
`;

function feedItem(overrides: Partial<FeedItemRecord> = {}): FeedItemRecord {
  return {
    project_id: "board-test",
    item_id: "feed-rich-item",
    body_omitted: false,
    attachments: [],
    source_id: "github-source",
    item_type: "feed",
    kind: "github_notification",
    title: "PR #11: build(deps-dev): bump eslint",
    summary: "Bumps [eslint](https://github.com/eslint/eslint) from 9.39.5 to 10.8.1. <details><summary>Release notes</summary></details>",
    body: MIXED_BODY,
    source_kind: "github",
    source_label: "GitHub",
    provider: "github",
    external_id: "11",
    url: "https://github.com/molis-ai/molis-work/pull/11",
    origin_status: "source",
    priority: "normal",
    tags: ["dependency"],
    author: "dependabot[bot]",
    disposition: "inbox",
    linked_goal_id: null,
    read_at: null,
    revision: 1,
    source_created_at: "2026-08-30T06:06:00.000Z",
    source_updated_at: "2026-08-30T06:06:00.000Z",
    imported_at: "2026-08-30T06:06:00.000Z",
    updated_at: "2026-08-30T06:06:00.000Z",
    materials: [],
    ...overrides,
  };
}

test("Feed rich content renders mixed GFM Markdown and allowlisted HTML", () => {
  const html = renderRichText(MIXED_BODY);
  assert.match(html, /<a href="https:\/\/github\.com\/eslint\/eslint" target="_blank" rel="noopener noreferrer">eslint<\/a>/);
  assert.match(html, /<details open><summary>Release notes<\/summary>/);
  assert.match(html, /<h2>v10\.8\.1<\/h2>/);
  assert.match(html, /<ul>[\s\S]*<code>18eb0a7<\/code>[\s\S]*<\/ul>/);
  assert.match(html, /<table>[\s\S]*<th>Package<\/th>[\s\S]*<td>10\.8\.1<\/td>[\s\S]*<\/table>/);
});

test("Feed rich content removes active content, styling, media, and unsafe links", () => {
  const html = renderRichText(`
<script>globalThis.pwned = true</script>
<style>body { display: none }</style>
<iframe src="https://example.com"></iframe>
<svg><script>alert(1)</script><a href="javascript:alert(2)">svg link</a></svg>
<img src="https://example.com/tracker.png" onerror="alert(3)">
<p class="remote" style="position:fixed" onclick="alert(4)">Visible text</p>
<a href="javascript:alert(5)" onmouseover="alert(6)">unsafe</a>
<a href="data:text/html,unsafe">data</a>
<a href="//example.com/path">protocol relative</a>
<a href="/relative/path">relative</a>

[safe](https://example.com/path)
`);
  assert.doesNotMatch(html, /globalThis\.pwned|display:\s*none|alert\(/);
  assert.doesNotMatch(html, /<(?:script|style|iframe|svg|img)\b/);
  assert.doesNotMatch(html, /(?:class|style|onclick|onmouseover)=/);
  assert.doesNotMatch(html, /href="(?:javascript:|data:|\/\/|\/relative)/);
  assert.match(html, /<p>Visible text<\/p>/);
  assert.match(html, /<a>unsafe<\/a>/);
  assert.match(html, /<a href="https:\/\/example\.com\/path" target="_blank" rel="noopener noreferrer">safe<\/a>/);
});

test("Feed plain text removes markup, decodes entities, and truncates by Unicode character", () => {
  assert.equal(
    richPlainText("Bumps [eslint](https://example.com) &amp; **TypeScript** <em>today</em>"),
    "Bumps eslint & TypeScript today",
  );
  assert.equal(richPlainText("😀😀😀😀", 4), "😀😀😀😀");
  assert.equal(richPlainText("😀😀😀😀😀", 4), "😀😀😀…");
  assert.equal(richPlainText("<script>hidden</script>"), "");
});

test("persisted Feed detail uses clean summary and safe rich body", () => {
  const html = renderPersistedFeedItemDetail(feedItem());
  const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
  assert.match(header, /<p>Bumps eslint from 9\.39\.5 to 10\.8\.1\. Release notes<\/p>/);
  assert.doesNotMatch(header, /\[eslint\]|<details>/);
  assert.match(html, /<div class="feed-rich-content"><p>Bumps <a href="https:\/\/github\.com\/eslint\/eslint"/);
  assert.match(html, /<details open><summary>Release notes<\/summary>/);
});

test("opening a Feed message shows a repeated title only once and keeps an informative lead", () => {
  const title = "周一确认展台搭建时间", body = "上午 9 点进场，请带参展证。";
  for (const summary of [title, `**${title}**`, "上午 9 点进场"]) {
    const html = renderPersistedFeedItemDetail(feedItem({ title, summary, body }));
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    assert.equal(header.split(title).length - 1, 1);
    assert.equal(html.split("上午 9 点进场").length - 1, 1);
    assert.ok(html.includes(body));
  }
  const summary = "展位改到 B 区。";
  const html = renderPersistedFeedItemDetail(feedItem({ title, summary, body }));
  assert.ok(html.includes(summary));
  assert.ok(html.includes(body));
});

test("a web search label and personal tags survive a repeated Feed title", () => {
  const title = "週末の展示", tags = ["web_query", "現地  確認"];
  const entry = feedItem({ title, summary: `**${title}**`, body: "19 時に閉場", source_kind: "web_query", source_label: "地元の展示情報", tags });
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = runWithLocale(locale, () => renderPersistedFeedItemDetail(entry));
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    assert.equal(header.split(title).length - 1, 1);
    assert.ok(html.includes(`data-feed-item-title="${title}"`), "the ignore action keeps the same title");
    assert.ok(header.includes(entry.source_label));
    const kind = pageText(locale, "feed")("feed.sources.web-search");
    assert.ok(header.includes(kind));
    const same = runWithLocale(locale, () => renderPersistedFeedItemDetail({ ...entry, source_label: kind }));
    assert.equal(same.slice(same.indexOf("<header"), same.indexOf("</header>")).split(kind).length - 1, 1);
    assert.ok(!header.includes(tags[0]!));
    const labels = html.slice(html.indexOf('class="feed-detail-tags"'));
    for (const tag of tags) assert.ok(labels.includes(`<span>${tag}</span>`));
  }
});

test("persisted Feed detail keeps an explicit empty-body fallback", () => {
  const html = renderPersistedFeedItemDetail(feedItem({ body: null, summary: "" }));
  const empty = pageText("zh", "feed")("feed.ui.message-has-no-displayable-body");
  assert.equal(html.match(/<div class="feed-rich-content"><p>([^<]+)<\/p>\s*<\/div>/)?.[1], empty);
});
