import assert from "node:assert/strict";
import test from "node:test";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { PrologueInferenceError, type ResolvedModelSelection } from "@molis-ai/molis-work-service-agent-host";
import { assertMcpToolAllowed, requireMcpRuntimeContextHost } from "../apps/local-host/dist/mcp-authority.js";
import { REDACTED_CREDENTIAL_MARKER, testConfiguredModel } from "../apps/local-host/dist/model-provider-test.js";
import { bindPrologueInference } from "../apps/local-host/dist/prologue-inference-host.js";
import { resolveActionErrorText } from "../apps/local-host/dist/ui-error-words.js";
import { runWithLocale } from "../apps/local-host/dist/web-locale.js";
import type { RuntimeProjectConnection } from "../apps/local-host/dist/runtime-project-connection.js";

const HAN = /\p{Script=Han}/u;

test("MCP authority errors follow the active locale while preserving codes and flat details", () => {
  const conn = (observeResult: "ok" | "refresh_required", explicit = false) =>
    ({ explicit, observe: () => observeResult }) as unknown as RuntimeProjectConnection;
  const host = {
    nativeRuntimeSessionId: "sess-1",
    runtimeContext: { host_declares_stable: true, stable_work_context_id: "sess-1" },
  } as never;
  const catalog = {
    entries: [{ definition: { name: "notes_read" } }],
    known_names: new Set(["notes_read", "disabled_tool"]),
    home_scoped_names: new Set<string>(),
  } as never;

  runWithLocale("en", () => {
    // 1. context_refresh_required preserves code, kind, text_key, and flat details without Chinese prose
    assert.throws(
      () => assertMcpToolAllowed(
        { audience: "runtime", connectionState: conn("refresh_required"), runtimeConnection: {} as never, runtimeContextHost: host },
        "notes_read",
        { runtimeSessionId: null, runtimeSessionIdSource: null },
        catalog,
      ),
      (error: unknown) => {
        assert.ok(error instanceof ActionError);
        assert.equal(error.code, "mcp.context_refresh_required");
        assert.equal(error.kind, "conflict");
        assert.equal(error.text_key, "common.error.conflict");
        assert.equal(HAN.test(error.message), false, `unexpected Han in English locale: ${error.message}`);
        assert.deepEqual(error.details, {
          next_action: "context_resolve_then_retry",
          requires_bind: false,
          requires_user_confirmation: false,
          retry_same_idempotency_key: true,
          retry_when_context_status: "bound",
        });
        return true;
      },
    );

    // 2. connection_incomplete
    assert.throws(
      () => assertMcpToolAllowed(
        { audience: "runtime", connectionState: conn("ok", true), runtimeConnection: null, runtimeContextHost: host },
        "notes_read",
        { runtimeSessionId: null, runtimeSessionIdSource: null },
        catalog,
      ),
      (error: unknown) => {
        assert.ok(error instanceof ActionError);
        assert.equal(error.code, "mcp.connection_incomplete");
        assert.equal(error.text_key, "common.error.connection-required");
        assert.equal(HAN.test(error.message), false);
        return true;
      },
    );

    // 3. tool_unknown & tool_disabled & context_host_missing
    assert.throws(
      () => assertMcpToolAllowed(
        { audience: "runtime", connectionState: conn("ok", true), runtimeConnection: {} as never, runtimeContextHost: host },
        "unknown_tool",
        { runtimeSessionId: null, runtimeSessionIdSource: null },
        catalog,
      ),
      (error: unknown) => error instanceof ActionError && error.code === "mcp.tool_unknown" && !HAN.test(error.message),
    );
    assert.throws(
      () => assertMcpToolAllowed(
        { audience: "runtime", connectionState: conn("ok", true), runtimeConnection: {} as never, runtimeContextHost: host },
        "disabled_tool",
        { runtimeSessionId: null, runtimeSessionIdSource: null },
        catalog,
      ),
      (error: unknown) => error instanceof ActionError && error.code === "mcp.tool_disabled" && !HAN.test(error.message),
    );
    assert.throws(
      () => requireMcpRuntimeContextHost({ runtimeContextHost: null }),
      (error: unknown) => error instanceof ActionError && error.code === "mcp.context_host_missing" && !HAN.test(error.message),
    );
  });

  // 4. The same refusal switches wording with the locale; code and details stay the same.
  const refusal = (locale: "en" | "zh") => runWithLocale(locale, () => {
    try {
      assertMcpToolAllowed(
        { audience: "runtime", connectionState: conn("ok", true), runtimeConnection: {} as never, runtimeContextHost: host },
        "disabled_tool",
        { runtimeSessionId: null, runtimeSessionIdSource: null },
        catalog,
      );
    } catch (error) {
      assert.ok(error instanceof ActionError);
      return error;
    }
    assert.fail("disabled tool must be refused");
  });
  const en = refusal("en");
  const zh = refusal("zh");
  assert.equal(zh.code, en.code);
  assert.deepEqual(zh.details, en.details);
  assert.ok(en.message.length > 0 && zh.message.length > 0);
  assert.equal(zh.message, en.message);
  assert.equal(zh.text_key, "common.error.unavailable");
  assert.equal(en.text_key, zh.text_key);
  const messages = ["zh", "en", "ja"].map(locale => resolveActionErrorText(zh, locale));
  assert.ok(messages.every(words => words && words !== zh.message));
  assert.equal(new Set(messages).size, 3, "refusal wording must follow the active locale");
});

test("BLIND-18 model-provider-test redacts secrets with locale-neutral [REDACTED] and words its result in the active locale", async t => {
  assert.equal(REDACTED_CREDENTIAL_MARKER, "[REDACTED]");

  const selection = (apiKey: string, authMode: "key" | "none" = "key"): ResolvedModelSelection => ({
    provider: {
      provider_id: "test-provider",
      display_name: "Test Provider",
      api_format: "openai-chat-completions",
      base_url: "http://127.0.0.1:11434/v1",
      enabled: true,
      auth_mode: authMode,
      credential_ref: authMode === "none" ? "" : "cred-1",
      prompt_cache: "off",
      models: [{ model_id: "test-model", enabled: true }],
    },
    model: { model_id: "test-model", enabled: true },
    api_key: apiKey,
  } as ResolvedModelSelection);

  const fakeHome = `/tmp/molis-model-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let behavior: "ok" | "leak" | "keyless-error" = "ok";
  const release = bindPrologueInference(fakeHome, {
    probeModel: async () => {
      if (behavior === "leak") {
        throw new PrologueInferenceError("MODEL_AUTH", "Invalid header sk-secret-token-999 rejected");
      }
      if (behavior === "keyless-error") {
        throw new Error("connection refused: private provider response");
      }
    },
  } as never);
  t.after(release);

  // 1. Success returns localized non-hardcoded message
  const okEn = await runWithLocale("en", () => testConfiguredModel(selection("sk-secret-token-999"), { home: fakeHome }));
  assert.equal(okEn.ok, true);
  assert.equal(okEn.model_id, "test-model");
  assert.equal(HAN.test(okEn.message), false, `unexpected Han in English locale: ${okEn.message}`);
  const okZh = await runWithLocale("zh", () => testConfiguredModel(selection("sk-secret-token-999"), { home: fakeHome }));
  assert.equal(okZh.ok, true);
  assert.notEqual(okZh.message, okEn.message, "success wording must follow the active locale");

  // 2. Non-empty key is redacted with [REDACTED] (never [凭据已隐藏])
  behavior = "leak";
  await assert.rejects(
    testConfiguredModel(selection("sk-secret-token-999"), { home: fakeHome }),
    (error: unknown) => {
      assert.ok(error instanceof PrologueInferenceError);
      assert.equal(error.sdk_code, "MODEL_AUTH");
      assert.equal(error.message.includes("sk-secret-token-999"), false, "secret key must never leak");
      assert.equal(error.message.includes("[凭据已隐藏]"), false, "hardcoded Chinese redaction marker must be gone");
      assert.ok(error.message.includes("[REDACTED]"), `expected [REDACTED] in: ${error.message}`);
      return true;
    },
  );

  // 3. A keyless probe has no credential marker and exposes none of the provider’s reply.
  behavior = "keyless-error";
  await assert.rejects(
    testConfiguredModel(selection("", "none"), { home: fakeHome }),
    (error: unknown) => {
      assert.ok(error instanceof PrologueInferenceError);
      assert.equal(error.code, "agent.inference.failed");
      assert.equal(error.sdk_code, "agent.inference.failed");
      assert.ok(error.message.length > 0);
      assert.doesNotMatch(error.message, /connection refused|private provider response|\[REDACTED\]|\p{Script=Han}/u);
      return true;
    },
  );
});
