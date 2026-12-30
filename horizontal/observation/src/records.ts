import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { type ActionCallContext, type ActionDefinition, type ActionSubject, changedObjects, platformErrorKind } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_CONTEXT_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { EVALUATION_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/evaluation";
import {
  OBSERVATION_LINK_KEYS,
  OBSERVATION_OWNER_SOURCE_CLASSES,
  OBSERVATION_PROVIDER_ID,
  OBSERVATION_SERVICE_PREFIXES,
  type ObservationBackgroundOrigin,
  type ObservationConditions,
  type ObservationDetail,
  type ObservationEntry,
  type ObservationFactInput,
  type ObservationFailureClass,
  type ObservationMissingInput,
  type ObservationModelBilling,
  type ObservationOutcome,
  type ObservationOwner,
  type ObservationOwnerVersionRef,
  type ObservationReportInput,
  type ObservationReportResult,
  type ObservationSourceClass,
  type ObservationSubject,
  type ObservationSubjectResolutionStatus,
} from "@molis-ai/molis-work-contracts/services/observation";
import { redactSecrets, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { observationErrors } from "./queries.js";
import type { ObservationWriter } from "./writer.js";

/** The classes a Host entry may set for the work it runs (contract-design §5). `real` is the default; `demo` comes from the project. */
type ObservationScopeClass = Exclude<ObservationSourceClass, "real" | "demo">;
interface SourceScope { readonly kind: ObservationScopeClass; readonly replay?: { readonly id: string; open: boolean }; open: boolean }
const sources = new AsyncLocalStorage<SourceScope>();

/**
 * Run the Host's own work as one class of source: a first read of a new connection, a catch-up after a break, an import, a platform
 * self-check, an evaluation replay. Everything recorded inside, the exit's action-call records included, carries it. The scope closes
 * when `run` settles; an inner scope wins over an outer one.
 */
export async function withObservationSource<T>(kind: ObservationScopeClass, run: () => Promise<T> | T, replayId?: string): Promise<T> {
  const ownReplay = kind === "replay" && replayId ? { id: replayId, open: true } : undefined;
  const parent = sources.getStore();
  const scope: SourceScope = { kind, replay: ownReplay ?? (parent?.open ? parent.replay : undefined), open: true };
  try { return await sources.run(scope, run); }
  finally {
    scope.open = false;
    if (ownReplay) ownReplay.open = false;
  }
}

/** The class of the innermost open source scope, if any. */
export function currentObservationSource(): ObservationScopeClass | undefined {
  const scope = sources.getStore();
  return scope?.open ? scope.kind : undefined;
}

/** One Host-issued run identity, independent of any work/run identifiers reported by the scenario. */
function currentEvaluationReplayId(): string | undefined {
  const scope = sources.getStore();
  return scope?.open && scope.replay?.open ? scope.replay.id : undefined;
}

/** One tool attempt of an Agent round: the run that asked and the number its model gave the call. */
export interface ToolAttempt { readonly run_id: string; readonly tool_call_id: string }
interface AttemptScope { readonly attempt: ToolAttempt; closed_at?: number }
const attempts = new AsyncLocalStorage<AttemptScope>();

/**
 * Run one tool attempt so every record made by what it does names it (63-1). The scope closes when `run` settles, while a call
 * begun before that remains attributed to the attempt whenever it finishes.
 */
export async function withToolAttempt<T>(attempt: ToolAttempt, run: () => Promise<T> | T): Promise<T> {
  const scope: AttemptScope = { attempt };
  try { return await attempts.run(scope, run); }
  finally { scope.closed_at = Date.now(); }
}

/** The tool attempt the running code belongs to, or for a late-finishing call, one that started strictly before it closed. */
function currentToolAttempt(startedAt?: number): ToolAttempt | undefined {
  const scope = attempts.getStore();
  if (!scope) return undefined;
  return scope.closed_at === undefined || (startedAt !== undefined && startedAt < scope.closed_at) ? scope.attempt : undefined;
}

/** What the Host tells the observation layer about where it runs. Nothing here is read from a writer. */
export interface ObservationEnvironment {
  readonly platformVersion: string;
  now(): Date;
  /** The project's data class from the catalog; undefined for the Home itself or a project the catalog does not have. */
  projectClass(projectId: string): "user" | undefined;
  /** Live non-closing project ids the person may read across right now (S-observation-records); worked out on every call. */
  readableProjects?(): Promise<readonly string[] | undefined> | readonly string[] | undefined;
  /** Check whether a recorded subject or owner version reference still exists in its owner (contract-design §13, §16.3.5). */
  resolveSubject?(
    projectId: string | null,
    subject: { readonly kind: string; readonly id: string; readonly version?: string | number },
    caller?: ActionCallContext,
  ): Promise<ObservationSubjectResolutionStatus> | ObservationSubjectResolutionStatus;
  /** Whether this plugin may read the whole project's work records now (`WORK_RECORDS_READ_PERMISSION`); absent: none may. */
  readsProjectRecords?(pluginUuid: string, projectId: string): boolean;
  /**
   * The person's model prices as they stand now (75-A): a lookup from one read of the Host's one price table, by a request's protocol and
   * model name. Absent: every model's billing is `unknown` in a summary.
   */
  modelBilling?(): ((target: { readonly protocol: string; readonly model: string }) => ObservationModelBilling) | undefined;
}

export type Origin = ActionCallContext | ObservationBackgroundOrigin;

/**
 * One piece of evidence as it waits in the queue. Content is kept as the writer's text: redaction, the digest, compression and encryption
 * are the write batch's work, off the call's path (contract-design §6). `digest_only`: keep the digest and length, never the body.
 */
export type PendingEvidence =
  | { readonly role: string; readonly ref: ObservationOwnerVersionRef | ObservationMissingInput }
  | { readonly role: string; readonly content: { readonly media_type: string; readonly text: string }; readonly digest_only?: true };

/** The row's coverage key (contract-design §8). */
export interface CoverageKey { readonly owner: string; readonly fact: string; readonly entry: ObservationEntry; readonly project_id: string }

/** One record ready to be written: its columns but the evidence, which the batch resolves, and what it adds to the coverage register. */
export interface PendingRecord {
  readonly row: RecordRow;
  readonly evidence: readonly PendingEvidence[];
  readonly coverage: CoverageKey;
  /** Details, subjects or evidence beyond the bounds were dropped. */
  readonly cut: boolean;
  /** A repeated read folds into the record of this key written within the last minute (contract-design §7). */
  readonly coalesce_key?: string;
}

/** The columns of `records` (`lifecycle.ts`) a writer's fact decides; `seq` and `evidence` are the batch's. */
interface RecordRow {
  readonly record_id: string;
  readonly owner_kind: ObservationOwner["kind"];
  readonly owner_id: string | null;
  readonly fact: string;
  readonly provider_id: string | null;
  readonly stage: string | null;
  readonly outcome: string;
  readonly actor_id: string;
  readonly principal_kind: string | null;
  readonly audience: string;
  readonly delegated_by: string | null;
  readonly entry: ObservationEntry;
  /** The partition the record happened in (the personal space included); null = Home-level event. */
  readonly project_id: string | null;
  readonly install_id: string | null;
  readonly occurred_at: string;
  readonly received_at: string;
  readonly clock_adjusted: number;
  readonly call_id: string | null;
  readonly invocation_id: string | null;
  readonly parent_invocation_id: string | null;
  readonly runtime_session_id: string | null;
  readonly run_id: string | null;
  readonly work_ref: string | null;
  readonly source_class: ObservationSourceClass;
  readonly subjects: string;
  readonly conditions: string;
  readonly detail: string;
}

const ownerName = (owner: ObservationOwner): string => owner.kind === "shell" ? "shell" : `${owner.kind}:${owner.id}`;
const isBackground = (origin: Origin): origin is ObservationBackgroundOrigin => "kind" in origin && origin.kind === "background";

function entryOf(origin: Origin): ObservationEntry {
  if (isBackground(origin)) return origin.entry;
  switch (origin.audience) {
    case "user": return origin.user_action?.source === "management" ? "cli" : "workbench";
    case "mcp": return "mcp";
    case "agent": return "agent";
    case "workflow": return "workflow";
    case "plugin": return "plugin";
    default: return "host";
  }
}

const ownerPrefix = (owner: ObservationOwner): string =>
  owner.kind === "plugin" ? owner.id : owner.kind === "shell" ? OBSERVATION_SERVICE_PREFIXES.shell : OBSERVATION_SERVICE_PREFIXES[owner.id];

/** Whether a fact name is under the owner's own prefix (contract-design §4). */
export const factOwned = (owner: ObservationOwner, fact: string): boolean => fact.startsWith(`${ownerPrefix(owner)}.`);

/** The keys only the observation layer writes, whoever the owner is: the replay a record belongs to and whose delivery it refers to. */
const LAYER_KEYS: ReadonlySet<string> = new Set(["evaluation_replay_id", "confirmed_by_owner", "confirmed_by_work_ref"]);
const LINK_KEYS: ReadonlySet<string> = new Set(OBSERVATION_LINK_KEYS);

function recordDetail(owner: ObservationOwner, input: ObservationFactInput, links: ObservationDetail, replayId?: string): { value: ObservationDetail; cut: boolean } {
  const entries = Object.entries(input.detail ?? {}).filter(([key]) => !LAYER_KEYS.has(key) && (owner.kind === "service" || !LINK_KEYS.has(key)));
  const allowed = entries.filter(([, value]) => ["string", "number", "boolean"].includes(typeof value));
  const confirmed = input.work?.confirmed_by;
  return { value: { ...links, ...Object.fromEntries(allowed.map(([key, value]) => [key, typeof value === "string" ? redactSecrets(value) : value])),
    ...(confirmed ? { confirmed_by_owner: redactSecrets(confirmed.owner), confirmed_by_work_ref: redactSecrets(confirmed.work_ref) } : {}),
    ...(replayId ? { evaluation_replay_id: replayId } : {}) }, cut: allowed.length !== entries.length };
}

function attemptLinks(owner: ObservationOwner, attempt: ToolAttempt | undefined, saidRun: string | undefined): { readonly run_id?: string; readonly detail: ObservationDetail } {
  if (!attempt) return { ...(saidRun === undefined ? {} : { run_id: saidRun }), detail: {} };
  const ownRun = owner.kind === "service" ? saidRun : undefined, other = ownRun !== undefined && ownRun !== attempt.run_id;
  return { run_id: ownRun ?? attempt.run_id, detail: { tool_call_id: attempt.tool_call_id, ...(other ? { parent_run_id: attempt.run_id } : {}) } };
}

function redactConditionsValue(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactConditionsValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[redactSecrets(k)] = redactConditionsValue(v);
    }
    return out;
  }
  return value;
}

function recordConditions(raw: ObservationFactInput["conditions"], platformVersion: string): ObservationConditions {
  if (!raw) return { platform_version: platformVersion };
  const stripped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key === "platform_version" || value === undefined) continue;
    stripped[key] = value;
  }
  let redacted: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(redactSecrets(JSON.stringify(stripped)));
    redacted = isRecord(parsed)
      ? parsed as Record<string, unknown>
      : redactConditionsValue(stripped) as Record<string, unknown>;
  } catch {
    redacted = redactConditionsValue(stripped) as Record<string, unknown>;
  }
  return { ...redacted, platform_version: platformVersion } as ObservationConditions;
}

interface CallFacts {
  readonly invocation_id?: string;
  readonly parent_invocation_id?: string;
  readonly provider_id?: string;
  readonly source_class?: "trial";
  readonly coalesce_key?: string;
  readonly started_at?: number;
  readonly evidence?: readonly PendingEvidence[];
}

/** Make one record from a writer's fact (contract-design §3, §5). */
export function pendingRecord(env: ObservationEnvironment, owner: ObservationOwner, origin: Origin, input: ObservationFactInput, call: CallFacts = {}): PendingRecord {
  const received = env.now(), receivedAt = received.toISOString();
  const said = input.occurred_at ? Date.parse(input.occurred_at) : NaN;
  const late = Number.isFinite(said) && said > received.getTime();
  const occurredAt = Number.isFinite(said) && !late ? new Date(said).toISOString() : receivedAt;
  const background = isBackground(origin) ? origin : undefined, context = background ? undefined : origin as ActionCallContext;
  const projectId = origin.project_id;
  const own = owner.kind !== "shell" && input.source_class && (OBSERVATION_OWNER_SOURCE_CLASSES as readonly string[]).includes(input.source_class) ? input.source_class : undefined;
  const replayId = currentEvaluationReplayId();
  const source: ObservationSourceClass = replayId ? "replay" : call.source_class ?? currentObservationSource() ?? own ?? "real";
  const links = attemptLinks(owner, currentToolAttempt(call.started_at), input.work?.run_id);
  const detail = recordDetail(owner, input, links.detail, replayId);
  const subjects: ObservationSubject[] = (input.subjects ?? []).map(subject => ({
    kind: redactSecrets(subject.kind),
    id: redactSecrets(subject.id),
    ...(subject.version !== undefined ? { version: typeof subject.version === "string" ? redactSecrets(subject.version) : subject.version } : {}),
  }));
  const evidence: PendingEvidence[] = call.evidence ? [...call.evidence] : (input.evidence ?? []).map(item => item.ref.kind === "content"
    ? { role: item.role, content: { media_type: item.ref.media_type, text: item.ref.text } }
    : { role: item.role, ref: item.ref });
  const conditions = recordConditions(input.conditions, env.platformVersion);
  const entry = entryOf(origin);
  const row: RecordRow = {
    record_id: randomUUID(), owner_kind: owner.kind, owner_id: owner.kind === "shell" ? null : owner.id, fact: input.fact, provider_id: call.provider_id ?? null,
    stage: input.stage !== undefined ? redactSecrets(input.stage) : null, outcome: input.outcome,
    actor_id: background?.actor_id ?? context!.actor_id, principal_kind: context?.principal.kind ?? null, audience: context?.audience ?? "background",
    delegated_by: context?.delegated_by ?? null, entry, project_id: projectId, install_id: context?.plugin_install_id ?? context?.host_plugin?.install_id ?? background?.install_id ?? null,
    occurred_at: occurredAt, received_at: receivedAt, clock_adjusted: late ? 1 : 0,
    call_id: context?.call_id ?? background?.call_id ?? null, invocation_id: call.invocation_id ?? null, parent_invocation_id: call.parent_invocation_id ?? null,
    runtime_session_id: context?.runtime_session_id ?? null,
    run_id: links.run_id !== undefined ? redactSecrets(links.run_id) : null,
    work_ref: input.work?.work_ref !== undefined ? redactSecrets(input.work.work_ref) : null,
    source_class: source, subjects: JSON.stringify(subjects), conditions: JSON.stringify(conditions), detail: JSON.stringify(detail.value),
  };
  return { row, evidence, coverage: { owner: ownerName(owner), fact: input.fact, entry, project_id: projectId ?? "" }, cut: detail.cut,
    // One operation may ask several partitions for the same thing. Only reads with the same ownership and source can share a row.
    ...(call.coalesce_key ? { coalesce_key: JSON.stringify([projectId, row.install_id, entry, source, replayId ?? null, call.coalesce_key]) } : {}) };
}

/** The action as the kernel described it to its exit: identity, provider and operation (the kernel's `CallDescription`). */
export interface ExitAction {
  readonly capability_id: string;
  readonly provider_id?: string;
  readonly operation: string;
  readonly plugin?: { readonly uuid: string };
  readonly draft?: true;
  readonly source_class?: "trial";
  readonly definition?: Pick<ActionDefinition, "operation" | "action">;
}

/** What the kernel's exit was told of one call (the kernel's `CallObservation`). */
export interface ExitObservation {
  readonly invocation_id: string;
  readonly parent_invocation_id?: string;
  readonly started_at: number;
  readonly ended_at: number;
  readonly handler_started: boolean;
  readonly input?: unknown;
  readonly result?: unknown;
  readonly outcome: { readonly ok: true } | { readonly ok: false; readonly code?: string; readonly refused?: true; readonly uncertain?: true };
  readonly aborted: boolean;
  readonly noted_objects?: readonly ActionSubject[];
}

/** Calls answered by observation or evaluation itself are never recorded (OCL-17). */
export const UNRECORDED_PROVIDERS: readonly string[] = [OBSERVATION_PROVIDER_ID, EVALUATION_PROVIDER_ID];
export const exitSkips = (action: Pick<ExitAction, "provider_id">): boolean => action.provider_id !== undefined && UNRECORDED_PROVIDERS.includes(action.provider_id);

/** Structured failure class, from what the failure says it leaves unknown and its code alone (never error text, S-18). */
const failureClass = ({ code, uncertain }: Extract<ExitObservation["outcome"], { ok: false }>): ObservationFailureClass =>
  uncertain ? "outcome_unknown" : code === undefined ? "unclassified" : platformErrorKind(code) ?? "unclassified";

const json = (value: unknown): string | undefined => {
  try { return value === undefined ? undefined : JSON.stringify(value); }
  catch { return undefined; }
};

function outcomeOf(observation: ExitObservation): ObservationOutcome {
  if (observation.outcome.ok) return "succeeded";
  if (observation.outcome.refused) return "refused";
  const code = observation.outcome.code;
  return observation.aborted || (code !== undefined && platformErrorKind(code) === "cancelled") ? "cancelled" : "failed";
}

const content = (role: string, value: unknown, digestOnly = false): PendingEvidence => {
  const text = json(value);
  if (text === undefined) return { role, ref: { kind: "missing", reason: "not_obtained" } };
  return { role, content: { media_type: "application/json", text }, ...(digestOnly ? { digest_only: true as const } : {}) };
};

/**
 * What a finished command changed, each object once: what its declaration and answer say, with the new version, then what its plugin noted while
 * it wrote (a command over several objects).
 */
function objectsOf(action: ExitAction, observation: ExitObservation): ObservationSubject[] {
  if (action.operation !== "command") return [];
  const objects = new Map<string, ObservationSubject>();
  const add = ({ kind, id }: ActionSubject, version?: string) => {
    const key = JSON.stringify([kind, id]);
    if (!objects.has(key)) objects.set(key, { kind, id, ...(version === undefined ? {} : { version }) });
  };
  if (action.definition) for (const { subject, revision } of changedObjects(action.definition, observation.input, observation.result)) add(subject, revision);
  for (const subject of observation.noted_objects ?? []) add(subject);
  return [...objects.values()];
}

/**
 * One `action.call` record from the kernel's exit (contract-design §7, S-12, S-18).
 * Refusals before handler start keep the minimal row; failures after start keep no content;
 * person page reads keep only result digests; what the person calls that is an unsent draft, or for them alone, omits content.
 * A command that ended well names the objects it changed beside the action (122-3); a refusal, a failure, a read and one without content name none.
 */
export function exitRecord(env: ObservationEnvironment, context: ActionCallContext, action: ExitAction, observation: ExitObservation): PendingRecord {
  const outcome = outcomeOf(observation), reference = action.capability_id;
  const detail: Record<string, string | number | boolean> = { action: reference, operation: action.operation };
  if (!observation.outcome.ok) {
    if (observation.outcome.code) detail.code = observation.outcome.code;
    const sort = failureClass(observation.outcome);
    detail.failure_class = sort === "unclassified" && outcome === "cancelled" ? "cancelled" : sort;
  }
  if (observation.handler_started) detail.duration_ms = Math.max(0, Math.round(observation.ended_at - observation.started_at));
  if (context.audit_actor_id) detail.client = context.audit_actor_id;
  const pageRead = action.operation === "query" && context.audience === "user";
  // What a plugin read of the person's work: that it read it is the record (which installation, when, which item). The words themselves are
  // the conversation's and are kept there, not a second time here; `empty` says there was nothing to read. The provider is the Host's own, so no plugin can claim the rule.
  const contextRead = action.provider_id === PLUGIN_CONTEXT_PROVIDER_ID, reader = contextRead && context.principal.kind === "plugin" ? context.principal.plugin_uuid : undefined;
  if (contextRead && outcome === "succeeded" && (observation.result as { value?: unknown } | undefined)?.value === null) detail.empty = true;
  const contentless = context.person_only === true || context.audience === "user" && (action.draft === true || !action.plugin && action.definition?.action?.person_only === true);
  const evidence: PendingEvidence[] = outcome === "succeeded" && contentless
    ? [{ role: "input", ref: { kind: "missing", reason: "by_rule" } }, { role: "result", ref: { kind: "missing", reason: "by_rule" } }]
    : outcome === "succeeded" ? [content("input", observation.input), content("result", observation.result, pageRead || contextRead)]
    : outcome === "refused" ? [{ role: "input", ref: { kind: "missing", reason: "by_rule" } }]
      : [{ role: "input", ref: { kind: "missing", reason: "by_rule" } }, { role: "result", ref: { kind: "missing", reason: "by_rule" } }];
  const objects = outcome === "succeeded" && !contentless ? objectsOf(action, observation) : [];
  const fact: ObservationFactInput = { fact: "action.call", outcome, subjects: [{ kind: "action", id: reference }, ...(reader ? [{ kind: "plugin", id: reader }] : []), ...objects], detail, occurred_at: new Date(observation.started_at).toISOString(),
    ...(action.plugin ? { conditions: { plugin: { id: action.plugin.uuid } } } : {}) };
  const attempt = currentToolAttempt(observation.started_at);
  const coalesce = outcome === "succeeded" && action.operation === "query"
    ? JSON.stringify([context.call_id ?? null, context.runtime_session_id ?? null, context.actor_id, context.audience, action.provider_id ?? null, reference,
      ...(reader ? [reader] : []), ...(attempt ? [attempt.run_id, attempt.tool_call_id] : [])]) : undefined;
  return pendingRecord(env, { kind: "service", id: "gateway" }, context, fact, {
    invocation_id: observation.invocation_id,
    ...(observation.parent_invocation_id ? { parent_invocation_id: observation.parent_invocation_id } : {}),
    ...(action.provider_id ? { provider_id: action.provider_id } : {}),
    ...(action.source_class ? { source_class: action.source_class } : {}),
    ...(coalesce ? { coalesce_key: coalesce } : {}),
    started_at: observation.started_at,
    evidence,
  });
}

interface ReportOptions {
  readonly env: ObservationEnvironment;
  readonly writer: ObservationWriter;
  readonly shellEntry: (caller: ActionCallContext) => void;
}

function reporterOf(caller: ActionCallContext, shellEntry: ReportOptions["shellEntry"]): ObservationOwner {
  if (caller.audience === "user") {
    shellEntry(caller);
    return { kind: "shell" };
  }
  if (caller.audience === "plugin" && caller.host_plugin) {
    return { kind: "plugin", id: caller.host_plugin.plugin_id };
  }
  throw observationErrors.reporter_unknown("Unknown observation reporter", { key: "common.error.forbidden" });
}

/** Check the reporter once and reject only individual facts outside its prefix (contract-design §4). */
export function handleReport(options: ReportOptions, caller: ActionCallContext, input: ObservationReportInput): ObservationReportResult {
  const owner = reporterOf(caller, options.shellEntry);
  const paused = options.writer.isPaused();
  const rejected: { index: number; code: string }[] = [];
  input.facts.forEach((fact, index) => {
    if (!factOwned(owner, fact.fact)) { rejected.push({ index, code: "observation.fact_not_owned" }); return; }
    // While paused, drop without writing a `lost` stretch (§16.3.6). Ownership errors still report.
    if (paused) return;
    const pending = pendingRecord(options.env, owner, caller, fact);
    if (owner.kind === "shell" && fact.stage === "delivery_unknown" && fact.outcome === "failed") {
      const count = fact.detail?.count;
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 1) { rejected.push({ index, code: "actions.input_invalid" }); return; }
      options.writer.gap(pending.coverage, "lost", "ui_delivery_unconfirmed", count);
    } else options.writer.enqueue(pending);
  });
  return { accepted: paused ? 0 : input.facts.length - rejected.length, rejected };
}
