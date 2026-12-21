import type { SupplementContext } from "../supplement-context.js";
import { createHash } from "node:crypto";
import type { ExactRef, PurgePreview } from "@prologue/sdk";
import type { AgentRunRef, AgentWriteCheckNote } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueModelConfiguration, PrologueRestoredSession, PrologueRunTiming, PrologueStartInput } from "./prologue.js";
import type { PrologueRewindIntent } from "./prologue-checkpoints.js";
import type { PrologueSubagentRoot } from "./prologue-subagents.js";
import type { NodeHost } from "./prologue-node-kit.js";
import { agentErrors } from "../errors.js";

/** The one number the index is written and read at: every writer takes it from here. */
export const SESSION_INDEX_SCHEMA = 1;

/**
 * Each session's Host record beside the SDK's ledger: who owns it and the frozen intent of every
 * start (with display times). App provenance is encrypted in the existing Host store; model events and conversation stay
 * solely in Prologue's session ledger.
 */
/** A generation fact from the SDK's new-child observer; no text or extra owner. */
export interface ChildOpeningFact {
  parent_run: string;
  /** Stamp of the original Work grant, retained even after the SDK starts the child. */
  reservation?: string;
  session: ExactRef<"session">;
  run: ExactRef<"run">;
  format: "caller-only-v2";
}

/** One attested opening for a continued child. The exact SDK input and its evidence stay together.
 * A request source never proves personal authorship. */
export interface ChildAttemptOpening {
  reservation?: string;
  kind: "retry" | "continue" | "resume-answer" | "dispatch";
  text: string;
  source?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSubagentRetrySource;
  reason?: string;
  task_spans?: readonly import("../model-dispatch.js").MaterialSpan[];
}

export interface SessionIndex {
  schema: typeof SESSION_INDEX_SCHEMA;
  /** Rooted child sessions may omit this; their frozen intent carries the authorized directory. */
  parent_run?: AgentRunRef;
  ref: ExactRef<"session">;
  title: string;
  owner: PrologueRestoredSession["owner"];
  /** A conversation that went on in a fresh session: the session it began in (its board's key names that one), and those before and after this one. */
  conversation?: string;
  continues?: string;
  continued_by?: string;
  /**
   * The conversation this one branched off, the finished round it branched after (absent: after all of them), and the rounds the runtime
   * carried over with it: those are its history, not rounds this session started.
   */
  forked_from?: { session: string; run?: string; inherited: string[] };
  /** The latest plan those earlier sessions put on the conversation's board: this session numbers its own after it. */
  earlier_plan?: number;
  /** The person asked to approve each next step of this conversation. Absent: rounds go from step to step. */
  step_pause_mode?: "ask_before_next_step";
  /** Exact effect identities from this successor's SDK receipt, including any inherited from earlier sessions. */
  handoff_effects?: string[];
  /** Frozen intent and display times only; streamed output stays in the SDK ledger. */
  attempts: Array<PrologueStartInput["provenance"] & { refused?: { code: string; at: string }; /** The revision of the confirmed plan this round admitted or continued: its cells' ids carry it (prologue-confirmed-plan.ts). */
    plan_revision?: number; /** A wait that ended started this round, not the person. */ by_itself?: true; task: string; subagent_errors?: Record<string, string>; subagent_roots?: PrologueSubagentRoot[]; subagent_roles?: Array<[string, NonNullable<PrologueStartInput["subagents"]>[number]]>; run_id?: string; stop_intent?: "stopped" | "cancelled"; stop_reason?: string; stop_category?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStopCategory; root_ref?: ExactRef<"authorized-root">; timing?: PrologueRunTiming; desktop_target?: string;
    /** The first occurrence owns text; later attempts refer to that immutable input in this same Session. */
    original_input?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInput;
    original_input_ref?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInputRef;
    /** Only this parent attempt owns these exact new-child generation facts. */
    child_openings?: ChildOpeningFact[];
    /** Per-subagent attempt ceilings and retry origins recorded under the parent attempt (BL-051). */
    subagent_budgets?: Record<string, { max_attempts: number }>;
    subagent_retry_tasks?: Record<string, ChildAttemptOpening>;
    /** Exact Run ids admitted through the protected personal continue input; retry source alone is not authorship. */
    subagent_person_continuations?: string[];
    subagent_nodes?: Record<string, string>;
    /** Parent model selection and resolved model frozen at round start so subagent retries inherit the exact chosen model (BL-051). */
    model_selection?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStartRequest["model_selection"];
    frozen_model?: PrologueModelConfiguration;
    /** What the person decided about this round's plan steps (skip, scope, estimate, progress, reconcile; BL-222), by step id. */
    step_facts?: import("./prologue-plan-progress.js").StepFactLog;
    /** The owner's structured refusal, recorded before the runtime converts it to words. */
    tool_refusals?: import("./prologue-stream.js").ToolFailureRecords;
    skill_read_pages?: import("./prologue-skill-reads.js").SkillReadPages;
    /** Trusted applicability facts for this attempt; body-free and never inferred from the model's query. */
    memory_context?: { class_restrictions?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentMemoryClassPolicy; consumer: string; current_scene: string; facts?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory["facts"]; usage?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory["usage"] };
    /** The round's after-write checks, by the SDK's key for each: which checker answered (prologue-write-checks.ts). */
    write_checks?: Record<string, AgentWriteCheckNote> }>;
  /** Host context only, without a second copy of the person's input, credentials or account labels. */
  supplements?: Record<string, SupplementContext>;
  /**
   * Each file this session's rounds wrote, by its path in the round's directory, as the last write left it: its length and SHA-256,
   * and how many writes in a row only appended to it (62-4B-1f living-document reminder). Sizes and digests only, never contents.
   */
  living_documents?: Record<string, { bytes: number; digest: string; appends: number }>;
  rewinds?: PrologueRewindIntent[];
  /** The SDK purge decision, kept before the purge starts so a purge cut short is finished with the same one (prologue-session-purge.ts). */
  purge_preview?: PurgePreview;
  /** Purge decisions for the sub-tasks this conversation opened that keep no index of their own, by session id; they go with it. */
  purge_previews?: Record<string, PurgePreview>;
}

export interface SessionIndexStore {
  save(value: SessionIndex): Promise<void>;
  read(id: string): Promise<SessionIndex | undefined>;
  /** Changes the latest index under the session's own queue. */
  update(id: string, change: (index: SessionIndex) => void): Promise<void>;
  /** Already loaded Host metadata, joined to the SDK event without a second store read. */
  supplement(id: string, identity: string): SupplementContext | undefined;
  /** Synchronous only (a board rule asks in a synchronous step); not loaded → undefined. */
  peek(id: string): Pick<SessionIndex, "ref" | "owner" | "title" | "parent_run"> | undefined;
  /**
   * Every index a project's sessions keep, children with an index of their own included: a deleted project's are purged.
   * An index that cannot be read fails the call, unless it still plainly names another project.
   */
  ownedBy(projectId: string): Promise<SessionIndex[]>;
  /** The session was purged: its index goes too. One already gone is fine. */
  remove(id: string): Promise<void>;
}

/** A round of this session the Host accounts for: one it started, or one carried over when the conversation branched off another. */
export const claimsRun = (index: Pick<SessionIndex, "attempts" | "forked_from">, runId: string) =>
  index.attempts.some(attempt => attempt.run_id === runId) || Boolean(index.forked_from?.inherited.includes(runId));

export const latestPlan = (index: Pick<SessionIndex, "attempts" | "earlier_plan">) =>
  index.attempts.reduce((top, attempt) => Math.max(top, attempt.plan_revision ?? 0), index.earlier_plan ?? 0);

/** Two sessions have one owner: the same project, plugin, installation and person. */
export function sameSessionOwner(a: SessionIndex["owner"], b: SessionIndex["owner"]): boolean {
  return a.project_id === b.project_id && a.plugin_id === b.plugin_id && a.install_id === b.install_id && a.actor_id === b.actor_id;
}

export function createSessionIndexStore(host: NodeHost, appId: string): SessionIndexStore {
  const indexKind = `molis-agent-index-${createHash("sha256").update(appId).digest("hex").slice(0, 24)}`;
  const indexes = new Map<string, { value: SessionIndex; version: number }>();
  const indexUpdates = new Map<string, Promise<void>>();
  const save = async (value: SessionIndex): Promise<void> => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    try {
      const record = await host.storage.commit({ kind: indexKind, id: value.ref.id,
        expectedVersion: indexes.get(value.ref.id)?.version ?? 0, metadata: { schema: SESSION_INDEX_SCHEMA }, secureBody: bytes });
      indexes.set(value.ref.id, { value: structuredClone(value), version: record.version });
    } catch (error) {
      // The local store did not take this write (it was closed under it, or could not complete it): nothing was written, and
      // the caller hears the Host's own word for it rather than the SDK's.
      if ((error as { code?: string }).code === "STORAGE_UNAVAILABLE") throw agentErrors.capability_unavailable("Local storage did not commit the session record", { key: "workbench.prologue.error.session-unsaved" });
      throw error;
    } finally { bytes.fill(0); }
  };
  const read = async (id: string): Promise<SessionIndex | undefined> => {
    const held = indexes.get(id);
    if (held) return structuredClone(held.value);
    const record = await host.storage.get({ kind: indexKind, id });
    if (!record || record.tombstoned) return undefined;
    const bytes = await host.storage.readSecure({ kind: indexKind, id });
    try {
      const value: SessionIndex = JSON.parse(new TextDecoder().decode(bytes));
      if (value.schema !== SESSION_INDEX_SCHEMA || value.ref?.id !== id || value.ref?.kind !== "session"
        || typeof value.title !== "string" || !Array.isArray(value.attempts)
        || ![value.owner?.project_id, value.owner?.plugin_id, value.owner?.install_id].every(v => typeof v === "string" && v.length > 0)) {
        throw new Error("Corrupt session ownership index");
      }
      // A root the runtime authorized is one the Host froze: a round recorded with a root but no frozen folder cannot be trusted.
      if (value.attempts.some(attempt => attempt.root_ref !== undefined && attempt.frozen.directory === undefined)) {
        throw new Error("Session index contains a root without a frozen directory");
      }
      if (value.attempts.some(attempt => attempt.timing !== undefined && !validRunTiming(attempt.timing))) {
        throw new Error("Invalid session display timestamps");
      }
      indexes.set(id, { value, version: record.version });
      return structuredClone(value);
    } finally { bytes.fill(0); }
  };
  // Start and control may overlap at a terminal boundary. Always update the
  // latest index under the same session queue; an old control closure must not
  // replace later attempts with the snapshot it captured when its run started.
  const update = async (id: string, change: (index: SessionIndex) => void): Promise<void> => {
    const previous = indexUpdates.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      const index = await read(id);
      if (!index) throw new Error("Cannot update a missing session index");
      change(index);
      await save(index);
    });
    indexUpdates.set(id, next);
    try { await next; }
    finally { if (indexUpdates.get(id) === next) indexUpdates.delete(id); }
  };
  const peek = (id: string) => {
    const held = indexes.get(id)?.value;
    if (held) return structuredClone({ ref: held.ref, owner: held.owner, title: held.title, ...(held.parent_run ? { parent_run: held.parent_run } : {}) });
    // A sub-task with nothing for the Host to review has no index of its own: it is its parent's, as the parent's
    // attempt recorded when the SDK opened it, and it stays a child (no letters, its parent's owner).
    for (const { value: parent } of indexes.values()) for (const attempt of parent.attempts) {
      const opening = attempt.child_openings?.find(fact => fact.session.id === id);
      if (opening) return structuredClone({ ref: opening.session, owner: parent.owner, title: parent.title, parent_run: { session_id: parent.ref.id, run_id: opening.parent_run } });
    }
    return undefined;
  };
  /** The project an index names, read without the checks `read` makes; undefined when even that cannot be read. */
  const projectNamedBy = async (id: string): Promise<string | undefined> => {
    try {
      const bytes = await host.storage.readSecure({ kind: indexKind, id });
      try {
        const project = (JSON.parse(new TextDecoder().decode(bytes)) as { owner?: { project_id?: unknown } } | null)?.owner?.project_id;
        return typeof project === "string" && project.length > 0 ? project : undefined;
      } finally { bytes.fill(0); }
    } catch { return undefined; }
  };
  // The store has no index by project, so this reads every index page by page: it runs only when a project is deleted.
  const ownedBy = async (projectId: string): Promise<SessionIndex[]> => {
    const owned: SessionIndex[] = [];
    let cursor: string | undefined;
    do {
      const page = await host.storage.list({ kind: indexKind, limit: 100, ...(cursor ? { cursor } : {}) });
      for (const record of page.records) {
        if (record.tombstoned) continue;
        let index: SessionIndex | undefined;
        try { index = await read(record.id); }
        catch (error) {
          // One that still plainly names another project is not this one's; any other might be, and a deletion that went on
          // would leave its conversation behind and say it is cleared.
          const named = await projectNamedBy(record.id);
          if (named !== undefined && named !== projectId) continue;
          throw Object.assign(agentErrors.history_invalid(`Cannot verify project for session record ${record.id}`, { key: "workbench.prologue.error.purge-unreadable" }), { cause: error });
        }
        if (index?.owner.project_id === projectId) owned.push(index);
      }
      cursor = page.cursor;
    } while (cursor);
    return owned;
  };
  const remove = async (id: string): Promise<void> => {
    const record = await host.storage.get({ kind: indexKind, id });
    if (record && !record.tombstoned) await host.storage.remove({ kind: indexKind, id, expectedVersion: record.version });
    if (record) await host.storage.purge({ kind: indexKind, id });
    indexes.delete(id);
  };
  const supplement = (id: string, identity: string) => indexes.get(id)?.value.supplements?.[identity];
  return { save, read, update, peek, supplement, ownedBy, remove };
}

function validRunTiming(value: unknown): value is PrologueRunTiming {
  if (!value || typeof value !== "object") return false;
  const timing = value as PrologueRunTiming;
  const at = (value: unknown) => value === null || typeof value === "string" && Number.isFinite(Date.parse(value));
  const rows = (value: unknown, key: "turn_id" | "call_id") => {
    if (!Array.isArray(value)) return false;
    const ids = new Set<string>();
    return value.every(item => {
      if (!item || typeof item[key] !== "string" || !item[key] || ids.has(item[key]) || !at(item.at)) return false;
      ids.add(item[key]); return true;
    });
  };
  return at(timing.ended_at) && rows(timing.turns, "turn_id") && rows(timing.activity, "call_id");
}
