import type { GoalEventStateView } from "./contract/goal-events.js";
import type { GoalRecord } from "./contract/goals.js";
import { t as uiText, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalDisplayStatus, GoalPresentationState } from "./view-models.js";

/**
 * Whether `value` holds at most `limit` characters (code points): one character may take two UTF-16 units, so a string of more than
 * `limit * 2` units is over the limit whatever it holds and only a shorter one is spread. Bounds a progress report's source reference.
 */
export function withinCharacters(value: string, limit: number): boolean {
  return value.length <= limit * 2 && [...value].length <= limit;
}

/**
 * The text `goals.subject.read` gives for one Goal: what it is for and what has been settled, as facts only.
 * A confirmed breakdown and the parent's own completion are separate facts.
 */
export function goalSubjectText(goal: GoalRecord, state: GoalEventStateView): string {
  const parent = goal.decomposition_state === "closed_compound" && !state.owner;
  return [
    state.intent.title, state.intent.why, state.intent.business_logic, goal.outcome,
    `Current work status: ${state.work_status}`,
    parent ? "This parent goal has a confirmed breakdown into child goals." : "",
    state.agreement.outcome ? `Current agreement: ${state.agreement.outcome}` : "",
    state.progress_summary?.summary, state.progress_summary?.next_step ? `Next step: ${state.progress_summary.next_step}` : "",
    state.pending_decisions.length ? `Pending decisions: ${state.pending_decisions.map(item => item.question).join("; ")}` : "",
    state.current_decisions.length ? `Settled decisions: ${state.current_decisions.map(item => item.conclusion).join("; ")}` : "",
  ].filter(Boolean).join("\n\n");
}

/**
 * Shared field, state and form mapping for the Goal’s declared presentation and the browser tree. An open Goal is under way: its ring
 * spins (`running`) for as long as it is open, as on the Goals page and in the directory (the person's decision, 2026-12-18).
 */
export const goalObject = {
  kind: "goal",
  fields: [{ key: "title", role: "title" }, { key: "status", role: "status" }, { key: "updated_at", role: "updated_at" }, { key: "summary", role: "summary" }],
  status: { field: "status", map: { open: { ring: "running" }, completed: { ring: "done" }, cancelled: { ring: "cancelled" },
    pending_decision: { ring: "answer", attention: "needs_decision" }, pending_acceptance: { ring: "answer", attention: "needs_acceptance" },
    changed_after_completion: { ring: "done", attention: "needs_acceptance" } } },
  forms: { chip: { fields: ["title"] }, row: { fields: ["title", "status", "updated_at"] },
    card: { fields: ["title", "status", "updated_at", "summary"] }, peek: { fields: ["title", "status", "updated_at", "summary"] } },
  text: { lines: ["title", "status", "updated_at", "summary"] },
} as const;

export type GoalStatusTranslate = (text: string, values?: Record<string, string | number>) => string;
export interface ParentCompletionExplanation {
    label: string;
    meaning: string;
    tone: "progress";
}
export function createGoalStateExplainer(_readText: GoalStatusTranslate) {
    function explainParentCompletion(_goal: Pick<GoalRecord, "definition_state" | "decomposition_state" | "decomposition_review" | "fulfillment_state">, completedChildren: number, totalChildren: number): ParentCompletionExplanation {
        return {
            label: uiText.text("goals.goal-state-explanation.child-goal-progress"),
            meaning: uiText.text("goals.goal-state-explanation.done-total-child-goals-complete-each-goal-closes", {
                done: completedChildren,
                total: totalChildren,
            }),
            tone: "progress",
        };
    }
    return { explainWorkState, explainParentCompletion };
}

export const GOAL_DISPLAY_STATUSES: readonly GoalDisplayStatus[] = [
  "continue",
  "in_progress",
  "waiting_user",
  "waiting",
  "blocked",
  "completed",
  "cancelled",
];

export const WORK_STATE_LABEL = {
  waiting_for_human: "goals.state-waiting-for-human.label",
  executing: "goals.state-executing.label",
  execution_blocked: "goals.state-execution-blocked.label",
  execution_pending: "goals.state-execution-pending.label",
  satisfied: "goals.state-satisfied.label",
  invalidated: "goals.state-invalidated.label",
  trashed: "goals.state-trashed.label",
  archived: "goals.state-archived.label",
} as const;

const MEANING = {
  waiting_for_human: "goals.state-waiting-for-human.meaning",
  executing: "goals.state-executing.meaning",
  execution_blocked: "goals.state-execution-blocked.meaning",
  execution_pending: "goals.state-execution-pending.meaning",
  satisfied: "goals.state-satisfied.meaning",
  invalidated: "goals.state-invalidated.meaning",
  trashed: "goals.state-trashed.meaning",
  archived: "goals.state-archived.meaning",
} as const;

const NEXT_ACTION = {
  waiting_for_human: "goals.state-waiting-for-human.next-action",
  executing: "goals.state-executing.next-action",
  execution_blocked: "goals.state-execution-blocked.next-action",
  execution_pending: "goals.state-execution-pending.next-action",
  satisfied: "goals.state-satisfied.next-action",
  invalidated: "goals.state-invalidated.next-action",
  trashed: "goals.state-trashed.next-action",
  archived: "goals.state-archived.next-action",
} as const;

const HOW_TO_CONTINUE = {
  waiting_for_human: "goals.state-waiting-for-human.how-to-continue",
  executing: "goals.state-executing.how-to-continue",
  execution_blocked: "goals.state-execution-blocked.how-to-continue",
  execution_pending: "goals.state-execution-pending.how-to-continue",
  satisfied: "goals.state-satisfied.how-to-continue",
  invalidated: "goals.state-invalidated.how-to-continue",
  trashed: "goals.state-trashed.how-to-continue",
  archived: "goals.state-archived.how-to-continue",
} as const;

const ACTION_KIND = {
  waiting_for_human: "decide",
  executing: "view_progress",
  execution_blocked: "resolve_blocker",
  execution_pending: "start",
  satisfied: "archive",
  invalidated: "none",
  trashed: "restore",
  archived: "restore",
} as const;

export const workStateLabel = (state: GoalPresentationState) => t.text(WORK_STATE_LABEL[state]);

export function explainWorkState(state: GoalPresentationState): WorkStateExplanation {
  return {
    label: workStateLabel(state),
    meaning: t.text(MEANING[state]),
    nextAction: t.text(NEXT_ACTION[state]),
    howToContinue: t.text(HOW_TO_CONTINUE[state]),
    actionKind: ACTION_KIND[state],
  };
}

const STATUS_LABELS: Record<GoalDisplayStatus, string> = {
  continue: WORK_STATE_LABEL.execution_pending,
  in_progress: WORK_STATE_LABEL.executing,
  waiting_user: WORK_STATE_LABEL.waiting_for_human,
  waiting: "goals.action-presentation.waiting",
  blocked: WORK_STATE_LABEL.execution_blocked,
  completed: WORK_STATE_LABEL.satisfied,
  cancelled: WORK_STATE_LABEL.invalidated,
};

export function createGoalActionPresenter(_L: GoalStatusTranslate) {
  function goalDisplayStatusLabel(status: GoalDisplayStatus): string {
    return uiText.text(STATUS_LABELS[status]);
  }
  return { goalDisplayStatusLabel };
}

export interface WorkStateExplanation {
  label: string;
  meaning: string;
  nextAction: string;
  howToContinue: string;
  actionKind:
    | "decide"
    | "start"
    | "view_progress"
    | "resolve_blocker"
    | "archive"
    | "restore"
    | "none";
}
