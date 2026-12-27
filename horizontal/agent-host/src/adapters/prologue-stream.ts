import { commandLine } from "./prologue-common.js";
import { DELEGATION_TOOLS } from "../gateway-prompts.js";
import { answeredWords, takenUpAnswer } from "./prologue-questions.js";
import { roundMaterialReads, applyMemoryContext, applyMemoryRecalled, askedOf, closeAwaitingApproval, closeOpenCalls, closeInterruptedPrologueStream, closeReasoning, closeSleep, closeStreaming, closeStreamingText, failureOf, rememberOffer, replaceActivity, runtimeStopCategory, updateUsage, USAGE_HANDLERS, waitForApproval, type ApprovalCallReader } from "./prologue-stream-helpers.js";
import type { CapabilityWords, StepSubjects } from "./prologue-stream-helpers.js";
import type { AgentFrozenStart } from "@molis-ai/molis-work-contracts/services/agent-host";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { isTerminalAgentPhase, type AgentStopCategory } from "@molis-ai/molis-work-contracts/services/agent-host";
import { cutWithEllipsis } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { modelFailureReason, type PrologueUsageReceipt } from "../inference.js";
import type { ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/services/models";
import { redactText, type AgentControlState, type ModelEvent } from "@prologue/sdk";
export type { PrologueUsageReceipt } from "../inference.js";
import type {
  AgentRunOffer,
  AgentRunPhase,
  AgentRunSkillRead,
  AgentRunUsage,
  AgentRunView,
  AgentToolActivity,
  AgentTurnChanges,
  AgentTurnView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { GATEWAY_TOOLS, SUGGEST_TOOL_PREFIX } from "../gateway-prompts.js";
import { agentToolActivityKind } from "../tool-catalog.js";
import { skillReadCapability, skillReadHandles, rememberSkillReads, type SkillReadPages } from "./prologue-action-tools.js";
import { noteInputEvent, shownHostInput, steerOf, type ShownHostInput } from "./prologue-inputs.js";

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
  | { type: "prompt"; role: "system" | "user"; text: string; steerId?: string; key?: string; source?: "person" | "app" | "peer"; acceptedAtMs?: number; injection?: import("@prologue/sdk").ExactRef<"envelope">; carried?: Extract<ModelEvent, { type: "prompt" }>["carried"]; notice?: AgentTurnView["notice"]; reportedChild?: string; reportedRun?: string; selfUpdate?: true;
      /** Set by the Host's own projection of an app input (`projectHostInput`), never by the runtime. */
      shown?: ShownHostInput; original?: Extract<ModelEvent, { type: "prompt" }>["original"] }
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


export interface PrologueStreamState {
  /** Derived presentation order, not another execution ledger. */
  next_sequence: number;
  command_calls: string[];
  tool_previews?: AgentRunView["tool_previews"];
  command_preview?: AgentRunView["command_preview"];
  /** What the round took of a page for the person, oldest first. */
  pictures?: AgentRunView["pictures"];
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
  /** Files each writing turn really changed, from the runtime's `turn-changes` (receipts, not the model's account). */
  turn_changes: AgentTurnChanges[];
  /** What the round suggested, each as its own suggest tool recorded it in its result (never the model's account of it). */
  offers: AgentRunOffer[];
  /** Long paths by step, while the write still has only a preview. Call ids can repeat. */
  pending_write_paths: Map<number, string>;
  /** The catalog reads still under way, by ledger sequence, and the Skill bodies the round's reads returned (the catalog's own answers). */
  skill_read_calls: Map<number, { capability: string; handles: readonly (string | undefined)[] }>;
  skill_read_pages?: SkillReadPages;
  /** The round's own record, which the gateway adds to while it runs. */
  capability_words?: CapabilityWords;
  step_subjects?: StepSubjects;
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
    pending_write_paths: new Map(),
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
    return clip(commandLine(input.executable, input.argv));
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


const desktopSurfaces = new WeakMap<PrologueStreamState, Set<string>>();
const desktopObservations = new WeakMap<PrologueStreamState, Set<string>>();
const streamRoots = new WeakMap<PrologueStreamState, string>();
const streamFileNumbers = new WeakMap<PrologueStreamState, Map<string, number>>();

/** Canonical POSIX form for matching file-change paths across write calls and `turn-changes`, before redaction. */
export function normalizeWritePath(raw: string, root?: string): string {
  const slash = raw.trim().replaceAll("\\", "/");
  if (!slash) return "";
  const collapse = (input: string): string => {
    const abs = input.startsWith("/");
    const parts: string[] = [];
    for (const segment of input.split("/")) {
      if (!segment || segment === ".") continue;
      if (segment === "..") {
        if (parts.length && parts.at(-1) !== "..") parts.pop();
        else if (!abs) parts.push("..");
      } else parts.push(segment);
    }
    return (abs ? "/" : "") + parts.join("/");
  };
  let normalized = collapse(slash);
  if (root) {
    const normalizedRoot = collapse(root.trim().replaceAll("\\", "/")).replace(/\/+$/u, "");
    if (normalizedRoot && normalized.startsWith(`${normalizedRoot}/`)) normalized = normalized.slice(normalizedRoot.length + 1);
  }
  return normalized.replace(/^(?:\.\/)+/u, "").replace(/\/+$/u, "");
}

function fileNumberFor(state: PrologueStreamState, rawPath: string): number | undefined {
  const key = normalizeWritePath(rawPath, streamRoots.get(state));
  if (!key) return undefined;
  let files = streamFileNumbers.get(state);
  if (!files) {
    files = new Map<string, number>();
    streamFileNumbers.set(state, files);
  }
  let id = files.get(key);
  if (id === undefined) {
    id = files.size;
    files.set(key, id);
  }
  return id;
}

function remember(map: WeakMap<PrologueStreamState, Set<string>>, state: PrologueStreamState, id: string): void {
  const ids = map.get(state) ?? new Set<string>();
  ids.add(id);
  map.set(state, ids);
}

/** The desk a round was given, when the desktop is attached: the round's start returns it and its attempt keeps it. */
export interface RoundDesk {
  readonly skill_read_pages?: SkillReadPages;
  readonly capability_words?: CapabilityWords;
  readonly step_subjects?: StepSubjects;
  readonly pictures?: AgentRunView["pictures"];
  /** The model the person last switched the round to, with its provider: asked for until the round's own events say it was taken. */
  readonly switched_to?: { readonly provider_id: string; readonly model_id: string };
  readonly desktop_target?: string;
  readonly desktop_targets?: readonly string[];
}

/**
 * A run's stream state before its first event, the same for a run just started and one restored. A call to any desk target
 * this session was given is a desktop step whether or not the round listed the surfaces.
 */
export function runStreamState(promptIncludesCache: boolean, desk: RoundDesk, frozen?: Pick<AgentFrozenStart, "text_materials" | "action_tools"> & Partial<Pick<AgentFrozenStart, "directory">>): PrologueStreamState {
  const state = emptyPrologueStreamState();
  state.prompt_includes_cache = promptIncludesCache;
  if (desk.skill_read_pages) state.skill_read_pages = desk.skill_read_pages;
  if (desk.capability_words) state.capability_words = desk.capability_words;
  if (desk.step_subjects) state.step_subjects = desk.step_subjects;
  if (desk.pictures?.length) state.pictures = desk.pictures;
  if (desk.switched_to) { state.model_requested = desk.switched_to.model_id; state.model_requested_provider = desk.switched_to.provider_id; }
  if (frozen?.text_materials.length) state.material_reads = roundMaterialReads(frozen);
  if (frozen?.directory?.canonical_path) streamRoots.set(state, frozen.directory.canonical_path);
  if (desk.desktop_target) remember(desktopSurfaces, state, desk.desktop_target);
  for (const id of desk.desktop_targets ?? []) remember(desktopSurfaces, state, id);
  return state;
}

/** Surface ids from a surface-list result, which names them only when a desktop is among them. Returns whether any desktop was listed. */
function rememberDesktopSurfaces(state: PrologueStreamState, event: Extract<PrologueEvent, { type: "tool-result" }>): boolean {
  const ids = event.meta?.desktopSurfaceIds ?? [];
  for (const id of ids) remember(desktopSurfaces, state, id);
  return ids.length > 0;
}

/** An observation produced by looking at a desktop surface. */
function rememberDesktopObservation(state: PrologueStreamState, event: Extract<PrologueEvent, { type: "tool-result" }>): void {
  if (event.meta?.observationId) remember(desktopObservations, state, event.meta.observationId);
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
  const sequence = state.next_sequence++;
  state.material_reads?.start(sequence, call.name, call.input);
  const capability = skillReadCapability(call.name, call.input);
  if (capability) state.skill_read_calls.set(sequence, { capability, handles: skillReadHandles(call.name, call.input) });
  // The one place a step's kind is written: the catalog's, for a tool it lists.
  const nested = call.name === DELEGATION_TOOLS.start && call.input && Object.hasOwn(call.input, "subagent");
  const kind = agentToolActivityKind(nested ? "dispatch-subagent" : call.name);
  const path = kind === "file-change" ? call.input?.path ?? call.input?.file_path : undefined;
  const fileNumber = typeof path === "string" ? fileNumberFor(state, path) : undefined;
  const file = typeof path === "string" ? redactText(path) : undefined;
  const named = file !== undefined ? clip(file) : call.name === "ask-user" ? askedOf(call.input) ?? target(call.input) : target(call.input);
  if (file !== undefined && file !== named) state.pending_write_paths.set(sequence, file);
  state.activity.push({
    call_id: call.id,
    name: call.name,
    ...(kind ? { activity_kind: kind } : {}),
    target: named,
    ...(fileNumber !== undefined ? { file_number: fileNumber } : {}),
    ...(call.input?.capability_id === named && typeof call.input?.provider_id === "string" && { provider_id: call.input.provider_id }),
    ...(desktopCall(state, call.name, call.input) ? { surface: "desktop" as const } : {}),
    state: "started",
    summary: call.name,
    at,
    sequence,
  });
  return true;
}


function noteToolResult(state: PrologueStreamState, event: Extract<PrologueEvent, { type: "tool-result" }>, at: string | null): boolean {
  // The SDK emits parallel tool results in call order. Match their tool as
  // well as their id. The corresponding reads are held by ledger sequence.
  const index = state.activity.findIndex(entry => entry.call_id === event.callId && entry.name === event.name && entry.state === "started");
  if (index < 0) return false;
  if (state.command_preview?.call_id === event.callId) delete state.command_preview;
  const prior = state.activity[index]!;
  if (event.name === SUBMIT_RESULT_TOOL && state.submission?.call_id === event.callId)
    state.submission.accepted = event.outcome === "returned" && !event.errorCode;
  const listed = event.name === "surface-list" && rememberDesktopSurfaces(state, event);
  if (event.name === "surface-observe" && prior.surface === "desktop") rememberDesktopObservation(state, event);
  if ((event.name === GATEWAY_TOOLS.suggest || event.name.startsWith(SUGGEST_TOOL_PREFIX)) && event.outcome === "returned") rememberOffer(state, event.text);
  const { sequence } = prior;
  // Completed writes are grouped by file in the conversation and its report. Two previews can be identical.
  const path = sequence === undefined ? undefined : state.pending_write_paths.get(sequence);
  if (sequence !== undefined && path !== undefined) state.pending_write_paths.delete(sequence);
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
  // A refusal by the person is `ended_by`; the runtime's sentence about it is for the model and adds nothing a page could show.
  const output = failure.ended_by === "person-declined" ? "" : event.text.slice(0, ACTIVITY_PREVIEW_CHARS);
  state.activity[index] = {
    ...prior,
    ...(path !== undefined && event.outcome === "returned" && !event.errorCode ? { target: path } : {}),
    ...(materialId ? { read_material_id: materialId } : {}),
    ...(read?.length ? { read_delegated_runs: read } : {}),
    ...failure,
    state: event.errorCode === "EFFECT_RECONCILE_REQUIRED"
      ? "unknown"
      : event.outcome === "failed"
        ? "failed"
        : event.outcome === "returned"
          ? "completed"
          : "unknown",
    summary: event.errorCode ? `${event.name} · ${event.errorCode}` : event.name,
    ...answers,
    output,
    output_truncated: output !== "" && output.length < event.text.length,
    at,
    ...(listed ? { surface: "desktop" as const } : {}),
  };
  return true;
}

// R8 第三方固定格式兜底（决定 90）：the SDK gives one code, EFFECT_NOT_AUTHORIZED, both for an effect the person declined and for one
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
    files: changed.changes.map(file => {
      const shown = redactText(file.path);
      const fileNumber = fileNumberFor(state, file.path);
      return { path: file.path, ...(shown !== file.path ? { display_path: shown } : {}), ...(fileNumber !== undefined ? { file_number: fileNumber } : {}), byte_length: file.byteLength, digest: file.digest, checkpoint_id: file.checkpointId };
    }) }];
  return true;
}

// The person switched the model during the Run; from the next model call on, calls go to the new one.
function applyModelSwitched(state: PrologueStreamState, event: PrologueEvent, at: string | null): boolean {
  const switched = event as Extract<PrologueEvent, { type: "model-switched" }>;
  if (typeof switched.to?.model !== "string") return false;
  closeStreaming(state);
  if (state.model_requested === switched.to.model) {
    state.model_now_provider = state.model_requested_provider;
    delete state.model_requested;
    delete state.model_requested_provider;
  } else if (state.model_now !== switched.to.model) delete state.model_now_provider;
  state.model_now = switched.to.model;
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
  // An input of the Host's is kept as what people may see of it, never the wording the model read. An event that did not come through
  // the Host's projection (a record read without its session's index) shows no more than the event itself proves.
  const host = prompt.role === "user" && prompt.source === "app" ? prompt.shown ?? shownHostInput(prompt) : undefined;
  // So is an answer kept for this round, which the runtime hands the model with its question: it stands as it was given, and one the person did not give is nobody's word here.
  const answer = prompt.role === "user" ? takenUpAnswer(prompt) : undefined;
  if (answer === null || prompt.text === "" && !(prompt.source === "peer" && prompt.notice) && !host) return false;
  closeStreaming(state);
  const report = prompt.source === "peer" && prompt.reportedChild && childCallId(prompt.reportedChild);
  state.turns.push({
    ...(report && state.activity.some(item => item.name === "subagent" && item.call_id === report) ? { report_for: report } : {}),
    turn_id: `${prompt.role}-${state.turns.length + 1}`,
    kind: prompt.role === "system" ? "system" : prompt.source === "app" || prompt.source === "peer" ? "notice" : "user",
    text: answer ?? prompt.text,
    ...host,
    ...(prompt.source === "peer" && !prompt.text && prompt.notice ? { notice: prompt.notice, ...(prompt.selfUpdate ? { self_update: true as const } : {}) } : {}),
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
  return waitForApproval(state, {
    pending_id: waiting.pendingRef.id,
    effect_id: waiting.effectRef.id,
    ...(waiting.pendingRef.revision === undefined ? {} : { pending_revision: waiting.pendingRef.revision }),
    ...(waiting.effectRef.revision === undefined ? {} : { effect_revision: waiting.effectRef.revision }),
    why: waiting.why,
    ...(waiting.character === undefined ? {} : { character: waiting.character }),
  });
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
  if (phase !== "completed") closeOpenCalls(state);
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
  // No round is offered the runtime's own list tool (tool-catalog.ts): steps are on the conversation's board.
  "todo-changed": () => false,
  // Which opening texts and memories are said this time: the round's materials and its recall show them.
  "opening-told": () => false,
  // What the runtime itself says to the model (go on, say something) is not the conversation's: the page shows what it is about already.
  "runtime-said": () => false,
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

/** After a complete ledger, an empty list confirms that successful write calls changed nothing. */
export function turnChangeFacts(state: PrologueStreamState): Pick<AgentRunView, "turn_changes"> {
  return state.turn_changes.length || state.phase === "completed" && state.activity.some(item => item.activity_kind === "file-change" && item.state === "completed")
    ? { turn_changes: state.turn_changes } : {};
}

/**
 * The facts a Run's view carries beside its turns, as the projection holds them now: what it took from memory,
 * the files each turn wrote, a wait it sleeps in. A fact that no longer holds is not carried forward.
 */
export function withRunFacts(state: PrologueStreamState, ended: boolean, view: AgentRunView): AgentRunView {
  const { submitted_result: _result, memory_recalled: _memory, turn_changes: _changes, sleeping_until: _asleep, retry_wait: _retry,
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
    ...turnChangeFacts(state),
    ...(state.offers.length ? { offers: state.offers } : {}),
    ...(state.skill_reads.length ? { skill_reads: state.skill_reads } : {}),
    ...(state.sleeping_until !== undefined && !ended ? { sleeping_until: state.sleeping_until } : {}),
    ...(state.retry_wait && !ended ? { retry_wait: state.retry_wait } : {}),
    ...(modelSwitch ? { model_switch: modelSwitch } : {}),
  };
}

