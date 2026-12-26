import { personalPartition, personalSpace } from "./fixtures/assistant-partition.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { AssistantService, AssistantStore } from "@molis-ai/molis-work-app-local-host";
import type { AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { stopInWords } from "../apps/local-host/dist/assistant/assistant-service.js";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { pageText } from "./fixtures/page-text.js";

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
  const host = { adapter: () => ({ read: async ({ run_id }: { run_id: string }) => receipts.get(run_id) }) };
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
