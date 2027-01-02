import type { AgentCommandOutput, AgentToolActivity, AgentReasoningEffort, AgentRunBudget, AgentRunRef, CommandEnd } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type BackgroundTask, type Run, type Runtime, isPrologueError, type PrologueErrorCode, DEFAULT_CONTEXT_WINDOW_TOKENS, listBuiltInProtocols, redactText, screenInbound, createConservativeCounter, createPrologueError, type DynamicTool } from "@prologue/sdk";
import { agentErrors } from "../errors.js";
import { ACTION_ERROR_TEXT_KEYS, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { acquireStorageOwner, borrowStorageOwner, type StorageOwner } from "@molis-ai/molis-work-storage";
import { isModelIdleMinutes, MILLISECONDS_PER_MINUTE, type ModelThinking } from "@molis-ai/molis-work-contracts/services/models";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SelectPrompt } from "../model-dispatch.js";
import type { ReadFrom } from "./prologue-openings.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { cutCharacters } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { ROUND_TEXT_READER, type TextRange } from "@molis-ai/molis-work-contracts/text-range";
import type { AssistantBudgets } from "@molis-ai/molis-work-contracts/services/assistant-budgets";

/** A verified receipt, never the command's printed output, tells how its process ended. */
export function commandEndOf(receipt: Pick<AgentCommandOutput, "exit_code" | "timed_out" | "cancelled" | "stop_reason">): NonNullable<AgentToolActivity["command_end"]> {
  if (receipt.stop_reason) return receipt.stop_reason;
  if (receipt.cancelled) return "cancelled";
  if (receipt.timed_out) return "timed-out";
  return receipt.exit_code === null ? "signal" : receipt.exit_code;
}

/** The same of a command left in the background, which the runtime follows to its end. `unknown`: a restart cut it off. None: it still runs. */
export function backgroundEndOf({ state, exitCode }: Pick<BackgroundTask, "state" | "exitCode">): CommandEnd | undefined {
  if (state === "running") return undefined;
  return state === "interrupted" ? "unknown" : state === "stopped" ? "cancelled" : exitCode ?? (state === "succeeded" ? 0 : "signal");
}

/** How the commands a run started in the background ended, by the calls that started them: what a start returned names the handle the runtime knows it by. */
export function backgroundEnds(runtime: Pick<Runtime, "background">, { session_id, run_id }: AgentRunRef, starts: readonly { readonly call_id: string; readonly name: string; readonly output?: string }[]): Record<string, CommandEnd> {
  const begun = starts.filter(one => one.name === "start-command" && one.output), tasks = begun.length ? runtime.background.list({ session: session_id }).filter(task => task.run?.id === run_id) : [];
  return Object.fromEntries(begun.flatMap(({ call_id, output }) => { const task = tasks.find(one => output!.includes(one.id)), end = task && backgroundEndOf(task); return end === undefined ? [] : [[call_id, end]]; }));
}
/** What a step says of that. */
export const endedAs = (end: CommandEnd): Pick<AgentToolActivity, "command_end" | "cut_off"> => end === "unknown" ? { cut_off: true } : { command_end: end };

/** A command as the person reads it: its whole argv, a word quoted only where a shell would need it. */
export const commandLine = (executable: string, argv: unknown) => [executable, ...(Array.isArray(argv) ? argv.map(String) : [])]
  .map(word => word !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`).join(" ");

type StopListener = (run: string, replyOnly: boolean) => void;
const stopListeners = new Set<StopListener>();
/**
 * Who hears that the Host is stopping a round or a sub-task, by its run, before the runtime is asked to: the runtime says so only once the step under way
 * has returned, and a check the Host runs before that step is what it would wait for. `replyOnly`: what the round sent to the background goes on.
 */
export const onStopping = (listen: StopListener): (() => void) => { stopListeners.add(listen); return () => { stopListeners.delete(listen); }; };
export const sayStopping = (run: string, replyOnly = false): void => { for (const listen of stopListeners) listen(run, replyOnly); };
/** Every stop through a run's own controls goes by here, so whoever has something of that run under way hears of it first. */
export function stopControl(run: Pick<Run, "ref">, control: { stop(reason: "stopped" | "cancelled", options?: { readonly replyOnly: true }): void }, reason: "stopped" | "cancelled", replyOnly?: true): void {
  sayStopping(run.ref.id, replyOnly);
  control.stop(reason, ...(replyOnly ? [{ replyOnly }] as const : []));
}

/** Cancellation closes dispatch immediately; the caller reports settlement only after the original Run is terminal. */
export async function stopSdkRun(run: Run): Promise<void> {
  sayStopping(run.ref.id);
  await run.cancel();
  const live = () => run.state === "prepared" || run.state === "running";
  if (!live()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(agentErrors.pending_not_open("Stop acknowledgement pending", { key: "workbench.prologue.error.stop-pending" })), 10_000);
      unsubscribe = run.subscribe(() => { if (!live()) resolve(); });
      if (!live()) resolve();
    });
  } finally { clearTimeout(timer); unsubscribe?.(); }
}

/**
 * The Agent codes a refused control reaches the caller with, for the SDK's own codes. Typed by the SDK's code union, so a code the
 * SDK renames or drops fails to compile here. Every SDK code not listed becomes `agent.control_failed`.
 */
const SDK_CONTROL_CODES: Partial<Record<PrologueErrorCode, () => ActionError>> = {
  // The question is no longer open: another answer settled it first, or it expired.
  PENDING_ALREADY_SETTLED: () => agentErrors.pending_not_open("The question has already been settled", { key: "common.agent.question.closed" }),
  PENDING_EXPIRED: () => agentErrors.pending_not_open("The question has expired", { key: "workbench.agent-host.error.question-expired" }),
  // A round parked at a restart (prologue#40): its session is being recovered, waits on that question, or could not be read back.
  SESSION_RECOVERY_BUSY: () => agentErrors.session_busy("Session recovery is in progress", { key: "workbench.agent-host.error.session-recovering" }),
  SESSION_RUN_PARKED: () => agentErrors.session_busy("The session is parked on a pending question", { key: "workbench.agent-host.error.session-awaiting-answer" }),
  SESSION_HISTORY_UNAVAILABLE: () => agentErrors.session_busy("Session history is unavailable", { key: "workbench.agent-host.error.session-history-unavailable" }),
};

/**
 * The one place a run control's failure is turned into what the caller sees (stop, cancel, pause, resume, switch-model, answer).
 * A Molis `ActionError` (`agent.*` and the platform's own) passes through unchanged; an SDK error takes its Agent code from the
 * table above, and anything else is `agent.control_failed` with the original as `cause`. A plain error's words are not for the person
 * (a Node or internal failure; Molis code that means to tell the person throws `agentErrors.*`), so it gets the generic sentence. `details.runtime_code` carries the SDK
 * code for diagnostics only: callers branch on `code` and `kind`, never on `runtime_code`.
 */
export function controlFailure(error: unknown): ActionError {
  if (error instanceof ActionError) return error;
  const runtimeCode = isPrologueError(error) ? error.code : undefined;
  const raised = (runtimeCode && SDK_CONTROL_CODES[runtimeCode]?.()) || agentErrors.control_failed("Run control failed", { key: "common.error.internal" });
  return new ActionError(raised.code, raised.message, { kind: raised.kind, text_key: raised.text_key ?? "common.error.internal", text_args: raised.text_args, cause: error, ...(runtimeCode ? { details: { runtime_code: runtimeCode } } : {}) });
}

/** Only before dispatch. A failure after stop was submitted cannot authorize a retry. */
export function stopNotSubmitted(error: unknown): ActionError {
  const failure = controlFailure(error);
  return new ActionError(failure.code, failure.message, {
    kind: failure.kind, text_key: failure.text_key ?? ACTION_ERROR_TEXT_KEYS[failure.kind ?? "internal"],
    text_args: failure.text_args, recovery: failure.recovery,
    details: { ...failure.details, control_accepted: false }, cause: failure.cause ?? failure,
  });
}

/** The SDK borrows a real Home owner, or owns this same storage lock itself for an independent runtime. */
export function acquirePrologueStorageOwner(directory: string, parent?: StorageOwner): () => void {
  let owned: StorageOwner | undefined;
  try {
    const owner = parent === undefined ? (owned = acquireStorageOwner(directory)) : parent;
    const child = borrowStorageOwner(directory, owner);
    return () => { child.release(); owned?.release(); };
  }
  catch (error) {
    owned?.release();
    if (error instanceof ActionError && error.code === "storage.owner.busy") {
      throw agentErrors.storage_busy("Another process owns the agent store", { key: "workbench.prologue.error.storage-busy" });
    }
    throw error;
  }
}

/** Output limit per model call while thinking is on (the user's choice); only a ceiling, usage is what the model spends. */
const THINKING_OUTPUT_TOKENS = 32_768;

/** Room for the answer above a thinking budget: the SDK's own default output limit. */
const ANSWER_TOKENS = 4_096;

/** Whether `@prologue/sdk`'s protocol adapter declares support for a given model knob. */
export function protocolSupportsKnob(protocol: string | undefined, knob: "thinking" | "thinkingOff" | "reasoningEffort" | "reasoningReplay" | "dynamicSystem"): boolean {
  if (!protocol) return false;
  return listBuiltInProtocols().some(entry => entry.protocol === protocol && entry.supports.includes(knob));
}

/** The explicit "off" for a model marked as taking it (`ModelRecord.thinking_off`), where the protocol can carry one. */
export function thinkingOffParams(protocol: string | undefined, marked: boolean | undefined): { thinking?: "disabled" } {
  return marked && (protocolSupportsKnob(protocol, "thinking") || protocolSupportsKnob(protocol, "thinkingOff")) ? { thinking: "disabled" } : {};
}

/** Anthropic requires max_tokens. Reserve a quarter of the effective window for an ordinary reply (91-2). */
function defaultRunOutputTokens(protocol: string | undefined, windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS): number | undefined {
  return protocol === "anthropic-compatible" ? Math.min(32_000, Math.max(1_024, Math.floor(windowTokens / 4))) : undefined;
}

/**
 * The person's own limit for the model comes first, then the round's budget (what the plugin sends, or its declaration). With neither,
 * thinking and the answer share the raised thinking ceiling, or an ordinary call uses the protocol default for the round's window.
 * Protocols that support native `thinking` receive it directly; protocols that express reasoning via `reasoningEffort`
 * (such as OpenAI-compatible reasoning models) degrade `thinking` cleanly to `reasoningEffort` (D-53).
 * An effort chosen for the round asks the model to think, so it goes out without the explicit "off".
 */
export function runModelParams(
  model: { readonly protocol?: string; readonly thinking?: ModelThinking; readonly thinking_off?: true; readonly max_output_tokens?: number },
  budget: AgentRunBudget | null | undefined,
  effort?: AgentReasoningEffort,
  windowTokens?: number,
): { thinking?: "adaptive" | "disabled" | { type: "enabled"; budgetTokens: number }; maxOutputTokens?: number; reasoningEffort?: AgentReasoningEffort } {
  const output = model.max_output_tokens ?? budget?.max_output_tokens, thinking = model.thinking;
  // A budget the person set (BLIND-19) keeps the answer's room above it: the ceiling is the budget plus that room when it is larger.
  const ceiling = typeof thinking === "object" ? Math.max(THINKING_OUTPUT_TOKENS, thinking.budget_tokens + ANSWER_TOKENS) : THINKING_OUTPUT_TOKENS;
  const nativeThinking = thinking !== undefined && (!model.protocol || protocolSupportsKnob(model.protocol, "thinking"));
  // The Anthropic-compatible provider requires at least 1,024 thinking tokens and room for the answer.
  // Decline an impossible combination instead of silently increasing the caller's token budget.
  if (output !== undefined && nativeThinking && typeof thinking === "object" && output <= Math.max(1_024, thinking.budget_tokens)) {
    throw new ActionError("actions.input_invalid", "Output limit leaves no room after the thinking budget", { text_key: "workbench.prologue.error.output-limit" });
  }
  const effectiveEffort = effort ?? (thinking !== undefined && !nativeThinking && protocolSupportsKnob(model.protocol, "reasoningEffort") ? "medium" : undefined);
  const maxOutputTokens = output ?? (thinking ? ceiling : defaultRunOutputTokens(model.protocol, windowTokens));
  return {
    ...(nativeThinking ? { thinking: typeof thinking === "object" ? { type: "enabled", budgetTokens: thinking.budget_tokens } : thinking }
      : thinking === undefined && !effectiveEffort ? thinkingOffParams(model.protocol, model.thinking_off) : {}),
    ...(effectiveEffort ? { reasoningEffort: effectiveEffort } : {}),
    ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
  };
}

/** Tokens one reply of a round may take: the limit its calls are sent with, or the SDK's default when none is. */
export function replyTokens(input: { protocol?: string; thinking?: ModelThinking; max_output_tokens?: number; budget?: AgentRunBudget | null }, windowTokens: number): number {
  return runModelParams(input, input.budget, undefined, windowTokens).maxOutputTokens ?? ANSWER_TOKENS;
}

/** Output room reserved when sizing compaction against a context window, capped at half the window so input stays positive. */
export function reservedOutputTokens(windowTokens: number, input: { protocol?: string; thinking?: ModelThinking; max_output_tokens?: number; budget?: AgentRunBudget | null } = {}): number {
  return Math.min(replyTokens(input, windowTokens), Math.floor(windowTokens / 2));
}

/**
 * Local headroom reserved for model output when deciding whether prompts/inputs move to on-demand paging.
 * Never sent on the wire as `max_output_tokens` (Ruling A2); capped at half the window and half the default window.
 */
export function defaultPagingOutputReserve(windowTokens: number): number {
  return Math.max(1, Math.min(Math.floor(windowTokens / 2), Math.floor(DEFAULT_CONTEXT_WINDOW_TOKENS / 2)));
}

/** Strips Windows NTFS Alternate Data Stream suffixes (`file::$DATA`) and trailing dots/spaces per segment before floor checks. */
export function stripNtfsPathDecorations(normalizedPath: string): string {
  return normalizedPath
    .split("/")
    .map((segment, index) => {
      if (index === 0 && /^[a-z]:$/iu.test(segment)) return segment;
      const colon = segment.indexOf(":");
      const base = colon >= 0 ? segment.slice(0, colon) : segment;
      return base.replace(/[. ]+$/u, "");
    })
    .join("/");
}

/**
 * A workspace path that code intelligence and the check before a write never open or show to a language server: Work's own
 * credential floor (C-03, `isCredentialPath`), the repository's `.git`, and installed packages. Asked of the path as written
 * and, once links are resolved, of where it really is.
 */
export function isProtectedWorkspacePath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll("\\", "/").replace(/^(?:\.\/)+/u, "");
  if (!normalized) return false;
  const canonical = stripNtfsPathDecorations(normalized);
  if (isCredentialPath(normalized) || isCredentialPath(canonical)) return true;
  return canonical.split("/").some(part => {
    const lower = part.toLowerCase();
    return lower === ".git" || lower === "node_modules";
  });
}

/**
 * Screen material before it leaves the machine for a model (specs/archive/contextual-interaction §4.2): secret-shaped text and
 * absolute paths are redacted with Prologue's own rules; instruction-shaped wording is reported, and stays data.
 * The notes go into receipts; the text itself is not kept.
 */
export function screenModelMaterial(text: string): { text: string; notes: string[] } {
  const redacted = redactText(text);
  const notes: string[] = [];
  if (redacted !== text) notes.push(tryUiText("workbench.agent-host.screening.redacted") ?? "Removed content that looked like secrets, credentials, or local paths");
  for (const reason of screenInbound(redacted).reasons) notes.push(tryUiText("workbench.agent-host.screening.instruction", { rule: reason.rule }) ?? `Text resembling instructions (${reason.rule}) was treated as data`);
  return { text: redacted, notes };
}

/** Bound the encoded observation, including escapes, UTF-8 bytes and its actual cursor.
 * Re-render at the reduced size so the next read resumes exactly where this one ends. */
export function textPageForModel(budgets: AssistantBudgets, windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, selectPrompt?: SelectPrompt, outputTokens = defaultPagingOutputReserve(windowTokens)) {
  const counter = createConservativeCounter();
  const inputTokens = windowTokens - outputTokens;
  if (inputTokens < 1) throw createPrologueError("CONTEXT_BUDGET_EXCEEDED", TOOL_PROMPTS.pageBudget.body);
  return (body: string, offset: number, requested: number, encode: (text: string, next: number | null) => string) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > body.length) throw new Error(toolReply(TOOL_PROMPTS.invalidOffset, selectPrompt));
    if (offset > 0 && body.codePointAt(offset - 1)! > 0xFFFF) throw new Error(toolReply(TOOL_PROMPTS.split, selectPrompt));
    if (!Number.isSafeInteger(requested) || requested < 1 || requested > budgets.untrustedChars) throw new Error(toolReply(TOOL_PROMPTS.invalidSize, selectPrompt));
    let characters = Math.min(requested, budgets.observationBytes);
    for (;;) {
      const text = cutCharacters(body.slice(offset, offset + 2 * characters), characters);
      const end = offset + text.length;
      const page = encode(text, end < body.length ? end : null);
      const fit = Math.min(budgets.untrustedChars / page.length, budgets.observationBytes / Buffer.byteLength(page), inputTokens / counter.count(page).tokens);
      if (fit >= 1) return { page, end };
      if (characters === 1) throw new Error(toolReply(TOOL_PROMPTS.pageBudget, selectPrompt));
      characters = Math.max(1, Math.min(characters - 1, Math.floor(characters * fit)));
    }
  };
}

/**
 * How a read the model can make again is registered. The SDK keeps a round's results out of every compaction unless the read is
 * `idempotent`, together with all other results of the same step; a round that looks things up then only grows until it no longer
 * fits its window. For a `read` that is all the word decides: reads are never answered from an earlier result, each call runs, and
 * which run side by side is `concurrentRead`'s alone. A read whose result is a receipt (`submit-result`) or carries instructions
 * (`read-role-prompt`) is not registered this way and stays.
 */
export function repeatableRead(concurrentRead: DynamicTool["registration"]["concurrentRead"] = false) {
  return { effectKind: "read" as const, idempotent: true, concurrentRead };
}

/** The owner supplies only material frozen for this invocation and checks live authority at each read. */
export function roundTextReader(read: (id: string, offset: number, length: number | undefined, runId?: string) => Promise<TextRange>,
  sessionId: string, selectPrompt?: SelectPrompt, from?: (id: string) => ReadFrom, childReaders?: ReadonlyMap<string, DynamicTool>): DynamicTool {
  return {
    registration: { name: ROUND_TEXT_READER, description: TOOL_PROMPTS.readText.body,
      parameters: { type: "object", additionalProperties: false, required: ["id"], properties: {
        id: { type: "string" }, offset: { type: "integer", minimum: 0 }, length: { type: "integer", minimum: 1 },
      } }, ...repeatableRead(), timeoutMs: 10_000 },
    run: async (call) => {
      const { args, signal, origin } = call, own = origin?.session === undefined ? undefined : childReaders?.get(origin.session);
      if (own) return own.run(call);
      if (origin?.session !== sessionId) throw new Error(toolReply(TOOL_PROMPTS.textSession, selectPrompt));
      signal?.throwIfAborted();
      // A size asked for under another name is said, not passed over: the whole of a long text would come back for it.
      const { id, offset = 0, length, ...unknown } = args;
      if (Object.keys(unknown).length || typeof id !== "string" || typeof offset !== "number" || length !== undefined && typeof length !== "number") throw new Error(toolReply(TOOL_PROMPTS.textRange, selectPrompt));
      let result: TextRange;
      try {
        result = await read(id, offset, length, origin?.run);
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof RangeError) throw new RangeError(toolReply(TOOL_PROMPTS.textRange, selectPrompt));
        throw error;
      }
      signal?.throwIfAborted();
      const text = JSON.stringify(result), readFrom = from?.(id) ?? [];
      return readFrom.length ? { text, readFrom } : text;
    },
  };
}

/** Validates an optional idle-timeout minute setting and converts it to milliseconds. */
export function modelIdleMsOf(idleMinutes: number | undefined): number | undefined {
  if (idleMinutes === undefined) return undefined;
  if (!isModelIdleMinutes(idleMinutes)) throw new RangeError("Invalid modelIdleMinutes");
  return idleMinutes * MILLISECONDS_PER_MINUTE;
}

/** Appends a receipt event unless an entry with the same `receiptRef` is already recorded. */
export function pushUniqueReceipt<T extends { readonly receiptRef: { readonly kind: string; readonly id: string; readonly revision: number } }>(
  events: T[],
  event: T,
  same: (a: T["receiptRef"], b: T["receiptRef"]) => boolean,
): void {
  if (!events.some(saved => same(saved.receiptRef, event.receiptRef))) events.push(event);
}

