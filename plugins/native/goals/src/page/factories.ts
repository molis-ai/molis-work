import { GOALS_CONTEXT_UI_CONTRIBUTION_ID, GOALS_CONTEXT_UI_SURFACES, type GoalsContextRenderer } from "../context-ui.js";
import type { GoalsContextUiPrimitives } from "../context-ui-model.js";
import { GOALS_DIALOGS_UI_CONTRIBUTION_ID, GOALS_DIALOGS_UI_SURFACES, type GoalsDialogsRenderer, type GoalsDialogPrimitives } from "../dialogs-ui.js";
import { GOALS_DOCUMENT_UI_CONTRIBUTION_ID, GOALS_DOCUMENT_UI_SURFACES, type GoalsDocumentRenderer } from "../document-ui.js";
import type { GoalsDocumentUiPrimitives } from "../document-ui-model.js";
import { GOALS_FACTORS_UI_CONTRIBUTION_ID, GOALS_FACTORS_UI_SURFACE, type GoalsFactorsRenderer, type GoalsFactorsPrimitives } from "../factors-ui.js";
import { GOALS_MOMENTUM_UI_CONTRIBUTION_ID, GOALS_MOMENTUM_UI_SURFACES, type GoalsMomentumRenderer } from "../momentum-ui.js";
import type { GoalsMomentumUiPrimitives } from "../momentum-ui-model.js";
import { GOALS_POLICY_UI_CONTRIBUTION_ID, GOALS_POLICY_UI_SURFACES, type GoalsPolicyRenderer } from "../policy-ui.js";
import type { GoalsPolicyUiPrimitives } from "../policy-ui-model.js";
import { GOALS_PROPOSAL_UI_CONTRIBUTION_ID, GOALS_PROPOSAL_UI_SURFACES, type GoalsProposalRenderer } from "../proposal-ui.js";
import type { GoalsProposalUiPrimitives } from "../proposal-ui-model.js";
import { GOALS_RELATION_UI_CONTRIBUTION_ID, GOALS_RELATION_UI_SURFACES, type GoalsRelationRenderer } from "../relation-ui.js";
import type { GoalsRelationUiPrimitives } from "../relation-ui-model.js";
import { GOALS_STATUS_UI_CONTRIBUTION_ID, GOALS_STATUS_UI_SURFACES, type GoalsStatusRenderer, type GoalsStatusPrimitives } from "../status-ui.js";
import { createTreeRenderer } from "../tree-ui.js";
import type { MountSurface } from "./ports.js";
import { surfaceRenderer, surfaceRenderers } from "./surfaces.js";

/** The tree is part of the stage and its refresh fragment. Only contributions need a mount. */
export function createGoalsRendererFactories(mount: MountSurface) {
  return {
    proposal: surfaceRenderers<GoalsProposalRenderer, GoalsProposalUiPrimitives>(mount, GOALS_PROPOSAL_UI_CONTRIBUTION_ID, GOALS_PROPOSAL_UI_SURFACES),
    policy: surfaceRenderers<GoalsPolicyRenderer, GoalsPolicyUiPrimitives>(mount, GOALS_POLICY_UI_CONTRIBUTION_ID, GOALS_POLICY_UI_SURFACES),
    relation: surfaceRenderers<GoalsRelationRenderer, GoalsRelationUiPrimitives>(mount, GOALS_RELATION_UI_CONTRIBUTION_ID, GOALS_RELATION_UI_SURFACES),
    tree: createTreeRenderer,
    momentum: surfaceRenderers<GoalsMomentumRenderer, GoalsMomentumUiPrimitives>(mount, GOALS_MOMENTUM_UI_CONTRIBUTION_ID, GOALS_MOMENTUM_UI_SURFACES),
    document: surfaceRenderers<GoalsDocumentRenderer, GoalsDocumentUiPrimitives>(mount, GOALS_DOCUMENT_UI_CONTRIBUTION_ID, GOALS_DOCUMENT_UI_SURFACES),
    context: surfaceRenderers<GoalsContextRenderer, GoalsContextUiPrimitives>(mount, GOALS_CONTEXT_UI_CONTRIBUTION_ID, GOALS_CONTEXT_UI_SURFACES),
    status: surfaceRenderers<GoalsStatusRenderer, GoalsStatusPrimitives>(mount, GOALS_STATUS_UI_CONTRIBUTION_ID, GOALS_STATUS_UI_SURFACES),
    factors: surfaceRenderer<GoalsFactorsRenderer, GoalsFactorsPrimitives>(mount, GOALS_FACTORS_UI_CONTRIBUTION_ID, GOALS_FACTORS_UI_SURFACE),
    dialogs: surfaceRenderers<GoalsDialogsRenderer, GoalsDialogPrimitives>(mount, GOALS_DIALOGS_UI_CONTRIBUTION_ID, GOALS_DIALOGS_UI_SURFACES),
  };
}
export type GoalsRendererFactories = ReturnType<typeof createGoalsRendererFactories>;
