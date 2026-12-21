import { DELEGATION_TOOLS } from "../gateway-prompts.js";
import { answeredWords } from "./prologue-questions.js";
import { roundMaterialReads } from "./prologue-material-reads.js";
import type { AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { isTerminalAgentPhase, type AgentStopCategory } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { applyMemoryContext, applyMemoryRecalled } from "./prologue-memory-stream.js";
import { modelFailureReason, type PrologueUsageReceipt } from "../inference.js";
import type { ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { closeInputs, noteInputEvent, steerOf } from "./prologue-inputs.js";
import type { AgentControlState, ModelEvent } from "@prologue/sdk";
export type { PrologueUsageReceipt } from "../inference.js";
export type { TokenCount as PrologueTokenCount } from "@prologue/sdk";
import type {
  AgentRunOffer,
  AgentRunPhase,
  AgentRunSkillRead,
  AgentRunUsage,
  AgentRunView,
  AgentToolActivity,
  AgentTodoItem,
  AgentTurnChanges,
  AgentTurnView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";
import { agentToolActivityKind } from "../tool-catalog.js";
import { skillReadCapability, skillReadHandles, rememberSkillReads, type SkillReadPages } from "./prologue-skill-reads.js";
import { updateUsage, USAGE_HANDLERS } from "./prologue-stream-usage.js";

/**
 * Projects Prologue's model event stream into contract shapes.
 *
 * Two rules run through it: an unknown frame is kept as an unknown frame rather
 * than counted as progress, and a number the provider never reported is never
 * presented as one it did.
 */

/** The Prologue control states this adapter maps from. */
export type PrologueControlState = AgentControlState;

/** The event shapes this projection reads. Anything else is left alone. */
export type PrologueEvent =
  | Extract<ModelEvent, { type: "skill-invoked" }>
  | { type: "prompt"; role: "system" | "user"; text: string; steerId?: string; key?: string; source?: "person" | "app" | "peer"; acceptedAtMs?: number; injection?: import("@prologue/sdk").ExactRef<"envelope">; carried?: Extract<ModelEvent, { type: "prompt" }>["carried"]; notice?: AgentTurnView["notice"]; reportedChild?: string; reportedRun?: string; selfUpdate?: true;
      /** Set by the Host's own projection of a platform reminder (prologue-execution-reminders.ts), never by the runtime. */
      reminder?: AgentTurnView["reminder"] }
  | Extract<ModelEvent, { type: "repeat-noticed" }>
  | { type: "text-delta"; text: string }
  | { type: "reasoning-delta"; text: string }
  | { type: "tool-call"; call: { id: string; name: string; input?: Record<string, unknown> } }
  | { type: "tool-result"; callId: string; name: string; text: string; outcome?: "returned" | "failed"; errorCode?: string; deniedBy?: "person" | "policy"; meta?: Readonly<{ desktopSurfaceIds?: readonly string[]; observationId?: string }> }
  | { type: "awaiting-approval"; effectRef: { kind: "effect"; id: string; revision: number }; pendingRef: { kind: "pending"; id: string; revision: number }; why: string; character?: string }
  | { type: "awaiting-input"; pendingRef: { id: string; revision?: number }; kind: string; why: string }
  | { type: "usage"; receipt: PrologueUsageReceipt }
  | { type: "usage-recorded"; callId: string; receipt: PrologueUsageReceipt }
  | { type: "compaction-usage-recorded"; callId: string; receipt: PrologueUsageReceipt }
  | { type: "compaction-skipped"; usageRecorded?: boolean }
  | { type: "model-response-repair"; reason: "output-truncated" | "stop-held" }
  | { type: "objective-checked"; status: "met" | "continue" | "park" | "stalled" }
  | { type: "history-projected"; sourceRun: { kind: "run"; id: string; revision: number }; omitted: number; reason: "unattributed-opening" }
  | { type: "compaction-started" }
  | { type: "compacted"; replaced?: number; usageRecorded?: boolean }
  | { type: "compaction-failed"; why?: string }
  | { type: "compaction-cancelled" }
  | Extract<ModelEvent, { type: "tripped" }>
  | { type: "agent-control"; state: "running" | "pausing" | "paused" | "sleeping"; untilMs?: number }
  | { type: "retry-waiting"; model: string; attempt: number; waitMs: number; retryAtMs: number; reason: "rate-limited" | "unavailable" | "not-sent"; why: string; status?: number }
  | { type: "turn-changes"; turn: number; changes: ReadonlyArray<{ path: string; byteLength: number; digest: string; checkpointId: string }> }
  | { type: "model-switched"; from: { protocol: string; model: string }; to: { protocol: string; model: string } }
  | { type: "memory-recalled"; method?: string; injected?: ReadonlyArray<{ id: string; version: number }>; omitted?: ReadonlyArray<{ id: string; version: number }>; unavailable?: readonly string[];
      retrieval?: Extract<ModelEvent, { type: "memory-recalled" }>["retrieval"] }
  | { type: "memory-context"; callId: string; status: "prepared" | "not-dispatched" | "dispatched-or-unknown" | "response-observed";
      tokens: number; budgetTokens: number; basis: "conservative-estimate" | "provider-reported";
      references: readonly { receiptId: string; id: string; version: number }[];
      parts: readonly { index: number; tokens: number; form: "entry" | "excerpt" | "summary" }[] }
  | { type: "todo-changed"; items?: ReadonlyArray<{ id?: unknown; text?: unknown; state?: unknown }> }
  | { type: "run-recovered"; atMs: number; transcript: "durable-prefix"; questions?: ReadonlyArray<{ ref: { id: string; revision: number }; kind: string; prompt: string }>; operations: Array<{ summary: string; outcome: "completed" | "failed" | "not-dispatched" | "unknown" }> }
  | { type: "completed" }
  | { type: "failed"; why?: string; error?: { code: string; safeMessage: string; status?: number; providerReason?: string; reason?: string; budgetKind?: "turns" | "duration" | "budget"; deniedBy?: "person" | "policy"; bodyRejected?: true; stop_category?: "model-idle" } }
  | { type: "cancelled" }
  | { type: string; [key: string]: unknown };

export interface PrologueApprovalWaiting {
  pending_id: string;
  effect_id: string;
  pending_revision?: number;
  effect_revision?: number;
  why: string;
  character?: string;
}

/**
 * The kind of stop a runtime code says when the provider is not why (that is `modelFailureReason`, the same reason a single call
 * gets). Read from the code. 兜底（决定 90）：只有 `*_BUDGET_EXCEEDED` 用完的是轮数、时长还是用量，运行时没有字段，只读它自己的英文原句判断，
 * 结果只决定怎么向人说明这次停止。
 */
export function runtimeStopCategory(code: string, safeMessage = "", budgetKind?: "turns" | "duration" | "budget"): AgentStopCategory | null {
  switch (code) {
    case "EFFECT_RECONCILE_REQUIRED": case "EFFECT_PAUSED_FOR_RECONCILE": case "STORAGE_RECONCILE_REQUIRED": return "outcome-unknown";
    case "ROOT_PATH_PROTECTED": return "path-protected";
    case "STORAGE_UNAVAILABLE": return "storage-unavailable";
    // What this Home is handling at once has filled the pool: not the model, and not this round's own limit.
    case "RESOURCE_CAPACITY_FULL": return "room-full";
    case "MEMORY_SCOPE_DENIED": return "memory-permission";
    case "RUN_INTERRUPTED": return "interrupted";
    case "GUARDRAIL_FAILED": return "guardrail-error";
    case "CANCELLED": return "cancelled";
    case "AGENT_BUDGET_EXCEEDED": case "MODEL_BUDGET_EXCEEDED":
      if (budgetKind === "turns") return "turn-limit";
      if (budgetKind === "duration") return "time-limit";
      if (budgetKind === "budget") return "budget";
      return /\bturns?\b|maxTurns/iu.test(safeMessage) ? "turn-limit" : /wall.?clock|duration|timed.?out/iu.test(safeMessage) ? "time-limit" : "budget";
    default: return code.startsWith("CONTEXT_COMPACTION") ? "compaction-failed" : null;
  }
}

export interface PrologueStreamState {
  /** Derived presentation order, not another execution ledger. */
  next_sequence: number;
  command_calls: string[];
  tool_previews?: AgentRunView["tool_previews"];
  command_preview?: AgentRunView["command_preview"];
  submission?: { call_id: string; input?: Record<string, unknown>; accepted: boolean };
  turns: AgentTurnView[];
  activity: AgentToolActivity[];
  usage: AgentRunUsage;
  phase: AgentRunPhase;
  /** Final receipts keyed by network call, never counted again on replay. */
  usage_receipts: Map<string, PrologueUsageReceipt>;
  compaction_receipts: Map<string, PrologueUsageReceipt>;
  compaction_unaccounted: number;
  usage_preview: PrologueUsageReceipt | undefined;
  /** OpenAI-style providers count cached prompt tokens inside input; Anthropic-style report them beside it. */
  prompt_includes_cache?: boolean;
  stop_reason?: string;
  /** What kind of end `stop_reason` describes, set where the event or code said so. */
  stop_category?: AgentStopCategory;
  /** With `stop_category` `model-failed`: why the provider failed the model call (`modelFailureReason`). */
  model_failure?: ModelProviderCheckReason;
  error_code?: string;
  material_reads?: ReturnType<typeof roundMaterialReads>;
  /** Approvals the Run is stopped on. The bridge mirrors these to the Host queue. */
  awaiting_approval: PrologueApprovalWaiting[];
  /** The ledger events its supplements' receipts are projected from (prologue-inputs.ts). */
  input_events: ModelEvent[];
  inputs_closed?: true;
  /** Questions the Run is stopped on, other than approvals. */
  awaiting_input: Array<{ pending_id: string; pending_revision?: number; kind: string; why: string; sequence: number }>;
  /** Frames the contract does not recognize. Kept, never counted as progress. */
  unknown_frames: number;
  /** Open assistant text being streamed in deltas. */
  streaming: string;
  streaming_at: string | null;
  streaming_sequence?: number;
  /** Activity index of the reasoning being streamed; reasoning is shown as activity, never merged into what the model said. */
  reasoning_index?: number;
  /** The SDK is continuing an answer the output limit cut off: its thinking must not close that answer. */
  continuing?: true;
  /** What the Run took from memory at its start (the runtime's own event: references and versions only). */
  memory_recalled?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentMemoryRecallFact;
  /** The Run's own step list as the runtime last replaced it. */
  todo?: AgentTodoItem[];
  /** Files each writing turn really changed, from the runtime's `turn-changes` (receipts, not the model's account). */
  turn_changes: AgentTurnChanges[];
  /** What the round suggested, each as its own suggest tool recorded it in its result (never the model's account of it). */
  offers: AgentRunOffer[];
  /** The catalog reads still under way, by ledger sequence, and the Skill bodies the round's reads returned (the catalog's own answers). */
  skill_read_calls: Map<number, { capability: string; handles: readonly (string | undefined)[] }>;
  skill_read_pages?: SkillReadPages;
  methods?: AgentFrozenStart["skills"];
  skill_reads: AgentRunSkillRead[];
  /** While the Run sleeps on its own: when it wakes. */
  sleeping_until?: string;
  /** While a model call waits to try again: when, and why. */
  retry_wait?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRetryWait;
  /** The model the person switched this Run to (since its last `model-switched`), and one asked for but not yet in effect. */
  model_now?: string;
  model_now_provider?: string;
  model_requested?: string;
  model_requested_provider?: string;
}

export function emptyPrologueStreamState(): PrologueStreamState {
  return {
    next_sequence: 1,
    command_calls: [],
    turns: [],
    activity: [],
    usage: { tokens: { input: 0, output: 0 }, unavailable_reason: "unreported" },
    phase: "starting",
    usage_receipts: new Map(),
    compaction_receipts: new Map(),
    compaction_unaccounted: 0,
    usage_preview: undefined,
    awaiting_approval: [],
    awaiting_input: [],
    input_events: [],
    unknown_frames: 0,
    streaming: "",
    streaming_at: null,
    turn_changes: [],
    offers: [],
    skill_read_calls: new Map(),
    skill_reads: [],
  };
}

/**
 * `pausing` stays `running`: Prologue has been asked to pause but has not
 * reached a model boundary, and saying "paused" before it does would be a
 * claim the runtime has not made. `sleeping` is `running` too: the Run goes on
 * by itself and waits for nobody; when it wakes is `sleeping_until`.
 */
export function prologuePhaseOf(state: PrologueControlState): AgentRunPhase {
  return state === "pausing" || state === "sleeping" ? "running" : state;
}

const clip = (value: string) => cutWithEllipsis(value, 200, { prefixLength: 200 });

function target(input: Record<string, unknown> | undefined): string {
  if (!input) return "";
  // A command is its whole argv: "npm test" says what ran, "npm" alone does not.
  if (typeof input.executable === "string" && input.executable !== "") {
    const words = [input.executable, ...(Array.isArray(input.argv) ? input.argv.map(String) : [])]
      .map(word => word !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, "'\\''")}'`);
    const line = words.join(" ");
    return clip(line);
  }
  // A business gateway call names its capability; the surface turns that into the capability's title.
  for (const key of ["path", "file_path", "command", "pattern", "query", "capability_id"]) {
    const value = input[key];
    if (typeof value !== "string" || value === "") continue;
    return clip(value);
  }
  return "";
}

/** L5-16 bounds diagnostic previews in the activity log. */
export const ACTIVITY_PREVIEW_CHARS = 16_384;

/** Reasoning ends when anything else begins: text, a tool call, a prompt, a stop. */
function closeReasoning(state: PrologueStreamState): void {
  const index = state.reasoning_index;
  if (index === undefined) return;
  delete state.reasoning_index;
  const entry = state.activity[index];
  if (entry?.state === "started") state.activity[index] = { ...entry, state: "completed" };
}

function closeStreaming(state: PrologueStreamState): void {
  closeReasoning(state);
  if (state.streaming === "") return;
  state.turns.push({
    turn_id: `assistant-${state.turns.length + 1}`,
    kind: "assistant",
    text: state.streaming,
    at: state.streaming_at,
    sequence: state.streaming_sequence,
  });
  state.streaming = "";
  state.streaming_at = null;
  delete state.streaming_sequence;
}

/** Close the open assistant text without touching reasoning, so text and reasoning keep their order. */
function closeStreamingText(state: PrologueStreamState): void {
  const reasoning = state.reasoning_index;
  delete state.reasoning_index;
  closeStreaming(state);
  if (reasoning !== undefined) state.reasoning_index = reasoning;
}

/**
 * Only the original SDK approval records can prove that a specific call never dispatched. Read them at closure,
 * because a waiting event may have been answered since it was emitted. Missing or ambiguous origins stay unknown.
 */
type ApprovalCallReader = (waiting: PrologueApprovalWaiting) => string | undefined;

function closeAwaitingApproval(state: PrologueStreamState, readCall?: ApprovalCallReader): void {
  for (const waiting of state.awaiting_approval) {
    const callId = readCall?.(waiting);
    if (callId === undefined) continue;
    // SDK call ids may repeat. An ambiguous association cannot prove which activity never ran.
    const matches = state.activity.filter(activity => activity.call_id === callId);
    const activity = matches.length === 1 ? matches[0] : undefined;
    if (activity?.state !== "started") continue;
    replaceActivity(state.activity, activity, { state: "failed", summary: `${activity.name} · ended-awaiting-approval`, ended_by: "round-ended" });
  }
}

/** A restored prefix is readable history, not a live stream or a tool receipt. */
export function closeInterruptedPrologueStream(state: PrologueStreamState, readCall?: ApprovalCallReader): void {
  delete state.tool_previews;
  delete state.command_preview;
  closeStreaming(state);
  closeInputs(state);
  closeSleep(state);
  closeAwaitingApproval(state, readCall);
  for (const activity of state.activity) {
    if (activity.state === "started") replaceActivity(state.activity, activity, { state: "unknown", summary: `${activity.name} · interrupted` });
  }
  // `usage` is shared with views already published (frozen), so it is replaced, never changed in place.
  state.usage = { ...state.usage, unavailable_reason: "interrupted" };
}

/** A Run that ended is not asleep any more: a wait it was in ends with it. */
function closeSleep(state: PrologueStreamState): void {
  if (state.sleeping_until === undefined) return;
  delete state.sleeping_until;
  const asleep = state.activity.find(item => item.name === "sleep-wait" && item.state === "started");
  if (asleep) replaceActivity(state.activity, asleep, { state: "completed", summary: "sleep-wait · run-ended" });
}

const desktopSurfaces = new WeakMap<PrologueStreamState, Set<string>>();
const desktopObservations = new WeakMap<PrologueStreamState, Set<string>>();

function remember(map: WeakMap<PrologueStreamState, Set<string>>, state: PrologueStreamState, id: string): void {
  const ids = map.get(state) ?? new Set<string>();
  ids.add(id);
  map.set(state, ids);
}

/** The desk a round was given, when the desktop is attached: the round's start returns it and its attempt keeps it. */
export interface RoundDesk {
  readonly skill_read_pages?: SkillReadPages;
  readonly desktop_target?: string;
  readonly desktop_targets?: readonly string[];
}

/**
 * A run's stream state before its first event, the same for a run just started and one restored. A call to any desk target
 * this session was given is a desktop step whether or not the round listed the surfaces.
 */
export function runStreamState(promptIncludesCache: boolean, desk: RoundDesk, frozen?: AgentFrozenStart): PrologueStreamState {
  const state = emptyPrologueStreamState();
  state.prompt_includes_cache = promptIncludesCache;
  state.methods = frozen?.skills;
  if (desk.skill_read_pages) state.skill_read_pages = desk.skill_read_pages;
  if (frozen?.text_materials.length) state.material_reads = roundMaterialReads(frozen);
  if (desk.desktop_target) remember(desktopSurfaces, state, desk.desktop_target);
  for (const id of desk.desktop_targets ?? []) remember(desktopSurfaces, state, id);
  return state;
}

/** Surface ids from a surface-list result (structured `meta.desktopSurfaceIds`, falling back to legacy saved text). Returns whether any desktop was listed. */
function rememberDesktopSurfaces(state: PrologueStreamState, event: Extract<PrologueEvent, { type: "tool-result" }>): boolean {
  if (event.meta?.desktopSurfaceIds) {
    for (const id of event.meta.desktopSurfaceIds) remember(desktopSurfaces, state, id);
    return event.meta.desktopSurfaceIds.length > 0;
  }
  const pattern = /^(\S+) — desktop,/gm;
  let found = false;
  for (let match = pattern.exec(event.text); match; match = pattern.exec(event.text)) {
    remember(desktopSurfaces, state, match[1]!);
    found = true;
  }
  return found;
}

/** An observation produced by looking at a desktop surface (structured `meta.observationId`, falling back to legacy saved text). */
function rememberDesktopObservation(state: PrologueStreamState, event: Extract<PrologueEvent, { type: "tool-result" }>): void {
  if (event.meta?.observationId) {
    remember(desktopObservations, state, event.meta.observationId);
    return;
  }
  const match = /^observation (\S+) /m.exec(event.text);
  if (match?.[1]) remember(desktopObservations, state, match[1]);
}

function desktopCall(state: PrologueStreamState, name: string, input: Record<string, unknown> | undefined): boolean {
  const targetId = typeof input?.target === "string" ? input.target : "";
  const observationId = typeof input?.observation === "string" ? input.observation : "";
  if ((name === "surface-observe" || name === "surface-act") && targetId !== "" && desktopSurfaces.get(state)?.has(targetId)) return true;
  return name === "surface-act" && observationId !== "" && (desktopObservations.get(state)?.has(observationId) ?? false);
}

/** SDK previews contain a safe target and byte count, never the arguments. Parallel drafts have separate indexes. */
function applyToolGeneration(state: PrologueStreamState, event: PrologueEvent): boolean {
  const { modelCallId, index, callId, name, phase, bytes, target } = event as Extract<ModelEvent, { type: "tool-generation" }>;
  const others = (state.tool_previews ?? []).filter(item => item.model_call_id !== modelCallId || item.index !== index);
  if (phase !== "discarded") others.push({ index, name, phase, bytes, ...(modelCallId ? { model_call_id: modelCallId } : {}),
    ...(callId ? { call_id: callId } : {}), ...(target ? { target } : {}) });
  state.tool_previews = others;
  return true;
}

function applyCommandProgress(state: PrologueStreamState, event: PrologueEvent): boolean {
  const { callId, commandId, phase, bytes, tail } = event as Extract<ModelEvent, { type: "command-progress" }>;
  if (phase === "finished" && state.command_preview?.command_id === commandId) {
    delete state.command_preview;
    return true;
  }
  if (phase !== "running" || !bytes || !tail || !state.activity.some(item => item.call_id === callId && item.state === "started")) return false;
  state.command_preview = { call_id: callId, command_id: commandId, bytes, tail };
  return true;
}

function noteToolCall(state: PrologueStreamState, event: Extract<PrologueEvent, { type: "tool-call" }>, at: string | null): boolean {
  const call = event.call;
  // This is a new ledger event. A provider may reuse a call id, even for a simultaneous attempt.
  // The transport handles duplicate frames by sequence, not by call id.
  if (state.tool_previews) state.tool_previews = state.tool_previews.filter(item => item.call_id !== call.id);
  closeStreaming(state);
  if (call.name === SUBMIT_RESULT_TOOL) state.submission = { call_id: call.id, input: call.input, accepted: false };
  const named = call.name === "ask-user" ? askedOf(call.input) ?? target(call.input) : target(call.input);
  const sequence = state.next_sequence++;
  state.material_reads?.start(sequence, call.name, call.input);
  const capability = skillReadCapability(call.name, call.input);
  if (capability) state.skill_read_calls.set(sequence, { capability, handles: skillReadHandles(call.name, call.input) });
  // The one place a step's kind is written: the catalog's, for a tool it lists.
  const nested = call.name === DELEGATION_TOOLS.start && call.input && Object.hasOwn(call.input, "subagent");
  const kind = agentToolActivityKind(nested ? "dispatch-subagent" : call.name);
  state.activity.push({
    call_id: call.id,
    name: call.name,
    ...(kind ? { activity_kind: kind } : {}),
    target: named,
    ...(call.input?.capability_id === named && typeof call.input?.provider_id === "string" && { provider_id: call.input.provider_id }),
    ...(desktopCall(state, call.name, call.input) ? { surface: "desktop" as const } : {}),
    state: "started",
    summary: call.name,
    at,
    sequence,
  });
  return true;
}

/** The SDK emits this once an invocation returns. It can precede or follow the
 * tool result. Never infer an invocation, its identity or its status from text. */
function noteSkill(state: PrologueStreamState, event: Extract<ModelEvent, { type: "skill-invoked" }>, at: string | null): boolean {
  const { skillRef: { id, revision }, mode, source, status, callId } = event;
  let prior: AgentToolActivity | undefined;
  for (let i = state.activity.length - 1; i >= 0; i--) {
    const step = state.activity[i]!;
    if (step.call_id === callId && (step.name === "invoke-skill" || step.skill)) { prior = step; break; }
  }
  if (prior?.skill) return false;
  const method = state.methods?.find(item => item.runtime_ref?.id === id && item.runtime_ref.revision === revision);
  const skill = { id, revision, mode, source, status, ...(method ? { name: method.name } : {}) };
  const result = status === "failed" ? "failed" as const : "completed" as const;
  if (prior) replaceActivity(state.activity, prior, { skill, ...(prior.state === "started" || prior.state === "completed" ? { state: result } : {}) });
  else state.activity.push({ call_id: callId, name: "skill", target: "", state: result, summary: "", at, sequence: state.next_sequence++, skill });
  return true;
}

function noteToolResult(state: PrologueStreamState, event: Extract<PrologueEvent, { type: "tool-result" }>, at: string | null): boolean {
  // The SDK emits parallel tool results in call order. Match their tool as
  // well as their id. The corresponding reads are held by ledger sequence.
  const index = state.activity.findIndex(entry => entry.call_id === event.callId && entry.name === event.name
    && (entry.state === "started" || (entry.skill && entry.output === undefined)));
  if (index < 0) return false;
  if (state.command_preview?.call_id === event.callId) delete state.command_preview;
  const prior = state.activity[index]!;
  if (event.name === SUBMIT_RESULT_TOOL && state.submission?.call_id === event.callId)
    state.submission.accepted = event.outcome === "returned" && !event.errorCode;
  const listed = event.name === "surface-list" && rememberDesktopSurfaces(state, event);
  if (event.name === "surface-observe" && prior.surface === "desktop") rememberDesktopObservation(state, event);
  if (event.name.startsWith(SUGGEST_TOOL_PREFIX) && event.outcome === "returned") rememberOffer(state, event.text);
  const { sequence } = prior;
  const skill = sequence === undefined ? undefined : state.skill_read_calls.get(sequence);
  if (skill && sequence !== undefined) {
    state.skill_read_calls.delete(sequence);
    if (event.outcome === "returned" && !event.errorCode) {
      const next = [...state.skill_reads];
      rememberSkillReads(next, skill.capability, event.callId, event.text, skill.handles, state.skill_read_pages);
      if (next.length !== state.skill_reads.length) state.skill_reads = next;
    }
  }
  const materialId = sequence === undefined ? undefined : state.material_reads?.finish(sequence, event.text, event.outcome === "returned" && !event.errorCode);
  const failure = event.outcome === "failed" || event.errorCode ? failureOf(event) : {};
  const read = event.outcome === "returned" && !event.errorCode ? delegatedRuns(event.name, event.text) : undefined;
  const answers = event.name === "ask-user" && event.outcome === "returned" && !event.errorCode ? answeredWords(event.text) : undefined;
  const output = event.text.slice(0, ACTIVITY_PREVIEW_CHARS);
  state.activity[index] = {
    ...prior,
    ...(materialId ? { read_material_id: materialId } : {}),
    ...(read?.length ? { read_delegated_runs: read } : {}),
    ...failure,
    state: event.errorCode === "EFFECT_RECONCILE_REQUIRED"
      ? "unknown"
      : event.outcome === "failed" || prior.skill?.status === "failed"
        ? "failed"
        : event.outcome === "returned" || (prior.skill?.status === "succeeded" && !event.errorCode)
          ? "completed"
          : "unknown",
    summary: event.errorCode ? `${event.name} · ${event.errorCode}` : event.name,
    ...answers,
    output,
    output_truncated: output.length < event.text.length,
    at,
    ...(listed ? { surface: "desktop" as const } : {}),
  };
  return true;
}

// R8 第三方固定格式兜底（决定 90）：the SDK gives one code, EFFECT_NOT_AUTHORIZED, both for an effect the person declined and for one
// policy refused; only its own fixed sentence for an effect in the `denied` state (effect-policy dispatch) tells the person's "no".
// It only names the step as declined on the page; nothing runs or is allowed on it.
const PERSON_DECLINED = "EFFECT_NOT_AUTHORIZED: This effect is denied;";

/**
 * The structured failure of a tool result as the runtime reports it: its own code and, for a declined effect, so. A refusal the Host
 * raised is recorded by the Host under the call id when it refuses (`tool_refusals`) and put on the step by `applyToolFailures`;
 * its words crossing the runtime are never read back for it (decision 90).
 */
function failureOf(event: Extract<PrologueEvent, { type: "tool-result" }>): Pick<AgentToolActivity, "error_code" | "ended_by"> {
  const code = event.errorCode;
  const declined = event.deniedBy !== undefined
    ? event.deniedBy === "person"
    : event.errorCode === "EFFECT_NOT_AUTHORIZED" && event.text.startsWith(PERSON_DECLINED);
  return { ...(code ? { error_code: code } : {}), ...(declined ? { ended_by: "person-declined" as const } : {}) };
}

/** What the Host recorded about its own refusals of this run's calls, by SDK call id. */
export type ToolFailureRecords = Record<string, {
  /** A null reason means an input/tool mismatch with no permission label. */
  reason?: AgentToolActivity["failure_reason"] | null;
  code?: string;
  kind?: AgentToolActivity["error_kind"];
  fields?: AgentToolActivity["error_fields"];
}>;

/** Put each refusal on its unique failed call. Duplicate ids do not attest which event was refused. */
export function applyToolFailures(activity: AgentToolActivity[], records: ToolFailureRecords): void {
  const slots = new Map<string, number | null>();
  activity.forEach(({ call_id }, index) => {
    if (Object.hasOwn(records, call_id)) slots.set(call_id, slots.has(call_id) ? null : index);
  });
  for (const [id, index] of slots) {
    if (index === null || activity[index]!.state !== "failed") continue;
    const { failure_reason, ...rest } = activity[index]!;
    const { reason = failure_reason, code, kind, fields } = records[id]!;
    activity[index] = { ...rest, ...(code && { error_code: code }), ...(kind && { error_kind: kind }), ...(fields?.length && { error_fields: fields }),
      ...(reason && { failure_reason: reason }) };
  }
}

/**
 * Steps and turns are never changed in place: a change is a new entry in the same position. A published view shares the entries it
 * was built from, so a later change can never reach into a view a listener already holds.
 */
export function replaceActivity(activity: AgentToolActivity[], item: AgentToolActivity, change: Partial<AgentToolActivity>): void {
  activity[activity.indexOf(item)] = { ...item, ...change };
}

/** A suggestion the round's own suggest tool recorded: its result carries the offer exactly as checked, once per id. */
function rememberOffer(state: PrologueStreamState, text: string): void {
  let offer: AgentRunOffer | undefined;
  try { offer = (JSON.parse(text) as { offer?: AgentRunOffer }).offer; } catch { return; /* not a record the tool wrote */ }
  if (!offer || typeof offer.offer_id !== "string" || state.offers.some(held => held.offer_id === offer!.offer_id)) return;
  state.offers = [...state.offers, offer];
}

function applyResponseRepair(state: PrologueStreamState, frame: PrologueEvent, at: string | null): boolean {
  const event = frame as Extract<PrologueEvent, { type: "model-response-repair" }>;
  if (event.reason === "output-truncated") {
    // One answer in several calls: what the model writes next joins the text it was cut off in.
    state.continuing = true;
    const sequence = state.next_sequence++;
    state.activity.push({ call_id: `model-continue-${sequence}`, name: "continue-writing", target: "",
      state: "completed", summary: "continue-writing · output-truncated", at, sequence });
    return true;
  }
  return false;
}

// The Run replaced its own step list (update-todo): the latest list stands as a whole, as the runtime keeps it.
function applyTodoChanged(state: PrologueStreamState, event: PrologueEvent, _at: string | null): boolean {
  const items = (event as Extract<PrologueEvent, { type: "todo-changed" }>).items ?? [];
  const states = new Set<AgentTodoItem["state"]>(["pending", "in-progress", "done", "abandoned"]);
  state.todo = items.flatMap(item => typeof item.id === "string" && typeof item.text === "string" && states.has(item.state as AgentTodoItem["state"])
    ? [{ id: item.id, text: item.text, state: item.state as AgentTodoItem["state"] }] : []);
  return true;
}

// The person's (or the Run's own) control of the Run changed. Only sleeping says something the phase does not.
function applyAgentControl(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const control = event as Extract<PrologueEvent, { type: "agent-control" }>;
  const asleep = state.activity.findIndex(item => item.name === "sleep-wait" && item.state === "started");
  if (control.state === "sleeping" && typeof control.untilMs === "number" && Number.isFinite(control.untilMs)) {
    closeStreaming(state);
    const until = new Date(control.untilMs).toISOString();
    state.sleeping_until = until;
    if (asleep >= 0) replaceActivity(state.activity, state.activity[asleep]!, { target: until, at });
    else state.activity.push({ call_id: `sleep-${state.next_sequence}`, name: "sleep-wait", target: until, state: "started",
      summary: "sleep-wait", at, sequence: state.next_sequence++ });
    return true;
  }
  if (state.sleeping_until === undefined) return true; // Pause and resume also publish a phase without a sleep entry.
  delete state.sleeping_until;
  if (asleep >= 0) replaceActivity(state.activity, state.activity[asleep]!, { state: "completed", summary: "sleep-wait · woke", at });
  return true;
}

// What this turn really wrote, from the runtime's write receipts: the timeline shows it and links to the checkpoint.
function applyTurnChanges(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const changed = event as Extract<PrologueEvent, { type: "turn-changes" }>;
  if (!Number.isSafeInteger(changed.turn) || !Array.isArray(changed.changes) || !changed.changes.length
    || state.turn_changes.some(entry => entry.turn === changed.turn)) return false;
  closeStreaming(state);
  state.turn_changes = [...state.turn_changes, { turn: changed.turn, sequence: state.next_sequence++, at,
    files: changed.changes.map(file => ({ path: file.path, byte_length: file.byteLength, digest: file.digest, checkpoint_id: file.checkpointId })) }];
  return true;
}

// The person switched the model during the Run; from the next model call on, calls go to the new one.
function applyModelSwitched(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const switched = event as Extract<PrologueEvent, { type: "model-switched" }>;
  if (typeof switched.to?.model !== "string") return false;
  closeStreaming(state);
  state.model_now = switched.to.model;
  if (state.model_requested === switched.to.model && state.model_requested_provider) state.model_now_provider = state.model_requested_provider;
  else delete state.model_now_provider;
  delete state.model_requested;
  delete state.model_requested_provider;
  const sequence = state.next_sequence++;
  state.activity.push({ call_id: `model-switch-${sequence}`, name: "model-switch", target: `${switched.from?.model ?? ""} → ${switched.to.model}`,
    state: "completed", summary: "model-switch", at, sequence });
  return true;
}

function applyRunRecovered(state: PrologueStreamState, event: PrologueEvent, at: string | null, readCall?: ApprovalCallReader): boolean {
  const recovered = event as Extract<PrologueEvent, { type: "run-recovered" }>;
  closeInterruptedPrologueStream(state, readCall);
  // The page says it from `common.agent.recovered.*` (decision 97); the run view keeps the runtime's facts, not words.
  state.turns.push({ turn_id: `recovery-${state.turns.length + 1}`, kind: "notice", text: "", notice: "recovered", at, sequence: state.next_sequence++,
    recovered: { operations: recovered.operations.map(({ summary, outcome }) => ({ summary, outcome })) } });
  for (const question of recovered.questions ?? []) {
    if (!state.awaiting_input.some(held => held.pending_id === question.ref.id && held.pending_revision === question.ref.revision)) {
      state.awaiting_input.push({ pending_id: question.ref.id, pending_revision: question.ref.revision,
        kind: question.kind, why: question.prompt, sequence: state.next_sequence++ });
    }
  }
  return true;
}

/**
 * A model call that failed and will be tried again (Prologue's `retry-waiting`, emitted just before the wait). The time and
 * the reason are the runtime's; a later wait replaces an earlier one. Nothing is added to the activity: it is not a step.
 */
function applyRetryWaiting(state: PrologueStreamState, event: PrologueEvent): boolean {
  const wait = event as Extract<PrologueEvent, { type: "retry-waiting" }>;
  if (!Number.isFinite(wait.retryAtMs) || !["rate-limited", "unavailable", "not-sent"].includes(wait.reason)) return false;
  state.retry_wait = { until: new Date(wait.retryAtMs).toISOString(), reason: wait.reason, attempt: wait.attempt };
  return true;
}

/** What a model call that is answering, or a Run that ended or stopped to ask, says: the wait to retry is over. */
const ENDS_RETRY_WAIT = new Set(["text-delta", "reasoning-delta", "tool-call", "usage-recorded", "awaiting-approval", "awaiting-input",
  "compaction-started", "tripped", "completed", "failed", "cancelled"]);

type Handler = (state: PrologueStreamState, event: PrologueEvent, at: string | null, readCall?: ApprovalCallReader) => boolean;

const childCallId = (id: string) => `subagent-${id}`;

function applyPrompt(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const prompt = event as Extract<PrologueEvent, { type: "prompt" }>;
  // A platform reminder is shown by which one it is and its facts, never by the wording the model read (62-4B-1f).
  const reminder = prompt.source === "app" && !prompt.text && prompt.notice === "execution-reminder" && prompt.reminder ? prompt.reminder : undefined;
  if (prompt.text === "" && !(prompt.source === "peer" && prompt.notice) && !reminder) return false;
  closeStreaming(state);
  const report = prompt.source === "peer" && prompt.reportedChild && childCallId(prompt.reportedChild);
  state.turns.push({
    ...(report && state.activity.some(item => item.name === "subagent" && item.call_id === report) ? { report_for: report } : {}),
    turn_id: `${prompt.role}-${state.turns.length + 1}`,
    kind: prompt.role === "system" ? "system" : prompt.source === "app" || prompt.source === "peer" ? "notice" : "user",
    text: prompt.text,
    ...(prompt.source === "peer" && !prompt.text && prompt.notice ? { notice: prompt.notice, ...(prompt.selfUpdate ? { self_update: true as const } : {}) } : {}),
    ...(reminder ? { notice: "execution-reminder" as const, reminder: structuredClone(reminder) } : {}),
    at,
    sequence: state.next_sequence++,
    ...steerOf(prompt.role, prompt.steerId),
  });
  return true;
}

const REPEAT_KINDS: ReadonlySet<string> = new Set(["repeated-errors", "repeated-calls", "repeated-text"]);

/**
 * The runtime noted that the round keeps repeating itself (its own `repeat-noticed`, `config.agent.repeatNotice`): the model already
 * read the runtime's note, so the platform adds none; the run view keeps what repeated and how often, for a page to say so (62-4B-1f).
 */
function applyRepeatNoticed(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const noticed = event as Extract<PrologueEvent, { type: "repeat-noticed" }>;
  if (!REPEAT_KINDS.has(noticed.kind) || !Number.isSafeInteger(noticed.count) || noticed.count < 1) return false;
  closeStreaming(state);
  state.turns.push({ turn_id: `repeat-${state.turns.length + 1}`, kind: "notice", text: "", notice: "repeat",
    repeat: { kind: noticed.kind, count: noticed.count }, at, sequence: state.next_sequence++ });
  return true;
}

function applyReasoningDelta(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const delta = event as Extract<PrologueEvent, { type: "reasoning-delta" }>;
  if (delta.text === "") return false;
  if (!state.continuing) closeStreamingText(state);
  let index = state.reasoning_index;
  if (index === undefined) {
    index = state.activity.push({ call_id: `reasoning-${state.next_sequence}`, name: "reasoning", target: "", state: "started",
      summary: "reasoning", output: "", at, sequence: state.next_sequence++ }) - 1;
    state.reasoning_index = index;
  }
  const entry = state.activity[index]!, text = (entry.output ?? "") + delta.text;
  state.activity[index] = { ...entry, output: text.slice(0, ACTIVITY_PREVIEW_CHARS), output_truncated: text.length > ACTIVITY_PREVIEW_CHARS, at };
  return true;
}

function applyTextDelta(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const delta = event as Extract<PrologueEvent, { type: "text-delta" }>;
  if (delta.text === "") return false;
  closeReasoning(state);
  delete state.continuing;
  if (state.streaming === "") {
    state.streaming_at = at;
    state.streaming_sequence = state.next_sequence++;
  }
  state.streaming += delta.text;
  return true;
}

/** Only a successful, structured tool receipt proves which results the model was given. */
function delegatedRuns(name: string, text: string): string[] | undefined {
  if (name !== DELEGATION_TOOLS.check && name !== DELEGATION_TOOLS.start && name !== DELEGATION_TOOLS.follow) return;
  try {
    const payload = JSON.parse(text);
    const works = name === DELEGATION_TOOLS.check ? payload?.works : [payload?.delegated ?? payload?.work];
    if (Array.isArray(works)) return works.flatMap(item => typeof item?.result_run_id === "string" ? [item.result_run_id] : []);
  } catch { /* A truncated receipt cannot confirm delivery. */ }
}

function applyCommandReceipt(state: PrologueStreamState, event: PrologueEvent): boolean {
  const callId = (event as { callId?: unknown }).callId;
  if (typeof callId !== "string") return false;
  if (state.command_preview?.call_id === callId) delete state.command_preview;
  if (!state.command_calls.includes(callId)) state.command_calls.push(callId);
  return true;
}

function applyAwaitingApproval(state: PrologueStreamState, event: PrologueEvent): boolean {
  const waiting = event as Extract<PrologueEvent, { type: "awaiting-approval" }>;
  closeStreaming(state);
  state.awaiting_approval.push({
    pending_id: waiting.pendingRef.id,
    effect_id: waiting.effectRef.id,
    ...(waiting.pendingRef.revision === undefined ? {} : { pending_revision: waiting.pendingRef.revision }),
    ...(waiting.effectRef.revision === undefined ? {} : { effect_revision: waiting.effectRef.revision }),
    why: waiting.why,
    ...(waiting.character === undefined ? {} : { character: waiting.character }),
  });
  state.phase = "awaiting-review";
  return true;
}

function applyAwaitingInput(state: PrologueStreamState, event: PrologueEvent): boolean {
  const waiting = event as Extract<PrologueEvent, { type: "awaiting-input" }>;
  if (waiting.kind === "effect-approval") return false;
  closeStreaming(state);
  state.awaiting_input.push({
    pending_id: waiting.pendingRef.id,
    pending_revision: waiting.pendingRef.revision,
    kind: waiting.kind,
    why: waiting.why,
    sequence: state.next_sequence++,
  });
  state.phase = "awaiting-input";
  return true;
}

function applyCompactionStarted(state: PrologueStreamState, _event: PrologueEvent, at: string | null): boolean {
  state.compaction_unaccounted++;
  updateUsage(state);
  closeStreaming(state);
  const sequence = state.next_sequence++;
  // Each page words compaction from `common.agent.compaction.*` (decision 97); the run view keeps facts, not localized text.
  state.activity.push({ call_id: `context-compaction-${sequence}`, name: "compaction", state: "started", at, sequence,
    target: "", summary: "", compaction: { outcome: "started" } });
  state.phase = "compacting";
  return true;
}

function applyCompactionEnded(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const activity = [...state.activity].reverse().find(item => item.name === "compaction" && item.state === "started");
  const succeeded = event.type === "compacted";
  const skipped = event.type === "compaction-skipped";
  if (activity && (succeeded || skipped) && event.usageRecorded === true) state.compaction_unaccounted = Math.max(0, state.compaction_unaccounted - 1);
  updateUsage(state);
  const replaced = succeeded && typeof event.replaced === "number" && Number.isSafeInteger(event.replaced) && event.replaced >= 0
    ? event.replaced : undefined;
  const compaction: NonNullable<AgentToolActivity["compaction"]> = succeeded
    ? (replaced === undefined ? { outcome: "updated" } : { outcome: "updated", replaced })
    : { outcome: skipped ? "skipped" : event.type === "compaction-cancelled" ? "cancelled" : "failed" };
  if (activity) replaceActivity(state.activity, activity, { state: succeeded || skipped ? "completed" : "failed", summary: "", compaction, at });
  state.phase = "running";
  // A failed compaction is not the round's end: the round goes on while its history fits, and says so if it stops.
  if (event.type === "compaction-cancelled") {
    state.stop_reason = "Context compaction was cancelled; the context was not replaced";
    state.stop_category = "compaction-cancelled";
  }
  return true;
}

/** The round's end: what it was streaming closes, a wait it slept in ends, and the phase says how it ended. */
function endRound(state: PrologueStreamState, phase: AgentRunPhase, stopReason?: string, readCall?: ApprovalCallReader, category?: AgentStopCategory): boolean {
  closeStreaming(state);
  closeSleep(state);
  closeAwaitingApproval(state, readCall);
  state.phase = phase;
  if (stopReason !== undefined) state.stop_reason = stopReason;
  if (category !== undefined) state.stop_category = category;
  return true;
}

function applyTripped(state: PrologueStreamState, event: PrologueEvent, _at: string | null, readCall?: ApprovalCallReader): boolean {
  const tripped = event as Extract<PrologueEvent, { type: "tripped" }>;
  // A guardrail stop is terminal but is not a failure of the work.
  return endRound(state, "stopped", tripped.railFailed === true
    ? `Guardrail ${tripped.rail} failed and stopped the round`
    : `Guardrail ${tripped.rail} stopped the round: ${tripped.why}`, readCall, tripped.railFailed === true ? "guardrail-error" : "guardrail");
}

function applyFailed(state: PrologueStreamState, event: PrologueEvent, _at: string | null, readCall?: ApprovalCallReader): boolean {
  const failed = event as Extract<PrologueEvent, { type: "failed"; why?: string }>;
  const error = failed.error, code = error?.code;
  if (code) state.error_code = code;
  if (error?.stop_category === "model-idle" || error?.reason === "idle-timeout") return endRound(state, "stopped", error.safeMessage, readCall, "model-idle");
  // What the run gives for developers: the runtime's code and English message, never the person's words (`stop_category` is).
  const said = error ? `${error.code}: ${error.safeMessage}` : failed.why ?? "The runtime reported a failure without a reason";
  // The provider failed the model call: the same reason, words and next step a single call gets, from the runtime's fields.
  const reason = error && modelFailureReason(error.code, { status: error.status, provider_reason: error.providerReason, body_rejected: error.bodyRejected === true });
  if (reason) {
    state.model_failure = reason;
    return endRound(state, "failed", said, readCall, "model-failed");
  }
  return endRound(state, "failed", said, readCall, (error ? runtimeStopCategory(error.code, error.safeMessage, error.budgetKind) : null) ?? "model-error");
}

/**
 * Neither counted as progress nor dropped: the stream carried something this contract does not know, and that fact is
 * worth keeping.
 */
function applyUnknown(state: PrologueStreamState): boolean {
  state.unknown_frames += 1;
  return true;
}

/**
 * A child Agent this round started, and how it ended: one step per child, named by the role it runs as. The child's own work stays in
 * its own session; a cancelled child is a failed step with the runtime's `CANCELLED` code.
 */
function applySubagent(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const child = event as Extract<ModelEvent, { type: "subagent-started" | "subagent-ended" }>;
  const call_id = childCallId(child.ref.id), step = state.activity.find(item => item.name === "subagent" && item.call_id === call_id);
  if (child.type === "subagent-started") {
    if (step) return false;
    state.activity.push({ call_id, name: "subagent", target: child.character ?? "", child_run: { session_id: child.session.id, run_id: child.run.id },
      state: "started", summary: "", at, sequence: state.next_sequence++ });
    return true;
  }
  if (step?.state !== "started") return false;
  replaceActivity(state.activity, step, { state: child.state === "completed" ? "completed" : "failed", ...(child.state === "cancelled" ? { error_code: "CANCELLED" } : {}), at });
  return true;
}

/** Every event the stream reads, by type; anything else is an unknown frame. */
const HANDLERS: Readonly<Record<string, Handler>> = {
  "skill-invoked": (state, event, at) => noteSkill(state, event as Extract<ModelEvent, { type: "skill-invoked" }>, at),
  "tool-generation": applyToolGeneration,
  "command-progress": applyCommandProgress,
  "subagent-started": applySubagent,
  "subagent-ended": applySubagent,
  prompt: applyPrompt,
  "repeat-noticed": applyRepeatNoticed,
  "reasoning-delta": applyReasoningDelta,
  "text-delta": applyTextDelta,
  "command-receipt": applyCommandReceipt,
  "tool-call": (state, event, at) => noteToolCall(state, event as Extract<PrologueEvent, { type: "tool-call" }>, at),
  "tool-result": (state, event, at) => noteToolResult(state, event as Extract<PrologueEvent, { type: "tool-result" }>, at),
  "awaiting-approval": applyAwaitingApproval,
  "awaiting-input": applyAwaitingInput,
  ...USAGE_HANDLERS,
  "compaction-started": applyCompactionStarted,
  ...Object.fromEntries(["compacted", "compaction-skipped", "compaction-failed", "compaction-cancelled"].map(type => [type, applyCompactionEnded])),
  tripped: applyTripped,
  completed: (state, _event, _at, readCall) => endRound(state, "completed", undefined, readCall),
  failed: applyFailed,
  cancelled: (state, _event, _at, readCall) => endRound(state, "cancelled", "Cancelled", readCall, "cancelled"),
  "model-response-repair": applyResponseRepair,
  // The reply just given stands by itself: with its goal not reached, the model goes on in a new one.
  "objective-checked": state => { if (state.streaming === "") return false; closeStreaming(state); return true; },
  "memory-recalled": applyMemoryRecalled,
  "memory-context": applyMemoryContext,
  "todo-changed": applyTodoChanged,
  "agent-control": applyAgentControl,
  "retry-waiting": applyRetryWaiting,
  "turn-changes": applyTurnChanges,
  "model-switched": applyModelSwitched,
  "run-recovered": applyRunRecovered,
  "history-projected": (state, event, at) => {
    const fact = event as Extract<PrologueEvent, { type: "history-projected" }>;
    // The page says it from `common.agent.history.omitted`, the count in its slot (decision 97).
    state.turns.push({ turn_id: `history-${fact.sourceRun.id}`, kind: "notice", text: "", notice: "history-omitted", at, sequence: state.next_sequence++,
      history: { omitted: fact.omitted } });
    return true;
  },
  // Facts about supplements: applyRunEvent projects them into the receipts; the stream itself has nothing to show.
  ...Object.fromEntries(["steer-applied", "steer-read", "steer-withdrawn"].map(type => [type, () => false])),
};

/** What may still arrive of a round that has ended: its late accounting, and its recovery. */
export const POST_TERMINAL_EVENTS: ReadonlySet<string> = new Set(["run-recovered", "usage", "usage-recorded", "compaction-usage-recorded", "memory-context"]);

/**
 * Apply one event of a round to its view: the stream itself, then its supplements' receipts, which the runtime projects
 * from the same events. Returns true when the view changed. Once a round has reached a terminal phase, late non-accounting
 * events are ignored so an ended round can never resurrect back to running or waiting.
 */
export function applyRunEvent(state: PrologueStreamState, event: PrologueEvent, at: string | null, readCall?: ApprovalCallReader): boolean {
  if (isTerminalAgentPhase(state.phase) && !POST_TERMINAL_EVENTS.has(event.type)) {
    return false;
  }
  const waited = state.retry_wait !== undefined && ENDS_RETRY_WAIT.has(event.type);
  if (waited) delete state.retry_wait;
  const changed = (Object.hasOwn(HANDLERS, event.type) ? HANDLERS[event.type]! : applyUnknown)(state, event, at, readCall) || waited;
  return noteInputEvent(state, event) || changed;
}

/**
 * The facts a Run's view carries beside its turns, as the projection holds them now: what it took from memory, its own
 * step list, the files each turn wrote, a wait it sleeps in. A fact that no longer holds is not carried forward.
 */
export function withRunFacts(state: PrologueStreamState, ended: boolean, view: AgentRunView): AgentRunView {
  const { submitted_result: _result, memory_recalled: _memory, todo: _todo, turn_changes: _changes, sleeping_until: _asleep, retry_wait: _retry,
    model_switch: prevSwitch, model_failure: _failure, offers: _offers, skill_reads: _reads, tool_previews: _drafts, command_preview: _output, ...rest } = view;
  const now = state.model_now || undefined;
  const nowProvider = state.model_now_provider || undefined;
  const requested = ended ? undefined : state.model_requested || undefined;
  const requestedProvider = requested ? state.model_requested_provider || undefined : undefined;
  const modelSwitch = now || requested
    ? prevSwitch
      && prevSwitch.now === now
      && prevSwitch.now_provider_id === nowProvider
      && prevSwitch.requested === requested
      && prevSwitch.requested_provider_id === requestedProvider
      ? prevSwitch
      : {
        ...(now ? { now } : {}),
        ...(nowProvider ? { now_provider_id: nowProvider } : {}),
        ...(requested ? { requested } : {}),
        ...(requestedProvider ? { requested_provider_id: requestedProvider } : {}),
      }
    : undefined;
  return {
    ...rest,
    ...(!ended && state.tool_previews?.length ? { tool_previews: state.tool_previews } : {}),
    ...(!ended && state.command_preview ? { command_preview: state.command_preview } : {}),
    ...(state.error_code ? { error_code: state.error_code } : {}),
    ...(state.model_failure ? { model_failure: state.model_failure } : {}),
    // Entries and fact collections are replaced rather than changed in place (see `replaceActivity`), so published views share them safely.
    ...(view.frozen.host_tools.includes(SUBMIT_RESULT_TOOL) && state.submission?.accepted && state.submission.input
      ? { submitted_result: state.submission.input } : {}),
    ...(state.memory_recalled ? { memory_recalled: state.memory_recalled } : {}),
    ...(state.todo?.length ? { todo: state.todo } : {}),
    ...(state.turn_changes.length ? { turn_changes: state.turn_changes } : {}),
    ...(state.offers.length ? { offers: state.offers } : {}),
    ...(state.skill_reads.length ? { skill_reads: state.skill_reads } : {}),
    ...(state.sleeping_until !== undefined && !ended ? { sleeping_until: state.sleeping_until } : {}),
    ...(state.retry_wait && !ended ? { retry_wait: state.retry_wait } : {}),
    ...(modelSwitch ? { model_switch: modelSwitch } : {}),
  };
}

/** Keep the questions the person saw. A questionnaire's `why` is the model's reason for asking. */
function askedOf(input: Record<string, unknown> | undefined): string | undefined {
  const prompts = Array.isArray(input?.questions)
    ? input.questions.flatMap(item => typeof item?.prompt === "string" && item.prompt.trim() ? [item.prompt] : [])
    : [];
  return prompts.join("\n") || (typeof input?.why === "string" ? input.why : undefined);
}

/** Clear one pending from the waiting list once it has been answered. */
export function settleProloguePending(state: PrologueStreamState, pendingId: string): boolean {
  const before = state.awaiting_approval.length + state.awaiting_input.length;
  state.awaiting_approval = state.awaiting_approval
    .filter((item) => item.pending_id !== pendingId);
  state.awaiting_input = state.awaiting_input.filter((item) => item.pending_id !== pendingId);
  const after = state.awaiting_approval.length + state.awaiting_input.length;
  if (after === before) return false;
  if (state.phase === "awaiting-review" || state.phase === "awaiting-input") {
    state.phase = state.awaiting_approval.length > 0 ? "awaiting-review"
      : state.awaiting_input.length > 0 ? "awaiting-input" : "running";
  }
  return true;
}
