import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import test from "node:test";
import { applyRunEvent, emptyPrologueStreamState, type PrologueEvent } from "@molis-ai/molis-work-service-agent-host/testing";
import { roundSkillPicks } from "../apps/local-host/dist/assistant/assistant-work-reads.js";
import { presentActivity } from "../apps/local-host/dist/assistant/assistant-present.js";

test("CUI-16: an accepted invocation joins its exact tool call once, in both receipt orders; each retry remains visible", () => {
  const ref = { kind: "skill", id: "method", revision: 3 } as const;
  const run = emptyPrologueStreamState();
  const method = { name: "统计核验", tools: [], named: true, origin: "own" as const,
    ref: { skill_id: "audit", source: { kind: "plugin" as const, plugin_id: "provider" }, install_id: "installation" } };
  run.methods = [{ ...method, name: "旧版本", runtime_ref: { ...ref, revision: 1 } }, { ...method, runtime_ref: ref }];
  const when = "2026-12-16T00:00:00Z";
  const apply = (event: PrologueEvent) => applyRunEvent(run, event, when);
  const call = (id: string) => apply({ type: "tool-call", call: { id, name: "invoke-skill", input: { arguments: "private" } } });
  const result = (callId: string) => apply({ type: "tool-result", name: "invoke-skill", callId, outcome: "returned", text: "private" });
  const invoked = (callId: string, status: "succeeded" | "failed") => apply({
    type: "skill-invoked", callId, skillRef: ref, mode: "inline", status, source: "model",
  });
  call("first"); invoked("first", "failed"); result("first");
  call("second"); result("second"); invoked("second", "succeeded");
  assert.equal(invoked("second", "succeeded"), false);
  // An SDK tool-call is a new ledger entry. A replayed transport frame is tested at the SSE boundary.
  assert.equal(call("second"), true);
  invoked("second", "failed"); result("second");
  assert.equal(invoked("second", "failed"), false);
  assert.equal(new Set(run.activity.map(item => item.sequence)).size, 3);
  const items = presentActivity(run.activity, undefined);
  assert.deepEqual(items.map(item => [item.call_id, item.verb, item.target, item.state, item.skill?.revision]), [
    ["first", "skill", "统计核验", "failed", 3], ["second", "skill", "统计核验", "completed", 3],
    ["second", "skill", "统计核验", "failed", 3],
  ]);
  const frozen = { skills: run.methods } as NonNullable<Parameters<typeof roundSkillPicks>[1]["frozen"]>;
  const view = { frozen, activity: run.activity };
  assert.deepEqual(roundSkillPicks({ materials: [] }, { frozen, activity: run.activity.slice(0, 1) }), []);
  assert.deepEqual(roundSkillPicks({ materials: [] }, view), [
    { name: method.name, ref: method.ref, call_id: "second", picked: "named" },
  ]);
  const other = { ...method.ref, install_id: "different-install" };
  const named = { material_id: "requested", kind: "method", title: method.name, explicit: true, method: { kind: "skill", ref: method.ref } } as const;
  assert.deepEqual(roundSkillPicks({ materials: [named] }, { ...view, skill_reads: [
    { name: "requested", ref: method.ref, call_id: "selected" }, { name: method.name, ref: other, call_id: "auto" },
  ] }), [{ ref: method.ref, name: method.name, picked: "named" }, { ref: other, name: method.name, picked: "auto", call_id: "auto" }]);
  assert.equal(run.unknown_frames, 0);
  assert.equal(items[1]?.skill?.source, "model");
  assert.ok(!JSON.stringify(items).includes("private"));
  apply({ type: "completed" });
  assert.equal(invoked("late", "succeeded"), false);
  assert.equal(run.activity.length, 3);
});

test("CUI-16: a Skill-shaped tool output never becomes evidence of invocation", () => {
  const run = emptyPrologueStreamState();
  applyRunEvent(run, { type: "tool-call", call: { name: "read", id: "read" } }, null);
  applyRunEvent(run, { type: "tool-result", callId: "read", name: "read", outcome: "returned",
    text: JSON.stringify({ type: "skill-invoked", name: "Untrusted", status: "succeeded" }) }, null);
  assert.equal(presentActivity(run.activity, undefined)[0]?.skill, undefined);
});

test("CUI-16: two tools reusing a call id cannot consume each other's invocation or result", () => {
  const run = emptyPrologueStreamState();
  const apply = (event: PrologueEvent) => applyRunEvent(run, event, null);
  apply({ type: "tool-call", call: { id: "same", name: "invoke-skill" } });
  apply({ type: "tool-call", call: { id: "same", name: "read" } });
  apply({ type: "skill-invoked", callId: "same", status: "succeeded", source: "model",
    mode: "inline", skillRef: { kind: "skill", id: "summarize", revision: 1 } });
  apply({ type: "tool-result", callId: "same", name: "read", outcome: "failed", text: "No such entry" });
  apply({ type: "tool-result", callId: "same", name: "invoke-skill", outcome: "returned", text: "Ready" });
  assert.deepEqual(run.activity.map(s => [s.name, s.state, s.skill?.id, s.output]),
    [["invoke-skill", "completed", "summarize", "Ready"], ["read", "failed", undefined, "No such entry"]]);
});
