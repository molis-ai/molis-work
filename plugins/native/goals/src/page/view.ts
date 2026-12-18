import type { GoalsInputBinding, GoalsDocumentView } from "../document-view.js";
import type { GoalsDecisionEvent } from "../decision-view.js";
import type { GoalPresentationState } from "../tree-order.js";
import type { BoardSnapshot } from "../contract/goals.js";

/** Goals view assembled from the authorized stage data and the frame’s project context. */
export interface GoalsPageView {
  snapshot: BoardSnapshot;
  project: { project_id: string; display_name: string } | null;
  /** Empty only for in-process test fixtures; normal Web URLs are project-scoped. */
  route_prefix: string;
  demo: boolean;
  active_goal_id: string | null;
  goals: GoalsDocumentView[];
  archived_goals: GoalsDocumentView[];
  trashed_goals: GoalsDocumentView[];
  counts: Record<GoalPresentationState, number>;
  input_bindings: GoalsInputBinding[];
  events: GoalsDecisionEvent[];
}
