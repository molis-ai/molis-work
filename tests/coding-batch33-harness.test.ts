import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_PROVIDER_ID, materialsActions } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { artifactSubjectId, type ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { isValidStoryPoints, type AgentRunRef, type AgentRunView, type AgentStepBoard, type AgentSubagentRequestResult } from "@molis-ai/molis-work-contracts/services/agent-host";
import { KNOWLEDGE_PROVIDER_ID, knowledgeActions } from "@molis-ai/molis-work-contracts/services/knowledge";
import { ensureSystemAgentService, ModelProviderStore, molisWorkHostProjectReference, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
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
  activeLeafSteps,
  buildEnvironmentChecklistHtml,
  buildRoundMaterialsHtml,
  codingContinuation,
  codingHistoryDigest,
  codingTimelineWords,
  createCodingTimeline,
  formatBoardProgressSummary,
  historySummaryMaterial,
  executionSteps,
  isValidFibonacciStoryPoints,
  parseCodingPlan,
  parseStepProgressPercent,
  stepPointsBadge,
} from "@molis-ai/molis-work-plugin-coding";
import {
  applyUnknownCommandOutcomes,
  assertPinnedMaterialResult,
  computeWeightedStepBoardProgress,
  effectiveCompactionAboveTokens,
  effectiveContextWindow,
  pinnedMaterialRevisions,
  SUBAGENT_DEFAULT_MAX_ATTEMPTS,
  withPinnedKnowledgeRevision,
} from "@molis-ai/molis-work-service-agent-host";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { codingProductHost } from "./fixtures/coding-product-host.js";
import { withPageText } from "./fixtures/page-text.js";
import { chinesePagePacks, pageTextForPacks, withPagePacks } from "./fixtures/page-text-packs.js";

const CODING_PREFIX = "/api/plugins/4195638c-0ef3-4d89-9f95-e97baad5e8c8";
const fixedRef = (reference: { artifact_id: string; version: number }, title = "notes") => ({
  ref: { subject: { kind: "artifact", id: artifactSubjectId(reference) }, pin: { mode: "fixed", version: { artifact_id: reference.artifact_id, version: reference.version } } },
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
  assert.equal(effectiveCompactionAboveTokens({ above_tokens: 150_000, window_ratio: 0.75 }, 1_000_000), 750_000);
  assert.equal(effectiveCompactionAboveTokens({ above_tokens: 150_000, window_ratio: 0.75 }, 64_000), 48_000);
  assert.equal(effectiveCompactionAboveTokens({ above_tokens: 150_000 }, 1_000_000), 150_000);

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
      { call_id: "c1", name: "run-command", target: "pnpm test", state: "completed", summary: "", at: null, command_end: 0, output: "exit 0\nok" },
      { call_id: "c2", name: "edit", target: "src/export.ts", state: "completed", summary: "", at: null },
      { call_id: "c3", name: "run-command", target: "pnpm lint", state: "completed", summary: "", at: null, command_end: 1, output: "exit 1\nerror" },
      { call_id: "c4", name: "start-command", target: "pnpm dev", state: "completed", summary: "", at: null, output: "started pid 99" },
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
    frozen: { workspace: "none", role_id: "writer", execution: "workspace-write", model_id: "m", prompts: [], skills: [], mcp_tools: [], mcp_sources: [], host_tools: [], text_materials: [], budget: null },
  };

  const digest = codingHistoryDigest([fakeRun], "继续做完剩余步骤");
  assert.match(digest, /含待核对结果/);
  assert.match(digest, /失败命令：pnpm lint/);
  assert.match(digest, /结果未知（待核对，不视作已完成）：pnpm dev/);
  assert.match(digest, /最后一次通过的检查之后又改过文件/);
  assert.match(digest, /未完成计划步骤：「补齐回归用例」（running）/);
  const material = historySummaryMaterial([fakeRun]);
  assert.match(material, /失败命令：pnpm lint/);
  assert.match(material, /未完成计划步骤：「补齐回归用例」/);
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
        { call_id: "c0", name: "run-command", target: "pnpm test:baseline", state: "completed", command_end: 1, output: "exit 1\nbaseline red" },
        { call_id: "c1", name: "run-command", target: "pnpm test:unit", state: "completed", command_end: 0, output: "exit 0\npass" },
        { call_id: "c2", name: "edit", target: "src/app.ts", state: "completed" },
      ],
      turn_changes: [{ turn: 1, sequence: 1, files: [{ path: "src/app.ts", byte_length: 42, digest: "d1", checkpoint_id: "cp-1" }] }],
    }, 0, true, false);
    const staleHtml = block.lastElementChild!.innerHTML;
    assert.ok(staleHtml.includes("data-slot=\"round-report-card\""), "renders shared round-report-card primitive");
    assert.ok(staleHtml.includes("data-coding-round-digest"), "renders round digest attribute");
    assert.ok(staleHtml.includes("e8b410c"), "renders code revision badge on verified check");
    assert.ok(staleHtml.includes("data-coding-rerun-checks=\"r-stale\""), "offers rerun-checks button on stale verification");
    assert.match(staleHtml, /结果已过期/);
    assert.match(staleHtml, /改代码前跑过，改后未重跑/);
    assert.match(staleHtml, /开始前已红/);

    const unknownBlock = makeFakeBlock();
    timeline.renderFooter(unknownBlock, {
      ref: { run_id: "r-unknown" },
      phase: "completed",
      started_at: "2026-11-14T10:01:00.000Z",
      ended_at: "2026-11-14T10:01:05.000Z",
      activity: [
        { call_id: "u1", name: "run-command", target: "pnpm deploy:dry", state: "completed", output: "" },
      ],
    }, 1, true, false);
    const unknownHtml = unknownBlock.lastElementChild!.innerHTML;
    assert.ok(unknownHtml.includes("data-mw-state=\"verify\""), "unknown command end marks verify ring instead of done (BL-222)");
    assert.ok(!unknownHtml.includes("data-tone=\"done\""), "round with unknown command receipt never claims done");
    assert.match(unknownHtml, /结果未知/);
  });
});

test("B1, B5 & B7: withPinnedKnowledgeRevision gateway pinning, client progress formatting, open env checklist, and live round materials continuation", () => {
  const knowledgeReadRef = { provider_id: KNOWLEDGE_PROVIDER_ID, capability_id: knowledgeActions.read.capability_id };
  const pinnedMap = pinnedMaterialRevisions([
    { material_id: "m1", title: "spec.md", text: "body", source_artifact_id: "art-1", source_version: 1, read_revision: "rev-initial" },
  ]);
  const injected = withPinnedKnowledgeRevision(knowledgeReadRef, { subject: { kind: "artifact", id: "art-1@1" } }, pinnedMap) as { expected_revision?: string };
  assert.equal(injected.expected_revision, "rev-initial", "injects pinned expected_revision onto knowledge.read@1");
  const sameOk = withPinnedKnowledgeRevision(knowledgeReadRef, { subject: { kind: "artifact", id: "art-1@1" }, expected_revision: "rev-initial" }, pinnedMap) as { expected_revision?: string };
  assert.equal(sameOk.expected_revision, "rev-initial");
  assert.throws(
    () => withPinnedKnowledgeRevision(knowledgeReadRef, { subject: { kind: "artifact", id: "art-1@1" }, expected_revision: "rev-other" }, pinnedMap),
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
      deps_manager: "pnpm",
      deps_installed: false,
      script_names: ["test", "dev"],
      ports: [5173],
      env_template: ".env.example",
      env_keys: ["DATABASE_URL"],
      has_local_env: false,
      worktrees: { active: 1, problem_count: 0, cleanup_count: 0 },
      checked_at: "2026-11-14T10:00:00.000Z",
    });
    assert.ok(envHtml.includes("data-slot=\"env-checklist\""), "renders open env-checklist primitive");
    assert.ok(!envHtml.startsWith("<details"), "env checklist is never a collapsed details bar");
    assert.match(envHtml, /开始前已有/);
    // What was there before the round began is a fact, not something that asks for the person: no amber (screen-polish P0).
    assert.match(envHtml, /class="mw-badge mw-badge--neutral"[^>]*>开始前已有</, "the pre-existing badge is neutral");
    assert.match(envHtml, /基线测试/);
    assert.match(envHtml, /pnpm test/);
    assert.ok(envHtml.includes("data-slot=\"env-recovery\""), "attaches inline recovery alert for missing deps/env");
    assert.ok(envHtml.includes("data-coding-env-action=\"install-deps\""), "attaches actionable dependency recovery button");
    assert.ok(envHtml.includes("data-coding-env-action=\"open-files\""), "attaches actionable env/files recovery button");

    const baseFrozen = {
      model_id: "m",
      role_id: "reader",

      skills: [],
      text_materials: [{
        material_id: "mat-pdf",
        title: "architecture.pdf",
        source_artifact_id: "art-pdf",
        read_revision: "r1",
        delivery: "clipped" as const,
      }],
    };
    const beforeHtml = buildRoundMaterialsHtml({ frozen: baseFrozen, activity: [] });
    assert.ok(beforeHtml.includes("data-slot=\"round-materials\""));
    assert.match(beforeHtml, /前 12,000 字/);
    const afterHtml = buildRoundMaterialsHtml({
      frozen: baseFrozen,
      activity: [{ name: "knowledge.read@1", target: "art-pdf", state: "completed" }],
    });
    assert.match(afterHtml, /已接着读/);
    const productionToolHtml = buildRoundMaterialsHtml({
      frozen: baseFrozen,
      activity: [{ name: "molis-action-gateway-0123456789ab", target: "art-pdf", state: "completed" }],
    });
    assert.match(productionToolHtml, /已接着读/, "the real molis-action-* tool name is recognized, not only the synthetic test name");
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

    const hasEnvHtml = buildEnvironmentChecklistHtml({
      workspace_id: "ws-env",
      status: "attention",
      branch: "main",
      head_commit: "e8b410caabbcc",
      dirty_count: 0,
      git_conflicted_count: 0,
      git_merging: false,
      is_git_repo: true,
      deps_manager: "pnpm",
      deps_installed: false,
      script_names: ["test", "dev"],
      ports: [5173],
      env_template: ".env.example",
      env_keys: ["DATABASE_URL", "STRIPE_SECRET_KEY"],
      has_local_env: true,
      worktrees: { active: 0, problem_count: 0, cleanup_count: 0 },
      checked_at: "2026-11-15T00:00:00.000Z",
    });
    assert.match(hasEnvHtml, /node_modules/);
    assert.match(hasEnvHtml, /5173/);
    assert.match(hasEnvHtml, /不读取密钥值/);
    const missingEnvHtml = buildEnvironmentChecklistHtml({
      workspace_id: "ws-env",
      status: "attention",
      branch: "main",
      head_commit: "e8b410caabbcc",
      dirty_count: 0,
      git_conflicted_count: 0,
      git_merging: false,
      is_git_repo: true,
      deps_manager: "pnpm",
      deps_installed: true,
      script_names: ["test"],
      ports: [],
      env_template: ".env.example",
      env_keys: ["DATABASE_URL", "STRIPE_SECRET_KEY"],
      has_local_env: false,
      worktrees: { active: 0, problem_count: 0, cleanup_count: 0 },
      checked_at: "2026-11-15T00:00:00.000Z",
    });
    assert.match(missingEnvHtml, /DATABASE_URL/);
    assert.match(missingEnvHtml, /STRIPE_SECRET_KEY/);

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
    const workspaceReadHtml = buildRoundMaterialsHtml({
      frozen: frozenShort,
      activity: [{ name: "read", target: "src/go.ts", output: "package go", state: "completed" }],
    });
    assert.doesNotMatch(workspaceReadHtml, /已接着读/, "workspace read tool and 2-char title must not false-positive continued read");

    const gatewayReadHtml = buildRoundMaterialsHtml({
      frozen: frozenShort,
      activity: [{ name: "read-capability", target: "knowledge.read", output: "{\"subject\":{\"kind\":\"page\",\"id\":\"p-short\"}}", state: "completed" }],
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
    turns: [{ turn_id: "t1", kind: "user", text: "验证历史摘要与断点续接", at: null }],
    activity: [
      { call_id: "sc-ok", name: "start-command", target: "pnpm build", state: "completed", summary: "", at: null, command_end: 0, output: "exit 0\nbuilt" },
      { call_id: "ed-1", name: "edit", target: "src/index.ts", state: "completed", summary: "", at: null },
      { call_id: "sc-fail", name: "start-command", target: "pnpm typecheck", state: "completed", summary: "", at: null, command_end: 1, output: "exit 1\nts error" },
      { call_id: "sc-bg", name: "start-command", target: "pnpm preview", state: "completed", summary: "", at: null, output: "started pid 42" },
    ],
    step_board: {
      taskboard_id: "b1",
      plan: 1,
      version: 1,
      terminal: false,
      nodes,
    },
    frozen: { workspace: "none", role_id: "writer", execution: "workspace-write", model_id: "m", prompts: [], skills: [], mcp_tools: [], mcp_sources: [], host_tools: [], text_materials: [], budget: null },
  };
  const digest = codingHistoryDigest([sampleRun], "下一步");
  assert.doesNotMatch(digest, /pnpm build/, "start-command with exit 0 is ok and never misclassified as failed or unknown");
  assert.match(digest, /验证提醒：最后一次通过的检查之后又改过文件/, "start-command exit 0 sets lastPassIndex so subsequent edit triggers staleAfterEdit");
  assert.match(digest, /失败命令：pnpm typecheck/);
  assert.match(digest, /结果未知（待核对，不视作已完成）：pnpm preview/);
  assert.match(digest, /未完成计划步骤：「未知结果叶步」（needs-reconciliation）/);
  assert.doesNotMatch(digest, /父分组/, "digest excludes parent container steps");

  const cont = codingContinuation({ number: 1, run: sampleRun, reviews: [], commands: [] });
  assert.ok(cont, "stopped run produces continuation");
  assert.match(cont.task, /「未知结果叶步」（step-2）：需核对（结果未知）/, "continuation treats unknown_outcome leaf as needing reconciliation");
  assert.doesNotMatch(cont.task, /父分组/, "continuation excludes parent container steps");
  assert.match(cont.task, /「用户跳过步」（step-3）：已取消/, "continuation preserves skipped step cancellation notice so model does not redo it");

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

test("CHO-13: Coding /state inspects git, missing deps, scripts/ports, and .env.example keys without reading .env secrets", { timeout: 90_000 }, async t => {
  const { home, project, other, directory, call } = await codingProductHost(t, () => cogniaModelResponse("ok"));
  execFileSync("git", ["init", "-b", "main"], { cwd: directory, stdio: "ignore" });
  const pkgContent = "{\"name\":\"demo-app\",\"scripts\":{\"test\":\"vitest run\",\"dev\":\"vite --port 5173\"}}";
  await writeFile(join(directory, "package.json"), pkgContent, "utf8");
  await writeFile(join(directory, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
  await writeFile(join(directory, ".env.example"), "DATABASE_URL=\nSTRIPE_SECRET_KEY=\n", "utf8");

  interface EnvReadiness {
    workspace_id: string;
    canonical_path: string;
    status: "ready" | "attention";
    branch: string | null;
    head_commit: string | null;
    dirty_count: number;
    git_conflicted_count: number;
    git_merging: boolean;
    is_git_repo: boolean;
    deps_manager: string | null;
    deps_installed: boolean;
    script_names: string[];
    ports: number[];
    env_template: string | null;
    env_keys: string[];
    has_local_env: boolean;
    worktrees: { active: number; problem_count: number; cleanup_count: number };
    checked_at: string;
  }
  interface StateBody {
    workspaces?: Array<{ workspace_id: string }>;
    environment_readiness?: EnvReadiness;
  }
  const missingEnvState = await call<StateBody>(project.project_id, `${CODING_PREFIX}/state`);
  assert.equal(missingEnvState.status, 200);
  const missingEnv = missingEnvState.body.environment_readiness!;
  assert.ok(missingEnv, "environment_readiness is returned on /state");
  assert.equal(missingEnv.has_local_env, false);
  assert.deepEqual(missingEnv.env_keys, ["DATABASE_URL", "STRIPE_SECRET_KEY"]);
  assert.equal(Object.hasOwn(missingEnv, "items"), false, "server never returns pre-translated items");
  assert.equal(Object.hasOwn(missingEnv, "summary"), false, "server never returns pre-translated summary");

  const targetWsId = missingEnvState.body.workspaces?.[0]?.workspace_id;
  if (targetWsId) {
    const explicitWsState = await call<StateBody>(project.project_id, `${CODING_PREFIX}/state?workspace_id=${encodeURIComponent(targetWsId)}`);
    assert.equal(explicitWsState.status, 200);
    assert.equal(explicitWsState.body.environment_readiness?.workspace_id, targetWsId);
  }

  const envDir = join(home, "work-with-env");
  await mkdir(envDir);
  execFileSync("git", ["init", "-b", "main"], { cwd: envDir, stdio: "ignore" });
  await writeFile(join(envDir, "package.json"), pkgContent, "utf8");
  await writeFile(join(envDir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n", "utf8");
  await writeFile(join(envDir, ".env.example"), "DATABASE_URL=\nSTRIPE_SECRET_KEY=\n", "utf8");
  const rawEnvToken = ["sk", "live", "NEVER_READ_FROM_DOTENV_998877"].join("_");
  await writeFile(join(envDir, ".env"), `DATABASE_URL=postgres://local\n${["STRIPE", "SECRET", "KEY"].join("_")}=${rawEnvToken}\n`, "utf8");
  const readOtherDirs = await call<{ revision: string }>(other.project_id, "/api/project-settings/directories");
  const setOtherDir = await call(other.project_id, "/api/project-settings/directories", {
    change: "set_default", input: { workspace_path: envDir, expected_revision: readOtherDirs.body.revision },
  });
  assert.equal(setOtherDir.status, 200);

  const state = await call<StateBody>(other.project_id, `${CODING_PREFIX}/state`);
  assert.equal(state.status, 200);
  const env = state.body.environment_readiness;
  assert.ok(env, "environment_readiness is returned on /state");
  assert.equal(env.status, "attention", "missing node_modules marks attention");
  const serialized = JSON.stringify(state.body);
  assert.equal(serialized.includes(rawEnvToken), false, ".env secret values are never read or returned");
  assert.equal(env.deps_manager, "pnpm");
  assert.equal(env.deps_installed, false);
  assert.deepEqual(env.ports, [5173]);
  assert.equal(env.has_local_env, true);
  assert.deepEqual(env.env_keys, ["DATABASE_URL", "STRIPE_SECRET_KEY"]);
});

// BP coding plan answer multiple blocks: of several JSON blocks the last one that reads as a plan is the proposal; an answer
// without any JSON is no plan (the answer itself stays in the conversation, drawn by the page).
test("BP coding plan answer: the last valid JSON block is the proposal, and an answer without JSON is no plan", () => {
  const source = buildSync({ entryPoints: [fileURLToPath(new URL("../plugins/native/coding/src/plan-content.ts", import.meta.url))],
    bundle: true, write: false, format: "iife", globalName: "CodingPlanContent", platform: "node", target: "es2022" }).outputFiles[0]!.text;
  const { parseCodingPlanAnswer } = vm.runInNewContext(source + ";CodingPlanContent") as { parseCodingPlanAnswer(answer: string): { title: string; steps: { story_points?: number }[]; blockers: string } };
  const plan = (title: string, points?: number) => JSON.stringify({ title, steps: [{ title: "步骤", acceptance: "通过", ...(points === undefined ? {} : { story_points: points }) }] });
  const block = (text: string) => "```json\n" + text + "\n```";
  assert.equal(parseCodingPlanAnswer(["先写一版：", block(plan("初稿")), "改一下：", block(plan("定稿"))].join("\n")).title, "定稿");
  assert.equal(parseCodingPlanAnswer([block(plan("可用")), block("{ 没写完")].join("\n")).title, "可用", "a broken last block falls back to the last valid one");
  assert.equal(parseCodingPlanAnswer(block(plan("点数", 4))).steps[0]!.story_points, 4, "a value off the Fibonacci scale keeps the plan");
  assert.throws(() => parseCodingPlanAnswer("我会先读代码再改。"), /有效计划/);
  // Decision 90: what is unresolved is a list, and none is the empty list, not a word to recognise.
  const listed = (blockers: unknown) => parseCodingPlanAnswer(JSON.stringify({ ...JSON.parse(plan("阻塞")), blockers })).blockers;
  assert.equal(listed([]), "");
  assert.equal(listed(["缺折扣约定", "  ", "等产品确认"]), "缺折扣约定\n等产品确认");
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
  assert.throws(() => parseCodingPlan({ ...content, steps: [{ ...content.steps[0], after: [1] }] }), { codingKey: "coding.server.plan-after" });
});

test("CHO-34, CHO-35: Coding plan confirmation, TaskBoard Fibonacci amendments, persistence, and last-write-wins plan edits", { timeout: 90_000 }, async t => {
  let mode: "plan" | "exec" = "plan";
  const planJson = JSON.stringify({
    title: "导出重构计划",
    steps: [
      { title: "拆解 CSV 解析器", acceptance: "单测通过", story_points: 2, estimate_reason: "单文件纯函数" },
      { title: "接入流式输出", acceptance: "大文件不超内存", after: [1], story_points: 3, estimate_reason: "涉及背压控制" },
      { title: "补齐端到端回归", acceptance: "E2E 全绿", after: [2], story_points: 5, estimate_reason: "跨模块联调" },
    ],
    blockers: "",
    change_reason: "",
  });
  const { host, home, project, workspaceId, call, ended } = await codingProductHost(t, () =>
    mode === "plan" ? cogniaModelResponse(planJson, 30) : cogniaModelResponse("已准备就绪，等待下一步确认。", 12));

  const created = await call<{ session: { session_id: string } }>(project.project_id, `${CODING_PREFIX}/sessions`, {});
  const sid = created.body.session.session_id;
  const planRun = await call<{ run: { ref: AgentRunRef } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs`, {
    task: "制定导出重构计划", intent: "plan", workspace_id: workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  assert.equal((await ended(planRun.body.run.ref)).phase, "completed");

  const savedPlan = await call<{ plan: { revision: number } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/plan`, {
    expected_revision: 0, run_id: planRun.body.run.ref.run_id,
  });
  assert.equal(savedPlan.status, 200, JSON.stringify(savedPlan.body));
  const confirmed = await call<{ plan: { revision: number } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/plan/confirm`, {
    expected_revision: savedPlan.body.plan.revision,
  });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

  mode = "exec";
  const execRun = await call<{ run: { ref: AgentRunRef } }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs`, {
    task: "按计划执行", intent: "execute", plan_revision: confirmed.body.plan.revision,
    workspace_id: workspaceId, provider_id: "fixture", model_id: "fixture-model",
  });
  const execEnded = await ended(execRun.body.run.ref);
  const execView = await ensureSystemAgentService(host, home).agentHost.adapter("prologue").read(execEnded.ref);
  const runId = execEnded.ref.run_id;
  assert.ok(execView.step_board?.progress_summary);
  assert.equal(execView.step_board.progress_summary.total_points, 10);

  const badEst = await call(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    expected_version: execView.step_board.version,
    amendment: { kind: "estimate", node: "step-3", story_points: 4, reason: "非法非斐波那契数" },
  });
  assert.equal(badEst.status, 400, "non-Fibonacci story point amendment is rejected");

  const reEst = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    expected_version: execView.step_board.version,
    amendment: { kind: "estimate", node: "step-3", story_points: 8, reason: "需要额外兼容流式编码" },
  });
  assert.equal(reEst.status, 200, JSON.stringify(reEst.body));
  assert.equal(reEst.body.board.progress_summary?.total_points, 13);
  assert.equal(reEst.body.board.nodes.find(n => n.id === "step-3")?.estimate_source, "human");

  // D6 (decision 88): a person's plan change is a local save, so a version older than the board's applies to the live board (last write wins)
  // and leaves the newer step-3 estimate in place.
  assert.notEqual(execView.step_board.nodes.find(n => n.id === "step-1")?.estimate_source, "human");
  const stale = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    expected_version: execView.step_board.version,
    amendment: { kind: "estimate", node: "step-1", story_points: 2, reason: "确认原估算" },
  });
  assert.equal(stale.status, 200, JSON.stringify(stale.body));
  assert.equal(stale.body.board.nodes.find(n => n.id === "step-1")?.estimate_source, "human", "the stale-version change is applied");
  assert.equal(stale.body.board.nodes.find(n => n.id === "step-3")?.story_points, 8, "the newer change it did not see stays");
  assert.equal(stale.body.board.progress_summary?.total_points, 13);

  const prog = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    expected_version: stale.body.board.version,
    amendment: { kind: "progress", node: "step-1", progress: 0.5, basis: "解析器主函数与 6 个单测已绿" },
  });
  assert.equal(prog.status, 200, JSON.stringify(prog.body));
  assert.equal(prog.body.board.progress_summary?.completed_points, 1);

  const reread = await call<{ taskboard_plans: Array<{ board: AgentStepBoard }> }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/taskboard`);
  assert.equal(reread.status, 200);
  const persisted = reread.body.taskboard_plans[0]?.board;
  assert.equal(persisted?.progress_summary?.total_points, 13);
  assert.equal(persisted?.progress_summary?.completed_points, 1);
  assert.equal(persisted?.progress_summary?.weighted_percent, 7.7);

  // B3: skip stays in denominator (scope_removed undefined), whereas remove-scope drops points from denominator.
  const skipped = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    expected_version: persisted!.version,
    amendment: { kind: "skip", node: "step-2", reason: "暂缓流式背压验证" },
  });
  assert.equal(skipped.status, 200, JSON.stringify(skipped.body));
  assert.equal(skipped.body.board.nodes.find(n => n.id === "step-2")?.skipped, true, "skip persists explicit skipped: true boolean");
  assert.equal(skipped.body.board.nodes.find(n => n.id === "step-2")?.scope_removed, undefined, "skip must NOT mark scope_removed");
  assert.equal(skipped.body.board.progress_summary?.total_points, 13, "skipped step stays in denominator");

  const removedScope = await call<{ board: AgentStepBoard }>(project.project_id, `${CODING_PREFIX}/sessions/${sid}/runs/${runId}/plan-amendments`, {
    expected_version: skipped.body.board.version,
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
      activity: [{ name: "start-command", state: "started", at: "2099-01-01T00:00:00.000Z" }],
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
  const missingRef = { artifact_id: "missing-artifact-id-404", version: 1 };

  // C12: unreadable materials return structured failed_materials distinguishing forbidden vs not_found without losing healthy picks.
  const failedStart = await call<{ code?: string; details?: { failed_materials?: Array<{ title: string; failure_kind: string }> } }>(
    project.project_id,
    `${CODING_PREFIX}/sessions/${sid}/runs`,
    {
      task: "核对资料恢复", intent: "discuss", workspace_id: workspaceId, provider_id: "fixture", model_id: "fixture-model",
      materials: [fixedRef(healthy, "healthy.md"), fixedRef(forbiddenMat, "secret-scope.md"), fixedRef(missingRef, "deleted.md")],
    },
  );
  assert.equal(failedStart.status, 400);
  assert.equal(failedStart.body.code, "coding.material_unreadable");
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
  const inlineMaterials = bigEnded.frozen.text_materials.filter(item => item.delivery !== "on-demand");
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
        name: "dispatch-subagent",
        input: {
          instruction: "CHILD_CHECK 检查导出模块边界并汇报",
          tools: ["read", "search", "context-remaining"],
          character,
          idempotencyKey: "check-export",
        },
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
