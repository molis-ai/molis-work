// A4-1 的界面一面：代码理解的工具名带回合作用域（`coding.find-symbol-<scope>`），时间线只显示人话，不露内部名。

import assert from "node:assert/strict";
import test from "node:test";
import { materialLabels } from "../plugins/native/coding/dist/words.js";
import { buildRoundMaterialsHtml } from "../plugins/native/coding/dist/page/recovery-parts.js";
import { codingTimelineWords } from "../plugins/native/coding/dist/page/timeline-words.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createCodingExecutionReport } from "../plugins/native/coding/dist/report.js";
import { pagePack, pageText, withPageText } from "./fixtures/page-text.js";

test("A4-1: the scoped symbol tool reads as its own kind, never as the internal name", () => {
  const seen: string[] = [];
  const words = codingTimelineWords((key) => { seen.push(key); return key; });
  const scoped = words.named("coding.find-symbol-0123456789abcdef");
  assert.equal(scoped.key, "find-symbol");
  assert.equal(scoped.verb, "coding.call.find-symbol");
  assert.equal(scoped.doing, "coding.call.find-symbol.doing");
  assert.ok(seen.includes("coding.call.find-symbol"), "the words come from the language files");
});

test("91-2: the timeline names the child and the execution report distinguishes canceled, failed and completed steps", () => {
  for (const locale of ["zh", "en", "ja"] as const) withPageText(locale, ["coding"], () => {
    const read = pageText(locale, "coding");
    const child = codingTimelineWords(read).KIND.subagent!;
    assert.equal(child.verb, read("coding.field.subtask"));
    assert.equal(child.doing, read("coding.call.subagent.doing"));
    assert.notEqual(child.verb, child.doing);
    const activity = (["completed", "failed", "failed", "started", "unknown"] as const).map((state, i) => ({
      call_id: String(i), name: "subagent", state, target: "role-" + i, summary: "", at: null, ...(i === 2 ? { error_code: "CANCELLED" } : {}),
    }));
    const report = createCodingExecutionReport({ session_id: "s1", runtime_id: "prologue", title: "Review", commands: [],
      run: { ref: { session_id: "s1", run_id: "r1" }, phase: "completed", turns: [], activity, awaiting_input: [], command_outputs: [],
        frozen: { role_id: "builder", execution: "operate", model_id: "fixture-model", prompts: [], skills: [],
          mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/work", realpath_verified: true } },
        usage: { tokens: { input: 0, output: 0 }, unavailable_reason: "unreported" },
        started_at: "2026-09-21T00:00:00Z", ended_at: "2026-09-21T00:01:00Z" } });
    const labels = [read("coding.timeline.completed"), read("coding.timeline.failed"), read("common.run-state.stopped"),
      read("coding.timeline.no-result"), read("coding.timeline.no-result")];
    assert.equal(new Set(labels).size, 4);
    for (const [index, word] of labels.entries()) assert.ok(report.body_markdown.includes(child.verb + " · role-" + index + " · " + word));
  });
});

test("CUI-25: the execution report says the person declined a step, not that it failed", () => {
  for (const locale of ["zh", "en", "ja"] as const) withPageText(locale, ["coding"], () => {
    const read = pageText(locale, "coding"), activity = [{ ended_by: "person-declined" as const, error_code: "EFFECT_NOT_AUTHORIZED" }, { error_code: "FILE_NOT_FOUND" }]
      .map((more, i) => ({ call_id: String(i), name: "write", state: "failed" as const, target: `f${i}.ts`, summary: "", at: null, ...more }));
    const report = createCodingExecutionReport({ session_id: "s1", runtime_id: "prologue", title: "Review", commands: [],
      run: { ref: { session_id: "s1", run_id: "r1" }, phase: "completed", turns: [], activity, awaiting_input: [], command_outputs: [],
        frozen: { role_id: "builder", execution: "operate", model_id: "fixture-model", prompts: [], skills: [],
          mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/work", realpath_verified: true } },
        usage: { tokens: { input: 0, output: 0 }, unavailable_reason: "unreported" },
        started_at: "2026-09-21T00:00:00Z", ended_at: "2026-09-21T00:01:00Z" } });
    assert.ok(report.body_markdown.includes("write · f0.ts · " + read("coding.timeline.declined")), locale);
    assert.ok(report.body_markdown.includes("write · f1.ts · " + read("coding.report.doc.activity-failed")), locale);
  });
});

test("the execution report says of the person's checks what the conversation says, and denies none that ran", () => {
  withPageText("zh", ["coding"], () => {
    const receipt = { call_id: "w:checks:1", output: { ref: { run_id: "r1", call_id: "w:checks:1" }, command: "bash -c pnpm typecheck", exit_code: 0, stdout: "", stderr: "", truncated: false, timed_out: false, cancelled: false } };
    const ran = (state: string, more: object = {}) => ({ run_id: "k1", check_id: "types", display_name: "类型检查", when: "after-changes", origin: "own", files: ["a.ts"], state, at: "2026-09-21T00:00:30Z", ...more });
    const said = (runs: readonly object[], commands: readonly object[], more: object = {}, helpers: Parameters<typeof createCodingExecutionReport>[0]["helpers"] = []) => createCodingExecutionReport({ helpers, session_id: "s1", runtime_id: "prologue", title: "Review", commands: commands as never,
      run: { ref: { session_id: "s1", run_id: "r1" }, phase: "completed", turns: [], activity: [{ call_id: "w", name: "write", activity_kind: "file-change", state: "completed", target: "a.ts", summary: "", at: null }], awaiting_input: [], command_outputs: [],
        frozen: { role_id: "builder", execution: "operate", model_id: "fixture-model", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/work", realpath_verified: true } },
        usage: { tokens: { input: 0, output: 0 }, unavailable_reason: "unreported" }, started_at: "2026-09-21T00:00:00Z", ended_at: "2026-09-21T00:01:00Z", checks: { runs, ...more } } as never }).body_markdown;
    const checked = said([ran("passed", { exit_code: 0 })], [receipt]);
    assert.match(checked, /全部检查已通过 · 类型检查/); assert.doesNotMatch(checked, /没有再跑过命令/);
    assert.doesNotMatch(checked, /共记录 \d+ 条命令/, "a check's receipt is never counted as a command of the AI's");
    for (const commands of [[receipt], []]) { const failed = said([ran("failed", { exit_code: 1 })], commands); assert.match(failed, /「类型检查」未通过/); assert.doesNotMatch(failed, /未记录验证命令/); }
    assert.match(said([], [], { unseen: 2 }), /仓库中有 2 项检查未运行 · 本轮执行时还未启用/);
    const theirs = said([], [], {}, [{ session_id: "c", run: { activity: [{ call_id: "x", name: "write", activity_kind: "file-change", state: "completed", target: "b.ts" }, { call_id: "y", name: "run-command", activity_kind: "command", state: "completed", target: "pnpm test", command_end: 1 }] } }]);
    assert.match(theirs, /pnpm test · 未通过 · 退出码 1 · 由子任务运行/, "the report has what the page has");
    assert.match(theirs, /本轮记录了 2 个写入文件：a\.ts、b\.ts（子任务写的）/); assert.match(theirs, /本轮记录了 2 个改动文件/);
    assert.match(theirs, /首次改动后的检查摘要/);
    const again = createCodingExecutionReport({ session_id: "s1", runtime_id: "prologue", title: "Review", commands: [], run: { ref: { session_id: "s1", run_id: "r1" }, phase: "completed", turns: [], activity: [{ call_id: "t", name: "run-command", activity_kind: "command", state: "completed", target: "pnpm test", command_end: 1, summary: "", at: null }], awaiting_input: [], command_outputs: [],
      before: { changed: true, commands: { "pnpm test": "own" } }, frozen: { role_id: "builder", execution: "operate", model_id: "fixture-model", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null, directory: { canonical_path: "/work", realpath_verified: true } },
      usage: { tokens: { input: 0, output: 0 }, unavailable_reason: "unreported" }, started_at: "2026-09-21T00:00:00Z", ended_at: "2026-09-21T00:01:00Z" } as never }).body_markdown;
    assert.match(again, /pnpm test · 未通过 · 退出码 1/); assert.match(again, /检查摘要（列出仍未通过/); assert.doesNotMatch(again, /首次改动后/);
  });
});

test("L7: failure explanations read structured error_code and stop_category fields, never prose regexes", () => {
  const words = codingTimelineWords(key => key);
  assert.equal(words.explainFailure({ error_code: "RESOURCE_CAPACITY_FULL" })?.titleKey, "coding.failure.room");
  assert.equal(words.explainFailure({ stop_category: "room-full" })?.titleKey, "coding.failure.room");
  assert.equal(words.explainFailure({ error_code: "RESOURCE_LIMIT_EXCEEDED", stop_category: "model-error" })?.titleKey, "coding.failure.too-large");
  assert.equal(words.explainFailure({ error_code: "AGENT_BUDGET_EXCEEDED", stop_category: "budget" })?.titleKey, "coding.failure.budget");
  assert.equal(words.explainFailure({ error_code: "AGENT_BUDGET_EXCEEDED", stop_category: "turn-limit" })?.titleKey, "coding.failure.turns");
  assert.equal(words.explainFailure({ error_code: "MODEL_NETWORK_FAILED", stop_category: "model-idle" })?.titleKey, "coding.failure.quiet");
  // A model call the provider failed reads from the platform's reason (the same as a single call), whatever the runtime's code.
  const reasons = [["unreachable", "network"], ["rate_limited", "rate-limit"], ["quota_exhausted", "quota"], ["provider_failed", "server"],
    ["key_rejected", "denied"], ["permission_denied", "permission"], ["request_refused", "provider"], ["timed_out", "timeout"],
    ["context_overflow", "context"], ["response_invalid", "response"], ["content_refused", "refused"], ["output_truncated", "truncated"]] as const;
  for (const [model_failure, kind] of reasons) {
    assert.equal(words.explainFailure({ error_code: "MODEL_HTTP_ERROR", stop_category: "model-failed", model_failure })?.titleKey, `coding.failure.${kind}`, model_failure);
  }
  assert.equal(words.explainFailure({ error_code: "MODEL_HTTP_ERROR", stop_category: "model-error" })?.titleKey, "coding.failure.provider");
  assert.equal(words.explainFailure({ error_code: "CREDENTIAL_EXPIRED", stop_category: "model-error" })?.titleKey, "coding.failure.credential");
  assert.equal(words.explainFailure({ error_code: "EFFECT_NOT_AUTHORIZED" })?.titleKey, "coding.failure.not-authorized");
  assert.equal(words.explainFailure({ stop_category: "time-limit" })?.titleKey, "coding.failure.timeout");
  assert.equal(words.explainFailure({ stop_category: "compaction-failed" })?.titleKey, "coding.failure.compaction");
  // A runtime code alone never stands in for the provider's reason: without `model_failure` a model code explains nothing.
  assert.equal(words.explainFailure({ error_code: "MODEL_RESPONSE_INVALID" }), null);
  assert.equal(words.explainFailure({}), null, "absent structured fields produce no guessed explanation");
  for (const locale of ["zh", "en", "ja"] as const) {
    const read = pageText(locale, "coding");
    assert.deepEqual(codingTimelineWords(read).explainFailure({ stop_category: "model-failed", model_failure: "request_refused" }), {
      titleKey: "coding.failure.provider",
      hintKey: "coding.failure.provider.hint",
      title: read("coding.failure.provider"),
      hint: read("coding.failure.provider.hint"),
    });
  }

  const full = "RESOURCE_CAPACITY_FULL: Publishing this resource would pass the total capacity limit.";
  const restore = installTextForTest({ locale: "en", packs: [pagePack("coding", "en")] });
  try {
    assert.match(words.toolHint("RESOURCE_CAPACITY_FULL"), /reached its concurrent task limit/, "the tool call says why in words");
    assert.equal(words.toolHint(full), "", "ordinary output beginning with the same code is left as written");
  } finally { restore(); }
  for (const other of ["RESOURCE_LIMIT_EXCEEDED: Publishing this resource would pass the total capacity limit.", "RESOURCE_LIMIT_EXCEEDED: A single resource may not exceed 1048576 bytes.", "RESOURCE_LIMIT_EXCEEDED: Only 64 staged resources may be open at once."]) {
    assert.equal(words.toolHint(other), "", other);
  }
});


test("a frozen catalog keeps its display title on language changes; the directories every round is given stay off the materials card", () => {
  const run = { frozen: { text_materials: [
    { material_id: "round-catalogue", title: "What this space has" },
    { material_id: "capabilities", title: "Capability directory" },
    { material_id: "methods.2", title: "Methods (2)" },
    { material_id: "knowledge-catalog", title: "Only a model-facing label" },
    { material_id: "page:actual@2", title: "Person’s own title" },
  ] }, activity: [] };
  for (const locale of ["zh", "en", "ja"] as const) {
    const words = pageText(locale, "coding");
    const card = withPageText(locale, ["coding"], () => buildRoundMaterialsHtml(run));
    assert.ok(card.includes(words("coding.material.knowledge-catalog")));
    assert.ok(card.includes("Person’s own title"));
    assert.ok(!card.includes("Only a model-facing label"));
    for (const key of ["space-overview", "capability-directory", "method-directory"]) assert.ok(!card.includes(words("coding.material." + key)), key);
    assert.deepEqual(withPageText(locale, ["coding"], () => materialLabels(run.frozen.text_materials).slice(0, 3)),
      ["space-overview", "capability-directory", "method-directory"].map(key => words("coding.material." + key)), "the run's details still name them, in the reader's language");
  }
});
