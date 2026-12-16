import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const FORM_UI_CONTRIBUTION_ID = "io.molis.work.native.form.ui.v1";

export const formUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: FORM_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "Forms",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};
