import { BRIEF_PRESET, DEFAULT_BODY_TOKEN, usesBriefPreset, WORKFLOW_PAYLOAD_FIELDS, type WorkflowPayloadField } from "./template-fields.js";
export { WORKFLOW_PAYLOAD_FIELDS, type WorkflowPayloadField } from "./template-fields.js";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import type { PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { defineErrorCodes, isCodedFailure, definePublishedKind, objectSchema as object, compareCodeUnits, localDate, type InferActionInput } from "@molis-ai/molis-work-plugin-sdk";
import { pluginMayNameTextKey, actionErrorFromAvailability, type ActionError, type ActionProvider, type ActionAvailability, type ActionResultPresentation, type DeclaredUndo, type WorkflowContentBinding, type WorkflowPayload } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
export type { WorkflowPayload } from "@molis-ai/molis-work-contracts/platform/actions";
/**
 * What a step holds: the station it is at (`plugin`, the station id) and that station's object there. Saved in the run's steps, so it
 * keeps this shape; the content protocol's answer (`WorkflowItemRef`, a subject of the station's kind) is turned into it on arrival.
 */
export interface WorkflowStepItem { readonly plugin: string; readonly plugin_uuid?: string; readonly item_id: string; readonly title: string }
/** Workflows: pure data rules. No storage, no network, no plugin internals. */

export const WORKFLOWS_PLUGIN_ID = "738c293f-f4f6-4752-9526-2580d65c2ae4";

export type WorkflowLinkKind = "function" | "ai" | "manual" | "judgment";

/** One handoff between two stations. Fields that do not belong to `kind` are kept so switching back restores them. */
export interface WorkflowLink {
  readonly kind: WorkflowLinkKind;
  /** Function: the fixed rule. Placeholders are listed in WORKFLOW_PAYLOAD_FIELDS. */
  readonly title_template: string;
  readonly body_template: string;
  /** AI: the person's own text. Only the untouched example selects a registered preset instead. */
  readonly instructions: string;
  readonly preset?: typeof BRIEF_PRESET;
  /** Judgment: the exact published Choice rule that checks this step, and the results that let the content through. */
  readonly judgment?: { readonly capability_id: string; readonly provider_id: string; readonly title?: string };
  readonly pass?: readonly string[];
}

/** A plugin as the chain editor sees it. Only plugins the Host can read from and hand to may join a chain. */
export interface WorkflowStationInfo {
  readonly plugin: string;
  /** The owning plugin's `plugin_uuid`, when a plugin provides this station (absent for system stations such as `artifacts`). */
  readonly plugin_uuid?: string;
  /** Only a currently discovered provider can point the shell at its plugin surface. */
  readonly provider?: Pick<ActionProvider, "kind" | "provider_id" | "plugin_id" | "title_text">;
  readonly label: string;
  readonly icon: string;
  readonly supported: boolean;
  /** Why an unsupported plugin cannot join yet. */
  readonly reason?: string;
  /** Starting a run here can begin from an empty item instead of an existing one. */
  readonly can_start_blank: boolean;
  /** False for a station that only starts a run: it stands first and is never handed content. */
  readonly receives?: boolean;
}

export interface WorkflowStation {
  readonly station_id: string;
  /** Workflow content station id (feed, inbox, pages, lingguang …); `action` for a step that runs one action. */
  readonly plugin: string;
  readonly content?: WorkflowContentBinding;
  /** An action step: the exact registered action it runs and how its input is filled from what arrives. */
  readonly action?: WorkflowActionStep;
}

/** Where one input field of an action step comes from: a field of what the previous step handed over, or a fixed value. */
export type WorkflowFieldSource =
  | { readonly from: WorkflowPayloadField }
  | { readonly value: string | number | boolean };
export interface WorkflowActionStep {
  readonly ref: { readonly capability_id: string; readonly provider_id: string };
  readonly title: string;
  /** Provider label for the visual group; identity is `ref`. */
  readonly group?: string;
  readonly mapping: Readonly<Record<string, WorkflowFieldSource>>;
}

export function isActionStation(station: Pick<WorkflowStation, "action">): station is WorkflowStation & { action: WorkflowActionStep } {
  return !!station.action;
}

function payloadFields(payload: WorkflowPayload, now: Date): Record<string, string> {
  return { title: payload.title, body: payload.body, source: payload.source ?? "", url: payload.url ?? "", date: localDate(now) };
}

/** Fills an action's input from the handed-over content. Unmapped fields are left out; the action's own contract checks the rest. */
export function mapActionInput(step: WorkflowActionStep, payload: WorkflowPayload, now = new Date()): Record<string, unknown> {
  const fields = payloadFields(payload, now);
  return Object.fromEntries(Object.entries(step.mapping).map(([name, source]) => [name, "from" in source ? fields[source.from] : source.value]));
}

export interface WorkflowChain {
  readonly stations: readonly WorkflowStation[];
  /** Always stations.length - 1 entries; links[i] hands stations[i] to stations[i + 1]. */
  readonly links: readonly WorkflowLink[];
}

export interface Workflow extends WorkflowChain {
  readonly workflow_id: string;
  readonly project_id: string;
  readonly title: string;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export type WorkflowHandoffActor = "function" | "ai" | "person" | "judgment";

/** Facts about this AI answer stay on the handoff, separate from the content sent to another plugin. */
export interface WorkflowHandoffFlags {
  readonly json_invalid?: true;
  readonly truncated?: true;
}

export interface WorkflowHandoff extends WorkflowHandoffFlags {
  /** Fixed delivery identity `instance_id:from`; receivers return the same item for it, so a retry never delivers twice. */
  readonly key?: string;
  readonly kind: WorkflowLinkKind;
  readonly actor: WorkflowHandoffActor;
  readonly at: string;
  /** What the step held when it was handed over. */
  readonly input: WorkflowPayload;
  /** What arrived at the next step. For AI this is what it organised; people can read it here. */
  readonly output: WorkflowPayload;
  /** AI: the selected preset or the person’s own instructions. Function: the rule. Manual: nothing. */
  readonly rule?: string | { readonly preset: typeof BRIEF_PRESET } | Pick<WorkflowLink, "title_template" | "body_template">;
  /** Judgment: the rule's answer; the content only went on because the answer was one of `pass`. */
  readonly verdict?: WorkflowVerdict;
}

export interface WorkflowVerdict {
  readonly choice: string | null;
  readonly passed: boolean;
  readonly status: "ok" | "needs_review";
  readonly function_key: string;
  readonly confidence: number | null;
}

export type WorkflowStepStatus = "pending" | "current" | "done";

/** Why a judgment held this step's content back. The step keeps it, so the run reads the same after a reload. */
/** Why a step holds the run: a judgment kept the content back (its `verdict` says how), the person stopped the run while a dispatched
 * station's result was unconfirmed, or after the station had returned a real result. The page words it; no sentence is stored. */
export type WorkflowHoldReason = "judgment" | "unconfirmed" | "returned";

export interface WorkflowHold {
  readonly at: string;
  readonly reason: WorkflowHoldReason;
  readonly verdict?: WorkflowVerdict;
}

export interface WorkflowStep {
  readonly station_id: string;
  readonly plugin: string;
  readonly status: WorkflowStepStatus;
  readonly item: WorkflowStepItem | null;
  readonly arrived_at: string | null;
  /** Filled once this step has been handed to the next one. */
  readonly handoff: WorkflowHandoff | null;
  /** A judgment held this step's content back and the run stopped here; the run's `stopped` is read from it. */
  readonly held?: WorkflowHold;
  /** Saved before delivery: a retry after a crash or a lost race re-sends exactly this, instead of asking the model again. */
  /** attempted_at: the station was dispatched and its result never confirmed; attempt_error: what an action said when it failed after starting. */
  readonly pending?: WorkflowHandoff & { readonly key: string; readonly attempted_at?: string; readonly attempt_error?: string };
  /**
   * What the model organised for this step after another call had already fixed its handoff (decision 70: an answer that came back is kept).
   * Not handed on; kept here for the person to read or copy.
   */
  readonly kept_handoffs?: readonly WorkflowHandoff[];
  /** An action step keeps what it received (the next handoff reads it) and what the action returned. */
  readonly payload?: WorkflowPayload;
  readonly result?: unknown;
  readonly result_presentation?: ActionResultPresentation;
  /** The owner's own undo command for what this action did, kept only when the caller could reach that command when it ran. */
  readonly undo?: DeclaredUndo;
  /** Set before the owner's undo is sent for this step and kept until it returns: left behind, the undo's outcome is not known. */
  readonly undo_sent_at?: string;
  /** What the owner's undo said when it failed after it was sent, as words read in the page's language (`undoErrorText`); only the person's "undo again" sends it once more. */
  readonly undo_error?: OwnedTextRef;
  /** Set once the owner's undo for this step returned; later steps are not touched. */
  readonly undone_at?: string;
}

/** A step's marks that do not move the run: its undo (`undo_sent_at`, `undo_error`, `undone_at`) and the model answers kept beside it (`kept_handoffs`). */
const withoutStepMarks = ({ undo_sent_at: _sent, undo_error: _error, undone_at: _undone, kept_handoffs: _kept, ...step }: WorkflowStep) => step;
/** JSON with every object's keys in order, so two reads of the same steps compare equal however their objects were built. */
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item: unknown) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => compareCodeUnits(a, b))) : item);

/** The same undo command and input, however its objects were built: what was checked is what is sent. */
export const sameUndo = (a: WorkflowStep["undo"], b: WorkflowStep["undo"]): boolean => canonical(a) === canonical(b);

/** The run was written since `previous` only to mark a step (its undo, or a model answer kept beside it): nothing a run's own write depends on moved. */
export function onlyStepMarksMoved(previous: WorkflowInstance, latest: WorkflowInstance): boolean {
  return previous.status === latest.status && previous.current === latest.current && previous.title === latest.title
    && canonical(previous.chain) === canonical(latest.chain)
    && canonical(previous.steps.map(withoutStepMarks)) === canonical(latest.steps.map(withoutStepMarks));
}

/** `next`, computed from `previous`, over the stored run's step marks: a step whose undo marks or kept answers this write did not change keeps the stored ones. */
export function carryStepMarks(previous: WorkflowInstance, next: WorkflowInstance, latest: WorkflowInstance): WorkflowInstance {
  return { ...next, steps: next.steps.map((step, index) => {
    const before = previous.steps[index], stored = latest.steps[index];
    if (!before || !stored) return step;
    const undoMoved = step.undo_sent_at !== before.undo_sent_at || canonical(step.undo_error) !== canonical(before.undo_error) || step.undone_at !== before.undone_at;
    const undo = undoMoved ? step : stored;
    const kept = canonical(step.kept_handoffs) !== canonical(before.kept_handoffs) ? step.kept_handoffs : stored.kept_handoffs;
    return { ...withoutStepMarks(step), ...(undo.undo_sent_at ? { undo_sent_at: undo.undo_sent_at } : {}), ...(undo.undo_error ? { undo_error: undo.undo_error } : {}),
      ...(undo.undone_at ? { undone_at: undo.undone_at } : {}), ...(kept?.length ? { kept_handoffs: kept } : {}) };
  }) };
}

/** What an action step brings to the station it arrives at. */
export interface WorkflowArrival {
  readonly payload?: WorkflowPayload;
  readonly result?: unknown;
  readonly result_presentation?: ActionResultPresentation;
  readonly undo?: DeclaredUndo;
}

export function handoffKey(instance: Pick<WorkflowInstance, "instance_id">, from: number): string {
  return `${instance.instance_id}:${from}`;
}

/**
 * The concurrency token (`updated_at`) a write leaves behind: `at` when it is later than the token the change was
 * computed from, otherwise one millisecond after it. A save inside the same millisecond as the last one, or one stamped
 * with an earlier time, would leave the token as it was and let a call that read the old state through.
 */
export function nextUpdatedAt(previous: string, at: string = new Date().toISOString()): string {
  const before = Date.parse(previous);
  if (!Number.isFinite(before) || Date.parse(at) > before) return at;
  return new Date(before + 1).toISOString();
}

/** The reason a run stopped when a judgment held its content back: the held step has it, whoever reads the run. */
export function stoppedOf(status: WorkflowInstanceStatus, steps: readonly WorkflowStep[]): WorkflowInstance["stopped"] {
  if (status !== "stopped") return undefined;
  const from = steps.findIndex(step => step.held);
  const held = steps[from]?.held;
  return held ? { at: held.at, from, reason: held.reason, ...(held.verdict ? { verdict: held.verdict } : {}) } : undefined;
}

/** A judgment held step `from`'s content back: the run stops at that step and keeps why. */
export function holdInstance(instance: WorkflowInstance, from: number, held: WorkflowHold): WorkflowInstance {
  if (instance.status !== "active") throw workflowsErrors.invalid("Workflow run is no longer active", { key: "workflows.error.run-ended" });
  if (from !== instance.current) throw workflowsErrors.conflict("Step already handed off", { key: "workflows.error.already-handed-off" });
  const steps = instance.steps.map((step, index) => index === from ? { ...step, held } : step);
  return { ...instance, status: "stopped", steps, stopped: stoppedOf("stopped", steps), updated_at: held.at };
}

/**
 * The person retries the station a judgment stopped at (`workflows.instances.retry`): the run is active again at that step, the hold
 * gone, so the same handoff runs once more. Only a judgment's own hold qualifies: a run the person stopped, or one stopped with a
 * delivery not yet confirmed, has nothing to retry here.
 */
export function reopenHeldInstance(instance: WorkflowInstance, at: string): WorkflowInstance {
  const from = instance.current, step = instance.steps[from];
  if (instance.status !== "stopped" || !step?.held || step.pending || instance.chain.links[from]?.kind !== "judgment")
    throw workflowsErrors.invalid("No step held by a judgment to retry", { key: "workflows.error.retry-none" });
  const { held: _held, ...open } = step;
  const { stopped: _stopped, ...run } = instance;
  return { ...run, status: "active", steps: instance.steps.map((item, index) => index === from ? open : item), updated_at: at };
}

export type WorkflowInstanceStatus = "active" | "done" | "stopped";

/** A step as a run's list shows it: what the action received and returned is left out; `instances.get` reads them. */
export type WorkflowStepSummary = Omit<WorkflowStep, "payload" | "result">;

/** A run as a workflow's list of runs shows it (`get`), without each action step's content and returned value. */
export type WorkflowInstanceSummary = Omit<WorkflowInstance, "steps"> & { readonly steps: readonly WorkflowStepSummary[] };

export interface WorkflowInstance {
  readonly instance_id: string;
  readonly workflow_id: string;
  readonly project_id: string;
  readonly title: string;
  readonly status: WorkflowInstanceStatus;
  /** Index of the step the work has reached. */
  readonly current: number;
  /** The chain as it was when this instance started; later edits to the workflow do not rewrite history. */
  readonly chain: WorkflowChain;
  readonly steps: readonly WorkflowStep[];
  /** Why a run stopped before its last station, when a judgment held the content back. Read from the held step, never stored apart from it. */
  readonly stopped?: { readonly at: string; readonly from: number; readonly reason: WorkflowHoldReason; readonly verdict?: WorkflowVerdict };
  readonly created_at: string;
  readonly updated_at: string;
}

export function manualLink(): WorkflowLink {
  return { kind: "manual", title_template: "", body_template: "", instructions: "" };
}

/** Default outcome-first handoff (PF-A13): passes title and body straight to the next step with no template syntax required. */
export function directHandoffLink(): WorkflowLink {
  return { kind: "function", title_template: "", body_template: DEFAULT_BODY_TOKEN, instructions: "" };
}

export function newStation(plugin: string): WorkflowStation {
  return { station_id: crypto.randomUUID(), plugin };
}

/** Preview and continuation check the same link. Only an AI handoff needs the model service's own availability. */
export function linkRefusal(link: WorkflowLink, textModel: ActionAvailability): ActionError | undefined {
  if (link.kind === "manual") return;
  if (link.kind === "judgment") {
    if (!link.judgment) return workflowsErrors.not_ready("Handoff has no judgment rule", { key: "workflows.ready.no-judgment" });
    if (!link.pass?.length) return workflowsErrors.not_ready("Judgment has no passing outcomes", { key: "workflows.ready.no-pass" });
    return;
  }
  if (link.kind === "function") {
    if (!link.body_template.trim()) return workflowsErrors.not_ready("Handoff body template is empty", { key: "workflows.ready.no-template" });
    return;
  }
  if (!usesBriefPreset(link) && !link.instructions.trim()) return workflowsErrors.not_ready("AI handoff has no instructions", { key: "workflows.ready.no-instructions" });
  if (!textModel.available) return actionErrorFromAvailability(textModel);
}

export function linkReadiness(link: WorkflowLink, textModel: ActionAvailability): { ready: boolean; reason: string } {
  const refusal = linkRefusal(link, textModel);
  if (!refusal) return { ready: true, reason: "" };
  return { ready: false, reason: refusalReason(refusal, refusal.code === "actions.model_required" ? "workflows.ready.no-model" : "common.error.unavailable") };
}

/** Normalise a chain from untrusted input. Unknown plugins are refused by the caller, not silently dropped. */
export function parseChain(value: unknown): WorkflowChain {
  const input = (value && typeof value === "object" ? value : {}) as { stations?: unknown; links?: unknown };
  const stations = Array.isArray(input.stations) ? input.stations.map(parseStation) : [];
  const rawLinks = Array.isArray(input.links) ? input.links : [];
  const links = stations.slice(1).map((_, index) => parseLink(rawLinks[index]));
  return { stations, links };
}

function parseStation(value: unknown): WorkflowStation {
  const raw = (value && typeof value === "object" ? value : {}) as { station_id?: unknown; plugin?: unknown; content?: unknown; action?: unknown };
  const plugin = typeof raw.plugin === "string" ? raw.plugin.trim() : "";
  if (!isUuid(plugin) && !/^[a-z][a-z0-9-]{1,40}$/.test(plugin)) throw workflowsErrors.invalid("Invalid station plugin identifier", { key: "common.error.invalid" });
  const stationId = typeof raw.station_id === "string" && /^[a-zA-Z0-9-]{8,64}$/.test(raw.station_id)
    ? raw.station_id : crypto.randomUUID();
  if (raw.action !== undefined) {
    if (plugin !== "action" || raw.content !== undefined) throw workflowsErrors.invalid("Action step also declares a content station", { key: "workflows.error.action-only" });
    return { station_id: stationId, plugin, action: parseActionStep(raw.action) };
  }
  if (raw.content !== undefined) {
    const content = raw.content as WorkflowContentBinding;
    if (!content || typeof content.provider_id !== "string" || !content.provider_id.trim()
      || !content.actions || typeof content.actions !== "object" || Array.isArray(content.actions)) {
      throw workflowsErrors.invalid("Invalid station content binding", { key: "common.error.invalid" });
    }
    for (const [role, ref] of Object.entries(content.actions)) {
      if (!["list", "read", "receive", "create"].includes(role) || !ref || typeof ref.capability_id !== "string"
        || !ref.capability_id.trim()) {
        throw workflowsErrors.invalid("Invalid station role or capability reference", { key: "common.error.invalid" });
      }
    }
    return { station_id: stationId, plugin, content };
  }
  return { station_id: stationId, plugin };
}

function parseActionStep(value: unknown): WorkflowActionStep {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const ref = (raw.ref && typeof raw.ref === "object" ? raw.ref : {}) as Record<string, unknown>;
  if (typeof ref.capability_id !== "string" || !/^[a-z0-9][a-z0-9_.-]*$/i.test(ref.capability_id)
    || typeof ref.provider_id !== "string" || !ref.provider_id.trim()) throw workflowsErrors.invalid("Invalid action step reference", { key: "common.error.invalid" });
  const mappingRaw = (raw.mapping && typeof raw.mapping === "object" && !Array.isArray(raw.mapping) ? raw.mapping : {}) as Record<string, unknown>;
  const entries = Object.entries(mappingRaw);
  const mapping: Record<string, WorkflowFieldSource> = Object.create(null);
  for (const [name, source] of entries) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || !source || typeof source !== "object") throw workflowsErrors.invalid("Malformed field mapping", { key: "common.error.invalid" });
    const entry = source as Record<string, unknown>;
    if ("from" in entry) {
      if (!WORKFLOW_PAYLOAD_FIELDS.includes(entry.from as WorkflowPayloadField)) throw workflowsErrors.invalid("Unknown handoff field source", { key: "workflows.error.field-source", args: { field: name } });
      mapping[name] = { from: entry.from as WorkflowPayloadField };
    } else if ("value" in entry && ["string", "number", "boolean"].includes(typeof entry.value)) {
      mapping[name] = { value: entry.value as string | number | boolean };
    } else throw workflowsErrors.invalid("Invalid action field mapping", { key: "workflows.error.field-mapping", args: { field: name } });
  }
  return { ref: { capability_id: ref.capability_id, provider_id: ref.provider_id },
    title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : ref.capability_id,
    ...(typeof raw.group === "string" && raw.group.trim() ? { group: raw.group.trim() } : {}), mapping };
}

function parseLink(value: unknown): WorkflowLink {
  const raw = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const kind = raw.kind === "function" || raw.kind === "ai" || raw.kind === "manual" || raw.kind === "judgment" ? raw.kind : "manual";
  const text = (field: unknown) => typeof field === "string" ? field : "";
  // Fields of the other kinds are kept, so switching back restores what was written.
  const judgment = parseJudgmentRef(raw.judgment);
  // Matches the published choice keys in judgment-rules/assertOptionKey and the SDK's default rule declarations.
  const pass = Array.isArray(raw.pass) ? [...new Set(raw.pass.filter((value): value is string => typeof value === "string" && /^[a-z][a-z0-9_.]{0,63}$/.test(value)))] : undefined;
  return {
    kind,
    title_template: text(raw.title_template),
    body_template: text(raw.body_template),
    instructions: text(raw.instructions),
    ...(usesBriefPreset(raw) ? { preset: BRIEF_PRESET } : {}),
    ...(judgment ? { judgment } : {}),
    ...(pass ? { pass } : {}),
  };
}

function parseJudgmentRef(value: unknown): WorkflowLink["judgment"] | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (typeof raw.capability_id !== "string" || !/^functions\.rule\.[a-z0-9][a-z0-9_.-]{0,120}$/.test(raw.capability_id)
    || typeof raw.provider_id !== "string" || !raw.provider_id.trim()) {
    throw workflowsErrors.invalid("Invalid judgment rule reference", { key: "common.error.invalid" });
  }
  return { capability_id: raw.capability_id, provider_id: raw.provider_id,
    ...(typeof raw.title === "string" ? { title: raw.title } : {}) };
}

/** Insert a plugin into gap `gap` (0 = before the first station, stations.length = after the last). */
export function insertStation(chain: WorkflowChain, gap: number, station: WorkflowStation): WorkflowChain {
  const stations = [...chain.stations];
  const links = [...chain.links];
  const at = Math.max(0, Math.min(gap, stations.length));
  stations.splice(at, 0, station);
  if (stations.length === 1) return { stations, links: [] };
  if (at === 0) links.unshift(directHandoffLink());
  else if (at === stations.length - 1) links.push(directHandoffLink());
  // The handoff that used to reach the old next station now reaches the new one; the new station defaults to direct pass-through (PF-A13).
  else links.splice(at, 0, directHandoffLink());
  return { stations, links };
}

/** Remove a station. Its incoming handoff is kept and now reaches the station after it. */
export function removeStation(chain: WorkflowChain, index: number): WorkflowChain {
  if (index < 0 || index >= chain.stations.length) return chain;
  const last = chain.stations.length - 1;
  const stations = chain.stations.filter((_, i) => i !== index);
  const links = [...chain.links];
  if (links.length) links.splice(index === 0 ? 0 : index === last ? last - 1 : index, 1);
  return { stations, links };
}

/** Move a station into another gap (gap numbers refer to the chain before the move). */
export function moveStation(chain: WorkflowChain, from: number, gap: number): WorkflowChain {
  if (from < 0 || from >= chain.stations.length) return chain;
  if (gap === from || gap === from + 1) return chain;
  const station = chain.stations[from]!;
  const removed = removeStation(chain, from);
  return insertStation(removed, gap > from ? gap - 1 : gap, station);
}

export function setLink(chain: WorkflowChain, index: number, link: WorkflowLink): WorkflowChain {
  if (index < 0 || index >= chain.links.length) return chain;
  const links = [...chain.links];
  links[index] = link;
  return { stations: chain.stations, links };
}

/** Function handoff: fill the fixed rule. Unknown placeholders stay visible rather than vanish. */
export function applyFunctionRule(link: WorkflowLink, input: WorkflowPayload, now = new Date()): WorkflowPayload {
  const values = payloadFields(input, now);
  const token = /\{([a-z]+)\}/gu;
  // Omit template lines with empty fields and collapse blank template lines before copying the original content.
  const bodyTemplate = link.body_template.split("\n").filter(line => {
    const names = [...line.matchAll(token)].map(match => match[1]!).filter(name => Object.hasOwn(values, name));
    return !names.length || names.some(name => values[name]!.trim());
  }).join("\n").replace(/\n{3,}/gu, "\n\n");
  function fill(template: string): string {
    return template.replace(token, (match, name: string) => Object.hasOwn(values, name) ? values[name]! : match);
  }
  const title = (link.title_template.trim() ? fill(link.title_template) : input.title).trim() || input.title;
  return { title, body: fill(bodyTemplate).trim(), url: input.url ?? null, source: input.source ?? null };
}

export function aiHandoffPrompt(link: WorkflowLink, input: WorkflowPayload, from: string, to: string): PromptCall {
  return {
    prompt_id: "workflows.ai-handoff",
    data: JSON.stringify({ from, to, ...(usesBriefPreset(link) ? { preset: link.preset } : { instructions: link.instructions }) }),
    materials: {
      title: input.title,
      ...(input.source ? { source: input.source } : {}),
      ...(input.url ? { url: input.url } : {}),
      body: input.body,
    },
  };
}

export function startInstanceSteps(chain: WorkflowChain, first: WorkflowStepItem, at: string): WorkflowStep[] {
  return chain.stations.map((station, index) => ({
    station_id: station.station_id,
    plugin: station.plugin,
    status: index === 0 ? "current" : "pending",
    item: index === 0 ? first : null,
    arrived_at: index === 0 ? at : null,
    handoff: null,
  }));
}

/**
 * Handoffs a run has not crossed yet follow the workflow as it is now, so fixing a link lets a waiting run go on.
 * A handoff is matched by the two stations it joins; crossed handoffs, and pairs the workflow no longer has, stay as they were.
 */
export function withPendingLinks(instance: WorkflowInstance, workflow: WorkflowChain): WorkflowInstance {
  if (instance.status !== "active") return instance;
  let changed = false;
  const links = instance.chain.links.map((link, index) => {
    if (index < instance.current) return link;
    const from = instance.chain.stations[index]!.station_id;
    const to = instance.chain.stations[index + 1]!.station_id;
    const at = workflow.stations.findIndex((station, j) => station.station_id === from && workflow.stations[j + 1]?.station_id === to);
    const live = at >= 0 ? workflow.links[at] : undefined;
    if (!live || JSON.stringify(live) === JSON.stringify(link)) return link;
    changed = true;
    return live;
  });
  return changed ? { ...instance, chain: { stations: instance.chain.stations, links } } : instance;
}

/** Record one handoff and move the work to the next station. `at` is when the work arrives there; the handoff keeps its own time. */
/**
 * Workflows' own error codes, every one `workflows.<reason>`. The kind is the sort of failure; the Host's edge turns it into the status
 * (SDK `actionHttpStatus`), so Workflows keeps no status table of its own. Every status is the one Workflows' own route answered before:
 * only a missing record is 404 and only a stale one 409; every other refusal is the caller's to fix (400).
 */
export const workflowsErrors = defineErrorCodes("workflows", {
  invalid: "invalid",
  not_found: "not_found",
  /** The workflow or the run changed since the caller read it, or its step was already handed over. */
  conflict: "conflict",
  /** A station's capability is not registered, not granted or not available right now. */
  unavailable: "invalid",
  /** A link is not set up yet (no rule or a mapping that needs a change). */
  not_ready: "invalid",
  /** The content a run points at can no longer be read (it may have been deleted). */
  missing: "invalid",
  /** An earlier action step's outcome is not known; the person looks at the other plugin before continuing. */
  uncertain: "invalid",
  /** More than one provider or action fits a station, and the choice has to be made explicitly. */
  ambiguous: "invalid",
  /** A content capability answered with another station's reference. */
  invalid_result: "invalid",
}, { uncertain: "check_result" });

/** Read an ActionError-shaped failure across realms/bundles without relying on `instanceof`. */
export function asCodedError(error: unknown): (Pick<ActionError, "code" | "kind" | "text_key" | "text_args"> & { readonly message: string }) | undefined {
  return isCodedFailure(error)
    ? error as Pick<ActionError, "code" | "kind" | "text_key" | "text_args"> & { readonly message: string }
    : undefined;
}

/** Stations, pickers and previews carry display strings. Never put a diagnostic or another plugin's private words there. */
export function refusalReason(error: Pick<ActionError, "text_key" | "text_args"> | undefined, fallback: string): string {
  if (typeof error?.text_key === "string" && pluginMayNameTextKey(error.text_key, "workflows")) {
    const words = tryUiText(error.text_key, error.text_args);
    if (words) return words;
  }
  return tryUiText(fallback) ?? "";
}

export const schemaText = { type: "string" } as const;
export const schemaId = { type: "string", minLength: 1, maxLength: 200 } as const;
const chainSchema = { type: "object", properties: { stations: { type: "array" }, links: { type: "array" } }, required: ["stations"] } as const;

export const createInput = object({ title: schemaText, chain: chainSchema }, []);
export const updateInput = object({ id: schemaId, revision: { type: "integer", minimum: 1 }, title: schemaText, chain: chainSchema }, ["id"]);
export type WorkflowUpdate = Omit<InferActionInput<typeof updateInput>, "id" | "chain">;
export const continueInput = object({ id: schemaId, from: { type: "integer", minimum: 0 }, updated_at: schemaText, title: schemaText, body: schemaText, retry_action: { type: "boolean" } }, ["id"]);
export type ContinueInput = InferActionInput<typeof continueInput>;

type PublishedDefinition = { title: string; stations: Omit<WorkflowStation, "station_id">[]; links: readonly WorkflowLink[] };
export const workflowPublication = definePublishedKind<PublishedDefinition>({
  kind: "workflow", artifact_type_id: "workflows.definition", title: "工作流", title_text: { key: "workflows.definition.artifact" },
  read: ["workflows:read"], write: ["workflows:write"],
});

export function advanceInstance(
  instance: WorkflowInstance,
  from: number,
  handoff: WorkflowHandoff,
  arrived: WorkflowStepItem,
  at: string,
  arrival: WorkflowArrival = {},
): WorkflowInstance {
  if (instance.status !== "active") throw workflowsErrors.invalid("Workflow run is no longer active", { key: "workflows.error.run-ended" });
  if (from !== instance.current) throw workflowsErrors.conflict("Step already handed off", { key: "workflows.error.already-handed-off" });
  if (from >= instance.steps.length - 1) throw workflowsErrors.invalid("Step has no successor", { key: "workflows.error.no-next-step" });
  const next = from + 1;
  const steps = instance.steps.map((step, index): WorkflowStep => {
    if (index === from) { const { pending: _pending, ...rest } = step; return { ...rest, status: "done", handoff }; }
    if (index === next) return { ...step, status: next === instance.steps.length - 1 ? "done" : "current", item: arrived, arrived_at: at,
      ...(arrival.payload ? { payload: arrival.payload } : {}), ...(arrival.result !== undefined ? { result: arrival.result } : {}),
      ...(arrival.result_presentation ? { result_presentation: arrival.result_presentation } : {}), ...(arrival.undo ? { undo: arrival.undo } : {}) };
    return step;
  });
  const finished = next === instance.steps.length - 1;
  return { ...instance, steps, current: next, status: finished ? "done" : "active", updated_at: at };
}
