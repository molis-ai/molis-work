import { crc32, inflateRawSync } from "node:zlib";

/** R8 / L5-01/02: untrusted Office ZIP expansion and XML resource limits. */
export const OFFICE_ARCHIVE_LIMITS = {
  maxEntries: 5_000,
  maxExpandedBytes: 64 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxXmlDepth: 128,
};
export type OfficeArchiveLimits = typeof OFFICE_ARCHIVE_LIMITS;

/**
 * Pure JavaScript OOXML ZIP/XML reader using only Node's built-in `node:zlib` and a non-recursive XML scanner
 * (BLIND-20). Enforces strict L5 decompression-bomb, overlap, path-traversal, entity, and XML-depth guards.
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

export interface ZipEntry {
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

export interface InflateAccounting {
  totalExpandedBytes: number;
  totalCompressedBytes: number;
}

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const MAX_EOCD_SEARCH = 22 + 65_535;

/** Tracks cumulative extracted text length across sheets/slides to prevent fan-out and sparse-padding OOM bombs (L5). */
export class OutputBudget {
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
  for (const segment of trimmed.split("/")) {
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

interface ParsedCdEntry {
  nextPos: number;
  span: { start: number; end: number };
  dirName?: string;
  entry?: ZipEntry;
}

function parseCentralDirectoryEntry(bytes: Buffer, pos: number, cdOffset: number, cdEnd: number): ParsedCdEntry {
  if (pos + 46 > cdEnd) throw new OoxmlExtractionError("invalid_zip", "Truncated ZIP directory entry");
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
  const nextPos = pos + 46 + nameLen + extraLen + commentLen;
  if (nextPos > cdEnd) throw new OoxmlExtractionError("invalid_zip", "ZIP directory entry exceeds its bounds");
  if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
    throw new OoxmlExtractionError("expanded_too_large", "Archive exceeds the size limit");
  }
  if ((flags & 0x0001) !== 0) throw new OoxmlExtractionError("encrypted", "Encrypted ZIP entry");
  if (method !== 0 && method !== 8) {
    throw new OoxmlExtractionError("unsupported_method", "Unsupported ZIP compression method");
  }
  if (method === 0 && compressedSize !== uncompressedSize) {
    throw new OoxmlExtractionError("invalid_zip", "Stored ZIP entry sizes differ");
  }
  const rawName = bytes.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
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
  if ((lfhFlags & 0x0001) !== 0) throw new OoxmlExtractionError("encrypted", "Encrypted ZIP entry");
  if (lfhMethod !== method) throw new OoxmlExtractionError("invalid_zip", "ZIP compression methods differ");
  const hasDataDescriptor = (lfhFlags & 0x0008) !== 0;
  const sizeMatches = (lfhValue: number, cdValue: number) =>
    lfhValue === cdValue || (hasDataDescriptor && lfhValue === 0);
  if (!sizeMatches(lfhCompressedSize, compressedSize)
    || !sizeMatches(lfhUncompressedSize, uncompressedSize)
    || !sizeMatches(lfhCrc32, entryCrc32)) {
    throw new OoxmlExtractionError("invalid_zip", "ZIP entry metadata differs between headers");
  }
  const lfhRawName = bytes.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lfhNameLen).toString("utf8");
  const span = { start: localHeaderOffset, end: dataEnd };
  if (rawName.endsWith("/")) {
    const dirName = validateEntryPath(rawName);
    if (!lfhRawName.endsWith("/") || validateEntryPath(lfhRawName) !== dirName) {
      throw new OoxmlExtractionError("invalid_zip", "ZIP directory names differ between headers");
    }
    if (compressedSize !== 0 || uncompressedSize !== 0) {
      throw new OoxmlExtractionError("invalid_zip", "ZIP directory entry contains data");
    }
    return { nextPos, span, dirName };
  }
  const name = validateEntryPath(rawName);
  if (lfhRawName.endsWith("/") || validateEntryPath(lfhRawName) !== name) {
    throw new OoxmlExtractionError("invalid_zip", "ZIP entry names differ between headers");
  }
  return {
    nextPos,
    span,
    entry: { name, flags, method, crc32: entryCrc32, compressedSize, uncompressedSize, localHeaderOffset, dataStart, dataEnd },
  };
}

export function inspectOfficeZip(bytes: Buffer, limits: OfficeArchiveLimits = OFFICE_ARCHIVE_LIMITS, signal?: AbortSignal): Map<string, ZipEntry> {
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
    const parsed = parseCentralDirectoryEntry(bytes, pos, cdOffset, cdOffset + cdSize);
    pos = parsed.nextPos;
    spans.push(parsed.span);
    if (parsed.dirName !== undefined) {
      if (seenDirectoryNames.has(parsed.dirName)) {
        throw new OoxmlExtractionError("invalid_zip", "Duplicate ZIP directory entry");
      }
      seenDirectoryNames.add(parsed.dirName);
      continue;
    }
    const entry = parsed.entry!;
    if (entries.has(entry.name)) {
      throw new OoxmlExtractionError("invalid_zip", "Duplicate ZIP file entry");
    }
    if (entry.uncompressedSize > limits.maxExpandedBytes) {
      throw new OoxmlExtractionError("expanded_too_large", "Expanded ZIP entry exceeds the size limit");
    }
    checkRatio(entry.uncompressedSize, entry.compressedSize, limits);
    declaredExpandedTotal += entry.uncompressedSize;
    declaredCompressedTotal += entry.compressedSize;
    if (declaredExpandedTotal > limits.maxExpandedBytes) {
      throw new OoxmlExtractionError("expanded_too_large", "Total expanded ZIP data exceeds the size limit");
    }
    checkRatio(declaredExpandedTotal, declaredCompressedTotal, limits);
    entries.set(entry.name, entry);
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

export function readZipEntryBytes(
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

export interface XmlVisitor {
  onOpen?(tag: string, local: string, attrs: Record<string, string>, selfClosing: boolean, stack: readonly string[]): void;
  onText?(text: string, stack: readonly string[]): void;
  onClose?(tag: string, local: string, stack: readonly string[]): void;
}

/**
 * Iterative (non-recursive) XML token scanner enforcing a strict nesting depth cap and blocking DTD entity declarations.
 */
export function scanXml(xml: string, limits: OfficeArchiveLimits, visitor: XmlVisitor, signal?: AbortSignal): void {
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

export function parseRels(xml: string, baseDir: string, limits: OfficeArchiveLimits, signal?: AbortSignal): Map<string, { target: string; type: string }> {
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
