import { DEFAULT_MODEL_IDLE_MINUTES, isModelIdleMinutes, MILLISECONDS_PER_MINUTE } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TOOL_PROMPTS } from "../tool-prompts.js";
import { rolePromptReader } from "./prologue-role-materials.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { constants as bufferLimits } from "node:buffer";
import { collectRun, type ExactRef, type ModelDispatchAttempt, type ModelProtocol, type ModelTarget, type Runtime, type UsageReceipt } from "@prologue/sdk";
import { roundTextReader } from "./prologue-text-reader.js";
import { locallyChecked, structuredRoute, submittedCall } from "./prologue-structured-answer.js";
import { inferenceRefusal, inferenceMaterialReader, withInferenceImages } from "./prologue-inference-materials.js";
import type { DispatchControl } from "./prologue-node-kit.js";
import { dispatchParts } from "../model-dispatch.js";
import { PrologueInferenceError, isDispatchRefusal, markDispatchRefusal, modelFailureReason, promptIncludesCache, type PrologueAttemptReceipt, type PrologueCredentialInput, type PrologueInferenceClient, type PrologueTextInput, type PrologueTextResult } from "../inference.js";


/**
 * One inference call's lifecycle. By default there is no wall-clock deadline (Decision 88 / Ruling 28 D8): only explicit
 * cancellation, revocation, or runtime shutdown stops it. If a caller explicitly passes a finite `timeout_ms` below the 32-bit
 * timer clamp, `deadline` applies only until the model starts answering (`answered()`): a live stream or finished reply is never
 * cut off by the clock (decision 70); cancellation and revocation still apply (C-09).
 */
interface InferenceWait { readonly signal: AbortSignal; readonly closeSignal: AbortSignal; readonly timeoutMs: number; answered(): void }
/**
 * The longest delay a 32-bit JS timer holds (`L5-12`); passed to Prologue when no wall-clock deadline is set (Decision 88 D8): a model
 * call then waits until it is cancelled, revoked or its runtime shuts down. A finite whole number, so it survives being written down
 * with a run where `Infinity` would not.
 */
// Allow long single-token vocabulary entries and fragmentary deltas. Lifecycle and usage events also occur for a one-token reply.
const TEXT_UNITS_PER_TOKEN = 128;
const RUN_CONTROL_EVENTS = 16;

/** A private inference session has one start. The SDK can list it before the start hands us its run id. */
export type TrackTextRun = (sessionId: string, runId: Promise<string | undefined>) => () => void;

/** Borrows the owning Runtime; never constructs a Host or a second model execution path. */
export function createPrologueInference(runtime: Runtime,
  credential: (input: PrologueCredentialInput, signal: AbortSignal) => Promise<{ ref: ExactRef<"credential"> | undefined; assertCurrent(): Promise<void> }>,
  withDispatchGuard: <T>(guard: DispatchControl, operation: () => Promise<T>) => Promise<T>,
  trackTextRun?: TrackTextRun,
  budgets = DEFAULT_ASSISTANT_BUDGETS,
  modelIdleMinutes?: () => number | undefined,
): PrologueInferenceClient & { close(): Promise<void> } {
  const active = new Map<AbortController, Promise<unknown>>();
  // One disabled catalog entry per probed target: a probe needs an exact model, and a disabled one is never chosen by purpose.
  const probed = new Map<string, ExactRef<"model">>();
  let closed = false;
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
    return waitForInference(task, input.keep_partial_on_cancel ? controller.signal : signal);
  };
  const execute = <T>(input: PrologueCredentialInput & Pick<PrologueTextInput, "keep_partial_on_cancel" | "fallback" | "endpoint" | "model"> & { protocol?: string }, wait: InferenceWait,
    operation: (ref: ExactRef<"credential"> | undefined, check: () => Promise<void>, checkAuthorityOnly: () => Promise<void>,
      fallback: readonly ModelTarget[], targetOf: (callId: string) => PrologueAttemptReceipt["target"]) => Promise<T>): Promise<T> => (async () => {
    const { check, sent } = dispatchParts(input.beforeDispatch);
    const prepared = await waitForInference(credential({ ...input, beforeDispatch: check }, wait.signal), wait.signal);
    // Each backup brings its own key (104-1). Before each send to it, its key and the caller's own check of it are run again, as the
    // primary's are before every send: a backup switched off, removed or given a new key during the default's retries is never sent to.
    const fallback: ModelTarget[] = [];
    const destinations = new Map<string, PrologueAttemptReceipt["target"]>();
    const primary = input.fallback?.length && input.protocol ? dispatchTargetKey({ protocol: input.protocol, endpoint: input.endpoint, model: input.model }) : undefined;
    const targetOf = (id: string) => destinations.get(id) ?? (fallback.length ? "indeterminate" : "primary");
    const backupChecks = new Map<string, Array<() => Promise<void>>>();
    for (const target of input.fallback ?? []) {
      const { ref, assertCurrent } = await waitForInference(credential({ credential_ref: target.credential_ref, resolveCredential: input.resolveCredential }, wait.signal), wait.signal);
      fallback.push({ protocol: target.protocol as ModelProtocol, endpoint: target.endpoint, model: target.model, ...(ref ? { credentialRef: ref } : {}) });
      const key = dispatchTargetKey(target);
      const queue = backupChecks.get(key) ?? [];
      queue.push(async () => { await assertCurrent(); target.assertCurrent?.(); });
      backupChecks.set(key, queue);
    }
    let refused: Error | undefined;
    const checkAuthorityOnly = async () => {
      wait.closeSignal.throwIfAborted();
      try {
        await waitForInference(prepared.assertCurrent(), wait.closeSignal);
        wait.closeSignal.throwIfAborted();
        await waitForInference(Promise.resolve(check?.()), wait.closeSignal);
        wait.closeSignal.throwIfAborted();
      } catch (error) { if (!wait.closeSignal.aborted && error instanceof Error) refused = markDispatchRefusal(error); throw error; }
    };
    const guard = async () => {
      const signal = wait.signal;
      try { signal.throwIfAborted(); await waitForInference(prepared.assertCurrent(), signal); signal.throwIfAborted(); await waitForInference(Promise.resolve(check?.()), signal); signal.throwIfAborted(); }
      catch (error) { if (!signal.aborted && error instanceof Error) refused = markDispatchRefusal(error); throw error; }
    };
    try {
      await guard();
      const idleMinutes = wait.timeoutMs >= MAX_TIMER_MS ? modelIdleMinutes?.() ?? DEFAULT_MODEL_IDLE_MINUTES : undefined;
      if (idleMinutes !== undefined && !isModelIdleMinutes(idleMinutes)) throw new RangeError("Invalid modelIdleMinutes");
      const modelIdleMs = idleMinutes === undefined ? undefined : idleMinutes * MILLISECONDS_PER_MINUTE;
      const backupCursors = new Map<string, number>();
      let lastSequence = 0;
      let activeAttempt: { role: "primary" | "fallback"; key: string; check?: () => Promise<void> } | undefined;
      const runBackupCheck = async (check: () => Promise<void>) => {
        try { await waitForInference(check(), wait.signal); }
        catch (error) { if (!wait.signal.aborted && error instanceof Error) refused = markDispatchRefusal(error); throw error; }
      };
      const approveModelAttempt = async (attempt: ModelDispatchAttempt) => {
        if (!fallback.length) return;
        const key = dispatchTargetKey(attempt.target);
        if (attempt.kind === "first" || attempt.sequence <= lastSequence) {
          backupCursors.clear();
          activeAttempt = undefined;
        }
        lastSequence = attempt.sequence;
        // The SDK starts a new logical call after reading material. Link the actual route to its
        // usage event by handle, keeping backup checks off primary attempts and queued per target key.
        if (attempt.kind === "first") {
          activeAttempt = { role: "primary", key };
          destinations.set(attempt.callId, "primary");
          return;
        }
        const queue = backupChecks.get(key);
        if (attempt.kind === "retry") {
          if (activeAttempt?.role === "primary" && activeAttempt.key === key) {
            destinations.set(attempt.callId, "primary");
            return;
          }
          if (activeAttempt?.role === "fallback" && activeAttempt.key === key && activeAttempt.check) {
            destinations.set(attempt.callId, "fallback");
            await runBackupCheck(activeAttempt.check);
            return;
          }
          if (key === primary) destinations.set(attempt.callId, queue?.length ? "indeterminate" : "primary");
          else if (queue?.length) destinations.set(attempt.callId, "fallback");
          if (!queue?.length) return;
          for (const check of queue) await runBackupCheck(check);
          return;
        }
        destinations.set(attempt.callId, "fallback");
        if (!queue?.length) return;
        const cursor = backupCursors.get(key) ?? 0;
        const check = queue[cursor];
        if (!check) {
          const unexpected = inferenceRefusal("agent.inference.fallback_mismatch", "Unexpected fallback attempt for target", { key: "common.error.unavailable" });
          refused = markDispatchRefusal(unexpected);
          throw unexpected;
        }
        backupCursors.set(key, cursor + 1);
        activeAttempt = { role: "fallback", key, check };
        await runBackupCheck(check);
      };
      return await withDispatchGuard({ beforeEffect: guard, bindModelDispatch: () => sent, approveModelAttempt, ...(modelIdleMs === undefined ? {} : { modelIdleMs }), assertCurrent: () => { wait.signal.throwIfAborted(); input.assertDispatchCurrent?.(); if (closed) throw inferenceRefusal("agent.inference.closed", "Inference service is closed", { key: "common.error.unavailable" }); } },
        async () => {
          const value = await operation(prepared.ref, guard, checkAuthorityOnly, fallback, targetOf);
          wait.answered();
          if (input.keep_partial_on_cancel && typeof value === "object" && value !== null && (value as { kept?: string }).kept === "cancelled") {
            await checkAuthorityOnly();
          } else {
            await guard();
          }
          return value;
        });
    } catch (error) { throw refused ?? error; }
  })();
  const completeTextResult = (input: PrologueTextInput): Promise<PrologueTextResult> => bounded(input, wait => execute(input, wait, async (credentialRef, check, checkAuthorityOnly, fallback, targetOf) => {
    if (input.max_output_tokens !== undefined && (!Number.isSafeInteger(input.max_output_tokens) || input.max_output_tokens < 1)) {
      throw inferenceRefusal("agent.inference.invalid_output_tokens", "Output token limit must be a positive integer", { key: "common.error.invalid" });
    }
    return withInferenceImages(runtime, input.images, check, async attachments => {
      const session = await runtime.sessions.create({ ephemeral: true });
      let forget: (() => void) | undefined;
      try {
        wait.signal.throwIfAborted();
        const { select } = dispatchParts(input.beforeDispatch);
        const readers = [];
        const checkReader = async () => {
          await check();
          input.assertDispatchCurrent?.();
          wait.signal.throwIfAborted();
        };
        if (input.instruction_pages) {
          select?.(TOOL_PROMPTS.readRole);
          readers.push(rolePromptReader(input.instruction_pages, session.ref.id, checkReader, input.window_tokens, budgets, input.pageSelection?.instruction, select, input.max_output_tokens));
        }
        const readPage = input.readText;
        if (readPage) {
          select?.(TOOL_PROMPTS.readText);
          readers.push(roundTextReader(async (id, offset, length) => {
            await check();
            const page = await readPage(id, offset, length);
            input.assertDispatchCurrent?.();
            wait.signal.throwIfAborted();
            return page;
          }, session.ref.id, select));
        }
        if (input.text_materials?.length) {
          select?.(TOOL_PROMPTS.readMaterial);
          readers.push(inferenceMaterialReader(input.text_materials, checkReader, MAX_TIMER_MS, budgets, session.ref.id, input.window_tokens, input.pageSelection?.material, select, input.max_output_tokens));
        }
        const toolNames = readers.map(tool => tool.registration.name);
        // A run that reads materials already gives the model its reader tools, so its answer is checked locally (Q7, decision 99).
        const route = input.structured && structuredRoute(input.protocol, input.structured, { tool: !readers.length });
        if (route?.kind === "tool") select?.(TOOL_PROMPTS.submitAnswer);
        const params = {
          ...(input.max_output_tokens !== undefined ? { maxOutputTokens: input.max_output_tokens } : {}),
          ...(route && !(readers.length && route.kind === "local") ? route.params : {}),
        };
        const start = { protocol: input.protocol, endpoint: input.endpoint, model: input.model,
          credentialRef, ...(fallback.length ? { fallback } : {}), ...(attachments ? { attachments } : {}), messages: [
            // Keep the caller's dynamic reply language at the end of the system block.
            ...(route?.kind === "local" ? [{ role: "system" as const, text: JSON.stringify({ response_schema: route.schema }) }] : []),
            ...(input.system ? [{ role: "system" as const, text: input.system }] : []),
            { role: "user" as const, text: input.prompt }], timeoutMs: MAX_TIMER_MS,
          ...(Object.keys(params).length ? { params } : {}),
          ...(route?.kind === "tool" ? { tools: route.tools } : {}),
          ...(input.prompt_cache && input.prompt_cache !== "off" ? { promptCache: input.prompt_cache } : {}) };
        // Neither path has a workspace root. The only executors here are the supplied read-only material readers.
        // Decision 88 D8: disarm the SDK's default 15-minute wall-clock kill on on-demand material reading runs.
        const starting = readers.length ? runtime.startAgentRun({
          session, start, tools: readers, grants: { toolNames, paths: [] },
          ...(input.window_tokens ? { context: { windowTokens: input.window_tokens } } : {}),
          agent: { mode: "read-only", toolNames, skillNames: [], mcpConnections: [], budget: { maxWallClockMs: Infinity }, memory: { skip: true, recall: false, write: false } },
        }).then(started => started.run) : session.startRun(start);
        forget = trackTextRun?.(session.ref.id, starting.then(run => run.ref.id, () => undefined));
        const run = await starting;
        try { input.onProgress?.({ type: "started", run_ref: run.ref }); }
        catch (error) { await run.cancel(); throw error; }
        // Prologue limits output per turn when a ceiling is supplied; otherwise collectRun bounds only at JS string capacity.
        const turns = readers.length ? budgets.childTurns : 1;
        const maxTextChars = input.max_output_tokens !== undefined
          ? Math.min(bufferLimits.MAX_STRING_LENGTH, turns * input.max_output_tokens * TEXT_UNITS_PER_TOKEN)
          : bufferLimits.MAX_STRING_LENGTH;
        let streamedText = "", textBeforeLastRead = 0;
        const streamedModels = new Set<string>(), streamedUsage: UsageReceipt[] = [], attempts: PrologueAttemptReceipt[] = [];
        let result: Awaited<ReturnType<typeof collectRun>>;
        try {
          result = await collectRun(run, { signal: wait.signal, maxTextChars, maxEvents: maxTextChars + turns * RUN_CONTROL_EVENTS, onEvent: event => {
            if (event.type === "text-delta") {
              streamedText += event.text;
              if (event.text) wait.answered();
            } else if (readers.length && event.type === "tool-result") {
              // Text before a tool request is commentary. The card comes from the answer after the last read.
              input.onProgress?.({ type: "material-read" });
              textBeforeLastRead += streamedText.length;
              streamedText = "";
            } else if (event.type === "model-reported") {
              streamedModels.add(event.model);
            } else if (event.type === "usage-recorded") {
              // A backup may count cached tokens differently from the default. Resolve the
              // missing flag while the receipt is still paired with its actual protocol.
              const receipt = event.attempt && event.receipt.promptIncludesCache === undefined
                ? { ...event.receipt, promptIncludesCache: promptIncludesCache(event.attempt.protocol) } : event.receipt;
              streamedUsage.push(receipt);
              if (event.attempt) attempts.push({ ...event.attempt, run_ref: run.ref,
                callId: event.callId, target: targetOf(event.callId), usage: receipt });
              input.onProgress?.({ ...event, receipt });
            }
            if (event.type === "text-delta" || event.type === "model-reported") input.onProgress?.(event);
          } });
        } catch (error) {
          if (input.keep_partial_on_cancel && input.signal?.aborted && !wait.closeSignal.aborted && streamedText.trim()) {
            await checkAuthorityOnly();
            const execution = { run_ref: run.ref, state: "cancelled" as const, configuredModel: input.model, reportedModels: [...streamedModels], usage: streamedUsage, attempts };
            input.onReceipt?.(execution);
            return { ...execution, state: "completed", value: streamedText, kept: "cancelled" };
          }
          throw error;
        }
        wait.answered();
        // Text past what the requested tokens or one string can hold does not end the run: it is stopped here, and what came is kept.
        if (result.truncated) await run.cancel();
        const execution = { run_ref: result.ref, state: result.state ?? "cancelled", configuredModel: input.model, reportedModels: result.reportedModels, usage: streamedUsage, attempts };
        input.onReceipt?.(execution);
        const value = readers.length ? result.text.slice(textBeforeLastRead) : result.text;
        const kept = (reason: NonNullable<PrologueTextResult["kept"]>, answer = value): PrologueTextResult => ({ ...execution, state: "completed", value: answer, kept: reason });
        // On the tool route the submitted arguments are the answer, kept as JSON text whether or not they fit (decision 70).
        const call = route?.kind === "tool" ? submittedCall(result.toolCalls) : undefined;
        if (result.truncated) {
          if (!value.trim()) throw inferenceRefusal("agent.inference.empty", "Model returned no text", { key: "common.error.model-failed" }, execution);
          return kept("truncated");
        }
        const accepts = input.structured?.accepts;
        const checkedText = () => route && locallyChecked(value, route.schema, accepts);
        if (result.state !== "completed") {
          const error = result.terminal.type === "failed" ? safeError(result.terminal.error) : undefined;
          // Paid output cut off at the output token / continuation limit is preserved as truncated rather than discarded (Decision 70).
          if (error instanceof PrologueInferenceError && error.sdk_code === "MODEL_OUTPUT_TRUNCATED") {
            wait.signal.throwIfAborted();
            if (call && route?.kind === "tool") return kept("truncated", JSON.stringify(call.input));
            if (value.trim()) return kept("truncated");
          }
          // Prologue checked a requested structure after the model finished and found it wanting: the answer is still the model's.
          // On the tool route that is the required call missing, not a check of the text: a provider that ignored the required tool
          // answered in text, which gets the local check. Elsewhere Prologue already checked the text; only the Host's own check remains.
          if (error instanceof PrologueInferenceError && error.sdk_code === "MODEL_STRUCTURED_INVALID" && value.trim()) {
            wait.signal.throwIfAborted();
            const checked = (accepts || (route?.kind === "tool" && !call)) && checkedText();
            return checked ? { ...execution, state: "completed", value, structured: checked.value } : kept("structure_invalid");
          }
          // The model called the answer tool, or another name, with arguments that do not fit: those arguments are its answer.
          if (error instanceof PrologueInferenceError && (error.sdk_code === "TOOL_ARGUMENTS_INVALID" || error.sdk_code === "TOOL_UNKNOWN") && result.toolCalls.length) {
            if (error.sdk_code === "TOOL_ARGUMENTS_INVALID" && call && route?.kind === "tool" && result.toolCalls.length === 1 && accepts) {
              wait.signal.throwIfAborted();
              const answer = route.answerOf(call);
              if (accepts(answer)) return { ...execution, state: "completed", value: JSON.stringify(call.input), structured: answer };
            }
            return kept("structure_invalid", JSON.stringify((call ?? result.toolCalls[0]!).input));
          }
          // A run stopped mid-stream after producing text keeps the paid partial output (Decision 88 / D8).
          if (result.state === "cancelled" && value.trim() && (!input.signal?.aborted || input.keep_partial_on_cancel) && !wait.closeSignal.aborted) {
            await checkAuthorityOnly();
            return kept("cancelled");
          }
          const failed = error instanceof PrologueInferenceError ? error : undefined;
          const failure = new PrologueInferenceError(failed?.sdk_code ?? `inference.${result.state}`,
            failed?.stop_category === "model-idle" ? "Model stream went idle" : "Model run did not complete",
            failed?.status, execution, failed?.stop_category, failed?.reason);
          throw withRequestWords(failure, failed);
        }
        wait.signal.throwIfAborted();
        // Provider-reported output-limit stops (`max-tokens` / `length`) are always surfaced as `kept: "truncated"`.
        const stopReason = result.terminal.type === "completed"
          ? (result.terminal as { stopReason?: string }).stopReason
          : undefined;
        if (stopReason === "max-tokens" || stopReason === "length") {
          if (call && route?.kind === "tool") return kept("truncated", JSON.stringify(call.input));
          if (!value.trim()) throw new PrologueInferenceError("MODEL_OUTPUT_TRUNCATED", "Model hit its output limit before returning text", undefined, execution);
          return kept("truncated");
        }
        // Prologue checked the submitted arguments against the schema before completing the run.
        if (call && route?.kind === "tool") {
          const answer = route.answerOf(call);
          if (accepts && !accepts(answer)) return kept("structure_invalid", JSON.stringify(call.input));
          return { ...execution, state: "completed", value: JSON.stringify(call.input), structured: answer };
        }
        if (!value.trim()) throw inferenceRefusal("agent.inference.empty", "Model returned no text", { key: "common.error.model-failed" }, execution);
        if (!route) return { ...execution, state: "completed", value };
        // A local answer passed Prologue's check of the text; it gets the Host's own check too, and nothing more.
        const checked = checkedText();
        return checked ? { ...execution, state: "completed", value, structured: checked.value } : kept("structure_invalid");
      } finally { forget?.(); await session.archive(); }
    });
  }));
  return {
    completeTextResult,
    async completeText(input) { return (await completeTextResult(input)).value; },
    generateImages: input => bounded(input, wait => execute(input, wait, async credentialRef => {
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
    })),
    // The key a check is made with may not be saved yet: it is written for this probe alone and destroyed when the probe ends, so a
    // failed check leaves no key behind (it never goes through the bridge's cache of saved keys). A model reached without a key gets none.
    probeModel: input => bounded(input, async ({ signal, timeoutMs }) => {
      await waitForInference(Promise.resolve(input.beforeDispatch?.()), signal);
      const key = input.credential_ref === "" ? null : await waitForInference(Promise.resolve(input.resolveCredential(input.credential_ref)), signal);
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
          const why = outcome.why ?? "", status = Number(/\((\d{3})[,)]/.exec(why)?.[1] ?? 0) || undefined;
          const code = status ? "MODEL_HTTP_ERROR" : /needs a credential/u.test(why) ? "MODEL_KEYLESS_REMOTE"
            : /timed?[ -]?out|aborted due to timeout|UND_ERR_(?:HEADERS|BODY)_TIMEOUT/iu.test(why) ? "MODEL_TIMEOUT"
            : /\bECONNREFUSED\b/u.test(why) ? "MODEL_CONNECTION_REFUSED"
            : /\b(?:ENOTFOUND|EAI_AGAIN)\b|could not be resolved/iu.test(why) ? "MODEL_HOST_NOT_FOUND" : "MODEL_NETWORK_FAILED";
          throw new PrologueInferenceError(code, "Model probe failed", status);
        }
      } finally { if (credentialRef) await runtime.credentials.destroy(credentialRef).catch(() => undefined); }
    }),
    evaluateTypeSafe: input => bounded(input, wait => execute(input, wait, async credentialRef => {
      return runtime.typesafe.evaluate({ protocol: "typesafe", endpoint: input.endpoint, model: input.model, credentialRef,
        state: input.state, questions: input.questions, timeoutMs: wait.timeoutMs, signal: wait.signal });
    })),
    async close() { closed = true; for (const controller of active.keys()) controller.abort(); await Promise.allSettled([...active.values()]); },
  };
}
/** Prologue reports a send's endpoint as scheme, host and path only (`ModelDispatchAttempt`); a backup is found by the same reading. */
function dispatchTargetKey({ protocol, endpoint, model }: ModelDispatchAttempt["target"]): string {
  const url = new URL(endpoint);
  return JSON.stringify([protocol, url.origin + url.pathname, model]);
}

/** Provider refusals already have words. For local failures, keep the original words when adding the run receipt. */
function withRequestWords(failure: PrologueInferenceError, original?: Pick<ActionError, "text_key" | "text_args">) {
  if (failure.text_key) return failure;
  const cancelled = failure.sdk_code === "CANCELLED" || failure.sdk_code === "inference.cancelled";
  return Object.assign(failure, {
    text_key: original?.text_key ?? (cancelled ? "common.error.cancelled" : "common.error.model-failed"),
    ...(original?.text_args ? { text_args: original.text_args } : {}),
  });
}

function safeError(error: unknown): Error {
  if (error instanceof PrologueInferenceError || isDispatchRefusal(error)) return error;
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : "agent.inference.failed";
  const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : undefined;
  const said = typeof error === "object" && error !== null && "providerReason" in error && typeof error.providerReason === "string" ? error.providerReason : undefined;
  // Only the provider's own label says the context did not fit: a bare 413 may be a proxy's body limit, and only this one is
  // worth sending again with the material read on demand (`host-complete-text.ts` reads the code).
  if (code === "MODEL_HTTP_ERROR" && (status === undefined || status === 400 || status === 413 || status === 422) && said === "context-overflow") {
    return new PrologueInferenceError("MODEL_CONTEXT_OVERFLOW", "Model request exceeds the usable context; the material is kept", status);
  }
  const stopCategory = typeof error === "object" && error !== null && "stop_category" in error && error.stop_category === "model-idle" ? "model-idle" as const : undefined;
  const bodyRejected = typeof error === "object" && error !== null && "bodyRejected" in error && error.bodyRejected === true;
  const failure = new PrologueInferenceError(code, stopCategory === "model-idle" ? "Model stream went idle" : "Model request failed", status, undefined, stopCategory,
    modelFailureReason(code, { status, provider_reason: said, body_rejected: bodyRejected, stop_category: stopCategory }));
  return withRequestWords(failure, error instanceof ActionError ? error : undefined);
}

/** A cancelled caller need not wait for in-flight work to settle. */
function waitForInference<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void work.catch(() => {}); return Promise.reject(signal.reason); }
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
