import type { FragmentActionOffer, FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { passageDraft } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * 「存为文档」 for what the person has in hand (context-program §21.10): the whole input of `pages.create` from a passage, with no
 * model. The title is the heading the passage is under, else its own first line, kept whole; the text is the passage as it was
 * selected, and the last line says where it came from. A blank selection, one word and whole objects give nothing: there is no
 * document in them.
 */
export const PAGES_DOCUMENT_INTAKE = "document";

export function preparePagesIntakeOffers(input: FragmentOffersInput): FragmentActionOffer[] {
  const draft = passageDraft(input);
  if (!draft) return [];
  const { title, source } = draft;
  const content = input.fragment.targets.map(part => ({
    ...(part.role === "heading" ? { type: "heading", attrs: { level: 2 } } : { type: "paragraph" }),
    content: part.text ? [{ type: "text", text: part.text }] : [],
  }));
  if (source) content.push({ type: "paragraph", content: [
    { type: "text", text: tryUiText("pages.intake.source", { source }) ?? `摘自『${source}』` },
  ] });
  const verb = tryUiText("pages.intake.document.verb") ?? "存为文档";
  return [{ offer_id: PAGES_DOCUMENT_INTAKE, title: verb, action: { capability_id: "pages.create" },
    input: { title, body: { type: "doc", content }, request_id: input.request_id },
    summary: tryUiText("pages.intake.summary", { title }) ?? `${verb}「${title}」`, editable: ["title"] }];
}
