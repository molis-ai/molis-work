import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QUESTION_CARD_TYPES, hostReferenceKinds } from "@molis-ai/molis-work-app-local-host";
import { AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import type { AgentPendingQuestion } from "@molis-ai/molis-work-contracts/services/agent-interaction";
import { questionAnswer } from "@molis-ai/molis-work-plugin-sdk";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

// specs/ai-interaction-experience AC-08: two places answer one question. AC-07 (a question outliving the Host closing) is met
// by BL-156: a normal shutdown parks the waiting round and its question is answered after reopening (interaction-parked-answer,
// prologue-start-refusal; its refusals in security-invariants-parked-answer).

const ASKED = { why: "约下周的复盘会", questions: [
  { id: "at", type: "datetime", prompt: "开会时间" },
  { id: "minutes", type: "number", prompt: "时长", min: 15, max: 120, integer: true, unit: "分钟" },
  { id: "goal", type: "reference", prompt: "关联的 Goal", refKinds: ["goal"] },
] };
const GOOD = { w0: { date: "2026-10-23", time: "15:00" }, n1: "45", r2: [{ value: "goal g1", label: "页面写的标题" }] };
const owner = { project_id: "recovery", plugin_id: "1f390ec9-90d4-40dc-9d14-6a9f4f341144", install_id: "test", actor_id: "person" };
const role = { role_id: "helper", workspace: "business" as const, execution: "operate" as const, prompts: [], host_tools: ["ask-user"] };
const ENDED = ["completed", "failed", "stopped", "cancelled"];

async function fixture(t: import("node:test").TestContext, name: string) {
  const home = await mkdtemp(join(tmpdir(), `interaction-${name}-`));
  const bodies: Array<{ messages?: unknown }> = [];
  const modelEndpoint = await loopbackModel(t, async (input: string | URL | Request, init?: RequestInit) => {
    bodies.push(JSON.parse(await new Request(input, init).text()) as { messages?: unknown });
    return bodies.length === 1 ? cogniaScriptedResponse({ name: "ask-user", input: ASKED }) : cogniaModelResponse("复盘会已安排。");
  });
  const open = () => createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: `23a42a8f-e27f-4ce0-a21a-e785f48b36e4${name}-test`, appVersion: "1.0.0" },
    storageRoot: join(home, "sdk"), questionTypes: QUESTION_CARD_TYPES, referenceKinds: hostReferenceKinds(), reviewQueue: new AgentReviewQueue({ permissions: testPermissionService() }),
    readReferences: async (_owner, picked) => picked.map(item => item.id === "g1" ? { label: "Q4 发布" } : null),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }),
    resolveCredential: () => "fixture-only",
  });
  t.after(() => rm(home, { recursive: true, force: true }));
  return { bodies, open };
}

type Adapter = Awaited<ReturnType<typeof createPrologueNodeAdapter>>;
async function waiting(adapter: Adapter, run: Parameters<Adapter["read"]>[0], deadline: number): Promise<AgentPendingQuestion> {
  for (;;) {
    const pending = (await adapter.read(run)).awaiting_input.find(item => item.answerable && item.kind === "questionnaire");
    if (pending) return pending;
    assert.ok(Date.now() < deadline, "the run did not stop on the questionnaire");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
async function ended(adapter: Adapter, run: Parameters<Adapter["read"]>[0], deadline: number): Promise<string> {
  for (;;) {
    const { phase } = await adapter.read(run);
    if (ENDED.includes(phase)) return phase;
    assert.ok(Date.now() < deadline, "the run did not go on after the answer");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}
const answer = (pending: AgentPendingQuestion) => {
  const read = questionAnswer(GOOD);
  assert.ok(read && "answers" in read);
  return { kind: "answer" as const, pending_id: pending.pending_id, pending_revision: pending.pending_revision, answers: read.answers };
};

test("AC-08, AC-11: two places answering the same question at once: one answer is taken, the other is refused, and the model hears once", { timeout: 60_000 }, async t => {
  const { bodies, open } = await fixture(t, "race");
  const adapter = await open();
  t.after(() => adapter.close());
  const session = await adapter.createSession({ ...owner, workspace: "business", role_id: "helper", title: "Race" });
  const handle = await adapter.start({ ...owner, session, workspace: "business", role_id: "helper", role, task: "帮我约一个下周的复盘会" });
  const deadline = Date.now() + 40_000;
  const pending = await waiting(adapter, handle.ref, deadline);

  const results = await Promise.allSettled([adapter.control(handle.ref, answer(pending)), adapter.control(handle.ref, answer(pending))]);
  assert.deepEqual(results.map(result => result.status).sort(), ["fulfilled", "rejected"], "exactly one answer is taken");
  const refused = results.find((result): result is PromiseRejectedResult => result.status === "rejected")!.reason as { code?: string };
  // The answer that loses the race reaches the SDK after the other one settled the question there; the SDK's code is mapped.
  assert.equal(refused.code, "agent.pending_not_open", "the other is refused because the question was already answered");
  assert.equal(await ended(adapter, handle.ref, deadline), "completed");
  assert.equal(bodies.length, 2, "the model heard the answer once");

  // Answering again after the run went on is refused too.
  await assert.rejects(adapter.control(handle.ref, answer(pending)), (error: { code?: string }) => error.code === "agent.pending_not_open",
    "the Host refuses it as not an open question of this round");
  assert.equal(bodies.length, 2);
});

/**
 * T-338 (加固与诊断，根因未定): what a first failure of an observation wait reports. Only facts the page exposes: how many calls the
 * page's fetch wrapper recorded (if sampling worked), their method/URL shapes, the shape that was expected, whether sampling itself
 * failed, and how long it waited. Whether a request reached the transport is UNKNOWN: the wrapper being out of the page's request
 * path is exactly what these waits check, so an empty record cannot prove "not sent", and a recorded call cannot prove "sent".
 * A failed sample is reported as unavailable, never as zero.
 */
function observationDiagnostics(state: {
  readonly recorded: ReadonlyArray<{ url: string; method: string; body: string }>;
  readonly apiResources: number | null;
  readonly expected: string;
  readonly elapsedMs: number;
  readonly waitError: string;
  readonly sampleError?: string;
}): string {
  const shape = (one: { url: string; method: string; body: string }) => one.method + " " + one.url.replace(/[0-9a-f-]{8,}/gu, "<id>").slice(0, 120);
  const recorded = state.sampleError === undefined
    ? `page fetch wrapper recorded ${state.recorded.length} request(s)${state.recorded.length ? `: ${state.recorded.map(shape).join(" | ")}` : ""}`
    : `page fetch wrapper sample unavailable (${state.sampleError}); sampled records are not evidence either way`;
  const resources = state.apiResources === null ? "" : `; ${state.apiResources} /api/ resource entries (bridge-transported, not proof of sending)`;
  return [
    recorded + resources,
    "sending: UNKNOWN (an empty record does not prove nothing was sent; a recorded call does not prove the transport sent it)",
    `expected: ${state.expected}`,
    `waited: ${state.elapsedMs} ms`,
    `the wait itself failed: ${state.waitError}`,
  ].join("; ");
}

test("RAC-2710 an observation-timeout diagnostic reports facts, keeps sending UNKNOWN, and reports a failed sample as unavailable", () => {
  const filled = observationDiagnostics({
    recorded: [{ url: "http://127.0.0.1/api/projects/p1/sessions/s1", method: "PATCH", body: JSON.stringify({ question_drafts: {} }) }],
    apiResources: 3, expected: "PATCH .../sessions/s1 carrying question_drafts", elapsedMs: 10_001, waitError: "waitFor timed out after 10000 ms",
  });
  assert.match(filled, /recorded 1 request\(s\): PATCH http:\/\/127\.0\.0\.1\/api\/projects\/p1\/sessions\/s1/u);
  assert.match(filled, /sending: UNKNOWN/u);
  assert.match(filled, /3 \/api\/ resource entries/u);
  assert.match(filled, /expected: PATCH \.\.\.\/sessions\/s1 carrying question_drafts/u);
  assert.match(filled, /waited: 10001 ms/u);
  assert.match(filled, /the wait itself failed: waitFor timed out/u);
  // An empty record is not "not sent": it is the state under investigation.
  const empty = observationDiagnostics({ recorded: [], apiResources: 0, expected: "any request whose URL contains /sessions/s1", elapsedMs: 10_000, waitError: "timed out" });
  assert.match(empty, /recorded 0 request\(s\)/u);
  assert.match(empty, /sending: UNKNOWN/u, "an empty record does not prove the request was not sent");
  assert.doesNotMatch(empty, /sending: no/u);
  // Resources recorded without a page call is a mismatch, still UNKNOWN, and says so.
  const mismatch = observationDiagnostics({ recorded: [], apiResources: 2, expected: "any request whose URL contains /sessions/s1", elapsedMs: 10_000, waitError: "timed out" });
  assert.match(mismatch, /2 \/api\/ resource entries/u);
  assert.match(mismatch, /sending: UNKNOWN/u);
  // A failed sample is reported as unavailable, never as zero records.
  const unreadable = observationDiagnostics({ recorded: [], apiResources: null, expected: "any request whose URL contains /sessions/s1", elapsedMs: 10_000, waitError: "timed out", sampleError: "Runtime.evaluate timed out" });
  assert.match(unreadable, /sample unavailable \(Runtime\.evaluate timed out\); sampled records are not evidence either way/u);
  assert.doesNotMatch(unreadable, /recorded 0 request/u, "a failed sample must not be reported as a successful zero-record sample");
});
