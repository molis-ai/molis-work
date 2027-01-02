import type { AgentChosenTaker, AgentReviewWords } from "@molis-ai/molis-work-contracts/services/agent-host";
import { type SavedFailure, assistantErrors } from "./assistant-errors.js";
import { finishCursorPage, pageSize, type PageRequest, type Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { pageCursor, sqliteTableExists, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { workPartition, workReference } from "./assistant-service-shared.js";
import { type ChangeUndo, dropUndo, dropUndos, readUndos, undosTold, writeUndo } from "./change-undos.js";
import { createPermissionService, memoryPermissionDatabase, type LocalPermissionService } from "@molis-ai/molis-work-service-permissions";
import { DispatchSlots } from "@molis-ai/molis-work-service-agent-host";
import { AssistantSettingRecords } from "./assistant-setting-records.js";
import { AssistantActionPolicies, AssistantPermissionTransitions, AssistantRequests, createObservedWorkStates, type ObservedWorkStates } from "./assistant-requests.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID, type ActionCallContext, type ActionResultPresentation, type DeclaredChangeView, type EffectClass, type ExactActionReference, type WorkExecutorTelling } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantThreadRound } from "./assistant-threads.js";
import { randomUUID } from "node:crypto";
import { type ChangeWaitRecords, createChangeWaitRecords } from "./assistant-change-waits.js";
import { createWaitCheckRecords, type WaitCheckRecords } from "./assistant-wait-rights.js";
import { createFollowUpRecords, type FollowUpRecords } from "./assistant-followups.js";
import { applySqliteBaseline, homeTransaction, type openHomeBlockDatabase, type PartitionLibrary, type SqliteBaseline } from "@molis-ai/molis-work-storage";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { AssistantRelations, type OpenRelationsLedger } from "./assistant-relations.js";
import { createAssistantSearch, type AssistantSearchIndex } from "./assistant-search.js";
import { ProactiveGate } from "./assistant-proactive.js";
import { AssistantUsageLedger } from "./assistant-usage-ledger.js";
import { dropWorks } from "./assistant-work-rows.js";
import type { AssistantCardChoice, AssistantWorkCard, AssistantRoundResult, AssistantCharacter, AssistantContextSnapshot, AssistantHandoffFact, AssistantHandoffPreview, AssistantHeldDraft, AssistantUnsettledChange, AssistantExecutor, AssistantMaterial, AssistantSurfaceRef, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryConversationState } from "@molis-ai/molis-work-service-memory";
import { CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { PartitionId } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { eachListener, repeatingFailure, outsideCaller, insertedText } from "@molis-ai/molis-work-host-base";
import { attentionChanged } from "@molis-ai/molis-work-service-attention";
import { type NoticeChannel, type NoticeSource, PersonNotices } from "@molis-ai/molis-work-service-notifications";
import type { TextOwner } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { InteractionValues } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { isDeepStrictEqual } from "node:util";

/** The Home SQLite handle, as the storage package opens it (the App boundary does not import `node:sqlite`). */
type DatabaseSync = ReturnType<typeof openHomeBlockDatabase>;

export const ASSISTANT_STORE_NAME = "home";

type HandoffCheck = { effect_id: string; title: string };

/** A work as stored: the public record plus the project reference its actions and sessions are bound to. */
export interface StoredWork extends Omit<AssistantWork, "state" | "pending_control" | "delegated_by"> {
  handoff?: { source: string; session_id: string; key: string; facts: AssistantHandoffFact[]; checks: HandoffCheck[] };
  /** Preserve the original positions of optional facts and the titles of operations until Work records the SDK handoff. */
  handoff_preview?: { preview: AssistantHandoffPreview; checks: HandoffCheck[] };
  actor_id: string;
  thread_round?: AssistantThreadRound;
  /** Set only at Host creation. While waiting for the first round's receipts, keep its captions and dedupe keys, never its materials. */
  report?: { pending?: import("./assistant-task-reports.js").ReportNotice[] };
  /** The Assistant looked the project over in it with nobody asking (`assistant-proactive.ts`). It is in no list and no search and nothing is told of it; once the person speaks there it is a conversation like any other. */
  look?: { look_id: string };
  /** The plugin whose time opened this conversation (`assistant.scheduled.run`): only that plugin may ask how it went. */
  scheduled_by?: string;
  /** Whom the person chose, as they set that time, to do what has to be changed (`AgentDelegation.chosen`). It holds while nobody has gone on there. */
  scheduled_to?: AgentChosenTaker;
  /** Its round hands in with a command of that plugin, which is given what comes of it only while nothing of this was taken back: the permissions it had, and the projects ticked for the personal space. */
  hands_in?: { readonly permissions: readonly string[]; readonly ticks: readonly string[]; /** Personal-space `space:*` denies present when the round began, so newly unticked projects fail `stillReadsBy` after restart. */ readonly denies?: readonly string[]; /** What each of `opened_with.plugins` read by of these. */ readonly shared?: readonly string[]; /** The plugin was turned off meanwhile, or another it is for was: what comes of it is not theirs any more, also once it is on again. */ readonly over?: true };
  /** That plugin's own kinds for how what it asked for ends: the first round, and those the Host goes on with from it. What the person starts there afterwards is told as in any conversation. */
  told_as?: Pick<NoticeSource, "plugin_id" | "install_id"> & Readonly<Record<"done" | "stuck", NoticeChannel>> & { /** What of the plugin's own a press on it opens, instead of this conversation. */ readonly open?: { readonly id: string; readonly title: string } };
  /** What the plugin that had this done tells the person of it itself (`services.agents.start`), until they go on there. */
  caller_tells?: readonly WorkExecutorTelling[];
  /** The plugin that had it done (`services.agents.start`), or had the work done that handed this part out: what it answers for that goes there. */
  handed_by?: string;
  /** The plugin that opened this conversation, or the one this is a part of, whoever speaks there later: what is kept from it is not read here. */
  opened_by?: string;
  /** The other plugins that are given what comes of it, and the permissions nothing is read by here (`assistant.scheduled.run`): as lasting as `opened_by`. */
  opened_with?: { readonly plugins?: readonly string[]; readonly without?: readonly string[] };
  /**
   * The round of arranging this conversation was opened for (118-2), where an arranging entry opened it: the space its arranging tools work
   * on, which a new project's is not the conversation's own. A link and nothing more: the conversation is an ordinary one in every other way.
   */
  arrangement?: { id: string };
  /** Whose piece of work it is, as the plugin's call said it (`ActionCallContext.pieces_of_work`): what this conversation changes for it was changed for that work. */
  handed_for?: ActionCallContext["pieces_of_work"];
  /** What its rounds may do at most while it goes on by itself (`assistant-given.ts`): from the round it went on in from something that appeared or changed until the person speaks here. A part has it from whoever handed it out. */
  limited_to?: readonly string[];
  /** The Host binds executable works to the destination partition when it creates them. */
  project_ref: LocalHostProjectReference;
  /** The person named this work themselves: an automatic title never replaces theirs. */
  renamed?: true;
  /** Its title is still the words it was asked with, until the text model or the person names it: the conversation's own, so no plugin is given them. */
  title_is_words?: true;
  /**
   * Set when the automatic title is a model answer kept although it is not all it was asked to be (decision 70): no structured `title`
   * field came back (`structure_invalid`), or the reply was cut off. Cleared when the person renames the work. Never shown as the title.
   */
  title_kept?: "structure_invalid" | "truncated" | "cancelled";
  /**
   * The person means to go on with it after a round is over, so it stays on their line until it is finished. The text model reads that from their
   * first message; what they or their Assistant said since (`assistant.conversation.finish`) stands before it. Absent: nobody said.
   */
  goes_on?: boolean;
  /** When somebody said it is finished: it is among what was just done then, however long ago its last round was. */
  finished_at?: string;
  /** The work's own task graph (its rounds and the parts it hands out stand on it), from its first round on. */
  taskboard_id?: string;
  /**
   * On a delegated work: the step it was handed out as on its delegating work's graph, that work's title when it asked,
   * what it was asked to deliver, and when the person took it back. Which work asked and its follow-ups are on the graph; under which
   * permissions it was handed out, and input that waits for its turn, are in that work's own record of its hand-outs.
   */
  /** `requirements`: how many item-by-item requirements were hung on it when it was handed over (`modules/acceptance` keeps them). `taken`: it went to that plugin, as that role of the plugin's. */
  delegated_by?: { taskboard_id: string; node_id: string; title: string; acceptance: string; taken_back_at?: string; requirements?: number; taken?: { plugin_id: string; role: { id: string; character_id: string } }; origin_character?: { character_id: string; title: string } };
  /** Half-written answers to the questions its rounds wait on, by pending id, as the question card's fields hold them. Never shown as the work. */
  question_drafts?: Record<string, Record<string, unknown>>;
  /** In a team space: what the box held before the person typed `draft`, and the latest view baseline so remounts preserve it. */
  draft_base?: string;
  draft_view_base?: string;
  /** Whole messages newer words displaced from `draft`, with optional team recovery `base`. */
  held_drafts?: Array<AssistantHeldDraft & { base?: string }>;
  /** The person's explicit choice to hold automatic continuation; the SDK still owns the actual wait. */
  continuation_hold?: "input" | "paused" | "stopped";
  /** 「每步先问我」 turned on before the work had a conversation: its next round puts it on that one, which keeps it from then on (`step_pause_mode`). */
  ask_each_step?: true;
  /** 「完成条件」 written before the work had a conversation: its next round puts it on that one, which keeps it from then on. */
  done_when?: string;
  /** 无痕 (116-3) of a work with no conversation of its own to keep it on: not started yet, or carried in a plugin's. */
  remembering?: MemoryConversationState;
  /** Work items created by this conversation via `assistant.work-item.join`, until undone. */
  created_work_items?: string[];
}

/** Preserve the original action separately from both its display label and the command that undoes it. */
/** `failure` is the words the person reads; `failure_code` what the next round is told. */
type StoredUnsettled = AssistantUnsettledChange & { action: ExactActionReference; failure?: SavedFailure; failure_code?: string };

export interface StoredRound {
  submission_id?: string;
  folder?: import("@molis-ai/molis-work-contracts/services/assistant").AssistantFolder;
  /** The folder it should have worked in and could not use then: what goes on from here tries it again. */
  no_folder?: { default: true } | { default?: undefined; workspace_id: string; name: string };
  /** Graph node IDs of the endings included when this round started. Providers may reuse the same job ID. */
  delivered_jobs?: string[];
  /** What it had waited for and was told is here. */
  arrived?: import("./assistant-change-waits.js").StoredArrival[];
  /** A card can be revised after an earlier outcome. A sub-task can be taken back only once. */
  delivered_cards?: Pick<StoredCard, "card_id" | "revision">[];
  delivered_takebacks?: string[];
  run_id: string;
  /** Set for a round run in the work's plugin session; the others ran in the Assistant's own session. */
  executor?: "plugin";
  /** The Character that carried it, as frozen at its start. */
  character?: AssistantCharacter;
  /** Who wrote `text` when it was not the person: the Host (a standing request sent automatically), the Assistant (a sub-task's brief, a follow-up to it) or a page (what the bottom bar composes itself, or a plugin's page sends for them). Absent: the person typed it. Only what they typed is their words (memory's “you said”, what learning draws on). */
  written_by?: "host" | "assistant" | "page";
  /** Host-generated openings are rendered in the viewer's language. A standing request keeps its original `text`. */
  opening?: { kind: "page"; event: import("./assistant-inputs.js").PageEvent } | { kind: "scheduled"; label: string } | { kind: "folder-answer" | "parked-answer" | "reask" | "subtask-update" | "arrived" }
    | { kind: "handback"; title: string; results: string[]; pending: number } | { kind: "delegation"; person_said: readonly string[] }
    | { kind: "report"; tasks: Pick<import("./assistant-task-reports.js").ReportFact, "title" | "outcome" | "origin" | "detail">[] } | { kind: "look" };
  text: string;
  /** Whom the person named with it. */
  hand_to?: readonly import("@molis-ai/molis-work-contracts/services/assistant").AssistantNamed[];
  /** What the person sent while it ran, each by the key its words went into the round with: what came along, and whom they named. */
  added?: ReadonlyArray<{ readonly key: string; readonly materials: readonly AssistantMaterial[]; readonly hand_to?: StoredRound["hand_to"] }>;
  materials: AssistantMaterial[];
  context: AssistantContextSnapshot | null;
  started_at: string;
  /** What was still open of the conversation as it began, by which it came of the rounds before it (`AgentRoundOrigin`); kept for one the Host goes on with, and for one begun while something waited. */
  goes_on_from?: import("@molis-ai/molis-work-contracts/services/agent-collaboration").AgentRoundOrigin;
  /** The Host started it only to report a task no conversation started (`reportOnlyAuthority`): the work did not go on in it. Rounds stored before the mark (2026-11-19) have none and count as they did. */
  report_only?: true;
  /** What it created or changed, as each change succeeded (`AssistantRound.made`). */
  made?: StoredRoundResult[];
  /** What was settled or noted for the person's line of matters while it ran, oldest first. Kept with the round, so it goes when that does. */
  path?: StoredPathNote[];
  /** The relations between matters it told the person of (`AssistantRound.relations`). */
  relations?: ToldRelation[];
  /** When the person last said something while it ran: an answer, or words that went into it. */
  said_at?: string;
}
interface ToldRelation { readonly relation_id: string; readonly at: string; /** Not told then, but answered on the person's word, which is used up with it. */ readonly answered?: true }

/** `person`: what they answered (`said`) or decided about what they were asked (`text`: for a decision the words of the request, read in the language of whoever looks). `assistant`: one thing nothing else shows, in its words. */
export interface StoredPathNote { note_id: string; at: string; by: "person" | "assistant"; text: string | AgentReviewWords; said?: string[]; decision?: "approve" | "reject" }

/**
 * A round's result as kept. `maybe_new`: the step that brought it in neither named it nor is a creation entry (`intake`), so it may have
 * been made then. A later edit in the round does not say it was there before. Never shown.
 */
export type StoredRoundResult = Omit<AssistantRoundResult, "changed"> & { maybe_new?: true;
  /** How each edit is read back, as its action declares it (`change_view`), by the step that made it. */
  views?: Array<DeclaredChangeView & { call_id: string }> };

/** A card as stored: the public view's facts plus the exact reference and input it runs. */
export interface StoredCard {
  card_id: string;
  work_id: string;
  revision: number;
  run_id: string | null;
  title: string;
  summary: string;
  provider: string;
  capability_title: string;
  effect: EffectClass;
  reference: { capability_id: string; provider_id: string };
  input: unknown;
  input_schema: Record<string, unknown>;
  /** The plugin whose dictionary names the input's fields, as the card was drafted (`draftActionCard`). */
  text_owner?: TextOwner;
  editable: string[];
  missing: Array<{ field: string; question: string }>;
  status: "ready" | "needs-input" | "running" | "done" | "failed" | "unknown" | "stale" | "dismissed";
  outcome?: OwnedTextRef;
  presentation?: ActionResultPresentation;
  /** Set when the person clicked; the one execution this card may have. */
  request_id?: string;
  /** The object the card would change, as it was when suggested; a card whose object moved on is no longer offered. */
  target?: { kind: string; id: string; revision: string; title: string };
  /** A card a page prepared from the person's selection: which page, what the selection came from, and the selected text. */
  from?: { surface: string; title?: string };
  source_object?: { kind: string; id: string; version?: number | string | null; title?: string };
  materials?: Array<{ title: string; text: string }>;
  /** The step of the background job it started (specs/prologue-adoption §6.0o): it stays running until that job ends. */
  job_step?: { taskboard_id: string; node_id: string };
  /** Choices its preparer gave editable fields (`AssistantPreparedCard.choices`): only these values run. */
  choices?: Record<string, AssistantCardChoice[]>;
  /**
   * A card the Host itself prepared for the person (the project's automation suggestions): it runs as the person, through their own
   * actions in the work's scope, never through the Assistant's. Nothing else sets it: not a page's card, not a round's suggestion.
   */
  runs_as?: "person";
  /** The card of several things it stands on (`AssistantWorkCard`). */
  on_card?: string;
  created_at: string;
  updated_at: string;
}

function readWorkCards(db: DatabaseSync, workId: string, latestPersonProvider: string | undefined): StoredCard[] {
  const rows = latestPersonProvider === undefined ? db.prepare("SELECT body FROM assistant_cards WHERE work_id=? ORDER BY created_at").all(workId)
    : db.prepare(`SELECT body FROM assistant_cards WHERE work_id=? AND json_extract(body,'$.runs_as')='person'
      AND json_extract(body,'$.reference.provider_id')=? ORDER BY rowid DESC LIMIT 1`).all(workId, latestPersonProvider);
  return rows.map(row => JSON.parse(String(row.body)) as StoredCard);
}

/** A file's text stays with the file: here is only which one it is. */
const attachmentRefs = (materials: readonly AssistantMaterial[]): AssistantMaterial[] => materials.map(item => {
  if (!item.file_attachment) return item;
  const { text: _text, ...reference } = item;
  return reference;
});
const roundWithAttachmentRefs = (round: StoredRound): StoredRound => ({ ...round, materials: attachmentRefs(round.materials) });

export function readStoredWork(body: unknown): StoredWork {
  const work = JSON.parse(String(body)) as StoredWork;
  workReference(work);
  return work;
}

/** One work in a library that may be open to read only: whoever looks into it from outside the store reads it here. */
export function assistantWorkIn(db: DatabaseSync, actorId: string, workId: string): StoredWork {
  const row = db.prepare("SELECT body FROM assistant_works WHERE work_id=? AND actor_id=?").get(workId, actorId);
  if (!row) throw assistantErrors.not_found("Assistant work not found", { key: "workbench.assistant-followup.missing" });
  const work = readStoredWork(row.body);
  return work.executor ? work : { ...work, executor: { kind: "assistant" } };
}

/** Its rounds, oldest first; `last`: only that many of the newest. */
export function assistantRoundsIn(db: DatabaseSync, workId: string, last?: number): StoredRound[] {
  const rows = last === undefined ? db.prepare("SELECT body FROM assistant_rounds WHERE work_id=? ORDER BY position").all(workId)
    : db.prepare("SELECT body FROM assistant_rounds WHERE work_id=? ORDER BY position DESC LIMIT ?").all(workId, last).reverse();
  return rows.map(row => JSON.parse(String(row.body)) as StoredRound);
}

/** The file behind a connection; none for one kept in memory. */
export function databaseFile(db: DatabaseSync): string | undefined {
  const file = (db as { location?: () => string | null }).location?.();
  return file && file !== ":memory:" ? file : undefined;
}

const workHoldWatchers = new Map<string, Set<() => void>>();

/** Wakes waiters when any live `AssistantStore` on the same SQLite file changes a work's hold, archive, or session state. */
export function onAssistantWorkHoldChange(file: string, listener: () => void): () => void {
  let set = workHoldWatchers.get(file);
  if (!set) workHoldWatchers.set(file, set = new Set());
  set.add(listener);
  return () => {
    set!.delete(listener);
    if (set!.size === 0) workHoldWatchers.delete(file);
  };
}

function notifyWorkHoldWatchers(db: DatabaseSync): void {
  const file = databaseFile(db);
  if (!file) return;
  const listeners = workHoldWatchers.get(file);
  if (!listeners?.size) return;
  for (const listener of [...listeners]) {
    try { listener(); } catch { /* A watcher never fails a store write. */ }
  }
}

// The exact actor, partition and id scope a lookup. An encoded prefix cannot introduce a separator or
// wildcard into an id-only GLOB, even when an author chose punctuation or case-sensitive identifiers.
function objectTitlePrefix(partition: PartitionId, id: string) {
  return "object-title:" + Buffer.from(JSON.stringify([partition, id])).toString("base64url") + ":";
}

type WorkChange = "objects" | "draft" | "subtasks" | "round" | "removed" | "changed";

type WorkListener = (workId: string, reason: WorkChange) => void;

/**
 * Fail-closed in-memory permission service used solely when an `AssistantStore` is opened on an
 * in-memory database without an explicit `permissions` provider (`C1-1`: never fail-open `enabled: () => true`).
 */
export function createFailClosedMemoryPermissions(): { service: LocalPermissionService; close(): void } {
  const memory = memoryPermissionDatabase();
  const service = createPermissionService({
    database: memory.database,
    host: { enabled: () => false, pathFloor: () => undefined, holdsPermission: () => false },
  });
  return { service, close: () => memory.close() };
}

function saveRoundPath(db: DatabaseSync, workId: string, round: StoredRound, path: StoredPathNote[], emit: (workId: string, reason: WorkChange) => void): void {
  db.prepare("UPDATE assistant_rounds SET body=? WHERE work_id=? AND run_id=?").run(JSON.stringify({ ...round, path: path.length ? path : undefined }), workId, round.run_id);
  emit(workId, "round");
}

/** What the Host opens the Assistant's store with. */
export interface AssistantStoreParts {
  /** Every table the store writes, its neighbours' included: a library opened outside the Home (`:memory:`) starts from it. */
  readonly baseline: SqliteBaseline;
  readonly ledger: OpenRelationsLedger;
  /** The permission service of the Home the library belongs to; none for a library of no Home. */
  readonly permissions: () => LocalPermissionService | undefined;
}

class AssistantStoreEntries {
  /** Who hears that a work's stored facts changed (record, rounds, cards, follow-ups, jobs, undos, usage): the page's wait. */
  protected readonly changes = new Set<WorkListener>();
  protected closed = false;
  protected ownedPermissions: { service: LocalPermissionService; close(): void } | undefined;
  readonly preferences: AssistantSettingRecords;
  readonly policies: AssistantActionPolicies;

  constructor(protected readonly db: DatabaseSync, parts: AssistantStoreParts, protected readonly now = () => new Date()) {
    applySqliteBaseline(db, ASSISTANT_STORE_NAME, parts.baseline);
    this.preferences = new AssistantSettingRecords(db);
    const memoryPermissions = (): LocalPermissionService => {
      if (databaseFile(db) !== undefined) {
        throw new ActionError("actions.unavailable", "Assistant permissions service unavailable", { text_key: "common.error.unavailable" });
      }
      this.ownedPermissions ??= createFailClosedMemoryPermissions();
      return this.ownedPermissions.service;
    };
    this.policies = new AssistantActionPolicies(() => parts.permissions() ?? memoryPermissions());
  }

  protected emitChange(workId: string, reason: WorkChange = "changed"): void {
    eachListener("assistant", "work_changes", this.changes, listener => listener(workId, reason)); // A listener never fails a write.
    attentionChanged(null);
  }

  onChange(listener: WorkListener): () => void {
    this.changes.add(listener);
    return () => { this.changes.delete(listener); };
  }

  /** The SDK keeps the child record. Notify this work without writing a shadow copy. */
  subtasksChanged(workId: string): void { this.emitChange(workId, "subtasks"); }

  /** A change held by the runtime outside a live Run, e.g. a withdrawn queued
   * input. Use the same invalidation as any other saved change. */
  workChanged(workId: string): void { this.emitChange(workId); }

  /** Close readers before project deletion begins clearing related resources. */
  removing(workId: string): void { this.emitChange(workId, "removed"); }

  private keepCard(card: StoredCard): void {
    this.db.prepare("INSERT INTO assistant_cards(card_id,work_id,revision,status,created_at,body) VALUES (?,?,?,?,?,?)")
      .run(card.card_id, card.work_id, card.revision, card.status, card.created_at, JSON.stringify(card));
  }

  addCard(card: StoredCard): StoredCard {
    this.keepCard(card);
    this.emitChange(card.work_id);
    return card;
  }

  cards(workId: string, latestPersonProvider?: string): StoredCard[] {
    return readWorkCards(this.db, workId, latestPersonProvider);
  }

  card(workId: string, cardId: string): StoredCard {
    const row = this.db.prepare("SELECT body FROM assistant_cards WHERE work_id=? AND card_id=?").get(workId, cardId);
    if (!row) throw assistantErrors.not_found("Suggestion no longer available", { key: "workbench.assistant.error.suggestion-gone" });
    return JSON.parse(String(row.body)) as StoredCard;
  }

  /** The card and the actions that stand on it, written together. */
  addWorkCard(workId: string, card: AssistantWorkCard, actions: readonly StoredCard[]): AssistantWorkCard {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const action of actions) this.keepCard(action);
      this.db.prepare("INSERT INTO assistant_work_cards(card_id,work_id,revision,created_at,body) VALUES (?,?,?,?,?)").run(card.card_id, workId, card.revision, card.created_at, JSON.stringify(card));
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    this.emitChange(workId);
    return card;
  }

  workCards(workId: string): AssistantWorkCard[] {
    return (this.db.prepare("SELECT body FROM assistant_work_cards WHERE work_id=? ORDER BY created_at, card_id").all(workId) as { body: string }[]).map(row => JSON.parse(row.body) as AssistantWorkCard);
  }

  /** The person's own change to what is on the card or in which order, on the card as they saw it. */
  updateWorkCard(workId: string, cardId: string, expected: number, patch: Partial<Pick<AssistantWorkCard, "items" | "kept">>): AssistantWorkCard {
    const card = this.workCards(workId).find(one => one.card_id === cardId);
    if (!card) throw assistantErrors.not_found("Card no longer available", { key: "workbench.assistant.error.suggestion-gone" });
    const next: AssistantWorkCard = { ...card, ...patch, revision: expected + 1 };
    if (!this.db.prepare("UPDATE assistant_work_cards SET revision=?, body=? WHERE card_id=? AND work_id=? AND revision=?").run(next.revision, JSON.stringify(next), cardId, workId, expected).changes)
      throw assistantErrors.conflict("Card changed meanwhile", { key: "workbench.assistant.error.card-refresh" });
    this.emitChange(workId);
    return next;
  }

  /** Compare-and-set on the card's revision: two clicks, two tabs or a retry after a restart claim it once. */
  updateCard(card: StoredCard, expected: number, patch: Partial<StoredCard>): StoredCard {
    const next: StoredCard = { ...card, ...patch, revision: expected + 1, updated_at: this.now().toISOString() };
    const changed = this.db.prepare("UPDATE assistant_cards SET revision=?, status=?, body=? WHERE card_id=? AND revision=?")
      .run(next.revision, next.status, JSON.stringify(next), card.card_id, expected).changes;
    if (!changed) throw assistantErrors.conflict("Suggestion already handled", { key: "workbench.assistant.error.suggestion-handled" });
    this.emitChange(card.work_id);
    return next;
  }

  /** Actions the person switched off for the Assistant, backed by `UnifiedPermissionService`. */
  disabledActions(actorId: string): Set<string> { return this.policies.read(actorId).disabled; }

  setActionEnabled(_actorId: string, key: string, enabled: boolean): Set<string> { return this.policies.setEnabled(key, enabled); }

  /** Capabilities (action keys) the person wants confirmed each time, backed by `UnifiedPermissionService`. */
  confirmAlways(actorId: string): Set<string> { return this.policies.read(actorId).confirmation; }

  setConfirmAlways(_actorId: string, key: string, on: boolean): void { this.policies.setConfirmAlways(key, on); }

  /** Changes left running when a round ended, newest last; `untold` only those the next round has not been told of. */
  unsettled(actorId: string, workId: string, untold = false): StoredUnsettled[] {
    return this.db.prepare(`SELECT body FROM assistant_unsettled WHERE actor_id=? AND work_id=?${untold ? " AND told=0" : ""} ORDER BY rowid`).all(actorId, workId)
      .map(row => JSON.parse(String(row.body)) as StoredUnsettled);
  }

  saveUnsettled(actorId: string, change: StoredUnsettled): void {
    this.db.prepare("INSERT INTO assistant_unsettled(change_id,actor_id,work_id,body) VALUES (?,?,?,?) ON CONFLICT(change_id) DO UPDATE SET body=excluded.body")
      .run(change.change_id, actorId, change.work_id, JSON.stringify(change));
    this.emitChange(change.work_id);
  }

  undos(actorId: string, workId: string): ChangeUndo[] { return readUndos(this.db, { actor_id: actorId, conversation_id: workId }); }

  saveUndo(work: StoredWork, undo: ChangeUndo): void {
    writeUndo(this.db, { actor_id: work.actor_id, conversation_id: work.work_id, project_id: workPartition(work) }, undo);
    this.emitChange(work.work_id, "objects");
  }

  dropUndo(work: StoredWork, undoId: string): void {
    if (dropUndo(this.db, { actor_id: work.actor_id, conversation_id: work.work_id }, undoId)) this.emitChange(work.work_id, "objects");
  }

  /** What a round that has started was told: those undone changes and settled changes are not told again. */
  markTold(actorId: string, workId: string, told: { undos?: readonly string[]; unsettled?: readonly string[] }): void {
    undosTold(this.db, { actor_id: actorId, conversation_id: workId }, told.undos ?? []);
    for (const id of told.unsettled ?? []) this.db.prepare("UPDATE assistant_unsettled SET told=1 WHERE actor_id=? AND change_id=?").run(actorId, id);
  }

  /** A plain per-person value the Assistant keeps for itself (e.g. how far it has looked for new material). */
  setting(actorId: string, key: string): string | null { return this.preferences.get(actorId, key); }

  setSetting(actorId: string, key: string, value: string): void { this.preferences.set(actorId, key, value); }

  rememberObjectTitle(actorId: string, partition: PartitionId, object: { kind: string; id: string }, title: string): void {
    const key = objectTitlePrefix(partition, object.id) + object.kind;
    if (title && this.setting(actorId, key) !== title) this.setSetting(actorId, key, title);
  }

  objectTitle(actorId: string, partition: PartitionId, object: { kind: string; id: string }): string | null {
    return this.setting(actorId, objectTitlePrefix(partition, object.id) + object.kind);
  }

  /** No kind in an approval field: all known kinds in the partition must agree with the work's own context. */
  approvalTitle(actorId: string, partition: PartitionId, id: string, local?: { kind: string; title?: string }): string | null {
    const prefix = objectTitlePrefix(partition, id);
    const rows = this.db.prepare("SELECT key, value FROM assistant_settings WHERE actor_id=? AND key GLOB ? LIMIT 2").all(actorId, prefix + "*");
    if (rows.length > 1 || (local && rows.length && rows[0]!.key !== prefix + local.kind)) return null;
    return local?.title ?? (rows.length ? String(rows[0]!.value) : null);
  }

}

export class AssistantStore extends AssistantStoreEntries {
  #slots?: DispatchSlots;
  /** One pool for this Host, for every AI: the person's one setting is kept here, and a plugin may start before the Assistant is opened. */
  dispatchSlots(person: string) {
    return this.#slots ??= new DispatchSlots({ limit: () => this.preferences.budgets(person).activeDelegations,
      onLimit: changed => this.preferences.onChanged("budgets", actor => { if (actor === person) changed(); }), apart: outsideCaller,
      changed: (id, helperOf) => { if (helperOf === undefined) this.workChanged(id); else if (helperOf !== null) this.subtasksChanged(helperOf); },
      failures: repeatingFailure("agent-host", "dispatch_slots_unavailable") });
  }
  /** What each work started from, used, produced and handed to: Context Ledger edges in this same database. */
  readonly relations: AssistantRelations;
  readonly requests: AssistantRequests;
  /** Each finished round's reported usage. */
  readonly usage: AssistantUsageLedger;
  /** The one gate for work the Assistant begins by itself, over this same connection. */
  proactiveGate(actorId: string, zone: () => string): ProactiveGate { return new ProactiveGate(this.db, this.preferences, actorId, this.now, zone); }
  /** The person's timed rounds on their works (the follow-ups collaborator's table). */
  readonly followUps: FollowUpRecords;
  /** What the conversations wait for that is to appear or change (`ChangeWaits`). */
  readonly changeWaits: ChangeWaitRecords;
  /** What its rounds that wait were given of the looks at something outside (`createWaitRights`). */
  readonly waitChecks: WaitCheckRecords;
  /** The person's conversations as the system search lists them. */
  readonly searched: AssistantSearchIndex;
  /** The state the Host last saw each work in. */
  readonly observed: ObservedWorkStates;
  /** What the person is told of these works: their notifications, over this same connection. */
  readonly notices: PersonNotices;
  readonly permissionTransitions = new AssistantPermissionTransitions();

  /** The work whose own conversation runs in this session. */
  ofSession(actorId: string, sessionId: string): StoredWork | undefined { return assistantWorkForSession(this.db, actorId, sessionId); }
  /** The work a plugin's conversation in this session carries. */
  carriedIn(actorId: string, sessionId: string): StoredWork | undefined { return assistantWorkCarriedIn(this.db, actorId, sessionId); }

  constructor(db: DatabaseSync, parts: AssistantStoreParts, now = () => new Date()) {
    super(db, parts, now);
    this.relations = new AssistantRelations(options => parts.ledger(db, options), now, workId => this.emitChange(workId, "objects"));
    this.requests = new AssistantRequests(db, now);
    this.usage = new AssistantUsageLedger(db);
    this.followUps = createFollowUpRecords(db, workId => this.emitChange(workId));
    this.changeWaits = createChangeWaitRecords(db, workId => this.emitChange(workId));
    this.waitChecks = createWaitCheckRecords(db);
    this.searched = createAssistantSearch(db);
    this.observed = createObservedWorkStates(db, now);
    this.notices = new PersonNotices(db, { changed: () => attentionChanged(null), now });
  }

  successor(actorId: string, source: string): StoredWork | undefined {
    const row = this.db.prepare("SELECT body FROM assistant_works WHERE actor_id=? AND predecessor_id=?").get(actorId, source);
    return row && readStoredWork(row.body);
  }

  create(input: { title_is_words?: true; handoff?: StoredWork["handoff"]; character?: AssistantCharacter; actor_id: string; title: string; scope: PartitionId; scope_title?: string; origin: AssistantSurfaceRef | null; project_ref: LocalHostProjectReference; executor?: AssistantExecutor;
    report?: StoredWork["report"]; delegated_by?: StoredWork["delegated_by"]; work_item_id?: string; goes_on?: boolean; serves?: StoredWork["serves"]; line_event?: true; look?: StoredWork["look"]; scheduled_by?: string; scheduled_to?: AgentChosenTaker | undefined; hands_in?: StoredWork["hands_in"]; told_as?: StoredWork["told_as"]; arrangement?: StoredWork["arrangement"]; caller_tells?: StoredWork["caller_tells"]; handed_by?: string | undefined; opened_by?: string | undefined; opened_with?: StoredWork["opened_with"]; handed_for?: StoredWork["handed_for"] }): StoredWork {
    const at = this.now().toISOString();
    if (input.project_ref.project_id !== input.scope) throw assistantErrors.scope("Work partition does not match project", { key: "common.error.forbidden" });
    const work: StoredWork = { work_id: `work-${randomUUID()}`, revision: 1, title: input.title, ...(input.title_is_words ? { title_is_words: true as const } : {}), scope: { kind: "project", project_id: input.scope }, origin: input.origin ? structuredClone(input.origin) : null,
      ...(input.character ? { character: structuredClone(input.character) } : {}),
      ...(input.scope_title ? { scope_title: input.scope_title } : {}),
      ...(input.report ? { report: structuredClone(input.report) } : {}),
      executor: input.executor ?? { kind: "assistant" },
      session_id: input.handoff?.session_id ?? null, ...(input.handoff ? { handoff: input.handoff } : {}), draft: "", draft_revision: 1, created_at: at, updated_at: at, archived: false, actor_id: input.actor_id,
      project_ref: structuredClone(input.project_ref),
      ...(input.delegated_by ? { delegated_by: { ...input.delegated_by } } : {}), ...(input.work_item_id ? { work_item_id: input.work_item_id } : {}), ...(input.goes_on ? { goes_on: true } : {}), ...(input.serves?.length ? { serves: input.serves.map(one => ({ ...one })) } : {}), ...(input.line_event ? { line_event: true as const } : {}),
      ...(input.arrangement ? { arrangement: { id: input.arrangement.id } } : {}), ...(input.look ? { look: { ...input.look } } : {}), ...(input.scheduled_by ? { scheduled_by: input.scheduled_by } : {}), ...(input.scheduled_to ? { scheduled_to: { ...input.scheduled_to } } : {}), ...(input.hands_in ? { hands_in: structuredClone(input.hands_in) } : {}), ...(input.told_as ? { told_as: structuredClone(input.told_as) } : {}), ...(input.caller_tells?.length ? { caller_tells: [...input.caller_tells] } : {}), ...(input.handed_by ? { handed_by: input.handed_by } : {}), ...(input.opened_by ? { opened_by: input.opened_by } : {}), ...(input.opened_with ? { opened_with: structuredClone(input.opened_with) } : {}), ...(input.handed_for?.length ? { handed_for: structuredClone(input.handed_for) } : {}) };
    this.db.prepare("INSERT INTO assistant_works(work_id,actor_id,revision,updated_at,archived,predecessor_id,body) VALUES (?,?,?,?,0,?,?)")
      .run(work.work_id, work.actor_id, work.revision, work.updated_at, work.handoff?.source ?? null, JSON.stringify(work));
    this.emitChange(work.work_id);
    return work;
  }

  /** A pending receipt belongs to the accepted run, even after archiving, executor changes or a later user turn. */
  pendingReports(actorId: string, projectId: string): Array<{ work: StoredWork; first?: "report" | "ordinary" }> {
    return this.db.prepare(`SELECT w.body,
      (SELECT CASE WHEN json_extract(r.body,'$.report_only')=1 THEN 'report' ELSE 'ordinary' END
        FROM assistant_rounds r WHERE r.work_id=w.work_id ORDER BY position LIMIT 1) AS first
      FROM assistant_works w WHERE w.actor_id=? AND json_extract(w.body,'$.scope.project_id')=?
        AND json_type(w.body,'$.report.pending')='array' ORDER BY w.updated_at DESC`).all(actorId, projectId)
      .map(({ body, first }) => ({ work: readStoredWork(body), ...(first === "report" || first === "ordinary" ? { first } : {}) }));
  }

  get(actorId: string, workId: string): StoredWork { return assistantWorkIn(this.db, actorId, workId); }

  list(actorId: string, options: { archived?: boolean | "any"; limit?: number; root_taskboard_id?: string } = {}): StoredWork[] {
    const [low, high] = options.archived === "any" ? [0, 1] : options.archived ? [1, 1] : [0, 0];
    return this.db.prepare("SELECT body FROM assistant_works WHERE actor_id=? AND archived BETWEEN ? AND ? AND (? IS NULL OR (json_extract(body,'$.taskboard_id')=? AND json_extract(body,'$.delegated_by') IS NULL)) ORDER BY updated_at DESC LIMIT ?")
      .all(actorId, low, high, options.root_taskboard_id ?? null, options.root_taskboard_id ?? null, options.limit ?? -1).map(row => readStoredWork(row.body))
      .map(work => work.executor ? work : { ...work, executor: { kind: "assistant" as const } });
  }

  /** Newest works first, within one list. Tied timestamps have a stable order even if the anchor is archived. */
  workPage(actorId: string, request: PageRequest & { archived?: boolean }): Page<StoredWork> {
    // §7 C2: the former first-screen size is a page default. Every remaining work has a cursor.
    const size = pageSize(request.page_size, 50);
    const cursor = pageCursor(["text", "text"], actorId, [request.archived ? "assistant.works.archived" : "assistant.works"]);
    const after = cursor.decode(request.cursor);
    const seek = after ? " AND (updated_at,work_id) < (?,?)" : "";
    const rows = this.db.prepare(`SELECT body FROM assistant_works WHERE actor_id=? AND archived=? AND json_extract(body,'$.look') IS NULL${seek}
      ORDER BY updated_at DESC, work_id DESC LIMIT ?`).all(actorId, request.archived ? 1 : 0, ...(after ?? []), BigInt(size) + 1n);
    return finishCursorPage(rows.map(row => readStoredWork(row.body)), size, last => cursor.encode(last.updated_at, last.work_id));
  }

  /** Optimistic: a caller holding an older revision gets a conflict instead of overwriting a newer change. */
  update(actorId: string, workId: string, expected: number | null, patch: Partial<Pick<StoredWork, "title" | "title_is_words" | "goes_on" | "finished_at" | "terminal_hidden" | "renamed" | "title_kept" | "report" | "session_id" | "draft" | "draft_base" | "draft_view_base" | "held_drafts" | "archived" | "executor" | "character" | "taskboard_id" | "delegated_by" | "question_drafts" | "reply_target" | "thread_round" | "continuation_hold" | "serves" | "look" | "line_event" | "ask_each_step" | "done_when" | "remembering" | "handoff_preview" | "created_work_items" | "limited_to">>, touch = true): StoredWork {
    const current = this.get(actorId, workId);
    if (expected !== null && current.revision !== expected) throw assistantErrors.conflict("Work revision changed", { key: "workbench.assistant.error.refresh-work" });
    if (Object.hasOwn(patch, "session_id")) {
      if (typeof patch.session_id !== "string" || !patch.session_id.trim() || current.session_id !== null && current.session_id !== patch.session_id)
        throw assistantErrors.conflict("Cannot replace a bound session", { key: "common.error.conflict" });
      if (current.session_id === patch.session_id && Object.keys(patch).length === 1) return current;
    }
    const cleared = Object.hasOwn(patch, "draft") && (patch.draft === "" || !Object.hasOwn(patch, "draft_base") && patch.draft !== current.draft)
      ? { draft_base: undefined, draft_view_base: undefined } : {};
    const next: StoredWork = { ...current, ...patch, ...cleared, draft_revision: current.draft_revision + (Object.hasOwn(patch, "draft") ? 1 : 0), revision: current.revision + 1, updated_at: touch ? this.now().toISOString() : current.updated_at };
    const changed = this.db.prepare("UPDATE assistant_works SET revision=?, updated_at=?, archived=?, body=? WHERE work_id=? AND actor_id=? AND revision=?")
      .run(next.revision, next.updated_at, next.archived ? 1 : 0, JSON.stringify(next), workId, actorId, current.revision).changes;
    if (!changed) throw assistantErrors.conflict("Work revision changed", { key: "workbench.assistant.error.refresh-work" });
    const keys = Object.keys(patch);
    if (Object.hasOwn(patch, "continuation_hold") || Object.hasOwn(patch, "archived") || Object.hasOwn(patch, "session_id")) notifyWorkHoldWatchers(this.db);
    this.emitChange(workId, keys.length > 0 && keys.every(key => key === "draft" || key === "draft_base" || key === "draft_view_base" || key === "held_drafts" || key === "question_drafts") ? "draft" : "changed");
    return next;
  }

  /** What is written for a plugin in a project is not taken from now on (`hands_in.over`), whichever process opened its conversation. Answers which had not ended so before. */
  endHandIns(actorId: string, projectId: string, plugin: string): string[] {
    return this.db.prepare(`UPDATE assistant_works SET body=json_set(body,'$.hands_in.over',json('true'))
      WHERE actor_id=? AND json_type(body,'$.hands_in')='object' AND json_type(body,'$.hands_in.over') IS NULL AND json_extract(body,'$.scope.project_id')=?
        AND (json_extract(body,'$.scheduled_by')=? OR EXISTS (SELECT 1 FROM json_each(body,'$.opened_with.plugins') WHERE value=?)) RETURNING work_id`)
      .all(actorId, projectId, plugin, plugin).map(row => String(row.work_id));
  }

  addRound(workId: string, round: StoredRound, order?: "restore-first"): void {
    // Ordinary positions start at 1. A report recovered after the person spoke still precedes their words.
    const position = order === "restore-first" ? 0 : Number((this.db.prepare("SELECT COALESCE(MAX(position),0)+1 AS next FROM assistant_rounds WHERE work_id=?").get(workId) as { next: number }).next);
    const pending = this.relating.get(workId), byRun = pending?.get(round.run_id), byWork = pending?.get("");
    const relations = byRun && byWork ? [...byWork, ...byRun] : byRun ?? byWork;
    if (pending) { pending.delete(round.run_id); pending.delete(""); if (!pending.size) this.relating.delete(workId); }
    const joined = this.joining.get(round.run_id), added = this.adding.get(round.run_id), made = this.making.get(round.run_id), path = this.noting.get(workId); this.joining.delete(round.run_id); this.adding.delete(round.run_id); this.making.delete(round.run_id); this.noting.delete(workId);
    this.db.prepare("INSERT INTO assistant_rounds(work_id,run_id,position,body) VALUES (?,?,?,?)").run(workId, round.run_id, position, JSON.stringify(roundWithAttachmentRefs({ ...round, ...(joined ? { materials: [...round.materials, ...joined] } : {}), ...(added ? { added } : {}), ...(made ? { made } : {}), ...(path ? { path } : {}), ...(relations ? { relations } : {}) })));
    this.emitChange(workId, "round");
  }

  private readonly relating = new Map<string, Map<string, ToldRelation[]>>();
  /** A relation between two matters that a round told the person of, shown under its reply, or answered for them. Without its number it is the conversation's latest round's. */
  relateInRound(workId: string, runId: string | undefined, relation_id: string, answered?: true): void {
    const round = runId === undefined ? this.rounds(workId, 1)[0] : this.round(workId, runId), later = runId ?? "";
    const pending = this.relating.get(workId);
    const told = round ? round.relations ?? [] : pending?.get(later) ?? [], others = told.filter(one => one.relation_id !== relation_id || one.answered !== answered);
    if (!answered && others.length < told.length) return;
    const all = [...others, { relation_id, at: new Date().toISOString(), ...(answered ? { answered } : {}) }];
    // As with what a round made: it can say so a moment before it is recorded.
    if (!round) {
      if (pending) pending.set(later, all);
      else this.relating.set(workId, new Map([[later, all]]));
      return;
    }
    this.db.prepare("UPDATE assistant_rounds SET body=? WHERE work_id=? AND run_id=?").run(JSON.stringify({ ...round, relations: all }), workId, round.run_id);
    this.emitChange(workId, "round");
  }
  /** The person answered in a round, or their words went into it: what goes on from there is held to nothing any more, as after a message of theirs. */
  personSaid(workId: string, runId: string): void {
    this.db.prepare("UPDATE assistant_works SET body=json_remove(body,'$.limited_to') WHERE work_id=? AND json_type(body,'$.limited_to') IS NOT NULL").run(workId);
    const round = this.round(workId, runId);
    if (round) this.db.prepare("UPDATE assistant_rounds SET body=? WHERE work_id=? AND run_id=?").run(JSON.stringify({ ...round, said_at: new Date().toISOString() }), workId, runId);
  }
  /**
   * Whether the person has said anything since the conversation last told them of it, or last answered it for them, in that round or a later one:
   * until then the answer is not the conversation's to give. What they said settles it once: an answer they took back is theirs to give again.
   */
  saidSince(workId: string, relation_id: string): boolean {
    const pending = this.relating.get(workId);
    if (pending && [...pending.values()].some(told => told.some(one => one.relation_id === relation_id))) return false;
    const rounds = this.rounds(workId), at = rounds.map(round => round.relations?.filter(one => one.relation_id === relation_id).map(one => one.at).sort().at(-1)), last = at.map(one => one !== undefined).lastIndexOf(true);
    return last < 0 || rounds.slice(last).some((round, after) => (round.said_at ?? "") >= at[last]! || after > 0 && (round.written_by === undefined || round.written_by === "page"));
  }

  private readonly adding = new Map<string, NonNullable<StoredRound["added"]>>();
  /** What came with words the person sent into a running round, or that wait for the one after it. */
  addToRound(workId: string, runId: string, { materials, ...more }: NonNullable<StoredRound["added"]>[number]): void {
    const added = { ...more, materials: attachmentRefs(materials) };
    const round = this.round(workId, runId);
    if (!round) { this.adding.set(runId, [...this.adding.get(runId) ?? [], added]); return; }
    this.db.prepare("UPDATE assistant_rounds SET body=? WHERE work_id=? AND run_id=?").run(JSON.stringify({ ...round, added: [...round.added ?? [], added] }), workId, runId);
  }

  private readonly joining = new Map<string, AssistantMaterial[]>();
  /** One more material a running round was given with the person's words: shown and read again like those it started with. */
  joinRound(workId: string, runId: string, material: AssistantMaterial): void {
    const round = this.round(workId, runId);
    // The run is accepted a moment before its round is recorded: the round takes the material along then.
    if (!round) { this.joining.set(runId, [...this.joining.get(runId) ?? [], material]); return; }
    this.db.prepare("UPDATE assistant_rounds SET body=? WHERE work_id=? AND run_id=?").run(JSON.stringify({ ...round, materials: [...round.materials, material] }), workId, runId);
    this.emitChange(workId, "round");
  }

  private readonly making = new Map<string, StoredRoundResult[]>();
  /** An object a running round created or changed. One object is one entry of its round, at the latest revision told there; another round that changes it has its own. */
  madeInRound(workId: string, runId: string, result: StoredRoundResult): void {
    const round = this.round(workId, runId), made = round ? round.made ?? [] : this.making.get(runId) ?? [];
    const same = made.find(one => one.subject.kind === result.subject.kind && one.subject.id === result.subject.id);
    // Made and then edited in one round is still made in it: how the round came to it is its first step's to say. A later step that did something
    // else to it (deleted it, published it) is not one the entry speaks for, and one that tells no revision does not unsay the last. An edit after
    // steps that left it as it was (a snapshot, a run) turns the entry into that edit's alone.
    const joined = (one: StoredRoundResult): StoredRoundResult => {
      const { change, revision, call_ids, maybe_new: _new, views, ...named } = result, turned = !one.change && !one.maybe_new && change === "updated";
      const seen = turned ? views : views ? [...one.views ?? [], ...views] : one.views;
      return { ...one, ...named, ...(turned ? { change } : {}), ...(seen ? { views: seen } : {}), revision: revision ?? one.revision,
        call_ids: turned ? call_ids : one.change && !change ? one.call_ids : [...one.call_ids, ...call_ids] };
    };
    const next = same ? made.map(one => one === same ? joined(one) : one) : [...made, result];
    // As with a joined material: a step can succeed a moment before its round is recorded.
    if (!round) { this.making.set(runId, next); return; }
    this.db.prepare("UPDATE assistant_rounds SET body=? WHERE work_id=? AND run_id=?").run(JSON.stringify({ ...round, made: next }), workId, runId);
    this.emitChange(workId, "round");
  }

  private readonly noting = new Map<string, StoredPathNote[]>();
  /** Keeps what was settled on the way under the round it was settled in; a round that notes something itself is the conversation's latest. */
  notePath(workId: string, runId: string | undefined, notes: readonly StoredPathNote[]): void {
    if (!notes.length) return;
    const round = runId === undefined ? this.rounds(workId, 1)[0] : this.round(workId, runId);
    // As with what it made: the first round can note something a moment before it is recorded.
    if (!round) { this.noting.set(workId, [...this.noting.get(workId) ?? [], ...notes]); return; }
    saveRoundPath(this.db, workId, round, [...round.path ?? [], ...notes], (id, reason) => this.emitChange(id, reason));
  }

  /** Remember a work item created by this conversation (`assistant.work-item.join`) until undone. */
  recordCreatedWorkItem(actorId: string, workId: string, itemId: string): void {
    const work = this.get(actorId, workId), current = work.created_work_items ?? [];
    if (!current.includes(itemId)) this.update(actorId, workId, work.revision, { created_work_items: [...current, itemId] }, false);
  }

  /** Forget a work item created by this conversation once it leaves that item. */
  clearCreatedWorkItem(actorId: string, workId: string, itemId: string): void {
    const work = this.get(actorId, workId), current = work.created_work_items ?? [];
    if (!current.includes(itemId)) return;
    const next = current.filter(id => id !== itemId);
    this.update(actorId, workId, work.revision, { created_work_items: next.length ? next : undefined }, false);
  }

  /** Takes back what the Assistant noted; what the person settled stays as it was. */
  dropPathNote(workId: string, noteId: string): boolean {
    const round = this.rounds(workId).find(one => one.path?.some(note => note.note_id === noteId && note.by === "assistant"));
    if (round) saveRoundPath(this.db, workId, round, round.path!.filter(note => note.note_id !== noteId), (id, reason) => this.emitChange(id, reason));
    return round !== undefined;
  }

  /** What was settled and noted since then in this person's conversations, put away or not, oldest first. */
  pathSince(actorId: string, since: string): Array<{ work_id: string; note: StoredPathNote }> {
    return this.db.prepare(`SELECT r.work_id, json_extract(r.body,'$.path') AS path FROM assistant_rounds r JOIN assistant_works w ON w.work_id=r.work_id
        WHERE json_extract(r.body,'$.path') IS NOT NULL AND json_extract(r.body,'$.path[#-1].at')>=? AND w.actor_id=?`).all(since, actorId)
      .flatMap(row => (JSON.parse(String(row.path)) as StoredPathNote[]).map(note => ({ work_id: String(row.work_id), note })))
      .filter(({ note }) => note.at >= since).sort((a, b) => a.note.at < b.note.at ? -1 : 1);
  }

  round(workId: string, runId: string): StoredRound | undefined {
    const row = this.db.prepare("SELECT body FROM assistant_rounds WHERE work_id=? AND run_id=?").get(workId, runId);
    return row && JSON.parse(String(row.body)) as StoredRound;
  }

  rounds(workId: string, last?: number): StoredRound[] { return assistantRoundsIn(this.db, workId, last); }

  /** Newest first. Read the receipts only, without loading the conversation or attachments. */
  *changesIn(workId: string) {
    const rows = this.db.prepare("SELECT run_id, json_extract(body,'$.made') AS made FROM assistant_rounds WHERE work_id=? AND json_extract(body,'$.made') IS NOT NULL ORDER BY position DESC").iterate(workId);
    for (const row of rows) {
      for (const { subject, change } of JSON.parse(String(row.made)) as StoredRoundResult[]) yield { run: String(row.run_id), subject, change };
    }
  }

  /** The latest round in which a step acted on the object. */
  actedIn(workId: string, subject: { kind: string; id: string }): string | undefined {
    for (const one of this.changesIn(workId)) if (one.subject.kind === subject.kind && one.subject.id === subject.id) return one.run;
    return undefined;
  }

  /** A saved work or delegated part may have jobs on its graph when the Host starts. */
  hasWorkGraph(actorId: string): boolean {
    return Boolean(this.db.prepare(`SELECT 1 FROM assistant_works WHERE actor_id=?
      AND COALESCE(json_extract(body,'$.delegated_by.taskboard_id'),json_extract(body,'$.taskboard_id')) IS NOT NULL LIMIT 1`).get(actorId));
  }

  /** A work whose first round could not start is dropped with what was kept for it; one that has a round is never dropped. */
  discard(actorId: string, workId: string): void {
    if (this.rounds(workId).length) return;
    let gone = 0;
    dropUndos(this.db, workId);
    for (const table of ["works", "observed", "followups", "unsettled"]) {
      const { changes } = this.db.prepare(`DELETE FROM assistant_${table} WHERE actor_id=? AND work_id=?`).run(actorId, workId);
      if (table === "works") gone = Number(changes);
    }
    this.notices.settle({ work_id: workId }, "over");
    // The pages listing works hear it as they heard its creation (they no longer poll the list).
    if (gone) this.removing(workId);
  }

  /** A work nobody needs any more goes for good, its rounds too, which `discard` never drops. What it used stays in the daily count. */
  forget(work: StoredWork, why: string): void {
    homeTransaction(this.db, () => dropWorks(this.db, this.relations, [work], why), "Assistant works");
    this.notices.settle({ work_id: work.work_id }, "over");
    this.removing(work.work_id);
  }

  /** Every round of this person's works started since then, newest first, with the work it belongs to. */
  roundsSince(actorId: string, since: string): Array<{ work_id: string; round: StoredRound }> {
    return this.db.prepare("SELECT r.work_id, r.body FROM assistant_rounds r JOIN assistant_works w ON w.work_id=r.work_id WHERE w.actor_id=? AND json_extract(r.body,'$.started_at')>=? ORDER BY r.rowid DESC").all(actorId, since)
      .map(row => ({ work_id: String(row.work_id), round: JSON.parse(String(row.body)) as StoredRound }));
  }

  /** The works a work delegated (each a step on its graph), oldest first; those put away only when asked for ("any"): they still count toward its usage and belong to its stop operation. */
  delegatedBy(actorId: string, parent: Pick<StoredWork, "taskboard_id">, archived: boolean | "any" = false): StoredWork[] {
    return this.list(actorId, { archived, limit: -1 }).filter(work => parent.taskboard_id !== undefined && work.delegated_by?.taskboard_id === parent.taskboard_id).sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  /** Whether any stored work or round currently references this conversation attachment subject id. */
  referencesAttachment(subjectId: string): boolean {
    const pattern = `%"${subjectId.replace(/[\\%_]/g, character => `\\${character}`)}"%`;
    const visit = (value: unknown): boolean => {
      if (Array.isArray(value)) return value.some(visit);
      if (!value || typeof value !== "object") return false;
      const ref = value as Partial<{ subject?: { kind?: unknown; id?: unknown } }>;
      if (ref.subject?.kind === CONVERSATION_ATTACHMENT_SUBJECT_KIND && ref.subject.id === subjectId) return true;
      return Object.values(value).some(visit);
    };
    const matches = (sql: string) => (this.db.prepare(sql).all(pattern) as Array<{ body: string }>).some(row => visit(JSON.parse(row.body)));
    return matches("SELECT body FROM assistant_works WHERE body LIKE ? ESCAPE '\\'")
      || matches("SELECT body FROM assistant_rounds WHERE body LIKE ? ESCAPE '\\'");
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.#slots?.close();
    this.changes.clear();
    this.policies.close();
    this.ownedPermissions?.close();
    this.ownedPermissions = undefined;
    notifyWorkHoldWatchers(this.db);
    this.db.close();
  }
}

/** Resolve the existing work owner for a Session without a recent-work limit or a second source index. */
export function assistantWorkForSession(db: DatabaseSync, actorId: string, sessionId: string): StoredWork | undefined {
  const rows = db.prepare("SELECT work_id FROM assistant_works WHERE actor_id=? AND json_extract(body,'$.session_id')=? LIMIT 2").all(actorId, sessionId);
  return rows.length === 1 ? assistantWorkIn(db, actorId, String(rows[0]!.work_id)) : undefined;
}

/** The work a plugin's conversation carries, by the Runtime conversation its rounds run in. */
export function assistantWorkCarriedIn(db: DatabaseSync, actorId: string, conversationId: string): StoredWork | undefined {
  const row = db.prepare("SELECT work_id FROM assistant_works WHERE actor_id=? AND json_extract(body,'$.executor.runtime_session_id')=? LIMIT 1").get(actorId, conversationId);
  return row && assistantWorkIn(db, actorId, String(row.work_id));
}

export interface RecoveredAssistantDraft {
  owner: "assistant";
  projectId: string | null;
  key: string;
  revision: number;
  text: string;
}

/** The device's composer starts empty. Sending clears its matching draft; questions retain the unanswered fields. */
export function recoverAssistantDrafts(
  db: PartitionLibrary["reader"],
  readHeld: (raw: unknown) => string[],
): RecoveredAssistantDraft[] {
  if (!sqliteTableExists(db, "assistant_works")) return [];
  const rows = db.prepare(`SELECT work_id, json_extract(body,'$.project_ref.project_id') AS project_id,
    json_extract(body,'$.draft') AS draft, json_extract(body,'$.draft_base') AS draft_base,
    json_extract(body,'$.draft_revision') AS revision,
    json_extract(body,'$.held_drafts') AS held, json_extract(body,'$.question_drafts') AS questions FROM assistant_works WHERE actor_id=?`).all(LOCAL_PERSON_ACTOR_ID);
  return rows.flatMap(row => {
    if (typeof row.draft !== "string" || typeof row.revision !== "number") throw new Error("TEAM_DRAFT_UNREADABLE");
    const source = { owner: "assistant" as const, projectId: row.project_id === null ? null : String(row.project_id), key: String(row.work_id), revision: row.revision };
    const drafts: RecoveredAssistantDraft[] = [];
    if (row.draft && typeof row.draft_base === "string") {
      const text = insertedText(row.draft, row.draft_base);
      if (text) drafts.push({ ...source, text });
    }
    if (row.held !== null) {
      const texts = readHeld(row.held), entries: { base?: unknown }[] = JSON.parse(String(row.held));
      texts.forEach((heldText, index) => {
        const base = entries[index]?.base;
        if (typeof base !== "string") return;
        const text = insertedText(heldText, base);
        if (text) drafts.push({ ...source, key: source.key + ":held:" + index, text });
      });
    }
    const questions = row.questions === null ? {} : JSON.parse(String(row.questions)) as Record<string, unknown>;
    for (const [id, values] of Object.entries(questions)) {
      drafts.push({ ...source, key: source.key + ":question:" + id, text: JSON.stringify(values, null, 2) });
    }
    return drafts;
  });
}

export interface QuestionDraftStore {
  read(workId: string): Record<string, InteractionValues>;
  save(workId: string, pendingId: string, values: unknown): void;
  drop(workId: string, pendingId: string, expected?: InteractionValues): void;
}

/**
 * Half-written answers, kept with the work they belong to (not a table of their own: the work's record already travels
 * with it, and a question's draft ends with its work). Every one is kept (decision 91); an answered question's goes.
 */
export function createQuestionDrafts(store: Pick<AssistantStore, "get" | "update">, actorId: string): QuestionDraftStore {
  const read = (workId: string): Record<string, InteractionValues> =>
    (store.get(actorId, workId).question_drafts ?? {}) as Record<string, InteractionValues>;

  return {
    read,
    save(workId: string, pendingId: string, values: unknown): void {
      if (!/^[\w:.-]{1,200}$/.test(pendingId) || !isRecord(values)) {
        throw assistantErrors.invalid("Invalid question draft.", { key: "common.conversation.draft-unsaved" });
      }
      const work = store.get(actorId, workId);
      const kept = Object.entries(work.question_drafts ?? {}).filter(([id]) => id !== pendingId);
      store.update(actorId, workId, work.revision,
        { question_drafts: Object.fromEntries([...kept, [pendingId, values as InteractionValues]]) }, false);
    },
    drop(workId: string, pendingId: string, expected?: InteractionValues): void {
      const drafts = read(workId);
      if (!(pendingId in drafts)) return;
      if (expected !== undefined && !isDeepStrictEqual(drafts[pendingId], expected)) return;
      const { [pendingId]: _answered, ...rest } = drafts;
      store.update(actorId, workId, null, { question_drafts: rest }, false);
    },
  };
}
