import type { SupplementContext } from "../material-instructions.js";
import { isIsoTimestamp, sha256Json, errorCode, createKeyedQueue } from "@molis-ai/molis-work-plugin-sdk";
import { createHash, randomUUID } from "node:crypto";
import type { ExactRef, PurgePreview, ModelEvent, SessionOpeningReader } from "@prologue/sdk";
import type { AgentHandedBack, AgentHandout, AgentHandoutPending, AgentHandoutsPort } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueModelConfiguration, PrologueRestoredSession, PrologueRunTiming, PrologueStartInput } from "./prologue.js";
import type { PrologueRewindIntent } from "./prologue-checkpoints.js";
import type { NodeHost } from "./prologue-node-kit.js";
import { agentErrors } from "../errors.js";
import type { ToldOpening } from "../rounds/going-on.js";
import type { PrologueEvent } from "./prologue-stream.js";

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
  /** As it was made with, or as its latest round that said so did (`session_title`). Empty while its plugin has no name for it. */
  title: string;
  owner: PrologueRestoredSession["owner"];
  /** What its plugin's page knows it by, as it was made with or as its latest round that said so did (`session_item`). */
  item_id?: string;
  /** A conversation that went on in a fresh session: the session it began in (its board's key names that one), and those before and after this one. */
  conversation?: string;
  continues?: string;
  continued_by?: string;
  /**
   * The conversation this one branched off, the finished round it branched after (absent: after all of them), and the rounds the runtime
   * carried over with it: those are its history, not rounds this session started.
   */
  forked_from?: { session: string; run?: string; inherited: string[]; /** What those rounds were told as they opened. */ told?: ToldOpening[] };
  /** What that conversation, or the one whose AI asked for the work this was opened for, answered to then, by the ids of `AgentHandoutsPort.answersTo`: what was chosen for it holds here until this one is chosen for. */
  branch_of?: string[];
  /** It is made only for another AI to look over the work of this conversation (115-8): it is listed nowhere, and goes with that one. */
  looks_over?: string;
  /** The latest plan those earlier sessions put on the conversation's board: this session numbers its own after it. */
  earlier_plan?: number;
  /** What the person typed for the round they queued last here, as the Host heard it. */
  queued_words?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInputDraft;
  /** The person asked to approve each next step of this conversation. Absent: rounds go from step to step. */
  step_pause_mode?: "ask_before_next_step";
  /** How the commands of its rounds stand with what they have changed (checks/work-standing.ts). */
  work?: import("../checks/work-standing.js").KeptWork;
  /** How many rounds it had when the person's hooks for a conversation's end last ran: they run again only after another. */
  checks_ended?: number;
  /** The person turned the network off for this conversation (115-2). Absent: only the project's switch says. Its sub-tasks, the parts it handed out and its branches follow it: what a part has of its own here says nothing, unless another plugin took it: that one has a page to turn it off on, and is off by its own once a conversation it came from is deleted while off. */
  network_off?: true;
  /** The sub-tasks the person stopped while no round was at work here, each by the attempt they stopped (`AgentSubagentsCapability.stoppedByPerson`). */
  stopped_subtasks?: { subagent: string; key: string; run: string }[];
  /** What compacting this session between its rounds came to (prologue-compact-session.ts). */
  compactions?: import("@molis-ai/molis-work-contracts/services/agent-conversations").AgentConversationCompactions;
  /** What the person said of the writes in this conversation's tree nobody knew the outcome of, by effect. */
  settled_writes?: Record<string, import("./prologue-unknown-writes.js").SettledWrite>;
  heard_answers?: import("./prologue-questions.js").HeardAnswers;
  /** Exact effect identities from this successor's SDK receipt, including any inherited from earlier sessions. */
  handoff_effects?: string[];
  /** Frozen intent and display times only; streamed output stays in the SDK ledger. */
  attempts: Array<PrologueStartInput["provenance"] & { refused?: { code: string; at: string }; /** The revision of the confirmed plan this round admitted or continued: its cells' ids carry it (prologue-confirmed-plan.ts). */
    plan_revision?: number; /** The Host started this round because a wait was over, not the person; one they queued is theirs. */ by_itself?: true; /** The Host started this round only to tell the person something: nobody asked for it, and the session did not go on in it. */ telling?: true; /** What was still open of the conversation as this round began (`AgentRoundOrigin`). */ goes_on_from?: import("@molis-ai/molis-work-contracts/services/agent-collaboration").AgentRoundOrigin; /** When somebody gave up something the conversation waited for, with this its latest round (`cancel-wait`): that it ends so is their doing. */ given_up?: string; /** A wait that was over and this round's to take up, given up with the round as it was stopped, and the questions of its helpers that were open then: nothing goes on for those, and once the round has let go of it the step waits anew for what is still out (`waitAnew`). */ let_go?: { wait_id: string; asked: string[] }; /** The round was given the side panel (`roundPanel`). */ side_panel?: true; /** The pick of a role its start was made with at hand (`picked`). */ saw_pick?: string; task: string; subagent_errors?: Record<string, string>; subagent_roles?: Array<[string, NonNullable<PrologueStartInput["subagents"]>[number]]>; run_id?: string; stop_intent?: "stopped" | "cancelled"; stop_reason?: string; stop_category?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentStopCategory; root_ref?: ExactRef<"authorized-root">; timing?: PrologueRunTiming; desktop_target?: string;
    /** The first occurrence owns text; later attempts refer to that immutable input in this same Session. */
    original_input?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInput;
    original_input_ref?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentOriginalInputRef;
    /** What the work had come to before this round, as far as it bears on the commands of this one, each by its mark (checks/work-standing.ts). */
    work_before?: import("@molis-ai/molis-work-contracts/services/agent-host").WorkBefore;
    /** What another AI found as it looked over the piece of work this round ended (checks/second-look.ts). */
    second_look?: import("../checks/second-look.js").KeptLook;
    /** What the language server last found in the files this round wrote: what it left standing is its work's own, also for the next round. Stays on this device. */
    looked_at?: import("../checks/landed-look.js").LookedAt;
    /** This round is a sub-task's and the person themselves stopped it. */
    stopped_by_person?: true;
    /** When a sub-task's attempt ended, which may be past the end of the round that sent it off. */
    ended_at?: string;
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
    /** The model the person last switched this round to, with its provider. */
    switched_to?: { provider_id: string; model_id: string };
    /** What the person decided about this round's plan steps (skip, scope, estimate, progress, reconcile; BL-222), by step id. */
    step_facts?: import("./prologue-plan-progress.js").StepFactLog;
    /** The owner's structured refusal, recorded before the runtime converts it to words. */
    tool_refusals?: import("./prologue-stream-helpers.js").ToolFailureRecords;
    skill_read_pages?: import("./prologue-action-tools.js").SkillReadPages;
    /** What people call each capability this round used, as it was called then. */
    capability_words?: import("./prologue-stream-helpers.js").CapabilityWords;
    step_subjects?: import("./prologue-stream-helpers.js").StepSubjects;
    step_looks?: import("./prologue-stream-helpers.js").StepLooks;
    /** Memories whose words a look-up of the round answered with itself, by id and version. */
    memories_answered?: { memory_id: string; version: number }[];
    /** Trusted applicability facts for this attempt; body-free and never inferred from the model's query. */
    memory_context?: { spaces: string[]; carried?: string[]; /** `AgentRecalledMemory.skipped`. */ skipped?: string[]; character_id?: string; consumer: string; for_plugin?: string; current_scene: string; facts?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory["facts"]; usage?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRecalledMemory["usage"] };
    /** Why it had no browser, where the person can change that (`AgentRunView.no_browser`). */
    no_browser?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentNoBrowser;
    /** What the round took of a page for the person (prologue-pictures.ts). */
    pictures?: import("./prologue-pictures.js").KeptPicture[];
    /** What the person's checks came to in this round (prologue-checks.ts). */
    checks?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentRoundChecks;
    /** The texts stored as this round opened, by the name each has in the conversation (`prologue-openings.ts`). References only. */
    told?: ToldOpening[];
    /** Pending IDs of child information questions delivered to this attempt in its opening materials. */
    delivered_questions?: string[] }>;
  /** Host context only, without credentials, account labels or a second copy of what the person sent; `relayed` is what a page wrote for them. */
  supplements?: Record<string, SupplementContext>;
  /**
   * Each file this session's rounds wrote, by its path in the round's directory, as the last write left it: its length and SHA-256,
   * and how many writes in a row only appended to it (62-4B-1f living-document reminder). Sizes and digests only, never contents.
   */
  living_documents?: Record<string, { bytes: number; digest: string; appends: number }>;
  rewinds?: PrologueRewindIntent[];
  /** How its next round starts, where its latest one does not say (`AgentSessionNext`). */
  next?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentSessionNext;
  /** The role the person last picked for it. */
  picked?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentChosenNow & { id: string };
  /** What counts as done for the work it was opened for: told to its rounds, but not to one the person opens in their own words. */
  done_when?: string;
  /** What this conversation was handed itself, and by whom, when a plugin's Agent handed it out (dispatch/). */
  handed_from?: import("@molis-ai/molis-work-contracts/services/agent-collaboration").AgentHandedFrom;
  /** What this conversation handed to others, each a step of its board (dispatch/). */
  handed_out?: AgentHandout[];
  /** What came back from them, or was asked by them, as its rounds were told it, oldest first. */
  handed_back?: AgentHandedBack[];
  /** The SDK purge decision, kept before the purge starts so a purge cut short is finished with the same one (prologue-session-purge.ts). */
  purge_preview?: PurgePreview;
  /** Purge decisions for the sub-tasks this conversation opened that keep no index of their own, by session id; they go with it. */
  purge_previews?: Record<string, PurgePreview>;
}

export interface SessionIndexStore {
  save(value: SessionIndex): Promise<void>;
  read(id: string): Promise<SessionIndex | undefined>;
  /** Changes the latest index under the session's own queue. */
  update(id: string, change: (index: SessionIndex) => void | Promise<void>): Promise<void>;
  /** Already loaded Host metadata, joined to the SDK event without a second store read. */
  supplement(id: string, identity: string): SupplementContext | undefined;
  /** Synchronous only (a board rule asks in a synchronous step); not loaded → undefined. */
  peek(id: string): Pick<SessionIndex, "ref" | "owner" | "title" | "parent_run" | "handed_from" | "looks_over" | "conversation" | "branch_of" | "network_off" | "compactions"> | undefined;
  /**
   * Every index a project's sessions keep, children with an index of their own included: a deleted project's are purged.
   * An index that cannot be read fails the call, unless it still plainly names another project.
   */
  ownedBy(projectId: string): Promise<SessionIndex[]>;
  /** Independent conversations that took work from this board, including work no longer on it. */
  takenFrom(board: string): Promise<string[]>;
  /**
   * Every index of one owner's, newest change first. Whose each record is stands beside its sealed body, so another owner's is never opened. One
   * of the owner's that cannot be read is named with why; `damaged`: records too broken to say whose they are.
   */
  listOf(owners: readonly SessionIndex["owner"][]): Promise<{ found: Array<{ id: string; owner: SessionIndex["owner"]; changed_at: string } & ({ index: SessionIndex } | { unreadable: unknown })>; damaged: number }>;
  /** The session was purged: its index goes too. One already gone is fine. */
  remove(id: string): Promise<void>;
  /** All of it but what only the boards know: which board is whose. */
  readonly handouts: Omit<AgentHandoutsPort, "session" | "conversationOf" | "answersTo" | "parents" | "taken" | "outside"> & { session(id: string): Omit<import("@molis-ai/molis-work-contracts/services/agent-collaboration").AgentHandoutSession, "board"> | undefined };
}

/** A round of this session the Host accounts for: one it started, or one carried over when the conversation branched off another. */
export const claimsRun = (index: Pick<SessionIndex, "attempts" | "forked_from">, runId: string) =>
  index.attempts.some(attempt => attempt.run_id === runId) || Boolean(index.forked_from?.inherited.includes(runId));

/**
 * A session put away, or taken up again, while it was being read refuses that reading, though it can be read before and after: it is read once
 * more, as it stands then. One that takes no reading at all refuses again.
 */
export const readAsItStands = <T>(read: () => Promise<T>): Promise<T> =>
  read().catch((error: { code?: string }) => { if (error.code !== "SESSION_NOT_ACTIVE") throw error; return read(); });

/** What the cells of a conversation's confirmed plan are named under on its board: `plan-<revision>.<step>`. */
export const planPrefix = (revision: number) => `plan-${revision}`;

/** The plan a cell of the board belongs to, by that name; `undefined` for a step no confirmed plan put there. */
export const planOfCell = (id: string) => /^(plan-\d+)\./u.exec(id)?.[1];

export const latestPlan = (index: Pick<SessionIndex, "attempts" | "earlier_plan">) =>
  index.attempts.reduce((top, attempt) => Math.max(top, attempt.plan_revision ?? 0), index.earlier_plan ?? 0);

/** Whose a record is, as its open half says it: compared, never read back. */
const ownerMark = ({ project_id, plugin_id, install_id, actor_id }: SessionIndex["owner"]): string =>
  sha256Json([project_id, plugin_id, install_id, actor_id]).slice(0, 32);

// Match without opening the histories of other conversations. The relationship itself stays in the sealed index.
const boardMark = (board: string) => createHash("sha256").update(board).digest("hex");

/** Two sessions have one owner: the same project, plugin, installation and person. */
export function sameSessionOwner(a: SessionIndex["owner"], b: SessionIndex["owner"]): boolean {
  return a.project_id === b.project_id && a.plugin_id === b.plugin_id && a.install_id === b.install_id && a.actor_id === b.actor_id;
}

export function createSessionIndexStore(host: NodeHost, appId: string): SessionIndexStore {
  const indexKind = `molis-agent-index-${createHash("sha256").update(appId).digest("hex").slice(0, 24)}`;
  const indexes = new Map<string, { value: SessionIndex; version: number }>();
  const indexUpdates = createKeyedQueue();
  const save = async (value: SessionIndex): Promise<void> => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    try {
      const record = await host.storage.commit({ kind: indexKind, id: value.ref.id,
        expectedVersion: indexes.get(value.ref.id)?.version ?? 0, secureBody: bytes,
        metadata: { schema: SESSION_INDEX_SCHEMA, owner: ownerMark(value.owner),
          ...(value.handed_from?.taken_as ? { taken_from: boardMark(value.handed_from.board) } : {}) } });
      indexes.set(value.ref.id, { value: structuredClone(value), version: record.version });
    } catch (error) {
      // The local store did not take this write (it was closed under it, or could not complete it): nothing was written, and
      // the caller hears the Host's own word for it rather than the SDK's.
      if (errorCode(error) === "STORAGE_UNAVAILABLE") throw agentErrors.capability_unavailable("Local storage did not commit the session record", { key: "workbench.prologue.error.session-unsaved" });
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
  const update = (id: string, change: (index: SessionIndex) => void | Promise<void>): Promise<void> => indexUpdates.run(id, async () => {
    const index = await read(id);
    if (!index) throw new Error("Cannot update a missing session index");
    await change(index);
    await save(index);
  });
  const peek = (id: string) => {
    const held = indexes.get(id)?.value;
    if (held) return structuredClone({ ref: held.ref, owner: held.owner, title: held.title, ...(held.parent_run ? { parent_run: held.parent_run } : {}), ...(held.handed_from ? { handed_from: held.handed_from } : {}), ...(held.looks_over ? { looks_over: held.looks_over } : {}),
      ...(held.conversation ? { conversation: held.conversation } : {}), ...(held.branch_of ? { branch_of: held.branch_of } : {}), ...(held.network_off ? { network_off: true as const } : {}), ...(held.compactions ? { compactions: held.compactions } : {}) });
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
  const takenFrom = async (board: string): Promise<string[]> => {
    const mark = boardMark(board), ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await host.storage.list({ kind: indexKind, limit: 100, ...(cursor ? { cursor } : {}) });
      for (const row of page.records) if (!row.tombstoned && row.metadata.taken_from === mark) ids.push(row.id);
      cursor = page.cursor;
    } while (cursor);
    return ids;
  };
  const listOf: SessionIndexStore["listOf"] = async owners => {
    const marks = new Map(owners.map(owner => [ownerMark(owner), owner])), rows: Array<{ id: string; owner: SessionIndex["owner"]; at: number }> = [];
    let cursor: string | undefined, damaged = 0;
    do {
      const page = await host.storage.list({ kind: indexKind, limit: 100, ...(cursor ? { cursor } : {}) });
      damaged += page.damaged?.length ?? 0;
      for (const record of page.records) {
        const owner = marks.get(String(record.metadata.owner));
        if (owner && !record.tombstoned) rows.push({ id: record.id, owner, at: record.updatedAtMs });
      }
      cursor = page.cursor;
    } while (cursor);
    const found = await Promise.all(rows.sort((a, b) => b.at - a.at).map(async ({ id, owner, at }) => {
      const row = { id, owner, changed_at: new Date(at).toISOString() };
      try {
        const index = await read(id);
        // Gone since it was listed.
        return index ? [{ ...row, index }] : [];
      } catch (unreadable) { return [{ ...row, unreadable }]; }
    }));
    return { found: found.flat(), damaged };
  };
  const remove = async (id: string): Promise<void> => {
    const record = await host.storage.get({ kind: indexKind, id });
    if (record && !record.tombstoned) await host.storage.remove({ kind: indexKind, id, expectedVersion: record.version });
    if (record) await host.storage.purge({ kind: indexKind, id });
    indexes.delete(id);
  };
  const supplement = (id: string, identity: string) => indexes.get(id)?.value.supplements?.[identity];
  const handouts: SessionIndexStore["handouts"] = {
    async load(id) { await read(id); },
    of: id => structuredClone(indexes.get(id)?.value.handed_out ?? []),
    write: (id, part, change, check) => update(id, saved => {
      const held = saved.handed_out ?? [], at = held.findIndex(one => one.part_id === part), next = change(at < 0 ? undefined : held[at]);
      check?.();
      saved.handed_out = at < 0 ? [...held, ...(next ? [next] : [])] : held.flatMap((one, index) => index !== at ? [one] : next ? [next] : []);
    }),
    pending: () => [...indexes].flatMap(([session_id, { value }]) => (value.handed_out ?? []).flatMap(one =>
      one.pending ? [{ session_id, handout: structuredClone(one) as AgentHandout & { pending: AgentHandoutPending } }] : [])),
    told: id => structuredClone(indexes.get(id)?.value.handed_back ?? []),
    async tell(id, back) {
      if (back.delivered.length || back.unread.length) await update(id, saved => { (saved.handed_back ??= []).push(structuredClone(back)); });
    },
    session(id) {
      const held = indexes.get(id)?.value;
      if (!held) return undefined;
      const written = (attempt: SessionIndex["attempts"][number]) => attempt.original_input
        ?? held.attempts.find(one => one.original_input?.ref.input_id === (attempt.original_input_ref?.input_id ?? ""))?.original_input;
      return structuredClone({ title: held.title, owner: held.owner, ...(held.handed_from ? { handed_from: held.handed_from } : {}), ...(held.next ? { next: held.next } : {}), ...(held.picked ? { picked: held.picked } : {}), ...(held.done_when === undefined ? {} : { done_when: held.done_when }), ...(held.item_id === undefined ? {} : { item_id: held.item_id }),
        rounds: held.attempts.flatMap(attempt => {
          const given = written(attempt);
          return attempt.refused || !attempt.run_id ? [] : [{ run_id: attempt.run_id, role_id: attempt.frozen.role_id, ...(attempt.by_itself ? { by_itself: true as const } : {}), ...(attempt.goes_on_from ? { goes_on_from: attempt.goes_on_from } : {}), ...(attempt.given_up ? { given_up: attempt.given_up } : {}), ...(attempt.saw_pick ? { saw_pick: attempt.saw_pick } : {}), ...(attempt.pieces_of_work ? { pieces_of_work: attempt.pieces_of_work } : {}), ...(given ? { given: { text: given.text, person: given.written_by === "person" } } : {}) }];
        }) });
    },
    adopt: (id, from) => update(id, saved => { saved.handed_from = structuredClone(from); }),
    expect: (id, next) => update(id, saved => { saved.next = structuredClone(next); }),
    pick: (id, chosen) => update(id, saved => { saved.picked = { ...structuredClone(chosen), id: randomUUID() }; }),
  };
  return { save, read, update, peek, supplement, ownedBy, takenFrom, listOf, remove, handouts };
}

export function validRunTiming(value: unknown): value is PrologueRunTiming {
  if (!value || typeof value !== "object") return false;
  const timing = value as PrologueRunTiming;
  const at = (value: unknown) => value === null || isIsoTimestamp(value);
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

/** The Host has already rendered the full submitted task. Its SDK slot may instead contain the registered
 * range-reader instruction. Suppress that one caller slot in the opening prefix, keeping injections, steering,
 * carried inputs, peer notices and subsequent messages even when they have exactly the same text. */
export function submittedOpening(opening: string) {
  let pending = Boolean(opening);
  return (event: PrologueEvent) => {
    if (!pending) return false;
    if (event.type !== "prompt") { pending = false; return false; }
    if (event.role !== "user" || event.text !== opening || event.source !== undefined || event.steerId !== undefined
      || event.carried !== undefined || event.injection !== undefined) return false;
    pending = false;
    return true;
  };
}

/** Only the caller-only creator contract makes this raw prefix an attestation; callers must first prove that generation. */
export function canonicalCallerOpening(events: readonly ModelEvent[]): string | undefined {
  const callers: string[] = [];
  for (const event of events) {
    if (event.type !== "prompt") break;
    if (event.role === "user" && event.source === undefined && event.steerId === undefined && event.carried === undefined) callers.push(event.text);
  }
  return callers.length === 1 && callers[0]!.trim() ? callers[0] : undefined;
}

const sameRef = (left: ExactRef<string> | null | undefined, right: ExactRef<string>) => !!left && left.kind === right.kind && left.id === right.id && left.revision === right.revision;

/** Optional authorship evidence cannot outlive the unique accepted parent attempt that wrote it. */
export function personalContinuationOpenings(attempts: SessionIndex["attempts"]): Record<string, string> | undefined {
  if (attempts.length !== 1 || attempts[0]!.refused) return undefined;
  const attempt = attempts[0]!, ids = attempt.subagent_person_continuations;
  if (!Array.isArray(ids) || ids.some(id => typeof id !== "string" || !id) || new Set(ids).size !== ids.length) return undefined;
  return Object.fromEntries(ids.flatMap(id => {
    const opening = attempt.subagent_retry_tasks?.[id];
    return opening?.kind === "continue" && typeof opening.text === "string" && opening.text.trim() ? [[id, opening.text]] : [];
  }));
}

/** Whether the parent's persisted fact proves this child attempt was opened with its caller-only task, so `canonicalCallerOpening` may show as the task. */
export function childGeneration(facts: unknown, parentRun: string, session: ExactRef<"session">, run: ExactRef<"run">): boolean {
  // This optional persisted proof cannot make the original raw history unreadable.
  if (!Array.isArray(facts) || !facts.every((fact: Partial<ChildOpeningFact> | null) => fact && typeof fact === "object"
    && typeof fact.parent_run === "string" && fact.format === "caller-only-v2"
    && fact.session?.kind === "session" && typeof fact.session.id === "string" && Number.isInteger(fact.session.revision) && fact.session.revision > 0
    && fact.run?.kind === "run" && typeof fact.run.id === "string" && Number.isInteger(fact.run.revision) && fact.run.revision > 0)) return false;
  const matching = facts.filter(fact => fact.parent_run === parentRun && sameRef(fact.session, session) && sameRef(fact.run, run));
  return matching.length === 1 && matching[0]!.format === "caller-only-v2";
}

/**
 * The session whose start record a round of this one has: its own, or for a round carried over when the conversation branched off,
 * the conversation it came from (and so on up), only while they have the same owner.
 */
export async function startedIn(saved: SessionIndex, store: SessionIndexStore, runId: string): Promise<SessionIndex | undefined> {
  const seen = new Set<string>();
  let at: SessionIndex | undefined = saved;
  while (at && !at.attempts.some(attempt => attempt.run_id === runId)) {
    const from: SessionIndex["forked_from"] = at.forked_from;
    if (!from?.inherited.includes(runId) || seen.has(from.session)) return undefined;
    seen.add(at.ref.id);
    const parent = await store.read(from.session);
    at = parent && sameSessionOwner(parent.owner, saved.owner) ? parent : undefined;
  }
  return at;
}

/** Freeze this Session's accepted caller intents. Raw reading remains independent from model-history attribution. */
export function sessionOpeningReader(index: SessionIndex, store: SessionIndexStore,
  bindTask: (attempt: SessionIndex["attempts"][number]) => boolean): SessionOpeningReader {
  const saved = structuredClone(index);
  return async ({ sessionRef, runRef }) => {
    if (!sameRef(sessionRef, saved.ref) || runRef.kind !== "run" || runRef.revision !== 1) return { status: "unavailable" };
    const started = await startedIn(saved, store, runRef.id);
    if (!started) return { status: "unavailable" };
    const matches = started.attempts.filter(attempt => attempt.run_id === runRef.id);
    if (matches.length !== 1) return { status: "unavailable" };
    const attempt = matches[0]!;
    if (attempt.refused || typeof attempt.task !== "string" || !attempt.task.trim()) return { status: "unavailable" };
    if (saved.parent_run && saved.attempts[0] === attempt) {
      // Old child task was filled from an untyped prompt; only its original parent's new-creation fact can attest it.
      const parent = await store.read(saved.parent_run.session_id);
      const parents = parent?.attempts.filter(item => item.run_id === saved.parent_run!.run_id) ?? [];
      if (!parent || parents.length !== 1 || parents[0]!.refused
        || ["project_id", "plugin_id", "install_id", "actor_id"].some(key => parent.owner[key as keyof typeof parent.owner] !== saved.owner[key as keyof typeof saved.owner])
        || !childGeneration(parents[0]!.child_openings ?? [], saved.parent_run.run_id, sessionRef, runRef)) return { status: "unavailable" };
    }
    // Only now may this exact attempt contribute a task or its original prompt-use spans. The SDK verifies
    // the recorded opening against its own ledger. Re-rendering it from a current template would lose attribution.
    if (!bindTask(attempt)) return { status: "unavailable" };
    return { status: "original", user: [attempt.paged_task?.opening ?? attempt.task] };
  };
}

/** A sub-task's attempt came to its end now. Not kept, its work is taken to be no later than its beginning. */
export function attemptEnded(index: Pick<SessionIndexStore, "update">, { session_id, run_id }: AgentRunRef): void {
  const ended_at = new Date().toISOString();
  void index.update(session_id, saved => { const attempt = saved.attempts.find(one => one.run_id === run_id); if (attempt) attempt.ended_at = ended_at; }).catch(() => undefined);
}
