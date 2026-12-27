import type { UiFormatTool, UiSayTool, UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";

// Built-in clients load after installLanguageText in their own Workbench frame.
// Standalone callers resolve #ui-text directly to text.js.
export * from "./text.js";
export const { t, say, format } = globalThis as typeof globalThis & {
  t: UiTextTool;
  say: UiSayTool;
  format: UiFormatTool;
};
