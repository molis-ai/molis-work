import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { ISSUES_UI_CONTRIBUTION_ID } from "./manifest.js";

export { ISSUES_STYLES } from "./styles.js";

export const issuesUiContribution: UiPageContribution = definePrimaryPageContribution(ISSUES_UI_CONTRIBUTION_ID, "Issue", {
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "capture", target_slot_id: "workbench.side", format: "declarative-html" },
  ],
});
