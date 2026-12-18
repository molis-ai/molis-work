import type { GoalsContextUiPrimitives } from "./context-ui-model.js";
import { createGoalContextRecordsRenderer } from "./context-records-ui.js";
import { createGoalContextCoverageRenderer } from "./context-coverage-ui.js";

export function createContextRenderer(primitives: GoalsContextUiPrimitives) {
  const { renderAcceptanceSummary } = createGoalContextRecordsRenderer(primitives);
  const { renderChildProgress, renderContractCoverage } = createGoalContextCoverageRenderer(primitives);
  return { renderAcceptanceSummary, renderChildProgress, renderContractCoverage };
}
