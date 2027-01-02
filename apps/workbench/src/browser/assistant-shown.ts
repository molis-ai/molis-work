import { assistantSymbol } from "../assistant-face.js";
import { type AssistantShown, DEFAULT_ASSISTANT_IDENTITY } from "@molis-ai/molis-work-contracts/services/assistant-identity";

/**
 * The document's Assistant, as the Host wrote it into the page (`assistant-shown.ts` of the renderer). The element is what every script of
 * the page reads, so a name given in this page is the next sentence's. The conversation
 * draws itself again on `ASSISTANT_SHOWN_EVENT`; what else was drawn before keeps the old one until the page loads again, as with a language.
 */
export const ASSISTANT_SHOWN_EVENT = "molis-work:assistant-shown";
const META = 'meta[name="molis-work-assistant"]';
let read: { readonly content: string; readonly shown: AssistantShown } | undefined;

export function pageAssistant(): AssistantShown {
  const content = document.querySelector<HTMLMetaElement>(META)?.content;
  if (!content) return DEFAULT_ASSISTANT_IDENTITY;
  if (read?.content !== content) read = { content, shown: JSON.parse(content) as AssistantShown };
  return read.shown;
}

export function showAssistant({ name, face, picture }: AssistantShown): void {
  const meta = document.querySelector<HTMLMetaElement>(META) ?? document.head.appendChild(Object.assign(document.createElement("meta"), { name: "molis-work-assistant" }));
  meta.content = JSON.stringify({ name, face, picture });
  const drawn = document.getElementById("icon-assistant"), symbol = assistantSymbol({ face, picture });
  if (drawn && symbol) {
    const next = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${symbol}</svg>`, "image/svg+xml").documentElement.firstElementChild!;
    drawn.replaceWith(document.importNode(next, true));
  }
  document.dispatchEvent(new CustomEvent(ASSISTANT_SHOWN_EVENT));
}
