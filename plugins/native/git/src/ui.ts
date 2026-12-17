import type { UiContributionDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const GIT_UI_CONTRIBUTION_ID = "io.molis.work.native.git.ui.v1";

export const gitUiDescriptor: UiContributionDeclaration = {
  contribution_id: GIT_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "Git",
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [],
};

export const gitUiContribution: UiPageContribution = { descriptor: gitUiDescriptor };
