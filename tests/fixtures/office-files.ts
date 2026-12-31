import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";

// The smallest Office, OpenDocument, EPUB and RTF files the import's reader accepts (specs/project-knowledge PMAT-47), built here
// so a test needs no office suite; and a blank PNG, which has no text to recognize.
type ZipLevel = [Uint8Array, { level: 0 }];
const { zipSync, unzipSync } = createRequire(new URL("../../horizontal/materials/package.json", import.meta.url))("fflate") as { zipSync(entries: Record<string, Uint8Array | ZipLevel>): Uint8Array; unzipSync(bytes: Uint8Array): Record<string, Uint8Array> };
const b = (text: string) => Buffer.from(text);
const OOXML_TYPES = (parts: Record<string, string>) => b(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>${
  Object.entries(parts).map(([part, type]) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}"/>`).join("")}</Types>`);
const RELS = (type: string, target: string) => b(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`);

/** A workbook with one sheet: a header row and the given rows. */
export function xlsx(rows: string[][]): Uint8Array {
  const cell = (value: string, at: string) => `<c r="${at}" t="inlineStr"><is><t>${value}</t></is></c>`;
  const sheet = rows.map((row, index) => `<row r="${index + 1}">${row.map((value, column) => cell(value, `${String.fromCharCode(65 + column)}${index + 1}`)).join("")}</row>`).join("");
  return zipSync({
    "[Content_Types].xml": OOXML_TYPES({ "/xl/workbook.xml": "spreadsheetml.sheet.main+xml", "/xl/worksheets/sheet1.xml": "spreadsheetml.worksheet+xml" }),
    "xl/workbook.xml": b('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>'),
    "xl/_rels/workbook.xml.rels": RELS("worksheet", "worksheets/sheet1.xml"),
    "xl/worksheets/sheet1.xml": b(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet}</sheetData></worksheet>`),
  });
}

/** A workbook of several sheets, each of plain text cells. */
export function workbook(sheets: Readonly<Record<string, readonly (readonly string[])[]>>): Buffer {
  const names = Object.keys(sheets), main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", relations = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  return Buffer.from(zipSync({
    "[Content_Types].xml": b('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    "xl/workbook.xml": b(`<workbook xmlns="${main}" xmlns:r="${relations}"><sheets>${names.map((name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`),
    "xl/_rels/workbook.xml.rels": b(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names.map((_name, index) => `<Relationship Id="rId${index + 1}" Type="${relations}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`),
    ...Object.fromEntries(names.map((name, index) => [`xl/worksheets/sheet${index + 1}.xml`, b(`<worksheet xmlns="${main}"><sheetData>${sheets[name]!.map((cells, row) => `<row r="${row + 1}">${cells.map((text, column) => `<c r="${String.fromCharCode(65 + column)}${row + 1}" t="inlineStr"><is><t>${text}</t></is></c>`).join("")}</row>`).join("")}</sheetData></worksheet>`)])),
  }));
}

const SHEET_MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
/** A workbook of these sheet rows, whose cell styles are: 0 general, 1 a built-in date, 2 a written date and time, 3 money in red, 4 hours past a day. */
export const styledWorkbook = (rows: string, properties = ""): Uint8Array => zipSync({
  "xl/workbook.xml": b(`<workbook ${SHEET_MAIN} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${properties}<sheets><sheet name="November" sheetId="1" r:id="rId1"/></sheets></workbook>`),
  "xl/_rels/workbook.xml.rels": RELS("worksheet", "worksheets/sheet1.xml"),
  "xl/styles.xml": b(`<styleSheet ${SHEET_MAIN}><numFmts count="3"><numFmt numFmtId="164" formatCode="yyyy&quot;年&quot;m&quot;月&quot;d&quot;日&quot; hh:mm"/><numFmt numFmtId="165" formatCode="#,##0.00;[Red]\\-#,##0.00&quot; days&quot;"/><numFmt numFmtId="166" formatCode="[h]:mm"/></numFmts>`
    + '<cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>'),
  "xl/worksheets/sheet1.xml": b(`<worksheet ${SHEET_MAIN}><sheetData>${rows}</sheetData></worksheet>`),
});

/** Make file numbering run backwards so that the slide order has to come from the relationships. */
export function pptx(line: string, following: readonly string[] = [], cover?: Uint8Array): Uint8Array {
  const pages = [line, ...following].map((text, index) => ({ text, id: index + 1, path: `slides/slide${following.length + 1 - index}.xml` }));
  return zipSync({
    "[Content_Types].xml": OOXML_TYPES({ "/ppt/presentation.xml": "presentationml.presentation.main+xml", ...Object.fromEntries(pages.map(({ path }) => ["/ppt/" + path, "presentationml.slide+xml"])) }),
    "ppt/presentation.xml": b(`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${pages.map(({ id }) => `<p:sldId id="${255 + id}" r:id="rId${id}"/>`).join("")}</p:sldIdLst></p:presentation>`),
    "ppt/_rels/presentation.xml.rels": b(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${pages.map(({ id, path }) => `<Relationship Id="rId${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="${path}"/>`).join("")}</Relationships>`),
    ...Object.fromEntries(pages.map(({ path, text }) => ["ppt/" + path, b(`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)])),
    ...(cover ? { "docProps/thumbnail.png": cover } : {}),
  });
}

function openDocument(kind: "text" | "spreadsheet" | "presentation", body: string): Uint8Array {
  const type = `application/vnd.oasis.opendocument.${kind}`;
  return zipSync({
    mimetype: b(type),
    "META-INF/manifest.xml": b(`<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><manifest:file-entry manifest:full-path="/" manifest:media-type="${type}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/></manifest:manifest>`),
    "content.xml": b(`<office:document-content ${["office", "text", "table"].map(name => `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name}:1.0"`).join(" ")} xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"><office:body><office:${kind}>${body}</office:${kind}></office:body></office:document-content>`),
  });
}

/** An OpenDocument text with a heading and a paragraph. */
export const odt = (heading: string, paragraph: string) => openDocument("text", `<text:h text:outline-level="1">${heading}</text:h><text:p>${paragraph}</text:p>`);

/** An OpenDocument spreadsheet with one sheet of text cells. */
export const ods = (rows: string[][]) => openDocument("spreadsheet", `<table:table table:name="Sheet1">${rows.map(row =>
  `<table:table-row>${row.map(value => `<table:table-cell office:value-type="string"><text:p>${value}</text:p></table:table-cell>`).join("")}</table:table-row>`).join("")}</table:table>`);

/** An OpenDocument deck with one slide holding one line. */
export const odp = (line: string) => openDocument("presentation", `<draw:page draw:name="page1"><draw:frame><draw:text-box><text:p>${line}</text:p></draw:text-box></draw:frame></draw:page>`);

/** An EPUB with one chapter: a heading and a paragraph. */
export function epub(heading: string, paragraph: string): Uint8Array {
  return zipSync({
    mimetype: b("application/epub+zip"),
    "META-INF/container.xml": b('<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'),
    "OEBPS/content.opf": b('<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Book</dc:title></metadata><manifest><item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/></spine></package>'),
    "OEBPS/c1.xhtml": b(`<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>${heading}</h1><p>${paragraph}</p></body></html>`),
  });
}

/** An RTF with a bold line and a plain one; characters past ASCII as RTF's \uN escapes. */
export function rtf(bold: string, plain: string): Uint8Array {
  const escaped = (text: string) => text.split("").map(char => char.charCodeAt(0) > 127 ? `\\u${(char.charCodeAt(0) << 16) >> 16}?` : char).join("");
  return b(`{\\rtf1\\ansi {\\b ${escaped(bold)}}\\par ${escaped(plain)}\\par}`);
}

/** An 8×8 white PNG. */
export function blankPng(): Uint8Array {
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (bytes: Buffer) => { let x = 0xffffffff; for (const byte of bytes) x = table[(x ^ byte) & 0xff]! ^ (x >>> 8); return (x ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const typed = Buffer.concat([b(type), data]), length = Buffer.alloc(4), sum = Buffer.alloc(4);
    length.writeUInt32BE(data.length); sum.writeUInt32BE(crc(typed));
    return Buffer.concat([length, typed, sum]);
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(8, 0); header.writeUInt32BE(8, 4); header[8] = 8;
  const rows = Buffer.alloc(8 * 9, 255).map((value, index) => index % 9 === 0 ? 0 : value);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

export function wordDocument(text: string): Uint8Array {
  return zipSync({
    "[Content_Types].xml": OOXML_TYPES({ "/word/document.xml": "wordprocessingml.document.main+xml" }),
    "word/document.xml": b(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`),
  });
}

/** The same document or deck with a picture in it, stored as it is, the way a photo makes a real one large. A Word document draws it, too. */
export function withPicture(file: Uint8Array, name: string, picture: Uint8Array): Uint8Array {
  const parts = unzipSync(file), body = parts["word/document.xml"];
  if (body) {
    parts["word/_rels/document.xml.rels"] = RELS("image", "media/photo.png");
    parts["word/document.xml"] = b(Buffer.from(body).toString("utf8").replace("</w:p></w:body>", '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p></w:body>'));
  }
  return zipSync({ ...parts, [name]: [picture, { level: 0 }] });
}
