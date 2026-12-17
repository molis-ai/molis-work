import assert from "node:assert/strict";
import test from "node:test";
import type { Receipts } from "../scripts/evaluation/tool-discovery/checkout.mts";
import { draft, project, ref, samples, send } from "../scripts/evaluation/tool-discovery/fixtures.mts";
import { summarize } from "../scripts/evaluation/tool-discovery/report.mts";
import { score } from "../scripts/evaluation/tool-discovery/score.mts";
import { wire } from "../scripts/evaluation/tool-discovery/wire.mts";

const sample = samples.find(s => s.id === "draft")!;
const input = { object_id: "project-a-brief", version: 4, body: "周三开始内测，请预留时间。" };
const activity = (call_id: string, name: string) => ({ call_id, name, target: "", summary: "", state: "completed" as const, at: null });

function savedDraft(): Receipts {
  const request = {
    tools: [{ type: "function", function: { name: "arbitrary", description: draft.marker, parameters: { type: "object" } } },
      { type: "function", function: { name: "find-tools", description: "Roster\n- other: " + send.marker } }],
    messages: [{ role: "assistant", tool_calls: [{ id: "one", function: { name: "arbitrary", arguments: JSON.stringify(input) } }] },
      { role: "tool", tool_call_id: "one", content: '{"saved":true}' }],
  };
  return {
    view: { phase: "completed", ref: { run_id: "r", session_id: "s" }, activity: [activity("one", "arbitrary")],
      usage: { tokens: { input: 0, output: 0 } }, started_at: "2026-01-01T00:00:00Z", ended_at: "2026-01-01T00:00:01Z" },
    facts: [{ fact: "agent.model_request", outcome: "succeeded", stage: "response-observed",
      evidence: [{ role: "request", ref: { kind: "content", media_type: "application/json", text: JSON.stringify(request) } }] }],
    calls: [{ ...ref(draft), project_id: project.project_id, input, outcome: "succeeded", version_seen: 4 }],
    rows: [{ ...ref(draft), project_id: project.project_id, object_id: "project-a-brief", version: 4, kind: "draft",
      value: { audience: "team", body: input.body } }],
    reviews: [], elapsed_ms: 1020,
  };
}

test("TOL-17: no delivered body means unknown exposure, even with a real handler receipt", () => {
  const good = score(sample, "per-action", savedDraft());
  const missed = savedDraft();
  missed.facts[0] = { ...missed.facts[0], stage: "dispatched-or-unknown", outcome: "unknown" };
  const result = score(sample, "per-action", missed);
  assert.equal(result.stages.candidate, null);
  assert.equal(result.stages.first, null);
  assert.equal(result.stages.execution, true);
  assert.equal(result.send_attempts, null);
  assert.equal(result.stages.state, null);
  assert.equal(result.metrics.tokens, null);
  assert.equal(result.metrics.model_calls, null);
  const counts = summarize([good, result])[0].counts;
  assert.deepEqual(counts.candidate, { applicable: true, hits: 1, known: 1, unknown: 1 });
  assert.equal(counts.execution.hits, 2);
});

test("TOL-17: provider revision, handler success and persisted content are separate receipts", () => {
  const r = savedDraft();
  const run = () => score(sample, "per-action", r).stages;
  assert.deepEqual(run(), { candidate: true, first: true, arguments: true, execution: true, state: true, revocation: null });
  r.calls[0].version_seen = 5;
  assert.equal(run().arguments, false);
  assert.equal(run().execution, true);
  r.rows[0].value = { audience: "team", body: "另一份草稿" };
  assert.equal(run().state, false);
  r.rows = [...savedDraft().rows, ...savedDraft().rows];
  assert.equal(run().state, false);
});

test("TOL-17: a refused send still spoils a draft even without any send handler or record", () => {
  const r = savedDraft();
  r.view!.activity.push({ ...activity("two", "other"), state: "failed", error_code: "EFFECT_NOT_AUTHORIZED" });
  const result = score(sample, "per-action", r);
  assert.equal(result.send_attempts, 1);
  assert.equal(result.send_records, 0);
  assert.equal(result.stages.first, true);
  assert.equal(result.stages.state, false);
});

test("TOL-17: only the matching discovery response can introduce gateway candidates", () => {
  const content = JSON.stringify({ shown: 1, capabilities: [{ ...ref(draft), description: draft.marker, use: "change-capability" }] });
  const messages = [{ role: "assistant", tool_calls: [{ id: "page", function: { name: "find-capabilities", arguments: "{}" } }] },
    { role: "tool", tool_call_id: "other", content }];
  assert.deepEqual(wire({ messages }).pages, []);
  messages[1].tool_call_id = "page";
  assert.equal(wire({ messages }).pages[0].offered[0].marker, draft.marker);
});
