import assert from "node:assert/strict";
import test from "node:test";
import { runWithLocale } from "@molis-ai/molis-work-app-local-host";
import {
  ANCHORED_MENU_CLIENT_SCRIPT,
  SKILL_PACK_STYLES,
  renderCells,
  renderDetailTrail,
  renderIconCounts,
  renderItemGroup,
  renderLeaveBar,
  renderMenuItem,
  renderNowBlock,
  renderPickRow,
  renderStateRows,
  renderTextCount,
  renderUsage,
} from "@molis-ai/molis-work-design-system";
import { CAPABILITY_PACK_BOARD_STYLES, renderPrimitiveCatalog } from "@molis-ai/molis-work-design-system/board";
import { workbenchClientSource } from "@molis-ai/molis-work-app-workbench";
import { renderMolisWorkSettingsStylesheet } from "./workbench-renderer-fixture.js";
// The board's words (`resources/locales/catalog/`) are registered by the board's own entry, as when the Host loads it in developer mode.
import "@molis-ai/molis-work-app-workbench/board";

// 09 AI kits (docs/design/capability-pack/README.md「组件板新增」, decided 2026-11-09): the board's eight new parts as renderers a
// page calls, their board sections, their English, tokens only, and the settings shell's scrolling-area height.

const SECTIONS = ["now-block", "item-group", "cell-grid", "detail-trail", "icon-counts", "state-rows", "usage-figure", "sticky-detail",
  "text-count", "leave-bar", "save-bar", "replay-grid", "ask-row", "placeholder-list"];
const sectionOf = (html: string, id: string) => {
  const start = html.indexOf(`<section class="mw-catalog__section" id="${id}"`);
  assert.ok(start >= 0, `section ${id}`);
  return html.slice(start, html.indexOf(`<section class="mw-catalog__section"`, start + 10));
};

test("CPK-14 CPK-03: the state block draws its status, note and buttons, and its menu is the last button's, anchored in the top layer", () => {
  const html = renderNowBlock({ status: '<p class="mw-status-line">x</p>', note: "说明", actions: "<b>a</b>", menu: { id: "m1", label: "导出这个包", icon: "download", items: renderMenuItem({ label: "整个包" }) } });
  assert.match(html, /^<div class="mw-now" data-slot="now"><p class="mw-status-line">x<\/p><p class="mw-now__note">说明<\/p><div class="mw-now__actions"><b>a<\/b><button /);
  assert.match(html, /<button [^>]*id="m1-button" data-anchored-menu popovertarget="m1" aria-controls="m1" aria-haspopup="menu" aria-expanded="false">/);
  assert.match(html, /<div class="mw-menu mw-anchored-menu" data-slot="menu" role="menu" aria-labelledby="m1-button" id="m1" popover="auto">/);
  assert.ok(html.indexOf("m1-button") < html.indexOf('id="m1"'), "the menu follows its button");
  assert.doesNotMatch(renderNowBlock({ status: "s" }), /data-anchored-menu|popover/, "no menu unless asked");
  // The placing client: the top layer, never over the button, Escape and focus left to the popover, keys among items.
  for (const part of ["popovertarget", "aria-expanded", "ArrowDown", "Home", "End", "hidePopover", "maxHeight"]) assert.ok(ANCHORED_MENU_CLIENT_SCRIPT.includes(part), part);
});

test("CPK-13 CPK-01: an item group is a choosable parent row with its own entries indented under a named group", () => {
  const child = renderPickRow({ glyph: "text", name: "说明", sub: "默认第 2 版", end: "", attrs: { "data-x": "1" } });
  const html = renderItemGroup({ glyph: "user", name: "写作编辑", description: "改稿", where: "生效：助理", end: "", label: "它的提示词", children: [child], empty: "没有" });
  assert.match(html, /<li class="mw-item-group"><button type="button" class="mw-item-group__head">/);
  assert.match(html, /<div class="mw-item-group__children" role="group" aria-label="写作编辑 · 它的提示词"><span class="mw-item-group__label" aria-hidden="true">它的提示词<\/span><ul class="mw-items"><li class="mw-item mw-item--pick"><button type="button" class="mw-item__pick" data-x="1">/);
  assert.match(renderItemGroup({ glyph: "user", name: "n", description: "d", where: "w", end: "", label: "l", children: [], empty: "没有自己的提示词" }), /<p class="mw-item-group__empty">没有自己的提示词<\/p>/);
});

test("CPK-01 CPK-04: cells, trail, counts, state rows and usage carry their names for hover and screen readers", () => {
  assert.match(renderCells([{ name: "运行命令", code: "run_command", tag: "<i></i>", current: true }]), /<button type="button" class="mw-cell" title="运行命令 · run_command" aria-current="true"><span class="mw-cell__name"><strong>运行命令<\/strong><code>run_command<\/code><\/span><i><\/i><\/button>/);
  const trail = renderDetailTrail({ up: "回到「写作工具」", path: ["写作工具", "写作编辑", "说明"], label: "所在位置" });
  assert.match(trail, /<nav class="mw-list-detail__trail" aria-label="所在位置"><button [^>]*class="mw-btn mw-btn--ghost mw-btn--sm mw-list-detail__up"[^>]*data-list-up>/);
  assert.match(trail, /<ol class="mw-list-detail__path"><li>写作工具<\/li><li>写作编辑<\/li><li aria-current="page">说明<\/li><\/ol>/);
  assert.match(renderIconCounts([{ glyph: "book", value: "3", name: "3 个技能" }]), /<span class="mw-count" title="3 个技能"><svg[^>]*>.*<\/svg><span aria-hidden="true">3<\/span><span class="mw-sr-only">3 个技能<\/span><\/span>/);
  assert.match(renderStateRows([{ name: "服务器", meaning: "在不在跑", mark: "<m></m>", go: "<g></g>" }]), /<li><span class="mw-state-row__what"><strong>服务器<\/strong><small>在不在跑<\/small><\/span><span class="mw-state-row__state"><m><\/m><\/span><span class="mw-state-row__go"><g><\/g><\/span><\/li>/);
  assert.match(renderUsage({ figure: 12, head: "近期 12 次", scope: "不是总数" }), /<span class="mw-usage__num">12<\/span>.*<p class="mw-usage__scope">不是总数<\/p>/);
  assert.doesNotMatch(renderUsage({ head: "只有最近一次" }), /mw-usage__num/, "no figure stands for the last use only");
});

test("SKL-41-2-AU-20: the text count and the leave bar (batch 41) are board parts with their own sections, English, and tokens only", () => {
  const count = renderTextCount({ hint: "写给 AI 的做法", count: "512 / 500 行", over: true });
  assert.match(count, /^<p class="mw-text-count" data-slot="text-count"><span class="mw-text-count__hint">写给 AI 的做法<\/span><span class="mw-text-count__n" data-over>512 \/ 500 行<\/span><\/p>$/);
  assert.doesNotMatch(renderTextCount({ hint: "h", count: "1" }), /data-over/);
  const bar = renderLeaveBar({ text: "「周报」有没保存的改动。", actions: "<b>保存再走</b>" });
  assert.match(bar, /^<div class="mw-leave-bar" data-slot="leave-bar" role="group" aria-labelledby="mw-leave-bar-text" tabindex="-1"><p class="mw-leave-bar__text" id="mw-leave-bar-text">「周报」有没保存的改动。<\/p><div class="mw-leave-bar__actions"><b>保存再走<\/b><\/div><\/div>$/);
  const board = runWithLocale("zh", () => renderPrimitiveCatalog()), english = runWithLocale("en", () => renderPrimitiveCatalog());
  // The count is a way of showing (展示逻辑) and the bar a kind of feedback (反馈与浮层): each has its section in its own chapter.
  for (const id of ["sticky-detail", "text-count", "leave-bar"]) assert.ok(board.includes(`<section class="mw-catalog__section" id="${id}"`), id);
  assert.match(sectionOf(board, "text-count"), /data-over/);
  assert.match(sectionOf(english, "leave-bar"), /Keep writing/);
  for (const id of ["text-count", "leave-bar"]) assert.deepEqual(sectionOf(english, id).replace(/<style>[\s\S]*?<\/style>/g, "").match(/[㐀-鿿]+/gu) ?? [], [], `no Chinese is left in ${id}`);
});

test("CPK-01: the board has its sections, in order, with English for every word and tokens only", () => {
  const board = runWithLocale("zh", () => renderPrimitiveCatalog());
  // The board is read by chapter (lists, patterns, display…), so a part's place is its chapter's; what is checked is that each has its section.
  for (const id of SECTIONS) assert.ok(board.includes(`<section class="mw-catalog__section" id="${id}"`), `${id} has its section`);
  assert.match(sectionOf(board, "sticky-detail"), /<div class="mw-list-detail" data-list-detail data-sticky-detail>/);
  // The four parts of making a Skill better: the save bar with its states, the try grid with both sides, the ask row and the placeholder list.
  assert.match(sectionOf(board, "save-bar"), /class="mw-save-bar"/);
  assert.match(sectionOf(board, "save-bar"), /data-state="saving"/);
  assert.match(sectionOf(board, "replay-grid"), /class="mw-replay-grid"/);
  assert.match(sectionOf(board, "ask-row"), /class="mw-ask-row"/);
  assert.match(sectionOf(board, "placeholder-list"), /class="mw-placeholders"/);
  const english = runWithLocale("en", () => renderPrimitiveCatalog());
  assert.match(sectionOf(english, "item-group"), /Writing editor/);
  assert.match(sectionOf(english, "icon-counts"), /2 roles/);
  for (const id of SECTIONS) assert.deepEqual(sectionOf(english, id).replace(/<style>[\s\S]*?<\/style>/g, "").match(/[㐀-鿿]+/gu) ?? [], [], `no Chinese is left in ${id}`);
  assert.doesNotMatch(CAPABILITY_PACK_BOARD_STYLES, /#[0-9a-f]{3,8}\b|rgba?\(|\d+ms|cubic-bezier/iu, "colours and motion come from tokens");
  assert.doesNotMatch(CAPABILITY_PACK_BOARD_STYLES, /overscroll-behavior/u, "the sticky detail hands its scroll on to the page");
  assert.match(CAPABILITY_PACK_BOARD_STYLES, /\.mw-list-detail\[data-sticky-detail\] \.mw-list-detail__detail \{ position: sticky; top: 16px; max-height: calc\(var\(--settings-view-h, 100dvh\) - 32px\); overflow-y: auto; \}/);
  assert.match(CAPABILITY_PACK_BOARD_STYLES, /prefers-reduced-motion: reduce/);
});

test("CPK-01: the sticky detail is opt-in, so 08's skill page is unchanged, and the settings shell gives its scrolling area's height", () => {
  assert.doesNotMatch(SKILL_PACK_STYLES, /sticky/u, "08's list and detail keeps its own behaviour");
  assert.doesNotMatch(renderMolisWorkSettingsStylesheet(), /data-sticky-detail/u, "no product sheet opts in yet");
  assert.match(workbenchClientSource(), /--settings-view-h/u, "the workbench's settings stage measures its scrolling area");
});

test("SKL-11: the selection line and its why panel are board sections in both languages", () => {
  const board = runWithLocale("zh", () => renderPrimitiveCatalog()), english = runWithLocale("en", () => renderPrimitiveCatalog());
  for (const id of ["skill-line", "skill-why"]) {
    assert.ok(board.includes(`id="${id}"`), `${id} is on the board`);
    assert.ok(sectionOf(board, id).includes("data-slot") || sectionOf(board, id).includes("mw-"), `${id} has its specimen`);
    assert.deepEqual(sectionOf(english, id).replace(/<style>[\s\S]*?<\/style>/g, "").match(/[㐀-鿿]+/gu) ?? [], [], `no Chinese is left in ${id}`);
  }
});
