import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

export const PPT_UI_CONTRIBUTION_ID = "io.molis.work.native.ppt.ui.v1";

export const pptUiContribution: UiPageContribution = definePrimaryPageContribution(PPT_UI_CONTRIBUTION_ID, "PPT");
