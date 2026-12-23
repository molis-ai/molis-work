import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { sendUnhandledWebError } from "@molis-ai/molis-work-app-local-host";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { MODEL_FAILURE_TEXT_KEYS, modelFailureRecovery, type ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { PluginModelFailure } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isPluginRaised } from "@molis-ai/molis-work-plugin-runtime";
import { createPrologueInference } from "../horizontal/agent-host/dist/adapters/prologue-inference.js";
import { receiveError, sendError } from "../apps/local-host/dist/extension-host/marshal.js";
import { serveNativeHttp } from "./fixtures/native-http.js";
import { modelRuntimeFixture } from "./fixtures/plugin-model-runtime.js";

// A model call the provider is why of reaches the person as that reason, in the workbench's words, through the real adapter
// boundary (agent-host's Prologue inference) and the web's own unhandled exit.

const words = (JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;
const wordsOf = (reason: ModelProviderCheckReason) => words[MODEL_FAILURE_TEXT_KEYS[reason]]!;
const SECRET = "sk-secret-0123456789";

/** The web exit's answer to each failure, as the person's browser gets it. */
async function atTheWebExit(t: TestContext, failures: Readonly<Record<string, unknown>>) {
  const server = await serveNativeHttp(async (request, response, url) => {
    sendUnhandledWebError(response, failures[url.pathname.slice(1)], request);
    return true;
  });
  t.after(() => server.close());
  return (name: string) => server.post(`/${name}`, "{}");
}

/** What the runtime raises for a failed call: its code, status and closed `providerReason`; the message is the provider's. */
const RAISED: ReadonlyArray<readonly [name: string, raised: Record<string, unknown>, reason: ModelProviderCheckReason, status: number]> = [
  ["key", { code: "MODEL_HTTP_ERROR", status: 401 }, "key_rejected", 403],
  ["key-said", { code: "MODEL_HTTP_ERROR", status: 400, providerReason: "auth-invalid" }, "key_rejected", 403],
  ["key-body", { code: "MODEL_HTTP_ERROR", status: 400, bodyRejected: true }, "key_rejected", 403],
  // A key the provider knows but does not let use this model: the runtime labels it auth-invalid too, the status tells them apart.
  ["no-permission", { code: "MODEL_HTTP_ERROR", status: 403 }, "permission_denied", 403],
  ["no-permission-said", { code: "MODEL_HTTP_ERROR", status: 403, providerReason: "auth-invalid" }, "permission_denied", 403],
  ["busy", { code: "MODEL_HTTP_ERROR", status: 429 }, "rate_limited", 429],
  // An exhausted account is not a wait: the same 429 with the provider's quota label, or a 402, says the quota is gone.
  ["quota", { code: "MODEL_HTTP_ERROR", status: 403, providerReason: "quota-exceeded" }, "quota_exhausted", 429],
  ["quota-429", { code: "MODEL_HTTP_ERROR", status: 429, providerReason: "quota-exceeded" }, "quota_exhausted", 429],
  ["payment", { code: "MODEL_HTTP_ERROR", status: 402 }, "quota_exhausted", 429],
  // The runtime marks any passing trouble retryable, so without a status it is not read as throttling.
  ["stream-retryable", { code: "MODEL_HTTP_ERROR", retryable: true }, "provider_failed", 502],
  ["no-model", { code: "MODEL_HTTP_ERROR", status: 404, providerReason: "model-not-found" }, "request_refused", 400],
  ["refused-request", { code: "MODEL_HTTP_ERROR", status: 422 }, "request_refused", 400],
  ["not-registered", { code: "MODEL_NOT_FOUND" }, "request_refused", 400],
  ["parameter", { code: "MODEL_PARAM_UNSUPPORTED" }, "request_refused", 400],
  ["protocol", { code: "MODEL_PROTOCOL_UNSUPPORTED" }, "request_refused", 400],
  ["request", { code: "MODEL_REQUEST_INVALID" }, "request_refused", 400],
  ["server", { code: "MODEL_HTTP_ERROR", status: 500 }, "provider_failed", 502],
  ["stream-failed", { code: "MODEL_HTTP_ERROR" }, "provider_failed", 502],
  ["network", { code: "MODEL_NETWORK_FAILED" }, "unreachable", 503],
  ["refused-connection", { code: "MODEL_CONNECTION_REFUSED" }, "unreachable", 503],
  ["no-host", { code: "MODEL_HOST_NOT_FOUND" }, "unreachable", 503],
  ["keyless", { code: "MODEL_KEYLESS_REMOTE" }, "keyless_remote", 400],
  ["timeout", { code: "MODEL_TIMEOUT" }, "timed_out", 504],
  ["quiet", { code: "MODEL_NETWORK_FAILED", stop_category: "model-idle" }, "timed_out", 504],
  ["bad-answer", { code: "MODEL_RESPONSE_INVALID" }, "response_invalid", 502],
  ["too-long", { code: "MODEL_HTTP_ERROR", status: 400, providerReason: "context-overflow" }, "context_overflow", 413],
  ["too-large", { code: "MODEL_HTTP_ERROR", status: 413 }, "context_overflow", 413],
  ["budget", { code: "CONTEXT_BUDGET_EXCEEDED" }, "context_overflow", 413],
  ["declined", { code: "MODEL_REFUSED" }, "content_refused", 502],
  ["cut-off", { code: "MODEL_OUTPUT_TRUNCATED" }, "output_truncated", 502],
];

test("each reason a provider fails a call for reaches the web exit with its own code and words, never the provider's text", async t => {
  let raised: Record<string, unknown> = {};
  const runtime = { typesafe: { evaluate: async () => { throw Object.assign(new Error(`provider said ${SECRET}`), raised); } } };
  const inference = createPrologueInference(runtime as never, async () => ({ ref: undefined, assertCurrent: async () => {} }), (_guard, work) => work());
  t.after(() => inference.close());
  const failures: Record<string, unknown> = {};
  for (const [name, shape] of [...RAISED, ["not-the-provider", { code: "STORAGE_UNAVAILABLE" }] as const]) {
    raised = shape;
    failures[name] = await inference.evaluateTypeSafe({ endpoint: "https://example.com/v1", model: "m", state: "s", questions: {}, credential_ref: "",
      resolveCredential: () => null }).then(() => assert.fail(`${name}: the call was to fail`), (error: unknown) => error);
  }
  const post = await atTheWebExit(t, failures);
  for (const [name, , reason, status] of RAISED) {
    const answer = await post(name);
    assert.deepEqual([answer.status, answer.body.code, answer.body.error, answer.body.recovery], [status, `model_provider.${reason}`, wordsOf(reason),
      modelFailureRecovery(reason)], name);
    assert.ok(!JSON.stringify(answer.body).includes(SECRET), name);
  }
  // The runtime's other failures stay the generic answer: they are not the provider's.
  const other = await post("not-the-provider");
  assert.deepEqual([other.status, other.body.code, other.body.error], [500, "actions.execution_failed", words["common.error.internal"]]);
});

test("104-2 each provider reason offers the step that fixes it, and never a retry where sending again cannot help", () => {
  assert.deepEqual(Object.fromEntries(Object.keys(MODEL_FAILURE_TEXT_KEYS).map(reason => [reason, modelFailureRecovery(reason as ModelProviderCheckReason) ?? null])), {
    key_rejected: "open_model_settings", permission_denied: "open_model_settings", quota_exhausted: "open_model_settings",
    request_refused: "open_model_settings", keyless_remote: "open_model_settings", check_failed: "open_model_settings",
    rate_limited: "retry", provider_failed: "retry", unreachable: "retry", timed_out: "retry", response_invalid: "retry",
    context_overflow: "adjust_materials", content_refused: null, output_truncated: null,
  });
});

test("a plugin's model call the provider refuses keeps plugin.model_failed, names the reason and reaches the web exit in its words", { timeout: 120_000 },
  async t => {
    const f = await modelRuntimeFixture(t);
    // The Host offers only a step that repeats nothing: it cannot tell whether the plugin's action wrote anything before the call failed.
    for (const [status, reason, step] of [[401, "key_rejected", "open_model_settings"], [403, "permission_denied", "open_model_settings"],
      [404, "request_refused", "open_model_settings"], [429, "rate_limited", undefined], [503, "provider_failed", undefined]] as const) {
      f.answer(async () => ({ text: "", status }));
      const failure = await f.invoke(async model => (await f.complete(model, {})).text).then(() => assert.fail("the call was to fail"), (error: PluginModelFailure) => error);
      assert.equal(failure.code, "plugin.model_failed", String(status));
      assert.equal(failure.details?.reason, `model_provider.${reason}`, String(status));
      // The Host's own refusal passes the plugin's door as it was raised: the reason as data, the Host's words for it by key.
      assert.equal(failure.text_key, MODEL_FAILURE_TEXT_KEYS[reason], String(status));
      // As the extension process copies it: a new object with the same code and details, which no door attributes.
      const post = await atTheWebExit(t, { failure, copied: receiveError(sendError(failure)) });
      for (const exit of ["failure", "copied"]) {
        const answer = await post(exit);
        assert.deepEqual([answer.body.code, answer.body.error, answer.body.recovery], ["plugin.model_failed", wordsOf(reason), step], `${status} ${exit}`);
      }
    }
    // A plugin naming the Host's model words for its own refusal is stripped of them at its door.
    const forged = await f.invoke(async () => {
      throw new ActionError("plugin.broken", "forged", { text_key: MODEL_FAILURE_TEXT_KEYS.key_rejected });
    }).then(() => assert.fail("the call was to fail"), (error: unknown) => error);
    const answer = await (await atTheWebExit(t, { forged }))("forged");
    // It gave way to its kind's shared sentence (decision 97: the body names the key whose words it shows).
    assert.equal(answer.body.text_key, "common.error.invalid");
    assert.notEqual(answer.body.error, wordsOf("key_rejected"));

    // A forged ActionError thrown inside the plugin's own `onText` streaming callback is NEVER vouched or read as a provider reason.
    f.answer(async () => ({ text: "delta" }));
    const onTextSpoof = await f.invoke(async model => (await f.complete(model, {
      onText: () => {
        throw new ActionError("plugin.model_failed", "spoof from onText", {
          kind: "forbidden",
          text_key: "workbench.agent-review.authority-ended",
          details: { reason: "model_provider.key_rejected" },
        });
      },
    })).text).then(() => assert.fail("the call was to fail"), (error: unknown) => error);
    assert.equal(isPluginRaised(onTextSpoof), true, "onText callback refusal stays plugin-raised");
    const onTextAnswer = await (await atTheWebExit(t, { onTextSpoof }))("onTextSpoof");
    assert.equal(onTextAnswer.body.error, words["common.error.forbidden"]);
    assert.equal(onTextAnswer.body.recovery, undefined, "onText spoof must not offer open_model_settings");

    // Non-`model_provider.*` Host refusals from `plugin-model-service.ts` (e.g., model disabled -> actions.model_required) are vouched.
    await f.save(false);
    const missingModel = await f.invoke(async model => (await f.complete(model, {})).text)
      .then(() => assert.fail("the call was to fail"), (error: unknown) => error);
    assert.equal(isPluginRaised(missingModel), false, "Host model_required refusal passes plugin door vouched");
    const missingAnswer = await (await atTheWebExit(t, { missingModel }))("missingModel");
    assert.deepEqual([missingAnswer.body.code, missingAnswer.body.error, missingAnswer.body.recovery],
      ["actions.model_required", words["common.error.model-required"], "open_model_settings"]);
  });
