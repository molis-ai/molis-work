import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { WORK_BRIEF_SLOTS } from "./identity.js";

export const WORK_BRIEF_UI_CONTRIBUTION_ID = "io.molis.work.native.work-brief.ui";

export const workBriefUiContribution: UiPageContribution = {
  descriptor: {
    contribution_id: WORK_BRIEF_UI_CONTRIBUTION_ID,
    kind: "primary-page",
    label: "Work Brief",
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
    slots: Object.values(WORK_BRIEF_SLOTS).map(slot_id => ({ slot_id, accepts: [], accepts_forms: ["row"], max: slot_id === WORK_BRIEF_SLOTS.cite ? 8 : 12 })),
  },
};
