import type { FragmentActionOffer, FragmentOffersInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { passageDraft } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { PagesImportFile } from "./action-schema.js";
import type { PagesBody } from "./contract.js";
import { pagesErrors } from "./document.js";
import type { PreparedPagesImport } from "./import-content.js";
import { safePagesImageSrc } from "./schema-attrs.js";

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

/** The text files the document reader goes by name for; any other text is Markdown only when it says so. */
const NAMED_TEXT = /\.(?:md|markdown|txt|html?|csv)$/iu;

/**
 * 「存为文档」 for a file handed over whole: a picture becomes a document that holds it, any other file is read the way 「导入」 reads it.
 * A file that cannot become one document is refused with the reason, so the person learns why it stayed where it was.
 */
export async function preparePagesFromFile({ fragment: { object, targets, file }, request_id }: FragmentOffersInput, read: (file: PagesImportFile) => Promise<PreparedPagesImport>): Promise<FragmentActionOffer[]> {
  const name = object.title?.trim();
  if (!name || !file) return [];
  const offer = (title: string, body: PagesBody, notice = ""): FragmentActionOffer[] => [{ offer_id: PAGES_DOCUMENT_INTAKE, title: tryUiText("pages.intake.document.verb") ?? "存为文档",
    action: { capability_id: "pages.create" }, input: { title, body, request_id }, editable: ["title"], ...(notice ? { notice } : {}) }];
  if (file.media_type.startsWith("image/")) {
    const src = safePagesImageSrc(`data:${file.media_type};base64,${file.bytes_base64 ?? ""}`);
    if (!src) throw pagesErrors.invalid("Picture is too large or of a kind a document cannot hold", { key: "pages.error.picture-refused", args: { name } });
    return offer(name, { type: "doc", content: [{ type: "image", attrs: { src, alt: name } }] });
  }
  const text = file.bytes_base64 === undefined;
  const { documents, warnings } = await read({ name: text && !NAMED_TEXT.test(name) ? `${name}.${file.media_type === "text/markdown" ? "md" : "txt"}` : name,
    data: file.bytes_base64 ?? Buffer.from(targets.map(target => target.text).join("\n")).toString("base64") });
  const [document] = documents;
  if (documents.length > 1) throw pagesErrors.invalid("File holds more than one document", { key: "pages.error.file-several", args: { name, count: documents.length } });
  if (!document) throw pagesErrors.invalid("File has nothing to make a document from", { key: "pages.error.import-no-content", args: { name } });
  return offer(document.title, document.body, [...new Set([...warnings, ...document.warnings])].join("\n"));
}
