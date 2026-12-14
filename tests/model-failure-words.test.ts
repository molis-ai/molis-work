import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { sendUnhandledWebError } from "@molis-ai/molis-work-app-local-host";
import { MODEL_REFUSAL_KEYS } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { PluginModelFailure } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createPrologueInference } from "../horizontal/agent-host/dist/adapters/prologue-inference.js";
import { serveNativeHttp } from "./fixtures/native-http.js";
import { modelRuntimeFixture } from "./fixtures/plugin-model-runtime.js";

// A model call the provider is why of reaches the person as that reason, in the workbench's words, through the real adapter
// boundary (agent-host's Prologue inference) and the web's own unhandled exit.

const words = (JSON.parse(readFileSync(new URL("../apps/workbench/resources/locales/zh.json", import.meta.url), "utf8")) as { messages: Record<string, string> }).messages;
const wordsOf = (reason: ModelProviderCheckReason) => words[MODEL_REFUSAL_KEYS[reason]]!;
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
  ["busy", { code: "MODEL_HTTP_ERROR", status: 429 }, "rate_limited", 429],
  ["quota", { code: "MODEL_HTTP_ERROR", status: 403, providerReason: "quota-exceeded" }, "rate_limited", 429],
  ["stream-busy", { code: "MODEL_HTTP_ERROR", retryable: true }, "rate_limited", 429],
  ["no-model", { code: "MODEL_HTTP_ERROR", status: 404, providerReason: "model-not-found" }, "request_refused", 400],
  ["refused-request", { code: "MODEL_HTTP_ERROR", status: 422 }, "request_refused", 400],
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
    assert.deepEqual([answer.status, answer.body.code, answer.body.error], [status, `model_provider.${reason}`, wordsOf(reason)], name);
    assert.ok(!JSON.stringify(answer.body).includes(SECRET), name);
  }
  // The runtime's other failures stay the generic answer: they are not the provider's.
  const other = await post("not-the-provider");
  assert.deepEqual([other.status, other.body.code, other.body.error], [500, "actions.execution_failed", words["common.error.internal"]]);
});

test("a plugin's model call the provider refuses keeps plugin.model_failed, names the reason and reaches the web exit in its words", { timeout: 120_000 },
  async t => {
    const f = await modelRuntimeFixture(t);
    for (const [status, reason] of [[401, "key_rejected"], [404, "request_refused"], [429, "rate_limited"], [503, "provider_failed"]] as const) {
      f.answer(async () => ({ text: "", status }));
      const failure = await f.invoke(async model => (await f.complete(model, {})).text).then(() => assert.fail("the call was to fail"), (error: PluginModelFailure) => error);
      assert.equal(failure.code, "plugin.model_failed", String(status));
      assert.equal(failure.details?.reason, `model_provider.${reason}`, String(status));
      const answer = await (await atTheWebExit(t, { failure }))("failure");
      assert.deepEqual([answer.body.code, answer.body.error], ["plugin.model_failed", wordsOf(reason)], String(status));
    }
  });
