import type { PluginDirectoryService } from "@molis-ai/molis-work-contracts/platform/plugin-directory";
import { materialFormats } from "@molis-ai/molis-work-contracts/services/materials";
import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { cutHead, cutTail } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { searchHit } from "./search-hit.js";
import { COGNIA_LIMITS, SKIP_REASON, cogniaErrors, fileType, ignoredPath, importSkipped, requireCognia, requireImportFile, type ImportFile, type Link, type Material, type Metadata } from "./types.js";

export { fileType, ignoredPath };

export const contentHash = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

export function safeRelativePath(value: unknown): string {
  requireCognia(typeof value === "string" && value.length > 0 && [...value].length <= 1000 && !/[\x00-\x1f\\]/u.test(value),
    "Invalid material path", { key: "cognia.error.path-invalid" });
  requireCognia(!posix.isAbsolute(value) && !/^[a-z]:/iu.test(value) && value.split("/").every(p => p && p !== "." && p !== ".."),
    "Material path must be relative to the source folder", { key: "cognia.error.path-outside-source" });
  return value;
}

export function decodeFile(file: ImportFile): { bytes: Buffer; body: string; mime: string; text: boolean } {
  const type = fileType(file.path);
  requireImportFile(type, SKIP_REASON.unsupported, "Unsupported import file type", { key: "cognia.skip.unsupported" });
  requireImportFile(typeof file.data === "string", SKIP_REASON.unreadable, "Missing encoded file data", { key: "common.error.invalid" });
  requireImportFile(file.data.length <= Math.ceil(type.limit / 3) * 4, SKIP_REASON.tooLarge, "Encoded file exceeds the size limit", { key: "cognia.skip.too-large" });
  requireImportFile(file.data.length % 4 === 0 && !/[^A-Za-z0-9+/=]/u.test(file.data), SKIP_REASON.unreadable, "Invalid base64 file data", { key: "common.error.invalid" });
  const bytes = Buffer.from(file.data, "base64");
  requireImportFile(bytes.toString("base64") === file.data, SKIP_REASON.unreadable, "Noncanonical base64 file data", { key: "common.error.invalid" });
  requireImportFile(bytes.length <= type.limit, SKIP_REASON.tooLarge, "Decoded file exceeds the size limit", { key: "cognia.skip.too-large" });
  let body = "";
  if (type.text) {
    const text = fileText(bytes);
    if (text === null) throw importSkipped(SKIP_REASON.unreadable, "File is not text in a known encoding", { key: "cognia.skip.unreadable" });
    body = text;
  }
  return { bytes, body, ...type };
}

export function metadata(body: string, path: string): Metadata {
  const frontmatter = body.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u)?.[0] ?? "";
  const data: Record<string, string[]> = {}; let field = "";
  for (const line of frontmatter.split(/\r?\n/u)) {
    const match = /^(title|tags|aliases):\s*(.*)$/u.exec(line);
    const clean = (s: string) => s.trim().replace(/^["']|["']$/gu, "");
    if (match) { field = match[1]!; const raw = match[2]!.trim(); data[field] = raw ? (raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1).split(",") : [raw]).map(clean).filter(Boolean) : []; }
    else if (field && /^\s+-\s+/u.test(line)) data[field]!.push(clean(line.replace(/^\s+-\s+/u, "")));
    else field = "";
  }
  return { title: data.title?.[0] || body.slice(frontmatter.length).match(/^#\s+(.+)$/mu)?.[1]?.trim() || posix.basename(path).replace(/\.[^.]+$/u, ""), tags: data.tags ?? [], aliases: data.aliases ?? [], frontmatter };
}

/** One line of a material as it reads: without Markdown marks and link brackets. */
const readable = (line: string): string => line
  .replace(/!?\[\[(?:[^\]|\n]*\|)?([^\]\n]+)\]\]/gu, "$1").replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/gu, "$1")
  .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.|`{3,}\S*|~{3,}\S*)(?:\s+|$)/u, "").replace(/\*\*|`/gu, "").replace(/\s+/gu, " ").trim();
const SENTENCE_END = /[。！？!?；;](?=.)|\.(?= )/gu;

/**
 * What a search found in a material: the sentence the first word stands in and a little after it, on one line. A heading answers only
 * when no text has the word, and never when it repeats the title. Empty when only the title, path or tags have it. A word far into a long sentence is joined just before it.
 */
export function excerptOf(material: Pick<Material, "title" | "body" | "frontmatter">, query: string): string {
  const term = query.trim().split(/\s+/u)[0]?.toLocaleLowerCase();
  if (!term) return "";
  const lines = material.body.slice(material.frontmatter.length).split(/\r\n?|\n/u), texts = lines.map(readable);
  const has = (index: number) => texts[index]!.toLocaleLowerCase().includes(term);
  const found = lines.findIndex((line, index) => !/^\s*#/u.test(line) && has(index)), first = found < 0 ? lines.findIndex((_, index) => has(index) && texts[index] !== material.title) : found;
  if (first < 0) return "";
  const line = texts[first]!, { start: at, end: until } = searchHit(line, term)!;
  let start = 0;
  for (const end of line.matchAll(SENTENCE_END)) if (end.index < at) start = end.index + 1;
  const far = at - start > 60, from = far ? at - 30 : start;
  let text = cutTail(line, line.length - from).trimStart();
  const hitEnd = until - (line.length - text.length);
  for (let next = first + 1; next < lines.length && text.length < 120; next++) if (texts[next]) text += " " + texts[next]!;
  return (far ? "…" : "") + cutHead(text, hitEnd + 120).trimEnd();
}

export function materialRole(path: string, text: boolean, kind: string): Material["role"] {
  if (!text) return "attachment";
  if (kind === "llm-wiki") { const filename = posix.basename(path).toLowerCase(); if (filename === "index.md") return "index"; if (filename === "log.md") return "log"; if (path.split("/").includes("wiki")) return "wiki"; }
  return "material";
}

const textExtensions = materialFormats.filter(format => format.extractor === "text").flatMap(format => format.extensions);

export function linksFor(material: Material, all: Material[]): Link[] {
  if (!material.body.includes("[[") && !material.body.includes("](")) return [];
  const links: Link[] = []; const seen = new Set<string>();
  const candidates = all.filter(m => m.source_id === material.source_id);
  const add = (raw: string, label: string) => {
    let target = raw; try { target = decodeURIComponent(raw); } catch { /* literal path */ }
    if (seen.has(target)) return; seen.add(target);
    if (/^(https?:|mailto:)/iu.test(target)) { links.push({ target, label, status: "external" }); return; }
    if (/^[a-z][\w+.-]*:|^\/\/|\\/iu.test(target)) { links.push({ target, label, status: "unsafe" }); return; }
    target = target.split("#")[0] ?? "";
    const path = posix.normalize(posix.join(posix.dirname(material.path), target));
    if (target.startsWith("/") || path === ".." || path.startsWith("../")) { links.push({ target, label, status: "unsafe" }); return; }
    const variants = (p: string) => [p, ...textExtensions.map(ext => p + ext)];
    let found = target ? candidates.filter(m => variants(path).includes(m.path)) : [material];
    if (!found.length) found = candidates.filter(m => variants(target).includes(m.path));
    if (!found.length && !target.includes("/")) found = candidates.filter(m => variants(target).includes(posix.basename(m.path)) || m.aliases.includes(target) || m.title === target);
    links.push({ target: raw, label, status: found.length === 1 ? "resolved" : found.length ? "ambiguous" : "missing", ...(found.length === 1 ? { material_id: found[0]!.id } : {}) });
  };
  const linkBody = material.body.replace(/^\s*(```+|~~~+)[^\n]*\n[\s\S]*?^\s*\1\s*$/gmu, "").replace(/`[^`\n]*`/gu, "");
  for (const m of linkBody.matchAll(/!?\[\[([^\]\n]+)\]\]/gu)) { const [target, label] = m[1]!.split(/\\?\|/u); add(target!, label || target!); }
  for (const m of linkBody.matchAll(/!?\[([^\]\n]*)\]\((?:<([^<>\n]+)>|([^\s()<>]+(?:\([^\s()<>]*\)[^\s()<>]*)*))(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/gu)) { const target = (m[2] ?? m[3])!; add(target, m[1] || target); }
  return links;
}

/**
 * Read a person-authorized directory through the Host (PRR-03): the Plugin never names an absolute path and never touches
 * `node:fs`. `grant_id` comes from the Host's user-only authorization route; the Host decides the root, symlinks and limits.
 */
export async function scanCogniaDirectory(directory: PluginDirectoryService | undefined, grantId: string, path: string, signal?: AbortSignal): Promise<{ locator: string; name: string; files: ImportFile[] }> {
  requireCognia(directory, "Cognia needs the directory service", { key: "common.error.unavailable" }, cogniaErrors.directory_unavailable);
  const segments = path === "." ? [] : path.split("/").filter(Boolean);
  requireCognia(path === "." || (!path.startsWith("/") && segments.length > 0 && segments.every(segment => segment !== "." && segment !== ".." && !segment.includes("\\"))),
    "Scan path must be relative to the granted folder", { key: "cognia.error.path-outside-grant" });
  const files: ImportFile[] = [];
  let total = 0;
  const append = (file: ImportFile) => {
    requireCognia(files.length < COGNIA_LIMITS.files, "Import exceeds the file count limit", { key: "cognia.import.too-many" }, cogniaErrors.too_large);
    files.push(file);
  };
  const walk = async (relative: readonly string[]): Promise<void> => {
    let cursor: string | null = null;
    do {
      signal?.throwIfAborted();
      const listing = await directory!.read({ grant_id: grantId, path: relative, kind: "directory", cursor }, signal);
      const tooLarge = listing.outcome === "too-large";
      requireCognia(listing.outcome === "directory", "Could not list the granted folder",
        { key: tooLarge ? "common.error.too-large" : "cognia.error.directory-unreadable" }, tooLarge ? cogniaErrors.too_large : cogniaErrors.directory_unavailable);
      for (const entry of listing.items) {
        signal?.throwIfAborted();
        const filePath = [...relative, entry.name].join("/");
        if (ignoredPath(filePath)) { append({ path: filePath, reason: SKIP_REASON.hidden }); continue; }
        if (entry.kind === "directory") { await walk(entry.path); continue; }
        const type = fileType(filePath);
        if (entry.kind !== "file" || !type) { append({ path: filePath, reason: SKIP_REASON.unsupported }); continue; }
        if ((entry.size ?? 0) > type.limit || total + (entry.size ?? 0) > COGNIA_LIMITS.batch_bytes) { append({ path: filePath, reason: SKIP_REASON.tooLarge }); continue; }
        const read = await directory!.read({ grant_id: grantId, path: entry.path, kind: "bytes", max_bytes: type.limit }, signal);
        if (read.outcome === "bytes") {
          if (total + read.bytes > COGNIA_LIMITS.batch_bytes) {
            append({ path: filePath, reason: SKIP_REASON.tooLarge });
            continue;
          }
          total += read.bytes;
          append({ path: filePath, data: read.data });
          continue;
        }
        append({ path: filePath, reason: read.outcome === "too-large" ? SKIP_REASON.tooLarge : read.outcome === "missing" ? SKIP_REASON.missing : SKIP_REASON.unreadable });
      }
      cursor = listing.next_cursor;
    } while (cursor !== null);
  };
  await walk(segments);
  return { locator: "grant:" + grantId, name: segments.at(-1) ?? (tryUiText("cognia.source.local-folder") ?? "Local folder"), files };
}
