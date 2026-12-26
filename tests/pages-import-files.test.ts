import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { pagesActions, pagesSchema, type PreparedPagesImport } from "@molis-ai/molis-work-plugin-pages";
import { servePages } from "./fixtures/pages-runtime.js";
import { readMaterialUploads } from "@molis-ai/molis-work-service-materials";

const requirePages = createRequire(new URL("../horizontal/materials/package.json", import.meta.url));
const { zipSync } = requirePages("fflate") as {
  zipSync(entries: Record<string, Uint8Array>, options?: { level: number }): Uint8Array;
};
const upload = (name: string, content: string | Uint8Array) => ({ name, data: Buffer.from(content).toString("base64") });
const zip = (entries: Record<string, string | Uint8Array>, level = 0): Buffer => Buffer.from(zipSync(
  Object.fromEntries(Object.entries(entries).map(([name, value]) => [name, Buffer.from(value)])), { level },
));
const minimalDocx = (externalImage = false): Buffer => zip({
  "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?>
    <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
    </Types>`,
  "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
    </Relationships>`,
  "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
      xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
      xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
      <w:p><w:r><w:t>飞书导出的中文正文</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:b/></w:rPr><w:t>保留粗体</w:t></w:r></w:p>
      <w:p><w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>保留下划线</w:t></w:r></w:p>
      ${externalImage ? `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="图片" descr="外部图片说明"/>
        <a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:link="rIdImage"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>
      </wp:inline></w:drawing></w:r></w:p>` : ""}
    </w:body></w:document>`,
  ...(externalImage ? {
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rIdImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"
        Target="file:///this-file-does-not-exist/pages-import-never-read.png" TargetMode="External"/>
      </Relationships>`,
  } : {}),
});

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
/** A Word file with one PNG and one drawing of a kind no page shows, each in its own paragraph. */
const picturedDocx = (): Buffer => {
  const drawing = (id: number, alt: string) => `<w:p><w:r><w:drawing><wp:inline><wp:docPr id="${id}" name="图片" descr="${alt}"/>
    <a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="rId${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  const said = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  return zip({
    "[Content_Types].xml": `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>
      <Default Extension="png" ContentType="image/png"/><Default Extension="emf" ContentType="image/x-emf"/>
      <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image2.emf"/></Relationships>`,
    "word/media/image1.png": PIXEL, "word/media/image2.emf": Buffer.from("not shown by a page"),
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
      xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>
      ${said("图在下面")}${drawing(1, "展位平面图")}${drawing(2, "矢量图")}${said("图在上面")}</w:body></w:document>`,
  });
};

function centralOffset(buffer: Buffer): number {
  return buffer.readUInt32LE(buffer.length - 6);
}

// W5-01-PAGES-03: the files are read by the Runtime's materials service and converted by Pages inside pages.previewImport, so every
// case below runs through the actual project Runtime (one per file, shared by the cases). Pages' own conversion is the same code as before.
test("W5-01-PAGES-03 the Pages import reader on the project Runtime", async (t) => {
  const pages = await servePages(t);
  const preparePagesImport = (files: ReadonlyArray<{ name: string; data: string }>): Promise<PreparedPagesImport> =>
    pages.bound.invoke(pagesActions.previewImport, { files: [...files] });
  // Pages maps every material refusal to pages.invalid. Check the reader's exact reason on the same inputs as well.
  async function refusedFiles(files: { name: string; data: string }[], refusal: { code: string; text_key: string; text_args?: Record<string, string | number> }) {
    await assert.rejects(preparePagesImport(files), { code: "pages.invalid" });
    await assert.rejects(readMaterialUploads(files.map(file => ({ file_name: file.name, data_base64: file.data }))), refusal);
  }
  await t.test("Pages import reads mixed files with deterministic keys and valid editor documents", async () => {
    const files = [upload("笔记.md", "# 导入标题\n\n来自 Notion 的 **中文正文**"), upload("记录.txt", "第一行\n第二行")];
    const result = await preparePagesImport(files);
    assert.equal(result.documents.length, 2);
    assert.deepEqual(result.documents.map((document) => document.key), ["document-1", "document-2"]);
    assert.equal(result.documents[0].name, "笔记.md");
    assert.match(JSON.stringify(result.documents[0].body), /中文正文/);
    for (const document of result.documents) pagesSchema.nodeFromJSON(document.body).check();
    assert.deepEqual((await preparePagesImport(files)).documents, result.documents);
  });

  await t.test("Notion ZIP imports nested documents as separate Pages and reports skipped attachments", async () => {
    const archive = zip({
      "工作区/产品 0123456789abcdef0123456789abcdef.md": "# 产品\n\n文档内容",
      "工作区/项目/计划.html": "<h1>计划</h1><p>HTML 正文</p>",
      "工作区/数据.csv": "姓名,状态\n张三,完成",
      "工作区/image.png": new Uint8Array([137, 80, 78, 71]),
      "__MACOSX/._计划.html": "metadata",
      ".DS_Store": "metadata",
    }, 6);
    const result = await preparePagesImport([upload("Notion.zip", archive)]);
    assert.equal(result.documents.length, 3);
    assert.match(result.documents[0].name, /^Notion\.zip \/ 工作区\//);
    assert.ok(result.warnings.some((warning) => warning.includes("image.png")));
    assert.ok(result.warnings.some((warning) => warning.includes("2 个系统元数据")));
    for (const document of result.documents) pagesSchema.nodeFromJSON(document.body).check();
  });

  await t.test("real DOCX package converts through Mammoth, directly and inside a ZIP", async () => {
    const document = minimalDocx();
    const result = await preparePagesImport([upload("飞书.docx", document), upload("导出.zip", zip({ "嵌套/另一份.docx": document }))]);
    assert.equal(result.documents.length, 2);
    for (const entry of result.documents) {
      assert.match(JSON.stringify(entry.body), /飞书导出的中文正文/);
      assert.match(JSON.stringify(entry.body), /"type":"strong"/);
      assert.match(JSON.stringify(entry.body), /"type":"underline"/);
      pagesSchema.nodeFromJSON(entry.body).check();
    }
  });

  await t.test("UTF-16 BOM text exports import without becoming binary content", async () => {
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("中文导出", "utf16le")]);
    const result = await preparePagesImport([upload("文本.txt", bytes)]);
    assert.match(JSON.stringify(result.documents[0].body), /中文导出/);
  });

  await t.test("DOCX linked images preserve visible descriptions without reading external files", async () => {
    const result = await preparePagesImport([upload("外部图片.docx", minimalDocx(true))]);
    assert.match(JSON.stringify(result.documents[0].body), /外部图片说明/);
    assert.ok(result.documents[0].warnings.some((warning) => warning.includes("1 张图片")));
    assert.ok(!result.documents[0].warnings.some((warning) => warning.includes("could not read external image")));
    assert.doesNotMatch(JSON.stringify(result.documents[0].body), /file:\/\/\//);
  });

  await t.test("R-56 a Word file's own pictures come in where they stood; a kind no page shows leaves its description", async () => {
    const files = [upload("带图.docx", picturedDocx())];
    const preview = await preparePagesImport(files);
    assert.doesNotMatch(JSON.stringify(preview), /base64/, "a preview carries no picture");
    assert.ok(preview.documents[0].warnings.some(warning => warning.includes("1 张图片")));
    const { documents } = await pages.bound.invoke(pagesActions.import, { files, selected_keys: ["document-1"], request_id: crypto.randomUUID() });
    const blocks = documents[0]!.body.content as Array<{ type: string; attrs?: { src?: string; alt?: string }; content?: Array<{ text?: string }> }>;
    assert.deepEqual(blocks.map(block => [block.type, block.content?.map(({ text }) => text).join("") ?? block.attrs?.alt]),
      [["paragraph", "图在下面"], ["image", "展位平面图"], ["paragraph", blocks[2]!.content!.map(({ text }) => text).join("")], ["paragraph", "图在上面"]]);
    assert.match(blocks[2]!.content![0]!.text!, /矢量图/);
    assert.match(blocks[1]!.attrs!.src!, /^picture:[0-9a-f]{64}$/, "kept once beside the text, as a pasted one is");
    const kept = await pages.bound.invoke(pagesActions.picture, { src: blocks[1]!.attrs!.src! });
    assert.deepEqual([kept.media_type, kept.base64], ["image/png", PIXEL.toString("base64")]);
  });

  await t.test("unsupported files warn while corrupt supported files reject the entire batch", async () => {
    const result = await preparePagesImport([upload("图片.png", "attachment"), upload("正常.md", "正常内容")]);
    assert.equal(result.documents.length, 1);
    assert.match(result.warnings[0], /图片\.png/);
    await refusedFiles([upload("正常.md", "正常内容"), upload("损坏.docx", "not a docx")], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-invalid", text_args: { name: "损坏.docx" } });
    await refusedFiles([upload("伪装.docx", zip({ "a.md": "no Word data" }))], { code: "material.extraction_failed", text_key: "workbench.material.error.docx" });
    await refusedFiles([upload("损坏.zip", "not a zip")], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-invalid", text_args: { name: "损坏.zip" } });
    await refusedFiles([upload("图片.png", "attachment")], { code: "material.extraction_failed", text_key: "workbench.material.error.import-types" });
    // The schema (minItems: 1) now refuses an empty batch before any reader runs; the old reader checked it by hand.
    await assert.rejects(preparePagesImport([]), { code: "actions.input_invalid" });
  });

  await t.test("ZIP rejects traversal, encrypted entries, duplicate paths and corrupted bytes", async () => {
    for (const path of ["../evil.md", "/absolute.md", "C:\\evil.md", "nested\\..\\evil.md"]) {
      await refusedFiles([upload("不安全.zip", zip({ [path]: "bad" }))], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-path" });
    }
    const encrypted = zip({ "a.md": "body" });
    const encryptedCentral = centralOffset(encrypted);
    encrypted.writeUInt16LE(encrypted.readUInt16LE(6) | 1, 6);
    encrypted.writeUInt16LE(encrypted.readUInt16LE(encryptedCentral + 8) | 1, encryptedCentral + 8);
    await refusedFiles([upload("加密.zip", encrypted)], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-locked" });

    const duplicate = zip({ "a.md": "A", "b.md": "B" });
    const duplicateCentral = centralOffset(duplicate);
    const secondCentral = duplicateCentral + 46 + duplicate.readUInt16LE(duplicateCentral + 28)
      + duplicate.readUInt16LE(duplicateCentral + 30) + duplicate.readUInt16LE(duplicateCentral + 32);
    duplicate[secondCentral + 46] = "a".charCodeAt(0);
    duplicate[duplicate.readUInt32LE(secondCentral + 42) + 30] = "a".charCodeAt(0);
    await refusedFiles([upload("重复.zip", duplicate)], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-duplicate" });

    const corrupted = zip({ "a.md": "original" });
    corrupted[30 + corrupted.readUInt16LE(26) + corrupted.readUInt16LE(28)] ^= 1;
    await refusedFiles([upload("损坏.zip", corrupted)], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-entry", text_args: { archive: "损坏.zip", name: "a.md" } });
  });

  await t.test("ZIP filenames with non-ASCII bytes must explicitly declare UTF-8", async () => {
    const archive = zip({ "中文文件.md": "中文内容" });
    const directory = centralOffset(archive);
    archive.writeUInt16LE(archive.readUInt16LE(6) & ~2048, 6);
    archive.writeUInt16LE(archive.readUInt16LE(directory + 8) & ~2048, directory + 8);
    await refusedFiles([upload("旧编码.zip", archive)], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-encoding" });
  });

  await t.test("size and compression limits reject entries before unsafe inflation", async () => {
    const oversized = zip({ "a.md": "tiny" });
    const directory = centralOffset(oversized);
    oversized.writeUInt32LE(64 * 1024 * 1024 + 1, 22);
    oversized.writeUInt32LE(64 * 1024 * 1024 + 1, directory + 24);
    await refusedFiles([upload("超限.zip", oversized)], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-entry-large" });

    const compressedBomb = zip({ "a.md": "A".repeat(200_000) }, 9);
    await refusedFiles([upload("高压缩比.zip", compressedBomb)], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-ratio" });

    // Forge a small originalSize in both headers: bounded inflation must still reject it.
    compressedBomb.writeUInt32LE(10, 22);
    compressedBomb.writeUInt32LE(10, centralOffset(compressedBomb) + 24);
    await refusedFiles([upload("伪造大小.zip", compressedBomb)], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-invalid" });

    // SLIM-20-L1o: plain documents do not consume an archive expansion budget.
    const largePlain = Buffer.from(" ".repeat(10 * 1024 * 1024) + "文末");
    await assert.rejects(preparePagesImport([upload("长文.txt", largePlain)]), {
      code: "pages.invalid", text_key: "pages.error.import-too-large", text_args: { name: "长文.txt", limit: 1 },
    });
  });

  await t.test("all documents import while archive entry and expansion limits protect the batch", async () => {
    const documents = Object.fromEntries(Array.from({ length: 101 }, (_, index) => [`${index}.md`, `body-${index}`]));
    const imported = await preparePagesImport([upload("文档.zip", zip(documents))]);
    assert.deepEqual(imported.documents.map(document => document.name).sort(), Object.keys(documents).map(name => "文档.zip / " + name).sort());
    assert.ok(JSON.stringify(imported.documents.find(document => document.name === "文档.zip / 100.md")?.body).includes("body-100"));
    const entries = Object.fromEntries(Array.from({ length: 5001 }, (_, index) => [`${index}.png`, ""]));
    await refusedFiles([upload("太多文件.zip", zip(entries))], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-count", text_args: { limit: 5000 } });

    const block = Buffer.alloc(16 * 1024);
    let seed = 42;
    for (let index = 0; index < block.length; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      block[index] = seed >>> 24;
    }
    // Repeated random blocks keep the compression ratio below 200, while 5 x 5 MiB exceeds the budget.
    const largeEntry = Buffer.concat(Array.from({ length: 320 }, () => block));
    const aggregate = zip(Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`${index}.png`, largeEntry])), 1);
    await refusedFiles([upload("总解压超限.zip", aggregate)], { code: "material.extraction_failed", text_key: "workbench.material.error.archive-size" });
  });

  await t.test("invalid base64 and invalid text encoding reject before producing documents", async () => {
    await refusedFiles([{ name: "bad.md", data: "%%%=" }], { code: "material.invalid_document", text_key: "workbench.material.error.invalid-upload", text_args: { name: "bad.md" } });
    await refusedFiles([upload("bad.md", Buffer.from("82b182f182c982bf82cd", "hex"))], { code: "material.extraction_failed", text_key: "workbench.material.error.encoding" });
    await refusedFiles([upload("binary.txt", new Uint8Array([65, 0, 66]))], { code: "material.extraction_failed", text_key: "workbench.material.error.binary" });
  });
});
