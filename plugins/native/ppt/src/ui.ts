import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const PPT_UI_CONTRIBUTION_ID = "io.molis.work.native.ppt.ui.v1";

export const pptUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: PPT_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "PPT",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};
