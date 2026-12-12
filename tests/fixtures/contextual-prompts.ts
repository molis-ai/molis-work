import { CONTEXTUAL_NEXT, CONTEXTUAL_SURFACE } from "../../apps/local-host/dist/agent-definitions/system-prompts.js";

/** A unit-test port using the shipped texts. The HTTP integration test exercises changes through a real Home. */
export const shippedQuestions = { next: CONTEXTUAL_NEXT.body, surface: CONTEXTUAL_SURFACE.body };
export const questionPort = { revision: () => "shipped", text: () => ({ words: shippedQuestions, recordUse() {} }) };

export function selectionData(text: string) {
  const lines = text.split("\n");
  if (lines.length !== 4 || !lines[1]?.startsWith("BEGIN_") || lines[3] !== "END_" + lines[1].slice(6)) throw new Error("missing material boundary");
  const value = JSON.parse(lines[2]!);
  if (value.source !== "workbench.selection") throw new Error("unknown selection source");
  return value;
}
