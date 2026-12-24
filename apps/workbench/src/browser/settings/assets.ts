// The same allowlist drives the build, the loader and the Host. Only these page programs are served.
export const settingsEntries = {
  models: "models/entry",
  connectors: "connectors/entry",
  assistant: "assistant/entry",
  prompts: "prompts",
  diagnostics: "diagnostics",
  plugins: "plugins/entry",
  guidance: "project/guidance",
  project: "project/entry",
  crossSpace: "cross-space",
  sync: "sync/entry",
  storage: "storage/entry",
  usage: "usage/entry",
  notifications: "notifications/entry",
  // The list, the banner and 以后再说 of a workbench page (browser/notifications/loader.ts), served the same way.
  notices: "../notifications/entry",
} as const;
export type SettingsEntry = keyof typeof settingsEntries;
export const settingsPath = (entry: SettingsEntry) => "/assets/molis-work-settings-" + entry + ".js";
