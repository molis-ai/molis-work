import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const COGNIA_UI_CONTRIBUTION_ID = "io.molis.work.cognia.ui.v1";
export const cogniaUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: COGNIA_UI_CONTRIBUTION_ID, kind: "primary-page", label: "Cognia", slots: [],
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
  },
};
