import { materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import type { MaterialDocumentBatch } from "@molis-ai/molis-work-contracts/services/materials";
import { isActionError } from "@molis-ai/molis-work-plugin-sdk";
import type { ActionError } from "@molis-ai/molis-work-plugin-sdk";
import type { PagesBody } from "./contract.js";
import { Parser } from "htmlparser2";
import { HtmlConverter, MAX_TABLE_CELLS, find, hasContent, htmlText, lines, paragraph, type HtmlNode, type ImportNode, type PagesImportMode, type Refuse } from "./html-blocks.js";
import { readPagesText as localized } from "./schema-attrs.js";
import { pagesErrors, parsePagesBody } from "./document.js";
import { pagesNodeJSON, pagesSchema } from "./schema.js";
import { fileMarkdown } from "./written-markdown.js";
import { carriesPicture, mapPictures } from "./picture-refs.js";

type PagesImportFormat = "markdown" | "html" | "text" | "csv";
interface ConvertedPagesImport {
  title: string;
  body: PagesBody;
  warnings: string[];
}

/** Bound parser work independently of the existing serialized document limit. */
export const MAX_IMPORT_CONTENT_BYTES = 1_000_000;
const WHOLE_PICTURES = /data:image\/[a-z]+;base64,[a-z0-9+/=]+/giu;
const MAX_NODES = 30_000;
const MAX_DEPTH = 80;

export function convertImportContent(input: { name: string; format: PagesImportFormat; content: string }, options: { mode?: Exclude<PagesImportMode, "written"> } = {}): ConvertedPagesImport {
  const mode = options.mode ?? "import";
  // File imports have a name. The Markdown action can also supply an untitled body.
  const name = input.name || "Markdown";
  if (typeof input.content !== "string" || !input.content.trim()) throw pagesErrors.invalid("Empty import body", { key: "pages.error.import-empty", args: { name } });
  // Document mode relies on the action's Unicode character limit and `parsePagesBody`'s serialized body limit.
  // A picture that came along whole is kept apart from the text, and is not measured as it.
  const bytes = mode === "import" ? new TextEncoder().encode(input.content).length : 0;
  const tooLarge = () => pagesErrors.invalid("Import body exceeds the byte limit", { key: "pages.error.import-too-large", args: { name, limit: MAX_IMPORT_CONTENT_BYTES / 1_000_000 } });
  if (bytes > MAX_IMPORT_CONTENT_BYTES) {
    // Only HTML and Markdown can carry images. Bound parser work first, then count the actual picture blocks below.
    if (input.format !== "html" && input.format !== "markdown") throw tooLarge();
    let remaining = bytes;
    for (const [address] of input.content.matchAll(WHOLE_PICTURES)) if (carriesPicture(address)) remaining -= address.length;
    if (remaining > MAX_IMPORT_CONTENT_BYTES) throw tooLarge();
  }
  const warnings = new Set<string>();
  const refuse: Refuse = (limit) => {
    if (limit === "nodes") throw pagesErrors.invalid("Import exceeds the node limit", { key: "pages.error.import-complex", args: { name } });
    if (limit === "depth") throw pagesErrors.invalid("Import exceeds the nesting limit", { key: "pages.error.import-depth", args: { name } });
    throw tableTooLarge(name);
  };
  let title = fileTitle(input.name);
  let blocks: ImportNode[];
  if (input.format === "text") {
    blocks = input.content.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n").split("\n\n")
      .map((part) => paragraph(lines(part)));
  } else if (input.format === "csv") {
    blocks = [csvTable(input.content, warnings, name)];
  } else if (input.format === "markdown" || input.format === "html") {
    const html = input.format === "markdown" ? fileMarkdown.parse(input.content, { async: false }) : input.content;
    const root = parseHtml(html, refuse);
    const heading = find(root, (node) => node.tag === "h1" && htmlText(node).trim().length > 0);
    const htmlTitle = find(root, (node) => node.tag === "title" && htmlText(node).trim().length > 0);
    // HTML whitespace as a reader sees it (one space per run), the same rule `inline` applies to the body's text.
    title = (heading ? htmlText(heading) : htmlTitle ? htmlText(htmlTitle) : title).replace(/\s+/gu, " ").trim();
    blocks = new HtmlConverter(warnings, mode, refuse).blocks(root.children);
    if (bytes > MAX_IMPORT_CONTENT_BYTES) {
      let remaining = bytes;
      mapPictures(blocks, (src) => { if (carriesPicture(src)) remaining -= src.length; return src; });
      if (remaining > MAX_IMPORT_CONTENT_BYTES) throw tooLarge();
    }
  } else {
    throw pagesErrors.invalid("Unsupported document format", { key: "pages.error.import-format", args: { name } });
  }
  if (!blocks.length || !blocks.some(hasContent)) throw pagesErrors.invalid("No importable blocks", { key: "pages.error.import-no-content", args: { name } });
  // Decision 91: deriving `title` from a leading `<h1>` never removes that heading block from `body`.
  const body = parsePagesBody({ type: "doc", content: blocks });
  try {
    const document = pagesSchema.nodeFromJSON(body);
    document.check();
    return { title, body: parsePagesBody(pagesNodeJSON(document)), warnings: [...warnings] };
  } catch (error) {
    if (isActionError(error)) throw error;
    throw pagesErrors.invalid("Cannot convert document to an editable body", { key: "pages.error.import-structure", args: { name } });
  }
}

function parseHtml(html: string, refuse: Refuse): HtmlNode {
  const root: HtmlNode = { tag: "", attrs: {}, children: [] };
  const stack = [root];
  let count = 0;
  const append = (node: HtmlNode) => {
    if (++count > MAX_NODES) refuse("nodes");
    stack.at(-1)!.children.push(node);
  };
  const parser = new Parser({
    onopentag(tag, attrs) {
      const node = { tag, attrs, children: [] };
      append(node);
      stack.push(node);
      if (stack.length > MAX_DEPTH) refuse("depth");
    },
    ontext(text) { append({ tag: "", attrs: {}, children: [], text }); },
    onclosetag() { if (stack.length > 1) stack.pop(); },
  }, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  parser.end(html);
  return root;
}

function tableTooLarge(name: string): ActionError {
  return pagesErrors.invalid("Imported table exceeds the cell limit", { key: "pages.error.import-table-size", args: { name, limit: MAX_TABLE_CELLS } });
}

function csvTable(content: string, warnings: Set<string>, name: string): ImportNode {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  let closed = false;
  let cells = 0;
  const pushCell = () => {
    if (++cells > MAX_TABLE_CELLS) throw tableTooLarge(name);
    row.push(value);
    value = "";
    closed = false;
  };
  const input = content.replace(/^\uFEFF/u, "");
  for (let index = 0; index < input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { value += '"'; index++; }
      else if (char === '"') { quoted = false; closed = true; }
      else value += char;
    } else if (char === ",") pushCell();
    else if (char === "\n" || char === "\r") {
      pushCell();
      rows.push(row);
      row = [];
      if (char === "\r" && input[index + 1] === "\n") index++;
    } else if (char === '"' && value.length === 0 && !closed) quoted = true;
    else if (closed && !/[\t ]/u.test(char)) throw pagesErrors.invalid("Unexpected character after closing CSV quote", { key: "pages.error.csv-after-quote", args: { name } });
    else if (!closed) value += char;
  }
  if (quoted) throw pagesErrors.invalid("Unclosed CSV quote", { key: "pages.error.csv-open-quote", args: { name } });
  if (value || row.length || closed) { pushCell(); rows.push(row); }
  if (!rows.some((entry) => entry.some((cell) => cell.trim()))) throw pagesErrors.invalid("CSV has no nonempty cells", { key: "pages.error.import-no-content", args: { name } });
  const width = Math.max(...rows.map((entry) => entry.length));
  if (width * rows.length > MAX_TABLE_CELLS) throw tableTooLarge(name);
  if (rows.some((entry) => entry.length !== width)) warnings.add(localized("pages.import.warning.csv-uneven-rows", "CSV rows had different column counts; missing cells were padded as empty."));
  return { type: "table", content: rows.map((entry, index) => ({ type: "table_row", content: Array.from({ length: width }, (_, column) => ({
    type: index === 0 ? "table_header" : "table_cell", content: [paragraph(lines(entry[column] || ""))],
  })) })) };
}

function fileTitle(name: string): string {
  let filename = String(name || "").split(/[\\/]/u).at(-1) || "";
  try { filename = decodeURIComponent(filename); } catch { /* Preserve malformed percent escapes literally. */ }
  const format = materialFormatOf(filename)?.document;
  if (format && format !== "archive") filename = filename.slice(0, filename.lastIndexOf("."));
  return filename
    .replace(/[ _-]+(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/iu, "").trim();
}

export interface PreparedPagesImportDocument { key: string; name: string; title: string; body: PagesBody; warnings: string[] }
export interface PreparedPagesImport { documents: PreparedPagesImportDocument[]; warnings: string[] }

/** Host owns archive/DOCX parsing; Pages owns editor structure, titles and degradation rules. */
export function preparePagesImport(materials: MaterialDocumentBatch): PreparedPagesImport {
  return { warnings: materials.warnings, documents: materials.documents.map((document, index) => {
    if (document.coverage.truncated) throw pagesErrors.invalid("Extracted document was truncated", {
      key: "pages.error.import-truncated", args: { name: document.name },
    });
    const converted = convertImportContent(document);
    return { key: `document-${index + 1}`, name: document.name, title: converted.title, body: converted.body,
      warnings: [...new Set([...document.coverage.issues, ...converted.warnings])] };
  }) };
}
