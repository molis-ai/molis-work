import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { withPageText } from "./fixtures/page-text.js";
import test from "node:test";

import { escapeHtml, installTextForTest, renderAttrs, renderButton, renderDirectoryPanel, renderDirectoryRow, renderField, renderInput, renderSlider } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { ICON_LIBRARY, registeredIconNames, renderAlertDialog, renderHint, renderSheet } from "@molis-ai/molis-work-design-system";
import { PRIMITIVE_CATALOG_IDS, renderPrimitiveCatalog, resolveCatalogSay } from "@molis-ai/molis-work-design-board";
// The board's words (`resources/locales/catalog/`) are registered by the board's own entry, as when the Host loads it in developer mode.
import "@molis-ai/molis-work-app-workbench/board";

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

test("the catalog shows every primitive and every registered icon", () => {
  const html = withPageText("zh", [], renderPrimitiveCatalog);
  for (const id of PRIMITIVE_CATALOG_IDS) assert.ok(html.includes(`data-primitive="${id}"`), id);
  assert.deepEqual([...new Set(ICON_LIBRARY.flatMap((group) => group.icons))].sort(), [...registeredIconNames()].sort());
});

test("a slider starts at its value and shows it", () => {
  const slider = renderSlider({ name: "density", value: 28, min: 24, max: 44, label: "密度" });
  assert.match(slider, /--slider-progress: 20%/);
  assert.match(slider, /<output>28<\/output>/);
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

test("P0-3 catalog say returns plain text without double HTML escaping and resolves active locale without workbench.env.title lookup", () => {
  const sampleArg = "A & B <test>";
  const expectedEscaped = "A &amp; B &lt;test&gt;";
  const basePacks = (["zh", "en", "ja"] as const).map(tag => workbenchPlatformText.pack(tag)!);
  const renamedEnvPacks = basePacks.map(pack => ({
    ...pack,
    messages: { ...pack.messages, "workbench.env.title": `Custom Renamed Heading (${pack.locale})` },
  }));
  const expectedPrefixes = {
    zh: "已选择推荐动作：",
    en: "Selected suggested action: ",
    ja: "推奨アクションを選択しました：",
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
