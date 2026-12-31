import { boardSnapshotSchema, goalRecordSchema, goalPolicySchema, count } from "./contract/goal-actions.js";
import type { ActionSchema } from "@molis-ai/molis-work-contracts/platform/actions";
import { GOALS_PRESENTATION_STATES } from "./document-model.js";
import type { GoalsQueryApi, BoardSnapshot, GoalWorkEventRecord } from "./contract/goals.js";
import type { GovernanceQueryApi } from "./contract/governance-collaboration.js";
import { RUNTIME_DISPLAY_NAMES } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";
import { findHistoryIndexItem, type GoalEventDocumentPorts, type GoalEventDocumentView } from "./event-document-model.js";
import type { GoalHistoryIndexItem } from "./event-history-map.js";
import { goalTreeProposalNeedsDecision, type GoalsDecisionEvent } from "./view-models.js";
import { t, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { goalEntryActions, identifier, object, enumeration, boolean, text } from "./contract/goal-actions.js";
import { GOALS_PLUGIN_ID } from "./identity.js";
import { FRAGMENT_ANY_OBJECT, defineFragmentOffersAction, type FragmentActionOffer, type FragmentOfferChoice, type FragmentOffersInput, defineResumeSummaryAction, type ResumeItem, type ResumeSummary, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { pageByKey, arraySchema as array, nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import type { PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { GoalEventDirectoryItem } from "./contract/goal-events.js";
import type { UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import { bindPreparedGoalAction } from "./action-schema.js";
import { goalAction } from "./contract/goal-actions.js";
import { goalDocumentAction, type GoalAcceptanceViews } from "./document-model.js";
import { emptyGoalsDocumentCollection, type GoalsDocumentCollectionView, type GoalsMembership } from "./document-model.js";
import { treeDecisionVersion, eventDecisionVersion } from "./decision-offers.js";
import { goalStagePresentation } from "./collection-model.js";
import { GOAL_NOT_FOUND, resolveGoalsPageCollection, type GoalDocumentCollection } from "./document-routes.js";
import { goalAcceptanceStatus, goalPresentationStates, type CaptureGoalPresentationStatus, type GoalPresentationStatus } from "./presentation.js";

export interface MolisWorkSnapshotPorts {
 goals: GoalsQueryApi;
 governance: GovernanceQueryApi;
}
/** One read model from the owning Module queries, preserving their history and ordering. */
export function readMolisWorkSnapshot(ports: MolisWorkSnapshotPorts, projectId: string): BoardSnapshot {
    const goals = ports.goals.snapshot(projectId);
    const governance = ports.governance.snapshot(projectId);
    return {
      board: goals.board,
      cursor: goals.observed_event_cursor,
      goals: goals.goals,
      relations: goals.relations,
      goal_tree_proposals: governance.goal_tree_proposals,
    };

}

interface GoalHistoryJournal extends Pick<GoalsDecisionEvent, "actor_id" | "at" | "object_id" | "reason" | "type"> {
  payload: { type: string; from_goal_id: string; to_goal_id: string } | null;
}
export interface GoalHistoryReadResult {
  item: GoalHistoryIndexItem;
  work_event: GoalWorkEventRecord | null;
  journal: GoalHistoryJournal | null;
  requirement_names: Readonly<Record<string, string>>;
  acknowledgement_runtime_name: string | null;
  acknowledged_actor_kind: "user" | "runtime" | null;
}
export interface GoalHistoryQueryPorts { snapshot(): BoardSnapshot; journalEvents(): GoalsDecisionEvent[] }

/** Resolve one history entry from the same project snapshot: event work or a journal record. */
export function readGoalHistory(input: { projectId: string; goalId: string; itemId: string; ports: GoalEventDocumentPorts;
  snapshot: BoardSnapshot; events: readonly GoalsDecisionEvent[]; acceptance?: AcceptanceView | null }): GoalHistoryReadResult | null {
  const item = findHistoryIndexItem(input, input.itemId);
  if (!item) return null;
  const work = item.source === "event_work" && item.event_id ? input.ports.readEvent(input.projectId, input.goalId, item.event_id) : null;
  // Project one display name so a timeline card need not load the installation catalog.
  const runtimeId = work?.kind === "system" && work.payload.operation === "input_acknowledged" ? work.payload.by.runtime_id : null;
  const scope = work?.kind === "system" && "scope" in work.payload ? work.payload.scope : null;
  const requirements = (input.acceptance?.requirements ?? []).filter(row => scope?.requirement_ids.includes(row.id));
  const journal = item.source === "journal" ? input.events.find(row => row.event_id === item.original_id) : null;
  return {
    item, work_event: work, journal: journal ? journalDetail(journal) : null,
    requirement_names: Object.fromEntries(requirements.map(row => [row.id, row.statement])),
    acknowledgement_runtime_name: runtimeId === null ? null : runtimeName(runtimeId),
    acknowledged_actor_kind: work ? acknowledgedActorKind(input, work) : null,
  };
}

/** Expose only the displayed journal facts. Its underlying payload can contain unrelated private fields. */
function journalDetail(event: GoalsDecisionEvent): GoalHistoryJournal {
  const { actor_id, at, object_id, reason, type } = event;
  const row = event.payload && typeof event.payload === "object" ? event.payload as Record<string, unknown> : {};
  const payload = typeof row.type === "string" && typeof row.from_goal_id === "string" && typeof row.to_goal_id === "string"
    ? { type: row.type, from_goal_id: row.from_goal_id, to_goal_id: row.to_goal_id } : null;
  return { actor_id, at, object_id, reason, type, payload };
}

/** Who wrote the record an acknowledgement answers. The record is on the same Goal and events are never removed; a record that cannot be read counts as not the person's. */
function acknowledgedActorKind(input: { projectId: string; goalId: string; ports: GoalEventDocumentPorts }, event: GoalWorkEventRecord): "user" | "runtime" | null {
  if (event.kind !== "system" || event.payload.operation !== "input_acknowledged") return null;
  try { return input.ports.readEvent(input.projectId, input.goalId, event.payload.reference.event_id).actor_kind ?? null; }
  catch { return null; }
}

function runtimeName(runtimeId: string): string {
  return Object.hasOwn(RUNTIME_DISPLAY_NAMES, runtimeId) ? RUNTIME_DISPLAY_NAMES[runtimeId as keyof typeof RUNTIME_DISPLAY_NAMES] : runtimeId;
}

/** R8 product preset (A4 #27): progress needs a task or list in a Goal. The same query prepares the split proposal intake. */
const GOALS_FRAGMENT_CHOICES: readonly FragmentOfferChoice[] = [
  { offer_id: "progress", title: "记录进展", intent: "advance", apply: "record", hint: "Record this completed step as progress on the goal it belongs to.",
    title_text: { key: "goals.event-document-model.record-progress" }, hint_text: { key: "goals.split.progress-hint" },
    action: { capability_id: "goals.progress.record" }, granularities: ["range", "block"], roles: ["task", "list"], belongs_to: ["goal"] },
];

export const goalsFragmentOffersAction = defineFragmentOffersAction("goals.fragment.offers", [FRAGMENT_ANY_OBJECT], "选中的内容可以推进的目标", ["goals:read"], GOALS_FRAGMENT_CHOICES);

interface GoalsFragmentPorts {
  /** The Goal's current event cursor, or null when it is gone or not readable here. */
  cursor(goalId: string): number | null;
}

/** The Goal the passage's object belongs to, when the page says it is one of this plugin's Goals. */
export const owningGoal = (fragment: FragmentOffersInput["fragment"]) => {
  const owner = fragment.belongs_to;
  return owner?.plugin_id === GOALS_PLUGIN_ID && owner.kind === "goal" ? { id: owner.id, title: owner.title } : undefined;
};

export function prepareGoalsFragmentOffers(input: FragmentOffersInput, ports: GoalsFragmentPorts): FragmentActionOffer[] {
  const { fragment, request_id } = input;
  const goal = owningGoal(fragment);
  const offers: FragmentActionOffer[] = [];
  if (fragment.granularity !== "word" && fragment.granularity !== "objects" && fragment.targets.some(target => target.text.trim())) {
    const split = goalEntryActions.fragmentSplit;
    const summary = t.text("goals.split.proposal", { source: fragment.object.title || t.text("goals.split.selection") });
    offers.push({ offer_id: split.action.intake.intake_id, title: t.text("goals.actions.fragment-split.title"),
      action: { capability_id: split.capability_id }, input: { fragment, summary, idempotency_key: request_id },
      summary, editable: ["summary"] });
  }
  const done = fragment.targets.find(target => target.role === "task" || target.role === "list")?.text.trim();
  const cursor = goal && done ? ports.cursor(goal.id) : null;
  if (goal && done && cursor !== null) {
    const summary = t.text("goals.split.completed", { text: done });
    offers.push({ offer_id: "progress", title: t.text("goals.event-document-model.record-progress"), action: { capability_id: "goals.progress.record" },
      input: { goal_id: goal.id, idempotency_key: request_id, based_on_cursor: cursor, summary },
      summary: t.text("goals.split.record-progress", { goal: goal.title, progress: summary }), editable: ["summary", "next_step"] });
  }
  return offers;
}

/**
 * Where Goals' own work stands, for an outside Agent picking a session back up (batch 44 C7; it was the MCP app's `buildMcpResumeView`).
 * It derives no lifecycle facts: the order is the one the MCP view used — an open Goal waiting on a decision first, then one that can
 * record progress, other open ones, cancelled, completed; newer before older.
 */
export const goalsResumeSummaryAction = defineResumeSummaryAction("goals.resume.summary", ["goal"], "Goal resume summary", ["goals:read"]);

const STATUS_KEYS = {
  open: "goals.resume.status.open",
  completed: "goals.resume.status.completed",
  cancelled: "goals.resume.status.cancelled",
} as const satisfies Record<GoalEventDirectoryItem["work_status"], string>;
const STATUS_FALLBACK: Record<GoalEventDirectoryItem["work_status"], string> = { open: "In progress", completed: "Completed", cancelled: "Canceled" };
const rank = (goal: GoalEventDirectoryItem): number => {
  if (goal.work_status === "open" && goal.pending_decision_count > 0) return 0;
  if (goal.work_status === "open" && goal.can_record) return 1;
  if (goal.work_status === "open") return 2;
  if (goal.work_status === "cancelled") return 3;
  return 4;
};
const itemOf = (goal: GoalEventDirectoryItem, detail?: string | null): ResumeItem => ({
  subject: { kind: "goal", id: goal.goal_id },
  title: goal.title,
  next_hint: goal.next_hint,
  status_label: tryUiText(STATUS_KEYS[goal.work_status]) ?? STATUS_FALLBACK[goal.work_status],
  open: { surface: GOALS_PLUGIN_ID, id: goal.goal_id },
  ...(detail ? { detail } : {}),
});

/** The summary over all pages of the project's current Goals; totals and focus cover the complete directory, progress items are paged. */
export function goalsResumeSummary(
  directory: readonly GoalEventDirectoryItem[],
  readDetail?: (goalId: string) => string | null,
  page: PageRequest = {}, reader = "local",
): ResumeSummary {
  const goals = [...directory];
  const ordered = goals.sort((left, right) => rank(left) - rank(right) || right.updated_at.localeCompare(left.updated_at) || left.goal_id.localeCompare(right.goal_id));
  const focused = ordered[0] ?? null;
  const activeBrief = goals.filter(goal => goal.work_status === "open").sort((left, right) => right.updated_at.localeCompare(left.updated_at))[0] ?? focused;
  const focusDetail = activeBrief && readDetail ? readDetail(activeBrief.goal_id) : null;
  const live = goals.filter(goal => goal.work_status !== "cancelled");
  const progress = pageByKey(goals, page, 100, goal => goal.goal_id, reader, ["goals.resume"]);
  const done = live.filter(goal => goal.work_status === "completed").length;
  return {
    title: tryUiText("goals.directory.name") ?? "Goals",
    focus: focused ? itemOf(focused, focused.goal_id === activeBrief?.goal_id ? focusDetail : (readDetail ? readDetail(focused.goal_id) : null)) : null,
    next: ordered.filter(goal => goal.goal_id !== focused?.goal_id && goal.work_status !== "completed").slice(0, 5).map(goal => itemOf(goal)),
    progress: {
      total: live.length,
      done,
      next_cursor: progress.next_cursor,
      items: progress.items.map(goal => ({
        id: goal.goal_id,
        title: goal.title,
        status: goal.work_status,
        next_hint: goal.next_hint,
        pending_decision_count: goal.pending_decision_count,
        updated_at: goal.updated_at,
      })),
    },
  };
}

const stageInput = object({
  goal_id: { type: "string", maxLength: 256 },
  collection: { type: "string", enum: ["current", "archive", "trash"] },
  view: { type: "string" },
  projection: enumeration(["collection"]),
  route_kind: enumeration(["refresh", "momentum", "document"]),
}, []);

export interface GoalsStageData extends Pick<UiStageProjection, "presentation"> {
  collection: GoalsDocumentCollectionView;
  presentation_states: Array<{ goal_id: string; status: GoalPresentationStatus; requirements?: { satisfied: number; total: number } }>;
  selection: GoalDocumentCollection;
  selected: { goal_id: string; document: GoalEventDocumentView; review_version: string } | null;
  proposal_versions: Array<{ proposal_id: string; review_version: string }>;
  artifact_subject_id: string | null;
  route_error?: { status: 400 | 404; error: string; code?: string };
}

const snapshot = boardSnapshotSchema.properties as Record<string, ActionSchema>;
const inputs = array(object({ binding_id: text, goal_id: text, input_name: text, source_type: text, source_ref: text,
  snapshot_digest: nullable(text), state: enumeration(["proposed", "confirmed", "inactive"]), reason: text, created_by: text, created_at: text }));
// Journal payload is unknown in its original contract and must retain JSON primitives as well as objects.
const events = array(object({ seq: count, event_id: text, actor_id: text, type: text, object_type: text, object_id: text,
  reason: text, payload: {}, at: text }));
const itemFields = { goal: goalRecordSchema, status: enumeration(GOALS_PRESENTATION_STATES),
  display_status: enumeration(["continue", "in_progress", "blocked", "waiting_user", "waiting", "completed", "cancelled"]),
  status_label: text, main_action_label: text, action_summary: text, event_work: boolean,
  relations: snapshot.relations!, input_bindings: inputs,
  events, resolved_policy: goalPolicySchema, created_by: nullable(text) };
const items = array(object(itemFields, Object.keys(itemFields).filter(key => key !== "created_by")));
/** Version 2 (S8): the snapshot inside the collection no longer carries the board's name. */
export const goalsCollectionAction = goalAction<GoalsDocumentCollectionView>()(
  "goals.collection.read", "读取完整目标集合", "Reads active, archived, and trashed goals together with their relationships and bindings. Read-only.", "query", object({}),
  object({ snapshot: boardSnapshotSchema, active_goal_id: nullable(text), goals: items, archived_goals: items, trashed_goals: items,
    counts: object(Object.fromEntries(GOALS_PRESENTATION_STATES.map(status => [status, count]))), input_bindings: inputs, events }));

const stageRead = goalAction<GoalsStageData>()("goals.stage.read", "读取目标舞台",
  "Reads this project’s goals along with the selected goal’s details, relationships, and policy. Read-only.", "query",
  stageInput,
  object({
    collection: goalsCollectionAction.action.output_schema!,
    selection: { type: "string", enum: ["current", "archive", "trash"] },
    presentation_states: array(object({ goal_id: identifier, status: enumeration(goalPresentationStates),
      requirements: object({ satisfied: count, total: count }) }, ["goal_id", "status"])),
    selected: nullable(object({ goal_id: identifier, document: goalDocumentAction.action.output_schema!, review_version: text })),
    proposal_versions: array(object({ proposal_id: identifier, review_version: text })),
    artifact_subject_id: nullable(identifier),
    presentation: object({ title: text, open_stage: boolean, collection: enumeration(["current", "archive", "trash"]),
      address_item: object({ item_id: identifier, title: text, view: text }, ["item_id", "title"]),
    }, ["title", "open_stage", "collection"]),
    route_error: object({ status: { type: "number" }, error: { type: "string" }, code: { type: "string" } }, ["status", "error"]),
  }, ["collection", "selection", "presentation_states", "selected", "proposal_versions", "artifact_subject_id"]));

/** The stage read is for the person opening the page; identity is the existing action context, never request input. */
export const goalsStageAction = { ...stageRead, action: { ...stageRead.action, audiences: ["user" as const] } };

function stageError(projectId: string, error: { status: 400 | 404; error: string; code?: string }, selection: GoalDocumentCollection = "current"): GoalsStageData {
  return {
    collection: emptyGoalsDocumentCollection(projectId),
    presentation_states: [],
    selection,
    selected: null,
    proposal_versions: [],
    artifact_subject_id: null,
    route_error: error,
  };
}

function isCollection(value: string): value is GoalDocumentCollection {
  return value === "current" || value === "archive" || value === "trash";
}

function visibleList(membership: GoalsMembership, selection: GoalDocumentCollection) {
  return selection === "trash" ? membership.trashed_goals : selection === "archive" ? membership.archived_goals : membership.goals;
}

/**
 * Both reads run in the same Goals database window, with the existing collection and document owners. The selection needs only which
 * list each Goal is in, so the selected document is read before the whole collection is projected from the same membership.
 */
export function createGoalsStageActionHandler(ports: {
  membership(): GoalsMembership;
  collection(membership: GoalsMembership, capturePresentation: CaptureGoalPresentationStatus): GoalsDocumentCollectionView;
  document(goalId: string, acceptance?: GoalAcceptanceViews): GoalEventDocumentView;
}): ActionHandlerBinding {
  return bindPreparedGoalAction(goalsStageAction, (input, _caller, acceptance?: GoalAcceptanceViews) => {
    const membership = ports.membership();
    const projectId = membership.snapshot.board.project_id;
    let selection: GoalDocumentCollection;
    let goalId: string | undefined;
    let loadDocument = input.projection !== "collection";
    let routeError: GoalsStageData["route_error"];
    if (input.route_kind === "momentum") {
      const requested = input.view ?? input.collection ?? "current";
      if (requested !== "current" && requested !== "archive") return stageError(projectId, { status: 400, error: t.text("goals.error.progress-view") });
      selection = requested;
      goalId = input.goal_id?.trim() || "";
      loadDocument = false;
    } else if (input.route_kind === "refresh" || input.route_kind === "document") {
      const requested = input.view ?? input.collection ?? "current";
      if (!isCollection(requested)) return stageError(projectId, { status: 400, error: t.text("goals.error.goal-view") });
      selection = requested;
      const visible = visibleList(membership, selection);
      if (input.route_kind === "document") {
        goalId = input.goal_id ?? "";
        if (!goalId || !visible.some(item => item.goal.goal_id === goalId)) {
          return stageError(projectId, { status: 404, error: t.text("goals.error.not-found"), code: GOAL_NOT_FOUND }, selection);
        }
      } else {
        goalId = input.goal_id?.trim() || (selection === "current" ? membership.active_goal_id ?? undefined : visible[0]?.goal.goal_id);
      }
    } else {
      const requested = input.collection ?? "current";
      const resolved = resolveGoalsPageCollection({ collection: requested, ...(input.goal_id ? { goal_id: input.goal_id } : {}) }, membership);
      if ("error" in resolved) {
        routeError = { status: resolved.status, error: resolved.error };
        selection = requested;
        goalId = undefined;
        loadDocument = false;
      } else {
        selection = resolved.route.collection;
        // The current board highlights its active Goal, but opens a document only when one was requested.
        if (selection === "current" && !input.goal_id) loadDocument = false;
        const visible = visibleList(membership, selection);
        goalId = input.goal_id ?? (selection === "current" ? membership.active_goal_id ?? undefined : visible[0]?.goal.goal_id);
      }
    }
    const visible = visibleList(membership, selection);
    const item = goalId ? visible.find(candidate => candidate.goal.goal_id === goalId) : undefined;
    const document = loadDocument && item ? ports.document(item.goal.goal_id, acceptance) : null;
    const selected = document && item ? { goal_id: item.goal.goal_id, document, review_version: eventDecisionVersion(document.state) } : null;
    const presentation_states: GoalsStageData["presentation_states"] = [];
    const collection = ports.collection(membership, (id, status) => {
      const view = acceptance?.get(id);
      const counts = view?.counts;
      presentation_states.push({ goal_id: id, status: goalAcceptanceStatus(status, view),
        ...(counts?.total ? { requirements: { satisfied: counts.satisfied, total: counts.total } } : {}) });
    });
    return {
      collection,
      presentation_states,
      selection,
      selected,
      proposal_versions: collection.snapshot.goal_tree_proposals.filter(goalTreeProposalNeedsDecision)
        .map(proposal => ({ proposal_id: proposal.proposal_id, review_version: treeDecisionVersion(proposal) })),
      artifact_subject_id: selection !== "trash" ? (selected?.goal_id ?? null) : null,
      ...(routeError ? { route_error: routeError } : {}),
      ...(!routeError && !input.route_kind ? { presentation: goalStagePresentation(item, selection, input.goal_id) } : {}),
    };
  });
}
