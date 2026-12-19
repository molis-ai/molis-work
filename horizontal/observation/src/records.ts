import { redactSecrets } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  OBSERVATION_LINK_KEYS, OBSERVATION_OWNER_SOURCE_CLASSES, OBSERVATION_SERVICE_PREFIXES, type ObservationBackgroundOrigin, type ObservationConditions, type ObservationDetail, type ObservationEntry,
  type ObservationFactInput, type ObservationMissingInput, type ObservationOwner, type ObservationOwnerVersionRef, type ObservationSourceClass, type ObservationSubject,
  type ObservationModelBilling,
  type ObservationSubjectResolutionStatus,
} from "@molis-ai/molis-work-contracts/services/observation";
import { currentToolAttempt, type ToolAttempt } from "./attempt-scope.js";
import { currentEvaluationReplayId, currentObservationSource } from "./source-scope.js";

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

/** The columns of `records` (schema.ts) a writer's fact decides; `seq` and `evidence` are the batch's. */
export interface RecordRow {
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
  /** The partition the record happened in (the personal space included); null = 不属于任何分区 (a Home-level event). */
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

/** The owner as the coverage register and the prefix check name it. */
export const ownerName = (owner: ObservationOwner): string => owner.kind === "shell" ? "shell" : `${owner.kind}:${owner.id}`;

const isBackground = (origin: Origin): origin is ObservationBackgroundOrigin => "kind" in origin && origin.kind === "background";

/**
 * The way in, from the trusted caller (contract-design §3). The person's own calls reach the Host only through its local web transport
 * (the workbench) or a management command (the command line), so a `user` call is one of those two; anything else is said by its audience.
 */
export function entryOf(origin: Origin): ObservationEntry {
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

/** The prefix an owner's fact names start with: a plugin's `plugin_id`, the shell's `ui`, a service's from the contract. */
const ownerPrefix = (owner: ObservationOwner): string =>
  owner.kind === "plugin" ? owner.id : owner.kind === "shell" ? OBSERVATION_SERVICE_PREFIXES.shell : OBSERVATION_SERVICE_PREFIXES[owner.id];

/** Whether a fact name is under the owner's own prefix (contract-design §4). */
export const factOwned = (owner: ObservationOwner, fact: string): boolean => fact.startsWith(`${ownerPrefix(owner)}.`);

/** The keys only the observation layer writes, whoever the owner is: the replay a record belongs to and whose delivery it refers to. */
const LAYER_KEYS: ReadonlySet<string> = new Set(["evaluation_replay_id", "confirmed_by_owner", "confirmed_by_work_ref"]);
const LINK_KEYS: ReadonlySet<string> = new Set(OBSERVATION_LINK_KEYS);

/**
 * Redact free text, and accept the replay, the delivery reference and the links only from where they are known. A platform service may name the
 * attempt it records (the round's own tool fact does); a plugin or the shell may not, so an attempt it was not part of is never claimed.
 */
function recordDetail(owner: ObservationOwner, input: ObservationFactInput, links: ObservationDetail, replayId?: string): { value: ObservationDetail; cut: boolean } {
  const entries = Object.entries(input.detail ?? {}).filter(([key]) => !LAYER_KEYS.has(key) && (owner.kind === "service" || !LINK_KEYS.has(key)));
  const allowed = entries.filter(([, value]) => ["string", "number", "boolean"].includes(typeof value));
  const confirmed = input.work?.confirmed_by;
  return { value: { ...links, ...Object.fromEntries(allowed.map(([key, value]) => [key, typeof value === "string" ? redactSecrets(value) : value])),
    ...(confirmed ? { confirmed_by_owner: redactSecrets(confirmed.owner), confirmed_by_work_ref: redactSecrets(confirmed.work_ref) } : {}),
    ...(replayId ? { evaluation_replay_id: replayId } : {}) }, cut: allowed.length !== entries.length };
}

/**
 * Which round and tool attempt a record belongs to, when it is made while one runs (63-1). A record with no run of its own joins the round's. A
 * platform service's that has its own (a model call an action made) keeps it and names the round as its parent; a plugin or the shell cannot move
 * what it reports there into another round.
 */
function attemptLinks(owner: ObservationOwner, attempt: ToolAttempt | undefined, saidRun: string | undefined): { readonly run_id?: string; readonly detail: ObservationDetail } {
  if (!attempt) return { ...(saidRun === undefined ? {} : { run_id: saidRun }), detail: {} };
  const ownRun = owner.kind === "service" ? saidRun : undefined, other = ownRun !== undefined && ownRun !== attempt.run_id;
  return { run_id: ownRun ?? attempt.run_id, detail: { tool_call_id: attempt.tool_call_id, ...(other ? { parent_run_id: attempt.run_id } : {}) } };
}

/** Redact strings/objects recursively for `conditions` and enforce the Host's `platform_version` (never caller-overridable). */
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
    redacted = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : redactConditionsValue(stripped) as Record<string, unknown>;
  } catch {
    redacted = redactConditionsValue(stripped) as Record<string, unknown>;
  }
  return { ...redacted, platform_version: platformVersion } as ObservationConditions;
}

/** What only the exit knows: which call this was, which provider answered, and how a repeated read folds. */
export interface CallFacts {
  readonly invocation_id?: string;
  readonly parent_invocation_id?: string;
  readonly provider_id?: string;
  /** A class the Host registration fixed for this call (a trial replay); it wins over the ambient source. */
  readonly source_class?: "trial";
  readonly coalesce_key?: string;
  /** When the call began: a tool attempt that ended while it ran still made it. */
  readonly started_at?: number;
  /** Evidence the exit made itself (the call's input and result); it replaces `input.evidence`. */
  readonly evidence?: readonly PendingEvidence[];
}

/**
 * Make one record from a writer's fact (contract-design §3, §5). Who, where and which operation come from `origin`; `owner` from the wiring
 * or the Host-issued caller; the prefix was checked by whoever calls this. The class: a demonstration project, then the Host's source scope,
 * then what a plugin or service said of its own batch (only the three it may know), then `real`.
 */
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
    ...(call.coalesce_key ? { coalesce_key: replayId ? JSON.stringify([replayId, call.coalesce_key]) : call.coalesce_key } : {}) };
}
