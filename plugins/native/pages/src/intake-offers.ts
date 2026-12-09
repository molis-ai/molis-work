import type { FragmentActionOffer, FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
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
  const parts = fragment.targets.map(target => ({ role: target.role, text: target.text.trim() })).filter(part => part.text);
  if (!parts.length) return [];
  const nearest = (fragment.heading_path ?? []).map(heading => heading.trim()).filter(Boolean).at(-1) ?? "";
  const title = (parts[0]!.role === "heading" ? firstLine(parts[0]!.text) : nearest) || firstLine(parts[0]!.text);
  const source = fragment.object.title?.trim();
  const markdown = [...parts.map(part => part.role === "heading" ? `## ${part.text}` : part.text), ...(source ? [`摘自『${source}』`] : [])].join("\n\n");
  return [{ offer_id: PAGES_DOCUMENT_INTAKE, title: "存为文档", action: { capability_id: "pages.create" },
    input: { ...(title ? { title } : {}), markdown, request_id: cutHead(request_id, 160) },
    summary: title ? `存为文档：「${title}」` : "存为文档", editable: ["title", "markdown"] }];
}
