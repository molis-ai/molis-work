import assert from "node:assert/strict";
import test from "node:test";

import { codingAgentManifest } from "@molis-ai/molis-work-plugin-coding";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { withDefaults } from "@molis-ai/molis-work-service-agent-host";
import { rethrowIfCancelled, rethrowIfCancelledOrDenied } from "../plugins/native/coding/dist/errors.js";

test("P1-53: cancellation and authority-revocation helpers rethrow raw AbortError and cross-realm denials", () => {
  for (const [error, matcher] of [
    [Object.assign(new Error("aborted"), { name: "AbortError" }), { name: "AbortError" }],
    [Object.assign(new Error("abort code"), { code: "ABORT_ERR" }), { code: "ABORT_ERR" }],
    [Object.assign(new Error("cross-realm revoked"), { code: "actions.authority_revoked" }), { code: "actions.authority_revoked" }],
    [Object.assign(new Error("cross-realm stopped"), { code: "actions.provider_stopped" }), { code: "actions.provider_stopped" }],
    [new Error("wrapped", { cause: Object.assign(new Error("inner"), { code: "actions.cancelled" }) }), { message: "wrapped" }],
  ] as const) {
    assert.throws(() => rethrowIfCancelled(error), matcher);
    assert.throws(() => rethrowIfCancelledOrDenied(error), matcher);
  }
  const forbidden = new ActionError("actions.forbidden", "denied", { text_key: "" });
  assert.doesNotThrow(() => rethrowIfCancelled(forbidden));
  assert.throws(() => rethrowIfCancelledOrDenied(forbidden), { code: "actions.forbidden" });
  const crossRealmForbidden = Object.assign(new Error("cross-realm"), { code: "actions.plugin_permission" });
  assert.throws(() => rethrowIfCancelledOrDenied(crossRealmForbidden), { code: "actions.plugin_permission" });
  assert.doesNotThrow(() => rethrowIfCancelledOrDenied(new Error("ordinary failure")));
});

test("P1-93: Coding goes by the platform's line for a full window, like the rest", () => {
  assert.equal(withDefaults(codingAgentManifest).conversation.full.window_ratio, 0.9);
});
