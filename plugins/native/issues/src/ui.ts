import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { ISSUES_UI_CONTRIBUTION_ID } from "./manifest.js";

export { ISSUES_STYLES } from "./styles.js";

export const issuesUiContribution: UiPageContribution = {
  descriptor: { contribution_id: ISSUES_UI_CONTRIBUTION_ID, kind: "primary-page", label: "Issue",
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
      { surface_id: "capture", target_slot_id: "workbench.side", format: "declarative-html" }], slots: [] },
};
