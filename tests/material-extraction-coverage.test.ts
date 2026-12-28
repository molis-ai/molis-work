import "./fixtures/host-provisions.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { blobFromBytes } from "@molis-ai/molis-work-plugin-sdk";
import { runWithLocale } from "@molis-ai/molis-work-host-base";
import { extractMaterial } from "@molis-ai/molis-work-service-materials";
import { createMaterialExtractor, readMaterialDocuments, readMaterialFile } from "@molis-ai/molis-work-service-materials/testing";
import { pdf } from "./fixtures/material-pdf.js";
import { withPicture, wordDocument } from "./fixtures/office-files.js";

function temporary(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "material-coverage-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test("a streaming source may reuse its buffer for each part", async () => {
  const blob = { info: { size: 6 }, async *stream() {
    const row = Buffer.alloc(3);
    for (const word of ["甲", "乙"]) {
      row.write(word);
      yield row;
    }
    row.fill(65);
  } };
  const read = await extractMaterial({ file_name: "list.txt", blob });
  assert.equal(read.text, "甲乙");
});

for (const endian of ["little", "big"]) test(`a bounded UTF-16 ${endian} endian file ends on a whole character`, async t => {
  const path = join(temporary(t), "list.txt"), bytes = Buffer.from("\ufeffA📝BC", "utf16le");
  if (endian === "big") bytes.swap16();
  writeFileSync(path, bytes);
  for (const limit of [5, 6, 7, 8]) {
    const read = await readMaterialFile({ path, file_name: "list.txt", size: bytes.length }, limit);
    assert.equal(read.text, limit < 8 ? "A" : "A📝");
    assert.equal(read.coverage.truncated, true);
  }
});

for (const code of ["character_limit", "pdf_page_limit"]) test(`native ${code} means the document is truncated`, async t => {
  const helperPath = join(temporary(t), "helper");
  const payload = { extractor: "macos-pdfkit-vision", text: "A", pages: [{ number: 1, text: "A", method: "pdf-text" }],
    coverage: { status: "partial", processed_pages: 1, total_pages: 2, issue_codes: [{ code, limit: 1 }] } };
  writeFileSync(helperPath, `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(payload))});\n`, { mode: 0o700 });
  const read = await createMaterialExtractor({ platform: "darwin", helperPath })({ file_name: "scan.pdf", blob: blobFromBytes(pdf(["A", "B"])) }, { pdfMode: "ocr" });
  assert.equal(read.coverage.truncated, true);
  assert.equal(read.coverage.issues.length, 1);
});

const { zipSync, unzipSync } = createRequire(new URL("../horizontal/materials/package.json", import.meta.url))("fflate") as {
  zipSync(entries: Record<string, Uint8Array>): Uint8Array;
  unzipSync(bytes: Uint8Array): Record<string, Uint8Array>;
};

test("an unknown Word style leaves the words intact and keeps converter diagnostics out of the reader's warnings", async () => {
  const parts = unzipSync(wordDocument("保留这句话"));
  const doc = Buffer.from(parts["word/document.xml"]!).toString();
  parts["word/document.xml"] = Buffer.from(doc.replace("<w:p>", '<w:p><w:pPr><w:pStyle w:val="DraftInternalTag"/></w:pPr>'));
  const bytes = zipSync(parts);
  const notes = new Set<string>();
  for (const locale of ["zh", "ja", "en"] as const) {
    const { documents } = await runWithLocale(locale, () => readMaterialDocuments([{ file_name: "draft.docx", bytes }]));
    const { content, coverage } = documents[0]!;
    assert.ok(content.includes("保留这句话"));
    assert.equal(coverage.status, "partial");
    assert.ok(coverage.issues.length);
    assert.ok(!coverage.issues.join(" ").includes("DraftInternalTag"), coverage.issues.join(" "));
    notes.add(coverage.issues.join(" "));
  }
  assert.equal(notes.size, 3);
});

for (const description of ["", "绿色路线"]) test("an omitted picture leaves only its own description, if present: " + (description || "none"), async () => {
  const parts = unzipSync(withPicture(wordDocument("图示"), "word/media/photo.png", Buffer.from("unsupported picture")));
  const doc = Buffer.from(parts["word/document.xml"]!).toString();
  const rels = "word/_rels/document.xml.rels";
  parts[rels] = Buffer.from(Buffer.from(parts[rels]!).toString().replace("photo.png", "photo.emf"));
  parts["word/media/photo.emf"] = parts["word/media/photo.png"]!;
  delete parts["word/media/photo.png"];
  parts["[Content_Types].xml"] = Buffer.from(Buffer.from(parts["[Content_Types].xml"]!).toString()
    .replace("</Types>", '<Default Extension="emf" ContentType="image/x-emf"/></Types>'));
  parts["word/document.xml"] = Buffer.from(doc.replace("<a:graphic ", `<wp:docPr id="1" name="map" descr="${description}"/><a:graphic `));
  const result = await readMaterialDocuments([{ file_name: "map.docx", bytes: zipSync(parts) }]);
  const { content, coverage } = result.documents[0]!;
  assert.ok(content.includes("图示"));
  assert.equal(content.includes("绿色路线"), Boolean(description));
  assert.equal(coverage.status, "partial");
  assert.ok(coverage.issues.length > 0);
  assert.ok(!content.includes("data:image/"));
});
