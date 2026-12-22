import { fencedMaterialText, joinMaterialText, MATERIALS_NOTICE } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { writeHistoryDigest } from "../plugins/native/coding/dist/history-digest.js";
import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { codingHistoryDigest, earlierWordsMaterial, EARLIER_WORDS_TITLE, historySummaryMaterial, summaryDigest, nextHistoryMode, roundRequest, roundTask, roundTaskText, saveRound, withRound, codingContinuation, HISTORY_DIGEST_MARKER, type CodingRunView,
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

test("长会话的摘要：逐轮写明要求、结论和改动文件，说清工具原文没有带入，本轮任务放在最后", () => {
  const digest = codingHistoryDigest([run(1), run(2, { phase: "failed", stop_reason: "模型请求超时" } as never)], "接着把 f2 改完");
  assert.ok(digest.startsWith(HISTORY_DIGEST_MARKER + "Host record-based account of the first 2 rounds"));
  assert.match(digest, /Raw tool output is not carried into this round: reread files when you need their contents/);
  assert.match(digest, /Round 1 \(completed\)\n- Request: 第 1 个问题\n- Conclusion: 第 1 个结论\n- Changed files: src\/f1\.ts/);
  assert.match(digest, /Round 2 \(failed\)[\s\S]*- Stop reason: 模型请求超时/);
  assert.ok(!digest.includes("line 12"), "tool output never travels in the digest");
  assert.ok(digest.endsWith("接着把 f2 改完"), "the round's own request comes last");
});

test("摘要有上限：最旧的轮次先缩成一行，再整体从略并写明轮数，最近三轮始终详细", () => {
  const long = "很长的结论。".repeat(1_000);
  const shortened = codingHistoryDigest(Array.from({ length: 60 }, (_, i) => run(i + 1, { answer: long })), "下一步");
  assert.ok(shortened.length <= 24_000 + 200, `digest stays bounded (${shortened.length})`);
  // Decision 91: a shortened round points at the person's words, whole in the material, never a cut of them.
  const oldest = shortened.split("\n\n").find(part => /^Round 1 \(completed\)/.test(part));
  assert.ok(oldest?.includes(EARLIER_WORDS_TITLE) && !oldest.includes("第 1 个问题"), "the oldest round points at its words instead of quoting part of them");
  const words = earlierWordsMaterial(Array.from({ length: 60 }, (_, i) => run(i + 1, { answer: long })))!;
  assert.equal(words.title, EARLIER_WORDS_TITLE);
  for (let n = 1; n <= 60; n++) assert.ok(words.text.includes(`第 ${n} 个问题`), `round ${n}'s request is in the material whole`);
  for (let n = 1; n <= 60; n++) assert.match(shortened, new RegExp(`Round ${n} \\(`), `round ${n} is still there while shortening is enough`);
  for (const n of [58, 59, 60]) assert.match(shortened, new RegExp(`Round ${n} \\(completed\\)\\n- Request:`), `round ${n} stays detailed`);
  assert.ok(shortened.endsWith("\n\n[Current turn task]\n下一步"));
  const omitted = codingHistoryDigest(Array.from({ length: 1_500 }, (_, i) => run(i + 1, { answer: long })), "下一步");
  assert.ok(omitted.length <= 24_000 + 200, `still bounded (${omitted.length})`);
  const shown = [...omitted.matchAll(/(?:^|\n\n)Round (\d+) \(/g)].map(match => Number(match[1]));
  const left = Math.min(...shown) - 1;
  assert.ok(left > 0, "rounds that no longer fit are left out whole");
  assert.ok(omitted.split("\n\n").some(part => part.includes(String(left)) && part.includes(EARLIER_WORDS_TITLE)), "they are counted and pointed at, never silently dropped");
  assert.deepEqual(shown, Array.from({ length: shown.length }, (_, i) => left + 1 + i), "the digest resumes right after the omitted rounds");
  assert.match(omitted, /Round 1500 \(completed\)\n- Request:/);
});

// Spec ai-input-receipts §20 (RCPT-101/102): which supplements are still in force comes from the runs' own input records.
test("RCPT-101/102 仍然有效的补充：读到或已放进上下文的才算，撤回、没读到、宿主说明和没有输入记录的不算；跨轮按最新状态", () => {
  const user = (id: string, text: string, state?: string) => ({ turn_id: id, kind: "user", text, at: null, ...(state ? { steer: { id, state } } : {}) });
  const first = run(1, { turns: [user("t", "第 1 个问题"), user("in-a", "第一条补充", "read"), user("in-b", "撤回的补充", "withdrawn"),
    user("in-c", "没读到的补充", "unread"), { turn_id: "n", kind: "notice", text: "宿主说明：计划已调整", at: null }, user("wrap", "材料包装"),
    { turn_id: "a", kind: "assistant", text: "好", at: null }] } as never);
  const second = run(2, { turns: [user("t2", "第 2 个问题"), user("in-c", "没读到的补充", "read"), user("in-d", "放进上下文的补充", "applied")] } as never);
  for (const digest of [codingHistoryDigest([first, second], "下一步"), summaryDigest([first, second], "模型的摘要", "下一步"), historySummaryMaterial([first, second])]) {
    const section = digest.slice(digest.indexOf("Standing supplements from the person"));
    assert.match(section, /^Standing supplements from the person \(verbatim, in send order; later supplements supersede earlier conflicts\):\n- Round 1 supplement \(input in-a\): "第一条补充"\n- Round 2 supplement \(input in-c\): "没读到的补充"\n- Round 2 supplement \(input in-d\): "放进上下文的补充"/);
    for (const left of ["撤回的补充", "宿主说明", "材料包装"]) assert.ok(!section.includes(left), `${left} is not a standing supplement`);
  }
  const material = earlierWordsMaterial([first, second])!.text;
  assert.ok(material.includes("第一条补充") && material.includes("放进上下文的补充"));
  assert.ok(!material.includes("撤回的补充"));
  assert.ok(!historySummaryMaterial([first, second]).includes("执行中用户补充："), "no second, trimmed list of supplements");
  assert.ok(!codingHistoryDigest([run(1)], "下一步").includes("Standing supplements from the person"), "no section without supplements");
});

test("决定 91：写摘要的模型读到全部原话；开新一轮的账目放不下时指向原话材料，放得下的照样整段引用", () => {
  const longAsk = "请把登录重试修好，细节如下。".repeat(300), runs = [run(1, { task: longAsk }), run(2, { task: "短要求" })];
  const pointer = (text: string) => text.split("\n").find(line => line.startsWith("- Request: ") && line.includes(EARLIER_WORDS_TITLE));
  const digest = codingHistoryDigest(runs, "下一步"), summary = historySummaryMaterial(runs);
  assert.ok(pointer(digest), "the account points at where the long request is whole");
  assert.ok(!digest.includes(longAsk.slice(0, 200)), "and quotes no piece of it");
  assert.ok(summary.includes(longAsk) && !pointer(summary), "the summary's writer reads it whole");
  for (const text of [digest, summary]) assert.match(text, /- Request: 短要求\n/, "a request that fits is quoted whole");
});

test("写摘要的模型读到上次摘要之后的每一轮和每条补充，长会话也不略去旧的", () => {
  const long = "结论".repeat(1_500), previous = "上次摘要".repeat(8_000);
  const supplement = (i: number) => `补充 ${i} ` + "很长".repeat(300);
  const carried: CodingRunView = { ...run(1), round: { request: "继续", origin_task: "继续", digest: { account: previous, by: "model", truncated: false, rounds: 9 } } };
  const runs = [run(0), carried, ...Array.from({ length: 60 }, (_, i) => run(i + 2, { answer: long, turns: [{ turn_id: `t-${i}`, kind: "user", text: "问题", at: null },
    { turn_id: `in-${i}`, kind: "user", text: supplement(i), at: null, steer: { id: `in-${i}`, state: "read" } }] } as never))];
  const material = historySummaryMaterial(runs);
  assert.ok(material.includes(previous), "the summary it builds on is whole");
  assert.deepEqual([...material.matchAll(/(?:^|\n\n)Round (\d+) \(/g)].map(match => Number(match[1])), Array.from({ length: 61 }, (_, i) => i + 2));
  for (let i = 0; i < 60; i++) assert.ok(material.includes(supplement(i)), `supplement ${i}`);
});

test("RCPT-101/102 补充太多放不下时，最早的让位并写明条数和输入，从不悄悄丢；轮次先缩", () => {
  const many = run(1, { turns: [{ turn_id: "t", kind: "user", text: "问题", at: null },
    ...Array.from({ length: 40 }, (_, i) => ({ turn_id: `in-${i}`, kind: "user", text: `补充 ${i} ` + "很长".repeat(300), at: null, steer: { id: `in-${i}`, state: "read" } }))] } as never);
  const digest = codingHistoryDigest([many], "下一步");
  const left = new RegExp(`\\n- (\\d+) [^\\n]*"${EARLIER_WORDS_TITLE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^\\n]*: inputs ([^\\n]+)`).exec(digest);
  assert.ok(left, "the cut is said, with where the words are whole");
  const count = Number(left[1]);
  assert.deepEqual(left[2]!.split(", "), Array.from({ length: count }, (_, i) => `in-${i}`), "named, oldest first");
  assert.match(digest, /Round 1 supplement \(input in-39\)/, "the latest stays");
  assert.ok(!digest.includes(`(input in-${count - 1}):`), "a cut entry is not also quoted");
  assert.match(digest, new RegExp(`\\(input in-${count}\\):`), "the next one is quoted");
});

test("摘要轮次和继续轮次互相嵌套时，原任务仍是用户说的那句", () => {
  // What the digest round was asked is its record's, kept when it started; the text is never searched for the heading.
  const digestRound: CodingRunView = { ...run(3, { task: codingHistoryDigest([run(1), run(2)], "修好 f3") }),
    round: { request: "修好 f3", origin_task: "修好 f3", digest: { account: "前两轮的记录", by: "records", truncated: false, rounds: 2 } } };
  assert.equal(roundTask(digestRound), "修好 f3");
  const inDigest = codingHistoryDigest([run(1), digestRound], "再看看");
  assert.equal((inDigest.match(new RegExp(HISTORY_DIGEST_MARKER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length, 1, "a digest never nests another digest");
  assert.match(inDigest, /Round 2 \(completed\)\n- Request: 修好 f3/);
  const stopped = { ...digestRound, phase: "stopped", frozen: { ...digestRound.frozen, role_id: "builder" } } as CodingRunView;
  assert.equal(codingContinuation({ number: 3, run: stopped }).intent, "execute");
  assert.deepEqual(roundTaskText(stopped), { text: "修好 f3" }, "the original request is resumed independently of its digest");
});

// 62-4B-1a: the round's record no longer counts the files named with @: they are picks of the round, drawn as the materials they are.
test("决定 90：一轮的原话、原任务和续轮来自开轮时的记录；没有记录的轮次按原文显示，不去拆标题", () => {
  const values = new Map<string, string>(), storage = { get: (key: string) => values.get(key) ?? null, set: (key: string, value: string) => { values.set(key, value); }, delete: (key: string) => values.delete(key) };
  const composed = run(4, { task: codingHistoryDigest([run(1)], "修好 f4") });
  saveRound(storage, composed.ref, { request: "修好 f4", origin_task: "修好登录", continues: { line: "第 3 轮没有完成" } });
  const read = withRound({ services: { storage } } as never, composed);
  assert.equal(roundRequest(read), "修好 f4");
  assert.equal(roundTask(read), "修好登录");
  const unrecorded = withRound({ services: { storage } } as never, run(5, { task: codingHistoryDigest([run(1)], "再看看"), original_input: undefined }));
  assert.equal(unrecorded.round, undefined);
  assert.equal(roundRequest(unrecorded), "", "a missing receipt cannot make a model transcript a personal request");
  const accepted = { ...unrecorded, original_input: { written_by: "person" as const, text: "再看看 @mine.ts" } };
  assert.equal(roundRequest(accepted), "再看看 @mine.ts");
});

test("何时整理：上一轮结束时上下文过八成，或本人要求；窗口未知时不猜", () => {
  assert.deepEqual(nextHistoryMode(undefined, true), { history: "session" }, "nothing to carry in a new session");
  assert.equal(nextHistoryMode(run(1), false).history, "session");
  const full = run(2, { usage: { tokens: { input: 0, output: 0 }, context: { tokens: 81_000, coverage: "reported" } } } as never);
  assert.deepEqual(nextHistoryMode(full, false), { history: "digest", reason: { code: "context-ratio", percent: 81 } });
  assert.deepEqual(nextHistoryMode(run(1), true), { history: "digest", reason: { code: "requested" } });
  const after = run(4, { frozen: { role_id: "reader", model_id: "m", text_materials: [], history: "digest", model_context: { window_tokens: 100_000, prompt_includes_cache: false } },
    usage: { tokens: { input: 0, output: 0 }, context: { tokens: 3_000, coverage: "reported" } } } as never);
  assert.equal(nextHistoryMode(after, false).history, "session", "decisions 70 and 84: one digest does not hold for good; when the history does not fit, the runtime refuses and the round starts from a digest");
  const unknown = run(3, { frozen: { role_id: "reader", model_id: "m", text_materials: [] }, usage: { tokens: { input: 0, output: 0 }, context: { tokens: 99_000, coverage: "reported" } } } as never);
  assert.equal(nextHistoryMode(unknown, false).history, "session", "without a recorded window the runtime's own refusal is the fallback");
  const compactionFailed = run(5, { phase: "failed", stop_category: "compaction-failed", stop_reason: "上下文整理失败，原上下文未被替换" } as never);
  assert.deepEqual(nextHistoryMode(compactionFailed, false), { history: "digest", reason: { code: "compaction-failed" } }, "replaying the same history would ask for the same compaction again");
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

test("digest delivery preserves notice positions in exact source quotes and the current task, excluding model quotes", async () => {
  const own = "📄 First task.\n\n", prior = joinMaterialText(own, fencedMaterialText({ source: "supplement", selection: "quoted material" }));
  const earlier = { ...run(1), round: { request: own, origin_task: own, model_origin: prior } };
  const current = joinMaterialText("🧭 Next task.\n\n", fencedMaterialText({ source: "continuation", phase: "stopped" }));
  const words = earlierWordsMaterial([earlier])!;
  assert.deepEqual(words.material_notice_offsets, [words.text.indexOf(own) + own.length]);
  for (const fail of [false, true]) {
    const summary = await writeHistoryDigest([earlier], current, async () => {
      if (fail) throw new Error("model unavailable");
      return { text: MATERIALS_NOTICE.body, truncated: false, usage: null };
    }, async () => {}, () => {});
    assert.equal(summary.source, fail ? "records" : "model");
    assert.ok(summary.account.includes(own) && !summary.account.includes("quoted material"), "visible history quotes the person, not the model envelope");
    assert.ok(summary.text.includes(prior.text) && summary.text.endsWith(current.text));
    assert.deepEqual(summary.material_notice_offsets, [summary.text.indexOf(own) + own.length, summary.text.lastIndexOf(MATERIALS_NOTICE.body)]);
    for (const at of summary.material_notice_offsets!) assert.equal(summary.text.slice(at).split("\n")[0], MATERIALS_NOTICE.body);
  }
});

test("The standing history carries long personal originals from app steers once and drops withdrawn or purely app input", () => {
  const tail = "补充原话".repeat(5_400) + "结束🌏", joined = "  看这个选择\n    只要原件  ";
  const app = (id: string, text: string, state: string, own?: string) => ({ turn_id: id, kind: "notice", text, at: null,
    steer: { id, source: "host", state, ...(own ? { original: { source: "person", text: own } } : {}) } });
  const earlier = run(1, { turns: [app("a", "pointer-only", "read", tail), app("b", "wrapped-material", "applied", joined),
    app("c", "not-for-history", "read"), app("d", "queued", "received", "未送达"), app("e", "applied", "read", "已被撤回")] } as never);
  const last = run(2, { turns: [app("e", "retracted", "withdrawn")] } as never);
  const words = earlierWordsMaterial([earlier, last])!;
  assert.equal(words.delivery, "on-demand");
  assert.equal(words.text.split(tail).length, 2);
  assert.ok(words.text.includes(joined));
  for (const excluded of ["pointer-only", "wrapped-material", "not-for-history", "未送达", "已被撤回"]) assert.ok(!words.text.includes(excluded));
  assert.ok(historySummaryMaterial([earlier, last]).includes(joined));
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
