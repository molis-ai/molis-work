import { modelRequestShape } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { PrologueInferenceError, prologueProtocolFor, type ResolvedModelSelection } from "@molis-ai/molis-work-service-agent-host";
import { resolvePrologueInference } from "./prologue-inference-host.js";
import { readErrorWord, readWorkbenchText } from "./ui-error-words.js";

/** As long as a real model call waits for its answer to begin (Prologue's own default): a model on this machine may start cold. */
const CHECK_WAIT_MS = 180_000;
/** Locale-neutral redaction marker used whenever an API key appears inside a provider probe error. */
export const REDACTED_CREDENTIAL_MARKER = "[REDACTED]";

/**
 * Whether this exact model answers now (BLIND-18): the Home runtime's one fixed, minimal probe request, with no Session, Run or storage
 * of its own. A provider reached without a key (`auth_mode: "none"`) is probed without one; a key is handed over for this probe only.
 */
export async function testConfiguredModel(selection: ResolvedModelSelection, options: { home?: string; signal?: AbortSignal } = {}) {
  const keyless = selection.provider.auth_mode === "none";
  const credentialRef = keyless ? "" : selection.provider.credential_ref || "pending-check";
  try {
    const inference = await resolvePrologueInference(options.home);
    await inference.probeModel({
      protocol: prologueProtocolFor(selection.provider.api_format), endpoint: modelRequestShape(selection.provider, "").url,
      model: selection.model.model_id, credential_ref: credentialRef,
      resolveCredential: (ref) => ref === credentialRef ? selection.api_key : null,
      timeout_ms: CHECK_WAIT_MS, ...(options.signal ? { signal: options.signal } : {}),
    });
    return { ok: true, model_id: selection.model.model_id, message: readWorkbenchText("workbench.settings-models.ready") };
  } catch (error) {
    // The check reads a failure by its code and status (`model-provider-checks.ts`): a probe's comes first, as a Run's stop reason did.
    // The check's own clock running out is a timeout too, whatever words the runtime put on it.
    const safe = error instanceof PrologueInferenceError && error.code.startsWith("MODEL_") ? `${error.code}: ${error.message}`
      : error instanceof Error && error.name === "TimeoutError" ? `MODEL_TIMEOUT: ${error.message}`
      : error instanceof Error ? error.message : readErrorWord("common.error.model-failed");
    // An empty key hides nothing; replacing "" would put the marker between every character of the message (BLIND-18).
    throw new Error(selection.api_key ? safe.replaceAll(selection.api_key, REDACTED_CREDENTIAL_MARKER) : safe);
  }
}
