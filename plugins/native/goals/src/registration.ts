import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { createGoalsPlugin } from "./plugin.js";
import { GOALS_CLIENT_FACTORY_SCRIPT } from "./client.js";
import { GOALS_WORKBENCH_STYLESHEET } from "./workbench-styles.js";
import { goalsStageUiContribution } from "./page/workbench-stage.js";
import { goalsManifest, goalsContextUiContribution, goalsDialogsUiContribution, goalsDocumentUiContribution, goalsFactorsUiContribution, goalsMomentumUiContribution, goalsPolicyUiContribution, goalsProposalUiContribution, goalsRelationUiContribution, goalsStatusUiContribution, goalsTreeUiContribution } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: goalsManifest,
  create: createGoalsPlugin,
  package_name: "@molis-ai/molis-work-plugin-goals",
  factory_export: "createGoalsPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 19,
  contributions: [
    goalsStageUiContribution,
    goalsPolicyUiContribution,
    goalsProposalUiContribution,
    goalsRelationUiContribution,
    goalsTreeUiContribution,
    goalsMomentumUiContribution,
    goalsDocumentUiContribution,
    goalsContextUiContribution,
    goalsStatusUiContribution,
    goalsFactorsUiContribution,
    goalsDialogsUiContribution,
  ],
  stylesheet: GOALS_WORKBENCH_STYLESHEET,
  clientFactory: GOALS_CLIENT_FACTORY_SCRIPT,
  clientMounts: "surfaces",
};
