import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AssistantService, AssistantStore, startOfToday } from "@molis-ai/molis-work-app-local-host/testing";
import { agentUsageFieldCoverage, combineAgentUsageCoverage, type AgentRunView, type AgentUsageCoverage } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AssistantTokenUsage } from "@molis-ai/molis-work-contracts/services/assistant";
import { stopInWords } from "../horizontal/assistant/dist/assistant-service.js";
import { CALL_USE, callUsage } from "../horizontal/assistant/dist/assistant-usage-ledger.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { pageText } from "./fixtures/page-text.js";
import { browserModule } from "./fixtures/workbench-browser-module.js";

test("runtime stop reasons keep their distinct next steps in each page language", () => {
  // A model call the provider failed reads the same words in a round as in a single call; other stops read their category's words.
  const model = [["unreachable", "common.error.model-network"], ["key_rejected", "common.error.model-auth"],
    ["permission_denied", "common.error.model-permission"], ["quota_exhausted", "common.error.model-quota"], ["rate_limited", "common.error.model-rate-limit"],
    ["provider_failed", "common.error.model-unavailable"], ["context_overflow", "common.error.model-context-overflow"],
    ["content_refused", "common.error.model-refused"], ["output_truncated", "common.error.model-output-truncated"]] as const;
  const stops = [["outcome-unknown", "outcome-unknown"], ["path-protected", "path-protected"], ["storage-unavailable", "storage-unavailable"],
    ["interrupted", "interrupted"], ["compaction-failed", "compaction-failed"], ["budget", "turn-budget"], ["guardrail", "guardrail"],
    ["question-unreadable", "question-unreadable"], ["supplement-unavailable", "supplement-unavailable"], ["no-progress", "no-progress"]] as const;
  for (const locale of ["zh", "en", "ja"] as const) {
    const text = pageText(locale);
    inAssistantPage(locale, () => {
      for (const [model_failure, key] of model) assert.equal(stopInWords({ stop_category: "model-failed", model_failure }), text(key), model_failure);
      for (const [stop_category, key] of stops) assert.equal(stopInWords({ stop_category }), text("workbench.assistant-stop." + key), stop_category);
      assert.equal(stopInWords({ stop_category: "turn-limit" }, 17), text("workbench.assistant-stop.turn-limit", { count: 17 }));
      // Without a category nothing is read from the reason: the generic sentence, never the runtime's words.
      assert.equal(stopInWords({}), text("common.error.internal"));
      assert.equal(stopInWords({ stop_category: "outcome-unknown", phase: "failed" }), text("workbench.assistant-stop.outcome-checked"), "over, nothing of it is unknown any more: nobody is told to check");
      assert.notEqual(stopInWords({ stop_category: "outcome-unknown" }), stopInWords({ stop_category: "model-failed", model_failure: "timed_out" }));
    });
  }
});

test("usage counts finished Assistant receipts by local end date and by delegating work", async t => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const actor = "web-user", priorDay = "2026-12-10T07:59:00.000Z", today = "2026-12-10T08:01:00.000Z";
  const receipts = new Map<string, Pick<AgentRunView, "phase"> & Partial<Pick<AgentRunView, "usage" | "ended_at">>>();
  const host = { adapter: () => ({ read: async ({ run_id }: { run_id: string }) => receipts.has(run_id) ? { frozen: {}, ...receipts.get(run_id) as object } : undefined }) };
  const service = new AssistantService(store, { personalSpace, host: async () => host as never,
    authority: async () => { throw new Error("usage is a read"); }, timeZone: "America/Los_Angeles" }, actor, () => new Date(today));
  t.after(() => { service.continuations.close(); store.close(); });
  const parent = store.create({ actor_id: actor, title: "总稿", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const root = store.update(actor, parent.work_id, null, { taskboard_id: "graph", session_id: "parent" });
  const part = store.create({ actor_id: actor, title: "核对", scope: root.scope.project_id, project_ref: root.project_ref, origin: null,
    delegated_by: { taskboard_id: "graph", node_id: "fact-check", title: root.title, acceptance: "核对出处" } });
  const child = store.update(actor, part.work_id, null, { session_id: "child", archived: true });
  const other = store.create({ actor_id: actor, title: "另件", scope: root.scope.project_id, project_ref: root.project_ref, origin: null });
  store.update(actor, other.work_id, null, { session_id: "other" });
  // Newer unrelated work must not hide this parent's older delegated receipts.
  for (let index = 0; index < 512; index++) store.create({ actor_id: actor, title: String(index), scope: root.scope.project_id, project_ref: root.project_ref, origin: null });
  const coverage = { input: "reported", output: "reported", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" } as const;
  const reported = { tokens: { input: 120, output: 0 }, coverage };
  const independent = { tokens: { input: 73, output: 9 }, coverage };
  const partial = { tokens: { input: 17, output: 5, cached_input: 9 }, coverage: { ...coverage, input: "partial" as const, cached_input: "reported" as const } };
  function round(workId: string, run_id: string, receipt: Pick<AgentRunView, "phase"> & Partial<Pick<AgentRunView, "usage" | "ended_at">>, executor?: "plugin") {
    store.addRound(workId, { run_id, text: run_id, materials: [], context: null, started_at: priorDay, executor });
    receipts.set(run_id, receipt);
  }
  round(root.work_id, "yesterday", { phase: "completed", ended_at: priorDay, usage: reported });
  round(root.work_id, "crossed-midnight", { phase: "completed", ended_at: today, usage: reported });
  round(child.work_id, "partial", { phase: "completed", ended_at: today, usage: partial });
  round(child.work_id, "unknown", { phase: "completed", ended_at: today, usage: { tokens: { input: 0, output: 0 }, coverage: { ...coverage, input: "unknown", output: "unknown" } } });
  round(child.work_id, "missing-usage", { phase: "completed", ended_at: today });
  round(other.work_id, "independent", { phase: "completed", ended_at: today, usage: independent });
  round(root.work_id, "plugin", { phase: "completed", ended_at: today, usage: reported }, "plugin");
  round(root.work_id, "running", { phase: "running", usage: reported });

  const incomplete = ["partial", "unknown", "missing-usage"];
  const day = await service.usage.today();
  assert.deepEqual(day, { input: reported.tokens.input + independent.tokens.input + partial.tokens.input, output: independent.tokens.output + partial.tokens.output, cached_input: partial.tokens.cached_input,
    coverage: { input: "partial", output: "partial", cached_input: "partial" },
    rounds: ["crossed-midnight", "independent", ...incomplete].length, unreported_rounds: incomplete.length });
  const stored = (run: string) => db.prepare("SELECT input, output FROM assistant_usage WHERE run_id=?").get(run);
  assert.equal(stored("unknown")?.input, null);
  assert.equal(stored("missing-usage")?.output, null);
  assert.equal(stored("crossed-midnight")?.output, reported.tokens.output);
  assert.equal(stored("partial")?.input, partial.tokens.input);
  assert.equal(stored("running"), undefined);
  assert.equal(stored("plugin"), undefined);

  const family = await service.usage.forWork(root);
  const single = await service.usage.forWork(other);
  assert.equal(single.tokens, independent.tokens.input + independent.tokens.output);
  assert.equal(family.tokens, reported.tokens.input * 2 + partial.tokens.input + partial.tokens.output);
  assert.equal(family.rounds, ["yesterday", "crossed-midnight", ...incomplete].length);
  assert.equal(family.unreported_rounds, incomplete.length);
  assert.deepEqual(await service.usage.forWork(child), family);
  assert.deepEqual(await service.usage.today(), day);
});

test("usage keeps estimates, explicit zero and absent fields distinct after reopening SQLite", async t => {
  const dir = await mkdtemp(join(tmpdir(), "assistant-usage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "usage.sqlite"), actor = "person", ended_at = "2026-12-12T12:00:00.000Z";
  const store = new AssistantStore(new DatabaseSync(file));
  for (const source of ["reported", "estimated", "unknown"] as const) {
    store.usage.record(actor, { run_id: source, work_id: source, ended_at, input: 42, output: 8, cached_input: 0,
      coverage: { input: source, output: source, cached_input: source === "reported" ? "reported" : "unknown" } });
  }
  store.close();
  const reopened = new AssistantStore(new DatabaseSync(file));
  t.after(() => reopened.close());
  for (const source of ["reported", "estimated"] as const) {
    const work = reopened.usage.of(actor, [source]);
    assert.equal(work.input + work.output, 50);
    assert.deepEqual(work.coverage, { input: source, output: source, cached_input: source === "reported" ? "reported" : "unknown" });
  }
  const day = reopened.usage.since(actor, ended_at);
  assert.equal(day.input + day.output, 100);
  assert.equal(day.unreported_rounds, 1);
  assert.deepEqual(day.coverage, { input: "partial-estimated", output: "partial-estimated", cached_input: "partial" });
});

test("120-4 what a model call outside any round used is in the day's and the conversation's totals, and is no round of either", t => {
  const store = new AssistantStore(new DatabaseSync(":memory:")), actor = "person", ended_at = "2026-12-12T12:00:00.000Z";
  t.after(() => store.close());
  const told = (tokens: number | undefined, source: "reported" | "estimated" = "reported") => ({ source: tokens === undefined ? "unknown" as const : source, tokens });
  store.usage.record(actor, { run_id: "round", work_id: "w", ended_at, input: 10, output: 1, cached_input: 0, coverage: { input: "reported", output: "reported", cached_input: "reported" } });
  // Two requests of one call; the second does not say what came out of the provider's cache.
  const used = callUsage([{ input: told(100), output: told(2), cacheRead: told(40), promptIncludesCache: true }, { input: told(30), output: told(3, "estimated"), cacheRead: told(undefined), promptIncludesCache: true }]);
  assert.deepEqual(used, { input: 130, output: 5, cached_input: 40, coverage: { input: "reported", output: "estimated", cached_input: "partial" }, fresh: 90 });
  store.usage.record(actor, { run_id: `${CALL_USE}one`, work_id: "w", ended_at, ...used });
  // One the provider told nothing of leaves no round unreported.
  store.usage.record(actor, { run_id: `${CALL_USE}two`, work_id: "w", ended_at, ...callUsage([]) });
  for (const totals of [store.usage.of(actor, ["w"]), store.usage.since(actor, ended_at)])
    assert.deepEqual([totals.input, totals.output, totals.cached_input, totals.rounds, totals.unreported_rounds], [140, 6, 40, 1, 0]);
});

test("usage ledger follows shared field provenance when coverage is omitted and matches combineAgentUsageCoverage on every pair", async t => {
  const db = new DatabaseSync(":memory:"), store = new AssistantStore(db);
  const actor = "web-user", ended_at = "2026-12-12T12:00:00.000Z";
  const receipts = new Map<string, Pick<AgentRunView, "phase"> & Partial<Pick<AgentRunView, "usage" | "ended_at">>>();
  const host = { adapter: () => ({ read: async ({ run_id }: { run_id: string }) => receipts.has(run_id) ? { frozen: {}, ...receipts.get(run_id) as object } : undefined }) };
  const service = new AssistantService(store, { personalSpace, host: async () => host as never,
    authority: async () => { throw new Error("usage is a read"); }, timeZone: "UTC" }, actor, () => new Date(ended_at));
  t.after(() => { service.continuations.close(); store.close(); });

  const work = store.create({ actor_id: actor, title: "兼容运行时", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const active = store.update(actor, work.work_id, null, { session_id: "s-compat" });
  const add = (run_id: string, usage: AgentRunView["usage"]) => {
    store.addRound(active.work_id, { run_id, text: run_id, materials: [], context: null, started_at: ended_at });
    receipts.set(run_id, { phase: "completed", ended_at, usage });
  };
  // Omitted coverage with no unavailable_reason is a reported total; omitted coverage with unavailable_reason stays unknown; non-finite/negative values stay unknown.
  add("plain-reported", { tokens: { input: 191, output: 30 } });
  add("unreported-placeholder", { tokens: { input: 0, output: 0 }, unavailable_reason: "unreported" });
  add("corrupt-numbers", {
    tokens: { input: Number.NaN, output: -5, cached_input: Number.POSITIVE_INFINITY },
    coverage: { input: "reported", output: "reported", cached_input: "reported", cache_creation: "unknown", cost_usd: "unknown" },
  });

  const totals = await service.usage.forWork(active);
  assert.deepEqual(totals, {
    input: 191, output: 30, cached_input: 0, tokens: 221, rounds: 3, unreported_rounds: 2,
    coverage: { input: "partial", output: "partial", cached_input: "unknown" },
  });
  const stored = (run: string) => ({ ...db.prepare("SELECT input, output, cached, input_source, output_source, cached_source FROM assistant_usage WHERE run_id=?").get(run) });
  assert.deepEqual(stored("plain-reported"), { input: 191, output: 30, cached: null, input_source: "reported", output_source: "reported", cached_source: "unknown" });
  assert.deepEqual(stored("unreported-placeholder"), { input: null, output: null, cached: null, input_source: "unknown", output_source: "unknown", cached_source: "unknown" });
  assert.deepEqual(stored("corrupt-numbers"), { input: null, output: null, cached: null, input_source: "unknown", output_source: "unknown", cached_source: "unknown" });

  // SQLite TOTALS CASE agrees 1:1 with combineAgentUsageCoverage across empty, singletons, and all pairs.
  const states: readonly AgentUsageCoverage[] = ["unknown", "reported", "estimated", "partial", "partial-estimated"];
  assert.equal(store.usage.of(actor, ["empty-work"]).coverage.input, combineAgentUsageCoverage([]));
  let seq = 0;
  for (const first of states) {
    const singleId = `single-${seq++}`;
    store.usage.record(actor, { work_id: singleId, run_id: singleId, ended_at, input: 10, output: 10, cached_input: 0,
      coverage: { input: first, output: "reported", cached_input: "unknown" } });
    assert.equal(store.usage.of(actor, [singleId]).coverage.input, combineAgentUsageCoverage([first]), first);
    for (const second of states) {
      const pairId = `pair-${seq++}`;
      store.usage.record(actor, { work_id: pairId, run_id: `${pairId}-a`, ended_at, input: 10, output: 10, cached_input: 0,
        coverage: { input: first, output: "reported", cached_input: "unknown" } });
      store.usage.record(actor, { work_id: pairId, run_id: `${pairId}-b`, ended_at, input: 20, output: 20, cached_input: 0,
        coverage: { input: second, output: "reported", cached_input: "unknown" } });
      assert.equal(store.usage.of(actor, [pairId]).coverage.input, combineAgentUsageCoverage([first, second]), `${first}+${second}`);
    }
  }

  // agentUsageFieldCoverage normalizes omitted provenance, invalid numbers, and explicit coverage fields.
  assert.equal(agentUsageFieldCoverage(undefined, "input"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: 10, output: 2 } }, "input"), "reported");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: 10, output: 2 } }, "cached_input"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: 10, output: 2 }, cost_usd: 0.01 }, "cost_usd"), "reported");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: 0, output: 0 }, unavailable_reason: "unreported" }, "input"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: Number.NaN, output: -1 }, cost_usd: Number.POSITIVE_INFINITY }, "input"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: Number.NaN, output: -1 }, cost_usd: Number.POSITIVE_INFINITY }, "output"), "unknown");
  assert.equal(agentUsageFieldCoverage({ tokens: { input: Number.NaN, output: -1 }, cost_usd: Number.POSITIVE_INFINITY }, "cost_usd"), "unknown");
  assert.equal(agentUsageFieldCoverage({
    tokens: { input: 42, output: 0 },
    cost_usd: 0.25,
    coverage: { input: "partial", output: "reported", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" },
    unavailable_reason: "interrupted",
  }, "input"), "partial");
  assert.equal(agentUsageFieldCoverage({
    tokens: { input: 42, output: 0 },
    cost_usd: 0.25,
    coverage: { input: "partial", output: "reported", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" },
    unavailable_reason: "interrupted",
  }, "cost_usd"), "unknown");
});

// BL-assistant-usage-dst-midnight: today's usage starts at local midnight, whose UTC offset can differ from the offset at the
// query instant on a DST-change day.
test("BL-assistant-usage-dst-midnight local midnight keeps the right offset on both sides of a DST change", () => {
  assert.equal(startOfToday(new Date("2026-11-01T20:00:00Z"), "America/Los_Angeles"), "2026-11-01T07:00:00.000Z",
    "Nov 1 is still PDT at midnight (UTC-7), even though the query is after the fall-back");
  assert.equal(startOfToday(new Date("2026-03-08T19:00:00Z"), "America/Los_Angeles"), "2026-03-08T08:00:00.000Z",
    "Mar 8 midnight is PST (UTC-8), even though the query is after the spring-forward");
  assert.equal(startOfToday(new Date("2026-04-24T10:00:00Z"), "Africa/Cairo"), "2026-04-23T22:00:00.000Z");
  assert.equal(startOfToday(new Date("2026-11-13T12:00:00Z"), "Asia/Shanghai"), "2026-11-12T16:00:00.000Z");
});

// R2: the rounds a day's usage is settled from are every round started since the day began, however many there are.
test("rounds since a time are all the person's rounds started since then, however many, and only those", () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const since = "2026-11-13T00:00:00.000Z";
  const mine = store.create({ actor_id: "web-user", title: "today", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const theirs = store.create({ actor_id: "someone-else", title: "theirs", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
  const today = Array.from({ length: 1200 }, (_, index) => `today-${index}`);
  today.forEach((run_id, index) => store.addRound(mine.work_id, { run_id, text: "go", materials: [], context: null,
    started_at: new Date(Date.parse(since) + index * 1000).toISOString() }));
  store.addRound(mine.work_id, { run_id: "yesterday", text: "go", materials: [], context: null, started_at: "2026-11-12T23:59:59.999Z" });
  store.addRound(theirs.work_id, { run_id: "theirs", text: "go", materials: [], context: null, started_at: since });

  const rounds = store.roundsSince("web-user", since);
  assert.deepEqual(new Set(rounds.map(item => item.round.run_id)), new Set(today));
  assert.equal(rounds.length, today.length);
  assert.ok(rounds.every(item => item.work_id === mine.work_id));
  assert.equal(rounds[0]!.round.run_id, today.at(-1), "most recent first");
});

test("subtotal marks unknown, partial, one-sided unknown, and estimated usage without disguising gaps as exact totals", () => {
  const makeUsage = (
    input: number,
    output: number,
    inCoverage: AgentUsageCoverage,
    outCoverage: AgentUsageCoverage,
    cachedCoverage: AgentUsageCoverage = "unknown",
  ): AssistantTokenUsage => ({
    input,
    output,
    cached_input: 0,
    coverage: { input: inCoverage, output: outCoverage, cached_input: cachedCoverage },
  });
  for (const locale of ["en", "zh", "ja"] as const) {
    const read = pageText(locale);
    const numberFmt = new Intl.NumberFormat(locale);
    const { marked, subtotal, tag } = browserModule("assistant/usage-format", {
      t: { text: read },
      format: { number: (value: number) => numberFmt.format(value) },
    }) as {
      marked(value: number, coverage: AgentUsageCoverage): string;
      subtotal(usage: AssistantTokenUsage): string;
      tag(coverage: AgentUsageCoverage): string;
    };
    const unavailable = read("workbench.assistant-side-context.unavailable");
    const partial = tag("partial");
    const estimated = tag("estimated");
    const partialEstimated = tag("partial-estimated");

    assert.equal(subtotal(makeUsage(0, 0, "unknown", "unknown")), unavailable, locale);
    assert.equal(subtotal(makeUsage(120, 40, "reported", "reported")), read("workbench.assistant-usage.tokens", { count: 160 }), locale);

    assert.equal(subtotal(makeUsage(0, 36, "unknown", "reported")), read("workbench.assistant-usage.tokens", { count: 36 }) + partial, locale);
    assert.equal(subtotal(makeUsage(999, 36, "unknown", "reported")), read("workbench.assistant-usage.tokens", { count: 36 }) + partial, locale);
    assert.equal(subtotal(makeUsage(42, 0, "reported", "unknown")), read("workbench.assistant-usage.tokens", { count: 42 }) + partial, locale);

    assert.equal(subtotal(makeUsage(100, 20, "partial", "reported")), read("workbench.assistant-usage.tokens", { count: 120 }) + partial, locale);
    assert.equal(subtotal(makeUsage(100, 20, "reported", "partial")), read("workbench.assistant-usage.tokens", { count: 120 }) + partial, locale);

    assert.equal(subtotal(makeUsage(100, 20, "estimated", "reported")), read("workbench.assistant-usage.tokens", { count: 120 }) + estimated, locale);
    assert.equal(subtotal(makeUsage(100, 20, "partial-estimated", "reported")), read("workbench.assistant-usage.tokens", { count: 120 }) + partialEstimated, locale);
    assert.equal(subtotal(makeUsage(0, 20, "unknown", "estimated")), read("workbench.assistant-usage.tokens", { count: 20 }) + partialEstimated, locale);
    assert.equal(subtotal(makeUsage(100, 20, "partial", "estimated")), read("workbench.assistant-usage.tokens", { count: 120 }) + partialEstimated, locale);

    assert.equal(marked(0, "unknown"), unavailable, locale);
    assert.equal(marked(120, "partial"), read("workbench.assistant-side-context.marked-value", { value: numberFmt.format(120), mark: partial }), locale);
    assert.equal(marked(120, "partial-estimated"), read("workbench.assistant-side-context.marked-value", { value: numberFmt.format(120), mark: partialEstimated }), locale);
    assert.equal(marked(120, "estimated"), read("workbench.assistant-side-context.marked-value", { value: numberFmt.format(120), mark: estimated }), locale);
    assert.equal(marked(120, "reported"), numberFmt.format(120), locale);
  }
});
