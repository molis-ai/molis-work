import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPreparedGoalAction, goalAction } from "./action-contract.js";
import { goalsCollectionAction } from "./collection-action.js";
import { goalDocumentAction, type GoalAcceptanceViews } from "./document-action.js";
import { emptyGoalsDocumentCollection, type GoalsDocumentCollectionView, type GoalsMembership } from "./document-collection.js";
import type { GoalEventDocumentView } from "./event-document-model.js";
import { arraySchema as array, nullableSchema as nullable } from "@molis-ai/molis-work-plugin-sdk";
import { goalTreeProposalNeedsDecision } from "./decision-groups.js";
import { treeDecisionVersion, eventDecisionVersion } from "./decision-offers.js";
import { goalStagePresentation } from "./collection-model.js";
import { identifier, object, enumeration, boolean, text } from "./contract/goal-actions.js";
import { GOAL_NOT_FOUND, resolveGoalsPageCollection, type GoalDocumentCollection } from "./document-routes.js";
import { goalAcceptanceStatus, goalPresentationStates, type CaptureGoalPresentationStatus, type GoalPresentationStatus } from "./presentation.js";

const stageInput = object({
  goal_id: { type: "string", maxLength: 256 },
  collection: { type: "string", enum: ["current", "archive", "trash"] },
  view: { type: "string" },
  projection: enumeration(["collection"]),
  route_kind: enumeration(["refresh", "momentum", "document"]),
}, []);

export interface GoalsStageData extends Pick<UiStageProjection, "presentation"> {
  collection: GoalsDocumentCollectionView;
  presentation_states: Array<{ goal_id: string; status: GoalPresentationStatus }>;
  selection: GoalDocumentCollection;
  selected: { goal_id: string; document: GoalEventDocumentView; review_version: string } | null;
  proposal_versions: Array<{ proposal_id: string; review_version: string }>;
  artifact_subject_id: string | null;
  route_error?: { status: 400 | 404; error: string; code?: string };
}

const stageRead = goalAction<GoalsStageData>()("goals.stage.read", "读取目标舞台",
  "Reads this project’s goals along with the selected goal’s details, relationships, and policy. Read-only.", "query",
  stageInput,
  object({
    collection: goalsCollectionAction.action.output_schema!,
    selection: { type: "string", enum: ["current", "archive", "trash"] },
    presentation_states: array(object({ goal_id: identifier, status: enumeration(goalPresentationStates) })),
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
    const collection = ports.collection(membership, (id, status) => presentation_states.push({ goal_id: id, status: goalAcceptanceStatus(status, acceptance?.get(id)) }));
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
