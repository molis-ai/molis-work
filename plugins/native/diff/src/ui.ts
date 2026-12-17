import type { UiContributionDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const DIFF_UI_CONTRIBUTION_ID = "io.molis.work.native.diff.ui.v1";

export const diffUiDescriptor: UiContributionDeclaration = {
  contribution_id: DIFF_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "Diff",
  surfaces: [
    { surface_id: "comparison", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [],
};

export const diffUiContribution: UiPageContribution = { descriptor: diffUiDescriptor };
