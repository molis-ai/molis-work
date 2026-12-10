import assert from "node:assert/strict";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import test from "node:test";

// The Assistant words every round's materials in the language it runs in (`format.date`): the process needs the
// Host's text context installed, as a running Host has it.
installHostUiText();
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AgentHost, AgentReviewQueue, createPrologueNodeAdapter } from "@molis-ai/molis-work-service-agent-host";
import { installHostUiText, LocalHost } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore } from "@molis-ai/molis-work-app-local-host";
import { AssistantService, stopInWords } from "../apps/local-host/dist/assistant/assistant-service.js";
import { assistantRoundActions } from "@molis-ai/molis-work-app-local-host";
import { inAssistantPage } from "./fixtures/assistant-saved-text.js";
import { sameProjectBoards } from "./fixtures/board-permission.js";
import { loopbackModel } from "@molis-ai/molis-work-test-kit";
import { testPermissionService, withTestPermissions } from "./fixtures/test-permissions.js";

async function until<T>(read: () => T | Promise<T>, what = "state"): Promise<NonNullable<T>> {
  for (let i = 0; i < 400; i++) { const value = await read(); if (value) return value as NonNullable<T>; await new Promise(resolve => setTimeout(resolve, 20)); }
  throw new Error(`Expected ${what} not reached`);
}

/** One model answer that reports 600 input and 10 output tokens. */
function reply(text = "好的。"): Response {
  const events: string[] = [];
  const emit = (type: string, value: object) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...value })}\n\n`);
  emit("message_start", { message: { id: "m", type: "message", role: "assistant", model: "fixture", content: [], stop_reason: null, usage: { input_tokens: 600, output_tokens: 0 } } });
  emit("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
  emit("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
  emit("content_block_stop", { index: 0 });
  emit("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 10 } });
  emit("message_stop", {});
  return new Response(events.join(""), { headers: { "content-type": "text/event-stream" } });
}

test("a cap the person puts on one work holds its rounds: what is left bounds the next round, and none left starts nothing", { timeout: 60_000 }, async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-assistant-work-budget-"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  let calls = 0;
  const modelEndpoint = await loopbackModel(t, async () => { calls += 1; return reply(); });
  const queue = new AgentReviewQueue({ permissions: testPermissionService() }), host = new AgentHost({ reviews: queue });
  const adapter = await createPrologueNodeAdapter({ permissions: queue.permissions, boardPermission: sameProjectBoards, app: { appId: "system.assistant-work-budget-test", appVersion: "1.0.0" }, storageRoot: join(home, "sdk"), reviewQueue: queue,
    modelConfiguration: async () => ({ protocol: "anthropic-compatible", endpoint: modelEndpoint, model: "fixture", credential_ref: "fixture" }), resolveCredential: () => "fixture-only" });
  host.register(adapter);
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const service = new AssistantService(store, { pages: async () => ["home"], host: async () => host, authority: async work => assistantRoundActions(local, work, () => new Set()), timeZone: "Asia/Shanghai" }, "web-user");
  try {
    const sent = await service.send({ text: "第一轮", request_id: "work-budget-1", scope: { kind: "personal" } }, {});
    await until(async () => (await service.read(sent.work.work_id)).work.state === "completed", "first round");
    const first = await service.read(sent.work.work_id);
    assert.deepEqual(first.usage, { tokens: 610, rounds: 1, unreported_rounds: 0, budget_tokens: null }, "what the round used is counted, with no cap yet");

    // Too small a cap, or one on a sub-task, is refused with why.
    await assert.rejects(service.budget.saveWorkBudget(sent.work.work_id, 500), /至少 1000 tokens/);
    const capped = await service.budget.saveWorkBudget(sent.work.work_id, 1000);
    assert.deepEqual(capped.usage, { tokens: 610, rounds: 1, unreported_rounds: 0, budget_tokens: 1000 });
    assert.equal(capped.work.budget_tokens, 1000);

    // 390 left: the round starts, bounded to what is left.
    await service.send({ text: "第二轮", request_id: "work-budget-2", work_id: sent.work.work_id }, {});
    await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 2 && view.work.state === "completed"; }, "second round");
    const session = (await service.read(sent.work.work_id)).work.session_id!;
    const run = (await adapter.readSession({ session_id: session, runtime_id: "prologue" })).latest_run!;
    assert.equal(run.frozen.budget?.max_total_tokens, 390, "the round may spend only what is left of the work's cap");

    // Nothing left: no round, no model call, and the words say which cap and what to do; the text stays as the draft.
    const before = calls;
    await assert.rejects(service.send({ text: "第三轮", request_id: "work-budget-3", work_id: sent.work.work_id }, {}),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.budget" && error.kind === "invalid" && /这项工作已用 1,220 tokens，达到给它设的上限 1,000/.test(error.message));
    assert.equal(calls, before, "no model call ran");
    assert.equal((await service.read(sent.work.work_id)).work.draft, "第三轮");

    // Raised, it goes on; cleared, the work has no cap of its own (the daily cap still applies as before).
    await service.budget.saveWorkBudget(sent.work.work_id, 5000);
    await service.send({ text: "第三轮", request_id: "work-budget-4", work_id: sent.work.work_id }, {});
    await until(async () => { const view = await service.read(sent.work.work_id); return view.rounds.length === 3 && view.work.state === "completed"; }, "third round");
    const cleared = await service.budget.saveWorkBudget(sent.work.work_id, null);
    assert.equal(cleared.work.budget_tokens, undefined);
    assert.equal(cleared.usage?.budget_tokens, null);
    assert.equal((await service.budget.usage()).today.rounds, 3, "the daily count sees the same rounds");

    const stopText = (...args: Parameters<typeof stopInWords>) => inAssistantPage("zh", () => stopInWords(...args));
    // A stop at the round's token limit, in a work with a cap, is that cap in the person's words.
    assert.match(stopText("AGENT_BUDGET_EXCEEDED: This run already used 1200 of its 390 tokens; nothing was sent.", 1000), /本次工作的 AI 用量上限（1,000 tokens）/);
    assert.match(stopText("This run already used 1200 of its 390 tokens; nothing was sent."), /本轮用量上限/);
    // A desktop task needs a look and an action per step; the round's limit leaves room for about twenty of them.
    assert.match(stopText("too many tool turns"), /步数上限（60 步）.*继续/);
    // Seen with an unreachable model address: the person reads what happened and what to check, never a raw code.
    const network = stopText("MODEL_NETWORK_FAILED: fetch failed");
    assert.match(network, /无法连接模型服务.*设置 › 模型/);
    assert.doesNotMatch(network, /MODEL_NETWORK_FAILED|fetch failed/);
    const auth = stopText("MODEL_AUTH_FAILED: 401 invalid api key");
    assert.match(auth, /模型服务拒绝了请求|密钥无效/);
    assert.doesNotMatch(auth, /MODEL_AUTH_FAILED|invalid api key/);
    const rate = stopText("MODEL_HTTP_ERROR: 529 overloaded");
    assert.match(rate, /繁忙|限流|忙/);
    assert.doesNotMatch(rate, /MODEL_HTTP_ERROR|overloaded/);
    // Major Prologue failure categories localize cleanly without leaking raw codes.
    const unavailable = stopText("MODEL_HTTP_ERROR: 503 Service Unavailable");
    assert.match(unavailable, /暂时连不上/);
    assert.doesNotMatch(unavailable, /MODEL_HTTP_ERROR|Service Unavailable/);
    const overflow = stopText("MODEL_CONTEXT_OVERFLOW: context length exceeded");
    assert.match(overflow, /一次能读完的长度/);
    assert.doesNotMatch(overflow, /MODEL_CONTEXT_OVERFLOW|上下文上限/);
    const enOverflow = inAssistantPage("en", () => stopInWords("MODEL_CONTEXT_OVERFLOW: context length exceeded"));
    assert.match(enOverflow, /length limit/i);
    assert.doesNotMatch(enOverflow, /MODEL_CONTEXT_OVERFLOW|context limit|\p{Script=Han}/iu);
    const jaOverflow = inAssistantPage("ja", () => stopInWords("MODEL_CONTEXT_OVERFLOW: context length exceeded"));
    assert.match(jaOverflow, /入力上限/);
    assert.doesNotMatch(jaOverflow, /MODEL_CONTEXT_OVERFLOW|コンテキスト上限/);
    assert.doesNotMatch(stopText("MODEL_REFUSED: safety"), /MODEL_REFUSED/);
    // A write whose outcome is unknown never invites "continue" (that could do it twice), even when its message quotes a timeout.
    for (const language of ["zh", "en", "ja"] as const) {
      const reconcile = inAssistantPage(language, () => stopInWords("EFFECT_RECONCILE_REQUIRED: The write timed out; its outcome is unknown."));
      assert.doesNotMatch(reconcile, /EFFECT_RECONCILE_REQUIRED|timed out|「继续」|「続けて」|say “Continue”/u, language);
      assert.notEqual(reconcile, inAssistantPage(language, () => stopInWords("MODEL_TIMEOUT: timed out")), language);
    }
    assert.doesNotMatch(stopText("ROOT_PATH_PROTECTED: That path resolves to a credential file."), /ROOT_PATH_PROTECTED|credential/);
    assert.doesNotMatch(stopText("STORAGE_UNAVAILABLE: The lease store could not be read."), /STORAGE_UNAVAILABLE|lease/);
    assert.doesNotMatch(stopText("MODEL_OUTPUT_TRUNCATED"), /MODEL_OUTPUT_TRUNCATED/);
    assert.doesNotMatch(stopText("RUN_INTERRUPTED"), /RUN_INTERRUPTED/);
    assert.doesNotMatch(stopText("CONTEXT_COMPACTION_FAILED"), /CONTEXT_COMPACTION/);
    // A guardrail stop is told by the category the run carries, never by its sentence.
    assert.doesNotMatch(stopText("被护栏 safety 拦下：policy", undefined, "guardrail"), /safety|policy/);
  } finally { service.continuations.close(); await adapter.close(); await local.close(); await rm(home, { recursive: true, force: true }); }
});

test("F-host-subsystems-04 exhausted work budget fails before cancelling an active continuation wait", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const controls: unknown[] = [];
  const stubAdapter = {
    readSession: async () => ({
      session_id: "s-budget",
      latest_run: { ref: { runtime_id: "prologue", session_id: "s-budget", run_id: "r1" }, phase: "completed" as const },
    }),
    read: async () => ({
      ref: { runtime_id: "prologue", session_id: "s-budget", run_id: "r1" },
      phase: "completed" as const,
      usage: { tokens: { input: 1000, output: 0 } },
      ended_at: new Date().toISOString(),
    }),
    collaboration: {
      read: async () => [{
        wait: { wait_id: "wait-active", state: "waiting" as const, reason: "等待后台核对", by: "assistant" as const },
        continuation: { state: "waiting" as const },
      }],
      control: async (_owner: string, command: unknown) => {
        controls.push(command);
        return { ok: true };
      },
    },
  };
  const stubHost = { adapter: () => stubAdapter } as never;
  const service = new AssistantService(store, {
    pages: async () => ["home"],
    host: async () => stubHost,
    authority: async work => assistantRoundActions(local, work, () => new Set()),
    timeZone: "Asia/Shanghai",
  }, "web-user");
  try {
    const created = store.create({ actor_id: "web-user", title: "预算与等待", scope: { kind: "personal" }, origin: null });
    const work = store.update("web-user", created.work_id, null, { session_id: "s-budget", budget_tokens: 1000 });
    store.addRound(work.work_id, { run_id: "r1", text: "第一轮", materials: [], context: null, started_at: new Date().toISOString() });
    store.usage.record("web-user", { work_id: work.work_id, run_id: "r1", ended_at: new Date().toISOString(), input: 1000, output: 0, cached: 0, complete: true });

    await assert.rejects(
      inAssistantPage("zh", () => service.send({ work_id: work.work_id, text: "超过上限的一轮", request_id: "budget-before-withdraw-1" }, {})),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.budget",
    );
    assert.deepEqual(controls, [], "budget refusal must happen before irreversible cancel-wait");
  } finally {
    service.continuations.close();
    await local.close();
  }
});

test("usage the provider did not report is kept as unknown, never as 0, and the totals say how many rounds they leave out", async () => {
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const local = withTestPermissions(new LocalHost({ runtimeFactory: { open: () => ({}), close: () => {} } }));
  const reported = { input: "reported", output: "reported", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" } as const;
  const unknown = { input: "unknown", output: "unknown", cached_input: "unknown", cache_creation: "unknown", cost_usd: "unknown" } as const;
  // r1: the provider reported nothing (the runtime's placeholder 0s); r2: reported in full, a real 0 output among them; r3: input only partly reported.
  const usages: Record<string, unknown> = {
    r1: { tokens: { input: 0, output: 0 }, coverage: unknown },
    r2: { tokens: { input: 100, output: 0 }, coverage: reported },
    r3: { tokens: { input: 40, output: 5 }, coverage: { ...reported, input: "partial" } },
  };
  const stubAdapter = {
    read: async ({ run_id }: { run_id: string }) => ({ ref: { runtime_id: "prologue", session_id: "s-usage", run_id }, phase: "completed" as const,
      usage: usages[run_id], ended_at: new Date().toISOString() }),
  };
  const service = new AssistantService(store, { pages: async () => ["home"], host: async () => ({ adapter: () => stubAdapter }) as never,
    authority: async work => assistantRoundActions(local, work, () => new Set()), timeZone: "Asia/Shanghai" }, "web-user");
  try {
    const created = store.create({ actor_id: "web-user", title: "用量", scope: { kind: "personal" }, origin: null });
    const work = store.update("web-user", created.work_id, null, { session_id: "s-usage" });
    for (const run_id of ["r1", "r2", "r3"]) store.addRound(work.work_id, { run_id, text: run_id, materials: [], context: null, started_at: new Date().toISOString() });

    const today = (await service.budget.usage()).today;
    assert.deepEqual([today.input, today.output, today.rounds, today.unreported_rounds], [140, 5, 3, 2],
      "the unreported round adds nothing, the partial one adds what it reported, and both are counted as not fully reported");
    const spent = await service.budget.workUsage(store.get("web-user", work.work_id));
    assert.deepEqual([spent.tokens, spent.rounds, spent.unreported_rounds], [145, 3, 2]);
  } finally {
    service.continuations.close();
    await local.close();
  }
});
