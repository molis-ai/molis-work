import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const DATASET_UI_CONTRIBUTION_ID = "io.molis.work.native.dataset.ui.v1";

export const datasetUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: DATASET_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "Dataset",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};
