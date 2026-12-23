import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

export const RISK_UI_CONTRIBUTION_ID = "io.molis.work.native.risk.ui";
/** Where the record shows each linked object: the shell draws it as its owner presents it, outside the page. */
const RISK_LINKS_SLOT = "risk.links";

export const riskUiContribution: UiPageContribution = definePrimaryPageContribution(RISK_UI_CONTRIBUTION_ID, "Risk", {
  surfaces: [
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "record", target_slot_id: "workbench.side", format: "declarative-html" },
  ],
  slots: [{ slot_id: RISK_LINKS_SLOT, accepts: [], accepts_forms: ["card"], max: 1 }],
});
