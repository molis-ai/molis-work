import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { crc32, deflateRawSync } from "node:zlib";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { AssistantStore, assistantAttachments } from "@molis-ai/molis-work-app-local-host/testing";
import { extractOoxmlText, OFFICE_ARCHIVE_LIMITS, OoxmlExtractionError } from "@molis-ai/molis-work-service-materials/testing";
import { AssistantMaterialAccess, splitAttachmentChunks } from "../horizontal/assistant/dist/assistant-attachments.js";
import { MATERIAL_PART_UNITS } from "../horizontal/assistant/dist/assistant-external-sessions.js";
import { personalPartition } from "./fixtures/assistant-partition.js";
import { biff, bytesOf, compoundFile, office97 } from "./fixtures/office-97.js";
import { odp, ods, odt, pptx as fixturePptx, rtf, xlsx as fixtureXlsx } from "./fixtures/office-files.js";

installHostUiText();

interface CustomZipEntry {
  name: string;
  data: Buffer;
  method?: 0 | 8;
  flags?: number;
  spoofUncompressedSize?: number;
}

/** Minimal ZIP writer supporting honest deflate, spoofed CD sizes, path-traversal names, and encrypted flags for L5 tests. */
function buildZip(entries: readonly CustomZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const method = entry.method ?? 8;
    const flags = entry.flags ?? 0;
    const payload = method === 8 ? deflateRawSync(entry.data) : entry.data;
    const checksum = crc32(entry.data) >>> 0;
    const declaredUncompressed = entry.spoofUncompressedSize ?? entry.data.length;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(flags, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(checksum, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(declaredUncompressed, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28);
    localParts.push(lfh, nameBuf, payload);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(checksum, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(declaredUncompressed, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += lfh.length + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

const b = (text: string) => Buffer.from(text, "utf8");

test("BLIND-20 extracts .xlsx with sharedStrings, inlineStr, numeric/boolean cells, entities, and multiple sheets", () => {
  // Fixture helper (inlineStr)
  const simple = extractOoxmlText(fixtureXlsx([["Task", "Owner"], ["Ship v1", "Alice"]]), "xlsx");
  assert.match(simple, /# Sheet1/);
  assert.match(simple, /Task\tOwner/);
  assert.match(simple, /Ship v1\tAlice/);

  // Rich multi-sheet workbook with sharedStrings, numeric, boolean, and XML entities
  const rich = buildZip([
    {
      name: "xl/workbook.xml",
      data: b('<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Q4 &amp; Plan" sheetId="1" r:id="rId1"/><sheet name="Metrics" sheetId="2" r:id="rId2"/></sheets></workbook>'),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: b('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>'),
    },
    {
      name: "xl/sharedStrings.xml",
      data: b('<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Budget &lt;USD&gt;</t></si><si><r><t>Ready </t></r><r><t>Now</t></r><rPh sb="0" eb="1"><t>ignored-ruby</t></rPh></si></sst>'),
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: b('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>42000</v></c><c r="C1" t="b"><v>1</v></c></row></sheetData></worksheet>'),
    },
    {
      name: "xl/worksheets/sheet2.xml",
      data: b('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Sparse Col C</t></is></c></row></sheetData></worksheet>'),
    },
  ]);
  const text = extractOoxmlText(rich, "xlsx");
  assert.match(text, /# Q4 & Plan\nBudget <USD>\t42000\tTRUE/);
  assert.match(text, /# Metrics\nReady Now\t\tSparse Col C/);
  assert.doesNotMatch(text, /ignored-ruby/);
});

test("worksheet gaps keep each shift under its own store, including distant columns", () => {
  const heading = Array.from({ length: 81 }, (_, i) => "<c><v>" + i + "</v></c>").join("");
  const xml = "<worksheet><sheetData><row>" + heading + '</row><row><c r="C2"><v>morning</v></c></row><row><c r="CC3"><v>night</v></c></row></sheetData></worksheet>';
  const sheet = extractOoxmlText(buildZip([{ name: "xl/worksheets/sheet1.xml", data: b(xml), method: 8 }]), "xlsx");
  const [, stores, morning, night] = sheet.split("\n").map(line => line.split("\t"));
  assert.equal(stores![morning!.indexOf("morning")], "2");
  assert.equal(stores![night!.indexOf("night")], "80");
});

test("BLIND-20 extracts .pptx with ordered slides, line breaks, XML entities, and speaker notes", () => {
  const simple = extractOoxmlText(fixturePptx("Quarterly Review Deck"), "pptx");
  assert.match(simple, /## Slide 1\nQuarterly Review Deck/);

  const deck = buildZip([
    {
      name: "ppt/presentation.xml",
      data: b('<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst></p:presentation>'),
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: b('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'),
    },
    {
      name: "ppt/slides/slide1.xml",
      data: b('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Opening &amp; Agenda</a:t></a:r><a:br/><a:r><a:t>Second line</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'),
    },
    {
      name: "ppt/slides/_rels/slide1.xml.rels",
      data: b('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>'),
    },
    {
      name: "ppt/notesSlides/notesSlide1.xml",
      data: b('<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker note reminder</a:t></a:r></a:p><a:p><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>'),
    },
    {
      name: "ppt/slides/slide2.xml",
      data: b('<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Final Takeaways</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>'),
    },
  ]);
  const text = extractOoxmlText(deck, "pptx");
  assert.equal(text, "## Slide 1\nOpening & Agenda\nSecond line\nSpeaker note reminder\n\n## Slide 2\nFinal Takeaways");
});

test("BLIND-20 L5 enforces strict ZIP-bomb, spoofed-header, entry-count, size, XML-depth, entity, path-traversal, and encryption guards", () => {
  // 1. High compression ratio bomb (honest header: 2 MiB zeroes deflate to ~2 KiB -> ratio > 100x)
  const bombPayload = Buffer.alloc(2 * 1024 * 1024, 0x41);
  const honestBomb = buildZip([
    { name: "xl/worksheets/sheet1.xml", data: bombPayload, method: 8 },
  ]);
  assert.throws(
    () => extractOoxmlText(honestBomb, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "compression_bomb",
    "honest high-ratio ZIP bomb is rejected before decompression",
  );

  // 2. Spoofed central-directory uncompressedSize (claims 64 bytes, actually inflates to 2 MiB -> native maxOutputLength kills it)
  const spoofedBomb = buildZip([
    { name: "xl/worksheets/sheet1.xml", data: bombPayload, method: 8, spoofUncompressedSize: 64 },
  ]);
  assert.throws(
    () => extractOoxmlText(spoofedBomb, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "compression_bomb",
    "spoofed ZIP header bomb is killed by bounded inflate without OOM",
  );

  // 3. Expanded total size cap (incompressible-ish stored entries exceeding configured maxExpandedBytes)
  const bigStore = buildZip([
    { name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(5_000, 0x20), method: 0 },
    { name: "xl/worksheets/sheet2.xml", data: Buffer.alloc(5_000, 0x20), method: 0 },
  ]);
  assert.throws(
    () => extractOoxmlText(bigStore, "xlsx", { limits: { maxExpandedBytes: 8_000 } }),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "expanded_too_large",
    "exceeding maxExpandedBytes is rejected",
  );

  // 4. Excessive ZIP entry count
  const manyEntries = buildZip(
    Array.from({ length: OFFICE_ARCHIVE_LIMITS.maxEntries + 1 }, (_, i) => ({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: b("<w/>"),
      method: 0 as const,
    })),
  );
  assert.throws(
    () => extractOoxmlText(manyEntries, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "too_many_entries",
    "exceeding maxEntries is rejected",
  );

  // 5. XML nesting depth bound (iterative, never overflows stack)
  const depth = OFFICE_ARCHIVE_LIMITS.maxXmlDepth + 10;
  const deepXml = "<x>".repeat(depth) + "boom" + "</x>".repeat(depth);
  const deepZip = buildZip([{ name: "ppt/slides/slide1.xml", data: b(deepXml), method: 0 }]);
  assert.throws(
    () => extractOoxmlText(deepZip, "pptx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "xml_depth_exceeded",
    "XML nesting past maxXmlDepth is rejected",
  );

  // 6. DTD internal subset / ENTITY bomb (Billion Laughs)
  const entityXml = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol">]><worksheet><sheetData/></worksheet>';
  const entityZip = buildZip([{ name: "xl/worksheets/sheet1.xml", data: b(entityXml), method: 0 }]);
  assert.throws(
    () => extractOoxmlText(entityZip, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "xml_entity_forbidden",
    "DOCTYPE internal entity declarations are rejected",
  );

  // 7. Path traversal entry name
  const traversalZip = buildZip([{ name: "../etc/passwd", data: b("root:x"), method: 0 }]);
  assert.throws(
    () => extractOoxmlText(traversalZip, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "unsafe_path",
    "ZIP entry path traversal is rejected",
  );

  // 8. Encrypted entry flag
  const encryptedZip = buildZip([{ name: "xl/worksheets/sheet1.xml", data: b("<worksheet/>"), method: 0, flags: 0x0001 }]);
  assert.throws(
    () => extractOoxmlText(encryptedZip, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "encrypted",
    "encrypted ZIP entries are rejected",
  );

  // 9. Absurd out-of-range sparse column ref (r="ZZZZZZ1" / beyond Excel's XFD=16,384) must not allocate huge arrays or OOM
  const absurdColZip = buildZip([
    {
      name: "xl/worksheets/sheet1.xml",
      data: b('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="ZZZZZZ1"><v>x</v></c><c r="XFE1"><v>y</v></c></row></sheetData></worksheet>'),
      method: 0,
    },
  ]);
  const absurdColText = extractOoxmlText(absurdColZip, "xlsx");
  assert.equal(absurdColText, "# Sheet1\nx\ty", "out-of-range column refs fall back sequentially without sparse padding");

  // 10. Repeated valid max-column XFD rows stay tightly bounded (no 16.4M empty-string array materialization) and obey maxExpandedBytes
  const xfdRows = Array.from({ length: 1_000 }, (_, i) => `<row r="${i + 1}"><c r="XFD${i + 1}"><v>a</v></c></row>`).join("");
  const xfdZip = buildZip([
    {
      name: "xl/worksheets/sheet1.xml",
      data: b(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xfdRows}</sheetData></worksheet>`),
      method: 8,
    },
  ]);
  const xfdText = extractOoxmlText(xfdZip, "xlsx");
  assert.ok(xfdText.length < 100_000, `1,000 XFD rows stay bounded (got ${xfdText.length} chars, not 16.4 MiB)`);
  assert.ok(xfdText.includes("[XFD1000] a"));
  assert.equal(xfdText.split("\n").length, 1_001, "all 1,000 XFD rows plus sheet header are preserved");
  assert.throws(
    () => extractOoxmlText(xfdZip, "xlsx", { limits: { maxExpandedBytes: 60_000 } }),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "expanded_too_large",
    "sparse-column padding still respects cumulative maxExpandedBytes",
  );

  // 11. shared strings referenced from many cells share one cumulative output budget
  const bigSharedValue = "S".repeat(50_000);
  const fanOutCells = '<c t="s"><v>0</v></c>'.repeat(700);
  const sharedFanOutZip = buildZip([
    {
      name: "xl/sharedStrings.xml",
      data: b(`<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>${bigSharedValue}</t></si></sst>`),
      method: 0,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: b(`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${fanOutCells}</row></sheetData></worksheet>`),
      method: 0,
    },
  ]);
  assert.ok(sharedFanOutZip.length < 100_000, "fan-out ZIP itself is tiny (< 100 KiB)");
  assert.throws(
    () => extractOoxmlText(sharedFanOutZip, "xlsx", { limits: { maxExpandedBytes: sharedFanOutZip.length * 2 } }),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "expanded_too_large",
    "sharedStrings fan-out exceeding the output budget aborts immediately without OOM",
  );

  // 12. PPTX cumulative extracted output respects maxExpandedBytes (e.g. duplicate sldId fan-out)
  const slideText = "P".repeat(2_000);
  const dupSlideRefs = Array.from({ length: 20 }, (_, i) => `<p:sldId id="${256 + i}" r:id="rId1"/>`).join("");
  const pptxFanOutZip = buildZip([
    {
      name: "ppt/presentation.xml",
      data: b(`<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst>${dupSlideRefs}</p:sldIdLst></p:presentation>`),
      method: 0,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      data: b('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>'),
      method: 0,
    },
    {
      name: "ppt/slides/slide1.xml",
      data: b(`<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>${slideText}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`),
      method: 0,
    },
  ]);
    assert.throws(
      () => extractOoxmlText(pptxFanOutZip, "pptx", { limits: { maxExpandedBytes: 15_000 } }),
      (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "expanded_too_large",
      "duplicate slide fan-out exceeding maxExpandedBytes is rejected",
    );
  });

test("P1-27 L5 rejects ZIP parser differentials (duplicate CD names, LFH/CD mismatches, encrypted LFH, overlapping spans) while allowing streaming data-descriptor entries", () => {
  const validSheet = b('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Safe</t></is></c></row></sheetData></worksheet>');

  // 1. Duplicate normalized Central Directory entry name
  const duplicateZip = buildZip([
    { name: "xl/worksheets/sheet1.xml", data: validSheet, method: 0 },
    { name: "xl/worksheets/sheet1.xml", data: validSheet, method: 0 },
  ]);
  assert.throws(
    () => extractOoxmlText(duplicateZip, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "invalid_zip",
    "duplicate Central Directory entry names are rejected",
  );

  // 2. LFH vs CD filename mismatch
  const nameMismatch = Buffer.from(buildZip([{ name: "xl/worksheets/sheet1.xml", data: validSheet, method: 8 }]));
  nameMismatch.write("xl/worksheets/sheet2.xml", 30, "utf8");
  assert.throws(
    () => extractOoxmlText(nameMismatch, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "invalid_zip",
    "LFH/CD filename mismatch is rejected",
  );

  // 3. LFH encrypted bit set while CD flag claims unencrypted
  const lfhEncrypted = Buffer.from(buildZip([{ name: "xl/worksheets/sheet1.xml", data: validSheet, method: 8 }]));
  lfhEncrypted.writeUInt16LE(0x0001, 6);
  assert.throws(
    () => extractOoxmlText(lfhEncrypted, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "encrypted",
    "LFH encryption flag mismatch is rejected as encrypted",
  );

  // 4. LFH vs CD uncompressedSize mismatch (without data descriptor bit 3)
  const sizeMismatch = Buffer.from(buildZip([{ name: "xl/worksheets/sheet1.xml", data: validSheet, method: 8 }]));
  sizeMismatch.writeUInt32LE(validSheet.length + 1, 22);
  assert.throws(
    () => extractOoxmlText(sizeMismatch, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "invalid_zip",
    "LFH/CD uncompressed size mismatch is rejected",
  );

  // 5. Overlapping local data ranges (two distinct CD entries pointing to the same LFH offset)
  const baseTwo = Buffer.from(buildZip([
    { name: "xl/worksheets/sheet1.xml", data: validSheet, method: 8 },
    { name: "xl/worksheets/sheet2.xml", data: validSheet, method: 8 },
  ]));
  const eocdOffset = baseTwo.length - 22;
  const cdOffset = baseTwo.readUInt32LE(eocdOffset + 16);
  const firstCdNameLen = baseTwo.readUInt16LE(cdOffset + 28);
  const secondCdOffset = cdOffset + 46 + firstCdNameLen;
  baseTwo.writeUInt32LE(0, secondCdOffset + 42);
  // Also make second CD name match first LFH name? No — even before overlap check or with same payload range, overlap/name mismatch rejects.
  assert.throws(
    () => extractOoxmlText(baseTwo, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "invalid_zip",
    "overlapping entry ranges are rejected",
  );

  // 6. Stored entry where compressedSize !== uncompressedSize
  const badStored = Buffer.from(buildZip([{ name: "xl/worksheets/sheet1.xml", data: validSheet, method: 0 }]));
  badStored.writeUInt32LE(validSheet.length - 1, 22);
  const badStoredCd = badStored.readUInt32LE(badStored.length - 22 + 16);
  badStored.writeUInt32LE(validSheet.length - 1, badStoredCd + 24);
  assert.throws(
    () => extractOoxmlText(badStored, "xlsx"),
    (err: unknown) => err instanceof OoxmlExtractionError && err.reason === "invalid_zip",
    "stored entry with mismatched compressed/uncompressed size is rejected",
  );

  // 7. Positive control: valid streaming ZIP using data descriptor bit (flags 0x0008, LFH crc/sizes = 0, CD has true values)
  const streaming = Buffer.from(buildZip([{ name: "xl/worksheets/sheet1.xml", data: validSheet, method: 8, flags: 0x0008 }]));
  streaming.writeUInt32LE(0, 14);
  streaming.writeUInt32LE(0, 18);
  streaming.writeUInt32LE(0, 22);
  assert.match(extractOoxmlText(streaming, "xlsx"), /Safe/, "valid streaming data-descriptor entry extracts cleanly");
});

test("BLIND-20 AssistantMaterialAccess attaches .xlsx/.pptx, refuses ZIP bombs cleanly without orphan blobs, and preserves chunked long text", async () => {
  const home = await mkdtemp(join(tmpdir(), "molis-blind20-"));
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  const attachments = assistantAttachments(home);
  const access = new AssistantMaterialAccess(store, "web-user", attachments);
  try {
    // End-to-end .xlsx upload and readback
    const sheetBytes = Buffer.from(fixtureXlsx([["Feature", "Status"], ["BLIND-20", "Ready"]]));
    const sheetMat = await access.readAttachment({ name: "roadmap.xlsx", data: sheetBytes.toString("base64") });
    assert.equal(sheetMat.kind, "file");
    assert.ok(sheetMat.file_attachment);
    assert.match(sheetMat.text ?? "", /BLIND-20\tReady/);
    const sheetStored = await attachments.read(sheetMat.file_attachment!, { as: "text" });
    assert.equal(sheetStored.attachment.media_type, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

    // End-to-end .pptx upload and readback
    const deckBytes = Buffer.from(fixturePptx("Architecture Overview"));
    const deckMat = await access.readAttachment({ name: "overview.pptx", data: deckBytes.toString("base64") });
    assert.equal(deckMat.kind, "file");
    assert.ok(deckMat.file_attachment);
    assert.match(deckMat.text ?? "", /Architecture Overview/);
    const deckStored = await attachments.read(deckMat.file_attachment!, { as: "text" });
    assert.equal(deckStored.attachment.media_type, "application/vnd.openxmlformats-officedocument.presentationml.presentation");

    // ZIP bomb .xlsx upload leaves ZERO orphan blob on disk
    const bomb = buildZip([{ name: "xl/worksheets/sheet1.xml", data: Buffer.alloc(2 * 1024 * 1024, 0x42), method: 8, spoofUncompressedSize: 32 }]);
    const bombBlob = join(home, "conversation-attachments", "blobs", createHash("sha256").update(bomb).digest("hex"));
    await assert.rejects(
      access.readAttachment({ name: "bomb.xlsx", data: bomb.toString("base64") }),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.invalid" && error.text_key === "workbench.assistant.error.file-large" && error.text_args?.title === "bomb.xlsx",
    );
    assert.equal(existsSync(bombBlob), false, "rejected ZIP bomb writes no orphan blob to disk");

    // Surrogate-safe chunking helper
    const emojiText = "🟢".repeat(MATERIAL_PART_UNITS + 5);
    const emojiChunks = splitAttachmentChunks(emojiText);
    assert.equal(emojiChunks.map(c => c.text).join(""), emojiText, "surrogate pairs are never corrupted across chunk boundaries");
    assert.ok(emojiChunks.every(c => !/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(c.text)));

    // The whole original remains readable across attachment pages.
    const headMarker = "HEAD_SECTION_START\n";
    const midMarker = "\nMIDDLE_SECTION_MARK\n";
    const tailMarker = "\nTAIL_SECTION_END";
    const longText = headMarker + "甲".repeat(45_000) + midMarker + "乙".repeat(50_000) + tailMarker;
    const longMat = await access.readAttachment({ name: "long-report.txt", data: Buffer.from(longText, "utf8").toString("base64") });
    assert.equal(longMat.truncated, undefined, "a document within attachment storage is chunked rather than silently truncated");
    assert.equal(longMat.total_chars, longText.length);
    assert.ok((longMat.chunks ?? 0) >= 6);
    assert.ok(longMat.text?.includes(tailMarker));

    const inputs = await access.documentInputs([longMat]);
    assert.deepEqual(inputs.map(item => item.text), [longText]);
    const work = store.create({ actor_id: "web-user", title: "Long doc", scope: personalPartition.project_id, project_ref: personalPartition, origin: null });
    store.addRound(work.work_id, { run_id: "long-round", text: "Read", materials: inputs, context: null, started_at: new Date().toISOString() });
    const pages = await Promise.all(Array.from({ length: longMat.chunks! }, (_, i) =>
      access.material(work.work_id, longMat.material_id, { runId: "long-round", chunk: i + 1 })));
    assert.equal(pages.map(page => page.text ?? "").join(""), longText);
    const lastChunk = pages.at(-1)!;
    assert.equal(lastChunk.total_chars, longText.length);
    assert.equal(lastChunk.chunk_index, longMat.chunks);
    assert.equal(lastChunk.chunks, longMat.chunks);
    await assert.rejects(
      access.material(work.work_id, longMat.material_id, { runId: "long-round", chunk: longMat.chunks! + 1 }),
      (error: unknown) => error instanceof ActionError && error.code === "assistant.invalid" && error.text_key === "workbench.assistant.error.chunk-range" && error.text_args?.count === longMat.chunks,
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("Office 97, OpenDocument and RTF files attach with their text; a locked or older one says what to do and leaves nothing", async t => {
  const home = await mkdtemp(join(tmpdir(), "molis-old-office-"));
  const store = new AssistantStore(new DatabaseSync(":memory:"));
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const attachments = assistantAttachments(home), access = new AssistantMaterialAccess(store, "web-user", attachments);
  const attach = (name: string, bytes: Uint8Array) => access.readAttachment({ name, data: Buffer.from(bytes).toString("base64") });
  for (const [name, bytes, words, media] of [
    ["复盘.doc", office97("report.doc"), /报价改为一万二元/u, "application/msword"],
    ["台账.xls", office97("ledger.xls"), /2024-03-15\t上海分公司\t1234\.5/u, "application/vnd.ms-excel"],
    ["评审.ppt", office97("deck.ppt"), /讲稿：先说结论/u, "application/vnd.ms-powerpoint"],
    ["制度.odt", odt("值班制度", "夜班每两周轮换"), /夜班每两周轮换/u, "application/vnd.oasis.opendocument.text"],
    ["价目.ods", ods([["型号", "价格"], ["TP-2", "1299"]]), /TP-2[^\n]*1299/u, "application/vnd.oasis.opendocument.spreadsheet"],
    ["提案.odp", odp("第四季度重点"), /第四季度重点/u, "application/vnd.oasis.opendocument.presentation"],
    ["说明.rtf", rtf("退款说明", "七天内退回"), /七天内退回/u, "application/rtf"],
  ] as const) {
    const material = await attach(name, bytes);
    assert.match(material.text ?? "", words, name);
    assert.equal((await attachments.read(material.file_attachment!, { as: "text" })).attachment.media_type, media);
  }
  const { u16 } = bytesOf, blobs = join(home, "conversation-attachments", "blobs");
  for (const [name, bytes, text_key] of [
    ["加密.xlsx", compoundFile({ EncryptedPackage: Buffer.alloc(65) }), "workbench.material.error.office-locked"],
    ["加密.doc", compoundFile({ EncryptedPackage: Buffer.alloc(64) }), "workbench.material.error.office-locked"],
    ["九五.xls", compoundFile({ Book: Buffer.concat([biff(0x0809, u16(0x0500, 5, 0, 0)), biff(0x000a)]) }), "workbench.material.error.office-too-old"],
    ["坏了.ppt", Buffer.from("not a deck"), "workbench.assistant.error.file-unreadable"],
  ] as const) {
    await assert.rejects(attach(name, bytes), { code: "assistant.invalid", text_key }, name);
    assert.equal(existsSync(join(blobs, createHash("sha256").update(bytes).digest("hex"))), false, `${name} keeps nothing`);
  }
});
