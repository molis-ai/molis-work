import type { UiContributionDeclaration, UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";

export const CODING_UI_CONTRIBUTION_ID = "io.molis.work.native.coding.ui.v1";
export const CODING_SETTINGS_UI_CONTRIBUTION_ID = "io.molis.work.native.coding.settings.v1";

export const codingUiDescriptor: UiContributionDeclaration = {
  contribution_id: CODING_UI_CONTRIBUTION_ID,
  kind: "primary-page",
  label: "Coding",
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "tasks", target_slot_id: "workbench.side", format: "declarative-html" },
  ],
  slots: [],
};

export const codingUiContribution: UiPageContribution = { descriptor: codingUiDescriptor };

export const codingSettingsDescriptor: UiContributionDeclaration = {
  contribution_id: CODING_SETTINGS_UI_CONTRIBUTION_ID,
  kind: "settings-page",
  label: "Coding",
  surfaces: [
    { surface_id: "settings", target_slot_id: "workbench.settings", format: "declarative-html" },
  ],
  slots: [],
};

export const codingSettingsContribution: UiPageContribution = { descriptor: codingSettingsDescriptor };
