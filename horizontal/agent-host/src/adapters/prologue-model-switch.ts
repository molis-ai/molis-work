import { agentErrors } from "../errors.js";
import { isTerminalOrReconcilingAgentPhase, type AgentRunView, type AgentTextMaterial, type AgentOriginalInput, type AgentOriginalInputDraft, type AgentOriginalInputRef, type AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueAdapterPorts, PrologueControlPort, PrologueModelConfiguration } from "./prologue.js";
import { protocolSupportsKnob, textPageForModel, defaultPagingOutputReserve } from "./prologue-common.js";
import type { SelectPrompt } from "../model-dispatch.js";
import { TOOL_PROMPTS, toolReply } from "../gateway-prompts.js";
import { DEFAULT_ASSISTANT_BUDGETS } from "@molis-ai/molis-work-contracts/services/assistant-budgets";
import { createConservativeCounter, createPrologueError, DEFAULT_CONTEXT_WINDOW_TOKENS, type DynamicTool, projectInputReceipts, type Session, type ExactRef, type Runtime } from "@prologue/sdk";
import type { AgentPromptText } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { ROLE_POINTER } from "../run-prompts.js";
import { composePrompt, fillPrompt, instructionBudgetText, type InstructionPart } from "@molis-ai/molis-work-service-prompts";
import { compareCodeUnits, isIsoTimestamp } from "@molis-ai/molis-work-plugin-sdk";
import type { PrologueEffects } from "./prologue-effects.js";
import { AGENT_INPUT_KEY_PATTERN, type AgentInputsPort, type AgentInputOriginal, type AgentInputRef } from "@molis-ai/molis-work-contracts/services/agent-inputs";
import type { SessionIndex, SessionIndexStore } from "./prologue-session-index.js";
import { readSdkRunEvents } from "./prologue-refusals.js";

/**
 * Switch a live Run's later model calls to another configured model (the runtime takes it at its next model boundary).
 * The Run keeps its history, tools, permissions and budget; what it was started with — its window, images, thinking,
 * reasoning effort and prompt cache — the new model has to carry, or nothing changes and the person hears why. Compaction
 * follows the applied switch. `requested` changes only at the runtime
 * acceptance point, after the caller check and before notifications, so a refused switch preserves an accepted one.
 */
export async function switchRunModel(input: {
  record: { view: AgentRunView; control: PrologueControlPort; model?: PrologueModelConfiguration };
  selection: { provider_id: string; model_id: string };
  configure: PrologueAdapterPorts["modelConfiguration"];
  defaultWindow: number | undefined;
  requested(model: string): void;
}): Promise<void> {
  const { view, control, model: start } = input.record;
  if (isTerminalOrReconcilingAgentPhase(view.phase)) throw agentErrors.capability_unavailable("Cannot switch models after completion or during reconciliation", { key: "workbench.agent-host.error.switch-ended" });
  if (!control.switchModel || !start) throw agentErrors.capability_unavailable("Mid-run model switching is unavailable", { key: "workbench.agent-host.error.switch-unavailable" });
  const next = await input.configure({ provider_id: input.selection.provider_id, model_id: input.selection.model_id });
  await control.beforeModelSwitch?.();
  if (!next) throw agentErrors.capability_unavailable("Selected replacement model is unavailable", { key: "workbench.agent-host.error.switch-missing" });
  const frozen = view.frozen;
  if (frozen.image_materials?.length && next.vision === false) throw agentErrors.capability_unavailable("Replacement model cannot accept images", { key: "workbench.agent-host.error.switch-images", args: { model: next.model } });
  const window = frozen.model_context?.window_tokens;
  const nextWindow = next.context_tokens ?? input.defaultWindow;
  if (window !== undefined && nextWindow !== undefined && nextWindow < window) {
    throw agentErrors.capability_unavailable("Replacement model has a smaller context window", { key: "workbench.agent-host.error.switch-context", args: { model: next.model } });
  }
  // Check target protocol support from the SDK's protocol capability registry rather than hardcoding Anthropic:
  // rounds started with native `thinking` require a protocol supporting `thinking`, while rounds started on a
  // `reasoningEffort`-based protocol (e.g. OpenAI-compatible) can switch to any protocol supporting reasoning or thinking.
  const startUsesNativeThinking = protocolSupportsKnob(start.protocol, "thinking");
  const targetSupportsThinking = protocolSupportsKnob(next.protocol, "thinking");
  const targetSupportsReasoning = protocolSupportsKnob(next.protocol, "reasoningEffort");
  if (frozen.thinking && (startUsesNativeThinking ? !targetSupportsThinking : !(targetSupportsThinking || targetSupportsReasoning))) {
    throw agentErrors.capability_unavailable("Replacement protocol cannot carry the current thinking mode", { key: "workbench.agent-host.error.switch-thinking", args: { model: next.model } });
  }
  if (frozen.reasoning_effort && next.reasoning_effort !== true) throw agentErrors.capability_unavailable("Replacement model is not configured for reasoning effort", { key: "workbench.agent-host.error.switch-effort", args: { model: next.model } });
  if (start.prompt_cache === "required" && next.protocol !== start.protocol) throw agentErrors.capability_unavailable("Required prompt caching prevents a protocol change", { key: "workbench.agent-host.error.switch-cache" });
  await control.switchModel({ protocol: next.protocol, endpoint: next.endpoint, model: next.model, credential_ref: next.credential_ref,
    ...(next.managed_response_metadata === true ? { managed_response_metadata: true as const } : {}) }, () => input.requested(next.model));
}

export const READ_ROLE_PROMPT = "read-role-prompt";

export function promptInstruction(prompt: Pick<AgentPromptText, "body" | "prompt_id" | "owner_id">): InstructionPart {
  return { body: prompt.body, on_demand_id: prompt.owner_id ? `${prompt.owner_id}/${prompt.prompt_id}` : prompt.prompt_id };
}

/** Page the largest documents first, leaving short rules and host constraints in place and in order. */
export function rolePromptDelivery(parts: readonly InstructionPart[], windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, context: readonly string[] = [], defer = false, budgets = DEFAULT_ASSISTANT_BUDGETS, outputTokens = defaultPagingOutputReserve(windowTokens)) {
  const originals = new Map<string, string>();
  const materials: AgentTextMaterial[] = [];
  const bodies = parts.map(part => part.body);
  const delivered = () => ({ instructions: composePrompt("", ...bodies), originals, materials });
  if (!parts.some(part => part.on_demand_id)) return delivered();
  const counter = createConservativeCounter();
  const available = windowTokens - outputTokens - context.reduce((sum, text) => sum + counter.count(text).tokens, 0);
  const budget = parts.map(instructionBudgetText);
  let units = budget.reduce((sum, text) => sum + text.length, Math.max(0, parts.length - 1) * 2);
  if (!defer && units <= budgets.instructionChars && counter.count(budget.join("\n\n")).tokens < available) return delivered();

  // A prompt id is local to its owner. Two different owners may have chosen the same id.
  const candidates = parts.flatMap(({ body, on_demand_id: id }, index) => id ? [{ body, id, index, tokens: counter.count(body).tokens }] : []);
  let tokens = candidates.reduce((total, part) => total + part.tokens, counter.count(parts.filter(p => !p.on_demand_id).map(instructionBudgetText).join("\n\n")).tokens + 2 * parts.length);
  for (const part of candidates.sort((a, b) => b.tokens - a.tokens)) {
    const id = originals.has(part.id) ? `${part.id} [${part.index + 1}]` : part.id;
    const pointer = fillPrompt(ROLE_POINTER.body, { reader: READ_ROLE_PROMPT, id: JSON.stringify(id) });
    if (part.body.length <= pointer.length) continue;
    originals.set(id, part.body);
    bodies[part.index] = pointer;
    units += pointer.length - part.body.length;
    tokens += counter.count(pointer).tokens - part.tokens;
    materials.push({ material_id: `role-prompt:${id}`, title: id, text: pointer, delivery: "on-demand" });
    if (!defer && units <= budgets.instructionChars && tokens < available) break;
  }
  const result = delivered();
  // The runtime can fit just the pointers before it knows about the next tool reply. They are
  // unusable if the fixed prefix and output reserve already leave no room to read a page.
  if (originals.size && counter.count(result.instructions).tokens + outputTokens >= windowTokens) {
    throw createPrologueError("CONTEXT_BUDGET_EXCEEDED", TOOL_PROMPTS.pageBudget.body);
  }
  return result;
}

/** Only this session's frozen originals are addressable. Offset is the UTF-16 cursor returned by the preceding read. */
export function rolePromptReader(originals: ReadonlyMap<string, string>, session: string, assertCurrent: () => void | Promise<void>, windowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS, budgets = DEFAULT_ASSISTANT_BUDGETS,
  select?: (id: string) => void, selectPrompt?: SelectPrompt, outputTokens = defaultPagingOutputReserve(windowTokens)): DynamicTool {
  const pageForModel = textPageForModel(budgets, windowTokens, selectPrompt, outputTokens);
  return {
    registration: {
      name: READ_ROLE_PROMPT, description: TOOL_PROMPTS.readRole.body,
      parameters: { type: "object", additionalProperties: false, required: ["prompt", "offset", "characters"], properties: {
        prompt: { type: "string" }, offset: { type: "integer", minimum: 0 },
        // The caller chooses a page that fits its window; the existing material and tool observation budgets bound a single reply.
        characters: { type: "integer", minimum: 1, maximum: budgets.untrustedChars },
      } }, effectKind: "read", timeoutMs: Number.MAX_SAFE_INTEGER,
    },
    run: async ({ args, origin, signal }) => {
      signal?.throwIfAborted();
      const checked = assertCurrent();
      if (checked) await checked;
      signal?.throwIfAborted();
      const { prompt, offset, characters } = args;
      if (typeof prompt !== "string" || origin?.session !== session) throw new Error(toolReply(TOOL_PROMPTS.roleMissing, selectPrompt));
      const body = originals.get(prompt);
      if (body === undefined) throw new Error(toolReply(TOOL_PROMPTS.roleMissing, selectPrompt));
      if (typeof offset !== "number" || typeof characters !== "number") throw new Error(toolReply(TOOL_PROMPTS.rolePage, selectPrompt));
      const { page, end } = pageForModel(body, offset, characters, (text, next_offset) => JSON.stringify({ text, next_offset }));
      if (end > offset) select?.(prompt);
      return page;
    },
  };
}

/**
 * Which kinds of object a round's reference questions may ask for (BL-152, S-32). The Host lists what the round's project has
 * installed and shows; what of it reaches the model's tool schema is decided here. A kind and its display name are a plugin
 * author's text, so each entry is held to the Host's bounds before the SDK sees it. The SDK refuses a whole list for one
 * bad entry, which would stop every round in the project; here that entry alone is left out and named as a problem for its
 * plugin's diagnostics, never for the model.
 */
/** `installation` is the Host's key for the plugin installation the kind comes from: each has its own share of the limit. */
export interface ReferenceKindCandidate { readonly plugin_id: string; readonly installation: string; readonly kind: string; readonly title: string }

type ReferenceKindProblemReason = "kind" | "title" | "limit";

/** One per plugin and reason, with the kinds it covers and the bound it broke (characters, or kinds for `limit`). */
export interface ReferenceKindProblem { readonly plugin_id: string; readonly reason: ReferenceKindProblemReason; readonly limit: number; readonly kinds: readonly string[] }

/** The candidates the round's project offers, asked as the round's owner: the Host's session record, never the round's request. */
export type ReferenceKindsFor = (owner: { project_id: string; actor_id: string }) => Promise<readonly ReferenceKindCandidate[]>;

// The SDK bounds a kind only to one line; a kind is a name the model copies into `refKinds`, so it is written as an identifier.
// Neither the SDK nor the contracts check that shape, which is why the check is here, beside the limits.
const KIND = /^[a-z][a-z0-9_.-]*$/u;

// The SDK's one line counts only CR and LF; a control character or a Unicode line break would start another line too.
const oneLine = (text: unknown, max: number): text is string =>
  typeof text === "string" && text.trim().length > 0 && text.length <= max && !/[\p{Cc}\u2028\u2029]/u.test(text);

// The kinds become an enum in the model's `ask-user` schema, so the Host keeps them bounded (S-32); the SDK itself no longer bounds them.
export const REFERENCE_KIND_LIMITS: Readonly<Record<ReferenceKindProblemReason, number>> = { kind: 64, title: 64, limit: 100 };

const LIMITS = REFERENCE_KIND_LIMITS;

/**
 * The kinds in a fixed order, by plugin id and kind, so two rounds in one project see the same schema (and keep the prompt
 * cache); two installations that name one plugin id go by installation. A kind two plugins list keeps the name of the one first
 * in that order. Every installation, built in or not, has the same share of the limit (PG-015): past the
 * limit, kinds are taken one per installation in turn, so one that lists many cannot push out another's, and a share one does
 * not use goes to the others. What is left out is a problem for its plugin.
 */
export function boundReferenceKinds(candidates: readonly ReferenceKindCandidate[]): { kinds: Array<{ kind: string; title: string }>; problems: ReferenceKindProblem[] } {
  const ordered = [...candidates].sort((a, b) => compareCodeUnits(a.plugin_id, b.plugin_id) || compareCodeUnits(a.installation, b.installation) || compareCodeUnits(a.kind, b.kind) || compareCodeUnits(a.title, b.title));
  const named = new Set<string>(), offered = new Map<string, ReferenceKindCandidate[]>();
  const problems = new Map<string, { plugin_id: string; reason: ReferenceKindProblemReason; limit: number; kinds: string[] }>();
  const note = (entry: ReferenceKindCandidate, reason: ReferenceKindProblemReason) => {
    const key = `${entry.plugin_id}\n${reason}`;
    if (!problems.has(key)) problems.set(key, { plugin_id: entry.plugin_id, reason, limit: LIMITS[reason], kinds: [] });
    problems.get(key)!.kinds.push(String(entry.kind));
  };
  for (const entry of ordered) {
    if (!oneLine(entry.kind, LIMITS.kind) || !KIND.test(entry.kind)) note(entry, "kind");
    else if (!oneLine(entry.title, LIMITS.title)) note(entry, "title");
    else if (named.has(entry.kind)) { /* named already, by a plugin earlier in the order */ }
    else { named.add(entry.kind); offered.set(entry.installation, [...offered.get(entry.installation) ?? [], entry]); }
  }
  const taken = new Set<ReferenceKindCandidate>(), queues = [...offered.values()];
  for (let turn = 0; taken.size < LIMITS.limit && queues.some(queue => queue.length > turn); turn++)
    for (const queue of queues) if (queue.length > turn && taken.size < LIMITS.limit) taken.add(queue[turn]!);
  const kinds: Array<{ kind: string; title: string }> = [];
  for (const entry of queues.flat()) taken.has(entry) ? kinds.push({ kind: entry.kind, title: entry.title }) : note(entry, "limit");
  return { kinds, problems: [...problems.values()] };
}

/**
 * This round's own list, or undefined to keep the Runtime's (the built-in plugins'): without the Host's port, without the
 * reference type, for an owner with no person, or when nothing is left. A Host that cannot list them does not stop the round.
 */
export async function roundReferenceKinds(options: { referenceKindsFor?: ReferenceKindsFor; questionTypes?: readonly string[] },
  owner: { project_id: string; actor_id?: string }): Promise<Array<{ kind: string; title: string }> | undefined> {
  if (!options.referenceKindsFor || !options.questionTypes?.includes("reference") || !owner.actor_id) return undefined;
  const candidates = await options.referenceKindsFor({ project_id: owner.project_id, actor_id: owner.actor_id }).catch(() => []);
  const { kinds } = boundReferenceKinds(candidates);
  return kinds.length ? kinds : undefined;
}

const invalid = () => agentErrors.capability_unavailable("Original input identity or content mismatch", { key: "common.error.invalid" });

function validate(input: AgentOriginalInputDraft): void {
  if (!input || !/^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/.test(input.input_id) || typeof input.text !== "string"
    || !input.text.trim() || !["person", "host"].includes(input.written_by)
    || !isIsoTimestamp(input.occurred_at)) throw invalid();
}

/** Only the first attempt owns the raw text. References never fall back to an assembled task or a later clock. */
export function originalInputOf(index: SessionIndex, reference: AgentOriginalInputRef | undefined): AgentOriginalInput | undefined {
  if (!reference) return undefined;
  if (reference.session_id !== index.ref.id || reference.version !== 1) throw invalid();
  const stored = index.attempts.find(attempt => attempt.original_input?.ref.input_id === reference.input_id)?.original_input;
  if (!stored || stored.ref.session_id !== reference.session_id || stored.ref.version !== reference.version) throw invalid();
  validate({ ...stored, input_id: stored.ref.input_id });
  return structuredClone(stored);
}

/** The first original owns text/time; its latest accepted direct attempt is only a current-status locator. */
export async function readOriginalInput(store: SessionIndexStore, reference: AgentOriginalInputRef): Promise<{
  original: AgentOriginalInput; accepted_run: AgentRunRef;
} | undefined> {
  const ref = { ...reference };
  if (ref.version !== 1 || typeof ref.session_id !== "string" || typeof ref.input_id !== "string") return undefined;
  const index = await store.read(ref.session_id);
  if (!index) return undefined;
  for (let position = index.attempts.length - 1; position >= 0; position--) {
    const attempt = index.attempts[position]!, linked = attempt.original_input?.ref ?? attempt.original_input_ref;
    if (!attempt.run_id || attempt.refused || attempt.frozen.continued_from
      || linked?.session_id !== ref.session_id || linked.input_id !== ref.input_id || linked.version !== ref.version) continue;
    const original = originalInputOf(index, ref);
    return original ? { original, accepted_run: { session_id: ref.session_id, run_id: attempt.run_id } } : undefined;
  }
  return undefined;
}

/** An exact InputBook location; only its owning Run supplies the receipt/body. */
export type SupplementaryLocation = { state: "withdrawn" }
  | { state: "queued"; input: Extract<AgentInputOriginal, { state: "queued" }>["input"] }
  | { state: "run"; run: AgentRunRef };

/** No history scan: an unsettled direct input can only be found in the single current live Run. */
export async function readSupplementaryInput(reference: AgentInputRef, owner: {
  locate(ref: AgentInputRef): Promise<SupplementaryLocation | undefined>;
  latest(sessionId: string): Promise<AgentRunRef | undefined>;
  read(run: AgentRunRef): Promise<AgentRunView>;
}): Promise<AgentInputOriginal | undefined> {
  const ref = { ...reference };
  if (!ref.session_id || !ref.input_id) return undefined;
  const location = await owner.locate(ref);
  if (location?.state === "withdrawn") return { state: "withdrawn", ref };
  if (location?.state === "queued") return { state: "queued", ref, input: structuredClone(location.input) };
  const run = location?.run ?? await owner.latest(ref.session_id);
  if (!run || run.session_id !== ref.session_id) return undefined;
  const view = await owner.read(run);
  if (!location && !["running", "awaiting-input", "awaiting-review", "compacting"].includes(view.phase)) return undefined;
  const input = view.turns.find(turn => turn.steer?.id === ref.input_id);
  if (!input?.steer) return undefined;
  if (input.steer.state === "withdrawn") return { state: "withdrawn", ref };
  const current = await owner.locate(ref);
  if (current?.state === "withdrawn") return { state: "withdrawn", ref };
  if (current?.state === "queued") return { state: "queued", ref, input: structuredClone(current.input) };
  if (current?.state === "run" && (current.run.session_id !== ref.session_id || current.run.run_id !== run.run_id)
    || location?.state === "run" && !current) return undefined;
  return { state: "run", ref, run: { ...run }, text: input.text, receipt: structuredClone(input.steer) };
}

/** Resolves one start's original in the Session owner before execution; this read does not create a source. */
export async function resolveOriginalInput(store: SessionIndexStore, sessionId: string,
  input: { original_input?: AgentOriginalInputDraft; continued_from?: AgentRunRef }): Promise<AgentOriginalInput | undefined> {
  if (input.original_input && input.continued_from) throw invalid();
  if (!input.original_input && !input.continued_from) return undefined;
  const index = await store.read(sessionId);
  if (!index) throw agentErrors.session_unknown("Cannot read the original input session", { key: "workbench.prologue.error.session-missing" });
  if (input.continued_from) {
    if (input.continued_from.session_id !== sessionId) throw invalid();
    const attempt = index.attempts.find(attempt => attempt.run_id === input.continued_from!.run_id);
    if (!attempt) throw agentErrors.run_unknown("Continuation run belongs to another session", { key: "common.error.invalid" });
    return originalInputOf(index, attempt.original_input?.ref ?? attempt.original_input_ref);
  }
  const draft = input.original_input!; validate(draft);
  const stored = index.attempts.find(attempt => attempt.original_input?.ref.input_id === draft.input_id)?.original_input;
  if (stored) {
    if (stored.text !== draft.text || stored.written_by !== draft.written_by) throw invalid();
    return originalInputOf(index, stored.ref);
  }
  return { ref: { session_id: sessionId, input_id: draft.input_id, version: 1 }, text: draft.text,
    written_by: draft.written_by, occurred_at: draft.occurred_at };
}

/** The existing attempt CAS is the only durable owner; repeated uses retain the exact first record. */
export function recordOriginalInput(index: SessionIndex, attempt: SessionIndex["attempts"][number], input: AgentOriginalInput | undefined): void {
  if (!input) return;
  if (input.ref.session_id !== index.ref.id || input.ref.version !== 1) throw invalid();
  validate({ ...input, input_id: input.ref.input_id });
  const held = index.attempts.find(item => item.original_input?.ref.input_id === input.ref.input_id)?.original_input;
  if (held && (held.text !== input.text || held.written_by !== input.written_by || held.occurred_at !== input.occurred_at)) throw invalid();
  if (held) attempt.original_input_ref = structuredClone(held.ref);
  else attempt.original_input = structuredClone(input);
}

/** Input lookup and opened conversations read the SDK ledger, including a live attempt's committed progress. */
export function originalRunEvents(session: Session, run: ExactRef<"run">) {
  return readSdkRunEvents(session, run);
}

/**
 * One earlier step of this conversation by its call id: what was asked and all that came back, a command's output and exit code and an
 * answered question included. Compaction leaves one line for such a step; this is where the rest is read. Only this conversation's own
 * ledger is searched, the round asking first. A Skill's text is not given back here: the round's own catalog decides who reads it.
 */
export function earlierStepReader(session: Session, signal?: AbortSignal): (callId: string, runId?: string) => Promise<string | undefined> {
  return async (callId, runId) => {
    const finished = [...await session.terminalRuns()].reverse();
    for (const run of [...(runId ? [{ kind: "run", id: runId, revision: 1 } as const] : []), ...finished.filter(one => one.id !== runId)]) {
      signal?.throwIfAborted();
      const events = await originalRunEvents(session, run);
      const result = [...events].reverse().find(event => event.type === "tool-result" && event.callId === callId);
      if (result?.type !== "tool-result") continue;
      if (result.skillBound) return undefined;
      const call = events.find(event => event.type === "tool-call" && event.call.id === callId);
      return JSON.stringify({ tool: result.name, ...(call?.type === "tool-call" && { input: call.call.input }), outcome: result.outcome ?? "unknown",
        ...(result.errorCode && { error_code: result.errorCode }), result: result.text }, null, 1);
    }
    return undefined;
  };
}

/** The Session input book owns settled keys; a live Run's durable receipt has not reached that book yet. */
export async function originalInputIdByKey(index: SessionIndex, session: Session, key: string): Promise<string | undefined> {
  const known = (await session.knownInputKeys()).get(key)?.inputId;
  if (known) return known;
  for (const attempt of [...index.attempts].reverse()) {
    if (!attempt.run_id || attempt.refused) continue;
    const events = await originalRunEvents(session, { kind: "run", id: attempt.run_id, revision: 1 });
    const receipt = projectInputReceipts(events).find(one => one.key === key);
    if (receipt) return receipt.steerId;
  }
  return undefined;
}

/** No new queue: the existing Delivery envelope and receiving Session own this accepted Host notification. */
export function sessionNotifier(runtime: Runtime, index: SessionIndexStore, effects: PrologueEffects): NonNullable<AgentInputsPort["notify"]> {
  return (submitted, control) => {
    const input = structuredClone(submitted), owner = { actor_id: control.actor_id, plugin_id: control.plugin_id, install_id: control.install_id, project_id: control.project_id };
    if (!new RegExp(AGENT_INPUT_KEY_PATTERN).test(input.key) || !input.text?.trim()) throw agentErrors.input_not_origin("Invalid session notice key or body", { key: "common.error.invalid" });
    return effects.call(control, async () => {
      await effects.beforeEffect(); effects.assertCurrent();
      const [from, to] = await Promise.all([index.read(input.from_session_id), index.read(input.to_session_id)]);
      for (const saved of [from, to]) {
        if (!saved || Object.entries(owner).some(([key, value]) => saved.owner[key as keyof typeof owner] !== value)) throw agentErrors.input_not_origin("Notice endpoints do not share the caller's installation and project", { key: "common.error.invalid" });
      }
      const [source, target] = await Promise.all([runtime.sessions.open(from!.ref), runtime.sessions.open(to!.ref)]);
      if (source?.state !== "active" || target?.state !== "active") throw agentErrors.input_not_origin("Original notice session is inactive", { key: "workbench.prologue.error.session-ended" });
      await effects.beforeEffect(); effects.assertCurrent();
      // Received and accepted into the target session in one step; the check runs again just before each write.
      const receipt = await runtime.delivery.inject({ from: from!.ref, to: to!.ref, body: input.text, idempotencyKey: input.key }, { assertCurrent: effects.assertCurrent });
      await runtime.delivery.flush();
      return { notification_id: receipt.envelope.id };
    });
  };
}
