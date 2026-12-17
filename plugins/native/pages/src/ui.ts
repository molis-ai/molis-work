import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const PAGES_UI_CONTRIBUTION_ID = "io.molis.work.native.pages.ui.v1";

export const pagesUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: PAGES_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "Pages",
    surfaces: [
      { surface_id: "comments", target_slot_id: "workbench.side", format: "declarative-html" },
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};
