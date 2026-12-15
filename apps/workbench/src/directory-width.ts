import { readFileSync } from "node:fs";
export { directoryWidth } from "./browser/shell/directory-width.js";

const restoreWidth = readFileSync(new URL("./restore-width.js", import.meta.url), "utf8").trim();

/** The session's directory preference applies before the workspace paints. */
export function directoryWidthPreferenceScript(projectId: string, collection: "current" | "archive" | "trash"): string {
  return projectId ? restoreWidth + "(" + JSON.stringify(projectId).replaceAll("<", "\\u003c") + "," + JSON.stringify(collection) + ");" : "";
}
