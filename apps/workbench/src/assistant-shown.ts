import { type AssistantShown, DEFAULT_ASSISTANT_IDENTITY } from "@molis-ai/molis-work-contracts/services/assistant-identity";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";

/** What a page reads its Assistant from: the language script fills names with it, and every face is drawn from it. */
export const ASSISTANT_SHOWN_META = "molis-work-assistant";

let source: () => AssistantShown = () => DEFAULT_ASSISTANT_IDENTITY;
/** The Host says who the Assistant is in the Home a request serves. The component board and tests have none, and draw the unnamed one. */
export function provideAssistantShown(read: () => AssistantShown): void { source = read; }

export function assistantShown(): AssistantShown {
  const { name, face, picture } = source();
  return { name, face, picture };
}

/** Before the language script, which runs at once. Nothing is written for one nobody has met. */
export function renderAssistantShown(): string {
  const shown = assistantShown();
  return shown.name || shown.face ? `<meta name="${ASSISTANT_SHOWN_META}" content="${escapeHtml(JSON.stringify(shown))}">` : "";
}
