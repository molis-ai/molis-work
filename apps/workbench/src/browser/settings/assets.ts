// The same allowlist drives the build, the loader and the Host. Only these page programs are served.
export const settingsEntries = {
  models: "models/entry",
  connectors: "connectors/entry",
  assistant: "assistant/entry",
  prompts: "prompts",
  diagnostics: "diagnostics",
  webSearch: "web-search",
  plugins: "plugins/entry",
  guidance: "project/guidance",
  project: "project/entry",
  crossSpace: "cross-space",
  sync: "sync/entry",
  storage: "storage/entry",
  usage: "usage/entry",
} as const;
export type SettingsEntry = keyof typeof settingsEntries;
export const settingsPath = (entry: SettingsEntry) => "/assets/molis-work-settings-" + entry + ".js";
