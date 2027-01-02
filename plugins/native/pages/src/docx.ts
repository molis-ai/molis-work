import { strToU8, zipSync, type Zippable } from "fflate";
import type { Node } from "prosemirror-model";
import { activeUiIntlLocale, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pictureMediaType } from "./picture-refs.js";
import { outwardDocument, webAddress } from "./outward.js";
import { safePagesColumnShare, safePagesColumnWidth, safePagesHeadingLevel } from "./schema.js";
import { bookmarkLabel, cardText, datedCards, readPagesText as localized, safePagesBookmarkTitle, safePagesCalloutTone,
  safePagesImageCaption, safePagesImageSrc, safePagesImageWidth, safePagesTone } from "./schema-attrs.js";

/**
 * A Word file (Office Open XML) of one fixed version, written on the server without an Office library. It opens in Word, Pages, WPS and
 * LibreOffice. Nothing is fetched: a picture that is only an address stays a link.
 */
export const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export interface DocxFile {
  readonly bytes: Uint8Array;
  /** Pictures the file could not hold: a web address, which stays a link, or a format Word may not open. */
  readonly pictures_left_out: number;
}

// ── XML ──

const NS = {
  w: "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
  r: "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
  wp: "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
  a: "http://schemas.openxmlformats.org/drawingml/2006/main",
  pic: "http://schemas.openxmlformats.org/drawingml/2006/picture",
  rel: "http://schemas.openxmlformats.org/package/2006/relationships",
  ct: "http://schemas.openxmlformats.org/package/2006/content-types",
};
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const WORD = "application/vnd.openxmlformats-officedocument.wordprocessingml";

// eslint-disable-next-line no-control-regex
const clean = (value: string): string => value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, "");
const esc = (value: string): string => escapeHtml(clean(value));

// ── Page and colours ──

/** A4 with 2.54 cm margins, in twentieths of a point. */
const PAGE = { width: 11906, height: 16838, margin: 1440 };
const LINE = PAGE.width - 2 * PAGE.margin;
const EMU_PER_TWIP = 635, EMU_PER_PIXEL = 9525;
const MARGIN = 420, MAX_LEVEL = 8, CELL_MARGINS = 216;
/** What the format itself holds: a list may start at a 32-bit number, a table has at most 63 columns. */
const MAX_NUMBER = 2_147_483_647, MAX_COLUMNS = 63;
/** The width left inside a cell; a column too narrow for its margins still gets some. */
const insideCell = (width: number): number => Math.max(MARGIN, width - CELL_MARGINS);
/** The marks of a list in a list of its own kind, as the page shows them. */
const MARKS = ["•", "◦", "▪"], NUMBERS = ["decimal", "lowerLetter", "lowerRoman"];
const MUTED = "6B6B6B", RULE = "D0D0CE", LINK = "0563C1", CODE_FILL = "F5F5F4";

/** The writing tones on white paper: ink for letters and edges, wash behind them. */
const INK: Record<string, string> = { gray: "6F6E69", brown: "8A5A44", orange: "B4560B", yellow: "8A6100", green: "2B7350", blue: "245F9E", purple: "74479F", pink: "AD3670", red: "BC3730", cyan: "0E7490" };
const WASH: Record<string, string> = { gray: "F1F1EF", brown: "F4EEEA", orange: "FBECDD", yellow: "FBF3DB", green: "EDF3EC", blue: "E7F1F8", purple: "F4F0F7", pink: "F9EEF3", red: "FDEBEC", cyan: "E4F4F7" };

// ── Writer ──

/** Where a block stands: how far in, inside what edge and fill, and how wide the line is there. */
interface Place {
  readonly indent: number;
  readonly width: number;
  readonly edge?: string;
  readonly fill?: string;
  /** How many lists it is in, and how many of them are bulleted and numbered: like the screen, a list's mark goes by its own kind. */
  readonly level: number;
  readonly bullets: number;
  readonly numbers: number;
}
interface Numbering { readonly format: string; readonly level: number; readonly start: number }
interface ParagraphLook {
  readonly style?: string;
  readonly list?: { readonly id: number; readonly level: number };
  readonly hanging?: number;
  readonly rule?: boolean;
  readonly keep?: boolean;
}

const languages = (): string => {
  const tag = activeUiIntlLocale();
  if (!tag) return "";
  return /^(?:zh|ja)\b/iu.test(tag) ? `<w:lang w:val="en-US" w:eastAsia="${esc(tag)}"/>` : `<w:lang w:val="${esc(tag)}"/>`;
};
const eastAsiaFont = (): string => /^ja\b/iu.test(activeUiIntlLocale() ?? "") ? "Yu Gothic" : "Microsoft YaHei";

class DocxWriter {
  readonly relationships: string[] = [];
  readonly media: { readonly name: string; readonly bytes: Uint8Array }[] = [];
  readonly numberings: Numbering[] = [];
  leftOut = 0;
  private readonly links = new Map<string, string>();
  private readonly pictures = new Map<string, string>();
  private readonly headings: { readonly level: number; readonly text: string; readonly anchor: string }[] = [];
  private headingAt = 0;
  private drawings = 0;

  constructor(private readonly doc: Node) {
    doc.descendants(node => {
      if (node.type.name === "heading" && node.textContent.trim()) {
        this.headings.push({ level: safePagesHeadingLevel(node.attrs.level), text: node.textContent.trim(), anchor: `_Toc${100000 + this.headings.length}` });
      }
      return !node.isTextblock;
    });
  }

  body(title: string): string {
    const place: Place = { indent: 0, width: LINE, level: 0, bullets: 0, numbers: 0 };
    return this.paragraph(place, this.run(title), { style: "Title", keep: true }) + this.blocks(this.doc, place);
  }

  private relate(type: string, target: string, external = false): string {
    const id = `rId${this.relationships.length + 10}`;
    this.relationships.push(`<Relationship Id="${id}" Type="${NS.r}/${type}" Target="${esc(target)}"${external ? ' TargetMode="External"' : ""}/>`);
    return id;
  }

  // Inline

  private run(text: string, look: { style?: string; bold?: boolean; italic?: boolean; strike?: boolean; underline?: boolean; code?: boolean; color?: string; fill?: string } = {}): string {
    const properties = (look.style ? `<w:rStyle w:val="${look.style}"/>` : "")
      + (look.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>' : "")
      + (look.bold ? "<w:b/><w:bCs/>" : "") + (look.italic ? "<w:i/><w:iCs/>" : "") + (look.strike ? "<w:strike/>" : "")
      + (look.color ? `<w:color w:val="${look.color}"/>` : "") + (look.underline ? '<w:u w:val="single"/>' : "")
      + (look.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${look.fill}"/>` : "");
    const pieces = text.split(/\r\n?|\n/u).map(line => line.split("\t").map(part => part ? `<w:t xml:space="preserve">${esc(part)}</w:t>` : "").join("<w:tab/>")).join("<w:br/>");
    return pieces ? `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}${pieces}</w:r>` : "";
  }

  private link(href: string, runs: string): string {
    let id = this.links.get(href);
    if (!id) { id = this.relate("hyperlink", href, true); this.links.set(href, id); }
    return `<w:hyperlink r:id="${id}" w:history="1">${runs}</w:hyperlink>`;
  }

  private inline(block: Node, base: { bold?: boolean } = {}): string {
    let written = "";
    block.forEach(node => {
      const mark = (name: string) => node.marks.find(one => one.type.name === name);
      const href = webAddress(mark("link")?.attrs.href);
      const text = node.type.name === "hard_break" ? "\n"
        : node.type.name === "page_mention" ? String(node.attrs.title || localized("pages.media.mention-fallback", "Document reference")) : node.text ?? "";
      const code = Boolean(mark("code"));
      const runs = this.run(text, { bold: base.bold || Boolean(mark("strong")), italic: Boolean(mark("em")), strike: Boolean(mark("strike")), underline: Boolean(mark("underline")), code,
        ...(href ? { style: "Hyperlink" } : {}),
        ...(INK[safePagesTone(mark("font_color")?.attrs.tone)] ? { color: INK[safePagesTone(mark("font_color")!.attrs.tone)]! } : {}),
        ...(WASH[safePagesTone(mark("highlight")?.attrs.tone)] ? { fill: WASH[safePagesTone(mark("highlight")!.attrs.tone)]! } : code ? { fill: CODE_FILL } : {}) });
      written += href && runs ? this.link(href, runs) : runs;
    });
    return written;
  }

  // Blocks

  /** The children of `<w:pPr>` in the order the format requires. */
  private paragraph(place: Place, runs: string, look: ParagraphLook = {}): string {
    const properties = (look.style ? `<w:pStyle w:val="${look.style}"/>` : "") + (look.keep ? "<w:keepNext/>" : "")
      + (look.list ? `<w:numPr><w:ilvl w:val="${look.list.level}"/><w:numId w:val="${look.list.id}"/></w:numPr>` : "")
      + (place.edge || look.rule ? `<w:pBdr>${place.edge ? `<w:left w:val="single" w:sz="18" w:space="8" w:color="${place.edge}"/>` : ""}${look.rule ? `<w:bottom w:val="single" w:sz="6" w:space="1" w:color="${RULE}"/>` : ""}</w:pBdr>` : "")
      + (place.fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${place.fill}"/>` : "")
      + (place.indent || look.hanging ? `<w:ind w:left="${place.indent}"${look.hanging ? ` w:hanging="${look.hanging}"` : ""}/>` : "");
    return `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}${runs}</w:p>`;
  }

  private blocks(parent: Node, place: Place): string {
    let written = "";
    parent.forEach(node => { written += this.block(node, place); });
    return written;
  }

  private inward(place: Place, by = MARGIN): Place {
    return { ...place, indent: place.indent + by, width: Math.max(MARGIN * 2, place.width - by) };
  }

  private block(node: Node, place: Place): string {
    switch (node.type.name) {
      case "paragraph": return this.paragraph(place, this.inline(node));
      case "heading": return this.heading(node, place);
      case "bullet_list": return this.list(node, { ...place, bullets: place.bullets + 1 }, 1 + place.bullets % MARKS.length);
      case "ordered_list": return this.list(node, { ...place, numbers: place.numbers + 1 }, this.numbering(Number(node.attrs.order) || 1, place));
      case "task_list": return this.tasks(node, place);
      case "blockquote": return this.blocks(node, { ...this.inward(place, 240), edge: RULE });
      case "callout": {
        const tone = safePagesCalloutTone(node.attrs.tone);
        return this.blocks(node, { ...this.inward(place, 240), edge: INK[tone]!, fill: WASH[tone]! });
      }
      case "code_block": return this.paragraph({ ...place, fill: CODE_FILL }, this.run(node.textContent), { style: "Code" });
      case "toggle": return this.toggle(node, place);
      case "horizontal_rule": return this.paragraph(place, "", { rule: true });
      case "column_list": return this.columns(node, place);
      case "image": return this.image(node, place);
      case "bookmark": return this.bookmark(node, place);
      case "toc": return this.contents(place);
      case "table": return this.table(node, place);
      case "page_ref": case "task_card": case "event_card": return this.card(node, place);
      // On screen a calendar draws the document's dated cards; a file lists them.
      case "calendar": return datedCards(this.doc).map(text => this.paragraph({ ...this.inward(place), level: place.level + 1 }, this.run(text),
        { list: { id: 1, level: Math.min(place.level, MAX_LEVEL) }, hanging: MARGIN })).join("");
      default: throw new RangeError(`No Word form for ${node.type.name}`);
    }
  }

  private heading(node: Node, place: Place): string {
    const style = `Heading${safePagesHeadingLevel(node.attrs.level)}`, runs = this.inline(node);
    if (!node.textContent.trim()) return this.paragraph(place, runs, { style });
    const at = this.headingAt++, { anchor } = this.headings[at]!;
    return this.paragraph(place, `<w:bookmarkStart w:id="${at}" w:name="${anchor}"/>${runs}<w:bookmarkEnd w:id="${at}"/>`, { style, keep: true });
  }

  /** Each numbered list counts for itself, from the number it starts at. */
  private numbering(start: number, place: Place): number {
    this.numberings.push({ format: NUMBERS[place.numbers % NUMBERS.length]!, level: Math.min(place.level, MAX_LEVEL), start: Math.max(0, Math.min(MAX_NUMBER, Math.trunc(start))) });
    return MARKS.length + this.numberings.length;
  }

  private items(node: Node, place: Place, first: (item: Node, inside: Place) => string): string {
    const inside = { ...this.inward(place), level: place.level + 1 };
    let written = "";
    node.forEach(item => item.forEach((block, _offset, index) => { written += index === 0 ? first(item, inside) : this.block(block, inside); }));
    return written;
  }

  private list(node: Node, place: Place, id: number): string {
    return this.items(node, place, (item, inside) =>
      this.paragraph(inside, this.inline(item.firstChild!), { list: { id, level: Math.min(place.level, MAX_LEVEL) }, hanging: MARGIN }));
  }

  private tasks(node: Node, place: Place): string {
    return this.items(node, place, (item, inside) =>
      this.paragraph(inside, this.run(item.attrs.checked ? "☑\t" : "☐\t") + this.inline(item.firstChild!), { hanging: MARGIN }));
  }

  /** A folded block opens in the file: folding is how the screen shows it, not what the document says. */
  private toggle(node: Node, place: Place): string {
    let written = "";
    node.forEach((block, _offset, index) => {
      written += index === 0 ? this.paragraph(place, this.inline(block, { bold: true }), { keep: node.childCount > 1 }) : this.block(block, this.inward(place));
    });
    return written;
  }

  private card(node: Node, place: Place): string {
    const [title = "", ...details] = cardText(node), inside = { ...this.inward(place, 240), edge: RULE };
    return this.paragraph(inside, this.run(title, { bold: true }), { keep: details.length > 0 })
      + details.map(text => this.paragraph(inside, this.run(text, { color: MUTED }))).join("");
  }

  private bookmark(node: Node, place: Place): string {
    const href = webAddress(node.attrs.href);
    const title = safePagesBookmarkTitle(node.attrs.title) || bookmarkLabel(href) || localized("pages.media.link", "Link");
    return this.paragraph(place, href ? this.link(href, this.run(title, { style: "Hyperlink" })) : this.run(title));
  }

  /** Word's own table of contents, already filled in, so it reads at once and can still be updated with page numbers. */
  private contents(place: Place): string {
    const field = (kind: string) => `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
    const open = `${field("begin")}<w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r>${field("separate")}`;
    return this.headings.map(({ level, text, anchor }, index) => this.paragraph(this.inward(place, (level - 1) * 240),
      (index === 0 ? open : "") + `<w:hyperlink w:anchor="${anchor}" w:history="1">${this.run(text)}</w:hyperlink>` + (index === this.headings.length - 1 ? field("end") : ""),
      { style: `TOC${level}` })).join("");
  }

  private grid(place: Place, widths: readonly number[], rows: string, ruled: boolean): string {
    const edges = ["top", "left", "bottom", "right", "insideH", "insideV"].map(side => `<w:${side} w:val="${ruled ? "single" : "nil"}"${ruled ? ` w:sz="4" w:space="0" w:color="${RULE}"` : ""}/>`).join("");
    return `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((sum, width) => sum + width, 0)}" w:type="dxa"/>${place.indent ? `<w:tblInd w:w="${place.indent}" w:type="dxa"/>` : ""}<w:tblBorders>${edges}</w:tblBorders><w:tblLayout w:type="fixed"/>`
      + `<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>`
      + `<w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>${rows}</w:tbl>`
      // Two tables in a row would become one, and a cell or page may not end in a table.
      + '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="120" w:lineRule="exact"/></w:pPr></w:p>';
  }

  /** Widths that fill the line: those the person set keep their share, the rest divide what is left. */
  private shares(place: Place, set: readonly number[]): number[] {
    const known = set.filter(Boolean), usual = known.length ? known.reduce((sum, width) => sum + width, 0) / known.length : 1;
    const all = set.map(width => width || usual), total = all.reduce((sum, width) => sum + width, 0);
    return all.map(width => Math.max(1, Math.floor(place.width * width / total)));
  }

  private columns(node: Node, place: Place): string {
    return Array.from({ length: Math.ceil(node.childCount / MAX_COLUMNS) }, (_, part) => {
      const columns = node.children.slice(part * MAX_COLUMNS, (part + 1) * MAX_COLUMNS);
      const widths = this.shares(place, columns.map(column => safePagesColumnShare(column.attrs.width)));
      const cells = columns.map((column, index) => `<w:tc><w:tcPr><w:tcW w:w="${widths[index]}" w:type="dxa"/></w:tcPr>${this.blocks(column, { indent: 0, width: insideCell(widths[index]!), level: 0, bullets: 0, numbers: 0 }) || "<w:p/>"}</w:tc>`);
      return this.grid(place, widths, `<w:tr>${cells.join("")}</w:tr>`, false);
    }).join("");
  }

  /** A table wider than the format allows goes on in another one below it, so no column is lost. */
  private table(node: Node, place: Place): string {
    const size = Math.max(...node.children.map(row => row.childCount));
    return Array.from({ length: Math.ceil(size / MAX_COLUMNS) }, (_, part) => this.tablePart(node.children, place, part * MAX_COLUMNS, Math.min(size, (part + 1) * MAX_COLUMNS))).join("");
  }

  private tablePart(rows: readonly Node[], place: Place, from: number, to: number): string {
    const widths = this.shares(place, Array.from({ length: to - from }, (_, index) => safePagesColumnWidth(rows.map(row => row.maybeChild(from + index)).find(cell => cell && safePagesColumnWidth(cell.attrs.colwidth))?.attrs.colwidth)));
    const written = rows.map((row, at) => {
      const head = at === 0 && row.children.every(cell => cell.type.name === "table_header");
      const cells = widths.map((width, index) => {
        const cell = row.maybeChild(from + index), title = cell?.type.name === "table_header";
        const inside = cell ? cell.children.map(block => this.paragraph({ indent: 0, width: insideCell(width), level: 0, bullets: 0, numbers: 0 }, this.inline(block, { bold: title }), { style: "TableText" })).join("") : "<w:p/>";
        return `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${title ? `<w:shd w:val="clear" w:color="auto" w:fill="${CODE_FILL}"/>` : ""}</w:tcPr>${inside}</w:tc>`;
      });
      return `<w:tr><w:trPr><w:cantSplit/>${head ? "<w:tblHeader/>" : ""}</w:trPr>${cells.join("")}</w:tr>`;
    });
    return this.grid(place, widths, written.join(""), true);
  }

  private image(node: Node, place: Place): string {
    const src = safePagesImageSrc(node.attrs.src), caption = safePagesImageCaption(node.attrs.caption);
    const alt = String(node.attrs.alt || "") || caption || localized("pages.media.image", "Image");
    const below = caption ? this.paragraph(place, this.run(caption), { style: "Caption" }) : "";
    const picture = decodePicture(src);
    if (!picture) {
      this.leftOut += 1;
      const href = webAddress(src);
      return this.paragraph(place, href ? this.link(href, this.run(alt, { style: "Hyperlink" })) : this.run(alt, { italic: true, color: MUTED })) + below;
    }
    let id = this.pictures.get(src);
    if (!id) {
      const name = `image${this.media.length + 1}.${picture.extension}`;
      this.media.push({ name, bytes: picture.bytes });
      id = this.relate("image", `media/${name}`);
      this.pictures.set(src, id);
    }
    const wanted = safePagesImageWidth(node.attrs.width) || picture.width;
    const width = Math.min(wanted * EMU_PER_PIXEL, place.width * EMU_PER_TWIP), tall = width * picture.height / picture.width;
    const fit = Math.min(1, (PAGE.height - 2 * PAGE.margin - 720) * EMU_PER_TWIP / tall);
    const cx = Math.max(1, Math.round(width * fit)), cy = Math.max(1, Math.round(tall * fit)), at = ++this.drawings;
    return this.paragraph(place, `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${at}" name="Picture ${at}" descr="${esc(alt)}"/>`
      + `<a:graphic xmlns:a="${NS.a}"><a:graphicData uri="${NS.pic}"><pic:pic xmlns:pic="${NS.pic}"><pic:nvPicPr><pic:cNvPr id="${at}" name="Picture ${at}"/><pic:cNvPicPr/></pic:nvPicPr>`
      + `<pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
      + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`,
    { keep: Boolean(caption) }) + below;
  }
}

// ── Pictures ──

interface Picture { readonly extension: "png" | "jpeg" | "gif"; readonly bytes: Uint8Array; readonly width: number; readonly height: number }

/** A picture the document holds itself, with its size read from its own header; null for an address, WebP, or bytes that are not that picture. */
function decodePicture(src: string): Picture | null {
  const found = /^data:image\/(png|jpeg|gif);base64,(.+)$/iu.exec(src);
  if (!found) return null;
  const extension = found[1]!.toLowerCase() as Picture["extension"], bytes = Buffer.from(found[2]!, "base64");
  if (pictureMediaType(bytes.toString("latin1", 0, 12)) !== `image/${extension}`) return null;
  const size = extension === "png" ? pngSize(bytes) : extension === "gif" ? gifSize(bytes) : jpegSize(bytes);
  return size && size[0] > 0 && size[1] > 0 ? { extension, bytes: new Uint8Array(bytes), width: size[0], height: size[1] } : null;
}

const pngSize = (bytes: Buffer): [number, number] | null =>
  bytes.length >= 24 && bytes.readUInt32BE(8) === 13 && bytes.toString("latin1", 12, 16) === "IHDR" ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : null;
const gifSize = (bytes: Buffer): [number, number] | null =>
  bytes.length >= 10 ? [bytes.readUInt16LE(6), bytes.readUInt16LE(8)] : null;

function jpegSize(bytes: Buffer): [number, number] | null {
  if (bytes.length < 4 || bytes.readUInt16BE(0) !== 0xffd8) return null;
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) { at += 1; continue; }
    // A frame header (SOF0–SOF15, without the three markers of that range that are tables) holds height, then width.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    at += 2 + bytes.readUInt16BE(at + 2);
  }
  return null;
}

// ── Package ──

function styles(): string {
  const font = `<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="${eastAsiaFont()}"/>`;
  const style = (id: string, name: string, paragraph: string, letters: string, more = '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>') =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${more}<w:pPr>${paragraph}</w:pPr><w:rPr>${letters}</w:rPr></w:style>`;
  const heading = (level: number, size: number, before: number) => style(`Heading${level}`, `heading ${level}`,
    `<w:keepNext/><w:keepLines/><w:spacing w:before="${before}" w:after="120"/><w:outlineLvl w:val="${level - 1}"/>`, `<w:b/><w:bCs/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`);
  return XML + `<w:styles xmlns:w="${NS.w}"><w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="22"/><w:szCs w:val="22"/>${languages()}</w:rPr></w:rPrDefault>`
    + `<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="312" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>`
    + `<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/></w:style>`
    + `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="${LINK}"/><w:u w:val="single"/></w:rPr></w:style>`
    + style("Title", "Title", '<w:keepNext/><w:spacing w:before="0" w:after="240"/>', '<w:b/><w:bCs/><w:sz w:val="44"/><w:szCs w:val="44"/>')
    + heading(1, 34, 360) + heading(2, 28, 280) + heading(3, 24, 220)
    + [1, 2, 3].map(level => style(`TOC${level}`, `toc ${level}`, '<w:spacing w:after="60"/>', "", '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>')).join("")
    + style("Caption", "caption", '<w:spacing w:after="160"/>', `<w:color w:val="${MUTED}"/><w:sz w:val="18"/><w:szCs w:val="18"/>`)
    + style("Code", "Code", '<w:spacing w:before="60" w:after="160" w:line="264" w:lineRule="auto"/>', `<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="19"/><w:szCs w:val="19"/>`)
    + style("TableText", "Table Text", '<w:spacing w:before="40" w:after="40" w:line="276" w:lineRule="auto"/>', "")
    + "</w:styles>";
}

/** A numbered list has a definition of its own, not only a restart of a shared one: some readers count on through lists that share. */
function numbering(own: readonly Numbering[]): string {
  const kind = (id: number, mark: (level: number) => string, start: (level: number) => number = () => 1) => `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>`
    + Array.from({ length: MAX_LEVEL + 1 }, (_, level) => `<w:lvl w:ilvl="${level}"><w:start w:val="${start(level)}"/>${mark(level)}<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${MARGIN * (level + 1)}" w:hanging="${MARGIN}"/></w:pPr></w:lvl>`).join("")
    + "</w:abstractNum>";
  const kinds = [...MARKS.map((mark, id) => kind(id, () => `<w:numFmt w:val="bullet"/><w:lvlText w:val="${mark}"/>`)),
    ...own.map((list, index) => kind(MARKS.length + index, level => `<w:numFmt w:val="${list.format}"/><w:lvlText w:val="%${level + 1}."/>`, level => level === list.level ? list.start : 1))];
  return XML + `<w:numbering xmlns:w="${NS.w}">${kinds.join("")}${kinds.map((_, id) => `<w:num w:numId="${id + 1}"><w:abstractNumId w:val="${id}"/></w:num>`).join("")}</w:numbering>`;
}

/** The complete .docx of one version. The same version gives the same bytes. Throws `RangeError` for content Pages cannot read. */
export function buildDocx(version: { readonly title: string; readonly body: unknown; readonly fixed_at: string }): DocxFile {
  const writer = new DocxWriter(outwardDocument(version.body)), content = writer.body(version.title);
  const at = new Date(version.fixed_at).toISOString().replace(/\.\d{3}Z$/u, "Z");
  const relation = (id: number, type: string, target: string) => `<Relationship Id="rId${id}" Type="${NS.r}/${type}" Target="${target}"/>`;
  const files: Record<string, string> = {
    "[Content_Types].xml": XML + `<Types xmlns="${NS.ct}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + ["png", "jpeg", "gif"].map(kind => `<Default Extension="${kind}" ContentType="image/${kind}"/>`).join("")
      + `<Override PartName="/word/document.xml" ContentType="${WORD}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${WORD}.styles+xml"/>`
      + `<Override PartName="/word/numbering.xml" ContentType="${WORD}.numbering+xml"/><Override PartName="/word/settings.xml" ContentType="${WORD}.settings+xml"/>`
      + `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`,
    "_rels/.rels": XML + `<Relationships xmlns="${NS.rel}">${relation(1, "officeDocument", "word/document.xml")}`
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
    // The title and the time, and nothing about who or what wrote it.
    "docProps/core.xml": XML + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
      + `<dc:title>${esc(version.title)}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${at}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${at}</dcterms:modified></cp:coreProperties>`,
    "word/document.xml": XML + `<w:document xmlns:w="${NS.w}" xmlns:r="${NS.r}" xmlns:wp="${NS.wp}"><w:body>${content}`
      + `<w:sectPr><w:pgSz w:w="${PAGE.width}" w:h="${PAGE.height}"/><w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.margin}" w:bottom="${PAGE.margin}" w:left="${PAGE.margin}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": XML + `<Relationships xmlns="${NS.rel}">${relation(1, "styles", "styles.xml")}${relation(2, "numbering", "numbering.xml")}${relation(3, "settings", "settings.xml")}${writer.relationships.join("")}</Relationships>`,
    "word/styles.xml": styles(),
    "word/numbering.xml": numbering(writer.numberings),
    "word/settings.xml": XML + `<w:settings xmlns:w="${NS.w}"><w:defaultTabStop w:val="420"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
  };
  const zippable: Zippable = {}, options = { mtime: new Date("2026-01-01T00:00:00Z") };
  for (const [name, text] of Object.entries(files)) zippable[name] = [strToU8(text), options];
  // Pictures are compressed already.
  for (const { name, bytes } of writer.media) zippable[`word/media/${name}`] = [bytes, { ...options, level: 0 }];
  return { bytes: zipSync(zippable), pictures_left_out: writer.leftOut };
}

/** 80 whole characters of the title, so a cut never leaves half an emoji, then which version it is. */
export function docxFilename(title: string, ordinal: number): string {
  const name = [...clean(title).replace(/[\\/:*?"<>|\n\r\t]/gu, "_").trim()].slice(0, 80).join("").trim();
  return `${name || localized("pages.doc.untitled", "Untitled")} · ${localized("pages.version.number", "Version {version}", { version: ordinal })}.docx`;
}
