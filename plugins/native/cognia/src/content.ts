import { fileType } from "./import-file-type.js";
export { fileType, ignoredPath } from "./import-file-type.js";
import { materialFormats } from "@molis-ai/molis-work-contracts/services/materials";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import { importSkipped, requireCognia, requireImportFile, type ImportFile, type Link, type Material, type Metadata } from "./types.js";
import { SKIP_REASON } from "./import-reasons.js";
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
    try { body = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw importSkipped(SKIP_REASON.unreadable, "File text is not valid UTF-8", { key: "cognia.skip.unreadable" }); }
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
export function materialRole(path: string, text: boolean, kind: string): Material["role"] {
  if (!text) return "attachment";
  if (kind === "llm-wiki") { const filename = posix.basename(path).toLowerCase(); if (filename === "index.md") return "index"; if (filename === "log.md") return "log"; if (path.split("/").includes("wiki")) return "wiki"; } return "material";
}
const textExtensions = materialFormats.filter(format => format.extractor === "text").flatMap(format => format.extensions);
export function linksFor(material: Material, all: Material[]): Link[] {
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
  for (const m of linkBody.matchAll(/!?\[\[([^\]\n]+)\]\]/gu)) { const [target, label] = m[1]!.split("|"); add(target!, label || target!); }
  for (const m of linkBody.matchAll(/!?\[([^\]\n]*)\]\(<?([^\s)>]+)>?(?:\s+"[^"]*")?\)/gu)) add(m[2]!, m[1] || m[2]!);
  return links;
}
