import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

/** A pencil marks a document annotation. The speech bubble belongs to project discussion. */
export const PAGES_COMMENT_ICON = "edit";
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
