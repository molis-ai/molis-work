// The same allowlist drives the build, the loader and the Host. Only these page programs are served.
export const settingsEntries = {
  models: "models/entry",
  connectors: "connectors/entry",
  assistant: "assistant/entry",
  prompts: "prompts",
  diagnostics: "diagnostics",
  plugins: "plugins/entry",
  // The trusted sheet over a plugin page is loaded only when a package is offered.
  packageInstall: "../plugin-frame/install-entry",
  // What stays open about a version that took another's place, over the plugin's page or instead of it.
  version: "../plugin-frame/version-entry",
  guidance: "project/guidance",
  project: "project/entry",
  crossSpace: "cross-space",
  sync: "sync/entry",
  storage: "storage/entry",
  deleted: "deleted/entry",
  usage: "usage/entry",
  subscription: "subscription/entry",
  notifications: "notifications/entry",
  checks: "checks/entry",
  names: "names/entry",
  // The first meeting (117-6): over the first run's page, and again from Settings › Names.
  meet: "../meet/entry",
  proactive: "proactive/entry",
  // The list, the banner and 以后再说 of a workbench page (browser/notifications/loader.ts), served the same way.
  notices: "../notifications/entry",
  // The matters page and the line beside a page it leads to (browser/matters/loader.ts).
  matters: "../matters/entry",
  // What the Assistant says by itself: one opened in the circle's list and the line that speaks up (browser/suggestions/loader.ts).
  suggestions: "../suggestions/entry",
} as const;
export type SettingsEntry = keyof typeof settingsEntries;
export const settingsPath = (entry: SettingsEntry) => "/assets/molis-work-settings-" + entry + ".js";
