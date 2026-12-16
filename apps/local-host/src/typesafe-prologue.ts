import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { modelDispatch } from "@molis-ai/molis-work-service-agent-host";
import { createTypeSafeProvider, TYPESAFE_SYSTEMONE_URL } from "@molis-ai/molis-work-module-judgment-rules";
import { resolvePrologueInference } from "./prologue-inference-host.js";

interface TypeSafeInferenceAuthority {
  resolveRule: NonNullable<Parameters<typeof createTypeSafeProvider>[1]>;
  resolveCredential(): string | null | Promise<string | null>;
  /** Current selected connection identity/revision, without a plaintext secret. */
  configuration?(): unknown;
  /** Configured endpoint URL (defaults to TYPESAFE_SYSTEMONE_URL). */
  endpoint?(): string;
}
/**
 * Native questions and probability outputs pass through unchanged; no prompt emulation. No platform clock (Decision 88 D8): the judgment
 * call waits until its caller's `signal` ends it, the connection changes or the runtime closes.
 */
export function createPrologueTypeSafeProvider(homeDirectory: string, authority: TypeSafeInferenceAuthority, resolveInference = resolvePrologueInference) {
  return createTypeSafeProvider(async ({ api_key, signal, ...request }, declared) => {
    const configuration = JSON.stringify(authority.configuration?.());
    const current = async () => {
      signal?.throwIfAborted();
      if (JSON.stringify(authority.configuration?.()) !== configuration || await authority.resolveCredential() !== api_key) throw new ActionError("actions.configuration_changed", "Judgment service connection changed", { text_key: "common.error.conflict" });
      signal?.throwIfAborted();
      return api_key;
    };
    await current();
    const inference = await resolveInference(homeDirectory);
    await current();
    const credential_ref = "typesafe:inference";
    const result = await inference.evaluateTypeSafe({ ...request, endpoint: authority.endpoint?.() || TYPESAFE_SYSTEMONE_URL,
      credential_ref, resolveCredential: ref => ref === credential_ref ? current() : null,
      signal, ...(declared ? { beforeDispatch: modelDispatch(async () => { await current(); }, declared.recordUse),
        assertDispatchCurrent: declared.assertCurrent } : {}) });
    await current();
    declared?.assertCurrent?.();
    return result;
  }, authority.resolveRule);
}
