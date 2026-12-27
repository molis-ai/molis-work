import "./fixtures/own-home.js";
import assert from "node:assert/strict";
import { pageText } from "./fixtures/page-text.js";
import test from "node:test";
import { hostTextGeneration, type HostTextOptions, type HostTextReceipt } from "@molis-ai/molis-work-service-models";
import { hostCompleteText } from "@molis-ai/molis-work-service-models/testing";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { sendUnhandledWebError } from "@molis-ai/molis-work-app-local-host/testing";
import { PrologueInferenceError, type PrologueTextResult } from "@molis-ai/molis-work-service-agent-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { markDispatchRefusal } from "../horizontal/agent-host/dist/inference.js";
import { agentErrors } from "../horizontal/agent-host/dist/errors.js";
import { serveNativeHttp } from "./fixtures/native-http.js";

const env = () => ({ MOLIS_WORK_TEXT_API_KEY: "private-fixture-key", MOLIS_WORK_TEXT_BASE_URL: "https://model.example/v1", MOLIS_WORK_TEXT_API_FORMAT: "openai-chat-completions", MOLIS_WORK_TEXT_MODEL: "chosen-model" });
type Resolver = NonNullable<HostTextOptions["resolveInference"]>;
type Client = Awaited<ReturnType<Resolver>>;
const resolver = (completeText: Client["completeText"]): Resolver => async () => ({ completeTextResult: async (input: Parameters<Client["completeText"]>[0]) => ({ value: await completeText(input), configuredModel: input.model,
  state: "completed", run_ref: { kind: "run", id: "fixture", revision: 1 }, reportedModels: [], usage: [], attempts: [] }) } as unknown as Client);

test("B42-F01 HostCompleteText hands back the complete model and usage receipt once, without the text", async () => {
  const { value, ...execution } = {
    value: "  private answer  ", configuredModel: "chosen-model", reportedModels: ["provider-model"],
    run_ref: { kind: "run", id: "fixture", revision: 1 }, state: "completed", usage: [{
      input: { source: "reported", tokens: 25 }, output: { source: "estimated", tokens: 4 },
      cacheRead: { source: "reported", tokens: 0 }, cacheWrite: { source: "unknown", tokens: undefined },
      cost: { source: "unknown", amount: undefined, currency: undefined },
    }], attempts: [],
  } satisfies PrologueTextResult;
  const complete = hostCompleteText({ env: env(), resolveInference: async () => ({
    async completeTextResult(input) {
      if (input.prompt === "failed") {
        const failed = { ...execution, state: "failed" } as const;
        input.onReceipt?.(failed);
        throw new PrologueInferenceError("agent.inference.failed", "failed", 502, failed);
      }
      input.onReceipt?.(execution);
      return { ...execution, value };
    },
    async completeText() { assert.fail("the Host must request the receipt"); },
    async generateImages() { assert.fail("text inference must not generate images"); },
    async evaluateTypeSafe() { assert.fail("text inference must not invoke TypeSafe"); },
    async probeModel() { assert.fail("text inference must not probe models"); },
    async transcribe() { assert.fail("text inference must not transcribe"); },
  }) })!;
  const receipts: HostTextReceipt[] = [];
  const onReceipt = (receipt: HostTextReceipt) => { receipts.push(receipt); };
  assert.equal(await complete("private request", { onReceipt }), "private answer");
  await assert.rejects(complete("failed", { onReceipt }), { code: "agent.inference.failed", status: 502, text_key: "common.error.model-failed" });
  await assert.rejects(complete("refused", { onReceipt, beforeDispatch() { throw new Error("authority denied"); } }), /authority denied/);
  const expected = { ...execution, protocol: "openai-compatible", prompt_includes_cache: true };
  assert.deepEqual(receipts, [expected, { ...expected, state: "failed" }]);
  assert.equal(await complete("bookkeeping failed", { onReceipt() { throw new Error("fixture ledger unavailable"); } }), "private answer");
});

// The environment is an explicit development configuration (repository-anti-corruption §1, 2026-10-04): the generic key names
// no provider, so it is not completed with MiniMax; MINIMAX_API_KEY is MiniMax by name.
test("an environment key configures a model only with its own endpoint and model; the generic key is not assumed to be MiniMax", async () => {
  const fail: Resolver = async () => assert.fail("nothing is configured");
  assert.equal(hostCompleteText({ env: { MOLIS_WORK_TEXT_API_KEY: "fixture-key" }, resolveInference: fail }), undefined);
  assert.equal(hostCompleteText({ env: { MOLIS_WORK_TEXT_API_KEY: "fixture-key", MOLIS_WORK_TEXT_BASE_URL: "https://model.example/v1" }, resolveInference: fail }), undefined);
  assert.equal(hostCompleteText({ env: { MOLIS_WORK_TEXT_API_KEY: "fixture-key", MOLIS_WORK_TEXT_MODEL: "chosen-model" }, resolveInference: fail }), undefined);
  for (const profile of ["dev", "test", "release"]) {
    const key = "fixture-key";
    const environment = { MOLIS_WORK_RELEASE_PROFILE: profile, MINIMAX_API_KEY: key };
    const complete = hostCompleteText({ env: environment, resolveInference: resolver(async input => {
      assert.equal(await input.resolveCredential(input.credential_ref), key);
      return "ok";
    }) });
    if (profile === "release") {
      assert.equal(complete, undefined);
      assert.equal(hostCompleteText({ env: { ...env(), MOLIS_WORK_RELEASE_PROFILE: profile }, resolveInference: fail }), undefined);
    } else {
      assert.ok(complete);
      assert.equal(await complete("prompt"), "ok");
    }
  }
});

test("legacy environment models do not imply vision or initialize inference for original images", async () => {
  const complete = hostCompleteText({ env: env(), resolveInference: async () => assert.fail("vision was not declared") })!;
  await assert.rejects(complete("image", { images: [{ root_path: "/unread", relative_path: "image.png" }] }), { code: "actions.model_required", text_key: "workbench.host-complete-text.model-cannot-read-images", recovery: "open_model_settings" });
});

test("bounded text uses Prologue's native protocol, fixed model, endpoint and credential reference", async () => {
  let calls = 0;
  const complete = hostCompleteText({ env: env(), resolveInference: resolver(async input => {
    calls++;
    assert.equal(input.protocol, "openai-compatible");
    assert.equal(input.endpoint, "https://model.example/v1/chat/completions");
    assert.equal(input.model, "chosen-model");
    assert.equal(input.prompt, "original material");
    assert.equal(input.max_output_tokens, undefined);
    assert.equal(input.timeout_ms, 2_147_483_647);
    assert.equal(await input.resolveCredential(input.credential_ref), "private-fixture-key");
    assert.equal(await input.resolveCredential("unrelated-ref"), null);
    return "  result  ";
  }) })!;
  assert.equal(calls, 0);
  assert.equal(await complete("original material"), "result");
  assert.equal(calls, 1);
});

test("SUP-06 a request waiting until cancelled has no Host clock and omits max_output_tokens unless configured, letting the provider default apply", async () => {
  const seen: { max_output_tokens?: number; timeout_ms?: number; signal?: AbortSignal }[] = [];
  let release: (() => void) | undefined;
  const complete = hostCompleteText({ env: env(), resolveInference: resolver(async input => {
    seen.push({ max_output_tokens: input.max_output_tokens, timeout_ms: input.timeout_ms, ...(input.signal ? { signal: input.signal } : {}) });
    if (input.prompt === "wait") await new Promise<void>(resolve => { release = resolve; });
    return "ok";
  }) })!;
  // A wait with no clock is ended by the caller's signal, so the type asks for one with "until-cancelled".
  assert.equal(await complete("sized", { timeoutMs: "until-cancelled", maxOutputTokens: "model-window", signal: new AbortController().signal }), "ok");
  // Without a per-model override, max_output_tokens is omitted so Prologue's provider default / model max applies; the timer's own longest wait stands in for no clock.
  assert.deepEqual([seen[0]!.max_output_tokens, seen[0]!.timeout_ms], [undefined, 2_147_483_647]);
  const person = new AbortController();
  const pending = complete("wait", { timeoutMs: "until-cancelled", maxOutputTokens: "model-window", signal: person.signal });
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal(seen[1]!.signal?.aborted, false, "nothing but the person ends the wait");
  person.abort(new Error("moved on"));
  await assert.rejects(pending, /moved on/);
  release();
});

// A prompt is counted in characters, like a schema's maxLength: 180_000 characters of text, a 20,000-character instruction and Pages' command line fit.
const PREVIOUS_PROMPT_LIMIT = 180_000 + 20_000 + 100, ASTRAL = "\u{1F7E2}";
const promptPort = (seen: string[]) => hostCompleteText({ env: env(), resolveInference: resolver(async input => { seen.push(input.prompt); return "ok"; }) })!;
// What pages.ai sends (plugins/native/pages/src/operations.ts:22) with a long instruction and command name: 23 characters (2 + 3 + 16 + 2) around the text.
const pagesPrompt = (text: string) => ["规".repeat(20_000), `命令：比较异同（相同点、不同点、冲突）\n\n${text}`].join("\n\n");

test("RAC-1877 a prompt is counted in characters, not UTF-16 units: 180000 two-unit characters go to the model, and so does a prompt of exactly the limit in three shapes", async () => {
  const seen: string[] = [], complete = promptPort(seen), sent = ASTRAL.repeat(180_000);
  assert.equal(sent.length, 360_000);
  assert.equal(await complete(sent), "ok");
  assert.ok(seen[0] === sent, "the model got the prompt as written");
  for (const prompt of ["a".repeat(PREVIOUS_PROMPT_LIMIT), ASTRAL.repeat(100) + "a".repeat(PREVIOUS_PROMPT_LIMIT - 100), ASTRAL.repeat(PREVIOUS_PROMPT_LIMIT)]) assert.equal(await complete(prompt), "ok");
  assert.equal(seen.length, 4);
});

test("RAC-1878 a large pages.ai prompt (an instruction, a command and 180000 characters of text) is not refused, whether its characters are one unit or two", async () => {
  const seen: string[] = [], complete = promptPort(seen);
  for (const unit of ["字", ASTRAL]) {
    const prompt = pagesPrompt(unit.repeat(180_000));
    assert.equal([...prompt].length, 180_000 + 20_000 + 23);
    assert.equal(await complete(prompt), "ok");
    assert.ok(seen.at(-1) === prompt, "the model got the prompt as written");
  }
  assert.equal(seen.length, 2);
});

test("SLIM-20-L1q large prompts and system instructions reach the chosen model intact; blank input sends nothing", async () => {
  const seen: Array<{ prompt: string; system?: string }> = [];
  const complete = hostCompleteText({ env: env(), resolveInference: resolver(async ({ prompt, system }) => {
    seen.push({ prompt, system }); return "ok";
  }) })!;
  const system = ASTRAL.repeat(64_001);
  const prompts = ["a".repeat(PREVIOUS_PROMPT_LIMIT + 1), ASTRAL.repeat(100) + "a".repeat(PREVIOUS_PROMPT_LIMIT - 99), ASTRAL.repeat(PREVIOUS_PROMPT_LIMIT + 1)];
  for (const prompt of prompts) assert.equal(await complete(prompt, { system }), "ok");
  for (const blank of ["", "   ", "\n\t "]) await assert.rejects(complete(blank), { code: "actions.input_invalid", text_key: "workbench.host-complete-text.error.prompt-required" });
  assert.deepEqual(seen, prompts.map(prompt => ({ prompt, system })));
});

test("W5-01-SHM-04 revoking a credential during Runtime initialization preserves the refusal and prevents model dispatch", async () => {
  const source = env(), entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  let calls = 0;
  const complete = hostCompleteText({ env: source, resolveInference: async () => {
    entered.resolve(); await release.promise;
    return { completeTextResult: async () => { calls++; throw new Error("must not dispatch"); } } as unknown as Client;
  } })!;
  const pending = complete("material");
  const rejected = assert.rejects(pending, error => {
    assert.ok(error instanceof ActionError);
    assert.deepEqual([error.code, error.text_key, error.recovery], ["actions.model_required", "common.error.model-required", "open_model_settings"]);
    assert.equal("execution" in error, false);
    assert.equal("validateResult" in error, false);
    return true;
  });
  await entered.promise; source.MOLIS_WORK_TEXT_API_KEY = ""; release.resolve(); await rejected;
  assert.equal(calls, 0);
});

test("a changed fixed model rejects its late result without adopting another selection", async () => {
  const source = env();
  const complete = hostCompleteText({ env: source, resolveInference: resolver(async () => {
    source.MOLIS_WORK_TEXT_MODEL = "another-model"; return "stale result";
  }) })!;
  await assert.rejects(complete("preserved material"), { code: "actions.configuration_changed", text_key: "workbench.host-complete-text.error.configuration-changed" });
});

test("empty text and private Runtime errors never become a successful or leaking business result", async () => {
  for (const text of ["", " \n "]) await assert.rejects(hostCompleteText({ env: env(), resolveInference: resolver(async () => text) })!("material"), { name: "PrologueInferenceError", code: "agent.inference.empty", text_key: "workbench.host-complete-text.error.empty-answer" });
  for (const [status, code, key] of [
    [undefined, "model_provider.provider_failed", "common.error.model-unavailable"],
    [401, "model_provider.key_rejected", "common.error.model-auth"],
    [429, "model_provider.rate_limited", "common.error.model-rate-limit"],
  ] as const) {
    const complete = hostCompleteText({ env: env(), resolveInference: resolver(async () => { throw Object.assign(new Error("private-fixture-key raw provider body"), { status }); }) })!;
    await assert.rejects(complete("material"), error => {
      assert.doesNotMatch((error as Error).message, /private-fixture-key|raw provider/);
      assert.ok(error instanceof ActionError);
      assert.deepEqual([error.code, error.text_key, "status" in error ? error.status : undefined], [code, key, status]);
      if (status) assert.match(error.message, new RegExp(String(status)));
      return true;
    });
  }
});

test("text cancellation before and after execution cannot expose a late answer", async () => {
  const before = new AbortController(); before.abort();
  await assert.rejects(hostCompleteText({ env: env(), resolveInference: async () => assert.fail("must not initialize") })!("material", { signal: before.signal }), { name: "AbortError" });
  const late = new AbortController();
  const complete = hostCompleteText({ env: env(), resolveInference: resolver(async input => {
    assert.equal(input.signal?.aborted, false); late.abort(); assert.equal(input.signal?.aborted, true); return "late answer";
  }) })!;
  await assert.rejects(complete("material", { signal: late.signal }), { name: "AbortError" });
});

test("cancelling during lazy Runtime startup releases the caller before startup finishes", async () => {
  const entered = Promise.withResolvers<void>(), ready = Promise.withResolvers<Client>();
  const controller = new AbortController();
  const complete = hostCompleteText({ env: env(), resolveInference: async () => { entered.resolve(); return ready.promise; } })!;
  const pending = complete("material", { signal: controller.signal });
  const rejected = assert.rejects(pending, { name: "AbortError" });
  await entered.promise; controller.abort(); await rejected;
  ready.resolve({ completeTextResult: async () => assert.fail("cancelled initialization dispatched a model") } as unknown as Client);
});

test("a dispatch refusal keeps its cause and says the request was not sent without exposing the check's diagnostic", async () => {
  const refused = markDispatchRefusal(new Error("private authority diagnostic"));
  const complete = hostCompleteText({ env: env(), resolveInference: resolver(async () => { throw refused; }) })!;
  await assert.rejects(complete("material"), error => {
    assert.ok(error instanceof ActionError);
    assert.equal(error.cause, refused);
    assert.deepEqual([error.code, error.text_key], ["actions.execution_failed", "workbench.host-complete-text.error.not-sent"]);
    assert.doesNotMatch(error.message, /private authority diagnostic/);
    return true;
  });
});

test("a refused credential and a failed model call leave the web exit with their code and their words", async t => {
  const failing = (failure: () => Error) => hostCompleteText({ env: env(), resolveInference: resolver(async () => { throw failure(); }) })!("material");
  const calls: Record<string, () => Error> = {
    "/credential": () => markDispatchRefusal(agentErrors.model_credential_changed("Credential changed", { key: "" })),
    "/rejected": () => Object.assign(new Error("raw provider body"), { status: 401 }),
    "/limited": () => Object.assign(new Error("raw provider body"), { status: 429 }),
    "/missing": () => Object.assign(new Error("raw provider body"), { status: 404 }),
  };
  const server = await serveNativeHttp(async (request, response, url) => {
    const failure = calls[url.pathname];
    if (!failure) return false;
    await failing(failure).then(() => assert.fail("the call was to fail"), error => sendUnhandledWebError(response, error, request));
    return true;
  });
  t.after(() => server.close());
  const zh = pageText("zh");
  for (const [path, status, code, key] of [
    ["/credential", 409, "agent.model_credential_changed", "workbench.host-complete-text.error.credential-changed"],
    ["/rejected", 403, "model_provider.key_rejected", "common.error.model-auth"],
    ["/limited", 429, "model_provider.rate_limited", "common.error.model-rate-limit"],
    ["/missing", 400, "model_provider.request_refused", "common.error.model-request-refused"],
  ] as const) {
    const answer = await server.post(path, "{}");
    assert.deepEqual([answer.status, answer.body.code, answer.body.text_key, answer.body.error], [status, code, key, zh(key)], path);
  }
});

test("a Home execution service held by another process is reported as such, not as a model failure", async () => {
  installHostUiText();
  const complete = hostCompleteText({ env: env(), resolveInference: async () => { throw Object.assign(new Error("busy"), { code: "agent.storage_busy" }); } })!;
  await assert.rejects(complete("material"), { code: "actions.service_unavailable", text_key: "workbench.host-complete-text.error.service-busy" });
});

// Decision 70 / D-34: once the model has answered, the deadline no longer drops the answer; a cancellation still does (C-09).
test("a cancellation covers the check after a model result; the deadline does not, and the answer is kept", { timeout: 5_000 }, async () => {
  for (const stop of ["cancel", "timeout"] as const) {
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
    const controller = new AbortController(); let checks = 0, calls = 0;
    const complete = hostCompleteText({ env: env(), resolveInference: resolver(async () => { calls++; return "late result"; }) })!;
    const pending = complete("material", { signal: controller.signal, timeoutMs: stop === "timeout" ? 100 : 5_000,
      beforeDispatch: async () => { if (++checks === 2) { entered.resolve(); await release.promise; } } });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const watchdog = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("result check exceeded deadline")), 2_000); });
    const settled = Promise.race([pending, watchdog]);
    try {
      await entered.promise;
      if (stop === "cancel") {
        controller.abort(new Error("explicit user cancellation"));
        await assert.rejects(settled, /explicit user cancellation/);
      } else {
        await new Promise(resolve => setTimeout(resolve, 300));
        release.resolve();
        assert.equal(await settled, "late result");
      }
      assert.equal(calls, 1);
    } finally { clearTimeout(timer); release.resolve(); }
  }
});

test("a revocation detected after the model response keeps the caller's reason", async () => {
  const refused = new Error("RESEARCH_AUTHORITY_REVOKED"); let checks = 0;
  const complete = hostCompleteText({ env: env(), resolveInference: resolver(async () => "result") })!;
  await assert.rejects(complete("material", { beforeDispatch: async () => { if (++checks === 2) throw refused; } }), error => error === refused);
});

test("D8 host text inference has no 120s wall-clock cutoff during >130s streaming and preserves partial paid output on cancel when requested", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let waitArmed = Promise.withResolvers<void>();
  const generate = hostTextGeneration({
    env: env(),
    resolveInference: async () => ({
      async completeTextResult(input) {
        input.onProgress?.({ type: "started", run_ref: { kind: "run", id: "stream-long", revision: 1 } });
        let text = "";
        for (const chunk of ["第一段，", "第二段，", "第三段。"]) {
          await new Promise<void>(resolve => {
            setTimeout(resolve, 45_000);
            waitArmed.resolve();
          });
          if (input.signal?.aborted) {
            if (input.keep_partial_on_cancel && text) {
              return { value: text, kept: "cancelled" as const, configuredModel: input.model, state: "completed" as const, run_ref: { kind: "run" as const, id: "stream-long", revision: 1 }, reportedModels: [], usage: [], attempts: [] };
            }
            throw input.signal.reason;
          }
          text += chunk;
          input.onProgress?.({ type: "text-delta", text: chunk });
        }
        return { value: text, configuredModel: input.model, state: "completed" as const, run_ref: { kind: "run" as const, id: "stream-long", revision: 1 }, reportedModels: [], usage: [], attempts: [] };
      },
      async completeText() { assert.fail("unused"); },
      async generateImages() { assert.fail("unused"); },
      async evaluateTypeSafe() { assert.fail("unused"); },
      async probeModel() { assert.fail("unused"); },
      async transcribe() { assert.fail("unused"); },
    }),
  })!;

  // Default call (omitted timeoutMs) streaming across 135s (>120s) completes intact.
  const longRun = generate("long prompt");
  for (let step = 0; step < 3; step++) {
    await waitArmed.promise;
    waitArmed = Promise.withResolvers<void>();
    t.mock.timers.tick(45_000);
  }
  const finished = await longRun;
  assert.equal(finished.value, "第一段，第二段，第三段。");
  assert.equal(finished.kept, undefined);

  // Explicit cancellation mid-stream with keepPartialOnCancel preserves the streamed prefix as kept("cancelled").
  const cancel = new AbortController();
  waitArmed = Promise.withResolvers<void>();
  const partialRun = generate("partial prompt", { signal: cancel.signal, keepPartialOnCancel: true });
  await waitArmed.promise;
  waitArmed = Promise.withResolvers<void>();
  t.mock.timers.tick(45_000);
  await waitArmed.promise;
  cancel.abort(new Error("user stopped"));
  t.mock.timers.tick(45_000);
  const partial = await partialRun;
  assert.deepEqual([partial.value, partial.kept], ["第一段，", "cancelled"]);
});

test("D8 hostTextGeneration wired to real createPrologueInference returns kept('cancelled') on mid-stream cancel and still refuses on C-09 beforeDispatch revocation", async () => {
  const { createPrologueInference } = await import("../horizontal/agent-host/dist/adapters/prologue-inference.js");
  let emitStream: ((event: { type: string; text?: string }) => void) | undefined;
  let streamReady = Promise.withResolvers<void>();
  const runtime = {
    sessions: {
      create: async () => ({
        startRun: async () => ({
          ref: { kind: "run" as const, id: "e2e-d8", revision: 1 },
          cancel: async () => {},
          subscribe(emit: (event: { type: string; text?: string }) => void) {
            emitStream = emit;
            streamReady.resolve();
            return () => {};
          },
        }),
        archive: async () => {},
      }),
    },
  };
  const inference = createPrologueInference(runtime as never, async () => ({ ref: "cred" as never, assertCurrent: async () => {} }), (_guard, work) => work());
  try {
    const generate = hostTextGeneration({ env: env(), resolveInference: async () => inference })!;

    // 1. Mid-stream cancel with keepPartialOnCancel + passing beforeDispatch returns kept("cancelled").
    let revoked = false;
    const revocation = new Error("C09_AUTHORITY_REVOKED");
    const cancel = new AbortController();
    const receipts: string[] = [];
    const pendingPartial = generate("write draft", {
      signal: cancel.signal,
      keepPartialOnCancel: true,
      beforeDispatch: () => { if (revoked) throw revocation; },
      onReceipt: r => receipts.push(r.state),
    });
    await streamReady.promise;
    emitStream!({ type: "text-delta", text: "已收到的付费片段" });
    cancel.abort(new Error("user clicked stop"));
    const partial = await pendingPartial;
    assert.deepEqual([partial.value, partial.kept, receipts], ["已收到的付费片段", "cancelled", ["cancelled"]]);

    // 2. Mid-stream C-09 revocation in beforeDispatch rejects with caller's exact error (never claims "没有发给模型" or returns revoked partial text).
    emitStream = undefined;
    streamReady = Promise.withResolvers<void>();
    const revokedCancel = new AbortController();
    const pendingRevoked = generate("write draft 2", {
      signal: revokedCancel.signal,
      keepPartialOnCancel: true,
      beforeDispatch: () => { if (revoked) throw revocation; },
    });
    await streamReady.promise;
    emitStream!({ type: "text-delta", text: "must-not-return" });
    revoked = true;
    revokedCancel.abort(new Error("revoked stop"));
    await assert.rejects(pendingRevoked, (error: unknown) => error === revocation);
  } finally {
    await inference.close();
  }
});
