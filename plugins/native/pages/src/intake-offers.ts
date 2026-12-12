import type { FragmentActionOffer, FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";

/**
 * 「存为文档」 for what the person has in hand (context-program §21.10): the whole input of `pages.create` from a passage, with no
 * model. The title is the heading the passage is under, else its own first line, kept whole; the text is the passage as it was
 * selected, and the last line says where it came from. A blank selection, one word and whole objects give nothing: there is no
 * document in them.
 */
export const PAGES_DOCUMENT_INTAKE = "document";

const firstLine = (text: string) => text.split(/\r?\n/u).map(line => line.trim()).find(Boolean) ?? "";

export function preparePagesIntakeOffers(input: FragmentOffersInput): FragmentActionOffer[] {
  const { fragment, request_id } = input;
  if (fragment.granularity === "word" || fragment.granularity === "object" || fragment.granularity === "objects") return [];
  const parts = fragment.targets;
  if (!parts.some(part => part.text.trim())) return [];
  const nearest = (fragment.heading_path ?? []).map(heading => heading.trim()).filter(Boolean).at(-1) ?? "";
  const title = (parts[0]!.role === "heading" ? firstLine(parts[0]!.text) : nearest) || firstLine(parts[0]!.text);
  const source = fragment.object.title?.trim();
  const content = parts.map(part => ({
    ...(part.role === "heading" ? { type: "heading", attrs: { level: 2 } } : { type: "paragraph" }),
    content: part.text ? [{ type: "text", text: part.text }] : [],
  }));
  if (source) content.push({ type: "paragraph", content: [
    { type: "text", text: tryUiText("pages.intake.source", { source }) ?? `摘自『${source}』` },
  ] });
  const verb = tryUiText("pages.intake.document.verb") ?? "存为文档";
  return [{ offer_id: PAGES_DOCUMENT_INTAKE, title: verb, action: { capability_id: "pages.create" },
    input: { ...(title ? { title } : {}), body: { type: "doc", content }, request_id: cutHead(request_id, 160) },
    summary: title ? tryUiText("pages.intake.summary", { title }) ?? `${verb}「${title}」` : verb, editable: ["title"] }];
}
