import { hearGateway } from "./prologue-gateway-answers.js";
import { OPENAI_TRANSCRIPTIONS, type Runtime, type ExactRef, type ModelDispatchAttempt, type ModelProtocol, type ModelTarget } from "@prologue/sdk";
import { PrologueInferenceError, markDispatchRefusal, type PrologueAttemptReceipt, type PrologueCredentialInput, type PrologueInferenceClient, type PrologueTextInput, type PrologueTextResult } from "../inference.js";
import { dispatchParts } from "../model-dispatch.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { DEFAULT_MODEL_IDLE_MINUTES } from "@molis-ai/molis-work-contracts/services/models";
import { modelIdleMsOf } from "./prologue-common.js";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { constants as bufferLimits } from "node:buffer";
import { untilAborted } from "@molis-ai/molis-work-plugin-sdk/execution";
import type { DispatchControl } from "./prologue-node-kit.js";
import { type InferenceWait, type TextRunStarter, type TrackTextRun, inferenceMaterialReader, inferenceRefusal, runTextCompletion, safeError } from "./prologue-inference-text.js";

export { inferenceMaterialReader, type TrackTextRun };

/** The largest recording the runtime sends in one transcription. */
export const TRANSCRIPTION_MAX_BYTES: number = OPENAI_TRANSCRIPTIONS.maxAudioBytes;

type CredentialResolver = (input: PrologueCredentialInput, signal: AbortSignal) => Promise<{ ref: ExactRef<"credential"> | undefined; assertCurrent(): Promise<void> }>;

type ExecutionInput = PrologueCredentialInput & Pick<PrologueTextInput, "keep_partial_on_cancel" | "fallback" | "endpoint" | "model"> & { protocol?: string };

interface ExecutionHost {
  readonly credential: CredentialResolver;
  readonly withDispatchGuard: <T>(guard: DispatchControl, operation: () => Promise<T>) => Promise<T>;
  readonly modelIdleMinutes?: () => number | undefined;
  readonly isClosed: () => boolean;
}

type ExecutionOperation<T> = (
  ref: ExactRef<"credential"> | undefined,
  check: () => Promise<void>,
  checkAuthorityOnly: () => Promise<void>,
  fallback: readonly ModelTarget[],
  targetOf: (callId: string) => PrologueAttemptReceipt["target"],
  modelIdleMs: number | undefined,
) => Promise<T>;

async function executeWithCredentials<T>(host: ExecutionHost, input: ExecutionInput, wait: InferenceWait, operation: ExecutionOperation<T>): Promise<T> {
  const { check, sent } = dispatchParts(input.beforeDispatch);
  const prepared = await untilAborted(host.credential({ ...input, beforeDispatch: check }, wait.signal), wait.signal);
  // Each backup brings its own key (104-1). Before each send to it, its key and the caller's own check of it are run again, as the
  // primary's are before every send: a backup switched off, removed or given a new key during the default's retries is never sent to.
  const fallback: ModelTarget[] = [];
  const destinations = new Map<string, PrologueAttemptReceipt["target"]>();
  const targetOf = (id: string) => destinations.get(id) ?? (fallback.length ? "indeterminate" : "primary");
  const backupChecks: Array<() => Promise<void>> = [];
  for (const target of input.fallback ?? []) {
    const { ref, assertCurrent } = await untilAborted(host.credential({ credential_ref: target.credential_ref, resolveCredential: input.resolveCredential }, wait.signal), wait.signal);
    fallback.push({ protocol: target.protocol as ModelProtocol, endpoint: target.endpoint, model: target.model, ...(ref ? { credentialRef: ref } : {}) });
    backupChecks.push(async () => { await assertCurrent(); target.assertCurrent?.(); });
  }
  let refused: Error | undefined;
  const checkAuthorityOnly = async () => {
    wait.closeSignal.throwIfAborted();
    try {
      await untilAborted(prepared.assertCurrent(), wait.closeSignal);
      wait.closeSignal.throwIfAborted();
      await untilAborted(Promise.resolve(check?.()), wait.closeSignal);
      wait.closeSignal.throwIfAborted();
    } catch (error) { if (!wait.closeSignal.aborted && error instanceof Error) refused = markDispatchRefusal(error); throw error; }
  };
  const guard = async () => {
    const signal = wait.signal;
    try { signal.throwIfAborted(); await untilAborted(prepared.assertCurrent(), signal); signal.throwIfAborted(); await untilAborted(Promise.resolve(check?.()), signal); signal.throwIfAborted(); }
    catch (error) { if (!signal.aborted && error instanceof Error) refused = markDispatchRefusal(error); throw error; }
  };
  try {
    await guard();
    const modelIdleMs = modelIdleMsOf(wait.timeoutMs >= MAX_TIMER_MS ? host.modelIdleMinutes?.() ?? DEFAULT_MODEL_IDLE_MINUTES : undefined);
    const runBackupCheck = async (backupCheck: () => Promise<void>) => {
      try { await untilAborted(backupCheck(), wait.signal); }
      catch (error) { if (!wait.signal.aborted && error instanceof Error) refused = markDispatchRefusal(error); throw error; }
    };
    const approveModelAttempt = async (attempt: ModelDispatchAttempt) => {
      if (!fallback.length) return;
      const route = attempt.route;
      if (!route) {
        destinations.set(attempt.callId, "indeterminate");
        const unexpected = inferenceRefusal("agent.inference.fallback_mismatch", "Missing route on model dispatch attempt", { key: "common.error.unavailable" });
        refused = markDispatchRefusal(unexpected);
        throw unexpected;
      }
      destinations.set(attempt.callId, route);
      if (route === "primary") return;
      const backupCheck = attempt.fallbackIndex === undefined ? undefined : backupChecks[attempt.fallbackIndex];
      if (!backupCheck) {
        const unexpected = inferenceRefusal("agent.inference.fallback_mismatch", "Unexpected fallback attempt for target", { key: "common.error.unavailable" });
        refused = markDispatchRefusal(unexpected);
        throw unexpected;
      }
      await runBackupCheck(backupCheck);
    };
    return await host.withDispatchGuard({ beforeEffect: guard, bindModelDispatch: () => sent, approveModelAttempt, ...(modelIdleMs === undefined ? {} : { modelIdleMs }), assertCurrent: () => { wait.signal.throwIfAborted(); input.assertDispatchCurrent?.(); if (host.isClosed()) throw inferenceRefusal("agent.inference.closed", "Inference service is closed", { key: "common.error.unavailable" }); } },
      async () => {
        const value = await operation(prepared.ref, guard, checkAuthorityOnly, fallback, targetOf, modelIdleMs);
        wait.answered();
        if (input.keep_partial_on_cancel && typeof value === "object" && value !== null && (value as { kept?: string }).kept === "cancelled") {
          await checkAuthorityOnly();
        } else {
          await guard();
        }
        return value;
      });
  } catch (error) { throw refused ?? error; }
}

async function generateInferenceImages(runtime: Runtime, input: Parameters<PrologueInferenceClient["generateImages"]>[0], wait: InferenceWait, credentialRef: ExactRef<"credential"> | undefined) {
  // R8: Prologue names the Gemini image wire protocol "gemini". Only this SDK boundary uses its spelling.
  const receipt = await runtime.images.generate({ protocol: input.protocol === "gemini-images" ? "gemini" : input.protocol, endpoint: input.endpoint, model: input.model,
    credentialRef, prompt: input.prompt,
    ...(input.size ? { size: input.size as `${number}x${number}` } : {}),
    ...(input.aspect_ratio ? { aspectRatio: input.aspect_ratio as `${number}:${number}` } : {}), timeoutMs: wait.timeoutMs, signal: wait.signal });
  // The pictures exist and are paid for: reading them out is no longer the clock's to stop.
  wait.answered();
  const signal = wait.signal;
  const images: { bytes: Uint8Array; mime?: string }[] = [];
  try {
    // Every size is checked against the caller's cap before the first buffer: a batch that does not fit is refused whole, nothing read.
    const cap = input.output, sizes: number[] = [];
    let total = 0;
    if (cap && receipt.images.length > cap.max_images) throw inferenceRefusal("agent.inference.image_too_large", "Image count exceeds the delivery limit", { key: "workbench.agent-host.error.image-count", args: { limit: cap.max_images } });
    for (const ref of receipt.images) {
      const size = runtime.resources.inspect(ref)?.byteLength;
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0 || size > bufferLimits.MAX_LENGTH) throw inferenceRefusal("agent.inference.image_invalid", "Invalid output image size", { key: "common.error.upstream" });
      sizes.push(size); total += size;
      if (cap && (size > cap.max_image_bytes || total > cap.max_total_bytes)) throw inferenceRefusal("agent.inference.image_too_large", "Image exceeds the delivery byte limit", { key: "workbench.agent-host.error.image-output-limit" });
    }
    for (const [index, ref] of receipt.images.entries()) {
      signal.throwIfAborted();
      const bytes = new Uint8Array(sizes[index]!);
      for (let offset = 0; offset < bytes.length;) {
        const want = Math.min(64 * 1024, bytes.length - offset), chunk = await runtime.resources.readChunk(ref, offset, want);
        signal.throwIfAborted();
        // A short chunk is allowed; one that moves nowhere, reads past what was asked, or says it is done before the announced size is not.
        if (chunk.offset !== offset || !chunk.bytes.length || chunk.bytes.length > want || (chunk.done && offset + chunk.bytes.length !== bytes.length)) throw inferenceRefusal("agent.inference.image_invalid", "Incomplete output image", { key: "common.error.upstream" });
        bytes.set(chunk.bytes, offset); offset += chunk.bytes.length;
      }
      images.push({ bytes });
    }
    return images;
  } finally { for (const ref of receipt.images) await runtime.resources.revoke(ref); }
}

async function transcribeInferenceAudio(runtime: Runtime, input: Parameters<PrologueInferenceClient["transcribe"]>[0], wait: InferenceWait, credentialRef: ExactRef<"credential"> | undefined) {
  const bytes = input.recording;
  const stage = runtime.resources.stage({ mediaKind: "binary", byteLength: bytes.byteLength, label: "dictation" });
  stage.write(bytes);
  const audio = stage.publish().ref;
  let text: ExactRef<"resource"> | undefined;
  try {
    // `json`: only the words are used, and some models of this wire take no other answer.
    const receipt = await runtime.speech.transcribe({ protocol: input.protocol, endpoint: input.endpoint, model: input.model, audio, responseFormat: "json",
      ...(credentialRef ? { credentialRef } : { auth: "none" as const }), ...(input.language ? { language: input.language } : {}), timeoutMs: wait.timeoutMs, signal: wait.signal,
      ...(input.onUsage ? { onUsage: input.onUsage } : {}) });
    text = receipt.ref;
    return receipt.text;
  } finally {
    await runtime.resources.revoke(audio);
    if (text) await runtime.resources.revoke(text);
  }
}

// The key a check is made with may not be saved yet: it is written for this probe alone and destroyed when the probe ends, so a
// failed check leaves no key behind (it never goes through the bridge's cache of saved keys). A model reached without a key gets none.
async function probeInferenceModel(runtime: Runtime, probed: Map<string, ExactRef<"model">>, input: Parameters<PrologueInferenceClient["probeModel"]>[0], signal: AbortSignal, timeoutMs: number) {
  await untilAborted(Promise.resolve(input.beforeDispatch?.()), signal);
  const key = input.credential_ref === "" ? null : await untilAborted(Promise.resolve(input.resolveCredential(input.credential_ref)), signal);
  if (input.credential_ref !== "" && !key?.trim()) throw inferenceRefusal("agent.inference.credential_unavailable", "Model credential unavailable", { key: "workbench.agent-host.error.credential-missing" });
  const target = JSON.stringify([input.protocol, input.endpoint, input.model]);
  let ref = probed.get(target);
  if (!ref) {
    ref = runtime.models.register({ name: `probe:${input.model}`, protocol: input.protocol as ModelProtocol, endpoint: input.endpoint, model: input.model,
      purposes: [], capabilities: { structuredOutput: false, promptCache: false, tools: false } }).ref;
    runtime.models.setDisabled(ref, true);
    probed.set(target, ref);
  }
  let credentialRef: ExactRef<"credential"> | undefined;
  try {
    if (key) {
      const bytes = new TextEncoder().encode(key);
      try { credentialRef = (await runtime.credentials.write({ label: "molis-model-check", secret: { plaintext: bytes } })).ref; }
      finally { bytes.fill(0); }
    }
    signal.throwIfAborted();
    const outcome = await runtime.probeModel({ ref, ...(credentialRef ? { credentialRef } : {}), signal, timeoutMs });
    // The probe hands back only its reason: a provider's refusal names its status as `(401` / `(429,`, anything else did not get through.
    // Decision 90: this SDK probe returns third-party diagnostic text only. Classify its transport errors here so the Host uses codes.
    if (!outcome.reachable) {
      const why = outcome.why ?? "", status = outcome.httpStatus ?? (Number(/\((\d{3})[,)]/.exec(why)?.[1] ?? 0) || undefined);
      const transportCode = /needs a credential/u.test(why) ? "MODEL_KEYLESS_REMOTE"
        : /timed?[ -]?out|aborted due to timeout|UND_ERR_(?:HEADERS|BODY)_TIMEOUT/iu.test(why) ? "MODEL_TIMEOUT"
        : /\bECONNREFUSED\b/u.test(why) ? "MODEL_CONNECTION_REFUSED"
        : /\b(?:ENOTFOUND|EAI_AGAIN)\b|could not be resolved/iu.test(why) ? "MODEL_HOST_NOT_FOUND" : undefined;
      const code = status ? "MODEL_HTTP_ERROR"
        : outcome.code === "HOST_RESPONSE_INVALID" ? (transportCode ?? outcome.code)
        : outcome.code && outcome.code !== "MODEL_NETWORK_FAILED" ? outcome.code
        : (transportCode ?? "MODEL_NETWORK_FAILED");
      throw new PrologueInferenceError(code, "Model probe failed", status);
    }
  } finally { if (credentialRef) await runtime.credentials.destroy(credentialRef).catch(() => undefined); }
}

/** Borrows the owning Runtime; never constructs a Host or a second model execution path. */
export function createPrologueInference(runtime: Runtime,
  credential: CredentialResolver,
  withDispatchGuard: <T>(guard: DispatchControl, operation: () => Promise<T>) => Promise<T>,
  trackTextRun?: TrackTextRun,
  budgets = DEFAULT_ASSISTANT_BUDGETS,
  modelIdleMinutes?: () => number | undefined,
): PrologueInferenceClient & { close(): Promise<void> } {
  const active = new Map<AbortController, Promise<unknown>>();
  // One disabled catalog entry per probed target: a probe needs an exact model, and a disabled one is never chosen by purpose.
  const probed = new Map<string, ExactRef<"model">>();
  let closed = false;
  const host: ExecutionHost = { credential, withDispatchGuard, modelIdleMinutes, isClosed: () => closed };
  const bounded = <T>(input: { signal?: AbortSignal; timeout_ms?: number; keep_partial_on_cancel?: boolean }, operation: (wait: InferenceWait) => Promise<T>): Promise<T> => {
    if (closed) return Promise.reject(inferenceRefusal("agent.inference.closed", "Inference service is closed", { key: "common.error.unavailable" }));
    if (input.timeout_ms !== undefined && (!Number.isFinite(input.timeout_ms) || input.timeout_ms <= 0)) {
      return Promise.reject(inferenceRefusal("agent.inference.invalid_timeout", "Invalid inference timeout", { key: "common.error.invalid" }));
    }
    const timeoutMs = input.timeout_ms === undefined || input.timeout_ms >= MAX_TIMER_MS ? MAX_TIMER_MS : input.timeout_ms;
    const controller = new AbortController();
    const signal = input.signal ? AbortSignal.any([controller.signal, input.signal]) : controller.signal;
    const deadline = timeoutMs < MAX_TIMER_MS ? AbortSignal.timeout(timeoutMs) : undefined;
    const expire = () => controller.abort(deadline!.reason);
    const answered = () => deadline?.removeEventListener("abort", expire);
    deadline?.addEventListener("abort", expire, { once: true });
    const wait: InferenceWait = { signal, closeSignal: controller.signal, timeoutMs, answered };
    const task = (async () => {
      signal.throwIfAborted();
      try { return await operation(wait); }
      catch (error) {
        if (!input.keep_partial_on_cancel || controller.signal.aborted) wait.signal.throwIfAborted();
        throw safeError(error);
      }
    })();
    active.set(controller, task);
    void task.finally(() => { answered(); active.delete(controller); }).catch(() => {});
    return untilAborted(task, input.keep_partial_on_cancel ? controller.signal : signal);
  };
  const execute = <T>(input: ExecutionInput, wait: InferenceWait, operation: ExecutionOperation<T>) =>
    executeWithCredentials(host, input, wait, operation);
  const startTextRun: TextRunStarter = async (session, { readers, toolNames, start, folder }, windowTokens) => {
    if (!toolNames.length) return session.startRun(start);
    // The executors here are the supplied read-only material readers and, over a folder the Host named, the runtime's own reads.
    const root = folder === undefined ? undefined : await runtime.workspace.authorize({ path: folder, posture: "read-only" });
    // Decision 88 D8: disarm the SDK's default 15-minute wall-clock kill on on-demand reading runs.
    const { run } = await runtime.startAgentRun({
      session, start, ...(root ? { rootRef: root.ref } : {}), tools: readers, grants: { toolNames, paths: [] },
      ...(windowTokens ? { context: { windowTokens } } : {}),
      agent: { mode: "read-only", toolNames, skillNames: [], mcpConnections: [], budget: { maxWallClockMs: Infinity }, memory: { skip: true, recall: false, write: false } },
    });
    return run;
  };
  const completeTextResult = (input: PrologueTextInput): Promise<PrologueTextResult> => hearGateway(async answer => {
    const result = await bounded(input, wait => execute(input, wait, (credentialRef, check, checkAuthorityOnly, fallback, targetOf, modelIdleMs) =>
      runTextCompletion(input, { runtime, budgets, trackTextRun, launchRun: startTextRun, wait, credentialRef, check, checkAuthorityOnly, fallback, targetOf, modelIdleMs })));
    return answer.effectiveMaxOutputTokens ? { ...result, effective_max_output_tokens: answer.effectiveMaxOutputTokens } : result;
  });
  return {
    completeTextResult,
    async completeText(input) { return (await completeTextResult(input)).value; },
    generateImages: input => bounded(input, wait => execute(input, wait, credentialRef => generateInferenceImages(runtime, input, wait, credentialRef))),
    transcribe: input => bounded(input, wait => execute(input, wait, credentialRef => transcribeInferenceAudio(runtime, input, wait, credentialRef))),
    probeModel: input => bounded(input, ({ signal, timeoutMs }) => probeInferenceModel(runtime, probed, input, signal, timeoutMs)),
    evaluateTypeSafe: input => bounded(input, wait => execute(input, wait, async credentialRef => {
      return runtime.typesafe.evaluate({ protocol: "typesafe", endpoint: input.endpoint, model: input.model, credentialRef,
        state: input.state, questions: input.questions, timeoutMs: wait.timeoutMs, signal: wait.signal });
    })),
    async close() { closed = true; for (const controller of active.keys()) controller.abort(); await Promise.allSettled([...active.values()]); },
  };
}
