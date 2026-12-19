import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { buildSync } from "esbuild";
import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { pagePack, pageText } from "./fixtures/page-text.js";
import { pptTestPorts } from "./fixtures/ppt-actions.js";
import { formTestPorts } from "./fixtures/form-actions.js";
import { datasetTestPorts } from "./fixtures/dataset-actions.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  pluginMarketCards, railEntries,
} from "@molis-ai/molis-work-app-workbench";
import { datasetActions, mergeDatasetDraftRows, parseCsv, toCsv } from "@molis-ai/molis-work-plugin-dataset";
import { openDatasetStore } from "./fixtures/plugin-home-stores.js";
import { FORM_STYLES, formActions } from "@molis-ai/molis-work-plugin-form";
import { openFormStore } from "./fixtures/plugin-home-stores.js";
import { pptActions } from "@molis-ai/molis-work-plugin-ppt";
import { openPptStore } from "./fixtures/plugin-home-stores.js";
import {
  renderMolisWorkWeb,
  renderMolisWorkWorkbenchClientScript,
  renderMolisWorkWorkbenchStylesheet,
  renderMolisWorkWorkbenchWithPluginStylesheets,
  type MolisWorkWebView,
} from "./workbench-renderer-fixture.js";
import { BUILTIN_PLUGIN_IDS, pagePluginDirectory } from "@molis-ai/molis-work-app-local-host";
import { withHostPluginFacts } from "./fixtures/host-plugin-facts.js";

const PROJECT = "project-creative-tools";
const OTHER = "project-other";

function emptyView(): MolisWorkWebView {
  return {
    snapshot: {
      board: {
        project_id: "board-creative-tools",
        title: "创作工具",
        active_goal_id: null,
        created_at: "2026-09-21T00:00:00.000Z",
        updated_at: "2026-09-21T00:00:00.000Z",
      },
      cursor: 0,
      goals: [],
      relations: [],
      goal_tree_proposals: [],
      
    },
    project: { project_id: PROJECT, display_name: "创作工具" },
    projects: [{ project_id: PROJECT, display_name: "创作工具" }],
    route_prefix: `/projects/${PROJECT}`,
    enabled_plugins: ["form", "dataset", "ppt"].map(builtinPluginUuid),
    demo: false,
    active_goal_id: null,
    goals: [],
    archived_goals: [],
    trashed_goals: [],
    counts: {},
    input_bindings: [],
    policy_bindings: [],
    events: [],
    feed: {
      sources: [],
      feed_items: [],
      attention_entries: [],
      runs: [],
      out_rules: [],
    },
  } as MolisWorkWebView;
}

async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "creative-tools-"));
  try {
    return await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test("Forms / Dataset / PPT 由项目按分区启用，不再是常开的个人插件（第 107 批做法 A）", () => {
  assert.equal(BUILTIN_PLUGIN_IDS.includes("functions" as never), false, "判断已迁入系统服务");
  assert.equal([...BUILTIN_PLUGIN_IDS].includes("characters"), false, "角色是宿主设置的一节，不是插件（CHR-1）");
  for (const id of ["form", "dataset", "ppt"]) {
    assert.equal(BUILTIN_PLUGIN_IDS.includes(builtinPluginUuid(id)), true, `${id} 由项目添加`);
  }
  const creative = ["form", "dataset", "ppt"].map(builtinPluginUuid);
  const rail = railEntries([builtinPluginUuid("goals"), ...creative, "files"], pagePluginDirectory()).map((entry) => entry.surface);
  assert.deepEqual(rail.filter((id) => creative.includes(id)), creative);
  const market = pluginMarketCards(pagePluginDirectory());
  for (const id of ["form", "dataset", "ppt"]) assert.ok(market.some(card => card.id === builtinPluginUuid(id)), `${id} 可从市场添加到本分区`);
  assert.equal(market.find((card) => card.id === builtinPluginUuid("form"))?.copy, "建问卷，收答卷，看逐题汇总。");
});

test("工作台提供三个创作插件入口与共用样式", () => {
  const html = renderMolisWorkWeb(withHostPluginFacts({ ...emptyView(), plugin_directory: undefined }));
  assert.match(html, new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("form")}"`));
  assert.match(html, new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("dataset")}"`));
  assert.match(html, new RegExp(String.raw`data-work-surface-open="${builtinPluginUuid("ppt")}"`));
  assert.match(html, /data-project-id="project-creative-tools"/);
  assert.match(renderMolisWorkWorkbenchWithPluginStylesheets(), /--tab-tone: var\(--ink-soft\)/);
  // A form pane arrives with the product's one rise on the state clock; the plugin writes no keyframes of its own.
  assert.match(renderMolisWorkWorkbenchStylesheet(), /@keyframes craft-rise \{/);
  assert.match(FORM_STYLES, /\[data-form-pane\]:not\(\[hidden\]\) \{ animation: craft-rise var\(--dur-move\)/);
  assert.doesNotMatch(FORM_STYLES, /@keyframes/);
  assert.ok(!Object.values(pagePack("form", "zh").messages).includes("1 到 5"));
});

test("工作台客户端脚本在挂上三个创作插件后仍能解析", () => {
  const script = renderMolisWorkWorkbenchClientScript();
  assert.doesNotThrow(() => new Function(script));
  const bundle = readFileSync("plugins/native/form/dist/client.mjs", "utf8");
  assert.match(bundle, /data-question-move/);
  assert.match(bundle, /mw-check/);
  assert.match(bundle, /form-preview-rating/);
  assert.match(bundle, /data-option-remove/);
  assert.match(bundle, /data-form-result-list/);
  assert.match(bundle, /form\.fill\.missing-required/);
  assert.match(bundle, /form\.result\.loading/);
  assert.match(bundle, /mw-stage-entry directory-list-row/);
  assert.match(bundle, /is-arriving/);
});

test("Dataset：画出来又删掉的行丢掉，没画出来的行（筛掉的、长表还没画到的）原样留下", () => {
  const deleted = mergeDatasetDraftRows(
    [
      { id: "keep-hidden", cells: { name: "苹果" } },
      { id: "deleted", cells: { name: "香蕉" } },
      { id: "visible", cells: { name: "香蕉派" } },
    ],
    [{ id: "visible", cells: { name: "香蕉派改" } }],
    new Set(["deleted", "visible"]),
  );
  assert.deepEqual(deleted.map((row) => row.id), ["keep-hidden", "visible"]);
  assert.equal(deleted.find((row) => row.id === "visible")?.cells?.name, "香蕉派改");
  assert.equal(deleted.find((row) => row.id === "keep-hidden")?.cells?.name, "苹果");

  const appended = mergeDatasetDraftRows(
    [{ id: "old", cells: { name: "一" } }],
    [
      { id: "old", cells: { name: "一" } },
      { id: "new", cells: { name: "二" } },
    ],
    new Set(["old"]),
  );
  assert.deepEqual(appended.map((row) => row.id), ["old", "new"]);

  // A long table drawn a window at a time: rows past the window are kept, in place, with what they held.
  const selected = Array.from({ length: 1000 }, (_, index) => ({ id: `r${index}`, cells: { name: String(index) } }));
  const drawn = new Set(selected.slice(0, 200).map((row) => row.id));
  const onScreen = selected.slice(0, 200).filter((row) => row.id !== "r5").map((row) => row.id === "r7" ? { ...row, cells: { name: "改" } } : row);
  const windowed = mergeDatasetDraftRows(selected, onScreen, drawn);
  assert.equal(windowed.length, 999);
  assert.equal(windowed.some((row) => row.id === "r5"), false);
  assert.equal(windowed.find((row) => row.id === "r7")?.cells.name, "改");
  assert.deepEqual(windowed.slice(-2).map((row) => row.cells.name), ["998", "999"]);

});

test("Forms：建题、预览提交、结果计数，重开还在；出题是本地 stub", async () => {
  await withHome(async (home) => {
    const store = openFormStore(home, PROJECT);
    // Form's routes are its Runtime plugin's now (tests/form-runtime-routes.test.ts); the same steps through its actions.
    const { actions } = formTestPorts(store, PROJECT);
    const created = await actions.invoke(formActions.create, { title: "周报" });
    const id = created.form.id;
    assert.equal(created.form.project_id, PROJECT);
    await assert.rejects(actions.invoke(formActions.draft, { id, prompt: "团队使用的工具" }),
      { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    await actions.invoke(formActions.update, { id,
      questions: [{ id: "q1", type: "singleChoice", title: "用得最多的工具", required: true, order: 1, options: [{ id: "a", label: "编辑器" }, { id: "b", label: "终端" }] }] });
    const generatedForm = (await actions.invoke(formActions.generate, { id, prompt: "你最常用的工具是什么" })).form;
    assert.equal(generatedForm.questions.at(-1)?.title, "你最常用的工具是什么");
    assert.equal(generatedForm.questions.at(-1)?.type, "text");
    await actions.invoke(formActions.publish, { id });
    await assert.rejects(
      () => actions.invoke(formActions.submit, { id, answers: {} }),
      { code: "form.invalid", text_key: "form.fill.missing-required-title", text_args: { title: "用得最多的工具" } },
    );
    await actions.invoke(formActions.submit, { id, answers: { q1: "编辑器" } });
    const results = await actions.invoke(formActions.results, { id });
    assert.equal(results.analysis.submission_count, 1);
    store.close();

    const reopened = openFormStore(home, PROJECT);
    const listed = reopened.list();
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.title, "周报");
    assert.equal(reopened.analyze(id).submission_count, 1);
    reopened.close();
  });
});

test("Dataset：行列、CSV、导出、版本回滚，重开还在；加列是本地 stub", async () => {
  await withHome(async (home) => {
    const store = openDatasetStore(home, PROJECT);
    const { actions } = datasetTestPorts(store, PROJECT);
    const created = await actions.invoke(datasetActions.create, { title: "成绩" });
    const id = created.dataset.id;
    const imported = await actions.invoke(datasetActions.import, { id, csv: "姓名,分数\n一骏,95\n小陈,88" });
    const table = imported.dataset;
    assert.equal(table.columns.length, 2);
    assert.equal(table.rows.length, 2);
    assert.equal(table.columns[0]?.type, "text");
    assert.equal(table.columns[1]?.type, "number");
    const generated = await actions.invoke(datasetActions.generate, { id, prompt: "完成日期" });
    const withColumn = generated.dataset;
    assert.equal(withColumn.columns.at(-1)?.name, "完成日期");
    assert.equal(withColumn.columns.at(-1)?.type, "text");
    await actions.invoke(datasetActions.snapshot, { id, note: "导入后" });
    await actions.invoke(datasetActions.update, { id, rows: [] });
    const versions = await actions.invoke(datasetActions.versions, { id });
    const versionId = versions.items[0]?.id ?? "";
    const rolled = await actions.invoke(datasetActions.rollback, { id, version_id: versionId });
    const restored = rolled.dataset;
    assert.equal(restored.rows.length, 2);
    const exported = await actions.invoke(datasetActions.export, { id });
    const csv = exported.csv;
    assert.match(csv, /姓名/);
    assert.match(csv, /一骏/);
    const parsed = parseCsv(csv);
    assert.equal(parsed.rows.length, 2);
    assert.equal(parseCsv("日期\n2026-09-21\n2026-09-22").columns[0]?.type, "date");
    assert.equal(parseCsv("备注\n1\n待定").columns[0]?.type, "text");
    const quoted = parseCsv('备注\n"a""b"');
    assert.equal(Object.values(quoted.rows[0]?.cells ?? {})[0], 'a"b');
    assert.match(toCsv(store.get(id)), /95/);
    store.close();

    const reopened = openDatasetStore(home, PROJECT);
    assert.equal(reopened.get(id).rows.length, 2);
    reopened.close();
  });
});

test("PPT：多页编辑、主题色、JSON 导出字段，重开还在", async () => {
  await withHome(async (home) => {
    const store = openPptStore(home, PROJECT);
    const { actions } = pptTestPorts(store, PROJECT);
    const created = await actions.invoke(pptActions.create, { title: "季度回顾" });
    const id = created.presentation.id;
    await assert.rejects(actions.invoke(pptActions.outlineAi, { id, text: "季度回顾" }),
      { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    const updated = await actions.invoke(pptActions.update, {
      id,
      color_primary: "#5e6ad2",
      slides: [
        { id: "s1", title: "开场", bullets: ["这一季做了什么"], notes: "慢一点", order: 1 },
        { id: "s2", title: "下一步", bullets: ["把问卷接回来", "把表格接回来"], notes: "", order: 2 },
      ],
    });
    const deck = updated.presentation;
    assert.equal(deck.slides.length, 2);
    assert.equal(deck.slides[1]?.title, "下一步");
    assert.deepEqual(deck.slides[0]?.bullets, ["这一季做了什么"]);
    assert.equal(deck.color_primary, "#5e6ad2");
    const exported = await actions.invoke(pptActions.export, { id });
    assert.match(exported.content, /开场/);
    assert.match(exported.content, /把表格接回来/);
    store.close();

    const reopened = openPptStore(home, PROJECT);
    assert.equal(reopened.get(id).slides.length, 2);
    reopened.close();
  });
});

test("问卷、数据表、演示稿按项目隔离", async () => {
  await withHome(async (home) => {
    // Each partition has its own library of each plugin (U2): what one project's store holds, the other's cannot see or reach.
    const forms = openFormStore(home, PROJECT), otherForms = openFormStore(home, OTHER);
    const datasets = openDatasetStore(home, PROJECT), otherDatasets = openDatasetStore(home, OTHER);
    const ppts = openPptStore(home, PROJECT), otherPpts = openPptStore(home, OTHER);
    const formA = forms.create({ title: "项目甲问卷" });
    otherForms.create({ title: "项目乙问卷" });
    datasets.create({ title: "项目甲表" });
    otherDatasets.create({ title: "项目乙表" });
    ppts.create({ title: "项目甲演示" });
    otherPpts.create({ title: "项目乙演示" });
    assert.deepEqual(forms.list().map((item) => item.title), ["项目甲问卷"]);
    assert.deepEqual(otherForms.list().map((item) => item.title), ["项目乙问卷"]);
    assert.deepEqual(datasets.list().map((item) => item.title), ["项目甲表"]);
    assert.deepEqual(otherPpts.list().map((item) => item.title), ["项目乙演示"]);
    assert.throws(() => otherForms.get(formA.id), { code: "form.not_found" });
    // A page asking Forms in one project for another project's forms is refused by the route: tests/form-runtime-routes.test.ts.
    for (const store of [forms, otherForms, datasets, otherDatasets, ppts, otherPpts]) store.close();
  });
});

test("PPT 挂载界面用色块单选组而非原生 type=color，且幻灯片标签同步转义动态选择器", () => {
  const script = buildSync({
    stdin: {
      resolveDir: join(process.cwd(), "plugins/native/ppt/src/browser"),
      contents: 'export { mountPptWorkbench } from "./workbench.ts"; export { installSlides } from "./slides.ts";',
    },
    bundle: true, platform: "browser", format: "iife", globalName: "pptBrowser", write: false,
  }).outputFiles[0]!.text;

  const word = pageText("zh", "ppt");
  const cssEscape = (v: string) => v.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
  const pptBrowser = runInNewContext(script + "\npptBrowser", {
    t: Object.assign((key: string, args?: Record<string, string>) => word(key, args), { text: word }),
    CSS: { escape: cssEscape },
  }) as {
    mountPptWorkbench: (root: { innerHTML: string; dataset: Record<string, string>; setAttribute: (k: string, v: string) => void; classList: { add: () => void } }) => void;
    installSlides: (page: Record<string, unknown>) => void;
  };

  // 1. Behavioral DOM check: mounting PPT renders swatch radiogroups and never renders native <input type="color">.
  const stageRoot = { innerHTML: "", dataset: {} as Record<string, string>, setAttribute() {}, classList: { add() {} } };
  pptBrowser.mountPptWorkbench(stageRoot);
  assert.match(stageRoot.innerHTML, /data-ppt-color-primary[^>]*role="radiogroup"/);
  assert.match(stageRoot.innerHTML, /data-ppt-color-background[^>]*role="radiogroup"/);
  assert.match(stageRoot.innerHTML, /data-ppt-color-text[^>]*role="radiogroup"/);
  assert.match(stageRoot.innerHTML, /data-ppt-swatch="#/);
  assert.doesNotMatch(stageRoot.innerHTML, /<input\b[^>]*\btype=["']?color\b/i, "PPT color controls must be custom swatch buttons, never native type=color inputs");

  // 2. Behavioral CSS.escape check in slides.ts syncSlideLabel.
  const slideId = 'slide"1]';
  const indexMark = { textContent: "" };
  const labelMark = { textContent: "" };
  const button = {
    querySelector: (sel: string) => sel === ".ppt-slide-index" ? indexMark : sel === ".ppt-slide-title" ? labelMark : null,
  };
  const queried: string[] = [];
  const page: Record<string, unknown> = {
    el: {
      slideList: {
        querySelector: (sel: string) => { queried.push(sel); return sel === `[data-slide-id="${cssEscape(slideId)}"] [data-slide-select]` ? button : null; },
      },
      slideTitle: { value: "封面页" },
    },
    s: {
      slideKey: slideId,
      selected: { slides: [{ id: slideId, title: "旧标题", bullets: [], notes: "", order: 1 }] },
    },
  };
  pptBrowser.installSlides(page);
  (page.syncSlideLabel as () => void)();
  assert.equal(queried[0], `[data-slide-id="${cssEscape(slideId)}"] [data-slide-select]`, "syncSlideLabel must escape slideKey with CSS.escape");
  assert.equal(indexMark.textContent, "1");
  assert.equal(labelMark.textContent, "封面页");
});
