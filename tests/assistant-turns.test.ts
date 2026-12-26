import "./fixtures/host-provisions-source.js";
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRunView, AgentTurnView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { applyRunEvent, emptyPrologueStreamState } from "@molis-ai/molis-work-service-agent-host/testing";
import { UI_TEXT_UNAVAILABLE } from "@molis-ai/molis-work-plugin-sdk/ui";
import { compactionActivityWords, presentActivity, roundDiagnostics, spokenTurns } from "../apps/local-host/src/assistant/assistant-present.js";
import { runDevelopmentText, runWithLocale, textScope } from "@molis-ai/molis-work-host-base";
import { drawRound } from "./fixtures/coding-round.js";
import { createCodingExecutionReport } from "../plugins/native/coding/src/report.js";
import { pageTextForPacks, shippedPagePack, withPagePacks } from "./fixtures/page-text-packs.js";

const turn = (kind: AgentTurnView["kind"], text: string): AgentTurnView => ({ kind, text, turn_id: crypto.randomUUID(), at: null });

test("CUI-16: history metadata inside a verbatim reply, including a whole message, belongs to its author", () => {
  const turns = [
    turn("user", "[retained assistant run:x] 用户自己这样写也照样保留"),
    turn("assistant", "[retained assistant run:k-9unce]\n我先把两个能力的准确标识查一下。"),
    turn("assistant", "[retained assistant run:k-9unce]"),
    turn("assistant", " [historical assistant run:a1] [retained assistant]\n两个按钮已经准备好。"),
    turn("assistant", "正文里提到 [retained assistant] 不算开头，照样保留。"),
    turn("assistant", "[retained earnings] 今年的留存收益"),
    turn("assistant", "[historical data]\n2025 年每月到访"),
    turn("assistant", "[retained assistant](https://example.org/reference)"),
    turn("assistant", "[historical assistant run:example] is a protocol example."),
    turn("assistant", "[retained assistant run:demo]\n[historical data]\n2025 年每月到访"),
  ];
  const originals = structuredClone(turns);
  assert.deepEqual(spokenTurns(turns, turns[0]!.text), originals);
  assert.deepEqual(turns, originals);
});

test("CUI-16: the conversation's own empty mark that a part came back is never shown, whatever opened the round; another session's update is", () => {
  const envelope = turn("user", "event envelope");
  const self = { ...turn("notice", ""), self_update: true as const, notice: "peer-update" as const };
  const other = { ...turn("notice", ""), notice: "peer-update" as const };
  const report = { ...turn("notice", "已核对一份"), report_for: "a" };
  const reply = turn("assistant", "[retained assistant]");
  const turns = [envelope, self, other, report, reply];
  const originals = structuredClone(turns);
  const opening = "收到子任务的更新";
  assert.deepEqual(spokenTurns(turns, opening),
    [{ ...envelope, text: opening }, other, report, reply]);
  assert.deepEqual(spokenTurns(turns, envelope.text), [envelope, other, report, reply]);
  assert.deepEqual(turns, originals);
});

// Decision 97: a recovered round and held-back history are Host notices with facts; the Assistant words them when it draws the turn,
// so it keeps them, while the repeat and reminder notices it does not word yet stay out.
test("the Assistant keeps the Host's recovery and held-back history notices, and still leaves out notices it does not word", () => {
  const recovered: AgentTurnView = { ...turn("notice", ""), notice: "recovered", recovered: { operations: [{ summary: "edit a.ts", outcome: "unknown" }] } };
  const history: AgentTurnView = { ...turn("notice", ""), notice: "history-omitted", history: { omitted: 2 } };
  const repeat: AgentTurnView = { ...turn("notice", ""), notice: "repeat", repeat: { kind: "repeated-calls", count: 3 } };
  const opening = turn("user", "task");
  assert.deepEqual(spokenTurns([opening, recovered, repeat, history], opening.text), [opening, recovered, history]);
});

// Decision 97: background runs emit compaction events without a request locale (`textScope().locale === null`).
// The run view must store structured facts (never "…" or a frozen locale) and render in zh/en/ja at presentation time.
test("compaction events recorded with locale === null store structured facts and localize across zh, en, and ja", () => {
  const state = emptyPrologueStreamState();
  runDevelopmentText(null, () => {
    assert.equal(textScope().locale, null);
    applyRunEvent(state, { type: "compaction-started" }, "2026-12-19T00:00:01Z");
    applyRunEvent(state, { type: "compacted", replaced: 5 }, "2026-12-19T00:00:02Z");
    applyRunEvent(state, { type: "compaction-started" }, "2026-12-19T00:00:03Z");
    applyRunEvent(state, { type: "compacted" }, "2026-12-19T00:00:04Z");
    applyRunEvent(state, { type: "compaction-started" }, "2026-12-19T00:00:05Z");
    applyRunEvent(state, { type: "compaction-skipped" }, "2026-12-19T00:00:06Z");
    applyRunEvent(state, { type: "compaction-started" }, "2026-12-19T00:00:07Z");
    applyRunEvent(state, { type: "compaction-cancelled" }, "2026-12-19T00:00:08Z");
    applyRunEvent(state, { type: "compaction-started" }, "2026-12-19T00:00:09Z");
    applyRunEvent(state, { type: "compaction-failed" }, "2026-12-19T00:00:10Z");
    applyRunEvent(state, { type: "compaction-started" }, "2026-12-19T00:00:11Z");
  });

  // Zero UI_TEXT_UNAVAILABLE ("…") or bare numbers frozen into stored activity fields.
  assert.equal(state.activity.length, 6);
  for (const item of state.activity) {
    assert.equal(item.name, "compaction");
    assert.equal(item.target, "");
    assert.equal(item.summary, "");
    assert.equal(item.output, undefined);
    assert.ok(!JSON.stringify(item).includes(UI_TEXT_UNAVAILABLE));
  }
  assert.deepEqual(state.activity.map(item => [item.state, item.compaction]), [
    ["completed", { outcome: "updated", replaced: 5 }],
    ["completed", { outcome: "updated" }],
    ["completed", { outcome: "skipped" }],
    ["failed", { outcome: "cancelled" }],
    ["failed", { outcome: "failed" }],
    ["started", { outcome: "started" }],
  ]);

  const frozenActivity = Object.freeze(state.activity.map(item => Object.freeze({ ...item, compaction: item.compaction && Object.freeze({ ...item.compaction }) })));
  const runView = {
    ref: { session_id: "s1", run_id: "r1" },
    phase: "completed",
    frozen: { role_id: "assistant", execution: "operate", model_id: "m", prompts: [], skills: [], mcp_tools: [], host_tools: [], text_materials: [], budget: null },
    turns: [],
    activity: [...frozenActivity],
    usage: { tokens: { input: 0, output: 0 } },
    awaiting_input: [],
    started_at: "2026-12-19T00:00:00Z",
    ended_at: "2026-12-19T00:00:12Z",
  } as AgentRunView;
  const storedWork: Parameters<typeof roundDiagnostics>[0] = { work_id: "w1", title: "Work", session_id: "s1", scope: { kind: "project", project_id: "p1" } };
  const storedRound: Parameters<typeof roundDiagnostics>[1] = { run_id: "r1", started_at: "2026-12-19T00:00:00Z", materials: [] };

  // Assistant presentation & diagnostics localize dynamically across zh -> en -> ja from the exact same frozen activity.
  for (const locale of ["zh", "en", "ja"] as const) {
    const read = pageTextForPacks(locale, [shippedPagePack("workbench", locale)]);
    const targetWord = read("common.agent.compaction.target");
    assert.ok(targetWord && targetWord !== UI_TEXT_UNAVAILABLE, locale);
    runWithLocale(locale, () => {
      const presented = presentActivity(frozenActivity);
      assert.equal(presented.length, 6, locale);
      assert.ok(presented.every(item => item.verb === "compact" && item.target === targetWord), locale);
      assert.equal(presented[0]?.detail, undefined, locale);
      assert.equal(presented[3]?.detail, read("common.agent.compaction.cancelled"), locale);
      assert.equal(presented[4]?.detail, read("common.agent.compaction.failed"), locale);

      const words = frozenActivity.map(item => compactionActivityWords(item));
      assert.deepEqual(words.map(entry => [entry?.target, entry?.summary, entry?.output]), [
        [targetWord, read("common.agent.compaction.replaced", { count: 5 }), read("common.agent.compaction.replaced", { count: 5 })],
        [targetWord, read("common.agent.compaction.updated"), read("common.agent.compaction.updated")],
        [targetWord, read("common.agent.compaction.skipped"), read("common.agent.compaction.skipped")],
        [targetWord, read("common.agent.compaction.cancelled"), read("common.agent.compaction.cancelled")],
        [targetWord, read("common.agent.compaction.failed"), read("common.agent.compaction.failed")],
        [targetWord, read("common.agent.compaction.started"), read("common.agent.compaction.working")],
      ], locale);

      const diag = roundDiagnostics(storedWork, storedRound, runView);
      assert.deepEqual(diag.failures.map(f => [f.tool, f.target, f.summary, f.detail]), [
        ["compaction", targetWord, read("common.agent.compaction.cancelled"), read("common.agent.compaction.cancelled")],
        ["compaction", targetWord, read("common.agent.compaction.failed"), read("common.agent.compaction.failed")],
      ], locale);
    });
  }

  // Coding's line, steps and report say the exact same frozen activity in the language on show.
  for (const locale of ["zh", "en", "ja"] as const) {
    const packs = ["workbench", "coding"].map(owner => shippedPagePack(owner, locale)), read = pageTextForPacks(locale, packs), targetWord = read("common.agent.compaction.target");
    const run = { ...runView, activity: [...frozenActivity] }, live = drawRound({ ...run, phase: "compacting", activity: [frozenActivity.at(-1)!] } as never, {}, locale), over = drawRound(run as never, {}, locale);
    assert.equal(live.now, read("coding.call.compact.doing"), locale);
    const outputs = [...over.process.matchAll(/<pre class="mw-process__tail coding-step-output"[^>]*>([^<]*)<\/pre>/g)].map(match => match[1]);
    for (const [word, values] of [["replaced", { count: 5 }], ["updated"], ["skipped"]] as const) assert.ok(outputs.includes(read(`common.agent.compaction.${word}`, values)), `${locale} ${word}`);
    assert.ok(over.process.includes(read("common.agent.compaction.failed")), `${locale} failed`);
    assert.ok(!(over.process + over.after + live.process).includes(UI_TEXT_UNAVAILABLE), locale);
    withPagePacks(locale, packs, () => {
      const report = createCodingExecutionReport({ session_id: "s1", runtime_id: "prologue", title: "Session", run, commands: [] });
      assert.ok(report.body_markdown.includes(`compaction · ${targetWord} ·`), locale);
      assert.ok(!report.body_markdown.includes(`compaction · ${UI_TEXT_UNAVAILABLE}`), locale);
    });
  }
});
