import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { redactText, screenInbound } from "@prologue/sdk";

/**
 * Screen material before it leaves the machine for a model (specs/archive/contextual-interaction §4.2): secret-shaped text and
 * absolute paths are redacted with Prologue's own rules; instruction-shaped wording is reported, and stays data.
 * The notes go into receipts; the text itself is not kept.
 */
export function screenModelMaterial(text: string): { text: string; notes: string[] } {
  const redacted = redactText(text);
  const notes: string[] = [];
  if (redacted !== text) notes.push(tryUiText("workbench.agent-host.screening.redacted") ?? "Removed content that looked like secrets, credentials, or local paths");
  for (const reason of screenInbound(redacted).reasons) notes.push(tryUiText("workbench.agent-host.screening.instruction", { rule: reason.rule }) ?? `Text resembling instructions (${reason.rule}) was treated as data`);
  return { text: redacted, notes };
}
