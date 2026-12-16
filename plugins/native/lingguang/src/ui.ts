import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const LINGGUANG_UI_CONTRIBUTION_ID = "io.molis.work.lingguang.ui.v1";

export const lingguangUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: LINGGUANG_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "灵光",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
      // The same stage as a side panel tab: jot an idea down beside whatever else is open (specs/archive/side-panel).
      { surface_id: "side", target_slot_id: "workbench.side", format: "declarative-html" },
    ],
    slots: [],
  },
};
