import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const TODO_UI_CONTRIBUTION_ID = "io.molis.work.native.todo.ui.v1";

export const todoUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: TODO_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "待办",
    surfaces: [
      { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    ],
    slots: [],
  },
};
