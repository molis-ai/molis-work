import { visibleRun } from "../plugins/native/coding/dist/rounds.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { roundRequest, roundTask, saveRound, withRound,
  codingRunForDisplay, codingRunSummary, codingSessionUsage, summaryCache, summariesFingerprint, writeCheckCache } from "@molis-ai/molis-work-plugin-coding";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";

const run = (index: number, over: Partial<AgentRunView> & { task?: string; answer?: string } = {}) => ({
  ref: { session_id: "s", run_id: `r${index}` }, phase: "completed", started_at: "2026-09-25T00:00:00.000Z", ended_at: "2026-09-25T00:01:00.000Z",
  frozen: { role_id: "reader", model_id: "m", text_materials: [], model_context: { window_tokens: 100_000, prompt_includes_cache: false } },
  original_input: { written_by: "person", text: over.task ?? `第 ${index} 个问题` },
  turns: [{ turn_id: "u", kind: "user", text: over.task ?? `第 ${index} 个问题`, at: null }, { turn_id: "a", kind: "assistant", text: over.answer ?? `第 ${index} 个结论`, at: null }],
  activity: [
    { call_id: `read-${index}`, name: "read", target: "src/a.ts", state: "completed", summary: "", at: null, output: Array.from({ length: 300 }, (_, i) => `line ${i}`).join("\n") },
    { call_id: `edit-${index}`, name: "edit", activity_kind: "file-change", target: `src/f${index}.ts`, state: "completed", summary: "", at: null },
  ],
  command_outputs: [], usage: { tokens: { input: 1000, output: 100 }, context: { tokens: 40_000, coverage: "reported" } }, awaiting_input: [],
  ...over,
}) as unknown as AgentRunView;

// 62-4B-1a: the round's record no longer counts the files named with @: they are picks of the round, drawn as the materials they are.
test("决定 90：一轮的原话、原任务和续轮来自开轮时的记录；没有记录的轮次按原文显示，不去拆标题", () => {
  const values = new Map<string, string>(), storage = { get: (key: string) => values.get(key) ?? null, set: (key: string, value: string) => { values.set(key, value); }, delete: (key: string) => values.delete(key) };
  const composed = run(4, { task: "[Current turn task]\n修好 f4" });
  saveRound(storage, composed.ref, { request: "修好 f4", origin_task: "修好登录", continues: { line: "第 3 轮没有完成" } });
  const read = withRound({ services: { storage } } as never, composed);
  assert.equal(roundRequest(read), "修好 f4");
  assert.equal(roundTask(read), "修好登录");
  const unrecorded = withRound({ services: { storage } } as never, run(5, { task: "[Current turn task]\n再看看", original_input: undefined }));
  assert.equal(unrecorded.round, undefined);
  assert.equal(roundRequest(unrecorded), "", "a missing receipt cannot make a model transcript a personal request");
  const accepted = { ...unrecorded, original_input: { written_by: "person" as const, text: "再看看 @mine.ts" } };
  assert.equal(roundRequest(accepted), "再看看 @mine.ts");
  const goesOn = { ...accepted, frozen: { ...accepted.frozen, continued_from: { session_id: "s", run_id: "earlier" } } };
  const opens = (run: object) => visibleRun({ ...run as AgentRunView, turns: [{ turn_id: "t", kind: "user", text: "assembled", at: "", sequence: 0 }] }).turns[0]!.text;
  assert.deepEqual([opens(accepted), opens(goesOn), roundTask(goesOn)], ["再看看 @mine.ts", "", "再看看 @mine.ts"], "one that goes on by itself repeats nobody's words, and still knows what it is for");
});

test("发给页面的轮次：工具输出只带时间线会显示的行，并记下省略的行数；指纹只随内容变", () => {
  const original = run(1), shown = codingRunForDisplay(original);
  const read = shown.activity.find(item => item.name === "read")!;
  assert.equal(read.output!.split("\n").length, 24);
  assert.equal(read.output_hidden_lines, 276);
  assert.equal(original.activity[0]!.output!.split("\n").length, 300, "the run itself is not changed");
  assert.equal(codingRunForDisplay(run(1)).fingerprint, shown.fingerprint, "same content, same fingerprint");
  assert.notEqual(codingRunForDisplay(run(1, { phase: "failed" } as never)).fingerprint, shown.fingerprint);
});

test("会话用量合计：已知部分相加，用量不完整的轮次单独计数；费用未知时不写 0", () => {
  const total = codingSessionUsage([
    { tokens: { input: 1000, output: 10, cached_input: 200 } },
    { tokens: { input: 500, output: 5 }, unavailable_reason: "partial", coverage: { input: "partial", output: "reported", cached_input: "unknown" } },
  ] as never);
  assert.deepEqual(total, { rounds: 2, tokens: { input: 1500, output: 15, cached_input: 200 }, coverage: { input: "partial", output: "reported", cached_input: "partial" }, uncertain_rounds: 1 });
  assert.equal("cost_usd" in total, false);
  // 两轮之间的整理也是花掉的：算进合计，不算一轮。
  const compacted = codingSessionUsage([{ tokens: { input: 1000, output: 10 } }] as never, { calls: 2, tokens: { input: 300, output: 40 } });
  assert.deepEqual([compacted.rounds, compacted.tokens, compacted.compactions], [1, { input: 1300, output: 50 }, { calls: 2, tokens: { input: 300, output: 40 } }]);
});

test("较早轮次的摘要保留迟到用量，并共享同一时刻的读取", async () => {
  const cache = summaryCache();
  let reads = 0;
  const views: Record<string, AgentRunView> = { r1: run(1), r2: run(2, { phase: "running" } as never) };
  const load = async (ref: AgentRunView["ref"]) => { reads++; return views[ref.run_id]!; };
  const refs = [views.r1!.ref, views.r2!.ref];
  const first = await cache.read("s", refs, load);
  views.r1 = { ...views.r1!, usage: { ...views.r1!.usage, tokens: { input: 12, output: 9 } } };
  const [newer] = await Promise.all([cache.read("s", refs, load), cache.read("s", refs, load)]);
  assert.equal(reads, 4);
  assert.deepEqual(newer[0]!.usage.tokens, { input: 12, output: 9 });
  assert.equal(first[0]!.light, true);
  assert.equal(first[0]!.task, "第 1 个问题");
  assert.equal(summariesFingerprint(newer), summariesFingerprint(await cache.read("s", [refs[0]!], load).then(one => [...one, first[1]!])));
});

/** A half of a two-unit character whose other half is missing: what a cut in the middle of one leaves behind (as in tests/contextual-draft.test.ts). */
const LONE_HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

test("RAC-2430: the task summary sent to the page is cut between whole characters", () => {
  // The cut lands in the middle of 🙂 (two UTF-16 units) at unit 300 of "x"*299 + "🙂尾" without this: the page would draw the lone high
  // half as "�" before the ellipsis.
  const summary = codingRunSummary(run(1, { task: "x".repeat(299) + "🙂尾" }));
  assert.equal(summary.task, "x".repeat(299) + "…", "the half of 🙂 is dropped rather than left before the ellipsis");
  assert.equal(LONE_HALF.test(summary.task), false, "no half of a character in the task summary");
});

test("RAC-2430: the tool output sent to the page is cut between whole characters", () => {
  // The cut lands in the middle of 🙂 at unit 6000 of "y"*5999 + "🙂z"; the page draws what it is sent, so the lone high half is "�".
  const view = run(1), output = "y".repeat(5999) + "🙂z";
  const shown = codingRunForDisplay({ ...view, activity: view.activity.map((item, index) => index === 0 ? { ...item, output } : item) });
  assert.equal(shown.activity[0]!.output, "y".repeat(5999), "the shown output keeps 5999 whole characters and drops the half of 🙂");
  assert.equal(LONE_HALF.test(shown.activity[0]!.output ?? ""), false, "no half of a character in the shown output");
});

test("session totals distinguish a missing input from a reported or estimated zero", () => {
  for (const input of ["reported", "estimated", "unknown"] as const) {
    const usage = codingSessionUsage([{ tokens: { input: 0, output: 7 },
      coverage: { input, output: "reported", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" } }]);
    assert.deepEqual(usage.tokens, { input: 0, output: 7 });
    assert.equal(usage.coverage.input, input);
    assert.equal(usage.uncertain_rounds, input === "reported" ? 0 : 1);
  }
});

test("session totals reject non-finite or negative values and unknown cost placeholders", () => {
  const mixed = codingSessionUsage([
    {
      tokens: { input: Number.NaN, output: -3, cached_input: Number.POSITIVE_INFINITY },
      cost_usd: 0.5,
      coverage: { input: "reported", output: "reported", cached_input: "reported", cache_creation: "unknown", cost_usd: "unknown" },
    },
    { tokens: { input: 100, output: 20 }, cost_usd: 0.015 },
    { tokens: { input: 0, output: 0 }, cost_usd: 0.99, unavailable_reason: "unreported" },
    { tokens: { input: 50, output: 5 }, cost_usd: -1 },
  ]);
  assert.deepEqual(mixed.tokens, { input: 150, output: 25 });
  assert.deepEqual(mixed.coverage, { input: "partial", output: "partial", cached_input: "unknown" });
  assert.equal(mixed.cost_usd, 0.015);
  assert.equal(mixed.uncertain_rounds, 2);

  const placeholderOnly = codingSessionUsage([{
    tokens: { input: 10, output: 5 },
    cost_usd: 0.25,
    coverage: { input: "reported", output: "reported", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" },
  }]);
  assert.equal("cost_usd" in placeholderOnly, false);
  assert.equal(placeholderOnly.uncertain_rounds, 0);
});

test("P1-51: summaryCache isolates per-caller abort and revocation while coalescing concurrent reads", async () => {
  const cache = summaryCache();
  const r1 = run(1).ref;
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const abort1 = new AbortController();
  const abort2 = new AbortController();
  let caller1Loads = 0, caller2Loads = 0;

  const first = cache.read(
    "s",
    [r1],
    async () => {
      caller1Loads++;
      started.resolve();
      await release.promise;
      abort1.signal.throwIfAborted();
      return run(1);
    },
    { signal: abort1.signal },
  );
  await started.promise;

  // A revoked caller cannot piggyback on Caller 1's in-flight summary read.
  await assert.rejects(
    cache.read("s", [r1], async () => { caller2Loads++; return run(1); }, {
      assertCurrent: () => { throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
    }),
    { code: "actions.forbidden" },
  );
  assert.equal(caller2Loads, 0);

  let midRevoked = false;
  const revokedMidFlight = cache.read("s", [r1], async () => { caller2Loads++; return run(1); }, {
    beforeReturn: () => {
      if (midRevoked) throw new ActionError("actions.forbidden", "revoked mid-flight", { text_key: "" });
    },
  });
  const healthySecond = cache.read("s", [r1], async () => { caller2Loads++; return run(1); }, {
    signal: abort2.signal,
  });

  midRevoked = true;
  abort1.abort(Object.assign(new Error("caller 1 cancelled"), { name: "AbortError" }));
  release.resolve();

  await assert.rejects(first, { name: "AbortError" });
  await assert.rejects(revokedMidFlight, { code: "actions.forbidden" });
  const survived = await healthySecond;
  assert.equal(caller1Loads, 1);
  assert.equal(caller2Loads, 1, "healthy waiter retries under its own scope when leader aborted");
  assert.equal(survived[0]!.ref.run_id, "r1");
});

test("P1-51: writeCheckCache revalidates settled hits, rethrows abort/forbidden, and has no 30s negative cache", async () => {
  let clock = 1_000;
  const cache = writeCheckCache(() => clock);
  const runView = (id: string, writeId: string) => ({
    ref: { session_id: "s", run_id: id },
    command_outputs: [{ run_id: id, call_id: `${writeId}:diagnostics` }],
  });
  const passed = (call_id: string) => ({ call_id, checker: "tsc", version: 1, command: "tsc", exit_code: 0, timed_out: false, cancelled: false });

  // Populate settled entry for w1.
  let w1Loads = 0;
  const initial = await cache.attach("s", [runView("r1", "w1")], async (_runId, ids) => {
    w1Loads++;
    return ids.map(passed);
  });
  assert.equal(w1Loads, 1);
  assert.equal(initial[0]!.write_checks[0] && "exit_code" in initial[0]!.write_checks[0] ? initial[0]!.write_checks[0].exit_code : -1, 0);

  // Revoked caller hitting settled cache is refused with zero leak and zero reload.
  let w2Loads = 0;
  await assert.rejects(
    cache.attach("s", [runView("r1", "w1")], async () => { w2Loads++; return []; }, {
      assertCurrent: () => { throw new ActionError("actions.forbidden", "revoked", { text_key: "" }); },
    }),
    { code: "actions.forbidden" },
  );
  assert.equal(w2Loads, 0);

  // AbortError and actions.forbidden are rethrown and never negative-cached.
  await assert.rejects(
    cache.attach("s", [runView("r1", "w2")], async () => {
      throw Object.assign(new Error("aborted"), { name: "AbortError" });
    }),
    { name: "AbortError" },
  );
  await assert.rejects(
    cache.attach("s", [runView("r1", "w2")], async () => {
      throw new ActionError("actions.forbidden", "denied", { text_key: "" });
    }),
    { code: "actions.forbidden" },
  );

  // Healthy Caller 3 retries immediately (t = clock, zero 30s negative cache wait) and succeeds.
  let w3Loads = 0;
  const recovered = await cache.attach("s", [runView("r1", "w2")], async (_runId, ids) => {
    w3Loads++;
    return ids.map(passed);
  });
  assert.equal(w3Loads, 1);
  assert.equal(recovered[0]!.write_checks[0] && "exit_code" in recovered[0]!.write_checks[0] ? recovered[0]!.write_checks[0].exit_code : -1, 0);

  // Transient non-cancel error returns unreadable for this call only, not negative-cached.
  const transient = await cache.attach("s", [runView("r1", "w3")], async () => {
    throw new Error("temporary read failure");
  });
  assert.deepEqual(transient[0]!.write_checks, [{ call_id: "w3", unreadable: true }]);
  let w4Loads = 0;
  const afterTransient = await cache.attach("s", [runView("r1", "w3")], async (_runId, ids) => {
    w4Loads++;
    return ids.map(passed);
  });
  assert.equal(w4Loads, 1);
  assert.equal(afterTransient[0]!.write_checks[0] && "exit_code" in afterTransient[0]!.write_checks[0] ? afterTransient[0]!.write_checks[0].exit_code : -1, 0);

  // Concurrent leader abort leaves healthy peer succeeding.
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const leaderAbort = new AbortController();
  let peerLoads = 0;
  const leaderPromise = cache.attach("s", [runView("r1", "w4")], async () => {
    started.resolve();
    await release.promise;
    leaderAbort.signal.throwIfAborted();
    return [passed("w4")];
  }, { signal: leaderAbort.signal });
  await started.promise;
  const peerPromise = cache.attach("s", [runView("r1", "w4")], async (_runId, ids) => {
    peerLoads++;
    return ids.map(passed);
  }, { signal: new AbortController().signal });
  leaderAbort.abort(Object.assign(new Error("leader cancelled"), { name: "AbortError" }));
  release.resolve();
  await assert.rejects(leaderPromise, { name: "AbortError" });
  const peerResult = await peerPromise;
  assert.equal(peerLoads, 1);
  assert.equal(peerResult[0]!.write_checks[0] && "exit_code" in peerResult[0]!.write_checks[0] ? peerResult[0]!.write_checks[0].exit_code : -1, 0);
});
