import type { UiContributionDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const SCHEDULE_UI_CONTRIBUTION_ID = "io.molis.work.native.schedule.ui.v1";

export const scheduleUiDescriptor: UiContributionDeclaration = {
  contribution_id: SCHEDULE_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "Schedule",
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
  slots: [],
};

export const scheduleUiContribution: UiPageContribution = { descriptor: scheduleUiDescriptor };
