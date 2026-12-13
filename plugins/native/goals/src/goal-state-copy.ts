import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GoalPresentationState } from "./tree-order.js";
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
