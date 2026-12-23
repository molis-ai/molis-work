import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { parseAgentRunBudget, type AgentRunBudget, type AgentRunView } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cogniaModelResponse } from "./fixtures/cognia-model-response.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService } from "./fixtures/test-permissions.js";

function toolResponse(): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "fixture", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 20, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "tool_use", id: "read-call", name: "read", input: {} } });
  emit("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify({ path: "note.txt" }) } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

// W2-18-THINKING-BUDGET-01: thinking must not replace this round's explicit output ceiling.
for (const mode of ["output", "thinking", "total", "turns", "duration"] as const) test(`real Prologue SDK enforces the declared ${mode} budget`, { timeout: 15_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "agent-budget-")); await writeFile(join(home, "note.txt"), "Original file");
  // How the first request ended: dropped by the runtime (true) or answered late (false). Over a real socket the drop reaches the
  // model server a moment after the run has already failed, so the test waits for this outcome instead of reading a flag.
  const requests: any[] = []; let settleRequest: (dropped: boolean) => void = () => {}; const requestDropped = new Promise<boolean>(resolve => { settleRequest = resolve; });
  // The duration case counts its 100 ms from the moment the first request goes out, not from a setup whose length depends
  // on how loaded the machine is (CI run 47217721069 spent them before it could send anything: requests 0≠1). Until then
  // the Runtime's monotonic clock stands still and a timer armed for the whole budget waits; once the request is in flight
  // both run on real time from there, so the budget still has to stop a model call that hangs.
  // `intercepted` says the budget's timer and clock really were held until then, so an SDK that stops reading them through these
  // globals fails here instead of passing quietly on an idle machine; `sentAtMs` is when the 1.5 s for stopping it starts.
  let release: (() => void) | undefined, intercepted: boolean | undefined, sentAtMs: number | undefined;
  if (mode === "duration") {
    const realNow = performance.now.bind(performance), realSetTimeout = globalThis.setTimeout, realClearTimeout = globalThis.clearTimeout;
    const frozenAt = realNow(); let sentAt: number | undefined;
    t.mock.method(performance, "now", () => sentAt === undefined ? frozenAt : frozenAt + (realNow() - sentAt));
    const held = new Map<object, { run: () => void; timer?: ReturnType<typeof setTimeout>; cleared: boolean }>();
    t.mock.method(globalThis, "setTimeout", ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
      // The SDK arms it for ceil(deadline − now), which on fractional clock readings is 100 or 101.
      if (sentAt !== undefined || ms === undefined || ms < 100 || ms > 101) return realSetTimeout(callback, ms, ...args);
      const handle = { ref: () => handle, unref: () => handle, hasRef: () => true, refresh: () => handle };
      held.set(handle, { run: () => callback(...args), cleared: false });
      return handle;
    }) as typeof setTimeout);
    t.mock.method(globalThis, "clearTimeout", ((handle?: unknown) => {
      const entry = held.get(handle as object);
      if (!entry) return realClearTimeout(handle as Parameters<typeof clearTimeout>[0]);
      entry.cleared = true; if (entry.timer) realClearTimeout(entry.timer);
    }) as typeof clearTimeout);
    release = () => {
      intercepted = held.size > 0 && performance.now() === frozenAt;
      sentAt = realNow(); sentAtMs = Date.now();
      for (const entry of held.values()) if (!entry.cleared) entry.timer = realSetTimeout(entry.run, 100);
    };
  }
  const modelEndpoint = await loopbackModel(t, async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(typeof init.body === "string" ? init.body : new TextDecoder().decode(init.body as Uint8Array)); requests.push(body);
    if (requests.length === 1) release?.();
    if (mode === "duration") return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => { settleRequest(false); resolve(cogniaModelResponse("Too late")); }, 2_000);
      const abort = () => { settleRequest(true); clearTimeout(timer); reject(new DOMException("Aborted", "AbortError")); };
      init.signal!.addEventListener("abort", abort, { once: true }); if (init.signal!.aborted) abort();
    });
    return mode === "total" || mode === "turns" ? toolResponse() : cogniaModelResponse("Finished", 7);
  });
  const adapter = await createPrologueNodeAdapter({ permissions: testPermissionService(), boardPermission: sameProjectBoards, app: { appId: "185e0e91-4a73-48ba-8cff-af333d4446fe", appVersion: "1.0.0" }, storageRoot: join(home, "runtime"),
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture", ...(mode === "thinking" ? { thinking: "adaptive" as const } : {}) }), resolveCredential: () => "fixture-only" });
  try {
    const owner = { project_id: "board", plugin_id: "fixture", install_id: "install", actor_id: "owner", directory: { canonical_path: home, realpath_verified: true } };
    const session = await adapter.createSession({ ...owner, title: "Budget" });
    const budget: AgentRunBudget = mode === "duration" ? { max_duration_ms: 100 } : mode === "total" ? { max_total_tokens: 1, max_turns: 5 } : mode === "turns" ? { max_turns: 1 } : { max_output_tokens: 7, max_turns: 1 };
    const handle = await adapter.start({ ...owner, session, role_id: "reader", task: "Read the original file", budget,
      role: { role_id: "reader", execution: "read-only", prompts: [], host_tools: ["read-file"] } });
    const view = await new Promise<AgentRunView>((resolve, reject) => {
      let off = () => {}; const timeout = setTimeout(() => reject(new Error("Budget did not stop the original run")), 6_000);
      off = adapter.observe(handle.ref, view => { if (!["completed", "failed", "cancelled", "stopped"].includes(view.phase)) return;
        clearTimeout(timeout); queueMicrotask(() => off()); resolve(view); });
    });
    assert.deepEqual(handle.frozen.budget, budget);
    assert.equal(requests.length, 1, "an exhausted budget cannot dispatch another request");
    if (mode === "output" || mode === "thinking") { assert.equal(requests[0].max_tokens, 7); assert.equal(view.phase, "completed"); assert.equal(view.usage.tokens.output, 7); if (mode === "thinking") assert.deepEqual(requests[0].thinking, { type: "adaptive" }); }
    else if (mode === "duration") { assert.equal(view.phase, "failed"); assert.equal(intercepted, true, "the budget's timer was held until the first request"); assert.ok(Date.now() - sentAtMs! < 1_500); assert.equal(await requestDropped, true, "the runtime dropped the model request when the budget ran out"); }
    else { assert.ok(view.stop_reason && /budget|turn|token/i.test(view.stop_reason), JSON.stringify(view)); }
  } finally { await adapter.close(); await rm(home, { recursive: true, force: true }); }
});

test("Agent budgets reject malformed limits before any Runtime work and snapshot valid input", () => {
  for (const field of ["max_turns", "max_output_tokens", "max_total_tokens", "max_duration_ms"] as const) {
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1, "8"]) assert.throws(() => parseAgentRunBudget({ [field]: value } as any),
      { code: "actions.input_invalid", text_key: "common.error.invalid", message: new RegExp(field) });
  }
  assert.throws(() => parseAgentRunBudget({ max_duration_ms: 2_147_483_648 }),
    { code: "actions.input_invalid", text_key: "common.error.invalid", message: /max_duration_ms/ });
  const original = { max_output_tokens: 5000 }, parsed = parseAgentRunBudget(original); original.max_output_tokens = 2;
  assert.equal(parsed!.max_output_tokens, 5000);
});
