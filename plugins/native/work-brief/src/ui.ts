import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { WORK_BRIEF_SLOTS } from "./model.js";

export const WORK_BRIEF_UI_CONTRIBUTION_ID = "io.molis.work.native.work-brief.ui";

export const workBriefUiContribution: UiPageContribution = definePrimaryPageContribution(WORK_BRIEF_UI_CONTRIBUTION_ID, "Work Brief", {
  slots: Object.values(WORK_BRIEF_SLOTS).map(slot_id => ({ slot_id, accepts: [], accepts_forms: ["row"], max: slot_id === WORK_BRIEF_SLOTS.cite ? 8 : 12 })),
});
