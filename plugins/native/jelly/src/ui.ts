import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const JELLY_UI_CONTRIBUTION_ID = "io.molis.work.jelly.ui.v1";

export const jellyUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: JELLY_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "Jelly",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};
