import type { GoalRecord } from "./contract/goals.js";
import type { GoalsTreeItem } from "./tree-ui-model.js";
import type { GoalEventDocumentView } from "./event-document-model.js";

export interface GoalsDocumentItem extends GoalsTreeItem {
  goal: GoalsTreeItem["goal"] & Pick<GoalRecord, "outcome" | "why" | "business_logic" | "in_scope" | "out_of_scope" | "constraints" | "required_inputs" | "promised_outputs" | "definition_state" | "updated_at" | "accepted_by" | "archived_at" | "trashed_at" | "trashed_by" | "acceptance_criteria">;
  main_action_label: string;
  action_summary: string;
  events: ReadonlyArray<{ type: string; actor_id: string; reason: string }>;
  event_work?: boolean;
  /** Materials bound to this Goal (Goal-owned receipts); counted in the Goal info entry. */
  input_bindings?: ReadonlyArray<{ state: string; source_type: string }>;
  /** 成果 versions this Goal hands in (artifact-positioning F6); counted in the Goal info entry. */
  artifact_outputs?: number;
  /** 成果 versions this Goal fixed as inputs; counted with its followed materials as 「输入」. */
  artifact_inputs?: ReadonlyArray<unknown>;
}
export interface GoalsDocumentContext {
  activeGoalId: string | null;
  decisionCount: number;
  relatedWorkHtml: string;
  artifactHtml: string;
  coverageHtml: string;
  decisionHtml?: string;
  eventDocument?: GoalEventDocumentView | null;
  /** The Goal this one is part of (its active `part_of`), linked at the top of the document. */
  parent?: { goal_id: string; title: string } | null;
  /** The Goals that are part of this one, in tree order, each with its status already drawn. */
  children?: ReadonlyArray<{ goal_id: string; title: string; status_html: string; done: boolean }>;
}
export interface GoalsDocumentUiPrimitives {
  eventReviewVersion(goalId: string): string;
  translate(text: string, values?: Record<string, string | number>): string;
  escapeHtml(value: unknown): string;
  formatDate(value: string | null | undefined): string;
  icon(name: "archive" | "user" | "waiting" | "blocked" | "clipboard" | "terminal" | "check" | "arrow" | "target" | "refresh" | "more" | "plus" | "activity" | "link" | "history" | "x" | "tune" | "trash" | "chevron-down" | "chevron-left" | "chevron-right"): string;
  renderVisibleGoalStatus(item: Pick<GoalsDocumentItem, "status" | "display_status">): string;
  renderStatus(status: "trashed"): string;
  sectionHeading(iconName: "archive" | "book" | "refresh", title: string, description?: string): string;
}
