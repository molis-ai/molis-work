import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { todoManifest, TODO_CLIENT_FACTORY_SCRIPT, TODO_STYLES, todoUiContribution, createTodoPlugin } from "./index.js";

/**
 * This plugin's entry in the built-in catalog (W5-02). `node scripts/generate-plugin-registry.mjs` lists it in
 * apps/workbench/src/builtin-plugins.ts; change the entry here, then regenerate.
 */
export const registration: PluginRegistration = {
  manifest: todoManifest,
  create: createTodoPlugin,
  package_name: "@molis-ai/molis-work-plugin-todo",
  factory_export: "createTodoPlugin",
};

/** This plugin's own workbench entry: its stage contributions, frame stylesheet and page client. */
export const workbench: PluginWorkbenchRegistration = {
  order: 14,
  contributions: [todoUiContribution],
  stylesheet: TODO_STYLES,
  clientFactory: TODO_CLIENT_FACTORY_SCRIPT,
};
