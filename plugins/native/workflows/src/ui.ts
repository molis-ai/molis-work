import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const WORKFLOWS_UI_CONTRIBUTION_ID = "io.molis.work.workflows.ui.v1";

export const workflowsUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: WORKFLOWS_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "workflows.page.title",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};
