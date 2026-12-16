import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { IMAGES_UI_CONTRIBUTION_ID } from "./manifest.js";

export const imagesUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: IMAGES_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "图片",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};
