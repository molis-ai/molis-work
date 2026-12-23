import type { UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import { definePrimaryPageContribution } from "@molis-ai/molis-work-plugin-sdk";

export const TODO_UI_CONTRIBUTION_ID = "io.molis.work.native.todo.ui.v1";

export const todoUiContribution: UiPageContribution = definePrimaryPageContribution(TODO_UI_CONTRIBUTION_ID, "待办");
