import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hostTextProblems, pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { t as uiText, say, activeUiLocale } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pageTextScript } from "./fixtures/page-text.js";
import { ChromeHarness } from "@molis-ai/molis-work-test-kit/browser";
import { frozenGoalsStage, goalParts, goalsFirstPaint } from "./fixtures/goals-stage.js";
import * as renderers from "./workbench-renderer-fixture.js";
import type { MolisWorkWebView } from "./workbench-renderer-fixture.js";

// RAC-2680 / SLIM-06 (Decision 70): deterministic structural + srcdoc isolation checks across Goals rendered
// surfaces in zh/en/ja (replacing the retired golden.json SHA-256 hash lock) and FSS-36 RAC-2686 real-Chrome
// plural / owner-isolation checks. View fixture: tests/fixtures/goals-page-golden/view.json.
const GOLDEN = new URL("./fixtures/goals-page-golden/", import.meta.url);
const TOKEN = "golden-control-token";
const NOW = Date.parse("2026-10-30T09:00:00.000Z"); // The instant held by the view fixture.
const PROJECT = { project_id: "golden", display_name: "Golden project" };

type GoalsGoldenView = MolisWorkWebView & {
  goals: readonly renderers.WebGoalView[];
  archived_goals: readonly renderers.WebGoalView[];
  trashed_goals: readonly renderers.WebGoalView[];
};

const baseView = JSON.parse(readFileSync(new URL("view.json", GOLDEN), "utf8")) as GoalsGoldenView;
const view: GoalsGoldenView = { ...baseView, project: PROJECT, projects: [PROJECT], route_prefix: "/projects/golden", demo: false, shown_plugins: [builtinPluginUuid("goals")], enabled_plugins: [builtinPluginUuid("goals")] };
// The existing frozen view contains Chinese DTO labels. These English fields come from an independent production read of
// the same seeded Goal states; all business values and every other fixture field stay in the original view.
type ViewWords = Pick<GoalsGoldenView["goals"][number], "status_label" | "main_action_label" | "action_summary">;
const englishWords = JSON.parse(readFileSync(new URL("view-words-en.json", GOLDEN), "utf8")) as Record<string, Partial<ViewWords>>;
function viewFor(locale: "zh" | "en"): GoalsGoldenView {
  if (locale === "zh") return view;
  const localized = (goal: GoalsGoldenView["goals"][number]) => ({ ...goal, ...englishWords[goal.goal.goal_id] });
  return { ...view, goals: view.goals.map(localized), archived_goals: view.archived_goals.map(localized), trashed_goals: view.trashed_goals.map(localized) };
}
const guidance = { entries: [], inactive_entries: [], proposals: [], revisions: [] };
const SECTIONS = ["general", "guidance", "rules"] as const;

type Draw = (view: GoalsGoldenView) => string;
const parts = (view: GoalsGoldenView, id: string | undefined, selection: "current" | "archive" | "trash") =>
  goalParts(frozenGoalsStage(view, selection, id), PROJECT.project_id, PROJECT.display_name, activeUiLocale()!);
const pages: Record<string, Draw> = {
  "page-current": (view) => renderers.renderMolisWorkWeb(view, "V1", false, false, TOKEN),
  "page-current-decision": (view) => renderers.renderMolisWorkWeb(view, "DECIDE", false, false, TOKEN),
  "page-current-none": (view) => renderers.renderMolisWorkWeb(view, undefined, false, false, TOKEN),
  "page-archive": (view) => renderers.renderMolisWorkWeb(view, "GRAPH", true, false, TOKEN),
  "page-archive-none": (view) => {
    const next: GoalsGoldenView = { ...view, archived_goals: [] };
    return renderers.renderMolisWorkWeb(next, undefined, true, false, TOKEN);
  },
  "page-trash": (view) => renderers.renderMolisWorkWeb(view, "AUTO-CONNECT", false, true, TOKEN),
  "page-trash-none": (view) => {
    const next: GoalsGoldenView = { ...view, trashed_goals: [] };
    return renderers.renderMolisWorkWeb(next, undefined, false, true, TOKEN);
  },
  "refresh-current": (view) => parts(view, "V1", "current").refresh(),
  "refresh-current-none": (view) => parts(view, undefined, "current").refresh(),
  "refresh-archive": (view) => parts(view, "GRAPH", "archive").refresh(),
  "refresh-trash": (view) => parts(view, "AUTO-CONNECT", "trash").refresh(),
  "momentum-current": (view) => parts(view, "V1", "current").momentum() ?? "(none)",
  "momentum-archive": (view) => parts(view, "GRAPH", "archive").momentum() ?? "(none)",
  "momentum-missing": (view) => parts(view, "NO-SUCH", "current").momentum() ?? "(none)",
  "document-current": (view) => parts(view, "V1", "current").document() ?? "(none)",
  "document-decision": (view) => parts(view, "DECIDE", "current").document() ?? "(none)",
  "document-archive": (view) => parts(view, "GRAPH", "archive").document() ?? "(none)",
  "document-trash": (view) => parts(view, "AUTO-CONNECT", "trash").document() ?? "(none)",
  "document-missing": (view) => parts(view, "NO-SUCH", "current").document() ?? "(none)",
  ...Object.fromEntries(SECTIONS.map(section => [`settings-${section}`, (view: MolisWorkWebView) => renderers.renderMolisWorkProjectSettingsHub(view, guidance, TOKEN, section)])),
  ...Object.fromEntries(SECTIONS.map(section => [`settings-${section}-embedded`, (view: MolisWorkWebView) => renderers.renderMolisWorkProjectSettingsHub(view, guidance, TOKEN, section, section)])),
};

// Batch 113 SLIM-06 6B (Decision 70): Goals renders in an opaque srcdoc plugin frame
// (`data-plugin-client="<plugin_uuid>"` + `<script type="application/json" data-plugin-initial>`).
const dataBlock = /type="application\/json"/;
const markup = (html: string): string => html
  .replace(/<script\b([^>]*)>[\s\S]*?<\/script>/g, (script, attributes: string) => dataBlock.test(attributes) && !attributes.includes("data-plugin-directory") ? script : "<script></script>")
  .replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, "<style></style>")
  .replace(/<svg class="icon-sprite"[^>]*>[\s\S]*?<\/svg>/, '<svg class="icon-sprite"></svg>');
const drawn: Record<string, string> = {};
const stages: Record<string, string> = {};

const EXPECTED_PAGE_GOALS: Readonly<Record<string, { boardView: "current" | "archive" | "trash"; goalId?: string }>> = {
  "page-current": { boardView: "current", goalId: "V1" },
  "page-current-decision": { boardView: "current", goalId: "DECIDE" },
  "page-current-none": { boardView: "current" },
  "page-archive": { boardView: "archive", goalId: "GRAPH" },
  "page-archive-none": { boardView: "archive" },
  "page-trash": { boardView: "trash", goalId: "AUTO-CONNECT" },
  "page-trash-none": { boardView: "trash" },
};

for (const locale of ["zh", "en"] as const) for (const [name, draw] of Object.entries(pages)) {
  test(`RAC-2680 SLIM-06: Goals ${name} in ${locale} renders deterministically with proper srcdoc isolation`, (t) => {
    const timeZone = process.env.TZ;
    t.after(() => { if (timeZone === undefined) delete process.env.TZ; else process.env.TZ = timeZone; });
    process.env.TZ = "UTC";
    t.mock.method(Date, "now", () => NOW);
    const whole = runWithLocale(locale, () => draw(viewFor(locale)));
    const repeat = runWithLocale(locale, () => draw(viewFor(locale)));
    assert.equal(markup(whole), markup(repeat), `${name}.${locale} renders deterministically`);
    const key = `${name}.${locale}`;
    drawn[key] = whole;
    if (process.env.MOLIS_WORK_GOLDEN_DUMP === "1") {
      const dumped = join(process.env.MOLIS_WORK_TEST_OUTPUT || tmpdir(), "goals-golden-drawn");
      mkdirSync(dumped, { recursive: true });
      writeFileSync(join(dumped, `${key}.html`), whole);
    }
    assert.doesNotMatch(whole, new RegExp(`data-plugin-shell-style="${builtinPluginUuid("goals")}"`, "u"), `${key}: Goals never injects a shell stylesheet link`);
    if (name in EXPECTED_PAGE_GOALS) {
      const spec = EXPECTED_PAGE_GOALS[name]!;
      assert.doesNotMatch(whole, /<section[^>]+data-goal-canvas-shell(?=[\s>])/u, `${key}: Goals canvas never renders inline in shell DOM`);
      assert.match(whole, new RegExp(String.raw`data-work-surface="${builtinPluginUuid("goals")}"[^>]*data-plugin-client="${builtinPluginUuid("goals")}"`, "u"), `${key}: shell mounts Goals as a standard framed plugin surface`);
      assert.doesNotMatch(whole, /id="molis-work-data"/u, "the shell never receives the Goals bootstrap");
      assert.match(whole, /data-plugin-initial/u, "the shell retains the frame's declared input");
      const collection = { ...viewFor(locale) };
      if (name === "page-archive-none") collection.archived_goals = [];
      if (name === "page-trash-none") collection.trashed_goals = [];
      const page = frozenGoalsStage(collection, spec.boardView, spec.goalId);
      const mount = () => goalsFirstPaint(page, PROJECT.project_id, PROJECT.display_name, locale);
      const first = mount();
      const goalsDoc = stages[key] = first.html;
      assert.equal(first.className, "goals-stage-root workspace");
      assert.equal(first.dataset.boardView, spec.boardView);
      assert.equal(markup(goalsDoc), markup(mount().html), `${key}: browser content is deterministic`);
      assert.ok(goalsDoc.includes('id="molis-work-data"'), `${key}: the Goals frame owns its bootstrap`);
      if (spec.goalId) {
        assert.ok(goalsDoc.includes(`data-select-goal="${spec.goalId}" aria-pressed="true"`), `${key}: selected Goal ${spec.goalId} is pressed in framed Goals`);
      }
    } else if (name === "document-missing") {
      assert.equal(whole, "(none)", `${key}: missing Goal document fragment returns (none)`);
    } else if (name.startsWith("refresh-")) {
      assert.doesNotMatch(whole, /<(?:!doctype|html|head|body)\b/iu);
      assert.match(whole, /data-refresh-tree-chrome/u);
      assert.match(whole, /id="molis-work-data"/u);
    } else if (name.startsWith("momentum-")) {
      assert.doesNotMatch(whole, /<(?:!doctype|html|head|body)\b/iu);
      assert.match(whole, /data-goal-momentum|data-goal-id=/u);
    } else if (name.startsWith("document-")) {
      assert.doesNotMatch(whole, /<(?:!doctype|html|head|body)\b/iu);
      assert.match(whole, /data-goal-view=/u);
    } else if (name.startsWith("settings-")) {
      assert.match(whole, /data-settings-section=|mw-settings-section|data-project-guidance-json|data-authorization-layout/u);
    }
  });
}

test("RAC-2680: the rendered pages differ by locale and name the Goals the view holds", () => {
  const zh = drawn["page-current.zh"], en = drawn["page-current.en"];
  assert.ok(zh && en, "the pages were drawn above");
  assert.notEqual(zh, en);
  assert.notEqual(stages["page-current.zh"], stages["page-current.en"]);
  for (const goalsDoc of [stages["page-current.zh"]!, stages["page-current.en"]!]) {
    assert.ok(goalsDoc.includes('data-goal-id="V1"'), "the selected Goal is in the framed Goals document");
  }
  assert.equal(Object.keys(drawn).length, 2 * Object.keys(pages).length, "every page was drawn in both locales");
});

test("the Japanese frame keeps the selected Goal and translates the creation dialog", () => {
  const page = frozenGoalsStage(viewFor("en"), "current", "V1");
  const { html } = goalsFirstPaint(page, PROJECT.project_id, PROJECT.display_name, "ja");
  assert.ok(html.includes('data-goal-id="V1"'));
  assert.ok(html.includes('data-create-submit>目標を作成</button>'));
});

// The view the pages are drawn from (`fixtures/goals-page-golden/view.json`, 210 KB) is made by `fixtures/goals-page-golden-view.ts`:
// MOLIS_WORK_GOLDEN_VIEW=1 seeds the demo project into a temporary database, reads the view with the real owners, fixes the clock and
// numbers the ids, and writes it.
test("RAC-2680: the view is made again", { skip: process.env.MOLIS_WORK_GOLDEN_VIEW !== "1" }, async () => {
  const { recordGoldenView } = await import("./fixtures/goals-page-golden-view.js");
  writeFileSync(new URL("view.json", GOLDEN), await recordGoldenView());
});

// Root's 2026-11-01 RAC-2680/2686 ruling: fixed words/consumption come from independent B, never a candidate RECORD.
const moved = JSON.parse(readFileSync(new URL("moved-words.json", GOLDEN), "utf8")) as {
  owner: string; words: Record<string, string>;
  interpolation: Array<{ key: string; vars: Record<string, string | number>; en: string; zh: string }>;
};

// Pair the independently recorded B expectations with the exact new owners. Only typographic apostrophes change; the Chinese
// copy, argument values and complete sentences still come from B. (The capsule's words went with the capsule, batch 44.)
const keys = JSON.parse(readFileSync(new URL("stable-keys.json", GOLDEN), "utf8")) as Record<"words" | "interpolation", string[]>;

const reviewedChinese: Readonly<Record<string, string>> = {
  "goals.frame-stage.add-reference-original-stays-its-source": "添加引用后，原内容仍保留在原处。",
  "goals.inputs.accept-input": "确认使用",
  "goals.capsule-items.open-goal-see-latest-progress-next-step": "打开这个目标，查看最新进展和下一步。",
  "goals.guidance-document.project-s-stable-way-working": "项目通常按什么顺序推进工作",
  "goals.guidance-document.shared-standard-completed-work": "工作完成时应达到的共同质量标准",
  "goals.guidance-document.long-term-guidance-shared-all-work-project-assistant": "项目说明供本项目的助理、插件 AI 和你连接的外部 AI 工具长期参考。只有生效的说明会发给 AI，可随时修改并查看版本记录。",
  "goals.guidance-document.write-complete-instruction-future-runtime-can-understand-follow": "写明项目背景与要求，便于 AI 准确遵循而无需猜测",
  "goals.guidance-document.how-runtime-uses": "AI 会怎么参考这份说明",
  "goals.guidance-document.only-active-revisions-sent-placed-before-round-s": "每轮只把当前生效的说明放在任务前发给 AI。修改或停用从下一轮起生效。",
  "goals.frame-stage.put-what-goal-needs-here": "把当前目标需要的内容放在这里",
  "goals.frame-stage.drag-messages-sessions-files-directory-arrange-them-one": "从目录拖入消息、会话或资料，在同一画布上整理目标相关内容。",
  "goals.inputs.add-input": "添加输入…",
  "goals.inputs.create-goal": "或为这个目标新建",
  "goals.inputs.couldn-t-remove": "移除失败",
  "goals.inputs.couldn-t-accept": "未能确认",
  "goals.inputs.version-unavailable": "这个版本暂不可用",
  "goals.inputs.version-archived": "这个版本已归档",
  "goals.inputs.version-can-t-be-found": "找不到这个版本",
  "goals.inputs.follow-original-goal-sees-now-fix-version-goal": "「跟随原文」引用原件，文件更新后可能需要你复核。「固定版本」保留选定版本，不受后续修改影响。",
  "goals.workbench-stage.goal-workspace": "目标工作区",
};

const reviewedEnglish: Readonly<Record<string, string>> = {
  "goals.frame-stage.add-reference-original-stays-its-source": "Add a reference without moving the original.",
  "goals.guidance-document.project-s-stable-way-working": "The usual order of steps in this project",
  "goals.guidance-document.long-term-guidance-shared-all-work-project-assistant": "This project’s Assistant, plugin AI, and connected external AI tools use this shared guidance. Only active entries are sent to AI. You can edit the guidance and view its history at any time.",
  "goals.guidance-document.write-complete-instruction-future-runtime-can-understand-follow": "Write clear background and rules that AI can follow accurately without guessing",
  "goals.guidance-document.how-runtime-uses": "How AI uses this guidance",
  "goals.guidance-document.only-active-revisions-sent-placed-before-round-s": "Only active entries are sent to AI before each turn’s task. Edits and deactivations take effect on the next turn.",
  "goals.frame-stage.put-what-goal-needs-here": "Gather what this goal needs here",
  "goals.inputs.couldn-t-remove": "Couldn’t remove",
  "goals.inputs.couldn-t-accept": "Couldn’t confirm",
  "goals.inputs.version-can-t-be-found": "Version not found",
  "goals.inputs.follow-original-goal-sees-now-fix-version-goal": "“Follow original” links to the source. You may need to review file changes. “Fixed version” keeps the selected version even if the source changes.",
};

const reviewedInterpolation: Readonly<Record<string, (vars: Record<string, string | number>, locale: "zh" | "en") => string>> = {
  "workbench.placement.has-count-count-they-all-stay-after-move": ({ count }, locale) => locale === "en"
    ? (count === 1
      ? "There is 1 link. If the destination project already links to this item, it will show the original instead."
      : `There are ${count} links. If the destination project already links to this item, it will show the original instead.`)
    : `当前有 ${count} 项关联。如果目标项目已有这份内容的链接，移动后会直接显示原件。`,
  "goals.inputs.fixed-version-version": ({ version }, locale) => locale === "en" ? `Fixed version v${version}` : `固定版本 v${version}`,
};

// Batch 44 (contract-design §9) gave the project guidance to the platform: its words keep their text under the workbench's own keys,
// `workbench.project-guidance.*` with the same endings, and are read here from that owner.
const GUIDANCE_WORDS = "goals.guidance-document.";
const ownedKey = (key: string) => key.startsWith(GUIDANCE_WORDS) ? "workbench.project-guidance." + key.slice(GUIDANCE_WORDS.length) : key;

function examples(locale: "zh" | "en") {
  const text = (key: string, zh: string, en: string) => {
    const expected = locale === "zh" ? (reviewedChinese[key] ?? zh) : (reviewedEnglish[key] ?? en);
    return { key: ownedKey(key), expected, args: undefined };
  };
  const result = (["words"] as const).flatMap(section => {
    assert.equal(keys[section].length, Object.keys(moved[section]).length);
    return Object.entries(moved[section]).flatMap(([zh, en], index) =>
      zh.includes("{") ? [] : [text(keys[section][index]!, zh, en)]);
  });
  assert.equal(keys.interpolation.length, moved.interpolation.length);
  return [...result, ...moved.interpolation.map((sample, index) => {
    const key = keys.interpolation[index]!;
    return { key: ownedKey(key), expected: reviewedInterpolation[key]?.(sample.vars, locale) ?? sample[locale], args: sample.vars };
  }),
    { key: "workbench.project-guidance.count-count", expected: locale === "en" ? "1 change" : "共 1 次变更", args: { count: 1 } },
    { key: "workbench.project-guidance.count-count-2", expected: locale === "en" ? "1 item" : "共 1 条", args: { count: 1 } },
    { key: "goals.inputs.fixed-version-version", expected: locale === "en" ? "Fixed version vNorth's 原文" : "固定版本 vNorth's 原文", args: { version: "North's 原文" } }];
}

test("FSS-36 RAC-2686 moved words retain the actual Goals reader on the Host and in Chrome, including complete plurals", { timeout: 60_000 }, async t => {
  const executable = process.env.MOLIS_WORK_TEST_CHROME;
  assert.ok(executable, "an explicit dedicated test browser executable is required; no default browser fallback");
  const directory = await mkdtemp(join(tmpdir(), "goals-word-browser-"));
  let browser: ChromeHarness | null = null;
  t.after(async () => { try { await browser?.close(); } finally { await rm(directory, { recursive: true, force: true }); } });
  browser = await ChromeHarness.start(directory, { executable }); assert.ok(browser);
  const page = await browser.page(), owner = pluginPackageText(goalsManifest);
  assert.ok(owner);
  for (const locale of ["zh", "en"] as const) {
    const cases = examples(locale), expected = cases.map(sample => sample.expected);
    const server: string[] = runWithLocale(locale, (): string[] => cases.map(({ key, args }): string => key.startsWith("workbench.") ? uiText.text(key, args)
      : runWithRegisteredText(owner, (): string => uiText.text(key, args))));
    assert.deepEqual(server, expected, locale + " exact Host owners");
    const script = pageTextScript(locale, "goals");
    const actual = await page.evaluate<{ words: string[]; wrong: string }>(`(() => {
      ${script}
      return { words:${JSON.stringify(cases)}.map(({key,args})=>t.text(key,args)),
        wrong:say.text({owner:"workbench",key:"goals.chrome.back-to"}) };
    })()`);
    assert.deepEqual(actual.words, expected, locale + " exact browser owners");
    const missing = locale === "en" ? "This text cannot be shown right now" : "暂时无法显示此内容";
    assert.equal(actual.wrong, missing, "the platform owner cannot borrow a Goals word");
    const wrong = runWithLocale(locale, () => say.text({ owner: "workbench", key: "goals.chrome.back-to" }));
    assert.equal(wrong, missing);
    assert.deepEqual(hostTextProblems().at(-1), { code: "ui.text_missing", owner: "workbench", key: "goals.chrome.back-to", locale });
  }
  const drawnEnglish = stages["page-current.en"] ?? goalsFirstPaint(frozenGoalsStage(viewFor("en"), "current", "V1"), PROJECT.project_id, PROJECT.display_name, "en").html;
  assert.ok(drawnEnglish.includes('aria-label="Back to List"'), "the actual Goals contribution draws its English label inside its framed document");
});
