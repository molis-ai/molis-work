import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { withPageText } from "./fixtures/page-text.js";
import test from "node:test";

import { escapeHtml, installTextForTest, renderAttrs, renderButton, renderDirectoryPanel, renderDirectoryRow, renderField, renderInput, renderSlider } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import {
  CATALOG_PRIMITIVE_STYLES,
  INTERACTION_TEXTURE_STYLES,
  MICRO_INTERACTION_CLIENT_SCRIPT,
  MICRO_INTERACTION_STYLES,
  listedIconNames,
  registeredIconNames,
  PRIMITIVE_PLUGIN_STYLES,
  PRIMITIVE_STYLES,
  SELECT_MENU_CLIENT_SCRIPT,
  VISUAL_FOUNDATION_STYLES,
  renderAlertDialog,
  renderHint,
  renderPaletteTokens,
  renderSheet,
} from "@molis-ai/molis-work-design-system";
import { PRIMITIVE_CATALOG_IDS, renderPrimitiveCatalog, resolveCatalogSay } from "@molis-ai/molis-work-design-board";
// The board's words (`resources/locales/catalog/`) are registered by the board's own entry, as when the Host loads it in developer mode.
import { renderMolisWorkPrimitiveCatalog } from "@molis-ai/molis-work-app-workbench/board";

test("primary button emits mw classes, data-slot, and escaped attributes", () => {
  const html = renderButton({
    label: `保存 "草稿"`,
    variant: "primary",
    attrs: { "data-create-submit": true },
  });
  assert.match(html, /class="mw-btn mw-btn--primary mw-btn--sm"/);
  assert.match(html, /data-slot="button"/);
  assert.match(html, /data-create-submit/);
  assert.match(html, /保存 &quot;草稿&quot;/);
  assert.doesNotMatch(html, /disabled/);
});

test("loading button stays disabled and keeps a spinner slot", () => {
  const html = renderButton({ label: "保存", loading: true });
  assert.match(html, /data-loading/);
  assert.match(html, /disabled/);
  assert.match(html, /data-slot="button-loading-indicator"/);
});

test("field wraps a control with label and error without leaking raw markup", () => {
  const html = renderField({
    label: "目标名称",
    error: `<script>alert(1)</script>`,
    control: renderInput({ name: "title", invalid: true }),
  });
  assert.match(html, /class="mw-field"/);
  assert.match(html, /name="title"/);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test("sheet is a native dialog with the sheet slot and form regions", () => {
  const html = renderSheet({
    labelledBy: "create-title",
    title: "新建目标",
    body: "<p>fields</p>",
    footer: renderButton({ label: "创建 Goal" }),
    attrs: { "data-create-dialog": true },
  });
  assert.match(html, /<dialog class="mw-sheet"/);
  assert.match(html, /data-slot="sheet"/);
  assert.match(html, /data-create-dialog/);
  assert.match(html, /class="mw-form mw-sheet__shell"/);
  assert.match(html, /id="create-title"/);
});

test("alert dialog uses the alert slot distinct from sheet", () => {
  const html = renderAlertDialog({
    labelledBy: "trash-title",
    title: "移入回收站",
    body: "<p>confirm</p>",
    footer: renderButton({ label: "移入回收站", variant: "danger" }),
  });
  assert.match(html, /data-slot="alert-dialog"/);
  assert.match(html, /mw-dialog--alert/);
  assert.doesNotMatch(html, /data-slot="sheet"/);
});

test("directory row escapes title and preserves plugin attributes", () => {
  const html = renderDirectoryRow({
    title: `设计 "观察"`,
    caption: "运行中",
    density: "meta",
    count: 4,
    current: true,
    attrs: { "data-feed-task-toggle": "src-1" },
    wrapperAttrs: { "data-feed-task": "src-1" },
  });
  assert.match(html, /class="mw-dir-row-wrap"/);
  assert.match(html, /mw-dir-row mw-dir-row--meta directory-list-row is-selected/);
  assert.match(html, /data-slot="directory-row"/);
  assert.match(html, /data-feed-task="src-1"/);
  assert.match(html, /data-feed-task-toggle="src-1"/);
  assert.match(html, /设计 &quot;观察&quot;/);
  assert.match(html, /mw-dir-row__headline/);
  assert.match(html, /mw-dir-row__count">4/);
  assert.match(html, /<small>运行中<\/small>/);
  assert.doesNotMatch(html, /<\/span><\/span><span class="mw-dir-row__count"/);
});

test("directory rows can yield trailing actions and keep a file extension", () => {
  const html = renderDirectoryRow({
    title: "试用示例.pdf",
    icon: "file",
    density: "compact",
    fileName: true,
    yield: true,
    trailing: renderButton({ label: "复制", variant: "ghost", size: "icon", icon: "copy", iconOnly: true }),
  });
  assert.match(html, /mw-dir-row-wrap is-yield/);
  assert.match(html, /mw-dir-row__ops/);
  assert.match(html, /mw-dir-row__stem">试用示例<\/span><span class="mw-dir-row__ext">\.pdf/);
  const url = renderDirectoryRow({
    title: "https://cdn.example.com/file.pdf",
    fileName: true,
    yield: true,
    trailing: renderButton({ label: "复制", variant: "ghost", size: "icon", icon: "copy", iconOnly: true }),
  });
  assert.match(url, /https:\/\/cdn\.example\.com\/file\.pdf/);
  assert.doesNotMatch(url, /mw-dir-row__ext/);
  const reserved = renderDirectoryRow({
    title: "设计观察",
    trailing: renderButton({ label: "任务配置", variant: "ghost", size: "icon", icon: "more", iconOnly: true }),
  });
  assert.match(reserved, /mw-dir-row-wrap"/);
  assert.doesNotMatch(reserved, /is-yield/);
  assert.doesNotMatch(reserved, /mw-dir-row__ops/);
});

test("directory rows show status marks on compact and meta densities", () => {
  const meta = renderDirectoryRow({
    title: "确认对象边界",
    caption: "你手工加入",
    status: "待处理",
    statusTone: "attention",
    statusIcon: "bell",
    density: "meta",
  });
  assert.match(meta, /<small>你手工加入<\/small>/);
  assert.match(meta, /mw-status mw-status--attention mw-status--plain mw-dir-row__status/);
  assert.match(meta, /待处理/);
  const compact = renderDirectoryRow({
    title: "runtime / 本地会话",
    status: "可查看",
    statusTone: "idle",
    statusIcon: "ready",
    density: "compact",
  });
  assert.match(compact, /mw-status mw-status--idle mw-status--plain mw-dir-row__status/);
  assert.match(compact, />可查看</);
  assert.match(compact, /#icon-ready/);
  assert.doesNotMatch(compact, /<small>/);
});

test("directory add can sit above the list", () => {
  const html = renderDirectoryPanel({
    pluginId: builtinPluginUuid("feed"),
    listLabel: "拉取任务",
    listRole: "none",
    body: `<button data-feed-task="all">全部</button>`,
    add: { label: "添加任务", attrs: { "data-feed-add-toggle": true } },
    addPlacement: "start",
  });
  const add = html.indexOf("data-feed-add-toggle");
  assert.ok(add >= 0 && add < html.indexOf('data-feed-task="all"'));
  const defaultHtml = renderDirectoryPanel({
    pluginId: builtinPluginUuid("inbox"),
    listLabel: "收件",
    listRole: "none",
    body: `<button data-entry>entry</button>`,
    add: { label: "新建条目" },
  });
  const entry = defaultHtml.indexOf("data-entry");
  assert.ok(entry >= 0 && defaultHtml.indexOf("新建条目") > entry);
});

test("hint trigger escapes copy and keeps a popover tooltip", () => {
  const html = renderHint({
    id: "settings-hint-x",
    label: `如何生效 "<x>"`,
    text: `<script>alert(1)</script>`,
  });
  assert.match(html, /class="mw-hint"/);
  assert.match(html, /popovertarget="settings-hint-x"/);
  assert.match(html, /id="settings-hint-x"/);
  assert.match(html, /#icon-circle-alert/);
  assert.match(html, /如何生效 &quot;&lt;x&gt;&quot;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
});

test("the two risk specimens describe the lit top-middle cell in the local language and in English", () => {
  const axes = {
    zh: ["影响高，可能性中", "影响 高", "可能性 中"],
    en: ["Impact high, likelihood medium", "Impact high", "Likelihood medium"],
    ja: ["影響度 高・発生可能性 中", "影響度 高", "発生可能性 中"],
  };
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = withPageText(locale, [], () => renderPrimitiveCatalog({ section: "severity-grid" }));
    const grids = [...html.matchAll(/data-slot="severity-grid" role="img" aria-label="([^"]+)"><span class="mw-severity-grid__cells"[^>]*>([^<]*(?:<i[^>]*><\/i>)+)<\/span><span class="mw-severity-grid__axes"[^>]*><span class="mw-severity-grid__row-label">([^<]+)<\/span><span class="mw-severity-grid__column-label">([^<]+)<\/span>/g)];
    assert.equal(grids.length, 2, locale);
    for (const [index, [, name, cells, row, column]] of grids.entries()) {
      assert.deepEqual([name, row, column], index ? axes.en : axes[locale], locale);
      assert.deepEqual([...cells!.matchAll(/<i([^>]*)>/g)].map(match => match[1]!.includes("is-lit")),
        [false, true, false, false, false, false, false, false, false], locale);
    }
  }
});

test("catalog renders every Coss primitive id", () => {
  const html = withPageText("zh", [], renderPrimitiveCatalog);
  for (const id of PRIMITIVE_CATALOG_IDS) {
    assert.match(html, new RegExp(`data-primitive="${id}"`));
  }
  assert.match(html, /data-catalog-demo="sheet"/);
  assert.match(html, /data-catalog-demo="dialog"/);
  assert.match(html, /data-catalog-demo="alert"/);
  assert.match(html, /data-catalog-demo="drawer"/);
  assert.match(html, /data-slot="calendar"/);
  assert.match(html, /data-slot="sidebar"/);
  assert.match(html, /data-slot="frame"/);
  assert.match(html, /mw-dir-row-wrap is-yield/);
  assert.match(html, /mw-dir-row__stem">试用示例/);
  assert.match(html, /mw-dir-row__ext">\.pdf/);
  assert.match(html, /quarterly-planning-notes-and-a-very-long-working-copy-filename/);
  assert.match(html, /figcaption>行让位<\/figcaption>/);
  assert.match(html, /\.mw-catalog \[data-slot=toggle-group\]/);
});

test("visual foundation ships primitive classes after the Coss control layer", () => {
  assert.match(PRIMITIVE_STYLES, /\.mw-btn--primary/);
  assert.match(PRIMITIVE_STYLES, /\.mw-hint__trigger \{/);
  assert.match(PRIMITIVE_STYLES, /\.mw-hint__tooltip \{[\s\S]*background: var\(--paper\)/);
  assert.match(PRIMITIVE_STYLES, /\.mw-hint__tooltip:not\(:popover-open\) \{ display: none/);
  assert.match(PRIMITIVE_STYLES, /\.mw-hint__tooltip \{[\s\S]*left: calc\(anchor\(right\) \+ 10px\)/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /bottom: 24px; left: 50%/);
  assert.match(PRIMITIVE_STYLES, /@media \(max-width: 760px\) \{[\s\S]*\.mw-hint__tooltip:popover-open \{[\s\S]*left: 16px/);
  assert.match(PRIMITIVE_STYLES, /dialog\.mw-sheet/);
  // Soft Workbench (DESIGN.md → Directory rows): selection is the neutral fill, with no leading bar.
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row\.is-selected,\s*\.mw-dir-row\[aria-current="page"\] \{\s*color: var\(--ink\);\s*background: var\(--nav-active\);/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /\.mw-dir-row\.is-selected::before/);
  assert.match(PRIMITIVE_STYLES, /body\.immersive-workbench \.tree-pane \.mw-dir-row:has\(\.mw-dir-row__icon\)/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row__headline \{/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row-wrap > :not\(\.mw-dir-row\) \{[\s\S]*?position: static/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row--meta \{[\s\S]*height: 36px;/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row--meta \.mw-dir-row__copy small \{[\s\S]*font-size: 12px/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir__label \{/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row\.is-selected \.mw-dir-row__copy strong/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row \.mw-dir-row__status \{[^}]*font-size: 12px/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row \.mw-dir-row__status \{[^}]*font-weight: 400/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row--compact \.mw-dir-row__headline \{ display: contents/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir > \[data-slot="directory-add"\]:first-child,[\s\S]*\.mw-dir__tools \+ \[data-slot="directory-add"\]/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row-wrap:has\(\.is-selected\) \.mw-dir-row,[\s\S]*tree-pane \.mw-dir-row-wrap \.mw-dir-row:is\(:hover, :active, \.is-selected, \[aria-current="page"\]\) \{ background: transparent; \}/);
  // Hover tone uses the 130ms step and the quint curve (spec → 第三轮 · 动效: four durations, two curves).
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row \{[\s\S]*background-color 130ms var\(--ease-quint/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row__copy strong \{[\s\S]*text-overflow: ellipsis/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /\.mw-dir-row__copy strong \{[\s\S]*mask-image:/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row, \.mw-dir-row-wrap, \.mw-dir-row-wrap\.is-yield \.mw-dir-row, \.mw-dir-row-wrap\.is-yield \.mw-dir-row__ops \{ transition: none; \}/);
  assert.match(PRIMITIVE_STYLES, /\.mw-dir-row-wrap\.is-yield:is\(:hover, :focus-within, :has\(\.is-selected\), :has\(\[aria-current="page"\]\)\) \.mw-dir-row \{[\s\S]*padding-right: var\(--dir-yield, 72px\)/);
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog-dir-stage\.is-yield \{ width: 213px; \}/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /\.mw-catalog/u, "dev-only .mw-catalog* rules stay out of production PRIMITIVE_STYLES");
  assert.doesNotMatch(PRIMITIVE_PLUGIN_STYLES, /\.mw-catalog/u, "dev-only .mw-catalog* rules stay out of production PRIMITIVE_PLUGIN_STYLES");
  assert.match(PRIMITIVE_STYLES, /\.mw-compose__anchor \{ position: relative; \}/, "production anchored menu rules stay in PRIMITIVE_STYLES");
  assert.match(PRIMITIVE_STYLES, /\.mw-compose__menu \{ position: absolute;/, "production menu positioning stays in PRIMITIVE_STYLES");
  const cossIndex = VISUAL_FOUNDATION_STYLES.indexOf(".mw-btn {");
  const primitiveIndex = VISUAL_FOUNDATION_STYLES.lastIndexOf(".mw-btn");
  assert.ok(cossIndex >= 0);
  assert.ok(primitiveIndex > cossIndex);
});

test("primitive controls keep authored states instead of a class dump", () => {
  assert.match(PRIMITIVE_STYLES, /\.mw-btn \{[\s\S]*appearance: none/);
  assert.match(PRIMITIVE_STYLES, /\.mw-btn:focus-visible \{/);
  // The pressed primary is one rule for :active and for an open ▾ (aria-expanded), so the split button's menu toggle stays pressed
  // while its menu is open without a second copy of the fill (D-track review of #1850, item 5; #1872).
  // Its fill is the skin's own --action-hover: mixing the action with its ink went grey in dark mode (batch 10, the ▾ at 390).
  assert.match(PRIMITIVE_STYLES, /\.mw-btn--primary:is\(:active, \[aria-expanded="true"\]\):not\(:disabled\) \{\s*background: var\(--action-hover, var\(--action\)\);/);
  // Soft Workbench (DESIGN.md → Buttons): links are copper.
  assert.match(PRIMITIVE_STYLES, /\.mw-btn--link \{[^}]*color: var\(--accent\);/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /\.mw-btn:disabled \{[^}]*background: var\(--control-fill\)/);
  // A disabled filled button gives up its fill for a flat wash; a loading one keeps its own look.
  assert.match(PRIMITIVE_STYLES, /\.mw-btn:is\(\.mw-btn--primary, \.mw-btn--secondary, \.mw-btn--danger\):disabled:not\(\[data-loading\]\) \{[^}]*background: color-mix\(in srgb, var\(--ink\) 5%, transparent\)/);
  assert.match(PRIMITIVE_STYLES, /\.mw-spinner \{[\s\S]*currentColor/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /\.mw-catalog \.mw-btn \{ min-height: 44px/);
  // Soft Workbench (DESIGN.md → Focus): controls take the copper stroke, fields the copper border and halo.
  assert.match(PRIMITIVE_STYLES, /\.mw-btn:focus-visible \{[^}]*outline: var\(--focus-stroke, 2px solid var\(--accent\)\); outline-offset: var\(--focus-stroke-inset, 1px\)/);
  assert.match(PRIMITIVE_STYLES, /\.mw-input:focus, \.mw-textarea:focus \{ outline: none; border-color: var\(--accent\); box-shadow: 0 0 0 3px color-mix\(in srgb, var\(--accent\) 16%, transparent\)/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /outline: 2px solid var\(--focus\)/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /0 0 0 3\.5px/);
  assert.match(PRIMITIVE_STYLES, /\.mw-check, \.mw-radio \{[\s\S]*appearance: none/);
  assert.match(PRIMITIVE_STYLES, /input\.mw-slider \{[^}]*background: transparent/);
  assert.match(PRIMITIVE_STYLES, /input\.mw-slider::-webkit-slider-thumb \{[^}]*background: var\(--paper\)/);
  assert.match(PRIMITIVE_STYLES, /input\.mw-slider::-moz-range-progress \{[^}]*background: var\(--action\)/);
  assert.match(PRIMITIVE_STYLES, /input\.mw-slider:focus-visible::-webkit-slider-thumb/);
  const slider = renderSlider({ name: "density", value: 28, min: 24, max: 44, label: "密度" });
  assert.match(slider, /data-slot="slider"/);
  assert.match(slider, /--slider-progress: 20%/);
  assert.match(slider, /<output>28<\/output>/);
  assert.match(withPageText("zh", [], renderPrimitiveCatalog), /mw-slider-field/);
  assert.match(PRIMITIVE_STYLES, /td\[aria-current="date"\]:not\(\.is-selected\)/);
  const html = withPageText("zh", [], renderPrimitiveCatalog);
  assert.match(html, /mw-catalog__specimen/);
  assert.match(html, /保存中/);
  assert.match(html, /次操作不可用/);
  assert.match(html, /2026-09-10/);
  assert.match(html, /mw-catalog-shell/);
  assert.match(html, /还没有拉取任务/);
  assert.doesNotMatch(html, /mw-catalog-sidebar/);
  assert.match(CATALOG_PRIMITIVE_STYLES, /body\.mw-catalog-page \.mw-catalog \{[\s\S]*overflow: auto/);
  // Soft Workbench (DESIGN.md → Colors): directory columns sit on `--surface-soft` inside the surface; `--nav-bg` is the desk.
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog-dir-stage \{[^}]*background: var\(--surface-soft\)/);
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog-dir \{[^}]*background: transparent/);
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog-shell \{[\s\S]*border-radius: var\(--radius-surface/);
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog-shell \{[\s\S]*grid-template-columns: 48px 240px/);
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog-shell \{[\s\S]*height: 440px/);
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog \.mw-sidebar--rail \{[^}]*border-right: 1px solid var\(--line\)/);
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog \.mw-sidebar--directory \{[^}]*border-right: 1px solid var\(--line\)/);
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog \.mw-sidebar--rail \.mw-btn \{[^}]*width: 36px/);
  // Soft Workbench (DESIGN.md → Typography): headings carry the 600 title role.
  assert.match(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog \.mw-frame__heading h2 \{[^}]*font-size: 17px; font-weight: var\(--weight-title, 600\)/);
  assert.match(PRIMITIVE_STYLES, /\.mw-layout-primitives \.mw-sidebar--rail \{[^}]*border-right: 1px solid var\(--line\)/);
  assert.match(PRIMITIVE_STYLES, /\.mw-layout-primitives \.mw-sidebar--directory \{[^}]*border-right: 1px solid var\(--line\)/);
  assert.match(PRIMITIVE_STYLES, /\.mw-layout-primitives \.mw-sidebar--rail \.mw-btn \{[^}]*width: 36px/);
  assert.match(PRIMITIVE_STYLES, /\.mw-layout-primitives \.mw-frame__heading h2 \{[^}]*font-size: 17px; font-weight: var\(--weight-title, 600\)/);
  assert.ok(html.includes(".mw-catalog-shell {"), "design-board embeds dedicated CATALOG_PRIMITIVE_STYLES");
  // VUX-30: narrow-viewport `.mw-compose--split` stacking override must follow the base `.mw-compose--split` rule in cascade order.
  const splitBaseIdx = CATALOG_PRIMITIVE_STYLES.indexOf(".mw-compose--split { display: grid;");
  const splitNarrowIdx = CATALOG_PRIMITIVE_STYLES.indexOf("@media (max-width: 600px)");
  const splitNarrowListIdx = CATALOG_PRIMITIVE_STYLES.indexOf(".mw-compose--split .mw-compose__list { max-height: 160px;");
  assert.ok(splitBaseIdx >= 0 && splitNarrowIdx > splitBaseIdx && splitNarrowListIdx > splitNarrowIdx,
    "VUX-30 @media (max-width: 600px) .mw-compose--split override follows base rule in CATALOG_PRIMITIVE_STYLES");
  const fullBoardHtml = withPageText("zh", [], () => renderMolisWorkPrimitiveCatalog(undefined, "zh-CN", "", undefined, undefined, "all"));
  const headEnd = fullBoardHtml.indexOf("</head>");
  assert.ok(headEnd > 0);
  assert.doesNotMatch(fullBoardHtml.slice(0, headEnd), /\.mw-compose--split/,
    "board <head> does not emit an earlier .mw-compose--split rule that body CATALOG_PRIMITIVE_STYLES would override");
  assert.ok(fullBoardHtml.indexOf("@media (max-width: 600px)", headEnd) > fullBoardHtml.indexOf(".mw-compose--split { display: grid;", headEnd),
    "rendered /__ui/catalog?page=all keeps VUX-30 narrow stacking rule after base .mw-compose--split");
  assert.match(html, /添加已有内容/);
  assert.match(html, /mw-btn--link/);
  assert.doesNotMatch(CATALOG_PRIMITIVE_STYLES, /\.mw-catalog \.mw-frame__header \{[^}]*border-bottom/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /\.mw-form__header \{[^}]*border-bottom/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /\.mw-table th, \.mw-table td \{[^}]*border-bottom: 1px/);
});

// Soft Workbench (DESIGN.md → Plugin identity): plugins resolve to neutral ink; the reading surface aliases graphite.
test("catalog ships the Soft Workbench palette and complete icon library", () => {
  const html = withPageText("zh", [], renderPrimitiveCatalog);
  const palette = renderPaletteTokens("light");
  assert.match(html, /id="palette"/);
  assert.match(html, /id="typeface"/);
  assert.match(html, /id="icons"/);
  assert.match(html, /class="mw-swatch"/);
  assert.match(html, /class="mw-icon-lib"/);
  assert.match(html, /Noto Sans SC/);
  assert.match(palette, /--hue-indigo:\s*#5e6ad2;/u);
  assert.doesNotMatch(INTERACTION_TEXTURE_STYLES, /--hue-indigo:/u, "the texture layer leaves palette values to the skin");
  // RAC-704/705 (PG-075): one neutral tint for every plugin surface; no custom property or selector per plugin.
  assert.doesNotMatch(INTERACTION_TEXTURE_STYLES, /--plugin-goals/);
  assert.match(INTERACTION_TEXTURE_STYLES, /\[data-work-surface\], \[data-record-owner\], \.tab-item\[data-plugin\][^{}]*\{ --plugin-tint: var\(--ink-soft\); \}/);
  assert.doesNotMatch(INTERACTION_TEXTURE_STYLES, new RegExp(String.raw`\[data-work-surface="${builtinPluginUuid("feed")}"\]|\.tab-item\[data-plugin="${builtinPluginUuid("feed")}"\]`));
  // The empty mark is the shared paper picture drawn by the final layer (spec → 第三轮 · 空状态插图); the texture
  // layer no longer tints it, and the board shows it.
  assert.doesNotMatch(INTERACTION_TEXTURE_STYLES, /\.mw-empty__mark/);
  assert.match(html, /class="mw-empty__mark"/);
  assert.match(INTERACTION_TEXTURE_STYLES, /\.mw-stage-entry:is\(\.is-selected, \.is-open, \[aria-selected="true"\]\)/);
  assert.match(INTERACTION_TEXTURE_STYLES, /\.plugin-rail \.immersive-plugin-link svg \{ color: var\(--plugin-tint, var\(--faint\)\)/);
  assert.doesNotMatch(INTERACTION_TEXTURE_STYLES, /\.plugin-rail \.immersive-plugin-link svg \{ color: var\(--faint\)/);
  assert.doesNotMatch(INTERACTION_TEXTURE_STYLES, /\.plugin-rail \.immersive-plugin-link:hover svg \{ color: var\(--ink-soft\)/);
  assert.deepEqual([...listedIconNames()].sort(), [...registeredIconNames()].sort());
  assert.match(html, /<span>inbox<\/span>/);
  assert.match(html, /Indigo/);
  assert.match(html, /Goals/);
  assert.match(html, /内容平面/);
  assert.match(html, /内容标记/);
  assert.match(html, /陶土/);
  assert.match(palette, /--content-accent:\s*var\(--action\)/u);
  assert.match(palette, /--mark-clay:\s*#B27460;/u);
});

test("visible single-choice selects open an mw-menu instead of the OS picker", () => {
  assert.match(PRIMITIVE_STYLES, /\.mw-select-picker \{/);
  assert.match(PRIMITIVE_STYLES, /\.mw-select-picker__menu/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /data-mw-select-picker/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /dataset\.mwSelectSkip === "true"/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /select\.hidden/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /aria-hidden"\) === "true"/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /className = "mw-menu mw-select-picker__menu"/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /name === "mw-select" \|\| name === "mw-input" \|\| name === "mw-textarea"/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /dispatchEvent\(new Event\("change"/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /HTMLSelectElement\.prototype/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /addEventListener\("DOMContentLoaded", start\)/);
  assert.match(SELECT_MENU_CLIENT_SCRIPT, /addEventListener\("load"/);
  assert.doesNotMatch(SELECT_MENU_CLIENT_SCRIPT, /select\.multiple \|\| Number\(select\.size\) > 1\) return false/);
});

test("empty states and calendars keep copy grouped and readable", () => {
  assert.match(PRIMITIVE_STYLES, /\.mw-empty \{[\s\S]*align-content: start;[\s\S]*color: var\(--ink-soft\)/);
  assert.match(PRIMITIVE_STYLES, /\.mw-empty__mark, \.mw-empty > svg \{ color: var\(--plugin-tint, var\(--muted\)\)/);
  assert.match(PRIMITIVE_STYLES, /\.frame-empty\.mw-empty \{[\s\S]*justify-content: center;[\s\S]*gap: 12px/);
  assert.match(PRIMITIVE_STYLES, /\.mw-calendar__outside \{ color: var\(--faint\); \}/);
  assert.doesNotMatch(PRIMITIVE_STYLES, /\.mw-calendar__outside \{[^}]*opacity:/);
});

test("plugin rail reuses the segmented thumb and stages share the one arrival", () => {
  assert.match(MICRO_INTERACTION_STYLES, /\.plugin-rail-items/);
  assert.match(MICRO_INTERACTION_STYLES, /--seg-tint/);
  assert.doesNotMatch(MICRO_INTERACTION_STYLES, /assistant-island-card/, "RAC-1823: the island card left the rail, and its thumb rules with it");
  assert.match(MICRO_INTERACTION_STYLES, /aria-expanded="true"/);
  assert.match(MICRO_INTERACTION_STYLES, /\.is-arriving \{ animation: craft-rise var\(--dur-arrive, 420ms\)/);
  // K3 (UIV-12): the Assistant's composer sits in the bar, no longer a popover; menus and the select picker still arrive as popovers.
  assert.match(MICRO_INTERACTION_STYLES, /:is\(\.mw-menu, \.mw-select-picker__menu\):popover-open/);
  assert.doesNotMatch(MICRO_INTERACTION_STYLES, /\.assistant-composer\):popover-open/);
  assert.match(MICRO_INTERACTION_STYLES, /prefers-reduced-motion: reduce[\s\S]*\.is-arriving[\s\S]*animation: none/);
});


test("embedded directory panels keep the component structure without joining host navigation", () => {
  const html = renderDirectoryPanel({ pluginId: builtinPluginUuid("coding"), embedded: true, label: "会话", listLabel: "会话", body: "" });
  assert.match(html, /data-slot="directory"/);
  assert.match(html, /mw-dir__label/);
  assert.doesNotMatch(html, /data-directory-panel=/);
});

// K1-01: the shared helper must protect single-quoted attributes before server copies adopt it.
test("K1-01 shared HTML escaping protects text and both attribute quote delimiters", () => {
  const value = `O'Reilly & <img src=x onerror="alert(1)">`;
  assert.equal(escapeHtml(value), "O&#039;Reilly &amp; &lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
  assert.equal(`<span title='${escapeHtml(value)}'>${escapeHtml(value)}</span>`,
    "<span title='O&#039;Reilly &amp; &lt;img src=x onerror=&quot;alert(1)&quot;&gt;'>O&#039;Reilly &amp; &lt;img src=x onerror=&quot;alert(1)&quot;&gt;</span>");
  assert.equal(renderAttrs({ title: value, disabled: true, hidden: false }),
    ' title="O&#039;Reilly &amp; &lt;img src=x onerror=&quot;alert(1)&quot;&gt;" disabled');
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
  assert.equal(escapeHtml(0), "0");
  assert.equal(escapeHtml(false), "false");
});

test("an attribute name that could end the attribute or the tag is refused; ordinary names, data- and aria- names are written as they are", () => {
  for (const name of ["", "on click", "x\"y", "x'y", "a>b", "<img", "a/b", "a=b", "a\nb", "a\u0000b", "a\u007fb"]) {
    assert.throws(() => renderAttrs({ [name]: "v" }), TypeError, JSON.stringify(name));
  }
  assert.equal(renderAttrs({ "data-create-submit": true, "aria-label": "名字", "x:y": "1", "@click": "go" }), ' data-create-submit aria-label="名字" x:y="1" @click="go"');
  // A name whose value is left out is not written, so it is not checked either.
  assert.equal(renderAttrs({ "bad name": undefined, ok: "1" }), ' ok="1"');
});

test("RAC-1823 the rail's thumb and texture rules name no assistant island, and the thumb reads the current option the one way", () => {
  assert.doesNotMatch(INTERACTION_TEXTURE_STYLES, /assistant-island/, "the texture layer has no rule for the island class");
  assert.doesNotMatch(MICRO_INTERACTION_CLIENT_SCRIPT, /assistant-island/, "the thumb's script does not look for the island card");
  assert.match(MICRO_INTERACTION_STYLES, /\.plugin-rail-items/, "the rail's own items are still a segmented track");
  assert.match(MICRO_INTERACTION_CLIENT_SCRIPT, /const current = track\.querySelector\(":scope > " \+ SEGMENT_CURRENT\);/, "and its current option is the one marked current");
});

test("P0-3 catalog say returns plain text without double HTML escaping and resolves active locale without workbench.env.title lookup", () => {
  const sampleArg = "A & B <test>";
  const expectedEscaped = "A &amp; B &lt;test&gt;";
  const basePacks = (["zh", "en", "ja"] as const).map(tag => workbenchPlatformText.pack(tag)!);
  const renamedEnvPacks = basePacks.map(pack => ({
    ...pack,
    messages: { ...pack.messages, "workbench.env.title": `Custom Renamed Heading (${pack.locale})` },
  }));
  const expectedPrefixes = {
    zh: "选了推荐动作：",
    en: "Chose suggested action: ",
    ja: "推奨操作を選択しました：",
  } as const;

  for (const [label, packs] of [["standard packs", basePacks], ["renamed workbench.env.title packs", renamedEnvPacks]] as const) {
    for (const locale of ["zh", "en", "ja"] as const) {
      const cleanup = installTextForTest({ packs, locale });
      try {
        const say = resolveCatalogSay();
        const catalogPlain = say("workbench.catalog-board.ex.ctx-log-choose", { key: sampleArg });
        assert.ok(catalogPlain.startsWith(expectedPrefixes[locale]), `${label} (${locale}): catalog sub-pack resolved in active locale, got ${JSON.stringify(catalogPlain)}`);
        assert.ok(catalogPlain.includes(sampleArg), `${label} (${locale}): catalog say returns unescaped plain text`);
        assert.equal(catalogPlain.includes("&amp;") || catalogPlain.includes("&lt;"), false, `${label} (${locale}): catalog say does not pre-escape HTML`);
        const catalogEscaped = escapeHtml(catalogPlain);
        assert.ok(catalogEscaped.includes(expectedEscaped), `${label} (${locale}): escapeHtml(say(...)) single-escapes special characters`);
        assert.equal(/&amp;(?:amp|lt|gt);/u.test(catalogEscaped), false, `${label} (${locale}): escapeHtml(say(...)) never double-escapes`);

        const mainPlain = say("workbench.env.rename", { title: sampleArg });
        assert.ok(mainPlain.includes(sampleArg), `${label} (${locale}): fallback t.text path returns unescaped plain text`);
        assert.equal(mainPlain.includes("&amp;") || mainPlain.includes("&lt;"), false, `${label} (${locale}): fallback t.text path does not pre-escape HTML`);
        const mainEscaped = escapeHtml(mainPlain);
        assert.ok(mainEscaped.includes(expectedEscaped), `${label} (${locale}): escapeHtml(say(...)) single-escapes main workbench keys`);
        assert.equal(/&amp;(?:amp|lt|gt);/u.test(mainEscaped), false, `${label} (${locale}): escapeHtml(say(...)) never double-escapes main workbench keys`);
      } finally {
        cleanup();
      }
    }
  }
});
