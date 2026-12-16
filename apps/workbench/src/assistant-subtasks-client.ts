import { readFileSync } from "node:fs";

let client: string | undefined;
export function renderMolisWorkAssistantSubtasksClientScript(): string {
  return client ??= readFileSync(new URL("./assistant-subtasks-bundle.js", import.meta.url), "utf8");
}
