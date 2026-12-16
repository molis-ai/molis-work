import { OFFICE_ARCHIVE_LIMITS, type OfficeArchiveLimits } from "../office-archive-limits.js";
import { crc32, inflateRawSync } from "node:zlib";

/**
 * Pure JavaScript OOXML (`.xlsx`, `.pptx`) text extraction using only Node's built-in `node:zlib` and a non-recursive XML scanner
 * (BLIND-20). Enforces strict L5 decompression-bomb and XML-depth guards with zero silent bypasses.
 */
export type OoxmlErrorReason =
  | "invalid_zip"
  | "compression_bomb"
  | "too_many_entries"
  | "expanded_too_large"
  | "xml_depth_exceeded"
  | "xml_entity_forbidden"
  | "unsafe_path"
  | "encrypted"
  | "unsupported_method";

export class OoxmlExtractionError extends Error {
  readonly reason: OoxmlErrorReason;

  constructor(reason: OoxmlErrorReason, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "OoxmlExtractionError";
    this.reason = reason;
  }
}

interface ZipEntry {
  name: string;
  flags: number;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  dataStart: number;
  dataEnd: number;
}

interface InflateAccounting {
  totalExpandedBytes: number;
  totalCompressedBytes: number;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_EOCD_SEARCH = 22 + 65_535;
/** Excel's valid column range: A (1) .. XFD (16,384). */
const MAX_XLSX_COLUMNS = 16_384;
/** Show isolated cells beyond the tabular area by address instead of padding out thousands of blank columns. */
function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}

/** Tracks cumulative extracted text length across sheets/slides to prevent fan-out and sparse-padding OOM bombs (L5). */
class OutputBudget {
  private used = 0;

  constructor(private readonly maxChars: number) {}

  consume(chars: number): void {
    if (chars <= 0) return;
    this.used += chars;
    if (this.used > this.maxChars) {
      throw new OoxmlExtractionError("expanded_too_large", "Extracted text exceeds the size limit");
    }
  }
}

function validateEntryPath(rawName: string): string {
  if (!rawName || rawName.includes("\u0000") || rawName.includes("\\") || rawName.startsWith("/")) {
    throw new OoxmlExtractionError("unsafe_path", "Unsafe ZIP entry path");
  }
  const trimmed = rawName.endsWith("/") ? rawName.slice(0, -1) : rawName;
  if (!trimmed) return "";
  const segments = trimmed.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new OoxmlExtractionError("unsafe_path", "ZIP entry path escapes the archive");
    }
  }
  return trimmed;
}

function checkRatio(expanded: number, compressed: number, limits: OfficeArchiveLimits): void {
  if (expanded === 0) return;
  if (compressed <= 0 || expanded > compressed * limits.maxCompressionRatio) {
    throw new OoxmlExtractionError("compression_bomb", "ZIP compression ratio exceeds the limit");
  }
}

function findEocd(bytes: Buffer): number {
  if (bytes.length < 22) {
    throw new OoxmlExtractionError("invalid_zip", "ZIP archive is too short");
  }
  const earliest = Math.max(0, bytes.length - MAX_EOCD_SEARCH);
  for (let offset = bytes.length - 22; offset >= earliest; offset -= 1) {
    if (bytes.readUInt32LE(offset) !== EOCD_SIG) continue;
    const commentLen = bytes.readUInt16LE(offset + 20);
    if (offset + 22 + commentLen === bytes.length) return offset;
  }
  throw new OoxmlExtractionError("invalid_zip", "Missing OOXML end of central directory");
}

function inspectOfficeZip(bytes: Buffer, limits: OfficeArchiveLimits = OFFICE_ARCHIVE_LIMITS, signal?: AbortSignal): Map<string, ZipEntry> {
  signal?.throwIfAborted();
  const eocd = findEocd(bytes);
  const diskNumber = bytes.readUInt16LE(eocd + 4);
  const cdDisk = bytes.readUInt16LE(eocd + 6);
  const diskEntries = bytes.readUInt16LE(eocd + 8);
  const totalEntries = bytes.readUInt16LE(eocd + 10);
  const cdSize = bytes.readUInt32LE(eocd + 12);
  const cdOffset = bytes.readUInt32LE(eocd + 16);

  if (diskNumber !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
    throw new OoxmlExtractionError("invalid_zip", "Split or incomplete ZIP archive");
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new OoxmlExtractionError("expanded_too_large", "Archive exceeds the size limit");
  }
  if (totalEntries > limits.maxEntries) {
    throw new OoxmlExtractionError("too_many_entries", "ZIP entry count exceeds the limit");
  }
  if (cdOffset + cdSize > eocd) {
    throw new OoxmlExtractionError("invalid_zip", "Invalid ZIP directory bounds");
  }

  const entries = new Map<string, ZipEntry>();
  const seenDirectoryNames = new Set<string>();
  const spans: Array<{ start: number; end: number }> = [];
  let pos = cdOffset;
  let declaredExpandedTotal = 0;
  let declaredCompressedTotal = 0;

  for (let index = 0; index < totalEntries; index += 1) {
    if ((index & 63) === 0) signal?.throwIfAborted();
    if (pos + 46 > cdOffset + cdSize) {
      throw new OoxmlExtractionError("invalid_zip", "Truncated ZIP directory entry");
    }
    if (bytes.readUInt32LE(pos) !== CD_SIG) {
      throw new OoxmlExtractionError("invalid_zip", "Invalid ZIP directory entry signature");
    }
    const flags = bytes.readUInt16LE(pos + 8);
    const method = bytes.readUInt16LE(pos + 10);
    const entryCrc32 = bytes.readUInt32LE(pos + 16);
    const compressedSize = bytes.readUInt32LE(pos + 20);
    const uncompressedSize = bytes.readUInt32LE(pos + 24);
    const nameLen = bytes.readUInt16LE(pos + 28);
    const extraLen = bytes.readUInt16LE(pos + 30);
    const commentLen = bytes.readUInt16LE(pos + 32);
    const localHeaderOffset = bytes.readUInt32LE(pos + 42);
    const headerEnd = pos + 46 + nameLen + extraLen + commentLen;
    if (headerEnd > cdOffset + cdSize) {
      throw new OoxmlExtractionError("invalid_zip", "ZIP directory entry exceeds its bounds");
    }
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new OoxmlExtractionError("expanded_too_large", "Archive exceeds the size limit");
    }
    if ((flags & 0x0001) !== 0) {
      throw new OoxmlExtractionError("encrypted", "Encrypted ZIP entry");
    }
    if (method !== 0 && method !== 8) {
      throw new OoxmlExtractionError("unsupported_method", "Unsupported ZIP compression method");
    }
    if (method === 0 && compressedSize !== uncompressedSize) {
      throw new OoxmlExtractionError("invalid_zip", "Stored ZIP entry sizes differ");
    }
    const rawName = bytes.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos = headerEnd;
    if (localHeaderOffset + 30 > cdOffset || bytes.readUInt32LE(localHeaderOffset) !== LFH_SIG) {
      throw new OoxmlExtractionError("invalid_zip", "Invalid ZIP local header bounds");
    }
    const lfhFlags = bytes.readUInt16LE(localHeaderOffset + 6);
    const lfhMethod = bytes.readUInt16LE(localHeaderOffset + 8);
    const lfhCrc32 = bytes.readUInt32LE(localHeaderOffset + 14);
    const lfhCompressedSize = bytes.readUInt32LE(localHeaderOffset + 18);
    const lfhUncompressedSize = bytes.readUInt32LE(localHeaderOffset + 22);
    const lfhNameLen = bytes.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = bytes.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataStart > cdOffset || dataEnd > cdOffset) {
      throw new OoxmlExtractionError("invalid_zip", "ZIP entry data exceeds its bounds");
    }
    if ((lfhFlags & 0x0001) !== 0) {
      throw new OoxmlExtractionError("encrypted", "Encrypted ZIP entry");
    }
    if (lfhMethod !== method) {
      throw new OoxmlExtractionError("invalid_zip", "ZIP compression methods differ");
    }
    const hasDataDescriptor = (lfhFlags & 0x0008) !== 0;
    const sizeMatches = (lfhValue: number, cdValue: number) =>
      lfhValue === cdValue || (hasDataDescriptor && lfhValue === 0);
    if (!sizeMatches(lfhCompressedSize, compressedSize)
      || !sizeMatches(lfhUncompressedSize, uncompressedSize)
      || !sizeMatches(lfhCrc32, entryCrc32)) {
      throw new OoxmlExtractionError("invalid_zip", "ZIP entry metadata differs between headers");
    }
    const lfhRawName = bytes.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lfhNameLen).toString("utf8");
    if (rawName.endsWith("/")) {
      const dirName = validateEntryPath(rawName);
      if (!lfhRawName.endsWith("/") || validateEntryPath(lfhRawName) !== dirName) {
        throw new OoxmlExtractionError("invalid_zip", "ZIP directory names differ between headers");
      }
      if (compressedSize !== 0 || uncompressedSize !== 0) {
        throw new OoxmlExtractionError("invalid_zip", "ZIP directory entry contains data");
      }
      if (seenDirectoryNames.has(dirName)) {
        throw new OoxmlExtractionError("invalid_zip", "Duplicate ZIP directory entry");
      }
      seenDirectoryNames.add(dirName);
      spans.push({ start: localHeaderOffset, end: dataEnd });
      continue;
    }
    const name = validateEntryPath(rawName);
    if (lfhRawName.endsWith("/") || validateEntryPath(lfhRawName) !== name) {
      throw new OoxmlExtractionError("invalid_zip", "ZIP entry names differ between headers");
    }
    if (entries.has(name)) {
      throw new OoxmlExtractionError("invalid_zip", "Duplicate ZIP file entry");
    }
    if (uncompressedSize > limits.maxExpandedBytes) {
      throw new OoxmlExtractionError("expanded_too_large", "Expanded ZIP entry exceeds the size limit");
    }
    checkRatio(uncompressedSize, compressedSize, limits);
    declaredExpandedTotal += uncompressedSize;
    declaredCompressedTotal += compressedSize;
    if (declaredExpandedTotal > limits.maxExpandedBytes) {
      throw new OoxmlExtractionError("expanded_too_large", "Total expanded ZIP data exceeds the size limit");
    }
    checkRatio(declaredExpandedTotal, declaredCompressedTotal, limits);
    spans.push({ start: localHeaderOffset, end: dataEnd });
    entries.set(name, {
      name,
      flags,
      method,
      crc32: entryCrc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      dataStart,
      dataEnd,
    });
  }
  if (pos !== cdOffset + cdSize) {
    throw new OoxmlExtractionError("invalid_zip", "Unparsed trailing ZIP directory data");
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < spans.length; i += 1) {
    if (spans[i]!.start < spans[i - 1]!.end) {
      throw new OoxmlExtractionError("invalid_zip", "Overlapping ZIP entry data");
    }
  }
  return entries;
}

function readZipEntryBytes(
  bytes: Buffer,
  entry: ZipEntry,
  accounting: InflateAccounting,
  limits: OfficeArchiveLimits,
  signal?: AbortSignal,
): Buffer {
  signal?.throwIfAborted();
  const { dataStart, dataEnd } = entry;
  if (dataStart > bytes.length || dataEnd > bytes.length) {
    throw new OoxmlExtractionError("invalid_zip", "ZIP entry data exceeds its bounds");
  }

  const remainingTotal = limits.maxExpandedBytes - accounting.totalExpandedBytes;
  if (remainingTotal < 0) {
    throw new OoxmlExtractionError("expanded_too_large", "Total expanded ZIP data exceeds the size limit");
  }

  const payload = bytes.subarray(dataStart, dataEnd);
  let output: Buffer;

  if (entry.method === 0) {
    if (payload.length > limits.maxExpandedBytes || payload.length > remainingTotal) {
      throw new OoxmlExtractionError("expanded_too_large", "Expanded document exceeds the size limit");
    }
    output = payload;
  } else {
    if (payload.length === 0) {
      throw new OoxmlExtractionError("invalid_zip", "Missing compressed ZIP data");
    }
    const sizeLimit = Math.min(limits.maxExpandedBytes, remainingTotal);
    const ratioLimit = payload.length * limits.maxCompressionRatio;
    const maxOutputLength = Math.min(sizeLimit, ratioLimit);
    try {
      output = inflateRawSync(payload, { maxOutputLength: Math.max(1, maxOutputLength) });
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      if (code === "ERR_BUFFER_TOO_LARGE" || code === "ERR_OUT_OF_RANGE") {
        if (ratioLimit < sizeLimit) {
          throw new OoxmlExtractionError("compression_bomb", "ZIP compression ratio exceeds the limit", { cause: error });
        }
        throw new OoxmlExtractionError("expanded_too_large", "Expanded document exceeds the size limit", { cause: error });
      }
      throw new OoxmlExtractionError("invalid_zip", "Corrupt compressed ZIP data", { cause: error });
    }
  }

  checkRatio(output.length, entry.compressedSize, limits);
  if (output.length !== entry.uncompressedSize) {
    throw new OoxmlExtractionError("invalid_zip", "ZIP entry size mismatch");
  }
  if ((crc32(output) >>> 0) !== entry.crc32) {
    throw new OoxmlExtractionError("invalid_zip", "ZIP entry checksum mismatch");
  }
  accounting.totalExpandedBytes += output.length;
  accounting.totalCompressedBytes += entry.compressedSize;
  if (accounting.totalExpandedBytes > limits.maxExpandedBytes) {
    throw new OoxmlExtractionError("expanded_too_large", "Expanded document exceeds the size limit");
  }
  checkRatio(accounting.totalExpandedBytes, accounting.totalCompressedBytes, limits);
  return output;
}

const NAMED_XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXmlEntities(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-zA-Z][a-zA-Z0-9]{0,15});/gu, (match, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_XML_ENTITIES[body] ?? match;
  });
}

function parseXmlAttributes(source: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null);
  let i = 0;
  const len = source.length;
  while (i < len) {
    while (i < len && /\s/u.test(source[i]!)) i += 1;
    if (i >= len) break;
    const nameStart = i;
    while (i < len && !/[\s=/>]/u.test(source[i]!)) i += 1;
    const name = source.slice(nameStart, i);
    while (i < len && /\s/u.test(source[i]!)) i += 1;
    if (!name || source[i] !== "=") {
      while (i < len && !/\s/u.test(source[i]!)) i += 1;
      continue;
    }
    i += 1;
    while (i < len && /\s/u.test(source[i]!)) i += 1;
    const quote = source[i];
    if (quote === '"' || quote === "'") {
      i += 1;
      const valueStart = i;
      const close = source.indexOf(quote, valueStart);
      if (close === -1) break;
      attrs[name] = decodeXmlEntities(source.slice(valueStart, close));
      i = close + 1;
    } else {
      const valueStart = i;
      while (i < len && !/[\s/>]/u.test(source[i]!)) i += 1;
      attrs[name] = decodeXmlEntities(source.slice(valueStart, i));
    }
  }
  return attrs;
}

const localName = (tag: string): string => {
  const colon = tag.indexOf(":");
  return colon >= 0 ? tag.slice(colon + 1) : tag;
};

interface XmlVisitor {
  onOpen?(tag: string, local: string, attrs: Record<string, string>, selfClosing: boolean, stack: readonly string[]): void;
  onText?(text: string, stack: readonly string[]): void;
  onClose?(tag: string, local: string, stack: readonly string[]): void;
}

/**
 * Iterative (non-recursive) XML token scanner enforcing a strict nesting depth cap and blocking DTD entity declarations.
 */
function scanXml(xml: string, limits: OfficeArchiveLimits, visitor: XmlVisitor, signal?: AbortSignal): void {
  const stack: string[] = [];
  let i = 0;
  let steps = 0;
  const len = xml.length;

  while (i < len) {
    if ((++steps & 4095) === 0) signal?.throwIfAborted();
    const lt = xml.indexOf("<", i);
    if (lt === -1) {
      if (i < len && visitor.onText) visitor.onText(decodeXmlEntities(xml.slice(i)), stack);
      break;
    }
    if (lt > i && visitor.onText) {
      visitor.onText(decodeXmlEntities(xml.slice(i, lt)), stack);
    }

    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end === -1) break;
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end === -1) break;
      if (visitor.onText) visitor.onText(xml.slice(lt + 9, end), stack);
      i = end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) {
      const upperHead = xml.slice(lt, lt + 16).toUpperCase();
      if (upperHead.startsWith("<!ENTITY")) {
        throw new OoxmlExtractionError("xml_entity_forbidden", "XML entity declarations are forbidden");
      }
      if (upperHead.startsWith("<!DOCTYPE")) {
        // Scan past DOCTYPE while rejecting any internal subset / ENTITY declarations (Billion Laughs / XXE guard).
        let pos = lt + 9;
        let inQuote: string | null = null;
        while (pos < len) {
          const ch = xml[pos]!;
          if (inQuote) {
            if (ch === inQuote) inQuote = null;
          } else if (ch === '"' || ch === "'") {
            inQuote = ch;
          } else if (ch === "[") {
            throw new OoxmlExtractionError("xml_entity_forbidden", "Internal XML entities are forbidden");
          } else if (ch === ">") {
            break;
          }
          pos += 1;
        }
        i = Math.min(len, pos + 1);
        continue;
      }
      const end = xml.indexOf(">", lt + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }

    // Find closing '>' outside quoted attribute values.
    let gt = lt + 1;
    let quote: string | null = null;
    while (gt < len) {
      const ch = xml[gt]!;
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      gt += 1;
    }
    if (gt >= len) break;

    const inside = xml.slice(lt + 1, gt).trim();
    i = gt + 1;
    if (!inside) continue;

    if (inside.startsWith("/")) {
      const closeTag = inside.slice(1).trim().split(/\s/u, 1)[0] ?? "";
      if (stack.length > 0) {
        const popped = stack.pop()!;
        visitor.onClose?.(closeTag || popped, localName(closeTag || popped), stack);
      }
      continue;
    }

    const selfClosing = inside.endsWith("/");
    const body = selfClosing ? inside.slice(0, -1).trimEnd() : inside;
    const spaceAt = body.search(/\s/u);
    const tag = spaceAt === -1 ? body : body.slice(0, spaceAt);
    const attrSource = spaceAt === -1 ? "" : body.slice(spaceAt + 1);
    if (!tag) continue;

    if (stack.length + 1 > limits.maxXmlDepth) {
      throw new OoxmlExtractionError("xml_depth_exceeded", "XML nesting depth exceeds the limit");
    }
    const attrs = attrSource ? parseXmlAttributes(attrSource) : Object.create(null) as Record<string, string>;
    const local = localName(tag);
    if (!selfClosing) stack.push(tag);
    visitor.onOpen?.(tag, local, attrs, selfClosing, stack);
    if (selfClosing) {
      visitor.onClose?.(tag, local, stack);
    }
  }
}

/** Check an OOXML part before handing its bytes to a third-party reader. */
export function checkOfficeXml(name: string, bytes: Buffer): void {
  if (/\.(?:xml|rels)$/iu.test(name)) scanXml(bytes.toString("utf8"), OFFICE_ARCHIVE_LIMITS, {});
}

/** Third-party readers unpack the whole archive. Verify its actual expansion before dispatch. */
export function checkOfficeArchive(bytes: Buffer): void {
  const accounting: InflateAccounting = { totalExpandedBytes: 0, totalCompressedBytes: 0 };
  for (const entry of inspectOfficeZip(bytes).values()) {
    const content = readZipEntryBytes(bytes, entry, accounting, OFFICE_ARCHIVE_LIMITS);
    if (content.length !== entry.uncompressedSize) throw new OoxmlExtractionError("invalid_zip", "ZIP entry size mismatch");
    checkOfficeXml(entry.name, content);
  }
}

function resolvePackageTarget(baseDir: string, target: string): string | null {
  const cleaned = target.replace(/\\/gu, "/").trim();
  if (!cleaned || cleaned.includes("\u0000")) return null;
  const raw = cleaned.startsWith("/") ? cleaned.slice(1) : `${baseDir}${cleaned}`;
  const resolved: string[] = [];
  for (const part of raw.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (resolved.length === 0) return null;
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join("/");
}

function parseRels(xml: string, baseDir: string, limits: OfficeArchiveLimits, signal?: AbortSignal): Map<string, { target: string; type: string }> {
  const rels = new Map<string, { target: string; type: string }>();
  scanXml(xml, limits, {
    onOpen(_tag, local, attrs) {
      if (local !== "Relationship") return;
      const id = attrs.Id;
      const rawTarget = attrs.Target;
      const type = attrs.Type ?? "";
      if (!id || !rawTarget || attrs.TargetMode === "External") return;
      const target = resolvePackageTarget(baseDir, rawTarget);
      if (target) rels.set(id, { target, type });
    },
  }, signal);
  return rels;
}

function columnIndexFromCellRef(ref: string | undefined): number | null {
  if (!ref) return null;
  const match = /^([A-Za-z]{1,3})(?:\d|$)/u.exec(ref);
  if (!match) return null;
  let col = 0;
  const letters = match[1]!.toUpperCase();
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col >= 1 && col <= MAX_XLSX_COLUMNS ? col - 1 : null;
}

function numericSuffix(name: string): number {
  const match = /(\d+)\.xml$/iu.exec(name);
  return match ? Number.parseInt(match[1]!, 10) : Number.MAX_SAFE_INTEGER;
}

function extractXlsx(bytes: Buffer, entries: Map<string, ZipEntry>, accounting: InflateAccounting, limits: OfficeArchiveLimits, signal?: AbortSignal): string {
  const budget = new OutputBudget(limits.maxExpandedBytes);
  const readEntryText = (path: string): string | null => {
    const entry = entries.get(path);
    if (!entry) return null;
    return readZipEntryBytes(bytes, entry, accounting, limits, signal).toString("utf8");
  };

  // Validate workbook or at least one worksheet exists.
  const workbookXml = readEntryText("xl/workbook.xml");
  const fallbackSheets = [...entries.keys()]
    .filter(name => /^xl\/worksheets\/[^/]+\.xml$/iu.test(name))
    .sort((a, b) => numericSuffix(a) - numericSuffix(b) || a.localeCompare(b));
  if (!workbookXml && fallbackSheets.length === 0) {
    throw new OoxmlExtractionError("invalid_zip", "Invalid XLSX workbook");
  }

  // Parse shared strings (if present), pre-normalized so repeated cell references do not re-allocate.
  const sharedStrings: string[] = [];
  const sharedXml = readEntryText("xl/sharedStrings.xml");
  if (sharedXml) {
    let inSi = false;
    let phoneticDepth = 0;
    let inText = false;
    let buf = "";
    scanXml(sharedXml, limits, {
      onOpen(_tag, local, _attrs, selfClosing) {
        if (local === "si") {
          inSi = true;
          buf = "";
          if (selfClosing) {
            sharedStrings.push("");
            inSi = false;
          }
        } else if (inSi && local === "rPh" && !selfClosing) {
          phoneticDepth += 1;
        } else if (inSi && phoneticDepth === 0 && local === "t" && !selfClosing) {
          inText = true;
        }
      },
      onText(text) {
        if (inSi && inText && phoneticDepth === 0) buf += text;
      },
      onClose(_tag, local) {
        if (local === "t") inText = false;
        else if (local === "rPh" && phoneticDepth > 0) phoneticDepth -= 1;
        else if (local === "si" && inSi) {
          sharedStrings.push(buf.replace(/\r\n?/gu, "\n").replace(/\t/gu, " ").trim());
          inSi = false;
        }
      },
    }, signal);
  }

  // Determine ordered sheet list.
  const sheets: Array<{ name: string; path: string }> = [];
  if (workbookXml) {
    const relsXml = readEntryText("xl/_rels/workbook.xml.rels");
    const rels = relsXml ? parseRels(relsXml, "xl/", limits, signal) : new Map<string, { target: string; type: string }>();
    scanXml(workbookXml, limits, {
      onOpen(_tag, local, attrs) {
        if (local !== "sheet") return;
        const relId = attrs["r:id"] ?? attrs.id;
        const name = attrs.name?.trim() || `Sheet${sheets.length + 1}`;
        const target = relId ? rels.get(relId)?.target : undefined;
        if (target && entries.has(target)) sheets.push({ name, path: target });
      },
    }, signal);
  }
  if (sheets.length === 0) {
    for (let idx = 0; idx < fallbackSheets.length; idx += 1) {
      sheets.push({ name: `Sheet${idx + 1}`, path: fallbackSheets[idx]! });
    }
  }

  const sections: string[] = [];
  for (const sheet of sheets) {
    signal?.throwIfAborted();
    const sheetXml = readEntryText(sheet.path);
    if (!sheetXml) continue;

    const rows: string[] = [];
    let rowNumber = 0, tableWidth = 0;
    let inRow = false;
    let cells = new Map<number, string>();
    let nextCol = 0;
    let inCell = false;
    let cellType = "";
    let cellCol: number | null = null;
    let inValue = false;
    let inInline = false;
    let inInlineText = false;
    let valueBuf = "";
    let inlineBuf = "";

    scanXml(sheetXml, limits, {
      onOpen(_tag, local, attrs, selfClosing) {
        if (local === "row") {
          rowNumber = Number.isSafeInteger(Number(attrs.r)) && Number(attrs.r) > 0 ? Number(attrs.r) : rowNumber + 1;
          inRow = !selfClosing;
          cells = new Map<number, string>();
          nextCol = 0;
        } else if (inRow && local === "c") {
          inCell = !selfClosing;
          cellType = attrs.t ?? "";
          cellCol = columnIndexFromCellRef(attrs.r);
          valueBuf = "";
          inlineBuf = "";
          inValue = false;
          inInline = false;
          inInlineText = false;
        } else if (inCell && local === "v" && !selfClosing) {
          inValue = true;
        } else if (inCell && local === "is" && !selfClosing) {
          inInline = true;
        } else if (inCell && inInline && local === "t" && !selfClosing) {
          inInlineText = true;
        }
      },
      onText(text) {
        if (!inCell) return;
        if (inValue) valueBuf += text;
        else if (inInlineText) inlineBuf += text;
      },
      onClose(_tag, local) {
        if (local === "v") {
          inValue = false;
        } else if (local === "t") {
          inInlineText = false;
        } else if (local === "is") {
          inInline = false;
        } else if (local === "c" && inCell) {
          let normalized = "";
          if (cellType === "s") {
            const idx = Number.parseInt(valueBuf.trim(), 10);
            normalized = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx]! : "";
          } else if (cellType === "inlineStr") {
            normalized = inlineBuf.replace(/\r\n?/gu, "\n").replace(/\t/gu, " ").trim();
          } else if (cellType === "b") {
            const trimmed = valueBuf.trim();
            normalized = trimmed === "1" ? "TRUE" : trimmed === "0" ? "FALSE" : trimmed;
          } else {
            normalized = (valueBuf || inlineBuf).replace(/\r\n?/gu, "\n").replace(/\t/gu, " ").trim();
          }
          const targetCol = cellCol ?? nextCol;
          nextCol = targetCol + 1;
          if (normalized) {
            // Charge cell text + separator immediately so sharedStrings fan-out aborts before row assembly.
            budget.consume(normalized.length + 1);
            cells.set(targetCol, normalized);
          }
          inCell = false;
        } else if (local === "row" && inRow) {
          if (cells.size > 0) {
            const ordered = [...cells.entries()].sort((a, b) => a[0] - b[0]);
            const parts: string[] = [];
            let prevCol = -1;
            // A dense heading establishes the width for later rows. Never move a value under a nearer heading.
            const addressed = ordered.some(([col], i) => col >= tableWidth && col - (ordered[i - 1]?.[0] ?? -1) - 1 > 64);
            if (!addressed) tableWidth = Math.max(tableWidth, nextCol);
            for (const [col, text] of ordered) {
              const gap = col - prevCol - 1;
              budget.consume(gap);
              if (addressed) {
                const address = "[" + columnName(col) + rowNumber + "] ";
                budget.consume(address.length);
                if (prevCol !== -1) parts.push(" ");
                parts.push(address);
              } else {
                parts.push("\t".repeat(col - Math.max(0, prevCol)));
              }
              parts.push(text);
              prevCol = col;
            }
            rows.push(parts.join(""));
          }
          inRow = false;
        }
      },
    }, signal);

    if (rows.length > 0) {
      budget.consume(sheet.name.length + 3 + (sections.length > 0 ? 2 : 0));
      sections.push(`# ${sheet.name}\n${rows.join("\n")}`);
    }
  }
  return sections.join("\n\n").trim();
}

function extractDrawingParagraphs(
  xml: string,
  limits: OfficeArchiveLimits,
  skipSlideNumber: boolean,
  budget: OutputBudget,
  signal?: AbortSignal,
): string[] {
  const paragraphs: string[] = [];
  let inParagraph = false;
  let inText = false;
  let skipFieldDepth = 0;
  let buf = "";

  scanXml(xml, limits, {
    onOpen(_tag, local, attrs, selfClosing) {
      if (skipSlideNumber && local === "fld" && attrs.type === "slidenum" && !selfClosing) {
        skipFieldDepth += 1;
        return;
      }
      if (local === "p") {
        inParagraph = !selfClosing;
        buf = "";
      } else if (inParagraph && skipFieldDepth === 0) {
        if (local === "t" && !selfClosing) inText = true;
        else if (local === "br") buf += "\n";
        else if (local === "tab") buf += "\t";
      }
    },
    onText(text) {
      if (inParagraph && inText && skipFieldDepth === 0) buf += text;
    },
    onClose(_tag, local) {
      if (local === "t") inText = false;
      else if (local === "fld" && skipFieldDepth > 0) skipFieldDepth -= 1;
      else if (local === "p" && inParagraph) {
        const cleaned = buf.replace(/\r\n?/gu, "\n").trim();
        if (cleaned) {
          budget.consume(cleaned.length + 1);
          paragraphs.push(cleaned);
        }
        inParagraph = false;
      }
    },
  }, signal);

  return paragraphs;
}

function extractPptx(bytes: Buffer, entries: Map<string, ZipEntry>, accounting: InflateAccounting, limits: OfficeArchiveLimits, signal?: AbortSignal): string {
  const budget = new OutputBudget(limits.maxExpandedBytes);
  const readEntryText = (path: string): string | null => {
    const entry = entries.get(path);
    if (!entry) return null;
    return readZipEntryBytes(bytes, entry, accounting, limits, signal).toString("utf8");
  };

  const presentationXml = readEntryText("ppt/presentation.xml");
  const fallbackSlides = [...entries.keys()]
    .filter(name => /^ppt\/slides\/slide\d+\.xml$/iu.test(name))
    .sort((a, b) => numericSuffix(a) - numericSuffix(b) || a.localeCompare(b));
  if (!presentationXml && fallbackSlides.length === 0) {
    throw new OoxmlExtractionError("invalid_zip", "Invalid PPTX presentation");
  }

  const slidePaths: string[] = [];
  if (presentationXml) {
    const relsXml = readEntryText("ppt/_rels/presentation.xml.rels");
    const rels = relsXml ? parseRels(relsXml, "ppt/", limits, signal) : new Map<string, { target: string; type: string }>();
    scanXml(presentationXml, limits, {
      onOpen(_tag, local, attrs) {
        if (local !== "sldId") return;
        const relId = attrs["r:id"] ?? attrs.id;
        const target = relId ? rels.get(relId)?.target : undefined;
        if (target && entries.has(target)) slidePaths.push(target);
      },
    }, signal);
  }
  if (slidePaths.length === 0) slidePaths.push(...fallbackSlides);

  const slides: string[] = [];
  for (let idx = 0; idx < slidePaths.length; idx += 1) {
    signal?.throwIfAborted();
    const slidePath = slidePaths[idx]!;
    const slideXml = readEntryText(slidePath);
    if (!slideXml) continue;

    const lines = extractDrawingParagraphs(slideXml, limits, false, budget, signal);

    // Check slide notes (if linked from slide's .rels).
    const slash = slidePath.lastIndexOf("/");
    const dir = slash >= 0 ? slidePath.slice(0, slash + 1) : "";
    const file = slash >= 0 ? slidePath.slice(slash + 1) : slidePath;
    const slideRelsXml = readEntryText(`${dir}_rels/${file}.rels`);
    if (slideRelsXml) {
      const slideRels = parseRels(slideRelsXml, dir, limits, signal);
      for (const rel of slideRels.values()) {
        if (!rel.type.endsWith("/notesSlide")) continue;
        const notesXml = readEntryText(rel.target);
        if (!notesXml) continue;
        const noteLines = extractDrawingParagraphs(notesXml, limits, true, budget, signal);
        if (noteLines.length > 0) lines.push(...noteLines);
      }
    }

    if (lines.length > 0) {
      const heading = `## Slide ${idx + 1}\n`;
      budget.consume(heading.length + (slides.length > 0 ? 2 : 0));
      slides.push(`${heading}${lines.join("\n")}`);
    }
  }
  return slides.join("\n\n").trim();
}

export interface ExtractOoxmlOptions {
  signal?: AbortSignal;
  limits?: Partial<OfficeArchiveLimits>;
}

/**
 * Extracts readable text from an `.xlsx` workbook or `.pptx` presentation using pure JS ZIP/XML parsing
 * with strict L5 decompression-bomb, entry-count, size, path, entity, and XML-depth guards.
 */
export function extractOoxmlText(
  bytes: Uint8Array,
  kind: "xlsx" | "pptx",
  options: ExtractOoxmlOptions = {},
): string {
  const limits: OfficeArchiveLimits = { ...OFFICE_ARCHIVE_LIMITS, ...options.limits };
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entries = inspectOfficeZip(buffer, limits, options.signal);
  const accounting: InflateAccounting = { totalExpandedBytes: 0, totalCompressedBytes: 0 };
  return kind === "xlsx"
    ? extractXlsx(buffer, entries, accounting, limits, options.signal)
    : extractPptx(buffer, entries, accounting, limits, options.signal);
}
