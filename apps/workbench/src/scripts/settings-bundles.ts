import { readFileSync } from "node:fs";

const readDist = (file: string, trim = false): string => {
  const text = readFileSync(new URL("../../dist/" + file, import.meta.url), "utf8");
  return trim ? text.trim() : text;
};

/** Bundled settings section and loader scripts built from `src/browser/` into `dist/`. */
export const CONNECTORS_SETTINGS_CLIENT_SCRIPT = readDist("settings-connectors-loader.js");
export const MCP_ACCESS_CLIENT_SCRIPT = readDist("settings-mcp-access.js");
export const MODEL_SETTINGS_CLIENT_SCRIPT = readDist("settings-models-loader.js");
export const PROJECT_SETTINGS_CLIENT_SCRIPT = readDist("settings-loader.js", true);
export const SETTINGS_REREAD_CLIENT_SCRIPT = readDist("settings-reread.js");
export const SETTINGS_UPDATE_CLIENT_SCRIPT = readDist("settings-update-client.js");
export const SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT = readDist("settings-view-height-client.js", true);
export const WEB_SERVICE_SETTINGS_SCRIPT = readDist("settings-web-service.js");
export const PROJECT_DIRECTORIES_CLIENT_SCRIPT = readDist("project-directories-client.js");
// Keep trailing newline intact so the global factory closes cleanly before the next program.
export const WRITE_CHECKERS_CLIENT_SCRIPT = readDist("write-checkers-client.js");
