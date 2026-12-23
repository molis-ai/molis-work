import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_PROVIDER_ID, materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ASSUMED_MODEL_WINDOW_TOKENS } from "@molis-ai/molis-work-contracts/services/models";
import { isValidStoryPoints, type AgentRunRef, type AgentRunView, type AgentStepBoard, type AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { ModelProviderStore } from "@molis-ai/molis-work-service-models";
import { ensureSystemAgentService, molisWorkHostProjectReference } from "@molis-ai/molis-work-app-local-host";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { createFileSecretStore, LocalSqliteStorage, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import {
  renderCodingRoundMaterials,
  renderEnvChecklist,
  renderFileKind,
  renderMaterialsFunnel,
  renderMaterialsTrack,
  renderRoundReportCard,
  renderScopeDeltaCard,
  renderTaskAttemptBudget,
} from "@molis-ai/molis-work-design-system";
import { renderPrimitiveCatalog } from "@molis-ai/molis-work-design-board";
import {
  codingContinuation,
  codingHistoryDigest,
  historySummaryMaterial,
  executionSteps,
  isValidFibonacciStoryPoints,
  parseCodingPlan,
} from "@molis-ai/molis-work-plugin-coding";
import { activeLeafSteps } from "../plugins/native/coding/dist/active-steps.js";
import { buildEnvironmentChecklistHtml, buildRoundMaterialsHtml, formatBoardProgressSummary, parseStepProgressPercent, stepPointsBadge } from "../plugins/native/coding/dist/page/recovery-parts.js";
import { codingTimelineWords } from "../plugins/native/coding/dist/page/timeline-words.js";
import { createCodingTimeline } from "../plugins/native/coding/dist/page/timeline.js";
import {
  applyUnknownCommandOutcomes,
  assertPinnedMaterialResult,
  computeWeightedStepBoardProgress,
  effectiveCompactionAboveTokens,
  observationRetention,
  effectiveContextWindow,
  pinnedMaterialRevisions,
  SUBAGENT_DEFAULT_MAX_ATTEMPTS,
  withPinnedKnowledgeRevision,
} from "@molis-ai/molis-work-service-agent-host/testing";
import { cogniaModelResponse, cogniaScriptedResponse, planningResponse } from "./fixtures/cognia-model-response.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { withPageText } from "./fixtures/page-text.js";
import { chinesePagePacks, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

const CODING_PREFIX = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const fixedRef = (reference: { version_uuid: string }, title = "notes") => ({
  ref: { subject: { kind: "artifact", id: artifactSubjectId(reference) }, pin: { mode: "fixed", version: { version_uuid: reference.version_uuid } } },
  title,
});

interface FakeNode {
  tagName: string;
  className: string;
  innerHTML: string;
  textContent: string;
  hidden: boolean;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeNode[];
  firstElementChild: FakeNode | null;
  lastElementChild: FakeNode | null;
  append(child: FakeNode): void;
  querySelector(selector: string): FakeNode | null;
  querySelectorAll(): FakeNode[];
  setAttribute(name: string, value: string): void;
}

function makeFakeBlock(): FakeNode {
  const make = (tagName: string): FakeNode => {
    const children: FakeNode[] = [];
    const node: FakeNode = {
      tagName: tagName.toUpperCase(),
      className: "",
      innerHTML: "",
      textContent: "",
      hidden: false,
      dataset: {},
      attrs: {},
      children,
      get firstElementChild() { return children[0] ?? null; },
      get lastElementChild() { return children.at(-1) ?? null; },
      append(child: FakeNode) { children.push(child); },
      querySelector(selector: string) {
        if (selector === ":scope > .coding-run-footer") return children.find(item => item.className === "coding-run-footer") ?? null;
        return null;
      },
      querySelectorAll() { return []; },
      setAttribute(name: string, value: string) { node.attrs[name] = value; },
    };
    return node;
  };
  (globalThis as Record<string, unknown>).document ??= { createElement: (tag: string) => make(tag) };
  return make("div");
}

test("Batch 33 component catalog specimens (#recovery-closures) and ENV file mark render decided shapes", () => {
  // CHO-11, CHO-12, CHO-13, CHO-35, CHO-31..33, ONB-38, C12, C14
  assert.equal(parseStepProgressPercent("0"), 0, "0% maps to 0 fraction");
  assert.equal(parseStepProgressPercent("1"), 0.01, "1% maps to 0.01 fraction rather than 99%");
  assert.equal(parseStepProgressPercent("50"), 0.5);
  assert.equal(parseStepProgressPercent("99%"), 0.99);
  assert.equal(parseStepProgressPercent("12.5%"), 0.125);
  for (const invalid of ["", "   ", "abc", "-5", "100", "120"]) {
    assert.equal(parseStepProgressPercent(invalid), null, `invalid progress "${invalid}" must return null`);
  }
  const catalogHtml = withPageText("zh", [], renderPrimitiveCatalog);
  assert.ok(catalogHtml.includes("href=\"#recovery-closures\""), "recovery-closures is indexed in catalog navigation");
  assert.ok(catalogHtml.includes("id=\"recovery-closures\""), "missing catalog section recovery-closures");
  for (const primitive of [
    "data-primitive=\"env-checklist\"",
    "data-primitive=\"task-attempt-budget\"",
    "data-primitive=\"round-report-card\"",
    "data-primitive=\"materials-funnel-track\"",
    "data-primitive=\"scope-delta-card\"",
    "data-primitive=\"round-materials\"",
  ]) {
    assert.ok(catalogHtml.includes(primitive), `missing catalog specimen ${primitive}`);
  }
  assert.ok(renderFileKind(".env").includes("mw-file-kind--env"), "bare .env renders mw-file-kind--env");
  assert.ok(renderFileKind(".env.local").includes(">ENV<"), ".env.local renders ENV mark instead of LOCAL");
  assert.ok(renderEnvChecklist({ title: "准备清单", statusLabel: "就绪", statusTone: "done", rows: [{ state: "done", label: "依赖", value: "pnpm" }] }).includes("data-slot=\"env-checklist\""));
  assert.ok(renderTaskAttemptBudget({ headerText: "第 2 次，共 2 次", budgetPercent: 90, summaryText: "检查未过" }).includes("is-hot"));
  assert.ok(renderRoundReportCard({
    statusLabel: "本轮结束",
    statusTone: "done",
    finishedAtLabel: "刚刚",
    headings: { delivered: "交付了什么", verified: "怎么验证的", remaining: "没做完的" },
    delivered: [],
    verified: [],
    remaining: [],
  }).includes("data-slot=\"round-report-card\""));
  assert.ok(renderMaterialsFunnel([{ label: "已发现", value: 5 }], "材料核对统计").includes("mw-mr-funnel"));
  assert.ok(renderMaterialsTrack({ step: 3, label: "已读取" }).includes("mw-mr-cells"));
  assert.ok(renderScopeDeltaCard({ title: "这次只做这些", items: [{ kind: "add", glyph: "plus", title: "新增 1 份", detail: "spec.md" }] }).includes("data-slot=\"scope-delta-card\""));
  assert.ok(renderCodingRoundMaterials({ title: "本轮材料", summaryLabel: "2 份", summaryTone: "done", items: [{ state: "done", name: "spec.md", how: "全文", statusLabel: "全文", statusTone: "done" }] }).includes("data-slot=\"round-materials\""));

  const enCatalogHtml = withPageText("en", [], renderPrimitiveCatalog);
  const enStart = enCatalogHtml.indexOf("id=\"recovery-closures\"");
  assert.ok(enStart >= 0, "English catalog includes #recovery-closures");
  const nextSec = enCatalogHtml.indexOf("<section class=\"mw-catalog__section\"", enStart + 1);
  const enRecoverySlice = enCatalogHtml.slice(enStart, nextSec > enStart ? nextSec : undefined);
  assert.equal(/[\u3400-\u9fff]/u.test(enRecoverySlice), false, `English #recovery-closures must contain zero Han characters: ${enRecoverySlice.match(/[\u3400-\u9fff]+/gu)?.join(", ") ?? ""}`);
});

test("CHO-08, CHO-09, CHO-10: context window scaling, proportional compaction threshold, and digest verification retention", () => {
  assert.deepEqual(effectiveContextWindow(1_000_000, 200_000), { window_tokens: 1_000_000 });
  assert.deepEqual(effectiveContextWindow(64_000, 200_000), { window_tokens: 64_000 });
  assert.deepEqual(effectiveContextWindow(1_000_000, 200_000, 128_000), { window_tokens: 128_000, stated_window_tokens: 1_000_000 });
  assert.deepEqual(effectiveContextWindow(undefined, 200_000), { window_tokens: 200_000, window_unknown: true });
  assert.equal(effectiveCompactionAboveTokens({ above_tokens: 150_000, window_ratio: 0.75 }, { window_tokens: 1_000_000 }), 750_000);
  assert.equal(effectiveCompactionAboveTokens({ above_tokens: 150_000, window_ratio: 0.75 }, { window_tokens: 64_000 }), 48_000);
  assert.equal(effectiveCompactionAboveTokens({ above_tokens: 150_000 }, { window_tokens: 1_000_000 }), 150_000);
  // The person's rate for the model wins over the Agent's line, whether or not its window is known, and leaves the reply its room.
  const declared = { above_tokens: 48_000, window_ratio: 0.4 };
  assert.equal(effectiveCompactionAboveTokens(declared, { window_tokens: 1_000_000, compact_at_percent: 80 }), 800_000);
  // Lookups stay only where the run compacts late and still before its window is full.
  for (const [above, window, keeps] of [[750_000, 1_000_000, true], [120_000, 200_000, true], [119_999, 200_000, false], [150_000, 128_000, false], [150_000, undefined, false]] as const)
    assert.equal(observationRetention(above, window).microCompaction !== undefined, keeps, `${above} in ${window}`);
  assert.equal(effectiveCompactionAboveTokens(declared, { window_tokens: 120_000, window_unknown: true, compact_at_percent: 80 }), 96_000);
  assert.equal(effectiveCompactionAboveTokens(declared, { window_tokens: 120_000, window_unknown: true }), 48_000);
  assert.equal(effectiveCompactionAboveTokens(declared, { window_tokens: 64_000, compact_at_percent: 95 }, { thinking: "adaptive" }), 32_000);
  assert.equal(effectiveCompactionAboveTokens(declared, { window_tokens: 64_000, compact_at_percent: 95 }, { max_output_tokens: 16_000 }), 48_000);
  assert.equal(ASSUMED_MODEL_WINDOW_TOKENS, 120_000, "the settings name the window the runtime assumes");

  const fakeRun: AgentRunView = {
    ref: { session_id: "s1", run_id: "r1" },
    phase: "completed",
    started_at: "2026-11-14T10:00:00.000Z",
    ended_at: "2026-11-14T10:01:00.000Z",
    usage: { tokens: { input: 100, output: 50 } },
    awaiting_input: [],
    turns: [
      { turn_id: "t1", kind: "user", text: "修复导出并跑测试", at: null },
      { turn_id: "t2", kind: "assistant", text: "已经全部完成并通过！", at: null },
    ],
    activity: [
      { call_id: "c1", name: "run-command", activity_kind: "command", target: "pnpm test", state: "completed", summary: "", at: null, command_end: 0, output: "exit 0\nok" },
      { call_id: "c2", name: "edit", activity_kind: "file-change", target: "src/export.ts", state: "completed", summary: "", at: null },
      { call_id: "c3", name: "run-command", activity_kind: "command", target: "pnpm lint", state: "completed", summary: "", at: null, command_end: 1, output: "exit 1\nerror" },
      { call_id: "c4", name: "start-command", activity_kind: "command", target: "pnpm dev", state: "completed", summary: "", at: null, output: "started pid 99" },
    ],
    step_board: {
      taskboard_id: "b1",
      plan: 1,
      version: 2,
      terminal: false,
      nodes: [
        { id: "step-1", title: "修复导出", state: "succeeded", reports: [], owner: { kind: "session", label: "本会话" } },
        { id: "step-2", title: "补齐回归用例", state: "running", reports: [], owner: { kind: "session", label: "本会话" } },
      ],
    },
    frozen: { role_id: "writer", execution: "operate", model_id: "m", prompts: [], skills: [], mcp_tools: [], mcp_sources: [], host_tools: [], text_materials: [], budget: null },
  };

  const digest = codingHistoryDigest([fakeRun], "继续做完剩余步骤");
  assert.match(digest, /round ended, results pending verification/);
  assert.match(digest, /Failed commands: pnpm lint/);
  assert.match(digest, /Unknown command outcomes \(needs verification, not completed\): pnpm dev/);
  assert.match(digest, /files were edited after the last passing check/);
  assert.match(digest, /Unfinished plan steps: "补齐回归用例" \(running\)/);
  const material = historySummaryMaterial([fakeRun]);
  assert.match(material, /Failed commands: pnpm lint/);
  const crowded: AgentRunView = { ...fakeRun, activity: Array.from({ length: 19 }, (_, i) => ({
    call_id: "command-" + i, name: "run-command", activity_kind: "command" as const, target: "check-" + i, state: "completed", summary: "", at: null,
    ...(i < 10 ? { command_end: 1 } : {}),
  })) };
  for (const text of [codingHistoryDigest([crowded], "继续"), historySummaryMaterial([crowded])]) {
    assert.match(text, /Failed commands: check-0 .*check-7 \(\+2 more\)/);
    assert.match(text, /Unknown command outcomes.*check-10 .*check-17 \(\+1 more\)/);
    assert.doesNotMatch(text, /check-(8|9|18)\b/);
  }
  assert.match(material, /Unfinished plan steps: "补齐回归用例"/);
});

test("Coding explains a runtime failure from structured error_code and stop_category across languages", () => {
  const packs = chinesePagePacks("coding");
  withPagePacks("zh", packs, () => {
    const text = pageTextForPacks("zh", packs);
    const timeline = createCodingTimeline(codingTimelineWords(text));
    assert.equal(timeline.explainFailure({ error_code: "EFFECT_NOT_AUTHORIZED" })?.title, text("coding.failure.not-authorized"));
    assert.equal(timeline.explainFailure({ stop_category: "model-failed", model_failure: "rate_limited" })?.title, text("coding.failure.rate-limit"));
    assert.equal(timeline.explainFailure({}), null);
  });
});

test("CHO-11, CHO-12, BL-222: round 4-section digest reports stale checks, unknown command ends, and pre-existing failures", () => {
  const packs = chinesePagePacks("coding");
  withPagePacks("zh", packs, () => {
    const timeline = createCodingTimeline(codingTimelineWords(pageTextForPacks("zh", packs)));
    const block = makeFakeBlock();
    timeline.renderFooter(block, {
      ref: { run_id: "r-stale" },
      phase: "completed",
      code_revision: "e8b410c",
      started_at: "2026-11-14T10:00:00.000Z",
      ended_at: "2026-11-14T10:00:12.000Z",
      activity: [
        { call_id: "c0", name: "run-command", activity_kind: "command", target: "pnpm test:baseline", state: "completed", command_end: 1, output: "exit 1\nbaseline red" },
        { call_id: "c1", name: "run-command", activity_kind: "command", target: "pnpm test:unit", state: "completed", command_end: 0, output: "exit 0\npass" },
        { call_id: "c2", name: "edit", activity_kind: "file-change", target: "src/app.ts", state: "completed" },
        { call_id: "c3", name: "start-command", activity_kind: "command", target: "pnpm watch", state: "completed" },
      ],
      turn_changes: [{ turn: 1, sequence: 1, files: [{ path: "src/app.ts", byte_length: 42, digest: "d1", checkpoint_id: "cp-1" }] }],
    }, 0, true, false);
    const staleHtml = block.lastElementChild!.innerHTML;
    assert.ok(staleHtml.includes("data-slot=\"round-report-card\""), "renders shared round-report-card primitive");
    assert.ok(staleHtml.includes("data-coding-round-digest"), "renders round digest attribute");
    assert.ok(staleHtml.includes("e8b410c"), "renders code revision badge on verified check");
    assert.ok(staleHtml.includes("data-coding-rerun-checks=\"r-stale\""), "offers rerun-checks button on stale verification");
    assert.ok(staleHtml.includes('data-coding-check-call="c1"'), "a later background call without a receipt is not the passed check");
    assert.match(staleHtml, /结果已过期/);
    assert.match(staleHtml, /改之前 pnpm test:unit → 成功，没有重跑/);
    assert.match(staleHtml, /开始前已红/);

    const unknownBlock = makeFakeBlock();
    timeline.renderFooter(unknownBlock, {
      ref: { run_id: "r-unknown" },
      phase: "completed",
      started_at: "2026-11-14T10:01:00.000Z",
      ended_at: "2026-11-14T10:01:05.000Z",
      activity: [
        { call_id: "u1", name: "run-command", activity_kind: "command", target: "pnpm deploy:dry", state: "completed", output: "" },
      ],
    }, 1, true, false);
    const unknownHtml = unknownBlock.lastElementChild!.innerHTML;
    assert.ok(unknownHtml.includes("data-mw-state=\"verify\""), "unknown command end marks verify ring instead of done (BL-222)");
    assert.ok(!unknownHtml.includes("data-tone=\"done\""), "round with unknown command receipt never claims done");
    assert.match(unknownHtml, /结果未知/);
    assert.ok(!unknownHtml.includes("data-coding-rerun-checks"));

    const succeeded = { call_id: "passed", name: "run-command", activity_kind: "command" as const, target: "pnpm check", state: "completed", command_end: 0 };
    const newer = { ...succeeded, call_id: "newer", name: "start-command", target: "pnpm test" };
    const failed = { ...newer, call_id: "failed", command_end: 1 };
    const changed = { call_id: "edited", name: "edit", activity_kind: "file-change" as const, target: "app.ts", state: "completed" };
    for (const [activity, expected] of [
      [[failed, changed], undefined],
      [[succeeded, changed, failed], "passed"],
      [[succeeded, newer, changed, failed], "newer"],
      [[succeeded, changed, newer], undefined],
      [[succeeded, { ...newer, target: "" }, changed], undefined],
      [[succeeded, { ...newer, call_id: "passed" }, changed], undefined],
    ] as const) {
      const caseBlock = makeFakeBlock();
      timeline.renderFooter(caseBlock, { ref: { run_id: "mixed" }, phase: "completed", activity: [...activity] }, 2, true, false);
      const html = caseBlock.lastElementChild!.innerHTML;
      if (expected) assert.ok(html.includes(`data-coding-check-call="${expected}"`));
      else assert.ok(!html.includes("data-coding-rerun-checks"));
    }
  });
});

test("B1, B5 & B7: withPinnedKnowledgeRevision gateway pinning, client progress formatting, open env checklist, and live round materials continuation", () => {
  const knowledgeReadRef = { provider_id: KNOWLEDGE_PROVIDER_ID, capability_id: knowledgeActions.read.capability_id };
  const pinnedMap = pinnedMaterialRevisions([
    { material_id: "m1", title: "spec.md", text: "body", source_version_uuid: "b1db2bb1-af00-53b0-a431-0691b8718bf8", read_revision: "rev-initial" },
  ]);
  const injected = withPinnedKnowledgeRevision(knowledgeReadRef, { subject: { kind: "artifact", id: "b1db2bb1-af00-53b0-a431-0691b8718bf8" } }, pinnedMap) as { expected_revision?: string };
  assert.equal(injected.expected_revision, "rev-initial", "injects pinned expected_revision onto knowledge.read@1");
  const sameOk = withPinnedKnowledgeRevision(knowledgeReadRef, { subject: { kind: "artifact", id: "b1db2bb1-af00-53b0-a431-0691b8718bf8" }, expected_revision: "rev-initial" }, pinnedMap) as { expected_revision?: string };
  assert.equal(sameOk.expected_revision, "rev-initial");
  assert.throws(
    () => withPinnedKnowledgeRevision(knowledgeReadRef, { subject: { kind: "artifact", id: "b1db2bb1-af00-53b0-a431-0691b8718bf8" }, expected_revision: "rev-other" }, pinnedMap),
    (err: { code?: string }) => err.code === "agent.pinned_revision_mismatch",
  );

  const packs = chinesePagePacks("coding");
  withPagePacks("zh", packs, () => {
    const sampleNodes = [
      { id: "step-1", title: "拆解 CSV 解析器", state: "running" as const, story_points: 2, progress: 0.5, progress_basis: "解析器主函数与 6 个单测已绿", reports: [], owner: { kind: "session" as const, label: "本会话" } },
      { id: "step-2", title: "接入流式输出", state: "not-started" as const, story_points: 3, reports: [], owner: { kind: "session" as const, label: "本会话" } },
      { id: "step-3", title: "补齐端到端回归", state: "not-started" as const, story_points: 8, estimate_source: "human" as const, reports: [], owner: { kind: "session" as const, label: "本会话" } },
    ];
    const summary = computeWeightedStepBoardProgress(sampleNodes);
    const summaryText = formatBoardProgressSummary(summary, sampleNodes);
    assert.equal(summaryText.includes("NaN"), false, `summary must never contain NaN: ${summaryText}`);
    assert.match(summaryText, /1 \/ 13 点/);
    const badge = stepPointsBadge(sampleNodes, sampleNodes[0]!);
    assert.match(badge.text, /2/);
    assert.match(badge.title, /50%/);
    assert.match(badge.title, /解析器主函数与 6 个单测已绿/);
    assert.equal(badge.title.includes("0.5%"), false);

    const envHtml = buildEnvironmentChecklistHtml({
      workspace_id: "ws-1",
      status: "attention",
      branch: "main",
      head_commit: "e8b410caabbcc",
      dirty_count: 2,
      git_conflicted_count: 0,
      git_merging: false,
      is_git_repo: true,
      languages: [{ language: "custom", command: "custom-server", state: "missing" }],
      worktrees: { active: 1, problem_count: 0, cleanup_count: 0 },
      checked_at: "2026-11-14T10:00:00.000Z",
    });
    assert.ok(envHtml.includes("data-slot=\"env-checklist\""), "renders open env-checklist primitive");
    assert.ok(!envHtml.startsWith("<details"), "env checklist is never a collapsed details bar");
    assert.match(envHtml, /开始前已有/);
    // What was there before the round began is a fact, not something that asks for the person: no amber (screen-polish P0).
    assert.match(envHtml, /class="mw-badge mw-badge--neutral"[^>]*>开始前已有</, "the pre-existing badge is neutral");
    assert.ok(envHtml.includes("custom-server"));

    const baseFrozen = {
      model_id: "m",
      role_id: "reader",

      skills: [],
      text_materials: [{
        material_id: "mat-pdf",
        title: "architecture.pdf",
        source_version_uuid: "76b4cc95-960f-5842-814d-51bb7d4c7074",
        read_revision: "r1",
        delivery: "clipped" as const,
      }],
    };
    const beforeHtml = buildRoundMaterialsHtml({ frozen: baseFrozen, activity: [] });
    assert.ok(beforeHtml.includes("data-slot=\"round-materials\""));
    assert.match(beforeHtml, /前 12,000 字/);
    const afterHtml = buildRoundMaterialsHtml({
      frozen: baseFrozen,
      activity: [{ name: "knowledge.read@1", read_material_id: "mat-pdf", state: "completed" }],
    });
    assert.match(afterHtml, /已接着读/);
    const unrelatedAction = { name: "act__gateway__0123456789ab", target: baseFrozen.text_materials[0]!.source_version_uuid, state: "completed" };
    const unrelatedToolHtml = buildRoundMaterialsHtml({
      frozen: baseFrozen,
      activity: [unrelatedAction],
    });
    assert.equal(unrelatedToolHtml, beforeHtml, "mentioning an artifact without a completed material read leaves it unread");
  });
});

test("Audit hardening: activeLeafSteps, start-command exit digest, material continuation precision, CodingRecordedMaterial pinning, and parent removed_scope_points", () => {
  const nodes = [
    { id: "epic-1", title: "父分组", state: "running" as const, story_points: 8, reports: [], owner: { kind: "session" as const, label: "本会话" } },
    { id: "step-1", parent_id: "epic-1", title: "完成叶步", state: "succeeded" as const, story_points: 3, reports: [], owner: { kind: "session" as const, label: "本会话" } },
    { id: "step-2", parent_id: "epic-1", title: "未知结果叶步", state: "succeeded" as const, unknown_outcome: true as const, story_points: 5, reports: [], owner: { kind: "session" as const, label: "本会话" } },
    { id: "step-3", title: "用户跳过步", state: "cancelled" as const, skipped: true as const, story_points: 2, reports: [], owner: { kind: "session" as const, label: "本会话" } },
    { id: "epic-removed", title: "移除的父分组", state: "cancelled" as const, scope_removed: true as const, story_points: 13, reports: [], owner: { kind: "session" as const, label: "本会话" } },
    { id: "step-4", parent_id: "epic-removed", title: "移除的叶步", state: "cancelled" as const, scope_removed: true as const, story_points: 5, reports: [], owner: { kind: "session" as const, label: "本会话" } },
  ];
  const leaves = activeLeafSteps(nodes);
  assert.deepEqual(leaves.map(n => n.id), ["step-1", "step-2"], "activeLeafSteps excludes parent containers, skipped, and scope_removed");

  const progress = computeWeightedStepBoardProgress(nodes);
  assert.equal(progress.removed_scope_points, 5, "removed_scope_points counts leaf points only, never double-counting parent container");
  assert.equal(progress.completed_points, 3, "unknown_outcome leaf is excluded from completed_points");
  assert.equal(progress.total_points, 10, "total_points includes active leaves (3+5) plus skipped leaf (2)");

  const packs = chinesePagePacks("coding");
  withPagePacks("zh", packs, () => {
    const summaryLine = formatBoardProgressSummary(progress, nodes);
    assert.match(summaryLine, /预计进度 30%/);
    assert.match(summaryLine, /3 \/ 10 点/);
    assert.match(summaryLine, /移出范围 5 点/);
    const parentBadge = stepPointsBadge(nodes, nodes[0]!);
    assert.match(parentBadge.text, /8/);
    assert.match(parentBadge.title, /2/);

    // wasMaterialContinuedRead must NOT match workspace `read` tool or 2-char short titles, only knowledge/materials actions.
    const frozenShort = {
      model_id: "m",
      role_id: "reader",

      skills: [],
      text_materials: [{
        material_id: "page:p-short@rev1",
        title: "go",
        read_revision: "rev1",
        delivery: "clipped" as const,
      }],
    };
    const workspaceRead = { name: "read-capability", target: "knowledge.read", output: "page:p-short@rev1: go", state: "completed" };
    const workspaceReadHtml = buildRoundMaterialsHtml({
      frozen: frozenShort,
      activity: [workspaceRead],
    });
    assert.doesNotMatch(workspaceReadHtml, /已接着读/, "workspace read tool and 2-char title must not false-positive continued read");

    const gatewayReadHtml = buildRoundMaterialsHtml({
      frozen: frozenShort,
      activity: [{ name: "read-capability", read_material_id: frozenShort.text_materials[0]!.material_id, state: "completed" }],
    });
    assert.match(gatewayReadHtml, /已接着读/, "gateway read-capability matching subject id marks continued read");
  });

  // A verified start-command receipt classifies the digest; display output alone stays unknown.
  const sampleRun: AgentRunView = {
    ref: { session_id: "s-audit", run_id: "r-audit" },
    phase: "stopped",
    started_at: "2026-11-15T00:00:00.000Z",
    ended_at: "2026-11-15T00:01:00.000Z",
    usage: { tokens: { input: 10, output: 10 } },
    awaiting_input: [],
    original_input: { ref: { session_id: "s-audit", input_id: "initial", version: 1 }, written_by: "person", text: "验证历史摘要与断点续接", occurred_at: "2026-11-15T00:00:00.000Z" },
    turns: [{ turn_id: "t1", kind: "user", text: "验证历史摘要与断点续接", at: null }],
    activity: [
      { call_id: "sc-ok", name: "start-command", activity_kind: "command", target: "pnpm build", state: "completed", summary: "", at: null, command_end: 0, output: "exit 0\nbuilt" },
      { call_id: "ed-1", name: "edit", activity_kind: "file-change", target: "src/index.ts", state: "completed", summary: "", at: null },
      { call_id: "sc-fail", name: "start-command", activity_kind: "command", target: "pnpm typecheck", state: "completed", summary: "", at: null, command_end: 1, output: "exit 1\nts error" },
      { call_id: "sc-bg", name: "start-command", activity_kind: "command", target: "pnpm preview", state: "completed", summary: "", at: null, output: "started pid 42" },
    ],
    step_board: {
      taskboard_id: "b1",
      plan: 1,
      version: 1,
      terminal: false,
      nodes,
    },
    frozen: { role_id: "writer", execution: "operate", model_id: "m", prompts: [], skills: [], mcp_tools: [], mcp_sources: [], host_tools: [], text_materials: [], budget: null },
  };
  const digest = codingHistoryDigest([sampleRun], "下一步");
  assert.doesNotMatch(digest, /pnpm build/, "start-command with exit 0 is ok and never misclassified as failed or unknown");
  assert.match(digest, /Verification note: files were edited after the last passing check/, "start-command exit 0 sets lastPassIndex so subsequent edit triggers staleAfterEdit");
  assert.match(digest, /Failed commands: pnpm typecheck/);
  assert.match(digest, /Unknown command outcomes \(needs verification, not completed\): pnpm preview/);
  assert.match(digest, /Unfinished plan steps: "未知结果叶步" \(needs-reconciliation\)/);
  assert.doesNotMatch(digest, /父分组/, "digest excludes parent container steps");

  // The steps a stopped round left are the Host's record of it now (tests/agent-continuation-facts.test.ts); Coding offers to go on the same way.
  const cont = codingContinuation({ number: 1, run: sampleRun });
  assert.equal(cont.intent, "edit", "stopped run produces continuation");
  assert.deepEqual(Object.keys(cont).sort(), ["intent", "line"]);

  // CodingRecordedMaterial (material_id = kind:id@rev, material_ref = undefined) pins both inline and overflow subjects.
  const knowledgeReadRef = { provider_id: KNOWLEDGE_PROVIDER_ID, capability_id: knowledgeActions.read.capability_id };
  const materialsReadRef = { provider_id: MATERIALS_PROVIDER_ID, capability_id: materialsActions.read.capability_id };
  const recordedPinned = pinnedMaterialRevisions([
    { material_id: "page:doc-inline@rev-inline", title: "inline.md", text: "body", read_revision: "rev-inline" },
    {
      material_id: "coding-materials-overflow",
      title: "目录",
      text: "overflow",
      delivery: "on-demand",
      overflow_materials: [
        { material_id: "page:doc-overflow@rev-overflow", title: "overflow.md", read_revision: "rev-overflow", delivery: "on-demand" },
      ],
    },
  ]);
  const injectedInline = withPinnedKnowledgeRevision(knowledgeReadRef, { subject: { kind: "page", id: "doc-inline" } }, recordedPinned) as { expected_revision?: string };
  assert.equal(injectedInline.expected_revision, "rev-inline");
  const injectedOverflow = withPinnedKnowledgeRevision(knowledgeReadRef, { subject: { kind: "page", id: "doc-overflow" } }, recordedPinned) as { expected_revision?: string };
  assert.equal(injectedOverflow.expected_revision, "rev-overflow");
  assert.throws(
    () => assertPinnedMaterialResult(
      materialsReadRef,
      { ref: { subject: { kind: "page", id: "doc-overflow" }, pin: { mode: "current", read_revision: "rev-overflow" } }, mode: "text" },
      { state: "ok", read_revision: "rev-mutated" },
      recordedPinned,
    ),
    (err: { code?: string }) => err.code === "agent.pinned_revision_mismatch",
  );
});

test("CHO-29, CHO-30, CHO-31, CHO-32, CHO-33: Fibonacci story points validation and leaf-only weighted progress", () => {
  for (const valid of [1, 2, 3, 5, 8, 13, 21, 34, 55]) assert.equal(isValidFibonacciStoryPoints(valid), true, `valid=${valid}`);
  for (const invalid of [0, -1, 4, 6, 7, 9, 10, 12, 1.5, Number.NaN]) assert.equal(isValidFibonacciStoryPoints(invalid), false, `invalid=${invalid}`);
  // Batch 113 A-63: the Fibonacci scale is Coding's; the platform takes any finite positive number for its weighted progress.
  for (const shape of [1, 4, 1.5, 100]) assert.equal(isValidStoryPoints(shape), true, `shape=${shape}`);
  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, "3"]) assert.equal(isValidStoryPoints(invalid), false, `invalid=${String(invalid)}`);
  // BP coding plan story points: a value off the Fibonacci scale keeps the plan and the value (the page notes it); the task
  // board, which weighs only Fibonacci points, runs that step as not yet estimated.
  const offScale = parseCodingPlan({ title: "非斐波那契点数", steps: [{ title: "步骤", acceptance: "通过", story_points: 4 }, { title: "下一步", acceptance: "通过", story_points: 5 }], blockers: "", change_reason: "" }, "agent");
  assert.equal(offScale.steps[0]!.story_points, 4);
  assert.deepEqual(executionSteps(offScale).map(step => step.story_points), [undefined, 5]);

  // CHO-30: 2 + 3 + 5 = 10; first two done => 50% (not 66.7%); third at 50% with basis => 75%.
  const base = computeWeightedStepBoardProgress([
    { id: "s1", state: "succeeded", story_points: 2 },
    { id: "s2", state: "succeeded", story_points: 3 },
    { id: "s3", state: "not-started", story_points: 5 },
  ]);
  assert.equal(base.weighted_percent, 50);
  assert.equal(base.completed_points, 5);
  assert.equal(base.total_points, 10);

  const half = computeWeightedStepBoardProgress([
    { id: "s1", state: "succeeded", story_points: 2 },
    { id: "s2", state: "succeeded", story_points: 3 },
    { id: "s3", state: "running", story_points: 5, progress: 0.5 },
  ]);
  assert.equal(half.weighted_percent, 75);
  assert.equal(half.completed_points, 7.5);

  // CHO-31: parent epic (parent_id referenced by children) never double-counts its own points on top of children.
  const nested = computeWeightedStepBoardProgress([
    { id: "epic", state: "running", story_points: 8 },
    { id: "c1", parent_id: "epic", state: "succeeded", story_points: 3 },
    { id: "c2", parent_id: "epic", state: "running", story_points: 3 },
  ]);
  assert.equal(nested.total_points, 6, "parent points are not added on top of leaf children");
  assert.equal(nested.weighted_percent, 50);

  // CHO-32: adding a 3-point unfinished step after 5/10 recalculates to 38.5%; scope_removed leaves denominator while failed/stopped stays.
  const expanded = computeWeightedStepBoardProgress([
    { id: "s1", state: "succeeded", story_points: 2 },
    { id: "s2", state: "succeeded", story_points: 3 },
    { id: "s3", state: "failed", story_points: 5 },
    { id: "s4", state: "not-started", story_points: 3 },
  ]);
  assert.equal(expanded.total_points, 13);
  assert.equal(expanded.weighted_percent, 38.5);

  const removed = computeWeightedStepBoardProgress([
    { id: "s1", state: "succeeded", story_points: 2 },
    { id: "s2", state: "cancelled", story_points: 5, scope_removed: true },
  ]);
  assert.equal(removed.total_points, 2);
  assert.equal(removed.removed_scope_points, 5);
  assert.equal(removed.weighted_percent, 100);

  // CHO-33: empty, all unestimated, and 99% rounding cap while any active leaf is unsucceeded.
  assert.equal(computeWeightedStepBoardProgress([]).weighted_percent, null);
  const unestimated = computeWeightedStepBoardProgress([{ id: "u1", state: "running", story_points: null }]);
  assert.equal(unestimated.weighted_percent, null);
  assert.equal(unestimated.unestimated_leaves, 1);
  const nearDone = computeWeightedStepBoardProgress([
    { id: "a", state: "succeeded", story_points: 55 },
    { id: "b", state: "succeeded", story_points: 55 },
    { id: "c", state: "running", story_points: 1, progress: 0.99 },
  ]);
  assert.equal(nearDone.weighted_percent, 99, "unfinished active leaf never rounds up to 100%");
});

test("Decision 91: edited plan text fields preserve long multiline values", () => {
  const long = (label: string) => `${label}\r\n` + "具体的  说明\n\n".repeat(2_000) + "最后一行 🟢";
  const content = {
    title: long("标题"), blockers: long("阻塞"), change_reason: long("变更原因"),
    steps: [{ title: long("步骤"), acceptance: long("验收"), estimate_reason: long("估算理由"), after: [] }],
  };
  assert.deepEqual(parseCodingPlan(content), content);
  assert.throws(() => parseCodingPlan({ ...content, steps: [{ ...content.steps[0], after: [1] }] }), { code: "coding.invalid", text_key: "coding.server.plan-after", text_args: { step: 1 } });
});

test("CHO-34, CHO-35: Coding plan confirmation, TaskBoard Fibonacci amendments, persistence, and last-write-wins plan edits", { timeout: 90_000 }, async t => {
  let mode: "plan" | "exec" = "plan";
  const submitPlan = planningResponse({
    title: "导出重构计划",
    steps: [
      { title: "拆解 CSV 解析器", acceptance: "单测通过", story_points: 2, estimate_reason: "单文件纯函数" },
      { title: "接入流式输出", acceptance: "大文件不超内存", after: [1], story_points: 3, estimate_reason: "涉及背压控制" },
      { title: "补齐端到端回归", acceptance: "E2E 全绿", after: [2], story_points: 5, estimate_reason: "跨模块联调" },
    ],
    blockers: [],
    change_reason: "",
  });
  const { host, home, project, workspaceId, call, ended } = await codingProductHost(t, () =>
    mode === "plan" ? submitPlan() : cogniaModelResponse("已准备就绪，等待下一步确认。", 12));

  const created = await call<{ session: { session_id: string } }>(project.project_id, `${CODING_PREFIX}/sessions`, {});
  const sid = created.body.session.session_id;
  const planRun = await call<{ run: { ref: AgentRunRef } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs`, {
    task: "制定导出重构计划", intent: "plan", workspace_id: workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  assert.equal(planRun.status, 200, JSON.stringify(planRun.body));
  const planned = await ended(planRun.body.run.ref);
  assert.equal(planned.phase, "completed");
  for (const write of ["edit-file", "write", "run-command"] as const) assert.ok(!planned.frozen.host_tools.includes(write));

  const savedPlan = await call<{ plan: { revision: number } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/plan`, {
    expected_revision: 0, run_id: planRun.body.run.ref.run_id,
  });
  assert.equal(savedPlan.status, 200, JSON.stringify(savedPlan.body));
  const confirmed = await call<{ plan: { revision: number; confirmed: { version_uuid: string } } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/plan/confirm`, {
    expected_revision: savedPlan.body.plan.revision,
  });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

  mode = "exec";
  const execRun = await call<{ run: { ref: AgentRunRef } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs`, {
    task: "按计划执行", intent: "execute", plan_revision: confirmed.body.plan.revision, plan_version_uuid: confirmed.body.plan.confirmed.version_uuid,
    workspace_id: workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  const execEnded = await ended(execRun.body.run.ref);
  const execView = await ensureSystemAgentService(host, home).agentHost.adapter("prologue").read(execEnded.ref);
  const runId = execEnded.ref.run_id;
  assert.ok(execView.step_board?.progress_summary);
  assert.equal(execView.step_board.progress_summary.total_points, 10);

  const badEst = await call(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    amendment: { kind: "estimate", node: "step-3", story_points: 4, reason: "非法非斐波那契数" },
  });
  assert.equal(badEst.status, 400, "non-Fibonacci story point amendment is rejected");

  const reEst = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    amendment: { kind: "estimate", node: "step-3", story_points: 8, reason: "需要额外兼容流式编码" },
  });
  assert.equal(reEst.status, 200, JSON.stringify(reEst.body));
  assert.equal(reEst.body.board.progress_summary?.total_points, 13);
  assert.equal(reEst.body.board.nodes.find(n => n.id === "step-3")?.estimate_source, "human");

  // D6 (decision 88): a person's plan change is a local save on the graph as it is now (last write wins); it leaves the newer step-3
  // estimate in place.
  assert.notEqual(execView.step_board.nodes.find(n => n.id === "step-1")?.estimate_source, "human");
  const later = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    amendment: { kind: "estimate", node: "step-1", story_points: 2, reason: "确认原估算" },
  });
  assert.equal(later.status, 200, JSON.stringify(later.body));
  assert.equal(later.body.board.nodes.find(n => n.id === "step-1")?.estimate_source, "human", "the later change is applied");
  assert.equal(later.body.board.nodes.find(n => n.id === "step-3")?.story_points, 8, "the newer change it did not see stays");
  assert.equal(later.body.board.progress_summary?.total_points, 13);

  const prog = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    amendment: { kind: "progress", node: "step-1", progress: 0.5, basis: "解析器主函数与 6 个单测已绿" },
  });
  assert.equal(prog.status, 200, JSON.stringify(prog.body));
  assert.equal(prog.body.board.progress_summary?.completed_points, 1);

  const reread = await call<{ round_plans: Array<{ board: AgentStepBoard }> }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}`);
  assert.equal(reread.status, 200);
  const persisted = reread.body.round_plans[0]?.board;
  assert.equal(persisted?.progress_summary?.total_points, 13);
  assert.equal(persisted?.progress_summary?.completed_points, 1);
  assert.equal(persisted?.progress_summary?.weighted_percent, 7.7);

  // B3: skip stays in denominator (scope_removed undefined), whereas remove-scope drops points from denominator.
  const skipped = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    amendment: { kind: "skip", node: "step-2", reason: "暂缓流式背压验证" },
  });
  assert.equal(skipped.status, 200, JSON.stringify(skipped.body));
  assert.equal(skipped.body.board.nodes.find(n => n.id === "step-2")?.skipped, true, "skip persists explicit skipped: true boolean");
  assert.equal(skipped.body.board.nodes.find(n => n.id === "step-2")?.scope_removed, undefined, "skip must NOT mark scope_removed");
  assert.equal(skipped.body.board.progress_summary?.total_points, 13, "skipped step stays in denominator");

  const removedScope = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    amendment: { kind: "remove-scope", node: "step-3", reason: "拆分到下一批独立交付" },
  });
  assert.equal(removedScope.status, 200, JSON.stringify(removedScope.body));
  assert.equal(removedScope.body.board.nodes.find(n => n.id === "step-3")?.scope_removed, true);
  assert.equal(removedScope.body.board.progress_summary?.total_points, 5);
  assert.equal(removedScope.body.board.progress_summary?.removed_scope_points, 8);

  // B4: unknown command outcome deducts points & blocks terminal until explicit reconcile (confirm-done / rerun).
  const projectedUnknown = applyUnknownCommandOutcomes(
    {
      phase: "completed",
      activity: [{ name: "start-command", activity_kind: "command", state: "started", at: "2099-01-01T00:00:00.000Z" }],
    },
    {
      ...removedScope.body.board,
      terminal: true,
      nodes: removedScope.body.board.nodes.map(n => n.id === "step-1" ? { ...n, state: "succeeded", progress: undefined } : n),
    },
  );
  assert.equal(projectedUnknown.terminal, false, "unknown command outcome reopens terminal board for reconciliation");
  assert.equal(projectedUnknown.nodes.find(n => n.id === "step-1")?.unknown_outcome, true);
  assert.equal(projectedUnknown.progress_summary?.completed_points, 0, "unknown_outcome step is not counted as completed");
});

test("C12, C13, C14: Coding round materials structured failure recovery, mid-round revision pinning, and >30 on-demand overflow", { timeout: 120_000 }, async t => {
  const { host, project, workspaceId, call, ended } = await codingProductHost(t, () => cogniaModelResponse("已按本轮材料处理。", 8));
  const admitMaterial = async (filename: string, body: string): Promise<ArtifactReference> => {
    const admitted = await call<{ item: { item_id: string } }>(project.project_id, "/api/platform/shelf/items", {
      filename, bytes_base64: Buffer.from(body).toString("base64"),
    });
    assert.equal(admitted.status, 200);
    const path = `/api/platform/shelf/items/${admitted.body.item.item_id}/project-material`;
    const preview = await call<{ fingerprint: string }>(project.project_id, path);
    const pinned = await call<{ reference: ArtifactReference }>(project.project_id, path, { expected_fingerprint: preview.body.fingerprint });
    assert.equal(pinned.status, 200);
    return pinned.body.reference;
  };

  const healthy = await admitMaterial("healthy.md", "# 正常资料\n保留给本轮使用。");
  const forbiddenMat = await admitMaterial("secret-scope.md", "# 限制资料\n对 Agent 关闭。");
  const states = await call<{ states: Array<{ kind: string; id: string }> }>(project.project_id, "/api/knowledge/states");
  assert.ok(states.body.states.some(row => row.kind === "artifact" && row.id === artifactSubjectId(forbiddenMat)));
  const excluded = await call(project.project_id, "/api/knowledge/exclude", { subject: { kind: "artifact", id: artifactSubjectId(forbiddenMat) }, excluded: true });
  assert.equal(excluded.status, 200, JSON.stringify(excluded.body));

  const session = await call<{ session: { session_id: string } }>(project.project_id, `${CODING_PREFIX}/sessions`, {});
  const sid = session.body.session.session_id;
  const missingRef = { version_uuid: "71fb0226-9be3-5470-a455-01cc436db7ab" };

  // C12: unreadable materials return structured failed_materials distinguishing forbidden vs not_found without losing healthy picks;
  // Coding has the Host check them before it opens anything (62-4B-1a), so the refusal is the Host's.
  const failedStart = await call<{ code?: string; details?: { failed_materials?: Array<{ title: string; failure_kind: string }> } }>(
    project.project_id,
    `${CODING_PREFIX}/sessions/${sid}/runs`,
    {
      task: "核对资料恢复", intent: "discuss", workspace_id: workspaceId, provider_id: "fixture", model_id: "fixture-model",
      materials: [fixedRef(healthy, "healthy.md"), fixedRef(forbiddenMat, "secret-scope.md"), fixedRef(missingRef, "deleted.md")],
    },
  );
  assert.equal(failedStart.status, 400);
  assert.equal(failedStart.body.code, "agent.material_unreadable");
  const failures = failedStart.body.details?.failed_materials ?? [];
  assert.equal(failures.length, 2, JSON.stringify(failedStart.body));
  assert.equal(failures.find(f => f.title === "secret-scope.md")?.failure_kind, "forbidden");
  assert.equal(failures.find(f => f.title === "deleted.md")?.failure_kind, "not_found");

  // C13: knowledge.read enforces expected_revision so mid-round continuation cannot silently read a mutated revision.
  const projectRef = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  const knowledgeClient = bindActionClient(host.actionClient(projectRef), () => ({
    actor_id: "web-user", project_id: project.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: ["knowledge:read", "artifacts:read"],
  }));
  const firstRead = await knowledgeClient.invoke(knowledgeActions.read, { subject: { kind: "artifact", id: artifactSubjectId(healthy) } });
  const okPinned = await knowledgeClient.invoke(knowledgeActions.read, {
    subject: { kind: "artifact", id: artifactSubjectId(healthy) }, expected_revision: firstRead.revision,
  });
  assert.equal(okPinned.revision, firstRead.revision);
  await assert.rejects(
    () => knowledgeClient.invoke(knowledgeActions.read, {
      subject: { kind: "artifact", id: artifactSubjectId(healthy) }, expected_revision: `${firstRead.revision}-stale`,
    }),
    (err: { code?: string }) => err.code === "knowledge.revision_changed",
  );

  // C14: >36 materials (40 materials) succeed in a single round; first 30 inline + remaining 10 in an on-demand directory with pinned revisions.
  const extraRefs: ArtifactReference[] = [healthy];
  for (let i = 2; i <= 40; i += 1) {
    extraRefs.push(await admitMaterial(`doc-${i}.md`, `# 文档 ${i}\n用于大材料清单按需读取测试。`));
  }
  const bigRun = await call<{ run: { ref: AgentRunRef } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs`, {
    task: "综合 40 份资料说明架构", intent: "discuss", workspace_id: workspaceId, provider_id: "fixture", model_id: "fixture-model",
    materials: extraRefs.map((ref, idx) => fixedRef(ref, `doc-${idx + 1}.md`)),
  });
  assert.equal(bigRun.status, 200, JSON.stringify(bigRun.body));
  const bigEnded = await ended(bigRun.body.run.ref);
  assert.equal(bigEnded.phase, "completed");
  // The Host's list of the role's own Skills (127-3) is not a user material.
  const inlineMaterials = bigEnded.frozen.text_materials.filter(item => item.delivery !== "on-demand" && item.material_id !== "role-skills");
  assert.ok(inlineMaterials.length >= 30 && inlineMaterials.length <= 31, `expected 30 inline user materials (+ optional project guidance), got ${inlineMaterials.length}`);
  const overflow = bigEnded.frozen.text_materials.find(item => item.delivery === "on-demand");
  assert.ok(overflow, "expected on-demand overflow directory material");
  assert.equal(overflow.overflow_materials?.length, 10);
  assert.ok(overflow.overflow_materials?.every(item => Boolean(item.read_revision)));
});

test("BL-051, BL-182: subagent attempt budget tracking, exhaustion guard, +3 budget extension, and retry source provenance", { timeout: 120_000 }, async t => {
  let parentDispatched = false;
  let subagentTurn = 0;
  const { host, home, project, workspaceId, call, providerRequests } = await codingProductHost(t, (req) => {
    const text = JSON.stringify(req.messages);
    const isChild = text.includes("CHILD_CHECK");
    if (!isChild && !parentDispatched) {
      parentDispatched = true;
      const sysText = JSON.stringify((req as { system?: unknown }).system ?? "");
      const character = sysText.match(/molis-child-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/)?.[0];
      assert.ok(character, `missing child character in coordinator system prompt: ${sysText.slice(0, 300)}`);
      return cogniaScriptedResponse({
        name: "delegate-work",
        input: { subagent: {
          instruction: "CHILD_CHECK 检查导出模块边界并汇报",
          tools: ["read", "search", "context-remaining"],
          character,
          idempotencyKey: "check-export",
        } },
      });
    }
    if (isChild) {
      subagentTurn += 1;
      return cogniaModelResponse(`子任务第 ${subagentTurn} 次执行完成`, 8);
    }
    return cogniaModelResponse("父会话已收到子任务汇报。", 8);
  });

  const created = await call<{ session: { session_id: string } }>(project.project_id, `${CODING_PREFIX}/sessions`, {});
  const sid = created.body.session.session_id;
  const started = await call<{ run: { ref: AgentRunRef } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs`, {
    task: "派发子任务检查导出模块", intent: "collaborate", workspace_id: workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));

  const service = ensureSystemAgentService(host, home);
  const adapter = service.agentHost.adapter("prologue");
  const decided = new Set<string>();
  const approvePending = async () => {
    for (const review of service.agentHost.reviews.list(project.project_id, "pending")) {
      if (!decided.has(review.review_id)) {
        decided.add(review.review_id);
        await service.agentHost.reviews.respond({ review_id: review.review_id, version: review.reference.version, decision: "approve", actor_id: "web-user" });
      }
    }
  };
  const settleRun = async (ref: AgentRunRef) => {
    for (const deadline = Date.now() + 25_000; ;) {
      await approvePending();
      const view = await adapter.read(ref);
      if (["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return view;
      if (Date.now() > deadline) throw new Error(`run did not settle: ${view.phase}`);
      await new Promise(resolve => setTimeout(resolve, 15));
    }
  };
  const settleChild = async (ref: AgentRunRef, childId: string) => {
    for (const deadline = Date.now() + 25_000; ;) {
      await approvePending();
      const row = (await adapter.subagents!.list(ref)).find(item => item.subagent_id === childId);
      if (row && row.state !== "running") return row;
      if (Date.now() > deadline) throw new Error(`child did not settle: ${row?.state}`);
      await new Promise(resolve => setTimeout(resolve, 15));
    }
  };

  const parentEnded = await settleRun(started.body.run.ref);
  assert.equal(parentEnded.phase, "completed", parentEnded.stop_reason ?? "");
  const runId = parentEnded.ref.run_id;

  const initialList = await adapter.subagents!.list(parentEnded.ref);
  assert.equal(initialList.length, 1);
  const childId = initialList[0]!.subagent_id;
  const controlPath = `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/subagents/${childId}`;
  const firstAttempt = await settleChild(parentEnded.ref, childId);
  assert.ok(firstAttempt.child_run);
  assert.equal(firstAttempt.budget?.attempt, 1);
  assert.equal(firstAttempt.budget?.max_attempts, SUBAGENT_DEFAULT_MAX_ATTEMPTS);

  // Switch the global default model before retrying to prove retry inherits parent's frozen model rather than drifting to the new default.
  const credentialRef = withConnectorConnections(home, store => store.list()[0]!.credential_ref!);
  const db = new LocalSqliteStorage(join(home, "projects", "catalog.db"));
  try {
    const providers = new ModelProviderStore({ db: db.db, secrets: runWithMolisWorkHome(home, () => createFileSecretStore()) });
    // Same endpoint as the fixture: the key is bound to the loopback model it was saved for.
    providers.upsert({
      provider_id: "fixture", display_name: "Controlled SSE", base_url: providers.get("fixture")!.base_url, api_format: "anthropic-messages",
      credential_ref: credentialRef,
      models: [{ model_id: "drifted-default-model", enabled: true }, { model_id: "fixture-model", enabled: true }],
    });
  } finally {
    db.close();
  }
  const reqCountBeforeRetry = providerRequests.length;

  // Retry 1 (attempt 2 of 2) with check-failed source via Coding's control-subagent route.
  const retry1 = await call<{ result: AgentSubagentRequestResult }>(project.project_id, controlPath, {
    action: "retry", source: "check-failed", reason: "单测断言未覆盖空输入",
    request_id: "attempt-budget-retry-1", child_run: firstAttempt.child_run,
  });
  assert.equal(retry1.status, 200, JSON.stringify(retry1.body));
  assert.equal(retry1.body.result.state, "applied");
  const secondAttempt = await settleChild(parentEnded.ref, childId);
  assert.ok(secondAttempt.child_run);
  assert.deepEqual(secondAttempt.child_run, retry1.body.result.run);
  assert.equal(secondAttempt.budget?.attempt, 2);
  assert.equal(secondAttempt.budget?.max_attempts, 2);
  assert.equal(secondAttempt.budget?.retry_source, "check-failed");
  assert.equal(secondAttempt.budget?.prior_attempts?.length, 1);
  assert.equal(secondAttempt.budget?.prior_attempts?.[0]?.run_id, firstAttempt.child_run.run_id);
  const retryModels = providerRequests
    .slice(reqCountBeforeRetry)
    .filter(raw => raw.includes("CHILD_CHECK"))
    .map(raw => (JSON.parse(raw) as { model?: string }).model);
  assert.ok(retryModels.length >= 1 && retryModels.every(m => m === "fixture-model"), `expected frozen fixture-model on retry, got ${JSON.stringify(retryModels)}`);

  // Attempt 3 without extending budget is refused (budget exhausted at 2/2).
  const overBudget = await call<{ error: string }>(project.project_id, controlPath, {
    action: "retry", source: "user-requested",
    request_id: "attempt-budget-exhausted", child_run: secondAttempt.child_run,
  });
  assert.equal(overBudget.status, 400, "retrying past max_attempts without extending budget is refused");

  // Extend budget (+3 -> max_attempts = 5) without running yet, then retry once more.
  const extended = await call<{ result: AgentSubagentRequestResult }>(project.project_id, controlPath, {
    action: "extend-budget", extend_attempts: 3,
    request_id: "attempt-budget-extend", child_run: secondAttempt.child_run,
  });
  assert.equal(extended.status, 200, JSON.stringify(extended.body));
  assert.equal(extended.body.result.state, "applied");
  assert.deepEqual(extended.body.result.run, secondAttempt.child_run);
  const extendedAttempt = await settleChild(parentEnded.ref, childId);
  assert.deepEqual(extendedAttempt.child_run, secondAttempt.child_run);
  assert.equal(extendedAttempt.budget?.max_attempts, 5);
  assert.equal(extendedAttempt.budget?.attempt, 2);

  const retry2 = await call<{ result: AgentSubagentRequestResult }>(project.project_id, controlPath, {
    action: "retry", source: "model-error", reason: "上游模型短暂限流",
    request_id: "attempt-budget-retry-2", child_run: secondAttempt.child_run,
  });
  assert.equal(retry2.status, 200, JSON.stringify(retry2.body));
  assert.equal(retry2.body.result.state, "applied");
  const thirdAttempt = await settleChild(parentEnded.ref, childId);
  assert.deepEqual(thirdAttempt.child_run, retry2.body.result.run);
  assert.equal(thirdAttempt.budget?.attempt, 3);
  assert.equal(thirdAttempt.budget?.retry_source, "model-error");

  // Invalid subagent id / already-completed state check rejects cleanly without leaking execution slots.
  const unknownChild = await call<{ error: string }>(
    project.project_id,
    `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/subagents/nonexistent-subagent`,
    { action: "retry", source: "user-requested", request_id: "attempt-budget-unknown", child_run: thirdAttempt.child_run },
  );
  assert.equal(unknownChild.status, 400);
  assert.ok(unknownChild.body.error.length > 0);
});
