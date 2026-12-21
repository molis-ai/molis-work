import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const WORKFLOWS_UI_CONTRIBUTION_ID = "io.molis.work.workflows.ui.v1";

export const workflowsUiContribution: UiPageContribution = definePrimaryPageContribution(WORKFLOWS_UI_CONTRIBUTION_ID, "工作流程");
