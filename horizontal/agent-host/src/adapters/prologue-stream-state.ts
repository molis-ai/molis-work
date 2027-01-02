import { commandLine } from "./prologue-common.js";
import { roundMaterialReads, type CapabilityWords, type StepLooks, type StepSubjects } from "./prologue-stream-helpers.js";
import type {
  AgentFrozenStart,
  AgentRunOffer,
  AgentRunPhase,
  AgentRunSkillRead,
  AgentRunUsage,
  AgentRunView,
  AgentStopCategory,
  AgentToolActivity,
  AgentTurnChanges,
  AgentTurnView,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import { SUBMIT_RESULT_TOOL } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { PrologueUsageReceipt } from "../inference.js";
import type { ModelProviderCheckReason } from "@molis-ai/molis-work-contracts/services/models";
import type { AgentControlState, ModelEvent } from "@prologue/sdk";
import type { SkillReadPages } from "./prologue-action-tools.js";
import type { ShownHostInput } from "./prologue-inputs.js";
import { keptStart } from "./whole-keys.js";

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
  /** What the round waits for before its next look; the Host says so, no event of the runtime's. */
  surface_wait?: AgentRunView["surface_wait"];
  second_look?: AgentRunView["second_look"];
  /** Why the round had no browser, where that is the person's to change; known as it starts. */
  no_browser?: AgentRunView["no_browser"];
  /** What the round took of a page for the person, oldest first. */
  pictures?: AgentRunView["pictures"];
  checks?: AgentRunView["checks"];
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
  step_looks?: StepLooks;
  /** `SessionIndex.heard_answers`. */
  heard_answers?: import("./prologue-questions.js").HeardAnswers;
  /** Memories a look-up of the round answered with itself (`AgentMemoryRecallFact.answered`). */
  memories_answered?: NonNullable<AgentRunView["memory_recalled"]>["answered"];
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

/** What a step is about, as it is listed. The page may hand these words to the next round, whose task goes along in the copy: no part of a key stays at the cut (C-02). */
export const clipStreamText = (value: string) => { const kept = keptStart(value, 200); return kept === value ? value : `${kept}…`; };

export function activityTargetOf(input: Record<string, unknown> | undefined): string {
  if (!input) return "";
  // A command is its whole argv: "npm test" says what ran, "npm" alone does not.
  if (typeof input.executable === "string" && input.executable !== "") {
    return clipStreamText(commandLine(input.executable, input.argv));
  }
  // A business gateway call names its capability; the surface turns that into the capability's title.
  for (const key of ["path", "file_path", "command", "pattern", "query", "capability_id"]) {
    const value = input[key];
    if (typeof value !== "string" || value === "") continue;
    return clipStreamText(value);
  }
  return "";
}

/** L5-16 bounds diagnostic previews in the activity log. */
export const ACTIVITY_PREVIEW_CHARS = 16_384;

/** What may still arrive of a round that has ended: its late accounting, and its recovery. */
export const POST_TERMINAL_EVENTS: ReadonlySet<string> = new Set(["run-recovered", "usage", "usage-recorded", "compaction-usage-recorded", "memory-context"]);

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

export function fileNumberFor(state: PrologueStreamState, rawPath: string): number | undefined {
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
  readonly step_looks?: StepLooks;
  readonly heard_answers?: import("./prologue-questions.js").HeardAnswers;
  readonly memories_answered?: NonNullable<AgentRunView["memory_recalled"]>["answered"];
  readonly no_browser?: AgentRunView["no_browser"];
  readonly pictures?: AgentRunView["pictures"];
  readonly checks?: AgentRunView["checks"];
  /** The model the person last switched the round to, with its provider: asked for until the round's own events say it was taken. */
  readonly switched_to?: { readonly provider_id: string; readonly model_id: string };
  readonly desktop_target?: string;
  readonly desktop_targets?: readonly string[];
}

/**
 * A run's stream state before its first event, the same for a run just started and one restored. A call to any desk target
 * this session was given is a desktop step whether or not the round listed the surfaces.
 */
export function runStreamState(desk: RoundDesk, frozen?: Pick<AgentFrozenStart, "text_materials" | "action_tools"> & Partial<Pick<AgentFrozenStart, "directory">>): PrologueStreamState {
  const state = emptyPrologueStreamState();
  if (desk.skill_read_pages) state.skill_read_pages = desk.skill_read_pages;
  if (desk.capability_words) state.capability_words = desk.capability_words;
  if (desk.step_subjects) state.step_subjects = desk.step_subjects;
  if (desk.step_looks) state.step_looks = desk.step_looks;
  if (desk.heard_answers) state.heard_answers = desk.heard_answers;
  if (desk.memories_answered) state.memories_answered = desk.memories_answered;
  if (desk.no_browser) state.no_browser = desk.no_browser;
  if (desk.pictures?.length) state.pictures = desk.pictures;
  if (desk.checks) state.checks = desk.checks;
  if (desk.switched_to) { state.model_requested = desk.switched_to.model_id; state.model_requested_provider = desk.switched_to.provider_id; }
  if (frozen?.text_materials.length) state.material_reads = roundMaterialReads(frozen);
  if (frozen?.directory?.canonical_path) streamRoots.set(state, frozen.directory.canonical_path);
  if (desk.desktop_target) remember(desktopSurfaces, state, desk.desktop_target);
  for (const id of desk.desktop_targets ?? []) remember(desktopSurfaces, state, id);
  return state;
}

/** Surface ids from a surface-list result, which names them only when a desktop is among them. Returns whether any desktop was listed. */
export function rememberDesktopSurfaces(state: PrologueStreamState, event: Extract<PrologueEvent, { type: "tool-result" }>): boolean {
  const ids = event.meta?.desktopSurfaceIds ?? [];
  for (const id of ids) remember(desktopSurfaces, state, id);
  return ids.length > 0;
}

/** An observation produced by looking at a desktop surface. */
export function rememberDesktopObservation(state: PrologueStreamState, event: Extract<PrologueEvent, { type: "tool-result" }>): void {
  if (event.meta?.observationId) remember(desktopObservations, state, event.meta.observationId);
}

export function desktopCall(state: PrologueStreamState, name: string, input: Record<string, unknown> | undefined): boolean {
  const targetId = typeof input?.target === "string" ? input.target : "";
  const observationId = typeof input?.observation === "string" ? input.observation : "";
  if ((name === "surface-observe" || name === "surface-act") && targetId !== "" && desktopSurfaces.get(state)?.has(targetId)) return true;
  return name === "surface-act" && observationId !== "" && (desktopObservations.get(state)?.has(observationId) ?? false);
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
    ...(state.memory_recalled ? { memory_recalled: state.memories_answered?.length ? { ...state.memory_recalled, answered: [...state.memories_answered] } : state.memory_recalled } : {}),
    ...turnChangeFacts(state),
    ...(state.offers.length ? { offers: state.offers } : {}),
    ...(state.skill_reads.length ? { skill_reads: state.skill_reads } : {}),
    ...(state.sleeping_until !== undefined && !ended ? { sleeping_until: state.sleeping_until } : {}),
    ...(state.retry_wait && !ended ? { retry_wait: state.retry_wait } : {}),
    ...(modelSwitch ? { model_switch: modelSwitch } : {}),
  };
}
