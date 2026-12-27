import type { AssistantPendingReview, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { codeLanguage, codeTokens, growCodeTokens } from "@molis-ai/molis-work-plugin-sdk/highlight";
import { citedPositionsBy, say as uiSay } from "@molis-ai/molis-work-plugin-sdk/ui";
import { assistantCodeColours } from "./assistant-code-grow.js";
import { renderAssistantTextHtml, streamAssistantText } from "../../assistant-text-html.js";
import type { AssistantReviewDisplay } from "@molis-ai/molis-work-ui-host";
import { renderAssistantAskedFromHtml, renderAssistantReviewHtml, renderAssistantUnsettledHtml } from "../../assistant-text-html.js";
import type { AssistantTextPorts } from "../../assistant-text-html.js";
// The SDK's tokenizer is consumed here on the Host, never serialized into the Assistant's browser script.
const assistantGrownTokens = assistantCodeColours(growCodeTokens, codeTokens);
export const assistantTextHtml = (text: string, objects: AssistantWorkView["objects"], say: AssistantTextPorts["say"], materials?: AssistantTextPorts["materials"]): string =>
  renderAssistantTextHtml(text, { objects, say, materials, language: codeLanguage, tokens: assistantGrownTokens });
export const assistantTextStream = (objects: AssistantWorkView["objects"], say: AssistantTextPorts["say"], materials?: AssistantTextPorts["materials"]) =>
  streamAssistantText({ objects, say, materials, language: codeLanguage, tokens: assistantGrownTokens });
/** Which of a round's materials its replies cite, by position: read by the renderer that marks them on the page. */
export const assistantCitedMaterials = citedPositionsBy((text, { citations }) => renderAssistantTextHtml(text, { objects: [], say: () => "",
  materials: citations.sources.map(source => ({ title: "", ...(source ? { citation: source } : {}) })), cited: citations.label, language: () => "", tokens: () => [] }));
export const assistantReviewHtml = (review: AssistantPendingReview, say: AssistantTextPorts["say"], display?: AssistantReviewDisplay): string =>
  renderAssistantReviewHtml(review, { objects: [], say, language: codeLanguage, tokens: codeTokens }, uiSay.text, display);
export const assistantAskedFromHtml = (from: { work_id: string; title: string; by?: string }): string => renderAssistantAskedFromHtml(from, uiSay.text);
export const assistantUnsettledHtml = (write: Parameters<typeof renderAssistantUnsettledHtml>[0], say: AssistantTextPorts["say"], display?: AssistantReviewDisplay): string =>
  renderAssistantUnsettledHtml(write, { objects: [], say, language: codeLanguage, tokens: codeTokens }, uiSay.text, display);
