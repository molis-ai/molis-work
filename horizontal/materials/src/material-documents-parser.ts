import type { ActionErrorText } from "@molis-ai/molis-work-contracts/platform/actions";
import { checkOfficeXml } from "./ooxml-extract.js";
import { OFFICE_ARCHIVE_LIMITS } from "./ooxml-archive.js";
import { CONVERSATION_ATTACHMENT_IMAGE_TYPES, materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { inflateRawSync } from "node:zlib";
import { unzipSync, zipSync } from "fflate";
import mammoth from "mammoth";
import type { MaterialDocument, MaterialBytes } from "@molis-ai/molis-work-contracts/services/materials";
import { decodeMaterialText, isMaterialFailure, materialErrors } from "./material-text-core.js";

/** R8 / L5-02: the document import holds the entire batch and its converted text in memory. */
const DOCUMENT_IMPORT_BYTES = 20 * 1024 * 1024;

/** The kinds of picture a page shows as they are. */
const PAGE_PICTURES: ReadonlySet<string> = new Set(CONVERSATION_ATTACHMENT_IMAGE_TYPES);

export type DocumentWorkerWarning =
  | { kind: "nested-archive"; name: string }
  | { kind: "unsupported-file"; name: string }
  | { kind: "docx-images"; count: number }
  | { kind: "word-note" }
  | { kind: "empty-body" }
  | { kind: "ignored-metadata"; name: string; count: number };

export type RawMaterialDocument = Omit<MaterialDocument, "coverage"> & {
  coverage: Omit<MaterialDocument["coverage"], "issues"> & { issues: DocumentWorkerWarning[] };
};

export interface RawMaterialDocumentBatch {
  documents: RawMaterialDocument[];
  warnings: DocumentWorkerWarning[];
}

interface ArchiveEntry {
  name: string;
  originalSize: number;
  compressedSize: number;
  compression: number;
  crc: number;
  dataOffset: number;
}
interface ImportBudget { expandedBytes: number; entries: number }

function invalid(message: string, text: ActionErrorText): never { throw materialErrors.invalid_document(message, text); }

function archivePath(name: string, source: string): string {
  const normalized = name.replaceAll("\\", "/");
  if (!normalized || normalized.length > 1024 || /[\u0000-\u001f]/.test(normalized)
    || normalized.startsWith("/") || /^[a-z]:/i.test(normalized)
    || normalized.split("/").includes("..")) {
    invalid("Unsafe archive path", { key: "workbench.material.error.archive-path", args: { name: source } });
  }
  return normalized;
}

/** Read directory metadata only. No entry is inflated until the entire archive passes. */
function inspectArchive(data: Buffer, source: string, budget: ImportBudget): ArchiveEntry[] {
  let end = -1;
  for (let offset = data.length - 22; offset >= Math.max(0, data.length - 65557); offset--) {
    if (data.readUInt32LE(offset) === 0x06054b50 && offset + 22 + data.readUInt16LE(offset + 20) === data.length) {
      end = offset;
      break;
    }
  }
  if (end < 0) invalid("Missing archive directory record", { key: "workbench.material.error.archive-invalid", args: { name: source } });
  const count = data.readUInt16LE(end + 10);
  const directorySize = data.readUInt32LE(end + 12);
  const directoryOffset = data.readUInt32LE(end + 16);
  if (data.readUInt16LE(end + 4) || data.readUInt16LE(end + 6)
    || data.readUInt16LE(end + 8) !== count || count === 0xffff
    || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    invalid("Split or ZIP64 archive not supported", { key: "workbench.material.error.archive-format", args: { name: source } });
  }
  if (count + budget.entries > OFFICE_ARCHIVE_LIMITS.maxEntries) invalid("Archive entry count exceeds import limit", { key: "workbench.material.error.archive-count", args: { limit: OFFICE_ARCHIVE_LIMITS.maxEntries } });
  if (directoryOffset + directorySize > end) invalid("Corrupt archive directory", { key: "workbench.material.error.archive-invalid", args: { name: source } });
  let cursor = directoryOffset;
  let expanded = 0;
  const entries: ArchiveEntry[] = [];
  const names = new Set<string>();
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > directoryOffset + directorySize || data.readUInt32LE(cursor) !== 0x02014b50) {
      invalid("Corrupt archive directory", { key: "workbench.material.error.archive-invalid", args: { name: source } });
    }
    const flags = data.readUInt16LE(cursor + 8);
    const compression = data.readUInt16LE(cursor + 10);
    const crc = data.readUInt32LE(cursor + 16);
    const compressedSize = data.readUInt32LE(cursor + 20);
    const originalSize = data.readUInt32LE(cursor + 24);
    const nameLength = data.readUInt16LE(cursor + 28);
    const extraLength = data.readUInt16LE(cursor + 30);
    const commentLength = data.readUInt16LE(cursor + 32);
    const localOffset = data.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > directoryOffset + directorySize || localOffset + 30 > directoryOffset
      || compressedSize === 0xffffffff || originalSize === 0xffffffff) {
      invalid("Invalid or ZIP64 directory", { key: "workbench.material.error.archive-format", args: { name: source } });
    }
    if (flags & (1 | 64 | 8192)) invalid("Encrypted archive not supported", { key: "workbench.material.error.archive-locked", args: { name: source } });
    if (compression !== 0 && compression !== 8) invalid("Unsupported compression method", { key: "workbench.material.error.archive-format", args: { name: source } });
    if (data.readUInt16LE(cursor + 34)) invalid("Split archive not supported", { key: "workbench.material.error.archive-format", args: { name: source } });
    const rawName = data.subarray(cursor + 46, cursor + 46 + nameLength);
    if (!(flags & 2048) && rawName.some((byte) => byte >= 128)) {
      invalid("Archive filename is not UTF-8", { key: "workbench.material.error.archive-encoding", args: { name: source } });
    }
    let name: string;
    try {
      name = flags & 2048 ? new TextDecoder("utf-8", { fatal: true }).decode(rawName) : rawName.toString("latin1");
    } catch { invalid("Invalid archive filename encoding", { key: "workbench.material.error.archive-encoding", args: { name: source } }); }
    name = archivePath(name, source);
    if (names.has(name)) invalid("Duplicate archive path", { key: "workbench.material.error.archive-duplicate", args: { archive: source, name } });
    names.add(name);
    if (originalSize > OFFICE_ARCHIVE_LIMITS.maxExpandedBytes) invalid("Expanded archive entry exceeds size limit", { key: "workbench.material.error.archive-entry-large", args: { archive: source, name } });
    if (originalSize > Math.max(1, compressedSize) * OFFICE_ARCHIVE_LIMITS.maxCompressionRatio) {
      invalid("Unsafe archive compression ratio", { key: "workbench.material.error.archive-ratio", args: { archive: source, name } });
    }
    expanded += originalSize;
    if (expanded + budget.expandedBytes > DOCUMENT_IMPORT_BYTES) invalid("Expanded files exceed 20 MiB", { key: "workbench.material.error.archive-size" });
    if (data.readUInt32LE(localOffset) !== 0x04034b50
      || data.readUInt16LE(localOffset + 6) !== flags
      || data.readUInt16LE(localOffset + 8) !== compression) {
      invalid("Corrupt archive entry header", { key: "workbench.material.error.archive-entry", args: { archive: source, name } });
    }
    const localNameLength = data.readUInt16LE(localOffset + 26);
    const localExtraLength = data.readUInt16LE(localOffset + 28);
    const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
    if (dataOffset + compressedSize > directoryOffset
      || !rawName.equals(data.subarray(localOffset + 30, localOffset + 30 + localNameLength))
      || (!(flags & 8) && (data.readUInt32LE(localOffset + 14) !== crc
        || data.readUInt32LE(localOffset + 18) !== compressedSize
        || data.readUInt32LE(localOffset + 22) !== originalSize))) {
      invalid("Corrupt archive entry data", { key: "workbench.material.error.archive-entry", args: { archive: source, name } });
    }
    entries.push({ name, originalSize, compressedSize, compression, crc, dataOffset });
    cursor = next;
  }
  if (cursor !== directoryOffset + directorySize) invalid("Invalid archive directory length", { key: "workbench.material.error.archive-invalid", args: { name: source } });

  // fflate's filter is deliberately metadata-only. Node's bounded inflater below also
  // protects against forged originalSize values, before any unbounded allocation.
  let inspected = 0;
  unzipSync(data, { filter: (entry) => {
    const expected = entries[inspected++];
    if (!expected || archivePath(entry.name, source) !== expected.name
      || entry.originalSize !== expected.originalSize || entry.size !== expected.compressedSize
      || entry.originalSize > OFFICE_ARCHIVE_LIMITS.maxExpandedBytes) invalid("Inconsistent archive metadata", { key: "workbench.material.error.archive-invalid", args: { name: source } });
    return false;
  } });
  if (inspected !== entries.length) invalid("Incomplete archive entries", { key: "workbench.material.error.archive-invalid", args: { name: source } });
  budget.entries += count;
  budget.expandedBytes += expanded;
  return entries;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(data: Uint8Array): number {
  let value = 0xffffffff;
  for (const byte of data) value = CRC_TABLE[(value ^ byte) & 255] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function unpackArchive(data: Buffer, source: string, budget: ImportBudget): Array<{ name: string; data: Buffer }> {
  try {
    const entries = inspectArchive(data, source, budget);
    return entries.map((entry) => {
      const compressed = data.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
      const content = entry.compression === 0 ? compressed : inflateRawSync(compressed, {
        maxOutputLength: Math.max(1, entry.originalSize),
      });
      if (content.length !== entry.originalSize || crc32(content) !== entry.crc) {
        invalid("Archive entry length or checksum mismatch", { key: "workbench.material.error.archive-entry", args: { archive: source, name: entry.name } });
      }
      return { name: entry.name, data: content };
    });
  } catch (error) {
    if (isMaterialFailure(error)) throw error;
    invalid("Archive decompression failed", { key: "workbench.material.error.archive-invalid", args: { name: source } });
  }
}

export async function parseMaterialDocuments(sources: readonly MaterialBytes[]): Promise<RawMaterialDocumentBatch> {
  // Pictures have a budget of their own, as large as the text's: a document full of photos still comes in with its words.
  let archiveOutputBytes = 0, archivePictureChars = 0;
  const result: RawMaterialDocumentBatch = { documents: [], warnings: [] };
  const budget: ImportBudget = { expandedBytes: 0, entries: 0 };

  async function addDocument(name: string, data: Buffer, fromArchive: boolean): Promise<void> {
    const format = materialFormatOf(name)?.document;
    if (!format || format === "archive") {
      result.warnings.push({ kind: format === "archive" ? "nested-archive" : "unsupported-file", name });
      return;
    }
    try {
      let content: string, documentFormat: MaterialDocument["format"];
      const warnings: DocumentWorkerWarning[] = [];
      if (format === "word") {
        const entries = unpackArchive(data, name, budget);
        if (!entries.some((entry) => entry.name === "[Content_Types].xml")
          || !entries.some((entry) => entry.name === "word/document.xml")) invalid("Missing DOCX parts", { key: "workbench.material.error.docx", args: { name } });
        // Repackage verified bytes so Mammoth never inflates unchecked, forged entries.
        const safeEntries: Record<string, Uint8Array> = Object.create(null) as Record<string, Uint8Array>;
        for (const entry of entries) {
          checkOfficeXml(entry.name, entry.data);
          safeEntries[entry.name] = entry.data;
        }
        let imageCount = 0, pictureChars = 0;
        const html = await mammoth.convertToHtml({ buffer: Buffer.from(zipSync(safeEntries, { level: 0 })) }, {
          externalFileAccess: false,
          styleMap: ["u => u"],
          // A picture a page can show comes along in the HTML itself; any other kind, or one past the budget, leaves its description if there is one.
          convertImage: mammoth.images.imgElement(async image => {
            const type = image.contentType.toLowerCase();
            // One kept outside the file is never fetched: reading it fails.
            const data = PAGE_PICTURES.has(type) ? await image.readAsBase64String().catch(() => "") : "";
            if (!data || archivePictureChars + pictureChars + data.length > DOCUMENT_IMPORT_BYTES) { imageCount++; return { src: "" }; }
            pictureChars += data.length;
            return { src: `data:${type};base64,${data}` };
          }),
        });
        if (imageCount) warnings.push({ kind: "docx-images", count: imageCount });
        // Converter diagnostics can include document-internal identifiers and are not written in the reader's language.
        if (html.messages.length) warnings.push({ kind: "word-note" });
        content = html.value; documentFormat = "html";
        archivePictureChars += pictureChars;
        archiveOutputBytes -= pictureChars;
      } else {
        content = decodeMaterialText(data); documentFormat = format;
      }
      if (fromArchive || format === "word") {
        archiveOutputBytes += Buffer.byteLength(content);
        if (archiveOutputBytes > DOCUMENT_IMPORT_BYTES) invalid("Extracted text exceeds 20 MiB", { key: "workbench.material.error.text-size" });
      }
      if (!content.trim()) warnings.push({ kind: "empty-body" });
      result.documents.push({ name, format: documentFormat, content,
        coverage: { status: !content.trim() ? "insufficient" : warnings.length ? "partial" : "sufficient", issues: warnings, truncated: false } });
    } catch (error) {
      if (isMaterialFailure(error)) throw error;
      invalid("Document conversion failed", { key: "workbench.material.error.conversion", args: { name } });
    }
  }

  for (const upload of sources) {
    if (materialFormatOf(upload.file_name)?.document !== "archive") {
      await addDocument(upload.file_name, Buffer.from(upload.bytes), false);
      continue;
    }
    const entries = unpackArchive(Buffer.from(upload.bytes), upload.file_name, budget);
    let metadataCount = 0;
    for (const entry of entries) {
      if (entry.name.endsWith("/")) continue;
      if (entry.name.split("/").some((part) => part === "__MACOSX" || part === ".DS_Store" || part.startsWith("._"))) {
        metadataCount++;
        continue;
      }
      await addDocument(`${upload.file_name} / ${entry.name}`, entry.data, true);
    }
    if (metadataCount) result.warnings.push({ kind: "ignored-metadata", name: upload.file_name, count: metadataCount });
  }
  return result;
}
