import type { PluginWorkbenchRegistration, PluginRegistration } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { RECURRENCE_EDITOR_STYLES } from "@molis-ai/molis-work-plugin-sdk/ui";
import { todoManifest, TODO_STYLES, todoUiContribution, createTodoPlugin } from "./index.js";

/** Build input for this package. The application loads its installed files. */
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
  stylesheet: RECURRENCE_EDITOR_STYLES + TODO_STYLES,
  clientFactory: new URL("./client.mjs", import.meta.url),
};
